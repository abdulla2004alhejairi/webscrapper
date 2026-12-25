# webscrapper

A local tool that gathers a business's text, photos and videos so a Ta'al website
can be built without the owner sending files one by one. It runs locally only: no server and no
database.

```sh
npm install
npm run collect -- --name "Some Cafe" --website https://example.com
npm run collect -- --name "Some Cafe" --export ~/Downloads/instagram-xyz.zip
npm run collect -- --name "Some Cafe" --instagram @handle --cookies-from-browser firefox
npm run collect -- --name "Some Cafe" --facebook somecafe --tiktok @somecafe --linkedin somecafe
npm run collect -- --name "Some Cafe" --website https://example.com --instagram @handle --all-socials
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
| `media/<platform>/<account>/` | Facebook, TikTok, X, YouTube, LinkedIn, Telegram… media + metadata |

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
whenever Instagram changes. `--limit` defaults to `all`: every post, at a slower
pace (3–8 s per request, so thousands of posts take hours). If it stops (rate limit), run the same command
again later: finished files are skipped. Use it only for businesses that asked you to build their site.

## Other social media

| Flag | What you get | Login? |
| --- | --- | --- |
| `--facebook <page>` | Page photos with captions and dates, profile picture | No, for public pages |
| `--tiktok <@handle>` | Videos, captions, dates, likes, profile picture, followers | No |
| `--x <@handle>` | Posts (text-only too), photos, videos, bio, avatar, banner | Sometimes: add `--cookies-from-browser` |
| `--youtube <@handle>` | Videos (up to 1080p), titles, descriptions, thumbnails, channel avatar/banner | No |
| `--linkedin <company>` | About text, industry, size, HQ address, website, followers, logo, recent posts | No (company pages only; personal profiles need a login) |
| `--telegram <channel>` | Public channel posts, photos, videos, subscriber count | No |
| `--whatsapp <number or link>` | The number from `wa.me`/`api.whatsapp.com` links; a channel's name, followers, picture | No (WhatsApp has no public posts) |
| `--snapchat`, `--pinterest`, `--bluesky`, `--tumblr` | Whatever gallery-dl can get | Snapchat usually refuses (403) without cookies |
| `--threads <@handle>` | The link only: Threads needs JavaScript. Scrape the matching Instagram instead | |
| `--social <url>` | Any of the above; the platform is detected from the URL | |

Every flag takes a handle or a full URL and can be repeated. Everything is collected by default:
`--limit 60` caps posts per account, and `--max-videos 20` caps YouTube videos (they're large).

**`--all-socials`** follows every social link found on the website, in the Instagram bio and on
link-in-bio pages (Linktree, Taplink, Beacons…), and collects each account. Share buttons and links
to single posts are ignored, the same account linked twice is collected once, and at most two
accounts per platform are taken (pass others with `--social`). Map links are listed in the report.
Instagram is only scraped here if it hasn't been collected in this folder before.

Tools: gallery-dl (Facebook, X, TikTok, Snapchat, Pinterest, Bluesky, Tumblr) and yt-dlp (YouTube:
`sudo pacman -S yt-dlp`; without it the tool runs `uvx yt-dlp` if [uv](https://docs.astral.sh/uv/) is
installed). LinkedIn, Telegram, WhatsApp and link-in-bio pages are read directly. `--cookies-from-browser`
(or `--cookies cookies.txt`) is passed to every platform. As with Instagram: use throwaway accounts,
scraping goes against these sites' terms, and only do it for businesses that asked you to build their site.

## Websites

Crawls same-site pages only (default 30, `--max-pages`), waits 0.6 s between pages, and follows
robots.txt unless `--ignore-robots` is given. Pulls schema.org data (hours, address, phone), contact
links, social/WhatsApp/Maps links, embedded videos/maps, and images (largest `srcset` size,
lazy-loaded `data-src`, CSS backgrounds, `og:image`, icons). Sites that build everything in
JavaScript may give little text; open them in a browser and save the page, or use the export.
