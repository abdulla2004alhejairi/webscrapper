// Social media other than Instagram (Instagram stays in instagram-scrape.mjs / instagram-export.mjs).
//
//  gallery-dl : Facebook, X, TikTok, Snapchat, Pinterest, Bluesky, Tumblr
//  yt-dlp     : YouTube (run through `uvx` when yt-dlp itself isn't installed)
//  own reader : LinkedIn company pages, Telegram channels, WhatsApp links/channels,
//               link-in-bio pages (Linktree, Taplink…), Threads (profile summary only)
//
// Every collector returns the same shape:
//   { platform, label, url, handle, method, loggedIn, collectedAt, profile, posts, links?, note? }
//   profile: { name, username, bio, followers, website, location, phones, picture, cover, … }
//   posts:   [{ url, date, text, likes, media: [{ file, type }] }]
import fs from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";
import * as cheerio from "cheerio";
import { UA, walk, download, slugify, exists, sleep } from "./util.mjs";

const PLATFORMS = [
  ["instagram", "Instagram", /(^|\.)(instagram\.com|instagr\.am)$/],
  ["facebook", "Facebook", /(^|\.)(facebook\.com|fb\.com|fb\.me|fb\.watch)$/],
  ["x", "X (Twitter)", /(^|\.)(x\.com|twitter\.com)$/],
  ["tiktok", "TikTok", /(^|\.)tiktok\.com$/],
  ["youtube", "YouTube", /(^|\.)(youtube\.com|youtu\.be)$/],
  ["snapchat", "Snapchat", /(^|\.)snapchat\.com$/],
  ["linkedin", "LinkedIn", /(^|\.)linkedin\.com$/],
  ["whatsapp", "WhatsApp", /(^|\.)(wa\.me|wa\.link|whatsapp\.com)$/],
  ["threads", "Threads", /(^|\.)threads\.(net|com)$/],
  ["telegram", "Telegram", /(^|\.)(t\.me|telegram\.me|telegram\.dog)$/],
  ["pinterest", "Pinterest", /(^|\.)(pinterest\.[a-z.]+|pin\.it)$/],
  ["bluesky", "Bluesky", /(^|\.)bsky\.app$/],
  ["tumblr", "Tumblr", /(^|\.)tumblr\.com$/],
  [
    "linkinbio",
    "Link-in-bio page",
    /(^|\.)(linktr\.ee|taplink\.(cc|at|ws)|beacons\.ai|bio\.link|lnk\.bio|linkin\.bio|campsite\.bio|solo\.to|allmylinks\.com|hoo\.be|tap\.bio|linkr\.bio)$/,
  ],
];
export const LABELS = Object.fromEntries([...PLATFORMS.map(([k, l]) => [k, l]), ["maps", "Map"], ["other", "Other page"]]);
export const SOCIAL_KEYS = PLATFORMS.map(([k]) => k).filter((k) => k !== "linkinbio");

const BASE = {
  instagram: "https://www.instagram.com/",
  facebook: "https://www.facebook.com/",
  x: "https://x.com/",
  tiktok: "https://www.tiktok.com/@",
  youtube: "https://www.youtube.com/@",
  snapchat: "https://www.snapchat.com/add/",
  linkedin: "https://www.linkedin.com/company/",
  whatsapp: "https://wa.me/",
  threads: "https://www.threads.com/@",
  telegram: "https://t.me/",
  pinterest: "https://www.pinterest.com/",
  bluesky: "https://bsky.app/profile/",
  tumblr: "https://www.tumblr.com/",
};

const host = (u) => u.hostname.toLowerCase().replace(/^(www|m|mobile|web)\./, "");
const segsOf = (u) => u.pathname.split("/").filter(Boolean);
const isAll = (n) => /^(all|0)$/i.test(String(n));
const set = (o, k, v) => {
  if (v !== undefined && v !== null && v !== "" && o[k] == null) o[k] = v;
};
const validDate = (d) => (d && !String(d).includes("Invalid") ? String(d) : null);
const stripHtml = (s) => (typeof s === "string" ? s.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "").trim() : "");

/** Which platform a URL belongs to ("maps" for map links), or null. */
export function platformOf(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const h = host(u);
  if (/^maps\.app\.goo\.gl$|^maps\.google\./.test(h) || (/^goo\.gl$/.test(h) && u.pathname.startsWith("/maps")) || (/^google\.[a-z.]+$/.test(h) && u.pathname.startsWith("/maps")))
    return "maps";
  for (const [key, , re] of PLATFORMS) if (re.test(h)) return key;
  return null;
}

/** "@handle", "handle", "domain.com/x" or a full URL → full URL. */
export function toUrl(platform, value) {
  const v = String(value).trim();
  if (/^https?:\/\//i.test(v)) return v;
  if (/^[\w-]+(\.[\w-]+)+\//.test(v)) return "https://" + v;
  if (platform === "whatsapp") return BASE.whatsapp + v.replace(/^\+|^00/, "").replace(/\D/g, "");
  if (!BASE[platform]) throw new Error(`Give a full URL for ${platform}`);
  return BASE[platform] + v.replace(/^@/, "");
}

export function whatsappPhone(u) {
  const segs = segsOf(u);
  let digits = null;
  if (/wa\.me$/.test(host(u))) digits = segs[0] === "c" || segs[0] === "message" ? segs[1] : segs[0];
  else digits = u.searchParams.get("phone");
  digits = digits?.replace(/\D/g, "");
  return digits && digits.length >= 7 ? "+" + digits : null;
}

const JUNK = {
  facebook: /^\/(sharer|share|dialog|plugins|tr|login|privacy|policies|help|hashtag|groups\/?$|events\/?$)/i,
  x: /^\/(intent|share|hashtag|search|home|i\/|login|tos|privacy)/i,
  linkedin: /^\/(shareArticle|sharing|feed|login|signup|legal|cws)/i,
  pinterest: /^\/(pin\/create|search)/i,
  instagram: /^\/(p|reel|reels|tv|explore|accounts|stories)\//i,
  tiktok: /\/video\/|^\/(tag|discover|music|embed)\//i,
  youtube: /^\/(watch|embed|shorts|results|playlist|live)\b/i,
  telegram: /^\/(share)/i,
};

/** Is this a link to an account/page worth collecting (not a share button or a single post)? */
export function isProfileLink(platform, url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (platform === "maps" || platform === "linkinbio") return true;
  if (platform === "whatsapp")
    return Boolean(whatsappPhone(u)) || /^\/channel\//.test(u.pathname) || /^chat\./.test(u.hostname) || /wa\.link$/.test(u.hostname);
  if (platform === "youtube" && /youtu\.be$/.test(u.hostname)) return false;
  if (u.pathname === "/" || u.pathname === "") return false;
  return !(JUNK[platform] && JUNK[platform].test(u.pathname));
}

/** Same account → same key, so the same profile linked twice is collected once. */
export function profileKey(platform, url) {
  const u = new URL(url);
  const segs = segsOf(u).map((s) => s.toLowerCase());
  if (platform === "whatsapp") return `whatsapp:${whatsappPhone(u) || host(u) + "/" + segs.join("/")}`;
  if (platform === "facebook" && segs[0] === "profile.php") return `facebook:${u.searchParams.get("id")}`;
  if (platform === "facebook" && segs[0] === "pages") return `facebook:${segs.at(-1)}`;
  if (platform === "maps" || platform === "linkinbio") return `${platform}:${host(u)}/${segs.join("/")}`;
  if (["telegram", "snapchat"].includes(platform) && ["s", "add"].includes(segs[0])) segs.shift();
  const two = ["company", "school", "showcase", "in", "channel", "c", "user", "profile"];
  const n = two.includes(segs[0]) ? 2 : 1;
  return `${platform}:${segs.slice(0, n).join("/").replace(/^@/, "")}`;
}

export function handleOf(platform, url) {
  const u = new URL(url);
  const segs = segsOf(u);
  if (platform === "whatsapp") return whatsappPhone(u) || segs.at(-1) || host(u);
  if (platform === "facebook" && segs[0] === "profile.php") return u.searchParams.get("id");
  if (["telegram", "snapchat"].includes(platform) && ["s", "add"].includes(segs[0])) segs.shift();
  const two = ["company", "school", "showcase", "in", "channel", "c", "user", "profile"];
  const s = two.includes(segs[0]) ? segs[1] : segs[0];
  return (s || host(u)).replace(/^@/, "");
}

// ---------- HTML helpers ----------

async function getHtml(url) {
  try {
    const res = await fetch(url, {
      headers: { "user-agent": UA, "accept-language": "en,ar;q=0.8" },
      redirect: "follow",
      signal: AbortSignal.timeout(30_000),
    });
    const html = res.ok ? await res.text() : null;
    return { status: res.status, html, finalUrl: res.url };
  } catch (e) {
    return { status: e.name === "TimeoutError" ? "timeout" : e.message, html: null, finalUrl: url };
  }
}

function ogOf($) {
  const m = (p) => $(`meta[property="${p}"]`).attr("content") || $(`meta[name="${p}"]`).attr("content") || null;
  return {
    title: m("og:title") || $("title").first().text().trim() || null,
    description: m("og:description") || m("description"),
    image: m("og:image"),
    siteName: m("og:site_name"),
  };
}

function ldNodes($) {
  const out = [];
  const flat = (n) => {
    if (Array.isArray(n)) n.forEach(flat);
    else if (n && typeof n === "object") {
      if (n["@graph"]) flat(n["@graph"]);
      if (n["@type"]) out.push(n);
    }
  };
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      flat(JSON.parse($(el).text()));
    } catch {}
  });
  return out;
}

const isType = (n, re) => [].concat(n["@type"]).some((t) => re.test(String(t)));
const followersIn = (s) => s?.match(/([\d.,]+\s?[KMB]?)\s+(followers|subscribers|members)/i)?.[1] ?? null;

async function savePicture(url, target, dir) {
  if (!url) return null;
  const r = await download(url, target, { minBytes: 200 });
  return r ? path.relative(dir, r.file) : null;
}

// ---------- gallery-dl (Facebook, X, TikTok, Snapchat, Pinterest, Bluesky, Tumblr) ----------

const GDL = {
  facebook: { opts: ["include=avatar,photos", "videos=true"] },
  x: {
    url: (u, h) => `https://x.com/${h}`,
    opts: ["include=avatar,background,timeline", "text-tweets=true", "retweets=false", "replies=false", "videos=true"],
    hint: "X often hides posts from visitors who aren't logged in. Sign in to X in your browser and add --cookies-from-browser firefox (or chrome/brave)",
  },
  tiktok: { url: (u, h) => `https://www.tiktok.com/@${h}`, opts: ["include=avatar,posts", "videos=true"] },
  snapchat: {
    url: (u, h) => `https://www.snapchat.com/@${h}`,
    opts: [],
    hint: "Snapchat often refuses automated visits (403). Try again later or add --cookies-from-browser firefox",
  },
  pinterest: { opts: ["videos=true"] },
  bluesky: { url: (u, h) => `https://bsky.app/profile/${h}`, opts: ["include=avatar,background,posts", "videos=true"] },
  tumblr: { opts: [] },
};

function mergeProfile(p, platform, m) {
  const cands = [m.author, m.user, m.pinner, m.blog].filter((x) => x && typeof x === "object" && !Array.isArray(x));
  if (["avatar", "background", "info"].includes(m.subcategory)) cands.unshift(m);
  for (const u of cands) {
    set(p, "name", u.nickname ?? u.nick ?? u.displayName ?? u.display_name ?? u.full_name ?? u.fullname ?? (platform === "tumblr" ? u.title : undefined));
    set(p, "username", u.uniqueId ?? u.username ?? u.handle ?? u.screen_name ?? (["x", "tumblr"].includes(platform) ? u.name : undefined));
    set(p, "bio", stripHtml(u.signature ?? u.description ?? u.biography ?? u.bio ?? ""));
    set(p, "followers", u.followers_count ?? u.follower_count ?? u.followersCount ?? u.followerCount);
    set(p, "location", typeof u.location === "string" ? u.location : undefined);
    set(p, "website", u.bioLink?.link ?? u.external_url ?? (u !== m && typeof u.url === "string" && !/tiktok|bsky|tumblr|fbcdn|twimg/.test(u.url) ? u.url : undefined));
  }
  set(p, "followers", m.authorStats?.followerCount);
  if (platform === "facebook") set(p, "name", m.username);
}

function postUrl(platform, m) {
  if (typeof m.post_url === "string") return m.post_url;
  const a = (typeof m.author === "object" && m.author) || {};
  if (platform === "tiktok" && m.id && a.uniqueId) return `https://www.tiktok.com/@${a.uniqueId}/video/${m.id}`;
  if (platform === "x" && m.tweet_id) return `https://x.com/${a.name || "i"}/status/${m.tweet_id}`;
  if (platform === "facebook" && m.id) return `https://www.facebook.com/photo/?fbid=${m.id}`;
  if (platform === "pinterest" && m.id) return `https://www.pinterest.com/pin/${m.id}/`;
  return typeof m.link === "string" ? m.link : null;
}

async function readGalleryDlMeta(platform, target, dir) {
  const profile = {};
  const posts = new Map();
  for (const jf of (await walk(target)).filter((f) => f.endsWith(".json")).sort()) {
    let m;
    try {
      m = JSON.parse(await fs.readFile(jf, "utf8"));
    } catch {
      continue;
    }
    const file = jf.slice(0, -5);
    const rel = path.relative(dir, file);
    const hasFile = await exists(file);
    mergeProfile(profile, platform, m);
    if (["avatar", "background", "info"].includes(m.subcategory)) {
      if (hasFile) set(profile, m.subcategory === "background" ? "cover" : "picture", rel);
      continue;
    }
    const key = m.tweet_id ?? m.post_id ?? m.id ?? rel;
    if (!posts.has(key))
      posts.set(key, {
        url: postUrl(platform, m),
        date: validDate(m.date) ?? validDate(m.post_date),
        text: stripHtml(m.content ?? m.desc ?? m.caption ?? m.description ?? m.text ?? m.body ?? m.title ?? ""),
        likes: m.likes ?? m.favorite_count ?? m.like_count ?? m.stats?.diggCount ?? null,
        media: [],
      });
    if (hasFile) posts.get(key).media.push({ file: rel, type: m.extension || path.extname(file).slice(1) });
  }
  return { profile, posts: [...posts.values()].sort((a, b) => String(b.date).localeCompare(String(a.date))) };
}

async function viaGalleryDl(platform, url, handle, dir, o) {
  if (spawnSync("gallery-dl", ["--version"]).status !== 0)
    throw new Error("gallery-dl is not installed. Install it with:  sudo pacman -S gallery-dl   (or: uv tool install gallery-dl)");
  const cfg = GDL[platform];
  const target = path.join(dir, "media", platform, slugify(handle));
  await fs.mkdir(target, { recursive: true });
  const all = isAll(o.limit);
  const args = [
    "--write-metadata",
    "-D", target,
    ...(all ? [] : ["--range", `1-${Number(o.limit)}`]),
    "--sleep-request", all ? "3-8" : "2-5",
    "--download-archive", path.join(target, ".archive.sqlite3"),
    ...cfg.opts.flatMap((x) => ["-o", x]),
  ];
  if (o.cookiesFromBrowser) args.push("--cookies-from-browser", o.cookiesFromBrowser);
  if (o.cookies) args.push("--cookies", o.cookies);
  args.push(cfg.url ? cfg.url(url, handle) : url.replace(/[?#].*$/, (q) => (/profile\.php/.test(url) ? q : "")));
  console.log(`  gallery-dl ${args.join(" ")}`);
  // stderr is captured (and still shown) so the real reason can be reported, e.g. "account could not be found".
  const run = spawnSync("gallery-dl", args, { stdio: ["inherit", "inherit", "pipe"], encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  const errText = run.stderr || "";
  process.stderr.write(errText);
  if (run.status !== 0) console.warn("  gallery-dl reported an error. Keeping what was downloaded.");
  const { profile, posts } = await readGalleryDlMeta(platform, target, dir);
  const loggedIn = Boolean(o.cookiesFromBrowser || o.cookies);
  const notFound = /could not be found|not found|does ?n[o']t exist|no such user|404 Not Found/i.test(errText);
  const hint = notFound
    ? `no ${LABELS[platform]} account "${handle}" exists; check the handle`
    : loggedIn
      ? "login expired, rate-limited, or the account is private"
      : cfg.hint || "it may need a login: sign in in your browser and add --cookies-from-browser firefox (or chrome/brave)";
  if (!posts.length && !profile.picture && !profile.name) throw new Error(`Nothing downloaded: ${hint}.`);
  return { method: "gallery-dl", loggedIn, profile, posts, note: posts.length ? null : `Only the profile was collected, no posts: ${hint}.` };
}

// ---------- yt-dlp (YouTube) ----------

function ytDlp() {
  if (spawnSync("yt-dlp", ["--version"]).status === 0) return ["yt-dlp"];
  if (spawnSync("uvx", ["--version"]).status === 0) return ["uvx", "yt-dlp"];
  return null;
}

async function viaYtDlp(url, handle, dir, o) {
  const bin = ytDlp();
  if (!bin) throw new Error("yt-dlp is not installed. Install it with:  sudo pacman -S yt-dlp   (or: uv tool install yt-dlp)");
  const u = new URL(url);
  const segs = segsOf(u);
  const n = ["channel", "c", "user"].includes(segs[0]) ? 2 : 1;
  const channel = `https://www.youtube.com/${segs.slice(0, n).join("/")}/videos`;
  const target = path.join(dir, "media", "youtube", slugify(handle));
  await fs.mkdir(target, { recursive: true });
  const ffmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
  const max = !o.maxVideos || isAll(o.maxVideos) ? null : Number(o.maxVideos);
  const args = [
    "--write-info-json",
    "--write-thumbnail",
    "--no-overwrites",
    "--ignore-errors",
    "--no-progress",
    "--sleep-requests", "1",
    "--download-archive", path.join(target, ".archive.txt"),
    "-f", ffmpeg ? "bv*[height<=1080]+ba/b[height<=1080]/b" : "b[height<=720]/b",
    ...(ffmpeg ? ["--merge-output-format", "mp4"] : []),
    "-o", path.join(target, "%(id)s.%(ext)s"),
    ...(max ? ["--playlist-end", String(max)] : []),
  ];
  if (o.cookiesFromBrowser) args.push("--cookies-from-browser", o.cookiesFromBrowser);
  if (o.cookies) args.push("--cookies", o.cookies);
  args.push(channel);
  console.log(`  ${bin.join(" ")} ${args.join(" ")}`);
  const run = spawnSync(bin[0], [...bin.slice(1), ...args], { stdio: "inherit" });
  if (run.status !== 0) console.warn("  yt-dlp reported an error. Keeping what was downloaded.");

  const files = await walk(target);
  const profile = {};
  const posts = [];
  for (const jf of files.filter((f) => f.endsWith(".info.json"))) {
    let m;
    try {
      m = JSON.parse(await fs.readFile(jf, "utf8"));
    } catch {
      continue;
    }
    if (m._type === "playlist") {
      set(profile, "name", m.channel ?? m.uploader);
      set(profile, "username", m.uploader_id);
      set(profile, "bio", m.description);
      set(profile, "followers", m.channel_follower_count);
      const thumb = (id) => (m.thumbnails || []).find((t) => t.id === id)?.url;
      profile.picture ??= await savePicture(thumb("avatar_uncropped"), target, dir);
      profile.cover ??= await savePicture(thumb("banner_uncropped"), target, dir);
      continue;
    }
    const base = jf.slice(0, -".info.json".length);
    const media = files
      .filter((f) => f.startsWith(base + ".") && !f.endsWith(".json") && !/\.part$|\.ytdl$/.test(f))
      .map((f) => ({ file: path.relative(dir, f), type: path.extname(f).slice(1) }));
    const d = m.upload_date;
    posts.push({
      url: m.webpage_url,
      date: d ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : null,
      text: [m.title, m.description].filter(Boolean).join("\n\n"),
      likes: m.like_count ?? null,
      views: m.view_count ?? null,
      media,
    });
    set(profile, "name", m.channel);
    set(profile, "followers", m.channel_follower_count);
  }
  if (!posts.length && !profile.name) throw new Error("Nothing downloaded (channel not found, or YouTube asked for a login: add --cookies-from-browser firefox).");
  posts.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  return { method: "yt-dlp", loggedIn: Boolean(o.cookiesFromBrowser || o.cookies), profile, posts };
}

// ---------- LinkedIn (public company pages) ----------

async function viaLinkedIn(url, handle, dir) {
  const page = await getHtml(url);
  if (!page.html || /authwall|\/login|\/signup/.test(page.finalUrl))
    throw new Error(
      /\/in\//.test(url)
        ? "LinkedIn wants a login for personal profiles; only company pages (linkedin.com/company/…) can be read without one."
        : `LinkedIn refused the visit (${page.status}). It limits automated visits; try again later.`,
    );
  const $ = cheerio.load(page.html);
  const og = ogOf($);
  const nodes = ldNodes($);
  const org = nodes.find((n) => isType(n, /Organization|Corporation|Business|Person/));
  const about = {};
  $('[data-test-id^="about-us__"]').each((_, el) => {
    const k = $(el).attr("data-test-id").replace("about-us__", "");
    about[k] = $(el).find("dd").text().replace(/\s+/g, " ").trim() || $(el).text().replace(/\s+/g, " ").trim();
  });
  let website = $('a[data-tracking-control-name="about_website"]').attr("href") || null;
  if (website?.includes("url=")) website = new URL(website).searchParams.get("url");
  const target = path.join(dir, "media", "linkedin", slugify(handle));
  const addr = org?.address;
  const profile = {
    name: org?.name ?? og.title?.replace(/\s*\|\s*LinkedIn$/, "") ?? null,
    username: handle,
    bio: org?.description ?? about.description ?? og.description,
    followers: followersIn(og.description),
    website: website ?? (typeof org?.sameAs === "string" ? org.sameAs : null),
    location: addr && typeof addr === "object" ? [addr.streetAddress, addr.addressLocality, addr.addressRegion, addr.addressCountry].filter(Boolean).join(", ") : about.headquarters ?? null,
    industry: about.industry ?? null,
    size: about.size ?? null,
    specialties: about.specialties ?? null,
    picture: await savePicture(og.image, target, dir),
  };
  const posts = [];
  for (const n of nodes.filter((n) => isType(n, /SocialMediaPosting|Article|DiscussionForumPosting/))) {
    const media = [];
    for (const img of [].concat(n.image || [])) {
      const f = await savePicture(typeof img === "string" ? img : img?.url, target, dir);
      if (f) media.push({ file: f, type: path.extname(f).slice(1) });
    }
    posts.push({
      url: n.url ?? n.mainEntityOfPage ?? null,
      date: n.datePublished ?? null,
      text: [n.headline, n.text ?? n.articleBody].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join("\n\n"),
      likes: [].concat(n.interactionStatistic || []).find((s) => /Like/.test(s.interactionType))?.userInteractionCount ?? null,
      media,
    });
  }
  return { method: "page", loggedIn: false, profile, posts, note: posts.length ? null : "LinkedIn showed no recent posts to visitors who aren't logged in." };
}

// ---------- Telegram (public channels via t.me/s/…) ----------

async function viaTelegram(url, handle, dir, o) {
  const max = isAll(o.limit) ? Infinity : Number(o.limit);
  const target = path.join(dir, "media", "telegram", slugify(handle));
  const profile = { username: handle };
  const posts = [];
  let before = null;
  // Pages back through the whole channel history; stops when a page brings nothing older.
  for (let pageNo = 0, last = null; posts.length < max; pageNo++) {
    if (pageNo > 0 && before === last) break;
    last = before;
    const page = await getHtml(`https://t.me/s/${handle}${before ? `?before=${before}` : ""}`);
    if (!page.html) break;
    const $ = cheerio.load(page.html);
    const msgs = $(".tgme_widget_message[data-post]").toArray().reverse();
    if (pageNo === 0) {
      if (!msgs.length) return viaPageSummary("telegram", url, handle, dir, "Not a public channel (a group, bot or person), so only the summary was collected.");
      profile.name = $(".tgme_channel_info_header_title").first().text().trim() || null;
      const desc = $(".tgme_channel_info_description").first();
      desc.find("br").replaceWith("\n");
      profile.bio = desc.text().trim() || null;
      $(".tgme_channel_info_counter").each((_, el) => {
        if (/subscriber|member/i.test($(el).find(".counter_type").text())) profile.followers = $(el).find(".counter_value").text().trim();
      });
      profile.picture = await savePicture($(".tgme_page_photo_image img, .tgme_channel_info_header img").first().attr("src"), target, dir);
    }
    if (!msgs.length) break;
    for (const el of msgs) {
      if (posts.length >= max) break;
      const $m = $(el);
      const id = Number($m.attr("data-post").split("/")[1]);
      before = before == null ? id : Math.min(before, id);
      const $t = $m.find(".tgme_widget_message_text").first();
      $t.find("br").replaceWith("\n");
      const urls = [];
      $m.find(".tgme_widget_message_photo_wrap, .tgme_widget_message_video_thumb").each((_, p) => {
        const s = ($(p).attr("style") || "").match(/url\(['"]?([^'")]+)/);
        if (s) urls.push(s[1]);
      });
      $m.find("video[src]").each((_, v) => urls.push($(v).attr("src")));
      const media = [];
      for (const mu of urls) {
        const r = await download(mu, target, { minBytes: 500 });
        if (r) media.push({ file: path.relative(dir, r.file), type: path.extname(r.file).slice(1) });
      }
      posts.push({
        url: `https://t.me/${$m.attr("data-post")}`,
        date: $m.find("time[datetime]").last().attr("datetime") || null,
        text: $t.text().trim(),
        views: $m.find(".tgme_widget_message_views").first().text().trim() || null,
        media,
      });
    }
    process.stdout.write(`\r  ${posts.length} posts   `);
    await sleep(1000);
  }
  process.stdout.write("\n");
  return { method: "page", loggedIn: false, profile, posts };
}

// ---------- WhatsApp ----------

async function viaWhatsApp(url, handle, dir) {
  let u = new URL(url);
  if (/wa\.link$/.test(u.hostname)) {
    const r = await getHtml(url);
    u = new URL(r.finalUrl);
  }
  const phone = whatsappPhone(u);
  const profile = { phones: phone ? [phone] : [], prefilledMessage: u.searchParams.get("text") || null, catalog: /^\/c\//.test(u.pathname) || null };
  if (/^\/channel\//.test(u.pathname) || /^chat\./.test(u.hostname)) {
    const page = await getHtml(u.href);
    if (page.html) {
      const og = ogOf(cheerio.load(page.html));
      profile.name = og.title;
      profile.bio = og.description;
      profile.followers = followersIn(og.description);
      profile.picture = await savePicture(og.image, path.join(dir, "media", "whatsapp"), dir);
    }
  }
  if (!phone && !profile.name) throw new Error("No phone number or channel found in this WhatsApp link.");
  return {
    method: "link",
    loggedIn: false,
    profile,
    posts: [],
    note: phone ? "WhatsApp has no public posts; the number (and catalog link, if any) is recorded." : null,
  };
}

// ---------- Link-in-bio pages (Linktree, Taplink, Beacons…) and anything else ----------

const NOISE_HOST = /(ogp\.me|schema\.org|w3\.org|googleapis|gstatic|cloudflare|jsdelivr|unpkg|taplink\.st|sentry|google-analytics|googletagmanager|facebook\.net|doubleclick|apple\.com|play\.google|cdn\.|fonts\.|linktr\.ee\/s\/)/i;

async function viaLinkInBio(url, handle, dir) {
  const page = await getHtml(url);
  if (!page.html) throw new Error(`The page didn't load (${page.status}).`);
  const $ = cheerio.load(page.html);
  const og = ogOf($);
  const links = new Set();
  const phones = new Set();
  const emails = new Set();
  const self = host(new URL(page.finalUrl));
  const keep = (raw, fromAnchor) => {
    let u;
    try {
      u = new URL(raw.replace(/\\\//g, "/").replace(/&amp;/g, "&"), page.finalUrl);
    } catch {
      return;
    }
    if (!/^https?:$/.test(u.protocol) || host(u) === self || NOISE_HOST.test(u.href)) return;
    if (/\.(js|css|png|jpe?g|gif|webp|svg|ico|woff2?)(\?|$)/i.test(u.pathname)) return;
    if (platformOf(u.href) || fromAnchor) links.add(u.href);
  };
  $("a[href]").each((_, el) => {
    const h = $(el).attr("href").trim();
    if (/^tel:/i.test(h)) phones.add(decodeURIComponent(h.slice(4)));
    else if (/^mailto:/i.test(h)) emails.add(decodeURIComponent(h.slice(7).split("?")[0]));
    else keep(h, true);
  });
  // Many of these pages build their buttons in JavaScript; the links still sit in the page's data.
  for (const m of page.html.matchAll(/https?:\\?\/\\?\/[^\s"'<>\\]+(?:\\\/[^\s"'<>\\]*)*/g)) keep(m[0], false);
  return {
    method: "page",
    loggedIn: false,
    profile: {
      name: og.title?.replace(/\s+(at Taplink|\|\s*Linktree|- Beacons).*$/i, "") ?? null,
      bio: og.description,
      phones: [...phones],
      emails: [...emails],
      picture: await savePicture(og.image, path.join(dir, "media", "linkinbio", slugify(handle)), dir),
    },
    posts: [],
    links: [...links],
  };
}

async function viaPageSummary(platform, url, handle, dir, note) {
  const page = await getHtml(url);
  if (!page.html) throw new Error(`The page didn't load (${page.status}).`);
  const og = ogOf(cheerio.load(page.html));
  const generic = /^(threads|telegram|whatsapp|snapchat|log in|login|sign in)$/i;
  const profile = {
    name: og.title && !generic.test(og.title.trim()) ? og.title : null,
    username: handle,
    bio: og.description,
    followers: followersIn(og.description),
    picture: await savePicture(og.image, path.join(dir, "media", platform, slugify(handle)), dir),
  };
  return { method: "page", loggedIn: false, profile, posts: [], note };
}

// ---------- entry point ----------

/** Collect one social account. `platform` may be given (from a --facebook style flag) or detected. */
export async function collectSocial(input, dir, o = {}, platform = null) {
  let url = toUrl(platform, input);
  platform = platform || platformOf(url) || "other";
  // Drop share/tracking parameters (?_t=…, ?share_id=…) except where the query is the address.
  if (!["whatsapp", "other"].includes(platform) && !/profile\.php/.test(url)) url = url.replace(/[?#].*$/, "");
  const handle = platform === "other" ? new URL(url).hostname : handleOf(platform, url);
  let r;
  if (GDL[platform]) r = await viaGalleryDl(platform, url, handle, dir, o);
  else if (platform === "youtube") r = await viaYtDlp(url, handle, dir, o);
  else if (platform === "linkedin") r = await viaLinkedIn(url, handle, dir);
  else if (platform === "telegram") r = await viaTelegram(url, handle, dir, o);
  else if (platform === "whatsapp") r = await viaWhatsApp(url, handle, dir);
  else if (platform === "linkinbio") r = await viaLinkInBio(url, handle, dir);
  else if (platform === "threads")
    r = await viaPageSummary("threads", url, handle, dir, "Threads loads posts with JavaScript, so only the link is recorded. Threads accounts share the Instagram account, so scrape that instead.");
  else if (platform === "instagram") throw new Error("Instagram is handled by --instagram.");
  else r = await viaPageSummary("other", url, handle, dir, null);
  for (const p of r.posts) if (p.text === "") p.text = null;
  return { platform, label: LABELS[platform], url, handle, collectedAt: new Date().toISOString(), ...r };
}

/** Every social/link-in-bio/map URL known so far: website links, Instagram bio link, collected pages' links. */
export function knownLinks(data) {
  const s = data.sources;
  const out = [];
  for (const urls of Object.values(s.website?.socials || {})) out.push(...urls);
  if (s.instagram?.profile?.externalUrl) out.push(s.instagram.profile.externalUrl);
  if (s.instagramExport?.profile?.Website) out.push(s.instagramExport.profile.Website);
  for (const list of Object.values(s.social || {}))
    for (const r of list) {
      out.push(...(r.links || []));
      if (r.profile?.website) out.push(r.profile.website);
    }
  return out.filter((u) => typeof u === "string" && /^https?:\/\//.test(u));
}

/** Store a result under data.sources.social[platform], replacing an earlier run of the same account. */
export function saveSocial(data, r) {
  const list = ((data.sources.social ??= {})[r.platform] ??= []);
  const key = r.platform === "other" ? r.url : profileKey(r.platform, r.url);
  const i = list.findIndex((x) => (x.platform === "other" ? x.url : profileKey(x.platform, x.url)) === key);
  if (i >= 0) list[i] = r;
  else list.push(r);
}
