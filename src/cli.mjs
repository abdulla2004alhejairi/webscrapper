#!/usr/bin/env node
import path from "node:path";
import fs from "node:fs/promises";
import { parseArgs } from "node:util";
import { ROOT, slugify, loadData, saveData } from "./util.mjs";
import { collectWebsite } from "./website.mjs";
import { importInstagramExport } from "./instagram-export.mjs";
import { scrapeInstagram } from "./instagram-scrape.mjs";
import { collectSocial, saveSocial, knownLinks, platformOf, isProfileLink, profileKey, handleOf, toUrl, LABELS } from "./social.mjs";
import { writeReport } from "./report.mjs";

const HELP = `webscrapper: gathers a business's text, photos and videos.

Usage:
  npm run collect -- --name "Business name" [sources…] [options]

Sources (any combination; re-running adds to the same folder):
  --website <url>              Crawl the business's own website
  --export <zip|folder>        Import the owner's Instagram "Download your information" export (JSON)
  --instagram <@handle|url>    Scrape a public Instagram profile with gallery-dl (see README)
  --facebook <page|url>        Facebook page: photos, captions, profile picture   (no login needed for public pages)
  --tiktok <@handle|url>       TikTok: videos, captions, profile                  (no login needed)
  --x <@handle|url>            X / Twitter: posts, photos, videos                 (needs --cookies-from-browser)
  --youtube <@handle|url>      YouTube channel: videos, titles, descriptions      (needs yt-dlp, or uv)
  --linkedin <company|url>     LinkedIn company page: about, industry, recent posts, logo
  --telegram <channel|url>     Public Telegram channel: posts, photos, videos
  --whatsapp <number|url>      WhatsApp number / wa.me link / channel
  --snapchat, --threads, --pinterest, --bluesky, --tumblr <handle|url>
  --social <url>               Any social link; the platform is detected (repeatable)
  --all-socials                Also collect every social account linked from the website, the Instagram
                               bio and link-in-bio pages (Linktree, Taplink…)
  All platform flags can be repeated.

Options:
  --max-pages <n>              Website pages to crawl (default 30)
  --ignore-robots              Crawl pages robots.txt disallows (only with the owner's permission)
  --limit <n|all>              Posts per account (default all; a number caps it and goes faster)
  --max-videos <n|all>         YouTube videos to download (default all)
  --cookies-from-browser <b>   firefox | chrome | chromium | brave …: use that browser's logins
  --cookies <file>             cookies.txt (Netscape format) instead of a browser
  --out <dir>                  Output root (default ./output)

Output: output/<name>/report.md, business.json, text/, media/
`;

const PLATFORM_FLAGS = ["facebook", "tiktok", "x", "twitter", "youtube", "linkedin", "telegram", "whatsapp", "snapchat", "threads", "pinterest", "bluesky", "tumblr"];

const { values: a } = parseArgs({
  options: {
    name: { type: "string" },
    website: { type: "string" },
    export: { type: "string" },
    instagram: { type: "string" },
    ...Object.fromEntries(PLATFORM_FLAGS.map((f) => [f, { type: "string", multiple: true }])),
    social: { type: "string", multiple: true },
    "all-socials": { type: "boolean", default: false },
    "max-pages": { type: "string", default: "30" },
    "ignore-robots": { type: "boolean", default: false },
    limit: { type: "string", default: "all" },
    "max-videos": { type: "string", default: "all" },
    "cookies-from-browser": { type: "string" },
    cookies: { type: "string" },
    out: { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});

// [platform or null, value] for every social account asked for on the command line.
const requested = [
  ...PLATFORM_FLAGS.flatMap((f) => (a[f] || []).map((v) => [f === "twitter" ? "x" : f, v])),
  ...(a.social || []).map((v) => [null, v]),
];

// --all-socials alone (with --name) works from what an earlier run already collected.
if (a.help || !(a.website || a.export || a.instagram || requested.length || (a["all-socials"] && a.name))) {
  console.log(HELP);
  process.exit(a.help ? 0 : 1);
}

const firstSocial = requested[0] && requested[0][1].replace(/^@/, "").replace(/^https?:\/\/[^/]+\/@?/, "").split(/[/?]/)[0];
const name =
  a.name ||
  a.instagram?.replace(/^@/, "") ||
  (a.website && new URL(/^https?:/.test(a.website) ? a.website : "https://" + a.website).hostname) ||
  firstSocial ||
  "business";
const dir = path.join(a.out ? path.resolve(a.out) : path.join(ROOT, "output"), slugify(name));
await fs.mkdir(dir, { recursive: true });
const data = await loadData(dir);
data.name = name;
let failed = 0;
const socialOpts = { limit: a.limit, maxVideos: a["max-videos"], cookiesFromBrowser: a["cookies-from-browser"], cookies: a.cookies };

async function step(label, fn) {
  console.log(`\n▶ ${label}`);
  try {
    await fn();
    console.log(`✓ ${label}`);
  } catch (e) {
    failed++;
    console.error(`✗ ${label}: ${e.message}`);
  }
  await saveData(dir, data);
}

if (a.website)
  await step(`Website ${a.website}`, async () => {
    data.sources.website = await collectWebsite(a.website, dir, {
      maxPages: Number(a["max-pages"]),
      ignoreRobots: a["ignore-robots"],
    });
  });
if (a.export)
  await step(`Instagram export ${a.export}`, async () => {
    data.sources.instagramExport = await importInstagramExport(a.export, dir);
  });

const done = new Set(); // profile keys collected in this run
async function instagram(handle) {
  done.add(profileKey("instagram", toUrl("instagram", handle)));
  await step(`Instagram ${handle}`, async () => {
    data.sources.instagram = await scrapeInstagram(handle, dir, {
      limit: a.limit,
      cookiesFromBrowser: a["cookies-from-browser"],
    });
  });
}
async function social(platform, value) {
  let url;
  try {
    url = toUrl(platform, value);
  } catch (e) {
    failed++;
    return console.error(`✗ ${value}: ${e.message}`);
  }
  const p = platform || platformOf(url) || "other";
  if (p === "instagram") return instagram(url);
  if (p !== "other") done.add(profileKey(p, url));
  await step(`${LABELS[p]} ${value}`, async () => {
    const r = await collectSocial(url, dir, socialOpts, p === "other" ? null : p);
    saveSocial(data, r);
    console.log(`  ${r.posts.length} posts${r.profile?.name ? ` · ${r.profile.name}` : ""}${r.note ? `\n  note: ${r.note}` : ""}`);
  });
}

if (a.instagram) await instagram(a.instagram);
for (const [p, v] of requested) await social(p, v);

if (a["all-socials"]) {
  console.log("\n▶ Looking for more social accounts (website, Instagram bio, link-in-bio pages)…");
  const perPlatform = {};
  const maps = new Set();
  const queue = knownLinks(data);
  while (queue.length) {
    const url = queue.shift();
    const p = platformOf(url);
    if (!p || !isProfileLink(p, url)) continue;
    const key = profileKey(p, url);
    if (done.has(key)) continue;
    done.add(key);
    if (p === "maps") {
      maps.add(url);
      continue;
    }
    // Sites often link a partner's or designer's account too; two per platform is plenty.
    if ((perPlatform[p] = (perPlatform[p] || 0) + 1) > 2) {
      console.log(`  skipping ${url} (already have 2 ${LABELS[p]} accounts; pass it with --social to include it)`);
      continue;
    }
    if (p === "instagram") {
      const handle = handleOf("instagram", url);
      if (data.sources.instagram?.handle?.toLowerCase() === handle.toLowerCase()) {
        console.log(`  Instagram @${handle} was collected in an earlier run (refresh with --instagram ${handle})`);
        continue;
      }
      if (data.sources.instagram && data.sources.instagram.handle) {
        console.log(`  found another Instagram account ${url}; pass it with --instagram to collect it`);
        continue;
      }
      await instagram(handle);
      queue.push(...knownLinks(data));
      continue;
    }
    await social(p, url);
    queue.push(...knownLinks(data));
  }
  if (maps.size) data.sources.maps = [...new Set([...(data.sources.maps || []), ...maps])];
  await saveData(dir, data);
}

await writeReport(dir, data);
console.log(`\nSaved to ${dir}\n  report.md     – summary to read first\n  business.json – everything, machine-readable\n  media/, text/ – files`);
process.exit(failed ? 2 : 0);
