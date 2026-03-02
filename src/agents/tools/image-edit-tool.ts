import * as fs from "node:fs/promises";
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
import { checkBudget, recordCost, budgetExceededMessage } from "./media-cost-tracker.js";

type EditFunction =
  | "stylization_all"
  | "stylization_local"
  | "description_edit"
  | "remove_watermark"
  | "expand"
  | "super_resolution"
  | "colorization";

type ApiStyle = "v21" | "v25" | "v26";

type ModelInfo = {
  model: string;
  label: string;
  costPerImage: string;
  costCNY: number;
  apiStyle: ApiStyle;
  functions: EditFunction[];
};

const MODELS: Record<string, ModelInfo> = {
  "wan2.6-image": {
    model: "wan2.6-image",
    label: "万象 2.6 Image (latest, sync, multi-image, text+image mixed)",
    costPerImage: "0.20 CNY",
    costCNY: 0.2,
    apiStyle: "v26",
    functions: ["description_edit", "stylization_all", "stylization_local"],
  },
  "wan2.5-i2i-preview": {
    model: "wan2.5-i2i-preview",
    label: "万象 2.5 I2I Preview (multi-image input 1-3, cheap)",
    costPerImage: "~0.05 CNY",
    costCNY: 0.05,
    apiStyle: "v25",
    functions: [
      "description_edit",
      "stylization_all",
      "stylization_local",
      "remove_watermark",
      "expand",
      "super_resolution",
      "colorization",
    ],
  },
};

const DEFAULT_MODEL = "wan2.6-image";

const FUNCTION_DESCRIPTIONS: Record<EditFunction, string> = {
  stylization_all: "Global style transfer (e.g. 'convert to watercolor')",
  stylization_local: "Local style transfer (change style of specific objects)",
  description_edit: "Instruction edit (e.g. 'change hair to red')",
  remove_watermark: "Remove text/watermarks from image",
  expand: "Outpainting / extend image borders",
  super_resolution: "Upscale / enhance image resolution",
  colorization: "Colorize B&W or grayscale images",
};

type TaskResponse = {
  output: {
    task_id?: string;
    task_status?: string;
    results?: Array<{ url?: string }>;
  };
  request_id: string;
  message?: string;
  code?: string;
};

async function resolveImageInput(imagePath: string): Promise<string> {
  // URL passthrough
  if (/^https?:\/\//i.test(imagePath)) {
    return imagePath;
  }
  if (/^data:/i.test(imagePath)) {
    return imagePath;
  }

  // Local file -> base64
  const resolved = imagePath.startsWith("~")
    ? imagePath.replace("~", process.env.HOME ?? "")
    : imagePath;
  const buf = await fs.readFile(resolved);
  const ext = path.extname(resolved).toLowerCase().replace(".", "");
  const mime = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg";
  return `data:${mime};base64,${buf.toString("base64")}`;
}

// wan2.6-image: multimodal chat-style sync API
async function editImageV26(params: {
  apiKey: string;
  prompt: string;
  images: string[];
  count: number;
}): Promise<string[]> {
  type V26Response = {
    output?: {
      choices?: Array<{
        message?: { content?: Array<{ image?: string; text?: string }> };
      }>;
    };
    code?: string;
    message?: string;
  };

  const content: Array<{ text?: string; image?: string }> = [{ text: params.prompt }];
  for (const img of params.images) {
    content.push({ image: img });
  }

  const body = {
    model: "wan2.6-image",
    input: {
      messages: [{ role: "user", content }],
    },
    parameters: {
      n: params.count,
      prompt_extend: false,
      watermark: false,
      enable_interleave: false,
      size: "1280*1280",
    },
  };

  const resp = await httpJson<V26Response>(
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
    throw new Error(`wan2.6 error: ${resp.code} - ${resp.message ?? ""}`);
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
    throw new Error("wan2.6 returned no images");
  }
  return urls;
}

// wan2.5-i2i-preview: async image2image API using function + base_image_url format
// Reference: https://help.aliyun.com/zh/model-studio/wan2-5-image-edit-api-reference
async function editImageV25(params: {
  apiKey: string;
  editFunction: string;
  prompt: string;
  baseImage: string;
  count: number;
}): Promise<string[]> {
  const headers = {
    Authorization: `Bearer ${params.apiKey}`,
    "Content-Type": "application/json",
    "X-DashScope-Async": "enable",
  };

  const body = {
    model: "wan2.5-i2i-preview",
    input: {
      function: params.editFunction,
      prompt: params.prompt,
      base_image_url: params.baseImage,
    },
    parameters: { n: params.count },
  };

  const submit = await httpJson<TaskResponse>(
    `${DASHSCOPE_BASE}/services/aigc/image2image/image-synthesis`,
    { method: "POST", headers, body },
  );

  const taskId = submit.output?.task_id;
  if (!taskId) {
    throw new Error(`Submit failed: ${submit.message ?? submit.code ?? JSON.stringify(submit)}`);
  }

  return pollDashScopeTask(params.apiKey, taskId, {
    maxWaitMs: 180_000,
    intervalMs: 3_000,
  });
}

function listFunctionsText(): string {
  const lines = ["## Available Image Edit Models\n"];
  for (const [id, m] of Object.entries(MODELS)) {
    const isDefault = id === DEFAULT_MODEL ? " (default)" : "";
    lines.push(`**${id}**${isDefault} — ${m.label} | cost: ${m.costPerImage}/image`);
    lines.push(`  Supported functions: ${m.functions.join(", ")}`);
    lines.push("");
  }
  lines.push("## Edit Functions\n");
  for (const [fn, desc] of Object.entries(FUNCTION_DESCRIPTIONS)) {
    lines.push(`  ${fn}: ${desc}`);
  }
  lines.push("");
  lines.push(
    "Note: wan2.6-image uses natural language prompts with multi-image input (chat-style, sync). wan2.5-i2i-preview supports 1-3 images (async, cheapest).",
  );
  return lines.join("\n");
}

export function createImageEditTool(options?: { workspaceDir?: string }): AnyAgentTool {
  return {
    name: "image_edit",
    label: "Image Edit",
    description: [
      "Edit images using AI: style transfer, instruction edit, remove watermark,",
      "outpaint, upscale, colorize.",
      "Models: wan2.6-image (latest, sync), wan2.5-i2i-preview (multi-image, cheap).",
      "Use action 'list_functions' to see all models, functions and costs.",
      "Requires a base image (path or URL) and a prompt describing the edit.",
    ].join(" "),
    parameters: Type.Object({
      action: Type.String({
        description:
          "Action: 'edit' to perform editing, 'list_functions' to see available edit types.",
      }),
      edit_function: Type.Optional(
        Type.String({
          description: `Edit type: ${Object.keys(FUNCTION_DESCRIPTIONS).join(", ")}`,
        }),
      ),
      prompt: Type.Optional(
        Type.String({
          description:
            "Edit instruction (e.g. 'change hair to red', 'convert to watercolor style').",
        }),
      ),
      base_image: Type.Optional(
        Type.String({ description: "Source image: file path or URL (required for edit)." }),
      ),
      mask_image: Type.Optional(
        Type.String({
          description: "Mask image for local repaint (white=edit area). Path or URL.",
        }),
      ),
      model: Type.Optional(Type.String({ description: `Model id. Default: ${DEFAULT_MODEL}` })),
      count: Type.Optional(Type.Number({ description: "Number of results (1-4). Default: 1." })),
    }),
    async execute(_toolCallId, args) {
      const record = args && typeof args === "object" ? (args as Record<string, unknown>) : {};
      const action = typeof record.action === "string" ? record.action.trim() : "edit";

      if (action === "list_functions") {
        return {
          content: [{ type: "text", text: listFunctionsText() }],
          details: { functions: FUNCTION_DESCRIPTIONS, models: MODELS },
        };
      }

      if (action !== "edit") {
        return {
          content: [
            { type: "text", text: `Unknown action: ${action}. Use 'edit' or 'list_functions'.` },
          ],
          details: { error: "unknown_action" },
        };
      }

      const editFunction =
        typeof record.edit_function === "string" ? record.edit_function.trim() : "";
      if (!editFunction || !(editFunction in FUNCTION_DESCRIPTIONS)) {
        return {
          content: [
            {
              type: "text",
              text: `Invalid or missing edit_function: "${editFunction}".\n\n${listFunctionsText()}`,
            },
          ],
          details: { error: "invalid_function" },
        };
      }

      const prompt = typeof record.prompt === "string" ? record.prompt.trim() : "";
      if (!prompt) {
        return {
          content: [{ type: "text", text: "prompt is required for image editing." }],
          details: { error: "missing_prompt" },
        };
      }

      const baseImageRaw = typeof record.base_image === "string" ? record.base_image.trim() : "";
      if (!baseImageRaw) {
        return {
          content: [{ type: "text", text: "base_image (path or URL) is required." }],
          details: { error: "missing_base_image" },
        };
      }

      const maskImageRaw = typeof record.mask_image === "string" ? record.mask_image.trim() : "";
      const modelId = typeof record.model === "string" ? record.model.trim() : DEFAULT_MODEL;
      const modelInfo = MODELS[modelId];
      if (!modelInfo) {
        return {
          content: [
            {
              type: "text",
              text: `Unknown model: ${modelId}. Available: ${Object.keys(MODELS).join(", ")}`,
            },
          ],
          details: { error: "unknown_model" },
        };
      }

      const count =
        typeof record.count === "number" ? Math.min(Math.max(Math.floor(record.count), 1), 4) : 1;

      const apiKey = resolveDashScopeApiKey();
      if (!apiKey) {
        return {
          content: [
            { type: "text", text: "No API key. Set DASHSCOPE_API_KEY environment variable." },
          ],
          details: { error: "missing_api_key" },
        };
      }

      let baseImage: string;
      let maskImage: string | undefined;
      try {
        baseImage = await resolveImageInput(baseImageRaw);
        if (maskImageRaw) {
          maskImage = await resolveImageInput(maskImageRaw);
        }
      } catch (err) {
        return {
          content: [{ type: "text", text: `Failed to load image: ${formatError(err)}` }],
          details: { error: "image_load_failed" },
        };
      }

      const estimatedCNY = modelInfo.costCNY * count;
      const budget = checkBudget(estimatedCNY);
      if (!budget.allowed) {
        return {
          content: [
            { type: "text", text: budgetExceededMessage("image_edit", estimatedCNY, budget) },
          ],
          details: { status: "budget_exceeded", estimatedCNY, ...budget },
        };
      }

      const startMs = Date.now();
      let resultUrls: string[];
      try {
        if (modelInfo.apiStyle === "v26") {
          resultUrls = await editImageV26({
            apiKey,
            prompt,
            images: [baseImage, ...(maskImage ? [maskImage] : [])],
            count,
          });
        } else {
          resultUrls = await editImageV25({
            apiKey,
            editFunction,
            prompt,
            baseImage,
            count,
          });
        }
      } catch (err) {
        return {
          content: [{ type: "text", text: `Image edit failed: ${formatError(err)}` }],
          details: { error: "edit_failed", model: modelId, editFunction },
        };
      }

      const elapsedMs = Date.now() - startMs;
      recordCost("image_edit", modelId, estimatedCNY);

      const workspaceDir = normalizeWorkspaceDir(options?.workspaceDir);
      const outDir = getMediaOutDir(workspaceDir, "edited");

      const savedPaths: string[] = [];
      const publicUrls: string[] = [];
      const cosAvailable = isCosConfigured();
      for (let i = 0; i < resultUrls.length; i++) {
        const ts = Date.now();
        const filename = `edit-${editFunction}-${ts}-${i}.png`;
        const destPath = path.join(outDir, filename);
        try {
          await downloadMedia(resultUrls[i], destPath);
          savedPaths.push(destPath);
          if (cosAvailable) {
            try {
              publicUrls.push(await uploadFileToCos(destPath, "images"));
            } catch {
              publicUrls.push(resultUrls[i]);
            }
          } else {
            publicUrls.push(resultUrls[i]);
          }
        } catch {
          savedPaths.push(resultUrls[i]);
          publicUrls.push(resultUrls[i]);
        }
      }

      const refs = publicUrls.length > 0 ? publicUrls : savedPaths;
      const costEstimate = `${count} x ${modelInfo.costPerImage}`;
      const summary = [
        `Edited ${refs.length} image(s) in ${(elapsedMs / 1000).toFixed(1)}s`,
        `Function: ${editFunction} — ${FUNCTION_DESCRIPTIONS[editFunction as EditFunction]}`,
        `Model: ${modelId} | Cost: ${costEstimate}`,
        "",
        "Files:",
        ...refs.map((p, i) => `  ${i + 1}. ${p}`),
      ].join("\n");

      return {
        content: [{ type: "text", text: summary }],
        details: {
          model: modelId,
          editFunction,
          count: refs.length,
          costEstimate,
          elapsedMs,
          paths: refs,
          urls: resultUrls,
        },
      };
    },
  };
}
