import { createHmac, createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";

type CosConfig = {
  secretId: string;
  secretKey: string;
  bucket: string;
  region: string;
  cdnDomain?: string;
};

function resolveCosConfig(): CosConfig | null {
  const secretId = process.env.COS_SECRET_ID;
  const secretKey = process.env.COS_SECRET_KEY;
  const bucket = process.env.COS_BUCKET;
  const region = process.env.COS_REGION;
  if (!secretId || !secretKey || !bucket || !region) {
    return null;
  }
  return { secretId, secretKey, bucket, region, cdnDomain: process.env.COS_CDN_DOMAIN };
}

function sha1Hex(data: string): string {
  return createHash("sha1").update(data).digest("hex");
}

function hmacSha1(key: string, data: string): string {
  return createHmac("sha1", key).update(data).digest("hex");
}

/**
 * Tencent COS v5 request signature.
 * Ref: https://cloud.tencent.com/document/product/436/7778
 *
 * SignKey        = HMAC-SHA1(SecretKey, KeyTime)
 * HttpString     = HttpMethod\nUriPathname\nHttpParameters\nHttpHeaders\n
 * StringToSign   = sha1\nSignTime\nSHA1(HttpString)\n
 * Signature      = HMAC-SHA1(SignKey, StringToSign)
 */
export async function uploadToCos(params: {
  buffer: Buffer;
  key: string;
  contentType?: string;
}): Promise<{ url: string }> {
  const cfg = resolveCosConfig();
  if (!cfg) {
    throw new Error(
      "COS not configured. Set COS_SECRET_ID, COS_SECRET_KEY, COS_BUCKET, COS_REGION.",
    );
  }

  const host = `${cfg.bucket}.cos.${cfg.region}.myqcloud.com`;
  const urlPath = `/${params.key}`;
  const url = `https://${host}${urlPath}`;
  const contentType = params.contentType ?? "application/octet-stream";

  const now = Math.floor(Date.now() / 1000);
  const keyTime = `${now};${now + 3600}`;
  const signKey = hmacSha1(cfg.secretKey, keyTime);

  // HttpString: method\nuri\nparams\nheaders\n
  const headerList = "host";
  const httpHeaders = `host=${encodeURIComponent(host).toLowerCase()}`;
  const httpString = `put\n${urlPath}\n\n${httpHeaders}\n`;
  const stringToSign = `sha1\n${keyTime}\n${sha1Hex(httpString)}\n`;
  const signature = hmacSha1(signKey, stringToSign);

  const authorization = [
    `q-sign-algorithm=sha1`,
    `q-ak=${cfg.secretId}`,
    `q-sign-time=${keyTime}`,
    `q-key-time=${keyTime}`,
    `q-header-list=${headerList}`,
    `q-url-param-list=`,
    `q-signature=${signature}`,
  ].join("&");

  const resp = await fetch(url, {
    method: "PUT",
    headers: {
      Host: host,
      Authorization: authorization,
      "Content-Type": contentType,
      "Content-Length": String(params.buffer.length),
    },
    body: new Uint8Array(params.buffer),
  });

  if (!resp.ok) {
    const body = await resp.text().catch(() => "");
    throw new Error(`COS upload failed (${resp.status}): ${body}`);
  }

  const publicUrl = cfg.cdnDomain ? `https://${cfg.cdnDomain}${urlPath}` : url;
  return { url: publicUrl };
}

/**
 * Upload a local file to COS. Returns the public URL.
 */
export async function uploadFileToCos(filePath: string, keyPrefix?: string): Promise<string> {
  const buffer = await fs.readFile(filePath);
  const ext = path.extname(filePath);
  const basename = path.basename(filePath, ext);
  const ts = Date.now();
  const key = `${keyPrefix ?? "media"}/${basename}-${ts}${ext}`;

  const mimeMap: Record<string, string> = {
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".ogg": "audio/ogg",
    ".opus": "audio/opus",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
  };
  const contentType = mimeMap[ext.toLowerCase()] ?? "application/octet-stream";

  const result = await uploadToCos({ buffer, key, contentType });
  return result.url;
}

export function isCosConfigured(): boolean {
  return resolveCosConfig() !== null;
}
