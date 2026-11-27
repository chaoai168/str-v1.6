'use client';

import { ChevronDown, ChevronRight, ShieldCheck, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { t } from '@/lib/i18n';
import type { JobRecord, UiLang } from '@/lib/types';

export function StatusView({ lang, sseTick }: { lang: UiLang; sseTick: number }) {
  const [filter, setFilter] = useState<'all' | 'active' | 'failed'>('all');
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [verifyingId, setVerifyingId] = useState<string | null>(null);

  const loadJobs = useCallback(async () => {
    const res = await fetch(`/api/jobs?filter=${filter}`);
    if (!res.ok) return;
    const data = (await res.json()) as { items: JobRecord[] };
    setJobs(data.items);
  }, [filter]);

  useEffect(() => {
    loadJobs();
  }, [loadJobs, sseTick]);

  async function handleDismiss(id: string) {
    await fetch(`/api/jobs/${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'dismiss' }),
    });
    setJobs((prev) => prev.filter((j) => j.id !== id));
  }

  async function handleDismissCompleted() {
    await fetch('/api/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'dismiss_completed' }),
    });
    loadJobs();
  }

  async function handleVerify(id: string) {
    setVerifyingId(id);
    try {
      await fetch(`/api/jobs/${id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'verify' }),
      });
      await loadJobs();
    } finally {
      setVerifyingId(null);
    }
  }

  function badgeColors(status: JobRecord['status']) {
    if (status === 'completed') return { bg: 'var(--ok-soft)', fg: 'var(--ok)', label: 'Completed' };
    if (status === 'failed') return { bg: 'var(--danger-soft)', fg: 'var(--danger)', label: 'Failed' };
    if (status === 'check') return { bg: 'var(--warn-soft)', fg: 'var(--warn)', label: 'Check outcome' };
    if (status === 'running') return { bg: 'var(--accent-soft)', fg: 'var(--accent)', label: 'Running' };
    return { bg: 'var(--surface-2)', fg: 'var(--text-secondary)', label: 'Queued' };
  }

  function formatDuration(ms: number | null) {
    if (ms === null || ms === undefined) return '—';
    if (ms < 1000) return `${ms}ms`;
    return `${(ms / 1000).toFixed(1)}s`;
  }

  function formatTimestamp(iso: string) {
    return new Date(iso).toLocaleString(lang === 'ja' ? 'ja-JP' : 'en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      <header
        className="px-6 py-4 border-b shrink-0 flex flex-wrap items-center justify-between gap-3"
        style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div>
          <h1 className="text-lg font-semibold tracking-tight">{t(lang, 'statusTitle')}</h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>
            {t(lang, 'statusSubtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-lg p-0.5 border" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
            {(['all', 'active', 'failed'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setFilter(f)}
                className="px-3 py-1.5 text-xs rounded-md font-medium cursor-pointer"
                style={{
                  background: filter === f ? 'var(--surface)' : 'transparent',
                  color: filter === f ? 'var(--text)' : 'var(--text-secondary)',
                }}
              >
                {f === 'all' ? t(lang, 'statusAll') : f === 'active' ? t(lang, 'statusActive') : t(lang, 'statusFailed')}
              </button>
            ))}
          </div>

          <button type="button" onClick={handleDismissCompleted} className="apple-btn text-xs">
            {t(lang, 'dismissCompleted')}
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-6 max-w-5xl w-full mx-auto">
        {jobs.length === 0 ? (
          <div className="apple-card p-8 text-center text-sm" style={{ color: 'var(--text-secondary)' }}>
            {t(lang, 'noStatusItems')}
          </div>
        ) : (
          <div className="apple-card divide-y overflow-hidden" style={{ borderColor: 'var(--border)' }}>
            {jobs.map((job) => {
              const badge = badgeColors(job.status);
              const isOpen = Boolean(expanded[job.id]);
              return (
                <div key={job.id} className="p-3.5">
                  <div className="flex items-center gap-3 text-xs">
                    <button
                      type="button"
                      onClick={() => setExpanded((prev) => ({ ...prev, [job.id]: !prev[job.id] }))}
                      className="p-0.5 cursor-pointer shrink-0"
                      style={{ color: 'var(--text-secondary)' }}
                      aria-label="Toggle details"
                    >
                      {isOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                    </button>

                    <span className="tabular-nums shrink-0" style={{ color: 'var(--text-secondary)' }}>
                      {formatTimestamp(job.created_at)}
                    </span>

                    <span
                      className="px-2 py-0.5 rounded-full font-medium shrink-0"
                      style={{ background: badge.bg, color: badge.fg }}
                    >
                      {badge.label}
                    </span>

                    <span className="font-semibold shrink-0">{job.action.replace(/_/g, ' ')}</span>
                    <span className="truncate flex-1" style={{ color: 'var(--text-secondary)' }}>
                      {job.target_label}
                    </span>

                    <span className="tabular-nums shrink-0" style={{ color: 'var(--text-secondary)' }}>
                      {formatDuration(job.duration_ms)}
                    </span>

                    {job.status === 'check' && (
                      <button
                        type="button"
                        disabled={verifyingId === job.id}
                        onClick={() => handleVerify(job.id)}
                        className="apple-btn apple-btn-primary text-xs h-7 px-2.5"
                      >
                        <ShieldCheck className="w-3.5 h-3.5" />
                        {t(lang, 'verify')}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => handleDismiss(job.id)}
                      className="p-1 rounded hover:opacity-100 opacity-60 cursor-pointer"
                      title={t(lang, 'dismiss')}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {isOpen && (
                    <div
                      className="mt-2.5 ml-7 p-3 rounded-lg text-xs space-y-1.5 border"
                      style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}
                    >
                      {job.summary && <div>{job.summary}</div>}
                      {job.error_message && (
                        <div style={{ color: 'var(--danger)' }}>{job.error_message}</div>
                      )}
                      {job.detail_json && (
                        <pre className="text-[11px] overflow-x-auto whitespace-pre-wrap opacity-80">
                          {job.detail_json}
                        </pre>
                      )}
                      <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                        Job ID: {job.id} · Lane: {job.lane} · Actor: {job.created_by || 'system'}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
