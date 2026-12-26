# Changelog

## 2026-12-26

- `station_pages` in `meta.json` says whether a stopped run was refused by DCFC Tracker (`refused`) or stopped because pages kept failing. The apps need no update.

## 2026-12-25

- 750 station pages are read a night instead of 500, still one at a time with two seconds between them. That covers all 11,111 pages worth reading in about 15 nights instead of 23.
- The order is new stations and prices that just moved, then pages never read, then the page read longest ago. It already worked this way for the last group; a test now holds it.
- If DCFC Tracker refuses a request (401, 403, 406, 429 or 451), or 15 pages in a row fail, the run stops asking for the night. Everything not read keeps its last data. Before, it kept retrying.
- A page that isn't a station page no longer replaces what was read before.
- `meta.json` has a new `station_pages` block: pages asked and read, the oldest read, how many priced stations were never read, and why a run stopped. Nothing else changed, so the apps need no update.
- Shorter setup notes in the README.

## 2026-12-24

- A finished feed can now be built outside this repo and handed over: the new "Publish feed" job puts the `feed` branch live. The nightly build now runs outside GitHub at 12:15 AM Central.
- Removed the "Update feed" job that built the feed on GitHub's machines every day. The new build's first full run went live before it was removed.
- Fixed: when one state's page on DCFC Tracker couldn't be read, all of that state's stations were deleted from the feed. They now stay, at their last price.
- Fixed: when DCFC Tracker's pages came back without prices, every price was wiped. If more than a fifth are missing, the last prices stay.
- Fixed: a short answer from NREL could drop thousands of stations. The run now stops and the last feed stays up.
- A large group that disappears at once (2% of all stations, or a fifth of a state) is kept for five nights before it is accepted as gone. Single stations and prices that DCFC Tracker drops still leave the same night.
- Station pages that hold a per-minute price, or are the only source for a station, are read again in turn even when the list shows no price, so changes there come through.
- A NREL key pasted with a line break at the end works.
- `meta.json`: `mirror` has two new fields, `held` and `prices_held`. Nothing else in the feed changed, so the apps need no update.
- Fixed: about 300 of the 500 station pages read each day went to the same free sites, whose pages carry no price. They are now read once, and again only if their price moves. That leaves most of the daily reads for the 2,721 priced sites whose page was never read, many of them in Texas, so member prices, session fees and time of use rates should fill in within about a week.
- Unread pages are now taken from every state in turn instead of alphabetically.
- Fixed: session fees that a page states only in a note ("+ $0.49 session fee") now fill `session_fee`. 433 stations gain a fee, mostly Blink and Shell Recharge. An idle fee with no unit stays in the note.
- The page order and session fee changes add, rename and remove no field.

## 2026-12-22

- Fixed: old prices could carry a new date. When DCFC Tracker's own date for a price wasn't known, `price_updated` was filled with the day the feed ran. It is now the source's date or null.
- `verified_on`, `price_changed_at` and every other field are unchanged, so the iOS and Android apps need no update.
- Added this changelog.
