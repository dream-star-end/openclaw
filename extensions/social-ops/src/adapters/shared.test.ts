import { describe, it, expect } from "vitest";
import { strParam, formatError, browserInstruction, unsupportedAction } from "./shared.js";

describe("strParam", () => {
  it("extracts string values", () => {
    expect(strParam({ name: "hello" }, "name")).toBe("hello");
  });

  it("trims whitespace", () => {
    expect(strParam({ name: "  hello  " }, "name")).toBe("hello");
  });

  it("returns fallback for non-string values", () => {
    expect(strParam({ count: 42 }, "count")).toBe("");
    expect(strParam({}, "missing", "default")).toBe("default");
  });

  it("returns fallback for undefined", () => {
    expect(strParam({ x: undefined }, "x", "fb")).toBe("fb");
  });
});

describe("formatError", () => {
  it("extracts message from Error", () => {
    expect(formatError(new Error("boom"))).toBe("boom");
  });

  it("stringifies non-Error values", () => {
    expect(formatError("oops")).toBe("oops");
    expect(formatError(42)).toBe("42");
    expect(formatError(null)).toBe("null");
  });
});

describe("browserInstruction", () => {
  it("returns numbered steps", () => {
    const result = browserInstruction(["Open page", "Click button", "Submit"]);
    expect(result.success).toBe(true);
    expect(result.message).toBe("1. Open page\n2. Click button\n3. Submit");
  });

  it("handles single step", () => {
    const result = browserInstruction(["Navigate to URL"]);
    expect(result.message).toBe("1. Navigate to URL");
  });
});

describe("unsupportedAction", () => {
  it("returns failure with platform and action", () => {
    const result = unsupportedAction("WeChat", "fly");
    expect(result.success).toBe(false);
    expect(result.message).toContain("WeChat");
    expect(result.message).toContain("fly");
  });
});
