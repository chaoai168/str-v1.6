'use client';

import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Calendar as CalendarIcon,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Flame,
  Lock,
  Minus,
  Plus,
  RefreshCw,
  Sparkles,
  TrendingUp,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CalendarCell, DatePricingDetail, HeatmapMonthCell, ReviewQueueWindow } from '@/lib/services/pricing';
import type { UiLang, UserSessionInfo } from '@/lib/types';

type PricingViewMode = 'focus' | 'timeline' | 'pulse';

interface PricingWorkspaceData {
  pricingWriteOn: boolean;
  today: string;
  reviewQueue: ReviewQueueWindow[];
  calendarDates: string[];
  calendarRows: Array<{
    propertyId: number;
    unit: string;
    region: string;
    floor40: number;
    cells: CalendarCell[];
  }>;
  heatmapMonths: Array<{ month: string; label: string; start: string }>;
  heatmapRows: Array<{
    propertyId: number;
    unit: string;
    region: string;
    floor40: number;
    months: HeatmapMonthCell[];
  }>;
  stats: {
    pendingWindows: number;
    belowFloorNights: number;
    staleCompUnits: number;
    avgPortfolioOcc30d: number;
    totalPotentialUpsideJpy: number;
  };
}

function fmtYen(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  const rounded = Math.round(n);
  return `${rounded < 0 ? '-' : ''}¥${Math.abs(rounded).toLocaleString()}`;
}

function fmtCompactYen(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}¥${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 10_000) return `${sign}¥${Math.round(abs / 1000)}k`;
  return `${sign}¥${Math.round(abs).toLocaleString()}`;
}

function fmtShortDate(iso: string): string {
  const [, m, d] = iso.split('-');
  return `${Number(m)}/${Number(d)}`;
}

function addDays(iso: string, delta: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}

function weekdayShort(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

/**
 * Visual Price Positioning Gauge — instantly shows Floor, Current B24, Comp Median, and Target Price on one scale!
 */
function PriceRangeGauge({
  floor40,
  currentB24,
  compMedian,
  targetPrice,
  compact = false,
}: {
  floor40: number;
  currentB24: number | null;
  compMedian: number | null;
  targetPrice: number;
  compact?: boolean;
}) {
  const points = [floor40, currentB24 || floor40, compMedian || targetPrice, targetPrice].filter((v) => v > 0);
  const rawMin = Math.min(...points);
  const rawMax = Math.max(...points);
  const pad = Math.max(1500, Math.round((rawMax - rawMin) * 0.22));
  const minVal = Math.max(0, rawMin - pad);
  const maxVal = rawMax + pad;
  const pct = (v: number) => Math.max(3, Math.min(97, ((v - minVal) / Math.max(1, maxVal - minVal)) * 100));

  const floorPct = pct(floor40);
  const curPct = currentB24 ? pct(currentB24) : null;
  const compPct = compMedian ? pct(compMedian) : null;
  const targetPct = pct(targetPrice);

  return (
    <div className={compact ? 'space-y-1.5' : 'space-y-2.5'}>
      <div className="relative h-5 flex items-center">
        {/* Base Track */}
        <div className="w-full h-1.5 rounded-full bg-[var(--surface-2)] overflow-hidden relative">
          {/* Danger Zone below 40% Floor */}
          <div className="absolute left-0 top-0 bottom-0 bg-red-500/30" style={{ width: `${floorPct}%` }} />
          {/* Delta highlight between current & target */}
          {curPct !== null && (
            <div
              className={`absolute top-0 bottom-0 ${targetPrice >= (currentB24 || 0) ? 'bg-emerald-500/45' : 'bg-amber-500/45'}`}
              style={{
                left: `${Math.min(curPct, targetPct)}%`,
                width: `${Math.max(1, Math.abs(targetPct - curPct))}%`,
              }}
            />
          )}
        </div>

        {/* 40% Floor tick */}
        <div
          className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-0.5 h-3.5 bg-red-500/80 rounded-full"
          style={{ left: `${floorPct}%` }}
          title={`40% Floor: ${fmtYen(floor40)}`}
        />

        {/* Comp Median diamond */}
        {compPct !== null && (
          <div
            className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2.5 h-2.5 rotate-45 bg-violet-400 border border-[var(--surface)] shadow-xs"
            style={{ left: `${compPct}%` }}
            title={`Comp Median: ${fmtYen(compMedian)}`}
          />
        )}

        {/* Current B24 dot */}
        {curPct !== null && (
          <div
            className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full bg-[var(--text-secondary)] border-2 border-[var(--surface)]"
            style={{ left: `${curPct}%` }}
            title={`Current B24: ${fmtYen(currentB24)}`}
          />
        )}

        {/* Target AI/Selected Price vivid pin */}
        <div
          className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-[var(--accent)] border-2 border-white shadow-md"
          style={{ left: `${targetPct}%` }}
          title={`Target: ${fmtYen(targetPrice)}`}
        />
      </div>

      {!compact && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--text-secondary)]">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-red-500/80" />
            Floor <strong className="text-[var(--text)] tabular-nums">{fmtYen(floor40)}</strong>
          </span>
          {currentB24 !== null && (
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[var(--text-secondary)]" />
              Live B24 <strong className="text-[var(--text)] tabular-nums">{fmtYen(currentB24)}</strong>
            </span>
          )}
          {compMedian !== null && (
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rotate-45 bg-violet-400" />
              Comp <strong className="text-[var(--text)] tabular-nums">{fmtYen(compMedian)}</strong>
            </span>
          )}
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[var(--accent)]" />
            Target <strong className="text-[var(--accent)] tabular-nums">{fmtYen(targetPrice)}</strong>
          </span>
        </div>
      )}
    </div>
  );
}

export function PricingView({
  lang,
  sseTick,
  onOpenSettings,
}: {
  user: UserSessionInfo;
  lang: UiLang;
  sseTick: number;
  onOpenSettings?: () => void;
}) {
  const [mode, setMode] = useState<PricingViewMode>('focus');
  const [region, setRegion] = useState<'All' | 'Furano' | 'Otaru' | 'Sapporo'>('All');
  const [calStart, setCalStart] = useState<string>('');
  const [calDays, setCalDays] = useState<number>(30);
  const [data, setData] = useState<PricingWorkspaceData | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [selectedWindowId, setSelectedWindowId] = useState<string>('');
  const [mobileDeckIdx, setMobileDeckIdx] = useState(0);
  const [editedPrices, setEditedPrices] = useState<Record<string, number>>({});
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(new Set());
  const [confirmPost, setConfirmPost] = useState<{ window: ReviewQueueWindow; price: number } | null>(null);

  // Evidence Detail (auto-loaded for right pane on Desktop, or Bottom Sheet on Mobile!)
  const [detail, setDetail] = useState<DatePricingDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const [drillPriceInput, setDrillPriceInput] = useState('');

  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const showToast = useCallback((text: string, type: 'ok' | 'err' = 'ok') => setToast({ type, text }), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2800);
    return () => clearTimeout(t);
  }, [toast]);

  const loadWorkspace = useCallback(async () => {
    const params = new URLSearchParams();
    if (calStart) params.set('startDate', calStart);
    params.set('days', String(calDays));
    if (region !== 'All') params.set('region', region);
    const res = await fetch(`/api/pricing?${params.toString()}`);
    if (!res.ok) return;
    const json = (await res.json()) as PricingWorkspaceData;
    setData(json);
    if (!calStart && json.today) setCalStart(json.today);
    setLoading(false);
  }, [calStart, calDays, region]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace, sseTick]);

  const visibleQueue = useMemo(
    () => (data?.reviewQueue || []).filter((w) => !dismissedIds.has(w.id)),
    [data, dismissedIds]
  );

  const activeWindow = useMemo(() => {
    if (!visibleQueue.length) return null;
    return visibleQueue.find((w) => w.id === selectedWindowId) || visibleQueue[Math.min(mobileDeckIdx, visibleQueue.length - 1)] || visibleQueue[0];
  }, [visibleQueue, selectedWindowId, mobileDeckIdx]);

  // Auto-load competitor & YoY evidence whenever selected focus opportunity changes
  const loadDateDetail = useCallback(async (propertyId: number, stayDate: string) => {
    setDetailLoading(true);
    try {
      const res = await fetch(`/api/pricing?propertyId=${propertyId}&date=${encodeURIComponent(stayDate)}`);
      if (res.ok) {
        const json = (await res.json()) as { detail: DatePricingDetail };
        setDetail(json.detail);
        setDrillPriceInput(
          String(json.detail.finalPrice ?? json.detail.aiPrice ?? json.detail.autoPrice ?? json.detail.b24Price ?? json.detail.floor40)
        );
      }
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    if (mode === 'focus' && activeWindow) {
      void loadDateDetail(activeWindow.propertyId, activeWindow.startDate);
    }
  }, [mode, activeWindow?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  function getPriceFor(w: ReviewQueueWindow): number {
    return editedPrices[w.id] ?? w.suggestedPrice;
  }

  function stepPrice(w: ReviewQueueWindow, delta: number) {
    const cur = getPriceFor(w);
    const next = Math.max(w.floor40, Math.min(w.softCeiling, Math.round((cur + delta) / 100) * 100));
    setEditedPrices((prev) => ({ ...prev, [w.id]: next }));
  }

  async function executeDecision(input: {
    windowId?: string;
    propertyId: number;
    startDate: string;
    endDate: string;
    action: 'post' | 'keep' | 'edit_final';
    priceJpy?: number;
  }) {
    if (input.windowId) {
      setDismissedIds((prev) => new Set(prev).add(input.windowId!));
      setMobileDeckIdx((i) => Math.max(0, Math.min(i, Math.max(0, visibleQueue.length - 2))));
    }
    setBusy(true);
    try {
      const res = await fetch('/api/pricing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const json = await res.json();
      if (!res.ok) {
        if (input.windowId) {
          setDismissedIds((prev) => {
            const next = new Set(prev);
            next.delete(input.windowId!);
            return next;
          });
        }
        throw new Error(json.error || 'Action failed');
      }
      showToast(json.detail || 'Saved');
      await loadWorkspace();
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Decision failed', 'err');
    } finally {
      setBusy(false);
    }
  }

  const activePrice = activeWindow ? getPriceFor(activeWindow) : 0;
  const activeImpact = activeWindow && activeWindow.currentB24 !== null ? (activePrice - activeWindow.currentB24) * activeWindow.nights : 0;
  const activeDeltaPct =
    activeWindow && activeWindow.currentB24 && activeWindow.currentB24 > 0
      ? Math.round(((activePrice - activeWindow.currentB24) / activeWindow.currentB24) * 100)
      : 0;

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--bg)] relative" data-ui-lang={lang}>
      {/* Floating Apple Toast */}
      {toast && (
        <div
          className={`fixed top-4 right-4 z-50 flex items-center gap-2 px-3.5 py-2 rounded-full text-[13px] font-medium shadow-lg border backdrop-blur-md ${
            toast.type === 'err'
              ? 'bg-[var(--surface)] border-red-500/40 text-[var(--danger)]'
              : 'bg-[var(--surface)] border-[var(--border-strong)] text-[var(--text)]'
          }`}
        >
          {toast.type === 'err' ? <AlertTriangle className="w-3.5 h-3.5 text-[var(--danger)]" /> : <CheckCircle2 className="w-3.5 h-3.5 text-[var(--ok)]" />}
          <span>{toast.text}</span>
        </div>
      )}

      {/* Confirmation Modal */}
      {confirmPost && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="rounded-t-3xl sm:rounded-2xl bg-[var(--surface)] border border-[var(--border-strong)] max-w-md w-full p-6 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-[17px] font-semibold text-[var(--text)]">Confirm Rate · {confirmPost.window.unit}</h3>
                <p className="text-[13px] text-[var(--text-secondary)]">
                  {fmtShortDate(confirmPost.window.startDate)}–{fmtShortDate(confirmPost.window.endDate)} ({confirmPost.window.nights} nights)
                </p>
              </div>
              <button type="button" onClick={() => setConfirmPost(null)} className="p-1.5 rounded-full bg-[var(--surface-2)] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-2xl bg-[var(--surface-2)] p-4 grid grid-cols-3 gap-2 text-center">
              <div>
                <div className="text-[11px] uppercase text-[var(--text-secondary)]">Live B24</div>
                <div className="text-[15px] font-semibold tabular-nums">{fmtYen(confirmPost.window.currentB24)}</div>
              </div>
              <div>
                <div className="text-[11px] uppercase text-[var(--text-secondary)]">New Final</div>
                <div className="text-[17px] font-bold text-[var(--accent)] tabular-nums">{fmtYen(confirmPost.price)}</div>
              </div>
              <div>
                <div className="text-[11px] uppercase text-[var(--text-secondary)]">Impact</div>
                <div className="text-[15px] font-semibold text-[var(--ok)] tabular-nums">
                  {confirmPost.window.currentB24 !== null
                    ? `${confirmPost.price >= confirmPost.window.currentB24 ? '+' : ''}${fmtCompactYen((confirmPost.price - confirmPost.window.currentB24) * confirmPost.window.nights)}`
                    : '—'}
                </div>
              </div>
            </div>

            {!data?.pricingWriteOn && (
              <div className="rounded-xl bg-amber-500/[0.08] border border-amber-500/25 px-3.5 py-2.5 text-[12.5px] text-amber-700 dark:text-amber-300 flex items-center gap-2">
                <Lock className="w-4 h-4 shrink-0" />
                <span>Safe Preview Mode — records Final locally without modifying live Beds24 rates.</span>
              </div>
            )}

            <div className="flex gap-2.5 pt-1">
              <button type="button" onClick={() => setConfirmPost(null)} className="apple-btn flex-1 h-11 text-[14px]">
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const { window: w, price } = confirmPost;
                  setConfirmPost(null);
                  void executeDecision({
                    windowId: w.id,
                    propertyId: w.propertyId,
                    startDate: w.startDate,
                    endDate: w.endDate,
                    action: 'post',
                    priceJpy: price,
                  });
                }}
                className="apple-btn apple-btn-primary flex-1 h-11 text-[14px]"
              >
                <Check className="w-4 h-4" />
                <span>{data?.pricingWriteOn ? 'Post Live' : 'Confirm'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* iOS Bottom Sheet / Slide-Over Evidence Drawer */}
      {mobileSheetOpen && detail && (
        <div className="fixed inset-0 z-40 bg-black/55 backdrop-blur-xs flex items-end md:items-center md:justify-end" onClick={() => setMobileSheetOpen(false)}>
          <div
            className="w-full md:max-w-[440px] max-h-[85dvh] md:h-full md:max-h-none rounded-t-3xl md:rounded-none bg-[var(--surface)] border-t md:border-l border-[var(--border)] flex flex-col overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 rounded-full bg-[var(--border-strong)] mx-auto mt-2.5 md:hidden" />
            <div className="px-5 py-3.5 border-b border-[var(--border)] flex items-center justify-between">
              <div>
                <h3 className="text-[16px] font-semibold text-[var(--text)]">
                  {detail.unit} · {detail.date}
                </h3>
                <p className="text-[12px] text-[var(--text-secondary)]">
                  {detail.region} · {weekdayShort(detail.date)} · {detail.periodName || 'Standard'}
                </p>
              </div>
              <button type="button" onClick={() => setMobileSheetOpen(false)} className="p-1.5 rounded-full bg-[var(--surface-2)] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="rounded-xl bg-[var(--surface-2)] p-2.5">
                  <div className="text-[10.5px] text-[var(--text-secondary)]">40% Floor</div>
                  <div className="text-[14px] font-bold tabular-nums">{fmtYen(detail.floor40)}</div>
                </div>
                <div className="rounded-xl bg-[var(--surface-2)] p-2.5">
                  <div className="text-[10.5px] text-[var(--text-secondary)]">Comp Median</div>
                  <div className="text-[14px] font-bold text-violet-400 tabular-nums">{fmtYen(detail.compMedian)}</div>
                </div>
                <div className="rounded-xl bg-[var(--surface-2)] p-2.5">
                  <div className="text-[10.5px] text-[var(--text-secondary)]">Hist. ADR</div>
                  <div className="text-[14px] font-bold tabular-nums">{fmtYen(detail.yoy.samePeriodAdr)}</div>
                </div>
              </div>

              {detail.bookedStay ? (
                <div className="rounded-2xl bg-emerald-500/10 border border-emerald-500/30 p-4">
                  <div className="text-[11.5px] font-semibold uppercase text-[var(--ok)]">Booked &amp; Protected</div>
                  <div className="text-[15px] font-semibold mt-0.5">
                    {detail.bookedStay.guestName} · {detail.bookedStay.guests}G ({detail.bookedStay.ota})
                  </div>
                  <div className="text-[12.5px] text-[var(--text-secondary)]">
                    {detail.bookedStay.checkin} → {detail.bookedStay.checkout} · {fmtYen(detail.bookedStay.nightlyAvg)}/n
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    step={100}
                    value={drillPriceInput}
                    onChange={(e) => setDrillPriceInput(e.target.value)}
                    className="apple-input h-10 px-3 text-[15px] font-bold tabular-nums flex-1"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setMobileSheetOpen(false);
                      void executeDecision({
                        propertyId: detail.propertyId,
                        startDate: detail.date,
                        endDate: detail.date,
                        action: 'post',
                        priceJpy: Number(drillPriceInput),
                      });
                    }}
                    className="apple-btn apple-btn-primary h-10 px-4 text-[13.5px]"
                  >
                    Post
                  </button>
                </div>
              )}

              {(detail.comment || detail.explanation) && (
                <div className="rounded-xl bg-[var(--surface-2)]/70 p-3.5 text-[13px] leading-relaxed text-[var(--text)]/90">
                  {detail.comment || detail.explanation}
                </div>
              )}

              <div className="space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                  Matched Competitors ({detail.comps.length})
                </div>
                <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] overflow-hidden">
                  {detail.comps.length === 0 ? (
                    <div className="p-3.5 text-[13px] text-[var(--text-secondary)]">Inherits shared group comparable set.</div>
                  ) : (
                    detail.comps.map((c) => (
                      <div key={c.slot} className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-[13px]">
                        <div className="min-w-0">
                          <div className="font-medium truncate">{c.name}</div>
                          <div className="text-[11px] text-[var(--text-secondary)]">
                            {c.checkedAt ? `Checked ${c.checkedAt.slice(0, 10)}` : 'Pending refresh'}
                            {c.airbnbUrl && (
                              <a href={c.airbnbUrl} target="_blank" rel="noreferrer" className="ml-2 text-[var(--accent)]">
                                Listing ↗
                              </a>
                            )}
                          </div>
                        </div>
                        <div className="text-right font-semibold tabular-nums shrink-0">{fmtYen(c.nightRate)}</div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* COMPACT ADAPTIVE HEADER */}
      <header className="shrink-0 border-b border-[var(--border)] bg-[var(--surface)] px-4 md:px-6 py-2.5">
        <div className="max-w-[1320px] mx-auto flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 shrink-0">
            <h1 className="text-[17px] md:text-[19px] font-bold tracking-tight text-[var(--text)]">Pricing</h1>
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold px-2.5 py-0.5 rounded-full bg-[var(--surface-2)] border border-[var(--border)] cursor-pointer"
            >
              <span className={`w-2 h-2 rounded-full ${data?.pricingWriteOn ? 'bg-emerald-500' : 'bg-amber-400'}`} />
              <span>{data?.pricingWriteOn ? 'Live' : 'Safe'}</span>
            </button>
          </div>

          <div className="inline-flex p-0.5 rounded-xl bg-[var(--surface-2)] border border-[var(--border)]" role="tablist">
            {(
              [
                ['focus', 'Focus', visibleQueue.length],
                ['pulse', 'Pulse', null],
                ['timeline', 'Dates', null],
              ] as const
            ).map(([k, lbl, badge]) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={mode === k}
                onClick={() => setMode(k)}
                className={`px-3 py-1.5 rounded-[10px] text-[12.5px] font-semibold transition-all flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                  mode === k ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
                }`}
              >
                <span>{lbl}</span>
                {badge !== null && badge > 0 && (
                  <span className="text-[10.5px] font-bold px-1.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] tabular-nums">
                    {badge}
                  </span>
                )}
              </button>
            ))}
          </div>

          <div className="hidden md:flex items-center gap-2">
            {data && data.stats.totalPotentialUpsideJpy > 0 && (
              <span className="text-[12px] font-bold px-2.5 py-1 rounded-full bg-emerald-500/12 text-[var(--ok)] tabular-nums">
                +{fmtCompactYen(data.stats.totalPotentialUpsideJpy)}
              </span>
            )}
            <div className="inline-flex p-0.5 rounded-lg bg-[var(--surface-2)] border border-[var(--border)]">
              {(['All', 'Furano', 'Otaru', 'Sapporo'] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setRegion(r)}
                  className={`px-2.5 py-1 rounded-md text-[12px] font-semibold cursor-pointer ${
                    region === r ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm' : 'text-[var(--text-secondary)]'
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>
            <button type="button" onClick={() => void loadWorkspace()} aria-label="Refresh" className="apple-btn !min-h-[30px] h-8 w-8 !px-0">
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </header>

      {/* MAIN CONTENT */}
      {loading ? (
        <div className="flex-1 flex items-center justify-center text-[13.5px] text-[var(--text-secondary)]">Loading...</div>
      ) : mode === 'focus' ? (
        visibleQueue.length === 0 || !activeWindow ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-2.5">
            <div className="w-14 h-14 rounded-2xl bg-emerald-500/15 text-[var(--ok)] flex items-center justify-center">
              <CheckCircle2 className="w-8 h-8" strokeWidth={1.7} />
            </div>
            <h2 className="text-[18px] font-bold text-[var(--text)]">All Clear</h2>
          </div>
        ) : (
          <div className="flex-1 min-h-0 flex overflow-hidden">
            {/* MOBILE: 1-SCREEN FOCUS CARD (ZERO SCROLL, MAX 5 WORDS PER LABEL) */}
            <div className="md:hidden flex-1 min-h-0 flex flex-col justify-between p-4 gap-3 overflow-hidden">
              <div className="flex items-center justify-between shrink-0">
                <div className="text-[13px] font-bold text-[var(--text-secondary)] tabular-nums">
                  {Math.min(mobileDeckIdx + 1, visibleQueue.length)} / {visibleQueue.length}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={mobileDeckIdx <= 0}
                    onClick={() => {
                      const next = Math.max(0, mobileDeckIdx - 1);
                      setMobileDeckIdx(next);
                      setSelectedWindowId(visibleQueue[next].id);
                    }}
                    className="p-1.5 rounded-xl bg-[var(--surface)] border border-[var(--border)] disabled:opacity-35"
                    aria-label="Previous"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    disabled={mobileDeckIdx >= visibleQueue.length - 1}
                    onClick={() => {
                      const next = Math.min(visibleQueue.length - 1, mobileDeckIdx + 1);
                      setMobileDeckIdx(next);
                      setSelectedWindowId(visibleQueue[next].id);
                    }}
                    className="p-1.5 rounded-xl bg-[var(--surface)] border border-[var(--border)] disabled:opacity-35"
                    aria-label="Next"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] p-5 shadow-md flex-1 min-h-0 flex flex-col justify-between">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`w-2.5 h-2.5 rounded-full ${
                          activeWindow.flags.includes('below_floor') ? 'bg-red-500' : activeImpact > 0 ? 'bg-emerald-500' : 'bg-amber-400'
                        }`}
                      />
                      <h2 className="text-[22px] font-bold tracking-tight text-[var(--text)]">{activeWindow.unit}</h2>
                    </div>
                    <div className="text-[13.5px] font-medium text-[var(--text-secondary)] tabular-nums mt-0.5 pl-4.5">
                      {fmtShortDate(activeWindow.startDate)}
                      {activeWindow.nights > 1 ? `–${fmtShortDate(activeWindow.endDate)}` : ''} · {activeWindow.nights}n
                    </div>
                  </div>
                  <div
                    className={`px-3 py-1.5 rounded-2xl text-right tabular-nums font-bold text-[16px] ${
                      activeImpact > 0 ? 'bg-emerald-500/15 text-[var(--ok)]' : 'bg-amber-500/15 text-amber-500'
                    }`}
                  >
                    {activeImpact > 0 ? '+' : ''}
                    {fmtCompactYen(activeImpact)}
                  </div>
                </div>

                <div className="rounded-2xl bg-[var(--surface-2)]/60 p-4">
                  <PriceRangeGauge
                    floor40={activeWindow.floor40}
                    currentB24={activeWindow.currentB24}
                    compMedian={activeWindow.compMedian}
                    targetPrice={activePrice}
                  />
                </div>

                <div className="flex items-center justify-between gap-3 rounded-2xl bg-[var(--surface-2)] p-2.5">
                  <button
                    type="button"
                    onClick={() => stepPrice(activeWindow, -500)}
                    className="w-12 h-12 rounded-xl bg-[var(--surface)] border border-[var(--border)] flex items-center justify-center active:scale-95"
                    aria-label="Decrease ¥500"
                  >
                    <Minus className="w-5 h-5" />
                  </button>
                  <div className="text-[28px] font-bold tracking-tight tabular-nums text-[var(--text)]">
                    {fmtYen(activePrice)}
                  </div>
                  <button
                    type="button"
                    onClick={() => stepPrice(activeWindow, 500)}
                    className="w-12 h-12 rounded-xl bg-[var(--surface)] border border-[var(--border)] flex items-center justify-center active:scale-95"
                    aria-label="Increase ¥500"
                  >
                    <Plus className="w-5 h-5" />
                  </button>
                </div>

                <div className="flex justify-center">
                  <button
                    type="button"
                    onClick={() => {
                      void loadDateDetail(activeWindow.propertyId, activeWindow.startDate);
                      setMobileSheetOpen(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-[var(--surface-2)] text-[13px] font-semibold text-[var(--accent)]"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Details</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      executeDecision({
                        windowId: activeWindow.id,
                        propertyId: activeWindow.propertyId,
                        startDate: activeWindow.startDate,
                        endDate: activeWindow.endDate,
                        action: 'keep',
                      })
                    }
                    className="apple-btn h-12 rounded-2xl text-[15px] font-semibold"
                  >
                    Keep {fmtCompactYen(activeWindow.currentB24)}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmPost({ window: activeWindow, price: activePrice })}
                    className="apple-btn apple-btn-primary h-12 rounded-2xl text-[15px] font-semibold"
                  >
                    Post {fmtCompactYen(activePrice)}
                  </button>
                </div>
              </div>
            </div>

            {/* DESKTOP: 1-SCREEN SPLIT COCKPIT */}
            <div className="hidden md:flex flex-1 min-h-0 max-w-[1320px] w-full mx-auto overflow-hidden">
              <aside className="w-[340px] lg:w-[370px] shrink-0 border-r border-[var(--border)] bg-[var(--surface)] flex flex-col min-h-0">
                <div className="px-4 py-2.5 border-b border-[var(--border)] flex items-center justify-between text-[12px] font-semibold text-[var(--text-secondary)]">
                  <span>Top Impact</span>
                  <span className="tabular-nums">Occ {data?.stats.avgPortfolioOcc30d}%</span>
                </div>
                <div className="flex-1 overflow-y-auto divide-y divide-[var(--border)]">
                  {visibleQueue.slice(0, 60).map((w) => {
                    const selected = activeWindow.id === w.id;
                    const p = getPriceFor(w);
                    const imp = w.currentB24 !== null ? (p - w.currentB24) * w.nights : 0;
                    const dotCls = w.flags.includes('below_floor') ? 'bg-red-500' : imp > 0 ? 'bg-emerald-500' : 'bg-amber-400';
                    return (
                      <button
                        key={w.id}
                        type="button"
                        onClick={() => setSelectedWindowId(w.id)}
                        className={`w-full text-left px-4 py-3 transition-colors cursor-pointer space-y-2 ${
                          selected ? 'bg-[var(--accent-soft)] border-l-[3px] border-l-[var(--accent)]' : 'hover:bg-[var(--surface-hover)]/60'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0 flex items-center gap-2">
                            <span className={`w-2 h-2 rounded-full shrink-0 ${dotCls}`} />
                            <span className="text-[14px] font-semibold text-[var(--text)] truncate">{w.unit}</span>
                            <span className="text-[11.5px] text-[var(--text-secondary)] tabular-nums shrink-0">
                              {fmtShortDate(w.startDate)} ({w.nights}n)
                            </span>
                          </div>
                          <span
                            className={`shrink-0 tabular-nums font-bold text-[13px] ${
                              imp > 0 ? 'text-[var(--ok)]' : 'text-amber-500'
                            }`}
                          >
                            {imp > 0 ? '+' : ''}
                            {fmtCompactYen(imp)}
                          </span>
                        </div>

                        <PriceRangeGauge
                          floor40={w.floor40}
                          currentB24={w.currentB24}
                          compMedian={w.compMedian}
                          targetPrice={p}
                          compact
                        />
                      </button>
                    );
                  })}
                </div>
              </aside>

              {/* Right Studio: Sleek 1-Screen Rate Controls (Explanations Tucked Behind Details Button) */}
              <div className="flex-1 min-w-0 overflow-hidden p-6 lg:p-8 flex flex-col justify-center">
                <div className="max-w-[680px] w-full mx-auto space-y-5">
                  <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] p-6 sm:p-7 space-y-6 shadow-xs">
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <div className="flex items-center gap-2.5">
                          <span
                            className={`w-2.5 h-2.5 rounded-full ${
                              activeWindow.flags.includes('below_floor') ? 'bg-red-500' : activeImpact > 0 ? 'bg-emerald-500' : 'bg-amber-400'
                            }`}
                          />
                          <h2 className="text-[26px] font-bold tracking-tight text-[var(--text)]">{activeWindow.unit}</h2>
                        </div>
                        <div className="text-[14px] text-[var(--text-secondary)] tabular-nums mt-0.5 pl-5">
                          {fmtShortDate(activeWindow.startDate)}
                          {activeWindow.nights > 1 ? `–${fmtShortDate(activeWindow.endDate)}` : ''} · {activeWindow.nights}n
                        </div>
                      </div>

                      <div
                        className={`text-[28px] font-bold tabular-nums flex items-center gap-1 ${
                          activeImpact > 0 ? 'text-[var(--ok)]' : 'text-amber-500'
                        }`}
                      >
                        {activeImpact > 0 ? <ArrowUpRight className="w-6 h-6" /> : <ArrowDownRight className="w-6 h-6" />}
                        {activeImpact > 0 ? '+' : ''}
                        {fmtCompactYen(activeImpact)}
                      </div>
                    </div>

                    <div className="rounded-2xl bg-[var(--surface-2)]/60 p-4">
                      <PriceRangeGauge
                        floor40={activeWindow.floor40}
                        currentB24={activeWindow.currentB24}
                        compMedian={activeWindow.compMedian}
                        targetPrice={activePrice}
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-4">
                      <div className="flex items-center gap-2">
                        <button type="button" onClick={() => stepPrice(activeWindow, -500)} className="apple-btn !min-h-[42px] h-11 w-11 !px-0 rounded-xl">
                          <Minus className="w-4 h-4" />
                        </button>
                        <input
                          type="number"
                          step={100}
                          value={activePrice}
                          onChange={(e) => setEditedPrices((prev) => ({ ...prev, [activeWindow.id]: Number(e.target.value) || activeWindow.floor40 }))}
                          className="apple-input h-11 w-36 px-3 text-center text-[20px] font-bold tabular-nums"
                        />
                        <button type="button" onClick={() => stepPrice(activeWindow, 500)} className="apple-btn !min-h-[42px] h-11 w-11 !px-0 rounded-xl">
                          <Plus className="w-4 h-4" />
                        </button>

                        <button
                          type="button"
                          onClick={() => setEditedPrices((prev) => ({ ...prev, [activeWindow.id]: activeWindow.suggestedPrice }))}
                          className="ml-1 px-3 py-1.5 rounded-full text-[12px] font-semibold bg-[var(--accent-soft)] text-[var(--accent)] cursor-pointer"
                        >
                          AI {fmtCompactYen(activeWindow.suggestedPrice)}
                        </button>
                        {activeWindow.compMedian && (
                          <button
                            type="button"
                            onClick={() =>
                              setEditedPrices((prev) => ({
                                ...prev,
                                [activeWindow.id]: Math.max(activeWindow.floor40, Math.round(activeWindow.compMedian! / 100) * 100),
                              }))
                            }
                            className="px-3 py-1.5 rounded-full text-[12px] font-semibold bg-violet-500/15 text-violet-400 cursor-pointer"
                          >
                            Comp {fmtCompactYen(activeWindow.compMedian)}
                          </button>
                        )}
                      </div>

                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            executeDecision({
                              windowId: activeWindow.id,
                              propertyId: activeWindow.propertyId,
                              startDate: activeWindow.startDate,
                              endDate: activeWindow.endDate,
                              action: 'keep',
                            })
                          }
                          className="apple-btn h-11 px-4 text-[14px] rounded-xl"
                        >
                          Keep {fmtCompactYen(activeWindow.currentB24)}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setConfirmPost({ window: activeWindow, price: activePrice })}
                          className="apple-btn apple-btn-primary h-11 px-5 text-[14px] rounded-xl"
                        >
                          <Check className="w-4 h-4" />
                          <span>Post {fmtCompactYen(activePrice)}</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* 3 Minimal Visual Signal Tiles + Tap-for-Details Trigger */}
                  <div className="grid grid-cols-3 gap-4">
                    <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] p-4.5 flex flex-col justify-between">
                      <span className="text-[12px] font-semibold text-[var(--text-secondary)]">Margin</span>
                      <div className="text-[24px] font-bold tabular-nums text-[var(--ok)] mt-1">
                        {activeWindow.estMarginPct !== null ? `${activeWindow.estMarginPct}%` : '≥40%'}
                      </div>
                    </div>

                    <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] p-4.5 flex flex-col justify-between">
                      <span className="text-[12px] font-semibold text-[var(--text-secondary)]">Comp Median</span>
                      <div className="text-[24px] font-bold tabular-nums text-violet-400 mt-1">
                        {fmtCompactYen(activeWindow.compMedian)}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        void loadDateDetail(activeWindow.propertyId, activeWindow.startDate);
                        setMobileSheetOpen(true);
                      }}
                      className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] hover:border-[var(--accent)] p-4.5 flex flex-col justify-between text-left cursor-pointer transition-colors"
                    >
                      <span className="text-[12px] font-semibold text-[var(--accent)]">Evidence</span>
                      <div className="flex items-center justify-between text-[18px] font-bold text-[var(--text)] mt-1">
                        <span>Details</span>
                        <ChevronRight className="w-5 h-5 text-[var(--accent)]" />
                      </div>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )
      ) : mode === 'pulse' && data ? (
        /* ====================== MODE 2: VISUAL PORTFOLIO PULSE (ADAPTIVE CARDS ON iPHONE + MATRIX ON DESKTOP) ====================== */
        <div className="flex-1 min-h-0 overflow-y-auto px-4 md:px-6 py-4">
          <div className="max-w-[1380px] mx-auto space-y-4 pb-8">
            {/* Mobile Adaptive Unit Sparkbar Cards (ZERO horizontal spreadsheet scroll!) */}
            <div className="md:hidden space-y-3">
              {data.heatmapRows.map((row) => (
                <div key={row.propertyId} className="rounded-2xl bg-[var(--surface)] border border-[var(--border)] p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-[15.5px] font-semibold text-[var(--text)]">{row.unit}</div>
                      <div className="text-[12px] text-[var(--text-secondary)]">
                        {row.region} · Floor {fmtYen(row.floor40)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setMode('timeline')}
                      className="text-[12.5px] font-semibold text-[var(--accent)]"
                    >
                      Dates ›
                    </button>
                  </div>
                  <div className="grid grid-cols-6 gap-1.5">
                    {row.months.slice(0, 6).map((m) => (
                      <button
                        key={m.month}
                        type="button"
                        onClick={() => {
                          setCalStart(`${m.month}-01`);
                          setMode('timeline');
                        }}
                        className="rounded-xl bg-[var(--surface-2)]/75 p-1.5 text-center space-y-1"
                      >
                        <div className="text-[10px] text-[var(--text-secondary)]">{m.label.split(' ')[0]}</div>
                        <div className="h-10 w-full rounded-md bg-[var(--bg)] flex items-end overflow-hidden p-0.5">
                          <div
                            className={`w-full rounded-xs ${
                              m.occPct >= 65 ? 'bg-emerald-500' : m.occPct >= 30 ? 'bg-[var(--accent)]' : 'bg-amber-500/75'
                            }`}
                            style={{ height: `${Math.max(8, m.occPct)}%` }}
                          />
                        </div>
                        <div className="text-[11px] font-bold tabular-nums">{m.occPct}%</div>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop 12-Month Heatmap Matrix */}
            <div className="hidden md:block rounded-2xl bg-[var(--surface)] border border-[var(--border)] overflow-x-auto">
              <table className="w-full border-collapse text-[12.5px]">
                <thead>
                  <tr className="border-b border-[var(--border)] bg-[var(--surface-2)]/65">
                    <th className="sticky left-0 z-10 bg-[var(--surface)] border-r border-[var(--border)] px-4 py-3 text-left min-w-[145px] font-semibold">
                      Unit (Click cell → Timeline)
                    </th>
                    {data.heatmapMonths.map((m) => (
                      <th key={m.month} className="px-2 py-2.5 text-center min-w-[88px] font-semibold text-[var(--text-secondary)]">
                        {m.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {data.heatmapRows.map((row) => (
                    <tr key={row.propertyId}>
                      <td className="sticky left-0 z-10 bg-[var(--surface)] border-r border-[var(--border)] px-4 py-2.5 whitespace-nowrap">
                        <div className="font-semibold text-[13.5px] text-[var(--text)]">{row.unit}</div>
                        <div className="text-[11px] text-[var(--text-secondary)]">{row.region}</div>
                      </td>
                      {row.months.map((m) => {
                        const isMostlyClosed = m.bookedNights === 0 && m.closedNights >= Math.floor(m.totalNights * 0.8);
                        const heatBg = isMostlyClosed
                          ? 'bg-[var(--surface-2)]/40 text-[var(--text-secondary)]/70 border border-dashed border-[var(--border)]'
                          : m.occPct >= 75
                            ? 'bg-emerald-500/22 text-emerald-700 dark:text-emerald-300'
                            : m.occPct >= 45
                              ? 'bg-blue-500/15 text-blue-700 dark:text-blue-300'
                              : m.occPct >= 20
                                ? 'bg-amber-500/14 text-amber-700 dark:text-amber-300'
                                : 'bg-[var(--surface-2)]/70 text-[var(--text-secondary)]';
                        return (
                          <td key={m.month} className="p-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setCalStart(`${m.month}-01`);
                                setMode('timeline');
                              }}
                              className={`w-full rounded-xl p-2 text-center transition-transform hover:scale-[1.03] cursor-pointer ${heatBg}`}
                            >
                              <div className="text-[13.5px] font-bold tabular-nums">{isMostlyClosed ? 'Closed' : `${m.occPct}%`}</div>
                              <div className="text-[10.5px] opacity-85 tabular-nums">
                                {m.avgB24 ? fmtCompactYen(m.avgB24) : '—'}
                              </div>
                              {m.pickup72hNights > 0 && (
                                <div className="mt-0.5 inline-flex items-center gap-0.5 text-[10px] font-semibold">
                                  <Flame className="w-2.5 h-2.5" />+{m.pickup72hNights}n
                                </div>
                              )}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : data ? (
        /* ====================== MODE 3: 3-LINE TIMELINE (TAP ANY CELL -> SHEET) ====================== */
        <div className="flex-1 min-h-0 overflow-y-auto px-4 md:px-6 py-4">
          <div className="max-w-[1380px] mx-auto space-y-3 pb-8">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <button type="button" onClick={() => setCalStart(addDays(calStart || data.today, -14))} className="apple-btn !min-h-[32px] h-8 px-2.5 text-[12.5px]">
                  <ChevronLeft className="w-4 h-4" />
                  <span>14d</span>
                </button>
                <button type="button" onClick={() => setCalStart(data.today)} className="apple-btn !min-h-[32px] h-8 px-3 text-[12.5px]">
                  <CalendarIcon className="w-3.5 h-3.5" />
                  <span>Today</span>
                </button>
                <button type="button" onClick={() => setCalStart(addDays(calStart || data.today, 14))} className="apple-btn !min-h-[32px] h-8 px-2.5 text-[12.5px]">
                  <span>14d</span>
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
              <div className="flex items-center gap-3 text-[12px] text-[var(--text-secondary)]">
                <span>
                  <strong>B24</strong> / <span className="text-[var(--accent)]">AI</span> / <span className="text-[var(--ok)]">Final</span>
                </span>
                <div className="inline-flex p-0.5 rounded-lg bg-[var(--surface-2)] border border-[var(--border)]">
                  {[30, 60, 90].map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setCalDays(d)}
                      className={`px-2 py-0.5 rounded text-[11.5px] font-medium cursor-pointer ${
                        calDays === d ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm' : ''
                      }`}
                    >
                      {d}d
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="rounded-2xl bg-[var(--surface)] border border-[var(--border)] overflow-x-auto">
              <table className="border-collapse text-[12px]">
                <thead>
                  <tr className="border-b border-[var(--border)] bg-[var(--surface-2)]/70">
                    <th className="sticky left-0 z-10 bg-[var(--surface)] border-r border-[var(--border)] px-3.5 py-2.5 text-left min-w-[132px] font-semibold">
                      Unit
                    </th>
                    {data.calendarDates.map((d) => {
                      const wd = weekdayShort(d);
                      const isWknd = wd === 'Fri' || wd === 'Sat';
                      return (
                        <th key={d} className={`px-2 py-2 text-center min-w-[80px] border-r border-[var(--border)]/60 font-medium ${isWknd ? 'text-[var(--accent)]' : 'text-[var(--text-secondary)]'}`}>
                          <div className="tabular-nums font-semibold">{fmtShortDate(d)}</div>
                          <div className="text-[10.5px]">{wd}</div>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {data.calendarRows.map((row) => (
                    <tr key={row.propertyId}>
                      <td className="sticky left-0 z-10 bg-[var(--surface)] border-r border-[var(--border)] px-3.5 py-2 whitespace-nowrap">
                        <div className="font-semibold text-[13px] text-[var(--text)]">{row.unit}</div>
                        <div className="text-[10.5px] text-[var(--text-secondary)] tabular-nums">Flr {fmtCompactYen(row.floor40)}</div>
                      </td>
                      {row.cells.map((cell) => (
                        <td
                          key={cell.date}
                          onClick={() => {
                            void loadDateDetail(row.propertyId, cell.date);
                            setMobileSheetOpen(true);
                          }}
                          className={`px-1.5 py-1.5 border-r border-[var(--border)]/50 cursor-pointer transition-colors align-top ${
                            cell.booked
                              ? 'bg-emerald-500/12 hover:bg-emerald-500/20'
                              : cell.belowFloor
                                ? 'bg-red-500/10 hover:bg-red-500/18'
                                : cell.decisionStatus === 'posted'
                                  ? 'bg-blue-500/8'
                                  : 'hover:bg-[var(--surface-hover)]'
                          }`}
                        >
                          {cell.booked ? (
                            <div className="text-[10.5px] font-medium text-[var(--ok)] leading-tight line-clamp-3">{cell.stayLabel}</div>
                          ) : (
                            <div className="space-y-0.5 text-right tabular-nums leading-tight">
                              <div className={cell.belowFloor ? 'text-[var(--danger)] font-semibold' : 'text-[var(--text)]/85'}>
                                {cell.b24 ? cell.b24.toLocaleString() : '—'}
                              </div>
                              <div className="text-[var(--accent)]">{cell.ai ? cell.ai.toLocaleString() : '—'}</div>
                              <div className={cell.final ? 'text-[var(--ok)] font-semibold' : 'text-[var(--text-secondary)]/45'}>
                                {cell.final ? cell.final.toLocaleString() : '—'}
                              </div>
                            </div>
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
