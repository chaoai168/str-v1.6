'use client';

import { Copy } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { CleaningScheduleResponse } from '@/lib/services/ops';
import type { UiLang, UserSessionInfo } from '@/lib/types';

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
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    if (initialMonth) setMonthParam(initialMonth);
  }, [initialMonth]);

  const flash = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2000);
  }, []);

  const loadSchedule = useCallback(async (target: string) => {
    try {
      const res = await fetch(`/api/ops?month=${encodeURIComponent(target)}`, { cache: 'no-store' });
      if (res.ok) {
        const json = (await res.json()) as CleaningScheduleResponse;
        setData(json);
      }
    } catch {
      // ignore transient error
    }
  }, []);

  useEffect(() => {
    void loadSchedule(monthParam);
  }, [monthParam, sseTick, loadSchedule]);

  function copyTokinoma() {
    if (!data) return;
    const lines = [
      data.tokinoma.title,
      data.tokinoma.header,
      ...data.tokinoma.rows.map((r) => r.mmdd),
    ];
    void navigator.clipboard.writeText(lines.join('\n')).then(() => flash('Copied Tokinoma 清掃'));
  }

  function copyOtaru() {
    if (!data) return;
    const lines = [
      `${data.otaru.title}\tイン\tアウト`,
      ...data.otaru.rows.map((r) => `${r.unitLabel}\t${r.checkinDay}\t${r.checkoutDay}`),
    ];
    void navigator.clipboard.writeText(lines.join('\n')).then(() => flash(`Copied ${data.otaru.title}`));
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--bg)]">
      {toast && (
        <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-[var(--text)] text-[var(--bg)] text-[13px] font-semibold shadow-lg">
          {toast}
        </div>
      )}

      {/* 1-ROW HEADER: CLEAN + LAST / THIS / NEXT MONTH */}
      <div className="shrink-0 px-3 sm:px-6 pt-3.5 pb-2.5 border-b border-[var(--border)] bg-[var(--surface)]">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-[14px] font-bold tracking-tight">
            {lang === 'ja' ? '清掃スケジュール' : 'Clean'}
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
                    {mt.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* CLEANING SCHEDULES — EXACT TOKINOMA & OTARU FORMAT */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-6 py-4">
        {!data ? (
          <div className="py-12 text-[13.5px] text-[var(--text-secondary)]">Loading...</div>
        ) : (
          <div className="flex flex-wrap items-start gap-8">
            {/* GROUP 1: TOKINOMA 清掃 */}
            <div className="inline-block align-top space-y-2">
              <div className="flex items-center justify-between gap-3">
                <span className="text-[14px] font-semibold">{data.tokinoma.title}</span>
                <button
                  type="button"
                  onClick={copyTokinoma}
                  title="Copy Tokinoma cleaning schedule"
                  className="apple-btn !min-h-[26px] h-6 px-2 text-[11px]"
                >
                  <Copy className="w-3 h-3" />
                  <span>Copy</span>
                </button>
              </div>

              <div className="rounded-lg overflow-hidden border border-[var(--border)] bg-[var(--surface)]">
                <table className="w-auto border-collapse text-left text-[13.5px] tabular-nums">
                  <thead>
                    <tr className="border-b border-[var(--border)] bg-[var(--surface-2)]/70">
                      <th className="py-1.5 px-3 font-bold whitespace-nowrap">{data.tokinoma.header}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {data.tokinoma.rows.length === 0 ? (
                      <tr>
                        <td className="py-2 px-3 text-[var(--text-secondary)] whitespace-nowrap">—</td>
                      </tr>
                    ) : (
                      data.tokinoma.rows.map((r) => (
                        <tr
                          key={r.reservationId}
                          title={`${r.checkoutIso} · ${r.guestName} (${r.nights}n, ${r.guests}g)`}
                          className="hover:bg-[var(--surface-hover)]/40"
                        >
                          <td className="py-1.5 px-3 font-medium whitespace-nowrap">{r.mmdd}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* GROUP 2: 小樽 (SHIRAKABA & PIER6) */}
            <div className="inline-block align-top space-y-2">
              <div className="flex items-center justify-between gap-3">
                <span className="text-[14px] font-semibold">{data.otaru.title}</span>
                <button
                  type="button"
                  onClick={copyOtaru}
                  title="Copy Otaru cleaning schedule"
                  className="apple-btn !min-h-[26px] h-6 px-2 text-[11px]"
                >
                  <Copy className="w-3 h-3" />
                  <span>Copy</span>
                </button>
              </div>

              <div className="rounded-lg overflow-hidden border border-[var(--border)] bg-[var(--surface)]">
                <table className="w-auto border-collapse text-left text-[13.5px] tabular-nums">
                  <thead>
                    <tr className="border-b border-[var(--border)] bg-[var(--surface-2)]/70">
                      <th className="py-1.5 px-3 font-bold whitespace-nowrap border-r border-[var(--border)]">
                        {data.otaru.title}
                      </th>
                      <th className="py-1.5 px-3 font-bold whitespace-nowrap border-r border-[var(--border)]">
                        イン
                      </th>
                      <th className="py-1.5 px-3 font-bold whitespace-nowrap">アウト</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {data.otaru.rows.length === 0 ? (
                      <tr>
                        <td colSpan={3} className="py-2 px-3 text-[var(--text-secondary)] whitespace-nowrap">
                          —
                        </td>
                      </tr>
                    ) : (
                      data.otaru.rows.map((r) => (
                        <tr
                          key={r.reservationId}
                          title={`${r.unitLabel} · ${r.checkinIso} ~ ${r.checkoutIso} · ${r.guestName}`}
                          className="hover:bg-[var(--surface-hover)]/40"
                        >
                          <td className="py-1.5 px-3 font-medium whitespace-nowrap border-r border-[var(--border)]">
                            {r.unitLabel}
                          </td>
                          <td className="py-1.5 px-3 whitespace-nowrap border-r border-[var(--border)]">
                            {r.checkinDay}
                          </td>
                          <td className="py-1.5 px-3 whitespace-nowrap">{r.checkoutDay}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
