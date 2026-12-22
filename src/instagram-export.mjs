// Imports the zip the owner gets from Instagram:
// Settings → Accounts Centre → Your information and permissions → Download your information
// → choose the Instagram account → "All available information" (or Content) → Format: JSON,
// Media quality: High, Date range: All time.
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { walk, exists, fixMojibake } from "./util.mjs";

const MEDIA_EXT = /\.(jpe?g|png|webp|heic|gif|mp4|mov|webm|srt)$/i;

function fixAll(v) {
  if (typeof v === "string") return fixMojibake(v);
  if (Array.isArray(v)) return v.map(fixAll);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fixAll(x)]));
  return v;
}

function kindOf(file) {
  const f = file.toLowerCase();
  if (f.includes("reel")) return "reels";
  if (f.includes("stor")) return "stories";
  if (f.includes("igtv")) return "igtv";
  if (f.includes("profile_photo")) return "profile-photos";
  if (f.includes("archived")) return "archived";
  return "posts";
}

/** Turns any of Instagram's entry shapes into { caption, date, media:[{uri,date,caption}] }. */
function toPosts(json) {
  const posts = [];
  const visit = (entry) => {
    if (!entry || typeof entry !== "object") return;
    if (Array.isArray(entry.media)) {
      const media = entry.media.filter((m) => m?.uri);
      if (media.length)
        posts.push({
          caption: entry.title || media[0].title || "",
          date: entry.creation_timestamp || media[0].creation_timestamp || null,
          media: media.map((m) => ({ uri: m.uri, date: m.creation_timestamp || null, caption: m.title || "" })),
        });
    } else if (typeof entry.uri === "string" && MEDIA_EXT.test(entry.uri)) {
      posts.push({
        caption: entry.title || "",
        date: entry.creation_timestamp || null,
        media: [{ uri: entry.uri, date: entry.creation_timestamp || null, caption: entry.title || "" }],
      });
    }
  };
  const arrays = Array.isArray(json) ? [json] : Object.values(json || {}).filter(Array.isArray);
  for (const arr of arrays) arr.forEach(visit);
  return posts;
}

function readStringMap(json) {
  const out = {};
  const users = json?.profile_user || [];
  for (const u of users)
    for (const [k, v] of Object.entries(u.string_map_data || {})) if (v?.value) out[k] = v.value;
  return out;
}

export async function importInstagramExport(input, dir) {
  const src = path.resolve(input);
  let root = src;
  if ((await fs.stat(src)).isFile()) {
    root = path.join(dir, "_instagram-export-unzipped");
    await fs.rm(root, { recursive: true, force: true });
    await fs.mkdir(root, { recursive: true });
    console.log("  unzipping…");
    execFileSync("unzip", ["-q", "-o", src, "-d", root], { stdio: "inherit" });
  }
  const files = await walk(root);
  const jsonFiles = files.filter((f) => f.endsWith(".json"));
  if (!jsonFiles.length && files.some((f) => f.endsWith(".html")))
    throw new Error(
      "This export is in HTML format. Ask the owner to request it again with Format: JSON (Media quality: High).",
    );

  const result = { collectedAt: new Date().toISOString(), profile: {}, posts: [], counts: {} };
  const mediaRoot = path.join(dir, "media", "instagram-export");

  for (const jf of jsonFiles) {
    const name = path.basename(jf);
    let json;
    try {
      json = fixAll(JSON.parse(await fs.readFile(jf, "utf8")));
    } catch {
      continue;
    }
    if (/personal_information|account_information|professional_information/.test(name)) {
      Object.assign(result.profile, readStringMap(json));
      continue;
    }
    if (!/(posts_\d+|reels|stories|igtv_videos|profile_photos|archived_posts|other_content)\.json$/.test(name)) continue;
    const kind = kindOf(name);
    for (const post of toPosts(json)) {
      for (const m of post.media) {
        // uri is relative to the export root; find which ancestor of the JSON file holds it.
        let found = null;
        for (let d = path.dirname(jf); d.startsWith(root); d = path.dirname(d)) {
          const cand = path.join(d, m.uri);
          if (cand.startsWith(root) && (await exists(cand))) {
            found = cand;
            break;
          }
          if (d === root) break;
        }
        if (!found) {
          m.file = null;
          continue;
        }
        const dest = path.join(mediaRoot, kind, path.basename(found));
        await fs.mkdir(path.dirname(dest), { recursive: true });
        await fs.copyFile(found, dest);
        m.file = path.relative(dir, dest);
      }
      const toIso = (t) => (t ? new Date(t * 1000).toISOString() : null);
      result.posts.push({
        kind,
        date: toIso(post.date),
        caption: post.caption,
        media: post.media.map((m) => ({ file: m.file, date: toIso(m.date), caption: m.caption !== post.caption ? m.caption : undefined })),
      });
      result.counts[kind] = (result.counts[kind] || 0) + 1;
    }
  }
  result.posts.sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  return result;
}
