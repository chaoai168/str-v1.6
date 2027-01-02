'use client';

import {
  BookPlus,
  Check,
  ChevronRight,
  Copy,
  Download,
  Plus,
  Sparkles,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FinancialUnitRow, ReportPeriodKey } from '@/lib/services/reports';
import type { UiLang, UserSessionInfo } from '@/lib/types';
import { GuestRegisterView } from './GuestRegisterView';

type ReportsSubTab = 'financial' | 'tax' | 'register';
type DotColor = 'green' | 'amber' | 'red';

interface TrendPoint {
  month: string;
  label: string;
  isCurrent: boolean;
  isFuture: boolean;
  grossRevenue: number;
  grossMargin: number;
  occPct: number;
}

interface FinancialResponse {
  range: { start: string; end: string; label: string; shortLabel?: string };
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
    missingIssueCount: number;
  } | null;
  monthlyTrend?: TrendPoint[];
  units: FinancialUnitRow[];
  regions: Array<{
    region: string;
    units: number;
    bookings: number;
    occPct: number;
    grossRevenue: number;
    payout: number;
    grossMargin: number;
    grossMarginPct: number | null;
    netProfit: number;
    adr: number | null;
    revpar: number | null;
  }>;
  channels: Array<{
    ota: string;
    bookings: number;
    nights: number;
    grossRevenue: number;
    commission: number;
    payout: number;
    effectiveCommPct: number;
  }>;
  issues: Array<{ ref: string; unit: string; checkin: string; detail: string }>;
}

interface TaxResponse {
  month: string;
  monthNumber?: number;
  monthTabs?: Array<{ key: 'last' | 'this' | 'next'; ym: string; monthNumber: number; shortLabel: string }>;
  ledger?: {
    title: string;
    monthNumber: number;
    summary: {
      tokinoma: { guestNights: number; cityTax?: number; prefTax?: number; cityRate: number; prefRate: number; totalTax: number };
      shirakaba: { guestNights: number; cityTax?: number; prefTax?: number; cityRate: number; prefRate: number; totalTax: number };
      pier6: { guestNights: number; cityTax?: number; prefTax?: number; cityRate: number; prefRate: number; totalTax: number };
    };
    days: Array<{
      day: number;
      dateIso: string;
      tokinoma: number;
      shirakaba: number;
      pier6: number;
      p101: number;
      p103: number;
      p202: number;
      p203: number;
    }>;
    stays?: Array<{
      id: number;
      propertyCode: string;
      unit: string;
      checkin: string;
      checkout: string;
      guestName: string;
      status: string;
      bookedGuests: number;
      actTtl: number | null;
      actNote?: string | null;
    }>;
  };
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
    missingRateCount: number;
  }>;
}

interface ReviewItem {
  id: number;
  property_id: number;
  unit: string;
  region: string;
  ota: string;
  review_date: string;
  reviewer_name: string | null;
  overall_score: number | null;
  score_scale: number;
  comments: string | null;
  positive_text: string | null;
  negative_text: string | null;
  host_reply: string | null;
  draft_reply: string | null;
  reply_status: string;
  isRecent?: boolean;
}

interface ReviewsResponse {
  summary: { total: number; unreplied: number; unrepliedRecent?: number; openActions: number };
  reviews: ReviewItem[];
  scorecards: Array<{
    propertyId: number;
    unit: string;
    region: string;
    totalReviews: number;
    unreplied: number;
    abbScore: number | null;
    abbCount: number;
    bkgScore: number | null;
    bkgCount: number;
    cleanliness: number | null;
    location: number | null;
    valueScore: number | null;
    alert: boolean;
  }>;
  actions: Array<{
    id: number;
    property_id: number;
    unit: string;
    region: string;
    category: string;
    title: string;
    detail: string | null;
    assignee: string;
    due_date: string | null;
    status: 'open' | 'in_progress' | 'done';
    pushed_kb_id: number | null;
  }>;
}

function fmtYen(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  const r = Math.round(n);
  return `${r < 0 ? '-' : ''}¥${Math.abs(r).toLocaleString()}`;
}

function fmtCompactYen(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}¥${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 10_000) return `${sign}¥${Math.round(abs / 1000)}k`;
  return `${sign}¥${Math.round(abs).toLocaleString()}`;
}

function downloadCsv(filename: string, rows: string[][]) {
  const csv = rows.map((r) => r.map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function Dot({ color }: { color: DotColor }) {
  const cls = color === 'green' ? 'bg-emerald-500' : color === 'amber' ? 'bg-amber-400' : 'bg-red-500';
  return <span className={`inline-block w-2 h-2 rounded-full shrink-0 ${cls}`} />;
}

function MinimalTrendChart({ trend }: { trend: TrendPoint[] }) {
  const [activeIdx, setActiveIdx] = useState<number>(() => {
    const cur = trend.findIndex((t) => t.isCurrent);
    return cur >= 0 ? cur : Math.max(0, trend.length - 1);
  });
  if (!trend.length) return null;
  const maxRev = Math.max(100_000, ...trend.map((t) => t.grossRevenue));
  const selected = trend[Math.min(activeIdx, trend.length - 1)];
  const selectedMarginPct =
    selected.grossRevenue > 0 ? Math.round((selected.grossMargin / selected.grossRevenue) * 100) : 0;

  return (
    <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] p-4 sm:p-5 flex flex-col justify-between gap-3 flex-1 min-h-0">
      <div className="flex flex-col gap-1.5">
        <div className="flex items-baseline justify-between gap-2">
          <div className="flex items-baseline gap-2 min-w-0">
            <span className="text-[22px] sm:text-[26px] font-bold tracking-tight tabular-nums" title={`Gross Revenue: ${fmtYen(selected.grossRevenue)}`}>
              {fmtCompactYen(selected.grossRevenue)}
            </span>
            <span className="text-[12.5px] font-semibold text-[var(--ok)] tabular-nums truncate" title={`Gross Margin: ${fmtYen(selected.grossMargin)} (${selectedMarginPct}%)`}>
              {fmtCompactYen(selected.grossMargin)} ({selectedMarginPct}%)
            </span>
          </div>
          <span className="text-[11.5px] font-semibold text-[var(--text-secondary)] tabular-nums shrink-0" title="Selected Month · Occupancy %">
            {selected.label}
            {selected.isFuture ? ' (Booked)' : ''} · Occ {selected.occPct}%
          </span>
        </div>
        <div className="flex items-center gap-3 text-[11px] font-medium text-[var(--text-secondary)]">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-[var(--accent)]" />
            Rev
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-emerald-500" />
            Margin
          </span>
        </div>
      </div>

      <div className="grid grid-cols-12 gap-1.5 sm:gap-2 items-end h-[120px] lg:h-auto lg:flex-1 lg:min-h-[150px] pt-2">
        {trend.map((pt, idx) => {
          const revH = pt.grossRevenue > 0 ? Math.max(4, Math.round((pt.grossRevenue / maxRev) * 100)) : 0;
          const margH = pt.grossMargin > 0 ? Math.max(2, Math.round((pt.grossMargin / maxRev) * 100)) : 0;
          const isActive = idx === activeIdx;
          return (
            <button
              key={pt.month}
              type="button"
              onMouseEnter={() => setActiveIdx(idx)}
              onClick={() => setActiveIdx(idx)}
              title={`${pt.month}${pt.isFuture ? ' (Booked)' : ''} · Rev ${fmtYen(pt.grossRevenue)} · Margin ${fmtYen(pt.grossMargin)} · Occ ${pt.occPct}%`}
              className="h-full flex flex-col items-center justify-end gap-1 cursor-pointer"
            >
              <div className="w-full flex-1 flex items-end justify-center">
                {revH > 0 ? (
                  <div
                    className={`w-full max-w-[26px] rounded-t-md relative overflow-hidden transition-all ${
                      isActive
                        ? 'bg-[var(--accent)]/45 ring-2 ring-[var(--accent)]'
                        : pt.isFuture
                          ? 'bg-[var(--accent)]/15'
                          : 'bg-[var(--accent)]/28'
                    }`}
                    style={{ height: `${revH}%` }}
                  >
                    {margH > 0 && (
                      <div
                        className={`absolute bottom-0 left-0 right-0 rounded-t-sm ${
                          isActive ? 'bg-emerald-500' : pt.isFuture ? 'bg-emerald-500/55' : 'bg-emerald-500/80'
                        }`}
                        style={{ height: `${Math.min(100, Math.round((margH / Math.max(1, revH)) * 100))}%` }}
                      />
                    )}
                  </div>
                ) : (
                  <div className="w-full max-w-[26px] h-[2px] rounded bg-[var(--border)]" />
                )}
              </div>
              <span className={`text-[10px] tabular-nums ${isActive ? 'font-bold text-[var(--accent)]' : 'text-[var(--text-secondary)]'}`}>
                {pt.label.slice(0, 3)}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function MinimalCostBar({ kpis }: { kpis: NonNullable<FinancialResponse['kpis']> }) {
  const base = Math.max(1, kpis.grossRevenue);
  const segs = [
    { label: 'Profit', val: Math.max(0, kpis.netProfit), color: 'bg-emerald-500' },
    { label: 'Clean', val: Math.max(0, kpis.cleaningCost), color: 'bg-sky-500' },
    { label: 'OTA', val: Math.max(0, kpis.commission), color: 'bg-amber-400' },
    { label: 'Mgmt', val: Math.max(0, kpis.mgmtFee + kpis.fixedCost), color: 'bg-violet-500' },
  ];

  return (
    <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] p-4 sm:p-5 space-y-3 shrink-0">
      <div className="w-full h-3 rounded-full bg-[var(--surface-2)] overflow-hidden flex gap-0.5">
        {segs.map((s) => {
          const pct = (s.val / base) * 100;
          if (pct < 0.5) return null;
          return <div key={s.label} className={`h-full ${s.color}`} style={{ width: `${pct}%` }} />;
        })}
      </div>
      <div className="grid grid-cols-4 gap-2 text-[11.5px] sm:text-[12px]">
        {segs.map((s) => (
          <div key={s.label} className="flex items-center gap-1.5 min-w-0">
            <span className={`w-2 h-2 rounded-full shrink-0 ${s.color}`} />
            <span className="text-[var(--text-secondary)] truncate">{s.label}</span>
            <strong className="ml-auto tabular-nums hidden sm:inline">{fmtCompactYen(s.val)}</strong>
          </div>
        ))}
      </div>
    </div>
  );
}

export function ReportsView({
  user,
  lang,
  sseTick,
  onOpenTaxSettings,
}: {
  user: UserSessionInfo;
  lang: UiLang;
  sseTick: number;
  onOpenTaxSettings?: () => void;
}) {
  const [subTab, setSubTab] = useState<ReportsSubTab>('financial');
  const [period, setPeriod] = useState<ReportPeriodKey>('this_month');
  const [listMode, setListMode] = useState<'units' | 'regions' | 'otas'>('units');
  const [taxMonth, setTaxMonth] = useState<string>(() => {
    const jst = new Date(Date.now() + 9 * 3600_000);
    return `${jst.getUTCFullYear()}-${String(jst.getUTCMonth() + 1).padStart(2, '0')}`;
  });
  const [reviewSub, setReviewSub] = useState<'inbox' | 'scorecards' | 'actions'>('inbox');
  const [showOlderReviews, setShowOlderReviews] = useState(false);

  const [selectedUnitSheet, setSelectedUnitSheet] = useState<FinancialUnitRow | null>(null);
  const [selectedTaxUnit, setSelectedTaxUnit] = useState<TaxResponse['byUnit'][number] | null>(null);
  const [showActTtlModal, setShowActTtlModal] = useState(false);
  const [actTtlDrafts, setActTtlDrafts] = useState<Record<number, string>>({});
  const [actNoteDrafts, setActNoteDrafts] = useState<Record<number, string>>({});
  const [savingActId, setSavingActId] = useState<number | null>(null);
  const [selectedReview, setSelectedReview] = useState<ReviewItem | null>(null);
  const [showIssuesModal, setShowIssuesModal] = useState(false);

  const [financial, setFinancial] = useState<FinancialResponse | null>(null);
  const [tax, setTax] = useState<TaxResponse | null>(null);
  const [reviewsData, setReviewsData] = useState<ReviewsResponse | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Record<number, string>>({});
  const [addingAction, setAddingAction] = useState(false);
  const [actionDraft, setActionDraft] = useState({ propertyId: '', category: 'Guide', title: '', detail: '', assignee: 'Owner' });

  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const showToast = useCallback((text: string) => setToast(text), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2400);
    return () => clearTimeout(t);
  }, [toast]);

  const periodTabs = useMemo(() => {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const jst = new Date(Date.now() + 9 * 3600_000);
    const y = jst.getUTCFullYear();
    const m = jst.getUTCMonth();
    const lastLabel = months[new Date(Date.UTC(y, m - 1, 1)).getUTCMonth()];
    const thisLabel = months[m];
    const nextLabel = months[new Date(Date.UTC(y, m + 1, 1)).getUTCMonth()];
    return [
      ['last_month', lastLabel],
      ['this_month', thisLabel],
      ['next_month', nextLabel],
      ['future', 'Future'],
    ] as ReadonlyArray<readonly [ReportPeriodKey, string]>;
  }, []);

  const taxMonthOptions = useMemo(() => {
    const shortMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const fullMonths = [
      'January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December',
    ];
    const jst = new Date(Date.now() + 9 * 3600_000);
    const baseY = jst.getUTCFullYear();
    const baseM = jst.getUTCMonth();
    const opts: Array<{ value: string; label: string; fullLabel: string }> = [];
    for (let offset = -24; offset <= 12; offset++) {
      const d = new Date(Date.UTC(baseY, baseM + offset, 1));
      const y = d.getUTCFullYear();
      const m = d.getUTCMonth();
      const value = `${y}-${String(m + 1).padStart(2, '0')}`;
      opts.push({ value, label: `${shortMonths[m]} ${y}`, fullLabel: `${fullMonths[m]} ${y}` });
    }
    if (!opts.some((o) => o.value === taxMonth)) {
      opts.push({ value: taxMonth, label: taxMonth, fullLabel: taxMonth });
    }
    return opts;
  }, [taxMonth]);

  const loadFinancial = useCallback(async () => {
    const res = await fetch(`/api/reports?view=financial&period=${period}`);
    if (res.ok) setFinancial(await res.json());
  }, [period]);

  const loadTax = useCallback(async () => {
    const res = await fetch(`/api/reports?view=tax&month=${encodeURIComponent(taxMonth)}`);
    if (res.ok) setTax(await res.json());
  }, [taxMonth]);

  const loadReviews = useCallback(async () => {
    const res = await fetch('/api/reports?view=reviews');
    if (res.ok) {
      const json = (await res.json()) as ReviewsResponse;
      setReviewsData(json);
      if (!actionDraft.propertyId && json.scorecards.length) {
        setActionDraft((d) => ({ ...d, propertyId: String(json.scorecards[0].propertyId) }));
      }
    }
  }, [actionDraft.propertyId]);

  useEffect(() => {
    void loadFinancial();
  }, [loadFinancial, sseTick]);

  useEffect(() => {
    void loadTax();
  }, [loadTax, sseTick]);

  useEffect(() => {
    void loadReviews();
  }, [loadReviews, sseTick]);

  const recentUnreplied = useMemo(
    () => (reviewsData?.reviews || []).filter((r) => r.reply_status !== 'replied' && r.isRecent),
    [reviewsData]
  );
  const allUnreplied = useMemo(
    () => (reviewsData?.reviews || []).filter((r) => r.reply_status !== 'replied'),
    [reviewsData]
  );
  const displayedReviews = showOlderReviews ? allUnreplied : recentUnreplied;

  const rankedUnits = useMemo(
    () =>
      [...(financial?.units || [])].sort(
        (a, b) => (b.grossRevenue ?? -1) - (a.grossRevenue ?? -1) || (b.grossMargin ?? -1) - (a.grossMargin ?? -1)
      ),
    [financial]
  );
  const maxUnitRev = useMemo(() => Math.max(10_000, ...rankedUnits.map((u) => u.grossRevenue || 0)), [rankedUnits]);

  async function draftReply(reviewId: number) {
    setBusy(true);
    try {
      const res = await fetch('/api/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'draft_reply', reviewId }),
      });
      const json = await res.json();
      if (res.ok) {
        setReplyDrafts((prev) => ({ ...prev, [reviewId]: json.draft }));
        showToast('Draft ready');
      }
    } finally {
      setBusy(false);
    }
  }

  async function markReplied(reviewId: number, text: string) {
    if (!text.trim()) return;
    setBusy(true);
    try {
      const res = await fetch('/api/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'mark_replied', reviewId, replyText: text }),
      });
      if (res.ok) {
        showToast('Marked replied');
        setSelectedReview(null);
        await loadReviews();
      }
    } finally {
      setBusy(false);
    }
  }

  async function saveAction(payload: {
    actionId?: number;
    propertyId: number;
    category?: string;
    title: string;
    detail?: string;
    assignee?: string;
    status?: 'open' | 'in_progress' | 'done';
    publishToKb?: boolean;
  }) {
    setBusy(true);
    try {
      const res = await fetch('/api/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'save_action', ...payload }),
      });
      if (res.ok) {
        setAddingAction(false);
        showToast(payload.publishToKb ? 'Pushed to KB' : 'Saved');
        await loadReviews();
      }
    } finally {
      setBusy(false);
    }
  }

  function exportFinancialCsv() {
    if (!financial) return;
    downloadCsv(`pnl-${period}.csv`, [
      ['Unit', 'Region', 'Bookings', 'Occ %', 'Gross', 'Payout', 'Cleaning', 'Mgmt', 'Margin', 'Net'],
      ...financial.units.map((u) => [
        u.unit, u.region, String(u.bookings), `${u.occPct}%`,
        String(u.grossRevenue ?? ''), String(u.payout ?? ''), String(u.cleaningCost ?? ''),
        String(u.mgmtFee ?? ''), String(u.grossMargin ?? ''), String(u.netProfit ?? ''),
      ]),
    ]);
    showToast('CSV exported');
  }

  function exportTaxCsv() {
    if (!tax) return;
    downloadCsv(`tax-${tax.month}.csv`, [
      ['Month', 'Unit', 'Region', 'Nights', 'Guest-Nights', 'Prefectural', 'Municipal', 'Total'],
      ...tax.byUnit.map((u) => [
        tax.month, u.unit, u.region, String(u.stayNights), String(u.guestNights),
        String(u.prefecturalTax), String(u.municipalTax), String(u.totalTax),
      ]),
    ]);
    showToast('CSV exported');
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--bg)] relative" data-ui-lang={lang}>
      {toast && (
        <div className="fixed top-4 right-4 z-50 px-3.5 py-1.5 rounded-full bg-[var(--surface)] border border-[var(--border-strong)] text-[12.5px] font-medium shadow-lg">
          {toast}
        </div>
      )}

      {/* UNIT P&L SHEET */}
      {selectedUnitSheet && (
        <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => setSelectedUnitSheet(null)}>
          <div className="rounded-t-3xl sm:rounded-3xl bg-[var(--surface)] border border-[var(--border-strong)] max-w-md w-full p-5 space-y-4 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="w-10 h-1 rounded-full bg-[var(--border-strong)] mx-auto sm:hidden" />
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-[18px] font-bold">{selectedUnitSheet.unit}</h3>
                <p className="text-[12.5px] text-[var(--text-secondary)]">
                  {selectedUnitSheet.region} · Occ {selectedUnitSheet.occPct}%
                </p>
              </div>
              <button type="button" onClick={() => setSelectedUnitSheet(null)} className="w-8 h-8 rounded-full bg-[var(--surface-2)] flex items-center justify-center cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="divide-y divide-[var(--border)] rounded-2xl bg-[var(--surface-2)]/55 px-4 text-[13.5px]">
              {(
                [
                  ['Revenue', fmtYen(selectedUnitSheet.grossRevenue), 'Gross booking revenue before fees'],
                  ['Payout', fmtYen(selectedUnitSheet.payout), 'Revenue minus OTA commission'],
                  ['OTA Fee', fmtYen(selectedUnitSheet.commission), 'Airbnb / Booking.com commission'],
                  ['Cleaning', fmtYen(selectedUnitSheet.cleaningCost), 'Actual housekeeping cost'],
                  ['Mgmt Fee', fmtYen(selectedUnitSheet.mgmtFee), 'Property management fee'],
                  ['Margin', `${fmtYen(selectedUnitSheet.grossMargin)} (${selectedUnitSheet.grossMarginPct ?? 0}%)`, 'Payout − Cleaning − Mgmt Fee'],
                  ['Fixed Cost', fmtYen(selectedUnitSheet.fixedCost), 'Monthly fixed operating cost'],
                  ['Net Profit', fmtYen(selectedUnitSheet.netProfit), 'Gross Margin − Fixed Cost'],
                  ['ADR / RevPAR', `${fmtYen(selectedUnitSheet.adr)} / ${fmtYen(selectedUnitSheet.revpar)}`, 'ADR = Revenue ÷ Booked Nights · RevPAR = Revenue ÷ Total Days'],
                ] as const
              ).map(([k, v, tip]) => (
                <div key={k} title={tip} className="py-2.5 flex justify-between gap-2">
                  <span className="text-[var(--text-secondary)]">{k}</span>
                  <strong className="tabular-nums">{v}</strong>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ARCHIVED / MONTHLY STAYS ACT_TTL EDITOR MODAL */}
      {showActTtlModal && tax?.ledger?.stays && (
        <div
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setShowActTtlModal(false)}
        >
          <div
            className="w-full sm:max-w-2xl rounded-t-3xl sm:rounded-3xl bg-[var(--surface)] border border-[var(--border)] p-5 space-y-3 max-h-[85vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between shrink-0">
              <h3 className="text-[16px] font-bold">{tax.ledger.title} · Actual Guests (Act_TTL)</h3>
              <button
                type="button"
                onClick={() => setShowActTtlModal(false)}
                className="w-8 h-8 rounded-full bg-[var(--surface-2)] flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-[var(--border)] text-[13px]">
              {tax.ledger.stays.length === 0 ? (
                <div className="py-8 text-center text-[var(--text-secondary)]">No stays in this month</div>
              ) : (
                tax.ledger.stays.map((s) => {
                  const origTtl = s.actTtl !== null ? String(s.actTtl) : '';
                  const origNote = s.actNote ?? '';
                  const val = actTtlDrafts[s.id] ?? origTtl;
                  const noteVal = actNoteDrafts[s.id] ?? origNote;
                  const dirty = val !== origTtl || noteVal !== origNote;
                  return (
                    <div key={s.id} className="py-2.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2">
                      <div className="min-w-0 sm:w-48 shrink-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold shrink-0">{s.unit}</span>
                          <span className="text-[var(--text-secondary)] tabular-nums shrink-0 text-[12px]">
                            {s.checkin.slice(5)}~{s.checkout.slice(5)}
                          </span>
                          {s.status === 'archived' && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--surface-2)] text-[var(--text-secondary)]">
                              Archived
                            </span>
                          )}
                        </div>
                        <div className="text-[12px] text-[var(--text-secondary)] truncate" title={s.guestName}>
                          {s.guestName} · Booked: {s.bookedGuests}
                        </div>
                      </div>

                      <input
                        type="text"
                        value={noteVal}
                        onChange={(e) => setActNoteDrafts((prev) => ({ ...prev, [s.id]: e.target.value }))}
                        placeholder="Act_Note"
                        title={noteVal || 'Act_Note'}
                        className="apple-input !min-h-[30px] h-8 flex-1 min-w-[120px] px-2.5 text-[12.5px]"
                      />

                      <div className="flex items-center gap-1.5 shrink-0">
                        <input
                          type="number"
                          min={0}
                          max={30}
                          value={val}
                          onChange={(e) => setActTtlDrafts((prev) => ({ ...prev, [s.id]: e.target.value }))}
                          placeholder="0"
                          className="apple-input !min-h-[30px] h-8 w-16 px-2 text-right tabular-nums text-[13px]"
                        />
                        <button
                          type="button"
                          disabled={savingActId === s.id || !dirty}
                          onClick={async () => {
                            const num = val.trim() === '' ? undefined : parseInt(val, 10);
                            if (num !== undefined && (!Number.isFinite(num) || num < 0)) return;
                            setSavingActId(s.id);
                            try {
                              const res = await fetch(`/api/reservations/${s.id}`, {
                                method: 'PATCH',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({
                                  ...(num !== undefined ? { actTtl: num } : {}),
                                  actNote: noteVal,
                                }),
                              });
                              if (res.ok) {
                                showToast(`Saved ${s.unit}`);
                                setActTtlDrafts((prev) => {
                                  const next = { ...prev };
                                  delete next[s.id];
                                  return next;
                                });
                                setActNoteDrafts((prev) => {
                                  const next = { ...prev };
                                  delete next[s.id];
                                  return next;
                                });
                                await loadTax();
                              } else {
                                showToast('Failed to update');
                              }
                            } finally {
                              setSavingActId(null);
                            }
                          }}
                          className="apple-btn apple-btn-primary !min-h-[30px] h-8 px-2.5 text-[12px] disabled:opacity-40"
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAX UNIT SPLIT SHEET */}
      {selectedTaxUnit && (
        <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => setSelectedTaxUnit(null)}>
          <div className="rounded-t-3xl sm:rounded-3xl bg-[var(--surface)] border border-[var(--border-strong)] max-w-sm w-full p-5 space-y-4 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-[17px] font-bold">{selectedTaxUnit.unit}</h3>
              <button type="button" onClick={() => setSelectedTaxUnit(null)} className="w-8 h-8 rounded-full bg-[var(--surface-2)] flex items-center justify-center cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="divide-y divide-[var(--border)] rounded-2xl bg-[var(--surface-2)]/55 px-4 text-[13.5px]">
              <div className="py-2.5 flex justify-between"><span className="text-[var(--text-secondary)]">Guest-Nights</span><strong className="tabular-nums">{selectedTaxUnit.guestNights}</strong></div>
              <div className="py-2.5 flex justify-between"><span className="text-[var(--text-secondary)]">Prefectural</span><strong className="tabular-nums">{fmtYen(selectedTaxUnit.prefecturalTax)}</strong></div>
              <div className="py-2.5 flex justify-between"><span className="text-[var(--text-secondary)]">Municipal</span><strong className="tabular-nums">{fmtYen(selectedTaxUnit.municipalTax)}</strong></div>
              <div className="py-2.5 flex justify-between"><span className="text-[var(--text-secondary)]">Total Due</span><strong className="tabular-nums">{fmtYen(selectedTaxUnit.totalTax)}</strong></div>
            </div>
          </div>
        </div>
      )}

      {/* MISSING DATA MODAL */}
      {showIssuesModal && financial && (
        <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => setShowIssuesModal(false)}>
          <div className="rounded-t-3xl sm:rounded-3xl bg-[var(--surface)] border border-[var(--border-strong)] max-w-md w-full max-h-[80dvh] flex flex-col overflow-hidden shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="px-5 py-4 border-b border-[var(--border)] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Dot color="amber" />
                <h3 className="text-[16px] font-bold">Missing Data ({financial.issues.length})</h3>
              </div>
              <button type="button" onClick={() => setShowIssuesModal(false)} className="w-8 h-8 rounded-full bg-[var(--surface-2)] flex items-center justify-center cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-[var(--border)] px-5 py-2 text-[13px]">
              {financial.issues.map((iss, i) => (
                <div key={i} className="py-2.5 flex justify-between gap-2">
                  <span className="font-medium">{iss.unit} · {iss.checkin}</span>
                  <span className="text-amber-500 text-right">{iss.detail}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* REVIEW DETAIL & AI REPLY SHEET */}
      {selectedReview && (
        <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => setSelectedReview(null)}>
          <div className="rounded-t-3xl sm:rounded-3xl bg-[var(--surface)] border border-[var(--border-strong)] max-w-lg w-full max-h-[85dvh] flex flex-col overflow-hidden shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="w-10 h-1 rounded-full bg-[var(--border-strong)] mx-auto mt-2.5 sm:hidden" />
            <div className="px-5 py-4 border-b border-[var(--border)] flex items-center justify-between">
              <div>
                <h3 className="text-[17px] font-bold">{selectedReview.unit}</h3>
                <p className="text-[12px] text-[var(--text-secondary)]">
                  {selectedReview.ota} · {selectedReview.review_date} · {selectedReview.overall_score ?? '—'}/{selectedReview.score_scale}
                </p>
              </div>
              <button type="button" onClick={() => setSelectedReview(null)} className="w-8 h-8 rounded-full bg-[var(--surface-2)] flex items-center justify-center cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              <div className="text-[14px] leading-relaxed space-y-1.5">
                {selectedReview.comments && <p>{selectedReview.comments}</p>}
                {selectedReview.positive_text && <p className="text-[var(--ok)] text-[13px]">+ {selectedReview.positive_text}</p>}
                {selectedReview.negative_text && <p className="text-amber-500 text-[13px]">− {selectedReview.negative_text}</p>}
              </div>

              {(replyDrafts[selectedReview.id] ?? selectedReview.draft_reply ?? '') && (
                <textarea
                  rows={4}
                  value={replyDrafts[selectedReview.id] ?? selectedReview.draft_reply ?? ''}
                  onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [selectedReview.id]: e.target.value }))}
                  className="apple-input w-full p-3 text-[13.5px] leading-relaxed"
                />
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border)]">
                <button
                  type="button"
                  onClick={() => {
                    const rev = selectedReview;
                    setSelectedReview(null);
                    setReviewSub('actions');
                    setAddingAction(true);
                    setActionDraft({
                      propertyId: String(rev.property_id),
                      category: 'Guide',
                      title: `Follow up: ${(rev.negative_text || rev.comments || 'Feedback').slice(0, 60)}`,
                      detail: rev.negative_text || rev.comments || '',
                      assignee: 'Owner',
                    });
                  }}
                  className="text-[12.5px] font-semibold text-[var(--text-secondary)] cursor-pointer"
                >
                  + Action
                </button>
                <div className="flex items-center gap-2">
                  <button type="button" disabled={busy} onClick={() => draftReply(selectedReview.id)} className="apple-btn h-9 px-3 text-[13px]">
                    <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
                    <span>AI Reply</span>
                  </button>
                  {(replyDrafts[selectedReview.id] ?? selectedReview.draft_reply) && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard.writeText(replyDrafts[selectedReview.id] ?? selectedReview.draft_reply ?? '');
                          showToast('Copied');
                        }}
                        className="apple-btn h-9 px-2.5"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => markReplied(selectedReview.id, replyDrafts[selectedReview.id] ?? selectedReview.draft_reply ?? '')}
                        className="apple-btn apple-btn-primary h-9 px-3 text-[13px]"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>Done</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SINGLE-ROW RESPONSIVE HEADER */}
      <header className="shrink-0 border-b border-[var(--border)] bg-[var(--surface)] px-2.5 sm:px-6 py-2">
        <div className="max-w-[1320px] mx-auto flex flex-nowrap items-center justify-between gap-1.5 sm:gap-2">
          <div className="flex items-center gap-1.5 min-w-0 shrink-0">
            <div className="inline-flex p-0.5 rounded-xl bg-[var(--surface-2)] border border-[var(--border)]" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={subTab === 'financial'}
                onClick={() => setSubTab('financial')}
                className={`px-2 sm:px-3 py-1 rounded-[10px] text-[12px] sm:text-[12.5px] font-semibold transition-all cursor-pointer whitespace-nowrap ${
                  subTab === 'financial' ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm' : 'text-[var(--text-secondary)]'
                }`}
              >
                P&amp;L
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={subTab === 'tax'}
                onClick={() => setSubTab('tax')}
                className={`px-2 sm:px-3 py-1 rounded-[10px] text-[12px] sm:text-[12.5px] font-semibold transition-all cursor-pointer whitespace-nowrap ${
                  subTab === 'tax' ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm' : 'text-[var(--text-secondary)]'
                }`}
              >
                Tax
              </button>
              {user.role !== 'cleaner' && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={subTab === 'register'}
                  onClick={() => setSubTab('register')}
                  className={`px-2 sm:px-3 py-1 rounded-[10px] text-[12px] sm:text-[12.5px] font-semibold transition-all cursor-pointer whitespace-nowrap ${
                    subTab === 'register' ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm' : 'text-[var(--text-secondary)]'
                  }`}
                >
                  Register
                </button>
              )}
            </div>
            {subTab === 'financial' && financial && financial.issues.length > 0 && (
              <button
                type="button"
                onClick={() => setShowIssuesModal(true)}
                title={`${financial.issues.length} booking(s) with missing financial fields`}
                className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/12 text-amber-500 text-[11.5px] font-semibold cursor-pointer shrink-0"
              >
                <Dot color="amber" />
                <span>{financial.issues.length}</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
            {subTab === 'financial' && (
              <>
                <div className="inline-flex p-0.5 rounded-lg bg-[var(--surface-2)] border border-[var(--border)]">
                  {periodTabs.map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setPeriod(k)}
                      className={`px-1.5 sm:px-2.5 py-1 rounded-md text-[11px] sm:text-[11.5px] font-semibold cursor-pointer whitespace-nowrap ${
                        period === k ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm' : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <button type="button" onClick={exportFinancialCsv} aria-label="Export CSV" className="apple-btn !min-h-[28px] h-7 w-7 sm:h-8 sm:w-8 !px-0 shrink-0">
                  <Download className="w-3.5 h-3.5" />
                </button>
              </>
            )}

            {subTab === 'tax' && (
              <>
                {tax?.monthTabs && (
                  <div className="inline-flex p-0.5 rounded-lg bg-[var(--surface-2)] border border-[var(--border)]">
                    {tax.monthTabs.map((mt) => (
                      <button
                        key={mt.key}
                        type="button"
                        onClick={() => setTaxMonth(mt.ym)}
                        className={`px-2.5 py-1 rounded-md text-[11.5px] font-semibold cursor-pointer whitespace-nowrap ${
                          taxMonth === mt.ym
                            ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm'
                            : 'text-[var(--text-secondary)]'
                        }`}
                      >
                        {mt.shortLabel}
                      </button>
                    ))}
                  </div>
                )}
                {(() => {
                  const lastTab = tax?.monthTabs?.find((m) => m.key === 'last');
                  const targetYm = lastTab?.ym || taxMonth;
                  const targetLabel = lastTab ? `Sync ${lastTab.shortLabel}` : 'Sync';
                  return (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          const res = await fetch('/api/reports', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ action: 'upload_tax_sheet', month: targetYm }),
                          });
                          const json = (await res.json()) as { ok?: boolean; tabTitle?: string; detail?: string; error?: string };
                          if (res.ok && json.ok) {
                            showToast(`${json.tabTitle || targetLabel}: Synced to Mirror Sheet`);
                          } else {
                            showToast(json.error || 'Sync failed');
                          }
                        } finally {
                          setBusy(false);
                        }
                      }}
                      title={`Sync last month (${targetYm}) 宿泊税 to STR V1.5 Mirror sheet`}
                      className="apple-btn !min-h-[28px] h-7 sm:h-8 px-2.5 text-[11.5px] shrink-0"
                    >
                      <span>{busy ? 'Syncing...' : targetLabel}</span>
                    </button>
                  );
                })()}
                <button type="button" onClick={exportTaxCsv} aria-label="Export CSV" className="apple-btn apple-btn-primary !min-h-[28px] h-7 w-7 sm:h-8 sm:w-8 !px-0 shrink-0">
                  <Download className="w-3.5 h-3.5" />
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      {/* BODY */}
      <div
        className={`flex-1 min-h-0 px-4 md:px-6 py-4 ${
          subTab === 'tax'
            ? 'overflow-hidden flex flex-col'
            : subTab === 'register'
              ? 'overflow-y-auto'
              : 'overflow-y-auto lg:overflow-hidden'
        }`}
      >
        <div
          className={`max-w-[1320px] w-full mx-auto flex flex-col gap-4 ${
            subTab === 'tax'
              ? 'flex-1 min-h-0 overflow-hidden'
              : subTab === 'register'
                ? 'pb-6'
                : 'lg:h-full pb-6 lg:pb-0'
          }`}
        >
          {subTab === 'register' && user.role !== 'cleaner' ? (
            <GuestRegisterView isOwner={user.role === 'owner'} sseTick={sseTick} onToast={showToast} />
          ) : subTab === 'financial' && financial?.kpis ? (
            <div className="lg:flex-1 lg:min-h-0 grid grid-cols-1 lg:grid-cols-[1.25fr_1fr] gap-4 lg:overflow-hidden">
              {/* LEFT: 4 KPI TILES + 12M CHART + COST BAR */}
              <div className="flex flex-col gap-4 lg:min-h-0">
                <div className="grid grid-cols-3 gap-2 sm:gap-3 shrink-0">
                  {(
                    [
                      ['Revenue', fmtCompactYen(financial.kpis.grossRevenue), `${financial.kpis.bookings} stays`, 'green', `Gross Revenue: ${fmtYen(financial.kpis.grossRevenue)} · RevPAR: ${fmtYen(financial.kpis.revpar)}`],
                      ['Gross Margin', fmtCompactYen(financial.kpis.grossMargin), `${financial.kpis.grossMarginPct}%`, financial.kpis.grossMarginPct >= 45 ? 'green' : 'amber', `Gross Margin: ${fmtYen(financial.kpis.grossMargin)} (${financial.kpis.grossMarginPct}%)`],
                      period === 'future'
                        ? ['Booked', `${financial.kpis.occupiedNights}n`, `${financial.kpis.bookings} stays`, 'green', `${financial.kpis.occupiedNights} booked nights across ${financial.kpis.bookings} stays from tomorrow`]
                        : ['Occupancy', `${financial.kpis.occPct}%`, `${financial.kpis.occupiedNights}n`, financial.kpis.occPct >= 55 ? 'green' : 'amber', `${financial.kpis.occupiedNights} / ${financial.kpis.availableNights} nights`],
                    ] as Array<[string, string, string, DotColor, string]>
                  ).map(([lbl, big, sub, dot, tip]) => (
                    <div key={lbl} title={tip} className="rounded-2xl sm:rounded-3xl bg-[var(--surface)] border border-[var(--border)] p-3 sm:p-4 flex flex-col justify-between gap-1.5 sm:gap-2 min-w-0">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[11px] sm:text-[12px] font-semibold text-[var(--text-secondary)] truncate">{lbl}</span>
                        <Dot color={dot} />
                      </div>
                      <div className="text-[18px] sm:text-[22px] font-bold tracking-tight tabular-nums leading-none truncate">{big}</div>
                      <div className="text-[11px] sm:text-[11.5px] text-[var(--text-secondary)] tabular-nums truncate">{sub}</div>
                    </div>
                  ))}
                </div>

                {financial.monthlyTrend && <MinimalTrendChart trend={financial.monthlyTrend} />}
                <MinimalCostBar kpis={financial.kpis} />
              </div>

              {/* RIGHT: SWITCHABLE UNITS / REGIONS / OTAS */}
              <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] flex flex-col min-h-[320px] lg:min-h-0 overflow-hidden">
                <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between shrink-0">
                  <div className="inline-flex p-0.5 rounded-xl bg-[var(--surface-2)]">
                    {(
                      [
                        ['units', 'Units'],
                        ['regions', 'Regions'],
                        ['otas', 'OTAs'],
                      ] as const
                    ).map(([k, lbl]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setListMode(k)}
                        className={`px-3 py-1 rounded-lg text-[12px] font-semibold cursor-pointer ${
                          listMode === k ? 'bg-[var(--surface)] text-[var(--text)] shadow-xs' : 'text-[var(--text-secondary)]'
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                  <span className="text-[12px] font-semibold text-[var(--text-secondary)] tabular-nums" title={financial.range.label}>
                    {financial.range.shortLabel || financial.range.label}
                  </span>
                </div>

                <div className="px-4 py-2 border-b border-[var(--border)] bg-[var(--surface-2)]/35 flex items-center justify-between gap-2 text-[11px] font-medium text-[var(--text-secondary)] shrink-0">
                  <div className="flex items-center gap-3">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full bg-[var(--accent)]" />
                      Rev
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full bg-emerald-500" />
                      {listMode === 'otas' ? 'Payout' : 'Margin'}
                    </span>
                  </div>
                  <span className="tabular-nums">
                    {listMode === 'otas' ? 'OTA Fee %' : 'Margin % · Occ %'}
                  </span>
                </div>

                <div className="flex-1 overflow-y-auto divide-y divide-[var(--border)]">
                  {listMode === 'units' &&
                    rankedUnits.map((u) => {
                      const rev = u.grossRevenue ?? 0;
                      const margin = u.grossMargin ?? 0;
                      const revPct = rev > 0 ? Math.max(4, Math.round((rev / maxUnitRev) * 100)) : 0;
                      const marginPct =
                        u.grossMarginPct !== null && u.grossMarginPct !== undefined
                          ? Math.round(u.grossMarginPct)
                          : rev > 0
                            ? Math.round((margin / rev) * 100)
                            : 0;
                      const marginInRevPct =
                        rev > 0 && margin > 0
                          ? Math.min(100, Math.max(2, Math.round((margin / rev) * 100)))
                          : 0;
                      const dc: DotColor = marginPct >= 45 ? 'green' : marginPct >= 25 ? 'amber' : 'red';
                      return (
                        <button
                          key={u.propertyId}
                          type="button"
                          onClick={() => setSelectedUnitSheet(u)}
                          title={`${u.unit} · Rev ${fmtYen(u.grossRevenue)} · Margin ${fmtYen(u.grossMargin)} (${marginPct}%) · Occ ${u.occPct}%`}
                          className="w-full px-4 py-3 text-left hover:bg-[var(--surface-hover)]/45 cursor-pointer space-y-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="flex items-center gap-2 font-semibold text-[14px] min-w-0">
                              <Dot color={dc} />
                              <span className="truncate">{u.unit}</span>
                            </span>
                            <span className="flex items-center gap-1.5 tabular-nums shrink-0">
                              <span className="text-[12.5px] font-semibold text-[var(--accent)]" title={`Revenue: ${fmtYen(u.grossRevenue)}`}>
                                {fmtCompactYen(u.grossRevenue)}
                              </span>
                              <span className="text-[11px] text-[var(--text-secondary)]/50">/</span>
                              <span className="text-[13px] font-bold text-[var(--ok)]" title={`Gross Margin: ${fmtYen(u.grossMargin)} (${marginPct}%)`}>
                                {fmtCompactYen(u.grossMargin)}
                              </span>
                              <ChevronRight className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                            </span>
                          </div>
                          <div className="flex items-center gap-2.5">
                            <div className="flex-1 h-2 rounded-full bg-[var(--surface-2)] overflow-hidden">
                              {revPct > 0 && (
                                <div
                                  className="h-full rounded-full bg-[var(--accent)] overflow-hidden transition-all"
                                  style={{ width: `${revPct}%` }}
                                >
                                  {marginInRevPct > 0 && (
                                    <div
                                      className="h-full rounded-full bg-emerald-500 transition-all"
                                      style={{ width: `${marginInRevPct}%` }}
                                    />
                                  )}
                                </div>
                              )}
                            </div>
                            <span className="flex items-center gap-1.5 text-[11px] tabular-nums shrink-0">
                              <span className="font-semibold text-[var(--ok)]" title="Gross Margin %">
                                {marginPct}%
                              </span>
                              <span className="text-[var(--text-secondary)]/50">·</span>
                              <span className="text-[var(--text-secondary)]" title="Occupancy %">
                                Occ {u.occPct}%
                              </span>
                            </span>
                          </div>
                        </button>
                      );
                    })}

                  {listMode === 'regions' && (() => {
                    const maxRegionRev = Math.max(1, ...financial.regions.map((r) => r.grossRevenue));
                    return financial.regions.map((r) => {
                      const revPct = r.grossRevenue > 0 ? Math.max(4, Math.round((r.grossRevenue / maxRegionRev) * 100)) : 0;
                      const marginPct =
                        r.grossMarginPct !== null && r.grossMarginPct !== undefined
                          ? Math.round(r.grossMarginPct)
                          : r.grossRevenue > 0
                            ? Math.round((r.grossMargin / r.grossRevenue) * 100)
                            : 0;
                      const marginInRevPct =
                        r.grossRevenue > 0 && r.grossMargin > 0
                          ? Math.min(100, Math.max(2, Math.round((r.grossMargin / r.grossRevenue) * 100)))
                          : 0;
                      return (
                        <div
                          key={r.region}
                          title={`${r.region} · Rev ${fmtYen(r.grossRevenue)} · Margin ${fmtYen(r.grossMargin)} (${marginPct}%) · Occ ${r.occPct}%`}
                          className="px-4 py-3 space-y-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="flex items-center gap-2 font-semibold text-[14px] min-w-0">
                              <Dot color={r.occPct >= 55 ? 'green' : 'amber'} />
                              <span className="truncate">{r.region}</span>
                            </span>
                            <span className="flex items-center gap-1.5 tabular-nums shrink-0">
                              <span className="text-[12.5px] font-semibold text-[var(--accent)]">
                                {fmtCompactYen(r.grossRevenue)}
                              </span>
                              <span className="text-[11px] text-[var(--text-secondary)]/50">/</span>
                              <span className="text-[13px] font-bold text-[var(--ok)]">
                                {fmtCompactYen(r.grossMargin)}
                              </span>
                            </span>
                          </div>
                          <div className="flex items-center gap-2.5">
                            <div className="flex-1 h-2 rounded-full bg-[var(--surface-2)] overflow-hidden">
                              {revPct > 0 && (
                                <div
                                  className="h-full rounded-full bg-[var(--accent)] overflow-hidden transition-all"
                                  style={{ width: `${revPct}%` }}
                                >
                                  {marginInRevPct > 0 && (
                                    <div
                                      className="h-full rounded-full bg-emerald-500 transition-all"
                                      style={{ width: `${marginInRevPct}%` }}
                                    />
                                  )}
                                </div>
                              )}
                            </div>
                            <span className="flex items-center gap-1.5 text-[11px] tabular-nums shrink-0">
                              <span className="font-semibold text-[var(--ok)]" title="Gross Margin %">
                                {marginPct}%
                              </span>
                              <span className="text-[var(--text-secondary)]/50">·</span>
                              <span className="text-[var(--text-secondary)]" title="Occupancy %">
                                Occ {r.occPct}%
                              </span>
                            </span>
                          </div>
                        </div>
                      );
                    });
                  })()}

                  {listMode === 'otas' && (() => {
                    const maxOtaRev = Math.max(1, ...financial.channels.map((c) => c.grossRevenue));
                    return financial.channels.map((c) => {
                      const revPct = c.grossRevenue > 0 ? Math.max(4, Math.round((c.grossRevenue / maxOtaRev) * 100)) : 0;
                      const payoutInRevPct =
                        c.grossRevenue > 0 && c.payout > 0
                          ? Math.min(100, Math.max(2, Math.round((c.payout / c.grossRevenue) * 100)))
                          : 0;
                      const otaName = c.ota === 'ABB' ? 'Airbnb' : c.ota === 'BKG' ? 'Booking' : c.ota;
                      return (
                        <div
                          key={c.ota}
                          title={`${otaName} · Rev ${fmtYen(c.grossRevenue)} · Payout ${fmtYen(c.payout)} · OTA Fee ${c.effectiveCommPct}%`}
                          className="px-4 py-3 space-y-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-[14px] truncate">{otaName}</span>
                            <span className="flex items-center gap-1.5 tabular-nums shrink-0">
                              <span className="text-[12.5px] font-semibold text-[var(--accent)]">
                                {fmtCompactYen(c.grossRevenue)}
                              </span>
                              <span className="text-[11px] text-[var(--text-secondary)]/50">/</span>
                              <span className="text-[13px] font-bold text-[var(--ok)]">
                                {fmtCompactYen(c.payout)}
                              </span>
                            </span>
                          </div>
                          <div className="flex items-center gap-2.5">
                            <div className="flex-1 h-2 rounded-full bg-[var(--surface-2)] overflow-hidden">
                              {revPct > 0 && (
                                <div
                                  className="h-full rounded-full bg-[var(--accent)] overflow-hidden transition-all"
                                  style={{ width: `${revPct}%` }}
                                >
                                  {payoutInRevPct > 0 && (
                                    <div
                                      className="h-full rounded-full bg-emerald-500 transition-all"
                                      style={{ width: `${payoutInRevPct}%` }}
                                    />
                                  )}
                                </div>
                              )}
                            </div>
                            <span className="text-[11px] text-[var(--text-secondary)] tabular-nums shrink-0" title="Effective OTA Commission %">
                              Fee {c.effectiveCommPct}%
                            </span>
                          </div>
                        </div>
                      );
                    });
                  })()}
                </div>
              </div>
            </div>
          ) : subTab === 'tax' && tax?.ledger ? (
            <div className="flex-1 min-h-0 flex flex-col items-start gap-4 overflow-hidden">
              {/* TOP SUMMARY BLOCK — FROZEN AT TOP */}
              <div className="shrink-0 inline-block space-y-2">
                  <div className="flex items-center justify-between gap-4">
                    <h2 className="text-[15px] font-bold">{tax.ledger.title}</h2>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => setShowActTtlModal(true)}
                        className="apple-btn !min-h-[26px] h-7 px-2.5 text-[11.5px]"
                      >
                        Edit
                      </button>
                      {onOpenTaxSettings && (
                        <button
                          type="button"
                          onClick={onOpenTaxSettings}
                          className="text-[11.5px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text)] cursor-pointer"
                        >
                          Rules ›
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="rounded-lg overflow-hidden border border-[var(--border)] bg-[var(--surface)]">
                    <table className="w-auto border-collapse text-[13.5px] tabular-nums">
                      <thead>
                        <tr className="border-b border-[var(--border)] bg-[var(--surface-2)]/60">
                          <th className="py-1.5 px-3 text-left font-medium whitespace-nowrap" />
                          <th className="py-1.5 px-3 text-right font-semibold whitespace-nowrap">Tokinoma</th>
                          <th className="py-1.5 px-3 text-right font-semibold whitespace-nowrap">Shirakaba</th>
                          <th className="py-1.5 px-3 text-right font-semibold whitespace-nowrap">Pier6</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border)]/70">
                        <tr>
                          <td className="py-1.5 px-3 text-left whitespace-nowrap">人数 x 日</td>
                          <td className="py-1.5 px-3 text-right whitespace-nowrap">{tax.ledger.summary.tokinoma.guestNights}</td>
                          <td className="py-1.5 px-3 text-right whitespace-nowrap">{tax.ledger.summary.shirakaba.guestNights}</td>
                          <td className="py-1.5 px-3 text-right whitespace-nowrap">{tax.ledger.summary.pier6.guestNights}</td>
                        </tr>
                        <tr>
                          <td className="py-1.5 px-3 text-left whitespace-nowrap">市税</td>
                          <td
                            className="py-1.5 px-3 text-right whitespace-nowrap"
                            title={`Avg ¥${tax.ledger.summary.tokinoma.cityRate}/guest-night`}
                          >
                            {(tax.ledger.summary.tokinoma.cityTax ?? tax.ledger.summary.tokinoma.cityRate).toLocaleString()}
                          </td>
                          <td
                            className="py-1.5 px-3 text-right whitespace-nowrap"
                            title={`Avg ¥${tax.ledger.summary.shirakaba.cityRate}/guest-night`}
                          >
                            {(tax.ledger.summary.shirakaba.cityTax ?? tax.ledger.summary.shirakaba.cityRate).toLocaleString()}
                          </td>
                          <td
                            className="py-1.5 px-3 text-right whitespace-nowrap"
                            title={`Avg ¥${tax.ledger.summary.pier6.cityRate}/guest-night`}
                          >
                            {(tax.ledger.summary.pier6.cityTax ?? tax.ledger.summary.pier6.cityRate).toLocaleString()}
                          </td>
                        </tr>
                        <tr>
                          <td className="py-1.5 px-3 text-left whitespace-nowrap">道税</td>
                          <td
                            className="py-1.5 px-3 text-right whitespace-nowrap"
                            title={`Avg ¥${tax.ledger.summary.tokinoma.prefRate}/guest-night`}
                          >
                            {(tax.ledger.summary.tokinoma.prefTax ?? tax.ledger.summary.tokinoma.prefRate).toLocaleString()}
                          </td>
                          <td
                            className="py-1.5 px-3 text-right whitespace-nowrap"
                            title={`Avg ¥${tax.ledger.summary.shirakaba.prefRate}/guest-night`}
                          >
                            {(tax.ledger.summary.shirakaba.prefTax ?? tax.ledger.summary.shirakaba.prefRate).toLocaleString()}
                          </td>
                          <td
                            className="py-1.5 px-3 text-right whitespace-nowrap"
                            title={`Avg ¥${tax.ledger.summary.pier6.prefRate}/guest-night`}
                          >
                            {(tax.ledger.summary.pier6.prefTax ?? tax.ledger.summary.pier6.prefRate).toLocaleString()}
                          </td>
                        </tr>
                        <tr className="border-t-2 border-[var(--text)]/40 font-bold bg-[var(--surface-2)]/40">
                          <td className="py-2 px-3 text-left whitespace-nowrap" />
                          <td className="py-2 px-3 text-right whitespace-nowrap underline decoration-double underline-offset-4">
                            {tax.ledger.summary.tokinoma.totalTax.toLocaleString()}
                          </td>
                          <td className="py-2 px-3 text-right whitespace-nowrap underline decoration-double underline-offset-4">
                            {tax.ledger.summary.shirakaba.totalTax.toLocaleString()}
                          </td>
                          <td className="py-2 px-3 text-right whitespace-nowrap underline decoration-double underline-offset-4">
                            {tax.ledger.summary.pier6.totalTax.toLocaleString()}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* DAILY BREAKDOWN TABLE — SCROLLABLE BELOW FROZEN SUMMARY */}
                <div className="flex-1 min-h-0 max-w-full overflow-auto rounded-lg border border-[var(--border)] bg-[var(--surface)]">
                  <table className="w-auto border-collapse text-[13px] tabular-nums">
                    <thead className="sticky top-0 z-10 bg-[var(--surface)]">
                      <tr className="border-b border-[var(--border)]/70 bg-[var(--surface-2)] text-[12px] text-[var(--text-secondary)]">
                        <th colSpan={4} className="py-1 px-2.5" />
                        <th colSpan={4} className="py-1 px-2.5 text-left font-semibold border-l border-[var(--border)]">
                          Pier6
                        </th>
                      </tr>
                      <tr className="border-b border-[var(--border)] bg-[var(--surface-2)] font-semibold">
                        <th className="py-1.5 px-2.5 text-right whitespace-nowrap border-r border-[var(--border)]">Day</th>
                        <th className="py-1.5 px-2.5 text-right whitespace-nowrap border-r border-[var(--border)]">Tokinoma</th>
                        <th className="py-1.5 px-2.5 text-right whitespace-nowrap border-r border-[var(--border)]">Shirakaba</th>
                        <th className="py-1.5 px-2.5 text-right whitespace-nowrap border-r border-[var(--border)]">Pier6</th>
                        <th className="py-1.5 px-2.5 text-right whitespace-nowrap border-r border-[var(--border)]">101</th>
                        <th className="py-1.5 px-2.5 text-right whitespace-nowrap border-r border-[var(--border)]">103</th>
                        <th className="py-1.5 px-2.5 text-right whitespace-nowrap border-r border-[var(--border)]">202</th>
                        <th className="py-1.5 px-2.5 text-right whitespace-nowrap">203</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]/70">
                      {tax.ledger.days.map((d) => (
                        <tr key={d.day} title={d.dateIso} className="hover:bg-[var(--surface-hover)]/35">
                          <td className="py-1 px-2.5 text-right whitespace-nowrap border-r border-[var(--border)] text-[var(--text-secondary)]">
                            {d.day}
                          </td>
                          <td className="py-1 px-2.5 text-right whitespace-nowrap border-r border-[var(--border)]">
                            {d.tokinoma}
                          </td>
                          <td className="py-1 px-2.5 text-right whitespace-nowrap border-r border-[var(--border)]">
                            {d.shirakaba}
                          </td>
                          <td className="py-1 px-2.5 text-right whitespace-nowrap border-r border-[var(--border)] font-semibold">
                            {d.pier6}
                          </td>
                          <td className="py-1 px-2.5 text-right whitespace-nowrap border-r border-[var(--border)] text-[var(--text-secondary)]">
                            {d.p101}
                          </td>
                          <td className="py-1 px-2.5 text-right whitespace-nowrap border-r border-[var(--border)] text-[var(--text-secondary)]">
                            {d.p103}
                          </td>
                          <td className="py-1 px-2.5 text-right whitespace-nowrap border-r border-[var(--border)] text-[var(--text-secondary)]">
                            {d.p202}
                          </td>
                          <td className="py-1 px-2.5 text-right whitespace-nowrap text-[var(--text-secondary)]">
                            {d.p203}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
            </div>
          ) : subTab === 'financial' || subTab === 'tax' ? (
            <div className="py-12 text-center text-[13.5px] text-[var(--text-secondary)]">Loading...</div>
          ) : reviewsData ? (
            <div className="flex-1 min-h-0 flex flex-col gap-3 lg:overflow-hidden">
              <div className="flex items-center justify-between gap-2 shrink-0">
                <div className="inline-flex p-0.5 rounded-xl bg-[var(--surface-2)] border border-[var(--border)]">
                  {(
                    [
                      ['inbox', `New (${recentUnreplied.length})`],
                      ['scorecards', 'Units'],
                      ['actions', `Actions (${reviewsData.summary.openActions})`],
                    ] as const
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setReviewSub(k)}
                      className={`px-3 py-1 rounded-[10px] text-[12.5px] font-semibold cursor-pointer ${
                        reviewSub === k ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm' : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {reviewSub === 'inbox' && allUnreplied.length > recentUnreplied.length && (
                  <button
                    type="button"
                    onClick={() => setShowOlderReviews((v) => !v)}
                    className="text-[12px] font-semibold text-[var(--accent)] cursor-pointer"
                  >
                    {showOlderReviews ? 'Last 30d' : `All (${allUnreplied.length})`}
                  </button>
                )}

                {reviewSub === 'actions' && (
                  <button type="button" onClick={() => setAddingAction((v) => !v)} className="apple-btn apple-btn-primary !min-h-[32px] h-8 px-3 text-[12.5px]">
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add</span>
                  </button>
                )}
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto">
                {reviewSub === 'inbox' ? (
                  <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] divide-y divide-[var(--border)] overflow-hidden">
                    {displayedReviews.length === 0 ? (
                      <div className="py-14 text-center font-semibold text-[var(--ok)]">All replied</div>
                    ) : (
                      displayedReviews.slice(0, 30).map((rev) => {
                        const ratio = rev.overall_score ? rev.overall_score / rev.score_scale : 1;
                        return (
                          <button
                            key={rev.id}
                            type="button"
                            onClick={() => setSelectedReview(rev)}
                            className="w-full px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-[var(--surface-hover)]/45 cursor-pointer text-left"
                          >
                            <span className="flex items-center gap-2.5 min-w-0">
                              <Dot color={ratio >= 0.9 ? 'green' : ratio >= 0.75 ? 'amber' : 'red'} />
                              <span className="font-semibold text-[14px] truncate">{rev.unit}</span>
                              <span className="text-[12px] text-[var(--text-secondary)] tabular-nums shrink-0">{rev.review_date}</span>
                            </span>
                            <span className="flex items-center gap-2 font-bold tabular-nums text-[14px] shrink-0">
                              {rev.overall_score ?? '—'}/{rev.score_scale}
                              <ChevronRight className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                ) : reviewSub === 'scorecards' ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                    {reviewsData.scorecards.map((sc) => (
                      <div key={sc.propertyId} className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] p-4 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[14px] truncate">{sc.unit}</span>
                          <Dot color={sc.alert ? 'amber' : 'green'} />
                        </div>
                        <div className="flex items-baseline justify-between tabular-nums">
                          <span className="text-[22px] font-bold">{sc.abbScore !== null ? `${sc.abbScore}★` : '—'}</span>
                          <span className="text-[14px] font-semibold text-[var(--text-secondary)]">{sc.bkgScore ?? '—'}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="space-y-3">
                    {addingAction && (
                      <div className="rounded-3xl bg-[var(--surface)] border border-[var(--accent)]/45 p-4 space-y-3">
                        <div className="grid grid-cols-2 gap-2">
                          <select
                            value={actionDraft.propertyId}
                            onChange={(e) => setActionDraft({ ...actionDraft, propertyId: e.target.value })}
                            className="apple-input h-9 px-3 text-[13px]"
                          >
                            {reviewsData.scorecards.map((s) => (
                              <option key={s.propertyId} value={s.propertyId}>{s.unit}</option>
                            ))}
                          </select>
                          <select
                            value={actionDraft.category}
                            onChange={(e) => setActionDraft({ ...actionDraft, category: e.target.value })}
                            className="apple-input h-9 px-3 text-[13px]"
                          >
                            {['Guide', 'Cleaning', 'Maintenance', 'Amenities', 'Listing'].map((c) => (
                              <option key={c} value={c}>{c}</option>
                            ))}
                          </select>
                        </div>
                        <input
                          type="text"
                          value={actionDraft.title}
                          onChange={(e) => setActionDraft({ ...actionDraft, title: e.target.value })}
                          placeholder="Action title"
                          className="apple-input w-full h-9 px-3 text-[13px]"
                        />
                        <div className="flex justify-end gap-2">
                          <button type="button" onClick={() => setAddingAction(false)} className="apple-btn !min-h-[32px] text-[12.5px]">Cancel</button>
                          <button
                            type="button"
                            disabled={busy || !actionDraft.title.trim()}
                            onClick={() => saveAction({ propertyId: Number(actionDraft.propertyId), category: actionDraft.category, title: actionDraft.title, status: 'open' })}
                            className="apple-btn apple-btn-primary !min-h-[32px] text-[12.5px]"
                          >
                            Save
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] divide-y divide-[var(--border)] overflow-hidden">
                      {reviewsData.actions.map((act) => (
                        <div key={act.id} className="px-4 py-3 flex items-center justify-between gap-3">
                          <div className="min-w-0 flex items-center gap-2.5">
                            <Dot color={act.status === 'done' ? 'green' : 'amber'} />
                            <span className={`font-semibold text-[13.5px] truncate ${act.status === 'done' ? 'line-through opacity-50' : ''}`}>
                              {act.unit} · {act.title}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {act.status !== 'done' && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => saveAction({ actionId: act.id, propertyId: act.property_id, title: act.title, status: 'done' })}
                                className="apple-btn !min-h-[30px] h-7 px-2.5 text-[12px]"
                              >
                                Done
                              </button>
                            )}
                            {!act.pushed_kb_id && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => saveAction({ actionId: act.id, propertyId: act.property_id, category: act.category, title: act.title, status: 'done', publishToKb: true })}
                                className="apple-btn !min-h-[30px] h-7 px-2.5 text-[12px] !text-[var(--accent)]"
                              >
                                <BookPlus className="w-3.5 h-3.5" />
                                <span>KB</span>
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="flex-1 flex items-center justify-center text-[13.5px] text-[var(--text-secondary)]">Loading...</div>
          )}
        </div>
      </div>
    </div>
  );
}
