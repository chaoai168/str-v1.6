'use client';

import { Check, Eye } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { HomeFeedItem } from '@/lib/services/ops';
import type { UiLang, UserSessionInfo } from '@/lib/types';

function formatShortTs(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function HomeView({
  user: _user,
  lang,
  sseTick,
  onViewReservation,
  onViewCleaningSchedule,
  onViewPricing,
}: {
  user: UserSessionInfo;
  lang: UiLang;
  sseTick: number;
  onViewReservation: (reservationId: number) => void;
  onViewCleaningSchedule: (targetMonth?: string | null) => void;
  onViewPricing?: (target?: { groupId?: string; focusDate?: string; propertyCode?: string }) => void;
}) {
  const [items, setItems] = useState<HomeFeedItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);

  const loadFeed = useCallback(async () => {
    try {
      const res = await fetch('/api/home', { cache: 'no-store' });
      if (res.ok) {
        const json = (await res.json()) as { items: HomeFeedItem[] };
        setItems(json.items || []);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFeed();
  }, [loadFeed, sseTick]);

  async function markDone(id: number) {
    setBusyId(id);
    setItems((prev) => prev.filter((x) => x.id !== id));
    try {
      await fetch('/api/home', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'done', id }),
      });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--bg)]">
      <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-5 py-3.5">
        <div className="max-w-5xl mx-auto">
          {loading ? (
            <div className="py-16 text-center text-[13.5px] text-[var(--text-secondary)]">Loading...</div>
          ) : items.length === 0 ? (
            <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] py-16 text-center text-[14px] font-semibold text-[var(--ok)]">
              {lang === 'ja' ? '未処理の通知はありません' : 'All caught up'}
            </div>
          ) : (
            <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] divide-y divide-[var(--border)] overflow-hidden">
              {items.map((item) => {
                const p = item.payload;
                const isNew = item.eventType === 'new_reservation';
                const isCancel = item.eventType === 'cancelled_reservation';
                const isClean = item.eventType === 'cleaning_updated';
                const isComp = item.eventType === 'comp_refresh_summary';
                const isDbAlert = item.eventType === 'db_integrity_alert';
                const isPriceRec = item.eventType === 'pricing_recommendation';

                const dotColor = isDbAlert
                  ? 'bg-[var(--danger)]'
                  : isPriceRec
                    ? p.pricingSignal === 'floor'
                      ? 'bg-[var(--danger)]'
                      : p.pricingSignal === 'raise'
                        ? 'bg-[var(--ok)]'
                        : 'bg-[#f59e0b]'
                    : isNew
                      ? 'bg-[var(--ok)]'
                      : isCancel
                        ? 'bg-[var(--danger)]'
                        : isComp
                          ? p.compRefreshOk
                            ? 'bg-[var(--ok)]'
                            : 'bg-[#f59e0b]'
                          : 'bg-[#38bdf8]';

                const typeLabel = isDbAlert
                  ? 'DB Alert'
                  : isPriceRec
                    ? p.pricingSignal === 'floor'
                      ? 'Floor Alert'
                      : 'Price Tip'
                    : isNew
                      ? lang === 'ja'
                        ? '新規予約'
                        : 'New'
                      : isCancel
                        ? lang === 'ja'
                          ? 'キャンセル'
                          : 'Cancelled'
                        : isComp
                          ? 'Comps'
                          : lang === 'ja'
                            ? '清掃更新'
                            : 'Cleaning';

                const typePillCls = isDbAlert
                  ? 'bg-[var(--danger)]/15 text-[var(--danger)]'
                  : isPriceRec
                    ? p.pricingSignal === 'floor'
                      ? 'bg-[var(--danger)]/15 text-[var(--danger)]'
                      : p.pricingSignal === 'raise'
                        ? 'bg-[var(--ok)]/15 text-[var(--ok)]'
                        : 'bg-[#f59e0b]/15 text-[#f59e0b]'
                    : isNew
                      ? 'bg-[var(--ok)]/15 text-[var(--ok)]'
                      : isCancel
                        ? 'bg-[var(--danger)]/15 text-[var(--danger)]'
                        : isComp
                          ? p.compRefreshOk
                            ? 'bg-[var(--ok)]/15 text-[var(--ok)]'
                            : 'bg-[#f59e0b]/15 text-[#f59e0b]'
                          : 'bg-[#38bdf8]/15 text-[#38bdf8]';

                const otaCls =
                  p.ota === 'ABB'
                    ? 'bg-[#ef4444]/15 text-[#ef4444]'
                    : 'bg-[#0ea5e9]/15 text-[#0ea5e9]';

                const fmtYmdShort = (iso?: string) => {
                  if (!iso || iso.length < 10) return '';
                  return `${iso.slice(2, 4)}/${iso.slice(5, 7)}/${iso.slice(8, 10)}`;
                };
                const stayRange =
                  p.checkin && p.checkout ? `${fmtYmdShort(p.checkin)} - ${fmtYmdShort(p.checkout)}` : '';

                const summaryTitle = isDbAlert
                  ? p.integritySummary || 'Database integrity anomaly detected'
                  : isPriceRec
                    ? `${p.propertyName || p.propertyCode || 'Unit'} · ${p.pricingSummary || ''}`
                    : isClean
                    ? `${p.cleaningMonthLabel || 'Cleaning'} · ${p.cleaningSummary || ''}`
                    : isComp
                      ? `Comp Refresh · ${p.compRefreshSummary || ''}`
                      : `${p.ota || ''} ${p.otaNo || ''} · ${p.propertyName || ''} · ${stayRange ? `${stayRange} · ` : ''}${p.guestName || ''} · ${p.nights ?? 1}n · ${p.guests ?? 1}g`;

                return (
                  <div
                    key={item.id}
                    className="px-3.5 sm:px-4 py-3 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5 hover:bg-[var(--surface-hover)]/35 transition-colors"
                  >
                    <div className="flex items-center gap-2 min-w-0 flex-1 text-[13px]" title={summaryTitle}>
                      <span className={`w-2 h-2 rounded-full shrink-0 ${dotColor}`} />
                      <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold shrink-0 ${typePillCls}`}>
                        {typeLabel}
                      </span>

                      {isDbAlert ? (
                        <div className="flex items-center gap-2 min-w-0 truncate">
                          <span className="font-bold text-[var(--danger)] shrink-0">Database Integrity</span>
                          <span className="text-[var(--text-secondary)] truncate">
                            {p.integritySummary || 'Anomaly detected — check Settings > Health'}
                          </span>
                        </div>
                      ) : isPriceRec ? (
                        <div className="flex items-center gap-2 min-w-0 truncate">
                          <span className="font-bold shrink-0">{p.propertyName || p.propertyCode || 'Pricing'}</span>
                          {p.pricingSummary && (
                            <span className="text-[var(--text-secondary)] truncate">{p.pricingSummary}</span>
                          )}
                        </div>
                      ) : isClean ? (
                        <div className="flex items-center gap-2 min-w-0 truncate">
                          <span className="font-bold shrink-0">{p.cleaningMonthLabel || 'Cleaning Schedule'}</span>
                          {p.cleaningSummary && (
                            <span className="text-[var(--text-secondary)] truncate">{p.cleaningSummary}</span>
                          )}
                        </div>
                      ) : isComp ? (
                        <div className="flex items-center gap-2 min-w-0 truncate">
                          <span className="font-bold shrink-0">Comp Refresh</span>
                          {p.compRefreshSummary && (
                            <span className="text-[var(--text-secondary)] truncate">{p.compRefreshSummary}</span>
                          )}
                        </div>
                      ) : (
                        <div className="flex flex-wrap sm:flex-nowrap items-center gap-x-2 gap-y-0.5 min-w-0">
                          {p.ota && (
                            <span className={`px-1.5 py-0.5 rounded text-[10.5px] font-bold shrink-0 ${otaCls}`}>
                              {p.ota}
                            </span>
                          )}
                          {p.otaNo && (
                            <span className="font-mono text-[12px] text-[var(--text-secondary)] shrink-0">
                              {p.otaNo}
                            </span>
                          )}
                          {p.propertyName && (
                            <span className="font-semibold shrink-0">{p.propertyName}</span>
                          )}
                          {stayRange && (
                            <span className="font-mono text-[12px] text-[var(--text-secondary)] tabular-nums shrink-0">
                              {stayRange}
                            </span>
                          )}
                          {p.guestName && (
                            <span className="font-medium truncate max-w-[180px]" title={p.guestName}>
                              {p.guestName}
                            </span>
                          )}
                          <span className="text-[var(--text-secondary)] tabular-nums shrink-0">
                            {p.nights ?? 1}n · {p.guests ?? 1}g
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0 ml-auto">
                      <span className="text-[11px] text-[var(--text-secondary)] tabular-nums mr-1 hidden md:inline">
                        {formatShortTs(item.eventAt)}
                      </span>

                      {isNew && item.reservationId && (
                        <button
                          type="button"
                          onClick={() => onViewReservation(item.reservationId!)}
                          className="apple-btn !min-h-[28px] h-7 px-2.5 text-[12px]"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>View</span>
                        </button>
                      )}

                      {isClean && (
                        <button
                          type="button"
                          onClick={() => onViewCleaningSchedule(item.targetMonth)}
                          className="apple-btn !min-h-[28px] h-7 px-2.5 text-[12px]"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>View</span>
                        </button>
                      )}

                      {(isComp || isPriceRec) && onViewPricing && (
                        <button
                          type="button"
                          onClick={() =>
                            onViewPricing(
                              isPriceRec
                                ? {
                                    groupId: p.pricingGroupId,
                                    focusDate: p.pricingStartDate,
                                    propertyCode: p.propertyCode,
                                  }
                                : undefined
                            )
                          }
                          className="apple-btn !min-h-[28px] h-7 px-2.5 text-[12px]"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>View</span>
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() => void markDone(item.id)}
                        className="apple-btn !min-h-[28px] h-7 px-2.5 text-[12px] !text-[var(--ok)]"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>Done</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
