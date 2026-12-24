# Changelog

## 2026-12-24

- A finished feed can now be built outside this repo and handed over: the new "Publish feed" job puts the `feed` branch live. The nightly build moves to Moe's ROG laptop, run from mjyousse/arcfast.
- Fixed: when one state's page on DCFC Tracker couldn't be read, all of that state's stations were deleted from the feed. They now stay, at their last price.
- Fixed: when DCFC Tracker's pages came back without prices, every price was wiped. If more than a fifth are missing, the last prices stay.
- Fixed: a short answer from NREL could drop thousands of stations. The run now stops and the last feed stays up.
- A large group that disappears at once (2% of all stations, or a fifth of a state) is kept for five nights before it is accepted as gone. Single stations and prices that DCFC Tracker drops still leave the same night.
- Station pages that hold a per-minute price, or are the only source for a station, are read again in turn even when the list shows no price, so changes there come through.
- `meta.json`: `mirror` has two new fields, `held` and `prices_held`. Nothing else in the feed changed, so the apps need no update.

## 2026-12-22

- Fixed: old prices could carry a new date. When DCFC Tracker's own date for a price wasn't known, `price_updated` was filled with the day the feed ran. It is now the source's date or null.
- `verified_on`, `price_changed_at` and every other field are unchanged, so the iOS and Android apps need no update.
- Added this changelog.
