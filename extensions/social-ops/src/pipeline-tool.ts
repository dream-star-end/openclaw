import { Type } from "@sinclair/typebox";

type PipelineStep = {
  platform: string;
  action: string;
  params: Record<string, unknown>;
  delay?: number;
};

type PipelineResult = {
  step: number;
  platform: string;
  action: string;
  success: boolean;
  message: string;
};

function text(message: string) {
  return { type: "text" as const, text: message };
}

export function createPipelineTool() {
  return {
    name: "social_pipeline",
    label: "Social Pipeline",
    description: [
      "Execute a multi-platform content pipeline.",
      "Provide a list of steps to publish content across platforms sequentially.",
      "Use action 'preview' to see what will happen without executing.",
      "Use action 'run' to execute the pipeline.",
      "Use action 'report' to generate a cross-platform performance summary.",
    ].join(" "),
    parameters: Type.Object({
      action: Type.String({
        description: "Action: 'preview', 'run', or 'report'.",
      }),
      steps: Type.Optional(
        Type.Array(
          Type.Object({
            platform: Type.String({ description: "Platform id" }),
            action: Type.String({ description: "Social action (publish, etc)" }),
            text: Type.Optional(Type.String()),
            title: Type.Optional(Type.String()),
            images: Type.Optional(Type.Array(Type.String())),
            video: Type.Optional(Type.String()),
            tags: Type.Optional(Type.Array(Type.String())),
            delay_seconds: Type.Optional(
              Type.Number({ description: "Delay before this step (seconds)" }),
            ),
          }),
          { description: "Pipeline steps to execute in order." },
        ),
      ),
      topic: Type.Optional(
        Type.String({ description: "For 'report': topic/keyword to analyze across platforms." }),
      ),
    }),
    async execute(_toolCallId: string, args: unknown) {
      const record = args && typeof args === "object" ? (args as Record<string, unknown>) : {};
      const action = typeof record.action === "string" ? record.action.trim() : "";

      if (action === "report") {
        const topic = typeof record.topic === "string" ? record.topic : "general";
        return {
          content: [
            text(
              [
                `Cross-platform performance report for topic: "${topic}"`,
                "",
                "To generate a comprehensive report, the agent should:",
                "1. Call social({ action: 'analytics', platform: '...' }) for each active platform",
                "2. Aggregate the data into a unified view:",
                "   - Total reach / impressions",
                "   - Engagement rate per platform",
                "   - Top performing content",
                "   - Follower growth",
                "3. Present results in a formatted table",
                "",
                "Recommended execution:",
                "  for platform in [zsxq, wechat_mp, weibo, xiaohongshu, zhihu, douyin, bilibili]:",
                "    social({ action: 'analytics', platform })",
              ].join("\n"),
            ),
          ],
          details: { action: "report", topic },
        };
      }

      const rawSteps = Array.isArray(record.steps) ? record.steps : [];
      if (rawSteps.length === 0) {
        return {
          content: [
            text(
              [
                "No steps provided. Example pipeline:",
                "  steps: [",
                '    { platform: "weibo", action: "publish", text: "Hello!", delay_seconds: 0 },',
                '    { platform: "zsxq", action: "publish", text: "Deep insight...", delay_seconds: 300 },',
                '    { platform: "xiaohongshu", action: "publish", text: "Check this out!", images: ["img.png"], delay_seconds: 600 }',
                "  ]",
              ].join("\n"),
            ),
          ],
          details: { error: "no_steps" },
        };
      }

      const steps: PipelineStep[] = rawSteps.map((s: Record<string, unknown>) => ({
        platform: String(s.platform ?? ""),
        action: String(s.action ?? "publish"),
        params: s as Record<string, unknown>,
        delay: typeof s.delay_seconds === "number" ? s.delay_seconds : 3,
      }));

      if (action === "preview") {
        const preview = steps.map(
          (s, i) => `  ${i + 1}. [${s.platform}] ${s.action} (delay: ${s.delay}s)`,
        );
        return {
          content: [
            text(
              [
                `Pipeline preview (${steps.length} steps):`,
                ...preview,
                "",
                "Set action to 'run' to execute.",
              ].join("\n"),
            ),
          ],
          details: { stepCount: steps.length, steps },
        };
      }

      if (action !== "run") {
        return {
          content: [text(`Unknown action: ${action}. Use 'preview', 'run', or 'report'.`)],
          details: { error: "unknown_action" },
        };
      }

      // For 'run': return instructions for the agent to execute step by step.
      // The pipeline tool itself doesn't call the social tool directly (that would
      // create a tool-calling-tool pattern). Instead, it returns a structured plan
      // for the agent to follow.
      const plan = steps.map((s, i) => {
        const parts = [`Step ${i + 1}: social({ action: "${s.action}", platform: "${s.platform}"`];
        if (s.params.text) parts.push(`, text: "${String(s.params.text).slice(0, 60)}..."`);
        if (s.params.title) parts.push(`, title: "${String(s.params.title).slice(0, 40)}"`);
        parts.push(" })");
        if (s.delay && s.delay > 0) parts.push(` [wait ${s.delay}s]`);
        return parts.join("");
      });

      return {
        content: [
          text(
            [
              `Execute the following ${steps.length}-step pipeline:`,
              "",
              ...plan,
              "",
              "Execute each step in order. Wait the specified delay between steps.",
              "Report results after all steps complete.",
            ].join("\n"),
          ),
        ],
        details: { action: "run", stepCount: steps.length, steps },
      };
    },
  };
}
