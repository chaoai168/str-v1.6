'use client';

import {
  ArrowLeft,
  BookPlus,
  ChevronRight,
  Plus,
  Sparkles,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { UiLang, UserSessionInfo } from '@/lib/types';

interface ReviewItem {
  id: number;
  property_id: number;
  unit: string;
  unit_code?: string;
  region: string;
  ota: string;
  review_date: string;
  reviewer_name: string | null;
  reviewer_country?: string | null;
  overall_score: number | null;
  score_scale: number;
  comments: string | null;
  positive_text: string | null;
  negative_text: string | null;
  cleanliness?: number | null;
  location?: number | null;
  value_score?: number | null;
  accuracy?: number | null;
  host_reply: string | null;
  draft_reply: string | null;
  reply_status: string;
  isRecent?: boolean;
}

interface ScorecardItem {
  propertyId: number;
  code?: string;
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
  accuracy: number | null;
  alert: boolean;
}

interface ReviewActionItem {
  id: number;
  property_id: number;
  unit: string;
  category: string;
  title: string;
  detail: string | null;
  assignee: string;
  due_date: string | null;
  status: string;
  pushed_kb_id: number | null;
}

interface ReviewsResponse {
  summary: { total: number; unreplied: number; unrepliedRecent?: number; openActions: number };
  reviews: ReviewItem[];
  scorecards: ScorecardItem[];
  actions: ReviewActionItem[];
}

type ReviewSubTab = 'scoreboard' | 'inbox' | 'actions';
type PropertyReviewFilter = 'all' | 'ABB' | 'BKG' | 'unreplied';

function Dot({ color }: { color: 'green' | 'amber' | 'red' }) {
  const cls =
    color === 'green'
      ? 'bg-[var(--ok)]'
      : color === 'amber'
        ? 'bg-amber-400'
        : 'bg-[var(--danger)]';
  return <span className={`inline-block w-2 h-2 rounded-full shrink-0 ${cls}`} />;
}

function scoreColor(score: number | null, scale: number): 'green' | 'amber' | 'red' {
  if (score === null) return 'green';
  if (scale <= 5) return score >= 4.7 ? 'green' : score >= 4.3 ? 'amber' : 'red';
  return score >= 8.5 ? 'green' : score >= 7.5 ? 'amber' : 'red';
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
  const [subTab, setSubTab] = useState<ReviewSubTab>('scoreboard');
  const [selectedPropertyId, setSelectedPropertyId] = useState<number | null>(null);
  const [propFilter, setPropFilter] = useState<PropertyReviewFilter>('all');
  const [showOlderReviews, setShowOlderReviews] = useState(false);

  const [data, setData] = useState<ReviewsResponse | null>(null);
  const [selectedReview, setSelectedReview] = useState<ReviewItem | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Record<number, string>>({});
  const [addingAction, setAddingAction] = useState(false);
  const [actionDraft, setActionDraft] = useState({ propertyId: '', category: 'Maintenance', title: '' });
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const flash = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2400);
  }, []);

  const loadReviews = useCallback(async () => {
    try {
      const res = await fetch('/api/reports?view=reviews', { cache: 'no-store' });
      if (res.ok) {
        const json = (await res.json()) as ReviewsResponse;
        setData(json);
        if (!actionDraft.propertyId && json.scorecards.length) {
          setActionDraft((d) => ({ ...d, propertyId: String(json.scorecards[0].propertyId) }));
        }
      }
    } catch {
      // ignore transient error
    }
  }, [actionDraft.propertyId]);

  useEffect(() => {
    void loadReviews();
  }, [loadReviews, sseTick]);

  const recentUnreplied = useMemo(
    () => (data?.reviews || []).filter((r) => r.reply_status !== 'replied' && r.isRecent),
    [data]
  );
  const allUnreplied = useMemo(
    () => (data?.reviews || []).filter((r) => r.reply_status !== 'replied'),
    [data]
  );
  const displayedInbox = showOlderReviews ? allUnreplied : recentUnreplied;

  const selectedScorecard = useMemo(
    () => (data?.scorecards || []).find((s) => s.propertyId === selectedPropertyId) || null,
    [data, selectedPropertyId]
  );

  const propertyReviews = useMemo(() => {
    if (!data || selectedPropertyId === null) return [];
    return data.reviews.filter((r) => {
      if (r.property_id !== selectedPropertyId) return false;
      if (propFilter === 'ABB') return r.ota === 'ABB';
      if (propFilter === 'BKG') return r.ota === 'BKG';
      if (propFilter === 'unreplied') return r.reply_status !== 'replied';
      return true;
    });
  }, [data, selectedPropertyId, propFilter]);

  const propertyOpenActions = useMemo(() => {
    if (!data || selectedPropertyId === null) return [];
    return data.actions.filter((a) => a.property_id === selectedPropertyId && a.status !== 'done');
  }, [data, selectedPropertyId]);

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

  async function saveAction(payload: {
    actionId?: number;
    propertyId: number;
    category?: string;
    title: string;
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
        flash(payload.publishToKb ? 'Published to KB' : 'Saved');
        setAddingAction(false);
        setActionDraft((d) => ({ ...d, title: '' }));
        await loadReviews();
      }
    } finally {
      setBusy(false);
    }
  }

  function openPropertyDetail(propertyId: number) {
    setSelectedPropertyId(propertyId);
    setPropFilter('all');
    setActionDraft((d) => ({ ...d, propertyId: String(propertyId) }));
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--bg)]">
      {toast && (
        <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-[var(--text)] text-[var(--bg)] text-[13px] font-semibold shadow-lg">
          {toast}
        </div>
      )}

      {/* REVIEW DETAIL & AI REPLY MODAL */}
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
                <p className="text-[var(--text-secondary)]">No comment text</p>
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

      {/* TOP 1-ROW HEADER */}
      <div className="shrink-0 px-3 sm:px-5 pt-3 pb-2.5">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {subTab === 'scoreboard' && selectedScorecard ? (
              <button
                type="button"
                onClick={() => {
                  setSelectedPropertyId(null);
                  setAddingAction(false);
                }}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl bg-[var(--surface)] border border-[var(--border)] hover:border-[var(--accent)] text-[12.5px] font-semibold cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Score Board</span>
              </button>
            ) : (
              <div className="inline-flex p-0.5 rounded-xl bg-[var(--surface-2)] border border-[var(--border)]">
                {(
                  [
                    ['scoreboard', lang === 'ja' ? 'スコアボード' : 'Score Board'],
                    ['inbox', `${lang === 'ja' ? '未返信' : 'New'} (${recentUnreplied.length})`],
                    ['actions', `${lang === 'ja' ? 'アクション' : 'Actions'} (${data?.summary.openActions ?? 0})`],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => {
                      setSubTab(k);
                      if (k !== 'scoreboard') setSelectedPropertyId(null);
                    }}
                    className={`px-3 py-1 rounded-[10px] text-[12.5px] font-semibold cursor-pointer transition-all ${
                      subTab === k
                        ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm'
                        : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            {subTab === 'inbox' && allUnreplied.length > recentUnreplied.length && (
              <button
                type="button"
                onClick={() => setShowOlderReviews((v) => !v)}
                className="text-[12px] font-semibold text-[var(--accent)] cursor-pointer"
              >
                {showOlderReviews ? 'Last 30d' : `All (${allUnreplied.length})`}
              </button>
            )}

            {(subTab === 'actions' || (subTab === 'scoreboard' && selectedScorecard)) && (
              <button
                type="button"
                onClick={() => setAddingAction((v) => !v)}
                className="apple-btn apple-btn-primary !min-h-[32px] h-8 px-3 text-[12.5px]"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Action</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* MAIN CONTENT */}
      <div className="flex-1 min-h-0 px-3 sm:px-5 pb-4 overflow-y-auto">
        <div className="max-w-7xl mx-auto flex flex-col gap-3">
          {!data ? (
            <div className="py-16 text-center text-[13.5px] text-[var(--text-secondary)]">Loading...</div>
          ) : subTab === 'scoreboard' && !selectedScorecard ? (
            /* SCORE BOARD — JUST-FIT COLUMN WIDTH FROM THE LEFT */
            <div className="overflow-x-auto">
              <div className="inline-block rounded-3xl bg-[var(--surface)] border border-[var(--border)] overflow-hidden align-top">
                <table className="w-auto border-collapse text-left text-[13px]">
                  <thead>
                    <tr className="border-b border-[var(--border)] text-[11px] uppercase tracking-wider text-[var(--text-secondary)] bg-[var(--surface-2)]/60">
                      <th className="py-2.5 pl-4 pr-4 font-semibold whitespace-nowrap">Property</th>
                      <th className="py-2.5 px-3 font-semibold whitespace-nowrap">Region</th>
                      <th className="py-2.5 px-3 font-semibold whitespace-nowrap text-right">ABB</th>
                      <th className="py-2.5 px-3 font-semibold whitespace-nowrap text-right">BKG</th>
                      <th className="py-2.5 px-3 font-semibold whitespace-nowrap text-right">Reviews</th>
                      <th className="py-2.5 px-3 font-semibold whitespace-nowrap text-right">Unreplied</th>
                      <th className="py-2.5 px-3 font-semibold whitespace-nowrap text-right">Clean</th>
                      <th className="py-2.5 px-3 font-semibold whitespace-nowrap text-right">Location</th>
                      <th className="py-2.5 px-3 font-semibold whitespace-nowrap text-right">Value</th>
                      <th className="py-2.5 px-3 font-semibold whitespace-nowrap text-right">Accuracy</th>
                      <th className="py-2.5 pl-1 pr-3" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {data.scorecards.map((sc) => (
                      <tr
                        key={sc.propertyId}
                        onClick={() => openPropertyDetail(sc.propertyId)}
                        className="hover:bg-[var(--surface-hover)]/50 cursor-pointer transition-colors"
                      >
                        <td className="py-2.5 pl-4 pr-4 whitespace-nowrap">
                          <span className="inline-flex items-center gap-2 font-semibold" title={sc.unit}>
                            <Dot color={sc.alert ? 'amber' : 'green'} />
                            <span>{sc.unit}</span>
                          </span>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap text-[var(--text-secondary)]">{sc.region}</td>
                        <td className="py-2.5 px-3 whitespace-nowrap text-right tabular-nums font-bold">
                          {sc.abbScore !== null ? (
                            <span
                              className={sc.abbScore < 4.7 ? 'text-amber-400' : 'text-[var(--text)]'}
                              title={`${sc.abbCount} Airbnb reviews`}
                            >
                              {sc.abbScore.toFixed(2)}★
                            </span>
                          ) : (
                            <span className="text-[var(--text-secondary)]">—</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap text-right tabular-nums font-bold">
                          {sc.bkgScore !== null ? (
                            <span
                              className={sc.bkgScore < 8.5 ? 'text-amber-400' : 'text-[var(--text)]'}
                              title={`${sc.bkgCount} Booking.com reviews`}
                            >
                              {sc.bkgScore.toFixed(1)}
                            </span>
                          ) : (
                            <span className="text-[var(--text-secondary)]">—</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap text-right tabular-nums text-[var(--text-secondary)]">
                          {sc.totalReviews}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap text-right tabular-nums">
                          {sc.unreplied > 0 ? (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-400/20 text-amber-400">
                              {sc.unreplied}
                            </span>
                          ) : (
                            <span className="text-[var(--text-secondary)]">0</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap text-right tabular-nums text-[var(--text-secondary)]">
                          {sc.cleanliness !== null ? sc.cleanliness.toFixed(2) : '—'}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap text-right tabular-nums text-[var(--text-secondary)]">
                          {sc.location !== null ? sc.location.toFixed(2) : '—'}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap text-right tabular-nums text-[var(--text-secondary)]">
                          {sc.valueScore !== null ? sc.valueScore.toFixed(2) : '—'}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap text-right tabular-nums text-[var(--text-secondary)]">
                          {sc.accuracy !== null ? sc.accuracy.toFixed(2) : '—'}
                        </td>
                        <td className="py-2.5 pl-1 pr-3 text-[var(--text-secondary)]">
                          <ChevronRight className="w-3.5 h-3.5" />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : subTab === 'scoreboard' && selectedScorecard ? (
            /* PROPERTY OVERVIEW + DETAIL CARDS (NO "ACTIONED REVIEWS" CARD) */
            <div className="space-y-3">
              {/* Property Title Bar */}
              <div className="flex items-center gap-2.5">
                <Dot color={selectedScorecard.alert ? 'amber' : 'green'} />
                <h2 className="text-[18px] font-bold tracking-tight">{selectedScorecard.unit}</h2>
                <span className="text-[12px] font-medium text-[var(--text-secondary)]">
                  {selectedScorecard.region} · {selectedScorecard.totalReviews} reviews
                </span>
              </div>

              {/* Property Overview KPI Row (3 cards — Actioned Reviews card intentionally removed) */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] p-4 flex flex-col justify-between">
                  <div className="flex items-center justify-between">
                    <span className="text-[12px] font-semibold text-[var(--text-secondary)]">Airbnb</span>
                    <Dot color={scoreColor(selectedScorecard.abbScore, 5)} />
                  </div>
                  <div className="text-[26px] font-bold tabular-nums mt-1">
                    {selectedScorecard.abbScore !== null ? `${selectedScorecard.abbScore.toFixed(2)}★` : '—'}
                  </div>
                  <span className="text-[11.5px] text-[var(--text-secondary)] tabular-nums">
                    {selectedScorecard.abbCount} reviews
                  </span>
                </div>

                <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] p-4 flex flex-col justify-between">
                  <div className="flex items-center justify-between">
                    <span className="text-[12px] font-semibold text-[var(--text-secondary)]">Booking.com</span>
                    <Dot color={scoreColor(selectedScorecard.bkgScore, 10)} />
                  </div>
                  <div className="text-[26px] font-bold tabular-nums mt-1">
                    {selectedScorecard.bkgScore !== null ? selectedScorecard.bkgScore.toFixed(1) : '—'}
                  </div>
                  <span className="text-[11.5px] text-[var(--text-secondary)] tabular-nums">
                    {selectedScorecard.bkgCount} reviews
                  </span>
                </div>

                <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] p-4 flex flex-col justify-between gap-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[12px] font-semibold text-[var(--text-secondary)]">Sub-Scores</span>
                    <span className="text-[11px] font-semibold text-[var(--text-secondary)] tabular-nums">
                      {selectedScorecard.unreplied} unreplied
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[12.5px] tabular-nums">
                    <div className="flex justify-between">
                      <span className="text-[var(--text-secondary)]">Clean</span>
                      <strong>{selectedScorecard.cleanliness !== null ? selectedScorecard.cleanliness.toFixed(2) : '—'}</strong>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--text-secondary)]">Location</span>
                      <strong>{selectedScorecard.location !== null ? selectedScorecard.location.toFixed(2) : '—'}</strong>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--text-secondary)]">Value</span>
                      <strong>{selectedScorecard.valueScore !== null ? selectedScorecard.valueScore.toFixed(2) : '—'}</strong>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--text-secondary)]">Accuracy</span>
                      <strong>{selectedScorecard.accuracy !== null ? selectedScorecard.accuracy.toFixed(2) : '—'}</strong>
                    </div>
                  </div>
                </div>
              </div>

              {/* Optional Inline Add Action Form */}
              {addingAction && (
                <div className="rounded-3xl bg-[var(--surface)] border border-[var(--accent)]/45 p-4 space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <select
                      value={actionDraft.category}
                      onChange={(e) => setActionDraft({ ...actionDraft, category: e.target.value })}
                      className="apple-input h-9 px-3 text-[13px]"
                    >
                      {['Guide', 'Cleaning', 'Maintenance', 'Amenities', 'Listing'].map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={actionDraft.title}
                      onChange={(e) => setActionDraft({ ...actionDraft, title: e.target.value })}
                      placeholder="Action title"
                      className="apple-input sm:col-span-2 h-9 px-3 text-[13px]"
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setAddingAction(false)}
                      className="apple-btn !min-h-[32px] text-[12.5px]"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={busy || !actionDraft.title.trim()}
                      onClick={() =>
                        void saveAction({
                          propertyId: selectedScorecard.propertyId,
                          category: actionDraft.category,
                          title: actionDraft.title,
                          status: 'open',
                        })
                      }
                      className="apple-btn apple-btn-primary !min-h-[32px] text-[12.5px]"
                    >
                      Save
                    </button>
                  </div>
                </div>
              )}

              {/* Open Actions for this Property (if any) */}
              {propertyOpenActions.length > 0 && (
                <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] divide-y divide-[var(--border)] overflow-hidden">
                  {propertyOpenActions.map((act) => (
                    <div key={act.id} className="px-4 py-2.5 flex items-center justify-between gap-3">
                      <div className="min-w-0 flex items-center gap-2">
                        <Dot color="amber" />
                        <span className="text-[12px] font-semibold text-[var(--text-secondary)] shrink-0">
                          {act.category}
                        </span>
                        <span className="text-[13px] font-semibold truncate" title={act.title}>
                          {act.title}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void saveAction({
                              actionId: act.id,
                              propertyId: act.property_id,
                              title: act.title,
                              status: 'done',
                            })
                          }
                          className="apple-btn !min-h-[28px] h-7 px-2.5 text-[11.5px]"
                        >
                          Done
                        </button>
                        {!act.pushed_kb_id && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void saveAction({
                                actionId: act.id,
                                propertyId: act.property_id,
                                category: act.category,
                                title: act.title,
                                status: 'done',
                                publishToKb: true,
                              })
                            }
                            className="apple-btn !min-h-[28px] h-7 px-2.5 text-[11.5px] !text-[var(--accent)]"
                          >
                            <BookPlus className="w-3.5 h-3.5" />
                            <span>KB</span>
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Detail Cards Filter Row */}
              <div className="flex items-center justify-between gap-2 pt-1">
                <div className="inline-flex p-0.5 rounded-xl bg-[var(--surface-2)] border border-[var(--border)]">
                  {(
                    [
                      ['all', `All (${selectedScorecard.totalReviews})`],
                      ['ABB', `ABB (${selectedScorecard.abbCount})`],
                      ['BKG', `BKG (${selectedScorecard.bkgCount})`],
                      ['unreplied', `Unreplied (${selectedScorecard.unreplied})`],
                    ] as const
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setPropFilter(k)}
                      className={`px-2.5 py-1 rounded-[10px] text-[12px] font-semibold cursor-pointer ${
                        propFilter === k
                          ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm'
                          : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Property Review Detail Cards */}
              {propertyReviews.length === 0 ? (
                <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] py-12 text-center text-[13.5px] text-[var(--text-secondary)]">
                  No reviews in this filter
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {propertyReviews.map((rev) => {
                    const ratio = rev.overall_score ? rev.overall_score / rev.score_scale : 1;
                    const isReplied = rev.reply_status === 'replied';
                    return (
                      <div
                        key={rev.id}
                        onClick={() => setSelectedReview(rev)}
                        className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] hover:border-[var(--accent)]/60 p-4 space-y-2.5 cursor-pointer transition-colors flex flex-col justify-between"
                      >
                        <div className="space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className={`px-2 py-0.5 rounded-md text-[10.5px] font-bold shrink-0 ${
                                  rev.ota === 'ABB'
                                    ? 'bg-[#ef4444]/15 text-[#ef4444]'
                                    : 'bg-[#0ea5e9]/15 text-[#0ea5e9]'
                                }`}
                              >
                                {rev.ota}
                              </span>
                              <span
                                className="font-semibold text-[13px] truncate"
                                title={rev.reviewer_name || 'Guest'}
                              >
                                {rev.reviewer_name || 'Guest'}
                              </span>
                              <span className="text-[11.5px] text-[var(--text-secondary)] tabular-nums shrink-0">
                                {rev.review_date}
                              </span>
                            </div>
                            <span className="inline-flex items-center gap-1.5 font-bold tabular-nums text-[13.5px] shrink-0">
                              <Dot color={ratio >= 0.9 ? 'green' : ratio >= 0.75 ? 'amber' : 'red'} />
                              {rev.overall_score ?? '—'}/{rev.score_scale}
                            </span>
                          </div>

                          <div className="text-[13px] leading-relaxed space-y-1 line-clamp-4">
                            {rev.comments && <p>{rev.comments}</p>}
                            {rev.positive_text && (
                              <p className="text-[var(--ok)] text-[12.5px]">+ {rev.positive_text}</p>
                            )}
                            {rev.negative_text && (
                              <p className="text-amber-500 text-[12.5px]">− {rev.negative_text}</p>
                            )}
                            {!rev.comments && !rev.positive_text && !rev.negative_text && (
                              <p className="text-[var(--text-secondary)] italic">Rating only</p>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center justify-between pt-2 border-t border-[var(--border)]/60 text-[11.5px]">
                          <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
                            <Dot color={isReplied ? 'green' : 'amber'} />
                            <span>{isReplied ? 'Replied' : 'Needs reply'}</span>
                          </span>
                          <span className="text-[var(--accent)] font-semibold">
                            {isReplied ? 'View ›' : 'Reply ›'}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : subTab === 'inbox' ? (
            /* UNREPLIED REVIEWS INBOX */
            <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] divide-y divide-[var(--border)] overflow-hidden">
              {displayedInbox.length === 0 ? (
                <div className="py-14 text-center font-semibold text-[var(--ok)]">All replied</div>
              ) : (
                displayedInbox.slice(0, 50).map((rev) => {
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
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${
                            rev.ota === 'ABB'
                              ? 'bg-[#ef4444]/15 text-[#ef4444]'
                              : 'bg-[#0ea5e9]/15 text-[#0ea5e9]'
                          }`}
                        >
                          {rev.ota}
                        </span>
                        <span className="font-semibold text-[14px] truncate" title={rev.unit}>
                          {rev.unit}
                        </span>
                        <span className="text-[12px] text-[var(--text-secondary)] tabular-nums shrink-0">
                          {rev.review_date}
                        </span>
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
          ) : (
            /* ACTIONS LIST */
            <div className="space-y-3">
              {addingAction && (
                <div className="rounded-3xl bg-[var(--surface)] border border-[var(--accent)]/45 p-4 space-y-3">
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={actionDraft.propertyId}
                      onChange={(e) => setActionDraft({ ...actionDraft, propertyId: e.target.value })}
                      className="apple-input h-9 px-3 text-[13px]"
                    >
                      {data.scorecards.map((s) => (
                        <option key={s.propertyId} value={s.propertyId}>
                          {s.unit}
                        </option>
                      ))}
                    </select>
                    <select
                      value={actionDraft.category}
                      onChange={(e) => setActionDraft({ ...actionDraft, category: e.target.value })}
                      className="apple-input h-9 px-3 text-[13px]"
                    >
                      {['Guide', 'Cleaning', 'Maintenance', 'Amenities', 'Listing'].map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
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
                    <button
                      type="button"
                      onClick={() => setAddingAction(false)}
                      className="apple-btn !min-h-[32px] text-[12.5px]"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={busy || !actionDraft.title.trim()}
                      onClick={() =>
                        void saveAction({
                          propertyId: Number(actionDraft.propertyId),
                          category: actionDraft.category,
                          title: actionDraft.title,
                          status: 'open',
                        })
                      }
                      className="apple-btn apple-btn-primary !min-h-[32px] text-[12.5px]"
                    >
                      Save
                    </button>
                  </div>
                </div>
              )}

              <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] divide-y divide-[var(--border)] overflow-hidden">
                {data.actions.length === 0 ? (
                  <div className="py-12 text-center text-[13.5px] text-[var(--text-secondary)]">No actions yet</div>
                ) : (
                  data.actions.map((act) => (
                    <div key={act.id} className="px-4 py-3 flex items-center justify-between gap-3">
                      <div className="min-w-0 flex items-center gap-2.5">
                        <Dot color={act.status === 'done' ? 'green' : 'amber'} />
                        <span
                          title={`${act.unit} · ${act.title}`}
                          className={`font-semibold text-[13.5px] truncate ${
                            act.status === 'done' ? 'line-through opacity-50' : ''
                          }`}
                        >
                          {act.unit} · {act.title}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {act.status !== 'done' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void saveAction({
                                actionId: act.id,
                                propertyId: act.property_id,
                                title: act.title,
                                status: 'done',
                              })
                            }
                            className="apple-btn !min-h-[30px] h-7 px-2.5 text-[12px]"
                          >
                            Done
                          </button>
                        )}
                        {!act.pushed_kb_id && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void saveAction({
                                actionId: act.id,
                                propertyId: act.property_id,
                                category: act.category,
                                title: act.title,
                                status: 'done',
                                publishToKb: true,
                              })
                            }
                            className="apple-btn !min-h-[30px] h-7 px-2.5 text-[12px] !text-[var(--accent)]"
                          >
                            <BookPlus className="w-3.5 h-3.5" />
                            <span>KB</span>
                          </button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
