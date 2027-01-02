'use client';

import {
  Activity,
  AlertTriangle,
  Calendar,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Database,
  HardDrive,
  KeyRound,
  Landmark,
  LogOut,
  MessageSquare,
  Play,
  Plus,
  RefreshCw,
  Save,
  Shield,
  ShieldAlert,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SystemHealthOverview } from '@/lib/services/health';
import type { DiskStatus } from '@/lib/services/mirror';
import type { TaxRuleRecord } from '@/lib/services/reports';
import type { SchedulerStatus } from '@/lib/services/scheduler';
import type { AiEffort, AppSettings } from '@/lib/services/settings';
import {
  TEMPLATE_KEYS,
  type PropertyAvailabilityRule,
  type PropertyAvailabilityRulesMap,
  type PropertyMessageDefaultsMap,
  type SendMode,
  type TemplateKey,
  type UiLang,
  type UserSessionInfo,
} from '@/lib/types';

type SettingsSection = 'health' | 'operations' | 'messages' | 'availability' | 'ai' | 'team' | 'tax';

const STAGE_COLUMNS: Array<{ key: TemplateKey; short: string; label: string }> = [
  { key: 'R_Cfm', short: 'R Cfm', label: 'Booking Confirmation (R_Cfm)' },
  { key: 'ID_Chk', short: 'ID Chk', label: 'Guest ID Check (ID_Chk)' },
  { key: 'ID_Remind', short: 'ID Rem', label: 'ID Reminder (ID_Remind)' },
  { key: 'ID_Ok', short: 'ID Ok', label: 'ID Confirmed (ID_Ok)' },
  { key: 'Chk_In', short: 'Chk In', label: 'Check-in Guide (Chk_In)' },
  { key: 'Arr_Chk', short: 'Arr Chk', label: 'Arrival Check (Arr_Chk)' },
  { key: 'Mid_Stay', short: 'Mid', label: 'Mid-Stay Check (Mid_Stay)' },
  { key: 'Chk_Out', short: 'Chk Out', label: 'Check-out Reminder (Chk_Out)' },
  { key: 'Review_ABB', short: 'Rev ABB', label: 'Airbnb Review (Review_ABB)' },
  { key: 'Review_BKG', short: 'Rev BKG', label: 'Booking.com Review (Review_BKG)' },
];

interface SimpleProp {
  id: number;
  code: string;
  name_en: string;
  region: string;
}

interface ManagedUser {
  id: number;
  email: string;
  name: string;
  role: 'owner' | 'manager' | 'cleaner';
  ui_lang: UiLang;
  active: number;
  propertyIds: number[];
}

export function SettingsView({
  lang,
  initialSection = 'health',
  onLangChange,
  onSendModeChange,
  onNavigateTab,
  onSignOut,
}: {
  user: UserSessionInfo;
  lang: UiLang;
  initialSection?: SettingsSection;
  onLangChange: (next: UiLang) => void;
  onSendModeChange: (next: SendMode) => void;
  onNavigateTab?: (tab: 'home' | 'messages' | 'ops' | 'properties' | 'pricing' | 'reviews' | 'reports' | 'settings') => void;
  onSignOut?: () => void;
}) {
  const [section, setSection] = useState<SettingsSection>(initialSection);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [selectedPipelineKey, setSelectedPipelineKey] = useState<string | null>(null);
  const [healing, setHealing] = useState(false);
  const [lastHealSummary, setLastHealSummary] = useState<string>('');
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const [health, setHealth] = useState<SystemHealthOverview | null>(null);
  const [retryingKey, setRetryingKey] = useState<string | null>(null);

  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [draft, setDraft] = useState<AppSettings | null>(null);
  const [allowedModels, setAllowedModels] = useState<string[]>([]);
  const [agyInstalled, setAgyInstalled] = useState(false);
  const [geminiInstalled, setGeminiInstalled] = useState(false);
  const [beds24Configured, setBeds24Configured] = useState(false);
  const [disk, setDisk] = useState<DiskStatus | null>(null);
  const [scheduler, setScheduler] = useState<SchedulerStatus | null>(null);
  const [properties, setProperties] = useState<SimpleProp[]>([]);
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [taxRules, setTaxRules] = useState<TaxRuleRecord[]>([]);

  const [confirmModal, setConfirmModal] = useState<'messages' | 'pricing' | null>(null);
  const [selectedUserId, setSelectedUserId] = useState<number>(0);
  const [addingUser, setAddingUser] = useState(false);
  const [newUser, setNewUser] = useState({
    email: '',
    name: '',
    password: '',
    role: 'manager' as 'owner' | 'manager' | 'cleaner',
    uiLang: 'ja' as UiLang,
  });
  const [resetPwUserId, setResetPwUserId] = useState<number | null>(null);
  const [resetPwVal, setResetPwVal] = useState('');

  const [addingTax, setAddingTax] = useState(false);
  const [taxDraft, setTaxDraft] = useState({
    jurisdiction: 'Hokkaido Prefecture',
    scope_region: 'ALL',
    tier_label: '',
    min_nightly_jpy: '0',
    max_nightly_jpy: '',
    tax_per_person_night: '200',
    effective_from: '2026-04-01',
    note: '',
  });

  const showToast = useCallback((text: string, type: 'ok' | 'err' = 'ok') => setToast({ type, text }), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2800);
    return () => clearTimeout(t);
  }, [toast]);

  const loadAll = useCallback(async () => {
    const [sRes, hRes, tRes] = await Promise.all([
      fetch('/api/settings'),
      fetch('/api/health?refresh=1'),
      fetch('/api/tax-rules'),
    ]);
    if (sRes.ok) {
      const data = await sRes.json();
      setSettings(data.settings);
      setDraft(data.settings);
      setAllowedModels(data.allowedModels || []);
      setAgyInstalled(Boolean(data.agyInstalled));
      setGeminiInstalled(Boolean(data.geminiInstalled));
      setBeds24Configured(Boolean(data.beds24Configured));
      setDisk(data.disk || null);
      setScheduler(data.scheduler || null);
      setProperties(data.properties || []);
      setUsers(data.users || []);
      if (data.users?.length && !selectedUserId) {
        setSelectedUserId(data.users[0].id);
      }
    }
    if (hRes.ok) {
      const hd = await hRes.json();
      setHealth(hd.health || null);
    }
    if (tRes.ok) {
      const td = await tRes.json();
      setTaxRules(td.rules || []);
    }
  }, [selectedUserId]);

  useEffect(() => {
    void loadAll();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  async function saveSettings(patch?: Partial<AppSettings>) {
    if (!draft) return;
    setBusy(true);
    try {
      const payload = patch ? { ...draft, ...patch } : draft;
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: payload }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not save settings');
      setSettings(data.settings);
      setDraft(data.settings);
      onSendModeChange(data.settings.write_on ? data.settings.send_mode : 'SHADOW_SAFE');
      showToast('Settings saved & applied across all tabs');
      const hRes = await fetch('/api/health?refresh=1');
      if (hRes.ok) setHealth((await hRes.json()).health);
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Save failed', 'err');
    } finally {
      setBusy(false);
    }
  }

  async function runAutoHeal() {
    setHealing(true);
    try {
      const res = await fetch('/api/health', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'auto_heal' }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Auto-heal failed');
      setHealth(data.health);
      setLastHealSummary(data.detail || 'All auto-fixable issues resolved.');
      showToast(data.detail || 'System auto-healed');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Auto-heal failed', 'err');
    } finally {
      setHealing(false);
    }
  }

  async function retryPipeline(pipelineKey?: string) {
    setRetryingKey(pipelineKey || 'all');
    try {
      const res = await fetch('/api/health', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pipeline: pipelineKey }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Refresh failed');
      setHealth(data.health);
      showToast(data.detail || 'Pipeline checked');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Pipeline retry failed', 'err');
    } finally {
      setRetryingKey(null);
    }
  }

  async function mutateUser(body: Record<string, unknown>, okMsg: string) {
    setBusy(true);
    try {
      const res = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'User update failed');
      showToast(okMsg);
      await loadAll();
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Failed', 'err');
    } finally {
      setBusy(false);
    }
  }

  async function saveTaxRuleRow(rule: Partial<TaxRuleRecord> & { jurisdiction: string; scope_region: string; tier_label: string; min_nightly_jpy: number; tax_per_person_night: number; effective_from: string }) {
    setBusy(true);
    try {
      const res = await fetch('/api/tax-rules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(rule),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Tax rule save failed');
      setTaxRules(data.rules || []);
      setAddingTax(false);
      showToast('Tax rules updated — Reports → Tax recalculated');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Save failed', 'err');
    } finally {
      setBusy(false);
    }
  }

  async function deleteTaxRule(id: number) {
    setBusy(true);
    try {
      const res = await fetch(`/api/tax-rules?id=${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Delete failed');
      setTaxRules(data.rules || []);
      showToast('Tax tier removed');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Delete failed', 'err');
    } finally {
      setBusy(false);
    }
  }

  const msgSaveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingMsgOpsRef = useRef<number>(0);
  const [savingMsgCount, setSavingMsgCount] = useState(0);

  const msgDefaults: PropertyMessageDefaultsMap = useMemo(
    () => settings?.property_message_defaults || {},
    [settings?.property_message_defaults]
  );

  const activeMsgDefaultUnits = useMemo(() => {
    let count = 0;
    for (const p of properties) {
      const cfg = msgDefaults[p.code];
      if (!cfg) continue;
      if (cfg.defaultRnr || Object.values(cfg.skipStages || {}).some(Boolean)) {
        count += 1;
      }
    }
    return count;
  }, [properties, msgDefaults]);

  const applyMessageDefaultPatch = useCallback(
    (
      updates: Record<string, { skipStages?: Partial<Record<TemplateKey, boolean>>; defaultRnr?: boolean }>,
      toastText?: string
    ) => {
      const mergeIntoMap = (prevMap: PropertyMessageDefaultsMap): PropertyMessageDefaultsMap => {
        const nextMap: PropertyMessageDefaultsMap = { ...prevMap };
        for (const [code, patch] of Object.entries(updates)) {
          const prev = nextMap[code] || { skipStages: {}, defaultRnr: false };
          const nextSkip: Partial<Record<TemplateKey, boolean>> = { ...(prev.skipStages || {}) };
          if (patch.skipStages) {
            for (const [k, v] of Object.entries(patch.skipStages)) {
              if (v === true) nextSkip[k as TemplateKey] = true;
              else delete nextSkip[k as TemplateKey];
            }
          }
          const nextRnr = patch.defaultRnr !== undefined ? patch.defaultRnr === true : prev.defaultRnr;
          if (nextRnr || Object.keys(nextSkip).length > 0) {
            nextMap[code] = { skipStages: nextSkip, defaultRnr: nextRnr };
          } else {
            delete nextMap[code];
          }
        }
        return nextMap;
      };

      setSettings((prev) =>
        prev ? { ...prev, property_message_defaults: mergeIntoMap(prev.property_message_defaults || {}) } : prev
      );
      setDraft((prev) =>
        prev ? { ...prev, property_message_defaults: mergeIntoMap(prev.property_message_defaults || {}) } : prev
      );

      pendingMsgOpsRef.current += 1;
      setSavingMsgCount(pendingMsgOpsRef.current);

      msgSaveQueueRef.current = msgSaveQueueRef.current
        .then(async () => {
          const res = await fetch('/api/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'update_property_message_defaults',
              propertyDefaults: updates,
            }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'Could not save message defaults');
          if (pendingMsgOpsRef.current <= 1 && data.propertyMessageDefaults) {
            const authoritative = data.propertyMessageDefaults as PropertyMessageDefaultsMap;
            setSettings((prev) => (prev ? { ...prev, property_message_defaults: authoritative } : prev));
            setDraft((prev) => (prev ? { ...prev, property_message_defaults: authoritative } : prev));
          }
          if (toastText) showToast(toastText);
        })
        .catch(async (e) => {
          showToast(e instanceof Error ? e.message : 'Save failed', 'err');
          await loadAll();
        })
        .finally(() => {
          pendingMsgOpsRef.current = Math.max(0, pendingMsgOpsRef.current - 1);
          setSavingMsgCount(pendingMsgOpsRef.current);
        });
    },
    [loadAll, showToast]
  );

  const [availInputs, setAvailInputs] = useState<Record<string, { windowDays: string; rollInPriceJpy: string }>>({});
  const [savingAvailCode, setSavingAvailCode] = useState<string | null>(null);
  const [applyingAvailCode, setApplyingAvailCode] = useState<string | null>(null);

  const availRules: PropertyAvailabilityRulesMap = useMemo(
    () => draft?.property_availability_rules || settings?.property_availability_rules || {},
    [draft, settings]
  );

  const activeAvailUnits = useMemo(
    () => properties.filter((p) => availRules[p.code]?.enabled === true).length,
    [properties, availRules]
  );

  const getAvailInput = (code: string) => {
    const local = availInputs[code];
    const saved = availRules[code];
    return {
      windowDays: local?.windowDays ?? String(saved?.windowDays ?? 180),
      rollInPriceJpy: local?.rollInPriceJpy ?? (saved?.rollInPriceJpy ? String(saved.rollInPriceJpy) : ''),
    };
  };

  const saveAvailabilityRule = useCallback(
    async (
      code: string,
      patch: Partial<Pick<PropertyAvailabilityRule, 'enabled' | 'windowDays' | 'rollInPriceJpy'>>,
      toastText?: string
    ): Promise<boolean> => {
      setSavingAvailCode(code);
      try {
        const res = await fetch('/api/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'update_property_availability_rules',
            availabilityRules: { [code]: patch },
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not save availability rule');
        if (data.propertyAvailabilityRules) {
          const authoritative = data.propertyAvailabilityRules as PropertyAvailabilityRulesMap;
          setSettings((prev) => (prev ? { ...prev, property_availability_rules: authoritative } : prev));
          setDraft((prev) => (prev ? { ...prev, property_availability_rules: authoritative } : prev));
          setAvailInputs((prev) => {
            const next = { ...prev };
            delete next[code];
            return next;
          });
        }
        if (toastText) showToast(toastText);
        return true;
      } catch (e) {
        showToast(e instanceof Error ? e.message : 'Save failed', 'err');
        return false;
      } finally {
        setSavingAvailCode(null);
      }
    },
    [showToast]
  );

  const applyAvailabilityRule = useCallback(
    async (prop: SimpleProp) => {
      const inp = availInputs[prop.code];
      const saved = availRules[prop.code];
      const windowDays = Math.round(Number(inp?.windowDays ?? saved?.windowDays ?? 180));
      const rollInPriceJpy = Math.round(Number(inp?.rollInPriceJpy ?? saved?.rollInPriceJpy ?? 0));

      if (!Number.isFinite(windowDays) || windowDays < 1 || windowDays > 730) {
        showToast('Window must be 1–730 days', 'err');
        return;
      }
      if (!Number.isFinite(rollInPriceJpy) || rollInPriceJpy < 1000) {
        showToast('Set Roll-in Price (≥ ¥1,000) first', 'err');
        return;
      }

      setApplyingAvailCode(prop.code);
      try {
        // Persist latest input values before pushing to Beds24
        const savedOk = await saveAvailabilityRule(prop.code, { windowDays, rollInPriceJpy });
        if (!savedOk) return;

        const res = await fetch('/api/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'apply_availability_window',
            propertyCode: prop.code,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Apply failed');
        if (data.propertyAvailabilityRules) {
          const authoritative = data.propertyAvailabilityRules as PropertyAvailabilityRulesMap;
          setSettings((prev) => (prev ? { ...prev, property_availability_rules: authoritative } : prev));
          setDraft((prev) => (prev ? { ...prev, property_availability_rules: authoritative } : prev));
        }
        showToast(`${prop.name_en}: ${data.result?.summary || 'Updated'}`);
      } catch (e) {
        showToast(e instanceof Error ? e.message : 'Apply failed', 'err');
        await loadAll();
      } finally {
        setApplyingAvailCode(null);
      }
    },
    [availInputs, availRules, loadAll, saveAvailabilityRule, showToast]
  );

  const selectedUser = useMemo(() => users.find((u) => u.id === selectedUserId) || users[0] || null, [users, selectedUserId]);
  const propsByRegion = useMemo(() => {
    const map = new Map<string, SimpleProp[]>();
    for (const p of properties) {
      const arr = map.get(p.region) || [];
      arr.push(p);
      map.set(p.region, arr);
    }
    return ['Furano', 'Otaru', 'Sapporo'].map((r) => [r, map.get(r) || []] as const).filter(([, list]) => list.length > 0);
  }, [properties]);

  const navItems: Array<{ key: SettingsSection; label: string; icon: typeof Activity; badge?: number; badgeColor?: string }> = [
    {
      key: 'health',
      label: 'Health',
      icon: Activity,
      badge: health?.errorCount || health?.warningCount || 0,
      badgeColor: health?.errorCount ? 'bg-red-500/20 text-[var(--danger)]' : 'bg-amber-500/18 text-amber-600 dark:text-amber-400',
    },
    { key: 'operations', label: 'Safety', icon: Shield },
    {
      key: 'messages',
      label: 'Messages',
      icon: MessageSquare,
      badge: activeMsgDefaultUnits || undefined,
      badgeColor: 'bg-amber-500/18 text-amber-700 dark:text-amber-300',
    },
    {
      key: 'availability',
      label: 'Availability',
      icon: Calendar,
      badge: activeAvailUnits || undefined,
      badgeColor: 'bg-emerald-500/18 text-emerald-700 dark:text-emerald-300',
    },
    { key: 'ai', label: 'AI', icon: Cpu },
    { key: 'team', label: 'Team', icon: Users },
    { key: 'tax', label: 'Tax', icon: Landmark },
  ];

  const shortPipelineLabel = (key: string, fallback: string) =>
    ({
      beds24_bookings: 'Bookings',
      beds24_rates: 'Daily Rates',
      comp_collector: 'Comp Quotes',
      financial_integrity: 'Financials',
      pricing_guardrails: 'Price Floors',
      reviews_sync: 'Reviews',
      reviews_inbox: 'Reviews',
      mirror_backup: 'Backup',
      storage_guard: 'Storage',
    }[key] || fallback);

  const selectedPipeline = useMemo(
    () => (health?.pipelines || []).find((p) => p.pipeline_key === selectedPipelineKey) || null,
    [health, selectedPipelineKey]
  );

  const isDirty = Boolean(draft && settings && JSON.stringify(draft) !== JSON.stringify(settings));

  return (
    <div className="flex-1 min-h-0 flex overflow-hidden bg-[var(--bg)] relative" data-ui-lang={lang}>
      {/* TAP-TO-INSPECT PIPELINE DETAIL SHEET */}
      {selectedPipeline && (
        <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => setSelectedPipelineKey(null)}>
          <div className="rounded-t-3xl sm:rounded-3xl bg-[var(--surface)] border border-[var(--border-strong)] max-w-md w-full max-h-[82dvh] flex flex-col overflow-hidden shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="w-10 h-1 rounded-full bg-[var(--border-strong)] mx-auto mt-2.5 sm:hidden" />
            <div className="px-5 py-4 border-b border-[var(--border)] flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <span
                  className={`w-2.5 h-2.5 rounded-full ${
                    selectedPipeline.status === 'error'
                      ? 'bg-red-500'
                      : selectedPipeline.status === 'warning'
                        ? 'bg-amber-400'
                        : 'bg-emerald-500'
                  }`}
                />
                <h3 className="text-[17px] font-bold">{shortPipelineLabel(selectedPipeline.pipeline_key, selectedPipeline.label)}</h3>
              </div>
              <button type="button" onClick={() => setSelectedPipelineKey(null)} className="w-8 h-8 rounded-full bg-[var(--surface-2)] flex items-center justify-center cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              <div className="flex items-center justify-between text-[13px] text-[var(--text-secondary)]">
                <span>
                  {selectedPipeline.pipeline_key === 'mirror_backup'
                    ? `${selectedPipeline.records_processed} MB`
                    : `${selectedPipeline.records_processed.toLocaleString()} items`}
                </span>
                <span className="tabular-nums">
                  {selectedPipeline.last_run_at ? selectedPipeline.last_run_at.slice(0, 16).replace('T', ' ') : '—'}
                </span>
              </div>
              {selectedPipeline.error_summary && (
                <div className="rounded-2xl bg-[var(--surface-2)] p-3.5 text-[13px]">{selectedPipeline.error_summary}</div>
              )}
              {selectedPipeline.issues.length > 0 ? (
                <div className="divide-y divide-[var(--border)] rounded-2xl border border-[var(--border)] overflow-hidden text-[13px]">
                  {selectedPipeline.issues.slice(0, 15).map((iss, idx) => (
                    <div key={idx} className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                      <span>{iss.message}</span>
                      {iss.actionTab && onNavigateTab && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedPipelineKey(null);
                            onNavigateTab(iss.actionTab!);
                          }}
                          className="text-[12px] font-semibold text-[var(--accent)] shrink-0 cursor-pointer"
                        >
                          Open ›
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-center py-4 text-[13.5px] font-semibold text-[var(--ok)]">All clear</div>
              )}
              <button
                type="button"
                disabled={retryingKey === selectedPipeline.pipeline_key}
                onClick={() => void retryPipeline(selectedPipeline.pipeline_key)}
                className="apple-btn apple-btn-primary w-full h-10 rounded-xl text-[13.5px] font-semibold"
              >
                <RefreshCw className={`w-4 h-4 ${retryingKey === selectedPipeline.pipeline_key ? 'animate-spin' : ''}`} />
                <span>Sync / Fix</span>
              </button>
            </div>
          </div>
        </div>
      )}
      {toast && (
        <div
          className={`fixed top-4 right-5 z-50 flex items-center gap-2 px-3.5 py-2 rounded-full text-[13px] font-medium shadow-lg border backdrop-blur-md ${
            toast.type === 'err'
              ? 'bg-[var(--surface)] border-red-500/40 text-[var(--danger)]'
              : 'bg-[var(--surface)] border-[var(--border-strong)] text-[var(--text)]'
          }`}
        >
          {toast.type === 'err' ? <AlertTriangle className="w-3.5 h-3.5 text-[var(--danger)]" /> : <CheckCircle2 className="w-3.5 h-3.5 text-[var(--ok)]" />}
          <span>{toast.text}</span>
        </div>
      )}

      {/* Safety Confirm Modal for Live Message Send or Live Price Upload */}
      {confirmModal && (
        <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="rounded-2xl bg-[var(--surface)] border border-[var(--border-strong)] max-w-md w-full p-6 space-y-4 shadow-2xl">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-500/15 text-amber-500 flex items-center justify-center shrink-0">
                <ShieldAlert className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-[16px] font-semibold text-[var(--text)]">
                  {confirmModal === 'messages' ? 'Enable Live Guest Message Sending?' : 'Enable Live Beds24 Price Uploads?'}
                </h3>
                <p className="text-[12.5px] text-[var(--text-secondary)]">Explicit admin confirmation required</p>
              </div>
            </div>
            <p className="text-[13.5px] leading-relaxed text-[var(--text)]/90">
              {confirmModal === 'messages'
                ? 'Enabling Live Sending allows Messages to dispatch real replies to guests via Beds24. You can switch back to Shadow Safe anytime.'
                : 'Enabling Live Pricing Uploads allows confirmed Post actions in Pricing to write live nightly rates to Beds24. 40% floors and booked-date protections remain strictly enforced.'}
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setConfirmModal(null)} className="apple-btn text-[13px]">
                Keep Safe Mode
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = confirmModal;
                  setConfirmModal(null);
                  if (target === 'messages') {
                    void saveSettings({ write_on: true, send_mode: draft?.send_mode === 'SHADOW_SAFE' ? 'LIVE_MANUAL' : draft?.send_mode });
                  } else {
                    void saveSettings({ pricing_write_on: true });
                  }
                }}
                className="apple-btn apple-btn-primary text-[13px]"
              >
                Enable Live Mode
              </button>
            </div>
          </div>
        </div>
      )}

      {/* LEFT MACOS SETTINGS SIDEBAR */}
      <aside className="hidden md:flex w-[240px] shrink-0 flex-col border-r border-[var(--border)] bg-[var(--surface)] min-h-0">
        <div className="px-4 pt-4 pb-3 flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-secondary)]">
            Settings
          </span>
          <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)]">
            V1.5
          </span>
        </div>

        <nav className="flex-1 px-2.5 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = section === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setSection(item.key)}
                className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-[13.5px] transition-colors cursor-pointer ${
                  active ? 'bg-[var(--accent)] text-white font-medium shadow-sm' : 'text-[var(--text)] hover:bg-[var(--surface-hover)]'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-white' : 'text-[var(--text-secondary)]'}`} />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.badge ? (
                  <span className={`text-[11px] font-semibold px-1.5 py-0.5 rounded-full tabular-nums ${active ? 'bg-white/22 text-white' : item.badgeColor}`}>
                    {item.badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>

        {/* UI Language Quick Toggle at bottom of Settings Sidebar */}
        <div className="p-3.5 border-t border-[var(--border)] space-y-2">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Language</div>
          <div className="grid grid-cols-2 p-0.5 rounded-lg bg-[var(--surface-2)] border border-[var(--border)]">
            {(['en', 'ja'] as const).map((code) => (
              <button
                key={code}
                type="button"
                onClick={() => {
                  onLangChange(code);
                  void fetch('/api/settings', {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ uiLang: code }),
                  });
                }}
                className={`py-1 rounded-md text-[12px] font-medium cursor-pointer ${
                  lang === code ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm' : 'text-[var(--text-secondary)]'
                }`}
              >
                {code === 'en' ? 'English' : '日本語'}
              </button>
            ))}
          </div>
        </div>
      </aside>

      {/* MOBILE NATIVE iOS SETTINGS ROOT MENU (1 SCREEN, <=5 WORDS PER ROW) */}
      {!mobileDetailOpen && (
        <div className="md:hidden flex-1 min-h-0 overflow-hidden px-4 py-4 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between">
            <h1 className="text-[24px] font-bold tracking-tight text-[var(--text)]">Settings</h1>
            <span className="text-[11.5px] font-semibold px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
              V1.5
            </span>
          </div>

          <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] p-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span
                className={`w-3 h-3 rounded-full shrink-0 ${
                  health?.errorCount ? 'bg-red-500' : health?.warningCount ? 'bg-amber-400' : 'bg-emerald-500'
                }`}
              />
              <div>
                <div className="text-[16px] font-bold tabular-nums">
                  {health ? `${health.pipelines.filter((p) => p.status === 'healthy').length}/${health.pipelines.length} OK` : '—'}
                </div>
                <div className="text-[12px] text-[var(--text-secondary)]">
                  {health?.errorCount ? `${health.errorCount} errors` : '0 errors'}
                </div>
              </div>
            </div>
            <button
              type="button"
              disabled={healing}
              onClick={() => void runAutoHeal()}
              className="apple-btn apple-btn-primary h-9 px-3.5 rounded-xl text-[13px] font-semibold"
            >
              <Sparkles className={`w-3.5 h-3.5 ${healing ? 'animate-spin' : ''}`} />
              <span>{healing ? 'Fixing...' : 'Fix All'}</span>
            </button>
          </div>

          <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] overflow-hidden divide-y divide-[var(--border)]">
            {navItems.map((item) => {
              const Icon = item.icon;
              const tint =
                item.key === 'health'
                  ? 'bg-emerald-500 text-white'
                  : item.key === 'operations'
                    ? 'bg-blue-500 text-white'
                    : item.key === 'messages'
                      ? 'bg-sky-500 text-white'
                      : item.key === 'availability'
                        ? 'bg-amber-500 text-white'
                        : item.key === 'ai'
                          ? 'bg-violet-500 text-white'
                          : item.key === 'team'
                            ? 'bg-indigo-500 text-white'
                            : 'bg-teal-500 text-white';
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => {
                    setSection(item.key);
                    setMobileDetailOpen(true);
                  }}
                  className="w-full px-4 py-3 flex items-center justify-between gap-3 active:bg-[var(--surface-hover)] text-left"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${tint}`}>
                      <Icon className="w-4 h-4" />
                    </span>
                    <span className="text-[15px] font-semibold text-[var(--text)] truncate">{item.label}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {item.badge ? (
                      <span className={`w-2 h-2 rounded-full ${item.key === 'health' && health?.errorCount ? 'bg-red-500' : 'bg-amber-400'}`} />
                    ) : null}
                    <ChevronRight className="w-4 h-4 text-[var(--text-secondary)]" />
                  </div>
                </button>
              );
            })}
          </div>

          <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] overflow-hidden divide-y divide-[var(--border)]">
            <div className="px-4 py-2.5 flex items-center justify-between">
              <span className="text-[14.5px] font-semibold text-[var(--text)]">Language</span>
              <div className="inline-flex p-0.5 rounded-lg bg-[var(--surface-2)] border border-[var(--border)]">
                {(['en', 'ja'] as const).map((code) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => {
                      onLangChange(code);
                      void fetch('/api/settings', {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ uiLang: code }),
                      });
                    }}
                    className={`px-3 py-1 rounded-md text-[12px] font-semibold ${
                      lang === code ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm' : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    {code === 'en' ? 'EN' : '日本語'}
                  </button>
                ))}
              </div>
            </div>
            {onSignOut && (
              <button
                type="button"
                onClick={onSignOut}
                className="w-full px-4 py-3 flex items-center justify-center gap-2 text-[14.5px] font-semibold text-[var(--danger)] active:bg-[var(--surface-hover)]"
              >
                <LogOut className="w-4 h-4" />
                <span>Sign Out</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* MAIN CANVAS (Always visible on desktop; visible on mobile ONLY when drilled into a section!) */}
      <section className={`${mobileDetailOpen ? 'flex' : 'hidden md:flex'} flex-1 min-w-0 min-h-0 flex-col overflow-hidden`}>
        {/* Top Bar (iOS Back Nav on Mobile + Desktop Title & Auto-Heal / Save Bar) */}
        <header className="shrink-0 border-b border-[var(--border)] bg-[var(--surface)] px-4 md:px-6 py-3">
          <div className={`${section === 'messages' ? 'max-w-[1200px]' : 'max-w-[1040px]'} mx-auto flex items-center justify-between gap-3`}>
            <div className="md:hidden flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => setMobileDetailOpen(false)}
                className="inline-flex items-center gap-0.5 text-[14.5px] font-medium text-[var(--accent)] shrink-0"
              >
                <ChevronLeft className="w-5 h-5 -ml-1" />
                <span>Settings</span>
              </button>
              <span className="text-[15px] font-semibold text-[var(--text)] truncate ml-1">
                {navItems.find((n) => n.key === section)?.label}
              </span>
            </div>

            <div className="hidden md:block">
              <h1 className="text-[20px] font-semibold tracking-tight text-[var(--text)]">
                {navItems.find((n) => n.key === section)?.label}
              </h1>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {section === 'health' && (
                <button
                  type="button"
                  disabled={healing}
                  onClick={() => void runAutoHeal()}
                  className="apple-btn apple-btn-primary !min-h-[34px] h-8 px-3.5 text-[13px]"
                >
                  <Sparkles className={`w-3.5 h-3.5 ${healing ? 'animate-spin' : ''}`} />
                  <span>{healing ? 'Fixing...' : 'Fix All'}</span>
                </button>
              )}
              {section === 'messages' && (
                <div className="flex items-center gap-2 text-[12px] font-semibold">
                  <span
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300"
                    title="Staged message starts as Skip by default"
                  >
                    <span className="w-2 h-2 rounded-full bg-amber-500" />
                    <span>Skip</span>
                  </span>
                  <span
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                    title="Guest messages default to Reply Not Required (readable in Inbox)"
                  >
                    <span className="w-2 h-2 rounded-full bg-emerald-500" />
                    <span>RNR</span>
                  </span>
                  <span className="hidden sm:inline-flex px-2.5 py-1 rounded-full bg-[var(--surface-2)] text-[var(--text-secondary)] tabular-nums">
                    {savingMsgCount > 0 ? 'Saving...' : `${activeMsgDefaultUnits}/${properties.length}`}
                  </span>
                </div>
              )}
              {section === 'availability' && (
                <div className="flex items-center gap-2 text-[12px] font-semibold">
                  <button
                    type="button"
                    onClick={() => !draft?.pricing_write_on && setSection('operations')}
                    title={
                      draft?.pricing_write_on
                        ? 'Live Beds24 calendar sync active · closes Day N+1 to Day 730 nightly at 00:05 JST'
                        : 'Live Pricing Upload is OFF — click to enable in Safety'
                    }
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full ${
                      draft?.pricing_write_on
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        : 'bg-amber-500/15 text-amber-700 dark:text-amber-300 cursor-pointer hover:bg-amber-500/25'
                    }`}
                  >
                    <span className={`w-2 h-2 rounded-full ${draft?.pricing_write_on ? 'bg-emerald-500' : 'bg-amber-500'}`} />
                    <span>{draft?.pricing_write_on ? 'Live · 00:05 JST' : 'Safe Preview'}</span>
                  </button>
                  <span className="hidden sm:inline-flex px-2.5 py-1 rounded-full bg-[var(--surface-2)] text-[var(--text-secondary)] tabular-nums">
                    {savingAvailCode ? 'Saving...' : `${activeAvailUnits}/${properties.length}`}
                  </span>
                </div>
              )}
              {(section === 'operations' || section === 'ai') && isDirty && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => saveSettings()}
                  className="apple-btn apple-btn-primary !min-h-[34px] h-8 px-4 text-[13px]"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Save</span>
                </button>
              )}
            </div>
          </div>
        </header>

        <div className="flex-1 min-h-0 overflow-y-auto px-4 md:px-6 py-5">
          <div className={`${section === 'messages' ? 'max-w-[1200px]' : 'max-w-[1040px]'} mx-auto pb-10`}>
            {section === 'health' ? (
              /* ====================== 1. SYSTEM HEALTH (1-SCREEN COCKPIT TILES) ====================== */
              <div className="space-y-5">
                <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] p-5 flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-3.5">
                    <span
                      className={`w-3.5 h-3.5 rounded-full shrink-0 ${
                        health?.overallStatus === 'error'
                          ? 'bg-red-500'
                          : health?.overallStatus === 'warning'
                            ? 'bg-amber-400'
                            : 'bg-emerald-500'
                      }`}
                    />
                    <div className="flex items-baseline gap-3">
                      <span className="text-[24px] font-bold tabular-nums">
                        {health ? `${health.pipelines.filter((p) => p.status === 'healthy').length}/${health.pipelines.length} OK` : '—'}
                      </span>
                      <span className="text-[13px] font-semibold text-[var(--text-secondary)]">
                        {health?.errorCount ? `${health.errorCount} errors` : '0 errors'}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 text-[12px] font-semibold">
                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[var(--surface-2)]">
                      <span className={`w-2 h-2 rounded-full ${beds24Configured ? 'bg-emerald-500' : 'bg-amber-400'}`} />
                      <span>Beds24</span>
                    </span>
                    <span className="px-3 py-1 rounded-full bg-[var(--surface-2)] tabular-nums">
                      {disk?.totalAppMb ?? 0} MB
                    </span>
                  </div>
                </div>

                {/* 7 Minimal Cockpit Pipeline Tiles (Tap any tile for exact details & fix) */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
                  {(health?.pipelines || []).map((p) => {
                    const dotCls = p.status === 'error' ? 'bg-red-500' : p.status === 'warning' ? 'bg-amber-400' : 'bg-emerald-500';
                    const heroVal =
                      p.status === 'error'
                        ? `${Math.max(1, p.issues.length)} err`
                        : p.status === 'warning'
                          ? `${p.issues.length}`
                          : p.pipeline_key === 'mirror_backup'
                            ? `${p.records_processed} MB`
                            : p.records_processed > 0
                              ? p.records_processed.toLocaleString()
                              : 'OK';
                    return (
                      <button
                        key={p.pipeline_key}
                        type="button"
                        onClick={() => setSelectedPipelineKey(p.pipeline_key)}
                        className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] hover:border-[var(--border-strong)] p-5 flex flex-col justify-between gap-4 text-left cursor-pointer transition-all active:scale-[0.985]"
                      >
                        <div className="flex items-center justify-between gap-2 w-full">
                          <span className="text-[13px] font-semibold text-[var(--text-secondary)] truncate">
                            {shortPipelineLabel(p.pipeline_key, p.label)}
                          </span>
                          <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${dotCls}`} />
                        </div>
                        <div className="flex items-end justify-between w-full">
                          <span className="text-[26px] font-bold tracking-tight tabular-nums leading-none">{heroVal}</span>
                          <ChevronRight className="w-4 h-4 text-[var(--text-secondary)] opacity-60" />
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : section === 'operations' && draft ? (
              /* ====================== 2. SAFETY & SYNC ====================== */
              <div className="space-y-5">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] p-5 space-y-4">
                    <div className="flex items-center justify-between">
                      <span className="flex items-center gap-2.5 text-[15px] font-bold">
                        <span className={`w-2.5 h-2.5 rounded-full ${draft.write_on ? 'bg-emerald-500' : 'bg-amber-400'}`} />
                        <span>Guest Sending</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => (draft.write_on ? saveSettings({ write_on: false, send_mode: 'SHADOW_SAFE' }) : setConfirmModal('messages'))}
                        className="px-3 py-1 rounded-full text-[12px] font-semibold bg-[var(--surface-2)] cursor-pointer"
                      >
                        {draft.write_on ? 'Live' : 'Safe'}
                      </button>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      {(['SHADOW_SAFE', 'LIVE_MANUAL', 'LIVE_AUTO'] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => {
                            if (m !== 'SHADOW_SAFE' && !draft.write_on) setConfirmModal('messages');
                            else setDraft({ ...draft, send_mode: m, write_on: m !== 'SHADOW_SAFE' });
                          }}
                          className={`py-2 px-2 rounded-xl text-[12px] font-semibold border cursor-pointer ${
                            draft.send_mode === m
                              ? 'bg-[var(--accent)] text-white border-transparent'
                              : 'bg-[var(--surface-2)] text-[var(--text)] border-[var(--border)]'
                          }`}
                        >
                          {m === 'SHADOW_SAFE' ? 'Safe' : m === 'LIVE_MANUAL' ? 'Manual' : 'Auto'}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] p-5 flex items-center justify-between gap-4">
                    <span className="flex items-center gap-2.5 text-[15px] font-bold">
                      <span className={`w-2.5 h-2.5 rounded-full ${draft.pricing_write_on ? 'bg-emerald-500' : 'bg-amber-400'}`} />
                      <span>Price Uploads</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => (draft.pricing_write_on ? saveSettings({ pricing_write_on: false }) : setConfirmModal('pricing'))}
                      className="apple-btn h-9 px-4 rounded-xl text-[13px] font-semibold"
                    >
                      {draft.pricing_write_on ? 'Live' : 'Safe Preview'}
                    </button>
                  </div>
                </div>

                <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] p-5 space-y-4">
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                    {(
                      [
                        ['sync_min', 'Booking Sync (min)'],
                        ['poll_min', 'Inbox Poll (min)'],
                        ['pricing_collect_hours', 'Comp Cycle (hrs)'],
                        ['due_warning_hours', 'Due Warning (hrs)'],
                        ['enq_retire_hours', 'Enquiry Expiry (hrs)'],
                        ['ssd_limit_mb', 'Disk Cap (MB)'],
                      ] as const
                    ).map(([key, label]) => (
                      <label key={key} className="space-y-1">
                        <span className="text-[12px] font-semibold text-[var(--text-secondary)]">{label}</span>
                        <input
                          type="number"
                          value={draft[key]}
                          onChange={(e) => setDraft({ ...draft, [key]: Number(e.target.value) })}
                          className="apple-input w-full h-10 px-3 text-[15px] font-bold tabular-nums"
                        />
                      </label>
                    ))}
                    <label className="space-y-1">
                      <span className="text-[12px] font-semibold text-[var(--text-secondary)]">Comp Update Time</span>
                      <input
                        type="time"
                        value={draft.pricing_collect_time || '01:00'}
                        onChange={(e) => setDraft({ ...draft, pricing_collect_time: e.target.value })}
                        className="apple-input w-full h-10 px-3 text-[15px] font-bold tabular-nums"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[12px] font-semibold text-[var(--text-secondary)]">Comp Timezone</span>
                      <select
                        value={draft.pricing_collect_tz || 'JST'}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            pricing_collect_tz: e.target.value as AppSettings['pricing_collect_tz'],
                          })
                        }
                        className="apple-input w-full h-10 px-3 text-[14px] font-bold"
                      >
                        <option value="JST">JST (UTC+9)</option>
                        <option value="AEST">AEST (UTC+10)</option>
                        <option value="AEDT">AEDT (UTC+11)</option>
                        <option value="UTC">UTC</option>
                      </select>
                    </label>
                  </div>

                  {disk && (
                    <div className="pt-3 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-4">
                      <div className="flex items-center gap-3 min-w-[200px] flex-1">
                        <HardDrive className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
                        <div className="flex-1 space-y-1">
                          <div className="flex justify-between text-[12px] font-semibold tabular-nums">
                            <span>{disk.totalAppMb} / {disk.ssdLimitMb} MB</span>
                            <span className="text-[var(--text-secondary)]">{disk.freeGb} GB free</span>
                          </div>
                          <div className="w-full h-2 rounded-full bg-[var(--surface-2)] overflow-hidden">
                            <div
                              className={`h-full rounded-full ${disk.overLimit ? 'bg-[var(--danger)]' : 'bg-[var(--accent)]'}`}
                              style={{ width: `${Math.min(100, Math.round((disk.totalAppMb / Math.max(1, disk.ssdLimitMb)) * 100))}%` }}
                            />
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={retryingKey === 'mirror_backup'}
                        onClick={() => retryPipeline('mirror_backup')}
                        className="apple-btn text-[13px]"
                      >
                        <Database className="w-4 h-4" />
                        <span>Backup Now</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ) : section === 'messages' ? (
              /* ====================== 2.5 MESSAGES DEFAULTS (ALL 14 UNITS × 10 STAGES + RNR) ====================== */
              <div className="space-y-4">
                <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-[12.5px]">
                      <thead>
                        <tr className="border-b border-[var(--border)] bg-[var(--surface-2)]/70 text-[11px] uppercase tracking-wider text-[var(--text-secondary)]">
                          <th
                            className="py-2.5 pl-4 pr-3 font-semibold sticky left-0 z-20 bg-[var(--surface-2)] min-w-[144px]"
                            title="Property name"
                          >
                            Unit
                          </th>
                          <th
                            className="py-2.5 px-2 font-semibold text-center whitespace-nowrap"
                            title="Toggle all 10 staged messages and default RNR for this property"
                          >
                            All
                          </th>
                          {STAGE_COLUMNS.map((col) => (
                            <th
                              key={col.key}
                              className="py-2.5 px-1.5 font-semibold text-center whitespace-nowrap"
                              title={`${col.label} — Skip by default`}
                            >
                              {col.short}
                            </th>
                          ))}
                          <th
                            className="py-2.5 pl-2.5 pr-3.5 font-semibold text-center whitespace-nowrap border-l border-[var(--border)]"
                            title="Default guest messages to Reply Not Required (RNR) while keeping them readable in Inbox"
                          >
                            RNR
                          </th>
                        </tr>
                      </thead>
                      {propsByRegion.map(([region, list]) => {
                        const regionAllOn =
                          list.length > 0 &&
                          list.every((p) => {
                            const cfg = msgDefaults[p.code];
                            return Boolean(cfg?.defaultRnr && TEMPLATE_KEYS.every((k) => cfg.skipStages?.[k] === true));
                          });
                        const regionAnyOn = list.some((p) => {
                          const cfg = msgDefaults[p.code];
                          return Boolean(cfg?.defaultRnr || TEMPLATE_KEYS.some((k) => cfg?.skipStages?.[k] === true));
                        });
                        const regionActiveCount = list.filter((p) => {
                          const cfg = msgDefaults[p.code];
                          return Boolean(cfg?.defaultRnr || TEMPLATE_KEYS.some((k) => cfg?.skipStages?.[k] === true));
                        }).length;

                        const toggleRegionAll = () => {
                          const nextVal = !regionAllOn;
                          const allSkip: Partial<Record<TemplateKey, boolean>> = {};
                          for (const k of TEMPLATE_KEYS) allSkip[k] = nextVal;
                          const updates: Record<string, { skipStages: Partial<Record<TemplateKey, boolean>>; defaultRnr: boolean }> = {};
                          for (const p of list) {
                            updates[p.code] = { skipStages: allSkip, defaultRnr: nextVal };
                          }
                          applyMessageDefaultPatch(
                            updates,
                            `${region}: ${nextVal ? 'All Skip + RNR on' : 'All defaults off'}`
                          );
                        };

                        return (
                          <tbody key={region} className="divide-y divide-[var(--border)]/70">
                            <tr className="bg-[var(--surface-2)]/40 border-t border-[var(--border)]">
                              <td className="py-1.5 pl-4 pr-3 sticky left-0 z-10 bg-[var(--surface-2)]/95">
                                <div className="flex items-center gap-1.5">
                                  <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                                    {region}
                                  </span>
                                  <span className="text-[11px] font-medium text-[var(--text-secondary)]/70 tabular-nums">
                                    {list.length}
                                  </span>
                                </div>
                              </td>
                              <td className="py-1.5 px-2 text-center">
                                <button
                                  type="button"
                                  onClick={toggleRegionAll}
                                  title={`${regionAllOn ? 'Disable' : 'Enable'} Skip + RNR for all ${list.length} ${region} units`}
                                  className={`h-6 min-w-[42px] px-2 rounded-md text-[10.5px] font-semibold transition-colors cursor-pointer tabular-nums ${
                                    regionAllOn
                                      ? 'bg-[var(--accent)] text-white'
                                      : regionAnyOn
                                        ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                                        : 'bg-[var(--surface)] text-[var(--text-secondary)] border border-[var(--border)] hover:text-[var(--text)]'
                                  }`}
                                >
                                  {regionAllOn ? 'All' : regionAnyOn ? `${regionActiveCount}/${list.length}` : 'Off'}
                                </button>
                              </td>
                              <td colSpan={STAGE_COLUMNS.length} />
                              <td className="border-l border-[var(--border)]" />
                            </tr>
                            {list.map((prop) => {
                              const cfg = msgDefaults[prop.code];
                              const skipMap = cfg?.skipStages || {};
                              const rnrOn = cfg?.defaultRnr === true;
                              const onCount =
                                TEMPLATE_KEYS.reduce((acc, k) => acc + (skipMap[k] === true ? 1 : 0), 0) + (rnrOn ? 1 : 0);
                              const totalCols = TEMPLATE_KEYS.length + 1;
                              const allOn = onCount === totalCols;

                              const toggleRowAll = () => {
                                const nextVal = !allOn;
                                const allSkip: Partial<Record<TemplateKey, boolean>> = {};
                                for (const k of TEMPLATE_KEYS) allSkip[k] = nextVal;
                                applyMessageDefaultPatch(
                                  { [prop.code]: { skipStages: allSkip, defaultRnr: nextVal } },
                                  `${prop.name_en}: ${nextVal ? 'All Skip + RNR on' : 'All defaults off'}`
                                );
                              };

                              return (
                                <tr key={prop.id} className="hover:bg-[var(--surface-hover)]/45 transition-colors">
                                  <td
                                    className="py-2 pl-4 pr-3 font-semibold text-[var(--text)] sticky left-0 z-10 bg-[var(--surface)] whitespace-nowrap"
                                    title={`${prop.name_en} (${prop.region})`}
                                  >
                                    <span className="block max-w-[140px] truncate">{prop.name_en}</span>
                                  </td>
                                  <td className="py-1.5 px-2 text-center">
                                    <button
                                      type="button"
                                      onClick={toggleRowAll}
                                      title={`${allOn ? 'Disable' : 'Enable'} all 10 staged messages + RNR for ${prop.name_en}`}
                                      className={`h-7 min-w-[44px] px-2 rounded-lg text-[11px] font-semibold transition-all cursor-pointer tabular-nums ${
                                        allOn
                                          ? 'bg-[var(--accent)] text-white shadow-xs'
                                          : onCount > 0
                                            ? 'bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent)]/30'
                                            : 'bg-[var(--surface-2)] text-[var(--text-secondary)] hover:text-[var(--text)]'
                                      }`}
                                    >
                                      {allOn ? 'All' : onCount > 0 ? `${onCount}/${totalCols}` : 'Off'}
                                    </button>
                                  </td>
                                  {STAGE_COLUMNS.map((col) => {
                                    const isSkip = skipMap[col.key] === true;
                                    return (
                                      <td key={col.key} className="py-1.5 px-1 text-center">
                                        <button
                                          type="button"
                                          aria-pressed={isSkip}
                                          onClick={() =>
                                            applyMessageDefaultPatch({
                                              [prop.code]: { skipStages: { [col.key]: !isSkip } },
                                            })
                                          }
                                          title={`${prop.name_en} · ${col.label}: ${isSkip ? 'Skip by default (click to disable)' : 'Normal (click to Skip by default)'}`}
                                          className={`h-7 w-[44px] rounded-lg text-[11px] transition-all cursor-pointer ${
                                            isSkip
                                              ? 'bg-amber-500/18 text-amber-700 dark:text-amber-300 border border-amber-500/35 font-semibold'
                                              : 'bg-transparent text-[var(--text-secondary)]/45 border border-transparent hover:border-[var(--border-strong)] hover:bg-[var(--surface-2)] hover:text-[var(--text-secondary)]'
                                          }`}
                                        >
                                          {isSkip ? 'Skip' : '—'}
                                        </button>
                                      </td>
                                    );
                                  })}
                                  <td className="py-1.5 pl-2.5 pr-3.5 text-center border-l border-[var(--border)]">
                                    <button
                                      type="button"
                                      aria-pressed={rnrOn}
                                      onClick={() =>
                                        applyMessageDefaultPatch(
                                          { [prop.code]: { defaultRnr: !rnrOn } },
                                          `${prop.name_en}: RNR ${!rnrOn ? 'on' : 'off'}`
                                        )
                                      }
                                      title={`${prop.name_en} · Guest Messages: ${rnrOn ? 'RNR by default (click to disable)' : 'Normal reply tracking (click for default RNR)'}`}
                                      className={`h-7 w-[48px] rounded-lg text-[11px] transition-all cursor-pointer ${
                                        rnrOn
                                          ? 'bg-emerald-500/18 text-emerald-700 dark:text-emerald-300 border border-emerald-500/35 font-semibold'
                                          : 'bg-transparent text-[var(--text-secondary)]/45 border border-transparent hover:border-[var(--border-strong)] hover:bg-[var(--surface-2)] hover:text-[var(--text-secondary)]'
                                      }`}
                                    >
                                      {rnrOn ? 'RNR' : '—'}
                                    </button>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        );
                      })}
                    </table>
                  </div>
                </div>
              </div>
            ) : section === 'availability' ? (
              /* ====================== 2.6 AVAILABILITY WINDOW (14 UNITS × WINDOW DAYS + ROLL-IN PRICE) ====================== */
              <div className="space-y-4">
                <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-[12.5px]">
                      <thead>
                        <tr className="border-b border-[var(--border)] bg-[var(--surface-2)]/70 text-[11px] uppercase tracking-wider text-[var(--text-secondary)]">
                          <th
                            className="py-2.5 pl-4 pr-3 font-semibold sticky left-0 z-20 bg-[var(--surface-2)] min-w-[144px]"
                            title="Property name"
                          >
                            Unit
                          </th>
                          <th
                            className="py-2.5 px-2.5 font-semibold text-center whitespace-nowrap"
                            title="Enable nightly 00:05 JST rolling Inventory = 0 past window"
                          >
                            Auto
                          </th>
                          <th
                            className="py-2.5 px-3 font-semibold text-right whitespace-nowrap"
                            title="Open availability window in rolling days (1–730). Dates past window through Day 730 are set to Inventory = 0."
                          >
                            Window (Days)
                          </th>
                          <th
                            className="py-2.5 px-3 font-semibold text-right whitespace-nowrap"
                            title="Nightly price (JPY) written to Beds24 when a new day rolls into the open window"
                          >
                            Roll-in Price (¥)
                          </th>
                          <th
                            className="py-2.5 px-3 font-semibold whitespace-nowrap"
                            title="Latest sync result (hover row status for full details)"
                          >
                            Status
                          </th>
                          <th
                            className="py-2.5 pl-2 pr-4 font-semibold text-right whitespace-nowrap"
                            title="Apply Inventory = 0 past window to Beds24 immediately for this unit"
                          >
                            Run
                          </th>
                        </tr>
                      </thead>
                      {propsByRegion.map(([region, list]) => {
                        const regionActive = list.filter((p) => availRules[p.code]?.enabled === true).length;
                        return (
                          <tbody key={region} className="divide-y divide-[var(--border)]/70">
                            <tr className="bg-[var(--surface-2)]/40 border-t border-[var(--border)]">
                              <td className="py-1.5 pl-4 pr-3 sticky left-0 z-10 bg-[var(--surface-2)]/95">
                                <div className="flex items-center gap-1.5">
                                  <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                                    {region}
                                  </span>
                                  <span className="text-[11px] font-medium text-[var(--text-secondary)]/70 tabular-nums">
                                    {regionActive}/{list.length}
                                  </span>
                                </div>
                              </td>
                              <td colSpan={5} />
                            </tr>
                            {list.map((prop) => {
                              const rule = availRules[prop.code];
                              const enabled = rule?.enabled === true;
                              const inp = getAvailInput(prop.code);
                              const isSaving = savingAvailCode === prop.code;
                              const isApplying = applyingAvailCode === prop.code;

                              const commitInputs = () => {
                                const w = Math.round(Number(inp.windowDays));
                                const p = inp.rollInPriceJpy.trim() === '' ? 0 : Math.round(Number(inp.rollInPriceJpy));
                                if (!Number.isFinite(w) || w < 1 || w > 730) {
                                  showToast('Window must be 1–730 days', 'err');
                                  return;
                                }
                                if (!Number.isFinite(p) || p < 0) {
                                  showToast('Invalid price', 'err');
                                  return;
                                }
                                if (w === (rule?.windowDays ?? 180) && p === (rule?.rollInPriceJpy ?? 0)) {
                                  setAvailInputs((prev) => {
                                    const next = { ...prev };
                                    delete next[prop.code];
                                    return next;
                                  });
                                  return;
                                }
                                void saveAvailabilityRule(prop.code, { windowDays: w, rollInPriceJpy: p });
                              };

                              const toggleEnabled = () => {
                                const nextEnabled = !enabled;
                                const w = Math.round(Number(inp.windowDays));
                                const p = inp.rollInPriceJpy.trim() === '' ? 0 : Math.round(Number(inp.rollInPriceJpy));
                                if (nextEnabled && (!Number.isFinite(p) || p < 1000)) {
                                  showToast(`${prop.name_en}: Set Roll-in Price (≥ ¥1,000) first`, 'err');
                                  return;
                                }
                                void saveAvailabilityRule(
                                  prop.code,
                                  {
                                    enabled: nextEnabled,
                                    windowDays: Number.isFinite(w) && w >= 1 && w <= 730 ? w : rule?.windowDays ?? 180,
                                    rollInPriceJpy: Number.isFinite(p) && p >= 0 ? p : rule?.rollInPriceJpy ?? 0,
                                  },
                                  `${prop.name_en}: Auto ${nextEnabled ? 'On' : 'Off'}`
                                );
                              };

                              const statusDot = rule?.lastError
                                ? 'bg-red-500'
                                : rule?.lastAppliedDateJst
                                  ? 'bg-emerald-500'
                                  : enabled
                                    ? 'bg-amber-400'
                                    : 'bg-[var(--text-secondary)]/35';
                              const statusLabel = rule?.lastError
                                ? 'Error'
                                : rule?.lastAppliedDateJst
                                  ? `Synced ${rule.lastAppliedDateJst.slice(5)}`
                                  : enabled
                                    ? 'Ready'
                                    : 'Off';
                              const statusTitle =
                                rule?.lastError || rule?.lastResult || (enabled ? 'Pending first run' : 'Disabled');

                              return (
                                <tr key={prop.id} className="hover:bg-[var(--surface-hover)]/45 transition-colors">
                                  <td
                                    className="py-2 pl-4 pr-3 font-semibold text-[var(--text)] sticky left-0 z-10 bg-[var(--surface)] whitespace-nowrap"
                                    title={`${prop.name_en} (${prop.region})`}
                                  >
                                    <span className="block max-w-[140px] truncate">{prop.name_en}</span>
                                  </td>
                                  <td className="py-1.5 px-2.5 text-center">
                                    <button
                                      type="button"
                                      aria-pressed={enabled}
                                      disabled={isSaving || isApplying}
                                      onClick={toggleEnabled}
                                      title={`${prop.name_en}: ${enabled ? 'Nightly rolling window active (click to turn Off)' : 'Off (click to turn On)'}`}
                                      className={`h-7 min-w-[46px] px-2.5 rounded-lg text-[11px] font-semibold transition-all cursor-pointer ${
                                        enabled
                                          ? 'bg-emerald-500/18 text-emerald-700 dark:text-emerald-300 border border-emerald-500/35'
                                          : 'bg-[var(--surface-2)] text-[var(--text-secondary)] border border-transparent hover:border-[var(--border-strong)] hover:text-[var(--text)]'
                                      }`}
                                    >
                                      {enabled ? 'On' : 'Off'}
                                    </button>
                                  </td>
                                  <td className="py-1.5 px-3 text-right">
                                    <div className="inline-flex items-center justify-end gap-1">
                                      <input
                                        type="number"
                                        min={1}
                                        max={730}
                                        step={1}
                                        aria-label={`${prop.name_en} availability window days`}
                                        value={inp.windowDays}
                                        onChange={(e) =>
                                          setAvailInputs((prev) => ({
                                            ...prev,
                                            [prop.code]: { ...getAvailInput(prop.code), windowDays: e.target.value },
                                          }))
                                        }
                                        onBlur={commitInputs}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
                                        }}
                                        className="w-[74px] h-7 px-2 rounded-lg bg-[var(--surface-2)] border border-[var(--border)] text-right text-[12.5px] font-semibold tabular-nums text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                                      />
                                      <span className="text-[11px] text-[var(--text-secondary)]">d</span>
                                    </div>
                                  </td>
                                  <td className="py-1.5 px-3 text-right">
                                    <div className="inline-flex items-center justify-end gap-1">
                                      <span className="text-[11px] text-[var(--text-secondary)]">¥</span>
                                      <input
                                        type="number"
                                        min={1000}
                                        max={2000000}
                                        step={500}
                                        placeholder="30000"
                                        aria-label={`${prop.name_en} roll-in price JPY`}
                                        value={inp.rollInPriceJpy}
                                        onChange={(e) =>
                                          setAvailInputs((prev) => ({
                                            ...prev,
                                            [prop.code]: { ...getAvailInput(prop.code), rollInPriceJpy: e.target.value },
                                          }))
                                        }
                                        onBlur={commitInputs}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
                                        }}
                                        className="w-[96px] h-7 px-2 rounded-lg bg-[var(--surface-2)] border border-[var(--border)] text-right text-[12.5px] font-semibold tabular-nums text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                                      />
                                    </div>
                                  </td>
                                  <td className="py-1.5 px-3 whitespace-nowrap" title={statusTitle}>
                                    <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-secondary)]">
                                      <span className={`w-2 h-2 rounded-full shrink-0 ${statusDot}`} />
                                      <span className="max-w-[120px] truncate">{statusLabel}</span>
                                    </span>
                                  </td>
                                  <td className="py-1.5 pl-2 pr-4 text-right">
                                    <button
                                      type="button"
                                      disabled={isApplying || isSaving || !draft?.pricing_write_on}
                                      onClick={() => void applyAvailabilityRule(prop)}
                                      title={
                                        !draft?.pricing_write_on
                                          ? 'Enable Live Pricing Upload in Safety first'
                                          : `Push Inventory = 0 past Day ${inp.windowDays || 180} (through Day 730) for ${prop.name_en}`
                                      }
                                      className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg text-[11px] font-semibold bg-[var(--surface-2)] border border-[var(--border)] text-[var(--text)] hover:bg-[var(--accent)] hover:text-white hover:border-[var(--accent)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                                    >
                                      {isApplying ? (
                                        <RefreshCw className="w-3 h-3 animate-spin" />
                                      ) : (
                                        <Play className="w-3 h-3" />
                                      )}
                                      <span>{isApplying ? 'Applying' : 'Apply'}</span>
                                    </button>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        );
                      })}
                    </table>
                  </div>
                </div>
              </div>
            ) : section === 'ai' && draft ? (
              /* ====================== 3. AI MODELS ====================== */
              <div className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] p-5 space-y-2.5">
                    <h3 className="text-[14px] font-bold text-[var(--text-secondary)]">Messages &amp; Reviews</h3>
                    <select
                      value={draft.ai_model_fast}
                      onChange={(e) => setDraft({ ...draft, ai_model_fast: e.target.value })}
                      className="apple-input w-full h-10 px-3 text-[14px] font-semibold"
                    >
                      {allowedModels.map((m) => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                  </div>

                  <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] p-5 space-y-2.5">
                    <h3 className="text-[14px] font-bold text-[var(--text-secondary)]">Pricing &amp; Reports</h3>
                    <select
                      value={draft.ai_model_pro}
                      onChange={(e) => setDraft({ ...draft, ai_model_pro: e.target.value })}
                      className="apple-input w-full h-10 px-3 text-[14px] font-semibold"
                    >
                      {allowedModels.map((m) => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] p-5 flex items-center justify-between gap-4">
                  <h3 className="text-[14px] font-bold text-[var(--text-secondary)]">Depth</h3>
                  <div className="inline-flex p-0.5 rounded-xl bg-[var(--surface-2)] border border-[var(--border)]">
                    {(['low', 'medium', 'high'] as AiEffort[]).map((ef) => (
                      <button
                        key={ef}
                        type="button"
                        onClick={() => setDraft({ ...draft, ai_effort: ef })}
                        className={`px-4 py-1.5 rounded-[10px] text-[13px] font-semibold capitalize cursor-pointer ${
                          draft.ai_effort === ef ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm' : 'text-[var(--text-secondary)]'
                        }`}
                      >
                        {ef}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="rounded-3xl bg-[var(--surface)] border border-[var(--border)] p-4 flex items-center gap-5 text-[13px] font-semibold">
                  <span className="inline-flex items-center gap-2">
                    <span className={`w-2 h-2 rounded-full ${agyInstalled ? 'bg-emerald-500' : 'bg-amber-400'}`} />
                    <span>Antigravity</span>
                  </span>
                  <span className="inline-flex items-center gap-2">
                    <span className={`w-2 h-2 rounded-full ${geminiInstalled ? 'bg-emerald-500' : 'bg-amber-400'}`} />
                    <span>Gemini</span>
                  </span>
                </div>
              </div>
            ) : section === 'team' ? (
              /* ====================== 4. TEAM ====================== */
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-[13px] font-semibold text-[var(--text-secondary)]">{users.length} members</span>
                  <button type="button" onClick={() => setAddingUser((v) => !v)} className="apple-btn apple-btn-primary !min-h-[34px] h-8 px-3 text-[13px]">
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add</span>
                  </button>
                </div>

                {addingUser && (
                  <div className="rounded-2xl bg-[var(--surface)] border border-[var(--accent)]/45 p-5 space-y-3.5">
                    <h3 className="text-[15px] font-semibold text-[var(--text)]">Create Team Account</h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                      <input
                        type="text"
                        placeholder="Username / Email"
                        value={newUser.email}
                        onChange={(e) => setNewUser({ ...newUser, email: e.target.value })}
                        className="apple-input h-9 px-3 text-[13.5px]"
                      />
                      <input
                        type="text"
                        placeholder="Display Name"
                        value={newUser.name}
                        onChange={(e) => setNewUser({ ...newUser, name: e.target.value })}
                        className="apple-input h-9 px-3 text-[13.5px]"
                      />
                      <input
                        type="password"
                        placeholder="Password (8+ chars + num)"
                        value={newUser.password}
                        onChange={(e) => setNewUser({ ...newUser, password: e.target.value })}
                        className="apple-input h-9 px-3 text-[13.5px]"
                      />
                      <select
                        value={newUser.role}
                        onChange={(e) => setNewUser({ ...newUser, role: e.target.value as 'owner' | 'manager' | 'cleaner' })}
                        className="apple-input h-9 px-3 text-[13.5px]"
                      >
                        <option value="manager">Manager</option>
                        <option value="owner">Admin</option>
                        <option value="cleaner">Cleaner</option>
                      </select>
                    </div>
                    <div className="flex justify-end gap-2">
                      <button type="button" onClick={() => setAddingUser(false)} className="apple-btn !min-h-[34px] text-[13px]">
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          void mutateUser({ action: 'create_user', ...newUser }, `Added ${newUser.email}`).then(() => {
                            setAddingUser(false);
                            setNewUser({ email: '', name: '', password: '', role: 'manager', uiLang: 'ja' });
                          });
                        }}
                        className="apple-btn apple-btn-primary !min-h-[34px] text-[13px]"
                      >
                        Create User
                      </button>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 lg:grid-cols-[300px_minmax(0,1fr)] gap-4 items-start">
                  {/* User Directory List */}
                  <div className="rounded-2xl bg-[var(--surface)] border border-[var(--border)] overflow-hidden divide-y divide-[var(--border)]">
                    {users.map((u) => {
                      const active = selectedUser?.id === u.id;
                      return (
                        <button
                          key={u.id}
                          type="button"
                          onClick={() => setSelectedUserId(u.id)}
                          className={`w-full px-4 py-3 text-left flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                            active ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--surface-hover)]'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="text-[14px] font-semibold text-[var(--text)] truncate">{u.name || u.email}</div>
                            <div className="text-[12px] text-[var(--text-secondary)] truncate">{u.email}</div>
                          </div>
                          <span
                            className={`text-[11px] font-semibold px-2 py-0.5 rounded-full shrink-0 ${
                              u.role === 'owner'
                                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                                : u.active
                                  ? 'bg-[var(--ok-soft)] text-[var(--ok)]'
                                  : 'bg-[var(--surface-2)] text-[var(--text-secondary)]'
                            }`}
                          >
                            {u.role === 'owner'
                              ? 'Admin'
                              : !u.active
                                ? 'Paused'
                                : u.role === 'cleaner'
                                  ? 'Cleaner'
                                  : 'Manager'}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Selected User Access Card */}
                  {selectedUser && (
                    <div className="rounded-2xl bg-[var(--surface)] border border-[var(--border)] p-5 space-y-5">
                      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--border)]">
                        <div>
                          <h3 className="text-[16px] font-semibold text-[var(--text)]">{selectedUser.name || selectedUser.email}</h3>
                          <p className="text-[12.5px] text-[var(--text-secondary)]">
                            {selectedUser.email} · {selectedUser.role === 'owner' ? 'Admin' : selectedUser.role === 'cleaner' ? 'Cleaner (Ops only)' : 'Manager'}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <select
                            value={selectedUser.ui_lang}
                            onChange={(e) =>
                              mutateUser({ action: 'update_user_access', userId: selectedUser.id, uiLang: e.target.value }, 'Language updated')
                            }
                            className="apple-input !min-h-[34px] h-8 px-2.5 text-[12.5px]"
                          >
                            <option value="en">EN</option>
                            <option value="ja">日本語</option>
                          </select>
                          <button
                            type="button"
                            onClick={() => setResetPwUserId(resetPwUserId === selectedUser.id ? null : selectedUser.id)}
                            className="apple-btn !min-h-[34px] h-8 px-3 text-[12.5px]"
                          >
                            <KeyRound className="w-3.5 h-3.5" />
                            <span>Reset Password</span>
                          </button>
                        </div>
                      </div>

                      {resetPwUserId === selectedUser.id && (
                        <div className="flex items-center gap-2 p-3 rounded-xl bg-[var(--surface-2)]">
                          <input
                            type="password"
                            value={resetPwVal}
                            onChange={(e) => setResetPwVal(e.target.value)}
                            placeholder="New password (8+ chars, letter + number)"
                            className="apple-input h-9 px-3 text-[13px] flex-1"
                          />
                          <button
                            type="button"
                            disabled={busy || !resetPwVal}
                            onClick={() => {
                              void mutateUser(
                                { action: 'reset_password', userId: selectedUser.id, password: resetPwVal },
                                'Password updated'
                              ).then(() => {
                                setResetPwUserId(null);
                                setResetPwVal('');
                              });
                            }}
                            className="apple-btn apple-btn-primary !min-h-[34px] h-9 px-3 text-[13px]"
                          >
                            Save
                          </button>
                        </div>
                      )}

                      {selectedUser.role === 'owner' ? (
                        <div className="rounded-xl bg-[var(--surface-2)]/70 p-4 text-[13.5px] text-[var(--text-secondary)]">
                          Admin accounts automatically have full access to all {properties.length} properties and System Settings.
                        </div>
                      ) : (
                        <div className="space-y-4">
                          <div className="flex items-center justify-between">
                            <span className="text-[13.5px] font-semibold text-[var(--text)]">
                              Assigned Properties ({selectedUser.propertyIds.length}/{properties.length})
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                mutateUser(
                                  { action: 'update_user_access', userId: selectedUser.id, active: !selectedUser.active },
                                  selectedUser.active ? 'Account paused' : 'Account activated'
                                )
                              }
                              className="text-[12.5px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                            >
                              {selectedUser.active ? 'Pause Account' : 'Activate Account'}
                            </button>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                            {propsByRegion.map(([region, list]) => (
                              <div key={region} className="space-y-2">
                                <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                                  {region}
                                </div>
                                <div className="space-y-1.5">
                                  {list.map((p) => {
                                    const checked = selectedUser.propertyIds.includes(p.id);
                                    return (
                                      <label
                                        key={p.id}
                                        className="flex items-center gap-2 text-[13.5px] text-[var(--text)] cursor-pointer select-none"
                                      >
                                        <input
                                          type="checkbox"
                                          checked={checked}
                                          onChange={() => {
                                            const next = checked
                                              ? selectedUser.propertyIds.filter((x) => x !== p.id)
                                              : [...selectedUser.propertyIds, p.id];
                                            void mutateUser(
                                              { action: 'update_user_access', userId: selectedUser.id, propertyIds: next },
                                              'Property access updated'
                                            );
                                          }}
                                          className="accent-[var(--accent)]"
                                        />
                                        <span>{p.name_en}</span>
                                      </label>
                                    );
                                  })}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              /* ====================== 5. TAX & ACCOUNTING RULES ====================== */
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-[13.5px] text-[var(--text-secondary)]">
                    Accommodation tax rules applied automatically in <strong>Reports → Accommodation Tax</strong> using actual guest counts (<code className="text-[12.5px] px-1 py-0.5 rounded bg-[var(--surface-2)]">Act_TTL × Nights</code>).
                  </p>
                  <button
                    type="button"
                    onClick={() => setAddingTax((v) => !v)}
                    className="apple-btn apple-btn-primary !min-h-[34px] h-8 px-3 text-[13px]"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Tax Tier</span>
                  </button>
                </div>

                {addingTax && (
                  <div className="rounded-2xl bg-[var(--surface)] border border-[var(--accent)]/45 p-5 space-y-3.5">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <input
                        type="text"
                        placeholder="Jurisdiction (e.g. Sapporo City)"
                        value={taxDraft.jurisdiction}
                        onChange={(e) => setTaxDraft({ ...taxDraft, jurisdiction: e.target.value })}
                        className="apple-input h-9 px-3 text-[13.5px]"
                      />
                      <select
                        value={taxDraft.scope_region}
                        onChange={(e) => setTaxDraft({ ...taxDraft, scope_region: e.target.value })}
                        className="apple-input h-9 px-3 text-[13.5px]"
                      >
                        <option value="ALL">All Regions (Prefectural)</option>
                        <option value="Sapporo">Sapporo</option>
                        <option value="Otaru">Otaru</option>
                        <option value="Furano">Furano</option>
                      </select>
                      <input
                        type="text"
                        placeholder="Tier Label"
                        value={taxDraft.tier_label}
                        onChange={(e) => setTaxDraft({ ...taxDraft, tier_label: e.target.value })}
                        className="apple-input h-9 px-3 text-[13.5px]"
                      />
                      <input
                        type="number"
                        placeholder="Min ¥/person/night"
                        value={taxDraft.min_nightly_jpy}
                        onChange={(e) => setTaxDraft({ ...taxDraft, min_nightly_jpy: e.target.value })}
                        className="apple-input h-9 px-3 text-[13.5px]"
                      />
                      <input
                        type="number"
                        placeholder="Max ¥ (blank = none)"
                        value={taxDraft.max_nightly_jpy}
                        onChange={(e) => setTaxDraft({ ...taxDraft, max_nightly_jpy: e.target.value })}
                        className="apple-input h-9 px-3 text-[13.5px]"
                      />
                      <input
                        type="number"
                        placeholder="Tax ¥/person/night"
                        value={taxDraft.tax_per_person_night}
                        onChange={(e) => setTaxDraft({ ...taxDraft, tax_per_person_night: e.target.value })}
                        className="apple-input h-9 px-3 text-[13.5px]"
                      />
                    </div>
                    <div className="flex justify-end gap-2">
                      <button type="button" onClick={() => setAddingTax(false)} className="apple-btn !min-h-[34px] text-[13px]">
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          saveTaxRuleRow({
                            jurisdiction: taxDraft.jurisdiction,
                            scope_region: taxDraft.scope_region,
                            tier_label: taxDraft.tier_label || `¥${taxDraft.min_nightly_jpy}+`,
                            min_nightly_jpy: Number(taxDraft.min_nightly_jpy || 0),
                            max_nightly_jpy: taxDraft.max_nightly_jpy ? Number(taxDraft.max_nightly_jpy) : null,
                            tax_per_person_night: Number(taxDraft.tax_per_person_night || 0),
                            effective_from: taxDraft.effective_from,
                            note: taxDraft.note || null,
                          })
                        }
                        className="apple-btn apple-btn-primary !min-h-[34px] text-[13px]"
                      >
                        Save Tier
                      </button>
                    </div>
                  </div>
                )}

                <div className="rounded-2xl bg-[var(--surface)] border border-[var(--border)] overflow-x-auto">
                  <table className="w-full text-left border-collapse text-[13.5px]">
                    <thead>
                      <tr className="border-b border-[var(--border)] text-[11.5px] uppercase tracking-wider text-[var(--text-secondary)] bg-[var(--surface-2)]/50">
                        <th className="py-3 px-4 font-semibold">Jurisdiction</th>
                        <th className="py-3 px-4 font-semibold">Region</th>
                        <th className="py-3 px-4 font-semibold">Nightly Rate Band (PPN)</th>
                        <th className="py-3 px-4 font-semibold text-right">Tax / Person / Night</th>
                        <th className="py-3 px-4 font-semibold">Effective</th>
                        <th className="py-3 px-4 font-semibold text-right">Active</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]">
                      {taxRules.map((r) => (
                        <tr key={r.id} className="hover:bg-[var(--surface-hover)]/45">
                          <td className="py-3 px-4 font-semibold text-[var(--text)]">{r.jurisdiction}</td>
                          <td className="py-3 px-4 text-[var(--text-secondary)]">{r.scope_region}</td>
                          <td className="py-3 px-4 text-[var(--text)]">{r.tier_label}</td>
                          <td className="py-3 px-4 text-right font-semibold tabular-nums text-[var(--text)]">
                            ¥{r.tax_per_person_night.toLocaleString()}
                          </td>
                          <td className="py-3 px-4 text-[var(--text-secondary)] tabular-nums">{r.effective_from}</td>
                          <td className="py-3 px-4 text-right">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => saveTaxRuleRow({ ...r, active: r.active ? 0 : 1 })}
                                className={`px-2.5 py-0.5 rounded-full text-[11.5px] font-semibold cursor-pointer ${
                                  r.active ? 'bg-emerald-500/15 text-[var(--ok)]' : 'bg-[var(--surface-2)] text-[var(--text-secondary)]'
                                }`}
                              >
                                {r.active ? 'Active' : 'Off'}
                              </button>
                              <button
                                type="button"
                                onClick={() => deleteTaxRule(r.id)}
                                className="p-1 text-[var(--text-secondary)] hover:text-[var(--danger)] cursor-pointer"
                                title="Delete rule"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {scheduler && (
                  <div className="text-[12px] text-[var(--text-secondary)] flex items-center justify-between px-1">
                    <span>Background scheduler: {scheduler.active ? 'Running' : 'Idle'}</span>
                    <span>Last sync: {scheduler.lastSyncAt || 'Startup cache'}</span>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
