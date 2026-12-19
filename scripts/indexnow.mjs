// Submit the live sitemap's URLs to IndexNow, so Bing (and Yandex, Seznam, Naver,
// which share submissions) learn about new and changed pages without waiting for a
// crawl. Google ignores IndexNow: resubmit the sitemap in Search Console instead.
//
// Usage (from any machine that can reach the site):
//   node scripts/indexnow.mjs                 every URL in the sitemap
//   node scripts/indexnow.mjs --since 7       only URLs whose <lastmod> is in the last 7 days
//   node scripts/indexnow.mjs --dry-run       count (and sample) without sending
//   INDEXNOW_SITE=https://… node scripts/indexnow.mjs
//
// The sitemap is the source of truth: only indexable pages are in it (see AGENTS.md →
// SEO metadata), so this never submits a noindex stub. Pages without a <lastmod> (static
// and market pages) are sent only on a full run.
//
// The key is public by design: IndexNow verifies ownership by fetching
// https://<host>/<KEY>.txt, served from apps/web/public/. Deploy that file before the
// first run; the script checks it and refuses otherwise.

const KEY = 'ab1d4768ca8a0fbf8c7ad1a2ade6a7cf';
const ENDPOINT = 'https://api.indexnow.org/indexnow';
// The protocol's ceiling per request.
const BATCH = 10_000;

const site = (process.env.INDEXNOW_SITE || 'https://capbase.fyi').replace(/\/+$/, '');
const host = new URL(site).host;
const keyLocation = `${site}/${KEY}.txt`;

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const sinceIdx = args.indexOf('--since');
const sinceDays = sinceIdx === -1 ? null : Number(args[sinceIdx + 1]);
if (sinceIdx !== -1 && !(sinceDays > 0)) {
  console.error('--since needs a positive number of days, e.g. --since 7');
  process.exit(2);
}
const cutoff = sinceDays ? Date.now() - sinceDays * 86_400_000 : null;

async function get(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'capbase-indexnow' } });
  if (!res.ok) throw new Error(`GET ${url} → ${res.status}`);
  return res.text();
}

const locs = (xml) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim());

async function sitemapUrls() {
  const children = locs(await get(`${site}/sitemap.xml`));
  const urls = [];
  for (const child of children) {
    const xml = await get(child);
    for (const [, block] of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
      const loc = block.match(/<loc>([^<]+)<\/loc>/)?.[1]?.trim();
      if (!loc) continue;
      const lastmod = block.match(/<lastmod>([^<]+)<\/lastmod>/)?.[1];
      if (cutoff !== null) {
        const at = lastmod ? Date.parse(lastmod) : NaN;
        if (!(at >= cutoff)) continue;
      }
      urls.push(loc);
    }
  }
  // A URL on another host would make IndexNow reject the whole batch.
  return [...new Set(urls)].filter((u) => new URL(u).host === host);
}

const urlList = await sitemapUrls();
const scope = sinceDays ? `changed in the last ${sinceDays} day(s)` : 'in the sitemap';
console.log(`${urlList.length} URLs ${scope} on ${host}.`);

if (dryRun) {
  urlList.slice(0, 10).forEach((u) => console.log(`  ${u}`));
  if (urlList.length > 10) console.log(`  … and ${urlList.length - 10} more`);
  process.exit(0);
}
if (urlList.length === 0) process.exit(0);

const served = await get(keyLocation).catch(() => '');
if (served.trim() !== KEY) {
  console.error(`The key file is not live at ${keyLocation}. Deploy the web app first.`);
  process.exit(1);
}

for (let i = 0; i < urlList.length; i += BATCH) {
  const batch = urlList.slice(i, i + BATCH);
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ host, key: KEY, keyLocation, urlList: batch }),
  });
  const label = `batch ${i / BATCH + 1} (${batch.length} URLs)`;
  // 200 = accepted, 202 = accepted, key validation pending.
  if (res.status !== 200 && res.status !== 202) {
    console.error(`IndexNow refused ${label}: ${res.status} ${await res.text().catch(() => '')}`);
    process.exit(1);
  }
  console.log(`IndexNow accepted ${label}: ${res.status}`);
}
console.log(`Submitted ${urlList.length} URLs.`);
