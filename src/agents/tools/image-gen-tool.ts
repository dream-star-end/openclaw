import * as path from "node:path";
import { Type } from "@sinclair/typebox";
import { normalizeWorkspaceDir } from "../workspace-dir.js";
import type { AnyAgentTool } from "./common.js";
import { uploadFileToCos, isCosConfigured } from "./cos-upload.js";
import {
  DASHSCOPE_BASE,
  httpJson,
  downloadMedia,
  getMediaOutDir,
  formatError,
} from "./dashscope-shared.js";
import { checkBudget, recordCost, budgetExceededMessage } from "./media-cost-tracker.js";

type ImageGenProvider = "dashscope" | "openai";

type ModelInfo = {
  provider: ImageGenProvider;
  model: string;
  label: string;
  costPerImage: string;
  costCNY: number;
  sizes: string[];
  defaultSize: string;
  maxN: number;
};

const MODELS: Record<string, ModelInfo> = {
  "wan2.6-t2i": {
    provider: "dashscope",
    model: "wan2.6-t2i",
    label: "万象 2.6 (latest, supports text rendering, sync API)",
    costPerImage: "0.20 CNY",
    costCNY: 0.2,
    sizes: ["1280*1280", "1024*1024", "720*1280", "1280*720", "1440*720"],
    defaultSize: "1280*1280",
    maxN: 4,
  },
  "qwen-image-max": {
    provider: "dashscope",
    model: "qwen-image-max",
    label: "千问 Image Max (best for Chinese/English text in images)",
    costPerImage: "~0.20 CNY",
    costCNY: 0.2,
    sizes: ["1664*928", "928*1664", "1328*1328", "1472*1104", "1104*1472"],
    defaultSize: "1328*1328",
    maxN: 1,
  },
  "dall-e-3": {
    provider: "openai",
    model: "dall-e-3",
    label: "DALL-E 3 (OpenAI, English prompts)",
    costPerImage: "$0.04-0.12 USD",
    costCNY: 0.8,
    sizes: ["1024x1024", "1024x1792", "1792x1024"],
    defaultSize: "1024x1024",
    maxN: 1,
  },
};

const DEFAULT_MODEL = "wan2.6-t2i";

function resolveApiKey(provider: ImageGenProvider): string | undefined {
  if (provider === "dashscope") {
    return (
      process.env.DASHSCOPE_API_KEY ??
      process.env.BAILIAN_API_KEY ??
      process.env.ALIBABA_CLOUD_API_KEY
    );
  }
  if (provider === "openai") {
    return process.env.OPENAI_API_KEY;
  }
  return undefined;
}

// wan2.6-t2i and qwen-image-max both use the multimodal-generation endpoint (sync)
// Reference: https://help.aliyun.com/zh/model-studio/wan-image-generation-api-reference
// Reference: https://help.aliyun.com/zh/model-studio/qwen-image-api
type MultimodalResponse = {
  output?: {
    choices?: Array<{
      message?: { content?: Array<{ image?: string; text?: string }> };
    }>;
  };
  code?: string;
  message?: string;
  request_id?: string;
};

async function generateDashScope(params: {
  apiKey: string;
  model: string;
  prompt: string;
  negativePrompt?: string;
  size: string;
  count: number;
}): Promise<string[]> {
  const body = {
    model: params.model,
    input: {
      messages: [
        {
          role: "user",
          content: [{ text: params.prompt }],
        },
      ],
    },
    parameters: {
      size: params.size,
      n: params.count,
      prompt_extend: false,
      watermark: false,
      ...(params.negativePrompt ? { negative_prompt: params.negativePrompt } : {}),
    },
  };

  const resp = await httpJson<MultimodalResponse>(
    `${DASHSCOPE_BASE}/services/aigc/multimodal-generation/generation`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        "Content-Type": "application/json",
      },
      body,
    },
  );

  if (resp.code && resp.code !== "SUCCESS") {
    throw new Error(`DashScope error: ${resp.code} - ${resp.message ?? ""}`);
  }

  const urls: string[] = [];
  for (const choice of resp.output?.choices ?? []) {
    for (const item of choice.message?.content ?? []) {
      if (item.image) {
        urls.push(item.image);
      }
    }
  }
  if (urls.length === 0) {
    throw new Error(
      `DashScope returned no images. Response: ${JSON.stringify(resp).slice(0, 300)}`,
    );
  }
  return urls;
}

async function generateOpenAI(params: {
  apiKey: string;
  prompt: string;
  size: string;
  count: number;
  quality?: string;
}): Promise<string[]> {
  type DalleResponse = { data: Array<{ url: string }> };

  const resp = await httpJson<DalleResponse>("https://api.openai.com/v1/images/generations", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.apiKey}`,
      "Content-Type": "application/json",
    },
    body: {
      model: "dall-e-3",
      prompt: params.prompt,
      size: params.size,
      quality: params.quality ?? "standard",
      n: params.count,
    },
  });
  return resp.data.map((d) => d.url);
}

function listModelsText(): string {
  const lines = ["Available models:"];
  for (const [id, info] of Object.entries(MODELS)) {
    lines.push(
      `  ${id}: ${info.label} | cost: ${info.costPerImage} | sizes: ${info.sizes.join(", ")}`,
    );
  }
  return lines.join("\n");
}

export function createImageGenTool(options?: { workspaceDir?: string }): AnyAgentTool {
  const description = [
    "Generate images from text prompts using AI models.",
    "Set action to 'list_models' to see available models and costs.",
    "Set action to 'generate' to create images.",
    `Default model: ${DEFAULT_MODEL} (${MODELS[DEFAULT_MODEL].label}).`,
  ].join(" ");

  return {
    name: "image_gen",
    label: "Image Generation",
    description,
    parameters: Type.Object({
      action: Type.String({
        description:
          "Action: 'generate' to create images, 'list_models' to see available models and pricing.",
      }),
      prompt: Type.Optional(
        Type.String({ description: "Image description prompt (required for generate)." }),
      ),
      negative_prompt: Type.Optional(
        Type.String({ description: "What to avoid in the image (DashScope only)." }),
      ),
      model: Type.Optional(
        Type.String({
          description: `Model id. Options: ${Object.keys(MODELS).join(", ")}. Default: ${DEFAULT_MODEL}`,
        }),
      ),
      size: Type.Optional(
        Type.String({ description: "Image size (e.g. 1024*1024). Default depends on model." }),
      ),
      count: Type.Optional(
        Type.Number({ description: "Number of images to generate (1-4). Default: 1." }),
      ),
      quality: Type.Optional(
        Type.String({
          description: "Quality for DALL-E 3: 'standard' or 'hd'. Default: standard.",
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
          content: [{ type: "text", text: "prompt is required for image generation." }],
          details: { error: "missing_prompt" },
        };
      }

      const modelId = typeof record.model === "string" ? record.model.trim() : DEFAULT_MODEL;
      const modelInfo = MODELS[modelId];
      if (!modelInfo) {
        return {
          content: [
            {
              type: "text",
              text: `Unknown model: ${modelId}.\n\n${listModelsText()}`,
            },
          ],
          details: { error: "unknown_model" },
        };
      }

      const maxN = modelInfo.maxN;
      const count =
        typeof record.count === "number"
          ? Math.min(Math.max(Math.floor(record.count), 1), maxN)
          : 1;
      const size = typeof record.size === "string" ? record.size.trim() : modelInfo.defaultSize;
      const negativePrompt =
        typeof record.negative_prompt === "string" ? record.negative_prompt.trim() : undefined;
      const quality = typeof record.quality === "string" ? record.quality.trim() : undefined;

      const apiKey = resolveApiKey(modelInfo.provider);
      if (!apiKey) {
        const envHint = modelInfo.provider === "dashscope" ? "DASHSCOPE_API_KEY" : "OPENAI_API_KEY";
        return {
          content: [
            {
              type: "text",
              text: `No API key for ${modelInfo.provider}. Set ${envHint} environment variable.`,
            },
          ],
          details: { error: "missing_api_key" },
        };
      }

      const estimatedCNY = modelInfo.costCNY * count;
      const budget = checkBudget(estimatedCNY);
      if (!budget.allowed) {
        return {
          content: [
            { type: "text", text: budgetExceededMessage("image_gen", estimatedCNY, budget) },
          ],
          details: { status: "budget_exceeded", estimatedCNY, ...budget },
        };
      }

      const costEstimate = `${count} image(s) x ${modelInfo.costPerImage} = ~${estimatedCNY.toFixed(2)} CNY`;

      const startMs = Date.now();
      let imageUrls: string[];
      try {
        if (modelInfo.provider === "dashscope") {
          imageUrls = await generateDashScope({
            apiKey,
            model: modelInfo.model,
            prompt,
            negativePrompt,
            size,
            count,
          });
        } else {
          imageUrls = await generateOpenAI({
            apiKey,
            prompt,
            size,
            count,
            quality,
          });
        }
      } catch (err) {
        return {
          content: [
            {
              type: "text",
              text: `Image generation failed: ${formatError(err)}`,
            },
          ],
          details: { error: "generation_failed", model: modelId, provider: modelInfo.provider },
        };
      }

      const elapsedMs = Date.now() - startMs;
      recordCost("image_gen", modelId, estimatedCNY);

      const workspaceDir = normalizeWorkspaceDir(options?.workspaceDir);
      const outDir = getMediaOutDir(workspaceDir, "generated");

      const savedPaths: string[] = [];
      const publicUrls: string[] = [];
      const cosAvailable = isCosConfigured();
      for (let i = 0; i < imageUrls.length; i++) {
        const ts = Date.now();
        const filename = `img-${ts}-${i}.png`;
        const destPath = path.join(outDir, filename);
        try {
          await downloadMedia(imageUrls[i], destPath);
          savedPaths.push(destPath);
          if (cosAvailable) {
            try {
              publicUrls.push(await uploadFileToCos(destPath, "images"));
            } catch {
              publicUrls.push(imageUrls[i]);
            }
          } else {
            publicUrls.push(imageUrls[i]);
          }
        } catch {
          savedPaths.push(imageUrls[i]);
          publicUrls.push(imageUrls[i]);
        }
      }

      const refs = publicUrls.length > 0 ? publicUrls : savedPaths;
      const summary = [
        `Generated ${refs.length} image(s) in ${(elapsedMs / 1000).toFixed(1)}s`,
        `Model: ${modelId} (${modelInfo.label})`,
        `Size: ${size}`,
        `Cost: ${costEstimate}`,
        "",
        "Files:",
        ...refs.map((p, i) => `  ${i + 1}. ${p}`),
      ].join("\n");

      return {
        content: [{ type: "text", text: summary }],
        details: {
          model: modelId,
          provider: modelInfo.provider,
          size,
          count: refs.length,
          costEstimate: modelInfo.costPerImage,
          elapsedMs,
          paths: refs,
          urls: imageUrls,
        },
      };
    },
  };
}
