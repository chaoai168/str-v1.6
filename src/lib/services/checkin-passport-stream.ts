import type { DatabaseSync } from 'node:sqlite';
import { NextResponse } from 'next/server';
import { recordAudit } from '@/lib/db';
import { createR2Client } from '@/lib/services/r2-client';
import { isCloudflareEmailConfigured, sendCloudflareReminderEmail } from '@/lib/services/reminders';

const INLINE_SAFE_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const BURST_WINDOW_MS = 5 * 60_000; // 5 minutes
const BURST_THRESHOLD = 15;
const BURST_ALERT_COOLDOWN_MS = 30 * 60_000; // 30 minutes per actor

const recentPassportViews = new Map<string, number[]>();
const lastBurstAlertAt = new Map<string, number>();

export function recordPassportViewAndCheckBurst(actorEmail: string, nowMs = Date.now()): boolean {
  const key = actorEmail.toLowerCase();
  const cutoff = nowMs - BURST_WINDOW_MS;
  const arr = (recentPassportViews.get(key) || []).filter((ts) => ts >= cutoff);
  arr.push(nowMs);
  recentPassportViews.set(key, arr);

  if (recentPassportViews.size > 500) {
    for (const [k, list] of recentPassportViews.entries()) {
      const pruned = list.filter((ts) => ts >= cutoff);
      if (pruned.length === 0) recentPassportViews.delete(k);
      else recentPassportViews.set(k, pruned);
    }
  }

  if (arr.length <= BURST_THRESHOLD) return false;
  const lastAlert = lastBurstAlertAt.get(key) || 0;
  if (nowMs - lastAlert < BURST_ALERT_COOLDOWN_MS) return false;
  lastBurstAlertAt.set(key, nowMs);
  return true;
}

export interface StreamPassportParams {
  db: DatabaseSync;
  actorEmail: string;
  entityType: 'reservation' | 'checkin_submission';
  entityId: number;
  submissionId: number;
  guestId: number;
  r2Key: string;
  mime: string;
  fileName: string;
  forceDownload?: boolean;
}

/**
 * Shared R2 passport streaming helper for both Inbox and Reports -> Register.
 * - Streams directly from R2 (zero VM RAM buffering).
 * - Applies strict CSP sandbox + nosniff + no-referrer + private no-store to ALL responses.
 * - Forces Content-Disposition: attachment for PDFs and when ?download=1 is passed.
 * - Logs audit_log entry and fires non-blocking owner alert if >15 passport views occur in 5 minutes.
 */
export async function streamPassportResponse(params: StreamPassportParams): Promise<NextResponse> {
  const r2 = createR2Client();
  const upstream = await r2.getObjectStream(params.r2Key);
  if (!upstream.body) {
    return NextResponse.json({ error: 'Passport file unavailable' }, { status: 502 });
  }

  recordAudit(params.db, params.actorEmail, 'checkin_passport_viewed', params.entityType, params.entityId, null, {
    submissionId: params.submissionId,
    guestId: params.guestId,
    mime: params.mime,
  });

  if (recordPassportViewAndCheckBurst(params.actorEmail) && isCloudflareEmailConfigured()) {
    const fromEmail = (process.env.REMINDER_EMAIL_FROM || process.env.REMINDER_FROM_EMAIL || 'info@hokkaidoseasons.com').trim();
    const toEmail = (process.env.REMINDER_EMAIL_TO || process.env.REMINDER_TO_EMAIL || 'hokkaidoseasons@gmail.com').trim();
    const lines = [
      `More than ${BURST_THRESHOLD} passport files were viewed within 5 minutes.`,
      `Account: ${params.actorEmail}`,
      `Time (UTC): ${new Date().toISOString()}`,
      'Review audit_log in STR Ops if this was unexpected.',
    ];
    void sendCloudflareReminderEmail({
      from: fromEmail,
      to: toEmail,
      subject: '[STR Security Alert] High passport view rate detected',
      text: lines.join('\n'),
      html: `<p>${lines.join('<br/>')}</p>`,
    }).catch(() => {
      // Never block passport response on alert email failure
    });
  }

  const allowInline = !params.forceDownload && INLINE_SAFE_IMAGE_MIMES.has(params.mime);
  const disposition = allowInline
    ? `inline; filename="${params.fileName}"`
    : `attachment; filename="${params.fileName}"`;

  return new NextResponse(upstream.body, {
    status: 200,
    headers: {
      'Content-Type': params.mime,
      'Content-Disposition': disposition,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer',
    },
  });
}
