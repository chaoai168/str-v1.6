'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PricingWorkspaceV2, ReservationBarV2 } from '@/lib/services/pricing-v2';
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
}: {
  user: UserSessionInfo;
  lang: UiLang;
  sseTick: number;
  onOpenSettings?: () => void;
}) {
  const [groupId, setGroupId] = useState<string>('tokinoma');
  const [data, setData] = useState<PricingWorkspaceV2 | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [pushing, setPushing] = useState<boolean>(false);
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'err' } | null>(null);

  // Pending inline price edits: key = `${propertyId}|${isoDate}` -> integer JPY
  const [edits, setEdits] = useState<Record<string, number>>({});
  // Draft raw text while typing inside an edit cell
  const [draftInputs, setDraftInputs] = useState<Record<string, string>>({});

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

  const showToast = useCallback((text: string, tone: 'ok' | 'err' = 'ok') => {
    setToast({ text, tone });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2800);
    return () => clearTimeout(t);
  }, [toast]);

  const loadWorkspace = useCallback(async (targetGroup: string) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/pricing?mode=v2&group=${encodeURIComponent(targetGroup)}`, {
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(`Failed to load pricing (${res.status})`);
      const json = (await res.json()) as PricingWorkspaceV2;
      setData(json);
      if (json.activeGroupId !== targetGroup) {
        setGroupId(json.activeGroupId);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to load pricing', 'err');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadWorkspace(groupId);
  }, [groupId, sseTick, loadWorkspace]);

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
      const json = (await res.json()) as { updated?: number; mode?: string; error?: string };
      if (!res.ok) throw new Error(json.error || 'Push failed');
      setEdits({});
      setDraftInputs({});
      showToast(
        json.mode === 'live'
          ? `Pushed ${json.updated} rate(s) to Beds24`
          : `Saved ${json.updated} rate(s) in Safe Preview`,
        'ok'
      );
      await loadWorkspace(groupId);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Push failed', 'err');
    } finally {
      setPushing(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="h-full flex items-center justify-center text-xs text-[var(--text-secondary)]">
        Loading Price Calendar & Heatmap…
      </div>
    );
  }

  if (!data) {
    return (
      <div className="h-full flex items-center justify-center text-xs text-[var(--danger)]">
        Unable to load pricing workspace.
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
              setGroupId(e.target.value);
            }}
            className="apple-input !min-h-[30px] h-8 !text-[12px] leading-none py-0 px-2.5 pr-7 font-semibold cursor-pointer"
          >
            {data.groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.label}
              </option>
            ))}
          </select>

          <div
            title={ageDotState(overallCompH)}
            className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-xl bg-[var(--surface-2)] border border-[var(--border)] text-xs font-semibold tabular-nums shrink-0"
          >
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: ageDotColor(overallCompH) }}
            />
            <span>Comps {overallCompH !== null ? `${overallCompH}h` : '—'}</span>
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

        {!data.pricingWriteOn && (
          <span
            title="Live Beds24 rate upload is off; edits save in Safe Preview"
            className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-500 shrink-0"
          >
            Safe Preview
          </span>
        )}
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

                {/* 3c. Edit Row (ALL dates editable — booked dates NEVER blocked) */}
                <div className="flex border-b border-[var(--border)] h-8 items-center">
                  <div
                    style={{ width: LABEL_W }}
                    className="sticky left-0 z-20 h-full bg-[var(--surface)] border-r border-[var(--border)] flex items-center justify-between px-3 pl-5 text-xs font-semibold shrink-0"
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

                      return (
                        <div
                          key={iso}
                          style={{ width: DAY_W }}
                          className="h-full flex items-center justify-center border-r border-[var(--border)] px-0.5 shrink-0"
                        >
                          <input
                            type="text"
                            inputMode="numeric"
                            aria-label={`${u.name} ${iso} price`}
                            value={displayStr}
                            placeholder="—"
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
                                : editedVal !== undefined
                                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-bold text-[var(--text)]'
                                  : 'border-transparent hover:border-[var(--border)] focus:border-[var(--accent)] text-[var(--text)]'
                            }`}
                          />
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
                    const cls =
                      m.pickup72hPct > 0
                        ? 'bg-[#22c55e] text-[#052e16] font-bold'
                        : m.pickup72hPct < 0
                          ? 'bg-[#ef4444] text-white font-bold'
                          : 'text-[var(--text-secondary)]';
                    const txt =
                      m.pickup72hPct > 0
                        ? `+${m.pickup72hPct.toFixed(1)}%`
                        : m.pickup72hPct < 0
                          ? `${m.pickup72hPct.toFixed(1)}%`
                          : '0.0%';
                    return (
                      <div
                        key={`pu-${u.propertyId}-${idx}`}
                        style={{ width: HM_COL_W }}
                        className={`h-full flex items-center justify-center border-r border-[var(--border)] text-[11px] tabular-nums shrink-0 ${cls}`}
                      >
                        {txt}
                      </div>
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
              <span>Subtotal</span>
              <span className="text-[var(--text)] font-medium">{fmtNum(hoveredRes.res.subtotal)}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
