'use client';

import { Camera } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CleaningOtaruRow, CleaningScheduleResponse, CleaningTokinomaRow } from '@/lib/services/ops';
import type { UiLang, UserSessionInfo } from '@/lib/types';

/**
 * Renders a crisp 2x Retina spreadsheet-style PNG (white background, black gridlines, clear typography)
 * matching the exact cleaner LINE format, copies PNG to clipboard, and falls back to PNG download.
 */
async function captureTablePng(opts: {
  topTitle?: string;
  headers: string[];
  rows: string[][];
  filename: string;
}): Promise<'saved_desktop' | 'copied_and_downloaded' | 'copied'> {
  const scale = 2;
  const padX = 14;
  const outerPad = 16;
  const fontSize = 15;
  const rowH = 34;
  const titleH = opts.topTitle ? 28 : 0;

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');

  ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Yu Gothic", sans-serif`;

  const colWidths = opts.headers.map((h, ci) => {
    let maxW = ctx.measureText(h).width;
    for (const r of opts.rows) {
      const w = ctx.measureText(r[ci] || '').width;
      if (w > maxW) maxW = w;
    }
    return Math.ceil(maxW + padX * 2);
  });

  const tableW = colWidths.reduce((a, b) => a + b, 0);
  const titleW = opts.topTitle ? Math.ceil(ctx.measureText(opts.topTitle).width) : 0;
  const totalW = Math.max(tableW, titleW) + outerPad * 2;
  const totalRows = 1 + Math.max(1, opts.rows.length);
  const totalH = outerPad * 2 + titleH + totalRows * rowH;

  canvas.width = totalW * scale;
  canvas.height = totalH * scale;
  ctx.scale(scale, scale);

  // Crisp white sheet background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, totalW, totalH);

  let y = outerPad;
  if (opts.topTitle) {
    ctx.fillStyle = '#111111';
    ctx.font = `500 ${fontSize}px -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Yu Gothic", sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.fillText(opts.topTitle, outerPad + 2, y + titleH / 2 - 2);
    y += titleH;
  }

  const allRows = [opts.headers, ...(opts.rows.length ? opts.rows : [opts.headers.map(() => '—')])];

  ctx.strokeStyle = '#111111';
  ctx.lineWidth = 1;

  for (let ri = 0; ri < allRows.length; ri++) {
    const row = allRows[ri];
    const ry = y + ri * rowH;
    let x = outerPad;
    for (let ci = 0; ci < colWidths.length; ci++) {
      const cw = colWidths[ci];
      ctx.strokeRect(x + 0.5, ry + 0.5, cw, rowH);
      ctx.fillStyle = '#111111';
      ctx.font = `${ri === 0 ? 700 : 400} ${fontSize}px -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Yu Gothic", sans-serif`;
      ctx.textBaseline = 'middle';
      ctx.fillText(row[ci] || '', x + padX, ry + rowH / 2 + 1);
      x += cw;
    }
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG export failed'))), 'image/png');
  });

  // Also copy to clipboard for instant Cmd+V in LINE
  try {
    if (navigator.clipboard && typeof ClipboardItem !== 'undefined') {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    }
  } catch {
    // non-fatal
  }

  // Save directly to Desktop via File System Access API (Chrome/Edge)
  const picker = (
    window as unknown as {
      showSaveFilePicker?: (options: {
        suggestedName: string;
        startIn?: string;
        types?: Array<{ description: string; accept: Record<string, string[]> }>;
      }) => Promise<{
        createWritable: () => Promise<{ write: (data: Blob) => Promise<void>; close: () => Promise<void> }>;
      }>;
    }
  ).showSaveFilePicker;

  if (typeof picker === 'function') {
    try {
      const handle = await picker({
        suggestedName: opts.filename,
        startIn: 'desktop',
        types: [{ description: 'PNG Image', accept: { 'image/png': ['.png'] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return 'saved_desktop';
    } catch (err) {
      // If user cancelled save dialog, clipboard still has the image
      if ((err as { name?: string })?.name === 'AbortError') return 'copied';
    }
  }

  // Fallback for Safari/Firefox: trigger standard browser download
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = opts.filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return 'copied_and_downloaded';
}

export function OpsView({
  user: _user,
  lang,
  sseTick,
  initialMonth,
}: {
  user: UserSessionInfo;
  lang: UiLang;
  sseTick: number;
  initialMonth?: string | null;
}) {
  const [monthParam, setMonthParam] = useState<string>(initialMonth || 'this');
  const [data, setData] = useState<CleaningScheduleResponse | null>(null);
  const [tokCutoff, setTokCutoff] = useState<string>('');
  const [otaruCutoff, setOtaruCutoff] = useState<string>('');
  const [tokCombinedCutoff, setTokCombinedCutoff] = useState<string>('');
  const [otaruCombinedCutoff, setOtaruCombinedCutoff] = useState<string>('');
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    if (initialMonth) setMonthParam(initialMonth);
  }, [initialMonth]);

  const flash = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2200);
  }, []);

  const lastMonthLoadedRef = useRef<string | null>(null);
  const reqIdRef = useRef(0);

  const loadSchedule = useCallback(async (target: string, resetCutoffs: boolean) => {
    const reqId = ++reqIdRef.current;
    try {
      const res = await fetch(`/api/ops?month=${encodeURIComponent(target)}`, { cache: 'no-store' });
      if (res.ok && reqId === reqIdRef.current) {
        const json = (await res.json()) as CleaningScheduleResponse;
        setData(json);
        if (resetCutoffs) {
          const tokDef = json.tokinoma.remainingFromIso || json.todayIso;
          const otaruDef = json.otaru.remainingFromIso || json.todayIso;
          setTokCutoff(tokDef);
          setOtaruCutoff(otaruDef);
          setTokCombinedCutoff(tokDef);
          setOtaruCombinedCutoff(otaruDef);
        }
      }
    } catch {
      // ignore transient error
    }
  }, []);

  useEffect(() => {
    const monthChanged = lastMonthLoadedRef.current !== monthParam;
    lastMonthLoadedRef.current = monthParam;
    void loadSchedule(monthParam, monthChanged);
  }, [monthParam, sseTick, loadSchedule]);

  const tokCutRows = useMemo(() => {
    if (!data) return [];
    const cut = tokCutoff || data.tokinoma.remainingFromIso || data.todayIso;
    return data.tokinoma.rows.filter((r) => r.checkoutIso >= cut);
  }, [data, tokCutoff]);

  const otaruCutRows = useMemo(() => {
    if (!data) return [];
    const cut = otaruCutoff || data.otaru.remainingFromIso || data.todayIso;
    return data.otaru.rows.filter((r) => r.checkoutIso >= cut);
  }, [data, otaruCutoff]);

  const tokCombinedCutRows = useMemo(() => {
    if (!data) return [];
    const cut = tokCombinedCutoff || data.tokinoma.remainingFromIso || data.todayIso;
    return (data.tokinoma.combinedRows || []).filter((r) => r.checkoutIso >= cut);
  }, [data, tokCombinedCutoff]);

  const otaruCombinedCutRows = useMemo(() => {
    if (!data) return [];
    const cut = otaruCombinedCutoff || data.otaru.remainingFromIso || data.todayIso;
    return (data.otaru.combinedRows || []).filter((r) => r.checkoutIso >= cut);
  }, [data, otaruCombinedCutoff]);

  async function snapTokinoma(rows: CleaningTokinomaRow[], suffix: string, titleOverride?: string) {
    if (!data) return;
    const mode = await captureTablePng({
      topTitle: titleOverride || data.tokinoma.title,
      headers: ['イン', 'アウト'],
      rows: rows.map((r) => [r.checkinDay, r.checkoutDay]),
      filename: `tokinoma-cleaning-${data.selectedMonth}${suffix}.png`,
    });
    flash(
      mode === 'saved_desktop'
        ? 'Saved to Desktop & copied to clipboard'
        : mode === 'copied'
          ? 'Copied to clipboard — paste in LINE'
          : 'Downloaded PNG & copied to clipboard'
    );
  }

  async function snapOtaru(rows: CleaningOtaruRow[], suffix: string, titleOverride?: string) {
    if (!data) return;
    const mode = await captureTablePng({
      headers: [titleOverride || data.otaru.title, 'イン', 'アウト'],
      rows: rows.map((r) => [r.unitLabel, r.checkinDay, r.checkoutDay]),
      filename: `otaru-cleaning-${data.selectedMonth}${suffix}.png`,
    });
    flash(
      mode === 'saved_desktop'
        ? 'Saved to Desktop & copied to clipboard'
        : mode === 'copied'
          ? 'Copied to clipboard — paste in LINE'
          : 'Downloaded PNG & copied to clipboard'
    );
  }

  function renderTokinomaTable(
    rows: CleaningTokinomaRow[],
    suffix: string,
    cutoffControl?: { value: string; onChange: (v: string) => void },
    titleOverride?: string
  ) {
    if (!data) return null;
    const title = titleOverride || data.tokinoma.title;
    return (
      <div className="inline-block align-top space-y-1.5">
        <div className="flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <span className="text-[14px] font-semibold">{title}</span>
            {cutoffControl && (
              <input
                type="date"
                value={cutoffControl.value}
                onChange={(e) => cutoffControl.onChange(e.target.value)}
                title="Tokinoma remaining cutoff date"
                className="apple-input !min-h-[24px] h-6 px-1.5 text-[11px] tabular-nums"
              />
            )}
          </div>
          <button
            type="button"
            onClick={() => void snapTokinoma(rows, suffix, title)}
            title="Save table screenshot to Desktop (and copy to clipboard)"
            className="apple-btn !min-h-[26px] h-6 w-7 p-0 flex items-center justify-center"
          >
            <Camera className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="w-fit rounded-lg overflow-hidden border border-[var(--border)] bg-[var(--surface)]">
          <table className="w-auto border-collapse text-left text-[13.5px] tabular-nums">
            <thead>
              <tr className="border-b border-[var(--border)] bg-[var(--surface-2)]/70">
                <th className="py-1.5 px-3 font-bold whitespace-nowrap border-r border-[var(--border)]">イン</th>
                <th className="py-1.5 px-3 font-bold whitespace-nowrap">アウト</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={2} className="py-2 px-3 text-[var(--text-secondary)] whitespace-nowrap">
                    —
                  </td>
                </tr>
              ) : (
                rows.map((r) => (
                  <tr
                    key={r.reservationId}
                    title={`${r.checkinIso} ~ ${r.checkoutIso} · ${r.guestName} (${r.nights}n, ${r.guests}g)`}
                    className="hover:bg-[var(--surface-hover)]/40"
                  >
                    <td className="py-1.5 px-3 whitespace-nowrap border-r border-[var(--border)]">{r.checkinDay}</td>
                    <td className="py-1.5 px-3 whitespace-nowrap">{r.checkoutDay}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  function renderOtaruTable(
    rows: CleaningOtaruRow[],
    suffix: string,
    cutoffControl?: { value: string; onChange: (v: string) => void },
    titleOverride?: string
  ) {
    if (!data) return null;
    const title = titleOverride || data.otaru.title;
    return (
      <div className="inline-block align-top space-y-1.5">
        <div className="flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <span className="text-[14px] font-semibold">{title}</span>
            {cutoffControl && (
              <input
                type="date"
                value={cutoffControl.value}
                onChange={(e) => cutoffControl.onChange(e.target.value)}
                title="Otaru remaining cutoff date"
                className="apple-input !min-h-[24px] h-6 px-1.5 text-[11px] tabular-nums"
              />
            )}
          </div>
          <button
            type="button"
            onClick={() => void snapOtaru(rows, suffix, title)}
            title="Save table screenshot to Desktop (and copy to clipboard)"
            className="apple-btn !min-h-[26px] h-6 w-7 p-0 flex items-center justify-center"
          >
            <Camera className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="w-fit rounded-lg overflow-hidden border border-[var(--border)] bg-[var(--surface)]">
          <table className="w-auto border-collapse text-left text-[13.5px] tabular-nums">
            <thead>
              <tr className="border-b border-[var(--border)] bg-[var(--surface-2)]/70">
                <th className="py-1.5 px-3 font-bold whitespace-nowrap border-r border-[var(--border)]">
                  {title}
                </th>
                <th className="py-1.5 px-3 font-bold whitespace-nowrap border-r border-[var(--border)]">イン</th>
                <th className="py-1.5 px-3 font-bold whitespace-nowrap">アウト</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={3} className="py-2 px-3 text-[var(--text-secondary)] whitespace-nowrap">
                    —
                  </td>
                </tr>
              ) : (
                rows.map((r) => (
                  <tr
                    key={r.reservationId}
                    title={`${r.unitLabel} · ${r.checkinIso} ~ ${r.checkoutIso} · ${r.guestName}`}
                    className="hover:bg-[var(--surface-hover)]/40"
                  >
                    <td className="py-1.5 px-3 font-medium whitespace-nowrap border-r border-[var(--border)]">
                      {r.unitLabel}
                    </td>
                    <td className="py-1.5 px-3 whitespace-nowrap border-r border-[var(--border)]">{r.checkinDay}</td>
                    <td className="py-1.5 px-3 whitespace-nowrap">{r.checkoutDay}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--bg)]">
      {toast && (
        <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-[var(--text)] text-[var(--bg)] text-[13px] font-semibold shadow-lg">
          {toast}
        </div>
      )}

      {/* 1-ROW HEADER: CLEANING SCHEDULE + NOV / DEC / JAN */}
      <div className="shrink-0 px-3 sm:px-6 pt-3.5 pb-2.5 border-b border-[var(--border)] bg-[var(--surface)]">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-[14px] font-bold tracking-tight">
            {lang === 'ja' ? '清掃スケジュール' : 'Cleaning Schedule'}
          </span>

          {data && (
            <div className="inline-flex p-0.5 rounded-xl bg-[var(--surface-2)] border border-[var(--border)]">
              {data.monthTabs.map((mt) => {
                const active = data.selectedMonth === mt.ym;
                return (
                  <button
                    key={mt.key}
                    type="button"
                    onClick={() => setMonthParam(mt.ym)}
                    className={`px-3 py-1 rounded-[10px] text-[12.5px] font-semibold cursor-pointer transition-all whitespace-nowrap ${
                      active
                        ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm'
                        : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    {mt.shortLabel}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* CLEANING SCHEDULES */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-6 py-4 space-y-6">
        {!data ? (
          <div className="py-12 text-[13.5px] text-[var(--text-secondary)]">Loading...</div>
        ) : !data.hasTokinoma && !data.hasOtaru ? (
          <div className="py-12 text-[13.5px] text-[var(--text-secondary)]">
            {lang === 'ja' ? '割り当てられた物件がありません。' : 'No assigned properties.'}
          </div>
        ) : (
          <>
            {/* VERSION 1: FULL MONTH SCHEDULE */}
            <section className="space-y-2.5">
              {data.isCurrentMonth && (
                <div className="text-[12px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                  Full Month
                </div>
              )}
              <div className="flex flex-wrap items-start gap-8">
                {data.hasTokinoma && renderTokinomaTable(data.tokinoma.rows, '')}
                {data.hasOtaru && renderOtaruTable(data.otaru.rows, '')}
              </div>
            </section>

            {/* VERSION 2: REMAINING / UPDATED SCHEDULE (THIS MONTH ONLY) */}
            {data.isCurrentMonth && (
              <section className="space-y-2.5 pt-4 border-t border-[var(--border)]">
                <div className="text-[12px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                  Updated · Remaining
                </div>

                <div className="flex flex-wrap items-start gap-8">
                  {data.hasTokinoma &&
                    renderTokinomaTable(tokCutRows, '-remaining', {
                      value: tokCutoff,
                      onChange: setTokCutoff,
                    })}
                  {data.hasOtaru &&
                    renderOtaruTable(otaruCutRows, '-remaining', {
                      value: otaruCutoff,
                      onChange: setOtaruCutoff,
                    })}
                </div>
              </section>
            )}

            {/* VERSION 3: REMAINING THIS MONTH + FULL NEXT MONTH SNAPSHOT */}
            {data.isCurrentMonth && (
              <section className="space-y-2.5 pt-4 border-t border-[var(--border)]">
                <div className="text-[12px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                  Remaining + Next Month
                </div>

                <div className="flex flex-wrap items-start gap-8">
                  {data.hasTokinoma &&
                    renderTokinomaTable(
                      tokCombinedCutRows,
                      '-remaining-next',
                      {
                        value: tokCombinedCutoff,
                        onChange: setTokCombinedCutoff,
                      },
                      data.tokinoma.combinedTitle || undefined
                    )}
                  {data.hasOtaru &&
                    renderOtaruTable(
                      otaruCombinedCutRows,
                      '-remaining-next',
                      {
                        value: otaruCombinedCutoff,
                        onChange: setOtaruCombinedCutoff,
                      },
                      data.otaru.combinedTitle || undefined
                    )}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
