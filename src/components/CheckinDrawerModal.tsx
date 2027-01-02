'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Pencil,
  RefreshCw,
  Save,
  X,
} from 'lucide-react';
import type { HostCheckinSummary, HostGuestEditInput } from '@/lib/services/checkin';

interface CheckinReservationRowProps {
  reservationId: number;
  propertyId: number;
  reservationStatus: string;
  onToast?: (msg: string) => void;
}

const STATUS_STYLE: Record<
  HostCheckinSummary['status'],
  { dot: string; label: string; badge: string }
> = {
  verified: {
    dot: 'bg-emerald-500',
    label: 'Verified',
    badge: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  },
  submitted: {
    dot: 'bg-amber-400',
    label: 'Submitted',
    badge: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
  },
  reopened: {
    dot: 'bg-amber-400',
    label: 'Reopened',
    badge: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
  },
  pending: {
    dot: 'bg-slate-400',
    label: 'Pending',
    badge: 'bg-slate-500/15 text-slate-600 dark:text-slate-300',
  },
  none: {
    dot: 'bg-slate-300',
    label: 'Not Sent',
    badge: 'bg-slate-500/10 text-slate-500 dark:text-slate-400',
  },
};

export function CheckinReservationRow({
  reservationId,
  propertyId,
  reservationStatus,
  onToast,
}: CheckinReservationRowProps) {
  const [summary, setSummary] = useState<HostCheckinSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [zoomPassportUrl, setZoomPassportUrl] = useState<string | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [editDrafts, setEditDrafts] = useState<Record<number, HostGuestEditInput>>({});

  const activeResIdRef = useRef(reservationId);
  const summaryAbortRef = useRef<AbortController | null>(null);
  activeResIdRef.current = reservationId;

  const loadSummary = useCallback(async () => {
    summaryAbortRef.current?.abort();
    const ac = new AbortController();
    summaryAbortRef.current = ac;
    const reqResId = reservationId;
    setLoading(true);
    try {
      const res = await fetch(`/api/reservations/${reqResId}/checkin`, {
        cache: 'no-store',
        signal: ac.signal,
      });
      if (activeResIdRef.current !== reqResId) return;
      if (res.ok) {
        const json = (await res.json()) as HostCheckinSummary;
        if (activeResIdRef.current !== reqResId) return;
        setSummary(json);
      } else {
        setSummary(null);
      }
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      if (activeResIdRef.current !== reqResId) return;
      setSummary(null);
    } finally {
      if (activeResIdRef.current === reqResId) {
        setLoading(false);
      }
    }
  }, [reservationId]);

  useEffect(() => {
    setSummary(null);
    setModalOpen(false);
    setZoomPassportUrl(null);
    setIsEditing(false);
    setEditDrafts({});
    void loadSummary();
    return () => {
      summaryAbortRef.current?.abort();
    };
  }, [loadSummary]);

  const runAction = async (
    action: 'generate_link' | 'rotate_link' | 'verify' | 'update_guests',
    extra?: { guests?: HostGuestEditInput[] }
  ) => {
    const reqResId = reservationId;
    setActionBusy(true);
    try {
      const res = await fetch(`/api/reservations/${reqResId}/checkin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...extra }),
      });
      const data = (await res.json().catch(() => null)) as
        | (HostCheckinSummary & { error?: string })
        | null;
      if (activeResIdRef.current !== reqResId) return null;
      if (!res.ok || !data) {
        onToast?.(data?.error || 'Check-in action failed');
        return null;
      }
      setSummary(data);
      if (action === 'verify') onToast?.('Check-in verified');
      if (action === 'update_guests') onToast?.('Guest details saved');
      if (action === 'rotate_link') onToast?.('New link created (old revoked)');
      return data;
    } finally {
      if (activeResIdRef.current === reqResId) {
        setActionBusy(false);
      }
    }
  };

  const handleStartEdit = () => {
    if (!summary?.submission) return;
    const next: Record<number, HostGuestEditInput> = {};
    for (const g of summary.submission.guests) {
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

  const handleSaveGuests = async () => {
    if (!summary?.submission) return;
    const payload = summary.submission.guests.map((g) => editDrafts[g.id] || {
      id: g.id,
      fullName: g.fullName,
      residency: g.residency,
      address: g.address,
      contact: g.contact,
    });
    const updated = await runAction('update_guests', { guests: payload });
    if (updated) {
      setIsEditing(false);
      setEditDrafts({});
    }
  };

  const handleCopyLink = async () => {
    let target = summary;
    if (!target?.checkinUrl) {
      target = await runAction('generate_link');
    }
    if (!target?.checkinUrl) return;
    try {
      await navigator.clipboard.writeText(target.checkinUrl);
      setCopied(true);
      onToast?.('Copied check-in link');
      setTimeout(() => setCopied(false), 1800);
    } catch {
      onToast?.('Copy failed');
    }
  };

  const statusKey: HostCheckinSummary['status'] = summary?.status ?? 'none';
  const style = STATUS_STYLE[statusKey];
  const isConfirmed = reservationStatus === 'confirmed';

  return (
    <>
      <dt
        className="flex items-center gap-1.5"
        style={{ color: 'var(--text-secondary)' }}
        title="Guest pre-arrival online check-in"
      >
        <span>Check-In</span>
        <span className={`inline-block w-2 h-2 rounded-full shrink-0 ${style.dot}`} />
      </dt>
      <dd className="m-0 flex items-center gap-1.5 flex-wrap">
        <span className={`px-1.5 py-0.5 rounded text-[11px] font-semibold ${style.badge}`}>
          {loading && !summary ? '…' : style.label}
        </span>

        {summary && !summary.configured ? (
          <span
            className="text-[11px]"
            style={{ color: 'var(--text-secondary)' }}
            title="Configure /etc/str-v1.5/checkin.env on server to enable check-in links"
          >
            Setup pending
          </span>
        ) : (
          <>
            {isConfirmed && (
              <button
                type="button"
                disabled={actionBusy}
                onClick={handleCopyLink}
                title={summary?.checkinUrl ? 'Copy personal check-in link' : 'Generate & copy check-in link'}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium border border-black/10 dark:border-white/15 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer disabled:opacity-50"
              >
                {copied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                <span>{copied ? 'Copied' : 'Link'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setModalOpen(true)}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium border border-black/10 dark:border-white/15 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            >
              <span>View</span>
            </button>
          </>
        )}
      </dd>

      {/* Progressive-Disclosure Check-In Review Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => {
            setZoomPassportUrl(null);
            setModalOpen(false);
          }}
        >
          <div
            className="w-full max-w-2xl max-h-[88dvh] overflow-y-auto rounded-2xl border shadow-2xl p-5 bg-white dark:bg-[#1c1c1e]"
            style={{
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-2 pb-3 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold">Guest Check-In Register</h3>
                <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${style.badge}`}>
                  {style.label}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <a
                  href={`/api/reports/checkin-register?propertyId=${propertyId}`}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium border border-black/10 dark:border-white/15 hover:bg-black/5 dark:hover:bg-white/10"
                  title="Download statutory guest register CSV for this property"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>CSV</span>
                </a>
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  aria-label="Close"
                  className="p-1 rounded-lg hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Check-In Link Bar */}
            {isConfirmed && summary?.configured && (
              <div
                className="mt-3 rounded-xl p-3 border text-xs space-y-2 bg-slate-50 dark:bg-[#26262a]"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="min-w-0 flex-1">
                    <span className="font-semibold" style={{ color: 'var(--text-secondary)' }}>
                      Link:{' '}
                    </span>
                    {summary.checkinUrl ? (
                      <span className="font-mono break-all select-all">{summary.checkinUrl}</span>
                    ) : (
                      <span style={{ color: 'var(--text-secondary)' }}>Not generated yet</span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={handleCopyLink}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#1B365D] text-white font-semibold hover:opacity-90 cursor-pointer disabled:opacity-50"
                    >
                      {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copied ? 'Copied' : 'Copy Link'}</span>
                    </button>
                    {summary.checkinUrl && (
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => void runAction('rotate_link')}
                        title="Revoke old link and generate a new one"
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-black/15 dark:border-white/20 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw className="w-3 h-3" />
                        <span>New Link</span>
                      </button>
                    )}
                  </div>
                </div>
                {summary.expiresAt && (
                  <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    Expires: {summary.expiresAt.slice(0, 10)}
                  </div>
                )}
              </div>
            )}

            {/* Submission Details */}
            {summary?.submission ? (
              <div className="mt-4 space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
                  <div style={{ color: 'var(--text-secondary)' }}>
                    v{summary.submission.version} · {summary.submission.reportedGuestCount} guest(s) · Submitted{' '}
                    {summary.submission.submittedAt.slice(0, 16).replace('T', ' ')} UTC · Retain until{' '}
                    {summary.submission.retainUntil}
                  </div>

                  <div className="flex items-center gap-2">
                    {isEditing ? (
                      <>
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => {
                            setIsEditing(false);
                            setEditDrafts({});
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-black/15 dark:border-white/20 text-xs font-semibold hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer disabled:opacity-50"
                        >
                          <span>Cancel</span>
                        </button>
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => void handleSaveGuests()}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#1B365D] text-white text-xs font-semibold hover:opacity-90 cursor-pointer disabled:opacity-50"
                        >
                          <Save className="w-3.5 h-3.5" />
                          <span>Save</span>
                        </button>
                      </>
                    ) : (
                      (summary.submission as { canEdit?: boolean }).canEdit !== false && (
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={handleStartEdit}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-black/15 dark:border-white/20 text-xs font-semibold hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer disabled:opacity-50"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          <span>Edit</span>
                        </button>
                      )
                    )}

                    {summary.submission.status !== 'verified' ? (
                      <button
                        type="button"
                        disabled={actionBusy || isEditing}
                        onClick={() => void runAction('verify')}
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
                  {summary.submission.guests.map((g) => {
                    const passportUrl = `/api/reservations/${reservationId}/checkin/passport/${g.id}`;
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
                                <span className="font-semibold" style={{ color: 'var(--text-secondary)' }}>
                                  Full Name
                                </span>
                                <input
                                  type="text"
                                  value={draft.fullName}
                                  onChange={(e) => updateEditDraft(g.id, { fullName: e.target.value })}
                                  className="w-full px-2.5 py-1.5 rounded-lg border text-xs bg-white dark:bg-[#1c1c1e] text-slate-900 dark:text-slate-100"
                                  style={{ borderColor: 'var(--border-subtle)' }}
                                />
                              </label>
                              <label className="block space-y-1">
                                <span className="font-semibold" style={{ color: 'var(--text-secondary)' }}>
                                  Contact
                                </span>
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
                              <span className="font-semibold" style={{ color: 'var(--text-secondary)' }}>
                                Address
                              </span>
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
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1" style={{ color: 'var(--text-secondary)' }}>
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
                                  onClick={() => setZoomPassportUrl(passportUrl)}
                                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-black/15 dark:border-white/20 font-semibold hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                                >
                                  <ExternalLink className="w-3.5 h-3.5" />
                                  <span>Preview Passport Photo</span>
                                </button>
                                <a
                                  href={`${passportUrl}?download=1`}
                                  download
                                  className="inline-flex items-center gap-1 text-[11px] underline"
                                  style={{ color: 'var(--text-secondary)' }}
                                >
                                  <Download className="w-3 h-3" />
                                  <span>Download</span>
                                </a>
                              </>
                            ) : (
                              <a
                                href={`${passportUrl}?download=1`}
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
            ) : (
              <p className="mt-4 text-xs py-6 text-center" style={{ color: 'var(--text-secondary)' }}>
                No guest check-in submitted yet.
              </p>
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
    </>
  );
}
