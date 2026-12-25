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
// No size cap: files stream straight to disk, so even long videos don't fill memory.
// The timeout is for a stalled connection (60 s without data), not for the whole download.
export async function download(url, destDir, { referer, minBytes = 1500 } = {}) {
  const ac = new AbortController();
  let timer = setTimeout(() => ac.abort(), 60_000);
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => ac.abort(), 60_000);
  };
  let tmp = null;
  try {
    const res = await fetch(url, {
      headers: { "user-agent": UA, ...(referer ? { referer } : {}) },
      redirect: "follow",
      signal: ac.signal,
    });
    if (!res.ok || !res.body) return null;
    let type = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    const unknown = !type || type === "application/octet-stream" || type === "binary/octet-stream";
    if (!unknown && !/^(image|video)\//.test(type)) {
      await res.body.cancel().catch(() => {});
      return null;
    }
    await fs.mkdir(destDir, { recursive: true });
    tmp = path.join(destDir, `.part-${crypto.randomUUID()}`);
    const sha = crypto.createHash("sha256");
    let bytes = 0;
    let head = Buffer.alloc(0);
    const fh = await fs.open(tmp, "w");
    try {
      for await (const chunk of res.body) {
        alive();
        const b = Buffer.from(chunk);
        if (head.length < 16) head = Buffer.concat([head, b]).subarray(0, 16);
        sha.update(b);
        bytes += b.length;
        await fh.write(b);
      }
    } finally {
      await fh.close();
    }
    if (unknown && !(type = sniff(head))) return null;
    if (bytes < minBytes) return null;
    const ext = EXT_BY_TYPE[type] || path.extname(new URL(url).pathname).slice(0, 6) || "";
    const hash = sha.digest("hex").slice(0, 16);
    const base = slugify(path.basename(new URL(url).pathname, path.extname(new URL(url).pathname))).slice(0, 40);
    const file = path.join(destDir, `${base}-${hash}${ext}`);
    if (!(await exists(file))) {
      await fs.rename(tmp, file);
      tmp = null;
    }
    return { file, bytes, type, hash };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    if (tmp) await fs.rm(tmp, { force: true });
  }
}

/** Instagram/Meta JSON exports store UTF-8 bytes as latin-1 escapes; undo that. */
export function fixMojibake(s) {
  if (typeof s !== "string" || !/[\u0080-ÿ]/.test(s) || /[^\u0000-ÿ]/.test(s)) return s;
  const fixed = Buffer.from(s, "latin1").toString("utf8");
  return fixed.includes("�") ? s : fixed;
}
