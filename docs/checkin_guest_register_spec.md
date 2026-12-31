# Spec: Reports → Guest Register (3-Year Past Check-In & Passport Viewer)

- **Repo:** `chaoai168/str-v1.6`
- **Target Surface:** `ops.hokkaidoseasons.com` → **Reports** tab → 3rd sub-tab **`Guest Register`** (next to `Financial` and `Tax`)
- **Status:** Draft Spec for Architecture & Security Review (no code written yet)
- **Baseline:** Live `str-v1.6` (`main` @ `f10637e`), GCP `e2-micro` (1 GB RAM), SQLite (`str-unified.sqlite`), Cloudflare R2 (`str-passports-private`), AES-256-GCM encrypted PII columns.

---

## 1. Problem Statement & Business Goal

Once a guest checks out and housekeeping is marked `Done`, the reservation leaves **Inbox** to keep active operations fast and clutter-free. However:

1. Under Japan's **Hotel Business Act (Ryokan-gyo Law) Art. 6**, guest registers and overseas passport copies must be retained and inspectable for **3 years** (`retain_until = checkout + 3 calendar years + 30 days`).
2. Currently, **Download CSV** (`/api/reports/checkin-register`) exports past text rows, **but there is no UI screen** to search checked-out guests, inspect their submitted details, edit typos, or **preview/download their passport photos or PDFs** once they disappear from Inbox.
3. Furthermore, existing host endpoints (`/api/reservations/[id]/checkin/*`) require a live `reservation_id`. If a Beds24 booking is later removed (`checkin_submissions.reservation_id` becomes `NULL` via `ON DELETE SET NULL`), those statutory records would be unreachable via reservation-keyed routes.

**Goal:** Add a clean, 1-screen **`Guest Register`** sub-tab inside **Reports** keyed by `submission_id` so the owner (and authorized managers) can search, filter, view, edit, verify, export CSV, and preview/download passports for **all past and present** check-in submissions across the entire 3-year retention window.

---

## 2. User Experience & 1-Screen Cockpit Layout

Follows the permanent cockpit design standard (1-screen, visual signals on surface, progressive disclosure behind tap/click, zero clutter added to Inbox):

### 2.1 Navigation Placement
- **Reports** tab sub-tab bar: `[ Financial ]` `[ Tax ]` **`[ Guest Register ]`**
  - Tab is hidden for `cleaner` role (only visible to `owner` and non-cleaner managers).

### 2.2 Filter Bar (Single Compact Row)
1. **Property dropdown:** `All Properties (14)` (default) or any single property the user has access to.
2. **Date range:** `From` (`YYYY-MM-DD`) and `To` (`YYYY-MM-DD`) filtering by `checkin_date` (default: blank = all retained records, newest `checkin_date` first; quick presets optional or plain date inputs).
3. **Status filter:** `All` · `Submitted` · `Verified`.
4. **Search input:** Searches `reservation_no` (exact/substring) and decrypted guest `full_name` (case-insensitive substring).
5. **Right-aligned action:** **`Download CSV`** button calling `/api/reports/checkin-register` with the active `propertyId`, `from`, `to` filters.

### 2.3 Compact Table (Paginated, 50 Rows/Page)
| Column | Content |
|---|---|
| **Property** | `property_name` (truncated with full `title` hover tooltip) |
| **Stay** | `checkin_date → checkout_date` |
| **Booking #** | `reservation_no` (monospace) |
| **Guests** | Lead guest name + count if >1 (e.g. `Alex Tan (+2)`) |
| **Passports** | `2/2` (uploaded / required) or `—` (if all Japan residents) |
| **Status** | Green dot `Verified` or Amber dot `Submitted` |
| **Retain Until** | `YYYY-MM-DD` |

- Clicking any row opens the **Guest Check-In Register Modal** (progressive disclosure) showing:
  - Full decrypted guest cards (`Full Name`, `Residency`, `Address`, `Contact`).
  - **Preview Passport Photo** (inline zoom modal for images) + **Download** link for images, or **Download Passport PDF** (`attachment` only, never inline) for PDFs.
  - **`Edit` / `Save`** button left of **`Verify`** (identical behavior to Inbox check-in modal; green `Verified` badge after verification, no `Reopen`).
  - Works seamlessly even if `reservation_id IS NULL` (archived/deleted reservation snapshot).

---

## 3. Data & API Architecture (Keyed by `submissionId`)

### 3.1 Why `submissionId` Instead of `reservationId`
- `checkin_submissions` already snapshots `property_id`, `property_code`, `property_name`, `permit_no`, `reservation_no`, `checkin_date`, `checkout_date`, `status`, `retain_until`, `purged_at`.
- Keying all Guest Register endpoints by `submissionId` guarantees 3-year accessibility even if a reservation row is deleted or re-imported (`reservation_id IS NULL`).
- Only `is_latest = 1 AND purged_at IS NULL` rows are returned.

### 3.2 New Backend Endpoints (Host-Authenticated Only)

All 3 routes sit under `/api/reports/checkin-register/` (automatically blocked on `checkin.hokkaidoseasons.com` by both Cloudflare WAF and `src/middleware.ts`).

| Endpoint | Method | Purpose |
|---|---|---|
| `/api/reports/checkin-register/list` | `GET` | Paginated list of retained submissions (`propertyId`, `from`, `to`, `status`, `q`, `page`, `pageSize=50`). Returns summary rows only (no addresses/contacts in list payload). |
| `/api/reports/checkin-register/[submissionId]` | `GET` | Full decrypted guest details + passport metadata for one submission. Logs `checkin_viewed` in `audit_log`. |
| `/api/reports/checkin-register/[submissionId]` | `POST` | Host actions: `action: 'verify'` or `action: 'update_guests'` (reuses existing encryption/validation logic, keyed by `submissionId`). |
| `/api/reports/checkin-register/[submissionId]/passport/[guestId]` | `GET` | Streams decrypted/private passport image or PDF from Cloudflare R2. Logs `checkin_passport_viewed` in `audit_log`. |

*(Existing `/api/reports/checkin-register` `GET` CSV export remains untouched and gains optional `status` filter if needed.)*

---

## 4. Search & Performance Design (1 GB `e2-micro` VM Safe)

- **No full-table downloads or polling loops:** Data loads only when the user opens `Reports → Guest Register` or changes filters.
- **Scale math:** ~100 guests/month → ~1,500–2,000 submissions (~3,600 guests) over a rolling 3-year window.
- **Fast path (`q` empty):**
  - Pure SQL filter on `is_latest = 1 AND purged_at IS NULL` + optional `property_id`, `checkin_date >= from`, `checkin_date <= to`, `status`, ordered by `checkin_date DESC, id DESC`, `LIMIT 50 OFFSET ?`.
  - Decrypts `full_name_enc` **only for the 50 displayed rows** (< 2 ms CPU, negligible RAM).
- **Search path (`q` non-empty):**
  - Applies SQL filters (`property_id`, `from`, `to`, `status`) first.
  - Fetches matching submissions + guest `full_name_enc` (hard cap safety limit e.g. 3,000 submissions), matches case-insensitively against `reservation_no` or decrypted guest `full_name`, then slices the requested page (50 rows).
  - Node.js native OpenSSL AES-256-GCM decrypts ~3,600 short strings in ~15–25 ms with zero extra DB columns or search-index PII leakage.
- **Zero schema migration required** (existing `checkin_submissions` and `checkin_guests` tables already contain every needed column and index; optionally add `CREATE INDEX IF NOT EXISTS idx_checkin_sub_register ON checkin_submissions(checkin_date DESC, id DESC) WHERE is_latest = 1 AND purged_at IS NULL` in migration v23 if desired).

---

## 5. Security, Privacy & Access Control

1. **Strict Role Gate (every endpoint):**
   - `requireRequestUser()` required.
   - `if (user.role === 'cleaner') return 403` on **all** routes (`list`, `detail`, `POST`, `passport`, `CSV`).
2. **Strict Property Scoping (no empty-array leak):**
   - `owner`: sees all properties, including orphaned rows where `property_id IS NULL`.
   - Non-owner manager: `getAllowedPropertyIds(user)`:
     - If `allowedPropertyIds.length === 0` → immediately return empty list `{ items: [], total: 0 }` (on `list`) or `403 Forbidden` (on `detail` / `POST` / `passport`).
     - Reject any requested `propertyId` not in `allowedPropertyIds` (`403`).
     - Never expose `property_id IS NULL` rows to non-owner managers.
3. **Cross-Submission IDOR Prevention:**
   - `passport/[guestId]` verifies `checkin_guests.id = guestId AND checkin_guests.submission_id = submissionId` AND verifies the submission belongs to an allowed property.
   - `update_guests` verifies every guest `id` belongs to `submissionId`.
4. **Safe Passport Delivery (same hardened headers as Inbox):**
   - `Cache-Control: private, no-store`
   - `X-Content-Type-Options: nosniff`
   - PDFs: `Content-Disposition: attachment; filename="..."` + `Content-Security-Policy: sandbox` (never inline).
   - Images (`image/jpeg`, `image/png`, `image/webp`): `Content-Disposition: inline` (for zoom modal) or `attachment` when `?download=1`.
5. **Audit Trail (Zero PII in logs):**
   - Viewing a submission logs `checkin_viewed` (`submissionId`, `reservationId`).
   - Viewing/downloading a passport logs `checkin_passport_viewed` (`submissionId`, `guestId`).
   - Editing guest details logs `checkin_guests_edited` (`submissionId`, `updatedCount`).
   - Verifying logs `checkin_verified` (`submissionId`).
6. **Data Minimization:**
   - List endpoint returns **only** lead guest display name + guest count (never addresses, phone/email, or R2 keys).
   - Purged records (`purged_at IS NOT NULL`) never appear in the register or passport endpoints.

---

## 6. Shared UI Component Reuse

- Extract the modal body from `src/components/CheckinDrawerModal.tsx` (or add a `submissionId` mode to `CheckinDrawerModal.tsx`) so **Inbox** and **`Reports → Guest Register`** share the exact same:
  - Guest cards + `Edit` / `Save` inputs
  - `Verify` button / green `Verified` badge
  - Passport photo zoom viewer + safe PDF download
  - Dark mode / Dark Reader opaque modal styling
- Zero duplication of modal logic.

---

## 7. Implementation & Verification Plan

### Files to Add / Update
1. `src/lib/services/checkin.ts` — Add `listHostCheckinRegister(...)`, `getHostCheckinSubmissionById(...)`, `verifyCheckinSubmissionById(...)`, `updateHostCheckinGuestsById(...)`, `getHostPassportFileMetaBySubmission(...)` (sharing internal helpers with existing reservation-based functions).
2. `src/app/api/reports/checkin-register/list/route.ts` — Paginated list API.
3. `src/app/api/reports/checkin-register/[submissionId]/route.ts` — `GET` detail + `POST` (`verify`, `update_guests`).
4. `src/app/api/reports/checkin-register/[submissionId]/passport/[guestId]/route.ts` — Hardened R2 passport stream.
5. `src/components/CheckinSubmissionModal.tsx` (shared modal used by both `CheckinDrawerModal.tsx` and `ReportsView.tsx`).
6. `src/components/ReportsView.tsx` — Add 3rd sub-tab `Guest Register` (hidden for `cleaner`).
7. `tests/checkin-register-viewer.test.ts` — Unit & security tests.

### Test Matrix
- **Role & Scope Security:**
  - `cleaner` blocked (`403`) on list, detail, edit, verify, passport.
  - Non-owner with `allowedPropertyIds: []` gets empty list and `403` on detail/passport (no leak).
  - Non-owner with `[propA]` cannot view, edit, verify, or download passport for `propB` or `property_id IS NULL`.
- **Orphaned / Archived Records:**
  - Submission with `reservation_id = NULL` (deleted booking) still appears in list, opens in detail, allows host `Edit`/`Save`/`Verify`, and streams passport from R2.
- **Purged Records:**
  - Submissions with `purged_at IS NOT NULL` are excluded from list, detail (`404`), and passport (`404`).
- **Search & Filters:**
  - Search matches both `reservation_no` and decrypted guest `full_name` (including Japanese/CJK names and secondary companions, not just lead guest).
  - Property, date range, status filters, and pagination (`page`, `pageSize`) return accurate totals.
- **IDOR & Headers:**
  - Cross-submission `guestId` returns `404` on passport download and `400 INVALID_GUEST_ID` on `update_guests`.
  - PDF returns `Content-Disposition: attachment` + `Content-Security-Policy: sandbox`.
- **Regression:** `npm run typecheck && npm test && npm run build` all pass cleanly.

---

## 8. Open Questions for Review Session

1. **Should `list` decrypt all guests' names or only lead guest when `q` is empty?** (Current spec: decrypt only lead guest on `list` when `q` is empty for minimal CPU, and decrypt all guests when `q` is provided so searching a companion's name still finds the booking.)
2. **Should `Guest Register` show `Check-In Link` bar for future/unverified bookings or keep it strictly read/edit/verify/passport?** (Current spec: keep strictly read/edit/verify/passport — links remain in Inbox.)
3. **Any performance, security, or Japan APPI/Ryokan-gyo edge cases missed?**
