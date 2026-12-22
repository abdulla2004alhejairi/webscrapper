#!/usr/bin/env node
import path from "node:path";
import fs from "node:fs/promises";
import { parseArgs } from "node:util";
import { ROOT, slugify, loadData, saveData } from "./util.mjs";
import { collectWebsite } from "./website.mjs";
import { importInstagramExport } from "./instagram-export.mjs";
import { scrapeInstagram } from "./instagram-scrape.mjs";
import { writeReport } from "./report.mjs";

const HELP = `webscrapper: gathers a business's text, photos and videos.

Usage:
  npm run collect -- --name "Business name" [sources…] [options]

Sources (any combination; re-running adds to the same folder):
  --website <url>              Crawl the business's own website
  --export <zip|folder>        Import the owner's Instagram "Download your information" export (JSON)
  --instagram <@handle|url>    Scrape a public Instagram profile with gallery-dl (optional, see README)

Options:
  --max-pages <n>              Website pages to crawl (default 30)
  --ignore-robots              Crawl pages robots.txt disallows (only with the owner's permission)
  --limit <n|all>              Instagram items to scrape (default 60; "all" = every post, slower)
  --cookies-from-browser <b>   firefox | chrome | chromium | brave …: use that browser's Instagram login
  --out <dir>                  Output root (default ./output)

Output: output/<name>/report.md, business.json, text/, media/
`;

const { values: a } = parseArgs({
  options: {
    name: { type: "string" },
    website: { type: "string" },
    export: { type: "string" },
    instagram: { type: "string" },
    "max-pages": { type: "string", default: "30" },
    "ignore-robots": { type: "boolean", default: false },
    limit: { type: "string", default: "60" },
    "cookies-from-browser": { type: "string" },
    out: { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});

if (a.help || !(a.website || a.export || a.instagram)) {
  console.log(HELP);
  process.exit(a.help ? 0 : 1);
}

const name = a.name || a.instagram?.replace(/^@/, "") || (a.website && new URL(/^https?:/.test(a.website) ? a.website : "https://" + a.website).hostname) || "business";
const dir = path.join(a.out ? path.resolve(a.out) : path.join(ROOT, "output"), slugify(name));
await fs.mkdir(dir, { recursive: true });
const data = await loadData(dir);
data.name = name;
let failed = 0;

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
if (a.instagram)
  await step(`Instagram ${a.instagram}`, async () => {
    data.sources.instagram = await scrapeInstagram(a.instagram, dir, {
      limit: a.limit,
      cookiesFromBrowser: a["cookies-from-browser"],
    });
  });

await writeReport(dir, data);
console.log(`\nSaved to ${dir}\n  report.md     – summary to read first\n  business.json – everything, machine-readable\n  media/, text/ – files`);
process.exit(failed ? 2 : 0);
