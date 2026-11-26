import { DCFC_BASE, loadCache, type DcfcCache, type DcfcDetail, type Headline } from "./dcfctracker.ts";

/**
 * DCFC Tracker's Pro API (https://dcfctracker.com/developers), used when DCFC_API_KEY is set.
 * One pass over GET /api/v1/stations (about 15 requests at 1,000 a page) replaces the 52 state pages,
 * so the station list can refresh every few hours. Station pages are still read once a day for full
 * tariffs (time of day, session and idle fees), which the list rows do not carry.
 * The key lives only in the environment (a GitHub Actions secret), never in the repo or the feed.
 */
export const DCFC_API = `${DCFC_BASE}/api/v1`;
const USER_AGENT = "ev-price-feed/0.2 (+https://github.com/mjyousse/ev-price-feed)";

export interface ApiStation {
  id: string;
  name: string | null;
  network: string | null;
  networkName: string | null;
  street: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  lat: number | null;
  lng: number | null;
  connectorTypes: string[] | null;
  dcFastCount: number | null;
  maxPowerKw: number | null;
  status: string | null;
  openDate: string | null;
  firstSeenAt: string | null;
  pricePerKwh: number | null;
  priceNote: string | null;
  priceSource: string | null;
  priceUpdatedAt: string | null;
  memberPricePerKwh: number | null;
  url: string | null;
}

interface Page { data: ApiStation[]; pagination: { page: number; limit: number; total: number; hasMore: boolean } }

/** The numeric station id DCFC Tracker uses in its page URLs (the NREL AFDC id). */
export function numericId(s: Pick<ApiStation, "id" | "url">): number | null {
  if (/^\d+$/.test(String(s.id))) return Number(s.id);
  const m = s.url?.match(/\/stations\/(\d+)/);
  return m ? Number(m[1]) : null;
}

const day = (iso: string | null | undefined) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : null);
/** firstSeenAt before tracking began (2026-03-01) says nothing about when a site opened. */
const firstSeen = (iso: string | null | undefined) => { const d = day(iso); return d && d >= "2026-03-01" ? d : null; };
const tariff = (kwh: number | null) => ({ per_kwh: kwh, per_minute: null, session_fee: null, idle_fee: null, time_of_day: [], notes: [] as string[] });

/**
 * Folds API rows into the same headline map and detail cache the page scraper builds.
 * A station's cached page tariff is kept; only its place and coordinates are filled when missing.
 * Stations seen for the first time get a detail marked from_api, so the daily page pass reads them first.
 */
export function applyApiRows(rows: ApiStation[], cache: DcfcCache, today: string): Map<number, Headline> {
  const headlines = new Map<number, Headline>();
  for (const r of rows) {
    const id = numericId(r);
    if (id === null) continue;
    const price = r.pricePerKwh ?? null;
    headlines.set(id, {
      network: r.networkName ?? r.network ?? null,
      price_per_kwh: price,
      per_minute: null,
      free: price === 0,
      text: r.priceNote ?? null,
      state: r.state ?? undefined,
    });
    if (r.lat == null || r.lng == null) continue;
    const place = {
      name: r.name ?? "", address: r.street ?? "", city: r.city ?? "", state: r.state ?? "", zip: r.zip ?? "",
      // A site DCFC Tracker found before it has an opening date counts as new from the day it was first seen.
      open_date: day(r.openDate) ?? firstSeen(r.firstSeenAt),
      stalls: r.dcFastCount ?? 0, max_kw: r.maxPowerKw ?? null, connectors: r.connectorTypes ?? [],
    };
    const d = cache.details[id];
    if (d && !d.from_api) {
      d.place ??= place;
      if (!d.place.open_date) d.place.open_date = place.open_date;
      d.lat ??= r.lat; d.lon ??= r.lng;
      continue;
    }
    const detail: DcfcDetail = {
      id, fetched_on: "", network: r.networkName ?? r.network ?? null,
      source: r.priceSource ?? null, source_date: day(r.priceUpdatedAt),
      lat: r.lat, lon: r.lng,
      guest: tariff(price), member: r.memberPricePerKwh != null ? tariff(r.memberPricePerKwh) : null,
      member_label: r.memberPricePerKwh != null ? "Member" : null,
      place, from_api: true,
    };
    cache.details[id] = detail;
  }
  return headlines;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getPage(key: string, page: number): Promise<Page> {
  const url = `${DCFC_API}/stations?limit=1000&page=${page}&sortBy=firstSeenAt&sortDir=asc`;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${key}`, Accept: "application/json", "User-Agent": USER_AGENT } });
    if (res.ok) return (await res.json()) as Page;
    if (res.status === 401 || res.status === 403) throw new Error(`DCFC Tracker API refused the key (HTTP ${res.status})`);
    if (attempt === 4 || (res.status < 500 && res.status !== 429)) throw new Error(`DCFC Tracker API HTTP ${res.status} on page ${page}`);
    await sleep((Number(res.headers.get("retry-after")) || 5 * attempt) * 1000);
  }
  throw new Error("unreachable");
}

/** Every station row, page by page. Throws if the API fails, so the caller can fall back to the pages. */
export async function fetchApiStations(key: string, maxPages = 40): Promise<ApiStation[]> {
  const rows: ApiStation[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const p = await getPage(key, page);
    rows.push(...p.data);
    if (!p.pagination?.hasMore) break;
    await sleep(500);
  }
  return rows;
}

export async function collectFromApi(key: string, cachePath: string, today: string): Promise<{ headlines: Map<number, Headline>; cache: DcfcCache; requests: number }> {
  const rows = await fetchApiStations(key);
  const cache = await loadCache(cachePath);
  return { headlines: applyApiRows(rows, cache, today), cache, requests: Math.ceil(rows.length / 1000) || 1 };
}
