#!/usr/bin/env node
// THE SITE'S SAFETY NET (tests audit 2.12.2026: 177 pushes in 30 days went live with nothing checking them).
//
//   node check-site.mjs               check this folder as GitHub Pages would serve it; exit 1 and one line per problem
//   node check-site.mjs --self-test   prove every rule below catches a planted fault, in a temporary copy of the site
//   node check-site.mjs --root DIR    check another folder (the pre-push hook checks the exact commit being pushed)
//   node check-site.mjs --today 2027-01-15   pretend it is that day (to see when the prices go stale)
//   node check-site.mjs --hash NAME   print the fingerprint of a company name, to add it to the forbidden lists below
//
// Plain Node, no packages. It reads files only: it never opens a browser and never calls the network.
//
// WHAT FAILS
//   1. WhatsApp. A page without the shared tap script (brand/track.js) or without a WhatsApp link; a WhatsApp link to a
//      number that is not the bot's (build-data/contact.json, which every builder reads) or with no ready message;
//      brand/track.js or an inline script that no longer parses; a tap on a WhatsApp link that no longer opens it
//      (track.js is run here against a pretend page); the phones' chat page (the ".cx" block of index.html) whose box
//      no longer opens WhatsApp with what was typed.
//   2. Links. A link, image, script, stylesheet or font on our own site that leads to no file; a missing terms,
//      privacy, cancellation, cookies or passenger-rights page, or a page that stopped linking terms and privacy; a
//      sitemap address with no page, a page missing from the sitemap, a sitemap address robots.txt blocks; a build
//      tool or data file that would be served (_config.yml's exclude list, read the way GitHub Pages reads it).
//   3. Prices. On a route page the "מ-₪X" of the title, the description and the body must each equal the "from" of
//      build-data/route-prices.json (so they also equal each other); a route link elsewhere that shows a price must
//      show that same figure; a price must be a whole number of shekels from PRICE_MIN to PRICE_MAX, never below the
//      price really found, and read at most PRICE_MAX_AGE_DAYS days ago by its own "checked" date.
//   4. Wording (RULES.md sections 6 and 11). A long dash, "ספרו לנו", the shekel sign after the amount, anywhere in a
//      served page, script, stylesheet or text file; the name of the ground supplier or of a seller anywhere in them;
//      the name of an AI company in text a customer can read. The business address (owner, 8.12.2026): it is written
//      one way, BUSINESS_ADDRESS below, the exempt-dealer certificate's address at street level; another street, the
//      old address, an apartment number or our street spelled any other way fails, and the terms page must carry it.
//   5. Page basics. A page that lost lang="he" or dir="rtl", has no title, shares its title with another page Google
//      may index, or carries structured data (JSON-LD) that does not parse.
//   6. Route pages, deeper. A stylesheet link not stamped with the current hash of routes/route.css; another currency
//      or shekels in words; a price box that does not say the day of the reading or has no WhatsApp link; a WhatsApp
//      message that does not name the page's route; a Latin letter inside a Hebrew word; a missing flight section,
//      flight question or approved flight line; two route pages too alike; a route list (routes/index.html) that misses
//      a route page, lists one twice, shows a price, or breaks its card and country-heading shape.
//
// WHAT IT CANNOT SEE: how a page looks (the frozen desktop layout, the G2 corners), whether a real phone's tap opens the
// WhatsApp app, pages on other hosts (the payment and passenger pages are on the bot's server), outside links, and
// whether a price is still true today (only its age and its agreement with the reading).
import { readFileSync, readdirSync, existsSync, mkdtempSync, cpSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { join, dirname, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import vm from "node:vm";

// ------------------------------------------------------------------------------------------------------------ settings
// ROUTE PRICE BOUNDS, set from the readings of 2.12.2026: the 116 priced routes show ₪25 to ₪400 and the dearest single
// kind of transport reads ₪800. Under ₪10 no ticket is sold; over ₪2,000 a bus, train or ferry ticket is a typing or
// currency mistake. (These are ground routes: the flight pages carry no price.)
export const PRICE_MIN = 10;
export const PRICE_MAX = 2000;
// HOW OLD A READING MAY BE. scripts/route-prices.mjs is meant to run weekly and samples travel dates 4, 12 and 25 days
// ahead; the page then says "נבדק ב-D.M לנסיעות בין ... ל-...". After 25 days every sampled date is in the past, so the
// figure describes no trip that can still be bought, and a weekly job has had three turns to replace it.
export const PRICE_MAX_AGE_DAYS = 25;
// Pages that carry the tap script but, by design, no WhatsApp button of their own.
const NO_WA_LINK_OK = new Set(["cookies/index.html"]); // the measurement page: its one button is the opt-out
// Files the site cannot go live without.
const MUST_EXIST = ["index.html", "404.html", "robots.txt", "sitemap.xml", "brand/track.js", "terms/index.html",
  "privacy/index.html", "cancel/index.html", "cookies/index.html", "passenger-rights/index.html"];
// Every page Google may index links these two.
const MUST_LINK = ["/terms/", "/privacy/"];
// The one way the business address is written (owner, 8.12.2026: "every place that our address is written is the same
// as on the business certification"; street level in anything public, no apartment number). The bot holds the same
// two strings in src/shared/legal-lines.ts and has its own test for them.
const BUSINESS_ADDRESS = ["סוקולוב 3, ירושלים", "Sokolov 3, Jerusalem"];
const ADDRESS_SIGNS = [
  [/סוקולוב|sokolo[vw]/gi, `our street written another way than "${BUSINESS_ADDRESS[0]}"`],
  [/קדימה\s*\d|k[ae]d[ie]ma\s*\d|\d\s*k[ae]d[ie]ma/gi, "the old business address"],
  [/[\u0590-\u05FF"׳']+\s+\d+[^\n<]{0,24}ירושלים/g, `a street address in Jerusalem that is not "${BUSINESS_ADDRESS[0]}"`],
  [/\d+\s+[A-Za-z.']+(\s+(street|st\.?|road|rd\.?))?,?\s+Jerusalem|(?<![\/\w])[A-Za-z.']+\s+\d+,?\s+Jerusalem/gi, `a street address in Jerusalem that is not "${BUSINESS_ADDRESS[1]}"`],
  [/דירה\s*\d|\bapt\.?\s*\d|\bapartment\s*\d|"streetAddress"/gi, "an apartment number or a street address field (the address is street level, written one way)"],
];
// FORBIDDEN COMPANY NAMES are kept as fingerprints, never in clear: this repository is public and the list of who we
// buy from is a trade secret (the one supplier name below is built from character codes for the same reason).
// A word on a page is fingerprinted and looked up here. To add a name: node check-site.mjs --hash NAME, paste the line.
const hashName = (s) => createHash("sha256").update("somechtours-site-check:" + s.toLowerCase()).digest("hex").slice(0, 16);
// The ground supplier, the sellers and the flight sources (RULES.md sections 4, 5 and 6): nowhere in a served file.
const TRADE_NAMES = new Set(["ed20116ff53726e9", "118345281ff77279", "da9ad17177bed1b7", "055c7e64286970de", "df1552ea32365b02",
  "850557413562c193", "19e086e00e227c53", "458fa02aceb45e33", "66e4558b74bc8ce5", "61f1040a675d7f4d", "9523d616180e0863",
  "e41c56382ab65a1e", "f17fdef533c8ec07", "0745a75765c9189b", "11841ab223dc0712", "418c4af583fa4cd6", "713128e712d4e148",
  "fa08e8303b9ca4d7", "2317be20fb6f3fca", "262f980d85592d4a", "797ddd1f765b7a2e", "5707069a45e559a8", "de4d28fa8fb52370",
  "8a7afb834cba9da8"]);
// AI companies and their models: never in text a customer reads (RULES.md section 6, 23.11).
const AI_NAMES = new Set(["35a2c5351063abc1", "8f9b7235e4716377", "ee9bc3839ae94b63", "b5982521e21ee4cd", "f5440ffe2f158366",
  "a1aa354d435ad827", "461be0b16cff9a54", "6ee0251cd776711c", "70e62986599a847f", "58d8169b97be86f4", "a12dc2685982f3fd"]);
const SUPPLIER_RE = new RegExp(String.fromCharCode(49, 50, 103, 111), "i"); // also inside a longer word

// ------------------------------------------------------------------------------------------------------- small helpers
const lineAt = (text, i) => text.slice(0, i).split("\n").length;
const blank = (s) => s.replace(/[^\n]/g, " "); // remove a stretch but keep every line number
const attrsOf = (tag) => {
  const o = {};
  for (const m of tag.matchAll(/([a-zA-Z_:][-\w:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) o[m[1].toLowerCase()] ??= m[2] ?? m[3] ?? m[4] ?? "";
  return o;
};
const unEntity = (s) => s.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
const shekels = (s) => [...s.matchAll(/₪\s?([\d,]+(?:\.\d+)?)/g)].map((m) => Number(m[1].replace(/,/g, "")));
const uniq = (a) => [...new Set(a)];
const isoDay = (d) => d.toISOString().slice(0, 10);
const heDay = (iso) => { const [y, m, d] = iso.split("-").map(Number); return `${d}.${m}.${y}`; };
const daysBetween = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);
const plusDays = (iso, n) => isoDay(new Date(Date.parse(iso + "T00:00:00Z") + n * 86400000));

// What GitHub Pages (Jekyll 3) leaves out: anything under a name starting with "." "_" or "#" or ending "~", and
// _config.yml's exclude list, each item matched as a pattern where "*" also crosses "/" or as the start of the path.
function excludeList(cfg) {
  const out = [];
  let on = false;
  for (const raw of cfg.split("\n")) {
    if (/^\s*(#|$)/.test(raw)) continue;
    if (/^exclude:\s*$/.test(raw)) { on = true; continue; }
    if (!on) continue;
    const m = /^\s+-\s+["']?([^"'#]+?)["']?\s*(#.*)?$/.exec(raw);
    if (m) out.push(m[1]); else if (/^\S/.test(raw)) on = false;
  }
  return out;
}
const globRe = (g) => new RegExp("^" + g.replace(/[.+^${}()|\\[\]]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$");
function isServed(path, excludes) {
  if (path.split("/").some((s) => /^[._#]/.test(s) || s.endsWith("~"))) return false;
  const e = "/" + path;
  return !excludes.some((x) => { const item = x.startsWith("/") ? x : "/" + x; return globRe(item).test(e) || e.startsWith(item); });
}
function walk(root) {
  const out = [];
  const go = (dir) => {
    for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (e.name === ".git" || e.name === "node_modules") continue;
      const p = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) go(p); else out.push(p);
    }
  };
  go("");
  return out;
}

// robots.txt, the way Google reads it: the longest matching rule wins, and Allow wins a tie.
function parseRobots(txt) {
  const groups = [];
  let cur = null, lastUA = false;
  for (const raw of txt.split("\n")) {
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(raw.replace(/#.*$/, "").trim());
    if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2].trim();
    if (k === "user-agent") { if (!lastUA) { cur = { agents: [], rules: [] }; groups.push(cur); } cur.agents.push(v); lastUA = true; continue; }
    lastUA = false;
    if ((k === "allow" || k === "disallow") && cur && v) cur.rules.push({ allow: k === "allow", path: v });
  }
  return groups;
}
function robotsAllows(group, path) {
  let best = null;
  for (const r of group.rules) {
    const end = r.path.endsWith("$");
    const re = new RegExp("^" + (end ? r.path.slice(0, -1) : r.path).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + (end ? "$" : ""));
    if (re.test(path) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  }
  return !best || best.allow;
}

const nameCache = new Map();
// Latin words of a text, lower-cased; a dotted name ("x.com") counts whole and by its parts.
function* latinWords(text) {
  for (const m of text.matchAll(/[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*/g)) {
    const w = m[0].toLowerCase();
    if (!/[a-z]/.test(w)) continue;
    yield [w, m.index];
    if (w.includes(".")) { const parts = w.split("."); for (const p of parts) yield [p, m.index]; for (let i = 0; i + 1 < parts.length; i++) yield [`${parts[i]}.${parts[i + 1]}`, m.index]; }
  }
}
function findNames(text, set) {
  const hits = [];
  for (const [w, at] of latinWords(text)) {
    if (w.length < 3 || w.length > 20) continue;
    let h = nameCache.get(w);
    if (h === undefined) { h = hashName(w); nameCache.set(w, h); }
    if (set.has(h)) hits.push([w, at]);
  }
  return hits;
}

// ---------------------------------------------------------------------------------------------------------- the check
export async function checkSite(root, opts = {}) {
  const problems = [];
  const fail = (m) => { if (!problems.includes(m)) problems.push(m); };
  const today = opts.today ?? isoDay(new Date());
  const stats = {};

  const all = walk(root);
  const excludes = existsSync(join(root, "_config.yml")) ? excludeList(readFileSync(join(root, "_config.yml"), "utf8")) : [];
  const servedList = all.filter((p) => isServed(p, excludes));
  const served = new Set(servedList);
  const cache = new Map();
  const read = (p) => { if (!cache.has(p)) cache.set(p, readFileSync(join(root, p), "utf8")); return cache.get(p); };
  const has = (p) => all.includes(p);

  const host = has("CNAME") ? read("CNAME").trim() : "somechtours.com";
  const ORIGIN = `https://${host}`;
  const ownUrl = new RegExp(`^https?://(?:www\\.)?${host.replace(/\./g, "\\.")}(?=[/?#]|$)`, "i");

  for (const f of MUST_EXIST) if (!served.has(f)) fail(`${f}: the file is missing${has(f) ? " from what is served (_config.yml leaves it out)" : ""}`);

  // Does an address on our own site lead to a file? "/x/" is x/index.html; "/x" is the file, x.html, or the folder's page.
  const resolves = (path) => {
    let p;
    try { p = decodeURIComponent(path.split(/[?#]/)[0]); } catch { return false; }
    p = posix.normalize("/" + p).slice(1);
    if (p === "" || p === ".") return served.has("index.html");
    if (p.endsWith("/")) return served.has(p + "index.html");
    return served.has(p) || served.has(p + ".html") || served.has(p + "/index.html");
  };
  // A link as written on a page -> the path on our site, or null when it leaves the site or is not a file address.
  const internal = (ref, fromFile) => {
    const r = unEntity(ref.trim());
    if (!r || r.startsWith("#")) return null;
    if (ownUrl.test(r)) return r.replace(ownUrl, "") || "/";
    if (/^[a-z][a-z0-9+.-]*:/i.test(r) || r.startsWith("//")) return null;
    if (r.startsWith("/")) return r;
    return "/" + posix.join(posix.dirname(fromFile), r);
  };

  // ---------------------------------------------------------------------------------------- 1a. the bot's number
  // The one place it is written: build-data/contact.json, which every builder reads too.
  let BOT;
  try { BOT = JSON.parse(read("build-data/contact.json")).whatsapp; } catch (e) { fail(`build-data/contact.json: the bot's WhatsApp number cannot be read (${e.message})`); }
  if (BOT !== undefined && !/^972\d{9}$/.test(BOT)) { fail(`build-data/contact.json: "whatsapp" is not a full Israeli mobile number written as 972XXXXXXXXX`); BOT = undefined; }
  const waLink = BOT ? new RegExp(`^https://wa\\.me/${BOT}(?=[?#]|$)`) : /^$/;

  // ------------------------------------------------------------------------------------------------- read the pages
  const isText = (p) => /\.(html|js|css|txt|xml|svg|json|webmanifest)$/.test(p);
  const pages = [];
  for (const file of servedList.filter((p) => p.endsWith(".html") && !/^google[0-9a-f]+\.html$/.test(p)).sort()) {
    const html = read(file);
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)].map((m) => ({ at: m.index + m[0].indexOf(">") + 1, attrs: attrsOf(m[1]), body: m[2] }));
    const markup = html.replace(/<!--[\s\S]*?-->/g, blank).replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, blank).replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, blank);
    const tags = [...markup.matchAll(/<([a-zA-Z][\w:-]*)\b([^<>]*)>/g)].map((m) => ({ name: m[1].toLowerCase(), attrs: attrsOf(m[2]), at: m.index }));
    const metas = tags.filter((t) => t.name === "meta");
    const meta = (key) => unEntity(metas.find((t) => t.attrs.name === key || t.attrs.property === key)?.attrs.content ?? "");
    const titleM = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(markup);
    const ld = scripts.filter((s) => (s.attrs.type ?? "").toLowerCase() === "application/ld+json");
    pages.push({ file, html, markup, tags, scripts, ld, meta,
      title: titleM ? unEntity(titleM[1]).trim() : undefined,
      noindex: /noindex/i.test(meta("robots")),
      canonical: tags.find((t) => t.name === "link" && t.attrs.rel === "canonical")?.attrs.href,
      url: `${ORIGIN}/${file.replace(/index\.html$/, "")}` });
  }
  stats.pages = pages.length;

  // --------------------------------------------------------------------------------------------- 5. page basics
  const byTitle = new Map();
  for (const p of pages) {
    const htmlTag = p.tags.find((t) => t.name === "html");
    if (htmlTag?.attrs.lang !== "he") fail(`${p.file}: the page lost lang="he"`);
    if (htmlTag?.attrs.dir !== "rtl") fail(`${p.file}: the page lost dir="rtl"`);
    if (!p.title) fail(`${p.file}: the page has no title`);
    else if (!p.noindex) byTitle.set(p.title, [...(byTitle.get(p.title) ?? []), p.file]);
    for (const s of p.ld) { try { JSON.parse(s.body); } catch (e) { fail(`${p.file}:${lineAt(p.html, s.at)}: the structured data (JSON-LD) does not parse: ${e.message}`); } }
    // An inline script with a typo stops everything after it in that block, silently.
    for (const s of p.scripts) {
      const type = (s.attrs.type ?? "").toLowerCase();
      if (s.attrs.src !== undefined || (type && type !== "text/javascript")) continue;
      try { new vm.Script(s.body); } catch (e) { fail(`${p.file}:${lineAt(p.html, s.at)}: a script on the page does not parse: ${e.message}`); }
    }
  }
  for (const [t, files] of byTitle) if (files.length > 1) fail(`${files.join(" and ")}: the same title on ${files.length} pages: "${t}"`);
  for (const f of servedList.filter((p) => p.endsWith(".js"))) { try { new vm.Script(read(f)); } catch (e) { fail(`${f}: the script does not parse: ${e.message}`); } }

  // ------------------------------------------------------------------------------------------------ 1b. WhatsApp
  let waLinks = 0;
  for (const p of pages) {
    const track = p.scripts.find((s) => /^\/brand\/track\.js(\?|$)/.test(s.attrs.src ?? ""));
    if (!track) fail(`${p.file}: the page does not load /brand/track.js, the script every WhatsApp tap goes through`);
    const links = p.tags.filter((t) => t.name === "a" && /wa\.me|whatsapp/i.test(t.attrs.href ?? ""));
    // The home page's way in is its box (a form that hands what was typed to stAsk, tested below), not a link.
    const box = /<form\b[^>]*onsubmit="[^"]*stAsk\(/.test(p.markup) && p.scripts.some((s) => /function stAsk\s*\(/.test(s.body) && s.body.includes(`wa.me/${BOT}`));
    if (!links.some((t) => waLink.test(unEntity(t.attrs.href))) && !box && !NO_WA_LINK_OK.has(p.file)) fail(`${p.file}: the page has no WhatsApp link to the bot`);
    for (const t of links) {
      const href = unEntity(t.attrs.href);
      waLinks++;
      if (!waLink.test(href)) { fail(`${p.file}:${lineAt(p.markup, t.at)}: a WhatsApp link that is not https://wa.me/${BOT}: ${href.slice(0, 80)}`); continue; }
      let text = "";
      try { text = decodeURIComponent((/[?&]text=([^&#]*)/.exec(href) ?? ["", ""])[1]).trim(); } catch { fail(`${p.file}:${lineAt(p.markup, t.at)}: a WhatsApp link whose ready message is garbled`); continue; }
      if (!text) fail(`${p.file}:${lineAt(p.markup, t.at)}: a WhatsApp link with no ready message (?text=)`);
    }
  }
  stats.waLinks = waLinks;
  // The number, wherever it is written: pages, scripts, llms.txt, the structured data.
  for (const f of servedList.filter(isText)) {
    const t = read(f);
    for (const m of t.matchAll(/wa\.me\/(\d+)|whatsapp\.com\/send\/?\?(?:[^"'\s<>]*?&(?:amp;)?)?phone=(\d+)|whatsapp:\/\/send\/?\?(?:[^"'\s<>]*?&(?:amp;)?)?phone=(\d+)/g)) {
      const n = m[1] ?? m[2] ?? m[3];
      if (BOT && n !== BOT) fail(`${f}:${lineAt(t, m.index)}: a WhatsApp number that is not the bot's (${n.slice(0, 3)}...${n.slice(-4)})`);
    }
  }

  // 1c. A TAP ON A WHATSAPP LINK. track.js catches every such tap on about 160 pages and opens WhatsApp itself, so one
  // slip there silences every button at once (audit finding C1). Here it runs against a pretend page and is tapped.
  if (served.has("brand/track.js") && BOT) {
    const url = `https://wa.me/${BOT}?text=x`;
    const run = (popupWorks) => {
      const listeners = [], opened = [], store = new Map();
      const node = () => ({ parentNode: { insertBefore() {} }, appendChild() {}, setAttribute() {} });
      const win = {
        document: { addEventListener: (type, fn) => listeners.push({ type, fn }), createElement: node, head: node(), getElementsByTagName: () => [node()], querySelector: () => null, querySelectorAll: () => [] },
        localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) },
        location: { pathname: "/x/", href: "", reload() {} },
        navigator: { sendBeacon: () => true }, addEventListener() {}, setTimeout: () => 0, clearTimeout() {}, console: { log() {}, warn() {}, error() {} },
        open: (u) => { opened.push(u); return popupWorks ? {} : null; },
      };
      win.window = win; win.self = win;
      vm.createContext(win);
      new vm.Script(read("brand/track.js")).runInContext(win, { timeout: 2000 });
      const tap = (anchor) => {
        const ev = { button: 0, defaultPrevented: false, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, prevented: false, preventDefault() { this.prevented = true; },
          // the page's own matcher, for the one shape track.js uses: a[href*="..."], several joined by commas
          target: { closest: (sel) => sel.split(",").some((s) => { const m = /^\s*a\[href([*^]?)=["']([^"']+)["']\]\s*$/.exec(s); return m && anchor && (m[1] === "^" ? anchor.href.startsWith(m[2]) : anchor.href.includes(m[2])); }) ? anchor : null } };
        for (const l of listeners.filter((x) => x.type === "click")) l.fn(ev);
        return ev;
      };
      return { win, opened, tap };
    };
    try {
      const a = run(true);
      a.tap({ href: url, getAttribute: () => null });
      if (a.opened[0] !== url) fail(`brand/track.js: a tap on a WhatsApp link no longer opens WhatsApp (it opened ${a.opened[0] ? JSON.stringify(a.opened[0]) : "nothing"}); this script is on every page`);
      const b = run(false);
      b.tap({ href: url, getAttribute: () => null });
      if (b.win.location.href !== url) fail("brand/track.js: when the browser blocks the new tab, a tap on a WhatsApp link no longer opens WhatsApp in the same tab");
      const c = run(true);
      const ev = c.tap({ href: `${ORIGIN}/faq/`, getAttribute: () => null });
      if (c.opened.length || ev.prevented) fail("brand/track.js: a tap on an ordinary link is now caught as if it were a WhatsApp link");
    } catch (e) { fail(`brand/track.js: the script stops with an error when a pretend page loads it: ${e.message} (if track.js is right, teach the pretend page in check-site.mjs the new call)`); }
  }

  // 1d. THE PHONES' CHAT PAGE. Up to 820px the whole home page is the ".cx" block; its box sends what was typed to
  // WhatsApp through stAsk(). The box must be there, and stAsk must still end at the bot's number.
  const home = pages.find((p) => p.file === "index.html");
  if (home && BOT) {
    const cx = /<div\b[^>]*class="[^"]*\bcx\b[^"]*"/.exec(home.markup);
    if (!cx) fail('index.html: the phones\' chat page (the block with class "cx") is gone');
    const forms = [...home.markup.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)].map((m) => ({ at: m.index, attrs: attrsOf(m[1]), inner: m[2] })).filter((f) => /stAsk\(/.test(f.attrs.onsubmit ?? ""));
    const phoneBox = cx ? forms.find((f) => f.at > cx.index) : undefined;
    if (cx && !phoneBox) fail("index.html: the phones' chat page has no message box that sends to WhatsApp (a form with onsubmit stAsk)");
    for (const f of forms) {
      if (!/<(textarea|input)\b[^>]*\bname="q"/.test(f.inner)) fail(`index.html:${lineAt(home.markup, f.at)}: the WhatsApp box has no field named "q", so nothing typed would be sent`);
      if (!/<button\b[^>]*type="submit"|<input\b[^>]*type="submit"/.test(f.inner)) fail(`index.html:${lineAt(home.markup, f.at)}: the WhatsApp box has no send button`);
    }
    const src = home.scripts.find((s) => /function stAsk\s*\(/.test(s.body));
    if (!src) fail("index.html: stAsk, the function that sends the box to WhatsApp, is gone");
    else {
      const ask = async (typed, { popup = true, server } = {}) => {
        const urls = [], timers = [];
        const win = {
          open: () => (popup ? { closed: false, opener: {}, location: { replace: (u) => urls.push(u) } } : null),
          location: { set href(u) { urls.push(u); }, get href() { return ""; }, pathname: "/" },
          stLead() {}, document: { getElementById: () => null, querySelector: () => null, addEventListener() {} },
          setTimeout: (fn) => timers.push(fn), clearTimeout: (id) => { timers[id - 1] = null; },
          fetch: () => (server ? Promise.resolve({ ok: true, json: () => Promise.resolve({ text: server }) }) : Promise.reject(new Error("offline"))),
          console: { log() {}, warn() {}, error() {} },
        };
        win.window = win;
        vm.createContext(win);
        new vm.Script(src.body).runInContext(win, { timeout: 2000 });
        const ret = win.stAsk({ q: { value: typed } });
        await new Promise((r) => setImmediate(r));
        await new Promise((r) => setImmediate(r));
        for (const t of timers) if (t && !urls.length) t(); // the 1.8 s fallback
        const u = urls[0] ?? "";
        let text = "";
        try { text = decodeURIComponent((/[?&]text=([^&#]*)/.exec(u) ?? ["", ""])[1]); } catch { /* garbled */ }
        return { ok: waLink.test(u), text, ret, u };
      };
      try {
        const typed = "אתונה ב-9.12";
        const cases = [
          ["an empty box", await ask(""), (r) => r.text.trim().length > 0],
          ["a typed request while our server does not answer", await ask(typed), (r) => r.text.includes(typed)],
          ["a typed request the server reworded", await ask(typed, { server: "היי, אפשר לבדוק טיסה לאתונה ב-9.12?" }), (r) => r.text === "היי, אפשר לבדוק טיסה לאתונה ב-9.12?"],
          ["a typed request when the browser blocks the new tab", await ask(typed, { popup: false }), (r) => r.text.includes(typed)],
        ];
        for (const [name, r, good] of cases) {
          if (!r.ok) fail(`index.html: the chat box does not open the bot's WhatsApp for ${name} (it opened ${r.u ? JSON.stringify(r.u.slice(0, 60)) : "nothing"})`);
          else if (!good(r)) fail(`index.html: the chat box opens WhatsApp with the wrong message for ${name}: ${JSON.stringify(r.text.slice(0, 60))}`);
          if (r.ret !== false) fail(`index.html: stAsk no longer returns false for ${name}, so the form would reload the page instead of opening WhatsApp`);
        }
      } catch (e) { fail(`index.html: the chat box's script stops with an error on a pretend page: ${e.message} (if the script is right, teach the pretend page in check-site.mjs the new call)`); }
    }
  }

  // --------------------------------------------------------------------------------------------------- 2a. links
  let linkCount = 0;
  const checkRef = (file, text, at, ref, what) => {
    const path = internal(ref, file);
    if (path === null) return;
    linkCount++;
    if (!resolves(path)) fail(`${file}:${lineAt(text, at)}: ${what} leads to no file: ${ref.slice(0, 100)}`);
  };
  for (const p of pages) {
    for (const t of p.tags) {
      for (const k of ["href", "src", "poster", "action", "data-src"]) if (t.attrs[k] !== undefined) checkRef(p.file, p.markup, t.at, t.attrs[k], t.name === "a" ? "a link" : `a file the page loads (<${t.name} ${k}>)`);
      if (t.attrs.srcset) for (const part of t.attrs.srcset.split(",")) checkRef(p.file, p.markup, t.at, part.trim().split(/\s+/)[0], "an image");
      if (t.name === "meta" && /^(og:image|og:url|twitter:image)$/.test(t.attrs.property ?? t.attrs.name ?? "")) checkRef(p.file, p.markup, t.at, t.attrs.content ?? "", `the ${t.attrs.property ?? t.attrs.name} address`);
    }
    // files the styles load (fonts, pictures), and every full address of our own site written anywhere on the page
    for (const m of p.html.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) if (!/^(data:|#|%23)/.test(m[1])) checkRef(p.file, p.html, m.index, m[1], "a file the styles load");
    for (const m of p.html.matchAll(new RegExp(`https?://(?:www\\.)?${host.replace(/\./g, "\\.")}/[^\\s"'<>)\\\\]*`, "g"))) checkRef(p.file, p.html, m.index, m[0].replace(/[.,;:!?]+$/, ""), "an address of our own site");
    if (!p.noindex) for (const must of MUST_LINK) if (!p.tags.some((t) => t.name === "a" && unEntity(t.attrs.href ?? "") === must)) fail(`${p.file}: the page no longer links ${must}`);
  }
  for (const f of servedList.filter((p) => p.endsWith(".css"))) {
    const t = read(f);
    for (const m of t.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) if (!/^(data:|#|%23)/.test(m[1])) checkRef(f, t, m.index, m[1], "a file the stylesheet loads");
  }
  stats.links = linkCount;

  // ------------------------------------------------------------------------------------- 2b. sitemap and robots.txt
  if (served.has("sitemap.xml")) {
    const sm = read("sitemap.xml");
    const locs = [...sm.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1]);
    const images = [...sm.matchAll(/<image:loc>\s*([^<\s]+)\s*<\/image:loc>/g)].map((m) => m[1]);
    stats.sitemap = locs.length;
    const listed = new Set();
    for (const loc of locs) {
      if (listed.has(loc)) fail(`sitemap.xml: ${loc} is listed twice`);
      listed.add(loc);
      const page = pages.find((p) => p.url === loc);
      if (!page) fail(`sitemap.xml: lists ${loc}, which is not a page of the site`);
      else if (page.noindex) fail(`sitemap.xml: lists ${loc}, a page marked noindex`);
    }
    for (const img of images) if (!ownUrl.test(img) || !resolves(img.replace(ownUrl, ""))) fail(`sitemap.xml: names the image ${img}, which is not a file of the site`);
    // What belongs in it, by build-sitemap.mjs's own rule: every index.html Google may index, under its own address.
    for (const p of pages.filter((x) => !x.noindex && x.file.endsWith("index.html"))) {
      if (p.canonical !== p.url) fail(`${p.file}: the canonical link is ${p.canonical ?? "missing"}, not the page's own address ${p.url}`);
      if (!listed.has(p.url)) fail(`sitemap.xml: ${p.url} is a page of the site but is not listed (run node build-sitemap.mjs)`);
    }
    if (served.has("robots.txt")) {
      const robots = read("robots.txt");
      const groups = parseRobots(robots);
      for (const g of groups) for (const loc of [...locs, ...images]) {
        if (!ownUrl.test(loc)) continue;
        const path = loc.replace(ownUrl, "") || "/";
        if (!robotsAllows(g, path)) fail(`robots.txt: blocks ${path} for ${g.agents.slice(0, 3).join(", ")}${g.agents.length > 3 ? ", ..." : ""}, though the sitemap lists it`);
      }
      const sitemapLine = /^Sitemap:\s*(\S+)/im.exec(robots);
      if (!sitemapLine) fail("robots.txt: no Sitemap line");
      else if (sitemapLine[1] !== `${ORIGIN}/sitemap.xml`) fail(`robots.txt: the Sitemap line is ${sitemapLine[1]}, not ${ORIGIN}/sitemap.xml`);
    }
  }

  // --------------------------------------------------------------------------- 2c. nothing internal is served
  for (const p of servedList) {
    if (/\.(mjs|cjs|md|sh|py|log|env|sqlite|db|csv|yml|yaml|lock)$/i.test(p) || /^(data|build-data|scripts|tools|hooks|node_modules|backups)\//.test(p) || /(^|\/)(package(-lock)?\.json|\.env.*)$/.test(p))
      fail(`${p}: an internal file would be served to anyone at ${ORIGIN}/${p} (add it to exclude in _config.yml)`);
  }

  // -------------------------------------------------------------------------------------------------- 3. prices
  const routePages = pages.filter((p) => /^routes\/[^/]+\/index\.html$/.test(p.file));
  let DATA_ROUTES = {};
  if (routePages.length) {
    let DATA = {};
    if (!has("build-data/route-prices.json")) fail("build-data/route-prices.json: the price file is missing");
    else { try { DATA = JSON.parse(read("build-data/route-prices.json")).routes ?? {}; } catch (e) { fail(`build-data/route-prices.json: does not parse: ${e.message}`); } }
    const fromOf = (slug) => (DATA[slug] && !DATA[slug].none ? DATA[slug].from : undefined);
    const okPrice = (n) => Number.isInteger(n) && n >= PRICE_MIN && n <= PRICE_MAX;
    let priced = 0, oldest;
    const stale = [];
    for (const [slug, e] of Object.entries(DATA)) {
      const where = `build-data/route-prices.json: ${slug}`;
      if (!e || typeof e !== "object") { fail(`${where}: not an entry`); continue; }
      if (e.none) continue;
      priced++;
      if (!(e.from > 0)) fail(`${where}: the price ₪${e.from} is not above zero`);
      else if (!okPrice(e.from)) fail(`${where}: the price ₪${e.from} is absurd (a route price is a whole number from ₪${PRICE_MIN} to ₪${PRICE_MAX})`);
      if (!(e.price > 0)) fail(`${where}: the price found (₪${e.price}) is not above zero`);
      else if (e.price > e.from) fail(`${where}: the page would promise "from ₪${e.from}" but the cheapest ticket found cost ₪${e.price}`);
      for (const [kind, m] of Object.entries(e.modes ?? {})) {
        if (!(m.from > 0) || !(m.price > 0)) fail(`${where}: the ${kind} price is not above zero`);
        else if (!okPrice(m.from)) fail(`${where}: the ${kind} price ₪${m.from} is absurd (₪${PRICE_MIN} to ₪${PRICE_MAX})`);
      }
      if (e.modes?.[e.mode] && e.modes[e.mode].from !== e.from) fail(`${where}: the price ₪${e.from} is not its own ${e.mode} price (₪${e.modes[e.mode].from})`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(e.checked ?? "") || Number.isNaN(Date.parse(e.checked))) { fail(`${where}: no valid "checked" date`); continue; }
      const age = daysBetween(e.checked, today);
      if (age > PRICE_MAX_AGE_DAYS) stale.push([slug, e.checked, age]);
      else if (age < -1) fail(`${where}: the price's "checked" date ${e.checked} is in the future`);
      if (!oldest || e.checked < oldest) oldest = e.checked;
    }
    // one line for all of them: when the weekly reading stops, every route goes stale on the same day
    if (stale.length) {
      stale.sort((a, b) => b[2] - a[2]);
      fail(`build-data/route-prices.json: ${stale.length} of ${priced} route prices were read more than ${PRICE_MAX_AGE_DAYS} days ago (the oldest on ${heDay(stale[0][1])}, ${stale[0][2]} days ago): ${stale.slice(0, 5).map((x) => x[0]).join(", ")}${stale.length > 5 ? ` and ${stale.length - 5} more` : ""}. Read the prices again (scripts/route-prices.mjs), then rebuild.`);
    }
    stats.priced = priced;
    stats.oldest = oldest;
    DATA_ROUTES = DATA;
    for (const p of routePages) {
      const slug = p.file.split("/")[1];
      if (!(slug in DATA)) { fail(`${p.file}: the route has no entry in build-data/route-prices.json`); continue; }
      const from = fromOf(slug);
      const body = p.markup.slice(Math.max(0, p.markup.search(/<body\b/)));
      const zones = [["title", p.title ?? "", true], ["description", p.meta("description"), true], ["body", body, true],
        ["share text (og:description)", p.meta("og:description") + " " + p.meta("og:title"), false], ["structured data", p.ld.map((s) => s.body).join(" "), false]];
      for (const [name, text, required] of zones) {
        const seen = uniq(shekels(text));
        if (from === undefined) { if (seen.length) fail(`${p.file}: the ${name} shows ₪${seen.join(", ₪")} but the price file has no price for this route`); continue; }
        for (const n of seen) if (n !== from) fail(`${p.file}: the ${name} says ₪${n}, the price file says ₪${from}`);
        if (required && ![...text.matchAll(/מ-₪\s?([\d,]+)/g)].some((m) => Number(m[1].replace(/,/g, "")) === from)) fail(`${p.file}: the ${name} does not show "מ-₪${from}", the price in the price file`);
      }
    }
    // A route's price shown on another page (the travel-agent pages list them) is the same figure.
    for (const p of pages.filter((x) => !routePages.includes(x))) {
      for (const m of p.markup.matchAll(/<a\b[^>]*href="\/routes\/([a-z0-9-]+)\/"[^>]*>([\s\S]*?)<\/a>/g)) {
        for (const n of uniq(shekels(m[2]))) if (n !== fromOf(m[1])) fail(`${p.file}:${lineAt(p.markup, m.index)}: the link to ${m[1]} says ₪${n}, the price file says ${fromOf(m[1]) === undefined ? "no price" : "₪" + fromOf(m[1])}`);
      }
    }
    if (has("build-data/route-index.json")) {
      try {
        for (const r of JSON.parse(read("build-data/route-index.json"))) {
          if ((r.price?.from ?? undefined) !== fromOf(r.slug)) fail(`build-data/route-index.json: ${r.slug} carries ${r.price ? "₪" + r.price.from : "no price"}, the price file says ${fromOf(r.slug) === undefined ? "no price" : "₪" + fromOf(r.slug)} (run node build-routes.mjs)`);
        }
      } catch (e) { fail(`build-data/route-index.json: does not parse: ${e.message}`); }
    }
  }

  // ------------------------------------------------------------------------------------------------- 4. wording
  const wordFiles = servedList.filter((p) => /\.(html|js|css|txt|xml)$/.test(p) && !/^google[0-9a-f]+\.html$/.test(p));
  for (const f of wordFiles) {
    const t = read(f);
    // one line per file and rule: the first place, and how many more there are
    const once = (re, msg) => { const all = [...t.matchAll(re)]; const m = all[0]; if (m) fail(`${f}:${lineAt(t, m.index)}: ${msg} near ${JSON.stringify(t.slice(Math.max(0, m.index - 30), m.index + 20).replace(/\s+/g, " "))}${all.length > 1 ? ` (and ${all.length - 1} more in this file)` : ""}`); };
    once(/[\u2012-\u2015]/g, "a long dash (use a colon or rewrite)");
    once(/ספרו\s+לנו/g, 'the words "ספרו לנו"');
    once(/\d[\d,.]*\s?₪(?!\s?\d)/g, "the shekel sign after the amount (write ₪12,000)");
    // the business address: the approved spelling is taken out (same length, so the line numbers hold), the rest is a fault
    const noAddr = BUSINESS_ADDRESS.reduce((x, a) => x.split(a).join(" ".repeat(a.length)), t);
    for (const [re, msg] of ADDRESS_SIGNS) { const m = new RegExp(re.source, re.flags).exec(noAddr); if (m) fail(`${f}:${lineAt(t, m.index)}: ${msg} near ${JSON.stringify(t.slice(Math.max(0, m.index - 20), m.index + 40).replace(/\s+/g, " "))}`); }
    // company names: the supplier and the sellers anywhere in the file (embedded pictures and fonts aside)
    const plain = t.replace(/data:[a-z0-9/+.-]+;base64,[A-Za-z0-9+/=]+/g, blank);
    const sup = SUPPLIER_RE.exec(plain);
    if (sup) fail(`${f}:${lineAt(t, sup.index)}: names the ground supplier`);
    if (f !== "robots.txt") for (const [w, at] of findNames(plain, TRADE_NAMES)) fail(`${f}:${lineAt(t, at)}: names a supplier or seller ("${w}")`);
  }
  if (has("terms/index.html") && !read("terms/index.html").includes(`מרחוב ${BUSINESS_ADDRESS[0]}, ישראל`)) fail(`terms/index.html: the dealer's details lost the business address "${BUSINESS_ADDRESS[0]}"`);
  for (const p of pages) {
    for (const [w, at] of findNames(p.markup, AI_NAMES)) fail(`${p.file}:${lineAt(p.markup, at)}: names an AI company or model in text a customer reads ("${w}")`);
    for (const s of p.ld) for (const [w] of findNames(s.body, AI_NAMES)) fail(`${p.file}:${lineAt(p.html, s.at)}: names an AI company or model in the structured data ("${w}")`);
  }
  for (const f of servedList.filter((p) => p.endsWith(".txt") && p !== "robots.txt")) for (const [w, at] of findNames(read(f), AI_NAMES)) fail(`${f}:${lineAt(read(f), at)}: names an AI company or model ("${w}")`);

  // ------------------------------------------------------------------------------------- 6. the route pages, deeper
  const routeIndex = pages.find((p) => p.file === "routes/index.html");
  if (routePages.length) {
    // 6a. The stylesheet address carries a hash of routes/route.css, so a cache cannot serve yesterday's layout with
    // today's markup (Aviv hit that on 29.8: new HTML, cached CSS). Every page that loads it points at the file as it is.
    const cssHref = has("routes/route.css") ? `/routes/route.css?v=${createHash("sha256").update(read("routes/route.css")).digest("hex").slice(0, 10)}` : null;
    if (!cssHref) fail("routes/route.css: the route pages' stylesheet is missing (node build-routes.mjs writes it)");
    for (const p of pages) {
      const links = p.tags.filter((t) => t.name === "link" && /^\/routes\/route\.css(\?|$)/.test(t.attrs.href ?? ""));
      if (cssHref && links.some((t) => t.attrs.href !== cssHref)) fail(`${p.file}: the stylesheet link is not stamped with the current hash of routes/route.css (run node build-routes.mjs)`);
      if (cssHref && !links.length && (routePages.includes(p) || p === routeIndex)) fail(`${p.file}: the page does not load ${cssHref}`);
    }
    const looksLikePrice = /[$€£฿]|\bILS\b|\bTHB\b|\d[\d,.]*\s*(שקל|שקלים|בהט)|(שקל|שקלים|בהט)\s*\d/;
    // A Latin letter welded to a Hebrew one is always a typo (a careless edit once ate a letter mid-word: "קרונג תep").
    const latinInHebrew = (p) => { const m = /[\u0590-\u05FF][A-Za-z]|[A-Za-z][\u0590-\u05FF]/.exec(p.markup); if (m) fail(`${p.file}:${lineAt(p.markup, m.index)}: a Latin letter inside a Hebrew word near ${JSON.stringify(p.markup.slice(Math.max(0, m.index - 25), m.index + 15))}`); };
    const bodies = new Map();
    for (const p of routePages) {
      const slug = p.file.split("/")[1];
      const h = p.html;
      // 6b. No price but the reading: another currency, or a number in shekels written in words, is a stale or invented price.
      if (looksLikePrice.test(h.replace(/₪\s?[\d,]+/g, ""))) fail(`${p.file}: something that looks like a price other than the reading (another currency, or shekels in words)`);
      const e = DATA_ROUTES[slug];
      if (e && !e.none) {
        // the short-answer box says the day the price was read and links WhatsApp for the real price
        const quick = (h.match(/<section class="quick"[\s\S]*?<\/section>/) ?? [""])[0];
        if (!quick.includes(`נבדק ב-${heDay(e.checked)}`)) fail(`${p.file}: the price box does not say the day of the reading (נבדק ב-${heDay(e.checked)})`);
        if (!/href="https:\/\/wa\.me\//.test(quick)) fail(`${p.file}: the price box has no WhatsApp link`);
      }
      // 6c. The WhatsApp message arrives already naming THIS route (Aviv 29.8: every WhatsApp link has a prewritten
      // message; on a route page that is the route). Compared with the breadcrumb, which is exactly the route's two places.
      const link = /href="https:\/\/wa\.me\/\d+\?text=([^"]+)"/.exec(h);
      const route = /"position":3,"name":"([^"]+)"/.exec(h)?.[1];
      if (!route) fail(`${p.file}: the route cannot be read off the breadcrumb`);
      else if (link) { let msg = ""; try { msg = decodeURIComponent(link[1]); } catch { /* reported in 1b */ } if (!msg.includes(route)) fail(`${p.file}: the WhatsApp message does not name the route "${route}" (${msg.slice(0, 60)})`); }
      latinInHebrew(p);
      // 6d. The flight part (Aviv 16.10: we sell flights in the chat at a final price): the section is there, the FAQ asks
      // about it, a bookable flight carries the approved line and nothing says we do not sell it.
      if (!h.includes("מה עם טיסה?")) fail(`${p.file}: no flight section ("מה עם טיסה?")`);
      if (p.ld.length !== 3) fail(`${p.file}: ${p.ld.length} structured-data blocks, a route page has 3`);
      let air;
      try { air = JSON.parse(p.ld[0]?.body ?? "{}").mainEntity?.find((q) => q.name.startsWith("האם אפשר לטוס"))?.acceptedAnswer?.text; } catch { /* reported in 5 */ }
      if (air === undefined) fail(`${p.file}: the FAQ has no flight question ("האם אפשר לטוס")`);
      else {
        if (/אנחנו לא מוכרים|לא מוכרים את הטיסה|הבוט לא מוכר טיסות/.test(air)) fail(`${p.file}: the flight answer still says we do not sell the flight`);
        if (!air.includes("את הטיסה אפשר להזמין אצלנו בצ׳אט, במחיר סופי בשקלים") && !h.includes('class="air none"')) fail(`${p.file}: a bookable flight without the approved line "את הטיסה אפשר להזמין אצלנו בצ׳אט"`);
      }
      bodies.set(slug, (h.match(/<p[^>]*>(.*?)<\/p>/gs) || []).join(" ").replace(/<[^>]+>/g, " "));
    }
    // 6e. Near-identical pages are filtered by Google: no two route pages share more than 30% of their 7-word runs.
    const runs = new Map([...bodies].map(([k, v]) => { const w = v.split(/\s+/).filter(Boolean); const set = new Set(); for (let i = 0; i + 7 <= w.length; i++) set.add(w.slice(i, i + 7).join(" ")); return [k, set]; }));
    let worst = 0, pair = "";
    for (const [a, sa] of runs) for (const [b, sb] of runs) {
      if (a >= b || !sa.size || !sb.size) continue;
      let inter = 0; for (const x of sa) if (sb.has(x)) inter++;
      const j = inter / Math.min(sa.size, sb.size);
      if (j > worst) { worst = j; pair = `${a} and ${b}`; }
    }
    if (worst > 0.30) fail(`routes: ${pair} are too alike (${(worst * 100).toFixed(1)}% of their 7-word runs are shared, at most 30%)`);
    // 6f. The route list (routes/index.html): one card per route page, each with its name, a journey time in one shape
    // and the arrow, every card under a country heading, and a line telling the reader the rows open a page (Aviv 29.8).
    if (!routeIndex) fail("routes/index.html: the route list is missing");
    else {
      const h = routeIndex.markup;
      if (looksLikePrice.test(h) || /₪/.test(h)) fail("routes/index.html: the route list shows a price");
      latinInHebrew(routeIndex);
      if (!/לחצו על קו/.test(h)) fail("routes/index.html: nothing tells the reader the rows open a page (לחצו על קו)");
      const slugs = routePages.map((p) => p.file.split("/")[1]);
      const cards = [...h.matchAll(/<li><a href="\/routes\/([a-z0-9-]+)\/">([\s\S]*?)<\/a><\/li>/g)];
      if (cards.length !== slugs.length) fail(`routes/index.html: ${cards.length} cards for ${slugs.length} route pages`);
      const listed = new Set();
      for (const [, slug, inner] of cards) {
        if (listed.has(slug)) fail(`routes/index.html: ${slug} is listed twice`);
        listed.add(slug);
        for (const cls of ["rt-name", "rt-time", "rt-go"]) if (!inner.includes(`class="${cls}"`)) fail(`routes/index.html: the ${slug} card has no ${cls}`);
        const t = /<span class="rt-time">([^<]*)<\/span>/.exec(inner);
        if (t && !/^(כ-\d+(\.5)? שעות|\d+(\.5)? עד \d+(\.5)? שעות|כ-\d+ דקות|\d+ עד \d+ דקות)$/.test(t[1])) fail(`routes/index.html: the ${slug} journey time is not in the list's shape: ${JSON.stringify(t[1])}`);
      }
      for (const slug of slugs) if (!listed.has(slug)) fail(`routes/index.html: ${slug} is not listed`);
      if (!/<h2 class="grp"/.test(h)) fail("routes/index.html: the routes are not grouped by country");
      if (/<li><a href="\/routes\//.test(h.split(/<h2 class="grp"[^>]*>/)[0])) fail("routes/index.html: a card sits above the first country heading");
    }
  }

  return { problems, stats, today };
}

// ------------------------------------------------------------------------------------------------------- self-test
// Each case plants one fault in a temporary copy of the real site and must make the check report a NEW problem that
// matches. A case that passes on a broken checker proves nothing, so every case names the words it expects.
async function selfTest(root) {
  const tmp = mkdtempSync(join(tmpdir(), "site-check-"));
  let bad = 0;
  try {
    cpSync(root, tmp, { recursive: true, filter: (src) => !/(^|\/)(\.git|node_modules|\.claude)(\/|$)/.test(src.slice(root.length)) });
    const prices = JSON.parse(readFileSync(join(tmp, "build-data/route-prices.json"), "utf8"));
    // "today" is the day of the newest reading, so the self-test does not start failing when the real prices age.
    const today = Object.values(prices.routes).map((e) => e.checked).sort().at(-1);
    const run = async (o = {}) => (await checkSite(tmp, { today, ...o })).problems;
    const base = await run();
    const sup = String.fromCharCode(49, 50, 71, 111);
    const edit = (file, fn) => { const p = join(tmp, file); const before = readFileSync(p, "utf8"); const after = fn(before); if (after === before) throw new Error(`the planted fault changed nothing in ${file}`); writeFileSync(p, after); return () => writeFileSync(p, before); };
    const remove = (file) => { const p = join(tmp, file); const before = readFileSync(p); rmSync(p); return () => writeFileSync(p, before); };
    const R = "routes/bangkok-chiang-mai/index.html", slug = "bangkok-chiang-mai", from = prices.routes[slug].from;
    const data = (fn) => edit("build-data/route-prices.json", (t) => { const j = JSON.parse(t); fn(j.routes[slug], j); return JSON.stringify(j, null, 1) + "\n"; });
    const afterBody = (t, add) => t.replace(/<body\b[^>]*>/, (m) => m + add);
    const cases = [
      // 1. WhatsApp
      ["1 a page without the tap script", () => edit(R, (t) => t.replace(/<script defer src="\/brand\/track\.js[^>]*><\/script>/, "")), /bangkok-chiang-mai.*does not load \/brand\/track\.js/],
      ["1 a page with no WhatsApp link", () => edit("faq/index.html", (t) => t.replace(/href="https:\/\/wa\.me\/[^"]*"/g, 'href="/about/"')), /faq\/index\.html: the page has no WhatsApp link/],
      ["1 a WhatsApp link to another number", () => edit("about/index.html", (t) => t.replace(/wa\.me\/\d+/, "wa.me/972500000000")), /about\/index\.html.*(not https:\/\/wa\.me|not the bot's)/],
      ["1 a WhatsApp link with no ready message", () => edit("about/index.html", (t) => t.replace(/(href="https:\/\/wa\.me\/\d+)\?text=[^"]*"/, '$1"')), /about\/index\.html.*no ready message/],
      ["1 a number written in a script", () => edit("index.html", (t) => t.replace(/"https:\/\/wa\.me\/\d+\?text="/, '"https://wa.me/972500000000?text="')), /index\.html.*(not the bot's|does not open the bot's WhatsApp)/],
      ["1 the number file names another number", () => edit("build-data/contact.json", (t) => t.replace(/"whatsapp": "\d+"/, '"whatsapp": "972500000000"')), /faq\/index\.html.*(not https:\/\/wa\.me\/972500000000|not the bot's)/],
      ["1 the number file is unreadable", () => edit("build-data/contact.json", (t) => t.replace("{", "")), /build-data\/contact\.json: the bot's WhatsApp number cannot be read/],
      ["1 track.js with a typo", () => edit("brand/track.js", (t) => t.replace("window.stOpenWa = function (url, where) {", "window.stOpenWa = function (url, where) {{")), /brand\/track\.js: the script does not parse/],
      ["1 track.js no longer catches WhatsApp taps", () => edit("brand/track.js", (t) => t.replace('a[href*="wa.me/"]', 'a[href*="wa.mee/"]')), /track\.js: a tap on a WhatsApp link no longer opens WhatsApp/],
      ["1 track.js opens the wrong thing", () => edit("brand/track.js", (t) => t.replace("window.stOpenWa(a.href,", "window.stOpenWa(a.hreff,")), /track\.js: a tap on a WhatsApp link no longer opens WhatsApp/],
      ["1 the phones' chat box is unhooked", () => edit("index.html", (t) => t.replace(/(<form class="c-box" id="cbox") onsubmit="return stAsk\(this\)"/, "$1")), /phones' chat page has no message box/],
      ["1 the chat box sends nothing typed", () => edit("index.html", (t) => t.replace('?text="+encodeURIComponent(t)', '?text="+encodeURIComponent("")')), /chat box opens WhatsApp with the wrong message/],
      ["1 an inline script with a typo", () => edit("index.html", (t) => t.replace("function stAsk(f){", "function stAsk(f){{")), /index\.html:\d+: a script on the page does not parse/],
      // 2. links, sitemap, robots, internal files
      ["2 a link to a page that does not exist", () => edit("about/index.html", (t) => afterBody(t, '<a href="/no-such-page/">x</a>')), /about\/index\.html:\d+: a link leads to no file: \/no-such-page\//],
      ["2 a picture that does not exist", () => edit("about/index.html", (t) => afterBody(t, '<img src="/brand/nope.png" alt="">')), /about\/index\.html.*leads to no file: \/brand\/nope\.png/],
      ["2 the privacy page deleted", () => remove("privacy/index.html"), /privacy\/index\.html: the file is missing/],
      ["2 the terms PDF deleted", () => remove("terms/somech-tours-terms.pdf"), /leads to no file: .*somech-tours-terms\.pdf/],
      ["2 a page stopped linking the terms", () => edit("faq/index.html", (t) => t.replace(/href="\/terms\/"/g, 'href="/about/"')), /faq\/index\.html: the page no longer links \/terms\//],
      ["2 the sitemap lists a page that does not exist", () => edit("sitemap.xml", (t) => t.replace("</urlset>", "  <url>\n    <loc>https://somechtours.com/ghost/</loc>\n  </url>\n</urlset>")), /sitemap\.xml: lists https:\/\/somechtours\.com\/ghost\//],
      ["2 the sitemap misses a page", () => edit("sitemap.xml", (t) => t.replace(/  <url>\s*<loc>https:\/\/somechtours\.com\/faq\/<\/loc>[\s\S]*?<\/url>\n/, "")), /sitemap\.xml: https:\/\/somechtours\.com\/faq\/ is a page of the site but is not listed/],
      ["2 robots.txt blocks listed pages", () => edit("robots.txt", (t) => t.replace("User-agent: *\nAllow: /", "User-agent: *\nAllow: /\nDisallow: /routes/")), /robots\.txt: blocks \/routes\//],
      ["2 a build tool would be served", () => edit("_config.yml", (t) => t.replace(/^\s+- "\*\.mjs"\n/m, "").replace(/^\s+- build-routes\.mjs\n/m, "")), /build-routes\.mjs: an internal file would be served/],
      ["2 the price data would be served", () => edit("_config.yml", (t) => t.replace(/^\s+- build-data\n/m, "")), /build-data\/route-prices\.json: an internal file would be served/],
      // 3. prices
      ["3 the title's price differs", () => edit(R, (t) => t.replace(/(<title>[^<]*)מ-₪[\d,]+/, `$1מ-₪${from + 5}`)), new RegExp(`bangkok-chiang-mai.*the title says ₪${from + 5}, the price file says ₪${from}`)],
      ["3 the description's price differs", () => edit(R, (t) => t.replace(/(<meta name="description" content="[^"]*?)מ-₪[\d,]+/, `$1מ-₪${from + 5}`)), new RegExp(`the description says ₪${from + 5}, the price file says ₪${from}`)],
      ["3 the body's price differs", () => edit(R, (t) => t.replace(/(<dd class="p">[^<]*?)מ-₪[\d,]+/, `$1מ-₪${from + 5}`)), new RegExp(`the body says ₪${from + 5}, the price file says ₪${from}`)],
      ["3 the title lost its price", () => edit(R, (t) => t.replace(/(<title>[^<]*?) מ-₪[\d,]+/, "$1")), /the title does not show "מ-₪/],
      ["3 the price file moved, the page did not", () => data((e) => { e.from += 10; e.modes[e.mode].from += 10; }), new RegExp(`bangkok-chiang-mai.*the title says ₪${from}, the price file says ₪${from + 10}`)],
      ["3 a price of zero", () => data((e) => { e.from = 0; }), /bangkok-chiang-mai: the price ₪0 is not above zero/],
      ["3 a negative price", () => data((e) => { e.from = -40; }), /bangkok-chiang-mai: the price ₪-40 is not above zero/],
      ["3 an absurdly high price", () => data((e) => { e.from = 52000; }), /bangkok-chiang-mai: the price ₪52000 is absurd/],
      ["3 an absurdly low price", () => data((e) => { e.from = 3; e.price = 3; }), /bangkok-chiang-mai: the price ₪3 is absurd/],
      ["3 a promise below the price found", () => data((e) => { e.price = e.from + 7; }), /would promise "from ₪\d+" but the cheapest ticket found cost/],
      ["3 a reading older than the limit", () => data((e) => { e.checked = plusDays(today, -(PRICE_MAX_AGE_DAYS + 1)); }), new RegExp(`1 of \\d+ route prices were read more than ${PRICE_MAX_AGE_DAYS} days ago \\(the oldest on [\\d.]+, ${PRICE_MAX_AGE_DAYS + 1} days ago\\): bangkok-chiang-mai\\.`)],
      ["3 every reading too old (the weekly job stopped)", () => () => {}, /(\d+) of \1 route prices were read more than 25 days ago/, { today: plusDays(today, PRICE_MAX_AGE_DAYS + 1) }],
      ["3 a route's price on another page differs", () => edit("thailand/travel-agent/index.html", (t) => t.replace(/(<a href="\/routes\/bangkok-chiang-mai\/">[^<]*?)₪[\d,]+/, `$1₪${from + 5}`)), new RegExp(`travel-agent.*the link to bangkok-chiang-mai says ₪${from + 5}`)],
      // 4. wording
      ["4 a long dash in the text", () => edit("faq/index.html", (t) => afterBody(t, "<p>טיסות \u2014 ורכבות</p>")), /faq\/index\.html:\d+: a long dash/],
      ["4 a long dash in a title", () => edit(R, (t) => t.replace("<title>", "<title>\u2013 ")), /bangkok-chiang-mai\/index\.html:\d+: a long dash/],
      ["4 the words ספרו לנו", () => edit("about/index.html", (t) => afterBody(t, "<p>ספרו לנו לאן</p>")), /about\/index\.html:\d+: the words "ספרו לנו"/],
      ["4 the ground supplier's name", () => edit("faq/index.html", (t) => afterBody(t, `<p>${sup}</p>`)), /faq\/index\.html:\d+: names the ground supplier/],
      ["4 a seller's name in a comment", () => edit("flights/index.html", (t) => afterBody(t, `<!-- from ${["Sky", "scanner"].join("")} -->`)), /flights\/index\.html:\d+: names a supplier or seller/],
      ["4 an AI company's name", () => edit("about/index.html", (t) => afterBody(t, `<p>הסוכן פועל על ${["Gem", "ini"].join("")}</p>`)), /about\/index\.html:\d+: names an AI company or model/],
      ["4 the shekel sign after the amount", () => edit("about/index.html", (t) => afterBody(t, "<p>כרטיס ב-130 ₪</p>")), /about\/index\.html:\d+: the shekel sign after the amount/],
      ["4 the old business address", () => edit("about/index.html", (t) => afterBody(t, "<p>סומך טורס, קדימה 17, ירושלים</p>")), /about\/index\.html:\d+: the old business address/],
      ["4 another street as the business address", () => edit("terms/index.html", (t) => t.replace("מרחוב סוקולוב 3, ירושלים", "מרחוב הרצל 5, ירושלים")), /terms\/index\.html:\d+: a street address in Jerusalem that is not/],
      ["4 the address without its comma", () => edit("terms/index.html", (t) => t.replace("סוקולוב 3, ירושלים", "סוקולוב 3 ירושלים")), /terms\/index\.html:\d+: our street written another way/],
      ["4 an apartment number in the address", () => edit("terms/index.html", (t) => t.replace("סוקולוב 3, ירושלים", "סוקולוב 3 דירה 23, ירושלים")), /terms\/index\.html:\d+: an apartment number/],
      ["4 an English address that is not ours", () => edit("index.html", (t) => t.replace('"addressLocality": "Jerusalem"', '"streetAddress": "3 Sokolov Street", "addressLocality": "Jerusalem"')), /^index\.html:\d+: our street written another way/],
      ["4 the terms page lost the address", () => edit("terms/index.html", (t) => t.replace("מרחוב סוקולוב 3, ירושלים, ישראל", "ישראל")), /terms\/index\.html: the dealer's details lost the business address/],
      // 5. page basics
      ["5 a page lost dir=rtl", () => edit(R, (t) => t.replace(' dir="rtl"', "")), /bangkok-chiang-mai\/index\.html: the page lost dir="rtl"/],
      ["5 a page lost lang=he", () => edit("index.html", (t) => t.replace(/(<html[^>]*) lang="he"/, '$1 lang="en"')), /^index\.html: the page lost lang="he"/],
      ["5 a page with no title", () => edit("faq/index.html", (t) => t.replace(/<title>[^<]*<\/title>/, "<title></title>")), /faq\/index\.html: the page has no title/],
      ["5 two pages with one title", () => { const t0 = /<title>[^<]*<\/title>/.exec(readFileSync(join(tmp, "faq/index.html"), "utf8"))[0]; return edit("about/index.html", (t) => t.replace(/<title>[^<]*<\/title>/, t0)); }, /the same title on 2 pages/],
      ["5 structured data that does not parse", () => edit(R, (t) => t.replace('<script type="application/ld+json">{', '<script type="application/ld+json">{,')), /bangkok-chiang-mai\/index\.html:\d+: the structured data \(JSON-LD\) does not parse/],
      // 6. route pages, deeper
      ["6 a stale stylesheet stamp", () => edit(R, (t) => t.replace(/route\.css\?v=[0-9a-f]+/, "route.css?v=0000000000")), /bangkok-chiang-mai\/index\.html: the stylesheet link is not stamped with the current hash/],
      ["6 another currency on a route page", () => edit(R, (t) => afterBody(t, "<p>בערך 30$</p>")), /bangkok-chiang-mai\/index\.html: something that looks like a price/],
      ["6 the price box lost its date", () => edit(R, (t) => t.replace(/נבדק ב-[\d.]+/, "נבדק")), /bangkok-chiang-mai\/index\.html: the price box does not say the day/],
      ["6 the WhatsApp message does not name the route", () => edit(R, (t) => t.replace(/(href="https:\/\/wa\.me\/\d+\?text=)[^"]+"/, `$1${encodeURIComponent("היי")}"`)), /bangkok-chiang-mai\/index\.html: the WhatsApp message does not name the route/],
      ["6 a Latin letter inside a Hebrew word", () => edit(R, (t) => afterBody(t, "<p>קרונג תep</p>")), /bangkok-chiang-mai\/index\.html:\d+: a Latin letter inside a Hebrew word/],
      ["6 a bookable flight without the approved line", () => edit(R, (t) => t.split("את הטיסה אפשר להזמין אצלנו בצ׳אט, במחיר סופי בשקלים").join("את הטיסה")), /bangkok-chiang-mai\/index\.html: a bookable flight without the approved line/],
      ["6 two route pages alike", () => edit("routes/bangkok-krabi/index.html", (t) => afterBody(t, (readFileSync(join(tmp, R), "utf8").match(/<p[^>]*>(.*?)<\/p>/gs) ?? []).join(""))), /bangkok-chiang-mai and bangkok-krabi are too alike|bangkok-krabi and bangkok-chiang-mai are too alike/],
      ["6 the route list misses a route", () => edit("routes/index.html", (t) => t.replace(/<li><a href="\/routes\/bangkok-chiang-mai\/">[\s\S]*?<\/a><\/li>/, "")), /routes\/index\.html: bangkok-chiang-mai is not listed/],
    ];
    console.log(`self-test: a copy of the site with ${base.length} problem(s) before any fault is planted${base.length ? " (they are ignored below; run the plain check to see them)" : ""}`);
    for (const [name, plant, expect, o] of cases) {
      let restore, got = [];
      try {
        restore = plant();
        got = (await run(o)).filter((p) => !base.includes(p));
      } catch (e) { got = [`(the case itself broke: ${e.message})`]; }
      finally { if (typeof restore === "function") restore(); }
      const ok = got.some((p) => expect.test(p));
      if (!ok) bad++;
      console.log(`  ${ok ? "caught" : "MISSED"}  ${name}${ok ? "" : `\n          wanted ${expect}\n          got ${got.length ? got.slice(0, 3).join("\n              ") : "no new problem"}`}`);
    }
    const after = await run();
    if (after.join("\n") !== base.join("\n")) { bad++; console.log("  MISSED  the copy was not restored between cases, so the cases above cannot be trusted"); }
    console.log(bad ? `\nSELF-TEST FAILED: ${bad} of ${cases.length} planted faults were not caught` : `\nSELF-TEST OK: all ${cases.length} planted faults were caught`);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  return bad ? 1 : 0;
}

// ------------------------------------------------------------------------------------------------------------- run
const isMain = (() => { try { return process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) {
  const args = process.argv.slice(2);
  const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
  const root = resolve(opt("--root") ?? dirname(fileURLToPath(import.meta.url)));
  const day = opt("--today");
  if (day !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day)))) { console.error("--today takes a day written as 2026-12-31"); process.exit(2); }
  if (args.includes("--hash")) { console.log(`"${hashName(opt("--hash") ?? "")}",`); process.exit(0); }
  if (args.includes("--self-test")) process.exit(await selfTest(root));
  const { problems, stats, today } = await checkSite(root, { today: day });
  for (const p of problems) console.log("FAIL " + p);
  if (problems.length) { console.log(`\nFAIL: ${problems.length} problem(s). Nothing was changed; fix them before pushing.`); process.exit(1); }
  const staleOn = stats.oldest ? heDay(plusDays(stats.oldest, PRICE_MAX_AGE_DAYS + 1)) : "";
  console.log(`OK: ${stats.pages} pages, ${stats.waLinks} WhatsApp links, ${stats.links} links and files on our own site, ${stats.sitemap ?? 0} sitemap addresses, ${stats.priced ?? 0} route prices` +
    (stats.oldest ? ` (oldest reading ${heDay(stats.oldest)}; on ${today} that is ${daysBetween(stats.oldest, today)} of ${PRICE_MAX_AGE_DAYS} days; this check fails from ${staleOn} unless the prices are read again)` : ""));
}
