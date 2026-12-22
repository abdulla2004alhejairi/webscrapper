# webscrapper

A local tool that gathers a business's text, photos and videos so a Ta'al website
can be built without the owner sending files one by one. It runs locally only: no server and no
database.

```sh
npm install
npm run collect -- --name "Some Cafe" --website https://example.com
npm run collect -- --name "Some Cafe" --export ~/Downloads/instagram-xyz.zip
npm run collect -- --name "Some Cafe" --instagram @handle --cookies-from-browser firefox
npm run collect -- --help
```

Sources can be combined in one run. Re-running with the same `--name` adds to the same folder.

## Output: `output/<name>/`

| Path                      | What                                                                   |
| ------------------------- | ---------------------------------------------------------------------- |
| `report.md`               | Read first: names, bio, phones, emails, address, hours, socials, captions |
| `business.json`           | Everything: every page's text, structured data, every post and file path |
| `text/website/all-pages.md` | All website text, with repeated menus/footers removed                 |
| `media/website/`          | Website images/videos/icons (de-duplicated)                            |
| `media/instagram-export/` | Photos/videos from the owner's export, by kind (posts, reels, stories…) |
| `media/instagram/`        | Scraped Instagram media + gallery-dl `.json` metadata                  |

## Instagram: two ways

**1. Owner's export (recommended, reliable, within the rules).** The owner taps:
Instagram → Settings → Accounts Centre → Your information and permissions → Download your
information → Download or transfer information → pick the account → All available information →
Download to device → **Format: JSON**, **Media quality: High**, Date range: All time → Create files.
Instagram emails a link (minutes to a day). They forward the zip(s); run `--export` on each.
Arabic captions are repaired automatically (Meta's exports garble non-Latin text).

**2. Scrape a public profile (optional).** Needs [gallery-dl](https://github.com/mikf/gallery-dl):
`sudo pacman -S gallery-dl` (or `pipx install gallery-dl`). Instagram nearly always needs a login:
sign in to a **throwaway** account in Firefox/Chrome and pass `--cookies-from-browser firefox`.
This goes against Instagram's terms; the account may be rate-limited or banned, and it breaks
whenever Instagram changes. `--limit` caps items (default 60); `--limit all` takes every post at a slower
pace (3–8 s per request, so thousands of posts take hours). If it stops (rate limit), run the same command
again later: finished files are skipped. Use it only for businesses that asked you to build their site.

## Websites

Crawls same-site pages only (default 30, `--max-pages`), waits 0.6 s between pages, and follows
robots.txt unless `--ignore-robots` is given. Pulls schema.org data (hours, address, phone), contact
links, social/WhatsApp/Maps links, embedded videos/maps, and images (largest `srcset` size,
lazy-loaded `data-src`, CSS backgrounds, `og:image`, icons). Sites that build everything in
JavaScript may give little text; open them in a browser and save the page, or use the export.
