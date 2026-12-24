import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyDcfc, collectDcfc, get, parseStationPage, pickDetailIds, sessionFeeFromNotes, type DcfcCache, type Headline } from "../src/dcfctracker.ts";
import { buildMirror, keepFailedStates, type Registry } from "../src/mirror.ts";
import type { Snapshot } from "../src/history.ts";
import { toStation, type NrelStation } from "../src/transform.ts";

const fx = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8");
const teslaPage = () => parseStationPage(fx("dcfc-station-tesla.html"), 201925, "2026-12-01");
const base: NrelStation = {
  id: 1, station_name: "N1", street_address: "1 Main", city: "Austin", state: "TX", zip: "78701", latitude: 30, longitude: -97,
  ev_network: "eVgo Network", ev_dc_fast_num: 4, ev_connector_types: ["J1772COMBO"], ev_pricing: null, access_days_time: "24 hours daily",
  facility_type: null, open_date: null, date_last_confirmed: null, ev_charging_units: [],
};
const free: Headline = { network: "Non-Networked", text: "Free", price_per_kwh: 0, per_minute: null, free: true, state: "MD" };
const paid = (state: string, kwh = 0.4): Headline => ({ network: "EVgo", text: `$${kwh}/kWh`, price_per_kwh: kwh, per_minute: null, free: false, state });

// Which station pages are read each day

test("a free site whose page has no price is not read again every day", () => {
  const d = teslaPage();
  const noPrice = { ...d, guest: { ...d.guest, per_kwh: null }, fetched_on: "2026-12-23" };
  const h = new Map<number, Headline>([[1, free], [2, paid("TX")]]);
  // Cached before headline_kwh existed, and after: either way the page never read goes first.
  assert.deepEqual(pickDetailIds(h, { details: { 1: noPrice } }, 1), [2]);
  assert.deepEqual(pickDetailIds(h, { details: { 1: { ...noPrice, headline_kwh: 0 } } }, 1), [2]);
});

test("a page that disagrees with the headline is read once, then again only when the headline moves", () => {
  const d = teslaPage();
  const paidPage = { ...d, guest: { ...d.guest, per_kwh: 0.45 }, fetched_on: "2026-12-23" };
  const h = new Map<number, Headline>([[1, free], [2, paid("TX")]]);
  assert.deepEqual(pickDetailIds(h, { details: { 1: paidPage } }, 1), [1]);
  assert.deepEqual(pickDetailIds(h, { details: { 1: { ...paidPage, headline_kwh: 0 } } }, 1), [2]);
  h.set(1, paid("MD", 0.5));
  assert.deepEqual(pickDetailIds(h, { details: { 1: { ...paidPage, headline_kwh: 0 } } }, 1), [1]);
});

test("pages never read are spread across states", () => {
  const h = new Map<number, Headline>([1, 2, 3, 4].map((i) => [i, paid("AL")]));
  h.set(10, paid("TX")).set(11, paid("TX")).set(20, paid("WY"));
  assert.deepEqual(pickDetailIds(h, { details: {} }, 5), [1, 10, 20, 2, 11]);
  assert.equal(pickDetailIds(h, { details: {} }, 50).length, 7);
});

// Session fees

test("session fees stated only in a note are read", () => {
  assert.equal(sessionFeeFromNotes(["+ $0.49 session fee, $0.50 idle fee"]), 0.49);
  assert.equal(sessionFeeFromNotes(["TOU pricing (peak shown), + $1.95 session fee, $1.00/min idle fee"]), 1.95);
  assert.equal(sessionFeeFromNotes(["+ $1 connection fee"]), 1);
  assert.equal(sessionFeeFromNotes(["$20.00/hr idle fee after 15 min", "+ $4/month", "Tesla rate"]), null);
  assert.equal(sessionFeeFromNotes(["+ $0.00 session fee"]), null);
});

test("a note's session fee reaches the station, from a page and from an older cached page", () => {
  // The real ChargePoint page with a real Blink note in place of its own, and its session fee row renamed.
  const html = fx("dcfc-station-chargepoint.html").replace(/Session fee/gi, "Other").replace("$20.00/hr idle fee after 15 min", "+ $0.49 session fee, $0.67 idle fee");
  const d = parseStationPage(html, 1, "2026-12-24");
  assert.equal(d.guest.per_kwh, 0.54);
  assert.equal(d.guest.session_fee, 0.49);
  assert.equal(d.guest.idle_fee, null, "the note gives no unit, so it isn't guessed");
  const s = toStation(base, "x");
  const older = { ...d, guest: { ...d.guest, session_fee: null } };
  applyDcfc([s], new Map([[1, paid("TX", 0.54)]]), { details: { 1: older } }, "2026-12-24");
  assert.equal(s.session_fee, 0.49);
});

// Failed state pages

test("dropped connections are retried, a missing page is not", async () => {
  let calls = 0;
  const dropped = () => new TypeError("fetch failed", { cause: new Error("ECONNRESET") });
  const flaky = (async () => { if (++calls < 3) throw dropped(); return new Response("ok"); }) as typeof fetch;
  assert.equal(await get("https://x.test/", { fetchFn: flaky, retryMs: 1 }), "ok");
  assert.equal(calls, 3);
  calls = 0;
  const down = (async () => { calls++; throw dropped(); }) as typeof fetch;
  await assert.rejects(get("https://x.test/", { fetchFn: down, retryMs: 1 }), /ECONNRESET/);
  assert.equal(calls, 3);
  calls = 0;
  const gone = (async () => { calls++; return new Response("", { status: 404 }); }) as typeof fetch;
  await assert.rejects(get("https://x.test/", { fetchFn: gone, retryMs: 1 }), /HTTP 404/);
  assert.equal(calls, 1);
});

test("a state page that fails or comes back empty is reported as failed", async (t) => {
  t.mock.method(globalThis, "fetch", async (u: string) => {
    if (u.endsWith("/states/tx")) return new Response(fx("dcfc-state.html"));
    if (u.endsWith("/states/ok")) return new Response("<html></html>");
    return new Response("", { status: 404 });
  });
  const cachePath = join(mkdtempSync(join(tmpdir(), "feed-")), "details.json");
  const r = await collectDcfc({ cachePath, today: "2026-12-24", detailLimit: 0, delayMs: 0, states: ["tx", "ok", "la"] });
  assert.deepEqual([...r.failedStates].sort(), ["LA", "OK"]);
  assert.equal(r.headlines.get(201925)?.state, "TX");
});

test("one failed state page keeps that state's stations and prices, even under the 80% guard", () => {
  const nrel = [...Array(100)].map((_, i) => toStation({ ...base, id: i + 1, state: i < 19 ? "TX" : "CA", latitude: 25 + i * 0.01 }, "t"));
  // A Texas site NREL doesn't list, whose page didn't name a network.
  const cache: DcfcCache = { details: { 201925: { ...teslaPage(), network: "Not reported yet" } } };
  const prev: Registry = { date: "2026-12-23", ids: [...nrel.map((s) => s.nrel_id), 201925], networks: { 201925: "Tesla" }, removed: {} };
  const snap: Snapshot = { "nrel:1": [0.44, null, null], "nrel:2": [0, null, null], "nrel:3": [null, 0.3, null], "dcfc:201925": [0.52, null, null] };
  const heads = new Map<number, Headline>(nrel.filter((s) => s.state === "CA").map((s) => [s.nrel_id, paid("CA")]));

  assert.deepEqual(keepFailedStates(heads, new Set(["TX"]), prev, nrel, cache, { date: "2026-12-23", snap }), { TX: 20 });
  const m = buildMirror(nrel, heads, cache, prev, "2026-12-24", "t");
  assert.equal(m.guard_tripped, false);
  assert.deepEqual(m.removed, []);
  assert.equal(m.stations.length, 101);
  const by = new Map(m.stations.map((s) => [s.nrel_id, s]));
  assert.equal(by.get(201925)!.network, "Tesla");
  assert.equal(m.registry.networks?.[201925], "Tesla", "still known if the page fails again tomorrow");

  applyDcfc(m.stations, heads, cache, "2026-12-24");
  assert.equal(by.get(1)!.price_per_kwh, 0.44);
  assert.equal(by.get(1)!.verified_on, "2026-12-23", "the day the price was really read");
  assert.equal(by.get(2)!.free, true);
  assert.equal(by.get(3)!.per_minute, 0.3);
  assert.equal(by.get(4)!.price_source, "none");
  assert.equal(by.get(201925)!.member_price, 0.38);
});

test("a state page that comes back under half its size counts as failed, ordinary closures don't", () => {
  const nrel = [...Array(20)].map((_, i) => toStation({ ...base, id: i + 1, latitude: 25 + i * 0.01 }, "t"));
  const prev: Registry = { date: "d", ids: nrel.map((s) => s.nrel_id), removed: {} };
  const heads = (n: number) => new Map<number, Headline>(nrel.slice(0, n).map((s) => [s.nrel_id, paid("TX")]));
  assert.deepEqual(keepFailedStates(heads(9), new Set(), prev, nrel, { details: {} }, null), { TX: 11 });
  assert.deepEqual(keepFailedStates(heads(18), new Set(), prev, nrel, { details: {} }, null), {});
});

test("a failed page for a state with no stations keeps nothing", () => {
  const prev: Registry = { date: "d", ids: [1], removed: {} };
  assert.deepEqual(keepFailedStates(new Map([[1, paid("TX")]]), new Set(["PR"]), prev, [toStation(base, "t")], { details: {} }, null), {});
});
