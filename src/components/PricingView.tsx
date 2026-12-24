'use client';

import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CompRefreshStatusV2, PricingOverviewV2, PricingWorkspaceV2, ReservationBarV2 } from '@/lib/services/pricing-v2';
import type { SeasonTier } from '@/lib/services/pricing-v2-config';
import type { UiLang, UserSessionInfo } from '@/lib/types';

const DAY_W = 58;
const LABEL_W = 224;
const HM_COL_W = 62;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DOWS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function fmtNum(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return Math.round(v).toLocaleString();
}

function fmtMD(iso: string): string {
  return `${iso.slice(5, 7)}/${iso.slice(8, 10)}`;
}

function fmtDow(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return DOWS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

function isWeekend(iso: string): boolean {
  const [y, m, d] = iso.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return dow === 0 || dow === 6;
}

function occColorClass(pct: number | null): string {
  if (pct === null) return 'bg-[var(--surface-2)] text-[var(--text-secondary)]';
  if (pct <= 25) return 'bg-[#ef4444] text-white';
  if (pct <= 50) return 'bg-[#f59e0b] text-[#111827]';
  if (pct <= 75) return 'bg-[#38bdf8] text-[#0c4a6e]';
  return 'bg-[#22c55e] text-[#052e16]';
}

function tierColorClass(tier: SeasonTier): string {
  if (tier === 'Peak') return 'bg-[#ef4444] text-white';
  if (tier === 'High') return 'bg-[#f59e0b] text-[#111827]';
  if (tier === 'Mid') return 'bg-[#38bdf8] text-[#0c4a6e]';
  return 'bg-[#22c55e] text-[#052e16]';
}

function ageDotColor(hours: number | null): string {
  if (hours === null || hours >= 72) return '#ef4444'; // 72h+ or missing: Red
  if (hours >= 36) return '#f59e0b';                   // 36-72h: Amber
  return '#22c55e';                                    // 0-35h59m: Green
}

function ageDotState(hours: number | null): string {
  if (hours === null) return 'No competitor data yet';
  if (hours >= 72) return `Oldest data refreshed ${hours}h ago (72h+ stale)`;
  if (hours >= 36) return `Oldest data refreshed ${hours}h ago (36–72h)`;
  return `Oldest data refreshed ${hours}h ago (0–35h59m fresh)`;
}

export function PricingView({
  sseTick,
  isActive = true,
  initialGroupId,
  initialFocusDate,
  initialFocusNonce,
}: {
  user: UserSessionInfo;
  lang: UiLang;
  sseTick: number;
  isActive?: boolean;
  initialGroupId?: string | null;
  initialFocusDate?: string | null;
  initialFocusNonce?: number;
  onOpenSettings?: () => void;
}) {
  const [groupId, setGroupId] = useState<string>(initialGroupId || 'overview');
  const [overviewData, setOverviewData] = useState<PricingOverviewV2 | null>(null);
  const [data, setData] = useState<PricingWorkspaceV2 | null>(null);
  const appliedFocusNonceRef = useRef<number | null>(null);
  const pendingJumpDateRef = useRef<string | null>(null);
  const loadSeqRef = useRef<number>(0);
  const [loading, setLoading] = useState<boolean>(true);
  const [pushing, setPushing] = useState<boolean>(false);
  const [requestingCompRefresh, setRequestingCompRefresh] = useState<boolean>(false);
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'err' } | null>(null);

  // Pending inline price edits: key = `${propertyId}|${isoDate}` -> integer JPY
  const [edits, setEdits] = useState<Record<string, number>>({});
  // Draft raw text while typing inside an edit cell
  const [draftInputs, setDraftInputs] = useState<Record<string, string>>({});

  // Excel-style Edit row state: selection range, drag-to-select, drag bottom-right fill handle, Cmd+C / Cmd+V
  const [selection, setSelection] = useState<{
    propertyId: number;
    anchorIdx: number;
    focusIdx: number;
  } | null>(null);
  const [dragMode, setDragMode] = useState<'none' | 'select' | 'fill'>('none');
  const [fillTargetIdx, setFillTargetIdx] = useState<number | null>(null);
  const [copiedValues, setCopiedValues] = useState<number[]>([]);
  const [showCompPopover, setShowCompPopover] = useState<boolean>(false);

  // Scroll sync state
  const calScrollRef = useRef<HTMLDivElement | null>(null);
  const hmScrollRef = useRef<HTMLDivElement | null>(null);
  const [calSlider, setCalSlider] = useState<number>(0);
  const [hmSlider, setHmSlider] = useState<number>(0);

  // Hover tooltip for reservation bars
  const [hoveredRes, setHoveredRes] = useState<{
    res: ReservationBarV2;
    x: number;
    y: number;
  } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const showToast = useCallback((text: string, tone: 'ok' | 'err' = 'ok') => {
    setToast({ text, tone });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2800);
    return () => clearTimeout(t);
  }, [toast]);

  const loadWorkspace = useCallback(async (targetGroup: string) => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const url =
        targetGroup === 'overview'
          ? '/api/pricing?mode=overview'
          : `/api/pricing?mode=v2&group=${encodeURIComponent(targetGroup)}`;
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) {
        let detail = `HTTP ${res.status}`;
        try {
          const errJson = (await res.json()) as { error?: string };
          if (errJson?.error) detail = `${errJson.error} (HTTP ${res.status})`;
        } catch {
          // keep HTTP status detail
        }
        throw new Error(detail);
      }
      if (seq !== loadSeqRef.current) return;
      if (targetGroup === 'overview') {
        const json = (await res.json()) as PricingOverviewV2;
        if (seq !== loadSeqRef.current) return;
        setOverviewData(json);
      } else {
        const json = (await res.json()) as PricingWorkspaceV2;
        if (seq !== loadSeqRef.current) return;
        setData(json);
        if (json.activeGroupId !== targetGroup) {
          setGroupId(json.activeGroupId);
        }
      }
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      const msg = err instanceof Error ? err.message : 'Failed to load pricing';
      setLoadError(msg);
      showToast(msg, 'err');
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadWorkspace(groupId);
  }, [groupId, sseTick, loadWorkspace]);

  // Sync group when deep-linked from Home Price Tip
  useEffect(() => {
    if (initialGroupId && initialGroupId !== groupId) {
      setGroupId(initialGroupId);
    }
  }, [initialGroupId, initialFocusNonce]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-scroll calendar when drilling down from Overview heatmap cell
  useEffect(() => {
    if (!data || groupId === 'overview') return;
    const targetDate = pendingJumpDateRef.current;
    if (!targetDate) return;
    pendingJumpDateRef.current = null;
    const idx = data.dates.indexOf(targetDate);
    if (idx < 0) return;
    const clamped = Math.max(0, Math.min(345, idx));
    requestAnimationFrame(() => {
      calScrollRef.current?.scrollTo({ left: clamped * DAY_W, behavior: 'smooth' });
      setCalSlider(clamped);
    });
  }, [data, groupId]);

  // Auto-scroll calendar & highlight target date once the linked group loads
  useEffect(() => {
    if (!data || !initialFocusDate) return;
    if (initialGroupId && data.activeGroupId !== initialGroupId) return;
    const nonce = initialFocusNonce ?? 0;
    if (appliedFocusNonceRef.current === nonce) return;
    const idx = data.dates.indexOf(initialFocusDate);
    if (idx < 0) return;
    appliedFocusNonceRef.current = nonce;
    const clamped = Math.max(0, Math.min(345, idx - 1));
    requestAnimationFrame(() => {
      calScrollRef.current?.scrollTo({ left: clamped * DAY_W, behavior: 'smooth' });
      setCalSlider(clamped);
    });
    if (data.units[0]) {
      setSelection({ propertyId: data.units[0].propertyId, anchorIdx: idx, focusIdx: idx });
    }
  }, [data, initialGroupId, initialFocusDate, initialFocusNonce]);

  // Silently poll every 5s ONLY when Pricing group view is visible AND Comp Refresh popover is open or refresh is queued/running
  const isCompActive =
    data?.compRefreshStatus.state === 'running' || data?.compRefreshStatus.state === 'queued';
  useEffect(() => {
    if (!isActive || groupId === 'overview' || (!showCompPopover && !isCompActive)) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await fetch(`/api/pricing?mode=v2&group=${encodeURIComponent(groupId)}`, {
          cache: 'no-store',
        });
        if (!res.ok || cancelled) return;
        const json = (await res.json()) as PricingWorkspaceV2;
        if (!cancelled) setData(json);
      } catch {
        // ignore transient poll errors
      }
    };
    const timer = setInterval(() => void poll(), 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [isActive, showCompPopover, isCompActive, groupId]);

  // Compute Next Month & Month After jump buttons from tomorrowIso
  const monthJumps = useMemo(() => {
    if (!data?.tomorrowIso) return null;
    const [y, m] = data.tomorrowIso.split('-').map(Number);
    const startMs = Date.parse(`${data.tomorrowIso}T00:00:00Z`);
    const nextM = new Date(Date.UTC(y, m, 1)); // month after current (m is 1-based, so UTC(y, m, 1) is next month!)
    const afterM = new Date(Date.UTC(y, m + 1, 1));
    const idx1 = Math.max(0, Math.min(345, Math.round((nextM.getTime() - startMs) / 86_400_000)));
    const idx2 = Math.max(0, Math.min(345, Math.round((afterM.getTime() - startMs) / 86_400_000)));
    return [
      { label: MONTHS[nextM.getUTCMonth()], idx: idx1 },
      { label: MONTHS[afterM.getUTCMonth()], idx: idx2 },
    ];
  }, [data?.tomorrowIso]);

  const jumpCalendarToDay = useCallback((dayIdx: number) => {
    const clamped = Math.max(0, Math.min(345, dayIdx));
    setCalSlider(clamped);
    calScrollRef.current?.scrollTo({ left: clamped * DAY_W, behavior: 'smooth' });
  }, []);

  const handleCalSlider = (val: number) => {
    setCalSlider(val);
    if (calScrollRef.current) {
      calScrollRef.current.scrollLeft = val * DAY_W;
    }
  };

  const handleCalScroll = () => {
    if (!calScrollRef.current) return;
    const idx = Math.min(345, Math.round(calScrollRef.current.scrollLeft / DAY_W));
    setCalSlider(idx);
  };

  const handleHmSlider = (val: number) => {
    setHmSlider(val);
    const el = hmScrollRef.current;
    if (!el) return;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    el.scrollLeft = (val / 100) * maxScroll;
  };

  const handleHmScroll = () => {
    const el = hmScrollRef.current;
    if (!el) return;
    const maxScroll = Math.max(1, el.scrollWidth - el.clientWidth);
    setHmSlider(Math.round((el.scrollLeft / maxScroll) * 100));
  };

  const commitCellEdit = (propertyId: number, isoDate: string, origVal: number | null, rawStr: string) => {
    const key = `${propertyId}|${isoDate}`;
    setDraftInputs((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    const cleaned = rawStr.replace(/[^0-9]/g, '');
    if (!cleaned) {
      setEdits((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      return;
    }
    const num = parseInt(cleaned, 10);
    if (!Number.isFinite(num) || num < 1000 || (origVal !== null && num === origVal)) {
      setEdits((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      return;
    }
    setEdits((prev) => ({ ...prev, [key]: num }));
  };

  const pendingCount = Object.keys(edits).length;

  const getEffectiveCellPrice = useCallback(
    (propertyId: number, idx: number): number | null => {
      if (!data) return null;
      const unit = data.units.find((u) => u.propertyId === propertyId);
      if (!unit) return null;
      const iso = data.dates[idx];
      if (!iso) return null;
      const key = `${propertyId}|${iso}`;
      if (edits[key] !== undefined) return edits[key];
      return unit.editPrices[idx] ?? null;
    },
    [data, edits]
  );

  const applyPriceRange = useCallback(
    (propertyId: number, startIdx: number, endIdx: number, values: number[]) => {
      if (!data || values.length === 0) return;
      const unit = data.units.find((u) => u.propertyId === propertyId);
      if (!unit) return;
      const lo = Math.max(0, Math.min(startIdx, endIdx));
      const hi = Math.min(data.dates.length - 1, Math.max(startIdx, endIdx));

      setEdits((prev) => {
        const next = { ...prev };
        for (let i = lo; i <= hi; i++) {
          const val = values.length === 1 ? values[0] : values[(i - lo) % values.length];
          if (!Number.isFinite(val) || val < 1000) continue;
          const iso = data.dates[i];
          const key = `${propertyId}|${iso}`;
          const orig = unit.editPrices[i] ?? null;
          if (orig !== null && val === orig) {
            delete next[key];
          } else {
            next[key] = Math.round(val);
          }
        }
        return next;
      });
      setDraftInputs({});
    },
    [data]
  );

  // Finalize mouse drag (select or Excel bottom-right fill handle)
  useEffect(() => {
    if (dragMode === 'none') return;
    const handleMouseUp = () => {
      if (dragMode === 'fill' && selection && fillTargetIdx !== null) {
        const srcIdx = Math.max(selection.anchorIdx, selection.focusIdx);
        const srcVal = getEffectiveCellPrice(selection.propertyId, srcIdx);
        if (srcVal !== null && srcVal >= 1000) {
          const lo = Math.min(selection.anchorIdx, selection.focusIdx, fillTargetIdx);
          const hi = Math.max(selection.anchorIdx, selection.focusIdx, fillTargetIdx);
          applyPriceRange(selection.propertyId, lo, hi, [srcVal]);
          setSelection({ propertyId: selection.propertyId, anchorIdx: lo, focusIdx: hi });
          showToast(`Filled ${fmtNum(srcVal)} across ${hi - lo + 1} day(s)`);
        }
      }
      setDragMode('none');
      setFillTargetIdx(null);
    };
    window.addEventListener('mouseup', handleMouseUp);
    return () => window.removeEventListener('mouseup', handleMouseUp);
  }, [dragMode, selection, fillTargetIdx, getEffectiveCellPrice, applyPriceRange, showToast]);

  // Global Cmd+C / Cmd+V / Escape for Excel-style Edit row copy & multi-cell paste (active tab only)
  useEffect(() => {
    if (!isActive) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!selection || !data) return;
      if (e.key === 'Escape') {
        setSelection(null);
        return;
      }
      const isMod = e.metaKey || e.ctrlKey;
      if (!isMod) return;

      const activeEl = document.activeElement;
      if (
        activeEl instanceof HTMLTextAreaElement ||
        activeEl instanceof HTMLSelectElement ||
        (activeEl instanceof HTMLElement && activeEl.isContentEditable)
      ) {
        return;
      }
      const isTextEditing =
        activeEl instanceof HTMLInputElement &&
        (!activeEl.dataset.pricingEditCell ||
          (activeEl.selectionStart !== null &&
            activeEl.selectionEnd !== null &&
            activeEl.selectionStart !== activeEl.selectionEnd));
      if (isTextEditing) return;

      const lo = Math.min(selection.anchorIdx, selection.focusIdx);
      const hi = Math.max(selection.anchorIdx, selection.focusIdx);

      if (e.key.toLowerCase() === 'c') {
        const vals: number[] = [];
        for (let i = lo; i <= hi; i++) {
          const v = getEffectiveCellPrice(selection.propertyId, i);
          if (v !== null) vals.push(v);
        }
        if (vals.length === 0) return;
        e.preventDefault();
        setCopiedValues(vals);
        const clipText = vals.map((v) => String(v)).join('\t');
        void navigator.clipboard?.writeText(clipText).catch(() => {});
        showToast(vals.length === 1 ? `Copied ${fmtNum(vals[0])}` : `Copied ${vals.length} cells`);
      } else if (e.key.toLowerCase() === 'v') {
        e.preventDefault();
        const pasteValues = (rawVals: number[]) => {
          const valid = rawVals.filter((n) => Number.isFinite(n) && n >= 1000);
          if (valid.length === 0) return;
          const targetEnd = valid.length > 1 && lo === hi ? Math.min(data.dates.length - 1, lo + valid.length - 1) : hi;
          applyPriceRange(selection.propertyId, lo, targetEnd, valid);
          setSelection({ propertyId: selection.propertyId, anchorIdx: lo, focusIdx: targetEnd });
          showToast(
            valid.length === 1
              ? `Pasted ${fmtNum(valid[0])} across ${targetEnd - lo + 1} cell(s)`
              : `Pasted ${targetEnd - lo + 1} cell(s)`
          );
        };

        if (navigator.clipboard?.readText) {
          navigator.clipboard
            .readText()
            .then((text) => {
              const parsed = text
                .trim()
                .split(/[\t\n]+/)
                .map((tok) => parseInt(tok.replace(/[^0-9]/g, ''), 10))
                .filter((n) => Number.isFinite(n) && n >= 1000);
              pasteValues(parsed.length > 0 ? parsed : copiedValues);
            })
            .catch(() => pasteValues(copiedValues));
        } else {
          pasteValues(copiedValues);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isActive, selection, data, copiedValues, getEffectiveCellPrice, applyPriceRange, showToast]);

  const handlePushB24 = async () => {
    if (pendingCount === 0 || pushing) return;
    setPushing(true);
    try {
      const payloadEdits = Object.entries(edits).map(([k, priceJpy]) => {
        const [propStr, date] = k.split('|');
        return { propertyId: Number(propStr), date, priceJpy };
      });
      const res = await fetch('/api/pricing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'push_v2', edits: payloadEdits }),
      });
      const json = (await res.json()) as {
        updated?: number;
        b24RowsSynced?: number;
        mode?: string;
        error?: string;
      };
      if (!res.ok) throw new Error(json.error || 'Push failed');
      setEdits({});
      setDraftInputs({});
      showToast(
        json.mode === 'live'
          ? `Pushed ${json.updated} rate(s) · verified ${json.b24RowsSynced ?? 0} Beds24 cell(s)`
          : `Saved ${json.updated} rate(s) in Safe Preview (enable Live Price Write in Settings to upload to Beds24)`,
        'ok'
      );
      await loadWorkspace(groupId);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Push failed', 'err');
    } finally {
      setPushing(false);
    }
  };

  if (groupId === 'overview') {
    if (loading && !overviewData) {
      return (
        <div className="h-full flex items-center justify-center text-xs text-[var(--text-secondary)]">
          Loading Overview Heatmap…
        </div>
      );
    }

    if (!overviewData) {
      return (
        <div className="h-full flex flex-col items-center justify-center gap-3 px-4 text-center">
          <div className="text-xs font-semibold text-[var(--danger)]">Unable to load pricing overview.</div>
          {loadError && (
            <div className="max-w-md text-[11px] text-[var(--text-secondary)] break-words">{loadError}</div>
          )}
          <button
            type="button"
            onClick={() => void loadWorkspace('overview')}
            className="apple-btn !min-h-[30px] h-8 px-3 text-[12px]"
          >
            Retry
          </button>
        </div>
      );
    }

    const OV_LABEL_W = 124;
    const OV_COL_MIN_W = 54;

    return (
      <div className="h-full flex flex-col min-h-0 overflow-y-auto px-3 sm:px-4 py-2.5 gap-2.5">
        {toast && (
          <div
            className={`fixed bottom-4 right-4 z-50 px-3.5 py-2 rounded-xl text-xs font-semibold shadow-lg border ${
              toast.tone === 'err'
                ? 'bg-[#ef4444] text-white border-[#ef4444]'
                : 'bg-[var(--surface)] text-[var(--text)] border-[var(--border)]'
            }`}
          >
            {toast.text}
          </div>
        )}

        {/* OVERVIEW 1-ROW HEADER */}
        <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <select
              aria-label="Property group"
              value="overview"
              onChange={(e) => {
                setEdits({});
                setDraftInputs({});
                setSelection(null);
                setGroupId(e.target.value);
              }}
              className="apple-input !min-h-[30px] !w-[136px] shrink-0 h-8 !text-[12px] leading-none py-0 px-2.5 pr-7 font-semibold cursor-pointer"
            >
              <option value="overview">Overview</option>
              {overviewData.groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => void loadWorkspace('overview')}
              title="Refresh overview heatmap"
              className="h-8 w-8 rounded-xl bg-[var(--surface-2)] border border-[var(--border)] hover:border-[var(--accent)] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text)] cursor-pointer transition"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>

          <div className="flex items-center gap-1.5 text-[10.5px] font-semibold">
            <span className="px-2 py-0.5 rounded-md bg-[#ef4444] text-white">0–25%</span>
            <span className="px-2 py-0.5 rounded-md bg-[#f59e0b] text-[#111827]">26–50%</span>
            <span className="px-2 py-0.5 rounded-md bg-[#38bdf8] text-[#0c4a6e]">51–75%</span>
            <span className="px-2 py-0.5 rounded-md bg-[#22c55e] text-[#052e16]">76–100%</span>
          </div>
        </div>

        {/* 3 REGIONAL HEATMAP TABLES (Furano -> Otaru -> Sapporo) */}
        <div className="flex flex-col gap-2.5 min-h-0">
          {overviewData.regions.map((reg) => {
            const tableMinW = OV_LABEL_W + reg.periods.length * OV_COL_MIN_W;
            return (
              <div
                key={reg.region}
                className="bg-[var(--surface)] border border-[var(--border)] rounded-xl overflow-hidden shrink-0"
              >
                <div className="overflow-x-auto">
                  <div style={{ minWidth: tableMinW }} className="w-full">
                    {/* ROW 1: Region Label + Seasonal Period Name (tier color-coded) */}
                    <div className="flex border-b border-[var(--border)] h-[23px] items-center">
                      <div
                        style={{ width: OV_LABEL_W }}
                        className="sticky left-0 z-20 h-full bg-[var(--surface-2)] border-r border-[var(--border)] flex items-center justify-between px-2.5 text-[11px] font-bold uppercase tracking-wider text-[var(--text)] shrink-0"
                      >
                        <span>{reg.label}</span>
                        <span className="text-[10px] font-semibold text-[var(--text-secondary)] tabular-nums">
                          {reg.units.length}
                        </span>
                      </div>
                      <div className="flex flex-1 h-full">
                        {reg.periods.map((p) => (
                          <div
                            key={`${reg.region}-name-${p.num}-${p.startDate}`}
                            style={{ minWidth: OV_COL_MIN_W }}
                            title={`P${p.num} ${p.name} (${p.mmddStart}–${p.mmddEnd} · ${p.remainingNights}n left · ${p.rawCategory})`}
                            className={`flex-1 h-full flex items-center justify-center px-1 border-r border-black/15 text-[10.5px] font-bold truncate ${tierColorClass(p.tier)}`}
                          >
                            <span className="truncate">{p.name}</span>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* ROW 2: Period Dates (MM/DD–MM/DD) */}
                    <div className="flex border-b border-[var(--border)] h-[20px] items-center bg-[var(--surface-2)]/50">
                      <div
                        style={{ width: OV_LABEL_W }}
                        className="sticky left-0 z-20 h-full bg-[var(--surface-2)]/90 border-r border-[var(--border)] flex items-center px-2.5 text-[10px] font-semibold text-[var(--text-secondary)] shrink-0"
                      >
                        Dates
                      </div>
                      <div className="flex flex-1 h-full">
                        {reg.periods.map((p) => (
                          <div
                            key={`${reg.region}-dt-${p.num}-${p.startDate}`}
                            style={{ minWidth: OV_COL_MIN_W }}
                            title={`P${p.num} ${p.name}: ${p.startDate} → ${p.endDate} (${p.remainingNights}n)`}
                            className="flex-1 h-full flex items-center justify-center px-0.5 border-r border-[var(--border)] text-[9.5px] text-[var(--text-secondary)] tabular-nums truncate"
                          >
                            {p.mmddStart}–{p.mmddEnd}
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* UNIT OCCUPANCY HEATMAP ROWS */}
                    {reg.units.map((u) => (
                      <div
                        key={u.propertyId}
                        className="flex border-b last:border-b-0 border-[var(--border)]/80 h-[25px] items-center hover:bg-[var(--surface-hover)]/35"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setEdits({});
                            setDraftInputs({});
                            setSelection(null);
                            setGroupId(u.groupId);
                          }}
                          style={{ width: OV_LABEL_W }}
                          title={`${u.name} · Click to open pricing calendar`}
                          className="sticky left-0 z-10 h-full bg-[var(--surface)] border-r border-[var(--border)] flex items-center px-2.5 text-left text-[11.5px] font-semibold text-[var(--text)] hover:text-[var(--accent)] cursor-pointer shrink-0 truncate"
                        >
                          <span className="truncate">{u.name}</span>
                        </button>
                        <div className="flex flex-1 h-full">
                          {u.periodMetrics.map((m, idx) => {
                            const p = reg.periods[idx];
                            const newN = m.pickup72hNewNights || 0;
                            const cancelN = m.pickup72hCancelNights || 0;
                            const pickupNote =
                              newN > 0 || cancelN > 0
                                ? ` · 72h: +${newN}n / -${cancelN}n`
                                : '';
                            return (
                              <button
                                key={`${u.propertyId}-p${m.periodNum}-${idx}`}
                                type="button"
                                onClick={() => {
                                  if (p?.startDate) pendingJumpDateRef.current = p.startDate;
                                  setEdits({});
                                  setDraftInputs({});
                                  setSelection(null);
                                  setGroupId(u.groupId);
                                }}
                                style={{ minWidth: OV_COL_MIN_W }}
                                title={`${u.name} · P${m.periodNum} ${p?.name || ''} (${p?.mmddStart}–${p?.mmddEnd}): ${m.occPct}% (${m.bookedNights}/${p?.remainingNights || 0}n)${pickupNote} · Click to edit`}
                                className={`flex-1 h-full flex items-center justify-center border-r border-black/10 text-[11px] font-bold tabular-nums cursor-pointer hover:brightness-95 transition ${occColorClass(m.occPct)}`}
                              >
                                {m.occPct}%
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (loading && !data) {
    return (
      <div className="h-full flex items-center justify-center text-xs text-[var(--text-secondary)]">
        Loading Price Calendar & Heatmap…
      </div>
    );
  }

  if (!data) {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-3 px-4 text-center">
        <div className="text-xs font-semibold text-[var(--danger)]">Unable to load pricing workspace.</div>
        {loadError && (
          <div className="max-w-md text-[11px] text-[var(--text-secondary)] break-words">{loadError}</div>
        )}
        <button
          type="button"
          onClick={() => void loadWorkspace(groupId)}
          className="apple-btn !min-h-[30px] h-8 px-3 text-[12px]"
        >
          Retry
        </button>
      </div>
    );
  }

  const calTotalW = LABEL_W + data.dates.length * DAY_W;
  const hmTotalW = LABEL_W + data.periods.length * HM_COL_W;
  const overallCompH = data.groupOldestCompHours;

  return (
    <div className="h-full flex flex-col min-h-0 overflow-y-auto px-3 sm:px-4 py-3 gap-3">
      {/* TOAST */}
      {toast && (
        <div
          className={`fixed bottom-4 right-4 z-50 px-3.5 py-2 rounded-xl text-xs font-semibold shadow-lg border ${
            toast.tone === 'err'
              ? 'bg-[#ef4444] text-white border-[#ef4444]'
              : 'bg-[var(--surface)] text-[var(--text)] border-[var(--border)]'
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* SECTION 1: 1-ROW HEADER (NO 'PRICE' TITLE, NO 'PROPERTY' LABEL) */}
      <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl px-3 py-2 flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 shrink-0">
        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 min-w-0">
          <select
            aria-label="Property group"
            value={data.activeGroupId}
            onChange={(e) => {
              setEdits({});
              setDraftInputs({});
              setSelection(null);
              setGroupId(e.target.value);
            }}
            className="apple-input !min-h-[30px] !w-[136px] shrink-0 h-8 !text-[12px] leading-none py-0 px-2.5 pr-7 font-semibold cursor-pointer"
          >
            <option value="overview">Overview</option>
            {data.groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.label}
              </option>
            ))}
          </select>

          <div className="relative shrink-0">
            <button
              type="button"
              onClick={() => setShowCompPopover((v) => !v)}
              title={`${ageDotState(overallCompH)} (oldest across all properties) · Click for live refresh progress`}
              className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-xl bg-[var(--surface-2)] border border-[var(--border)] hover:border-[var(--accent)] text-xs font-semibold tabular-nums cursor-pointer transition"
            >
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  data.compRefreshStatus.state === 'running' || data.compRefreshStatus.state === 'queued'
                    ? 'animate-pulse'
                    : ''
                }`}
                style={{
                  backgroundColor:
                    data.compRefreshStatus.state === 'running' || data.compRefreshStatus.state === 'queued'
                      ? '#38bdf8'
                      : ageDotColor(overallCompH),
                }}
              />
              <span>
                {data.compRefreshStatus.state === 'running'
                  ? `Comps ${data.compRefreshStatus.completedCount}/${data.compRefreshStatus.totalCount}`
                  : data.compRefreshStatus.state === 'queued'
                    ? 'Comps Queued'
                    : `Comps ${overallCompH !== null ? `${overallCompH}h` : '—'}`}
              </span>
            </button>

            <button
              type="button"
              disabled={requestingCompRefresh || data.compRefreshStatus.state === 'running'}
              onClick={async () => {
                setRequestingCompRefresh(true);
                try {
                  const res = await fetch('/api/pricing', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ action: 'request_comp_refresh' }),
                  });
                  if (!res.ok) throw new Error('Could not queue comp refresh');
                  const json = (await res.json()) as { status?: CompRefreshStatusV2 };
                  if (json.status) {
                    setData((prev) => (prev ? { ...prev, compRefreshStatus: json.status! } : prev));
                  }
                  showToast('Comp price & occupancy refresh queued (Mac Mini)');
                } catch (e) {
                  showToast(e instanceof Error ? e.message : 'Refresh failed', 'err');
                } finally {
                  setRequestingCompRefresh(false);
                }
              }}
              title="Trigger manual competitor price & occupancy refresh"
              className="ml-1.5 inline-flex items-center gap-1 h-8 px-2.5 rounded-xl bg-[var(--surface-2)] border border-[var(--border)] hover:border-[var(--accent)] text-xs font-semibold cursor-pointer transition disabled:opacity-50"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${
                  requestingCompRefresh || data.compRefreshStatus.state === 'running' ? 'animate-spin' : ''
                }`}
              />
              <span>Comp Refresh</span>
            </button>

            {showCompPopover && (
              <div className="absolute left-0 top-10 z-50 w-72 rounded-2xl bg-[var(--surface)] border border-[var(--border)] shadow-xl p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold">Comp Refresh</span>
                  <span
                    className={`text-[10.5px] font-bold px-2 py-0.5 rounded-full ${
                      data.compRefreshStatus.state === 'running'
                        ? 'bg-[#38bdf8]/20 text-[#38bdf8]'
                        : data.compRefreshStatus.state === 'paused_captcha'
                          ? 'bg-[#f59e0b]/20 text-[#f59e0b]'
                          : data.compRefreshStatus.state === 'done'
                            ? 'bg-[#22c55e]/20 text-[#22c55e]'
                            : 'bg-[var(--surface-2)] text-[var(--text-secondary)]'
                    }`}
                  >
                    {data.compRefreshStatus.state === 'running'
                      ? 'Running'
                      : data.compRefreshStatus.state === 'paused_captcha'
                        ? 'Paused (CAPTCHA)'
                        : data.compRefreshStatus.state === 'done'
                          ? 'Completed'
                          : 'Idle'}
                  </span>
                </div>

                {data.compRefreshStatus.totalCount > 0 && (
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px] text-[var(--text-secondary)] tabular-nums">
                      <span>Progress</span>
                      <span>
                        {data.compRefreshStatus.completedCount} / {data.compRefreshStatus.totalCount}
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-[var(--surface-2)] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[var(--accent)] transition-all"
                        style={{
                          width: `${Math.min(
                            100,
                            Math.round(
                              (data.compRefreshStatus.completedCount /
                                Math.max(1, data.compRefreshStatus.totalCount)) *
                                100
                            )
                          )}%`,
                        }}
                      />
                    </div>
                  </div>
                )}

                <div className="space-y-1.5 text-[11px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-secondary)] shrink-0">In progress</span>
                    <span
                      title={data.compRefreshStatus.currentComp || 'None'}
                      className={`font-semibold truncate text-right ${
                        data.compRefreshStatus.currentComp ? 'text-[#38bdf8]' : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      {data.compRefreshStatus.currentComp || 'None'}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-secondary)] shrink-0">Just finished</span>
                    <span
                      title={
                        data.compRefreshStatus.lastFinishedComp
                          ? `${data.compRefreshStatus.lastFinishedComp}${
                              data.compRefreshStatus.lastFinishedNote
                                ? ` · ${data.compRefreshStatus.lastFinishedNote}`
                                : ''
                            }`
                          : 'None yet'
                      }
                      className="text-[var(--text)] font-semibold truncate text-right"
                    >
                      {data.compRefreshStatus.lastFinishedComp || 'None yet'}
                    </span>
                  </div>

                  {data.compRefreshStatus.nextComp && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[var(--text-secondary)] shrink-0">Next</span>
                      <span
                        title={data.compRefreshStatus.nextComp}
                        className="text-[var(--text-secondary)] font-medium truncate text-right"
                      >
                        {data.compRefreshStatus.nextComp}
                      </span>
                    </div>
                  )}

                  {data.compRefreshStatus.updatedAt && (
                    <div className="flex items-center justify-between gap-2 text-[var(--text-secondary)] tabular-nums">
                      <span>Updated</span>
                      <span>{new Date(data.compRefreshStatus.updatedAt).toLocaleTimeString()}</span>
                    </div>
                  )}
                </div>

                {data.compRefreshStatus.pausedItems.length > 0 && (
                  <div className="text-[11px] text-[#f59e0b] space-y-0.5">
                    <div className="font-semibold">Paused on CAPTCHA:</div>
                    {data.compRefreshStatus.pausedItems.slice(0, 4).map((item) => (
                      <div key={item} className="truncate">• {item}</div>
                    ))}
                  </div>
                )}

                <div className="flex items-center justify-between pt-1 border-t border-[var(--border)]">
                  <span className="text-[10.5px] text-[var(--text-secondary)]">
                    Runner: {data.compRefreshStatus.source === 'cloud_vm' ? 'Cloud VM' : 'Mac Mini'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowCompPopover(false)}
                    className="text-[11px] font-semibold text-[var(--accent)] hover:underline cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={handlePushB24}
            disabled={pendingCount === 0 || pushing}
            className={`apple-btn apple-btn-primary !min-h-[30px] h-8 !text-[12px] px-3.5 font-semibold shrink-0 ${
              pendingCount === 0 || pushing ? 'opacity-45 cursor-not-allowed' : ''
            }`}
          >
            {pushing ? 'Pushing…' : 'Push B24'}
          </button>

          <span
            title={
              data.pricingWriteOn
                ? 'Live Beds24 rate upload is enabled'
                : 'Safe Preview: edits save locally without pushing to Beds24 (enable in Settings)'
            }
            className={`inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full text-[11px] font-semibold shrink-0 ${
              data.pricingWriteOn
                ? 'bg-[#22c55e]/15 text-[#22c55e]'
                : 'bg-amber-500/15 text-amber-500'
            }`}
          >
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{ backgroundColor: data.pricingWriteOn ? '#22c55e' : '#f59e0b' }}
            />
            {data.pricingWriteOn ? 'Live' : 'Safe Preview'}
          </span>

          {pendingCount > 0 && (
            <>
              <span className="text-xs font-semibold tabular-nums px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] shrink-0">
                {pendingCount} edit{pendingCount > 1 ? 's' : ''}
              </span>
              <button
                type="button"
                onClick={() => {
                  setEdits({});
                  setDraftInputs({});
                }}
                className="apple-btn !min-h-[30px] h-8 !text-[12px] px-2.5 shrink-0"
              >
                Reset
              </button>
            </>
          )}
        </div>
      </div>

      {/* SECTION 2: AIRBNB-STYLE CALENDAR */}
      <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl overflow-hidden shrink-0">
        {/* Scroll row: Calendar -> 1cm pill slider -> Next Month (Jan) -> Month After (Feb) */}
        <div className="px-3 py-2 border-b border-[var(--border)] flex items-center gap-2.5">
          <span className="text-xs font-bold shrink-0">Calendar</span>
          <input
            type="range"
            min={0}
            max={345}
            value={calSlider}
            onChange={(e) => handleCalSlider(Number(e.target.value))}
            aria-label="Calendar day slider"
            className="price-pill-slider flex-1 min-w-[100px]"
          />
          {monthJumps?.map((mj) => (
            <button
              key={mj.label}
              type="button"
              onClick={() => jumpCalendarToDay(mj.idx)}
              className="apple-btn !min-h-[26px] h-7 !text-[11.5px] px-2.5 font-semibold shrink-0"
            >
              {mj.label}
            </button>
          ))}
        </div>

        {/* Scrollable 365-day Matrix */}
        <div
          ref={calScrollRef}
          onScroll={handleCalScroll}
          className="overflow-x-auto relative"
        >
          <div style={{ width: calTotalW }} className="relative">
            {/* 1. PERIOD ROW (Sticky left-pinned # + Name + Occ% so it NEVER rolls off while scrolling) */}
            <div className="flex border-b border-[var(--border)] h-7 items-center">
              <div
                style={{ width: LABEL_W }}
                className="sticky left-0 z-20 h-full bg-[var(--surface)] border-r border-[var(--border)] flex items-center px-3 text-xs font-semibold text-[var(--text-secondary)] shrink-0"
              >
                Period
              </div>
              <div className="relative flex h-full" style={{ width: data.dates.length * DAY_W }}>
                {data.periods.map((p) => {
                  const w = p.remainingNights * DAY_W;
                  return (
                    <div
                      key={`${p.num}-${p.startDate}`}
                      style={{ width: w }}
                      title={`${p.num} ${p.name} (${p.mmddStart}–${p.mmddEnd} · ${p.remainingNights}n left · ${p.rawCategory}) · Occ ${p.groupOccPct}%`}
                      className={`h-full flex items-center px-1.5 border-r border-black/15 text-[11.5px] font-bold overflow-clip shrink-0 ${tierColorClass(p.tier)}`}
                    >
                      <div
                        style={{ left: LABEL_W + 8 }}
                        className="sticky inline-flex items-center gap-1 max-w-full whitespace-nowrap overflow-hidden text-ellipsis"
                      >
                        <span className="truncate">
                          {p.num} {p.name}
                        </span>
                        <span className="px-1.5 rounded text-[10.5px] tabular-nums shrink-0 bg-black/25 text-white">
                          {p.groupOccPct}%
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* 2. DATE ROW */}
            <div className="flex border-b border-[var(--border)] h-9 items-center">
              <div
                style={{ width: LABEL_W }}
                className="sticky left-0 z-20 h-full bg-[var(--surface)] border-r border-[var(--border)] flex items-center px-3 text-xs font-semibold text-[var(--text-secondary)] shrink-0"
              >
                Date
              </div>
              <div className="flex h-full">
                {data.dates.map((iso) => {
                  const wknd = isWeekend(iso);
                  return (
                    <div
                      key={iso}
                      style={{ width: DAY_W }}
                      className={`h-full flex flex-col items-center justify-center border-r border-[var(--border)] shrink-0 ${
                        wknd ? 'bg-[var(--surface-2)]' : ''
                      }`}
                    >
                      <span className="text-[10px] text-[var(--text-secondary)] leading-tight">
                        {fmtDow(iso)}
                      </span>
                      <span className="text-[11.5px] font-semibold tabular-nums leading-tight">
                        {fmtMD(iso)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* 3. PER PROPERTY: RESERVATION ROW + BEDS24 ROW + EDIT ROW */}
            {data.units.map((u) => (
              <div key={u.propertyId}>
                {/* 3a. Reservation Row: Property xxg C:34,320 */}
                <div className="flex border-b border-[var(--border)] h-8 items-center">
                  <div
                    style={{ width: LABEL_W }}
                    title={`${u.name} · Base ${u.baseGuests}g · Airbnb Cleaning = ${fmtNum(u.cleanCost)} ÷ 0.845 = ${fmtNum(u.abbCleanFee)}`}
                    className="sticky left-0 z-20 h-full bg-[var(--surface)] border-r border-[var(--border)] flex items-center justify-between gap-1 px-3 shrink-0"
                  >
                    <span className="text-xs font-bold truncate">{u.name}</span>
                    <span className="text-[10.5px] text-[var(--text-secondary)] tabular-nums whitespace-nowrap shrink-0">
                      {u.baseGuests}g C:{fmtNum(u.abbCleanFee)}
                    </span>
                  </div>
                  <div className="relative flex h-full" style={{ width: data.dates.length * DAY_W }}>
                    {data.dates.map((iso) => (
                      <div
                        key={iso}
                        style={{ width: DAY_W }}
                        className={`h-full border-r border-[var(--border)] shrink-0 ${
                          isWeekend(iso) ? 'bg-[var(--surface-2)]/50' : ''
                        }`}
                      />
                    ))}

                    {/* Half-day start (50% of check-in cell) & half-day end (50% of check-out cell) */}
                    {u.reservations.map((res) => {
                      const left = res.startsBeforeWindow
                        ? 0
                        : (res.startIdx + 0.5) * DAY_W;
                      const right = res.endsAfterWindow
                        ? data.dates.length * DAY_W
                        : (res.visibleEndIdx + 0.5) * DAY_W;
                      const width = Math.max(DAY_W * 0.75, right - left - 2);
                      const barBg =
                        res.ota === 'BKG'
                          ? 'bg-[#006ce4] text-white'
                          : res.ota === 'ABB'
                            ? 'bg-[#ef4444] text-white'
                            : 'bg-[#10b981] text-white';
                      const rateStr = res.nightlyRate !== null ? `${fmtNum(res.nightlyRate)}/d` : '—';
                      const label = `${res.guests}g · ${rateStr} · ${res.booker}`;

                      return (
                        <div
                          key={res.id}
                          style={{ left, width }}
                          onMouseEnter={(e) => setHoveredRes({ res, x: e.clientX, y: e.clientY })}
                          onMouseMove={(e) => setHoveredRes({ res, x: e.clientX, y: e.clientY })}
                          onMouseLeave={() => setHoveredRes(null)}
                          className={`absolute top-1 h-6 rounded-full px-2 flex items-center text-[11px] font-semibold whitespace-nowrap overflow-hidden text-ellipsis cursor-pointer z-10 hover:z-15 hover:shadow-md transition-shadow ${barBg}`}
                        >
                          {label}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* 3b. Beds24 Price Row */}
                <div className="flex border-b border-[var(--border)] h-7 items-center">
                  <div
                    style={{ width: LABEL_W }}
                    className="sticky left-0 z-20 h-full bg-[var(--surface)] border-r border-[var(--border)] flex items-center px-3 pl-5 text-xs text-[var(--text-secondary)] shrink-0"
                  >
                    Beds24
                  </div>
                  <div className="flex h-full">
                    {u.b24Prices.map((price, idx) => (
                      <div
                        key={data.dates[idx]}
                        style={{ width: DAY_W }}
                        className="h-full flex items-center justify-center border-r border-[var(--border)] text-[11.5px] tabular-nums text-[var(--text-secondary)] shrink-0"
                      >
                        {fmtNum(price)}
                      </div>
                    ))}
                  </div>
                </div>

                {/* 3c. Edit Row (ALL dates editable — Excel drag-fill handle + multi-cell Cmd+C / Cmd+V) */}
                <div className="flex border-b border-[var(--border)] h-8 items-center select-none">
                  <div
                    style={{ width: LABEL_W }}
                    className="sticky left-0 z-20 h-full bg-[var(--surface)] border-r border-[var(--border)] flex items-center justify-between px-3 pl-5 text-xs font-semibold shrink-0"
                    title="Click-drag or Shift+Click to highlight · Cmd+C / Cmd+V to copy/paste · Drag bottom-right corner handle to fill across"
                  >
                    <span>Edit</span>
                    <span className="text-[11px] text-[var(--text-secondary)] tabular-nums">
                      Floor {fmtNum(u.floor40)}
                    </span>
                  </div>
                  <div className="flex h-full">
                    {u.editPrices.map((baseVal, idx) => {
                      const iso = data.dates[idx];
                      const key = `${u.propertyId}|${iso}`;
                      const editedVal = edits[key];
                      const effectiveVal = editedVal !== undefined ? editedVal : baseVal;
                      const belowFloor =
                        effectiveVal !== null && u.floor40 > 0 && effectiveVal < u.floor40;
                      const displayStr =
                        draftInputs[key] !== undefined
                          ? draftInputs[key]
                          : effectiveVal !== null
                            ? fmtNum(effectiveVal)
                            : '';

                      const isSameProp = selection?.propertyId === u.propertyId;
                      const selLo = isSameProp ? Math.min(selection.anchorIdx, selection.focusIdx) : -1;
                      const selHi = isSameProp ? Math.max(selection.anchorIdx, selection.focusIdx) : -1;
                      const isSelected = isSameProp && idx >= selLo && idx <= selHi;
                      const isFillHandleCell = isSameProp && idx === selHi && dragMode !== 'fill';

                      const fillLo =
                        dragMode === 'fill' && isSameProp && fillTargetIdx !== null
                          ? Math.min(selLo, fillTargetIdx)
                          : -1;
                      const fillHi =
                        dragMode === 'fill' && isSameProp && fillTargetIdx !== null
                          ? Math.max(selHi, fillTargetIdx)
                          : -1;
                      const isFillPreview =
                        dragMode === 'fill' && isSameProp && fillTargetIdx !== null && idx >= fillLo && idx <= fillHi;

                      return (
                        <div
                          key={iso}
                          style={{ width: DAY_W }}
                          onMouseDown={(e) => {
                            if (e.shiftKey && selection?.propertyId === u.propertyId) {
                              e.preventDefault();
                              setSelection({ ...selection, focusIdx: idx });
                            } else {
                              setSelection({ propertyId: u.propertyId, anchorIdx: idx, focusIdx: idx });
                              setDragMode('select');
                            }
                          }}
                          onMouseEnter={() => {
                            if (dragMode === 'select' && selection?.propertyId === u.propertyId) {
                              setSelection((prev) => (prev ? { ...prev, focusIdx: idx } : prev));
                            } else if (dragMode === 'fill' && selection?.propertyId === u.propertyId) {
                              setFillTargetIdx(idx);
                            }
                          }}
                          className={`relative h-full flex items-center justify-center border-r border-[var(--border)] px-0.5 shrink-0 ${
                            isFillPreview
                              ? 'bg-[var(--accent)]/15 outline-1 outline-dashed outline-[var(--accent)]'
                              : isSelected
                                ? 'bg-[var(--accent)]/12'
                                : ''
                          }`}
                        >
                          <input
                            type="text"
                            inputMode="numeric"
                            data-pricing-edit-cell="1"
                            aria-label={`${u.name} ${iso} price`}
                            value={displayStr}
                            placeholder="—"
                            onFocus={() => {
                              if (!selection || selection.propertyId !== u.propertyId || idx < selLo || idx > selHi) {
                                setSelection({ propertyId: u.propertyId, anchorIdx: idx, focusIdx: idx });
                              }
                            }}
                            onChange={(e) =>
                              setDraftInputs((prev) => ({ ...prev, [key]: e.target.value }))
                            }
                            onBlur={(e) => commitCellEdit(u.propertyId, iso, baseVal, e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.currentTarget.blur();
                              }
                            }}
                            className={`w-full !min-h-[24px] h-6 text-center !text-[11.5px] tabular-nums rounded-md border px-0.5 bg-transparent outline-none transition ${
                              belowFloor
                                ? 'border-[#ef4444] text-[#ef4444] font-bold bg-[#ef4444]/10'
                                : isSelected
                                  ? 'border-[var(--accent)] font-semibold text-[var(--text)]'
                                  : editedVal !== undefined
                                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-bold text-[var(--text)]'
                                    : 'border-transparent hover:border-[var(--border)] focus:border-[var(--accent)] text-[var(--text)]'
                            }`}
                          />

                          {/* Excel bottom-right drag-to-fill handle */}
                          {isFillHandleCell && (
                            <div
                              title="Drag horizontally to copy price across cells"
                              onMouseDown={(e) => {
                                e.stopPropagation();
                                e.preventDefault();
                                setDragMode('fill');
                                setFillTargetIdx(idx);
                              }}
                              className="absolute right-[1px] bottom-[2px] w-2 h-2 rounded-[2px] bg-[var(--accent)] border border-white cursor-crosshair z-20 shadow-xs"
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            ))}

            {/* 4. COMPETITOR PRICE ROWS (~3-5) */}
            {data.competitors.map((c) => {
              const metaTitle = `${c.name}${c.cleaningFee ? ` · C:${fmtNum(c.cleaningFee)}` : ''} · ${ageDotState(c.oldestAgeHours)}`;
              return (
                <div
                  key={c.slot}
                  className="flex border-b border-[var(--border)] last:border-b-0 h-7 items-center"
                >
                  <div
                    style={{ width: LABEL_W }}
                    className="sticky left-0 z-20 h-full bg-[var(--surface)] border-r border-[var(--border)] flex items-center justify-between gap-1.5 px-3 text-[11.5px] shrink-0"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      {c.airbnbUrl ? (
                        <a
                          href={c.airbnbUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={metaTitle}
                          className="truncate text-[var(--accent)] hover:underline font-medium min-w-0"
                        >
                          {c.shortName}
                        </a>
                      ) : (
                        <span title={metaTitle} className="truncate font-medium min-w-0">
                          {c.shortName}
                        </span>
                      )}
                      <span
                        title={ageDotState(c.oldestAgeHours)}
                        className="inline-flex items-center gap-1 text-[10.5px] font-semibold tabular-nums text-[var(--text-secondary)] shrink-0"
                      >
                        <span
                          className="w-1.5 h-1.5 rounded-full shrink-0"
                          style={{ backgroundColor: ageDotColor(c.oldestAgeHours) }}
                        />
                        {c.oldestAgeHours !== null ? `${c.oldestAgeHours}h` : '—'}
                      </span>
                    </div>
                    <span className="text-[10.5px] text-[var(--text-secondary)] tabular-nums whitespace-nowrap shrink-0">
                      {c.maxGuests ? `${c.maxGuests}g` : ''}{' '}
                      {c.cleaningFee !== null ? `C:${fmtNum(c.cleaningFee)}` : ''}
                    </span>
                  </div>
                  <div className="flex h-full">
                    {c.dailyPrices.map((p, idx) => (
                      <div
                        key={data.dates[idx]}
                        style={{ width: DAY_W }}
                        className="h-full flex items-center justify-center border-r border-[var(--border)] text-[11.5px] tabular-nums shrink-0"
                      >
                        {c.bookedDays[idx] ? (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--surface-2)] text-[var(--text-secondary)]">
                            Full
                          </span>
                        ) : (
                          fmtNum(p)
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* SECTION 3: HORIZONTAL PERIOD HEATMAP UNDERNEATH */}
      <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl overflow-hidden shrink-0">
        {/* First row: Heatmap -> 1cm pill slider -> 4-color scheme */}
        <div className="px-3 py-2 border-b border-[var(--border)] flex flex-wrap sm:flex-nowrap items-center gap-2.5">
          <span className="text-xs font-bold shrink-0">Heatmap</span>
          <input
            type="range"
            min={0}
            max={100}
            value={hmSlider}
            onChange={(e) => handleHmSlider(Number(e.target.value))}
            aria-label="Heatmap scroll bar"
            className="price-pill-slider flex-1 min-w-[100px]"
          />
          <div className="flex items-center gap-1 text-[11px] font-bold shrink-0">
            <span className="px-2 py-0.5 rounded-md bg-[#ef4444] text-white">0–25%</span>
            <span className="px-2 py-0.5 rounded-md bg-[#f59e0b] text-[#111827]">26–50%</span>
            <span className="px-2 py-0.5 rounded-md bg-[#38bdf8] text-[#0c4a6e]">51–75%</span>
            <span className="px-2 py-0.5 rounded-md bg-[#22c55e] text-[#052e16]">76–100%</span>
          </div>
        </div>

        <div ref={hmScrollRef} onScroll={handleHmScroll} className="overflow-x-auto">
          <div style={{ width: hmTotalW }}>
            {/* Period # row */}
            <div className="flex border-b border-[var(--border)] h-6 items-center bg-[var(--surface-2)]/60">
              <div
                style={{ width: LABEL_W }}
                className="sticky left-0 z-20 h-full bg-[var(--surface)] border-r border-[var(--border)] flex items-center px-3 text-xs font-semibold text-[var(--text-secondary)] shrink-0"
              >
                Period #
              </div>
              <div className="flex h-full">
                {data.periods.map((p) => (
                  <button
                    key={`num-${p.num}-${p.startDate}`}
                    type="button"
                    onClick={() => jumpCalendarToDay(p.startIdx)}
                    style={{ width: HM_COL_W }}
                    className="h-full flex items-center justify-center border-r border-[var(--border)] text-[11px] font-bold tabular-nums hover:bg-[var(--surface-2)] cursor-pointer shrink-0"
                  >
                    {p.num}
                  </button>
                ))}
              </div>
            </div>

            {/* Period Name row */}
            <div className="flex border-b border-[var(--border)] h-7 items-center">
              <div
                style={{ width: LABEL_W }}
                className="sticky left-0 z-20 h-full bg-[var(--surface)] border-r border-[var(--border)] flex items-center px-3 text-xs font-semibold text-[var(--text-secondary)] shrink-0"
              >
                Period
              </div>
              <div className="flex h-full">
                {data.periods.map((p) => (
                  <button
                    key={`name-${p.num}-${p.startDate}`}
                    type="button"
                    onClick={() => jumpCalendarToDay(p.startIdx)}
                    title={`${p.num} ${p.name} (${p.mmddStart}–${p.mmddEnd} · ${p.remainingNights}n left · ${p.rawCategory})`}
                    style={{ width: HM_COL_W }}
                    className={`h-full flex items-center justify-center px-1 border-r border-black/15 text-[11px] font-bold cursor-pointer truncate shrink-0 ${tierColorClass(p.tier)}`}
                  >
                    <span className="truncate">{p.name}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Dates row (MM/DD in 2 rows) */}
            <div className="flex border-b border-[var(--border)] h-9 items-center">
              <div
                style={{ width: LABEL_W }}
                className="sticky left-0 z-20 h-full bg-[var(--surface)] border-r border-[var(--border)] flex items-center px-3 text-xs font-semibold text-[var(--text-secondary)] shrink-0"
              >
                Dates
              </div>
              <div className="flex h-full">
                {data.periods.map((p) => (
                  <button
                    key={`dt-${p.num}-${p.startDate}`}
                    type="button"
                    onClick={() => jumpCalendarToDay(p.startIdx)}
                    style={{ width: HM_COL_W }}
                    className="h-full flex flex-col items-center justify-center border-r border-[var(--border)] text-[10.5px] leading-tight text-[var(--text-secondary)] tabular-nums hover:bg-[var(--surface-2)] cursor-pointer shrink-0"
                  >
                    <span>{p.mmddStart}</span>
                    <span>{p.mmddEnd}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Nights row (= remaining days left in period) */}
            <div className="flex border-b border-[var(--border)] h-6 items-center">
              <div
                style={{ width: LABEL_W }}
                className="sticky left-0 z-20 h-full bg-[var(--surface)] border-r border-[var(--border)] flex items-center px-3 text-xs font-semibold text-[var(--text-secondary)] shrink-0"
              >
                Nights
              </div>
              <div className="flex h-full">
                {data.periods.map((p) => (
                  <div
                    key={`n-${p.num}-${p.startDate}`}
                    style={{ width: HM_COL_W }}
                    className="h-full flex items-center justify-center border-r border-[var(--border)] text-[11px] tabular-nums text-[var(--text-secondary)] shrink-0"
                  >
                    {p.remainingNights}
                  </div>
                ))}
              </div>
            </div>

            {/* Pickup 72h rows (%) — property by property (green +, red -) */}
            {data.units.map((u) => (
              <div key={`pu-${u.propertyId}`} className="flex border-b border-[var(--border)] h-7 items-center">
                <div
                  style={{ width: LABEL_W }}
                  className="sticky left-0 z-20 h-full bg-[var(--surface)] border-r border-[var(--border)] flex items-center px-3 text-xs font-semibold truncate shrink-0"
                >
                  {u.name} · 72h
                </div>
                <div className="flex h-full">
                  {u.periodMetrics.map((m, idx) => {
                    const newN = m.pickup72hNewNights ?? 0;
                    const cancelN = m.pickup72hCancelNights ?? 0;
                    const hasOffset = m.pickup72hPct === 0 && newN > 0 && cancelN > 0;
                    const hasActivity = newN > 0 || cancelN > 0;
                    const cls =
                      m.pickup72hPct > 0
                        ? 'bg-[#22c55e] text-[#052e16] font-bold'
                        : m.pickup72hPct < 0
                          ? 'bg-[#ef4444] text-white font-bold'
                          : hasOffset
                            ? 'bg-amber-500/15 text-amber-400 font-semibold'
                            : 'text-[var(--text-secondary)]';
                    const txt =
                      m.pickup72hPct > 0
                        ? `+${m.pickup72hPct.toFixed(1)}%`
                        : m.pickup72hPct < 0
                          ? `${m.pickup72hPct.toFixed(1)}%`
                          : '0.0%';
                    const tip = hasActivity
                      ? `${u.name} P${m.periodNum} · 72h: +${newN}n booked, −${cancelN}n cancelled (net ${txt})`
                      : `${u.name} P${m.periodNum} · 72h: No bookings or cancellations`;
                    return (
                      <button
                        key={`pu-${u.propertyId}-${idx}`}
                        type="button"
                        title={tip}
                        onClick={() => {
                          if (hasActivity) {
                            setToast({ text: tip, tone: 'ok' });
                          }
                        }}
                        style={{ width: HM_COL_W }}
                        className={`h-full flex items-center justify-center gap-1 border-r border-[var(--border)] text-[11px] tabular-nums shrink-0 ${
                          hasActivity ? 'cursor-pointer' : 'cursor-default'
                        } ${cls}`}
                      >
                        {hasOffset && <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" />}
                        <span>{txt}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}

            {/* Occupancy rows — property by property */}
            {data.units.map((u) => (
              <div key={`occ-${u.propertyId}`} className="flex border-b border-[var(--border)] h-7 items-center">
                <div
                  style={{ width: LABEL_W }}
                  className="sticky left-0 z-20 h-full bg-[var(--surface)] border-r border-[var(--border)] flex items-center px-3 text-xs font-bold truncate shrink-0"
                >
                  {u.name} · Occ
                </div>
                <div className="flex h-full">
                  {u.periodMetrics.map((m, idx) => (
                    <button
                      key={`occ-${u.propertyId}-${idx}`}
                      type="button"
                      onClick={() => jumpCalendarToDay(data.periods[idx].startIdx)}
                      style={{ width: HM_COL_W }}
                      className={`h-full flex items-center justify-center border-r border-black/10 text-[11.5px] font-bold tabular-nums cursor-pointer shrink-0 ${occColorClass(m.occPct)}`}
                    >
                      {m.occPct}%
                    </button>
                  ))}
                </div>
              </div>
            ))}

            {/* Occupancy rows — comp by comp (with dot + xxh after comp name) */}
            {data.competitors.map((c) => (
              <div
                key={`cocc-${c.slot}`}
                className="flex border-b border-[var(--border)] last:border-b-0 h-7 items-center"
              >
                <div
                  style={{ width: LABEL_W }}
                  className="sticky left-0 z-20 h-full bg-[var(--surface)] border-r border-[var(--border)] flex items-center justify-between gap-1.5 px-3 text-[11.5px] shrink-0"
                >
                  {c.airbnbUrl ? (
                    <a
                      href={c.airbnbUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={`${c.name} · ${ageDotState(c.oldestAgeHours)}`}
                      className="truncate text-[var(--accent)] hover:underline min-w-0"
                    >
                      {c.shortName}
                    </a>
                  ) : (
                    <span title={c.name} className="truncate min-w-0">
                      {c.shortName}
                    </span>
                  )}
                  <span
                    title={ageDotState(c.oldestAgeHours)}
                    className="inline-flex items-center gap-1 text-[10.5px] font-semibold tabular-nums text-[var(--text-secondary)] shrink-0"
                  >
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ backgroundColor: ageDotColor(c.oldestAgeHours) }}
                    />
                    {c.oldestAgeHours !== null ? `${c.oldestAgeHours}h` : '—'}
                  </span>
                </div>
                <div className="flex h-full">
                  {c.periodOcc.map((pct, idx) => (
                    <button
                      key={`cocc-${c.slot}-${idx}`}
                      type="button"
                      onClick={() => jumpCalendarToDay(data.periods[idx].startIdx)}
                      style={{ width: HM_COL_W }}
                      className={`h-full flex items-center justify-center border-r border-black/10 text-[11.5px] font-bold tabular-nums cursor-pointer shrink-0 ${occColorClass(pct)}`}
                    >
                      {pct !== null ? `${pct}%` : '—'}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* FLOATING RESERVATION HOVER TOOLTIP */}
      {hoveredRes && (
        <div
          style={{
            left: Math.min(typeof window !== 'undefined' ? window.innerWidth - 260 : 600, hoveredRes.x + 12),
            top: Math.min(typeof window !== 'undefined' ? window.innerHeight - 150 : 400, hoveredRes.y + 12),
          }}
          className="fixed z-50 pointer-events-none min-w-[230px] bg-[var(--surface)] border border-[var(--border)] rounded-2xl shadow-xl p-3"
        >
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <span className="font-bold text-xs truncate">{hoveredRes.res.booker}</span>
            <span
              className={`text-[10.5px] px-1.5 py-0.5 rounded font-bold shrink-0 ${
                hoveredRes.res.ota === 'BKG'
                  ? 'bg-[#006ce4] text-white'
                  : hoveredRes.res.ota === 'ABB'
                    ? 'bg-[#ef4444] text-white'
                    : 'bg-[#10b981] text-white'
              }`}
            >
              {hoveredRes.res.ota}
            </span>
          </div>
          <div className="space-y-1 text-xs text-[var(--text-secondary)] tabular-nums">
            <div className="flex justify-between gap-3">
              <span>Stay</span>
              <span className="text-[var(--text)] font-medium">
                {hoveredRes.res.checkin} → {hoveredRes.res.checkout} ({hoveredRes.res.nights}n)
              </span>
            </div>
            <div className="flex justify-between gap-3">
              <span>Guests</span>
              <span className="text-[var(--text)] font-medium">{hoveredRes.res.guests}g</span>
            </div>
            <div className="flex justify-between gap-3">
              <span>Nightly</span>
              <span className="text-[var(--text)] font-semibold">
                {hoveredRes.res.nightlyRate !== null ? `${fmtNum(hoveredRes.res.nightlyRate)}/d` : '—'}
              </span>
            </div>
            <div className="flex justify-between gap-3">
              <span>Payout</span>
              <span className="text-[var(--text)] font-medium">{fmtNum(hoveredRes.res.payout)}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
