'use client';

import {
  ArrowUpRight,
  ChevronRight,
  Download,
  Minus,
  Plus,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  evalInboxLight,
  evalOccupancyLight,
  evalPricingLight,
  evalRevenueLight,
  evalReviewsLight,
  evalSystemLight,
  evalTaxLight,
  type TrafficLight,
} from '@/lib/services/cockpit-signals';
import type { SystemHealthOverview } from '@/lib/services/health';
import type { CalendarCell, ReviewQueueWindow } from '@/lib/services/pricing';
import type { FinancialUnitRow, ReportPeriodKey } from '@/lib/services/reports';
import type { ReservationSummary, UiLang, UserSessionInfo } from '@/lib/types';

type TabKey = 'cockpit' | 'messages' | 'properties' | 'pricing' | 'reports' | 'settings';
type SheetKind = 'revenue' | 'occupancy' | 'pricing' | 'inbox' | 'reviews' | 'system' | 'tax' | null;
type DotColor = TrafficLight;

interface TrendPoint {
  month: string;
  label: string;
  isCurrent: boolean;
  isFuture: boolean;
  grossRevenue: number;
  grossMargin: number;
  occPct: number;
}

interface FinancialPayload {
  range: { start: string; end: string; label: string };
  kpis: {
    grossRevenue: number;
    payout: number;
    commission: number;
    cleaningCost: number;
    mgmtFee: number;
    grossMargin: number;
    grossMarginPct: number;
    fixedCost: number;
    netProfit: number;
    occPct: number;
    adr: number;
    revpar: number;
    bookings: number;
    occupiedNights: number;
    availableNights: number;
    missingIssueCount?: number;
  } | null;
  monthlyTrend?: TrendPoint[];
  units: FinancialUnitRow[];
}

interface PricingPayload {
  pricingWriteOn: boolean;
  today?: string;
  reviewQueue: ReviewQueueWindow[];
  calendarDates?: string[];
  calendarRows?: Array<{
    propertyId: number;
    unit: string;
    region: string;
    cells: CalendarCell[];
  }>;
  stats: {
    pendingWindows: number;
    belowFloorNights: number;
    staleCompUnits: number;
    avgPortfolioOcc30d: number;
    totalPotentialUpsideJpy: number;
  };
}

interface ReviewsPayload {
  summary: { total: number; unreplied: number; unrepliedRecent?: number; openActions: number };
  reviews: Array<{
    id: number;
    unit: string;
    ota: string;
    review_date: string;
    reviewer_name: string | null;
    overall_score: number | null;
    score_scale: number;
    comments: string | null;
    positive_text: string | null;
    negative_text: string | null;
    draft_reply: string | null;
    reply_status: string;
    isRecent?: boolean;
  }>;
  scorecards: Array<{
    propertyId: number;
    unit: string;
    abbScore: number | null;
    bkgScore: number | null;
    totalReviews: number;
    unreplied: number;
  }>;
}

interface TaxPayload {
  month: string;
  totalTaxDue: number;
  totalGuestNights: number;
  byJurisdiction: Array<{ jurisdiction: string; guestNights: number; taxDue: number; stays: number }>;
  byUnit: Array<{
    propertyId: number;
    unit: string;
    region: string;
    stayNights: number;
    guestNights: number;
    prefecturalTax: number;
    municipalTax: number;
    totalTax: number;
    missingRateCount?: number;
  }>;
}

function fmtCompactYen(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}¥${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 10_000) return `${sign}¥${Math.round(abs / 1000)}k`;
  return `${sign}¥${Math.round(abs).toLocaleString()}`;
}

function fmtYen(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  const r = Math.round(n);
  return `${r < 0 ? '-' : ''}¥${Math.abs(r).toLocaleString()}`;
}

function fmtShortDate(iso: string): string {
  const [, m, d] = iso.split('-');
  return `${Number(m)}/${Number(d)}`;
}

function StatusDot({ color, pulse = false, size = 'md' }: { color: DotColor; pulse?: boolean; size?: 'sm' | 'md' | 'lg' }) {
  const dim = size === 'sm' ? 'w-2 h-2' : size === 'lg' ? 'w-3 h-3' : 'w-2.5 h-2.5';
  const cls =
    color === 'green'
      ? 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.55)]'
      : color === 'amber'
        ? 'bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.55)]'
        : 'bg-red-500 shadow-[0_0_8px_rgba(239,68,68,0.65)]';
  return <span className={`inline-block rounded-full shrink-0 ${dim} ${cls} ${pulse ? 'animate-pulse' : ''}`} />;
}

function RingGauge({ pct, color }: { pct: number; color: DotColor }) {
  const clamped = Math.max(0, Math.min(100, pct));
  const r = 34;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - clamped / 100);
  const stroke =
    color === 'green' ? 'var(--ok)' : color === 'amber' ? '#f59e0b' : 'var(--danger)';

  return (
    <div className="relative w-[84px] h-[84px] sm:w-[104px] sm:h-[104px] flex items-center justify-center">
      <svg viewBox="0 0 84 84" className="w-full h-full -rotate-90">
        <circle cx="42" cy="42" r={r} fill="none" stroke="var(--surface-2)" strokeWidth="7" />
        <circle
          cx="42"
          cy="42"
          r={r}
          fill="none"
          stroke={stroke}
          strokeWidth="7"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={offset}
          className="transition-all duration-500"
        />
      </svg>
      <span className="absolute text-[22px] sm:text-[26px] font-bold tracking-tight tabular-nums text-[var(--text)]">
        {Math.round(clamped)}%
      </span>
    </div>
  );
}

const SHORT_PIPELINE_NAMES: Record<string, string> = {
  beds24_bookings: 'Bookings',
  beds24_rates: 'Daily Rates',
  comp_collector: 'Comp Quotes',
  financial_integrity: 'Financials',
  pricing_guardrails: 'Price Floors',
  reviews_sync: 'Reviews',
  reviews_inbox: 'Reviews',
  mirror_backup: 'Backup',
  storage_guard: 'Storage',
};

export function CockpitView({
  user,
  lang,
  sseTick,
  onLangChange,
  onNavigateTab,
}: {
  user: UserSessionInfo;
  lang: UiLang;
  sseTick: number;
  onLangChange: (next: UiLang) => void;
  onNavigateTab: (tab: TabKey) => void;
}) {
  const isAdmin = user.role === 'owner';
  const [period, setPeriod] = useState<ReportPeriodKey>('this_month');
  const [sheet, setSheet] = useState<SheetKind>(null);
  const [syncing, setSyncing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const [financial, setFinancial] = useState<FinancialPayload | null>(null);
  const [pricing, setPricing] = useState<PricingPayload | null>(null);
  const [reservations, setReservations] = useState<ReservationSummary[]>([]);
  const [reviews, setReviews] = useState<ReviewsPayload | null>(null);
  const [tax, setTax] = useState<TaxPayload | null>(null);
  const [health, setHealth] = useState<SystemHealthOverview | null>(null);

  const [quickPrice, setQuickPrice] = useState<number | null>(null);
  const [draftedReplies, setDraftedReplies] = useState<Record<number, string>>({});
  const [activeTrendIdx, setActiveTrendIdx] = useState<number | null>(null);
  const [taxExportedMonth, setTaxExportedMonth] = useState<string | null>(null);

  const flash = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 2400);
    return () => clearTimeout(id);
  }, [toast]);

  const loadAll = useCallback(async () => {
    const [fRes, pRes, rRes, revRes, tRes, hRes] = await Promise.all([
      fetch(`/api/reports?view=financial&period=${period}`),
      fetch('/api/pricing'),
      fetch('/api/reservations'),
      fetch('/api/reports?view=reviews'),
      fetch('/api/reports?view=tax'),
      fetch('/api/health'),
    ]);
    if (fRes.ok) setFinancial(await fRes.json());
    if (pRes.ok) {
      const pd = (await pRes.json()) as PricingPayload;
      setPricing(pd);
      if (pd.reviewQueue[0]) setQuickPrice(pd.reviewQueue[0].suggestedPrice);
    }
    if (rRes.ok) {
      const rd = (await rRes.json()) as { items?: ReservationSummary[] };
      setReservations(rd.items || []);
    }
    if (revRes.ok) setReviews(await revRes.json());
    if (tRes.ok) setTax(await tRes.json());
    if (hRes.ok) {
      const hd = (await hRes.json()) as { health: SystemHealthOverview };
      setHealth(hd.health || null);
    }
  }, [period]);

  useEffect(() => {
    void loadAll();
  }, [loadAll, sseTick]);

  async function runQuickAutoHeal() {
    setSyncing(true);
    try {
      const res = await fetch('/api/health', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'auto_heal' }),
      });
      if (res.ok) {
        const d = await res.json();
        if (d.health) setHealth(d.health);
        flash(lang === 'ja' ? '同期・修復完了' : 'Synced & fixed');
      }
      await loadAll();
    } finally {
      setSyncing(false);
    }
  }

  async function submitQuickPricing(action: 'keep' | 'post') {
    const top = pricing?.reviewQueue[0];
    if (!top) return;
    setBusy(true);
    try {
      const res = await fetch('/api/pricing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          windowId: top.id,
          propertyId: top.propertyId,
          startDate: top.startDate,
          endDate: top.endDate,
          action,
          priceJpy: action === 'post' ? (quickPrice ?? top.suggestedPrice) : undefined,
        }),
      });
      if (res.ok) {
        flash(action === 'post' ? 'Rate saved' : 'Kept current rate');
        await loadAll();
      }
    } finally {
      setBusy(false);
    }
  }

  async function draftReview(reviewId: number) {
    setBusy(true);
    try {
      const res = await fetch('/api/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'draft_reply', reviewId }),
      });
      if (res.ok) {
        const d = await res.json();
        setDraftedReplies((prev) => ({ ...prev, [reviewId]: d.draft }));
      }
    } finally {
      setBusy(false);
    }
  }

  function exportTaxCsv() {
    if (!tax) return;
    const rows = [
      ['Month', 'Unit', 'Region', 'Nights', 'Guest-Nights', 'Prefectural', 'Municipal', 'Total'],
      ...tax.byUnit.map((u) => [
        tax.month, u.unit, u.region, String(u.stayNights), String(u.guestNights),
        String(u.prefecturalTax), String(u.municipalTax), String(u.totalTax),
      ]),
    ];
    const csv = rows.map((r) => r.map((v) => `"${v.replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tax-${tax.month}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    try {
      window.localStorage.setItem(`str_tax_exported_${tax.month}`, '1');
    } catch {
      // ignore storage restrictions
    }
    setTaxExportedMonth(tax.month);
    flash('CSV exported');
  }

  // Deterministic Cockpit Traffic-Light Rules
  const kpis = financial?.kpis;
  const marginPct = kpis?.grossMarginPct ?? 0;
  const revSignal = evalRevenueLight({
    netProfit: kpis?.netProfit ?? 0,
    grossMarginPct: marginPct,
    missingIssueCount: kpis?.missingIssueCount ?? 0,
    bookings: kpis?.bookings ?? 0,
  });
  const revDot: DotColor = revSignal.color;

  const occPct = kpis?.occPct ?? pricing?.stats.avgPortfolioOcc30d ?? 0;
  const emptyNext14dUnits = useMemo(() => {
    const rows = pricing?.calendarRows || [];
    if (!rows.length) return [];
    return rows
      .filter((r) => {
        const next14 = r.cells.slice(0, 14);
        return next14.length > 0 && !next14.some((c) => c.booked);
      })
      .map((r) => r.unit);
  }, [pricing]);
  const activeMonthNum = useMemo(() => {
    const start = financial?.range.start;
    if (start && /^\d{4}-\d{2}/.test(start)) return Number(start.slice(5, 7));
    return new Date().getMonth() + 1;
  }, [financial]);
  const occSignal = evalOccupancyLight({
    occPct,
    monthNumber: activeMonthNum,
    emptyNext14dUnits,
  });
  const occDot: DotColor = occSignal.color;

  const pendingPricing = pricing?.stats.pendingWindows ?? 0;
  const belowFloor = pricing?.stats.belowFloorNights ?? 0;
  const upside = pricing?.stats.totalPotentialUpsideJpy ?? 0;
  const nearTermPending = useMemo(() => {
    const queue = pricing?.reviewQueue || [];
    const baseIso = pricing?.today || new Date().toISOString().slice(0, 10);
    const [y, m, d] = baseIso.split('-').map(Number);
    const cutoff = new Date(Date.UTC(y, m - 1, d + 30)).toISOString().slice(0, 10);
    return queue.filter((w) => w.startDate <= cutoff).length;
  }, [pricing]);
  const pricingSignal = evalPricingLight({
    belowFloorNights: belowFloor,
    nearTermPendingCount: nearTermPending,
  });
  const pricingDot: DotColor = pricingSignal.color;
  const topWindow = pricing?.reviewQueue[0] || null;

  const waitingMsgs = useMemo(
    () => reservations.filter((r) => Boolean(r.needs_reply) && !r.reply_not_required),
    [reservations]
  );
  const inboxSignal = useMemo(() => {
    const nowMs = Date.now();
    const jstNow = new Date(nowMs + 9 * 3600_000);
    const todayJst = jstNow.toISOString().slice(0, 10);
    const tomorrowJst = new Date(nowMs + 33 * 3600_000).toISOString().slice(0, 10);
    return evalInboxLight({
      waiting: waitingMsgs.map((r) => ({
        checkin: r.checkin,
        checkout: r.checkout,
        last_message_at: r.last_message_at ?? null,
      })),
      todayJst,
      tomorrowJst,
      nowMs,
    });
  }, [waitingMsgs]);
  const inboxDot: DotColor = inboxSignal.color;
  const repliedPct = reservations.length > 0 ? Math.round(((reservations.length - waitingMsgs.length) / reservations.length) * 100) : 100;

  const avgReviewScore = useMemo(() => {
    const scores: number[] = [];
    for (const s of reviews?.scorecards || []) {
      if (s.abbScore) scores.push(s.abbScore);
      if (s.bkgScore) scores.push(s.bkgScore / 2);
    }
    if (!scores.length) return null;
    return Number((scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(2));
  }, [reviews]);
  const recentUnreplied = useMemo(
    () => (reviews?.reviews || []).filter((r) => r.reply_status !== 'replied' && r.isRecent),
    [reviews]
  );
  const reviewsSignal = useMemo(
    () =>
      evalReviewsLight({
        avgScore: avgReviewScore,
        recentUnreplied,
        scorecards: reviews?.scorecards || [],
      }),
    [avgReviewScore, recentUnreplied, reviews]
  );
  const reviewsDot: DotColor = reviewsSignal.color;

  const pipelines = health?.pipelines || [];
  const healthyCount = pipelines.filter((p) => p.status === 'healthy').length;
  const systemSignal = evalSystemLight(health?.overallStatus);
  const systemDot: DotColor = systemSignal.color;

  const taxSignal = useMemo(() => {
    const missingRateCount = (tax?.byUnit || []).reduce((s, u) => s + (u.missingRateCount || 0), 0);
    const now = new Date();
    const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const daysLeftInMonth = Math.max(0, lastDay - now.getDate());
    let exported = Boolean(tax && taxExportedMonth === tax.month);
    if (!exported && tax && typeof window !== 'undefined') {
      try {
        exported = window.localStorage.getItem(`str_tax_exported_${tax.month}`) === '1';
      } catch {
        // ignore
      }
    }
    return evalTaxLight({ missingRateCount, daysLeftInMonth, exportedThisMonth: exported });
  }, [tax, taxExportedMonth]);
  const taxDot: DotColor = taxSignal.color;

  const trend = financial?.monthlyTrend || [];
  const maxTrendRev = Math.max(1, ...trend.map((t) => t.grossRevenue));
  const rankedUnits = useMemo(
    () => [...(financial?.units || [])].sort((a, b) => (b.grossMargin || -1) - (a.grossMargin || -1)),
    [financial]
  );

  // Top overall beacon dot reflects worst light across all 7 instruments
  const allDots: DotColor[] = [revDot, occDot, pricingDot, inboxDot, reviewsDot, systemDot, taxDot];
  const overallDot: DotColor = allDots.includes('red') ? 'red' : allDots.includes('amber') ? 'amber' : 'green';

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--bg)] relative" data-ui-lang={lang}>
      {toast && (
        <div className="fixed top-4 right-4 z-50 px-3.5 py-1.5 rounded-full bg-[var(--surface)] border border-[var(--border-strong)] text-[12.5px] font-medium shadow-lg">
          {toast}
        </div>
      )}

      {/* ULTRA-CLEAN TOP COCKPIT STRIP */}
      <header className="shrink-0 px-4 sm:px-8 pt-3 pb-2 flex items-center justify-between gap-2 max-w-[1320px] w-full mx-auto">
        <div className="flex items-center gap-2.5 min-w-0">
          <StatusDot color={overallDot} pulse={overallDot === 'red'} size="md" />
          <h1 className="text-[17px] sm:text-[19px] font-bold tracking-tight text-[var(--text)] truncate">
            {lang === 'ja' ? 'コックピット' : 'Cockpit'}
          </h1>
          <div className="hidden sm:inline-flex ml-2 p-0.5 rounded-xl bg-[var(--surface)] border border-[var(--border)]">
            {(
              [
                ['this_month', lang === 'ja' ? '今月' : 'Now'],
                ['future', lang === 'ja' ? '予定' : 'Next'],
                ['rolling_12m', '12M'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setPeriod(k)}
                className={`px-2.5 py-1 rounded-lg text-[12px] font-semibold cursor-pointer transition-colors ${
                  period === k ? 'bg-[var(--surface-2)] text-[var(--text)]' : 'text-[var(--text-secondary)]'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Compact Tappable Tax Pill */}
          <button
            type="button"
            onClick={() => setSheet('tax')}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full bg-[var(--surface)] border border-[var(--border)] hover:border-[var(--border-strong)] text-[12px] font-semibold tabular-nums cursor-pointer"
          >
            <StatusDot color={taxDot} pulse={taxDot === 'red'} size="sm" />
            <span>{lang === 'ja' ? '宿泊税' : 'Tax'} {fmtCompactYen(tax?.totalTaxDue ?? 0)}</span>
          </button>

          {/* 1-Tap Sync & Fix */}
          <button
            type="button"
            disabled={syncing}
            onClick={() => void runQuickAutoHeal()}
            aria-label="Sync"
            className="w-8 h-8 rounded-full bg-[var(--surface)] border border-[var(--border)] hover:border-[var(--border-strong)] flex items-center justify-center cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[var(--text)] ${syncing ? 'animate-spin' : ''}`} />
          </button>

          {/* Language Switch */}
          <button
            type="button"
            onClick={() => {
              const next: UiLang = lang === 'en' ? 'ja' : 'en';
              onLangChange(next);
              void fetch('/api/settings', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ uiLang: next }),
              });
            }}
            className="h-8 px-2.5 rounded-full bg-[var(--surface)] border border-[var(--border)] text-[11.5px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text)] cursor-pointer"
          >
            {lang === 'en' ? 'JA' : 'EN'}
          </button>
        </div>
      </header>

      {/* Mobile Period Pill Strip (tiny 1-line switcher) */}
      <div className="sm:hidden shrink-0 px-4 pb-2 flex justify-center">
        <div className="inline-flex p-0.5 rounded-xl bg-[var(--surface)] border border-[var(--border)]">
          {(
            [
              ['this_month', lang === 'ja' ? '今月' : 'Now'],
              ['future', lang === 'ja' ? '予定' : 'Next'],
              ['rolling_12m', '12M'],
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              onClick={() => setPeriod(k)}
              className={`px-3 py-0.5 rounded-lg text-[11.5px] font-semibold ${
                period === k ? 'bg-[var(--surface-2)] text-[var(--text)]' : 'text-[var(--text-secondary)]'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {/* 1-SCREEN 6-INSTRUMENT COCKPIT GRID (ZERO VERTICAL SCROLL, GENEROUS BREATHING ROOM) */}
      <div className="flex-1 min-h-0 px-4 sm:px-8 pb-4 sm:pb-8 pt-1 sm:pt-3 max-w-[1320px] w-full mx-auto flex flex-col">
        <div className="flex-1 min-h-0 grid grid-cols-2 lg:grid-cols-3 grid-rows-3 lg:grid-rows-2 gap-3 sm:gap-6">
          {/* 1. REVENUE */}
          <button
            type="button"
            onClick={() => setSheet('revenue')}
            className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] hover:border-[var(--border-strong)] p-4 sm:p-7 flex flex-col justify-between text-left transition-all active:scale-[0.985] cursor-pointer min-h-0"
          >
            <div className="flex items-center justify-between gap-2 w-full">
              <span className="text-[13px] sm:text-[14px] font-semibold text-[var(--text-secondary)]">
                {lang === 'ja' ? '売上' : 'Revenue'}
              </span>
              <StatusDot color={revDot} />
            </div>

            <div className="my-auto space-y-2.5 sm:space-y-4">
              <div className="text-[28px] sm:text-[42px] font-bold tracking-tight tabular-nums leading-none text-[var(--text)]">
                {fmtCompactYen(kpis?.grossRevenue)}
              </div>
              {/* Pure Minimal 12-Bar Skyline (Zero Axis Text) */}
              <div className="h-7 sm:h-11 flex items-end gap-[3px] sm:gap-1.5">
                {(trend.length ? trend : Array.from({ length: 12 }, (_, i) => ({ month: String(i), grossRevenue: 0, isCurrent: false }))).map(
                  (pt) => {
                    const h = Math.max(12, Math.round((pt.grossRevenue / maxTrendRev) * 100));
                    return (
                      <div
                        key={pt.month}
                        className={`flex-1 rounded-t-sm transition-all ${
                          pt.isCurrent ? 'bg-[var(--accent)]' : 'bg-[var(--accent)]/35'
                        }`}
                        style={{ height: `${h}%` }}
                      />
                    );
                  }
                )}
              </div>
            </div>

            <div className="flex items-center justify-between text-[12px] sm:text-[13px] font-semibold tabular-nums text-[var(--text-secondary)]">
              <span className="text-[var(--ok)]">{marginPct}% {lang === 'ja' ? '利益' : 'margin'}</span>
              <ChevronRight className="w-3.5 h-3.5 opacity-50" />
            </div>
          </button>

          {/* 2. OCCUPANCY */}
          <button
            type="button"
            onClick={() => setSheet('occupancy')}
            className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] hover:border-[var(--border-strong)] p-4 sm:p-7 flex flex-col justify-between text-left transition-all active:scale-[0.985] cursor-pointer min-h-0"
          >
            <div className="flex items-center justify-between gap-2 w-full">
              <span className="text-[13px] sm:text-[14px] font-semibold text-[var(--text-secondary)]">
                {lang === 'ja' ? '稼働率' : 'Occupancy'}
              </span>
              <StatusDot color={occDot} />
            </div>

            <div className="my-auto flex items-center justify-center">
              <RingGauge pct={occPct} color={occDot} />
            </div>

            <div className="flex items-center justify-between text-[12px] sm:text-[13px] font-semibold tabular-nums text-[var(--text-secondary)]">
              <span>{kpis?.bookings ?? 0} {lang === 'ja' ? '予約' : 'stays'}</span>
              <ChevronRight className="w-3.5 h-3.5 opacity-50" />
            </div>
          </button>

          {/* 3. PRICING */}
          <button
            type="button"
            onClick={() => setSheet('pricing')}
            className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] hover:border-[var(--border-strong)] p-4 sm:p-7 flex flex-col justify-between text-left transition-all active:scale-[0.985] cursor-pointer min-h-0"
          >
            <div className="flex items-center justify-between gap-2 w-full">
              <span className="text-[13px] sm:text-[14px] font-semibold text-[var(--text-secondary)]">
                {lang === 'ja' ? '料金' : 'Pricing'}
              </span>
              <StatusDot color={pricingDot} />
            </div>

            <div className="my-auto space-y-3 sm:space-y-4">
              <div className="text-[28px] sm:text-[42px] font-bold tracking-tight tabular-nums leading-none text-[var(--ok)]">
                {upside > 0 ? `+${fmtCompactYen(upside)}` : 'OK'}
              </div>
              {/* Simple Range Gauge Bar */}
              <div className="relative h-2 rounded-full bg-[var(--surface-2)] overflow-hidden">
                <div className="absolute left-0 top-0 bottom-0 w-[26%] bg-red-500/35" />
                <div className="absolute left-[42%] top-0 bottom-0 w-[30%] bg-emerald-500/60 rounded-full" />
                <div className="absolute left-[72%] top-1/2 -translate-y-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full bg-[var(--accent)]" />
              </div>
            </div>

            <div className="flex items-center justify-between text-[12px] sm:text-[13px] font-semibold tabular-nums text-[var(--text-secondary)]">
              <span>
                {belowFloor > 0
                  ? `${belowFloor} below floor`
                  : nearTermPending > 0
                    ? `${nearTermPending} ${lang === 'ja' ? '件 (30日)' : 'due 30d'}`
                    : lang === 'ja'
                      ? '30日OK'
                      : 'Next 30d OK'}
              </span>
              <ChevronRight className="w-3.5 h-3.5 opacity-50" />
            </div>
          </button>

          {/* 4. INBOX */}
          <button
            type="button"
            onClick={() => setSheet('inbox')}
            className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] hover:border-[var(--border-strong)] p-4 sm:p-7 flex flex-col justify-between text-left transition-all active:scale-[0.985] cursor-pointer min-h-0"
          >
            <div className="flex items-center justify-between gap-2 w-full">
              <span className="text-[13px] sm:text-[14px] font-semibold text-[var(--text-secondary)]">
                {lang === 'ja' ? '受信箱' : 'Inbox'}
              </span>
              <StatusDot color={inboxDot} pulse={inboxDot === 'red'} />
            </div>

            <div className="my-auto space-y-3 sm:space-y-4">
              <div className="text-[32px] sm:text-[44px] font-bold tracking-tight tabular-nums leading-none text-[var(--text)]">
                {waitingMsgs.length}
              </div>
              <div className="h-2 rounded-full bg-[var(--surface-2)] overflow-hidden">
                <div
                  className="h-full rounded-full bg-emerald-500 transition-all"
                  style={{ width: `${repliedPct}%` }}
                />
              </div>
            </div>

            <div className="flex items-center justify-between text-[12px] sm:text-[13px] font-semibold tabular-nums text-[var(--text-secondary)]">
              <span>{waitingMsgs.length === 0 ? (lang === 'ja' ? '返信済' : 'All clear') : `${waitingMsgs.length} ${lang === 'ja' ? '未返信' : 'waiting'}`}</span>
              <ChevronRight className="w-3.5 h-3.5 opacity-50" />
            </div>
          </button>

          {/* 5. REVIEWS */}
          <button
            type="button"
            onClick={() => setSheet('reviews')}
            className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] hover:border-[var(--border-strong)] p-4 sm:p-7 flex flex-col justify-between text-left transition-all active:scale-[0.985] cursor-pointer min-h-0"
          >
            <div className="flex items-center justify-between gap-2 w-full">
              <span className="text-[13px] sm:text-[14px] font-semibold text-[var(--text-secondary)]">
                {lang === 'ja' ? 'レビュー' : 'Reviews'}
              </span>
              <StatusDot color={reviewsDot} />
            </div>

            <div className="my-auto space-y-3 sm:space-y-4">
              <div className="text-[30px] sm:text-[42px] font-bold tracking-tight tabular-nums leading-none text-[var(--text)]">
                {avgReviewScore ? `${avgReviewScore}★` : '—'}
              </div>
              {/* 5-Segment Rating Bar */}
              <div className="grid grid-cols-5 gap-1.5">
                {[1, 2, 3, 4, 5].map((star) => {
                  const fill = avgReviewScore ? Math.max(0, Math.min(1, avgReviewScore - (star - 1))) : 0;
                  return (
                    <div key={star} className="h-2 rounded-full bg-[var(--surface-2)] overflow-hidden">
                      <div className="h-full bg-amber-400 rounded-full" style={{ width: `${Math.round(fill * 100)}%` }} />
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center justify-between text-[12px] sm:text-[13px] font-semibold tabular-nums text-[var(--text-secondary)]">
              <span>{recentUnreplied.length} {lang === 'ja' ? '未返信' : 'new'}</span>
              <ChevronRight className="w-3.5 h-3.5 opacity-50" />
            </div>
          </button>

          {/* 6. SYSTEM HEALTH */}
          <button
            type="button"
            onClick={() => setSheet('system')}
            className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] hover:border-[var(--border-strong)] p-4 sm:p-7 flex flex-col justify-between text-left transition-all active:scale-[0.985] cursor-pointer min-h-0"
          >
            <div className="flex items-center justify-between gap-2 w-full">
              <span className="text-[13px] sm:text-[14px] font-semibold text-[var(--text-secondary)]">
                {lang === 'ja' ? 'システム' : 'System'}
              </span>
              <StatusDot color={systemDot} pulse={systemDot === 'red'} />
            </div>

            <div className="my-auto space-y-3 sm:space-y-4">
              <div className="text-[30px] sm:text-[42px] font-bold tracking-tight tabular-nums leading-none text-[var(--text)]">
                {pipelines.length ? `${healthyCount}/${pipelines.length}` : '—'}
              </div>
              {/* 7-Dot Live Pipeline Cluster */}
              <div className="flex items-center gap-2 sm:gap-2.5">
                {pipelines.map((p) => (
                  <StatusDot
                    key={p.pipeline_key}
                    color={p.status === 'error' ? 'red' : p.status === 'warning' ? 'amber' : 'green'}
                    size="md"
                  />
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between text-[12px] sm:text-[13px] font-semibold tabular-nums text-[var(--text-secondary)]">
              <span className={health?.errorCount ? 'text-[var(--danger)]' : 'text-[var(--ok)]'}>
                {health?.errorCount ? `${health.errorCount} errors` : '0 errors'}
              </span>
              <ChevronRight className="w-3.5 h-3.5 opacity-50" />
            </div>
          </button>
        </div>
      </div>

      {/* ====================== TAP-TO-INSPECT DETAIL SHEETS ====================== */}
      {sheet && (
        <div
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-6"
          onClick={() => setSheet(null)}
        >
          <div
            className="w-full sm:max-w-lg max-h-[85dvh] rounded-t-3xl sm:rounded-3xl bg-[var(--surface)] border border-[var(--border-strong)] flex flex-col overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 rounded-full bg-[var(--border-strong)] mx-auto mt-2.5 sm:hidden" />

            {/* Sheet Header */}
            <div className="px-5 py-4 border-b border-[var(--border)] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2.5">
                  <StatusDot
                    color={
                      sheet === 'revenue'
                        ? revDot
                        : sheet === 'occupancy'
                          ? occDot
                          : sheet === 'pricing'
                            ? pricingDot
                            : sheet === 'inbox'
                              ? inboxDot
                              : sheet === 'reviews'
                                ? reviewsDot
                                : sheet === 'tax'
                                  ? taxDot
                                  : systemDot
                    }
                  />
                  <h2 className="text-[18px] font-bold tracking-tight capitalize">{sheet}</h2>
                </div>
                <p className="text-[12.5px] text-[var(--text-secondary)] mt-0.5 pl-5 truncate">
                  {sheet === 'revenue'
                    ? revSignal.reason
                    : sheet === 'occupancy'
                      ? occSignal.reason
                      : sheet === 'pricing'
                        ? pricingSignal.reason
                        : sheet === 'inbox'
                          ? inboxSignal.reason
                          : sheet === 'reviews'
                            ? reviewsSignal.reason
                            : sheet === 'tax'
                              ? taxSignal.reason
                              : systemSignal.reason}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSheet(null)}
                className="w-8 h-8 rounded-full bg-[var(--surface-2)] flex items-center justify-center cursor-pointer shrink-0"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Sheet Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {sheet === 'revenue' && kpis && (
                <>
                  <div className="grid grid-cols-3 gap-2.5 text-center">
                    <div className="rounded-2xl bg-[var(--surface-2)] p-3">
                      <div className="text-[11px] text-[var(--text-secondary)]">Gross</div>
                      <div className="text-[16px] font-bold tabular-nums">{fmtCompactYen(kpis.grossRevenue)}</div>
                    </div>
                    <div className="rounded-2xl bg-[var(--surface-2)] p-3">
                      <div className="text-[11px] text-[var(--text-secondary)]">Margin</div>
                      <div className="text-[16px] font-bold text-[var(--ok)] tabular-nums">{fmtCompactYen(kpis.grossMargin)}</div>
                    </div>
                    <div className="rounded-2xl bg-[var(--surface-2)] p-3">
                      <div className="text-[11px] text-[var(--text-secondary)]">Net</div>
                      <div className="text-[16px] font-bold tabular-nums">{fmtCompactYen(kpis.netProfit)}</div>
                    </div>
                  </div>

                  {trend.length > 0 && (
                    <div className="rounded-2xl bg-[var(--surface-2)]/60 p-4 space-y-2.5">
                      <div className="flex items-center justify-between text-[12px] font-semibold">
                        <span>{trend[activeTrendIdx ?? trend.findIndex((t) => t.isCurrent)]?.label || '12M'}</span>
                        <span className="tabular-nums">
                          {fmtCompactYen(trend[activeTrendIdx ?? trend.findIndex((t) => t.isCurrent)]?.grossRevenue)} ·{' '}
                          {trend[activeTrendIdx ?? trend.findIndex((t) => t.isCurrent)]?.occPct ?? 0}%
                        </span>
                      </div>
                      <div className="h-24 flex items-end gap-1.5">
                        {trend.map((pt, i) => {
                          const h = Math.max(8, Math.round((pt.grossRevenue / maxTrendRev) * 100));
                          return (
                            <button
                              key={pt.month}
                              type="button"
                              onMouseEnter={() => setActiveTrendIdx(i)}
                              onClick={() => setActiveTrendIdx(i)}
                              className="flex-1 h-full flex flex-col justify-end items-center gap-1 cursor-pointer"
                            >
                              <div
                                className={`w-full rounded-t ${pt.isCurrent || activeTrendIdx === i ? 'bg-[var(--accent)]' : 'bg-[var(--accent)]/40'}`}
                                style={{ height: `${h}%` }}
                              />
                              <span className="text-[9.5px] text-[var(--text-secondary)]">{pt.label.slice(0, 3)}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="divide-y divide-[var(--border)] rounded-2xl border border-[var(--border)] overflow-hidden">
                    {rankedUnits.slice(0, 6).map((u) => (
                      <div key={u.propertyId} className="px-4 py-2.5 flex items-center justify-between text-[13.5px]">
                        <span className="font-medium truncate">{u.unit}</span>
                        <span className="font-bold tabular-nums text-[var(--ok)]">{fmtCompactYen(u.grossMargin)}</span>
                      </div>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setSheet(null);
                      onNavigateTab('reports');
                    }}
                    className="apple-btn apple-btn-primary w-full h-11 rounded-2xl text-[14px] font-semibold"
                  >
                    <span>Open Reports</span>
                    <ArrowUpRight className="w-4 h-4" />
                  </button>
                </>
              )}

              {sheet === 'occupancy' && (
                <>
                  {emptyNext14dUnits.length > 0 && (
                    <div className="rounded-2xl bg-red-500/10 border border-red-500/30 px-4 py-3 text-[12.5px]">
                      <div className="font-semibold text-[var(--danger)]">0 bookings in next 14 days</div>
                      <div className="text-[var(--text-secondary)] mt-0.5">{emptyNext14dUnits.join(' · ')}</div>
                    </div>
                  )}
                  <div className="divide-y divide-[var(--border)] rounded-2xl border border-[var(--border)] overflow-hidden">
                    {[...(financial?.units || [])]
                      .sort((a, b) => b.occPct - a.occPct)
                      .map((u) => {
                        const isEmpty14 = emptyNext14dUnits.includes(u.unit);
                        const dc: DotColor = isEmpty14 ? 'red' : u.occPct >= 50 ? 'green' : u.occPct >= 25 ? 'amber' : 'red';
                        return (
                          <div key={u.propertyId} className="px-4 py-3 space-y-1.5">
                            <div className="flex items-center justify-between text-[13.5px]">
                              <span className="flex items-center gap-2 font-medium">
                                <StatusDot color={dc} size="sm" />
                                <span>{u.unit}</span>
                              </span>
                              <span className="font-bold tabular-nums">{u.occPct}%</span>
                            </div>
                            <div className="h-1.5 rounded-full bg-[var(--surface-2)] overflow-hidden">
                              <div className="h-full rounded-full bg-[var(--accent)]" style={{ width: `${u.occPct}%` }} />
                            </div>
                          </div>
                        );
                      })}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSheet(null);
                      onNavigateTab('pricing');
                    }}
                    className="apple-btn apple-btn-primary w-full h-11 rounded-2xl text-[14px] font-semibold"
                  >
                    <span>Open Pricing Pulse</span>
                    <ArrowUpRight className="w-4 h-4" />
                  </button>
                </>
              )}

              {sheet === 'pricing' && (
                <>
                  {topWindow ? (
                    <div className="rounded-2xl bg-[var(--surface-2)]/65 p-4 space-y-4">
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="text-[16px] font-bold">{topWindow.unit}</div>
                          <div className="text-[12.5px] text-[var(--text-secondary)] tabular-nums">
                            {fmtShortDate(topWindow.startDate)}–{fmtShortDate(topWindow.endDate)} ({topWindow.nights}n)
                          </div>
                        </div>
                        <div className="text-[17px] font-bold text-[var(--ok)] tabular-nums">
                          +{fmtCompactYen(((quickPrice ?? topWindow.suggestedPrice) - (topWindow.currentB24 ?? 0)) * topWindow.nights)}
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-3 rounded-xl bg-[var(--surface)] p-2 border border-[var(--border)]">
                        <button
                          type="button"
                          onClick={() => setQuickPrice((p) => Math.max(topWindow.floor40, (p ?? topWindow.suggestedPrice) - 500))}
                          className="w-10 h-10 rounded-lg bg-[var(--surface-2)] flex items-center justify-center cursor-pointer"
                        >
                          <Minus className="w-4 h-4" />
                        </button>
                        <div className="text-[22px] font-bold tabular-nums">{fmtYen(quickPrice ?? topWindow.suggestedPrice)}</div>
                        <button
                          type="button"
                          onClick={() => setQuickPrice((p) => (p ?? topWindow.suggestedPrice) + 500)}
                          className="w-10 h-10 rounded-lg bg-[var(--surface-2)] flex items-center justify-center cursor-pointer"
                        >
                          <Plus className="w-4 h-4" />
                        </button>
                      </div>

                      {topWindow.comment && (
                        <p className="text-[12.5px] text-[var(--text-secondary)] leading-relaxed">{topWindow.comment}</p>
                      )}

                      <div className="grid grid-cols-2 gap-2.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void submitQuickPricing('keep')}
                          className="apple-btn h-10 rounded-xl text-[13.5px] font-semibold"
                        >
                          Keep {fmtCompactYen(topWindow.currentB24)}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void submitQuickPricing('post')}
                          className="apple-btn apple-btn-primary h-10 rounded-xl text-[13.5px] font-semibold"
                        >
                          Post {fmtCompactYen(quickPrice ?? topWindow.suggestedPrice)}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="text-center py-6 text-[14px] text-[var(--text-secondary)]">All pricing reviewed.</div>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setSheet(null);
                      onNavigateTab('pricing');
                    }}
                    className="apple-btn w-full h-11 rounded-2xl text-[14px] font-semibold"
                  >
                    <span>Open Full Pricing ({pendingPricing})</span>
                    <ArrowUpRight className="w-4 h-4" />
                  </button>
                </>
              )}

              {sheet === 'inbox' && (
                <>
                  {waitingMsgs.length === 0 ? (
                    <div className="text-center py-6 text-[14px] text-[var(--ok)] font-semibold">All guest messages replied</div>
                  ) : (
                    <div className="divide-y divide-[var(--border)] rounded-2xl border border-[var(--border)] overflow-hidden">
                      {waitingMsgs.slice(0, 8).map((r) => (
                        <div key={r.id} className="px-4 py-3 flex items-center justify-between gap-2 text-[13.5px]">
                          <div className="min-w-0">
                            <div className="font-semibold truncate">{`${r.guest_first || ''} ${r.guest_last || ''}`.trim() || 'Guest'}</div>
                            <div className="text-[12px] text-[var(--text-secondary)] truncate">{r.property_name_en}</div>
                          </div>
                          <span className="text-[12px] tabular-nums text-[var(--text-secondary)] shrink-0">
                            {fmtShortDate(r.checkin)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setSheet(null);
                      onNavigateTab('messages');
                    }}
                    className="apple-btn apple-btn-primary w-full h-11 rounded-2xl text-[14px] font-semibold"
                  >
                    <span>Open Inbox</span>
                    <ArrowUpRight className="w-4 h-4" />
                  </button>
                </>
              )}

              {sheet === 'reviews' && (
                <>
                  {recentUnreplied.length === 0 ? (
                    <div className="text-center py-6 text-[14px] text-[var(--ok)] font-semibold">No new unreplied reviews</div>
                  ) : (
                    <div className="space-y-3">
                      {recentUnreplied.slice(0, 5).map((r) => (
                        <div key={r.id} className="rounded-2xl border border-[var(--border)] p-3.5 space-y-2">
                          <div className="flex items-center justify-between text-[13px]">
                            <span className="font-semibold">{r.unit}</span>
                            <span className="font-bold tabular-nums text-amber-500">
                              {r.overall_score}/{r.score_scale}
                            </span>
                          </div>
                          <p className="text-[12.5px] text-[var(--text-secondary)] line-clamp-3">
                            {r.comments || r.positive_text || r.negative_text || '—'}
                          </p>
                          {draftedReplies[r.id] ? (
                            <div className="rounded-xl bg-[var(--surface-2)] p-2.5 text-[12.5px]">{draftedReplies[r.id]}</div>
                          ) : (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void draftReview(r.id)}
                              className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--accent)] cursor-pointer"
                            >
                              <Sparkles className="w-3.5 h-3.5" />
                              <span>Draft Reply</span>
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setSheet(null);
                      onNavigateTab('reports');
                    }}
                    className="apple-btn apple-btn-primary w-full h-11 rounded-2xl text-[14px] font-semibold"
                  >
                    <span>Open Reviews</span>
                    <ArrowUpRight className="w-4 h-4" />
                  </button>
                </>
              )}

              {sheet === 'system' && (
                <>
                  <div className="divide-y divide-[var(--border)] rounded-2xl border border-[var(--border)] overflow-hidden">
                    {pipelines.map((p) => {
                      const dc: DotColor = p.status === 'error' ? 'red' : p.status === 'warning' ? 'amber' : 'green';
                      return (
                        <div key={p.pipeline_key} className="px-4 py-3 space-y-1">
                          <div className="flex items-center justify-between text-[13.5px]">
                            <span className="flex items-center gap-2.5 font-semibold">
                              <StatusDot color={dc} size="sm" />
                              <span>{SHORT_PIPELINE_NAMES[p.pipeline_key] || p.label}</span>
                            </span>
                            <span className="text-[12.5px] tabular-nums text-[var(--text-secondary)]">
                              {p.status === 'healthy' ? 'OK' : `${p.issues.length} alert`}
                            </span>
                          </div>
                          {p.error_summary && <p className="text-[12px] text-[var(--text-secondary)] pl-4">{p.error_summary}</p>}
                        </div>
                      );
                    })}
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      disabled={syncing}
                      onClick={() => void runQuickAutoHeal()}
                      className="apple-btn apple-btn-primary h-11 rounded-2xl text-[13.5px] font-semibold"
                    >
                      <Sparkles className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
                      <span>{syncing ? 'Fixing...' : 'Fix & Sync'}</span>
                    </button>
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={() => {
                          setSheet(null);
                          onNavigateTab('settings');
                        }}
                        className="apple-btn h-11 rounded-2xl text-[13.5px] font-semibold"
                      >
                        <span>Settings</span>
                        <ArrowUpRight className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </>
              )}

              {sheet === 'tax' && tax && (
                <>
                  <div className="text-center py-2">
                    <div className="text-[12px] text-[var(--text-secondary)]">{tax.month}</div>
                    <div className="text-[32px] font-bold tabular-nums">{fmtYen(tax.totalTaxDue)}</div>
                    <div className="text-[12px] text-[var(--text-secondary)] tabular-nums">{tax.totalGuestNights} guest-nights</div>
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    {tax.byJurisdiction.map((j) => (
                      <div key={j.jurisdiction} className="rounded-2xl bg-[var(--surface-2)] p-3">
                        <div className="text-[11.5px] text-[var(--text-secondary)] truncate">{j.jurisdiction}</div>
                        <div className="text-[16px] font-bold tabular-nums mt-0.5">{fmtYen(j.taxDue)}</div>
                      </div>
                    ))}
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={exportTaxCsv}
                      className="apple-btn apple-btn-primary h-11 rounded-2xl text-[13.5px] font-semibold"
                    >
                      <Download className="w-4 h-4" />
                      <span>Export CSV</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSheet(null);
                        onNavigateTab('reports');
                      }}
                      className="apple-btn h-11 rounded-2xl text-[13.5px] font-semibold"
                    >
                      <span>Open Tax</span>
                      <ArrowUpRight className="w-4 h-4" />
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
