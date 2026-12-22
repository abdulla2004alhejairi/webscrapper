// Optional: scrapes a public Instagram profile with gallery-dl (https://github.com/mikf/gallery-dl).
// Instagram usually requires a login, so pass --cookies-from-browser firefox|chrome with a
// browser where a throwaway account is signed in. This goes against Instagram's terms and can
// get that account restricted; prefer the owner's export (--export) when possible.
import fs from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { walk } from "./util.mjs";

function hasGalleryDl() {
  return spawnSync("gallery-dl", ["--version"], { encoding: "utf8" }).status === 0;
}

export async function scrapeInstagram(handle, dir, { limit = "60", cookiesFromBrowser, sleep } = {}) {
  if (!hasGalleryDl())
    throw new Error("gallery-dl is not installed. Install it with:  sudo pacman -S gallery-dl   (or: pipx install gallery-dl)");
  const user = handle.replace(/^@/, "").replace(/^https?:\/\/(www\.)?instagram\.com\//, "").replace(/\/.*$/, "");
  const target = path.join(dir, "media", "instagram");
  await fs.mkdir(target, { recursive: true });

  const all = /^(all|0)$/i.test(String(limit));
  const args = [
    "--write-metadata",
    "-D", target,
    ...(all ? [] : ["--range", `1-${Number(limit)}`]),
    // Full runs go slower so Instagram is less likely to block the account.
    "--sleep-request", sleep || (all ? "3-8" : "2-5"),
    // Remembers finished files, so an interrupted run can simply be started again.
    "--download-archive", path.join(target, ".archive.sqlite3"),
    "-o", "include=avatar,posts,reels",
    "-o", "videos=true",
  ];
  if (cookiesFromBrowser) args.push("--cookies-from-browser", cookiesFromBrowser);
  args.push(`https://www.instagram.com/${user}/`);
  console.log(`  gallery-dl ${args.join(" ")}`);
  const run = spawnSync("gallery-dl", args, { stdio: "inherit" });
  if (run.status !== 0) console.warn("  gallery-dl exited with an error (often: login required or rate-limited). Keeping what was downloaded.");

  // gallery-dl writes <media file>.json next to each file.
  const posts = new Map();
  let profile = {};
  for (const jf of (await walk(target)).filter((f) => f.endsWith(".json"))) {
    let m;
    try {
      m = JSON.parse(await fs.readFile(jf, "utf8"));
    } catch {
      continue;
    }
    const file = jf.slice(0, -5);
    const rel = path.relative(dir, file);
    if (m.user && typeof m.user === "object") {
      const u = m.user;
      profile = {
        username: u.username ?? profile.username,
        fullName: u.full_name ?? profile.fullName,
        biography: u.biography ?? profile.biography,
        externalUrl: u.external_url ?? profile.externalUrl,
        category: u.category_name ?? profile.category,
        followers: u.edge_followed_by?.count ?? u.follower_count ?? profile.followers,
        picture: profile.picture,
      };
    }
    if (m.subcategory === "avatar") {
      profile.picture = rel;
      continue;
    }
    const key = m.post_shortcode || m.shortcode || m.post_id || rel;
    if (!posts.has(key))
      posts.set(key, {
        url: m.post_url || (m.post_shortcode ? `https://www.instagram.com/p/${m.post_shortcode}/` : null),
        date: [m.post_date, m.date].find((d) => d && !String(d).includes("Invalid")) || null,
        caption: m.description || "",
        location: m.location_slug || m.location?.name || null,
        likes: m.likes ?? null,
        tags: m.tags || [],
        media: [],
      });
    posts.get(key).media.push({ file: rel, type: m.extension || path.extname(file).slice(1) });
  }
  const hint = cookiesFromBrowser
    ? "login expired, rate-limited, or the profile is private"
    : "Instagram blocks visitors who aren't logged in. Sign in to Instagram in your browser and add --cookies-from-browser brave (or firefox/chrome)";
  if (!posts.size && !profile.username) throw new Error(`Nothing downloaded: ${hint}.`);
  if (!posts.size) console.warn(`  Only the profile was collected, no posts: ${hint}.`);
  return {
    handle: user,
    loggedIn: Boolean(cookiesFromBrowser),
    collectedAt: new Date().toISOString(),
    profile,
    posts: [...posts.values()].sort((a, b) => String(b.date).localeCompare(String(a.date))),
  };
}
