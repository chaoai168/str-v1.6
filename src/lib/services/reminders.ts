import type { DatabaseSync } from 'node:sqlite';
import { recordAudit } from '../db';
import { emitAppEvent } from './events';

const DEFAULT_CF_ACCOUNT_ID = '12d7daf4d335851b5a43183abbef3c8b';
const DEFAULT_REMINDER_FROM = 'info@hokkaidoseasons.com';
const DEFAULT_REMINDER_TO = 'hokkaidoseasons@gmail.com';
const JST_OFFSET_MS = 9 * 3_600_000;
const CF_EMAIL_TIMEOUT_MS = 20_000;

export const REMINDER_JST_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

export interface CloudflareEmailPayload {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface ProcessRemindersDeps {
  sendEmail?: (payload: CloudflareEmailPayload) => Promise<{ messageId: string }>;
  nowMs?: number;
}

const inFlightReminderIds = new Set<number>();

export function formatNowJstMinute(nowMs = Date.now()): string {
  return new Date(nowMs + JST_OFFSET_MS).toISOString().slice(0, 16);
}

export function isCloudflareEmailConfigured(): boolean {
  return Boolean((process.env.CF_EMAIL_SENDING_TOKEN || '').trim());
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Sends a transactional reminder email via Cloudflare Email Service REST API.
 * Uses only the scoped `CF_EMAIL_SENDING_TOKEN` (Account -> Email Sending: Edit).
 */
export async function sendCloudflareReminderEmail(
  payload: CloudflareEmailPayload
): Promise<{ messageId: string }> {
  const token = (process.env.CF_EMAIL_SENDING_TOKEN || '').trim();
  if (!token) {
    throw new Error('CF_EMAIL_SENDING_TOKEN is not configured on this server.');
  }
  const accountId = (process.env.CF_ACCOUNT_ID || DEFAULT_CF_ACCOUNT_ID).trim();
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/email/sending/send`;

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: payload.from,
      to: payload.to,
      subject: payload.subject,
      text: payload.text,
      html: payload.html,
    }),
    signal: AbortSignal.timeout(CF_EMAIL_TIMEOUT_MS),
  });

  const json = (await res.json().catch(() => null)) as {
    success?: boolean;
    errors?: Array<{ message?: string; code?: number }>;
    result?: { message_id?: string };
  } | null;

  if (!res.ok || !json?.success) {
    const errMsg =
      json?.errors?.map((e) => e.message || String(e.code || '')).filter(Boolean).join('; ') ||
      `HTTP ${res.status}`;
    throw new Error(`Cloudflare email send failed: ${errMsg}`);
  }

  return { messageId: json.result?.message_id || 'ok' };
}

const MAX_REMINDER_RETRIES = 5;
const REMINDER_BACKOFF_MS = [5 * 60_000, 15 * 60_000, 30 * 60_000, 60 * 60_000, 120 * 60_000];
const reminderRetryState = new Map<string, { attempts: number; nextRetryAtMs: number }>();

export function resetReminderRetryStateForTest(): void {
  reminderRetryState.clear();
}

/**
 * Delivers any due reservation reminders (`reminder_at_jst <= nowJst` and `reminder_sent_at IS NULL`).
 * Safe to invoke on the 3-minute background poll loop; deduplicated in-flight per reservation ID.
 */
export async function processDueReservationReminders(
  db: DatabaseSync,
  deps: ProcessRemindersDeps = {}
): Promise<number> {
  if (!deps.sendEmail && !isCloudflareEmailConfigured()) {
    return 0;
  }

  const nowMs = deps.nowMs ?? Date.now();
  const nowJst = formatNowJstMinute(nowMs);
  const sendFn = deps.sendEmail ?? sendCloudflareReminderEmail;
  const fromAddr = (process.env.REMINDER_EMAIL_FROM || DEFAULT_REMINDER_FROM).trim();
  const toAddr = (process.env.REMINDER_EMAIL_TO || DEFAULT_REMINDER_TO).trim();

  const dueRows = db
    .prepare(
      `SELECT r.id, r.property_id, r.reservation_no, r.ota, r.checkin, r.checkout,
              r.guest_first, r.guest_last, r.manual_notes, r.reminder_at_jst,
              p.name_en AS property_name
       FROM reservations r
       JOIN properties p ON p.id = r.property_id
       WHERE r.reminder_at_jst IS NOT NULL
         AND r.reminder_sent_at IS NULL
         AND r.reminder_at_jst <= ?
       ORDER BY r.reminder_at_jst ASC, r.id ASC
       LIMIT 20`
    )
    .all(nowJst) as Array<{
    id: number;
    property_id: number;
    reservation_no: string;
    ota: string;
    checkin: string;
    checkout: string;
    guest_first: string | null;
    guest_last: string | null;
    manual_notes: string | null;
    reminder_at_jst: string;
    property_name: string;
  }>;

  let sentCount = 0;

  for (const row of dueRows) {
    if (inFlightReminderIds.has(row.id)) continue;
    const retryKey = `${row.id}:${row.reminder_at_jst}`;
    const retryInfo = reminderRetryState.get(retryKey);
    if (retryInfo && (retryInfo.attempts >= MAX_REMINDER_RETRIES || nowMs < retryInfo.nextRetryAtMs)) {
      continue;
    }
    inFlightReminderIds.add(row.id);

    try {
      const guestName = `${row.guest_first || ''} ${row.guest_last || ''}`.trim() || row.reservation_no;
      const noteText = (row.manual_notes || '').trim() || '(No note text entered)';
      const reminderLabel = `${row.reminder_at_jst.replace('T', ' ')} JST`;
      const subject = `[Reminder] ${row.property_name} · ${guestName} (${row.checkin})`;

      const text = [
        `Reservation Reminder (${reminderLabel})`,
        ``,
        `Note:`,
        noteText,
        ``,
        `---`,
        `Property: ${row.property_name}`,
        `Guest: ${guestName}`,
        `Stay: ${row.checkin} → ${row.checkout}`,
        `Booking: ${row.reservation_no} (${row.ota})`,
      ].join('\n');

      const html = `
        <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:560px;color:#111827;line-height:1.5;">
          <p style="margin:0 0 12px;font-size:12px;color:#6b7280;">Reservation Reminder · ${escapeHtml(reminderLabel)}</p>
          <div style="padding:14px 16px;border-radius:10px;background:#f8fafc;border:1px solid #e2e8f0;white-space:pre-wrap;font-size:14px;margin-bottom:16px;">${escapeHtml(noteText)}</div>
          <table style="font-size:13px;color:#374151;border-collapse:collapse;">
            <tr><td style="padding:2px 12px 2px 0;color:#6b7280;">Property</td><td><strong>${escapeHtml(row.property_name)}</strong></td></tr>
            <tr><td style="padding:2px 12px 2px 0;color:#6b7280;">Guest</td><td>${escapeHtml(guestName)}</td></tr>
            <tr><td style="padding:2px 12px 2px 0;color:#6b7280;">Stay</td><td>${escapeHtml(row.checkin)} → ${escapeHtml(row.checkout)}</td></tr>
            <tr><td style="padding:2px 12px 2px 0;color:#6b7280;">Booking</td><td>${escapeHtml(row.reservation_no)} (${escapeHtml(row.ota)})</td></tr>
          </table>
        </div>
      `.trim();

      const { messageId } = await sendFn({
        from: fromAddr,
        to: toAddr,
        subject,
        text,
        html,
      });

      reminderRetryState.delete(retryKey);
      const sentAt = new Date(nowMs).toISOString();
      // Only mark sent if reminder_at_jst hasn't been changed mid-flight
      db.prepare(
        `UPDATE reservations
         SET reminder_sent_at = ?, reminder_error = NULL
         WHERE id = ? AND reminder_at_jst = ?`
      ).run(sentAt, row.id, row.reminder_at_jst);

      recordAudit(db, 'reminder-scheduler', 'send_reservation_reminder', 'reservation', row.id, null, {
        to: toAddr,
        reminderAtJst: row.reminder_at_jst,
        messageId,
      });
      emitAppEvent({ type: 'reservation_updated', reservationId: row.id, propertyId: row.property_id });
      sentCount++;
    } catch (err) {
      const prevAttempts = reminderRetryState.get(retryKey)?.attempts ?? 0;
      const attempts = prevAttempts + 1;
      const backoffMs = REMINDER_BACKOFF_MS[Math.min(attempts - 1, REMINDER_BACKOFF_MS.length - 1)];
      reminderRetryState.set(retryKey, { attempts, nextRetryAtMs: nowMs + backoffMs });
      const rawMsg = (err instanceof Error ? err.message : String(err)).slice(0, 170);
      const msg = attempts >= MAX_REMINDER_RETRIES ? `${rawMsg} (paused after ${attempts} attempts)` : rawMsg;
      db.prepare(
        `UPDATE reservations
         SET reminder_error = ?
         WHERE id = ? AND reminder_at_jst = ? AND reminder_sent_at IS NULL`
      ).run(msg, row.id, row.reminder_at_jst);
      emitAppEvent({ type: 'reservation_updated', reservationId: row.id, propertyId: row.property_id });
    } finally {
      inFlightReminderIds.delete(row.id);
    }
  }

  return sentCount;
}
