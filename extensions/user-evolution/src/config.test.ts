import { describe, expect, it } from "vitest";
import { evolutionConfigSchema } from "./config.js";

describe("evolutionConfigSchema", () => {
  it("returns all defaults for undefined input", () => {
    const result = evolutionConfigSchema.parse(undefined);
    expect(result.profileExtraction.enabled).toBe(true);
    expect(result.profileExtraction.minMessages).toBe(3);
    expect(result.feedbackDetection.enabled).toBe(true);
    expect(result.reflection.enabled).toBe(true);
    expect(result.reflection.minFeedbackCount).toBe(5);
  });

  it("returns defaults for empty object", () => {
    const result = evolutionConfigSchema.parse({});
    expect(result.profileExtraction.enabled).toBe(true);
    expect(result.profileExtraction.minMessages).toBe(3);
    expect(result.reflection.minFeedbackCount).toBe(5);
  });

  it("preserves other defaults when overriding profileExtraction.minMessages", () => {
    const result = evolutionConfigSchema.parse({
      profileExtraction: { minMessages: 10 },
    });
    expect(result.profileExtraction.enabled).toBe(true);
    expect(result.profileExtraction.minMessages).toBe(10);
    expect(result.feedbackDetection.enabled).toBe(true);
    expect(result.reflection.minFeedbackCount).toBe(5);
  });

  it("throws for invalid keys with unknown key message", () => {
    expect(() => evolutionConfigSchema.parse({ foo: 1 })).toThrow(
      'user-evolution config: unknown key "foo"',
    );
    expect(() => evolutionConfigSchema.parse({ profileExtraction: {}, bar: 2 })).toThrow(
      'user-evolution config: unknown key "bar"',
    );
  });

  it("disables features when enabled is false", () => {
    const result = evolutionConfigSchema.parse({
      profileExtraction: { enabled: false },
      feedbackDetection: { enabled: false },
      reflection: { enabled: false },
    });
    expect(result.profileExtraction.enabled).toBe(false);
    expect(result.feedbackDetection.enabled).toBe(false);
    expect(result.reflection.enabled).toBe(false);
  });

  it("returns defaults for non-object input", () => {
    expect(evolutionConfigSchema.parse("string")).toEqual(evolutionConfigSchema.parse({}));
    expect(evolutionConfigSchema.parse(42)).toEqual(evolutionConfigSchema.parse({}));
    expect(evolutionConfigSchema.parse(null)).toEqual(evolutionConfigSchema.parse({}));
    expect(evolutionConfigSchema.parse([1, 2, 3])).toEqual(evolutionConfigSchema.parse({}));
  });
});
