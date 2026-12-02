import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
let bad = 0;
const fail = (m) => { console.log("  FAIL " + m); bad++; };
const SUPPLIER_RE = new RegExp(String.fromCharCode(49, 50, 103, 111), "i");
const slugs = readdirSync("routes", { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name);
const bodies = new Map();
// The stylesheet URL carries a hash of the CSS, so a cache cannot serve yesterday's layout with
// today's markup. Every page must point at the CSS that is actually sitting next to it.
const cssV = createHash("sha256").update(readFileSync("routes/route.css", "utf8")).digest("hex").slice(0, 10);
const cssHref = `/routes/route.css?v=${cssV}`;
// THE ONE PRICE A PAGE MAY SHOW (2.12): its starting price from build-data/route-prices.json, nothing else.
const PRICES = existsSync("build-data/route-prices.json") ? JSON.parse(readFileSync("build-data/route-prices.json", "utf8")).routes ?? {} : {};
const heDay = (iso) => { const [y, m, d] = iso.split("-").map(Number); return `${d}.${m}.${y}`; };

for (const slug of slugs) {
  const h = readFileSync(`routes/${slug}/index.html`, "utf8");
  if (/[—–]/.test(h)) fail(`${slug}: em/en dash`);
  // NO PRICE BUT THE READING (Aviv 2.12; before that, 16.10 option A and none at all). A page whose route has a reading in
  // build-data/route-prices.json may show exactly that "from" figure, in the title, the description, the short-answer box and
  // its questions, and the box must say the day it was checked and link WhatsApp for the real price. Every other
  // number with a currency is a stale or invented price.
  {
    const p = PRICES[slug];
    const from = p && !p.none ? p.from : undefined;
    const quick = (h.match(/<section class="quick"[\s\S]*?<\/section>/) ?? [""])[0];
    for (const m of h.matchAll(/₪\s?([\d,]+)/g)) if (Number(m[1].replace(/,/g, "")) !== from) fail(`${slug}: price ₪${m[1]} is not this route's reading (${from ?? "none"})`);
    const hNoShekel = h.replace(/₪\s?[\d,]+/g, "");
    if (/[$€£฿]|\bILS\b|\bTHB\b|\d[\d,.]*\s*(שקל|שקלים|בהט)|(שקל|שקלים|בהט)\s*\d/.test(hNoShekel)) fail(`${slug}: looks like a price`);
    if (from) {
      if (!h.includes(`<title>`) || !/<title>[^<]*₪/.test(h)) fail(`${slug}: has a reading but the title shows no price`);
      if (!quick.includes(`נבדק ב-${heDay(p.checked)}`)) fail(`${slug}: the price box does not say the day of the reading`);
      if (!/href="https:\/\/wa\.me\//.test(quick)) fail(`${slug}: the price box has no WhatsApp link`);
    } else if (/₪/.test(h)) fail(`${slug}: a price with no reading`);
  }
  if (!h.includes(cssHref)) fail(`${slug}: stylesheet link is not stamped with the current CSS hash`);
  if (!h.includes("wa.me/972559171333")) fail(`${slug}: no WhatsApp CTA`);
  // ...AND IT ARRIVES WITH THE MESSAGE ALREADY WRITTEN, naming THIS route.
  //
  // Aviv, 2026-08-29: "all the links leading to my whatsapp on the site need to have a prewritten
  // message." On a route page the prefill has to be the route: landing in the chat with "מבנגקוק
  // לקופנגן" already typed is a whole turn of the bot asking where from and where to that never has
  // to happen. A generic prefill here would pass a laxer check and quietly throw that away.
  {
    const link = /href="https:\/\/wa\.me\/\d+\?text=([^"]+)"/.exec(h);
    if (!link) fail(`${slug}: the WhatsApp link has no prefilled message`);
    else {
      const msg = decodeURIComponent(link[1]);
      // Compared against the BREADCRUMB, which is exactly `${r.he.from} ל${r.he.to}` and nothing else.
      // The h1 was the obvious thing to use and it is wrong: Lima-Ica's reads "מלימה לאיקה
      // ולהואקצ'ינה", an editorial headline naming a third place the prefill has no business
      // carrying. The crumb is the data, the h1 is the copy.
      const route = /"position":3,"name":"([^"]+)"/.exec(h)?.[1];
      if (!route) fail(`${slug}: could not read the route off the breadcrumb`);
      else if (!msg.includes(route)) fail(`${slug}: prefill does not name the route "${route}" (${msg})`);
    }
  }
  if (!h.includes("מה עם טיסה?")) fail(`${slug}: no flight section`);
  // never name the supplier (its name is built from char codes so this public file does not carry it either)
  if (SUPPLIER_RE.test(h)) fail(`${slug}: supplier leak`);
  // A Latin letter welded to a Hebrew one is always a typo, never intent. Caught "קרונג תep" after a
  // careless sed ate a character mid-word and the page still rendered, still validated, still lied.
  for (const m of h.matchAll(/[\u0590-\u05FF][A-Za-z]|[A-Za-z][\u0590-\u05FF]/g))
    fail(`${slug}: Latin letter inside a Hebrew word near ${JSON.stringify(h.slice(Math.max(0, m.index - 25), m.index + 15))}`);
  const ld = [...h.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)];
  if (ld.length !== 3) fail(`${slug}: expected 3 JSON-LD blocks, got ${ld.length}`);
  // Every related link must resolve to a page that exists. Removing a route (Malaysia) must not be
  // able to leave a link pointing at a 404 from four other pages.
  for (const m of h.matchAll(/href="\/routes\/([a-z\-]+)\/"/g))
    if (!existsSync(`routes/${m[1]}/index.html`)) fail(`${slug}: link to missing route ${m[1]}`);
  for (const m of ld) { try { JSON.parse(m[1]); } catch (e) { fail(`${slug}: bad JSON-LD (${e.message})`); } }
  const faq = JSON.parse(ld[0][1]);
  if (!faq.mainEntity.some(q => q.name.startsWith("האם אפשר לטוס"))) fail(`${slug}: flight Q missing from FAQPage`);
  // THE FLIGHT PARAGRAPH (Aviv, 2026-10-16): we sell flights now, in the chat, at a final price. A bookable flight says
  // exactly that, and nothing says we do not sell it.
  const air = faq.mainEntity.find(q => q.name.startsWith("האם אפשר לטוס")).acceptedAnswer.text;
  if (/אנחנו לא מוכרים|לא מוכרים את הטיסה|הבוט לא מוכר טיסות/.test(air)) fail(`${slug}: still says we do not sell the flight`);
  const sells = air.includes("את הטיסה אפשר להזמין אצלנו בצ׳אט, במחיר סופי בשקלים");
  const noFlight = h.includes('class="air none"');
  if (!sells && !noFlight) fail(`${slug}: a bookable flight without the approved line "את הטיסה אפשר להזמין אצלנו בצ׳אט"`);
  bodies.set(slug, (h.match(/<p[^>]*>(.*?)<\/p>/gs) || []).join(" ").replace(/<[^>]+>/g, " "));
}

// scaled-content guard: near-identical pages get filtered by Google, so measure real overlap
const sh = (t) => { const w = t.split(/\s+/).filter(Boolean); const s = new Set();
  for (let i = 0; i + 7 <= w.length; i++) s.add(w.slice(i, i + 7).join(" ")); return s; };
const S2 = new Map([...bodies].map(([k, v]) => [k, sh(v)]));
let worst = 0, pair = "";
for (const [a, sa] of S2) for (const [b, sb] of S2) {
  if (a >= b) continue;
  let inter = 0; for (const x of sa) if (sb.has(x)) inter++;
  const j = inter / Math.min(sa.size, sb.size);
  if (j > worst) { worst = j; pair = `${a} vs ${b}`; }
}
console.log(`  max pairwise 7-word overlap: ${(worst * 100).toFixed(1)}%  (${pair})`);
if (worst > 0.30) fail(`pages too similar: ${pair}`);

// THE INDEX. Its cards used to be the first sentence of each page's meta description, so their shape
// was whatever the prose opened with and it drifted between batches. They are generated from the
// pages' own durations now, and this guards the shape so the drift cannot come back quietly.
{
  const h = readFileSync("routes/index.html", "utf8");
  if (/[—–]/.test(h)) fail("index: em/en dash");
  if (/[₪$€£฿]|\bILS\b|\bTHB\b|\d[\d,.]*\s*(שקל|שקלים|בהט)|(שקל|שקלים|בהט)\s*\d/.test(h))
    fail("index: looks like a price");
  for (const m of h.matchAll(/[\u0590-\u05FF][A-Za-z]|[A-Za-z][\u0590-\u05FF]/g))
    fail(`index: Latin letter inside a Hebrew word near ${JSON.stringify(h.slice(Math.max(0, m.index - 25), m.index + 15))}`);
  // The reader has to know the rows open a page. Aviv, 2026-08-29: "make it easier to understand
  // they need to be clicked in order to enter their specific page."
  if (!h.includes(cssHref)) fail("index: stylesheet link is not stamped with the current CSS hash");
  if (!/לחצו על קו/.test(h)) fail("index: nothing tells the reader the rows are clickable");

  // EVERY WHATSAPP LINK ON THE SITE, not only the generated ones. index.html and faq/index.html are
  // hand-written, so nothing else would catch a bare link added to them later. The JSON-LD
  // contactPoint is deliberately NOT covered: that field is a machine-readable contact URL, not a
  // composed message, and this only looks at real hrefs.
  for (const f of ["index.html", "faq/index.html", "terms/index.html", "routes/index.html"]) {
    if (!existsSync(f)) continue;
    const page = readFileSync(f, "utf8");
    for (const m of page.matchAll(/href="(https:\/\/wa\.me\/[^"]*)"/g)) {
      if (!m[1].includes("?text=")) fail(`${f}: WhatsApp link with no prefilled message (${m[1]})`);
    }
  }

  const cards = [...h.matchAll(/<li><a href="\/routes\/([a-z\-]+)\/">([\s\S]*?)<\/a><\/li>/g)];
  if (cards.length !== slugs.length) fail(`index: ${cards.length} cards for ${slugs.length} pages`);
  const linked = new Set();
  for (const [, slug, inner] of cards) {
    if (linked.has(slug)) fail(`index: ${slug} listed twice`);
    linked.add(slug);
    if (!existsSync(`routes/${slug}/index.html`)) fail(`index: card for missing route ${slug}`);
    for (const cls of ["rt-name", "rt-time", "rt-go"])
      if (!inner.includes(`class="${cls}"`)) fail(`index: ${slug} card has no ${cls}`);
    // One shape for every card, or the list stops being scannable: "10 עד 12 שעות", "כ-3 שעות",
    // "45 עד 60 דקות". Halves are allowed; anything finer belongs on the page, not in the list.
    const t = /<span class="rt-time">([^<]*)<\/span>/.exec(inner);
    if (!t) fail(`index: ${slug} card has no journey time`);
    else if (!/^(כ-\d+(\.5)? שעות|\d+(\.5)? עד \d+(\.5)? שעות|כ-\d+ דקות|\d+ עד \d+ דקות)$/.test(t[1]))
      fail(`index: ${slug} journey time is off-format: ${JSON.stringify(t[1])}`);
  }
  for (const slug of slugs) if (!linked.has(slug)) fail(`index: ${slug} is not listed`);
  // Every card sits inside a country heading, and every heading has cards.
  const groups = [...h.matchAll(/<h2 class="grp"[^>]*>([^<]+)<span>/g)].map((m) => m[1]);
  if (!groups.length) fail("index: routes are not grouped by country");
  const ungrouped = h.split(/<h2 class="grp"[^>]*>/)[0];
  if (/<li><a href="\/routes\//.test(ungrouped)) fail("index: a card sits above the first country heading");
  console.log(`  index: ${cards.length} cards in ${groups.length} countries (${groups.join(", ")})`);
}

const noFlight = slugs.filter(s => readFileSync(`routes/${s}/index.html`, "utf8").includes('class="air none"'));
console.log(`  ${slugs.length} pages, ${noFlight.length} say there is no useful flight:`);
console.log("    " + noFlight.join("\n    "));
console.log(bad ? `\nFAIL: ${bad} problem(s)` : `\nOK: ${slugs.length} pages clean`);
process.exit(bad ? 1 : 0);
