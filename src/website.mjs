import path from "node:path";
import fs from "node:fs/promises";
import * as cheerio from "cheerio";
import { UA, sleep, download } from "./util.mjs";

const SKIP_EXT =
  /\.(jpe?g|png|gif|webp|svg|avif|ico|mp4|webm|mov|mp3|wav|pdf|zip|rar|docx?|xlsx?|pptx?|css|js|json|xml|txt)$/i;

const SOCIAL = [
  ["instagram", /instagram\.com\//i],
  ["facebook", /(facebook|fb)\.com\//i],
  ["tiktok", /tiktok\.com\//i],
  ["x", /(twitter|x)\.com\//i],
  ["youtube", /(youtube\.com|youtu\.be)\//i],
  ["snapchat", /snapchat\.com\//i],
  ["linkedin", /linkedin\.com\//i],
  ["whatsapp", /(wa\.me|whatsapp\.com)\//i],
  ["maps", /(google\.[a-z.]+\/maps|maps\.app\.goo\.gl|goo\.gl\/maps|maps\.google)/i],
  ["booking", /(booking\.com|airbnb\.|tripadvisor\.)/i],
];

const PHONE_RE = /(?:\+|00)\d{1,3}[\s-]?\(?\d{1,4}\)?(?:[\s-]?\d{2,4}){2,4}/g;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

const host = (u) => new URL(u).hostname.replace(/^www\./, "");
const canon = (u) => u.replace(/#.*$/, "").replace(/\/index\.(html?|php)$/i, "/");

function normalizeStart(u) {
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  return new URL(u).href;
}

async function getRobots(origin) {
  try {
    const res = await fetch(origin + "/robots.txt", { headers: { "user-agent": UA }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return [];
    const rules = [];
    let applies = false;
    for (const raw of (await res.text()).split("\n")) {
      const line = raw.replace(/#.*/, "").trim();
      const [k, ...rest] = line.split(":");
      const v = rest.join(":").trim();
      if (/^user-agent$/i.test(k)) applies = v === "*";
      else if (applies && /^disallow$/i.test(k) && v) rules.push(v);
    }
    return rules;
  } catch {
    return [];
  }
}

function bestFromSrcset(srcset) {
  let best = null;
  let bestW = -1;
  for (const part of srcset.split(",")) {
    const [u, d] = part.trim().split(/\s+/);
    if (!u) continue;
    const w = parseFloat(d) || 1;
    if (w > bestW) [best, bestW] = [u, w];
  }
  return best;
}

function flattenLd(node, out = []) {
  if (Array.isArray(node)) node.forEach((n) => flattenLd(n, out));
  else if (node && typeof node === "object") {
    if (node["@graph"]) flattenLd(node["@graph"], out);
    if (node["@type"]) out.push(node);
  }
  return out;
}

export async function collectWebsite(startUrl, dir, { maxPages = Infinity, ignoreRobots = false, delayMs = 600 } = {}) {
  const start = normalizeStart(startUrl);
  const site = host(start);
  const origin = new URL(start).origin;
  const disallow = ignoreRobots ? [] : await getRobots(origin);

  const queue = [start];
  const seen = new Set([canon(start)]);
  const seenText = new Set();
  const pages = [];
  const media = new Map(); // url -> {kind, alt, page}
  const emails = new Set();
  const phones = new Set();
  const socials = {};
  const embeds = new Set();
  const structured = [];
  const meta = {};

  while (queue.length && pages.length < maxPages) {
    const url = queue.shift();
    const p = new URL(url).pathname;
    if (disallow.some((rule) => p.startsWith(rule))) continue;

    let html;
    let finalUrl = url;
    try {
      const res = await fetch(url, { headers: { "user-agent": UA, "accept-language": "en,ar;q=0.8" }, signal: AbortSignal.timeout(30_000) });
      if (!res.ok || !(res.headers.get("content-type") || "").includes("text/html")) continue;
      finalUrl = res.url;
      if (host(finalUrl) !== site) continue;
      html = await res.text();
    } catch {
      continue;
    }
    process.stdout.write(`  page ${pages.length + 1}: ${finalUrl}\n`);
    const $ = cheerio.load(html);
    const abs = (u) => {
      try {
        return new URL(u, finalUrl).href;
      } catch {
        return null;
      }
    };

    // Structured data (schema.org) – best source for hours, address, phone.
    $('script[type="application/ld+json"]').each((_, el) => {
      try {
        structured.push(...flattenLd(JSON.parse($(el).text())));
      } catch {}
    });

    if (!pages.length) {
      meta.lang = $("html").attr("lang") || null;
      meta.dir = $("html").attr("dir") || null;
      meta.siteName = $('meta[property="og:site_name"]').attr("content") || null;
      meta.themeColor = $('meta[name="theme-color"]').attr("content") || null;
    }
    $('link[rel~="icon"], link[rel="apple-touch-icon"]').each((_, el) => {
      const u = abs($(el).attr("href"));
      if (u) media.set(u, { kind: "icon", page: finalUrl });
    });
    const og = $('meta[property="og:image"]').attr("content");
    if (og && abs(og)) media.set(abs(og), { kind: "og-image", page: finalUrl });

    // Links: crawl queue, contacts, socials
    $("a[href]").each((_, el) => {
      const href = $(el).attr("href").trim();
      if (/^mailto:/i.test(href)) return void emails.add(decodeURIComponent(href.slice(7).split("?")[0]));
      if (/^tel:/i.test(href)) return void phones.add(decodeURIComponent(href.slice(4)).replace(/\s+/g, " "));
      const u = abs(href);
      if (!u || !/^https?:/.test(u)) return;
      // WhatsApp links keep their query: the number is often in ?phone=.
      for (const [name, re] of SOCIAL) if (re.test(u)) (socials[name] ??= new Set()).add(name === "whatsapp" ? u : u.split("?")[0]);
      const clean = canon(u);
      if (host(clean) === site && !SKIP_EXT.test(new URL(clean).pathname) && !seen.has(clean)) {
        seen.add(clean);
        queue.push(clean);
      }
    });
    $("iframe[src]").each((_, el) => {
      const u = abs($(el).attr("src"));
      if (u && /(youtube|vimeo|google\.[a-z.]+\/maps|instagram)/i.test(u)) embeds.add(u);
    });

    // Images & videos
    $("img, source").each((_, el) => {
      const $el = $(el);
      if (Number($el.attr("width")) <= 2 && $el.attr("width")) return;
      const srcset = $el.attr("srcset") || $el.attr("data-srcset");
      const src =
        (srcset && bestFromSrcset(srcset)) || $el.attr("data-src") || $el.attr("data-lazy-src") || $el.attr("src");
      const u = src && !src.startsWith("data:") ? abs(src) : null;
      if (u && !media.has(u)) media.set(u, { kind: $el.parent().is("video") ? "video" : "image", alt: $el.attr("alt") || null, page: finalUrl });
    });
    $("video[src], video[poster]").each((_, el) => {
      for (const [attr, kind] of [["src", "video"], ["poster", "image"]]) {
        const u = $(el).attr(attr) && abs($(el).attr(attr));
        if (u) media.set(u, { kind, page: finalUrl });
      }
    });
    $("[style*='url(']").each((_, el) => {
      for (const m of ($(el).attr("style") || "").matchAll(/url\(['"]?([^'")]+)['"]?\)/g)) {
        const u = !m[1].startsWith("data:") && abs(m[1]);
        if (u && !media.has(u)) media.set(u, { kind: "image", page: finalUrl });
      }
    });

    // Text: keep blocks not already seen on earlier pages (drops repeated nav/footer)
    $("script, style, noscript, svg, template").remove();
    const blocks = [];
    $("h1, h2, h3, h4, p, li, blockquote, address, td, dd, figcaption").each((_, el) => {
      const $el = $(el);
      if ($el.find("p, li, h1, h2, h3, h4").length) return;
      const t = $el.text().replace(/\s+/g, " ").trim();
      if (t.length < 2 || seenText.has(t)) return;
      seenText.add(t);
      const tag = el.tagName.toLowerCase();
      blocks.push(/^h\d$/.test(tag) ? `${"#".repeat(Number(tag[1]))} ${t}` : t);
    });
    const bodyText = $("body").text().replace(/\s+/g, " ");
    for (const m of bodyText.match(EMAIL_RE) || []) if (!/\.(png|jpe?g|webp|gif)$/i.test(m)) emails.add(m);
    for (const m of bodyText.match(PHONE_RE) || []) phones.add(m.trim());

    pages.push({
      url: finalUrl,
      title: $("title").first().text().trim() || null,
      description: $('meta[name="description"]').attr("content") || $('meta[property="og:description"]').attr("content") || null,
      text: blocks,
    });
    await sleep(delayMs);
  }

  // Download media
  const mediaDir = path.join(dir, "media", "website");
  const saved = [];
  let i = 0;
  for (const [url, info] of media) {
    i++;
    process.stdout.write(`\r  media ${i}/${media.size}   `);
    const r = await download(url, mediaDir, { referer: origin, minBytes: info.kind === "icon" ? 100 : 1500 });
    if (r && !saved.some((s) => s.hash === r.hash))
      saved.push({ ...info, url, file: path.relative(dir, r.file), bytes: r.bytes, type: r.type, hash: r.hash });
  }
  if (media.size) process.stdout.write("\n");

  // Pages as readable text files
  const pagesDir = path.join(dir, "text", "website");
  await fs.mkdir(pagesDir, { recursive: true });
  const all = pages
    .map((p) => `===== ${p.title || ""}\n${p.url}\n${p.description ? `\n> ${p.description}\n` : ""}\n${p.text.join("\n\n")}\n`)
    .join("\n\n");
  await fs.writeFile(path.join(pagesDir, "all-pages.md"), all);

  return {
    url: start,
    collectedAt: new Date().toISOString(),
    robotsRespected: !ignoreRobots,
    meta,
    pages,
    emails: [...emails],
    phones: [...phones],
    socials: Object.fromEntries(Object.entries(socials).map(([k, v]) => [k, [...v]])),
    embeds: [...embeds],
    structuredData: structured,
    media: saved.map(({ hash, ...m }) => m),
  };
}
