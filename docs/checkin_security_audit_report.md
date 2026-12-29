# Security, Japan Legal & Architecture Audit Report (v2 — Simplified \$0 Stack): `checkin.hokkaidoseasons.com`

**Status:** Final Approved Architecture & Pre-Build Audit Checklist  
**Target System:** `checkin.hokkaidoseasons.com` integrated into `chaoai168/str-v1.6` (`ops.hokkaidoseasons.com`)  
**Audited Sources:** `docs/checkin_architecture_briefing.md`, `deploy/gcp/setup-vm.sh`, `src/lib/db/migrations.ts`, `src/app/api/auth/login/route.ts`, `HANDOVER.md`  
**Owner-Confirmed Constraints:**
1. **Simple & Free (\$0/month):** Minimum moving parts and minimum attack surface — no extra servers, no second repo/Worker codebase, no paid KMS.
2. **All 14 Properties on Ryokan-gyo License (`旅館業法`) + Full CCTV Installed:** Local rules do not require face-to-face/video check-in where CCTV is installed.

---

## Executive Summary: The Minimal \$0 Security Architecture

Adding extra servers, workers, or cloud KMS layers creates more secrets, more sync code, and more failure modes for a 14-unit portfolio (~2,000 guests/year). The strongest practical design uses **one codebase (`str-v1.6`) + one free private Cloudflare R2 bucket** inside the Cloudflare account you already operate:

1. **Single App + Cloudflare Front-Door Isolation (\$0):** Keep check-in routes inside `str-v1.6`, but enforce path restrictions **at Cloudflare's edge first** (allowing only `/`, `/c/*`, `/api/public/checkin/*`, and static assets on `checkin.hokkaidoseasons.com`; blocking `/login`, all ops APIs, and `Next-Action` headers before traffic reaches the VM), backed by `middleware.ts` as a second layer.
2. **Direct Browser-to-R2 Presigned Uploads (\$0):** Guest phones upload passport photos/PDFs directly to a **private Cloudflare R2 bucket** (10 GB free tier, \$0 egress) using 5-minute presigned URLs. Passport bytes **never hit the 1 GB VM's RAM, boot disk, or Google Drive backups**. R2 encrypts objects at rest (AES-256-GCM), uses opaque UUID keys (zero guest names in R2), allows zero public URLs, and auto-deletes objects via native lifecycle rule after **3 calendar years + 30 days**.
3. **Encrypted Guest PII in SQLite + Key-Off-Drive Separation (\$0):** Encrypt `full_name`, `address`, `contact`, and `passport_no` using **AES-256-GCM** with a dedicated `CHECKIN_PII_KEY` stored in `/etc/str-v1.5/checkin.env` (`chmod 600`, never inside `/opt/str-v1.5/data/`, never in Git, never uploaded to Google Drive, backed up once offline in the owner's password manager). Nightly Google Drive SQLite backups stay tiny and contain **zero readable guest PII and zero passport images**.
4. **Leaner Ryokan-gyo Legal Form:** Because all 14 units hold Ryokan-gyo licenses (amended Dec 13, 2023) and have CCTV, **drop `occupation` completely**, require `name`, `address`, and `contact` for all guests (including infants), decouple `residency` from `nationality`, and collect passport numbers/copies **only** for overseas non-resident foreign nationals.

```mermaid
flowchart LR
    Guest["Guest Phone (HTTPS / TLS 1.3)"] -->|"1. Request 5-min Presigned URL"| CF["Cloudflare WAF + Tunnel (Public Check-In Paths Only)"]
    CF --> App["str-v1.6 (127.0.0.1:3140)"]
    Guest -->|"2. Direct Upload (Zero VM RAM/Disk)"| R2["Private Cloudflare R2 Bucket (AES-256-GCM, UUID Keys, 3yr+30d Auto-Delete)"]
    App -->|"3. Range 0-15 Magic-Byte Check"| R2
    App -->|"4. Save AES-256-GCM Encrypted PII"| DB["SQLite (No Plaintext PII or Passports)"]
    DB -->|"Nightly Backup (Ciphertext Only, No Key)"| Drive["Google Drive STR-V15-Backups"]
    Host["Host Browser (Cloudflare Access MFA)"] --> App
    App -->|"Audit-Logged Stream (No Inline Raw PDF)"| R2
```

---

## 1. Top 5 Critical Flaws Found in the Original Briefing (Ranked by Impact)

### #1 — Japan Ryokan-gyo Legal Register Bugs & Illegal `ON DELETE CASCADE`
- **Outdated statutory fields:** The Dec 13, 2023 Ryokan-gyo Law Art. 6 amendment **removed `occupation (職業)` and mandated `contact (連絡先)`**. Since all 14 properties are Ryokan-gyo licensed (and CCTV covers arrival verification), keeping `occupation` mandatory adds useless mobile friction while leaving companion `contact` optional risks a statutory gap.
- **Falsifying foreign residents' nationality:** Auto-setting `nationality = "Japan"` for every `jp_resident` (§5) corrupts the legal register for foreign nationals living in Japan (Zairyu Card holders), who are exempt from passport copies *without* being Japanese citizens. Conversely, Japanese citizens residing abroad do not owe passport copies under MHLW rules.
- **Missing infants:** Defaulting guest count to `adults + children` (§5/§8) ignores the `infants` column in `src/lib/db/migrations.ts` even though Japanese law requires every staying guest (including infants) on the guest register.
- **Illegal `ON DELETE CASCADE`:** `checkin_submissions` and `checkin_guests` use `REFERENCES reservations(id) ON DELETE CASCADE` (§7). Any Beds24 re-sync, duplicate merge, or cleanup silently destroys legally mandated 3-year statutory registers and orphans stored passport files.

### #2 — Plaintext Guest PII in SQLite/Drive Backups & Unsafe Inline PDF Viewing
- **Plaintext PII in DB and Google Drive:** The original briefing encrypted only passport files while storing `full_name`, `address`, `contact`, and `passport_no` in plaintext inside `str-unified.sqlite` — which `str-v15-backup.sh` copies unencrypted every night to Google Drive.
- **Key + ciphertext on the same VM without separation:** Storing passports on local disk right next to `CHECKIN_MEDIA_KEY` in `.env.local` weakens Japan APPI Art. 26 breach protection and exposes all historical passports if the VM disk or backup leaks.
- **Single-layer `middleware.ts` isolation:** Relying solely on Next.js `middleware.ts` checking `Host` is fragile (`Host` vs. `X-Forwarded-Host` mismatches, `Next-Action` probes, and middleware bypass regressions). Isolation must be enforced at **Cloudflare's edge first**, with `middleware.ts` as defense-in-depth.
- **Inline PDF XSS against host ops:** Serving untrusted guest-uploaded PDFs with `Content-Disposition: inline` (§6.6) on `ops.hokkaidoseasons.com` risks executing malicious PDF active content/JavaScript inside the host's authenticated browser session.

### #3 — 1 GB VM OOM Crash & Google Drive / GCP Egress Backup Blowup
- **OOM crash risk on `e2-micro`:** `deploy/gcp/setup-vm.sh` confirms `str-v15-vm` has **1 GB RAM** (+ 2 GB swap) running `str-v15` (`MemoryMax=768M`, `--max-old-space-size=512`), `pier6` (second Next.js app), `cloudflared`, and backups. Buffering multipart `formData()` uploads (2–3× file size in RAM) for 4 concurrent 8 MB uploads can breach `768M` and **OOM-kill live `ops.hokkaidoseasons.com`** mid-send.
- **Broken nightly backup math:** `str-v15-backup.sh` uploads full daily snapshots and keeps 30 days. Adding ~1.8 GB of 3-year passports to local disk backups consumes **54 GB on Google Drive** (blowing past the 15 GB free quota in 8 days) and **~54 GB/month GCP egress** (exceeding GCP's 1 GB/month free Premium egress limit).
- **Backup retention leak:** Deleting 3-year-old passports from VM disk while copies linger in Google Drive backups or Drive Trash violates APPI post-retention deletion commitments.

### #4 — Enumerable/Colliding Fallback Auth, Upload Flood DoS & Concurrency Holes
- **Fallback lookup fails security & correctness:** Numeric Booking.com confirmation IDs + predictable Hokkaido peak check-in dates are brute-forceable with rotating IPs. Worse, `reservations.reservation_no` is **not unique** in `migrations.ts` — multi-unit bookings (e.g., PIER6 101 + 103) collide on `(reservation_no, checkin)`.
- **Unbounded storage DoS:** Without per-reservation upload caps, one valid link can stage hundreds of 8 MB files before the 2-hour orphan sweep runs.
- **Race & lifecycle bugs:** No DB partial unique index on `(reservation_id) WHERE is_latest = 1` and no submit idempotency key allow simultaneous submissions from two family phones to corrupt state. Also, **cancelled/no-show bookings** currently keep uploaded passports for 3 years instead of purging within 14–30 days (violating APPI data minimization).

### #5 — OTA Link Stripping & Phishing-Driven Guest Abandonment
- **Silent Booking.com deletion:** Unless `checkin.hokkaidoseasons.com` is manually whitelisted in **every property's** Booking.com Extranet (*Property → Messaging settings → Security settings*, 2FA required), Booking.com strips the URL or blocks `R_Cfm`/`ID_Chk`/`ID_Remind` silently.
- **Guest phishing fear:** Booking.com actively warns travelers never to click external links in property messages. Asking guests to upload passports on an unfamiliar domain without immediate trust anchors (property photo/name, exact stay dates, MHLW Japanese-law notice, "Encrypted · Deleted after 3 years", and "No payment requested") causes high drop-off.

---

## 2. Final Architecture Trade-Off Verdicts (Simple, Free, Minimum Surface)

| Decision | Critique of Alternatives | Final Winner & Why |
|---|---|---|
| **Hosting:** Option A (Shared `str-v1.6`) vs. Option B (Second Node `:3160`) vs. Option C (CF Worker) | **Option B** wastes 150–250 MB RAM on an already tight 1 GB VM while sharing the same OS. **Option C** splits the project into two codebases, two deploy pipelines, and webhook reconciliation — unnecessary operational complexity for 14 units. Plain **Option A** risks VM OOM if files buffer through Node. | **Winner: Hardened Option A (Single `str-v1.6` App + Cloudflare Edge Path Lock + Direct-to-R2 Uploads).** One codebase, zero extra RAM, zero extra servers, **\$0/month**. Cloudflare WAF/Tunnel locks `checkin.*` strictly to check-in paths before hitting the VM, and direct browser-to-R2 presigned uploads keep all passport bytes off the 1 GB VM. |
| **Passport Storage:** Local Disk (1) vs. Apps Script/Drive (2) vs. Cloudflare R2 (3) | **Option 1** risks disk-full crashes, breaks Google Drive's 15 GB limit and GCP's 1 GB/mo egress cap, and leaks passports into Drive backups. **Option 2** is unencrypted, brittle, and un-auditable. | **Winner: Option 3 — Private Cloudflare R2 Bucket (Free Tier).** Inside your existing Cloudflare account (**10 GB free, \$0 egress** — holds ~5× your 3-year volume). Native AES-256-GCM encryption at rest, zero public URLs, opaque UUID keys (no guest names in R2), and automatic 3-year+30d lifecycle deletion. |
| **Token Storage:** `token_enc` vs. One-Way Hash Only | **One-way hash only** breaks previously sent links whenever the host re-copies the URL for `ID_Remind`. **Storing `token_enc`** puts unnecessary encrypted tokens in SQLite backups. | **Winner: Deterministic HMAC-Derived Token (No `token_enc` column).** `HMAC-SHA256(CHECKIN_TOKEN_SECRET, reservation_id + ":" + token_version)` truncated to 192 bits (`base64url`). Infinitely re-copyable without breaking sent links, zero tokens stored in SQLite/backups, instant revocation via `token_version++` or `revoked_at`. |

---

## 3. Demonstrable "Reasonable Effort" Under Japan APPI (Article 23) — \$0 Cost

| Data Asset | Where Stored | Protection & Key Separation | Access Control & Retention |
|---|---|---|---|
| **Passport Photos / PDFs** | Private Cloudflare R2 bucket (`passports/<YYYY-MM>/<uuid>`) | Uploaded directly over TLS 1.3 via 5-min presigned URL; EXIF/GPS stripped client-side; AES-256-GCM at rest in R2; zero public URLs; zero guest PII in object key. | Streamed only via authenticated `ops` route (`Cloudflare Access` MFA + app session). `cleaner` denied 403; `manager` limited to assigned units + active/recent stays. Audit-logged + >15 views/5 min alert. Auto-deleted at **3 calendar years + 30d** (cancelled bookings purged in **14–30d**). |
| **Full Name, Address, Contact, Passport No** | `checkin_guests` in SQLite | **AES-256-GCM field-level encryption** (random 12-byte IV + auth tag) using `CHECKIN_PII_KEY` stored in `/etc/str-v1.5/checkin.env` (`chmod 600`, never in `/opt/str-v1.5/data/`, never in Google Drive, backed up offline in owner's password manager). | Decrypted only on explicit `View` or statutory audit `Export`. Anonymized/wiped on exact same 3-year / 14-day cancellation schedule. |
| **Nightly SQLite Backups** | Google Drive `STR-V15-Backups/` | Contains **zero passport images** and **only encrypted ciphertext** for guest names, addresses, contacts, and passport numbers (decryption key is never on Drive). | Rolling 30-day backups (`--drive-use-trash=false` so expired backups don't linger in Drive Trash). |
| **Governance & Human Controls** | 1-page Privacy Notice & Runbook | Clear APPI purpose/retention notice on check-in form; written "no personal phone/PC downloads" rule for future Mar 2027 managers; viewer-email watermark on passport modal; 1-page Japan PPC 3–5 day breach response checklist. | Reviewed annually; automated monthly purge summary email to owner. |

---

## 4. Mobile Guest UX & OTA Delivery Blind Spots

- **OTA In-App WebViews (Airbnb / Booking.com apps):** Links open inside restricted WebViews where switching to the OS Camera app on Android can kill the tab and wipe typed forms. *Fix:* Save non-sensitive draft progress in `sessionStorage` (cleared on submit), show an "Open in Safari / Chrome" helper banner on in-app WebViews, and use **`SameSite=Lax`** (never `SameSite=Strict`, which drops cookies on cross-app redirects).
- **HEIC & 48 MP iPhone Pro photos:** Non-Safari browsers (Chrome on Windows/Android/macOS) cannot decode `.heic` via `createImageBitmap`, and 48 MP HEIF photos can blow Safari `<canvas>` memory and output a blank black image. *Fix:* Validate non-blank compressed output, show the actual compressed preview before submit, and surface a clear fallback message if a browser cannot decode `.heic`.
- **Glare & blurry passport photos:** Add a 1-line framing cue ("Flat surface, all 4 corners visible, no flash glare") + minimum dimension/size sanity check (`>= 600px`, `>= 30 KB`).
- **Booking.com anti-phishing friction:** Display recognizable trust anchors immediately on Step 1: property photo & name, exact check-in/out dates, official MHLW Japanese-law notice, "Encrypted · Deleted after 3 years", and **"No payment or credit card requested"**.
- **2-minute typo & group friction:** Allow clean self-service resubmission while `status === 'submitted'` (before host marks `verified`), displaying only submitted guest count and masked initials — never previously entered PII.
- **International validation traps:**
  - Allow hyphens, apostrophes, diacritics, CJK characters, and single-word names (`O'Connor`, `Jean-Luc`, `李明`, Indonesian single names).
  - Strip spaces, `+`, `-`, and parentheses from phone numbers *before* checking 7–15 digits.
  - Drop `occupation` completely (not required under post-2023 Ryokan-gyo Law).
  - Include a **"Same as lead guest"** shortcut for companions'/children's `contact` and `address`.
- **Short manual fallback code:** Provide a **6-char Check-In Code** (e.g., `K7P-492`) alongside `{{checkin_url}}` for manual lookup at `checkin.hokkaidoseasons.com` (+ check-in date), preventing both 14-char typos and multi-unit `reservation_no` collisions.
- **Infants included:** Default guest count to `adults + children + infants`.

---

## 5. Missing Edge Cases in the Testing & Verification Plan

- **Edge & Route Isolation:** Spoofed `Host` / `X-Forwarded-Host` headers; `Next-Action` POST probes on `checkin.hokkaidoseasons.com`; verify `/login` and `/api/reservations` return `404`/`403` at **both** Cloudflare WAF and Next.js `middleware.ts`.
- **Presigned Upload & File Security:**
  - Cross-reservation IDOR: Guest A tries to submit Guest B's R2 `uploadId` → strictly `403`.
  - Upload quota DoS: 16th presigned upload within 24h for same reservation → rejected `429`.
  - Malicious files: PDF with `/JavaScript` or `/OpenAction` viewed on `ops` (served `attachment` + `CSP: sandbox`, zero JS execution); spoofed `.jpg` containing `<script>` or `.svg` caught by `Range: bytes=0-15` magic-byte check on submit and immediately deleted from R2; > 8 MB object rejected via `HeadObject` size check and deleted.
- **Log & URL Leak Hygiene:** Verify `audit_log`, systemd logs, and alert emails never record raw tokens, passport numbers, or addresses; verify `/c/<token>` is exchanged for a `SameSite=Lax; HttpOnly; Secure` cookie and stripped from the URL bar via `history.replaceState`.
- **Data Lifecycle & Legal Edge Cases:**
  - **Leap-year math:** Verify `retain_until` uses exact **+3 calendar years + 30d** (not `1095 days`, which is 1 day short across 2028).
  - **Cancelled/no-show purge:** Guest submits passports then cancels → DB PII wiped and R2 objects deleted within 14–30 days.
  - **Modified dates:** Stay extended/moved post-submission → `retain_until` and token `expires_at` recalculate.
  - **Reservation delete/re-sync:** Deleting/re-importing a reservation row leaves `checkin_submissions` intact (with snapshotted property name, permit no, and stay dates).
  - **Google Drive backup check:** Open a nightly `.sqlite.gz` backup from Drive and confirm `checkin_guests` PII columns are unreadable ciphertext and zero passport files exist in Drive.
- **Real-Device & Concurrency Matrix:**
  - Actual **Airbnb iOS/Android** and **Booking.com iOS/Android** in-app WebViews (including camera app backgrounding).
  - Foreign resident in Japan (`jp_resident` + non-Japan nationality) and Japanese citizen living abroad (`non_resident` + Japan nationality).
  - Multi-unit booking sharing one `reservation_no` on `/` fallback.
  - Simultaneous submit from two phones → DB partial unique index prevents duplicate `is_latest = 1`.
  - Burst-view anomaly test (>15 passport views in 5 min emails owner).
  - Disaster recovery drill: restore DB on a test environment with offline `CHECKIN_PII_KEY` + R2 credentials and verify full decrypt + register export.

---

## 6. Exact Changes Required Before Writing Line 1 of Code

1. **Confirm Municipal Register Fields (5-Min Check):** Verify whether Sapporo, Otaru, or Hokkaido (`旅館業法施行細則`) requires any extra register column beyond `name`, `address`, `contact`, `nationality`, `passport_no`, and snapshotted `checkin`/`checkout` dates (e.g., age/gender). Drop `occupation` across all 14 Ryokan-gyo units.
2. **Fix Residency, Nationality & Infants Rules:** Decouple `residency` (`jp_resident` vs. `non_resident`) from `nationality` (never auto-set `"Japan"`). Require passport number + copy **only** for `non_resident` foreign nationals. Default guest count to `adults + children + infants`, with a "Same as lead guest" toggle for companions' `contact` and `address`.
3. **Provision 1 Private Cloudflare R2 Bucket (Free Tier):** Create private bucket (zero public access), configure CORS strictly for `https://checkin.hokkaidoseasons.com` (`PUT` only), add native lifecycle rule auto-deleting `passports/*` after `1,126 days` (3 calendar years + 30d), and create a bucket-scoped R2 API token stored in `/etc/str-v1.5/checkin.env` (`chmod 600`).
4. **Implement Direct Browser-to-R2 Presigned Uploads:** Replace VM multipart upload with `POST /api/public/checkin/upload-url` (5-min presigned `PUT`, opaque UUID key `passports/<YYYY-MM>/<uuid>`, max 15 files / 40 MB per reservation per 24h). On `POST /api/public/checkin/submit`, verify object size (`HeadObject <= 8 MB`) and magic bytes (`Range: bytes=0-15`); immediately delete invalid or uncommitted (>2h) R2 objects.
5. **Encrypt `checkin_guests` PII Columns with Separate Key:** Generate 32-byte `CHECKIN_PII_KEY` in `/etc/str-v1.5/checkin.env` (`chmod 600`, offline backup in password manager, **never** inside `data/` or Google Drive). Encrypt `full_name`, `address`, `contact`, and `passport_no` with AES-256-GCM before SQLite write. Update `str-v15-backup.sh` to pass `--drive-use-trash=false` on `rclone delete`.
6. **Lock Down Cloudflare Edge + `middleware.ts`:** Add a Cloudflare WAF rule on `checkin.hokkaidoseasons.com` blocking all paths outside `/`, `/c/*`, `/api/public/checkin/*`, `/_next/static/*`, and `/favicon.ico`, plus blocking any `Next-Action` header and rate-limiting `/api/public/checkin/*`. Pair with strict `middleware.ts` Host allowlist.
7. **Replace `token_enc` with Deterministic HMAC + Short Fallback Code:** Compute tokens via `HMAC-SHA256(CHECKIN_TOKEN_SECRET, reservation_id + ":" + token_version)`. Exchange `/c/<token>` immediately into a `SameSite=Lax; HttpOnly; Secure` cookie and clear URL via `history.replaceState`. Add a 6-char Check-In Code + check-in date + Cloudflare Turnstile for `/` fallback.
8. **Harden SQLite Schema & Retention Jobs:** Change `checkin_submissions.reservation_id` from `ON DELETE CASCADE` to `ON DELETE SET NULL` and snapshot `property_name`, `permit_no`, `reservation_no`, `checkin_date`, `checkout_date`. Add `UNIQUE(reservation_id) WHERE is_latest = 1`. Use exact **+3 calendar years + 30d** for completed stays, and auto-purge **cancelled/no-show submissions + R2 objects within 14–30 days**.
9. **Harden Host Passport Viewing:** Enforce `owner` or property-scoped `manager` (active/recent window only; `cleaner` strictly `403`), log every view in `audit_log`, alert owner if >15 views in 5 min, overlay viewer email watermark on images, and serve PDFs strictly as `Content-Disposition: attachment` + `Content-Security-Policy: sandbox` (never raw inline PDF on `ops`).
10. **Pre-Configure Booking.com & Trust UI:** Whitelist `checkin.hokkaidoseasons.com` in **all** Booking.com Extranet property security settings before launch, guard `{{checkin_url}}` to render only when `status === 'confirmed'`, and include the in-app WebView helper, MHLW legal notice, and "No payment requested" badge on Step 1.
