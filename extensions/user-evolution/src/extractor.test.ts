import { describe, expect, it } from "vitest";
import { extractProfileSignals } from "./extractor.js";

describe("extractProfileSignals", () => {
  it("returns null for empty input", () => {
    expect(extractProfileSignals([])).toBeNull();
  });

  it("returns null when no signals detected", () => {
    expect(extractProfileSignals(["hello world", "how are you"])).toBeNull();
  });

  describe("style detection", () => {
    it("detects Chinese language", () => {
      const result = extractProfileSignals(["帮我写一段代码"]);
      expect(result?.style?.language).toBe("zh-CN");
    });

    it("detects Japanese language", () => {
      const result = extractProfileSignals(["コードを書いてください"]);
      expect(result?.style?.language).toBe("ja");
    });

    it("detects Korean language", () => {
      const result = extractProfileSignals(["코드를 작성해주세요"]);
      expect(result?.style?.language).toBe("ko");
    });

    it("detects concise preference (Chinese)", () => {
      const result = extractProfileSignals(["回答简洁一点"]);
      expect(result?.style?.detailLevel).toBe("concise");
    });

    it("detects concise preference (English)", () => {
      const result = extractProfileSignals(["please be concise"]);
      expect(result?.style?.detailLevel).toBe("concise");
    });

    it("detects verbose preference", () => {
      const result = extractProfileSignals(["请详细说明"]);
      expect(result?.style?.detailLevel).toBe("verbose");
    });

    it("detects minimal comments preference", () => {
      const result = extractProfileSignals(["不要注释，代码尽量简洁"]);
      expect(result?.style?.codeStyle?.comments).toBe("minimal");
    });

    it("detects camelCase naming", () => {
      const result = extractProfileSignals(["I prefer camelCase naming"]);
      expect(result?.style?.codeStyle?.naming).toBe("camelCase");
    });

    it("detects snake_case naming", () => {
      const result = extractProfileSignals(["use snake_case for variables"]);
      expect(result?.style?.codeStyle?.naming).toBe("snake_case");
    });
  });

  describe("domain detection", () => {
    it("detects tech stack when >= 2 techs mentioned", () => {
      const result = extractProfileSignals([
        "I'm building a React app with TypeScript and Node.js",
      ]);
      expect(result?.domain?.techStack).toContain("React");
      expect(result?.domain?.techStack).toContain("TypeScript");
      expect(result?.domain?.techStack).toContain("Node.js");
    });

    it("ignores single tech mention", () => {
      const result = extractProfileSignals(["I use Python"]);
      expect(result?.domain?.techStack).toBeUndefined();
    });

    it("detects Docker and Kubernetes", () => {
      const result = extractProfileSignals(["deploy with Docker and k8s cluster"]);
      expect(result?.domain?.techStack).toContain("Docker");
      expect(result?.domain?.techStack).toContain("Kubernetes");
    });
  });

  describe("workflow detection", () => {
    it("detects preferred tools when >= 2 mentioned", () => {
      const result = extractProfileSignals(["I use pnpm and vitest for this project"]);
      expect(result?.workflow?.preferredTools).toContain("pnpm");
      expect(result?.workflow?.preferredTools).toContain("vitest");
    });

    it("detects trunk-based git flow", () => {
      const result = extractProfileSignals(["we use trunk-based development"]);
      expect(result?.workflow?.gitFlow).toBe("trunk-based");
    });

    it("detects git-flow", () => {
      const result = extractProfileSignals(["we follow git-flow branching"]);
      expect(result?.workflow?.gitFlow).toBe("git-flow");
    });

    it("detects test-first / TDD preference", () => {
      const result = extractProfileSignals(["I always do TDD"]);
      expect(result?.workflow?.testFirst).toBe(true);
    });

    it("detects Chinese TDD mention", () => {
      const result = extractProfileSignals(["先写测试再写代码"]);
      expect(result?.workflow?.testFirst).toBe(true);
    });
  });

  describe("correction detection", () => {
    it("detects Chinese corrections with 不要", () => {
      const result = extractProfileSignals(["不要在代码中加多余注释"]);
      expect(result?.corrections).toBeDefined();
      expect(result!.corrections!.length).toBeGreaterThan(0);
      expect(result!.corrections![0].count).toBe(1);
    });

    it("detects English corrections with don't", () => {
      const result = extractProfileSignals(["don't add console.log statements"]);
      expect(result?.corrections).toBeDefined();
      expect(result!.corrections!.length).toBeGreaterThan(0);
    });

    it("detects 'always' directives", () => {
      const result = extractProfileSignals(["always use strict TypeScript types"]);
      expect(result?.corrections).toBeDefined();
      expect(result!.corrections!.length).toBeGreaterThan(0);
    });

    it("detects 'never' directives", () => {
      const result = extractProfileSignals(["never use any type in TypeScript"]);
      expect(result?.corrections).toBeDefined();
      expect(result!.corrections!.length).toBeGreaterThan(0);
    });

    it("detects Chinese 记住 directive", () => {
      const result = extractProfileSignals(["记住要用中文回复我"]);
      expect(result?.corrections).toBeDefined();
      expect(result!.corrections!.length).toBeGreaterThan(0);
    });

    it("skips too-short corrections", () => {
      const result = extractProfileSignals(["不要ab"]);
      expect(result?.corrections ?? []).toHaveLength(0);
    });
  });

  describe("combined signals", () => {
    it("extracts multiple signal types from one conversation", () => {
      const result = extractProfileSignals([
        "我用 TypeScript 和 React 开发项目",
        "用 pnpm 和 vitest 测试",
        "不要在代码中加多余注释",
        "回答简洁一点",
      ]);
      expect(result).not.toBeNull();
      expect(result?.style?.language).toBe("zh-CN");
      expect(result?.style?.detailLevel).toBe("concise");
      expect(result?.domain?.techStack).toContain("TypeScript");
      expect(result?.domain?.techStack).toContain("React");
      expect(result?.workflow?.preferredTools).toContain("pnpm");
      expect(result?.workflow?.preferredTools).toContain("vitest");
      expect(result?.corrections?.length).toBeGreaterThan(0);
    });
  });
});
