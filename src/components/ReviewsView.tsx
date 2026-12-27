'use client';

import { Plus, RefreshCw, Sparkles, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { UiLang, UserSessionInfo } from '@/lib/types';

interface ReviewItem {
  id: number;
  property_id: number;
  unit: string;
  unit_code?: string;
  region: string;
  ota: string;
  reservation_no?: string | null;
  beds24_ref?: string | null;
  review_date: string;
  stay_checkin?: string | null;
  stay_checkout?: string | null;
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

interface ScoreboardGroup {
  groupId: string;
  label: string;
  primaryPropertyId: number;
  propertyIds: number[];
  totalReviews: number;
  unreplied: number;
  abbScore: number | null;
  abbCount: number;
  bkgScore: number | null;
  bkgCount: number;
  bkgByUnit: Array<{ unitLabel: string; score: number | null; count: number }> | null;
  lowScores: number;
  abbCategories: {
    cleanliness: number | null;
    location: number | null;
    value: number | null;
    accuracy: number | null;
    checkin: number | null;
    communication: number | null;
  };
  bkgCategories: {
    cleanliness: number | null;
    location: number | null;
    value: number | null;
    comfort: number | null;
    facilities: number | null;
    staff: number | null;
  };
}

interface ReviewActionItem {
  id: number;
  property_id: number;
  unit: string;
  category: string;
  title: string;
  detail: string | null;
  status: string;
  pushed_kb_id: number | null;
}

interface ReviewsResponse {
  summary: { total: number; unreplied: number; unrepliedRecent?: number; openActions: number };
  reviews: ReviewItem[];
  scoreboards: ScoreboardGroup[];
  actions: ReviewActionItem[];
}

type PeriodFilter = 'all' | '30d' | '90d' | '12m';
type PlatformFilter = 'both' | 'ABB' | 'BKG';
type ShowFilter = 'all' | 'unreplied' | 'low' | 'comments';

function fmtShortDate(iso?: string | null): string {
  if (!iso || iso.length < 10) return '';
  return iso.slice(2, 10); // YY-MM-DD matching STR V1.3.4
}

function fmtCat(val: number | null): string {
  return val !== null ? val.toFixed(2) : '—';
}

function isAiRecItem(a: ReviewActionItem): boolean {
  return a.category === 'ai_rec' || Boolean(a.detail && a.detail.startsWith('Extracted from'));
}

export function ReviewsView({
  user: _user,
  lang,
  sseTick,
}: {
  user: UserSessionInfo;
  lang: UiLang;
  sseTick: number;
}) {
  const [data, setData] = useState<ReviewsResponse | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<string>('tokinoma');

  // Guest reviews filters
  const [periodFilter, setPeriodFilter] = useState<PeriodFilter>('all');
  const [platformFilter, setPlatformFilter] = useState<PlatformFilter>('both');
  const [showFilter, setShowFilter] = useState<ShowFilter>('all');

  // Inline "New point" inputs for each overview card
  const [newPositive, setNewPositive] = useState('');
  const [newNegative, setNewNegative] = useState('');
  const [newAiRec, setNewAiRec] = useState('');
  const [newAction, setNewAction] = useState('');

  // Reply modal state
  const [selectedReview, setSelectedReview] = useState<ReviewItem | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [analyzing, setAnalyzing] = useState<'single' | 'batch' | null>(null);
  const [syncingReviews, setSyncingReviews] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const flash = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2800);
  }, []);

  const loadReviews = useCallback(async () => {
    try {
      const res = await fetch('/api/reports?view=reviews', { cache: 'no-store' });
      if (res.ok) {
        const json = (await res.json()) as ReviewsResponse;
        setData(json);
        if (json.scoreboards.length > 0) {
          setSelectedGroupId((prev) =>
            json.scoreboards.some((g) => g.groupId === prev) ? prev : json.scoreboards[0].groupId
          );
        }
      }
    } catch {
      // ignore transient error
    }
  }, []);

  useEffect(() => {
    void loadReviews();
  }, [loadReviews, sseTick]);

  const activeGroup = useMemo(() => {
    if (!data?.scoreboards.length) return null;
    return data.scoreboards.find((g) => g.groupId === selectedGroupId) || data.scoreboards[0];
  }, [data, selectedGroupId]);

  const groupPropertyIds = useMemo(
    () => new Set(activeGroup?.propertyIds || []),
    [activeGroup]
  );

  // Overview buckets for the selected property (Actioned Reviews intentionally excluded)
  const groupActions = useMemo(
    () => (data?.actions || []).filter((a) => groupPropertyIds.has(a.property_id)),
    [data, groupPropertyIds]
  );

  const positives = useMemo(
    () => groupActions.filter((a) => a.category === 'positive'),
    [groupActions]
  );
  const negatives = useMemo(
    () => groupActions.filter((a) => a.category === 'negative'),
    [groupActions]
  );
  const aiRecs = useMemo(
    () => groupActions.filter((a) => a.status !== 'done' && isAiRecItem(a)),
    [groupActions]
  );
  const openActions = useMemo(
    () =>
      groupActions.filter(
        (a) =>
          a.status !== 'done' &&
          a.category !== 'positive' &&
          a.category !== 'negative' &&
          !isAiRecItem(a)
      ),
    [groupActions]
  );
  const completedActions = useMemo(
    () =>
      groupActions.filter(
        (a) => a.status === 'done' && a.category !== 'positive' && a.category !== 'negative'
      ),
    [groupActions]
  );

  const filteredReviews = useMemo(() => {
    if (!data || !activeGroup) return [];
    const nowMs = Date.now();
    const cutoffIso =
      periodFilter === '30d'
        ? new Date(nowMs - 30 * 86_400_000).toISOString().slice(0, 10)
        : periodFilter === '90d'
          ? new Date(nowMs - 90 * 86_400_000).toISOString().slice(0, 10)
          : periodFilter === '12m'
            ? new Date(nowMs - 365 * 86_400_000).toISOString().slice(0, 10)
            : null;

    return data.reviews.filter((r) => {
      if (!groupPropertyIds.has(r.property_id)) return false;
      if (cutoffIso && r.review_date < cutoffIso) return false;
      if (platformFilter !== 'both' && r.ota !== platformFilter) return false;
      if (showFilter === 'unreplied' && r.reply_status === 'replied') return false;
      if (showFilter === 'low') {
        const s = r.overall_score ?? 99;
        const isLow = r.ota === 'ABB' ? s <= 3 : s <= 7;
        if (!isLow) return false;
      }
      if (showFilter === 'comments' && !r.comments && !r.positive_text && !r.negative_text) {
        return false;
      }
      return true;
    });
  }, [data, activeGroup, groupPropertyIds, periodFilter, platformFilter, showFilter]);

  async function addPoint(category: string, title: string, clearFn: () => void) {
    if (!activeGroup || !title.trim()) return;
    setBusy(true);
    try {
      const res = await fetch('/api/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save_action',
          propertyId: activeGroup.primaryPropertyId,
          category,
          title: title.trim(),
          status: 'open',
        }),
      });
      if (res.ok) {
        clearFn();
        await loadReviews();
      }
    } finally {
      setBusy(false);
    }
  }

  async function toggleActionStatus(act: ReviewActionItem) {
    setBusy(true);
    try {
      const nextStatus = act.status === 'done' ? 'open' : 'done';
      const res = await fetch('/api/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save_action',
          actionId: act.id,
          propertyId: act.property_id,
          category: act.category,
          title: act.title,
          detail: act.detail,
          status: nextStatus,
        }),
      });
      if (res.ok) {
        await loadReviews();
      }
    } finally {
      setBusy(false);
    }
  }

  async function removeAction(actionId: number) {
    setBusy(true);
    try {
      const res = await fetch('/api/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete_action', actionId }),
      });
      if (res.ok) {
        await loadReviews();
      }
    } finally {
      setBusy(false);
    }
  }

  async function runAiAnalysis(mode: 'single' | 'batch') {
    if (!activeGroup || analyzing) return;
    setAnalyzing(mode);
    try {
      const res = await fetch('/api/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          mode === 'batch'
            ? { action: 'batch_analyze' }
            : { action: 'analyze_group', groupId: activeGroup.groupId }
        ),
      });
      if (res.ok) {
        await loadReviews();
        flash(
          mode === 'batch'
            ? 'Batch AI Analysis completed for all properties'
            : `AI Analysis updated for ${activeGroup.label}`
        );
      } else {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        flash(err.error || 'AI Analysis failed');
      }
    } finally {
      setAnalyzing(null);
    }
  }

  async function draftReply(reviewId: number) {
    setBusy(true);
    try {
      const res = await fetch('/api/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'draft_reply', reviewId }),
      });
      if (res.ok) {
        const json = (await res.json()) as { draft: string };
        setReplyDrafts((prev) => ({ ...prev, [reviewId]: json.draft }));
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
        flash(lang === 'ja' ? '返信済みにしました' : 'Marked replied');
        setSelectedReview(null);
        await loadReviews();
      }
    } finally {
      setBusy(false);
    }
  }

  function renderPointCard(opts: {
    title: string;
    items: ReviewActionItem[];
    inputVal?: string;
    onInputChange?: (v: string) => void;
    onAdd?: () => void;
    hideAdd?: boolean;
  }) {
    return (
      <div className="rounded-xl bg-[var(--surface)] border border-[var(--border)] px-4 py-3.5 space-y-2.5">
        <div className="text-[14px] font-bold">{opts.title}</div>

        {opts.items.length > 0 && (
          <div className="space-y-2">
            {opts.items.map((item) => {
              const checked = item.status === 'done';
              return (
                <div key={item.id} className="flex items-start justify-between gap-2.5 text-[13px]">
                  <label className="flex items-start gap-2.5 cursor-pointer min-w-0 flex-1">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={busy}
                      onChange={() => void toggleActionStatus(item)}
                      className="mt-0.5 h-4 w-4 rounded border-[var(--border)] accent-teal-500 cursor-pointer shrink-0"
                    />
                    <span className="leading-snug break-words" title={item.title}>
                      {item.title}
                    </span>
                  </label>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void removeAction(item.id)}
                    title="Delete"
                    className="text-[var(--text-secondary)] hover:text-[var(--danger)] p-0.5 cursor-pointer shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {!opts.hideAdd && opts.onAdd && opts.onInputChange && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              opts.onAdd?.();
            }}
            className="flex items-center justify-between gap-2 pt-1"
          >
            <input
              type="text"
              value={opts.inputVal ?? ''}
              onChange={(e) => opts.onInputChange?.(e.target.value)}
              placeholder="New point"
              className="flex-1 bg-transparent text-[13px] text-[var(--text)] placeholder:text-[var(--text-secondary)]/70 focus:outline-none py-1"
            />
            <button
              type="submit"
              disabled={busy || !(opts.inputVal ?? '').trim()}
              title="Add point"
              className="text-[var(--text-secondary)] hover:text-[var(--text)] disabled:opacity-35 p-1 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
            </button>
          </form>
        )}
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-[var(--bg)] px-3 sm:px-6 py-4">
      {toast && (
        <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-[var(--text)] text-[var(--bg)] text-[13px] font-semibold shadow-lg">
          {toast}
        </div>
      )}

      {/* AI REPLY DRAFT MODAL */}
      {selectedReview && (
        <div
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setSelectedReview(null)}
        >
          <div
            className="w-full sm:max-w-lg rounded-t-3xl sm:rounded-3xl bg-[var(--surface)] border border-[var(--border)] p-5 space-y-4 max-h-[85vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-[17px] font-bold">{selectedReview.unit}</h3>
                <p className="text-[12.5px] text-[var(--text-secondary)]">
                  {selectedReview.ota} · {selectedReview.review_date} · {selectedReview.overall_score ?? '—'}/
                  {selectedReview.score_scale}
                  {selectedReview.reviewer_name ? ` · ${selectedReview.reviewer_name}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedReview(null)}
                className="w-8 h-8 rounded-full bg-[var(--surface-2)] flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-2xl bg-[var(--surface-2)] p-3.5 text-[13.5px] leading-relaxed space-y-1.5">
              {selectedReview.comments && <p>{selectedReview.comments}</p>}
              {selectedReview.positive_text && (
                <p className="text-[var(--ok)] text-[13px]">+ {selectedReview.positive_text}</p>
              )}
              {selectedReview.negative_text && (
                <p className="text-amber-500 text-[13px]">− {selectedReview.negative_text}</p>
              )}
              {!selectedReview.comments && !selectedReview.positive_text && !selectedReview.negative_text && (
                <p className="text-[var(--text-secondary)]">Score only; no written comment.</p>
              )}
            </div>

            {selectedReview.reply_status === 'replied' && selectedReview.host_reply ? (
              <div className="rounded-2xl bg-[var(--ok)]/10 border border-[var(--ok)]/30 p-3.5 text-[13px] space-y-1">
                <div className="text-[11px] font-bold text-[var(--ok)] uppercase tracking-wide">Host Reply</div>
                <p className="whitespace-pre-wrap">{selectedReview.host_reply}</p>
              </div>
            ) : (
              <>
                {(replyDrafts[selectedReview.id] ?? selectedReview.draft_reply ?? '') && (
                  <textarea
                    rows={5}
                    value={replyDrafts[selectedReview.id] ?? selectedReview.draft_reply ?? ''}
                    onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [selectedReview.id]: e.target.value }))}
                    className="apple-input w-full p-3 text-[13px]"
                  />
                )}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void draftReply(selectedReview.id)}
                    className="apple-btn flex-1 !min-h-[38px] text-[13px]"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>AI Draft</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy || !(replyDrafts[selectedReview.id] ?? selectedReview.draft_reply ?? '').trim()}
                    onClick={() =>
                      void markReplied(selectedReview.id, replyDrafts[selectedReview.id] ?? selectedReview.draft_reply ?? '')
                    }
                    className="apple-btn apple-btn-primary flex-1 !min-h-[38px] text-[13px]"
                  >
                    Mark Replied
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {!data || !activeGroup ? (
        <div className="py-16 text-[13.5px] text-[var(--text-secondary)]">Loading...</div>
      ) : (
        /* SINGLE LONG PAGE — LEFT-ALIGNED STR V1.3.4 LAYOUT */
        <div className="flex flex-col items-start gap-6 pb-8">
          {/* 1. SCORE BOARD (JUST-FIT COLUMN WIDTH FROM THE LEFT) */}
          <section className="max-w-full">
            <div className="flex items-center justify-between gap-4 mb-2">
              <h2 className="text-[16px] font-bold">Score board</h2>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={syncingReviews || Boolean(analyzing)}
                  onClick={async () => {
                    setSyncingReviews(true);
                    try {
                      const res = await fetch('/api/reports', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ action: 'sync_reviews' }),
                      });
                      const json = (await res.json().catch(() => ({}))) as {
                        inserted?: number;
                        updated?: number;
                        skipped?: boolean;
                        reason?: string;
                        error?: string;
                      };
                      if (!res.ok) {
                        flash(json.error || 'Reviews sync failed');
                      } else if (json.skipped) {
                        flash(json.reason || 'Reviews sync skipped');
                      } else {
                        await loadReviews();
                        flash(`Synced: ${json.inserted || 0} new, ${json.updated || 0} updated`);
                      }
                    } catch {
                      flash('Reviews sync failed');
                    } finally {
                      setSyncingReviews(false);
                    }
                  }}
                  className="apple-btn !min-h-[28px] h-7 px-2.5 text-[11.5px]"
                  title="Pull latest Airbnb & Booking.com reviews from Beds24"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncingReviews ? 'animate-spin' : ''}`} />
                  <span>{syncingReviews ? 'Syncing...' : 'Sync'}</span>
                </button>
                <button
                  type="button"
                  disabled={Boolean(analyzing) || syncingReviews}
                  onClick={() => void runAiAnalysis('batch')}
                  className="apple-btn !min-h-[28px] h-7 px-2.5 text-[11.5px]"
                  title="Run AI Analysis across all 7 properties to summarize Positives, Negatives, and AI Recommendations"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{analyzing === 'batch' ? 'Analyzing all...' : 'Batch AI Analyze'}</span>
                </button>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-auto border-collapse text-left">
                <thead>
                  <tr className="border-b border-[var(--border)] text-[11.5px] text-[var(--text-secondary)]">
                    <th className="py-1.5 pl-1 pr-3 font-medium whitespace-nowrap">Property</th>
                    <th className="py-1.5 px-3 font-medium whitespace-nowrap text-right">Airbnb / 5</th>
                    <th className="py-1.5 px-3 font-medium whitespace-nowrap text-right">Booking.com / 10</th>
                    <th className="py-1.5 pl-3 pr-1 font-medium whitespace-nowrap text-right">Low scores</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {data.scoreboards.map((g) => {
                    const isSelected = g.groupId === activeGroup.groupId;
                    return (
                      <tr
                        key={g.groupId}
                        onClick={() => setSelectedGroupId(g.groupId)}
                        className={`cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-teal-500/15'
                            : 'hover:bg-[var(--surface-hover)]/45'
                        }`}
                      >
                        <td className="py-2 pl-1 pr-3 whitespace-nowrap">
                          <span className="text-[14px] font-semibold text-teal-400" title={g.label}>
                            {g.label}
                          </span>
                        </td>
                        <td className="py-2 px-3 whitespace-nowrap text-right tabular-nums">
                          {g.abbScore !== null ? (
                            <div className="leading-tight">
                              <div className="text-[14px] font-bold">{g.abbScore.toFixed(2)}</div>
                              <div className="text-[11px] text-[var(--text-secondary)]">{g.abbCount} reviews</div>
                            </div>
                          ) : (
                            <span className="text-[var(--text-secondary)]">—</span>
                          )}
                        </td>
                        <td className="py-2 px-3 whitespace-nowrap text-right tabular-nums">
                          {g.bkgByUnit && g.bkgByUnit.some((u) => u.count > 0) ? (
                            <div className="space-y-1 leading-tight">
                              {g.bkgByUnit.map((u) => (
                                <div key={u.unitLabel}>
                                  <div className="text-[13.5px] font-bold">
                                    {u.unitLabel} · {u.score !== null ? u.score.toFixed(1) : '—'}
                                  </div>
                                  <div className="text-[11px] text-[var(--text-secondary)]">{u.count} reviews</div>
                                </div>
                              ))}
                            </div>
                          ) : g.bkgScore !== null ? (
                            <div className="leading-tight">
                              <div className="text-[14px] font-bold">{g.bkgScore.toFixed(1)}</div>
                              <div className="text-[11px] text-[var(--text-secondary)]">{g.bkgCount} reviews</div>
                            </div>
                          ) : (
                            <span className="text-[var(--text-secondary)]">—</span>
                          )}
                        </td>
                        <td className="py-2 pl-3 pr-1 whitespace-nowrap text-right tabular-nums">
                          {g.lowScores > 0 ? (
                            <span className="text-[14px] font-bold text-[#ef4444]">{g.lowScores}</span>
                          ) : (
                            <span className="text-[var(--text-secondary)]">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="text-[11.5px] text-[var(--text-secondary)] mt-2">
              Low individual scores: Airbnb ≤3/5 · Booking.com ≤7/10
            </p>
          </section>

          {/* 2. DETAIL CARD (JUST-FIT COLUMN WIDTHS — ZERO WASTED SPACE) */}
          <section className="w-fit max-w-full rounded-xl bg-[var(--surface)] border border-[var(--border)] p-4 space-y-3">
            <div>
              <h3 className="text-[16px] font-bold">{activeGroup.label}</h3>
              <p className="text-[12px] text-[var(--text-secondary)]">
                {activeGroup.totalReviews} downloaded reviews · All time
              </p>
            </div>

            <div className="overflow-x-auto">
              <table className="w-auto border-collapse text-[13.5px]">
                <thead>
                  <tr className="border-b border-[var(--border)] text-[11.5px] text-[var(--text-secondary)]">
                    <th className="py-1.5 pr-4 text-left font-medium whitespace-nowrap">Airbnb category</th>
                    <th className="py-1.5 pr-6 text-right font-medium whitespace-nowrap">/ 5</th>
                    <th className="py-1.5 pr-4 text-left font-medium whitespace-nowrap">Booking.com category</th>
                    <th className="py-1.5 text-right font-medium whitespace-nowrap">/ 10</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]/70 tabular-nums">
                  {(
                    [
                      ['Cleanliness', activeGroup.abbCategories.cleanliness, 'Cleanliness', activeGroup.bkgCategories.cleanliness],
                      ['Location', activeGroup.abbCategories.location, 'Location', activeGroup.bkgCategories.location],
                      ['Value', activeGroup.abbCategories.value, 'Value', activeGroup.bkgCategories.value],
                      ['Accuracy', activeGroup.abbCategories.accuracy, 'Comfort', activeGroup.bkgCategories.comfort],
                      ['Check-in', activeGroup.abbCategories.checkin, 'Facilities', activeGroup.bkgCategories.facilities],
                      ['Communication', activeGroup.abbCategories.communication, 'Staff', activeGroup.bkgCategories.staff],
                    ] as const
                  ).map(([abbLabel, abbVal, bkgLabel, bkgVal]) => (
                    <tr key={abbLabel}>
                      <td className="py-1.5 pr-4 text-left whitespace-nowrap">{abbLabel}</td>
                      <td className="py-1.5 pr-6 text-right font-semibold whitespace-nowrap">{fmtCat(abbVal)}</td>
                      <td className="py-1.5 pr-4 text-left whitespace-nowrap">{bkgLabel}</td>
                      <td className="py-1.5 text-right font-semibold whitespace-nowrap">{fmtCat(bkgVal)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="text-[11.5px] text-[var(--text-secondary)] space-y-0.5 pt-0.5">
              <p>Category averages from downloaded reviews; missing scores omitted.</p>
              <p>{activeGroup.unreplied} reviews have no host reply recorded. Check the OTA before replying.</p>
            </div>
          </section>

          {/* 3. PROPERTY OVERVIEW (ACTIONED REVIEWS CARD REMOVED) */}
          <section className="w-full max-w-[540px] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[16px] font-bold">Property Overview · {activeGroup.label}</h3>
              <button
                type="button"
                disabled={Boolean(analyzing)}
                onClick={() => void runAiAnalysis('single')}
                className="apple-btn !min-h-[28px] h-7 px-2.5 text-[11.5px]"
                title={`Summarize Positives, Negatives, and AI Recommendations from all ${activeGroup.label} reviews`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{analyzing === 'single' ? 'Analyzing...' : 'AI Analyze'}</span>
              </button>
            </div>

            {renderPointCard({
              title: 'Positives',
              items: positives,
              inputVal: newPositive,
              onInputChange: setNewPositive,
              onAdd: () => void addPoint('positive', newPositive, () => setNewPositive('')),
            })}

            {renderPointCard({
              title: 'Negatives',
              items: negatives,
              inputVal: newNegative,
              onInputChange: setNewNegative,
              onAdd: () => void addPoint('negative', newNegative, () => setNewNegative('')),
            })}

            {renderPointCard({
              title: 'AI Recommendations',
              items: aiRecs,
              inputVal: newAiRec,
              onInputChange: setNewAiRec,
              onAdd: () => void addPoint('ai_rec', newAiRec, () => setNewAiRec('')),
            })}

            {renderPointCard({
              title: 'Actions',
              items: openActions,
              inputVal: newAction,
              onInputChange: setNewAction,
              onAdd: () => void addPoint('Maintenance', newAction, () => setNewAction('')),
            })}

            {renderPointCard({
              title: 'Action completed',
              items: completedActions,
              hideAdd: true,
            })}
          </section>

          {/* 4. GUEST REVIEWS */}
          <section className="w-full max-w-[540px] space-y-3">
            <h3 className="text-[16px] font-bold">Guest reviews</h3>

            <div className="flex flex-wrap items-end gap-2.5">
              <label className="flex flex-col gap-1 text-[11.5px] text-[var(--text-secondary)]">
                <span>Period</span>
                <select
                  value={periodFilter}
                  onChange={(e) => setPeriodFilter(e.target.value as PeriodFilter)}
                  className="apple-input !min-h-[34px] h-9 px-3 pr-7 text-[13px] cursor-pointer"
                >
                  <option value="all">All time</option>
                  <option value="30d">Last 30 days</option>
                  <option value="90d">Last 90 days</option>
                  <option value="12m">Last 12 months</option>
                </select>
              </label>

              <label className="flex flex-col gap-1 text-[11.5px] text-[var(--text-secondary)]">
                <span>Platform</span>
                <select
                  value={platformFilter}
                  onChange={(e) => setPlatformFilter(e.target.value as PlatformFilter)}
                  className="apple-input !min-h-[34px] h-9 px-3 pr-7 text-[13px] cursor-pointer"
                >
                  <option value="both">Both platforms</option>
                  <option value="ABB">Airbnb</option>
                  <option value="BKG">Booking.com</option>
                </select>
              </label>

              <label className="flex flex-col gap-1 text-[11.5px] text-[var(--text-secondary)]">
                <span>Show</span>
                <select
                  value={showFilter}
                  onChange={(e) => setShowFilter(e.target.value as ShowFilter)}
                  className="apple-input !min-h-[34px] h-9 px-3 pr-7 text-[13px] cursor-pointer"
                >
                  <option value="all">All reviews</option>
                  <option value="unreplied">Needs reply</option>
                  <option value="low">Low scores</option>
                  <option value="comments">With comments</option>
                </select>
              </label>
            </div>

            <div className="divide-y divide-[var(--border)] border-t border-[var(--border)]">
              {filteredReviews.length === 0 ? (
                <div className="py-8 text-[13px] text-[var(--text-secondary)]">No reviews match this filter.</div>
              ) : (
                filteredReviews.map((rev) => {
                  const refCode = rev.reservation_no || rev.beds24_ref || '';
                  const stayStr =
                    rev.stay_checkin && rev.stay_checkout
                      ? `Stay: ${fmtShortDate(rev.stay_checkin)} ~ ${fmtShortDate(rev.stay_checkout)}`
                      : '';
                  const scoreStr =
                    rev.overall_score !== null
                      ? rev.ota === 'BKG'
                        ? `${rev.overall_score.toFixed(1)} / ${rev.score_scale}`
                        : `${rev.overall_score} / ${rev.score_scale}`
                      : `— / ${rev.score_scale}`;
                  const isReplied = rev.reply_status === 'replied';

                  return (
                    <div key={rev.id} className="py-3.5 space-y-2 text-[13px]">
                      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 tabular-nums">
                        <span className="font-semibold text-[var(--text-secondary)]">{rev.ota}</span>
                        <span className="font-bold">{scoreStr}</span>
                        <span className="text-[var(--text-secondary)]">{fmtShortDate(rev.review_date)}</span>
                        {refCode && <span className="text-[var(--text-secondary)]">{refCode}</span>}
                        {rev.reviewer_name && <span>{rev.reviewer_name}</span>}
                        {stayStr && <span className="text-[var(--text-secondary)]">{stayStr}</span>}
                      </div>

                      <div className="leading-relaxed space-y-1 whitespace-pre-wrap">
                        {rev.comments && <p>{rev.comments}</p>}
                        {rev.positive_text && <p className="text-[var(--ok)]">+ {rev.positive_text}</p>}
                        {rev.negative_text && <p className="text-amber-500">− {rev.negative_text}</p>}
                        {!rev.comments && !rev.positive_text && !rev.negative_text && (
                          <p className="text-[var(--text-secondary)]">Score only; no written comment.</p>
                        )}
                      </div>

                      <div className="flex items-center gap-3 text-[12px] pt-0.5">
                        <span className={isReplied ? 'text-[var(--ok)]' : 'text-[var(--text-secondary)]'}>
                          {isReplied ? 'Reply recorded' : 'No reply recorded'}
                        </span>
                        <button
                          type="button"
                          onClick={() => setSelectedReview(rev)}
                          className="text-teal-400 hover:underline font-medium cursor-pointer"
                        >
                          {isReplied ? 'View reply' : 'Draft reply'}
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
