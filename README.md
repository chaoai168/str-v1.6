# STR Operations — Unified Local Replacement (Stage 1)

Local-first replacement built inside `/Users/greenforblue/dev/str-v1.5`.
Zero modifications to existing `str-automation-v1.3.4`, `price-engine-v1.2`, spreadsheets, triggers, or LaunchAgents.

## Stage 1 Scope Included
- **SQLite (WAL mode) core** (`node:sqlite` built-in, zero native build friction, scales to 100+ properties).
- **Messages Workspace** (EN + JA): instant cached switching, preserved unsent drafts across updates/refresh, single concise header, pinned `Clean` status, clickable Message Stages, `Reply not required`, `AI Draft` grounded in KB, idempotent `Send` with confirmation modal & `SHADOW_SAFE` default, 1-line transient bottom status (5s normal / 10s error).
- **Templates Tab**: Global defaults + per-property overrides + 1-click revert.
- **Knowledge Base / FAQ Tab**: Pending closed-loop approvals (learned from guest questions + your replies), All Facts, and Bootstrap Q&A one-by-one interview + old KB/listing text analyzer.
- **Status Tab**: Dated activity log, status pills (`Queued / Running / Completed / Failed / Check outcome`), expandable diagnostics, `Verify`, `Dismiss`, `Dismiss completed`.
- **Settings Tab**: Essential controls only — Delivery safety switch (`SHADOW_SAFE` / `LIVE_MANUAL`), Gemini CLI model config & live latency benchmark, read-only CSV mirror & compressed SQLite backup (30-day cap + Mac SSD free-space check), user & per-property access control, EN/JA + Light/Dark + S/M/L text size.
- **Simple Phone Login**: 30-day rolling `HttpOnly` session cookie (EN + JA toggle on login).

## Local Dev Accounts (Seeded Automatically)
- **Owner (All 14 units, EN):** `owner@str.local` / `owner-local-dev`
- **Sapporo Manager (8 Sapporo units only, JA):** `sapporo@str.local` / `sapporo-local-dev`

## Commands
```bash
npm run dev        # Start local server on http://127.0.0.1:3100
npm run typecheck  # TypeScript strict check
npm test           # Real SQLite integration + 100-property scale tests
npm run build      # Production build verification
```
