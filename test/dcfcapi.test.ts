import { test } from "node:test";
import assert from "node:assert/strict";
import { applyApiRows, numericId, type ApiStation } from "../src/dcfcapi.ts";
import { pickDetailIds, type DcfcCache } from "../src/dcfctracker.ts";
import { buildMirror } from "../src/mirror.ts";

const row = (o: Partial<ApiStation>): ApiStation => ({
  id: "900001", name: "New Site", network: "IONNA", networkName: "IONNA", street: "1 Main St", city: "Manor", state: "TX", zip: "78653",
  lat: 30.34, lng: -97.55, connectorTypes: ["NACS", "CCS"], dcFastCount: 6, maxPowerKw: 400, status: "available",
  openDate: null, firstSeenAt: "2026-11-25T14:00:00Z", pricePerKwh: 0.39, priceNote: null, priceSource: "IONNA",
  priceUpdatedAt: "2026-11-24T10:00:00Z", memberPricePerKwh: null, url: "https://dcfctracker.com/stations/900001", ...o,
});

test("numeric id from the id or the page url", () => {
  assert.equal(numericId({ id: "12345", url: null }), 12345);
  assert.equal(numericId({ id: "abc", url: "https://dcfctracker.com/stations/777" }), 777);
  assert.equal(numericId({ id: "abc", url: null }), null);
});

test("API rows become headlines and places; a new site counts from the day it was first seen", () => {
  const cache: DcfcCache = { details: {} };
  const heads = applyApiRows([row({})], cache, "2026-11-26");
  assert.equal(heads.get(900001)?.price_per_kwh, 0.39);
  const d = cache.details[900001];
  assert.equal(d.from_api, true);
  assert.equal(d.place?.open_date, "2026-11-25");
  assert.equal(d.place?.stalls, 6);
  const m = buildMirror([], heads, cache, { date: null, ids: [], removed: {} }, "2026-11-26", "t");
  assert.equal(m.beyond_nrel, 1);
  assert.equal(m.stations[0].station_ref, "dcfc:900001");
  assert.equal(m.stations[0].open_date, "2026-11-25");
});

test("first seen before tracking began is not an opening date", () => {
  const cache: DcfcCache = { details: {} };
  applyApiRows([row({ firstSeenAt: "2026-02-01T00:00:00Z" })], cache, "2026-11-26");
  assert.equal(cache.details[900001].place?.open_date, null);
});

test("a cached station page tariff is kept, and API-only details are read first in the daily pass", () => {
  const tou = [{ start: "21:00", end: "08:00", price_per_kwh: 0.25 }];
  const cache: DcfcCache = { details: { 5: { id: 5, fetched_on: "2026-11-01", network: "EVgo", source: "EVgo", source_date: "2026-11-01", lat: 30, lon: -97,
    guest: { per_kwh: 0.5, per_minute: null, session_fee: 1, idle_fee: 0.4, time_of_day: tou, notes: [] }, member: null, member_label: null } } };
  const heads = applyApiRows([row({ id: "5", url: null, lat: 30, lng: -97, pricePerKwh: 0.5 }), row({})], cache, "2026-11-26");
  assert.equal(cache.details[5].guest.session_fee, 1);
  assert.deepEqual(cache.details[5].guest.time_of_day, tou);
  assert.equal(cache.details[5].from_api, undefined);
  assert.equal(cache.details[5].place?.city, "Manor");
  assert.deepEqual(pickDetailIds(heads, cache, 1), [900001]);
});
