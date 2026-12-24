import { test } from "node:test";
import assert from "node:assert/strict";
import { holdShortPull, HOLD_NIGHTS } from "../src/guard.ts";
import type { DcfcCache, Headline } from "../src/dcfctracker.ts";
import type { Registry } from "../src/mirror.ts";
import type { Snapshot } from "../src/history.ts";

// 1,000 stations: 1-400 in TX, 401-1000 in CA, all priced yesterday.
const all = Array.from({ length: 1000 }, (_, i) => i + 1);
const st = (id: number) => (id <= 400 ? "TX" : "CA");
const h = (id: number, p: number | null = 0.5): Headline => ({ network: "EVgo", text: null, price_per_kwh: p, per_minute: null, free: false, state: st(id) });
const snap: Snapshot = Object.fromEntries(all.map((id) => [`nrel:${id}`, [0.4, null, null]]));
const prev: Registry = { date: "2026-12-24", ids: all, removed: {} };
const cache: DcfcCache = { details: {} };
const run = (ids: number[], over: Partial<Parameters<typeof holdShortPull>[0]> = {}, price: number | null = 0.5) => {
  const headlines = new Map(ids.map((id) => [id, h(id, price)]));
  const r = holdShortPull({ headlines, cache, prev, failedStates: [], stateById: new Map(all.map((id) => [id, st(id)])), last: { date: "2026-12-24", snap }, today: "2026-12-25", source: "pages", ...over });
  return { ...r, headlines };
};

test("guard: a few missing stations are real removals and leave at once", () => {
  const r = run(all.slice(20));
  assert.equal(r.held.length, 0);
  assert.equal(r.headlines.has(1), false);
});

test("guard: a failed state page removes nothing in that state, other states still update", () => {
  const r = run(all.filter((id) => id > 400 && id !== 999), { failedStates: ["TX"] });
  assert.equal(r.held.length, 400);
  assert.equal(r.headlines.has(1), true);
  assert.equal(r.headlines.get(1)!.price_per_kwh, 0.4);
  assert.equal(r.headlines.get(1)!.as_of, "2026-12-24");
  assert.equal(r.headlines.has(999), false);
  assert.equal(r.registryHeld[1].nights, 0);
});

test("guard: a large group missing is kept, then accepted after enough nights", () => {
  let p = prev;
  for (let n = 1; n <= HOLD_NIGHTS; n++) {
    const r = run(all.slice(100), { prev: p, today: `2026-12-${24 + n}` });
    assert.equal(r.held.length, 100, `night ${n}`);
    // A second run on the same day doesn't count as another night.
    const again = run(all.slice(100), { prev: { ...p, held: r.registryHeld }, today: `2026-12-${24 + n}` });
    assert.equal(again.registryHeld[1].nights, n);
    p = { ...p, held: r.registryHeld };
  }
  assert.equal(run(all.slice(100), { prev: p, today: "2026-12-30" }).held.length, 0);
});

test("guard: an empty pull keeps every station and price", () => {
  const r = run([]);
  assert.equal(r.held.length, 1000);
  assert.equal(r.headlines.size, 1000);
  assert.equal(r.headlines.get(500)!.price_per_kwh, 0.4);
});

test("guard: stations without prices keep the last price, a few dropped prices are real", () => {
  const wiped = run(all, {}, null);
  assert.equal(wiped.pricesHeld, 1000);
  assert.equal(wiped.headlines.get(7)!.price_per_kwh, 0.4);
  const headlines = new Map(all.map((id) => [id, h(id, id <= 30 ? null : 0.5)]));
  const few = run([], { headlines });
  assert.equal(few.pricesHeld, 0);
  assert.equal(headlines.get(7)!.price_per_kwh, null);
});

test("guard: a state page that was always empty is no failure", () => {
  const r = run(all.slice(5), { failedStates: ["PR"] });
  assert.equal(r.held.length, 0);
  assert.deepEqual(r.reasons, []);
});
