'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  Pencil,
  Save,
  Search,
  X,
} from 'lucide-react';
import type {
  HostGuestEditInput,
  HostRegisterListItem,
  HostRegisterListResult,
  HostRegisterSubmissionDetail,
} from '@/lib/services/checkin';

interface PropertyOption {
  id: number;
  name_en: string;
  name_ja?: string;
}

interface GuestRegisterViewProps {
  sseTick: number;
  onToast?: (msg: string) => void;
}

export function GuestRegisterView({ sseTick, onToast }: GuestRegisterViewProps) {
  const [properties, setProperties] = useState<PropertyOption[]>([]);
  const [propertyId, setPropertyId] = useState<string>('');
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'' | 'submitted' | 'verified'>('');
  const [searchInput, setSearchInput] = useState<string>('');
  const [debouncedQ, setDebouncedQ] = useState<string>('');
  const [page, setPage] = useState<number>(1);

  const [data, setData] = useState<HostRegisterListResult | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Detail Modal State
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<HostRegisterSubmissionDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState<boolean>(false);
  const [actionBusy, setActionBusy] = useState<boolean>(false);
  const [isEditing, setIsEditing] = useState<boolean>(false);
  const [editDrafts, setEditDrafts] = useState<Record<number, HostGuestEditInput>>({});
  const [zoomPassportUrl, setZoomPassportUrl] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  // Load accessible properties once
  useEffect(() => {
    let active = true;
    fetch('/api/properties', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((json: { properties?: PropertyOption[] } | PropertyOption[] | null) => {
        if (!active || !json) return;
        const list = Array.isArray(json) ? json : json.properties || [];
        setProperties(list);
      })
      .catch(() => {
        // Non-blocking
      });
    return () => {
      active = false;
    };
  }, []);

  // Debounce search input by 350ms; require >= 2 chars (or empty)
  useEffect(() => {
    const trimmed = searchInput.trim();
    const timer = setTimeout(() => {
      const next = trimmed.length >= 2 ? trimmed : '';
      setDebouncedQ((prev) => {
        if (prev !== next) setPage(1);
        return next;
      });
    }, 350);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const loadList = useCallback(async () => {
    if (abortRef.current) abortRef.current.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);
    try {
      const sp = new URLSearchParams();
      if (propertyId) sp.set('propertyId', propertyId);
      if (fromDate) sp.set('from', fromDate);
      if (toDate) sp.set('to', toDate);
      if (statusFilter) sp.set('status', statusFilter);
      if (debouncedQ) sp.set('q', debouncedQ);
      sp.set('page', String(page));
      sp.set('pageSize', '50');

      const res = await fetch(`/api/reports/checkin-register/list?${sp.toString()}`, {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error || 'Could not load guest register');
      }
      const json = (await res.json()) as HostRegisterListResult;
      setData(json);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setError(err instanceof Error ? err.message : 'Could not load guest register');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [propertyId, fromDate, toDate, statusFilter, debouncedQ, page]);

  useEffect(() => {
    void loadList();
    return () => {
      if (abortRef.current) abortRef.current.abort();
    };
  }, [loadList, sseTick]);

  const openDetail = async (submissionId: number) => {
    setSelectedId(submissionId);
    setDetail(null);
    setIsEditing(false);
    setEditDrafts({});
    setZoomPassportUrl(null);
    setDetailLoading(true);
    try {
      const res = await fetch(`/api/reports/checkin-register/${submissionId}`, { cache: 'no-store' });
      const json = (await res.json().catch(() => null)) as
        | (HostRegisterSubmissionDetail & { error?: string })
        | null;
      if (!res.ok || !json) {
        onToast?.(json?.error || 'Could not load guest details');
        setSelectedId(null);
        return;
      }
      setDetail(json);
    } catch {
      onToast?.('Could not load guest details');
      setSelectedId(null);
    } finally {
      setDetailLoading(false);
    }
  };

  const closeDetail = () => {
    setSelectedId(null);
    setDetail(null);
    setIsEditing(false);
    setEditDrafts({});
    setZoomPassportUrl(null);
  };

  const handleStartEdit = () => {
    if (!detail) return;
    const next: Record<number, HostGuestEditInput> = {};
    for (const g of detail.guests) {
      next[g.id] = {
        id: g.id,
        fullName: g.fullName,
        residency: g.residency,
        address: g.address,
        contact: g.contact,
      };
    }
    setEditDrafts(next);
    setIsEditing(true);
  };

  const updateEditDraft = (guestId: number, patch: Partial<HostGuestEditInput>) => {
    setEditDrafts((prev) => {
      const cur = prev[guestId];
      if (!cur) return prev;
      return { ...prev, [guestId]: { ...cur, ...patch } };
    });
  };

  const runSubmissionAction = async (
    action: 'verify' | 'update_guests',
    guests?: HostGuestEditInput[]
  ) => {
    if (!detail) return;
    setActionBusy(true);
    try {
      const res = await fetch(`/api/reports/checkin-register/${detail.submissionId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(action === 'update_guests' ? { action, guests } : { action }),
      });
      const json = (await res.json().catch(() => null)) as
        | (HostRegisterSubmissionDetail & { error?: string })
        | null;
      if (!res.ok || !json) {
        onToast?.(json?.error || 'Action failed');
        return;
      }
      setDetail(json);
      if (action === 'verify') onToast?.('Check-in verified');
      if (action === 'update_guests') {
        setIsEditing(false);
        setEditDrafts({});
        onToast?.('Guest details saved');
      }
      void loadList();
    } finally {
      setActionBusy(false);
    }
  };

  const csvHref = (() => {
    const sp = new URLSearchParams();
    if (propertyId) sp.set('propertyId', propertyId);
    if (fromDate) sp.set('from', fromDate);
    if (toDate) sp.set('to', toDate);
    if (statusFilter) sp.set('status', statusFilter);
    const qs = sp.toString();
    return qs ? `/api/reports/checkin-register?${qs}` : '/api/reports/checkin-register';
  })();

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="space-y-3">
      {/* Compact Filter Bar */}
      <div className="apple-card p-3 flex flex-wrap items-center gap-2">
        <select
          aria-label="Filter by property"
          value={propertyId}
          onChange={(e) => {
            setPropertyId(e.target.value);
            setPage(1);
          }}
          className="apple-input !min-h-[32px] h-8 px-2 text-xs max-w-[190px]"
        >
          <option value="">All Properties ({properties.length || 14})</option>
          {properties.map((p) => (
            <option key={p.id} value={String(p.id)}>
              {p.name_en}
            </option>
          ))}
        </select>

        <div className="flex items-center gap-1 text-xs">
          <input
            type="date"
            aria-label="Check-in from"
            value={fromDate}
            onChange={(e) => {
              setFromDate(e.target.value);
              setPage(1);
            }}
            className="apple-input !min-h-[32px] h-8 px-2 text-xs"
          />
          <span className="text-[var(--text-secondary)]">→</span>
          <input
            type="date"
            aria-label="Check-in to"
            value={toDate}
            onChange={(e) => {
              setToDate(e.target.value);
              setPage(1);
            }}
            className="apple-input !min-h-[32px] h-8 px-2 text-xs"
          />
        </div>

        <select
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value as '' | 'submitted' | 'verified');
            setPage(1);
          }}
          className="apple-input !min-h-[32px] h-8 px-2 text-xs"
        >
          <option value="">All Status</option>
          <option value="submitted">Submitted</option>
          <option value="verified">Verified</option>
        </select>

        <div className="relative flex-1 min-w-[160px] max-w-[260px]">
          <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-secondary)] pointer-events-none" />
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Name or Booking # (2+ chars)"
            className="apple-input !min-h-[32px] h-8 w-full pl-8 pr-2 text-xs"
          />
        </div>

        <a
          href={csvHref}
          download
          className="ml-auto inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-[#1B365D] text-white text-xs font-semibold hover:opacity-90 shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Download CSV</span>
        </a>
      </div>

      {data?.truncated && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
          Showing matches from the newest 10,000 records. Narrow by date or property to search older records.
        </div>
      )}

      {/* Compact Table */}
      <div className="apple-card overflow-hidden">
        {error ? (
          <div className="p-6 text-center text-xs text-red-600">{error}</div>
        ) : loading && !data ? (
          <div className="p-8 text-center text-xs text-[var(--text-secondary)]">Loading guest register…</div>
        ) : !data || data.items.length === 0 ? (
          <div className="p-8 text-center text-xs text-[var(--text-secondary)]">
            No check-in records match these filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[var(--border)] bg-[var(--surface-2)]/60 text-[11px] uppercase tracking-wider text-[var(--text-secondary)]">
                  <th className="py-2.5 px-3 font-semibold">Property</th>
                  <th className="py-2.5 px-3 font-semibold">Stay</th>
                  <th className="py-2.5 px-3 font-semibold">Booking #</th>
                  <th className="py-2.5 px-3 font-semibold">Guests</th>
                  <th className="py-2.5 px-3 font-semibold text-center">Passports</th>
                  <th className="py-2.5 px-3 font-semibold">Status</th>
                  <th className="py-2.5 px-3 font-semibold">Retain Until</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {data.items.map((row: HostRegisterListItem) => {
                  const isVerified = row.status === 'verified';
                  return (
                    <tr
                      key={row.submissionId}
                      onClick={() => void openDetail(row.submissionId)}
                      className="hover:bg-[var(--surface-2)]/70 cursor-pointer transition-colors"
                    >
                      <td
                        className="py-2.5 px-3 font-medium max-w-[180px] truncate"
                        title={row.propertyName}
                      >
                        {row.propertyName}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap tabular-nums text-[var(--text-secondary)]">
                        {row.checkinDate} → {row.checkoutDate}
                      </td>
                      <td className="py-2.5 px-3 font-mono whitespace-nowrap">{row.reservationNo}</td>
                      <td
                        className="py-2.5 px-3 max-w-[180px] truncate"
                        title={
                          row.guestCount > 1
                            ? `${row.leadGuestName} (+${row.guestCount - 1})`
                            : row.leadGuestName
                        }
                      >
                        <span className="font-medium">{row.leadGuestName}</span>
                        {row.guestCount > 1 && (
                          <span className="ml-1 text-[var(--text-secondary)]">(+{row.guestCount - 1})</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-center tabular-nums">
                        {row.passportsRequired > 0
                          ? `${row.passportsUploaded}/${row.passportsRequired}`
                          : '—'}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5 font-semibold">
                          <span
                            className={`w-2 h-2 rounded-full ${
                              isVerified ? 'bg-emerald-500' : 'bg-amber-400'
                            }`}
                          />
                          <span>{isVerified ? 'Verified' : 'Submitted'}</span>
                        </span>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap tabular-nums text-[var(--text-secondary)]">
                        {row.retainUntil}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination Footer */}
        {data && data.total > 0 && (
          <div className="flex items-center justify-between px-3 py-2 border-t border-[var(--border)] text-xs text-[var(--text-secondary)]">
            <span className="tabular-nums">
              {data.total} record{data.total === 1 ? '' : 's'} · Page {data.page} of {totalPages}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={data.page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="apple-btn !min-h-[28px] h-7 px-2 text-xs disabled:opacity-40"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                Prev
              </button>
              <button
                type="button"
                disabled={data.page >= totalPages || loading}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="apple-btn !min-h-[28px] h-7 px-2 text-xs disabled:opacity-40"
              >
                Next
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Progressive-Disclosure Detail & Passport Modal */}
      {selectedId !== null && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onClick={closeDetail}
        >
          <div
            className="relative w-full max-w-2xl max-h-[88dvh] overflow-y-auto rounded-2xl p-5 shadow-2xl border bg-white dark:bg-[#1c1c1e] text-slate-900 dark:text-slate-100"
            style={{ borderColor: 'var(--border-subtle)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-[var(--border)]">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold truncate">
                  {detail ? `${detail.propertyName} · ${detail.reservationNo}` : 'Guest Check-In Register'}
                </h3>
                {detail && (
                  <p className="text-xs text-[var(--text-secondary)] tabular-nums">
                    {detail.checkinDate} → {detail.checkoutDate} · Retain until {detail.retainUntil}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={closeDetail}
                aria-label="Close"
                className="p-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {detailLoading || !detail ? (
              <div className="py-10 text-center text-xs text-[var(--text-secondary)]">Loading guest details…</div>
            ) : (
              <div className="mt-4 space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
                  <div className="text-[var(--text-secondary)]">
                    v{detail.version} · {detail.reportedGuestCount} guest(s) · Submitted{' '}
                    {detail.submittedAt.slice(0, 16).replace('T', ' ')} UTC
                  </div>

                  <div className="flex items-center gap-2">
                    {detail.canEdit &&
                      (isEditing ? (
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => {
                            const payload = detail.guests.map(
                              (g) =>
                                editDrafts[g.id] || {
                                  id: g.id,
                                  fullName: g.fullName,
                                  residency: g.residency,
                                  address: g.address,
                                  contact: g.contact,
                                }
                            );
                            void runSubmissionAction('update_guests', payload);
                          }}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#1B365D] text-white text-xs font-semibold hover:opacity-90 cursor-pointer disabled:opacity-50"
                        >
                          <Save className="w-3.5 h-3.5" />
                          <span>Save</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={handleStartEdit}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-black/15 dark:border-white/20 text-xs font-semibold hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer disabled:opacity-50"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          <span>Edit</span>
                        </button>
                      ))}

                    {detail.status !== 'verified' ? (
                      <button
                        type="button"
                        disabled={actionBusy || isEditing}
                        onClick={() => void runSubmissionAction('verify')}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 cursor-pointer disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Verify</span>
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-xs font-semibold">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Verified</span>
                      </span>
                    )}
                  </div>
                </div>

                {/* Guest Cards */}
                <div className="space-y-2.5">
                  {detail.guests.map((g) => {
                    const passportBase = `/api/reports/checkin-register/${detail.submissionId}/passport/${g.id}`;
                    const isImage = Boolean(g.passportMime && g.passportMime.startsWith('image/'));
                    const draft = editDrafts[g.id];
                    return (
                      <div
                        key={g.id}
                        className="rounded-xl border p-3 text-xs space-y-1.5 bg-slate-50 dark:bg-[#26262a]"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        {isEditing && draft ? (
                          <div className="space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-sm">#{g.guestIndex}</span>
                              <select
                                value={draft.residency}
                                onChange={(e) =>
                                  updateEditDraft(g.id, {
                                    residency: e.target.value as 'jp_resident' | 'non_resident',
                                  })
                                }
                                className="px-2 py-1 rounded-lg border text-xs bg-white dark:bg-[#1c1c1e] text-slate-900 dark:text-slate-100"
                                style={{ borderColor: 'var(--border-subtle)' }}
                              >
                                <option value="jp_resident">Japan Resident</option>
                                <option value="non_resident">Overseas</option>
                              </select>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              <label className="block space-y-1">
                                <span className="font-semibold text-[var(--text-secondary)]">Full Name</span>
                                <input
                                  type="text"
                                  value={draft.fullName}
                                  onChange={(e) => updateEditDraft(g.id, { fullName: e.target.value })}
                                  className="w-full px-2.5 py-1.5 rounded-lg border text-xs bg-white dark:bg-[#1c1c1e] text-slate-900 dark:text-slate-100"
                                  style={{ borderColor: 'var(--border-subtle)' }}
                                />
                              </label>
                              <label className="block space-y-1">
                                <span className="font-semibold text-[var(--text-secondary)]">Contact</span>
                                <input
                                  type="text"
                                  value={draft.contact}
                                  onChange={(e) => updateEditDraft(g.id, { contact: e.target.value })}
                                  className="w-full px-2.5 py-1.5 rounded-lg border text-xs bg-white dark:bg-[#1c1c1e] text-slate-900 dark:text-slate-100"
                                  style={{ borderColor: 'var(--border-subtle)' }}
                                />
                              </label>
                            </div>
                            <label className="block space-y-1">
                              <span className="font-semibold text-[var(--text-secondary)]">Address</span>
                              <input
                                type="text"
                                value={draft.address}
                                onChange={(e) => updateEditDraft(g.id, { address: e.target.value })}
                                className="w-full px-2.5 py-1.5 rounded-lg border text-xs bg-white dark:bg-[#1c1c1e] text-slate-900 dark:text-slate-100"
                                style={{ borderColor: 'var(--border-subtle)' }}
                              />
                            </label>
                          </div>
                        ) : (
                          <>
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-sm">
                                #{g.guestIndex} · {g.fullName}
                              </span>
                              <span className="px-2 py-0.5 rounded bg-black/5 dark:bg-white/10 text-[11px]">
                                {g.residency === 'jp_resident' ? 'Japan Resident' : 'Overseas'}
                                {g.nationality ? ` · ${g.nationality}` : ''}
                              </span>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 text-[var(--text-secondary)]">
                              <div>
                                <strong className="text-current">Address:</strong> {g.address}
                              </div>
                              <div>
                                <strong className="text-current">Contact:</strong> {g.contact}
                              </div>
                              {g.passportNo && (
                                <div>
                                  <strong className="text-current">Passport:</strong>{' '}
                                  <span className="font-mono text-current">{g.passportNo}</span>
                                </div>
                              )}
                            </div>
                          </>
                        )}

                        {g.hasPassportFile && (
                          <div className="pt-1.5 flex items-center gap-3">
                            {isImage ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => setZoomPassportUrl(passportBase)}
                                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-black/15 dark:border-white/20 font-semibold hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                                >
                                  <ExternalLink className="w-3.5 h-3.5" />
                                  <span>Preview Passport Photo</span>
                                </button>
                                <a
                                  href={`${passportBase}?download=1`}
                                  download
                                  className="inline-flex items-center gap-1 text-[11px] underline text-[var(--text-secondary)]"
                                >
                                  <Download className="w-3 h-3" />
                                  <span>Download</span>
                                </a>
                              </>
                            ) : (
                              <a
                                href={`${passportBase}?download=1`}
                                download
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-black/15 dark:border-white/20 font-semibold hover:bg-black/5 dark:hover:bg-white/10"
                              >
                                <FileText className="w-3.5 h-3.5" />
                                <span>Download Passport PDF</span>
                              </a>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Inline Image Zoom Viewer (Images only; PDFs never rendered inline) */}
            {zoomPassportUrl && (
              <div
                className="fixed inset-0 z-60 flex items-center justify-center bg-black/80 p-4"
                onClick={() => setZoomPassportUrl(null)}
              >
                <div className="relative max-w-3xl max-h-[90dvh]" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    onClick={() => setZoomPassportUrl(null)}
                    aria-label="Close preview"
                    className="absolute -top-3 -right-3 h-8 w-8 rounded-full bg-white text-black flex items-center justify-center shadow-lg cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={zoomPassportUrl}
                    alt="Passport scan"
                    className="max-h-[85dvh] max-w-full rounded-xl object-contain bg-white"
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
