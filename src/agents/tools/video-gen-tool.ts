import * as path from "node:path";
import { Type } from "@sinclair/typebox";
import { normalizeWorkspaceDir } from "../workspace-dir.js";
import type { AnyAgentTool } from "./common.js";
import { uploadFileToCos, isCosConfigured } from "./cos-upload.js";
import {
  DASHSCOPE_BASE,
  resolveDashScopeApiKey,
  httpJson,
  downloadMedia,
  pollDashScopeTask,
  getMediaOutDir,
  formatError,
} from "./dashscope-shared.js";
import { recordCost } from "./media-cost-tracker.js";

const VIDEO_ENDPOINT = `${DASHSCOPE_BASE}/services/aigc/video-generation/video-synthesis`;

type VideoMode = "t2v" | "i2v" | "r2v";

type ModelInfo = {
  model: string;
  label: string;
  mode: VideoMode;
  cost: string;
  durations: number[];
  defaultDuration: number;
  resolutions: string[];
  defaultResolution: string;
};

const MODELS: Record<string, ModelInfo> = {
  "wan2.6-t2v": {
    model: "wan2.6-t2v",
    label: "万象 2.6 文生视频 (latest, multi-shot, audio sync)",
    mode: "t2v",
    cost: "720P: 0.60 CNY/s, 1080P: 1.00 CNY/s",
    durations: [2, 3, 4, 5, 6, 7, 8, 9, 10, 15],
    defaultDuration: 5,
    resolutions: ["720P", "1080P"],
    defaultResolution: "1080P",
  },
  "wan2.6-i2v-flash": {
    model: "wan2.6-i2v-flash",
    label: "万象 2.6 图生视频 (image+prompt → video, multi-shot)",
    mode: "i2v",
    cost: "720P: 0.60 CNY/s, 1080P: 1.00 CNY/s",
    durations: [5, 10, 15],
    defaultDuration: 5,
    resolutions: ["720P", "1080P"],
    defaultResolution: "720P",
  },
  "wan2.6-r2v-flash": {
    model: "wan2.6-r2v-flash",
    label: "万象 2.6 参考生视频 (reference images/videos → new video, multi-character)",
    mode: "r2v",
    cost: "720P: 0.60 CNY/s, 1080P: 1.00 CNY/s",
    durations: [5, 10, 15],
    defaultDuration: 5,
    resolutions: ["720P", "1080P"],
    defaultResolution: "720P",
  },
};

const DEFAULT_MODEL = "wan2.6-t2v";

// Official resolution mappings
const RESOLUTION_MAP: Record<string, string> = {
  "480P": "832*480",
  "720P": "1280*720",
  "1080P": "1920*1080",
};

type TaskResponse = {
  output: {
    task_id: string;
    task_status: string;
    video_url?: string;
    results?: Array<{ url: string }>;
  };
  request_id: string;
  message?: string;
};

async function generateVideo(params: {
  apiKey: string;
  model: string;
  mode: VideoMode;
  prompt: string;
  imgUrl?: string;
  referenceUrls?: string[];
  audioUrl?: string;
  duration: number;
  resolution: string;
  shotType?: string;
}): Promise<string> {
  const headers = {
    Authorization: `Bearer ${params.apiKey}`,
    "Content-Type": "application/json",
    "X-DashScope-Async": "enable",
  };

  const size = RESOLUTION_MAP[params.resolution] ?? params.resolution;

  const input: Record<string, unknown> = { prompt: params.prompt };

  if (params.mode === "i2v" && params.imgUrl) {
    input.img_url = params.imgUrl;
  }
  if (params.mode === "r2v" && params.referenceUrls?.length) {
    input.reference_urls = params.referenceUrls;
  }
  if (params.audioUrl) {
    input.audio_url = params.audioUrl;
  }

  const parameters: Record<string, unknown> = {
    duration: params.duration,
    prompt_extend: true,
  };

  parameters.size = size;

  if (params.shotType) {
    parameters.shot_type = params.shotType;
  }

  const body = { model: params.model, input, parameters };

  const submit = await httpJson<TaskResponse>(VIDEO_ENDPOINT, {
    method: "POST",
    headers,
    body,
  });

  const taskId = submit.output?.task_id;
  if (!taskId) {
    throw new Error(`Submit failed: ${submit.message ?? JSON.stringify(submit)}`);
  }

  const urls = await pollDashScopeTask(params.apiKey, taskId, {
    maxWaitMs: 360_000,
    intervalMs: 5_000,
  });
  const url = urls[0];
  if (!url) {
    throw new Error("Video generation succeeded but no URL returned");
  }
  return url;
}

function listModelsText(): string {
  const lines = ["## Available Video Models\n"];
  for (const [id, info] of Object.entries(MODELS)) {
    const isDefault = id === DEFAULT_MODEL ? " (default)" : "";
    const modeLabel =
      info.mode === "t2v" ? "文生视频" : info.mode === "i2v" ? "图生视频" : "参考生视频";
    lines.push(
      `**${id}**${isDefault} [${modeLabel}] — ${info.label}`,
      `  cost: ${info.cost} | durations: ${info.durations.join(",")}s | resolutions: ${info.resolutions.join(", ")}`,
      "",
    );
  }
  lines.push("## Usage");
  lines.push("- t2v (text-to-video): provide `prompt` only");
  lines.push("- i2v (image-to-video): provide `prompt` + `img_url` (first frame image)");
  lines.push(
    "- r2v (reference-to-video): provide `prompt` + `reference_urls` (up to 5 images/videos, reference as character1..5 in prompt)",
  );
  lines.push("- All modes support optional `audio_url` for custom audio");
  return lines.join("\n");
}

export function createVideoGenTool(options?: { workspaceDir?: string }): AnyAgentTool {
  return {
    name: "video_gen",
    label: "Video Generation",
    description: [
      "Generate videos using AI. Modes: text-to-video (t2v), image-to-video (i2v), reference-to-video (r2v).",
      "IMPORTANT: Video generation is expensive. You MUST first call with confirmed=false (or omit) to show cost estimate,",
      "then ONLY call with confirmed=true AFTER the user explicitly approves. NEVER set confirmed=true without user approval.",
      "Use action 'list_models' to see models and costs.",
      `Default model: ${DEFAULT_MODEL}.`,
    ].join(" "),
    parameters: Type.Object({
      action: Type.String({
        description: "Action: 'generate' or 'list_models'.",
      }),
      prompt: Type.Optional(
        Type.String({ description: "Video description prompt (required for generate)." }),
      ),
      model: Type.Optional(
        Type.String({
          description: `Model id. Options: ${Object.keys(MODELS).join(", ")}. Default: ${DEFAULT_MODEL}`,
        }),
      ),
      img_url: Type.Optional(
        Type.String({
          description:
            "First frame image URL (for i2v mode). Supports JPEG/PNG/WEBP, 360-2000px, ≤10MB.",
        }),
      ),
      reference_urls: Type.Optional(
        Type.Array(Type.String(), {
          description:
            "Reference image/video URLs for r2v mode (up to 5). Referenced as character1..5 in prompt.",
        }),
      ),
      audio_url: Type.Optional(
        Type.String({
          description:
            "Custom audio URL (wav/mp3, 3-30s, ≤15MB). If omitted, auto-generates audio.",
        }),
      ),
      duration: Type.Optional(
        Type.Number({ description: "Video duration in seconds. Default depends on model." }),
      ),
      resolution: Type.Optional(
        Type.String({ description: "Video resolution: 720P or 1080P. Default depends on model." }),
      ),
      shot_type: Type.Optional(
        Type.String({
          description: "Shot type: 'single' or 'multi' (multi-shot narrative). Default: single.",
        }),
      ),
      confirmed: Type.Optional(
        Type.Boolean({
          description:
            "REQUIRED: Set to true ONLY after the user explicitly approves the cost. Default: false.",
        }),
      ),
    }),
    async execute(_toolCallId, args) {
      const record = args && typeof args === "object" ? (args as Record<string, unknown>) : {};
      const action = typeof record.action === "string" ? record.action.trim() : "generate";

      if (action === "list_models") {
        return {
          content: [{ type: "text", text: listModelsText() }],
          details: { models: MODELS },
        };
      }

      if (action !== "generate") {
        return {
          content: [
            { type: "text", text: `Unknown action: ${action}. Use 'generate' or 'list_models'.` },
          ],
          details: { error: "unknown_action" },
        };
      }

      const prompt = typeof record.prompt === "string" ? record.prompt.trim() : "";
      if (!prompt) {
        return {
          content: [{ type: "text", text: "prompt is required for video generation." }],
          details: { error: "missing_prompt" },
        };
      }

      // Auto-select model based on input
      let modelId = typeof record.model === "string" ? record.model.trim() : "";
      const imgUrl = typeof record.img_url === "string" ? record.img_url.trim() : "";
      const referenceUrls = Array.isArray(record.reference_urls)
        ? (record.reference_urls as string[]).filter((u) => typeof u === "string" && u.trim())
        : [];
      const audioUrl = typeof record.audio_url === "string" ? record.audio_url.trim() : "";

      if (!modelId) {
        if (referenceUrls.length > 0) {
          modelId = "wan2.6-r2v-flash";
        } else if (imgUrl) {
          modelId = "wan2.6-i2v-flash";
        } else {
          modelId = DEFAULT_MODEL;
        }
      }

      const modelInfo = MODELS[modelId];
      if (!modelInfo) {
        return {
          content: [{ type: "text", text: `Unknown model: ${modelId}.\n\n${listModelsText()}` }],
          details: { error: "unknown_model" },
        };
      }

      if (modelInfo.mode === "i2v" && !imgUrl) {
        return {
          content: [
            { type: "text", text: `Model ${modelId} requires img_url (first frame image URL).` },
          ],
          details: { error: "missing_img_url" },
        };
      }
      if (modelInfo.mode === "r2v" && referenceUrls.length === 0) {
        return {
          content: [
            {
              type: "text",
              text: `Model ${modelId} requires reference_urls (array of image/video URLs, up to 5).`,
            },
          ],
          details: { error: "missing_reference_urls" },
        };
      }

      const duration =
        typeof record.duration === "number"
          ? Math.max(
              Math.min(Math.floor(record.duration), Math.max(...modelInfo.durations)),
              Math.min(...modelInfo.durations),
            )
          : modelInfo.defaultDuration;
      const resolution =
        typeof record.resolution === "string"
          ? record.resolution.trim()
          : modelInfo.defaultResolution;
      const shotType = typeof record.shot_type === "string" ? record.shot_type.trim() : undefined;

      const apiKey = resolveDashScopeApiKey();
      if (!apiKey) {
        return {
          content: [
            { type: "text", text: "No API key. Set DASHSCOPE_API_KEY environment variable." },
          ],
          details: { error: "missing_api_key" },
        };
      }

      const modeLabel =
        modelInfo.mode === "t2v"
          ? "文生视频"
          : modelInfo.mode === "i2v"
            ? "图生视频"
            : "参考生视频";

      // Estimate cost: per-second pricing x duration
      const perSecondCNY = resolution === "1080P" ? 1.0 : 0.6;
      const estimatedCNY = perSecondCNY * duration;
      const costEstimate = `${duration}s x ${perSecondCNY.toFixed(2)} CNY/s = ${estimatedCNY.toFixed(2)} CNY`;

      // Authorization gate: must have explicit user confirmation
      const confirmed = record.confirmed === true;
      if (!confirmed) {
        const previewMsg = [
          `⚠️ 视频生成需要用户授权`,
          "",
          `模式：${modeLabel}`,
          `模型：${modelId}`,
          `时长：${duration}s | 分辨率：${resolution}`,
          `预估费用：${costEstimate}`,
          "",
          `请向用户展示以上信息并征得同意后，再次调用本工具并设置 confirmed=true。`,
        ].join("\n");
        return {
          content: [{ type: "text", text: previewMsg }],
          details: {
            status: "awaiting_confirmation",
            model: modelId,
            mode: modelInfo.mode,
            duration,
            resolution,
            estimatedCNY,
          },
        };
      }

      const startMs = Date.now();
      let videoUrl: string;
      try {
        videoUrl = await generateVideo({
          apiKey,
          model: modelInfo.model,
          mode: modelInfo.mode,
          prompt,
          imgUrl: imgUrl || undefined,
          referenceUrls: referenceUrls.length > 0 ? referenceUrls : undefined,
          audioUrl: audioUrl || undefined,
          duration,
          resolution,
          shotType,
        });
      } catch (err) {
        return {
          content: [{ type: "text", text: `Video generation failed: ${formatError(err)}` }],
          details: { error: "generation_failed", model: modelId, mode: modelInfo.mode },
        };
      }

      const elapsedMs = Date.now() - startMs;
      recordCost("video_gen", modelId, estimatedCNY);

      const workspaceDir = normalizeWorkspaceDir(options?.workspaceDir);
      const outDir = getMediaOutDir(workspaceDir, "generated");

      const ts = Date.now();
      const filename = `video-${modelInfo.mode}-${ts}.mp4`;
      const destPath = path.join(outDir, filename);
      let savedPath = videoUrl;
      try {
        await downloadMedia(videoUrl, destPath);
        savedPath = destPath;
      } catch {
        // Keep the URL if download fails
      }

      // Upload to COS for public URL (avoids localRoots restrictions on Telegram delivery)
      let publicUrl = videoUrl;
      if (savedPath === destPath && isCosConfigured()) {
        try {
          publicUrl = await uploadFileToCos(destPath, "videos");
        } catch {
          // Fall back to DashScope URL
        }
      }
      const fileRef = publicUrl !== videoUrl ? publicUrl : savedPath;

      const summary = [
        `Generated ${duration}s ${modeLabel} video in ${(elapsedMs / 1000).toFixed(0)}s`,
        `Model: ${modelId} (${modelInfo.label})`,
        `Resolution: ${resolution}`,
        `Cost estimate: ${costEstimate}`,
        "",
        `File: ${fileRef}`,
      ].join("\n");

      return {
        content: [{ type: "text", text: summary }],
        details: {
          model: modelId,
          mode: modelInfo.mode,
          duration,
          resolution,
          costEstimate,
          elapsedMs,
          path: fileRef,
          localPath: destPath,
          url: videoUrl,
        },
      };
    },
  };
}
