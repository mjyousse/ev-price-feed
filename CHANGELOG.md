# Changelog

## 2026-12-24

- Fixed: about 300 of the 500 station pages read each day went to the same free sites, whose pages carry no price. They are now read once, and again only if their price moves. That leaves most of the daily reads for the 2,721 priced sites whose page was never read, many of them in Texas, so member prices, session fees and time of use rates should fill in within about a week.
- Unread pages are now taken from every state in turn instead of alphabetically.
- Fixed: session fees that a page states only in a note ("+ $0.49 session fee") now fill `session_fee`. 433 stations gain a fee, mostly Blink and Shell Recharge. An idle fee with no unit stays in the note.
- Fixed: one failed state page could drop every station in that state from the feed. The state now keeps its stations at their last known prices, and `meta.json` lists it under `mirror.states_kept`. Dropped connections and timeouts are retried, which they weren't before.
- The daily run stops reading station pages after five failures in a row, so an outage can't run it out of time.
- No station field was added, renamed or removed, so the iOS and Android apps need no update.

## 2026-12-22

- Fixed: old prices could carry a new date. When DCFC Tracker's own date for a price wasn't known, `price_updated` was filled with the day the feed ran. It is now the source's date or null.
- `verified_on`, `price_changed_at` and every other field are unchanged, so the iOS and Android apps need no update.
- Added this changelog.
