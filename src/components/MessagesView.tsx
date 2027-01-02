'use client';

import {
  ArrowLeft,
  PanelRight,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { extractAiInstructionFromCompose } from '@/lib/ai-instruction';
import { reconcileComposeWithServer, type LocalComposeEntry } from '@/lib/compose-reconciliation';
import { t } from '@/lib/i18n';
import { formatReceivedJst } from '@/lib/date-jst';
import { CheckinReservationRow } from './CheckinDrawerModal';
import {
  CLEAN_VALUES,
  TEMPLATE_KEYS,
  type AiDraftJobInfo,
  type CleanStatus,
  type MessageLang,
  type MessageRecord,
  type ReservationStageRecord,
  type ReservationSummary,
  type SendMode,
  type StageKey,
  type StageState,
  type UiLang,
  type UserSessionInfo,
} from '@/lib/types';

const BUILD_VERSION = 'V1.5';
const STAGE_DROPDOWN_STATES: StageState[] = ['N_Send', 'Draft', 'Queued', 'Hold', 'Skip', 'Y_Sent'];

interface EvaluatedStageItem extends ReservationStageRecord {
  template_key: string;
  scheduled_at: string | null;
  visible: boolean;
  urgency: 'red' | 'amber' | 'normal';
}

interface ReservationDetailPayload {
  reservation: ReservationSummary & {
    checkin_time: string;
    checkout_time: string;
    phone: string | null;
    email: string | null;
    country: string | null;
    subtotal: number | null;
    cleaning_fee: number | null;
    commission: number | null;
    mgmt_fee: number | null;
    margin: number | null;
    act_clean?: number | null;
    act_ttl?: number | null;
    received_at?: string | null;
    modified_at?: string | null;
    reminder_at_jst?: string | null;
    reminder_sent_at?: string | null;
    reminder_error?: string | null;
  };
  stages: EvaluatedStageItem[];
  messages: MessageRecord[];
  activeDraft?: { body: string; template_key: string | null; updated_at?: string } | null;
  lastAiDraft?: { body: string; updated_at: string } | null;
  lastAiInstruction?: string | null;
  activeAiJob?: AiDraftJobInfo | null;
  uncertainSendLock?: {
    draftId: number;
    templateKey: string | null;
    errorDetail: string | null;
    updatedAt: string;
  } | null;
}

function formatShortRange(checkin: string, checkout: string): string {
  const ci = checkin.slice(5).replace('-', '/');
  const co = checkout.slice(5).replace('-', '/');
  return `${ci}-${co}`;
}

function formatYyMmDdRange(checkin: string, checkout: string): string {
  const fmt = (s: string) => s.slice(2, 10).replace(/-/g, '/');
  return `${fmt(checkin)}-${fmt(checkout)}`;
}

/** Replaces raw OTA image links/HTML tags with clean "Image. Refer to OTA" text. */
function formatMessageBody(raw: string): string {
  if (!raw) return '';
  let text = raw
    .replace(/<a\b[^>]*href=["'][^"']*(?:muscache\.com\/im\/|pictures-signed|MessageTemplate|\.(?:jpe?g|png|gif|webp))[^"']*["'][^>]*>[\s\S]*?<\/a>/gi, 'Image. Refer to OTA')
    .replace(/<img\b[^>]*>/gi, 'Image. Refer to OTA')
    .replace(/https?:\/\/\S*(?:muscache\.com\/im\/|pictures-signed|\.(?:jpe?g|png|gif|webp))\S*/gi, 'Image. Refer to OTA');
  text = text.replace(/(?:Image\. Refer to OTA\s*){2,}/g, 'Image. Refer to OTA\n').trim();
  return text;
}

export function MessagesView({
  user,
  lang,
  sseTick,
  isActive = true,
  readOnly = true,
  initialReservationId = null,
  initialReservationNonce = 0,
  onAiDraftCountChange,
}: {
  user: UserSessionInfo;
  lang: UiLang;
  sendMode: SendMode;
  sseTick: number;
  isActive?: boolean;
  readOnly?: boolean;
  initialReservationId?: number | null;
  initialReservationNonce?: number;
  onAiDraftCountChange?: (count: number) => void;
}) {
  const [items, setItems] = useState<ReservationSummary[]>([]);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(initialReservationId);
  const [mobileShowThread, setMobileShowThread] = useState(Boolean(initialReservationId));

  useEffect(() => {
    if (initialReservationId) {
      setSelectedId(initialReservationId);
      setMobileShowThread(true);
    }
  }, [initialReservationId, initialReservationNonce]);
  const [canFitThreePanes, setCanFitThreePanes] = useState(true);
  const [showReservationPane, setShowReservationPane] = useState(false);
  const [composeHeight, setComposeHeight] = useState(215);
  const [stagesHeight, setStagesHeight] = useState(220);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Map<number, HTMLButtonElement>>(new Map());

  // Keep all 3 panes open down to 900px (270px Left + 355px Middle + 275px Right -> clean margin on all 4 buttons in 1 row);
  // below 900px, switch automatically to Left + Middle pane only (Reservation opens as overlay drawer on demand).
  useEffect(() => {
    const syncLayout = () => {
      const wide = window.innerWidth >= 900;
      setCanFitThreePanes(wide);
      setShowReservationPane(wide);
    };
    syncLayout();
    window.addEventListener('resize', syncLayout);
    return () => window.removeEventListener('resize', syncLayout);
  }, []);

  function startVerticalDrag(
    e: React.PointerEvent,
    startHeight: number,
    minH: number,
    maxH: number,
    setter: (h: number) => void
  ) {
    e.preventDefault();
    const startY = e.clientY;
    const onMove = (ev: PointerEvent) => {
      const delta = startY - ev.clientY; // dragging up expands bottom box
      setter(Math.max(minH, Math.min(maxH, Math.round(startHeight + delta))));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  const [selectedTemplate, setSelectedTemplate] = useState('');
  const [composeBody, setComposeBody] = useState('');
  const [draftingIds, setDraftingIds] = useState<number[]>([]);
  const [aiDispatchErrorByRes, setAiDispatchErrorByRes] = useState<Record<number, string>>({});
  const prevActiveAiIdsRef = useRef<Set<number>>(new Set());
  const selectedIdRef = useRef<number | null>(null);
  const composeByResRef = useRef<Map<number, LocalComposeEntry>>(new Map());
  const prevSelectedIdRef = useRef<number | null>(null);
  const [savingIds, setSavingIds] = useState<number[]>([]);
  const savingDraft = selectedId !== null && savingIds.includes(selectedId);
  const [sendingIds, setSendingIds] = useState<number[]>([]);
  const sending = selectedId !== null && sendingIds.includes(selectedId);
  const [pendingSend, setPendingSend] = useState<{
    reservationId: number;
    guestLabel: string;
    guestFirst: string;
    propertyName: string;
    body: string;
    language: MessageLang;
    template: string;
  } | null>(null);
  const sendIntentKeysRef = useRef<Map<number, { key: string; body: string }>>(new Map());
  const [propertyFaqs, setPropertyFaqs] = useState<Array<{ faq_key: string; title: string; needs_review: number }>>([]);

  const persistComposeMap = useCallback(() => {
    try {
      const obj: Record<string, LocalComposeEntry> = {};
      for (const [resId, entry] of composeByResRef.current.entries()) {
        if (entry.body || entry.template || entry.awaitingAiSinceMs !== undefined) obj[String(resId)] = entry;
      }
      sessionStorage.setItem(`str_compose_wip_${user.id}`, JSON.stringify(obj));
    } catch {
      // ignore storage quota / private mode
    }
  }, [user.id]);

  const setComposeForReservation = useCallback(
    (
      resId: number,
      entry: { body: string; template: string; updatedAt?: number; awaitingAiSinceMs?: number } | null
    ) => {
      if (!entry || (!entry.body && !entry.template && entry.awaitingAiSinceMs === undefined)) {
        composeByResRef.current.delete(resId);
      } else {
        const existing = composeByResRef.current.get(resId);
        const unchanged = existing && existing.body === entry.body && existing.template === entry.template;
        const nextEntry: LocalComposeEntry = {
          body: entry.body,
          template: entry.template,
          updatedAt: entry.updatedAt ?? (unchanged ? existing.updatedAt : Date.now()),
        };
        if (typeof entry.awaitingAiSinceMs === 'number' && Number.isFinite(entry.awaitingAiSinceMs)) {
          nextEntry.awaitingAiSinceMs = entry.awaitingAiSinceMs;
        }
        composeByResRef.current.set(resId, nextEntry);
      }
      persistComposeMap();
    },
    [persistComposeMap]
  );

  // Inline editable right-panel fields (preloaded from DB)
  const [editFirst, setEditFirst] = useState('');
  const [editLast, setEditLast] = useState('');
  const [editActTtl, setEditActTtl] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editManualNotes, setEditManualNotes] = useState('');
  const [editReminderAtJst, setEditReminderAtJst] = useState('');

  const [syncing, setSyncing] = useState(false);
  const [brief, setBrief] = useState<{ text: string; isError: boolean } | null>(null);
  const briefTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const detailCacheRef = useRef<Map<number, ReservationDetailPayload>>(new Map());
  const [detail, setDetail] = useState<ReservationDetailPayload | null>(null);

  const showBrief = useCallback((text: string, isError = false) => {
    if (briefTimerRef.current) clearTimeout(briefTimerRef.current);
    setBrief({ text, isError });
    briefTimerRef.current = setTimeout(() => setBrief(null), isError ? 10000 : 5000);
  }, []);

  const syncEditFieldsFromDetail = useCallback((payload: ReservationDetailPayload) => {
    const r = payload.reservation;
    const total = Math.max(1, (r.adults || 0) + (r.children || 0) + (r.infants || 0));
    const effectiveAct = r.act_ttl && r.act_ttl > 0 ? r.act_ttl : total;
    setEditFirst(r.guest_first || '');
    setEditLast(r.guest_last || '');
    setEditActTtl(String(effectiveAct));
    setEditPhone(r.phone || '');
    setEditEmail(r.email || '');
    setEditManualNotes(r.manual_notes || '');
    setEditReminderAtJst(r.reminder_at_jst || '');
  }, []);

  useEffect(() => {
    try {
      const rawWip = sessionStorage.getItem(`str_compose_wip_${user.id}`);
      if (rawWip) {
        const parsed = JSON.parse(rawWip) as Record<
          string,
          { body?: string; template?: string; updatedAt?: number; awaitingAiSinceMs?: number }
        >;
        for (const [k, v] of Object.entries(parsed)) {
          const id = Number(k);
          if (Number.isFinite(id) && v && (v.body || v.template || typeof v.awaitingAiSinceMs === 'number')) {
            const hydrated: LocalComposeEntry = {
              body: v.body || '',
              template: v.template || '',
              updatedAt: typeof v.updatedAt === 'number' ? v.updatedAt : 0,
            };
            if (typeof v.awaitingAiSinceMs === 'number' && Number.isFinite(v.awaitingAiSinceMs)) {
              hydrated.awaitingAiSinceMs = v.awaitingAiSinceMs;
            }
            composeByResRef.current.set(id, hydrated);
          }
        }
      }
      const savedSel = sessionStorage.getItem(`str_selected_${user.id}`);
      if (!initialReservationId && savedSel) setSelectedId(Number(savedSel));
    } catch {
      // ignore
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.id]);

  const activeAiIds = useMemo(() => {
    const set = new Set<number>(draftingIds);
    for (const item of items) {
      if (item.ai_draft_status === 'queued' || item.ai_draft_status === 'running') {
        set.add(item.id);
      }
    }
    if (
      detail?.reservation?.id &&
      (detail.activeAiJob?.status === 'queued' || detail.activeAiJob?.status === 'running')
    ) {
      set.add(detail.reservation.id);
    }
    return set;
  }, [draftingIds, items, detail?.reservation?.id, detail?.activeAiJob?.status]);

  const draftingAi = selectedId !== null && activeAiIds.has(selectedId);

  useEffect(() => {
    onAiDraftCountChange?.(activeAiIds.size);
  }, [activeAiIds.size, onAiDraftCountChange]);

  const loadDetail = useCallback(
    async (id: number, background = false): Promise<ReservationDetailPayload | null> => {
      const cached = detailCacheRef.current.get(id);
      if (cached && !background) {
        setDetail(cached);
        syncEditFieldsFromDetail(cached);
      }

      try {
        const res = await fetch(`/api/reservations/${id}`, { cache: 'no-store' });
        if (!res.ok) return null;
        const fresh = (await res.json()) as ReservationDetailPayload;
        detailCacheRef.current.set(id, fresh);

        let latestHostMsgMs = 0;
        for (const m of fresh.messages || []) {
          if (m.direction === 'host' && m.sent_at) {
            const ms = Date.parse(m.sent_at);
            if (Number.isFinite(ms) && ms > latestHostMsgMs) latestHostMsgMs = ms;
          }
        }

        const localWip = composeByResRef.current.get(id);
        const action = reconcileComposeWithServer({
          localWip,
          serverDraft: fresh.activeDraft,
          latestHostMsgMs,
        });

        // Apply cache reconciliation even for background prefetches so switching back is instant
        if (action.kind === 'clear_local') {
          setComposeForReservation(id, null);
        } else if (action.kind === 'load_server_draft') {
          setComposeForReservation(id, {
            body: action.body,
            template: action.template,
            updatedAt: action.updatedAt,
          });
        }

        // Never overwrite another reservation's active UI if user already switched away
        if (selectedIdRef.current !== id) return fresh;
        setDetail(fresh);

        if (!background) {
          syncEditFieldsFromDetail(fresh);
        }

        if (action.kind === 'clear_local') {
          setComposeBody('');
          setSelectedTemplate('');
        } else if (action.kind === 'load_server_draft') {
          setComposeBody(action.body);
          setSelectedTemplate(action.template);
        }
        return fresh;
      } catch {
        return null;
      }
    },
    [syncEditFieldsFromDetail, setComposeForReservation]
  );

  const loadList = useCallback(async () => {
    try {
      const res = await fetch('/api/reservations', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as { items: ReservationSummary[] };
      setItems(data.items);

      // Detect background AI drafts that just finished or failed while user was viewing another guest or tab
      const nowActive = new Set<number>();
      const byId = new Map<number, ReservationSummary>();
      for (const item of data.items) {
        byId.set(item.id, item);
        if (item.ai_draft_status === 'queued' || item.ai_draft_status === 'running') {
          nowActive.add(item.id);
        }
      }
      for (const prevId of prevActiveAiIdsRef.current) {
        if (!nowActive.has(prevId)) {
          const item = byId.get(prevId);
          const guestLabel = item?.guest_first || 'guest';
          if (item?.ai_draft_status === 'failed') {
            // Clear waiting flag on failure so the user's raw instruction stays editable for retry
            const existing = composeByResRef.current.get(prevId);
            if (existing?.awaitingAiSinceMs !== undefined) {
              setComposeForReservation(prevId, {
                body: existing.body,
                template: existing.template,
                updatedAt: existing.updatedAt,
              });
            }
            showBrief(`AI draft failed for ${guestLabel} — tap AI Draft to retry`, true);
            if (selectedIdRef.current === prevId) {
              void loadDetail(prevId, true);
            }
          } else {
            // Clear stale cached detail & waiting raw instruction, then prefetch finished AI_Draft immediately
            detailCacheRef.current.delete(prevId);
            const existing = composeByResRef.current.get(prevId);
            if (existing?.awaitingAiSinceMs !== undefined) {
              setComposeForReservation(prevId, null);
            }
            showBrief(`AI draft ready for ${guestLabel}`);
            void loadDetail(prevId, true);
          }
        }
      }
      prevActiveAiIdsRef.current = nowActive;

      if (data.items.length > 0) {
        setSelectedId((prev) => (prev && data.items.some((i) => i.id === prev) ? prev : data.items[0].id));
      }
    } catch {
      // keep cached list
    }
  }, [loadDetail, showBrief, setComposeForReservation]);

  useEffect(() => {
    void loadList();
    if (sseTick > 0 && selectedIdRef.current !== null) {
      void loadDetail(selectedIdRef.current, true);
    }
  }, [loadList, loadDetail, sseTick]);

  // Safety fallback poll ONLY while at least one background AI draft is queued/running (0ms overhead when idle).
  // Catches completions immediately if mobile Safari/Chrome paused SSE while switching apps.
  useEffect(() => {
    if (activeAiIds.size === 0) return;
    const timer = setInterval(() => {
      void loadList();
      if (selectedIdRef.current !== null && activeAiIds.has(selectedIdRef.current)) {
        void loadDetail(selectedIdRef.current, true);
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [activeAiIds, loadList, loadDetail]);

  useEffect(() => {
    selectedIdRef.current = selectedId;
    const prevId = prevSelectedIdRef.current;
    if (selectedId !== prevId) {
      prevSelectedIdRef.current = selectedId;
      setPendingSend(null);
      if (selectedId !== null) {
        const saved = composeByResRef.current.get(selectedId);
        const cached = detailCacheRef.current.get(selectedId);
        let cachedLatestHostMs = 0;
        for (const m of cached?.messages || []) {
          if (m.direction === 'host' && m.sent_at) {
            const ms = Date.parse(m.sent_at);
            if (Number.isFinite(ms) && ms > cachedLatestHostMs) cachedLatestHostMs = ms;
          }
        }
        const action = reconcileComposeWithServer({
          localWip: saved,
          serverDraft: cached?.activeDraft,
          latestHostMsgMs: cachedLatestHostMs,
        });
        if (action.kind === 'load_server_draft') {
          setComposeForReservation(selectedId, {
            body: action.body,
            template: action.template,
            updatedAt: action.updatedAt,
          });
          setComposeBody(action.body);
          setSelectedTemplate(action.template);
        } else if (action.kind === 'clear_local') {
          setComposeForReservation(selectedId, null);
          setComposeBody('');
          setSelectedTemplate('');
        } else if (saved) {
          setComposeBody(saved.body);
          setSelectedTemplate(saved.template);
        } else {
          setComposeBody('');
          setSelectedTemplate('');
        }
      } else {
        setComposeBody('');
        setSelectedTemplate('');
      }
    }
    if (!selectedId) return;
    try {
      sessionStorage.setItem(`str_selected_${user.id}`, String(selectedId));
    } catch {
      // ignore
    }
    loadDetail(selectedId, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, loadDetail, user.id]);

  // Silent preload for top 8 conversations
  useEffect(() => {
    for (const item of items.slice(0, 8)) {
      if (!detailCacheRef.current.has(item.id)) {
        fetch(`/api/reservations/${item.id}`)
          .then((r) => (r.ok ? r.json() : null))
          .then((d: ReservationDetailPayload | null) => {
            if (d) detailCacheRef.current.set(item.id, d);
          })
          .catch(() => {});
      }
    }
  }, [items]);

  // Auto-scroll message thread to the latest (bottom) message whenever selection or messages change
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' });
  }, [detail?.reservation?.id, detail?.messages?.length]);

  // Load merged Property + Global FAQ titles whenever active property or guest language changes
  useEffect(() => {
    const propId = detail?.reservation?.property_id;
    if (!propId) return;
    const guestLang = detail?.reservation?.guest_lang || 'en';
    let cancelled = false;
    fetch(`/api/faqs?propertyId=${propId}&language=${encodeURIComponent(guestLang)}&includeGlobal=1`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { faqs?: Array<{ faq_key: string; title: string; needs_review: number }> } | null) => {
        if (!cancelled && data?.faqs) setPropertyFaqs(data.faqs);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [detail?.reservation?.property_id, detail?.reservation?.guest_lang, sseTick]);

  async function handleSelectFaq(faqKey: string) {
    if (!faqKey || !selectedId || !detail?.reservation || detail.reservation.id !== selectedId) return;
    const targetId = selectedId;
    const targetLang = detail.reservation.guest_lang || 'en';
    try {
      const res = await fetch(
        `/api/faqs?reservationId=${targetId}&faqKey=${encodeURIComponent(faqKey)}&language=${encodeURIComponent(targetLang)}`
      );
      if (!res.ok) {
        if (selectedIdRef.current === targetId) showBrief('FAQ not found for this property', true);
        return;
      }
      const data = (await res.json()) as {
        rendered: string;
        unresolved: string[];
        title: string;
        needsReview: boolean;
      };
      setComposeForReservation(targetId, { body: data.rendered, template: '' });
      if (selectedIdRef.current !== targetId) return;
      setComposeBody(data.rendered);
      if (data.unresolved.length) {
        showBrief(`Loaded FAQ (${data.title}) — check missing: ${data.unresolved.join(', ')}`, true);
      } else if (data.needsReview) {
        showBrief(`Loaded FAQ (${data.title}) — marked Needs Review in KB`);
      } else {
        showBrief(`Loaded FAQ: ${data.title}`);
      }
    } catch {
      showBrief('Failed to load FAQ', true);
    }
  }

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q
      ? items.filter((item) =>
          `${item.guest_first} ${item.guest_last} ${item.property_code} ${item.property_name_en} ${item.property_name_ja} ${item.reservation_no}`
            .toLowerCase()
            .includes(q)
        )
      : items;

    const groups: Array<{ key: ReservationSummary['urgency_group']; label: string; rows: ReservationSummary[] }> = [
      { key: 'action', label: t(lang, 'groupAction'), rows: [] },
      { key: 'staying', label: t(lang, 'groupStaying'), rows: [] },
      { key: 'upcoming', label: t(lang, 'groupUpcoming'), rows: [] },
      { key: 'enquiry', label: t(lang, 'groupEnquiry'), rows: [] },
      { key: 'checked_out', label: t(lang, 'groupCheckedOut'), rows: [] },
    ];
    const map = new Map(groups.map((g) => [g.key, g.rows]));
    for (const item of list) map.get(item.urgency_group)?.push(item);
    return groups.filter((g) => g.rows.length > 0);
  }, [items, search, lang]);

  const flatVisibleItems = useMemo(() => filteredGroups.flatMap((g) => g.rows), [filteredGroups]);

  // ArrowUp / ArrowDown navigation through left pane conversations (active tab only)
  useEffect(() => {
    if (!isActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (!flatVisibleItems.length) return;
      e.preventDefault();
      const idx = flatVisibleItems.findIndex((i) => i.id === selectedId);
      const nextIdx =
        e.key === 'ArrowDown'
          ? idx < 0
            ? 0
            : Math.min(flatVisibleItems.length - 1, idx + 1)
          : idx <= 0
            ? 0
            : idx - 1;
      const nextItem = flatVisibleItems[nextIdx];
      if (nextItem && nextItem.id !== selectedId) {
        setSelectedId(nextItem.id);
        rowRefs.current.get(nextItem.id)?.scrollIntoView({ block: 'nearest' });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isActive, flatVisibleItems, selectedId]);

  async function handleSync() {
    setSyncing(true);
    showBrief(t(lang, 'syncing'));
    try {
      const res = await fetch('/api/sync', { method: 'POST' });
      const data = (await res.json()) as { summary?: { detail: string }; error?: string };
      if (!res.ok) {
        showBrief(data.error || 'Sync failed', true);
      } else {
        await loadList();
        if (selectedIdRef.current) await loadDetail(selectedIdRef.current, true);
        showBrief(data.summary?.detail || 'Sync completed');
      }
    } catch {
      showBrief('Sync failed', true);
    } finally {
      setSyncing(false);
    }
  }

  async function loadTemplateIntoCompose(templateKey: string, languageOverride?: MessageLang) {
    if (!selectedId || !templateKey) return;
    const matched = detail?.reservation?.id === selectedId ? detail.reservation : null;
    if (!matched && !languageOverride) return;
    const targetId = selectedId;
    const useLang = (languageOverride || matched?.guest_lang || 'en') as MessageLang;
    try {
      const res = await fetch(`/api/reservations/${targetId}/render-template`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ templateKey, language: useLang }),
      });
      if (!res.ok) {
        if (selectedIdRef.current === targetId) showBrief('Template unavailable', true);
        return;
      }
      const data = (await res.json()) as { rendered: string };
      setComposeForReservation(targetId, { body: data.rendered, template: templateKey });
      if (selectedIdRef.current !== targetId) return;
      setSelectedTemplate(templateKey);
      setComposeBody(data.rendered);
      showBrief(`${templateKey.replace('_', ' ')} loaded`);
    } catch {
      if (selectedIdRef.current === targetId) showBrief('Template unavailable', true);
    }
  }

  async function patchReservation(patch: Record<string, unknown>, okMsg: string, reloadTemplateLang?: MessageLang) {
    if (!selectedId || !detail?.reservation || detail.reservation.id !== selectedId) return;
    const targetId = selectedId;
    const templateAtStart = selectedTemplate;
    try {
      const res = await fetch(`/api/reservations/${targetId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        if (selectedIdRef.current === targetId) showBrief('Update failed', true);
        return;
      }
      const fresh = (await res.json()) as ReservationDetailPayload & { reRenderedDrafts?: number };
      detailCacheRef.current.set(targetId, fresh);
      const stillSelected = selectedIdRef.current === targetId;
      if (stillSelected) {
        setDetail(fresh);
        syncEditFieldsFromDetail(fresh);
      }
      await loadList();

      if (
        stillSelected &&
        selectedIdRef.current === targetId &&
        templateAtStart &&
        !['Saved', 'AI_Draft', 'AI_Instr'].includes(templateAtStart) &&
        (patch.guestFirst !== undefined ||
          patch.guestLast !== undefined ||
          patch.guestLang !== undefined ||
          patch.actTtl !== undefined)
      ) {
        await loadTemplateIntoCompose(
          templateAtStart,
          reloadTemplateLang || (fresh.reservation.guest_lang as MessageLang)
        );
      }

      const suffix = fresh.reRenderedDrafts ? ` (${fresh.reRenderedDrafts} staged draft updated)` : '';
      showBrief(`${okMsg}${suffix}`);
    } catch {
      if (selectedIdRef.current === targetId) showBrief('Update failed', true);
    }
  }

  async function handleAiDraft() {
    if (!selectedId || activeAiIds.has(selectedId)) return;
    const targetId = selectedId;
    const targetGuest = detail?.reservation?.id === targetId ? detail.reservation.guest_first : 'guest';
    const targetLang = detail?.reservation?.id === targetId ? detail.reservation.guest_lang || 'en' : 'en';
    const currentBody = composeBody;
    const currentTemplate = selectedTemplate;
    setDraftingIds((prev) => (prev.includes(targetId) ? prev : [...prev, targetId]));
    setAiDispatchErrorByRes((prev) => {
      if (!(targetId in prev)) return prev;
      const next = { ...prev };
      delete next[targetId];
      return next;
    });
    showBrief(`Starting AI draft for ${targetGuest}…`);
    const instruction = extractAiInstructionFromCompose(currentBody, currentTemplate);
    // Tag immediately so even switching away within 50ms before HTTP 202 returns guarantees finished AI_Draft wins
    const optimisticWaitMs = Date.now();
    setComposeForReservation(targetId, {
      body: currentBody,
      template: currentTemplate,
      updatedAt: optimisticWaitMs,
      awaitingAiSinceMs: optimisticWaitMs,
    });
    const clearOptimisticWait = () => {
      const cur = composeByResRef.current.get(targetId);
      if (cur && cur.body === currentBody && cur.awaitingAiSinceMs === optimisticWaitMs) {
        setComposeForReservation(targetId, {
          body: cur.body,
          template: cur.template,
          updatedAt: cur.updatedAt,
        });
      }
    };
    try {
      const res = await fetch(`/api/reservations/${targetId}/ai-draft`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          language: targetLang,
          instruction,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        accepted?: boolean;
        deduplicated?: boolean;
        job?: AiDraftJobInfo;
        error?: string;
      };
      if (!res.ok || !data.job) {
        clearOptimisticWait();
        const errMsg = data.error || `Could not start AI draft (${targetGuest})`;
        setAiDispatchErrorByRes((prev) => ({ ...prev, [targetId]: errMsg }));
        showBrief(errMsg, true);
        return;
      }

      const job = data.job;
      const jobCreatedMs = Date.parse(job.createdAt);
      const serverAnchorMs = Number.isFinite(jobCreatedMs) ? jobCreatedMs : Date.now();
      // Anchor to exact server jobCreatedMs (only if user hasn't manually typed new edits since clicking AI Draft)
      const latestLocal = composeByResRef.current.get(targetId);
      if (!latestLocal || latestLocal.body === currentBody) {
        setComposeForReservation(targetId, {
          body: currentBody,
          template: currentTemplate,
          updatedAt: serverAnchorMs - 1000,
          awaitingAiSinceMs: serverAnchorMs,
        });
      }

      prevActiveAiIdsRef.current.add(targetId);
      setItems((prev) =>
        prev.map((item) =>
          item.id === targetId
            ? { ...item, ai_draft_status: job.status === 'running' ? 'running' : 'queued' }
            : item
        )
      );
      const cachedTarget = detailCacheRef.current.get(targetId);
      if (cachedTarget) {
        detailCacheRef.current.set(targetId, {
          ...cachedTarget,
          activeAiJob: job,
          ...(instruction ? { lastAiInstruction: instruction } : {}),
        });
      }
      if (selectedIdRef.current === targetId) {
        setDetail((prev) =>
          prev && prev.reservation.id === targetId
            ? {
                ...prev,
                activeAiJob: job,
                ...(instruction ? { lastAiInstruction: instruction } : {}),
              }
            : prev
        );
      }
      showBrief(
        data.deduplicated
          ? `AI draft already running for ${targetGuest} — safe to switch tabs`
          : `AI drafting in background for ${targetGuest} — safe to switch tabs`
      );
    } catch {
      clearOptimisticWait();
      const errMsg = `Connection dropped before AI draft started (${targetGuest}) — tap AI Draft to retry`;
      setAiDispatchErrorByRes((prev) => ({ ...prev, [targetId]: errMsg }));
      showBrief(errMsg, true);
    } finally {
      setDraftingIds((prev) => prev.filter((id) => id !== targetId));
    }
  }

  async function handleSaveDraft() {
    if (!selectedId || !detail?.reservation || detail.reservation.id !== selectedId || !composeBody.trim() || savingIds.includes(selectedId)) return;
    const targetId = selectedId;
    const bodyToSave = composeBody;
    const templateToSave = selectedTemplate;
    const langToSave = (detail.reservation.guest_lang || 'en') as MessageLang;
    setSavingIds((prev) => (prev.includes(targetId) ? prev : [...prev, targetId]));
    try {
      const res = await fetch(`/api/reservations/${targetId}/draft`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          templateKey: templateToSave || null,
          origin: 'manual',
          language: langToSave,
          body: bodyToSave,
        }),
      });
      if (!res.ok) {
        showBrief('Save failed', true);
        return;
      }
      const trimmedBody = bodyToSave.trim();
      const nowIso = new Date().toISOString();
      const cached = detailCacheRef.current.get(targetId);
      setComposeForReservation(targetId, { body: bodyToSave, template: templateToSave, updatedAt: Date.now() });
      if (templateToSave === 'AI_Instr') {
        if (cached) {
          detailCacheRef.current.set(targetId, { ...cached, lastAiInstruction: trimmedBody });
        }
        if (selectedIdRef.current === targetId) {
          setDetail((prev) => (prev && prev.reservation.id === targetId ? { ...prev, lastAiInstruction: trimmedBody } : prev));
        }
        showBrief('AI instruction saved');
      } else {
        const nextActive = { body: bodyToSave, template_key: templateToSave || null, updated_at: nowIso };
        const aiPatch = templateToSave === 'AI_Draft' ? { lastAiDraft: { body: bodyToSave, updated_at: nowIso } } : {};
        if (cached) {
          detailCacheRef.current.set(targetId, {
            ...cached,
            activeDraft: nextActive,
            ...aiPatch,
          });
        }
        if (selectedIdRef.current === targetId) {
          setDetail((prev) =>
            prev && prev.reservation.id === targetId
              ? { ...prev, activeDraft: nextActive, ...aiPatch }
              : prev
          );
        }
        showBrief('Draft saved');
      }
    } catch {
      showBrief('Save failed', true);
    } finally {
      setSavingIds((prev) => prev.filter((id) => id !== targetId));
    }
  }

  async function handleConfirmSend(snapshot: NonNullable<typeof pendingSend>) {
    if (readOnly || !snapshot.body.trim() || sendingIds.includes(snapshot.reservationId)) return;
    const targetId = snapshot.reservationId;
    const targetGuest = snapshot.guestFirst || 'guest';
    const bodyToSend = snapshot.body;
    const templateToSend = snapshot.template;
    const langToSend = snapshot.language;
    setPendingSend(null);
    setSendingIds((prev) => (prev.includes(targetId) ? prev : [...prev, targetId]));

    // Reuse the same idempotency key when retrying the exact same message after a timeout/5xx
    const existingIntent = sendIntentKeysRef.current.get(targetId);
    const key =
      existingIntent && existingIntent.body === bodyToSend
        ? existingIntent.key
        : `${targetId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    sendIntentKeysRef.current.set(targetId, { key, body: bodyToSend });

    try {
      const res = await fetch(`/api/reservations/${targetId}/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          body: bodyToSend,
          language: langToSend,
          templateKey:
            templateToSend && !['Saved', 'AI_Draft', 'AI_Instr'].includes(templateToSend) ? templateToSend : null,
          origin:
            templateToSend === 'AI_Draft'
              ? 'ai'
              : templateToSend && !['Saved', 'AI_Instr'].includes(templateToSend)
                ? 'template'
                : 'manual',
          idempotencyKey: key,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        job?: { status?: string; error_message?: string | null; summary?: string | null };
        error?: string;
      };
      if (!res.ok) {
        // Only clear idempotency key on explicit 4xx rejection; keep it on 5xx so retries deduplicate
        if (res.status >= 400 && res.status < 500) {
          sendIntentKeysRef.current.delete(targetId);
        }
        showBrief(data.error || `Send failed (${targetGuest})`, true);
        if (String(data.error || '').toLowerCase().includes('uncertain')) {
          await loadDetail(targetId, true);
        }
        return;
      }
      if (data.job?.status === 'completed') {
        sendIntentKeysRef.current.delete(targetId);
        setComposeForReservation(targetId, null);
        if (selectedIdRef.current === targetId) setComposeBody('');
        showBrief(selectedIdRef.current === targetId ? 'Sent to guest' : `Sent to ${targetGuest}`);
        await Promise.all([loadList(), loadDetail(targetId, true)]);
      } else if (data.job?.status === 'check') {
        // Keep idempotency key while delivery outcome is uncertain
        showBrief(data.job.error_message || `Uncertain delivery (${targetGuest}) — verify before retrying`, true);
        await loadDetail(targetId, true);
      } else {
        sendIntentKeysRef.current.delete(targetId);
        showBrief(data.job?.error_message || `Send failed (${targetGuest})`, true);
      }
    } catch {
      // Keep idempotency key across network timeout / dropped mobile connection so retry deduplicates safely
      showBrief(`Send failed (${targetGuest}) — verify thread before retrying`, true);
    } finally {
      setSendingIds((prev) => prev.filter((id) => id !== targetId));
    }
  }

  const [lockBusy, setLockBusy] = useState<'verify' | 'reset' | null>(null);

  async function handleSendLockAction(action: 'verify' | 'reset') {
    if (!selectedId || lockBusy) return;
    const targetId = selectedId;
    setLockBusy(action);
    try {
      const res = await fetch(`/api/reservations/${targetId}/verify-send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        verifiedDelivered?: boolean;
        detail?: string;
        error?: string;
      };
      if (!res.ok) {
        showBrief(data.error || 'Action failed', true);
        return;
      }
      if (action === 'reset') {
        sendIntentKeysRef.current.delete(targetId);
        showBrief('Send lock reset — ready to send');
      } else if (data.verifiedDelivered) {
        sendIntentKeysRef.current.delete(targetId);
        showBrief('Verified: already delivered to guest');
      } else {
        sendIntentKeysRef.current.delete(targetId);
        showBrief('Verified: not delivered — lock cleared, ready to send');
      }
      await Promise.all([loadList(), loadDetail(targetId, true)]);
    } catch {
      showBrief('Network error while checking send lock', true);
    } finally {
      setLockBusy(null);
    }
  }

  async function handleComposeAction(action: string) {
    if (!action || !selectedId) return;
    const targetId = selectedId;
    const tplAtStart = selectedTemplate;
    if (action === 'reset_lock') {
      await handleSendLockAction('reset');
      return;
    }
    if (action === 'clear') {
      setComposeForReservation(targetId, { body: '', template: '' });
      setComposeBody('');
      setSelectedTemplate('');
      showBrief('Cleared');
      return;
    }
    if (action === 'load') {
      if (tplAtStart === 'Saved' || tplAtStart === 'AI_Draft' || tplAtStart === 'AI_Instr') {
        // Always fetch fresh from server so drafts generated/saved on another device load immediately
        const fetched = await loadDetail(targetId, true);
        if (selectedIdRef.current !== targetId) return;
        const fresh = fetched ?? (detail?.reservation.id === targetId ? detail : null);
        if (tplAtStart === 'AI_Draft') {
          const aiBody =
            fresh?.lastAiDraft?.body ||
            (fresh?.activeDraft?.template_key === 'AI_Draft' ? fresh.activeDraft.body : null);
          if (aiBody) {
            setComposeBody(aiBody);
            setComposeForReservation(targetId, { body: aiBody, template: 'AI_Draft', updatedAt: Date.now() });
            showBrief('AI draft loaded');
          } else {
            showBrief('No saved AI draft found', true);
          }
          return;
        }
        if (tplAtStart === 'Saved') {
          if (fresh?.activeDraft?.body) {
            setComposeBody(fresh.activeDraft.body);
            setComposeForReservation(targetId, { body: fresh.activeDraft.body, template: 'Saved', updatedAt: Date.now() });
            showBrief('Saved draft loaded');
          } else {
            showBrief('No saved draft found', true);
          }
          return;
        }
        if (tplAtStart === 'AI_Instr') {
          if (fresh?.lastAiInstruction) {
            setComposeBody(fresh.lastAiInstruction);
            setComposeForReservation(targetId, { body: fresh.lastAiInstruction, template: 'AI_Instr', updatedAt: Date.now() });
            showBrief('AI instruction loaded');
          } else {
            showBrief('No saved AI instruction yet', true);
          }
          return;
        }
      }
      if (!tplAtStart) {
        showBrief('Choose a template first', true);
        return;
      }
      await loadTemplateIntoCompose(tplAtStart);
      return;
    }
    if (action === 'retire') {
      await patchReservation({ retireEnquiry: true }, 'Enquiry retired');
      if (selectedIdRef.current === targetId) {
        setSelectedId(null);
        setDetail(null);
      }
    }
  }

  const matchedDetail = detail && selectedId !== null && detail.reservation.id === selectedId ? detail : null;
  const activeRes = matchedDetail?.reservation ?? null;
  const activeSummary = items.find((i) => i.id === selectedId);
  const totalGuests = activeRes
    ? Math.max(1, (activeRes.adults || 0) + (activeRes.children || 0) + (activeRes.infants || 0))
    : 0;

  return (
    <div className="flex-1 min-h-0 flex overflow-hidden relative">
      {pendingSend && (
        <div
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setPendingSend(null)}
        >
          <div
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-[var(--surface)] border border-[var(--border-strong)] p-5 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 rounded-full bg-[var(--border-strong)] mx-auto sm:hidden" />
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-[17px] font-bold">Send to guest?</h3>
                <p className="text-[12.5px] text-[var(--text-secondary)] truncate">
                  {pendingSend.guestLabel} · {pendingSend.propertyName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPendingSend(null)}
                className="w-8 h-8 rounded-full bg-[var(--surface-2)] flex items-center justify-center cursor-pointer"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="rounded-2xl bg-[var(--surface-2)]/70 p-3.5 max-h-48 overflow-y-auto text-[13px] whitespace-pre-wrap leading-relaxed">
              {pendingSend.body}
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setPendingSend(null)}
                className="apple-btn h-10 rounded-xl text-[13.5px] font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={sendingIds.includes(pendingSend.reservationId)}
                onClick={() => void handleConfirmSend(pendingSend)}
                className="apple-btn apple-btn-primary h-10 rounded-xl text-[13.5px] font-semibold"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Send Now</span>
              </button>
            </div>
          </div>
        </div>
      )}
      {/* LEFT PANE: Single-row top bar (Sync | Version | Search) + Grouped List */}
      <section
        className={`${
          mobileShowThread ? 'hidden md:flex' : 'flex'
        } flex-col w-full md:w-[270px] xl:w-[320px] shrink-0 border-r min-h-0`}
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div
          className="px-2.5 py-2 border-b flex items-center gap-2 shrink-0"
          style={{ borderColor: 'var(--border)' }}
        >
          <button
            type="button"
            onClick={handleSync}
            disabled={syncing}
            className="apple-btn text-xs h-8 px-2.5 shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
            {t(lang, 'syncButton')}
          </button>

          <span
            className="text-[13px] font-medium tabular-nums shrink-0"
            style={{ color: 'var(--text-secondary)' }}
          >
            {BUILD_VERSION}
          </span>

          <div className="relative flex-1 min-w-0">
            <Search
              className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: 'var(--text-secondary)' }}
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search"
              aria-label={t(lang, 'searchPlaceholder')}
              className="apple-input w-full h-8 pl-7 pr-6 text-xs"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 cursor-pointer"
                style={{ color: 'var(--text-secondary)' }}
                aria-label="Clear search"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto divide-y" style={{ borderColor: 'var(--border)' }}>
          {filteredGroups.length === 0 ? (
            <div className="p-6 text-center text-sm" style={{ color: 'var(--text-secondary)' }}>
              {t(lang, 'noResults')}
            </div>
          ) : (
            filteredGroups.map((group) => (
              <div key={group.key}>
                <div
                  className="px-3 py-1.5 text-[13px] font-semibold uppercase tracking-wider sticky top-0"
                  style={{ backgroundColor: 'var(--surface-2)', color: 'var(--text-secondary)' }}
                >
                  {group.label} · {group.rows.length}
                </div>
                {group.rows.map((item) => {
                  const isSelected = item.id === selectedId;
                  const unitLabel = lang === 'ja' ? item.property_name_ja : item.property_name_en;
                  const isWaitingReply = /waiting for reply|reply/i.test(item.urgency_badge);
                  const isOverdue = /overdue|failed|check/i.test(item.urgency_badge);
                  const isDue = /due/i.test(item.urgency_badge);
                  const isAmber = isWaitingReply || isDue;
                  return (
                    <button
                      key={item.id}
                      ref={(el) => {
                        if (el) rowRefs.current.set(item.id, el);
                        else rowRefs.current.delete(item.id);
                      }}
                      type="button"
                      onClick={() => {
                        setSelectedId(item.id);
                        setMobileShowThread(true);
                      }}
                      className={`w-full text-left px-3 py-2.5 border-b cursor-pointer transition-colors ${
                        isWaitingReply ? 'border-l-[3px] border-l-amber-400' : ''
                      }`}
                      style={{
                        borderBottomColor: 'var(--border)',
                        backgroundColor: isSelected ? 'var(--accent-soft)' : 'transparent',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-sm truncate flex items-center gap-1.5 min-w-0">
                          <span className="truncate">
                            {item.guest_first} {item.guest_last}
                          </span>
                          {activeAiIds.has(item.id) ? (
                            <span
                              className="inline-flex items-center gap-1 text-[10.5px] font-semibold px-1.5 py-0.5 rounded-full shrink-0 animate-pulse"
                              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                              title="AI draft running in background"
                            >
                              AI…
                            </span>
                          ) : item.ai_draft_status === 'failed' || aiDispatchErrorByRes[item.id] ? (
                            <span
                              className="inline-flex items-center text-[10.5px] font-semibold px-1.5 py-0.5 rounded-full shrink-0"
                              style={{ backgroundColor: 'var(--danger-soft)', color: 'var(--danger)' }}
                              title="AI draft failed — open thread to retry"
                            >
                              AI !
                            </span>
                          ) : null}
                        </span>
                        <span
                          className="text-[12.5px] font-semibold px-1.5 py-0.5 rounded-md shrink-0"
                          style={{
                            backgroundColor: isOverdue
                              ? 'var(--danger-soft)'
                              : isAmber
                                ? 'var(--warn-soft)'
                                : item.urgency_group === 'staying'
                                  ? 'var(--ok-soft)'
                                  : 'var(--surface-2)',
                            color: isOverdue
                              ? 'var(--danger)'
                              : isAmber
                                ? 'var(--warn)'
                                : item.urgency_group === 'staying'
                                  ? 'var(--ok)'
                                  : 'var(--text-secondary)',
                          }}
                        >
                          {item.urgency_badge}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                        <span className="truncate font-medium">{unitLabel}</span>
                        <span className="shrink-0 tabular-nums">
                          {formatShortRange(item.checkin, item.checkout)}
                        </span>
                      </div>
                      {item.last_message_preview && (
                        <p className="text-xs mt-1 truncate" style={{ color: 'var(--text-secondary)' }}>
                          {formatMessageBody(item.last_message_preview)}
                        </p>
                      )}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
      </section>

      {/* MIDDLE PANE: Single Adaptive Header (1 row on Mac/iPad, 2 rows on phone) + Thread + Compose */}
      <section
        className={`${
          mobileShowThread && !showReservationPane ? 'flex' : mobileShowThread ? 'hidden md:flex' : 'hidden md:flex'
        } flex-1 flex-col min-w-0 min-h-0`}
        style={{ backgroundColor: 'var(--bg)' }}
      >
        {!activeRes || !matchedDetail ? (
          <div className="flex-1 flex items-center justify-center text-sm" style={{ color: 'var(--text-secondary)' }}>
            {selectedId !== null ? 'Loading conversation…' : t(lang, 'selectConversation')}
          </div>
        ) : (
          <>
            <header
              className="px-3.5 py-2.5 border-b flex items-center justify-between gap-2 shrink-0"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <button
                  type="button"
                  onClick={() => {
                    setMobileShowThread(false);
                    setShowReservationPane(false);
                  }}
                  className="md:hidden apple-btn px-2 h-8 shrink-0"
                  aria-label={t(lang, 'back')}
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>

                {/* Strictly 1 row on md+ (Mac/iPad), 2 rows on small phones */}
                <div className="flex flex-col md:flex-row md:items-center md:gap-1.5 min-w-0 flex-1 overflow-hidden">
                  <div className="flex items-center gap-1.5 min-w-0 text-sm whitespace-nowrap">
                    <span className="font-semibold truncate">
                      {activeRes.guest_first} {activeRes.guest_last}
                    </span>
                    <span className="text-xs shrink-0" style={{ color: 'var(--text-secondary)' }}>
                      · {activeRes.act_ttl ?? totalGuests}g
                    </span>
                    {activeSummary && (
                      <span
                        className="text-[12.5px] font-semibold px-1.5 py-0.5 rounded shrink-0"
                        style={{
                          backgroundColor: /overdue|failed|check/i.test(activeSummary.urgency_badge)
                            ? 'var(--danger-soft)'
                            : /waiting for reply|reply|due/i.test(activeSummary.urgency_badge)
                              ? 'var(--warn-soft)'
                              : 'var(--surface-2)',
                          color: /overdue|failed|check/i.test(activeSummary.urgency_badge)
                            ? 'var(--danger)'
                            : /waiting for reply|reply|due/i.test(activeSummary.urgency_badge)
                              ? 'var(--warn)'
                              : 'var(--text-secondary)',
                        }}
                      >
                        {activeSummary.urgency_badge}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 text-xs whitespace-nowrap truncate" style={{ color: 'var(--text-secondary)' }}>
                    <span className="hidden md:inline">·</span>
                    <span className="truncate font-medium">
                      {lang === 'ja' ? activeRes.property_name_ja : activeRes.property_name_en}
                    </span>
                    <span className="shrink-0 tabular-nums">
                      · {formatShortRange(activeRes.checkin, activeRes.checkout)}
                    </span>
                  </div>
                </div>
              </div>

              {!showReservationPane && (
                <button
                  type="button"
                  onClick={() => setShowReservationPane(true)}
                  className="apple-btn px-2.5 h-8 shrink-0"
                  aria-label={lang === 'ja' ? '予約詳細を表示' : 'Show reservation'}
                  title={lang === 'ja' ? '予約詳細を表示' : 'Show reservation'}
                >
                  <PanelRight className="w-4 h-4" />
                </button>
              )}
            </header>

            {/* Message Thread (darker green host bubbles; NO JA translation on EN console; OTA images replaced cleanly) */}
            <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3">
              {matchedDetail.messages.length === 0 ? (
                <div className="text-center text-xs py-8" style={{ color: 'var(--text-secondary)' }}>
                  No messages yet.
                </div>
              ) : (
                matchedDetail.messages.map((msg) => {
                  const isHost = msg.direction === 'host';
                  const displayBody = formatMessageBody(msg.body_original);
                  const showJa = lang === 'ja' && msg.body_ja && msg.body_ja.trim() !== msg.body_original.trim();
                  return (
                    <div key={msg.id} className={`flex flex-col min-w-0 ${isHost ? 'items-end' : 'items-start'}`}>
                      <div
                        className="max-w-[82%] min-w-0 rounded-2xl px-3.5 py-2.5 text-sm whitespace-pre-wrap break-words [overflow-wrap:anywhere] overflow-hidden leading-relaxed"
                        style={{
                          backgroundColor: isHost ? 'var(--bubble-host)' : 'var(--bubble-guest)',
                          color: isHost ? 'var(--bubble-host-text)' : 'var(--text)',
                        }}
                      >
                        {displayBody}
                        {showJa && (
                          <div
                            className="mt-2 pt-2 border-t text-xs opacity-90"
                            style={{ borderColor: isHost ? 'rgba(255,255,255,0.22)' : 'var(--border-strong)' }}
                          >
                            <span className="font-semibold mr-1">JA:</span>
                            {formatMessageBody(msg.body_ja || '')}
                          </div>
                        )}
                      </div>
                      <span className="text-[13px] mt-1 px-1 tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                        {isHost ? 'Host' : 'Guest'} ·{' '}
                        {new Date(
                          msg.sent_at.includes('T') ? msg.sent_at : `${msg.sent_at.replace(' ', 'T')}Z`
                        ).toLocaleString(lang === 'ja' ? 'ja-JP' : 'en-US', {
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                  );
                })
              )}
              <div ref={messagesEndRef} />
            </div>

            {/* Resizable Compose Box Handle */}
            <div
              onPointerDown={(e) => startVerticalDrag(e, composeHeight, 145, 440, setComposeHeight)}
              className="h-2.5 shrink-0 border-t cursor-row-resize flex items-center justify-center select-none touch-none hover:opacity-100 opacity-75"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
              title="Drag to expand or shrink message box"
              aria-label="Resize message box"
            >
              <span className="w-10 h-1 rounded-full" style={{ backgroundColor: 'var(--border-strong)' }} />
            </div>

            {/* Compose Box: Top Bar (Message | Action | FAQ) + Flex Textarea + Bottom Direct Buttons */}
            <div
              className="px-3 pb-2.5 pt-1 shrink-0 flex flex-col gap-2"
              style={{ backgroundColor: 'var(--surface)', height: `${composeHeight}px` }}
            >
              <div className="grid grid-cols-3 gap-2 shrink-0">
                <select
                  aria-label="Message template"
                  value={selectedTemplate}
                  onChange={(e) => {
                    const nextTpl = e.target.value;
                    setSelectedTemplate(nextTpl);
                    if (selectedId !== null) {
                      const existing = composeByResRef.current.get(selectedId);
                      setComposeForReservation(selectedId, {
                        body: composeBody,
                        template: nextTpl,
                        updatedAt: existing?.updatedAt ?? Date.now(),
                        awaitingAiSinceMs: existing?.awaitingAiSinceMs,
                      });
                    }
                  }}
                  className="apple-input text-xs px-2 py-1.5"
                >
                  <option value="">Message</option>
                  {TEMPLATE_KEYS.map((k) => (
                    <option key={k} value={k}>
                      {k.replace('_', ' ')}
                    </option>
                  ))}
                  <option value="Saved">Saved</option>
                  <option value="AI_Draft">AI Draft</option>
                  <option value="AI_Instr">AI Instr</option>
                </select>

                <select
                  aria-label="Message action"
                  value=""
                  onChange={(e) => {
                    const val = e.target.value;
                    e.currentTarget.value = '';
                    handleComposeAction(val);
                  }}
                  className="apple-input text-xs px-2 py-1.5"
                >
                  <option value="" disabled>
                    Action
                  </option>
                  <option value="load">Load message</option>
                  <option value="clear">Clear Text</option>
                  <option value="retire" disabled={activeRes.status !== 'enquiry'}>
                    Retire Enquiry
                  </option>
                  <option value="reset_lock" disabled={!detail?.uncertainSendLock || lockBusy !== null}>
                    Reset Lock
                  </option>
                </select>

                <select
                  aria-label="Load FAQ template"
                  value=""
                  onChange={(e) => {
                    const val = e.target.value;
                    e.currentTarget.value = '';
                    handleSelectFaq(val);
                  }}
                  className="apple-input text-xs px-2 py-1.5"
                >
                  <option value="" disabled>
                    FAQ
                  </option>
                  {propertyFaqs.map((f) => (
                    <option key={f.faq_key} value={f.faq_key}>
                      {f.needs_review === 1 ? `⚠ ${f.title}` : f.title}
                    </option>
                  ))}
                </select>
              </div>

              <textarea
                value={composeBody}
                onChange={(e) => {
                  const nextBody = e.target.value;
                  setComposeBody(nextBody);
                  if (selectedId !== null) {
                    setComposeForReservation(selectedId, {
                      body: nextBody,
                      template: selectedTemplate,
                      updatedAt: Date.now(),
                    });
                  }
                }}
                placeholder={
                  readOnly
                    ? 'Write a reply, load a stage, or click AI Draft (Safe mode)'
                    : 'Write a reply, load a stage, or click AI Draft'
                }
                className="apple-input w-full flex-1 min-h-[60px] p-2.5 text-sm resize-none leading-relaxed"
              />

              {/* Compact live status/error notice ONLY while AI draft is running or failed */}
              {(() => {
                const failedMsg =
                  aiDispatchErrorByRes[activeRes.id] ||
                  (matchedDetail?.activeAiJob?.status === 'failed'
                    ? matchedDetail.activeAiJob.errorMessage || 'AI draft failed — tap AI Draft to retry'
                    : null);
                if (draftingAi) {
                  return (
                    <div
                      className="flex items-center justify-between gap-2 px-2.5 py-1 rounded-lg text-[11.5px] font-medium shrink-0"
                      style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                      title="Running in background on server — safe to switch tabs"
                    >
                      <span className="flex items-center gap-1.5 truncate">
                        <Sparkles className="w-3 h-3 shrink-0 animate-pulse" />
                        <span className="truncate">AI drafting in background · safe to switch tabs</span>
                      </span>
                    </div>
                  );
                }
                if (failedMsg) {
                  return (
                    <div
                      className="flex items-center justify-between gap-2 px-2.5 py-1 rounded-lg text-[11.5px] font-medium shrink-0"
                      style={{ backgroundColor: 'var(--danger-soft)', color: 'var(--danger)' }}
                      title={failedMsg}
                    >
                      <span className="truncate">AI draft failed · tap AI Draft to retry</span>
                    </div>
                  );
                }
                return null;
              })()}

              {/* Strictly 1 row of 4 proportionally balanced buttons filling the row */}
              <div className="grid grid-cols-[1.25fr_0.9fr_0.85fr_1fr] gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={handleAiDraft}
                  disabled={draftingAi}
                  className="apple-btn w-full min-w-0 !px-1.5 text-xs whitespace-nowrap"
                >
                  <Sparkles className={`w-3.5 h-3.5 shrink-0 ${draftingAi ? 'animate-pulse' : ''}`} style={{ color: 'var(--accent)' }} />
                  <span className="truncate">{draftingAi ? 'Drafting…' : 'AI Draft'}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    patchReservation(
                      { replyNotRequired: activeRes.reply_not_required !== 1 },
                      activeRes.reply_not_required === 1 ? 'Reply required restored' : 'Marked Reply not required'
                    )
                  }
                  className="apple-btn w-full min-w-0 !px-1.5 text-xs whitespace-nowrap"
                  style={
                    activeRes.reply_not_required === 1
                      ? { backgroundColor: 'var(--ok-soft)', color: 'var(--ok)', borderColor: 'transparent' }
                      : undefined
                  }
                >
                  <span className="truncate">{activeRes.reply_not_required === 1 ? 'RNR ✓' : 'RNR'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleSaveDraft}
                  disabled={savingDraft || !composeBody.trim()}
                  className="apple-btn w-full min-w-0 !px-1.5 text-xs whitespace-nowrap"
                >
                  <span className="truncate">{savingDraft ? 'Saving…' : 'Save'}</span>
                </button>
                <button
                  type="button"
                  disabled={readOnly || sending || !composeBody.trim()}
                  onClick={() =>
                    setPendingSend({
                      reservationId: activeRes.id,
                      guestLabel: `${activeRes.guest_first || ''} ${activeRes.guest_last || ''}`.trim() || 'Guest',
                      guestFirst: activeRes.guest_first || 'guest',
                      propertyName: activeRes.property_name_en,
                      body: composeBody,
                      language: (activeRes.guest_lang || 'en') as MessageLang,
                      template: selectedTemplate,
                    })
                  }
                  title={readOnly ? 'Turn on Manual in Settings → Safety' : 'Send message to guest'}
                  className="apple-btn apple-btn-primary w-full min-w-0 !px-1.5 text-xs whitespace-nowrap"
                >
                  <Send className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{sending ? 'Sending…' : 'Send'}</span>
                </button>
              </div>

              <div
                className="min-h-[18px] text-xs truncate"
                role="status"
                aria-live="polite"
                style={{ color: brief?.isError ? 'var(--danger)' : 'var(--text)' }}
              >
                {brief?.text || ''}
              </div>
            </div>
          </>
        )}
      </section>

      {/* RIGHT PANE: Title "Reservation" + exact approved fields + due-only stages + Clean at bottom */}
      {showReservationPane && activeRes && matchedDetail && (() => {
        const ota = String(activeRes.ota || '').toUpperCase();
        const otaLabel = ota === 'BKG' ? 'BKG ID' : ota === 'ABB' ? 'ABB ID' : 'OTA ID';
        const fmtNum = (n: number | null | undefined) =>
          n === null || n === undefined ? '—' : `¥${Math.round(n).toLocaleString()}`;
        const rev =
          activeRes.subtotal !== null && activeRes.subtotal !== undefined
            ? activeRes.subtotal + (activeRes.cleaning_fee ?? 0)
            : activeRes.payout;
        const cleanCost = activeRes.act_clean ?? activeRes.cleaning_fee;
        const gmPct =
          activeRes.margin !== null && activeRes.margin !== undefined && rev && rev > 0
            ? `${Math.round((activeRes.margin / rev) * 100)}%`
            : '';
        const grossMarginText =
          activeRes.margin === null || activeRes.margin === undefined
            ? '—'
            : gmPct
              ? `${fmtNum(activeRes.margin)} [${gmPct}]`
              : fmtNum(activeRes.margin);

        const visibleStages = matchedDetail.stages.filter((s) => s.visible);

        return (
          <>
            {!canFitThreePanes && (
              <div
                className="fixed inset-0 z-30 bg-black/40"
                aria-hidden="true"
                onClick={() => setShowReservationPane(false)}
              />
            )}
            <aside
              className={
                canFitThreePanes
                  ? 'flex flex-col w-full md:w-[275px] xl:w-[320px] shrink-0 border-l min-h-0 overflow-hidden'
                  : 'fixed inset-y-0 right-0 z-40 flex flex-col w-full max-w-[340px] border-l shadow-2xl min-h-0 overflow-hidden'
              }
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            >
            <header
              className="px-4 py-2.5 border-b flex items-center justify-between shrink-0"
              style={{ borderColor: 'var(--border)' }}
            >
              <strong className="text-sm">{t(lang, 'reservationTitle')}</strong>
              <button
                type="button"
                onClick={() => setShowReservationPane(false)}
                className="apple-btn px-2 h-8 shrink-0"
                aria-label="Hide reservation"
                title="Hide reservation"
              >
                <X className="w-4 h-4" />
              </button>
            </header>

            <div className="flex-1 min-h-0 overflow-y-auto p-3.5">
              <dl className="grid grid-cols-[96px_1fr] gap-y-2 gap-x-2 text-xs items-center">
                <dt style={{ color: 'var(--text-secondary)' }}>B24 ID</dt>
                <dd className="m-0 font-medium tabular-nums">{activeRes.beds24_ref || '—'}</dd>

                <dt style={{ color: 'var(--text-secondary)' }}>{otaLabel}</dt>
                <dd className="m-0 font-medium break-all tabular-nums">{activeRes.reservation_no || '—'}</dd>

                <dt style={{ color: 'var(--text-secondary)' }}>Received</dt>
                <dd className="m-0 font-medium tabular-nums">
                  {formatReceivedJst(activeRes.received_at || activeRes.modified_at)}
                </dd>

                <dt style={{ color: 'var(--text-secondary)' }}>Property</dt>
                <dd className="m-0 font-medium">
                  {lang === 'ja' ? activeRes.property_name_ja : activeRes.property_name_en}
                </dd>

                <dt style={{ color: 'var(--text-secondary)' }}>In-Out</dt>
                <dd className="m-0 font-medium tabular-nums">
                  {formatYyMmDdRange(activeRes.checkin, activeRes.checkout)}
                </dd>

                <dt style={{ color: 'var(--text-secondary)' }}>Nights / Guests</dt>
                <dd className="m-0 font-medium tabular-nums flex items-center gap-1">
                  <span>
                    {activeRes.nights}N / {totalGuests}G (
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={30}
                    aria-label="Actual guest count"
                    value={editActTtl}
                    onChange={(e) => setEditActTtl(e.target.value)}
                    onBlur={() => {
                      const n = Number(editActTtl);
                      if (Number.isInteger(n) && n > 0 && n !== (activeRes.act_ttl ?? totalGuests)) {
                        patchReservation({ actTtl: n }, `Actual guests set to ${n}`);
                      }
                    }}
                    className="apple-input w-11 px-1 py-0.5 text-xs text-center tabular-nums"
                  />
                  <span>)</span>
                </dd>

                <dt style={{ color: 'var(--text-secondary)' }}>First / Last</dt>
                <dd className="m-0 flex items-center gap-1">
                  <input
                    type="text"
                    aria-label="First name"
                    value={editFirst}
                    onChange={(e) => setEditFirst(e.target.value)}
                    onBlur={() => {
                      if (editFirst.trim() !== activeRes.guest_first) {
                        patchReservation({ guestFirst: editFirst }, 'Guest name updated');
                      }
                    }}
                    placeholder="First"
                    className="apple-input w-1/2 px-1.5 py-0.5 text-xs"
                  />
                  <input
                    type="text"
                    aria-label="Last name"
                    value={editLast}
                    onChange={(e) => setEditLast(e.target.value)}
                    onBlur={() => {
                      if (editLast.trim() !== activeRes.guest_last) {
                        patchReservation({ guestLast: editLast }, 'Guest name updated');
                      }
                    }}
                    placeholder="Last"
                    className="apple-input w-1/2 px-1.5 py-0.5 text-xs"
                  />
                </dd>

                <dt style={{ color: 'var(--text-secondary)' }}>Language</dt>
                <dd className="m-0">
                  <select
                    aria-label="Guest language"
                    value={activeRes.guest_lang}
                    onChange={(e) => {
                      const next = e.target.value as MessageLang;
                      patchReservation({ guestLang: next }, `Language set to ${next} (sticky)`, next);
                    }}
                    className="apple-input w-full px-2 py-1 text-xs"
                  >
                    <option value="en">English (en)</option>
                    <option value="ja">Japanese (ja)</option>
                    <option value="zh-TW">T. Chinese (zh-TW)</option>
                    <option value="zh-CN">S. Chinese (zh-CN)</option>
                  </select>
                </dd>

                <dt style={{ color: 'var(--text-secondary)' }}>Phone</dt>
                <dd className="m-0">
                  <input
                    type="text"
                    aria-label="Phone"
                    value={editPhone}
                    onChange={(e) => setEditPhone(e.target.value)}
                    onBlur={() => {
                      if (editPhone.trim() !== (activeRes.phone || '')) {
                        patchReservation({ phone: editPhone }, 'Phone updated');
                      }
                    }}
                    placeholder="-"
                    className="apple-input w-full px-2 py-0.5 text-xs"
                  />
                </dd>

                <dt style={{ color: 'var(--text-secondary)' }}>Email</dt>
                <dd className="m-0">
                  <input
                    type="email"
                    aria-label="Email"
                    value={editEmail}
                    onChange={(e) => setEditEmail(e.target.value)}
                    onBlur={() => {
                      if (editEmail.trim() !== (activeRes.email || '')) {
                        patchReservation({ email: editEmail }, 'Email updated');
                      }
                    }}
                    placeholder="—"
                    className="apple-input w-full px-2 py-0.5 text-xs"
                  />
                </dd>

                <CheckinReservationRow
                  reservationId={activeRes.id}
                  propertyId={activeRes.property_id}
                  reservationStatus={activeRes.status}
                  onToast={(msg) => showBrief(msg)}
                />

                <dt
                  className="self-start pt-1 flex items-center gap-1.5"
                  style={{ color: 'var(--text-secondary)' }}
                  title={
                    activeRes.reminder_error
                      ? `Failed: ${activeRes.reminder_error}`
                      : activeRes.reminder_sent_at
                        ? `Emailed ${formatReceivedJst(activeRes.reminder_sent_at)} JST`
                        : activeRes.reminder_at_jst
                          ? `Scheduled for ${activeRes.reminder_at_jst.replace('T', ' ')} JST → hokkaidoseasons@gmail.com`
                          : 'Private host note & email reminder (JST)'
                  }
                >
                  <span>Reminder</span>
                  {activeRes.reminder_at_jst && (
                    <span
                      className={`inline-block w-2 h-2 rounded-full shrink-0 ${
                        activeRes.reminder_error
                          ? 'bg-red-500'
                          : activeRes.reminder_sent_at
                            ? 'bg-emerald-500'
                            : 'bg-amber-400'
                      }`}
                    />
                  )}
                </dt>
                <dd className="m-0 space-y-1">
                  <textarea
                    rows={1}
                    aria-label="Reminder note"
                    value={editManualNotes}
                    onChange={(e) => setEditManualNotes(e.target.value)}
                    onBlur={() => {
                      if (editManualNotes !== (activeRes.manual_notes || '')) {
                        patchReservation({ manualNotes: editManualNotes }, 'Note saved');
                      }
                    }}
                    placeholder="Note..."
                    className="apple-input w-full px-2 py-1 text-xs leading-snug resize-y min-h-[26px]"
                  />
                  <div className="flex items-center gap-1">
                    <input
                      type="datetime-local"
                      aria-label="Reminder date and time (JST)"
                      value={editReminderAtJst}
                      onChange={(e) => {
                        const val = e.target.value;
                        setEditReminderAtJst(val);
                        if (val === '' && activeRes.reminder_at_jst) {
                          patchReservation({ reminderAtJst: null }, 'Reminder cleared');
                        } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(val) && val !== (activeRes.reminder_at_jst || '')) {
                          patchReservation({ reminderAtJst: val }, 'Reminder set (JST)');
                        }
                      }}
                      title="Email reminder date & time in Japan Standard Time (JST)"
                      className="apple-input flex-1 min-w-0 px-1.5 py-0.5 text-[11px] tabular-nums"
                    />
                    <span className="text-[10px] font-semibold shrink-0" style={{ color: 'var(--text-secondary)' }}>
                      JST
                    </span>
                    {editReminderAtJst && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditReminderAtJst('');
                          if (activeRes.reminder_at_jst) {
                            patchReservation({ reminderAtJst: null }, 'Reminder cleared');
                          }
                        }}
                        title="Clear reminder"
                        className="h-5 w-5 rounded flex items-center justify-center text-[11px] hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer shrink-0"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        ×
                      </button>
                    )}
                  </div>
                </dd>

                <dt style={{ color: 'var(--text-secondary)' }}>Revenue</dt>
                <dd className="m-0 font-medium tabular-nums">{fmtNum(rev)}</dd>

                <dt style={{ color: 'var(--text-secondary)' }}>Commission</dt>
                <dd className="m-0 font-medium tabular-nums">{fmtNum(activeRes.commission)}</dd>

                <dt style={{ color: 'var(--text-secondary)' }}>Cleaning</dt>
                <dd className="m-0 font-medium tabular-nums">{fmtNum(cleanCost)}</dd>

                <dt style={{ color: 'var(--text-secondary)' }}>Mgmt Fee</dt>
                <dd className="m-0 font-medium tabular-nums">{fmtNum(activeRes.mgmt_fee)}</dd>

                <dt style={{ color: 'var(--text-secondary)' }}>Gross Margin</dt>
                <dd className="m-0 font-medium tabular-nums">{grossMarginText}</dd>
              </dl>
            </div>

            {activeRes.status !== 'enquiry' && (
              <>
                <div
                  onPointerDown={(e) => startVerticalDrag(e, stagesHeight, 110, 460, setStagesHeight)}
                  className="h-2.5 shrink-0 border-t cursor-row-resize flex items-center justify-center select-none touch-none hover:opacity-100 opacity-75"
                  style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
                  title="Drag to expand or shrink Message stages"
                  aria-label="Resize message stages"
                >
                  <span className="w-10 h-1 rounded-full" style={{ backgroundColor: 'var(--border-strong)' }} />
                </div>

                <section
                  className="shrink-0 overflow-y-auto px-3.5 pb-3.5 pt-1 space-y-2"
                  style={{ height: `${stagesHeight}px` }}
                >
                  <h2
                    className="text-xs font-semibold uppercase tracking-wider"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Message stages
                  </h2>

                  {visibleStages.length === 0 ? (
                    <div className="text-xs py-1" style={{ color: 'var(--text-secondary)' }}>
                      No stages due yet.
                    </div>
                  ) : (
                    visibleStages.map((st) => {
                      const statusColor =
                        st.urgency === 'red'
                          ? 'var(--danger)'
                          : st.urgency === 'amber'
                            ? 'var(--warn)'
                            : 'var(--text)';
                      return (
                        <div
                          key={st.stage_key}
                          className="py-1.5 flex items-center justify-between gap-2 text-xs border-b"
                          style={{ borderColor: 'var(--border)' }}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              void loadTemplateIntoCompose(st.template_key);
                              if (!canFitThreePanes) setShowReservationPane(false);
                            }}
                            className="text-left font-medium hover:underline cursor-pointer"
                            style={{ color: 'var(--accent)' }}
                            title="Load message into compose box"
                          >
                            {st.stage_key.replace('_', ' ')}
                          </button>

                          <select
                            aria-label={`${st.stage_key} status`}
                            value={st.state}
                            onChange={(e) =>
                              patchReservation(
                                { stageKey: st.stage_key as StageKey, stageState: e.target.value as StageState },
                                `${st.stage_key.replace('_', ' ')} → ${e.target.value}`
                              )
                            }
                            className="apple-input text-xs font-medium px-2 py-1"
                            style={{ color: statusColor }}
                          >
                            {STAGE_DROPDOWN_STATES.map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                          </select>
                        </div>
                      );
                    })
                  )}

                  <div className="pt-2 flex items-center justify-between text-xs">
                    <span className="font-medium">Clean</span>
                    <select
                      aria-label="Clean status"
                      value={activeRes.clean_status}
                      onChange={(e) => {
                        const next = e.target.value as CleanStatus;
                        patchReservation(
                          { cleanStatus: next },
                          next === 'Done' ? 'Clean Done — moved to Archive' : `Clean → ${next}`
                        );
                      }}
                      className="apple-input text-xs px-2 py-1"
                    >
                      {CLEAN_VALUES.map((v) => (
                        <option key={v} value={v}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </div>
                </section>
              </>
            )}
            </aside>
          </>
        );
      })()}
    </div>
  );
}
