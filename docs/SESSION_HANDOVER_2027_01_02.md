# STR V1.6 — Session Handover Briefing (2027-01-02)

> **Purpose:** Complete engineering, architecture, security, and operational handover for starting a new session on `chaoai168/str-v1.6` with zero lost context.

---

## 1. Live Production State & Infrastructure Topology

- **GitHub Repo (Active):** `https://github.com/chaoai168/str-v1.6` (`main` @ `d7c1480`, clean working tree)
  - *Note:* `chaoai168/str-v1.5` is the legacy repo; all active development and production deploys run from `chaoai168/str-v1.6`.
- **Workspace Paths (Devbox VM):**
  - Active repo: `/home/antigravity/chaoai168/str-v1.6`
  - Legacy repo (read-only reference): `/home/antigravity/chaoai168/str-v1.5`
  - Google Drive project folder: `05 STR Dev/` (`1mTiZprgOZ6QCxJq9BQO7CeHUb1eWK_y5`)
- **Production Cloud Server (GCP Always Free — \$0/month):**
  - VM: `str-v15-vm` · Zone: `us-west1-b` · Project: `str-v15` · Machine: `e2-micro` (**1 GB RAM** + 2 GB swap, 29 GB boot disk, ~19 GB free)
  - App directory on VM: `/opt/str-v1.5` (owned by user `chaoai168`, git remote pointing to `chaoai168/str-v1.6`)
  - Systemd services (all 3 must stay `active`):
    - `str-v15` (Next.js 15.5.29 on `127.0.0.1:3140`, `MemoryMax=768M`)
    - `str-cloudflared` (Cloudflare Named Tunnel `hokkaido-str-mac`)
    - `pier6` (separate legacy service — never touch)
  - **NEVER touch** GCP project `str-console-login`, Mac Mini STR V1.3.4, or port 3000.
- **Public Domains & Cloudflare Setup (\$0/month):**
  - `https://ops.hokkaidoseasons.com` → Authenticated STR Ops dashboard (Host/Manager/Cleaner).
  - `https://checkin.hokkaidoseasons.com` → Public Pre-Arrival Guest Check-In portal (`/c` and `/c/[token]`).
  - **Cloudflare WAF Custom Rule (`Lock Checkin Subdomain`):** Active — blocks any non-check-in path on `checkin.hokkaidoseasons.com` (`/login`, `/api/reservations`, `/api/reports/*`, `/manifest.json`, `next-action` header → `403`).
  - **Cloudflare R2 Private Storage:** Bucket `str-passports-private` (APAC region, private, zero public access, 10 GB free tier / \$0 egress).
    - CORS: allows `PUT` from `https://checkin.hokkaidoseasons.com` only.
    - Lifecycle rule: auto-deletes `passports/` objects after **1126 days** (3 years + 30 days).
  - **Cloudflare Email Sending:** Sends reservation reminders and zero-PII check-in/security alerts from `info@hokkaidoseasons.com` → `hokkaidoseasons@gmail.com`.
- **Secrets & Backups:**
  - Check-in encryption & R2 secrets live strictly on `str-v15-vm` in **`/etc/str-v1.5/checkin.env`** (`root:root 600`), loaded via `EnvironmentFile=-/etc/str-v1.5/checkin.env` in `str-v15.service`. **Never stored inside `/opt/str-v1.5/data/` or Google Drive backups.**
  - Nightly 04:00 JST Google Drive backup (`STR-V15-Backups/`) backs up `/opt/str-v1.5/data/str-unified.sqlite` (18 MB + WAL); encrypted PII columns stay unreadable without `CHECKIN_PII_KEY`, and passport photos never touch VM disk or Drive backups.

---

## 2. Codebase & Architecture Map (`/home/antigravity/chaoai168/str-v1.6`)

- **Stack:** Next.js 15.5.29 (App Router, React 19, TypeScript, Tailwind CSS), `node:sqlite` (`DatabaseSync`, WAL mode), zero-dependency native Node `crypto` (AES-256-GCM + HMAC-SHA256 + AWS SigV4 for R2).
- **Database Migrations:** `src/lib/db/migrations.ts` — currently at **version 24** (`v22` check-in tables, `v23` `idx_checkin_sub_register`, `v24` `idx_res_register_order`).
- **Key Backend Services (`src/lib/services/`):**
  - `auth.ts` — 30-day HttpOnly session cookie, roles (`owner`, `manager`, `cleaner`), `assertPropertyAccess`, `allowedPropertyIds`.
  - `checkin-crypto.ts` — AES-256-GCM PII encryption (`CHECKIN_PII_KEY`), deterministic HMAC-SHA256 check-in tokens (`CHECKIN_TOKEN_SECRET`), JST date helpers.
  - `r2-client.ts` — Zero-dependency SigV4 R2 client (`region: 'auto'`, `UNSIGNED-PAYLOAD`, exact signed `content-length` 1 KB–8 MB, supports `R2_BUCKET_NAME` or `R2_BUCKET`).
  - `checkin.ts` — Token issuance/rotation, fallback lookup (`reservation_no` + `checkin`), presigned upload (30 files / 60 MB 24h cap), magic-byte verification, auto-lock on first submit, host `Edit`/`Save` (owner-only on verified/past stays with zero-PII `changedFields` audit), `Verify`, retention/cancellation/orphan purge jobs, and statutory CSV export (excluding cancelled bookings).
  - `checkin-passport-stream.ts` — Shared R2 passport streaming helper for both Inbox and Reports (`Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Referrer-Policy: no-referrer`, `?download=1`, and **>15 views / 5 min** owner email burst alert).
  - `register.ts` — Unified **Reports → Register v2** backend (`listAllReservationsRegister`, `getRegisterRecordDetail`, `getRegisterRecordMessages`): lists all `confirmed` & `archived` reservations + orphaned statutory `checkin_submissions`, zero-orphan indexed fast path (no `UNION ALL` temp-sort), two-step ID-only hybrid search (plaintext SQL `LIKE` escaped + encrypted guest names up to 10,000 cap), server-side financial stripping for non-owners, `Purged` status for 3-year expired stays, graceful `[LOCKED]` fallback if `CHECKIN_PII_KEY` is unset.
  - `reminders.ts` — Reservation reminder emails via Cloudflare Email Sending API.
  - `reviews-sync.ts` — 6-hour delta Beds24 Airbnb + Booking.com reviews auto-sync.
  - `templates.ts` / `staging.ts` — Message templates (including `{{checkin_url}}` auto-localized by guest language) and stage scheduling (`R_Cfm`, `ID_Chk`, `ID_Remind`, `ID_Ok`, `CI_Guide`, `CO_Thanks`).
- **Key Frontend Components (`src/components/`):**
  - `checkin/GuestCheckinApp.tsx` + `src/lib/checkin-i18n.ts` + `src/lib/checkin-client-validation.ts` + `src/lib/checkin-image.ts` — Mobile-first 5-language (`EN`, `日本語`, `繁體中文`, `简体中文`, `한국어`) public check-in app.
  - `CheckinDrawerModal.tsx` — Inbox reservation pane Check-In row & modal (`Copy Link`, `New Link`, `Edit`/`Save`, `Verify`, Passport zoom/PDF download).
  - `GuestRegisterView.tsx` — 1-screen cockpit inside `Reports → Register` (`All`/`Past` toggle, Property, Date Range, Check-In Status, 350ms debounced search with `AbortController`, `Statutory CSV`, 2-tab progressive-disclosure modal: `Details & Check-In` + lazy `Messages`).
  - `ReportsView.tsx` — 3 sub-tabs: `P&L`, `Tax`, `Register` (hidden for `cleaner`).
  - `PricingView.tsx` — 1-screen 14-property `Overview` heatmap (3 tables, Furano-first order) + unit editors.
  - `MessagesView.tsx`, `OpsView.tsx`, `PropertiesView.tsx`, `SettingsView.tsx`.
- **Middleware & Public Routes:**
  - `src/middleware.ts` — Matcher `['/(.*)']`; normalizes `Host`; isolates `checkin.hokkaidoseasons.com` strictly to `/c/*`, `/api/public/checkin/*`, `/_next/static/*`; blocks `next-action` (`403`); redirects `/` → `307 /c` preserving `?lang=`.
  - `src/app/c/layout.tsx` — Explicitly sets `manifest: null` (never fetches blocked `/manifest.json`).
  - `src/app/api/public/checkin/{exchange,session,upload-url,submit}/route.ts` — Strict `Origin` + JSON CSRF checks, `__Host-checkin_session` cookie (`HttpOnly; Secure; SameSite=Lax`).
  - `src/app/api/reports/checkin-register/{route.ts,list/route.ts,record/route.ts,record/messages/route.ts,[submissionId]/route.ts,[submissionId]/passport/[guestId]/route.ts}`.
- **Docs in Repo (`docs/`):**
  - `checkin_architecture_briefing.md`
  - `checkin_security_audit_report.md`
  - `checkin_implementation_plan_v2.md`
  - `checkin_guest_register_spec.md`
  - `checkin_register_all_reservations_spec.md`
  - `SESSION_HANDOVER_2027_01_02.md` (this file)
- **Test Suite (`tests/`):** 29 test files, **102 tests passing (`npm test`)** + `npm run typecheck` + `npm run build` all green.

---

## 3. Summary of Major Completed Features (Dec 2026 – Jan 2027)

1. **Pricing Overview Heatmap:** 1-screen heatmap of all 14 properties default on Pricing tab (`Overview` pull-down, Furano-first order, 3 tables).
2. **Reservation Note & JST Reminder Email:** Expandable 1-row note box + JST reminder date/time sending emails via Cloudflare Email Sending (`info@hokkaidoseasons.com` → `hokkaidoseasons@gmail.com`).
3. **Background AI Draft Reliability:** Decoupled AI draft jobs per reservation so switching reservations never loses generated drafts.
4. **Mobile UX & Ops Schedule Polish:** Tap-outside to close mobile Reservation drawer; fixed mobile stage message clipping; Tokinoma & Otaru unified in/out schedules + remaining-month+next-month snapshot + tight table wrap.
5. **Beds24 Reviews Auto-Sync & FAQ Localization:** 6-hour delta sync for Airbnb & Booking.com reviews; localized FAQ starter greeting/sign-off (EN/JA/zh-TW/zh-CN).
6. **Online Guest Check-In System (`checkin.hokkaidoseasons.com`):**
   - All 14 properties hold **Ryokan-gyo** licenses with full CCTV (no face-to-face video check-in required; occupation removed; infants included; Nationality & Passport Number inputs removed — passport copy satisfies MHLW substitution).
   - Direct browser-to-R2 presigned uploads (client compresses 48 MP photos to ~300–500 KB JPEG, 64×64 blank-image check, HEIC fallback, server magic-byte validation).
   - Japanese defaults to `Japan Resident`, other languages default to `Overseas Visitor`; full-width Japanese phone/email auto-normalized; 5-character address minimum preserved; 30 files / 60 MB 24h quota.
   - **Auto-lock on first submit** (guests cannot edit/overwrite via personal link or fallback page); guest status page shows **Submitted** only (never **Verified**); final 5-language wording approved via Google Sheet Column H.
   - Host STR Ops modal has **`Edit` / `Save`** left of **`Verify`**, and **`Reopen` removed**.
7. **Reports → `Register` v2 (`d7c1480`):**
   - Unified viewer for **all past & present confirmed/archived reservations** (with or without online check-in) + orphaned 3-year check-in records.
   - 2-tab detail modal (`Details & Check-In` + lazy plain-text `Messages` tab), owner-only financials, owner-only edits on verified/past stays, `Purged` badge on expired 3-year stays, and strictly statutory CSV export.

---

## 4. Hard Security, Legal & Operational Invariants (NEVER BREAK)

1. **Zero unrequested features or gates:** Never add unrequested UI elements, gates, filters, full-table downloads, or background polling loops.
2. **RBAC Isolation:** `cleaner` role must receive `403` on all check-in, passport, and Register endpoints. Non-owner managers must have financials stripped server-side (`null`), `allowedPropertyIds: []` returning 0 rows / `403`, `property_id IS NULL` restricted to `owner`, and edits on `verified` or past-checkout check-in records restricted to `owner`.
3. **Japan Ryokan-gyo & APPI Compliance:**
   - Statutory retention = checkout + **3 calendar years + 30 days** (`ON DELETE SET NULL` snapshots on `checkin_submissions`).
   - Cancelled bookings auto-purge 14 days after `cancelled_detected_at` and are **excluded** from statutory CSV.
   - Never serve untrusted PDFs `inline` (`Content-Disposition: attachment` + `Content-Security-Policy: default-src 'none'; sandbox`).
   - Never log guest PII or raw tokens in `audit_log`, stdout, or alert emails.
4. **Git & Communication Discipline (`AGENTS.md` & `GEMINI.md`):**
   - Always work on a named branch (`feat/...` or `fix/...`), run `npm run typecheck && npm test && npm run build`, auto-commit on the task branch with short hash + `git status`, and **wait for explicit `"Deploy"`** before merging to `main` or deploying to `str-v15-vm`.
   - Communicate CEO-to-CEO in plain English, 1 screen max, zero tech jargon unless asked, end with the single highest-leverage next step.

---

## 5. Proven Fast Zero-Swap Deploy Runbook (~35–40s)

> **Important:** Do NOT run `npm run build` directly on `str-v15-vm` — the 1 GB `e2-micro` VM thrashes swap for 19+ minutes. Always build on the devbox VM and ship the slim `.next` bundle (~1.2 MB):

```bash
# 1. On devbox (/home/antigravity/chaoai168/str-v1.6):
git checkout main && git merge --ff-only <branch> && git push origin main
tar --exclude='.next/cache' -czf /tmp/str-v16-next.tar.gz -C /home/antigravity/chaoai168/str-v1.6 .next

# 2. Copy slim bundle to GCP VM (separate gcloud call, no chaining):
gcloud compute scp /tmp/str-v16-next.tar.gz str-v15-vm:/tmp/str-v16-next.tar.gz \
  --zone=us-west1-b --project=str-v15 --billing-project=str-v15 --quiet

# 3. Pull, atomic swap .next, restart str-v15, verify health (run git as APP_USER to avoid dubious ownership):
gcloud compute ssh str-v15-vm --zone=us-west1-b --project=str-v15 --billing-project=str-v15 --quiet --command="
APP_USER=\$(stat -c %U /opt/str-v1.5) &&
sudo -u \"\$APP_USER\" bash -lc 'cd /opt/str-v1.5 && git pull --ff-only origin main && rm -rf .next.new && mkdir -p .next.new && tar -xzf /tmp/str-v16-next.tar.gz -C .next.new && rm -rf .next.old && mv .next .next.old && mv .next.new/.next .next && rm -rf .next.new .next.old' &&
rm -f /tmp/str-v16-next.tar.gz &&
sudo systemctl restart str-v15 &&
for i in \$(seq 1 20); do code=\$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3140/login); [ \"\$code\" = '200' ] && break; sleep 1; done &&
echo \"HEAD=\$(sudo -u \"\$APP_USER\" git -C /opt/str-v1.5 rev-parse --short HEAD)\" &&
echo \"str-v15=\$(systemctl is-active str-v15) cloudflared=\$(systemctl is-active str-cloudflared) pier6=\$(systemctl is-active pier6)\" &&
echo \"http_login=\$code\"
"
```

---

## 6. Pending Owner Actions & Known Notes

1. **Booking.com Domain Whitelist (Owner Manual Step):** Before adding `{{checkin_url}}` into live Booking.com stage templates (`R_Cfm` / `ID_Chk` / `ID_Remind`), whitelist `checkin.hokkaidoseasons.com` in **Booking.com Extranet → Property → Messaging settings → Security settings** for each property.
2. **Future Landing Page (`www.hokkaidoseasons.com`):** Planned in a separate session (Logo, Hokkaido Seasons, responsive split AI hero image of Furano Lavender + Snowboarding, `info@hokkaidoseasons.com`, future booking engine).
3. **Deferred Pre-Mar 2027 Sapporo Manager Polish (Optional):** Viewer-email watermark on zoomed passport image and active/recent stay window for managers (not needed for solo-owner operation).
4. **Known Test Flake:** `tests/stage1.test.ts` subtest 7 (`<100ms` local writes) occasionally flakes under heavy CPU load on the devbox; re-running `npm test` passes 102/102 cleanly.
