'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileText,
  MessageSquare,
  Pencil,
  Save,
  Search,
  X,
} from 'lucide-react';
import type { HostGuestEditInput } from '@/lib/services/checkin';
import type {
  RegisterCheckinStatus,
  RegisterListItem,
  RegisterListResult,
  RegisterMessageItem,
  RegisterRecordDetail,
  RegisterScope,
} from '@/lib/services/register';

interface PropertyOption {
  id: number;
  name_en: string;
  name_ja?: string;
}

interface GuestRegisterViewProps {
  isOwner: boolean;
  sseTick: number;
  onToast?: (msg: string) => void;
}

function fmtYen(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return `¥${Math.round(n).toLocaleString('en-US')}`;
}

function checkinBadgeMeta(status: RegisterCheckinStatus): { dot: string; label: string; textClass: string } {
  switch (status) {
    case 'verified':
      return { dot: 'bg-emerald-500', label: 'Verified', textClass: '' };
    case 'submitted':
      return { dot: 'bg-amber-400', label: 'Submitted', textClass: '' };
    case 'purged':
      return { dot: 'bg-slate-400', label: 'Purged', textClass: 'text-[var(--text-secondary)]' };
    default:
      return { dot: 'bg-slate-300 dark:bg-slate-600', label: 'No Check-In', textClass: 'text-[var(--text-secondary)]' };
  }
}

export function GuestRegisterView({ isOwner, sseTick, onToast }: GuestRegisterViewProps) {
  const [properties, setProperties] = useState<PropertyOption[]>([]);
  const [scope, setScope] = useState<RegisterScope>('all');
  const [propertyId, setPropertyId] = useState<string>('');
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');
  const [checkinFilter, setCheckinFilter] = useState<'all' | RegisterCheckinStatus>('all');
  const [searchInput, setSearchInput] = useState<string>('');
  const [debouncedQ, setDebouncedQ] = useState<string>('');
  const [page, setPage] = useState<number>(1);

  const [data, setData] = useState<RegisterListResult | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Detail Modal State
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [detail, setDetail] = useState<RegisterRecordDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState<boolean>(false);
  const [modalTab, setModalTab] = useState<'details' | 'messages'>('details');
  const [messages, setMessages] = useState<RegisterMessageItem[] | null>(null);
  const [messagesLoading, setMessagesLoading] = useState<boolean>(false);

  const [actionBusy, setActionBusy] = useState<boolean>(false);
  const [copiedLink, setCopiedLink] = useState<boolean>(false);
  const [isEditing, setIsEditing] = useState<boolean>(false);
  const [editDrafts, setEditDrafts] = useState<Record<number, HostGuestEditInput>>({});
  const [zoomPassportUrl, setZoomPassportUrl] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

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

  // Debounce search 350ms, require >= 2 chars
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
      sp.set('scope', scope);
      if (propertyId) sp.set('propertyId', propertyId);
      if (fromDate) sp.set('from', fromDate);
      if (toDate) sp.set('to', toDate);
      if (checkinFilter !== 'all') sp.set('checkinStatus', checkinFilter);
      if (debouncedQ) sp.set('q', debouncedQ);
      sp.set('page', String(page));
      sp.set('pageSize', '50');

      const res = await fetch(`/api/reports/checkin-register/list?${sp.toString()}`, {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error || 'Could not load register');
      }
      const json = (await res.json()) as RegisterListResult;
      setData(json);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setError(err instanceof Error ? err.message : 'Could not load register');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [scope, propertyId, fromDate, toDate, checkinFilter, debouncedQ, page]);

  useEffect(() => {
    void loadList();
    return () => {
      if (abortRef.current) abortRef.current.abort();
    };
  }, [loadList, sseTick]);

  const activeKeyRef = useRef<string | null>(null);
  const detailAbortRef = useRef<AbortController | null>(null);
  const messagesAbortRef = useRef<AbortController | null>(null);

  const openDetail = async (recordKey: string) => {
    detailAbortRef.current?.abort();
    messagesAbortRef.current?.abort();
    const ac = new AbortController();
    detailAbortRef.current = ac;
    activeKeyRef.current = recordKey;
    setSelectedKey(recordKey);
    setDetail(null);
    setModalTab('details');
    setMessages(null);
    setMessagesLoading(false);
    setIsEditing(false);
    setEditDrafts({});
    setZoomPassportUrl(null);
    setCopiedLink(false);
    setDetailLoading(true);
    try {
      const res = await fetch(`/api/reports/checkin-register/record?key=${encodeURIComponent(recordKey)}`, {
        cache: 'no-store',
        signal: ac.signal,
      });
      const json = (await res.json().catch(() => null)) as (RegisterRecordDetail & { error?: string }) | null;
      if (activeKeyRef.current !== recordKey) return;
      if (!res.ok || !json) {
        onToast?.(json?.error || 'Could not load reservation details');
        activeKeyRef.current = null;
        setSelectedKey(null);
        return;
      }
      setDetail(json);
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      if (activeKeyRef.current !== recordKey) return;
      onToast?.('Could not load reservation details');
      activeKeyRef.current = null;
      setSelectedKey(null);
    } finally {
      if (activeKeyRef.current === recordKey) {
        setDetailLoading(false);
      }
    }
  };

  const closeDetail = () => {
    detailAbortRef.current?.abort();
    messagesAbortRef.current?.abort();
    activeKeyRef.current = null;
    setSelectedKey(null);
    setDetail(null);
    setMessages(null);
    setMessagesLoading(false);
    setDetailLoading(false);
    setIsEditing(false);
    setEditDrafts({});
    setZoomPassportUrl(null);
  };

  const loadMessages = async (reservationId: number) => {
    if (messages !== null || messagesLoading) return;
    const reqKey = activeKeyRef.current;
    messagesAbortRef.current?.abort();
    const ac = new AbortController();
    messagesAbortRef.current = ac;
    setMessagesLoading(true);
    try {
      const res = await fetch(`/api/reports/checkin-register/record/messages?reservationId=${reservationId}`, {
        cache: 'no-store',
        signal: ac.signal,
      });
      const json = (await res.json().catch(() => null)) as { messages?: RegisterMessageItem[]; error?: string } | null;
      if (activeKeyRef.current !== reqKey) return;
      if (!res.ok || !json?.messages) {
        onToast?.(json?.error || 'Could not load messages');
        setMessages([]);
        return;
      }
      setMessages(json.messages);
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      if (activeKeyRef.current !== reqKey) return;
      onToast?.('Could not load messages');
      setMessages([]);
    } finally {
      if (activeKeyRef.current === reqKey) {
        setMessagesLoading(false);
      }
    }
  };

  const handleStartEdit = () => {
    if (!detail?.checkin) return;
    const next: Record<number, HostGuestEditInput> = {};
    for (const g of detail.checkin.guests) {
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

  const runSubmissionAction = async (action: 'verify' | 'update_guests', guests?: HostGuestEditInput[]) => {
    if (!detail?.checkin || !selectedKey) return;
    const reqKey = selectedKey;
    setActionBusy(true);
    try {
      const res = await fetch(`/api/reports/checkin-register/${detail.checkin.submissionId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(action === 'update_guests' ? { action, guests } : { action }),
      });
      const json = (await res.json().catch(() => null)) as { error?: string } | null;
      if (activeKeyRef.current !== reqKey) return;
      if (!res.ok) {
        onToast?.(json?.error || 'Action failed');
        return;
      }
      if (action === 'verify') onToast?.('Check-in verified');
      if (action === 'update_guests') {
        setIsEditing(false);
        setEditDrafts({});
        onToast?.('Guest details saved');
      }
      // Refresh detail & list
      const refreshed = await fetch(`/api/reports/checkin-register/record?key=${encodeURIComponent(reqKey)}`, {
        cache: 'no-store',
      });
      if (activeKeyRef.current !== reqKey) return;
      if (refreshed.ok) {
        const refreshedJson = (await refreshed.json()) as RegisterRecordDetail;
        if (activeKeyRef.current === reqKey) {
          setDetail(refreshedJson);
        }
      }
      void loadList();
    } finally {
      if (activeKeyRef.current === reqKey) {
        setActionBusy(false);
      }
    }
  };

  const handleCopyCheckinLink = async () => {
    if (!detail?.reservationId) return;
    setActionBusy(true);
    try {
      const res = await fetch(`/api/reservations/${detail.reservationId}/checkin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'generate_link' }),
      });
      const json = (await res.json().catch(() => null)) as { checkinUrl?: string; error?: string } | null;
      if (!res.ok || !json?.checkinUrl) {
        onToast?.(json?.error || 'Could not generate check-in link');
        return;
      }
      await navigator.clipboard.writeText(json.checkinUrl);
      setCopiedLink(true);
      onToast?.('Copied check-in link');
      setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      onToast?.('Copy failed');
    } finally {
      setActionBusy(false);
    }
  };

  const csvHref = (() => {
    const sp = new URLSearchParams();
    if (propertyId) sp.set('propertyId', propertyId);
    if (fromDate) sp.set('from', fromDate);
    if (toDate) sp.set('to', toDate);
    if (checkinFilter === 'submitted' || checkinFilter === 'verified') {
      sp.set('status', checkinFilter);
    }
    const qs = sp.toString();
    return qs ? `/api/reports/checkin-register?${qs}` : '/api/reports/checkin-register';
  })();

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="space-y-3">
      {/* Compact Filter Bar */}
      <div className="apple-card p-3 flex flex-wrap items-center gap-2">
        <div className="inline-flex p-0.5 rounded-lg bg-[var(--surface-2)] border border-[var(--border)]">
          {(['all', 'past'] as const).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => {
                setScope(s);
                setPage(1);
              }}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold cursor-pointer ${
                scope === s ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm' : 'text-[var(--text-secondary)]'
              }`}
            >
              {s === 'all' ? 'All' : 'Past'}
            </button>
          ))}
        </div>

        <select
          aria-label="Filter by property"
          value={propertyId}
          onChange={(e) => {
            setPropertyId(e.target.value);
            setPage(1);
          }}
          className="apple-input !min-h-[32px] h-8 px-2 text-xs max-w-[180px]"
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
          aria-label="Filter by check-in status"
          value={checkinFilter}
          onChange={(e) => {
            setCheckinFilter(e.target.value as 'all' | RegisterCheckinStatus);
            setPage(1);
          }}
          className="apple-input !min-h-[32px] h-8 px-2 text-xs"
        >
          <option value="all">All Check-In</option>
          <option value="verified">Verified</option>
          <option value="submitted">Submitted</option>
          <option value="none">No Check-In</option>
          <option value="purged">Purged (3yr+)</option>
        </select>

        <div className="relative flex-1 min-w-[170px] max-w-[260px]">
          <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-secondary)] pointer-events-none" />
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Name, Booking #, Email, Phone"
            className="apple-input !min-h-[32px] h-8 w-full pl-8 pr-2 text-xs"
          />
        </div>

        <a
          href={csvHref}
          download
          title="Download statutory Ryokan-gyo guest register CSV (submitted/verified check-ins only)"
          className="ml-auto inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-[#1B365D] text-white text-xs font-semibold hover:opacity-90 shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Statutory CSV</span>
        </a>
      </div>

      {data?.truncated && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
          Showing encrypted check-in matches from the newest 10,000 submissions. Narrow by date or property to search older records.
        </div>
      )}

      {/* Compact 1-Screen Table */}
      <div className="apple-card overflow-hidden">
        {error ? (
          <div className="p-6 text-center text-xs text-red-600">{error}</div>
        ) : loading && !data ? (
          <div className="p-8 text-center text-xs text-[var(--text-secondary)]">Loading register…</div>
        ) : !data || data.items.length === 0 ? (
          <div className="p-8 text-center text-xs text-[var(--text-secondary)]">
            No reservations match these filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[var(--border)] bg-[var(--surface-2)]/60 text-[11px] uppercase tracking-wider text-[var(--text-secondary)]">
                  <th className="py-2.5 px-3 font-semibold">Property</th>
                  <th className="py-2.5 px-3 font-semibold">Stay</th>
                  <th className="py-2.5 px-3 font-semibold">Booking #</th>
                  <th className="py-2.5 px-3 font-semibold">Guest</th>
                  <th className="py-2.5 px-3 font-semibold">Check-In</th>
                  <th className="py-2.5 px-3 font-semibold text-center hidden sm:table-cell">Passports</th>
                  {isOwner && <th className="py-2.5 px-3 font-semibold text-right hidden sm:table-cell">Revenue</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {data.items.map((row: RegisterListItem) => {
                  const badge = checkinBadgeMeta(row.checkinStatus);
                  return (
                    <tr
                      key={row.recordKey}
                      onClick={() => void openDetail(row.recordKey)}
                      className="hover:bg-[var(--surface-2)]/70 cursor-pointer transition-colors"
                    >
                      <td className="py-2.5 px-3 font-medium max-w-[165px] truncate" title={row.propertyName}>
                        {row.propertyName}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap tabular-nums text-[var(--text-secondary)]">
                        {row.checkinDate} → {row.checkoutDate}{' '}
                        <span className="text-[11px]">({row.nights}n)</span>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        {row.ota && (
                          <span className="mr-1.5 px-1.5 py-0.5 rounded bg-[var(--surface-2)] text-[10px] font-semibold text-[var(--text-secondary)]">
                            {row.ota}
                          </span>
                        )}
                        <span className="font-mono">{row.reservationNo}</span>
                      </td>
                      <td className="py-2.5 px-3 max-w-[180px] truncate" title={row.guestName}>
                        <span className="font-medium">{row.guestName}</span>
                        <span className="ml-1 text-[11px] text-[var(--text-secondary)]">
                          ({row.guestCount})
                        </span>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span className={`inline-flex items-center gap-1.5 font-semibold ${badge.textClass}`}>
                          <span className={`w-2 h-2 rounded-full ${badge.dot}`} />
                          <span>{badge.label}</span>
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-center tabular-nums hidden sm:table-cell">
                        {row.submissionId && row.passportsRequired > 0
                          ? `${row.passportsUploaded}/${row.passportsRequired}`
                          : '—'}
                      </td>
                      {isOwner && (
                        <td className="py-2.5 px-3 text-right tabular-nums whitespace-nowrap hidden sm:table-cell">
                          {fmtYen(row.payout)}
                        </td>
                      )}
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
              {data.total} reservation{data.total === 1 ? '' : 's'} · Page {data.page} of {totalPages}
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

      {/* Progressive-Disclosure Reservation & Check-In Modal */}
      {selectedKey !== null && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onClick={closeDetail}
        >
          <div
            className="relative w-full max-w-3xl max-h-[88dvh] overflow-y-auto rounded-2xl p-5 shadow-2xl border bg-white dark:bg-[#1c1c1e] text-slate-900 dark:text-slate-100"
            style={{ borderColor: 'var(--border-subtle)' }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-[var(--border)]">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold truncate">
                  {detail ? `${detail.propertyName} · ${detail.reservationNo}` : 'Reservation & Check-In Details'}
                </h3>
                {detail && (
                  <p className="text-xs text-[var(--text-secondary)] tabular-nums">
                    {detail.checkinDate} → {detail.checkoutDate} ({detail.nights}n)
                    {detail.ota ? ` · ${detail.ota}` : ''}
                    {detail.cleanStatus ? ` · Clean: ${detail.cleanStatus}` : ''}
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
              <div className="py-10 text-center text-xs text-[var(--text-secondary)]">Loading details…</div>
            ) : (
              <div className="mt-3 space-y-4">
                {/* Inner Tabs when reservation exists */}
                {detail.reservationId !== null && (
                  <div className="inline-flex p-0.5 rounded-lg bg-slate-100 dark:bg-[#26262a] border border-[var(--border)] text-xs">
                    <button
                      type="button"
                      onClick={() => setModalTab('details')}
                      className={`px-3 py-1 rounded-md font-semibold cursor-pointer ${
                        modalTab === 'details'
                          ? 'bg-white dark:bg-[#1c1c1e] shadow-sm'
                          : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      Details &amp; Check-In
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setModalTab('messages');
                        if (detail.reservationId) void loadMessages(detail.reservationId);
                      }}
                      className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md font-semibold cursor-pointer ${
                        modalTab === 'messages'
                          ? 'bg-white dark:bg-[#1c1c1e] shadow-sm'
                          : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      <span>Messages ({detail.messageCount})</span>
                    </button>
                  </div>
                )}

                {modalTab === 'messages' ? (
                  <div className="space-y-2">
                    {messagesLoading ? (
                      <div className="py-8 text-center text-xs text-[var(--text-secondary)]">Loading messages…</div>
                    ) : !messages || messages.length === 0 ? (
                      <div className="py-8 text-center text-xs text-[var(--text-secondary)]">
                        No messages recorded for this reservation.
                      </div>
                    ) : (
                      messages.map((m) => {
                        const isHost = m.direction === 'host';
                        return (
                          <div
                            key={m.id}
                            className={`rounded-xl border p-3 text-xs space-y-1 ${
                              isHost
                                ? 'bg-slate-50 dark:bg-[#26262a] ml-6'
                                : 'bg-blue-50/60 dark:bg-blue-950/30 mr-6'
                            }`}
                            style={{ borderColor: 'var(--border-subtle)' }}
                          >
                            <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                              <span className="font-semibold">{isHost ? 'Host' : 'Guest'}</span>
                              <span className="tabular-nums">{m.sentAt.slice(0, 16).replace('T', ' ')}</span>
                            </div>
                            <p className="whitespace-pre-wrap break-words leading-relaxed">{m.bodyOriginal}</p>
                            {m.bodyEn && m.bodyEn !== m.bodyOriginal && (
                              <p className="pt-1 border-t border-[var(--border)] text-[11px] text-[var(--text-secondary)] whitespace-pre-wrap break-words">
                                EN: {m.bodyEn}
                              </p>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                ) : (
                  <div className="space-y-4">
                    {/* 1. Reservation Details Card */}
                    {detail.reservationId !== null && (
                      <div
                        className="rounded-xl border p-3.5 text-xs space-y-3 bg-slate-50 dark:bg-[#26262a]"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        <div className="font-semibold text-[11px] uppercase tracking-wider text-[var(--text-secondary)]">
                          Reservation Details
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5">
                          <div>
                            <strong className="text-[var(--text-secondary)]">Guest:</strong> {detail.guestName}
                            {detail.guestLang ? ` (${detail.guestLang.toUpperCase()})` : ''}
                          </div>
                          <div>
                            <strong className="text-[var(--text-secondary)]">Guests:</strong>{' '}
                            {detail.adults ?? 0}A / {detail.children ?? 0}C / {detail.infants ?? 0}I
                            {detail.actTtl ? ` (Act: ${detail.actTtl})` : ''}
                          </div>
                          <div>
                            <strong className="text-[var(--text-secondary)]">Email:</strong> {detail.email || '—'}
                          </div>
                          <div>
                            <strong className="text-[var(--text-secondary)]">Phone:</strong> {detail.phone || '—'}
                          </div>
                          {detail.country && (
                            <div>
                              <strong className="text-[var(--text-secondary)]">Country:</strong> {detail.country}
                            </div>
                          )}
                          <div>
                            <strong className="text-[var(--text-secondary)]">Status:</strong>{' '}
                            {detail.reservationStatus}
                            {detail.beds24Ref ? ` · Ref ${detail.beds24Ref}` : ''}
                          </div>
                        </div>

                        {/* Owner-only Financials */}
                        {isOwner && detail.financials && (
                          <div className="pt-2.5 border-t border-[var(--border)] grid grid-cols-2 sm:grid-cols-4 gap-2">
                            <div>
                              <div className="text-[10px] uppercase text-[var(--text-secondary)]">Payout</div>
                              <div className="font-semibold tabular-nums">{fmtYen(detail.financials.payout)}</div>
                            </div>
                            <div>
                              <div className="text-[10px] uppercase text-[var(--text-secondary)]">Subtotal</div>
                              <div className="font-semibold tabular-nums">{fmtYen(detail.financials.subtotal)}</div>
                            </div>
                            <div>
                              <div className="text-[10px] uppercase text-[var(--text-secondary)]">Clean Fee</div>
                              <div className="font-semibold tabular-nums">
                                {fmtYen(detail.financials.cleaningFee)}
                              </div>
                            </div>
                            <div>
                              <div className="text-[10px] uppercase text-[var(--text-secondary)]">Margin</div>
                              <div className="font-semibold tabular-nums">{fmtYen(detail.financials.margin)}</div>
                            </div>
                          </div>
                        )}

                        {/* Notes & Reminder */}
                        {(detail.manualNotes || detail.actNote || detail.reminderAtJst) && (
                          <div className="pt-2.5 border-t border-[var(--border)] space-y-1">
                            {detail.manualNotes && (
                              <div>
                                <strong className="text-[var(--text-secondary)]">Note:</strong>{' '}
                                <span className="whitespace-pre-wrap break-words">{detail.manualNotes}</span>
                              </div>
                            )}
                            {detail.actNote && (
                              <div>
                                <strong className="text-[var(--text-secondary)]">Guest Count Note:</strong>{' '}
                                {detail.actNote}
                              </div>
                            )}
                            {detail.reminderAtJst && (
                              <div>
                                <strong className="text-[var(--text-secondary)]">Reminder (JST):</strong>{' '}
                                {detail.reminderAtJst.replace('T', ' ')}
                                {detail.reminderSentAt ? ' · Sent' : ''}
                              </div>
                            )}
                          </div>
                        )}

                        {/* Stage History */}
                        {detail.stages.length > 0 && (
                          <div className="pt-2.5 border-t border-[var(--border)] flex flex-wrap gap-1.5">
                            {detail.stages.map((st) => (
                              <span
                                key={st.stageKey}
                                title={st.sentAt ? `Sent: ${st.sentAt}` : st.state}
                                className={`px-2 py-0.5 rounded text-[11px] font-medium ${
                                  st.state === 'Y_Sent'
                                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                    : 'bg-black/5 dark:bg-white/10 text-[var(--text-secondary)]'
                                }`}
                              >
                                {st.stageKey}: {st.state === 'Y_Sent' ? 'Sent' : st.state}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {/* 2. Online Check-In & Passport Section */}
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
                        <div className="font-semibold text-[11px] uppercase tracking-wider text-[var(--text-secondary)]">
                          Online Check-In &amp; Passports
                          {detail.checkin && (
                            <span className="ml-2 normal-case font-normal">
                              v{detail.checkin.version} · Retain until {detail.checkin.retainUntil}
                            </span>
                          )}
                        </div>

                        {detail.checkin && (
                          <div className="flex items-center gap-2">
                            {detail.checkin.canEdit &&
                              (isEditing ? (
                                <button
                                  type="button"
                                  disabled={actionBusy}
                                  onClick={() => {
                                    const payload = detail.checkin!.guests.map(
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

                            {detail.checkin.status !== 'verified' ? (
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
                        )}
                      </div>

                      {detail.checkin ? (
                        <div className="space-y-2.5">
                          {detail.checkin.guests.map((g) => {
                            const passportBase = `/api/reports/checkin-register/${detail.checkin!.submissionId}/passport/${g.id}`;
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
                      ) : detail.checkinStatus === 'purged' ? (
                        <div className="rounded-xl border border-[var(--border)] bg-slate-50 dark:bg-[#26262a] p-3.5 text-xs text-[var(--text-secondary)]">
                          Online check-in details and passport copies were automatically purged after the 3-year statutory retention period.
                        </div>
                      ) : (
                        <div className="rounded-xl border border-[var(--border)] bg-slate-50 dark:bg-[#26262a] p-3.5 flex items-center justify-between gap-3 flex-wrap text-xs">
                          <span className="text-[var(--text-secondary)]">
                            No online check-in submitted for this reservation.
                          </span>
                          {detail.canCopyCheckinLink && (
                            <button
                              type="button"
                              disabled={actionBusy}
                              onClick={() => void handleCopyCheckinLink()}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#1B365D] text-white font-semibold hover:opacity-90 cursor-pointer disabled:opacity-50"
                            >
                              {copiedLink ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                              <span>{copiedLink ? 'Copied' : 'Copy Check-In Link'}</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Inline Image Zoom Viewer */}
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
