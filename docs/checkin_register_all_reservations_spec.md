# Spec: Reports → Register v2 (All Reservations + Check-In & Passport Viewer)

- **Repo:** `chaoai168/str-v1.6`
- **Target Surface:** `ops.hokkaidoseasons.com` → **Reports** → **`Register`** sub-tab
- **Status:** Draft Spec for Architecture & Security Review (no code written yet)
- **Baseline:** Live `str-v1.6` (`main` @ `0273696`), GCP `e2-micro` (1 GB RAM), SQLite (`str-unified.sqlite`), Cloudflare R2 (`str-passports-private`), AES-256-GCM encrypted PII columns.

---

## 1. Problem Statement & Business Goal

In v1 (`0273696`), `Reports → Register` only queries `checkin_submissions`. That means:
- Past reservations whose guests checked in **before** the online check-in system launched, or who sent passports via email/Airbnb/Booking.com instead of the online form, **do not appear in Register**.
- Once those guests check out and leave Inbox, the owner has **no single screen** to look up their full reservation record (OTA, revenue, phone/email, notes, clean status, message history, and check-in/passport status).

**Goal:** Upgrade **`Reports → Register`** into a unified **All-Reservations & Guest Register** viewer so the owner (and authorized managers) can browse, filter, search, and inspect **all details of all past (and present/future) reservations**, regardless of whether online check-in was submitted, while preserving 100% of v1's statutory 3-year check-in & passport security guarantees.

---

## 2. Scope & Record Inclusion Rules

### 2.1 Which Records Appear in `Reports → Register`
A unified query combining:
1. **All live & archived stays in `reservations`** where `r.status IN ('confirmed', 'archived')` (excludes `enquiry` and `cancelled` by default; optional `Cancelled` status filter if desired — see §8), `LEFT JOIN`ed to their latest unpurged non-cancelled `checkin_submissions` row (`s.reservation_id = r.id AND s.is_latest = 1 AND s.purged_at IS NULL AND s.cancelled_detected_at IS NULL`).
2. **Orphaned statutory check-in records** in `checkin_submissions` where `s.reservation_id IS NULL AND s.is_latest = 1 AND s.purged_at IS NULL AND s.cancelled_detected_at IS NULL` (ensures 3-year Japan Ryokan-gyo Law records remain accessible even if a booking row is later deleted from `reservations`).

### 2.2 Scope Filter (`Past` vs `All` vs `Upcoming`)
- Default view: **All** (ordered by `checkin DESC, id DESC`, or optional quick pill `Past` / `All` where `Past` = `checkout < today_jst` so historical stays are 1 click away).
- Existing filters preserved and extended:
  - **Property dropdown:** `All Properties (14)` or single unit.
  - **Date range:** `From` / `To` (`checkin` date).
  - **Check-In Status filter:** `All` · `Verified` · `Submitted` · `No Check-In`.
  - **Search input (350 ms debounce, `AbortController`, `q.length >= 2`):** Matches:
    - Plaintext SQL fields: `reservation_no`, `beds24_ref`, `guest_first || ' ' || guest_last`, `email`, `phone` (fast SQL match first!).
    - Encrypted `checkin_guests.full_name_enc` (only decrypted if plaintext fields didn't already match, so companion names in online check-in are still found!).

---

## 3. UI Layout & Progressive-Disclosure Detail Modal

### 3.1 Compact 1-Screen Table (50 Rows / Page)
| Column | Content |
|---|---|
| **Property** | `property_name` (truncated with full `title` hover tooltip) |
| **Stay** | `checkin → checkout` (`nights`n) |
| **OTA / Booking #** | `ABB` / `BKG` / `DIR` badge + `reservation_no` (monospace) |
| **Guest** | OTA guest name (`guest_first guest_last`) or decrypted lead guest name (for orphan rows), plus guest count (`2A 1C`) |
| **Check-In** | Green dot `Verified`, Amber dot `Submitted`, or Gray dot `No Check-In` |
| **Passports** | `2/2` (if submitted & overseas required) or `—` |
| **Revenue** | `¥payout` (or `—` for orphan rows) |

### 3.2 Progressive-Disclosure Detail Modal (Click Any Row)
Clicking any row opens a single solid-opaque modal (`max-w-3xl`, Dark Mode / Dark Reader safe) with **two clean sections** (or 2 inner tabs: `Details & Check-In` | `Messages`):

1. **Reservation Details Card (when `reservation_id` exists):**
   - **Booking Summary:** Property, OTA, Booking #, Beds24 Ref, Stay Dates (`checkin → checkout`, nights), Status (`confirmed` / `archived`), Clean Status (`Done` / `Schd` / etc.).
   - **Guest & Contact (from OTA):** Full Name, Language, Guests (`adults / children / infants`, `act_ttl` if set), Email, Phone, Country.
   - **Financials:** Payout, Subtotal, Cleaning Fee, Commission, Mgmt Fee, Margin, Actual Cleaning (`act_clean`) *(hidden for non-owner if financial role restriction applies — see §5)*.
   - **Notes & Reminder:** `manual_notes`, `act_note`, `reminder_at_jst` / `reminder_sent_at`.
   - **Stage History:** Compact pills showing sent stages (`R_Cfm`, `ID_Chk`, `ID_Ok`, `CI_Guide`, `CO_Thanks`) with sent dates.
2. **Online Check-In & Passport Section:**
   - **If online check-in was submitted (`submissionId != null`):**
     - Exact existing guest cards (`Full Name`, `Residency`, `Address`, `Contact`).
     - **Preview Passport Photo** (inline zoom modal) + **Download** (`?download=1`), or **Download Passport PDF** (`attachment` + `CSP: sandbox`).
     - **`Edit` / `Save`** (owner-only on verified or past-checkout stays; logs zero-PII `changedFields`) and **`Verify`** button (green `Verified` badge after verify; no `Reopen`).
   - **If online check-in was NOT submitted (`submissionId == null`):**
     - Clean status note: *"No online check-in submitted for this reservation."*
     - For active `confirmed` stays only: optional **`Copy Check-In Link`** button if check-in is configured.
3. **Messages Section (Collapsible / 2nd Tab inside Modal):**
   - Loads conversation messages (`messages` table for `reservation_id`) on demand when expanded/clicked, so past guest conversations (including emailed/messaged passport confirmations) are readable even after leaving Inbox.

---

## 4. API & Data Architecture

### 4.1 Record Identifier
Because a row can be either a `reservation` (with or without a `checkin_submission`) or an orphaned `checkin_submission` (`reservation_id IS NULL`), each row has:
- `recordKey`: `"res:<reservationId>"` or `"sub:<submissionId>"`
- `reservationId: number | null`
- `submissionId: number | null`

### 4.2 Endpoints (Reusing `/api/reports/checkin-register/*`)
All endpoints stay under `/api/reports/checkin-register/` (automatically blocked on `checkin.hokkaidoseasons.com` by Cloudflare WAF + `src/middleware.ts`):

| Endpoint | Method | Purpose |
|---|---|---|
| `/api/reports/checkin-register/list` | `GET` | Unified paginated list (`propertyId`, `from`, `to`, `scope=all\|past`, `checkinStatus=all\|verified\|submitted\|none`, `q`, `page`, `pageSize=50`). Returns reservation summary + check-in status + passport counts. |
| `/api/reports/checkin-register/record` | `GET` | Full details for `?reservationId=X` or `?submissionId=Y`: reservation metadata, financials, notes, stage pills, decrypted check-in guests (if any), and `canEdit`. Logs `checkin_viewed` when check-in PII is returned. |
| `/api/reports/checkin-register/record/messages` | `GET` | Lazy-loaded message thread for `?reservationId=X` (only fetched if user clicks the Messages tab inside the modal). |
| `/api/reports/checkin-register/[submissionId]` | `POST` | Unchanged (`verify` / `update_guests`, emitting `reservation_updated` SSE when linked). |
| `/api/reports/checkin-register/[submissionId]/passport/[guestId]` | `GET` | Unchanged (shared `streamPassportResponse` with sandbox CSP + >15/5min burst alert). |
| `/api/reports/checkin-register` | `GET` | **Statutory CSV export** — stays strictly statutory (`checkin_submissions` with `is_latest = 1 AND purged_at IS NULL AND cancelled_detected_at IS NULL`) so Public Health Center (`保健所`) exports are never polluted by unsubmitted rows. |

---

## 5. Security, Privacy & Performance (1 GB `e2-micro` VM)

1. **Role & Property Scoping (Every Route):**
   - `cleaner` role blocked (`403`) on **all** Register endpoints (`list`, `record`, `messages`, `POST`, `passport`, `CSV`).
   - Non-owner managers: `allowedPropertyIds` strictly enforced (`[]` → empty list / `403`; `property_id IS NULL` orphan rows restricted to `owner` only).
   - **Edit protection:** Only `owner` can edit `verified` or past-checkout check-in guest records (`403 OWNER_ONLY_EDIT` for managers; zero-PII `changedFields` audit log).
2. **Data Minimization in List Payload:**
   - `/list` returns **only** table columns (property, stay dates, OTA, booking #, display guest name, guest counts, check-in status, passport counts, payout).
   - Phone, email, notes, messages, and decrypted check-in addresses/contacts are **never** included in `/list` — loaded only in `/record` or `/record/messages` when clicked.
3. **1 GB VM Performance Guardrails:**
   - **Fast path (`q` empty):** Pure SQL pagination (`LIMIT 50 OFFSET ?`) across `reservations` + orphan `checkin_submissions` using indexes. Zero full-table decrypts (< 2 ms).
   - **Search path (`q.length >= 2`):**
     - First checks plaintext SQL columns (`reservation_no`, `beds24_ref`, `guest_first`, `guest_last`, `email`, `phone`) directly in SQL.
     - Only decrypts `checkin_guests.full_name_enc` for rows that have an active check-in submission and didn't already match plaintext SQL (hard scan cap `10,000` with `truncated: true` banner).
   - **Lazy Messages:** Message history is NOT fetched in `/list` or initial `/record` — only loaded when the user clicks the **Messages** tab inside the modal.
   - **Optional Migration v24 Index:** `CREATE INDEX IF NOT EXISTS idx_res_register_order ON reservations(checkin DESC, id DESC) WHERE status IN ('confirmed', 'archived');` for instant SQL sorting/pagination across 3+ years of bookings.

---

## 6. Verification & Test Plan

- **Inclusion & Completeness:**
  - Confirmed past stays with NO online check-in appear in `/list` (`checkinStatus = 'none'`) and open full reservation details + messages in `/record`.
  - Archived past stays (`status = 'archived'`) appear in `/list` and open cleanly.
  - Confirmed stays WITH online check-in show merged reservation details + decrypted check-in guests + passports + `Edit`/`Save`/`Verify`.
  - Orphaned check-in submissions (`reservation_id IS NULL`) still appear and allow passport download + owner edit.
  - Cancelled & enquiry bookings are excluded by default (and excluded from statutory CSV).
- **Search & Filters:**
  - Search matches OTA guest name (`guest_first`/`guest_last`), `reservation_no`, `email`, `phone`, AND encrypted companion name in `checkin_guests`.
  - `checkinStatus=none` returns only bookings without online check-in; `scope=past` returns only `checkout < today_jst`.
- **RBAC & Security:**
  - `cleaner` gets `403` on `/list`, `/record`, `/record/messages`, `POST`, `passport`.
  - Manager with `allowedPropertyIds: []` gets 0 rows and `403` on detail/messages.
  - Manager scoped to `propA` cannot access `propB` reservation details, messages, or passports, and cannot edit verified/past-checkout check-in records.
  - Statutory CSV remains strictly submitted/verified non-cancelled check-in rows.

---

## 7. Open Questions for Review Session

1. **Include `cancelled` bookings as an optional filter or keep them excluded?** (Default spec: exclude `cancelled` and `enquiry` so Register stays clean for actual stays; could add `Include Cancelled` toggle only if needed.)
2. **Default scope: `Past` stays (`checkout < today`) or `All` stays (newest `checkin` first)?** (Default spec: `All` with a 1-click `Past` / `All` toggle.)
3. **Should non-owner managers see full financial breakdown (`payout`, `commission`, `mgmt_fee`, `margin`) in the Register detail modal, or hide financials for non-owners?**
4. **Any SQL `UNION ALL` indexing, pagination, or security/PII edge cases on our 1 GB VM?**
