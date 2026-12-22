# Changelog

## 2026-12-22

- Fixed: old prices could carry a new date. When DCFC Tracker's own date for a price wasn't known, `price_updated` was filled with the day the feed ran. It is now the source's date or null.
- `verified_on`, `price_changed_at` and every other field are unchanged, so the iOS and Android apps need no update.
- Added this changelog.
