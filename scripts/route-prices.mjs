// ROUTE PAGE PRICES: the "מ-₪X" in a route page's title must be TRUE (Aviv, 2.12.2026: "do all the search console
// suggestions"; Main: the starting price stays true, refreshed from real searches).
//
// What "from ₪X" promises: on the day we checked, at least one ticket on this route, for one adult, sold by us at our
// normal customer price, cost ₪X or less. So X is the cheapest real customer price we found over a few sampled dates in
// the next month, ROUNDED UP to a round number. Rounding up keeps the promise (the ticket we found is at or under it)
// and leaves room for small moves, so the page does not churn every week.
//
// How a price is made, exactly as the bot makes it:
//   1. The fare source's search, cheapest first, one adult, on a few dates (DATES below, days from today).
//   2. Only what the bot sells: bus, van, train, ferry, and a joined trip only when it is one ticket (no transfer the
//      traveller makes alone). No flights, no private cars. Not bookable, approximate or seatless rows are skipped.
//      India at night (22:00 to 04:59 local) only from an operator rated 4 or more with at least 10 reviews, and the
//      operators named in ROUTE_PRICE_NEVER_OPERATORS never (RULES.md section 5).
//   3. The cheapest candidate of each kind (bus, van, train, ferry) is priced at the source's own checkout total for one
//      adult, insurance taken out (the bot declines it). If the checkout says it is gone, the next candidate is tried.
//   4. Our customer price: the cost in shekels at the live rate (open.er-api.com, RULES.md section 2), plus the ground
//      markup, each step rounded the way the bot rounds it, never under the order minimum.
// The source's address, the markup and the order minimum are NOT in this file (the repository is public): they come from
// the environment and the script refuses to run without them.
//
//   ROUTE_PRICE_MCP=<url> ROUTE_PRICE_MARKUP=<fraction> ROUTE_PRICE_MIN_ILS=<shekels> node scripts/route-prices.mjs
//     [--only slug,slug]   just these routes
//     [--dates 4,12,25]    days from today to sample (default 4,12,25: three different weekdays across the month)
//     [--force]            write every new reading, not only the ones that moved
//     [--dry]              print, write nothing
//
// WHEN AN ENTRY IS REPLACED (so the pages change only when it matters): the new reading replaces the stored one when
//   - the stored "from" is no longer true (the cheapest price now is above it), at once, whatever the size;
//   - the price moved by more than 10% either way and the rounded figure changed;
//   - a route gained or lost a price, or a kind of transport gained or lost one.
// Otherwise the stored entry stays, with its own check date, and is still true. A route whose search failed keeps its
// stored entry. The last line printed is "changed N": the weekly job rebuilds and pushes only when N > 0.
//
// Calls: per route one search per sampled date plus one checkout price per kind of transport found (about 1.5), so a
// full run of 117 routes is about 117 x 3 + 175 = 530 calls, one at a time, PACE_MS apart: about 15 minutes.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };

const MCP = process.env.ROUTE_PRICE_MCP;
const MARKUP = Number(process.env.ROUTE_PRICE_MARKUP);
const MIN_ILS = Number(process.env.ROUTE_PRICE_MIN_ILS);
if (!MCP || !/^https:\/\//.test(MCP) || !(MARKUP > 0 && MARKUP < 1) || !(MIN_ILS >= 0)) {
  console.error("set ROUTE_PRICE_MCP (https url), ROUTE_PRICE_MARKUP (a fraction, e.g. 0.x) and ROUTE_PRICE_MIN_ILS (shekels)");
  process.exit(2);
}
const DATES = (opt("--dates") ?? "4,12,25").split(",").map(Number).filter((n) => n > 0);
const PACE_MS = Number(process.env.ROUTE_PRICE_PACE_MS ?? 1200);
const OUT = "build-data/route-prices.json";
const PLACES = JSON.parse(readFileSync("scripts/route-places.json", "utf8"));
delete PLACES._;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isoDay = (d) => d.toISOString().slice(0, 10);
const plusDays = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return isoDay(d); };

// ---------------------------------------------------------------------------------------------------------- the source
let calls = 0;
let rpcId = 0;
async function call(tool, a) {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (calls) await sleep(PACE_MS * (attempt + 1));
    calls++;
    try {
      const res = await fetch(MCP, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name: tool, arguments: a } }),
        signal: AbortSignal.timeout(45_000),
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`http ${res.status}`);
      // Streamable HTTP: either plain JSON or one SSE "data:" line.
      const body = text.trim().startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data: ")) ?? "").slice(6);
      const env = JSON.parse(body);
      if (env.error) throw new Error(env.error.message ?? "rpc error");
      return env.result?.structuredContent ?? {};
    } catch (e) {
      if (attempt === 2) return { status: "error", reason_code: "call_failed", message: String(e.message ?? e) };
    }
  }
}

// ------------------------------------------------------------------------------------------------- what the bot sells
const SOLD = new Set(["bus", "van", "train", "ferry"]);
const kindOf = (modes) => modes.includes("ferry") ? "ferry" : modes.includes("train") ? "train" : modes.every((m) => m === "van") ? "van" : "bus";
// Operators the bot never offers, as a case-insensitive pattern from the environment (kept out of this public file).
const NEVER_OPERATOR = process.env.ROUTE_PRICE_NEVER_OPERATORS ? new RegExp(process.env.ROUTE_PRICE_NEVER_OPERATORS, "i") : /^$/;
function sellable(r) {
  const modes = r.modes ?? [];
  if (!modes.length || !modes.every((m) => SOLD.has(m))) return false;
  if (r.is_bookable === false || r.approximate_price) return false;
  if (!(r.price_per_adult?.amount > 0) || String(r.price_per_adult.currency).toUpperCase() !== "THB") return false;
  if (r.enough_seats === false || (typeof r.available_seats === "number" && r.available_seats < 1)) return false;
  if (r.is_combination && (r.transfers ?? 0) > 0) return false;
  const ops = [r.operator, ...(r.operators ?? []).map((o) => o.name)].filter(Boolean).join(" ");
  if (NEVER_OPERATOR.test(ops)) return false;
  // India at night: only a well-rated bus or van (trains untouched).
  const india = r.from?.country_code === "IN";
  const hour = Number((r.departure_time ?? r.departure?.slice(11, 16) ?? "12:00").slice(0, 2));
  if (india && !modes.includes("train") && (hour >= 22 || hour < 5) && !((r.rating ?? 0) >= 4 && (r.rating_count ?? 0) >= 10)) return false;
  return true;
}

// ----------------------------------------------------------------------------------------------------- the price math
async function liveRate() {
  const res = await fetch("https://open.er-api.com/v6/latest/THB", { signal: AbortSignal.timeout(20_000) });
  const j = await res.json();
  const r = Number(j?.rates?.ILS);
  if (!(r > 0.03 && r < 0.3)) throw new Error(`implausible THB->ILS rate ${r}`);
  return { rate: r, at: j.time_last_update_utc };
}
// The bot's own arithmetic (money/pricing.ts priceBreakdown, one adult): cost rounded to the shekel, the markup rounded
// UP to the shekel, never under the order minimum.
function customerIls(netThb, rate) {
  const ticket = Math.round(netThb * rate);
  const fee = Math.ceil(Number((ticket * MARKUP).toFixed(6)));
  return Math.max(MIN_ILS, ticket + fee);
}
// Up to a round number, with at least 3% of room above the price found so a small rise or a move in the rate does not
// make the page untrue before the next weekly reading: under ₪50 to 5, under ₪200 to 10, under ₪1,000 to 50, above to 100.
export function roundUp(n) {
  const x = n * 1.03;
  const step = x < 50 ? 5 : x < 200 ? 10 : x < 1000 ? 50 : 100;
  return Math.ceil(x / step) * step;
}

async function checkoutNet(tripRef) {
  const p = await call("get_price", { trip_ref: tripRef, seats: 1, currency: "THB", lang: "en" });
  if (p.status !== "ok" || !(p.total?.amount > 0) || String(p.total.currency).toUpperCase() !== "THB") return undefined;
  const ins = (p.breakdown ?? []).filter((b) => /insurance/i.test(b.key ?? "")).reduce((s, b) => s + (b.amount?.amount ?? 0), 0);
  const net = p.total.amount - ins;
  return net > 0 ? net : undefined;
}

async function readRoute(slug, rate) {
  const [from, to, fromCC, toCC] = PLACES[slug];
  const dates = DATES.map(plusDays);
  const best = {}; // kind -> up to 3 cheapest candidates across the dates
  let searched = 0;
  const notes = [];
  for (const date of dates) {
    const s = await call("search_trips", { from, to, from_country: fromCC, to_country: toCC, date, seats: 1, currency: "THB", lang: "en", sort: "cheapest", limit: 100 });
    // "no_trips" is an answer (the places resolved and nothing is on sale that day), not a failed search.
    if (s.reason_code === "no_trips") { searched++; notes.push(`${date}: nothing on sale`); continue; }
    if (s.status !== "ok") { notes.push(`${date}: ${s.reason_code ?? s.status} ${String(s.message ?? "").slice(0, 80)}`); continue; }
    searched++;
    if (searched === 1) notes.push(`${s.resolved_from?.name ?? "?"} -> ${s.resolved_to?.name ?? "?"}`);
    for (const r of (s.departures ?? []).filter(sellable)) {
      const k = kindOf(r.modes);
      (best[k] ??= []).push({ ref: r.trip_ref, thb: r.price_per_adult.amount, date });
    }
  }
  if (!searched) return { failed: true, notes };
  const modes = {};
  for (const [k, list] of Object.entries(best)) {
    list.sort((a, b) => a.thb - b.thb);
    for (const c of list.slice(0, 3)) {
      const net = await checkoutNet(c.ref);
      if (net === undefined) continue;
      const price = customerIls(net, rate);
      modes[k] = { price, from: roundUp(price), date: c.date };
      break;
    }
  }
  const kinds = Object.keys(modes);
  const checked = isoDay(new Date());
  const window = [dates[0], dates[dates.length - 1]];
  if (!kinds.length) return { entry: { none: true, checked, window }, notes };
  const cheapest = kinds.reduce((a, b) => (modes[a].price <= modes[b].price ? a : b));
  return { entry: { from: modes[cheapest].from, price: modes[cheapest].price, mode: cheapest, modes, checked, window }, notes };
}

// ------------------------------------------------------------------------------------------------------- keep or swap
function needsUpdate(old, neu) {
  if (!old) return "new";
  if (!!old.none !== !!neu.none) return neu.none ? "lost its price" : "gained a price";
  if (neu.none) return "";
  const moved = (o, n) => n.price > o.from ? "above the stored from" : (Math.abs(n.price - o.price) / o.price > 0.1 && roundUp(n.price) !== o.from ? "moved over 10%" : "");
  const top = moved(old, neu);
  if (top) return top;
  const ok = Object.keys(old.modes ?? {}), nk = Object.keys(neu.modes ?? {});
  if (ok.length !== nk.length || ok.some((k) => !neu.modes[k])) return "kinds changed";
  for (const k of nk) { const m = moved(old.modes[k], neu.modes[k]); if (m) return `${k} ${m}`; }
  return "";
}

const only = opt("--only")?.split(",");
const slugs = Object.keys(PLACES).filter((s) => !only || only.includes(s));
const store = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : { routes: {} };
const { rate, at } = await liveRate();
console.log(`rate THB->ILS ${rate} (${at}); dates +${DATES.join(",+")}; ${slugs.length} routes`);
const changed = [];
const failed = [];
for (const slug of slugs) {
  const r = await readRoute(slug, rate);
  if (r.failed) { failed.push(slug); console.log(`  ${slug}: FAILED ${r.notes.join("; ")}`); continue; }
  const why = flag("--force") ? "forced" : needsUpdate(store.routes[slug], r.entry);
  const shown = r.entry.none ? "no fare" : `₪${r.entry.price} -> from ₪${r.entry.from} (${Object.entries(r.entry.modes).map(([k, m]) => `${k} ₪${m.price}`).join(", ")})`;
  console.log(`  ${slug}: ${shown}${why ? `  [${why}]` : "  [kept]"}  ${r.notes.join("; ")}`);
  if (why) { store.routes[slug] = r.entry; changed.push(slug); }
}
store._ = "Route page starting prices, written by scripts/route-prices.mjs; build-routes.mjs reads them. from = the shekel figure the page shows (rounded up); price = the cheapest customer price found, one adult; checked = the day of the reading; window = the first and last date sampled.";
store.updatedAt = new Date().toISOString();
store.routes = Object.fromEntries(Object.entries(store.routes).sort(([a], [b]) => a.localeCompare(b)));
if (!flag("--dry") && changed.length) { mkdirSync("build-data", { recursive: true }); writeFileSync(OUT, JSON.stringify(store, null, 1) + "\n"); }
console.log(`calls ${calls}; failed ${failed.length}${failed.length ? ` (${failed.join(", ")})` : ""}`);
console.log(`changed ${flag("--dry") ? 0 : changed.length}`);
