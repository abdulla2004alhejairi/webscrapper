import fs from "node:fs/promises";
import path from "node:path";

const uniq = (a) => [...new Set(a.filter(Boolean))];

function pickLd(structured = []) {
  const biz = structured.find((n) =>
    [].concat(n["@type"]).some((t) => /Business|Organization|Restaurant|Store|Hotel|Lodging|Place|Venue|Service/i.test(t)),
  );
  return biz || null;
}

export async function writeReport(dir, data) {
  const w = data.sources.website;
  const ex = data.sources.instagramExport;
  const ig = data.sources.instagram;
  const ld = pickLd(w?.structuredData);
  const socials = Object.values(data.sources.social || {}).flat();
  const sp = (k) => socials.map((r) => r.profile?.[k]);
  const L = [];
  L.push(`# ${data.name}`, "", `Updated: ${data.updatedAt}`, "");

  L.push("## At a glance", "");
  const names = uniq([ld?.name, w?.meta?.siteName, ex?.profile?.Name, ig?.profile?.fullName, ...sp("name")]);
  const bios = uniq([ld?.description, w?.pages?.[0]?.description, ex?.profile?.Bio, ig?.profile?.biography, ...sp("bio")]);
  const phones = uniq([ld?.telephone, ...(w?.phones || []), ex?.profile?.["Phone number"], ex?.profile?.Phone, ...sp("phones").flat()]);
  const emails = uniq([ld?.email, ...(w?.emails || []), ex?.profile?.Email, ...sp("emails").flat()]);
  const row = (k, v) => v && (Array.isArray(v) ? v.length : true) && L.push(`- **${k}:** ${[].concat(v).join(" · ")}`);
  row("Names", names);
  row("Descriptions / bio", bios);
  row("Phones", phones);
  row("Emails", emails);
  if (ld?.address) row("Address", typeof ld.address === "string" ? ld.address : Object.values(ld.address).filter((x) => typeof x === "string" && !x.startsWith("Postal")).join(", "));
  if (ld?.openingHours) row("Opening hours", ld.openingHours);
  if (ld?.openingHoursSpecification)
    row("Opening hours", [].concat(ld.openingHoursSpecification).map((s) => `${[].concat(s.dayOfWeek).map((d) => String(d).split("/").pop()).join(",")} ${s.opens}–${s.closes}`));
  if (ld?.priceRange) row("Price range", ld.priceRange);
  row("Website", uniq([w?.url, ex?.profile?.Website, ig?.profile?.externalUrl, ...sp("website")]));
  for (const r of socials.filter((r) => r.platform === "linkedin"))
    for (const [k, label] of [["location", "Address (LinkedIn)"], ["industry", "Industry"], ["size", "Company size"], ["specialties", "Specialties"]]) row(label, r.profile?.[k]);
  for (const [k, v] of Object.entries(w?.socials || {})) row(k[0].toUpperCase() + k.slice(1), v);
  row("Language", w?.meta?.lang);
  if (ig?.profile?.followers != null) row("Instagram followers", String(ig.profile.followers));
  if (ig?.profile?.picture) row("Profile picture", `\`${ig.profile.picture}\``);
  for (const r of socials) {
    if (r.profile?.followers != null) row(`${r.label} followers`, String(r.profile.followers));
    if (r.profile?.picture) row(`${r.label} picture`, `\`${r.profile.picture}\``);
  }
  row("Maps", data.sources.maps);
  L.push("");

  L.push("## What was collected", "");
  if (w) L.push(`- Website: ${w.pages.length} pages, ${w.media.length} images/videos → \`text/website/all-pages.md\`, \`media/website/\``);
  if (ex) L.push(`- Instagram export: ${Object.entries(ex.counts).map(([k, n]) => `${n} ${k}`).join(", ") || "nothing"} → \`media/instagram-export/\``);
  if (ig) L.push(`- Instagram @${ig.handle} (scraped): ${ig.posts.length} posts → \`media/instagram/\`${ig.posts.length ? "" : ig.loggedIn ? " (no posts visible: the profile is empty or private)" : " (posts need a login: --cookies-from-browser)"}`);
  for (const r of socials) {
    const files = r.posts.reduce((n, p) => n + (p.media?.length || 0), 0);
    const where = r.posts.length || files ? ` → \`${r.posts.find((p) => p.media?.length)?.media[0].file.split("/").slice(0, 3).join("/") || "business.json"}\`` : "";
    L.push(`- ${r.label} ${r.url}: ${r.posts.length} posts, ${files} files${where}${r.note ? ` (${r.note})` : ""}`);
  }
  L.push("", "Full details (every page, caption, file path) are in `business.json`.", "");

  const posts = [...(ex?.posts || []), ...(ig?.posts || [])].filter((p) => p.caption).slice(0, 40);
  if (posts.length) {
    L.push("## Recent Instagram captions", "");
    for (const p of posts) L.push(`- ${p.date ? p.date.slice(0, 10) + ": " : ""}${p.caption.replace(/\s+/g, " ").slice(0, 300)}`);
    L.push("");
  }
  for (const r of socials.filter((r) => r.posts.some((p) => p.text))) {
    L.push(`## Recent ${r.label} posts (${r.handle})`, "");
    for (const p of r.posts.filter((p) => p.text).slice(0, 20))
      L.push(`- ${p.date ? String(p.date).slice(0, 10) + ": " : ""}${p.text.replace(/\s+/g, " ").slice(0, 300)}`);
    L.push("");
  }
  await fs.writeFile(path.join(dir, "report.md"), L.join("\n"));
}
