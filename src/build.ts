import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { stampDates, toStation, type NrelStation } from "./transform.ts";
import { snapshot, diffSnapshots, priceChangedAt, type Snapshot } from "./history.ts";
import { centralIso } from "./time.ts";
import { buildMirror, type Registry } from "./mirror.ts";
import { PUBLISHED_TARIFFS } from "./tariffs.ts";
import { applyDcfc, collectDcfc, saveCache, DCFC_BASE } from "./dcfctracker.ts";
import { collectFromApi } from "./dcfcapi.ts";
import { holdShortPull } from "./guard.ts";
import { applyIonnaPrices, fetchIonnaSites, IONNA_LOCATOR_URL } from "./ionna.ts";
import type { Station } from "./types.ts";

const NREL_URL = "https://developer.nlr.gov/api/alt-fuel-stations/v1.json";
const OUT = process.env.OUT_DIR ?? "public";
const HISTORY = process.env.HISTORY_DIR ?? "data/history";
const HISTORY_DAYS = 120;
export const SCHEMA_VERSION = 1;

async function fetchNrel(apiKey: string): Promise<NrelStation[]> {
  const params = new URLSearchParams({
    api_key: apiKey, fuel_type: "ELEC", ev_charging_level: "dc_fast", status: "E", access: "public", country: "US", limit: "all",
  });
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(`${NREL_URL}?${params}`, { headers: { "User-Agent": "ev-price-feed (github.com/mjyousse/ev-price-feed)" } });
    if (res.ok) return ((await res.json()) as { fuel_stations: NrelStation[] }).fuel_stations;
    if (attempt === 3 || res.status < 500) throw new Error(`NREL request failed: HTTP ${res.status}`);
    await new Promise((r) => setTimeout(r, 30_000 * attempt));
  }
  return [];
}

function summarize(stations: Station[]) {
  const byNetwork: Record<string, { stations: number; priced: number; nrel: number; published: number; network_site: number; dcfctracker: number; tesla_only: number }> = {};
  for (const s of stations) {
    const n = (byNetwork[s.network] ??= { stations: 0, priced: 0, nrel: 0, published: 0, network_site: 0, dcfctracker: 0, tesla_only: 0 });
    n.stations++;
    if (s.price_source !== "none") n.priced++;
    if (s.price_source === "nrel") n.nrel++;
    if (s.price_source === "published") n.published++;
    if (s.price_source === "network_site") n.network_site++;
    if (s.price_source === "dcfctracker") n.dcfctracker++;
    if (s.open_to_non_tesla === false) n.tesla_only++;
  }
  return byNetwork;
}

async function loadHistory(): Promise<{ date: string; snap: Snapshot }[]> {
  if (!existsSync(HISTORY)) return [];
  const files = (await readdir(HISTORY)).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().slice(-HISTORY_DAYS);
  return Promise.all(files.map(async (f) => ({ date: f.slice(0, 10), snap: JSON.parse(await readFile(join(HISTORY, f), "utf8")) })));
}

async function main() {
  const key = process.env.NREL_API_KEY?.trim() || "DEMO_KEY"; // a pasted secret can end in a line break
  if (key === "DEMO_KEY") console.warn("NREL_API_KEY not set; using DEMO_KEY (heavily rate limited).");
  const fetchedAt = new Date().toISOString();
  const today = centralIso(new Date(fetchedAt)).slice(0, 10);
  const raw = await fetchNrel(key);
  const nrel = raw.filter((s) => Number.isFinite(s.latitude) && Number.isFinite(s.longitude)).map((s) => toStation(s, fetchedAt));
  let stations = nrel;
  let stationPages: { asked: number; read: number; oldest: string | null; never_read: number; stopped: string | null; refused: boolean } | null = null;
  let mirror: { dcfc_total: number; added: number; removed: number; beyond_nrel: number; missing_place: number; guard_tripped: boolean; held: number; prices_held: number } | null = null;
  const before = summarize(nrel);
  if (process.env.DCFC_DISABLE !== "1") {
    const cachePath = process.env.DCFC_CACHE ?? "data/dcfc/details.json";
    const registryPath = process.env.DCFC_REGISTRY ?? "data/dcfc/stations.json";
    const prev: Registry = existsSync(registryPath) ? JSON.parse(await readFile(registryPath, "utf8")) : { date: null, ids: [], removed: {} };
    const nrelBefore = prev.nrel_count ?? prev.ids.length;
    if (raw.length < nrelBefore * 0.9) throw new Error(`NREL returned ${raw.length} stations, last run had ${nrelBefore}. Treating it as a short pull; the feed stays as it was.`);
    const last = (await loadHistory()).filter((d) => d.date <= today).at(-1) ?? null;
    // With an API key the station list refreshes on every run (every few hours) and station pages are
    // read only on the first run of the Chicago day. Without one, everything comes from the pages once a day.
    const apiKey = process.env.DCFC_API_KEY?.trim();
    // The workflow passes DCFC_FULL (1 on the daily run). Run by hand without it, the first build of the day is the full one.
    const dailyPass = process.env.DCFC_FULL ? process.env.DCFC_FULL === "1" : !existsSync(join(HISTORY, `${today}.json`));
    let fromApi: Awaited<ReturnType<typeof collectFromApi>> | undefined;
    if (apiKey) {
      try {
        fromApi = await collectFromApi(apiKey, cachePath, today);
        console.log(`DCFC Tracker API: ${fromApi.headlines.size} sites in ${fromApi.requests} requests${dailyPass ? "; daily station page pass" : ""}`);
      } catch (e) {
        // Outside the daily pass, fail the run rather than read every page again; the last feed stays up.
        if (!dailyPass) throw new Error(`${(e as Error).message}; skipping this run, the feed stays as it was.`);
        console.warn(`${(e as Error).message}; falling back to DCFC Tracker's pages for the daily run.`);
      }
    }
    const dcfc = await collectDcfc({
      cachePath, today, fromApi,
      detailLimit: fromApi && !dailyPass ? 0 : Number(process.env.DCFC_DETAIL_LIMIT ?? 750),
      maxDetail: Number(process.env.DCFC_MAX_DETAIL ?? 3000),
      delayMs: Number(process.env.DCFC_DELAY_MS ?? 2000),
      states: process.env.DCFC_STATES ? process.env.DCFC_STATES.split(",") : undefined,
      knownIds: new Set(nrel.map((s) => s.nrel_id)),
    });
    const hold = holdShortPull({ headlines: dcfc.headlines, cache: dcfc.cache, prev, failedStates: dcfc.failedStates, stateById: new Map(nrel.map((s) => [s.nrel_id, s.state])), last, today, source: fromApi ? "api" : "pages" });
    for (const r of hold.reasons) console.warn(`${process.env.GITHUB_ACTIONS ? "::warning::" : ""}DCFC Tracker pull came back short: ${r}`);
    const m = buildMirror(nrel, dcfc.headlines, dcfc.cache, prev, today, fetchedAt, 0.8, fromApi ? "api" : "pages");
    if (m.guard_tripped) console.warn(`DCFC Tracker returned ${dcfc.headlines.size} sites vs ${prev.ids.length} last run; keeping the previous set, nothing removed.`);
    else for (const id of Object.keys(dcfc.cache.details)) if (!dcfc.headlines.has(Number(id))) delete dcfc.cache.details[id];
    stations = m.stations;
    const ionnaSites = await fetchIonnaSites();
    const ionnaMatched = applyIonnaPrices(stations, ionnaSites, today);
    console.log(`IONNA locator: ${ionnaSites.length} sites, ${ionnaMatched} stations matched`);
    const r = applyDcfc(stations, dcfc.headlines, dcfc.cache, today);
    await saveCache(cachePath, dcfc.cache);
    // The gate reads this to run the full (station page) pass once a day.
    if (dailyPass) await writeFile(join(dirname(cachePath), "last-full.txt"), `${today}\n`);
    await mkdir(dirname(registryPath), { recursive: true });
    await writeFile(registryPath, JSON.stringify({ ...m.registry, held: hold.registryHeld, nrel_count: raw.length }));
    await mkdir(HISTORY, { recursive: true });
    await writeFile(join(HISTORY, "removed.json"), JSON.stringify(m.registry.removed));
    mirror = { dcfc_total: dcfc.headlines.size - hold.held.length, added: m.added.length, removed: m.removed.length, beyond_nrel: m.beyond_nrel, missing_place: m.missing_place, guard_tripped: m.guard_tripped || hold.held.length > 0 || hold.pricesHeld > 0, held: hold.held.length, prices_held: hold.pricesHeld };
    // How far the rotation through the station pages (member prices, fees) is, counted over stations with a price.
    const readOn = [...dcfc.headlines].filter(([, h]) => h.price_per_kwh !== null || h.per_minute !== null || h.free).map(([id]) => dcfc.cache.details[id]?.fetched_on || "");
    stationPages = { asked: dcfc.detailsAsked, read: dcfc.detailsRead, oldest: readOn.filter(Boolean).sort()[0] ?? null, never_read: readOn.filter((d) => !d).length, stopped: dcfc.stopped, refused: dcfc.refused };
    console.log(`Station pages: ${stationPages.read} of ${stationPages.asked} read, ${stationPages.never_read} priced stations never read, oldest read ${stationPages.oldest}`);
    console.log(`DCFC Tracker: ${dcfc.pages} pages, ${dcfc.headlines.size} sites, ${stations.length} in feed (${m.beyond_nrel} beyond NREL, ${m.missing_place} awaiting a station page), ${hold.held.length} held, +${m.added.length} / -${m.removed.length}, ${r.matched} priced`);
  } else {
    const ionnaSites = await fetchIonnaSites();
    applyIonnaPrices(stations, ionnaSites, today);
  }
  stampDates(stations, fetchedAt);
  if (process.env.COVERAGE_OUT) await writeFile(process.env.COVERAGE_OUT, JSON.stringify({ before, after: summarize(stations), mirror }, null, 2));
  stations.sort((a, b) => a.state.localeCompare(b.state) || a.nrel_id - b.nrel_id);

  await mkdir(join(OUT, "states"), { recursive: true });
  await mkdir(join(OUT, "history"), { recursive: true });
  await mkdir(HISTORY, { recursive: true });

  const snap = snapshot(stations);
  await writeFile(join(HISTORY, `${today}.json`), JSON.stringify(snap));
  const days = await loadHistory();
  const changes = diffSnapshots(days);
  const since = priceChangedAt(days);
  for (const s of stations) s.price_changed_at = s.price_source === "none" ? null : since.get(s.station_ref) ?? today;

  const meta = {
    schema_version: SCHEMA_VERSION,
    generated_at: fetchedAt,
    generated_at_local: centralIso(new Date(fetchedAt)),
    timezone: "America/Chicago",
    mirror,
    station_pages: stationPages,
    station_count: stations.length,
    priced_count: stations.filter((s) => s.price_source !== "none").length,
    networks: summarize(stations),
    sources: {
      stations: "Station list mirrors dcfctracker.com; NREL Alternative Fuels Data Center (developer.nlr.gov) adds connectors, hours and Tesla access",
      network_sites: [IONNA_LOCATOR_URL],
      dcfctracker: `${DCFC_BASE} (collected with the site owner's permission)`,
      published_tariffs: [...new Set(PUBLISHED_TARIFFS.map((t) => t.source_url))],
    },
  };

  await writeFile(join(OUT, "prices.json"), JSON.stringify({ ...meta, stations }));
  const states = [...new Set(stations.map((s) => s.state))];
  for (const st of states) {
    await writeFile(join(OUT, "states", `${st}.json`), JSON.stringify({ schema_version: SCHEMA_VERSION, generated_at: fetchedAt, state: st, stations: stations.filter((s) => s.state === st) }));
  }
  await writeFile(join(OUT, "meta.json"), JSON.stringify({ ...meta, states: states.sort() }, null, 2));

  for (const d of days) await writeFile(join(OUT, "history", `${d.date}.json`), JSON.stringify(d.snap));
  if (existsSync(join(HISTORY, "removed.json"))) await writeFile(join(OUT, "history", "removed.json"), await readFile(join(HISTORY, "removed.json"), "utf8"));
  await writeFile(join(OUT, "history", "index.json"), JSON.stringify({ dates: days.map((d) => d.date), changes }));
  await writeFile(join(OUT, "index.html"), `<!doctype html><meta charset="utf-8"><title>EV Price Feed</title><h1>EV Price Feed</h1><p>Generated ${fetchedAt}. ${meta.station_count} stations, ${meta.priced_count} with prices.</p><ul><li><a href="prices.json">prices.json</a></li><li><a href="meta.json">meta.json</a></li><li><a href="history/index.json">history/index.json</a></li></ul>`);

  console.log(JSON.stringify({ stations: meta.station_count, priced: meta.priced_count, history_days: days.length, changes: changes.length }));
  for (const [n, v] of Object.entries(meta.networks).sort((a, b) => b[1].stations - a[1].stations).slice(0, 25)) console.log(n.padEnd(28), JSON.stringify(v));
}

main().catch((e) => { console.error(e); process.exit(1); });
