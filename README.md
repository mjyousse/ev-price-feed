# EV Price Feed

[![On GitHub's Eye View](https://img.shields.io/badge/on-GitHub's_Eye_View-39d0ff)](https://johnnythetank.github.io/githubs-eye-view/#layers=us-dc-fast-charger-prices)

A daily, open feed of US DC fast charging stations with pricing, built for
[DCFC Tracker for iOS](https://github.com/mjyousse/dcfc-ios),
[EV Planner](https://github.com/mjyousse/ev-planner-ios) and
[EV Planner Web](https://github.com/mjyousse/ev-planner-web).

Made by **Mohammad Youssef**.

## Feed

Base URL: `https://mjyousse.github.io/ev-price-feed/`

| File | Contents |
| --- | --- |
| `meta.json` | Generation time, counts per network, list of state shards, sources |
| `states/{ST}.json` | Stations for one state (recommended for apps, ~0.1-1 MB each) |
| `prices.json` | Every station in one file (~12 MB) |
| `history/index.json` | Available snapshot dates and every price change seen (last 120 days) |
| `history/{YYYY-MM-DD}.json` | Daily snapshot: `station_ref -> [price_per_kwh, per_minute, off_peak_price]` |

The feed refreshes once a night, starting at 12:15 AM Central. It is built outside GitHub: the build checks out this repo, pushes the files to the `feed` branch and then `data/published.json` to `main`. That starts **Publish feed**, which puts the files live. Nothing here reads DCFC Tracker or NREL from GitHub's machines.

This repo is public, so never add a self-hosted runner to it: anyone's pull request could then run code on that computer.

### Station record

```jsonc
{
  "network": "IONNA",               // display name
  "network_raw": "IONNA",           // NREL network code
  "station_ref": "nrel:312345",     // stable id; nrel_id is the AFDC station id
  "nrel_id": 312345,
  "name": "...", "address": "...", "city": "...", "state": "TX", "zip": "...",
  "lat": 32.74, "lon": -96.82,
  "dc_ports": 8,
  "connectors": ["CCS", "NACS"],
  "max_kw": 400,                    // highest DC connector power reported, null if unknown
  "open_to_non_tesla": true,        // false = Tesla-only site, null = unknown
  "hours": "24 hours daily",
  "facility_type": "CONVENIENCE_STORE",
  "open_date": "2026-03-01",
  "last_confirmed": "2026-09-30",

  "price_per_kwh": 0.39,            // guest / non-member $ per kWh (peak if time-of-use)
  "member_price": null,             // $ per kWh with a membership, when published
  "off_peak_price": null,           // off-peak $ per kWh when hours are not published
  "per_minute": null,               // $ per minute charging (per-minute networks)
  "session_fee": null,              // flat $ per session
  "idle_fee": null,                 // $ per minute idle
  "time_of_day": [                  // local-time windows, may wrap midnight
    { "start": "21:00", "end": "08:00", "price_per_kwh": 0.23, "label": "Power Hours (off-peak)" }
  ],
  "free": false,
  "currency": "USD",
  "price_source": "published",      // "nrel" | "published" | "network_site" | "dcfctracker" | "none"
  "price_note": "...",
  "pricing_text": null,             // original NREL pricing text
  "source_url": "https://...",
  "verified_on": "2026-10-12",
  "fetched_at": "2026-10-12T09:17:00.000Z"
}
```

Prices are what the network or station operator has published and may not include
tax, session or idle fees unless listed. The charger screen or network app is always
the final word.

## Station list and timing

The station list mirrors [DCFC Tracker](https://dcfctracker.com) (collected with the site owner's permission). With the `DCFC_API_KEY` secret set, the list comes from DCFC Tracker's Pro API every 3 hours and station pages are read once a day for full tariffs; without it, state and station pages are read once a day. Stations DCFC Tracker lists that NREL does not are added from DCFC Tracker's station pages; stations it stops listing leave the feed and are kept in `history/removed.json` with the date. If a state page can't be read, or a large group goes missing at once (2% of all stations, or a fifth of a state), those stations stay at their last price, for up to five nights in a row when the pages did load. NREL still supplies connectors, hours and Tesla access.

Each station carries `checked_at` (when this feed last refreshed it), `price_updated` (the source's own price date, null when that isn't known), `verified_on` (the source's date, or the day the price was read when there is none) and `price_changed_at` (when this feed first saw the current price). `meta.json` has `generated_at` (UTC), `generated_at_local` (Central) and a `mirror` block with the DCFC total and the stations added and removed that run.

## Sources

| Source | How it is used |
| --- | --- |
| [NREL Alternative Fuels Data Center](https://developer.nlr.gov/docs/transportation/alt-fuel-stations-v1/) | All public DC fast stations, ports, connectors, power, hours, access notes and station-level pricing text. Official open data API. |
| [DCFC Tracker](https://dcfctracker.com) | Per-station prices (guest and member rates, per-minute, session and idle fees, time of day, source date). Collected with the site owner's permission, once per daily run: state pages for current prices plus a capped, rotating set of station pages for full tariffs (cached in `data/dcfc/`: prices that moved since their page was read come first, then pages never read, then the oldest, spread across states). Matched by NREL id, else location within 150 m and network. Highest priority, except where a network's own posted price is as new or newer. Tesla stays at the non-member rate. |
| [IONNA station locator](https://www.ionna.com/rechargeries/find-a-rechargery/) | Per-station price posted on the public locator, fetched once per run (honours robots.txt crawl-delay) and matched to NREL stations within 150 m. Overrides NREL text for IONNA. |
| [IONNA pricing](https://www.ionna.com/blog/public-ev-charging-prices/) | Published network-wide maximum of $0.39/kWh, fallback for IONNA stations not matched on the locator. |
| [Mercedes-Benz HPC Power Hours](https://mercedesbenzhpc.com/power-hours/) | Published off-peak rates and hours per location. |

Published tariffs live in [`src/tariffs.ts`](src/tariffs.ts) with the page they came from
and the date they were checked. Network websites are not crawled.

## Running locally

```bash
npm ci
npm test
NREL_API_KEY=your_key npm run build-feed   # writes public/ and data/history/
```

Get a free key at [developer.nlr.gov/signup](https://developer.nlr.gov/signup/).

DCFC Tracker options: `DCFC_DETAIL_LIMIT` (station pages per run, default 750), `DCFC_DELAY_MS` (pause between requests, default 2000), `DCFC_STATES` (comma list, for testing) and `DCFC_DISABLE=1` to skip it.

## Setup (one time)

1. Settings → Pages → Source: **GitHub Actions**.
2. Settings → Deploy keys: the public key of the computer that builds the feed, with write access.

## License

[MIT](LICENSE) © 2026 Mohammad Youssef
