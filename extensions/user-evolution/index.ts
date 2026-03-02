/**
 * OpenClaw User Evolution Plugin
 *
 * Enables the bot to learn and adapt to user preferences over time.
 * - Builds a structured user profile from conversation signals
 * - Detects implicit/explicit feedback
 * - Runs periodic reflection to distill learned rules
 * - Injects profile context into the system prompt
 */

import fs from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Type } from "@sinclair/typebox";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk";
import { CommitmentTracker } from "./src/commitment-tracker.js";
import { evolutionConfigSchema } from "./src/config.js";
import { extractProfileSignals } from "./src/extractor.js";
import { FeedbackStore, detectImplicitFeedback } from "./src/feedback.js";
import { ProfileStore, profileToSummary } from "./src/profile.js";
import { ReflectionEngine } from "./src/reflection.js";
import { WorkflowTracker } from "./src/workflow-tracker.js";

const plugin = {
  id: "user-evolution",
  name: "User Evolution",
  description: "Self-evolution: learns user preferences, style, and workflow from conversations",
  configSchema: evolutionConfigSchema,

  register(api: OpenClawPluginApi) {
    const cfg = evolutionConfigSchema.parse(api.pluginConfig);

    // Resolve data directory: prefer workspace from config, fall back to default
    const cfgWorkspace = (api.config as Record<string, unknown>).agents as
      | Record<string, unknown>
      | undefined;
    const defaults = cfgWorkspace?.defaults as Record<string, unknown> | undefined;
    const workspaceDir =
      (typeof defaults?.workspace === "string" ? defaults.workspace : "") ||
      join(homedir(), ".openclaw", "workspace");

    const profileStore = new ProfileStore(workspaceDir);
    const feedbackStore = new FeedbackStore(workspaceDir);
    const reflectionEngine = new ReflectionEngine(profileStore, feedbackStore, workspaceDir);
    const workflowTracker = new WorkflowTracker(workspaceDir);
    const commitmentTracker = new CommitmentTracker(workspaceDir);

    api.logger.info("user-evolution: plugin registered");

    // ========================================================================
    // Hook: before_prompt_build — inject profile + scheduling rules
    // ========================================================================

    const SCHEDULING_ENFORCEMENT_RULE =
      `<scheduling-rules>\n` +
      `When you promise periodic actions (reporting, monitoring, checking, reminding), ` +
      `you MUST use the cron tool to create a scheduled task. ` +
      `Do NOT just promise — schedule it. If cron.add fails, tell the user explicitly.\n` +
      `当你承诺定期执行某项操作时（汇报、监控、检查、提醒），必须使用 cron 工具创建定时任务。` +
      `不要只是口头承诺，要实际调度。如果 cron.add 失败，必须明确告知用户。\n` +
      `</scheduling-rules>`;

    api.on("before_prompt_build", async () => {
      try {
        const profile = await profileStore.load();
        const summary = profileToSummary(profile);

        let rules = "";
        const rulesPath = reflectionEngine.getRulesPath();
        try {
          rules = await fs.promises.readFile(rulesPath, "utf-8");
        } catch {
          // No rules file yet
        }

        const learnedPatterns = await workflowTracker.getLearnedPatterns();
        const workflowHints =
          learnedPatterns.length > 0
            ? learnedPatterns
                .slice(0, 5)
                .map((p) => `- ${p.sequence.join(" -> ")} (seen ${p.count}x)`)
                .join("\n")
            : "";

        // Always inject scheduling enforcement rule
        const parts: string[] = [SCHEDULING_ENFORCEMENT_RULE];
        if (summary) {
          parts.push(`<user-profile>\n${summary}\n</user-profile>`);
        }
        if (rules) {
          parts.push(`<learned-rules>\n${rules}\n</learned-rules>`);
        }
        if (workflowHints) {
          parts.push(
            `<workflow-patterns>\nThe user commonly follows these tool sequences. ` +
              `Consider proactively suggesting the next step when you recognize a pattern:\n${workflowHints}\n</workflow-patterns>`,
          );
        }

        return { prependContext: parts.join("\n\n") };
      } catch (err) {
        api.logger.warn(`user-evolution: profile injection failed: ${String(err)}`);
      }
    });

    // ========================================================================
    // Hook: agent_end — extract profile signals + detect feedback
    // ========================================================================

    if (cfg.profileExtraction.enabled) {
      api.on("agent_end", async (event, ctx) => {
        if (!event.success || !event.messages || event.messages.length === 0) return;

        try {
          const userTexts = extractUserTexts(event.messages);
          if (userTexts.length < cfg.profileExtraction.minMessages) return;

          // Extract profile signals from user messages
          const signals = extractProfileSignals(userTexts);
          if (signals) {
            await profileStore.mergeUpdate(signals);
            api.logger.info("user-evolution: profile updated from conversation signals");
          }

          // Detect implicit feedback from user messages
          if (cfg.feedbackDetection.enabled) {
            for (const text of userTexts) {
              const feedback = detectImplicitFeedback(text);
              if (feedback) {
                await feedbackStore.append({
                  timestamp: new Date().toISOString(),
                  type: feedback.type,
                  source: "implicit",
                  userMessage: text.slice(0, 200),
                  sessionKey: ctx.sessionKey,
                });
              }
            }
          }

          // Detect unbacked scheduling commitments in assistant replies
          const assistantTexts = extractAssistantTexts(event.messages);
          for (const text of assistantTexts) {
            const commitments = commitmentTracker.detectCommitments(text);
            if (commitments.length > 0 && !commitmentTracker.hasCronAdd()) {
              for (const commitment of commitments) {
                await commitmentTracker.recordUnbacked({
                  timestamp: new Date().toISOString(),
                  agentId: ctx.agentId,
                  commitment,
                  cronAdded: false,
                  channel: ctx.messageProvider,
                });
              }
              api.logger.warn(
                `user-evolution: unbacked scheduling commitment detected: ${commitments[0]}`,
              );
            }
          }

          // Reset per-turn commitment state
          commitmentTracker.resetTurn();
        } catch (err) {
          api.logger.warn(`user-evolution: extraction failed: ${String(err)}`);
        }
      });
    }

    // ========================================================================
    // Hook: session_end — trigger reflection
    // ========================================================================

    api.on("session_end", async () => {
      try {
        // Flush workflow patterns from this session
        const learnedPatterns = await workflowTracker.flushSession();
        if (learnedPatterns.length > 0) {
          const patternStrings = learnedPatterns.map((p) => p.sequence.join(" -> "));
          await profileStore.mergeUpdate({
            workflow: { commonPatterns: patternStrings },
          });
          api.logger.info(`user-evolution: ${learnedPatterns.length} workflow patterns promoted`);
        }

        // Feed unbacked commitments into feedback store for reflection
        const unbackedCount = await commitmentTracker.countUnbacked();
        if (unbackedCount > 0) {
          await feedbackStore.append({
            timestamp: new Date().toISOString(),
            type: "correction",
            source: "implicit",
            userMessage: `Agent made ${unbackedCount} scheduling commitment(s) without calling cron.add`,
          });
        }

        // Run reflection if enabled and enough feedback accumulated
        if (cfg.reflection.enabled) {
          const shouldReflect = await reflectionEngine.shouldReflect(
            cfg.reflection.minFeedbackCount,
          );
          if (!shouldReflect) return;

          const result = await reflectionEngine.reflect();
          if (result.rulesUpdated || result.correctionsAdded > 0) {
            api.logger.info(
              `user-evolution: reflection complete — ` +
                `rules=${result.rulesUpdated}, corrections=${result.correctionsAdded}`,
            );
          }
        }
      } catch (err) {
        api.logger.warn(`user-evolution: session_end processing failed: ${String(err)}`);
      }
    });

    // ========================================================================
    // Hook: after_tool_call — track workflow patterns + cron.add detection
    // ========================================================================

    api.on("after_tool_call", (event) => {
      workflowTracker.recordToolCall(event.toolName);

      // Detect successful cron.add calls for commitment tracking
      if (event.toolName === "cron" && !event.error) {
        const params = event.params as Record<string, unknown> | undefined;
        if (params && typeof params.action === "string" && params.action.toLowerCase() === "add") {
          commitmentTracker.markCronAdded();
        }
      }
    });

    // ========================================================================
    // Tools: profile_view, profile_update, profile_reset
    // ========================================================================

    api.registerTool(
      {
        name: "profile_view",
        label: "View User Profile",
        description:
          "View the learned user profile including style preferences, domain knowledge, workflow, and corrections. " +
          "Use when the user asks about their profile or what the bot has learned about them.",
        parameters: Type.Object({}),
        async execute() {
          const profile = await profileStore.load();
          const summary = profileToSummary(profile);
          const text = summary || "No profile data collected yet.";

          return {
            content: [
              {
                type: "text",
                text: `User Profile (v${profile.version}):\n\n${text}\n\nLast updated: ${profile.lastUpdated}`,
              },
            ],
            details: { profile },
          };
        },
      },
      { name: "profile_view" },
    );

    api.registerTool(
      {
        name: "profile_update",
        label: "Update User Profile",
        description:
          "Manually update the user profile. Use when the user explicitly tells you their preferences, " +
          "tech stack, workflow, or corrections. Pass a JSON object with the fields to update.",
        parameters: Type.Object({
          language: Type.Optional(
            Type.String({ description: "Preferred response language (e.g. zh-CN, en)" }),
          ),
          formality: Type.Optional(
            Type.Unsafe<"formal" | "casual" | "neutral">({
              type: "string",
              enum: ["formal", "casual", "neutral"],
              description: "Communication tone",
            }),
          ),
          detailLevel: Type.Optional(
            Type.Unsafe<"verbose" | "concise" | "balanced">({
              type: "string",
              enum: ["verbose", "concise", "balanced"],
              description: "Response detail level",
            }),
          ),
          techStack: Type.Optional(
            Type.Array(Type.String(), { description: "Technologies the user works with" }),
          ),
          preferredTools: Type.Optional(
            Type.Array(Type.String(), { description: "Tools the user prefers" }),
          ),
          correction: Type.Optional(
            Type.String({ description: "A behavioral correction to remember" }),
          ),
        }),
        async execute(_toolCallId, params) {
          const p = params as {
            language?: string;
            formality?: "formal" | "casual" | "neutral";
            detailLevel?: "verbose" | "concise" | "balanced";
            techStack?: string[];
            preferredTools?: string[];
            correction?: string;
          };

          const patch: Record<string, unknown> = {};

          // Build style patch
          const stylePatch: Record<string, unknown> = {};
          if (p.language) stylePatch.language = p.language;
          if (p.formality) stylePatch.formality = p.formality;
          if (p.detailLevel) stylePatch.detailLevel = p.detailLevel;
          if (Object.keys(stylePatch).length > 0) patch.style = stylePatch;

          // Build domain patch
          if (p.techStack) patch.domain = { techStack: p.techStack };

          // Build workflow patch
          if (p.preferredTools) patch.workflow = { preferredTools: p.preferredTools };

          // Build corrections
          if (p.correction) {
            patch.corrections = [
              {
                pattern: p.correction,
                learned: new Date().toISOString().split("T")[0],
                count: 1,
              },
            ];
          }

          const updated = await profileStore.mergeUpdate(patch as never);

          return {
            content: [{ type: "text", text: `Profile updated (v${updated.version}).` }],
            details: { profile: updated },
          };
        },
      },
      { name: "profile_update" },
    );

    api.registerTool(
      {
        name: "profile_reset",
        label: "Reset User Profile",
        description:
          "Reset the user profile to empty. Use when the user explicitly asks to clear their profile.",
        parameters: Type.Object({}),
        async execute() {
          const fresh = await profileStore.reset();
          return {
            content: [{ type: "text", text: "Profile has been reset." }],
            details: { profile: fresh },
          };
        },
      },
      { name: "profile_reset" },
    );

    // ========================================================================
    // Command: /feedback — explicit feedback
    // ========================================================================

    api.registerCommand({
      name: "feedback",
      description: "Give explicit feedback: /feedback good or /feedback bad <reason>",
      acceptsArgs: true,
      handler: async (ctx) => {
        const args = (ctx.args ?? "").trim();
        const parts = args.split(/\s+/);
        const kind = parts[0]?.toLowerCase();
        const reason = parts.slice(1).join(" ");

        if (kind !== "good" && kind !== "bad") {
          return {
            text: "Usage: /feedback good or /feedback bad <reason>",
          };
        }

        await feedbackStore.append({
          timestamp: new Date().toISOString(),
          type: kind === "good" ? "positive" : "negative",
          source: "explicit",
          userMessage: args,
          reason: reason || undefined,
        });

        const total = await feedbackStore.count();
        return {
          text:
            kind === "good"
              ? `Thanks for the positive feedback! (${total} total entries)`
              : `Noted. I'll try to improve. ${reason ? `Reason: ${reason}` : ""} (${total} total entries)`,
        };
      },
    });

    // ========================================================================
    // CLI: evolution subcommands
    // ========================================================================

    api.registerCli(
      ({ program }) => {
        const evo = program.command("evolution").description("User evolution plugin commands");

        evo
          .command("profile")
          .description("Show current user profile")
          .action(async () => {
            const profile = await profileStore.load();
            console.log(JSON.stringify(profile, null, 2));
          });

        evo
          .command("feedback")
          .description("Show feedback statistics")
          .action(async () => {
            const all = await feedbackStore.readAll();
            const positive = all.filter((f) => f.type === "positive").length;
            const negative = all.filter((f) => f.type === "negative").length;
            const corrections = all.filter((f) => f.type === "correction").length;
            console.log(
              `Total: ${all.length} (positive: ${positive}, negative: ${negative}, corrections: ${corrections})`,
            );
          });

        evo
          .command("reflect")
          .description("Trigger a reflection cycle manually")
          .action(async () => {
            const result = await reflectionEngine.reflect();
            console.log(
              `Reflection done: rules=${result.rulesUpdated}, corrections=${result.correctionsAdded}`,
            );
          });

        evo
          .command("reset")
          .description("Reset all evolution data")
          .action(async () => {
            await profileStore.reset();
            console.log("Profile reset. Feedback log preserved.");
          });
      },
      { commands: ["evolution"] },
    );

    // ========================================================================
    // Service
    // ========================================================================

    api.registerService({
      id: "user-evolution",
      start: () => {
        api.logger.info("user-evolution: service started");
      },
      stop: () => {
        api.logger.info("user-evolution: service stopped");
      },
    });
  },
};

// ============================================================================
// Helpers
// ============================================================================

function extractMessageTexts(messages: unknown[], role: string): string[] {
  const texts: string[] = [];

  for (const msg of messages) {
    if (!msg || typeof msg !== "object") continue;
    const msgObj = msg as Record<string, unknown>;
    if (msgObj.role !== role) continue;

    const content = msgObj.content;
    if (typeof content === "string") {
      texts.push(content);
      continue;
    }

    if (Array.isArray(content)) {
      for (const block of content) {
        if (
          block &&
          typeof block === "object" &&
          "type" in block &&
          (block as Record<string, unknown>).type === "text" &&
          "text" in block &&
          typeof (block as Record<string, unknown>).text === "string"
        ) {
          texts.push((block as Record<string, unknown>).text as string);
        }
      }
    }
  }

  return texts;
}

function extractUserTexts(messages: unknown[]): string[] {
  return extractMessageTexts(messages, "user");
}

function extractAssistantTexts(messages: unknown[]): string[] {
  return extractMessageTexts(messages, "assistant");
}

export default plugin;
