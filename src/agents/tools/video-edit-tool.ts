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

type VaceFunction =
  | "image_reference"
  | "video_repainting"
  | "video_edit"
  | "video_extension"
  | "video_outpainting";

const FUNCTION_DESCRIPTIONS: Record<VaceFunction, string> = {
  image_reference:
    "Multi-image reference: fuse up to 3 reference images (subject/background) into a coherent video",
  video_repainting:
    "Video repainting: extract pose/depth/scribble from source video and regenerate with new style/content",
  video_edit:
    "Local editing: edit a specific region of a video using mask (add/remove/replace elements)",
  video_extension: "Video extension: extend a video clip or image forward/backward to 5s total",
  video_outpainting:
    "Video outpainting: expand the video canvas in any direction (up/down/left/right)",
};

const COST_PER_CALL_CNY = 0.24;

async function submitTask(
  apiKey: string,
  model: string,
  input: Record<string, unknown>,
  parameters: Record<string, unknown>,
): Promise<string> {
  type SubmitResponse = {
    output?: { task_id?: string; task_status?: string };
    code?: string;
    message?: string;
  };
  const data = await httpJson<SubmitResponse>(
    `${DASHSCOPE_BASE}/services/aigc/video-generation/video-synthesis`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "X-DashScope-Async": "enable",
      },
      body: { model, input, parameters },
    },
  );
  if (data.code) {
    throw new Error(`DashScope: ${data.code} - ${data.message}`);
  }
  const taskId = data.output?.task_id;
  if (!taskId) {
    throw new Error("No task_id in response");
  }
  return taskId;
}

function listFunctionsText(): string {
  return Object.entries(FUNCTION_DESCRIPTIONS)
    .map(([k, v]) => `  ${k}: ${v}`)
    .join("\n");
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

async function resolveMediaInputUrl(
  value: unknown,
  fieldName: string,
  keyPrefix: "videos" | "images",
): Promise<string> {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${fieldName} must be a non-empty string.`);
  }
  if (isHttpUrl(value)) {
    return value;
  }

  if (!isCosConfigured()) {
    throw new Error(`${fieldName} is a local path, but COS is not configured.`);
  }

  const localPath = path.resolve(value);
  try {
    await fs.access(localPath);
  } catch {
    throw new Error(`${fieldName} local file not found: ${value}`);
  }
  return uploadFileToCos(localPath, keyPrefix);
}

export function createVideoEditTool(opts?: { workspaceDir?: string }): AnyAgentTool {
  return {
    name: "video_edit",
    label: "video_edit",
    description: [
      "Universal video editing tool powered by wanx2.1-vace-plus.",
      "Supports 5 editing functions:",
      "  image_reference — fuse 1-3 reference images into a video",
      "  video_repainting — re-style a video preserving pose/depth/scribble",
      "  video_edit — locally edit a video region with mask",
      "  video_extension — extend video/image clip to 5 seconds",
      "  video_outpainting — expand video canvas in 4 directions",
      "All functions output 720P, ≤5s, 30fps MP4 (no audio).",
      "Cost: ~0.24 CNY per call. Requires user confirmation (video generation).",
      'Use function="list_functions" to see all functions and parameters.',
    ].join("\n"),
    parameters: Type.Object({
      function: Type.String({
        description:
          'Editing function: "image_reference", "video_repainting", "video_edit", "video_extension", "video_outpainting", or "list_functions"',
      }),
      prompt: Type.Optional(
        Type.String({ description: "Text prompt describing the desired output" }),
      ),
      confirmed: Type.Optional(
        Type.Boolean({
          description:
            "User must confirm before execution. Set true only after user approval. Default false.",
        }),
      ),
      // image_reference
      ref_images_url: Type.Optional(
        Type.Array(Type.String(), {
          description: "[image_reference] 1-3 reference image URLs",
        }),
      ),
      obj_or_bg: Type.Optional(
        Type.Array(Type.String(), {
          description:
            '[image_reference] Mark each ref image as "obj" (subject) or "bg" (background). Same length as ref_images_url.',
        }),
      ),
      size: Type.Optional(
        Type.String({
          description: '[image_reference] Output size, e.g. "1280*720". Default 1280*720.',
        }),
      ),
      // video_repainting
      video_url: Type.Optional(
        Type.String({
          description: "[repainting/edit/extension/outpainting] Input video URL (MP4, ≤50MB, ≤5s)",
        }),
      ),
      control_condition: Type.Optional(
        Type.String({
          description:
            '[video_repainting] Feature extraction mode: "posebodyface", "posebody", "depth", "scribble"',
        }),
      ),
      strength: Type.Optional(
        Type.Number({
          description:
            "[video_repainting] Control strength 0.0-1.0 (default 1.0). Higher = closer to original.",
        }),
      ),
      // video_edit (local editing)
      mask_image_url: Type.Optional(
        Type.String({
          description: "[video_edit] Mask image URL (white=edit region, black=keep)",
        }),
      ),
      mask_video_url: Type.Optional(
        Type.String({
          description: "[video_edit] Mask video URL (alternative to mask_image_url)",
        }),
      ),
      mask_frame_id: Type.Optional(
        Type.Number({
          description: "[video_edit] Frame index the mask corresponds to (default 1)",
        }),
      ),
      mask_type: Type.Optional(
        Type.String({
          description:
            '[video_edit] "tracking" (follows object) or "fixed" (stays in place). Default "tracking".',
        }),
      ),
      expand_ratio: Type.Optional(
        Type.Number({
          description:
            "[video_edit] Mask expansion ratio 0.0-1.0 (default 0.05). Only for tracking mode.",
        }),
      ),
      // video_extension
      first_clip_url: Type.Optional(
        Type.String({ description: "[video_extension] First clip URL (≤3s) — extend forward" }),
      ),
      last_clip_url: Type.Optional(
        Type.String({ description: "[video_extension] Last clip URL (≤3s) — extend backward" }),
      ),
      first_frame_url: Type.Optional(
        Type.String({ description: "[video_extension] First frame image URL — extend forward" }),
      ),
      last_frame_url: Type.Optional(
        Type.String({ description: "[video_extension] Last frame image URL — extend backward" }),
      ),
      // video_outpainting
      top_scale: Type.Optional(
        Type.Number({
          description: "[video_outpainting] Top expansion ratio 1.0-2.0 (default 1.0)",
        }),
      ),
      bottom_scale: Type.Optional(
        Type.Number({
          description: "[video_outpainting] Bottom expansion ratio 1.0-2.0 (default 1.0)",
        }),
      ),
      left_scale: Type.Optional(
        Type.Number({
          description: "[video_outpainting] Left expansion ratio 1.0-2.0 (default 1.0)",
        }),
      ),
      right_scale: Type.Optional(
        Type.Number({
          description: "[video_outpainting] Right expansion ratio 1.0-2.0 (default 1.0)",
        }),
      ),
      // common
      prompt_extend: Type.Optional(
        Type.Boolean({
          description:
            "Enable prompt auto-optimization. Default true for image_reference, false for others.",
        }),
      ),
    }),
    async execute(_toolCallId, args) {
      const input = args && typeof args === "object" ? (args as Record<string, unknown>) : {};
      const fn = typeof input.function === "string" ? input.function : "";

      if (fn === "list_functions") {
        return {
          content: [
            {
              type: "text",
              text: `Available video editing functions (model: wanx2.1-vace-plus):\n\n${listFunctionsText()}\n\nCost: ~0.24 CNY per call\nOutput: 720P, ≤5s, 30fps MP4 (no audio)\nAll require user confirmation (confirmed=true).`,
            },
          ],
          details: { action: "list_functions" },
        };
      }

      if (!FUNCTION_DESCRIPTIONS[fn as VaceFunction]) {
        return {
          content: [
            {
              type: "text",
              text: `Unknown function "${fn}". Available:\n${listFunctionsText()}`,
            },
          ],
          details: { error: "unknown_function", function: fn },
        };
      }

      const apiKey = resolveDashScopeApiKey();
      if (!apiKey) {
        return {
          content: [
            { type: "text", text: "No API key. Set DASHSCOPE_API_KEY environment variable." },
          ],
          details: { error: "missing_api_key" },
        };
      }

      const costEstimate = `~${COST_PER_CALL_CNY} CNY`;
      const userConfirmed = input.confirmed === true;
      if (!userConfirmed) {
        return {
          content: [
            {
              type: "text",
              text: [
                `Video editing requires user authorization.`,
                `Function: ${fn} — ${FUNCTION_DESCRIPTIONS[fn as VaceFunction]}`,
                `Model: wanx2.1-vace-plus`,
                `Cost: ${costEstimate}`,
                `Output: 720P, ≤5s, 30fps MP4 (no audio)`,
                "",
                "Please confirm to proceed (set confirmed=true).",
              ].join("\n"),
            },
          ],
          details: { status: "awaiting_confirmation", function: fn, costEstimate },
        };
      }

      const budget = checkBudget(COST_PER_CALL_CNY);
      if (!budget.allowed) {
        return {
          content: [
            { type: "text", text: budgetExceededMessage("video_edit", COST_PER_CALL_CNY, budget) },
          ],
          details: { status: "budget_exceeded", costCNY: COST_PER_CALL_CNY, ...budget },
        };
      }

      const prompt = typeof input.prompt === "string" ? input.prompt : "";
      const model = "wanx2.1-vace-plus";
      const apiInput: Record<string, unknown> = { function: fn, prompt };
      const apiParams: Record<string, unknown> = {};

      const refImages = Array.isArray(input.ref_images_url)
        ? (input.ref_images_url as string[])
        : [];
      const objOrBg = Array.isArray(input.obj_or_bg) ? (input.obj_or_bg as string[]) : [];

      // prompt_extend defaults
      const defaultPromptExtend = fn === "image_reference";
      apiParams.prompt_extend = input.prompt_extend ?? defaultPromptExtend;

      switch (fn as VaceFunction) {
        case "image_reference": {
          if (!refImages.length) {
            return {
              content: [
                { type: "text", text: "image_reference requires ref_images_url (1-3 image URLs)." },
              ],
              details: { error: "missing_param" },
            };
          }
          apiInput.ref_images_url = refImages;
          if (objOrBg.length) {
            apiParams.obj_or_bg = objOrBg;
          }
          if (typeof input.size === "string") {
            apiParams.size = input.size;
          } else {
            apiParams.size = "1280*720";
          }
          break;
        }
        case "video_repainting": {
          if (!input.video_url) {
            return {
              content: [{ type: "text", text: "video_repainting requires video_url." }],
              details: { error: "missing_param" },
            };
          }
          if (!input.control_condition) {
            return {
              content: [
                {
                  type: "text",
                  text: 'video_repainting requires control_condition: "posebodyface", "posebody", "depth", or "scribble".',
                },
              ],
              details: { error: "missing_param" },
            };
          }
          apiInput.video_url = await resolveMediaInputUrl(input.video_url, "video_url", "videos");
          apiParams.control_condition = input.control_condition;
          if (input.strength != null) {
            apiParams.strength = input.strength;
          }
          if (refImages.length) {
            apiInput.ref_images_url = refImages;
          }
          break;
        }
        case "video_edit": {
          if (!input.video_url) {
            return {
              content: [{ type: "text", text: "video_edit requires video_url." }],
              details: { error: "missing_param" },
            };
          }
          apiInput.video_url = await resolveMediaInputUrl(input.video_url, "video_url", "videos");
          if (input.mask_image_url) {
            apiInput.mask_image_url = await resolveMediaInputUrl(
              input.mask_image_url,
              "mask_image_url",
              "images",
            );
          }
          if (input.mask_video_url) {
            apiInput.mask_video_url = await resolveMediaInputUrl(
              input.mask_video_url,
              "mask_video_url",
              "videos",
            );
          }
          if (input.mask_frame_id != null) {
            apiInput.mask_frame_id = input.mask_frame_id;
          }
          if (refImages.length) {
            apiInput.ref_images_url = refImages;
          }
          if (input.mask_type) {
            apiParams.mask_type = input.mask_type;
          }
          if (input.expand_ratio != null) {
            apiParams.expand_ratio = input.expand_ratio;
          }
          break;
        }
        case "video_extension": {
          const hasInput =
            input.first_clip_url ||
            input.last_clip_url ||
            input.first_frame_url ||
            input.last_frame_url;
          if (!hasInput) {
            return {
              content: [
                {
                  type: "text",
                  text: "video_extension requires at least one of: first_clip_url, last_clip_url, first_frame_url, last_frame_url.",
                },
              ],
              details: { error: "missing_param" },
            };
          }
          if (input.first_clip_url) {
            apiInput.first_clip_url = input.first_clip_url;
          }
          if (input.last_clip_url) {
            apiInput.last_clip_url = input.last_clip_url;
          }
          if (input.first_frame_url) {
            apiInput.first_frame_url = input.first_frame_url;
          }
          if (input.last_frame_url) {
            apiInput.last_frame_url = input.last_frame_url;
          }
          break;
        }
        case "video_outpainting": {
          if (!input.video_url) {
            return {
              content: [{ type: "text", text: "video_outpainting requires video_url." }],
              details: { error: "missing_param" },
            };
          }
          apiInput.video_url = await resolveMediaInputUrl(input.video_url, "video_url", "videos");
          if (input.top_scale != null) {
            apiParams.top_scale = input.top_scale;
          }
          if (input.bottom_scale != null) {
            apiParams.bottom_scale = input.bottom_scale;
          }
          if (input.left_scale != null) {
            apiParams.left_scale = input.left_scale;
          }
          if (input.right_scale != null) {
            apiParams.right_scale = input.right_scale;
          }
          break;
        }
      }

      const startMs = Date.now();
      let videoUrl: string;
      try {
        const taskId = await submitTask(apiKey, model, apiInput, apiParams);
        const urls = await pollDashScopeTask(apiKey, taskId, {
          maxWaitMs: 360_000,
          intervalMs: 15_000,
        });
        videoUrl = urls[0];
        if (!videoUrl) {
          throw new Error("Task succeeded but no video_url");
        }
      } catch (err) {
        return {
          content: [{ type: "text", text: `Video edit failed: ${formatError(err)}` }],
          details: { error: "edit_failed", function: fn },
        };
      }

      const elapsedMs = Date.now() - startMs;
      recordCost("video_edit", fn, COST_PER_CALL_CNY);

      const workspaceDir = normalizeWorkspaceDir(opts?.workspaceDir);
      const outDir = getMediaOutDir(workspaceDir, "edited-video");

      const ts = Date.now();
      const filename = `vedit-${fn}-${ts}.mp4`;
      const destPath = path.join(outDir, filename);
      let savedPath = videoUrl;
      try {
        await downloadMedia(videoUrl, destPath);
        savedPath = destPath;
      } catch {
        // keep URL
      }

      let publicUrl = videoUrl;
      if (savedPath === destPath && isCosConfigured()) {
        try {
          publicUrl = await uploadFileToCos(destPath, "videos");
        } catch {
          // fall back
        }
      }
      const fileRef = publicUrl !== videoUrl ? publicUrl : savedPath;

      const summary = [
        `Video editing complete in ${(elapsedMs / 1000).toFixed(0)}s`,
        `Function: ${fn} — ${FUNCTION_DESCRIPTIONS[fn as VaceFunction]}`,
        `Model: wanx2.1-vace-plus | Cost: ${costEstimate}`,
        "",
        `File: ${fileRef}`,
      ].join("\n");

      return {
        content: [{ type: "text", text: summary }],
        details: {
          model,
          function: fn,
          costCNY: COST_PER_CALL_CNY,
          elapsedMs,
          path: fileRef,
          localPath: destPath,
          url: videoUrl,
        },
      };
    },
  };
}
