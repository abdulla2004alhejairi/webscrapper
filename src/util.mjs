import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function slugify(s) {
  return (
    String(s)
      .toLowerCase()
      .normalize("NFKC")
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "business"
  );
}

export async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

export async function walk(dir) {
  const out = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else if (e.isFile()) out.push(p);
  }
  return out;
}

export async function loadData(dir) {
  try {
    return JSON.parse(await fs.readFile(path.join(dir, "business.json"), "utf8"));
  } catch {
    return { sources: {} };
  }
}

export async function saveData(dir, data) {
  data.updatedAt = new Date().toISOString();
  await fs.writeFile(path.join(dir, "business.json"), JSON.stringify(data, null, 2));
}

const EXT_BY_TYPE = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/svg+xml": ".svg",
  "image/avif": ".avif",
  "image/x-icon": ".ico",
  "image/vnd.microsoft.icon": ".ico",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "video/quicktime": ".mov",
};

const MAX_BYTES = 300 * 1024 * 1024;

/** Some CDNs (e.g. WhatsApp's) send no content-type: tell images/videos apart by their first bytes. */
function sniff(buf) {
  const hex = buf.subarray(0, 12).toString("hex");
  if (hex.startsWith("ffd8ff")) return "image/jpeg";
  if (hex.startsWith("89504e47")) return "image/png";
  if (hex.startsWith("474946")) return "image/gif";
  if (hex.startsWith("52494646") && buf.subarray(8, 12).toString() === "WEBP") return "image/webp";
  if (buf.subarray(4, 8).toString() === "ftyp") return /^(avif|avis)/.test(buf.subarray(8, 12).toString()) ? "image/avif" : "video/mp4";
  if (hex.startsWith("1a45dfa3")) return "video/webm";
  return null;
}

/** Download an image/video. Returns { file, bytes, type } or null (skipped). */
export async function download(url, destDir, { referer, minBytes = 1500 } = {}) {
  try {
    const res = await fetch(url, {
      headers: { "user-agent": UA, ...(referer ? { referer } : {}) },
      redirect: "follow",
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) return null;
    let type = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    const unknown = !type || type === "application/octet-stream" || type === "binary/octet-stream";
    if (!unknown && !/^(image|video)\//.test(type)) return null;
    const len = Number(res.headers.get("content-length") || 0);
    if (len > MAX_BYTES) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (unknown && !(type = sniff(buf))) return null;
    if (buf.length < minBytes || buf.length > MAX_BYTES) return null;
    let ext = EXT_BY_TYPE[type] || path.extname(new URL(url).pathname).slice(0, 6) || "";
    const hash = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 16);
    const base = slugify(path.basename(new URL(url).pathname, path.extname(new URL(url).pathname))).slice(0, 40);
    const file = path.join(destDir, `${base}-${hash}${ext}`);
    await fs.mkdir(destDir, { recursive: true });
    if (!(await exists(file))) await fs.writeFile(file, buf);
    return { file, bytes: buf.length, type, hash };
  } catch {
    return null;
  }
}

/** Instagram/Meta JSON exports store UTF-8 bytes as latin-1 escapes; undo that. */
export function fixMojibake(s) {
  if (typeof s !== "string" || !/[\u0080-ÿ]/.test(s) || /[^\u0000-ÿ]/.test(s)) return s;
  const fixed = Buffer.from(s, "latin1").toString("utf8");
  return fixed.includes("�") ? s : fixed;
}
