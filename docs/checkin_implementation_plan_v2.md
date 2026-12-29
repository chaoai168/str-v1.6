# Pre-Arrival Online Check-In (`checkin.hokkaidoseasons.com`) — Live Codebase Review, Setup Checklist & Phase 1–3 Implementation Plan (v2)

**Status:** Pre-Build Codebase Alignment & Implementation Plan (Prepared for Final Sign-Off Review)  
**Target Repository:** `chaoai168/str-v1.6` (`main`)  
**Audited Against:**
- `docs/checkin_architecture_briefing.md`
- `docs/checkin_security_audit_report.md` (commit `7427e5a`)
- Live `str-v1.6` codebase (`package.json`, `next.config.ts`, `src/app/layout.tsx`, `src/lib/services/auth.ts`, `deploy/gcp/setup-vm.sh`)

**Owner-Approved Constraints:**
1. **Simple, Free (\$0/month), Minimum-Stack Security:** Single `str-v1.6` codebase (no second server, no Cloudflare Worker, no GCP KMS); Cloudflare WAF + `src/middleware.ts` path lock; direct browser-to-Cloudflare-R2 presigned uploads (private bucket, 3yr+30d auto-delete, zero VM RAM/disk load); AES-256-GCM field-level encryption for sensitive guest PII in SQLite with key stored outside `data/` and off Google Drive backups.
2. **All 14 Units Hold Ryokan-gyo Licenses (`旅館業法`) + Full CCTV Installed:** No face-to-face/video check-in required; drop `occupation` completely; include `infants`; decouple `residency` from `nationality` (never auto-set Japan residents to `"Japan"`).

---

## 1. Live Codebase Conflicts, Missing Details & Simpler Improvements

1. **Root `/` Route Conflict (`src/app/page.tsx` vs. `checkin.hokkaidoseasons.com/`):**
   - `str-v1.6` currently serves the authenticated Ops Cockpit at `/` and has **no `src/middleware.ts`**.
   - **Resolution:** Add `src/middleware.ts` so requests with `Host: checkin.hokkaidoseasons.com`:
     - Rewrite `/` → `/c` (dedicated public App Router tree `src/app/c/` with its own clean mobile layout and zero Ops JS imports).
     - Allow strictly `/c`, `/c/*`, `/api/public/checkin/*`, `/_next/static/*`, `/favicon.ico`, and `/icon.svg`; return `404` for everything else and `403` for any request containing a `Next-Action` header.
     - Verified: Ops session cookie (`str_session`) has no wildcard `domain` attribute (`HttpOnly`, `Secure`, host-only to `ops.hokkaidoseasons.com`), so `checkin.*` can never receive Ops session cookies.

2. **`systemd` Service Needs `EnvironmentFile` for Separated Encryption Keys (`deploy/gcp/setup-vm.sh`):**
   - Currently `/etc/systemd/system/str-v15.service` has **no `EnvironmentFile` directive**; Next.js only auto-reads `/opt/str-v1.5/.env.local`.
   - **Resolution:** Add `EnvironmentFile=-/etc/str-v1.5/checkin.env` (`chmod 600`, owned by app user, strictly outside `/opt/str-v1.5/data/`, never in Git, never backed up to Google Drive, backed up once offline in owner's password manager). Holds `CHECKIN_PII_KEY`, `CHECKIN_TOKEN_SECRET`, `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, and `R2_SECRET_ACCESS_KEY`.
   - Also update `/usr/local/bin/str-v15-backup.sh` to pass `--drive-use-trash=false` on `rclone delete` so expired 30-day backups do not linger in Google Drive Trash.

3. **Zero New NPM Packages for Cloudflare R2 (Saves ~40 MB on 1 GB VM):**
   - `package.json` currently has only **4 runtime dependencies** (`next`, `react`, `react-dom`, `lucide-react`).
   - **Improvement:** Implement a ~80-line zero-dependency AWS SigV4 client using built-in `node:crypto` + `fetch()` for all 4 R2 operations (`presignPut`, `headObject`, `getObjectRange(0, 15)` / `getObjectStream`, `deleteObject`). Avoids pulling `@aws-sdk/client-s3` (~40 MB), keeping builds fast and VM RAM low.

4. **Cloudflare Tunnel Public Hostname & Access Exclusion:**
   - Add `checkin.hokkaidoseasons.com` → `http://127.0.0.1:3140` inside the existing Cloudflare Named Tunnel (`str-cloudflared.service`).
   - Confirm `checkin.hokkaidoseasons.com` is **excluded** from any Cloudflare Access policy protecting `ops.hokkaidoseasons.com` so public guests are not blocked by owner MFA.
   - Make Cloudflare Turnstile plug-in ready on the `/` manual fallback (enforces per-IP + per-code rate limits by default, and activates Turnstile automatically if/when Turnstile keys are added).

5. **Municipal Ryokan-gyo Register Field Verification:**
   - Official Sapporo City guidance (`city.sapporo.jp/s048/134191.html`, Nov 2026) confirms post-Dec 2023 statutory register fields are strictly: **Full Name (`氏名`), Address (`住所`), Contact (`連絡先`)**, plus **Nationality (`国籍`) and Passport Number/Copy (`旅券番号・写し`)** for overseas non-residents (plus stay dates). **No `occupation` required.**
   - **Owner Quick Check:** Confirm whether Furano (Hokkaido) or Otaru health centers requested `age` or `gender` on existing paper/PIER6 forms (if not, lock strictly to the post-2023 national fields above).

---

## 2. Exact 1-Time Manual Setup Steps (\$0 Free Tier)

### A. Cloudflare R2 (Private Bucket + CORS + 3yr+30d Auto-Delete)
1. **Create Bucket:** Cloudflare Dashboard → **R2 Object Storage** → **Create bucket** → Name: `str-checkin-passports`, Location: **APAC**, Public Access: **Disabled**.
2. **Configure CORS:** Bucket **Settings → CORS Policy** → allow `PUT` strictly from `https://checkin.hokkaidoseasons.com`, `AllowedHeaders: ["Content-Type"]`, `MaxAgeSeconds: 300`.
3. **Configure Auto-Delete Lifecycle:** Bucket **Settings → Object lifecycle rules → Add rule** → Prefix: `passports/`, Action: **Delete objects after `1126` days** (3 calendar years + 30 days).
4. **Create Least-Privilege R2 API Token:** **R2 → Manage R2 API Tokens → Create API Token** → Name: `STR Checkin R2`, Permission: **Object Read & Write**, Scope: **Specific bucket only → `str-checkin-passports`**. Save Access Key ID & Secret Access Key for secure server transfer.

### B. Cloudflare Tunnel & WAF Edge Lock
1. **Tunnel Ingress:** **Zero Trust → Networks → Tunnels → STR Tunnel → Public Hostname → Add** → `checkin.hokkaidoseasons.com` → `HTTP` → `127.0.0.1:3140`.
2. **WAF Custom Rule (`Lock Checkin Subdomain`):** `hokkaidoseasons.com` → **Security → WAF → Custom rules → Create rule**:
   - **Condition:** Hostname equals `checkin.hokkaidoseasons.com` **AND** (`URI Path` does not start with `/c` **AND** not `/api/public/checkin` **AND** not `/_next/static` **AND** not exact `/` or `/favicon.ico` or `/icon.svg`, **OR** Header `next-action` exists) → **Action: Block**.
3. **WAF Rate Limiting (Optional, Free):** `checkin.hokkaidoseasons.com/api/public/checkin/*` → 30 requests / minute / IP → Block.

### C. Booking.com Extranet Domain Whitelist (Before Enabling `{{checkin_url}}`)
- In **every property's** Booking.com Extranet → **Property → Messaging settings → Security settings** → whitelist `checkin.hokkaidoseasons.com` (2FA required) so Booking.com does not strip links from `R_Cfm` / `ID_Chk` / `ID_Remind`.

### D. Municipal Register Field Confirm
- Confirm whether Furano or Otaru require `age` or `gender` on guest registers (default: Name, Address, Contact, Nationality, Passport No/Copy).

---

## 3. Final Phase 1–3 Build Plan

### Phase 1 — Security, Database, R2 & API Foundation
- **SQLite Migration (Zero Pollution):**
  - `checkin_tokens` (tracks `reservation_id`, `token_version`, `short_code` 6-char uppercase alphanumeric, `expires_at`, `revoked_at` — **no `token_enc` stored**; raw URL token derived deterministically via `HMAC-SHA256(CHECKIN_TOKEN_SECRET, reservation_id + ":" + token_version)` truncated to 192 bits `base64url`).
  - `checkin_submissions` (`reservation_id REFERENCES reservations(id) ON DELETE SET NULL`, snapshotted `property_code`, `property_name`, `permit_no`, `reservation_no`, `checkin_date`, `checkout_date`, `version`, `is_latest`, `status`, `reported_guest_count`, `consent_version`, `consent_accepted_at`, `retain_until` = exact `+3 calendar years + 30d`, `purged_at`, partial unique index `UNIQUE(reservation_id) WHERE is_latest = 1`).
  - `checkin_guests` (`submission_id`, `guest_index`, `residency`, `nationality`, AES-256-GCM encrypted `full_name_enc`, `address_enc`, `contact_enc`, `passport_no_enc`, opaque `passport_r2_key`, `passport_mime`, `passport_size_bytes`).
  - `checkin_temp_uploads` (tracks presigned upload IDs per reservation to enforce 15 files / 40 MB / 24h cap and 2-hour orphan R2 cleanup).
- **Zero-Dependency R2 SigV4 Client (`src/lib/services/r2-client.ts`):** `presignPut` (5-min expiry, `Content-Type` locked), `headObject`, `getObjectRange(0, 15)` for server-side magic-byte verification (JPEG/PNG/WebP/PDF only), `getObjectStream`, and `deleteObject`.
- **Public API Routes (`/api/public/checkin/*`):**
  - `/exchange` (validates HMAC token or 6-char code + check-in date → sets `SameSite=Lax; HttpOnly; Secure` session cookie; zero PII returned).
  - `/session` (returns property display name, dates, `adults + children + infants`, emergency phone, status `not_started` | `submitted` | `verified`, masked initials only on resubmit — zero PII).
  - `/upload-url` (issues 5-min presigned R2 `PUT` URL with per-reservation 15 files / 40 MB / 24h quota).
  - `/submit` (validates fields, runs `HeadObject <= 8 MB` + `Range 0-15` magic-byte check on every uploaded passport, immediately deletes invalid R2 objects, encrypts guest PII with `CHECKIN_PII_KEY`, writes atomic transaction with idempotency key, notifies host via Cloudflare Email Sending).
- **Host Isolation (`src/middleware.ts`):** Strict host-based routing & blocking for `checkin.hokkaidoseasons.com`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`.
- **Templates & Retention Jobs:**
  - Add `{{checkin_url}}` and `{{checkin_code}}` to `src/lib/services/templates.ts` (rendered **only** when `reservation.status === 'confirmed'`).
  - Daily scheduler purge job: wipes DB PII & deletes R2 objects past exact `+3 calendar years + 30d`, purges **cancelled/no-show** submissions within **14 days**, sweeps >2h uncommitted R2 uploads, and recalculates `retain_until` / `expires_at` when stay dates change.
- **Automated Tests:** Host isolation, HMAC determinism & revocation, AES-256-GCM round-trip, cross-reservation IDOR (`403`), upload quota (`429`), magic-byte rejection + R2 deletion, leap-year +3 calendar years math, 14-day cancellation purge, `ON DELETE SET NULL` snapshot preservation, and simultaneous submit uniqueness.

### Phase 2 — Mobile-First 5-Language Guest UI (`src/app/c/`)
- Clean warm-hospitality mobile-first UI (`en`, `ja`, `zh-TW`, `zh-CN`, `ko`), self-hosted/system fonts (zero third-party font referrer leaks), pinch-zoom enabled.
- `/c` fallback lookup (6-char Check-In Code + Check-in Date + optional Turnstile) and `/c/[token]` instant cookie exchange + `history.replaceState` URL strip.
- Step 1 trust anchors: property name, stay dates, MHLW Japanese-law notice, "Encrypted · Deleted after 3 years", **"No payment requested"**, and in-app WebView warning ("Open in Safari / Chrome if camera fails").
- Step 2 guest cards: defaults to `adults + children + infants`; per-guest **Residency** (`jp_resident` vs `non_resident`) decoupled from **Nationality** (passport fields shown only for non-resident foreign nationals); international-safe name & phone validation; **"Same as lead guest"** shortcut for companions' `contact` and `address`; `sessionStorage` draft persistence; client-side `<canvas>` HEIC/JPEG compression (1600px max, quality 0.82, non-blank sanity check + visible preview) → direct R2 `PUT`.
- Step 3 Review & APPI Consent checkbox + self-service resubmit while `status === 'submitted'`.
- Step 4 Confirmation screen (zero PII shown).

### Phase 3 — `str-v1.6` Host Integration & Pilot Rollout
- **Reservation Pane (`MessagesView.tsx`):** One compact row with status pill (`Not Started` / `Submitted X/Y` / `Verified`), **Copy Link**, and **View** button (progressive disclosure — zero main-screen clutter).
- **Check-In Inspector Modal:**
  - Decrypted guest register table + watermarked passport image viewer (overlays viewer email) + safe PDF download (`Content-Disposition: attachment` + `Content-Security-Policy: sandbox`, never raw inline PDF on `ops`).
  - Strict role enforcement (`owner` or property-scoped `manager` for active/recent stays; `cleaner` strictly `403`), `audit_log` on every view, and automated owner alert email if >15 passport views occur within 5 minutes.
  - Actions: **Verify Check-In** (locks public link), **Re-open**, **Sync Actual Guests (`act_ttl`)** when reported count differs, and **Export Statutory Guest Register (CSV)**.
- **Pilot Rollout:** Deploy systemd `EnvironmentFile` + backup `--drive-use-trash=false`, verify end-to-end on 1 pilot unit (e.g., Tokinoma or Shirakaba) across iOS Safari, Android Chrome, and Airbnb/Booking.com in-app WebViews before enabling `{{checkin_url}}` across all 14 units.
