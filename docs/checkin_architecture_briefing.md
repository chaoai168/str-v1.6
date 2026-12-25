# Pre-Arrival Online Check-In System (`checkin.hokkaidoseasons.com`) — Full Architecture, Security, Implementation & Testing Briefing

**Status:** Design Proposal for Independent Adversarial Review  
**Target Domain:** `https://checkin.hokkaidoseasons.com`  
**Core System:** `chaoai168/str-v1.6` (`https://ops.hokkaidoseasons.com`)  
**Legacy Reference System:** `chaoai168/hotelcheckin` (`https://pier6.hokkaidoseasons.com`, Otaru lobby iPad kiosk)  
**Target Infrastructure:** GCP Compute Engine VM `str-v15-vm` (`us-west1-b`, project `str-v15`, Always Free tier) behind Cloudflare Named Tunnel (`str-cloudflared.service`)  

---

## 1. Business Objective & Portfolio Context

The owner operates **14 Hokkaido short-term rental (STR) units** across 3 regions, managed via a single cloud-native operations app (`str-v1.6`, Next.js 15 + SQLite):

| Region | Units | Current Operation |
|---|---|---|
| **Furano** | Shirakaba, Tokinoma | Owner-managed via `str-v1.6` |
| **Otaru** | PIER6 101, 103, 202, 203 | Owner-managed via `str-v1.6` + lobby iPad kiosk (`pier6.hokkaidoseasons.com`) |
| **Sapporo** | L'Arc 201, 202, 203, 303, Lavender, Lilac, Odori 501, 601 | Currently manual OTA by local manager; planned rollout of `str-v1.6` manager role in **Mar 2027** |

### Core Goals
1. **Forwardable Pre-Arrival Check-In URL:** Send guests a link via Airbnb / Booking.com messages (e.g., inside `R_Cfm`, `ID_Chk`, `ID_Remind` templates) so they complete statutory guest registration and upload passport photos/files *before arrival* from their own phone or laptop.
2. **Tight, Pollution-Free Integration with `str-v1.6`:** Guest check-in records and passport copies link directly to the corresponding reservation in `str-v1.6` so the host can inspect everything alongside the guest message thread and reservation details — with **zero clutter on the main screen** and **zero contamination of core booking/financial tables**.
3. **Highest Security & Privacy:** Passport images and personal identity data are high-sensitivity PII under Japan's APPI. Must enforce strict isolation between public guest submission routes and private host ops routes, encryption at rest, zero public file URLs, zero PII leakage on unauthenticated lookups, and strict multi-user role isolation ahead of the Mar 2027 Sapporo manager rollout.
4. **100% Japan Legal Compliance:** Satisfy Japan's **Hotel Business Act (Ryokan-gyo Law Art. 6)**, **Private Lodging Business Act (Minpaku Law Art. 8)**, MHLW passport-copy ordinance for non-resident foreigners, and **3-year (`1,095 days`) statutory ledger retention** with automated post-retention purge.
5. **Drop Unneeded Kiosk Complexity:** Unlike `pier6.hokkaidoseasons.com`, do **not** include live video calls (LiveKit), WebSockets, lobby screensaver, Apple Business MDM, or forced live camera (`getUserMedia`). Use a standard mobile-friendly file/photo upload button (`image/*,application/pdf`).
6. **Zero New Third-Party SaaS / Near-Zero Cost:** Reuse existing GCP VM (`str-v15-vm`), Cloudflare Tunnel/DNS, Cloudflare Email Sending (`info@hokkaidoseasons.com`), and Google Drive nightly backups.

---

## 2. Current Live Environment Constraints (Verified Facts)

- **Host VM (`str-v15-vm`):** Memory-constrained GCP Always Free VM running:
  - `str-v15.service` → Next.js 15 (`str-v1.6`) on `127.0.0.1:3140` + SQLite (`/opt/str-v1.5/data/str-unified.sqlite`, WAL mode).
  - `pier6.service` → Next.js 16 + `ws` (`hotelcheckin`) on `127.0.0.1:3150`.
  - `str-cloudflared.service` → Cloudflare Named Tunnel routing `ops.hokkaidoseasons.com` → `:3140` and `pier6.hokkaidoseasons.com` → `:3150`.
- **Database:** `node:sqlite` (`DatabaseSync`) single-process SQLite in `/opt/str-v1.5/data/str-unified.sqlite`. **Critical constraint:** Two separate OS processes must **never** concurrently write to `str-unified.sqlite` (risk of `SQLITE_BUSY` / corruption; also prohibited by repo rules).
- **Email Sending:** Native Cloudflare Email Sending REST API (`info@hokkaidoseasons.com` → `hokkaidoseasons@gmail.com`) is already live and verified on `str-v15-vm`.
- **Google Drive API:** Disabled on GCP project `str-v15`. Nightly backups run via cron at 04:00 JST to Google Drive `STR-V15-Backups/`. PIER6 kiosk uploads passports via a personal Google Apps Script Web App.
- **OTA Link Restrictions (CRITICAL REAL-WORLD CONSTRAINT):**
  - **Airbnb** actively redacts/blocks external URLs in messages *before* a booking is confirmed, and occasionally flags suspicious domains even after confirmation. Confirmed bookings generally allow `https://checkin.hokkaidoseasons.com/...`, **or** guests can be given the short domain + reservation number as fallback.
  - **Booking.com** allows whitelisted domains or strips raw links in some regions unless configured in Extranet Messaging Security Settings.

---

## 3. Deployment & Runtime Architecture Options (Key Trade-Off for Review)

| Option | Topology | Pros | Cons / Risks |
|---|---|---|---|
| **Option A (Recommended): Host-Routed Public Surface inside `str-v1.6`** | Cloudflare Tunnel routes `checkin.hokkaidoseasons.com` → `127.0.0.1:3140`. Next.js `middleware.ts` enforces strict host allowlist: requests with `Host: checkin.hokkaidoseasons.com` can **ONLY** access `/c/*`, `/api/public/checkin/*`, and static assets; any attempt to reach `/`, `/login`, `/api/reservations`, etc. returns `404`. | Zero extra RAM on `str-v15-vm`; single SQLite writer (zero lock contention); single deploy pipeline; instant live linkage to `reservations` & `properties`. | Shared Node.js process with `ops.hokkaidoseasons.com` — a bug or DoS/memory spike in public upload handling could impact host ops unless payload sizes, rate limits, and streaming are tightly bounded. |
| **Option B: Separate Lightweight Node Service (`:3160`)** | Dedicated `checkin.service` on `127.0.0.1:3160` with zero DB access; proxies validated calls over localhost to `127.0.0.1:3140/api/internal/checkin/*` using a shared HMAC secret. | Process-level isolation; public crash doesn't kill `ops`. | Extra ~150–250 MB RAM on an Always Free VM already running 2 Next.js servers (`str-v15` + `pier6`); second deploy/maintenance pipeline. |
| **Option C: Cloudflare Worker + R2 Edge Frontend** | Static/edge form on Cloudflare Workers, stores encrypted uploads in R2, posts metadata webhook to `ops.hokkaidoseasons.com`. | Infinite DDoS/upload absorption at Cloudflare edge; zero VM RAM overhead; R2 free tier (10 GB). | Splits codebase across two runtimes/repos; requires R2 billing/account setup and webhook reconciliation. |

**Current Recommendation:** **Option A** with strict Cloudflare WAF rate-limiting rules on `checkin.hokkaidoseasons.com`, strict `middleware.ts` host isolation, and hard upload size/concurrency caps — **unless** the reviewer identifies a compelling reason to choose Option B or C given the VM's RAM headroom.

---

## 4. Guest Access & Authentication Model

### Primary Flow: Per-Reservation Forwardable Link (`{{checkin_url}}`)
- Each confirmed reservation automatically receives a unique, unguessable check-in token generated lazily (on template render or first Copy Link click):
  - **Raw token:** 24 random bytes (`base64url`, 32 chars, 192 bits of entropy).
  - **Storage:** Store **only `SHA-256(token)`** in `checkin_tokens.token_hash` (plus encrypted or deterministic HMAC derivation if host needs to re-copy the same URL without regenerating — *reviewer to critique: store AES-GCM encrypted token so host can re-copy the exact same URL vs. regenerate on demand*).
  - **URL format:** `https://checkin.hokkaidoseasons.com/c/<token>`
  - **Template variable:** `{{checkin_url}}` added to `src/lib/services/templates.ts` so `R_Cfm`, `ID_Chk`, and `ID_Remind` automatically include the guest's personal check-in link.
- **Token Lifecycle & Auto-Revocation:**
  - Active only while `reservation.status === 'confirmed'` and `today_jst <= checkout + 3 days`.
  - Immediately invalid (`410 Gone`) if the reservation is `cancelled` or `archived`.
  - Once host marks check-in `verified` (`ID_Ok`), the link switches to a read-only **"Check-In Completed — Verified"** confirmation screen (zero PII displayed!) so a forwarded/leaked link later can never expose guest data or allow tampering.

### Fallback Flow: Generic URL (`https://checkin.hokkaidoseasons.com`)
For OTAs or guests where a long link is stripped or typed manually:
- Guest enters **two factors**:
  1. **Reservation Number** (OTA confirmation number, trimmed case-insensitive)
  2. **Check-in Date** (`YYYY-MM-DD`) — prevents single-field enumeration of sequential Booking.com numeric IDs!
- Protected by:
  - Per-IP rate limit (e.g., 10 attempts / 15 min) + exponential backoff.
  - Optional Cloudflare Turnstile (free, invisible/managed) if brute-force attempts occur.
- On match, server issues a short-lived `HttpOnly; Secure; SameSite=Strict` session cookie scoped to that reservation's check-in session (1 hour) and redirects into the check-in form.

### Zero-PII-Exposure Rule on Public Endpoints
- `GET /api/public/checkin/session` returns **ONLY**:
  - `propertyDisplayName` (localized), `region`, `checkinDate`, `checkoutDate`, `nights`, `expectedGuestCount`, `emergencyPhone`, `status` (`not_started` | `submitted` | `verified`), `submittedAt` (if any).
- **NEVER returns:** guest name, email, phone, address, previously submitted form values, or previously uploaded passport images. (Even if someone intercepts the link after submission, they cannot read the guest's PII!)

---

## 5. Japan Legal Compliance & Data Model

### Statutory Fields Collected (Per Guest)
Unlike PIER6 kiosk v2 (which forced an entire group into one residency path and omitted `occupation`), the new system supports **per-guest residency** (handles mixed Japanese + Overseas groups cleanly):

| Field | Japanese Resident | Overseas Visitor (No JP Address) | Legal Basis & Validation |
|---|---|---|---|
| **Residency Status** | `jp_resident` | `overseas` | Per-guest toggle (`日本国内に住所を有する方` / `日本国内に住所を有しない外国人`) |
| **Full Name (`氏名`)** | Required | Required (as on passport) | ≥ 2 chars; reject digits/symbols-only and repeated-char gibberish (`aaa`) |
| **Residential Address (`住所`)** | Required (JP address) | Required (Home country address) | ≥ 6 chars; reject digits/hyphens-only & gibberish |
| **Occupation (`職業`)** | **Required** | **Required** | Required under Ryokan-gyo Law Art. 6 & Minpaku Law Art. 8 (compact text input or quick presets + custom to minimize mobile friction) |
| **Contact (Phone or Email)** | Required (Lead guest; optional for companions/children) | Required (Lead guest; optional for companions/children) | Valid phone (7–15 digits) or valid email |
| **Nationality (`国籍`)** | Auto-set `"Japan"` | **Required** | ≥ 2 chars, no digits (searchable dropdown or free text) |
| **Passport Number (`旅券番号`)** | N/A | **Required** | 5–20 alphanumeric (`A–Z`, `0–9`, uppercase, spaces stripped) |
| **Passport Photo / File** | N/A | **Required** | Photo (`image/jpeg`, `image/png`, `image/webp`, iOS HEIC converted to JPEG client-side) or `application/pdf` |

### Additional Compliance Controls
- **Privacy & House Rules Consent:** Single required checkbox on Review screen stating APPI purpose of use (*statutory guest register & identity verification, stored securely for 3 years per Japanese law, then automatically deleted*) + house rules acknowledgement. Stores `consent_accepted_at` + `consent_locale` + `consent_version`.
- **Guest Count Flexibility:** Defaults to `adults + children` from reservation, but allows guest to adjust actual guest count (1..property max capacity) with a visible note to the host if it differs from booked count (never silently overwrites `act_ttl` — host confirms in STR V1.6!).
- **Statutory 3-Year Retention & Automated Purge:**
  - `retain_until_date = checkout + 1095 days` (3 years).
  - Daily scheduler job (`03:30 JST`) permanently deletes encrypted passport files and anonymizes `checkin_guests` PII rows where `retain_until_date < today_jst - 30 days`, recording a deletion count in `audit_log`.

---

## 6. Security, Privacy & File Upload Architecture

### Passport File Storage Options (Key Trade-Off for Review)
| Storage Option | Mechanism | Pros | Cons |
|---|---|---|---|
| **Option 1 (Recommended): Encrypted Local Disk + Nightly Encrypted Drive Backup** | Encrypt each passport buffer with **AES-256-GCM** (unique random 12-byte IV + auth tag per file) using a 32-byte master key `CHECKIN_MEDIA_KEY` in `.env.local`. Write to `/opt/str-v1.5/data/passports-enc/<res_id>/<uuid>.enc` (`chmod 600`). Include in existing nightly `STR-V15-Backups/` backup. | Zero external API latency/failure during guest submit; works offline from Google Drive; true encryption at rest; zero third-party vendor; trivial 3-year auto-deletion. | Consumes VM disk (~300 KB/guest × 2,000 guests/yr ≈ ~1.8 GB over 3 years — easily fits on 30 GB boot disk, must monitor disk free space). |
| **Option 2: Google Apps Script → Google Drive (PIER6 Pattern)** | POST base64 to Apps Script Web App writing plain `.jpg`/`.pdf` to personal Google Drive. | Easy manual browsing in Google Drive. | Unencrypted at rest in personal Drive; brittle Apps Script timeouts/50 MB limits; no automated 3-year purge; awkward to proxy into STR V1.6 UI. |
| **Option 3: Cloudflare R2 Private Bucket** | Upload encrypted blobs to private R2 bucket via S3 API. | Unlimited cheap storage; off-VM. | Adds new R2 bucket/credential dependency and network failure mode. |

### Upload Pipeline & Hardening
1. **No Camera Lock (`capture` omitted):** `<input type="file" accept="image/*,application/pdf" />` lets iOS/Android open the native picker (*Photo Library*, *Take Photo*, *Choose Files*).
2. **Client-Side Image Normalization (Solves iOS HEIC & 12 MB Photos):**
   - For any image file: decode via `createImageBitmap` / `<img>`, draw to `<canvas>` capped at **1600px max edge**, re-encode as `image/jpeg` at quality `0.82` (~150–400 KB). Strips EXIF GPS metadata automatically!
   - For PDF files: pass through directly with strict **8 MB max** client & server cap.
3. **Upload Architecture (Solves Multi-Guest Payload Timeouts):**
   - Upload each passport individually via `POST /api/public/checkin/upload` (`multipart/form-data`) returning an opaque temporary `uploadId` bound to that reservation's check-in token.
   - Final `POST /api/public/checkin/submit` sends only lightweight JSON + `uploadId[]` references — prevents 4-guest base64 mega-payloads from timing out on mobile networks!
   - Uncommitted orphan uploads older than 2 hours are swept automatically.
4. **Server-Side File Verification:**
   - Validate **magic bytes** (`FF D8 FF` JPEG, `89 50 4E 47` PNG, `52 49 46 46 ... 57 45 42 50` WebP, `25 50 44 46` PDF) — never trust client `Content-Type` or filename.
   - Reject SVG, HTML, scripts, zip, or > 8 MB files.
5. **Security Headers on `checkin.hokkaidoseasons.com`:**
   - `Referrer-Policy: no-referrer` (critical so `/c/<token>` never leaks via `Referer` headers to external resources/fonts!).
   - `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, strict `Content-Security-Policy`, `Cache-Control: no-store` on all API & passport responses.
   - **Self-host fonts** (or system fonts fallback) on check-in pages so zero third-party Google Fonts requests receive client IPs or referrers.
6. **Authenticated Passport Viewing in `str-v1.6`:**
   - `GET /api/checkins/[reservationId]/passport/[guestId]`:
     - Requires valid `str-v1.6` session (`owner` or `manager` assigned to that `property_id`; **`cleaner` role strictly denied 403**).
     - Decrypts in memory, streams with `Content-Disposition: inline`, `Cache-Control: no-store, private`, `X-Content-Type-Options: nosniff`.
     - Writes an immutable entry to `audit_log` (`action: 'view_passport'`, `actor`, `reservation_id`, `guest_id`, `timestamp`).

---

## 7. Database Schema (Zero Pollution of Existing Tables)

Three isolated tables added via a single clean SQLite migration (existing `reservations` table remains untouched — status is joined/indexed cleanly):

```sql
-- 1. Forwardable access tokens (1 active token per reservation)
CREATE TABLE IF NOT EXISTS checkin_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reservation_id INTEGER NOT NULL UNIQUE REFERENCES reservations(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,          -- SHA-256 hex of raw URL token
  token_enc TEXT NOT NULL,                  -- AES-256-GCM encrypted raw token (so host can re-copy same URL)
  expires_at TEXT NOT NULL,                 -- checkout + 3 days (ISO UTC)
  revoked_at TEXT,                          -- set on cancellation or manual revoke
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 2. Submission header (1 latest active submission per reservation, versioned on resubmit)
CREATE TABLE IF NOT EXISTS checkin_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reservation_id INTEGER NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  version INTEGER NOT NULL DEFAULT 1,
  is_latest INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'submitted' CHECK(status IN ('submitted', 'verified', 'reopened')),
  locale TEXT NOT NULL DEFAULT 'en',
  reported_guest_count INTEGER NOT NULL,
  consent_version TEXT NOT NULL DEFAULT 'v1',
  consent_accepted_at TEXT NOT NULL,
  submitted_ip_hash TEXT,                   -- SHA-256(ip + daily_salt) for abuse audit without storing raw IP
  submitted_at TEXT NOT NULL DEFAULT (datetime('now')),
  verified_by TEXT,
  verified_at TEXT,
  retain_until TEXT NOT NULL,               -- checkout + 1095 days (YYYY-MM-DD)
  purged_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_checkin_sub_res ON checkin_submissions(reservation_id, is_latest);
CREATE INDEX IF NOT EXISTS idx_checkin_sub_retain ON checkin_submissions(retain_until, purged_at);

-- 3. Individual guest rows linked to a submission
CREATE TABLE IF NOT EXISTS checkin_guests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id INTEGER NOT NULL REFERENCES checkin_submissions(id) ON DELETE CASCADE,
  guest_index INTEGER NOT NULL,
  residency TEXT NOT NULL CHECK(residency IN ('jp_resident', 'overseas')),
  full_name TEXT NOT NULL,
  address TEXT NOT NULL,
  occupation TEXT NOT NULL,
  contact TEXT,
  nationality TEXT NOT NULL,
  passport_no TEXT,
  passport_file_path TEXT,                  -- relative path under data/passports-enc/ (AES-256-GCM)
  passport_mime TEXT,                       -- image/jpeg | image/png | image/webp | application/pdf
  passport_size_bytes INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_checkin_guests_sub ON checkin_guests(submission_id);

-- 4. Short-lived staged uploads before final submit
CREATE TABLE IF NOT EXISTS checkin_temp_uploads (
  id TEXT PRIMARY KEY,                      -- random UUID
  reservation_id INTEGER NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  file_path TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
```

---

## 8. Integration with `str-v1.6` UI & Workflows

Following `GEMINI.md` cockpit rules (**progressive disclosure — zero clutter on main screen**):

1. **Reservation Pane (Right Panel of `MessagesView`):**
   - Adds one compact row (between `Guests` and `Phone`, or inside the status bar):
     - **Status Pill:** `Not Started` (grey) · `Submitted 4/4` (amber dot) · `Verified` (green dot).
     - **2 tiny icon/pill actions:** `Copy Link` (copies `https://checkin.hokkaidoseasons.com/c/<token>`) and `View` (opens Check-In Inspector modal).
2. **Check-In Inspector Modal (On Click):**
   - Displays all submitted guests in a clean table (Name, Residency, Occupation, Address, Contact, Nationality, Passport No).
   - Displays passport thumbnails (lazy-loaded via authenticated proxy; click to enlarge / rotate / open PDF).
   - Flags any mismatch if `reported_guest_count !== (adults + children)` with a 1-click **"Sync Actual Guests (`act_ttl`)"** button.
   - Primary actions:
     - **Verify Check-In:** Marks submission `verified`, locks public link against further edits, and optionally marks `ID_Chk` / `ID_Remind` stages `Skip` and prepares `ID_Ok` message.
     - **Re-open for Guest:** Unlocks link if a passport photo was blurry so the guest can re-submit without generating a broken duplicate.
     - **Export Guest Register (CSV/PDF):** For municipal / public health center inspection (Ryokan-gyo / Minpaku audit).
3. **Template Variable (`{{checkin_url}}`):**
   - Automatically resolved in `renderTemplateForReservation` so host can include `{{checkin_url}}` in `R_Cfm`, `ID_Chk`, and `ID_Remind` templates.
4. **Real-Time Alerts:**
   - On submission, emits an SSE event (`checkin_submitted`) so `MessagesView` updates the status pill immediately, adds a `Home` feed item, and sends 1 concise email via existing Cloudflare Email Sending (`info@hokkaidoseasons.com` → `hokkaidoseasons@gmail.com`).
5. **Coexistence with PIER6 Lobby Kiosk (`pier6.hokkaidoseasons.com`):**
   - Unchanged and untouched during rollout. If a PIER6 guest completes pre-arrival online check-in, host marks `Verified` in `str-v1.6` and does not need to direct them to the lobby iPad. *(Optional Phase 4: mirror verified PIER6 check-ins to Google Sheet `Checkin Data` if still needed for legacy audit.)*

---

## 9. Guest UX & Design (`checkin.hokkaidoseasons.com`)

- **Visual Identity:** Reuses PIER6 warm hospitality palette (`#F7F5F0` paper, `#FFFFFF` card, `#1B365D` harbor navy, `#A97142` cedar accent, `#E2DCD1` hairline border), adapted **100% mobile-first** (single-column stacked layout on phones, max-width `640px` centered card on desktop, normal scrolling, pinch-zoom enabled for accessibility).
- **5 Languages:** Static TypeScript dictionary (`en`, `ja`, `zh-TW`, `zh-CN`, `ko`) with auto-detection from `reservation.guest_lang` (or browser `Accept-Language` on fallback screen) + top-right switcher.
- **4-Step Flow:**
  1. **Welcome:** Brand header (`Hokkaido Seasons` + Property Name), dates & guest count, 5-language switcher, emergency phone. *(Or Reservation No + Check-in Date lookup if arriving at root `/`.)*
  2. **Guest Details:** Accordion/cards for Guest 1..N. Each guest independently toggles **Japanese Resident** vs **Overseas Visitor**. Overseas guests see a clean **Upload Passport Photo / PDF** button with instant preview + client-side compression progress.
  3. **Review & Consent:** Single-page summary of all guests + passport thumbnails + APPI Privacy & House Rules consent checkbox + **Edit** / **Submit Check-In**.
  4. **Complete:** Thank-you screen confirming check-in received and stating check-in / door access instructions will be sent via their booking platform message (Airbnb / Booking.com).

---

## 10. Implementation Phases

| Phase | Scope | Exit Criteria |
|---|---|---|
| **Phase 1: Core Backend & Security** | DB migration (4 tables), AES-256-GCM passport crypto helper, token service, magic-byte upload validator, public API routes (`/session`, `/lookup`, `/upload`, `/submit`), authenticated host API routes (`/api/checkins/[resId]`, `/passport/[guestId]`, `/verify`, `/reopen`), `{{checkin_url}}` template var, 3-year purge job. | Unit + security tests pass (`npm test` + `npm run build`). |
| **Phase 2: Public Mobile-First UI & Ingress** | `middleware.ts` host isolation for `checkin.hokkaidoseasons.com`, 5-language mobile-first UI (`/c/[token]` + `/` fallback), client-side `<canvas>` HEIC/JPEG compression, Cloudflare DNS CNAME + Tunnel ingress rule + Cloudflare WAF rate limit. | Live test on iPhone Safari + Android Chrome across all 5 languages. |
| **Phase 3: STR V1.6 Host Integration** | Reservation pane status pill + Copy Link + Check-In Inspector modal (table, zoomable passport viewer, Verify/Re-open, `act_ttl` sync, audit logging, Cloudflare email alert + Home feed item). | End-to-end host workflow verified without altering existing layout. |
| **Phase 4: Hardening & Multi-Property Rollout** | Test on 1 pilot property (e.g., Tokinoma or Shirakaba), verify Airbnb & Booking.com link delivery, then enable `{{checkin_url}}` across Furano & Otaru templates, and verify manager-scoped isolation before Mar 2027 Sapporo rollout. | Zero link blocking, zero PII leaks, verified backup/restore of encrypted passports. |

---

## 11. Comprehensive Testing & Verification Matrix

1. **Security & Privacy Penetration Tests (Automated + Manual):**
   - `Host: checkin.hokkaidoseasons.com` requesting `/`, `/login`, `/api/reservations`, `/api/settings` → strictly `404`.
   - Expired token (`checkout + 4 days`), cancelled booking token, or random token → `410` / `404` with zero PII.
   - Re-opening `/c/<token>` *after* submission or verification → **zero PII returned** (only confirmation status).
   - Upload spoofed `.jpg` containing `<script>` or `.svg` or 12 MB PDF → rejected `400`/`413`.
   - `cleaner` role or Sapporo `manager` requesting Furano guest's passport endpoint → strictly `403`.
   - Verify `audit_log` records every passport view and every verification/reopen action.
   - Verify raw passport files on disk are unreadable ciphertext (AES-256-GCM) and never served from `public/`.
2. **Real-Device Mobile Matrix:**
   - iPhone Safari: 10 MB HEIC photo from Photo Library + live Take Photo + Files PDF.
   - Android Chrome: Camera photo + PDF upload + flaky 4G retry.
   - Mixed-nationality group (e.g., 1 Japanese resident + 2 Overseas visitors + 1 child without phone/email).
   - Double-tap Submit button → idempotent, no duplicate submissions.
3. **Compliance & Data Lifecycle Tests:**
   - All mandatory fields enforced (`occupation`, `address`, `nationality`, `passport_no`, `passport_file`, `consent`).
   - 3-year purge job deletes encrypted files + anonymizes PII for stays past `retain_until`, while leaving active/recent stays intact.
4. **Operational & Performance Tests on `str-v15-vm`:**
   - Memory RSS during 4 simultaneous 8 MB uploads stays safely within VM RAM limits.
   - Nightly backup script includes `/opt/str-v1.5/data/passports-enc/` and restore test decrypts cleanly.

---

## 12. Specific Design Tensions & Open Questions for Reviewer to Stress-Test

1. **Shared Process (Option A) vs. Separate Process (Option B) vs. Cloudflare Worker + R2 (Option C):** Is Option A's shared Next.js process on a small GCP Always Free VM an acceptable security/DoS trade-off, or is Cloudflare Worker + R2 materially safer and cheaper to operate?
2. **OTA Link Blocking (Airbnb / Booking.com):** How should we handle OTAs stripping `https://checkin.hokkaidoseasons.com/c/<token>`? Is the fallback (`checkin.hokkaidoseasons.com` + Reservation No + Check-in Date) frictionless enough, or should we also support a short 6-char check-in code?
3. **Storing `token_enc` (Re-copyable URL) vs. One-Way Hash Only:** Storing AES-GCM encrypted tokens lets the host click "Copy Link" repeatedly without breaking links already sent to the guest. Does that introduce any unacceptable risk if the DB + key are compromised together?
4. **Passport Storage on VM Disk vs. R2:** Is encrypted local disk + nightly Google Drive backup (Option 1) robust enough for 3-year statutory retention, or is disk-full / backup-bloat risk too high?
5. **Occupation Field UX vs. Japan Law:** Does making `occupation` mandatory cause drop-offs on mobile? Should we use quick-tap chips (`Company Employee`, `Self-Employed`, `Student`, `Retired`, `Homemaker`, `Other`) to keep mobile friction near zero?
6. **Child / Companion Handling:** Should companions (especially children) have optional `contact` (inheriting lead guest's contact) while still requiring `full_name`, `address`, `occupation` (e.g., `Student` / `Child`), and passport for overseas minors?
7. **Re-submission & Concurrency Edge Cases:** What if a guest submits from their phone, realizes they made a typo 2 minutes later (before host verifies), and re-opens the link? Should we allow a clean "Submit Updated Info" (without displaying old PII!) or require host to click "Re-open"?
