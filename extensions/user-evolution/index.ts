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
import {
  TaskAuditor,
  loadAuditConfig,
  saveAuditConfig,
  type AuditConfig,
} from "./src/task-auditor.js";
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
    const feedbackStore = new FeedbackStore(workspaceDir, cfg.feedbackDetection.maxEntries);
    const reflectionEngine = new ReflectionEngine(profileStore, feedbackStore, workspaceDir);
    const workflowTracker = new WorkflowTracker(workspaceDir);
    const commitmentTracker = new CommitmentTracker(workspaceDir);
    const taskAuditor = new TaskAuditor();

    api.logger.info("user-evolution: plugin registered");

    // ========================================================================
    // Hook: before_prompt_build — inject profile + scheduling rules
    // ========================================================================

    const SCHEDULING_ENFORCEMENT_RULE =
      `<scheduling-rules>\n` +
      `承诺定期操作（汇报、监控、检查、提醒）时，必须用 cron 工具创建定时任务。` +
      `不要只口头承诺。cron.add 失败须告知用户。\n` +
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

        const parts: string[] = [SCHEDULING_ENFORCEMENT_RULE];
        if (summary) {
          parts.push(`<user-profile>\n${summary}\n</user-profile>`);
        }
        if (rules) {
          parts.push(`<learned-rules>\n${rules}\n</learned-rules>`);
        }

        if (cfg.workflowTracking.inject) {
          const learnedPatterns = await workflowTracker.getLearnedPatterns();
          if (learnedPatterns.length > 0) {
            const workflowHints = learnedPatterns
              .slice(0, 5)
              .map((p) => `- ${p.sequence.join(" -> ")} (seen ${p.count}x)`)
              .join("\n");
            parts.push(
              `<workflow-patterns>\nCommon tool sequences:\n${workflowHints}\n</workflow-patterns>`,
            );
          }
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
        const sk = ctx.sessionKey ?? "";
        if (sk.includes(":cron:") || sk.includes(":heartbeat")) return;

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

          // Detect unbacked commitments in assistant replies (all categories)
          const assistantTexts = extractAssistantTexts(event.messages);
          for (const text of assistantTexts) {
            const commitments = commitmentTracker.detectCommitments(text);
            for (const commitment of commitments) {
              const backed = commitmentTracker.isCommitmentBacked(commitment);
              if (!backed) {
                await commitmentTracker.recordUnbacked({
                  timestamp: new Date().toISOString(),
                  agentId: ctx.agentId,
                  commitment: commitment.text,
                  category: commitment.category,
                  cronAdded: commitmentTracker.hasCronAdd(),
                  toolBacked: false,
                  channel: ctx.messageProvider,
                });
                api.logger.warn(
                  `user-evolution: unbacked ${commitment.category} commitment: ${commitment.text}`,
                );
              }
            }
          }

          // Check for stalled tasks on this agent and log a warning
          if (ctx.agentId) {
            try {
              const stalled = await taskAuditor.checkStalledForAgent(ctx.agentId);
              if (stalled.length > 0) {
                const names = stalled.map((t) => `"${t.name}" (${t.stalledMinutes}min)`).join(", ");
                api.logger.warn(`user-evolution: ${ctx.agentId} has stalled tasks: ${names}`);
              }
            } catch {
              // non-critical; don't fail the turn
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
        if (cfg.workflowTracking.enabled) {
          const learnedPatterns = await workflowTracker.flushSession();
          if (learnedPatterns.length > 0) {
            const patternStrings = learnedPatterns.map((p) => p.sequence.join(" -> "));
            await profileStore.mergeUpdate({
              workflow: { commonPatterns: patternStrings },
            });
            api.logger.info(`user-evolution: ${learnedPatterns.length} workflow patterns promoted`);
          }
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
      if (cfg.workflowTracking.enabled) {
        workflowTracker.recordToolCall(event.toolName);
      }

      commitmentTracker.recordToolCall(event.toolName);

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
    // Command: /audit — task audit control
    // ========================================================================

    api.registerCommand({
      name: "audit",
      description:
        "Task audit: /audit status | run | interval <min> | agent <id> | stalled <min> | abandoned <min>",
      acceptsArgs: true,
      handler: async (ctx) => {
        const args = (ctx.args ?? "status").trim();
        return await handleAuditCommand(args, taskAuditor, commitmentTracker, api.logger);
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

        // --- Audit subcommands ---
        const audit = evo.command("audit").description("Task audit commands");

        audit
          .command("status")
          .description("Show audit configuration")
          .action(async () => {
            const cfg = await loadAuditConfig();
            console.log(JSON.stringify(cfg, null, 2));
          });

        audit
          .command("run")
          .description("Run a full audit now")
          .action(async () => {
            const result = await taskAuditor.audit(commitmentTracker);
            console.log(taskAuditor.formatReport(result));
          });

        audit
          .command("interval")
          .argument("<minutes>", "Audit interval in minutes")
          .description("Set audit interval")
          .action(async (minutes: string) => {
            const min = parseInt(minutes, 10);
            if (isNaN(min) || min < 1) {
              console.error("Invalid interval. Must be a positive integer.");
              return;
            }
            const cfg = await loadAuditConfig();
            cfg.intervalMinutes = min;
            await saveAuditConfig(cfg);
            await syncCronInterval(min);
            console.log(`Audit interval set to ${min} minutes.`);
          });

        audit
          .command("agent")
          .argument("<agentId>", "Agent ID to use as auditor")
          .description("Set the auditor agent")
          .action(async (agentId: string) => {
            const cfg = await loadAuditConfig();
            cfg.auditorAgentId = agentId;
            await saveAuditConfig(cfg);
            await syncCronAgent(agentId);
            console.log(`Auditor agent set to "${agentId}".`);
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

// ============================================================================
// /audit command handler
// ============================================================================

async function handleAuditCommand(
  args: string,
  auditor: TaskAuditor,
  tracker: CommitmentTracker,
  logger: { info: (msg: string) => void; warn: (msg: string) => void },
): Promise<{ text: string }> {
  const parts = args.split(/\s+/);
  const sub = parts[0]?.toLowerCase() ?? "status";
  const val = parts[1];

  try {
    switch (sub) {
      case "status": {
        const cfg = await loadAuditConfig();
        return {
          text:
            `Audit Config:\n` +
            `  Interval: ${cfg.intervalMinutes} min\n` +
            `  Auditor Agent: ${cfg.auditorAgentId}\n` +
            `  Stalled threshold: ${cfg.stalledThresholdMinutes} min\n` +
            `  Abandoned threshold: ${cfg.abandonedThresholdMinutes} min\n` +
            `  Delivery: ${cfg.delivery.channel} → ${cfg.delivery.to}`,
        };
      }

      case "run": {
        const result = await auditor.audit(tracker);
        return { text: auditor.formatReport(result) };
      }

      case "interval": {
        const min = parseInt(val, 10);
        if (isNaN(min) || min < 1) return { text: "Usage: /audit interval <minutes>" };
        const cfg = await loadAuditConfig();
        cfg.intervalMinutes = min;
        await saveAuditConfig(cfg);
        await syncCronInterval(min);
        logger.info(`user-evolution: audit interval set to ${min}min`);
        return { text: `Audit interval updated to ${min} minutes.` };
      }

      case "agent": {
        if (!val) return { text: "Usage: /audit agent <agentId>" };
        const cfg = await loadAuditConfig();
        cfg.auditorAgentId = val;
        await saveAuditConfig(cfg);
        await syncCronAgent(val);
        logger.info(`user-evolution: auditor agent set to ${val}`);
        return { text: `Auditor agent updated to "${val}".` };
      }

      case "stalled": {
        const min = parseInt(val, 10);
        if (isNaN(min) || min < 1) return { text: "Usage: /audit stalled <minutes>" };
        const cfg = await loadAuditConfig();
        cfg.stalledThresholdMinutes = min;
        await saveAuditConfig(cfg);
        return { text: `Stalled threshold updated to ${min} minutes.` };
      }

      case "abandoned": {
        const min = parseInt(val, 10);
        if (isNaN(min) || min < 1) return { text: "Usage: /audit abandoned <minutes>" };
        const cfg = await loadAuditConfig();
        cfg.abandonedThresholdMinutes = min;
        await saveAuditConfig(cfg);
        return { text: `Abandoned threshold updated to ${min} minutes.` };
      }

      default:
        return {
          text:
            "Usage: /audit <status|run|interval|agent|stalled|abandoned> [value]\n" +
            "  status               — Show current audit config\n" +
            "  run                  — Run audit now\n" +
            "  interval <minutes>   — Set audit interval\n" +
            "  agent <agentId>      — Set auditor agent\n" +
            "  stalled <minutes>    — Set stalled threshold\n" +
            "  abandoned <minutes>  — Set abandoned threshold",
        };
    }
  } catch (err) {
    return { text: `Audit command error: ${String(err)}` };
  }
}

// ============================================================================
// Cron sync helpers — update task-audit cron job when config changes
// ============================================================================

const AUDIT_CRON_ID = "task-audit";

async function readCronJobs(): Promise<{
  data: { version: number; jobs: Array<Record<string, unknown>> };
  path: string;
}> {
  const cronPath = join(homedir(), ".openclaw", "cron", "jobs.json");
  try {
    const raw = await fs.promises.readFile(cronPath, "utf-8");
    return { data: JSON.parse(raw), path: cronPath };
  } catch {
    return { data: { version: 1, jobs: [] }, path: cronPath };
  }
}

async function writeCronJobs(
  data: { version: number; jobs: Array<Record<string, unknown>> },
  cronPath: string,
): Promise<void> {
  await fs.promises.writeFile(cronPath, JSON.stringify(data, null, 2), "utf-8");
}

function minutesToCronExpr(minutes: number): string {
  if (minutes <= 0) return "0 * * * *";
  if (minutes < 60) return `*/${minutes} * * * *`;
  const hours = Math.round(minutes / 60);
  if (hours >= 24) return "0 0 * * *";
  return `0 */${hours} * * *`;
}

async function syncCronInterval(minutes: number): Promise<void> {
  const { data, path: cronPath } = await readCronJobs();
  const job = data.jobs.find((j) => j.id === AUDIT_CRON_ID);
  if (job) {
    const schedule = job.schedule as Record<string, unknown> | undefined;
    if (schedule) {
      schedule.expr = minutesToCronExpr(minutes);
    }
    await writeCronJobs(data, cronPath);
  }
}

async function syncCronAgent(agentId: string): Promise<void> {
  const { data, path: cronPath } = await readCronJobs();
  const job = data.jobs.find((j) => j.id === AUDIT_CRON_ID);
  if (job) {
    job.agentId = agentId;
    await writeCronJobs(data, cronPath);
  }
}

export default plugin;
