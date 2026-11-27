# Price Engine V1.2 — Self-Running 365-Day Competitor Refresh (Cloud Prototype)

Deployable Python cloud worker prototype for **Price Engine V1.2** (Furano, Sapporo, Otaru). Zero dependency on your Mac, Chrome session, or an open Antigravity chat.

## Key Safety Invariants
- **Live workbook write guard**: `GSheetsCLIBackend` refuses any write to `1piSyHlhilPp55PekERBCfpqvAE87Cub6LMW97qinomo` unless `allow_live_writes=True` is explicitly set after production approval.
- **No unauthorized scraping**: Airbnb and Booking.com are hard-blocked by default in `AuthorizedBrowserAdapter`. No CAPTCHA solving, IP rotation, or identity spoofing.
- **Single-date atomic writes only**: Resolves live `RQ_Comp` date column (`G2:NG2`) and canonical `Comp_Avail` row immediately before every date; writes `RQ_Comp` (preserving prior notes) + `Comp_Avail` in one atomic `batchUpdate`, reads both back, verifies `Calendar` recalculation, then marks checkpoint verified.
- **No double normalization**: Searches at the group's target guest count (`RQ_Comp!$D$<median_row>`), never inferred from competitor rate base (`compbase`), deducts cleaning at most once only when confirmed included, and lets `Calendar` apply `(target - compbase) * extrafee` once.
- **Unknown is never occupancy**: Wrong room, parent fallback, stale date, failed fetch, or missing fee-inclusion confirmation becomes `U` (excluded from Heatmap `X/(A+X)` denominator), never `X`.

## Layout
- `comp_refresh/models.py` — Workbook identities, parent/child & hotel exact-party rules, JST timestamp parser.
- `comp_refresh/normalizer.py` — Quote validator, cleaning normalizer, prior-note merger.
- `comp_refresh/store.py` — Durable SQLite WAL checkpoint, append-only history, circuit breaker, relevance registry, grouped alerts (Firestore parity in `schema/firestore_schema.json`).
- `comp_refresh/sources.py` — Pluggable authorized adapters (`RakutenTravelApiAdapter`, `ManualIntakeAdapter`, policy-gated `AuthorizedBrowserAdapter`).
- `comp_refresh/sheets_backend.py` — `GSheetsCLIBackend` + fault-injecting `InMemoryWorkbookBackend`.
- `comp_refresh/engine.py` — Per-date atomic sync engine with crash recovery, Sheets timeout read-back reconciliation, and source block fallback.
- `comp_refresh/scheduler.py` — 365-day JST horizon, Tokinoma-first queue, configurable refresh bands, volume/quota/GCP cost model.
- `comp_refresh/heatmap_verifier.py` — Independent `X/(A+X)` Heatmap verifier with delayed-recalc recheck.
- `comp_refresh/lookup.py` — Instant JST Day Lookup API.
- `comp_refresh/relevance.py` — 8-factor competitor relevance scorer, shadow candidate tracker, approval gate & opt-in auto-promotion with rollback.
- `Dockerfile`, `deploy/cloudrun-job.yaml`, `deploy/scheduler-commands.sh` — Cloud Run Job & Cloud Scheduler (`asia-northeast1`) deployment templates.
- `tests/test_acceptance.py` — Automated simulation suite (9 tests).

## Commands
```bash
python3 -m unittest discover -s tests -v
python3 -m comp_refresh.cli estimate
```
