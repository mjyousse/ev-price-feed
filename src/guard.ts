import type { DcfcCache, Headline } from "./dcfctracker.ts";
import type { Registry } from "./mirror.ts";
import type { Snapshot } from "./history.ts";

/** Nights in a row a large group may be missing before the feed accepts that it is really gone. */
export const HOLD_NIGHTS = 5;

export interface HoldInput {
  headlines: Map<number, Headline>;
  cache: DcfcCache;
  prev: Registry;
  /** State pages that could not be read this run, upper case */
  failedStates: string[];
  /** State of each NREL station by id; the cached station page fills in the rest */
  stateById: Map<number, string>;
  /** Latest earlier snapshot, for the price a held station had */
  last: { date: string; snap: Snapshot } | null;
  today: string;
  source: string;
}

export interface HoldResult {
  /** Stations missing from this pull that stay in the feed for now */
  held: number[];
  /** Counted per station for the next run */
  registryHeld: NonNullable<Registry["held"]>;
  /** Stations whose price was missing from a pull that lost most prices, kept at their last price */
  pricesHeld: number;
  reasons: string[];
}

/**
 * Tells a real removal from a pull that came back short, and puts what a short pull lost back into
 * `headlines` at its last known price. A few missing stations are real removals and leave at once. Stations are
 * kept when their state page failed, when 2% of the whole list is missing, or when a fifth of a state is.
 * A large group that stays missing for HOLD_NIGHTS nights in a row is accepted as gone.
 */
export function holdShortPull(i: HoldInput): HoldResult {
  const reasons: string[] = [];
  const prevHeld = i.prev.held ?? {};
  const failed = new Set(i.failedStates);
  const stateOf = (id: number) => i.stateById.get(id) || i.cache.details[id]?.place?.state || "";
  const lastPrice = (id: number) => i.last?.snap[`nrel:${id}`] ?? i.last?.snap[`dcfc:${id}`] ?? null;
  const priorHeadline = (id: number, h?: Headline): Headline => {
    const p = lastPrice(id);
    const usable = p && p.length === 3 ? p : null; // a fourth value marks a price from the network's own site
    return {
      network: h?.network ?? i.cache.details[id]?.network ?? null, state: h?.state ?? (stateOf(id) || undefined), text: null,
      price_per_kwh: usable?.[0] ?? null, per_minute: usable?.[1] ?? null, free: usable?.[0] === 0, as_of: i.last?.date,
    };
  };

  const absent = i.prev.ids.filter((id) => !i.headlines.has(id));
  const read = i.headlines.size;
  // The API and the pages list slightly different sets, so a switch between them is not a short pull.
  const sameSource = (i.prev.source ?? "pages") === i.source;
  const perState = new Map<string, { total: number; absent: number }>();
  const gone = new Set(absent);
  for (const id of i.prev.ids) {
    const s = perState.get(stateOf(id)) ?? { total: 0, absent: 0 };
    s.total++;
    if (gone.has(id)) s.absent++;
    perState.set(stateOf(id), s);
  }
  // A state page with no stations is only a failure where there were stations before.
  for (const st of [...failed]) if (!perState.get(st)?.total) failed.delete(st);
  const pageFailed = (id: number) => read === 0 || failed.has(stateOf(id)) || (failed.size > 0 && !stateOf(id));
  const bulk = sameSource && absent.filter((id) => !pageFailed(id)).length > Math.max(50, i.prev.ids.length * 0.02);
  const shortState = (st: string) => { const s = perState.get(st)!; return sameSource && s.absent > Math.max(25, s.total * 0.2); };

  const held: number[] = [];
  const registryHeld: NonNullable<Registry["held"]> = {};
  for (const id of absent) {
    const unread = pageFailed(id);
    if (!unread && !bulk && !shortState(stateOf(id))) continue;
    const p = prevHeld[id];
    // Two runs on one day count as one night. A page that failed says nothing about the station, so it doesn't count.
    const nights = (p?.nights ?? 0) + (unread || p?.on === i.today ? 0 : 1);
    if (!unread && nights > HOLD_NIGHTS) continue;
    registryHeld[id] = { nights, on: i.today };
    held.push(id);
  }

  const lastPriced = i.last ? Object.values(i.last.snap).filter((v) => v.length === 3).length : 0;
  const noPrice = (h: Headline) => h.price_per_kwh === null && h.per_minute === null && !h.free;
  const nowPriced = [...i.headlines.values()].filter((h) => !noPrice(h)).length;
  // Compared with the stations this pull did return, so missing stations are not counted twice.
  let pricesHeld = 0;
  if (read > 0 && lastPriced > 0) {
    const expected = [...i.headlines.keys()].filter((id) => lastPrice(id)?.length === 3).length;
    if (expected >= 50 && nowPriced < expected * 0.8) {
      for (const [id, h] of i.headlines) if (noPrice(h) && lastPrice(id)?.length === 3) { i.headlines.set(id, priorHeadline(id, h)); pricesHeld++; }
      reasons.push(`only ${nowPriced} prices came back where ${expected} were expected, so ${pricesHeld} keep their last price`);
    }
  }

  for (const id of held) i.headlines.set(id, priorHeadline(id));
  if (failed.size) reasons.push(`state pages not read: ${[...failed].join(", ")}`);
  if (held.length) reasons.push(`${absent.length} stations missing at once, ${held.length} kept for now`);
  return { held, registryHeld, pricesHeld, reasons };
}
