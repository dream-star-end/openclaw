import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { Type } from "@sinclair/typebox";
import { normalizeWorkspaceDir } from "../workspace-dir.js";
import type { AnyAgentTool } from "./common.js";
import { uploadFileToCos, isCosConfigured } from "./cos-upload.js";
import { resolveDashScopeApiKey, getMediaOutDir, formatError } from "./dashscope-shared.js";
import { checkBudget, recordCost, budgetExceededMessage } from "./media-cost-tracker.js";

// CosyVoice TTS via DashScope WebSocket API
// Reference: https://help.aliyun.com/zh/model-studio/cosyvoice-websocket-api
const WS_URL = "wss://dashscope.aliyuncs.com/api-ws/v1/inference";
// Voice cloning REST API
const VOICE_CLONE_URL = "https://dashscope.aliyuncs.com/api/v1/services/audio/tts/customization";

type ModelInfo = {
  model: string;
  label: string;
  cost: string;
  costCNYPerChar: number;
  voices: string[];
  defaultVoice: string;
};

const MODELS: Record<string, ModelInfo> = {
  "cosyvoice-v3-flash": {
    model: "cosyvoice-v3-flash",
    label: "CosyVoice v3 Flash (lowest cost, streaming, emotion)",
    cost: "~0.0002 CNY/char",
    costCNYPerChar: 0.0002,
    voices: [
      "longanyang",
      "longcheng",
      "longhua",
      "longjielidou",
      "longjing",
      "longlaotie",
      "longmiao",
      "longshuo",
      "longshu",
      "longtong",
      "longwan",
      "longxiaobai",
      "longxiaochun",
      "longxiaofei",
      "longxiaoxia",
      "longxiang",
      "longyue",
    ],
    defaultVoice: "longanyang",
  },
  "cosyvoice-v3-plus": {
    model: "cosyvoice-v3-plus",
    label: "CosyVoice v3 Plus (best voice clone, 48kHz)",
    cost: "~0.0003 CNY/char",
    costCNYPerChar: 0.0003,
    voices: [
      "longanyang",
      "longcheng",
      "longhua",
      "longjielidou",
      "longjing",
      "longlaotie",
      "longmiao",
      "longshuo",
      "longshu",
      "longtong",
      "longwan",
      "longxiaobai",
      "longxiaochun",
      "longxiaofei",
      "longxiaoxia",
      "longxiang",
      "longyue",
    ],
    defaultVoice: "longanyang",
  },
};

const DEFAULT_MODEL = "cosyvoice-v3-flash";

async function synthesize(params: {
  apiKey: string;
  model: string;
  voice: string;
  text: string;
  format: string;
  sampleRate: number;
  volume: number;
  rate: number;
  pitch: number;
}): Promise<Buffer> {
  // Dynamic import ws (ESM compatible)
  const { default: WebSocket } = await import("ws");

  return new Promise<Buffer>((resolve, reject) => {
    const taskId = randomUUID().replace(/-/g, "");
    const audioChunks: Buffer[] = [];
    let taskStarted = false;

    const ws = new WebSocket(WS_URL, {
      headers: { Authorization: `Bearer ${params.apiKey}` },
    });

    const timeout = setTimeout(() => {
      ws.close();
      reject(new Error("TTS timed out (60s)"));
    }, 60_000);

    ws.on("open", () => {
      // Step 1: run-task
      ws.send(
        JSON.stringify({
          header: {
            action: "run-task",
            task_id: taskId,
            streaming: "duplex",
          },
          payload: {
            task_group: "audio",
            task: "tts",
            function: "SpeechSynthesizer",
            model: params.model,
            parameters: {
              text_type: "PlainText",
              voice: params.voice,
              format: params.format,
              sample_rate: params.sampleRate,
              volume: params.volume,
              rate: params.rate,
              pitch: params.pitch,
            },
            input: {},
          },
        }),
      );
    });

    ws.on("message", (data: Buffer | string, isBinary: boolean) => {
      if (isBinary) {
        audioChunks.push(
          Buffer.isBuffer(data) ? data : Buffer.from(data as unknown as ArrayBuffer),
        );
        return;
      }

      // Text frame: JSON event
      const msg = typeof data === "string" ? data : data.toString("utf-8");
      let event: {
        header?: { event?: string; task_id?: string; error_code?: string; error_message?: string };
      };
      try {
        event = JSON.parse(msg);
      } catch {
        return;
      }

      const eventName = event.header?.event;

      if (eventName === "task-started") {
        taskStarted = true;
        // Step 2: continue-task with text
        ws.send(
          JSON.stringify({
            header: { action: "continue-task", task_id: taskId, streaming: "duplex" },
            payload: { input: { text: params.text } },
          }),
        );
        // Step 3: finish-task
        ws.send(
          JSON.stringify({
            header: { action: "finish-task", task_id: taskId, streaming: "duplex" },
            payload: { input: {} },
          }),
        );
      } else if (eventName === "task-finished") {
        clearTimeout(timeout);
        ws.close();
        if (audioChunks.length === 0) {
          reject(new Error("TTS returned no audio data"));
        } else {
          resolve(Buffer.concat(audioChunks));
        }
      } else if (eventName === "task-failed") {
        clearTimeout(timeout);
        ws.close();
        reject(
          new Error(
            `TTS failed: ${event.header?.error_code ?? ""} ${event.header?.error_message ?? ""}`,
          ),
        );
      }
    });

    ws.on("error", (err: Error) => {
      clearTimeout(timeout);
      reject(new Error(`WebSocket error: ${err.message}`));
    });

    ws.on("close", (_code: number, _reason: Buffer) => {
      clearTimeout(timeout);
      if (!taskStarted && audioChunks.length === 0) {
        reject(new Error("WebSocket closed before task started (check API key)"));
      }
    });
  });
}

// Voice cloning: create a custom voice from audio sample
async function createVoice(params: {
  apiKey: string;
  targetModel: string;
  prefix: string;
  audioUrl: string;
  language: string;
}): Promise<{ voiceId: string; requestId: string }> {
  const resp = await fetch(VOICE_CLONE_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "voice-enrollment",
      input: {
        action: "create_voice",
        target_model: params.targetModel,
        prefix: params.prefix,
        url: params.audioUrl,
        language_hints: [params.language],
      },
    }),
  });
  if (!resp.ok) {
    const body = await resp.text().catch(() => "");
    throw new Error(`Voice clone failed (${resp.status}): ${body}`);
  }
  const data = (await resp.json()) as {
    output?: { voice_id?: string };
    request_id?: string;
  };
  const voiceId = data.output?.voice_id;
  if (!voiceId) {
    throw new Error("No voice_id in response");
  }
  return { voiceId, requestId: data.request_id ?? "" };
}

// Query voice status or list all custom voices
async function queryVoices(params: {
  apiKey: string;
  voiceId?: string;
  pageIndex?: number;
  pageSize?: number;
}): Promise<unknown> {
  const input: Record<string, unknown> = {};
  if (params.voiceId) {
    input.action = "query_voice";
    input.voice_id = params.voiceId;
  } else {
    input.action = "list_voice";
    input.page_index = params.pageIndex ?? 0;
    input.page_size = params.pageSize ?? 20;
  }
  const resp = await fetch(VOICE_CLONE_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ model: "voice-enrollment", input }),
  });
  if (!resp.ok) {
    const body = await resp.text().catch(() => "");
    throw new Error(`Query voices failed (${resp.status}): ${body}`);
  }
  return await resp.json();
}

// Delete a custom voice
async function deleteVoice(params: { apiKey: string; voiceId: string }): Promise<void> {
  const resp = await fetch(VOICE_CLONE_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "voice-enrollment",
      input: { action: "delete_voice", voice_id: params.voiceId },
    }),
  });
  if (!resp.ok) {
    const body = await resp.text().catch(() => "");
    throw new Error(`Delete voice failed (${resp.status}): ${body}`);
  }
}

function listModelsText(): string {
  const lines = ["## Available TTS Models\n"];
  for (const [id, m] of Object.entries(MODELS)) {
    const isDefault = id === DEFAULT_MODEL ? " (default)" : "";
    lines.push(`**${id}**${isDefault} — ${m.label} | cost: ${m.cost}`);
    lines.push(
      `  voices: ${m.voices.slice(0, 8).join(", ")}${m.voices.length > 8 ? ` ... (${m.voices.length} total)` : ""}`,
    );
    lines.push("");
  }
  lines.push(
    "Common voices: longanyang (male), longxiaochun (female), longwan (female child), longtong (child)",
  );
  lines.push("format: mp3 (default), wav, pcm");
  return lines.join("\n");
}

export function createTtsGenTool(options?: { workspaceDir?: string }): AnyAgentTool {
  return {
    name: "tts_gen",
    label: "Speech Synthesis (CosyVoice)",
    description: [
      "Generate speech audio from text using CosyVoice TTS, with voice cloning support.",
      "Actions: 'synthesize' (TTS), 'clone_voice' (create custom voice from audio), 'list_voices' (see cloned voices), 'delete_voice', 'list_models'.",
      "Voice clone: provide audio_url (10-20s clear speech) to clone a voice, get a voice_id, then use it in synthesize.",
      "Custom voice_id can be used as the 'voice' parameter in synthesize.",
    ].join(" "),
    parameters: Type.Object({
      action: Type.String({
        description:
          "Action: 'synthesize', 'clone_voice', 'list_voices', 'delete_voice', 'list_models'.",
      }),
      text: Type.Optional(
        Type.String({
          description: "Text to synthesize (required for synthesize). Max 20000 chars.",
        }),
      ),
      model: Type.Optional(Type.String({ description: `TTS model. Default: ${DEFAULT_MODEL}` })),
      voice: Type.Optional(
        Type.String({ description: "Voice name or cloned voice_id. Default: longanyang." }),
      ),
      audio_url: Type.Optional(
        Type.String({
          description:
            "Audio URL or local file path for voice cloning (10-20s clear speech, WAV/MP3/M4A). Local files are auto-uploaded to cloud storage.",
        }),
      ),
      voice_prefix: Type.Optional(
        Type.String({
          description:
            "Prefix for cloned voice name (letters/digits/underscore, max 10 chars). Default: 'custom'.",
        }),
      ),
      voice_id: Type.Optional(
        Type.String({ description: "Voice ID for delete_voice or query a specific cloned voice." }),
      ),
      language: Type.Optional(
        Type.String({
          description: "Language hint for voice cloning: zh (default), en, ja, ko, fr, de, ru.",
        }),
      ),
      format: Type.Optional(Type.String({ description: "Audio format: mp3 (default), wav, pcm." })),
      sample_rate: Type.Optional(
        Type.Number({
          description: "Sample rate: 8000, 16000, 22050 (default), 24000, 44100, 48000.",
        }),
      ),
      volume: Type.Optional(Type.Number({ description: "Volume: 0-100. Default: 50." })),
      rate: Type.Optional(Type.Number({ description: "Speaking rate: 0.5-2.0. Default: 1.0." })),
      pitch: Type.Optional(Type.Number({ description: "Pitch: 0.5-2.0. Default: 1.0." })),
    }),
    async execute(_toolCallId, args) {
      const record = args && typeof args === "object" ? (args as Record<string, unknown>) : {};
      const action = typeof record.action === "string" ? record.action.trim() : "synthesize";

      if (action === "list_models") {
        return {
          content: [{ type: "text", text: listModelsText() }],
          details: { models: MODELS },
        };
      }

      // Voice cloning: create a custom voice from audio sample
      if (action === "clone_voice") {
        const apiKey = resolveDashScopeApiKey();
        if (!apiKey) {
          return {
            content: [
              { type: "text", text: "No API key. Set DASHSCOPE_API_KEY environment variable." },
            ],
            details: { error: "missing_api_key" },
          };
        }
        let audioUrl = typeof record.audio_url === "string" ? record.audio_url.trim() : "";
        if (!audioUrl) {
          return {
            content: [
              {
                type: "text",
                text: "audio_url is required for voice cloning. Provide a URL or local file path to a 10-20s WAV/MP3/M4A audio file with clear speech.",
              },
            ],
            details: { error: "missing_audio_url" },
          };
        }

        // Auto-upload local files to COS for public access
        const isLocalPath = !audioUrl.startsWith("http://") && !audioUrl.startsWith("https://");
        if (isLocalPath) {
          if (!isCosConfigured()) {
            return {
              content: [
                {
                  type: "text",
                  text: "Local file detected but COS not configured. Set COS_SECRET_ID, COS_SECRET_KEY, COS_BUCKET, COS_REGION environment variables, or provide a publicly accessible URL.",
                },
              ],
              details: { error: "cos_not_configured" },
            };
          }
          try {
            const resolvedPath = audioUrl.startsWith("~")
              ? audioUrl.replace("~", process.env.HOME ?? "/tmp")
              : audioUrl;
            audioUrl = await uploadFileToCos(resolvedPath, "voice-clone");
          } catch (err) {
            return {
              content: [
                { type: "text", text: `Failed to upload audio to COS: ${formatError(err)}` },
              ],
              details: { error: "upload_failed" },
            };
          }
        }

        const targetModel =
          typeof record.model === "string" ? record.model.trim() : "cosyvoice-v3-plus";
        const prefix =
          typeof record.voice_prefix === "string"
            ? record.voice_prefix.trim().slice(0, 10)
            : "custom";
        const language = typeof record.language === "string" ? record.language.trim() : "zh";

        try {
          const result = await createVoice({ apiKey, targetModel, prefix, audioUrl, language });
          const summary = [
            "Voice cloned successfully!",
            "",
            `Voice ID: ${result.voiceId}`,
            `Target model: ${targetModel}`,
            `Audio source: ${audioUrl}`,
            "",
            `Use this voice_id as the 'voice' parameter when calling synthesize with model '${targetModel}'.`,
            "Note: The voice may take a few seconds to become ready. If synthesis fails immediately, wait and retry.",
          ].join("\n");
          return {
            content: [{ type: "text", text: summary }],
            details: { voiceId: result.voiceId, targetModel, requestId: result.requestId },
          };
        } catch (err) {
          return {
            content: [{ type: "text", text: `Voice cloning failed: ${formatError(err)}` }],
            details: { error: "clone_failed" },
          };
        }
      }

      // List or query cloned voices
      if (action === "list_voices") {
        const apiKey = resolveDashScopeApiKey();
        if (!apiKey) {
          return {
            content: [
              { type: "text", text: "No API key. Set DASHSCOPE_API_KEY environment variable." },
            ],
            details: { error: "missing_api_key" },
          };
        }
        const voiceId = typeof record.voice_id === "string" ? record.voice_id.trim() : undefined;
        try {
          const result = await queryVoices({ apiKey, voiceId });
          return {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
            details: result,
          };
        } catch (err) {
          return {
            content: [{ type: "text", text: `Query voices failed: ${formatError(err)}` }],
            details: { error: "query_failed" },
          };
        }
      }

      // Delete a cloned voice
      if (action === "delete_voice") {
        const apiKey = resolveDashScopeApiKey();
        if (!apiKey) {
          return {
            content: [
              { type: "text", text: "No API key. Set DASHSCOPE_API_KEY environment variable." },
            ],
            details: { error: "missing_api_key" },
          };
        }
        const voiceId = typeof record.voice_id === "string" ? record.voice_id.trim() : "";
        if (!voiceId) {
          return {
            content: [{ type: "text", text: "voice_id is required for delete_voice." }],
            details: { error: "missing_voice_id" },
          };
        }
        try {
          await deleteVoice({ apiKey, voiceId });
          return {
            content: [{ type: "text", text: `Voice ${voiceId} deleted successfully.` }],
            details: { deleted: voiceId },
          };
        } catch (err) {
          return {
            content: [{ type: "text", text: `Delete voice failed: ${formatError(err)}` }],
            details: { error: "delete_failed" },
          };
        }
      }

      if (action !== "synthesize") {
        return {
          content: [
            {
              type: "text",
              text: `Unknown action: ${action}. Use 'synthesize', 'clone_voice', 'list_voices', 'delete_voice', or 'list_models'.`,
            },
          ],
          details: { error: "unknown_action" },
        };
      }

      const text = typeof record.text === "string" ? record.text.trim() : "";
      if (!text) {
        return {
          content: [{ type: "text", text: "text is required for speech synthesis." }],
          details: { error: "missing_text" },
        };
      }

      const modelId = typeof record.model === "string" ? record.model.trim() : DEFAULT_MODEL;
      const modelInfo = MODELS[modelId];
      if (!modelInfo) {
        return {
          content: [{ type: "text", text: `Unknown model: ${modelId}.\n\n${listModelsText()}` }],
          details: { error: "unknown_model" },
        };
      }

      const voice = typeof record.voice === "string" ? record.voice.trim() : modelInfo.defaultVoice;
      const format = typeof record.format === "string" ? record.format.trim() : "mp3";
      const sampleRate = typeof record.sample_rate === "number" ? record.sample_rate : 22050;
      const volume =
        typeof record.volume === "number" ? Math.min(Math.max(record.volume, 0), 100) : 50;
      const rate = typeof record.rate === "number" ? Math.min(Math.max(record.rate, 0.5), 2) : 1;
      const pitch = typeof record.pitch === "number" ? Math.min(Math.max(record.pitch, 0.5), 2) : 1;

      const apiKey = resolveDashScopeApiKey();
      if (!apiKey) {
        return {
          content: [
            { type: "text", text: "No API key. Set DASHSCOPE_API_KEY environment variable." },
          ],
          details: { error: "missing_api_key" },
        };
      }

      const estimatedCNY = Math.round(modelInfo.costCNYPerChar * text.length * 100) / 100;
      const budget = checkBudget(estimatedCNY);
      if (!budget.allowed) {
        return {
          content: [{ type: "text", text: budgetExceededMessage("tts_gen", estimatedCNY, budget) }],
          details: { status: "budget_exceeded", estimatedCNY, chars: text.length, ...budget },
        };
      }

      const startMs = Date.now();
      let audioBuffer: Buffer;
      try {
        audioBuffer = await synthesize({
          apiKey,
          model: modelInfo.model,
          voice,
          text,
          format,
          sampleRate,
          volume,
          rate,
          pitch,
        });
      } catch (err) {
        return {
          content: [{ type: "text", text: `TTS failed: ${formatError(err)}` }],
          details: { error: "tts_failed", model: modelId },
        };
      }

      const elapsedMs = Date.now() - startMs;
      recordCost("tts_gen", modelId, estimatedCNY);

      const workspaceDir = normalizeWorkspaceDir(options?.workspaceDir);
      const outDir = getMediaOutDir(workspaceDir, "audio");

      const ts = Date.now();
      const filename = `tts-${voice}-${ts}.${format}`;
      const destPath = path.join(outDir, filename);
      await fs.mkdir(path.dirname(destPath), { recursive: true });
      await fs.writeFile(destPath, audioBuffer);

      // Upload to COS for public URL (avoids localRoots restrictions on Telegram delivery)
      let publicUrl: string | undefined;
      if (isCosConfigured()) {
        try {
          publicUrl = await uploadFileToCos(destPath, "tts");
        } catch {
          // COS upload failed; fall back to local path
        }
      }

      const sizeKB = (audioBuffer.length / 1024).toFixed(1);
      const charCount = text.length;
      const fileRef = publicUrl ?? destPath;
      const summary = [
        `Generated ${format.toUpperCase()} audio in ${(elapsedMs / 1000).toFixed(1)}s`,
        `Model: ${modelId} | Voice: ${voice} | ${charCount} chars | ${sizeKB} KB`,
        `Cost: ${modelInfo.cost} x ${charCount} chars`,
        "",
        `File: ${fileRef}`,
      ].join("\n");

      return {
        content: [{ type: "text", text: summary }],
        details: {
          model: modelId,
          voice,
          format,
          charCount,
          sizeBytes: audioBuffer.length,
          elapsedMs,
          path: fileRef,
          localPath: destPath,
        },
      };
    },
  };
}
