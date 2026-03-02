import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isCosConfigured, uploadFileToCos, uploadToCos } from "./cos-upload.js";

const COS_VARS = ["COS_SECRET_ID", "COS_SECRET_KEY", "COS_BUCKET", "COS_REGION"] as const;

const mockReadFile = vi.fn();
vi.mock("node:fs/promises", () => ({
  readFile: (...args: unknown[]) => mockReadFile(...args),
}));

function setCosEnv(overrides: Partial<Record<(typeof COS_VARS)[number], string>> = {}): void {
  const defaults = {
    COS_SECRET_ID: "sk-id",
    COS_SECRET_KEY: "sk-key",
    COS_BUCKET: "my-bucket",
    COS_REGION: "ap-guangzhou",
  };
  for (const k of COS_VARS) {
    process.env[k] = overrides[k] ?? defaults[k];
  }
}

function clearCosEnv(): void {
  for (const k of COS_VARS) {
    delete process.env[k];
  }
  delete process.env.COS_CDN_DOMAIN;
}

describe("cos-upload", () => {
  let savedEnv: Record<string, string | undefined>;

  beforeEach(() => {
    savedEnv = { ...process.env };
    mockReadFile.mockResolvedValue(Buffer.from("file-content"));
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    vi.unstubAllGlobals();
  });

  describe("isCosConfigured", () => {
    it("returns false when vars missing", () => {
      clearCosEnv();
      expect(isCosConfigured()).toBe(false);
    });

    it("returns false when one var missing", () => {
      setCosEnv();
      delete process.env.COS_REGION;
      expect(isCosConfigured()).toBe(false);
    });

    it("returns true when all required vars set", () => {
      setCosEnv();
      expect(isCosConfigured()).toBe(true);
    });
  });

  describe("uploadToCos", () => {
    it("throws when not configured", async () => {
      clearCosEnv();
      await expect(uploadToCos({ buffer: Buffer.from("x"), key: "test/key" })).rejects.toThrow(
        "COS not configured",
      );
    });

    it("succeeds and returns url when configured", async () => {
      setCosEnv();
      const mockFetch = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal("fetch", mockFetch);

      const result = await uploadToCos({
        buffer: Buffer.from("content"),
        key: "media/file.png",
        contentType: "image/png",
      });

      expect(result.url).toContain("my-bucket.cos.ap-guangzhou.myqcloud.com");
      expect(result.url).toContain("/media/file.png");
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining("my-bucket.cos.ap-guangzhou.myqcloud.com"),
        expect.objectContaining({
          method: "PUT",
          headers: expect.objectContaining({
            "Content-Type": "image/png",
            "Content-Length": "7",
          }),
        }),
      );
    });

    it("uses cdnDomain when set", async () => {
      setCosEnv();
      process.env.COS_CDN_DOMAIN = "cdn.example.com";
      const mockFetch = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal("fetch", mockFetch);

      const result = await uploadToCos({
        buffer: Buffer.from("x"),
        key: "media/file.png",
      });

      expect(result.url).toBe("https://cdn.example.com/media/file.png");
    });

    it("throws on upload failure", async () => {
      setCosEnv();
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValue({ ok: false, status: 403, text: () => Promise.resolve("denied") }),
      );

      await expect(uploadToCos({ buffer: Buffer.from("x"), key: "media/x.png" })).rejects.toThrow(
        "COS upload failed",
      );
    });
  });

  describe("uploadFileToCos", () => {
    it("reads file and uploads with correct key", async () => {
      setCosEnv();
      mockReadFile.mockResolvedValue(Buffer.from("wav-bytes"));
      const mockFetch = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal("fetch", mockFetch);

      const testFile = path.join("/tmp", "cos-upload-test", "audio.wav");
      const url = await uploadFileToCos(testFile, "uploads");

      expect(mockReadFile).toHaveBeenCalledWith(testFile);
      expect(url).toMatch(/^https:\/\//);
      expect(url).toContain("/uploads/");
      expect(url).toContain("audio-");
      expect(url).toContain(".wav");
    });

    it("uses default keyPrefix when omitted", async () => {
      setCosEnv();
      const mockFetch = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal("fetch", mockFetch);

      const url = await uploadFileToCos("/tmp/test.jpg");

      expect(url).toContain("/media/");
    });
  });

  describe("MIME detection", () => {
    it("uses correct content types for known extensions", async () => {
      setCosEnv();
      const capturedHeaders: Record<string, string>[] = [];
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockImplementation(async (_url: string, opts?: { headers?: Record<string, string> }) => {
            if (opts?.headers) {
              capturedHeaders.push(opts.headers);
            }
            return { ok: true };
          }),
      );

      await uploadFileToCos("/tmp/test.mp3", "media");
      expect(capturedHeaders[0]["Content-Type"]).toBe("audio/mpeg");

      await uploadFileToCos("/tmp/test.png", "media");
      expect(capturedHeaders[1]["Content-Type"]).toBe("image/png");

      await uploadFileToCos("/tmp/test.mp4", "media");
      expect(capturedHeaders[2]["Content-Type"]).toBe("video/mp4");

      await uploadFileToCos("/tmp/test.wav", "media");
      expect(capturedHeaders[3]["Content-Type"]).toBe("audio/wav");

      await uploadFileToCos("/tmp/test.unknown", "media");
      expect(capturedHeaders[4]["Content-Type"]).toBe("application/octet-stream");
    });
  });
});
