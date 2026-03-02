import { describe, expect, it } from "vitest";
import {
  CORE_TOOL_GROUPS,
  resolveCoreToolProfilePolicy,
  listCoreToolSections,
  resolveCoreToolProfiles,
  isKnownCoreToolId,
  PROFILE_OPTIONS,
} from "./tool-catalog.js";

describe("resolveCoreToolProfilePolicy", () => {
  it('"coding" returns an allow list containing "read", "write", "edit", "exec"', () => {
    const policy = resolveCoreToolProfilePolicy("coding");
    expect(policy).toBeDefined();
    expect(policy?.allow).toContain("read");
    expect(policy?.allow).toContain("write");
    expect(policy?.allow).toContain("edit");
    expect(policy?.allow).toContain("exec");
  });

  it('"full" returns undefined (no restrictions)', () => {
    const policy = resolveCoreToolProfilePolicy("full");
    expect(policy).toBeUndefined();
  });

  it('"minimal" returns allow list with "session_status"', () => {
    const policy = resolveCoreToolProfilePolicy("minimal");
    expect(policy).toBeDefined();
    expect(policy?.allow).toContain("session_status");
  });

  it("undefined/null/invalid profile returns undefined", () => {
    expect(resolveCoreToolProfilePolicy(undefined)).toBeUndefined();
    expect(resolveCoreToolProfilePolicy(null as unknown as string)).toBeUndefined();
    expect(resolveCoreToolProfilePolicy("invalid_profile")).toBeUndefined();
  });
});

describe("listCoreToolSections", () => {
  it("returns non-empty array of sections", () => {
    const sections = listCoreToolSections();
    expect(sections).toBeInstanceOf(Array);
    expect(sections.length).toBeGreaterThan(0);
  });

  it("each section has id, label, and non-empty tools array", () => {
    const sections = listCoreToolSections();
    for (const section of sections) {
      expect(section).toHaveProperty("id");
      expect(section).toHaveProperty("label");
      expect(section).toHaveProperty("tools");
      expect(Array.isArray(section.tools)).toBe(true);
      expect(section.tools.length).toBeGreaterThan(0);
    }
  });

  it('known sections like "fs", "media" exist', () => {
    const sections = listCoreToolSections();
    const ids = sections.map((s) => s.id);
    expect(ids).toContain("fs");
    expect(ids).toContain("media");
  });
});

describe("resolveCoreToolProfiles", () => {
  it('known tool "read" returns ["coding"]', () => {
    const profiles = resolveCoreToolProfiles("read");
    expect(profiles).toEqual(["coding"]);
  });

  it("unknown tool returns []", () => {
    const profiles = resolveCoreToolProfiles("nonexistent_tool");
    expect(profiles).toEqual([]);
  });
});

describe("isKnownCoreToolId", () => {
  it('"read" returns true', () => {
    expect(isKnownCoreToolId("read")).toBe(true);
  });

  it('"nonexistent_tool" returns false', () => {
    expect(isKnownCoreToolId("nonexistent_tool")).toBe(false);
  });
});

describe("CORE_TOOL_GROUPS", () => {
  it('"group:openclaw" exists and is non-empty', () => {
    const openclaw = CORE_TOOL_GROUPS["group:openclaw"];
    expect(openclaw).toBeDefined();
    expect(openclaw.length).toBeGreaterThan(0);
  });

  it('"group:fs" exists with file tools', () => {
    const fs = CORE_TOOL_GROUPS["group:fs"];
    expect(fs).toBeDefined();
    expect(fs).toContain("read");
    expect(fs).toContain("write");
    expect(fs).toContain("edit");
  });
});

describe("PROFILE_OPTIONS", () => {
  it("is an array of profile options", () => {
    expect(PROFILE_OPTIONS).toBeInstanceOf(Array);
    expect(PROFILE_OPTIONS.length).toBeGreaterThan(0);
    for (const opt of PROFILE_OPTIONS) {
      expect(opt).toHaveProperty("id");
      expect(opt).toHaveProperty("label");
    }
  });
});
