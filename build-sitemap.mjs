// THE SITEMAP: every page that can be indexed, each with the day it really last changed (2.12.2026, Search Console:
// 72 pages "discovered, not indexed").
//
// Run LAST, after build-routes.mjs, build-pages.mjs and any hand edit:
//   node build-routes.mjs && node build-pages.mjs && node build-sitemap.mjs
//
// What it lists is read off the pages themselves, never typed: every index.html with a canonical link to its own
// address on https://somechtours.com/ and no "noindex". So a new page cannot be forgotten, a referral redirect page
// (noindex) cannot sneak in, and no listed address can redirect (the canonical is the bare https domain with the
// trailing slash, which is exactly what GitHub Pages serves with a 200).
//
// lastmod is the day the page's file last changed: today when it differs from the last commit (or is new), otherwise
// the date of the last commit that touched it. Before this, the flight and country pages kept the day they were first
// listed whatever happened to them, and two hand pages had no date at all.
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";

const SITE = "https://somechtours.com";
const today = new Date().toISOString().slice(0, 10);
const git = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();

const pages = [];
const walk = (dir) => {
  for (const e of readdirSync(dir || ".", { withFileTypes: true })) {
    if (e.name.startsWith(".") || e.name === "node_modules" || e.name === "frames") continue;
    const p = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) walk(p);
    else if (e.name === "index.html") pages.push(p);
  }
};
walk("");

const dirty = new Set(git("status", "--porcelain", "--untracked-files=all").split("\n").filter(Boolean).map((l) => l.slice(3)));
const lastmod = (file) => (dirty.has(file) ? today : git("log", "-1", "--format=%cs", "--", file) || today);

const urls = [];
for (const file of pages.sort()) {
  const h = readFileSync(file, "utf8");
  if (/<meta name="robots" content="[^"]*noindex/i.test(h)) continue;
  const canon = (h.match(/<link rel="canonical" href="([^"]+)"/) ?? [])[1];
  const own = `${SITE}/${file.replace(/index\.html$/, "")}`;
  if (!canon) { console.log(`  skipped ${file}: no canonical`); continue; }
  if (canon !== own) { console.log(`  skipped ${file}: canonical is ${canon}`); continue; }
  urls.push({ loc: own, mod: lastmod(file) });
}
// The brand's images, named for Google Images (Aviv, 2026-10-16: old logos still showed there).
const IMAGES = { [`${SITE}/`]: [`${SITE}/brand/icon-512.png`, `${SITE}/brand/hiker.png`] };
for (const imgs of Object.values(IMAGES)) for (const i of imgs) if (!existsSync(i.slice(SITE.length + 1))) throw new Error(`sitemap image missing: ${i}`);

writeFileSync("sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${urls.map((u) => `  <url>
    <loc>${u.loc}</loc>
    <lastmod>${u.mod}</lastmod>${(IMAGES[u.loc] ?? []).map((i) => `\n    <image:image><image:loc>${i}</image:loc></image:image>`).join("")}
  </url>`).join("\n")}
</urlset>
`);
console.log(`sitemap: ${urls.length} urls, ${urls.filter((u) => u.mod === today).length} changed today`);
