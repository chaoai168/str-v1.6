# STR V1.5 Handover Briefing

**Last Updated:** 2026-12-14  
**Repo:** `/Users/rrchaomac15/dev/str-v1.5` (`main`, synced with `origin/main` and live `str-v15-vm`)  
**Live URL:** `https://ops.hokkaidoseasons.com`

---

## 1. Live Infrastructure & Invariants
- **Cloud VM:** Google Cloud Always Free `e2-micro` (`str-v15-vm`, zone `us-west1-b`, project `str-v15`, ~953 MB RAM, Node `v24.22.3`).
- **Services on VM:**
  - `str-v15.service` — Next.js 15 production server on `127.0.0.1:3140` (`MemoryMax=768M`).
  - `str-cloudflared.service` — Cloudflare Named Tunnel routing `ops.hokkaidoseasons.com -> http://127.0.0.1:3140` behind Cloudflare Access.
- **Database:** Local embedded SQLite (`node:sqlite`, single-process invariant) at `/opt/str-v1.5/data/str-unified.sqlite`, with nightly 04:00 JST backups to Google Drive (`STR-V15-Backups/`).
- **Mac Mini:** Runs residential Playwright comp scraper (`scripts/refresh-comps-macmini.ts`, HTTP API-only mode). **Never touch** legacy `STR V1.3.4`, `Price Engine V1.2`, `com.str.manual-ai-service`, or ports `3000`/`8787`.
- **Fast Deploy Method:** Local `npm run build` on MacBook Pro takes ~2s (vs. 8–10 min on `e2-micro`). After merging & pushing to `origin/main`, fast-deploy by running `git pull --ff-only` on `str-v15-vm`, streaming local `.next` (excluding `.next/cache`) to `/opt/str-v1.5/.next` owned by `chaoai168`, and restarting `str-v15` (~15s total). Only run `npm ci` on the VM if `package-lock.json` changed.

---

## 2. Hard Operating Rules (Read `AGENTS.md` & `GEMINI.md` First)
1. **No Unrequested Gates or Performance Regressions (HARD RULE):** NEVER add extra/unnecessary gates, locks, filters, full-table downloads, or background polling loops that slow down or worsen system performance/UX without the owner's explicit request AND without first explaining the pros and cons in plain English.
2. **Delta-Only Syncs:** Background syncs must fetch **changes only (delta)** — never blindly re-download full system data.
3. **Permanent 3-Step Dev & Deploy Loop:** Named branch (`feat/...` or `fix/...`) -> `npm run typecheck && npm test && npm run build` -> auto-commit on branch -> preview at `http://localhost:3140` (always remind owner **not to click Send on real guests**) -> merge, push, and deploy live ONLY after owner approves **"Deploy"**.
4. **Communication Style:** CEO-to-CEO plain English, **1 screen max** (iPhone 16 Pro readable), zero tech jargon, zero filler, **ONE highest-leverage item at a time**.
5. **UI & Data Rules:** Do not alter existing UI layout without explicit approval; add `title` tooltips to any truncated text; verify property/policy facts ONLY against live Airbnb/Booking.com listings, live Beds24 data, or published House Guide PDFs.

---

## 3. Recent Shipped Changes
- **Reports P&L (`0573bd2`, `2f31860`):** Apple-style dual Rev (blue) / Margin (green nested) bars, legends, Margin % & Occ % labels across Units/Regions/OTAs; Units sorted by Revenue descending.
- **Price Heatmap (`21d5600`):** 72h pickup net-zero amber dot + hover/tap `+new / -cancel` breakdown.
- **Proactive Price Tips (`b5f78bb`):** 6-factor, 0–120 day engine (excludes confirmed booked dates, protects orphan & 1–14d last-min gaps, focuses raises on Jan–Mar peak upside with anti-survivorship & 180-day Minpaku outlier filtering).
- **Inbox Send Lock (`c9a3f91`):** Reinstated `Action -> Reset Lock` (grey when unlocked, white when locked).
- **Delta-Only Beds24 Sync (`1e2b1f7`):** `modifiedFrom` bookings, 1-day messages, 24h max daily-rate check, and 35-credit reserve for manual `Push B24` / `Send`.
- **AI Draft & `AI Instr` (`66ecaab`, `acbff28`, `434836c`):** Always captures typed compose-box instructions regardless of template dropdown, enforces them at top priority in Gemini 4 Neon, confirms `· used your instruction` in status bar, and removed the `AI_Instr` Send gate (`AI_Instr` only saves/loads instructions via `Action -> Load message`).

---

## 4. Pending Deferred Items (Hold Until After Job #1)
- Owner review/approval of 16 proposed FAQs (`Hokkaido_Seasons_16_Proposed_FAQs.pdf`) and 10 spec confirmations (`kb_audit_and_faqs_review.md`).
- Adding 10:00–15:00 housekeeping hours sentence to `Chk_In` across 4 languages.

---

## 5. FIRST JOB FOR THE NEW SESSION
Conduct a thorough codebase audit for:
1. **Bugs** (silent failures, stale caches, race conditions, wrong calculations, edge-case traps).
2. **Poorly implemented functions, unnecessary gates/locks, or heavy queries/polling loops** that unnecessarily slow down or worsen performance or UX across `src/lib/services/` (`beds24.ts`, `scheduler.ts`, `pricing-v2.ts`, `proactive-pricing.ts`, `reports.ts`, `reservations.ts`, `ai.ts`) and client views (`MessagesView.tsx`, `PricingView.tsx`, `ReportsView.tsx`, `PropertiesView.tsx`, `HomeView.tsx`).

**Output Rule:** Rank findings by real business/performance impact and present **ONLY #1 (the single highest-leverage issue)** first — in plain English, within 1 screen, with clear pros & cons — and wait for owner **"Go"** before touching any code.
