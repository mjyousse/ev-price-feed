import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyDcfc, collectDcfc, parseStationPage, pickDetailIds, sessionFeeFromNotes, type Headline } from "../src/dcfctracker.ts";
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

// Failed state pages. What happens to their stations is in guard.test.ts.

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
