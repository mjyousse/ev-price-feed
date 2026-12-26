import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectDcfc, pickDetailIds, MAX_FAILS, STATES, type DcfcCache, type Headline } from "../src/dcfctracker.ts";

const tesla = readFileSync(new URL("./fixtures/dcfc-station-tesla.html", import.meta.url), "utf8");
const h = (p: number | null = 0.4): Headline => ({ network: "Tesla", price_per_kwh: p, per_minute: null, free: false, text: null, state: "TX" });
const read = (id: number, on: string, seen = 0.4) => ({ id, fetched_on: on, headline_kwh: seen, guest: { per_kwh: seen, per_minute: null }, place: {}, lat: 1, lon: 1 }) as unknown as DcfcCache["details"][string];

test("station pages: new stations and moved prices, then never read, then the oldest read first", () => {
  const heads = new Map([1, 2, 3, 4, 5, 6, 7].map((id) => [id, h()]));
  const cache: DcfcCache = { details: { 1: read(1, "2026-12-24"), 2: read(2, "2026-10-12"), 3: read(3, "2026-12-01"), 4: read(4, "2026-12-25", 0.3), 6: read(6, "2026-11-26") } };
  const known = new Set([1, 2, 3, 4, 5, 6]); // 7 is new and unknown to NREL
  assert.deepEqual(pickDetailIds(heads, cache, 100, known), [7, 4, 5, 2, 6, 3, 1]);
  assert.deepEqual(pickDetailIds(heads, cache, 3, known), [7, 4, 5, 2], "the limit drops the newest reads");
});

const real = globalThis.fetch;
let asked = 0, answer: (url: string, n: number) => Response;
beforeEach(() => { asked = 0; globalThis.fetch = (async (u: string) => answer(String(u), ++asked)) as typeof fetch; });
afterEach(() => { globalThis.fetch = real; });
const list = Array.from({ length: 40 }, (_, i) => `<a href="/stations/${100 + i}"><span>4 stalls</span><span>$0.40/kWh</span></a>`).join("");
const cacheFile = () => { const f = join(mkdtempSync(join(tmpdir(), "sp-")), "d.json"); writeFileSync(f, JSON.stringify({ details: { 139: read(139, "2026-12-20") } })); return f; };
const collect = () => collectDcfc({ cachePath: cacheFile(), today: "2026-12-26", detailLimit: 750, delayMs: 0, states: ["tx"] });

for (const code of [403, 429]) test(`station pages: HTTP ${code} ends the night's requests at once and keeps the data`, async () => {
  answer = (u, n) => (u.includes("/states/") ? new Response(list) : n > 6 ? new Response("", { status: code }) : new Response(tesla));
  const r = await collect();
  assert.equal(asked, 7); assert.equal(r.detailsRead, 5); assert.match(r.stopped!, new RegExp(String(code))); assert.equal(r.refused, true);
  assert.equal(r.cache.details[139].fetched_on, "2026-12-20");
  assert.equal(r.headlines.size, 40);
});

test("station pages: a page that isn't a station page changes nothing, and many in a row end it", async () => {
  answer = (u) => new Response(u.includes("/states/") ? list : "<html>Checking your browser</html>");
  const r = await collect();
  assert.equal(asked, 1 + MAX_FAILS); assert.equal(r.detailsRead, 0); assert.ok(r.stopped); assert.equal(r.refused, false);
  assert.deepEqual(Object.keys(r.cache.details), ["139"]);
});

test("station pages: a refusal on the list stops there and the other states count as not read", async () => {
  answer = (_u, n) => (n === 3 ? new Response("", { status: 403 }) : new Response(list));
  const r = await collectDcfc({ cachePath: cacheFile(), today: "2026-12-26", detailLimit: 750, delayMs: 0 });
  assert.equal(asked, 3); assert.equal(r.failedStates.length, STATES.length - 2);
});
