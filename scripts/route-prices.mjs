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
//     [--accept slug,slug] let these routes' big moves through (after a person looked, see BIG MOVES below)
//     [--held-file path]   where big moves wait for a second reading (the weekly job keeps it outside the repository)
//     [--summary path]     write what happened as JSON (the weekly job reads it)
//
// WHEN AN ENTRY IS REPLACED (so the figure on a page changes only when it matters): the new reading replaces the stored
// one when
//   - the stored "from" is no longer true (the cheapest price now is above it), at once, whatever the size;
//   - the price moved by more than 10% either way and the rounded figure changed;
//   - a route gained or lost a price, or a kind of transport gained or lost one.
// Otherwise the stored figures stay and are still true, and the entry's "checked" date and "window" become today's
// (2.12.2026: the date used to stay at the day the figure was set, so a route with a steady price looked unread and
// went stale after 25 days however often it was read). "checked" is the day the price was last VERIFIED: a reading
// that day found a ticket at or under the "from". A route whose search failed keeps its stored entry and its old date.
//
// BIG MOVES (2.12.2026). A reading that would move a page's figure by more than 40% either way, or put any figure
// outside ₪10 to ₪2,000, is more often a wrong reading than a real change. It is NOT written: the route keeps its
// stored entry and date, the line says HELD, and the reading waits in the held file. When a later reading, at least 5
// days after, lands within 15% of the waiting one, the move is real and is written ("seen twice"). --accept writes it
// at once. A held route's date stays old, so the site check fails 25 days after its last good reading: look before then.
//
// A route counts as FAILED (not read) when a search or checkout call itself failed three times: a missing answer is
// not "nothing on sale".
//
// The last lines printed: "calls ..; failed N (..)", "held N (..)", "changed N; confirmed M; lost L". The weekly job
// (scripts/weekly-refresh.sh) rebuilds and pushes when a route was changed or confirmed and none failed.
//
// Calls: per route one search per sampled date plus one checkout price per kind of transport found (about 1.5), so a
// full run of 117 routes is about 117 x 3 + 175 = 530 calls, one at a time, PACE_MS apart: 15 to 40 minutes.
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
// A page's figure may not move by more than this share in one reading, and no figure may leave these bounds (the same
// bounds check-site.mjs holds the price file to).
const BIG_MOVE = 0.4, FROM_MIN = 10, FROM_MAX = 2000;
const SEEN_TWICE_DAYS = 5, SEEN_TWICE_WITHIN = 0.15;
const OUT = "build-data/route-prices.json";
const PLACES = JSON.parse(readFileSync("scripts/route-places.json", "utf8"));
delete PLACES._;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isoDay = (d) => d.toISOString().slice(0, 10);
const plusDays = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return isoDay(d); };

// ---------------------------------------------------------------------------------------------------------- the source
let calls = 0, retried = 0, callsFailed = 0;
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
      if (attempt === 2) { callsFailed++; return { status: "error", reason_code: "call_failed", message: String(e.message ?? e) }; }
      retried++;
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

// The checkout total of one candidate: { net } when it has one, {} when the source answered that it has none (gone, not
// priced), { unread } when the call itself failed three times. The last is not an answer: see readRoute.
async function checkoutNet(tripRef) {
  const p = await call("get_price", { trip_ref: tripRef, seats: 1, currency: "THB", lang: "en" });
  if (p.reason_code === "call_failed") return { unread: p.message };
  if (p.status !== "ok" || !(p.total?.amount > 0) || String(p.total.currency).toUpperCase() !== "THB") return {};
  const ins = (p.breakdown ?? []).filter((b) => /insurance/i.test(b.key ?? "")).reduce((s, b) => s + (b.amount?.amount ?? 0), 0);
  const net = p.total.amount - ins;
  return net > 0 ? { net } : {};
}

async function readRoute(slug, rate) {
  const [from, to, fromCC, toCC] = PLACES[slug];
  const dates = DATES.map(plusDays);
  const best = {}; // kind -> up to 3 cheapest candidates across the dates
  let searched = 0;
  const notes = [], unread = [];
  for (const date of dates) {
    const s = await call("search_trips", { from, to, from_country: fromCC, to_country: toCC, date, seats: 1, currency: "THB", lang: "en", sort: "cheapest", limit: 100 });
    // "no_trips" is an answer (the places resolved and nothing is on sale that day), not a failed search.
    if (s.reason_code === "no_trips") { searched++; notes.push(`${date}: nothing on sale`); continue; }
    // A CALL THAT FAILED IS NOT AN ANSWER (2.12.2026). A date we could not search, or a candidate whose checkout we
    // could not read, may have held the cheapest ticket: a reading without it could show a price that is too high, or
    // drop a kind of transport that is still on sale. So the route counts as not read (it keeps its entry and date,
    // and the weekly job tries it again and pushes nothing if it fails twice).
    if (s.reason_code === "call_failed") { unread.push(`${date}: the search call failed (${String(s.message ?? "").slice(0, 60)})`); continue; }
    if (s.status !== "ok") { notes.push(`${date}: ${s.reason_code ?? s.status} ${String(s.message ?? "").slice(0, 80)}`); continue; }
    searched++;
    if (searched === 1) notes.push(`${s.resolved_from?.name ?? "?"} -> ${s.resolved_to?.name ?? "?"}`);
    for (const r of (s.departures ?? []).filter(sellable)) {
      const k = kindOf(r.modes);
      (best[k] ??= []).push({ ref: r.trip_ref, thb: r.price_per_adult.amount, date });
    }
  }
  if (unread.length || !searched) return { failed: true, notes: [...unread, ...notes] };
  const modes = {};
  for (const [k, list] of Object.entries(best)) {
    list.sort((a, b) => a.thb - b.thb);
    for (const c of list.slice(0, 3)) {
      const { net, unread: why } = await checkoutNet(c.ref);
      if (why) return { failed: true, notes: [`${k} ${c.date}: the checkout call failed (${String(why).slice(0, 60)})`, ...notes] };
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

// A reading that must not be written as it is: why, or "". Only the page's own figure counts for the size of a move
// (the kinds' own figures are not shown), every figure counts for the bounds.
export function bigMove(old, neu) {
  if (neu.none) return "";
  const figures = [neu.from, ...Object.values(neu.modes ?? {}).map((m) => m.from)];
  const out = figures.find((n) => !(Number.isInteger(n) && n >= FROM_MIN && n <= FROM_MAX));
  if (out !== undefined) return `a figure of ₪${out} is outside ₪${FROM_MIN} to ₪${FROM_MAX}`;
  if (!old || old.none || !(old.from > 0)) return "";
  const share = (neu.from - old.from) / old.from;
  return Math.abs(share) > BIG_MOVE ? `from ₪${old.from} to ₪${neu.from} (${share > 0 ? "+" : ""}${Math.round(share * 100)}%)` : "";
}

const only = opt("--only")?.split(",");
const accept = new Set(opt("--accept")?.split(",") ?? []);
const HELD_FILE = opt("--held-file");
const waiting = HELD_FILE && existsSync(HELD_FILE) ? JSON.parse(readFileSync(HELD_FILE, "utf8")) : {};
const slugs = Object.keys(PLACES).filter((s) => !only || only.includes(s));
const store = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : { routes: {} };
const { rate, at } = await liveRate();
console.log(`rate THB->ILS ${rate} (${at}); dates +${DATES.join(",+")}; ${slugs.length} routes`);
const today = isoDay(new Date());
const daysSince = (day) => Math.round((Date.parse(today) - Date.parse(day)) / 86_400_000);
const changed = [], confirmed = [], failed = [], held = [], lost = [];
for (const slug of slugs) {
  const r = await readRoute(slug, rate);
  if (r.failed) { failed.push(slug); console.log(`  ${slug}: FAILED ${r.notes.join("; ")}`); continue; }
  const old = store.routes[slug];
  const why = flag("--force") ? "forced" : needsUpdate(old, r.entry);
  const shown = r.entry.none ? "no fare" : `₪${r.entry.price} -> from ₪${r.entry.from} (${Object.entries(r.entry.modes).map(([k, m]) => `${k} ₪${m.price}`).join(", ")})`;
  const big = why ? bigMove(old, r.entry) : "";
  if (big && !accept.has(slug)) {
    const w = waiting[slug];
    const twice = w && w.from > 0 && r.entry.from > 0 && daysSince(w.checked) >= SEEN_TWICE_DAYS && Math.abs(r.entry.from - w.from) / w.from <= SEEN_TWICE_WITHIN
      && r.entry.from >= FROM_MIN && r.entry.from <= FROM_MAX && !/outside/.test(big);
    if (!twice) {
      // The first sight of this move (or a different one): the reading waits, the stored entry and its date stay.
      if (!w || !(w.from > 0) || Math.abs(r.entry.from - w.from) / w.from > SEEN_TWICE_WITHIN) waiting[slug] = { from: r.entry.from, price: r.entry.price, checked: today };
      held.push({ slug, was: old?.from ?? null, now: r.entry.from, why: big });
      console.log(`  ${slug}: ${shown}  [HELD: ${big}; the page keeps ₪${old?.from ?? "?"} of ${old?.checked ?? "?"}]  ${r.notes.join("; ")}`);
      continue;
    }
    console.log(`  ${slug}: the move ${big} was seen on ${w.checked} too: written`);
  }
  delete waiting[slug];
  console.log(`  ${slug}: ${shown}${why ? `  [${why}${big ? `; big move let through: ${big}` : ""}]` : "  [confirmed]"}  ${r.notes.join("; ")}`);
  if (why) {
    if (old && !old.none && r.entry.none) lost.push(slug);
    changed.push({ slug, was: old ? (old.none ? null : old.from) : undefined, now: r.entry.none ? null : r.entry.from, why });
    store.routes[slug] = r.entry;
  } else {
    // Read and still true: the figures stay as they are, the date says today.
    confirmed.push(slug);
    store.routes[slug] = { ...old, checked: r.entry.checked, window: r.entry.window };
  }
}
store._ = "Route page starting prices, written by scripts/route-prices.mjs; build-routes.mjs reads them. from = the shekel figure the page shows (rounded up); price = the cheapest customer price found, one adult, on the day the figure was set; checked = the day a reading last found a ticket at or under from; window = the first and last date that reading sampled.";
store.updatedAt = new Date().toISOString();
store.routes = Object.fromEntries(Object.entries(store.routes).sort(([a], [b]) => a.localeCompare(b)));
const dry = flag("--dry");
if (!dry && (changed.length || confirmed.length)) { mkdirSync("build-data", { recursive: true }); writeFileSync(OUT, JSON.stringify(store, null, 1) + "\n"); }
if (!dry && HELD_FILE) writeFileSync(HELD_FILE, JSON.stringify(waiting, null, 1) + "\n");
if (opt("--summary")) writeFileSync(opt("--summary"), JSON.stringify({ at: new Date().toISOString(), dry, routes: slugs.length, calls, retried, callsFailed, failed, held, changed, confirmed: confirmed.length, lost }, null, 1) + "\n");
console.log(`calls ${calls} (${retried} tried again, ${callsFailed} gave up); failed ${failed.length}${failed.length ? ` (${failed.join(", ")})` : ""}`);
console.log(`held ${held.length}${held.length ? ` (${held.map((h) => h.slug).join(", ")})` : ""}`);
console.log(`changed ${dry ? 0 : changed.length}; confirmed ${dry ? 0 : confirmed.length}; lost ${lost.length}${dry ? `  (dry run: ${changed.length} would change, ${confirmed.length} would be confirmed)` : ""}`);
