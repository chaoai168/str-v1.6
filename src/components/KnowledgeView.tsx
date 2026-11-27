'use client';

import {
  AlertTriangle,
  BedDouble,
  BookOpen,
  Car,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Copy,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  MapPin,
  MessageSquareText,
  Plus,
  Save,
  Search,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  TrainFront,
  Trash2,
  UtensilsCrossed,
  Wifi,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  KB_CATEGORIES,
  MESSAGE_LANGS,
  type FaqTemplateRecord,
  type KbCategory,
  type KbEntryRecord,
  type MessageLang,
  type UiLang,
  type UserSessionInfo,
} from '@/lib/types';

interface PropertyQuickVars {
  property_name: string;
  property_display_name_ja: string;
  address_en: string;
  address_jp: string;
  google_maps_url: string;
  map_code: string;
  manual_url: string;
  map_url: string;
  wifi_id: string;
  wifi_password: string;
  door_code: string;
  contact_email: string;
  parking_en: string;
  parking_ja: string;
  'parking_zh-TW': string;
  'parking_zh-CN': string;
  access_key_en: string;
  access_key_ja: string;
  'access_key_zh-TW': string;
  'access_key_zh-CN': string;
  co_key_en: string;
  co_key_ja: string;
  'co_key_zh-TW': string;
  'co_key_zh-CN': string;
}

interface KbProperty {
  id: number;
  code: string;
  name_en: string;
  name_ja: string;
  region: string;
  checkin_time: string;
  checkout_time: string;
  needsReviewCount: number;
  quick: PropertyQuickVars;
}

type ViewTab = 'overview' | 'review' | 'faqs';

const FAQ_CHIPS = [
  'guest_display_name',
  'property_name',
  'checkin_time',
  'checkout_time',
  'parking_instruction',
  'access_instruction',
  'wifi_id',
  'wifi_password',
  'address_en',
  'address_jp',
  'google_maps_url',
  'map_code',
];

const LANG_LABELS: Record<MessageLang, string> = {
  en: 'EN',
  ja: '日本語',
  'zh-TW': '繁體',
  'zh-CN': '简体',
};

const REGION_ORDER = ['Furano', 'Otaru', 'Sapporo'];

const CATEGORY_ORDER: Record<KbCategory, number> = {
  amenities: 1,
  checkin: 2,
  checkout: 3,
  luggage: 4,
  wifi: 5,
  parking: 6,
  house_rules: 7,
  transit: 8,
  dining: 9,
  local: 10,
  policy: 11,
  conflict: 99,
};

function getCategoryMeta(cat: KbCategory, title?: string) {
  const lower = (title || '').toLowerCase();
  if (cat === 'amenities' && (lower.includes('kitchen') || lower.includes('appliance'))) {
    return {
      icon: Sparkles,
      label: 'Kitchen & Appliances',
      tintClass: 'bg-indigo-500/12 text-indigo-500 dark:text-indigo-400',
    };
  }
  switch (cat) {
    case 'amenities':
      return { icon: BedDouble, label: 'Spaces & Beds', tintClass: 'bg-blue-500/12 text-blue-600 dark:text-blue-400' };
    case 'checkin':
    case 'checkout':
    case 'luggage':
      return { icon: KeyRound, label: 'Check-in & Stay', tintClass: 'bg-teal-500/12 text-teal-600 dark:text-teal-400' };
    case 'wifi':
      return { icon: Wifi, label: 'Wi-Fi', tintClass: 'bg-cyan-500/12 text-cyan-600 dark:text-cyan-400' };
    case 'parking':
      return { icon: Car, label: 'Parking', tintClass: 'bg-slate-500/15 text-slate-600 dark:text-slate-300' };
    case 'house_rules':
      return { icon: ShieldCheck, label: 'House Rules', tintClass: 'bg-rose-500/12 text-rose-600 dark:text-rose-400' };
    case 'transit':
      return { icon: TrainFront, label: 'Transit & Access', tintClass: 'bg-sky-500/12 text-sky-600 dark:text-sky-400' };
    case 'dining':
      return { icon: UtensilsCrossed, label: 'Dining & Cafes', tintClass: 'bg-amber-500/15 text-amber-600 dark:text-amber-400' };
    case 'local':
      return { icon: ShoppingBag, label: 'Essentials', tintClass: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400' };
    case 'conflict':
      return { icon: AlertTriangle, label: 'Open Decision', tintClass: 'bg-amber-500/18 text-amber-600 dark:text-amber-400' };
    default:
      return { icon: BookOpen, label: 'Policy & Guide', tintClass: 'bg-violet-500/12 text-violet-600 dark:text-violet-400' };
  }
}

/** Render bullet-structured KB text cleanly with bold lead-ins before `: ` (never splitting timestamps like 15:00) */
function StructuredFactBody({ text }: { text: string }) {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) return null;

  return (
    <ul className="space-y-2 text-[14px] leading-[1.55] text-[var(--text)]/92">
      {lines.map((rawLine, idx) => {
        const clean = rawLine.replace(/^[•\-*]\s*/, '');
        const colonIdx = clean.indexOf(': ');
        const prefix = colonIdx > 1 ? clean.slice(0, colonIdx) : '';
        const hasLeadLabel =
          colonIdx > 1 &&
          colonIdx <= 56 &&
          !prefix.includes('http') &&
          !/\d$/.test(prefix);
        return (
          <li key={idx} className="flex items-start gap-2.5">
            <span className="mt-[8px] w-1.5 h-1.5 rounded-full bg-[var(--text-secondary)]/45 shrink-0" />
            <span className="min-w-0 break-words">
              {hasLeadLabel ? (
                <>
                  <span className="font-semibold text-[var(--text)]">{clean.slice(0, colonIdx + 1)}</span>
                  <span>{clean.slice(colonIdx + 1)}</span>
                </>
              ) : (
                clean
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** Render live FAQ preview substituting real property M_Var values */
function renderLiveFaqPreview(body: string, prop: KbProperty | null, lang: MessageLang): string {
  const sampleGuest = lang === 'ja' ? '田中様' : lang === 'zh-TW' ? '陳先生' : lang === 'zh-CN' ? '陈先生' : 'Alex';
  const q = prop?.quick;
  const propName =
    lang === 'ja'
      ? q?.property_display_name_ja || prop?.name_ja || prop?.name_en || 'Property'
      : q?.property_name || prop?.name_en || 'Property';
  const parkingKey = `parking_${lang}` as keyof PropertyQuickVars;
  const accessKey = `access_key_${lang}` as keyof PropertyQuickVars;
  const coKey = `co_key_${lang}` as keyof PropertyQuickVars;

  const vars: Record<string, string> = {
    guest_display_name: sampleGuest,
    property_name: propName,
    checkin_time: prop?.checkin_time || '15:00',
    checkout_time: prop?.checkout_time || '10:00',
    parking_instruction: (q?.[parkingKey] as string) || q?.parking_en || '(Parking details from M_Var)',
    access_instruction: (q?.[accessKey] as string) || q?.access_key_en || '(Access instructions from M_Var)',
    checkout_instruction: (q?.[coKey] as string) || q?.co_key_en || '(Check-out instructions from M_Var)',
    wifi_id: q?.wifi_id || '(Wi-Fi SSID)',
    wifi_password: q?.wifi_password || '(Wi-Fi Password)',
    address_en: q?.address_en || '(Address EN)',
    address_jp: q?.address_jp || '(Address JP)',
    google_maps_url: q?.google_maps_url || 'https://maps.google.com/...',
    map_code: q?.map_code || '(Mapcode)',
    manual_url: q?.manual_url || '',
    map_url: q?.map_url || '',
  };

  return body.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, key: string) => vars[key] ?? `{{${key}}}`);
}

export function KnowledgeView({
  lang,
}: {
  user: UserSessionInfo;
  lang: UiLang;
}) {
  const [properties, setProperties] = useState<KbProperty[]>([]);
  const [globalReviewCount, setGlobalReviewCount] = useState(0);
  const [selectedProp, setSelectedProp] = useState<'global' | number>(0);
  const [activeView, setActiveView] = useState<ViewTab>('overview');
  const [reviewScope, setReviewScope] = useState<'property' | 'all'>('property');
  const [search, setSearch] = useState('');

  const [entries, setEntries] = useState<KbEntryRecord[]>([]);
  const [allReviewEntries, setAllReviewEntries] = useState<KbEntryRecord[]>([]);
  const [faqs, setFaqs] = useState<FaqTemplateRecord[]>([]);
  const [faqLang, setFaqLang] = useState<MessageLang>('en');
  const [selectedFaqKey, setSelectedFaqKey] = useState<string>('');
  const [faqMode, setFaqMode] = useState<'preview' | 'edit'>('preview');

  const [revealDoorCode, setRevealDoorCode] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  // Inline KB edit/create state
  const [editingKbId, setEditingKbId] = useState<number | null>(null);
  const [addingKb, setAddingKb] = useState(false);
  const [kbDraft, setKbDraft] = useState<{
    category: KbCategory;
    question: string;
    answerEn: string;
    needsReview: boolean;
    reviewNote: string;
  }>({
    category: 'policy',
    question: '',
    answerEn: '',
    needsReview: false,
    reviewNote: '',
  });

  // Inline FAQ edit/create state
  const [addingFaq, setAddingFaq] = useState(false);
  const [faqDraft, setFaqDraft] = useState<{
    id?: number;
    faqKey: string;
    title: string;
    body: string;
    needsReview: boolean;
    reviewNote: string;
  }>({
    faqKey: '',
    title: '',
    body: '',
    needsReview: false,
    reviewNote: '',
  });

  const faqTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const showToast = useCallback((text: string, type: 'ok' | 'err' = 'ok') => {
    setToast({ type, text });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(timer);
  }, [toast]);

  const copyText = useCallback(
    async (value: string, key: string, label: string) => {
      if (!value) return;
      try {
        await navigator.clipboard.writeText(value);
        setCopiedKey(key);
        showToast(`Copied ${label}`);
        setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1600);
      } catch {
        showToast('Clipboard unavailable', 'err');
      }
    },
    [showToast]
  );

  const loadKb = useCallback(async (propChoice?: 'global' | number) => {
    const choice = propChoice ?? selectedProp;
    const qs =
      choice === 'global'
        ? '?scope=global'
        : typeof choice === 'number' && choice > 0
          ? `?propertyId=${choice}`
          : '';
    const res = await fetch(`/api/kb${qs}`);
    if (!res.ok) return;
    const data = (await res.json()) as {
      properties: KbProperty[];
      globalReviewCount: number;
      entries: KbEntryRecord[];
    };
    setProperties(data.properties || []);
    setGlobalReviewCount(data.globalReviewCount || 0);

    if (choice === 0 && data.properties?.length) {
      const preferred = data.properties.find((p) => p.name_en === 'Tokinoma') || data.properties[0];
      setSelectedProp(preferred.id);
      const propRes = await fetch(`/api/kb?propertyId=${preferred.id}`);
      if (propRes.ok) {
        const propData = (await propRes.json()) as { entries: KbEntryRecord[] };
        setEntries(propData.entries || []);
      }
    } else {
      setEntries(data.entries || []);
    }
    setLoading(false);
  }, [selectedProp]);

  const loadAllReviewEntries = useCallback(async () => {
    const res = await fetch('/api/kb?needsReview=1');
    if (!res.ok) return;
    const data = (await res.json()) as { entries: KbEntryRecord[] };
    setAllReviewEntries(data.entries || []);
  }, []);

  const loadFaqs = useCallback(
    async (propChoice?: 'global' | number, language?: MessageLang) => {
      const choice = propChoice ?? selectedProp;
      const targetLang = language ?? faqLang;
      if (choice === 0) return;
      const propParam = choice === 'global' ? 'global' : String(choice);
      const res = await fetch(`/api/faqs?propertyId=${propParam}&language=${encodeURIComponent(targetLang)}`);
      if (!res.ok) return;
      const data = (await res.json()) as { faqs: FaqTemplateRecord[] };
      const list = data.faqs || [];
      setFaqs(list);
      setSelectedFaqKey((prev) => {
        if (prev && list.some((f) => f.faq_key === prev)) return prev;
        return list[0]?.faq_key || '';
      });
    },
    [selectedProp, faqLang]
  );

  useEffect(() => {
    void loadKb(0);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (selectedProp === 0) return;
    setEditingKbId(null);
    setAddingKb(false);
    setAddingFaq(false);
    setRevealDoorCode(false);
    void loadKb(selectedProp);
    void loadFaqs(selectedProp, faqLang);
  }, [selectedProp]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (selectedProp === 0) return;
    void loadFaqs(selectedProp, faqLang);
  }, [faqLang]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (activeView === 'review' && reviewScope === 'all') {
      void loadAllReviewEntries();
    }
  }, [activeView, reviewScope, loadAllReviewEntries]);

  // Sync FAQ draft when selected FAQ or language changes
  const selectedFaq = useMemo(
    () => faqs.find((f) => f.faq_key === selectedFaqKey) || faqs[0] || null,
    [faqs, selectedFaqKey]
  );

  useEffect(() => {
    if (!addingFaq && selectedFaq) {
      setFaqDraft({
        id: selectedFaq.id,
        faqKey: selectedFaq.faq_key,
        title: selectedFaq.title,
        body: selectedFaq.body,
        needsReview: selectedFaq.needs_review === 1,
        reviewNote: selectedFaq.review_note || '',
      });
    }
  }, [selectedFaq, addingFaq]);

  const currentProperty = useMemo(
    () => (typeof selectedProp === 'number' ? properties.find((p) => p.id === selectedProp) || null : null),
    [properties, selectedProp]
  );

  const groupedProperties = useMemo(() => {
    const groups = new Map<string, KbProperty[]>();
    for (const p of properties) {
      const list = groups.get(p.region) || [];
      list.push(p);
      groups.set(p.region, list);
    }
    return [...groups.entries()].sort((a, b) => {
      const ia = REGION_ORDER.indexOf(a[0]);
      const ib = REGION_ORDER.indexOf(b[0]);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
  }, [properties]);

  const totalPortfolioReviews = useMemo(
    () => globalReviewCount + properties.reduce((acc, p) => acc + p.needsReviewCount, 0),
    [properties, globalReviewCount]
  );

  const filteredEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries
      .filter((e) => {
        if (!q) return true;
        return (
          e.question.toLowerCase().includes(q) ||
          e.answer_en.toLowerCase().includes(q) ||
          (e.review_note || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const ca = CATEGORY_ORDER[a.category] ?? 50;
        const cb = CATEGORY_ORDER[b.category] ?? 50;
        if (ca !== cb) return ca - cb;
        return a.id - b.id;
      });
  }, [entries, search]);

  const coreEntries = useMemo(
    () => filteredEntries.filter((e) => e.category !== 'conflict'),
    [filteredEntries]
  );

  const conflictEntries = useMemo(
    () => filteredEntries.filter((e) => e.category === 'conflict'),
    [filteredEntries]
  );

  const propertyReviewEntries = useMemo(
    () => filteredEntries.filter((e) => e.needs_review === 1),
    [filteredEntries]
  );

  const visibleReviewEntries = useMemo(() => {
    const source = reviewScope === 'all' ? allReviewEntries : propertyReviewEntries;
    const q = search.trim().toLowerCase();
    if (!q) return source;
    return source.filter(
      (e) =>
        e.question.toLowerCase().includes(q) ||
        e.answer_en.toLowerCase().includes(q) ||
        (e.review_note || '').toLowerCase().includes(q) ||
        (e.property_name || '').toLowerCase().includes(q)
    );
  }, [reviewScope, allReviewEntries, propertyReviewEntries, search]);

  const currentReviewCount = useMemo(() => {
    if (selectedProp === 'global') return globalReviewCount;
    return currentProperty?.needsReviewCount ?? propertyReviewEntries.length;
  }, [selectedProp, globalReviewCount, currentProperty, propertyReviewEntries.length]);

  const filteredFaqs = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return faqs;
    return faqs.filter((f) => f.title.toLowerCase().includes(q) || f.body.toLowerCase().includes(q));
  }, [faqs, search]);

  // Actions
  function startEditKb(e: KbEntryRecord) {
    setAddingKb(false);
    setEditingKbId(e.id);
    setKbDraft({
      category: e.category,
      question: e.question,
      answerEn: e.answer_en,
      needsReview: e.needs_review === 1,
      reviewNote: e.review_note || '',
    });
  }

  function startAddKb() {
    setEditingKbId(null);
    setAddingKb(true);
    setKbDraft({
      category: selectedProp === 'global' ? 'policy' : 'amenities',
      question: '',
      answerEn: '',
      needsReview: false,
      reviewNote: '',
    });
  }

  async function refreshAfterMutation() {
    await loadKb(selectedProp);
    if (activeView === 'review' && reviewScope === 'all') {
      await loadAllReviewEntries();
    }
  }

  async function saveNewKb() {
    if (!kbDraft.question.trim() || !kbDraft.answerEn.trim()) {
      showToast('Title and content are required', 'err');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/kb', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: selectedProp === 'global' ? 'global' : 'property',
          propertyId: typeof selectedProp === 'number' ? selectedProp : null,
          category: kbDraft.category,
          question: kbDraft.question.trim(),
          answerEn: kbDraft.answerEn.trim(),
          needsReview: kbDraft.needsReview,
          reviewNote: kbDraft.reviewNote.trim() || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save');
      setAddingKb(false);
      showToast('Added to Knowledge Base');
      await refreshAfterMutation();
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Save failed', 'err');
    } finally {
      setBusy(false);
    }
  }

  async function saveEditKb(id: number, forceVerified?: boolean) {
    if (!kbDraft.question.trim() || !kbDraft.answerEn.trim()) {
      showToast('Title and content are required', 'err');
      return;
    }
    setBusy(true);
    try {
      const verified = forceVerified === true ? false : kbDraft.needsReview;
      const res = await fetch('/api/kb', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id,
          category: kbDraft.category,
          question: kbDraft.question.trim(),
          answerEn: kbDraft.answerEn.trim(),
          needsReview: verified,
          reviewNote: verified ? kbDraft.reviewNote.trim() || null : null,
          evidenceStatus: verified ? 'Needs Review' : 'Verified',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Update failed');
      setEditingKbId(null);
      showToast(forceVerified ? 'Saved & marked verified' : 'Saved changes');
      await refreshAfterMutation();
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Update failed', 'err');
    } finally {
      setBusy(false);
    }
  }

  async function markKbVerified(entry: KbEntryRecord) {
    setBusy(true);
    try {
      const res = await fetch('/api/kb', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: entry.id,
          needsReview: false,
          reviewNote: null,
          evidenceStatus: 'Verified',
        }),
      });
      if (!res.ok) throw new Error('Could not verify');
      showToast(`Verified "${entry.question}"`);
      await refreshAfterMutation();
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Error', 'err');
    } finally {
      setBusy(false);
    }
  }

  async function archiveKb(entry: KbEntryRecord) {
    setBusy(true);
    try {
      const res = await fetch('/api/kb', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: entry.id, status: 'archived' }),
      });
      if (!res.ok) throw new Error('Could not archive');
      setEditingKbId(null);
      showToast(`Archived "${entry.question}"`);
      await refreshAfterMutation();
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Error', 'err');
    } finally {
      setBusy(false);
    }
  }

  async function saveFaq(forceVerified?: boolean) {
    const key = addingFaq
      ? faqDraft.faqKey.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_') ||
        faqDraft.title.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')
      : faqDraft.faqKey;

    if (!key || !faqDraft.title.trim() || !faqDraft.body.trim()) {
      showToast('Title and template body are required', 'err');
      return;
    }

    const needsReview = forceVerified === true ? false : faqDraft.needsReview;
    setBusy(true);
    try {
      const res = await fetch('/api/faqs', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: addingFaq ? undefined : faqDraft.id,
          propertyId: typeof selectedProp === 'number' ? selectedProp : null,
          faqKey: key,
          title: faqDraft.title.trim(),
          language: faqLang,
          body: faqDraft.body,
          needsReview,
          reviewNote: needsReview ? faqDraft.reviewNote.trim() || null : null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'FAQ save failed');
      setAddingFaq(false);
      setSelectedFaqKey(key);
      setFaqMode('preview');
      showToast(forceVerified ? 'FAQ saved & verified' : 'FAQ template saved');
      await loadFaqs(selectedProp, faqLang);
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'FAQ save failed', 'err');
    } finally {
      setBusy(false);
    }
  }

  async function deleteFaq(faq: FaqTemplateRecord) {
    setBusy(true);
    try {
      const res = await fetch(`/api/faqs?id=${faq.id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Delete failed');
      showToast(`Deleted "${faq.title}"`);
      await loadFaqs(selectedProp, faqLang);
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Delete failed', 'err');
    } finally {
      setBusy(false);
    }
  }

  function insertChip(chip: string) {
    const token = `{{${chip}}}`;
    const el = faqTextareaRef.current;
    if (!el) {
      setFaqDraft((d) => ({ ...d, body: `${d.body}${token}` }));
      return;
    }
    const start = el.selectionStart ?? faqDraft.body.length;
    const end = el.selectionEnd ?? faqDraft.body.length;
    const next = faqDraft.body.slice(0, start) + token + faqDraft.body.slice(end);
    setFaqDraft((d) => ({ ...d, body: next }));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  }

  const verifiedPropCount = properties.filter((p) => p.needsReviewCount === 0).length;

  return (
    <div className="flex-1 min-h-0 flex overflow-hidden bg-[var(--bg)] relative" data-ui-lang={lang}>
      {/* Floating Apple Toast */}
      {toast && (
        <div
          className={`fixed top-4 right-5 z-50 flex items-center gap-2 px-3.5 py-2 rounded-full text-[13px] font-medium shadow-lg border backdrop-blur-md transition-all ${
            toast.type === 'err'
              ? 'bg-[var(--surface)] border-red-500/40 text-[var(--danger)]'
              : 'bg-[var(--surface)] border-[var(--border-strong)] text-[var(--text)]'
          }`}
        >
          {toast.type === 'err' ? (
            <AlertTriangle className="w-3.5 h-3.5 text-[var(--danger)]" />
          ) : (
            <CheckCircle2 className="w-3.5 h-3.5 text-[var(--ok)]" />
          )}
          <span>{toast.text}</span>
        </div>
      )}

      {/* LEFT PROPERTY RAIL (Desktop / iPad) */}
      <aside className="hidden md:flex w-[228px] shrink-0 flex-col border-r border-[var(--border)] bg-[var(--surface)] min-h-0">
        <div className="px-4 pt-4 pb-2.5 flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-secondary)]">
            Knowledge Base
          </span>
          <span className="text-[11px] text-[var(--text-secondary)] tabular-nums">
            {properties.length} units
          </span>
        </div>

        <div className="flex-1 overflow-y-auto px-2.5 pb-3 space-y-4">
          {/* Global Handbook */}
          <div>
            <button
              type="button"
              onClick={() => {
                setSelectedProp('global');
                if (activeView === 'faqs') setActiveView('overview');
              }}
              className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-left text-[13.5px] transition-colors cursor-pointer ${
                selectedProp === 'global'
                  ? 'bg-[var(--accent)] text-white font-medium shadow-sm'
                  : 'text-[var(--text)] hover:bg-[var(--surface-hover)]'
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <Globe className={`w-4 h-4 shrink-0 ${selectedProp === 'global' ? 'text-white/90' : 'text-[var(--text-secondary)]'}`} />
                <span className="truncate">Global Handbook</span>
              </span>
              {globalReviewCount > 0 ? (
                <span
                  className={`text-[11px] font-semibold px-1.5 py-0.5 rounded-full tabular-nums ${
                    selectedProp === 'global'
                      ? 'bg-white/20 text-white'
                      : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                  }`}
                >
                  {globalReviewCount}
                </span>
              ) : (
                <Check className={`w-3.5 h-3.5 shrink-0 ${selectedProp === 'global' ? 'text-white/80' : 'text-[var(--ok)]'}`} />
              )}
            </button>
          </div>

          {/* Properties grouped by Region */}
          {groupedProperties.map(([region, list]) => (
            <div key={region}>
              <div className="px-2.5 mb-1 text-[11px] font-semibold uppercase tracking-[0.07em] text-[var(--text-secondary)]/85">
                {region}
              </div>
              <div className="space-y-0.5">
                {list.map((p) => {
                  const active = selectedProp === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setSelectedProp(p.id)}
                      className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left text-[13.5px] transition-colors cursor-pointer ${
                        active
                          ? 'bg-[var(--accent)] text-white font-medium shadow-sm'
                          : 'text-[var(--text)]/90 hover:bg-[var(--surface-hover)]'
                      }`}
                    >
                      <span className="truncate">{p.name_en}</span>
                      {p.needsReviewCount > 0 ? (
                        <span
                          className={`text-[11px] font-semibold min-w-[20px] text-center px-1.5 py-0.2 rounded-full tabular-nums ${
                            active
                              ? 'bg-white/22 text-white'
                              : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {p.needsReviewCount}
                        </span>
                      ) : (
                        <Check className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-white/85' : 'text-[var(--ok)]'}`} />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        {/* Portfolio Decision Summary Footer */}
        <div className="p-3 border-t border-[var(--border)] bg-[var(--surface-2)]/50">
          <div className="flex items-center justify-between text-[12px] mb-1.5">
            <span className="text-[var(--text-secondary)] font-medium">Open Decisions</span>
            <span className="font-semibold tabular-nums text-[var(--text)]">{totalPortfolioReviews}</span>
          </div>
          <div className="w-full h-1.5 rounded-full bg-[var(--border)] overflow-hidden mb-2">
            <div
              className="h-full rounded-full bg-[var(--ok)] transition-all duration-300"
              style={{
                width: `${properties.length ? Math.round((verifiedPropCount / properties.length) * 100) : 0}%`,
              }}
            />
          </div>
          <button
            type="button"
            onClick={() => {
              setActiveView('review');
              setReviewScope('all');
            }}
            className="w-full flex items-center justify-between text-[12px] font-medium text-[var(--accent)] hover:opacity-80 cursor-pointer"
          >
            <span>Review all units</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </aside>

      {/* MAIN CONTENT CANVAS */}
      <section className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
        {/* Compact Sticky Header */}
        <header className="shrink-0 border-b border-[var(--border)] bg-[var(--surface)] px-4 md:px-6 py-2.5 md:py-3">
          {/* Mobile Compact 2-Row Header */}
          <div className="md:hidden space-y-2">
            <div className="flex items-center gap-2">
              <select
                aria-label="Select property"
                value={selectedProp === 'global' ? 'global' : String(selectedProp)}
                onChange={(e) => {
                  const val = e.target.value;
                  setSelectedProp(val === 'global' ? 'global' : Number(val));
                }}
                className="apple-input !min-h-[38px] h-[38px] px-2.5 text-[15px] font-semibold flex-1 min-w-0"
              >
                <option value="global">Global Handbook ({globalReviewCount})</option>
                {groupedProperties.map(([region, list]) => (
                  <optgroup key={region} label={region}>
                    {list.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name_en} {p.needsReviewCount > 0 ? `(${p.needsReviewCount})` : '✓'}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>

              <button
                type="button"
                onClick={() => {
                  if (activeView === 'faqs') {
                    setAddingFaq(true);
                    setFaqMode('edit');
                    setFaqDraft({
                      faqKey: '',
                      title: '',
                      body: 'Dear {{guest_display_name}},\n\n\n\nWarm regards,\nThe {{property_name}} Team',
                      needsReview: false,
                      reviewNote: '',
                    });
                  } else {
                    if (activeView !== 'overview') setActiveView('overview');
                    startAddKb();
                  }
                }}
                className="apple-btn apple-btn-primary !min-h-[38px] h-[38px] w-[38px] !px-0 shrink-0"
                aria-label={activeView === 'faqs' ? 'New FAQ' : 'New Fact'}
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>

            <div
              className="grid grid-cols-3 p-0.5 rounded-xl bg-[var(--surface-2)] border border-[var(--border)]"
              role="tablist"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeView === 'overview'}
                onClick={() => setActiveView('overview')}
                className={`py-1.5 rounded-[10px] text-[13px] font-medium transition-all cursor-pointer ${
                  activeView === 'overview'
                    ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                Overview
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeView === 'review'}
                onClick={() => {
                  setActiveView('review');
                  setReviewScope('property');
                }}
                className={`py-1.5 rounded-[10px] text-[13px] font-medium transition-all flex items-center justify-center gap-1 cursor-pointer ${
                  activeView === 'review'
                    ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                <span>Review</span>
                {currentReviewCount > 0 && (
                  <span className="text-[11px] font-semibold px-1.5 rounded-full bg-amber-500/18 text-amber-600 dark:text-amber-400 tabular-nums">
                    {currentReviewCount}
                  </span>
                )}
              </button>
              {selectedProp !== 'global' ? (
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeView === 'faqs'}
                  onClick={() => setActiveView('faqs')}
                  className={`py-1.5 rounded-[10px] text-[13px] font-medium transition-all flex items-center justify-center gap-1 cursor-pointer ${
                    activeView === 'faqs'
                      ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  <span>FAQs</span>
                  <span className="text-[11px] text-[var(--text-secondary)] tabular-nums">{faqs.length}</span>
                </button>
              ) : (
                <span className="py-1.5 text-center text-[12px] text-[var(--text-secondary)]/50">Global</span>
              )}
            </div>
          </div>

          {/* Desktop Single-Row Header */}
          <div className="hidden md:flex max-w-[1160px] mx-auto items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <h1 className="text-[20px] font-semibold tracking-tight text-[var(--text)] truncate">
                {selectedProp === 'global' ? 'Global Handbook' : currentProperty?.name_en || 'Knowledge Base'}
              </h1>
              <span className="text-[12px] font-medium px-2 py-0.5 rounded-full bg-[var(--surface-2)] text-[var(--text-secondary)] border border-[var(--border)]">
                {selectedProp === 'global' ? 'All 14 Units' : currentProperty?.region || ''}
              </span>
            </div>

            {/* Center Apple Segmented Control */}
            <div
              className="inline-flex items-center p-0.5 rounded-xl bg-[var(--surface-2)] border border-[var(--border)]"
              role="tablist"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeView === 'overview'}
                onClick={() => setActiveView('overview')}
                className={`px-3.5 py-1.5 rounded-[10px] text-[13px] font-medium transition-all cursor-pointer ${
                  activeView === 'overview'
                    ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
                }`}
              >
                Overview
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeView === 'review'}
                onClick={() => {
                  setActiveView('review');
                  setReviewScope('property');
                }}
                className={`px-3.5 py-1.5 rounded-[10px] text-[13px] font-medium transition-all flex items-center gap-1.5 cursor-pointer ${
                  activeView === 'review'
                    ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
                }`}
              >
                <span>Review</span>
                {currentReviewCount > 0 && (
                  <span className="text-[11px] font-semibold px-1.5 py-0 rounded-full bg-amber-500/18 text-amber-600 dark:text-amber-400 tabular-nums">
                    {currentReviewCount}
                  </span>
                )}
              </button>
              {selectedProp !== 'global' && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeView === 'faqs'}
                  onClick={() => setActiveView('faqs')}
                  className={`px-3.5 py-1.5 rounded-[10px] text-[13px] font-medium transition-all flex items-center gap-1.5 cursor-pointer ${
                    activeView === 'faqs'
                      ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
                  }`}
                >
                  <span>FAQs</span>
                  <span className="text-[11px] text-[var(--text-secondary)] tabular-nums">{faqs.length}</span>
                </button>
              )}
            </div>

            {/* Right Search + New Button */}
            <div className="flex items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-secondary)] pointer-events-none" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={activeView === 'faqs' ? 'Filter FAQs...' : 'Search...'}
                  className="apple-input h-8 pl-8 pr-7 text-[13px] w-44 lg:w-52"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-secondary)] hover:text-[var(--text)] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {activeView === 'faqs' ? (
                <button
                  type="button"
                  onClick={() => {
                    setAddingFaq(true);
                    setFaqMode('edit');
                    setFaqDraft({
                      faqKey: '',
                      title: '',
                      body: 'Dear {{guest_display_name}},\n\n\n\nWarm regards,\nThe {{property_name}} Team',
                      needsReview: false,
                      reviewNote: '',
                    });
                  }}
                  className="apple-btn apple-btn-primary !min-h-[32px] h-8 px-3 text-[13px]"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>New FAQ</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    if (activeView !== 'overview') setActiveView('overview');
                    startAddKb();
                  }}
                  className="apple-btn apple-btn-primary !min-h-[32px] h-8 px-3 text-[13px]"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>New Fact</span>
                </button>
              )}
            </div>
          </div>
        </header>

        {/* SCROLLABLE BODY */}
        <div className="flex-1 min-h-0 overflow-y-auto px-4 md:px-6 py-5">
          <div className="max-w-[1160px] mx-auto">
            {loading ? (
              <div className="py-16 text-center text-[14px] text-[var(--text-secondary)]">Loading Knowledge Base...</div>
            ) : activeView === 'overview' ? (
              /* ====================== VIEW 1: OVERVIEW DOSSIER ====================== */
              <div className="space-y-5 pb-8">
                {/* At-a-Glance Live M_Var Strip (for Properties) */}
                {currentProperty && (
                  <div className="rounded-2xl bg-[var(--surface)] border border-[var(--border)] overflow-hidden shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 sm:divide-x divide-[var(--border)]">
                      {/* Check-in / Out */}
                      <div className="px-4 py-3 flex items-center gap-3">
                        <div className="w-8 h-8 rounded-lg bg-blue-500/12 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                          <Clock className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-secondary)]">
                            Check-in / Out
                          </div>
                          <div className="text-[14px] font-semibold text-[var(--text)] tabular-nums truncate">
                            {currentProperty.checkin_time || '15:00'} – {currentProperty.checkout_time || '10:00'}
                          </div>
                        </div>
                      </div>

                      {/* Wi-Fi */}
                      <div className="px-4 py-3 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-8 h-8 rounded-lg bg-cyan-500/12 text-cyan-600 dark:text-cyan-400 flex items-center justify-center shrink-0">
                            <Wifi className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-secondary)]">
                              Wi-Fi
                            </div>
                            <div className="text-[13.5px] font-semibold text-[var(--text)] truncate" title={currentProperty.quick.wifi_id}>
                              {currentProperty.quick.wifi_id || 'Not set'}
                            </div>
                          </div>
                        </div>
                        {currentProperty.quick.wifi_password && (
                          <button
                            type="button"
                            onClick={() => copyText(currentProperty.quick.wifi_password, 'wifi', 'Wi-Fi password')}
                            className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11.5px] font-medium bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text)] cursor-pointer transition-colors"
                            title="Copy Wi-Fi password"
                          >
                            {copiedKey === 'wifi' ? <Check className="w-3 h-3 text-[var(--ok)]" /> : <Copy className="w-3 h-3" />}
                            <span>Pass</span>
                          </button>
                        )}
                      </div>

                      {/* Door / Keybox Code */}
                      <div className="px-4 py-3 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-8 h-8 rounded-lg bg-teal-500/12 text-teal-600 dark:text-teal-400 flex items-center justify-center shrink-0">
                            <KeyRound className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-secondary)]">
                              Keybox / Code
                            </div>
                            <div className="text-[14px] font-semibold text-[var(--text)] tabular-nums truncate">
                              {currentProperty.quick.door_code
                                ? revealDoorCode
                                  ? currentProperty.quick.door_code
                                  : '••••••'
                                : 'Not set'}
                            </div>
                          </div>
                        </div>
                        {currentProperty.quick.door_code && (
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => setRevealDoorCode((v) => !v)}
                              className="p-1.5 rounded-md hover:bg-[var(--surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text)] cursor-pointer"
                              title={revealDoorCode ? 'Hide code' : 'Show code'}
                            >
                              {revealDoorCode ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                            </button>
                            <button
                              type="button"
                              onClick={() => copyText(currentProperty.quick.door_code, 'door', 'door code')}
                              className="p-1.5 rounded-md hover:bg-[var(--surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text)] cursor-pointer"
                              title="Copy code"
                            >
                              {copiedKey === 'door' ? <Check className="w-3.5 h-3.5 text-[var(--ok)]" /> : <Copy className="w-3.5 h-3.5" />}
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Mapcode */}
                      <div className="px-4 py-3 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-8 h-8 rounded-lg bg-violet-500/12 text-violet-600 dark:text-violet-400 flex items-center justify-center shrink-0">
                            <MapPin className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-secondary)]">
                              Mapcode
                            </div>
                            <div className="text-[13.5px] font-semibold text-[var(--text)] tabular-nums truncate">
                              {currentProperty.quick.map_code || 'Not set'}
                            </div>
                          </div>
                        </div>
                        {currentProperty.quick.map_code && (
                          <button
                            type="button"
                            onClick={() => copyText(currentProperty.quick.map_code, 'mapcode', 'Mapcode')}
                            className="p-1.5 rounded-md hover:bg-[var(--surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text)] cursor-pointer shrink-0"
                            title="Copy Mapcode"
                          >
                            {copiedKey === 'mapcode' ? <Check className="w-3.5 h-3.5 text-[var(--ok)]" /> : <Copy className="w-3.5 h-3.5" />}
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Address & Quick Links Bar */}
                    <div className="px-4 py-2.5 border-t border-[var(--border)] bg-[var(--surface-2)]/40 flex flex-wrap items-center justify-between gap-2 text-[13px]">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[var(--text-secondary)] min-w-0">
                        {currentProperty.quick.address_en && (
                          <button
                            type="button"
                            onClick={() => copyText(currentProperty.quick.address_en, 'addr_en', 'English address')}
                            className="text-left text-[var(--text)]/90 hover:text-[var(--accent)] transition-colors cursor-pointer truncate max-w-full"
                            title="Click to copy English address"
                          >
                            {currentProperty.quick.address_en}
                          </button>
                        )}
                        {currentProperty.quick.address_jp && (
                          <button
                            type="button"
                            onClick={() => copyText(currentProperty.quick.address_jp, 'addr_jp', 'Japanese address')}
                            className="text-left text-[var(--text-secondary)] hover:text-[var(--accent)] transition-colors cursor-pointer truncate max-w-full"
                            title="Click to copy Japanese address"
                          >
                            {currentProperty.quick.address_jp}
                          </button>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {currentProperty.quick.google_maps_url && (
                          <a
                            href={currentProperty.quick.google_maps_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[12px] font-medium bg-[var(--surface)] border border-[var(--border)] text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors"
                          >
                            <span>Maps</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                        {currentProperty.quick.manual_url && (
                          <a
                            href={currentProperty.quick.manual_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[12px] font-medium bg-[var(--surface)] border border-[var(--border)] text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors"
                          >
                            <span>House Guide</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* Calm Amber Action Banner when open decisions exist */}
                {currentReviewCount > 0 && !search && (
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/[0.07] px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="w-2 h-2 rounded-full bg-amber-500 shrink-0" />
                      <span className="text-[13.5px] text-[var(--text)]">
                        <strong className="font-semibold">
                          {currentReviewCount} {currentReviewCount === 1 ? 'item needs' : 'items need'} your decision
                        </strong>
                        <span className="text-[var(--text-secondary)] hidden sm:inline">
                          {' — '}
                          {propertyReviewEntries
                            .slice(0, 2)
                            .map((e) => e.question)
                            .join(', ')}
                          {propertyReviewEntries.length > 2 ? ` +${propertyReviewEntries.length - 2} more` : ''}
                        </span>
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveView('review');
                        setReviewScope('property');
                      }}
                      className="inline-flex items-center gap-1 text-[13px] font-semibold text-amber-600 dark:text-amber-400 hover:underline cursor-pointer shrink-0"
                    >
                      <span>Review now</span>
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                )}

                {/* Inline New Fact Composer */}
                {addingKb && (
                  <div className="rounded-2xl bg-[var(--surface)] border border-[var(--accent)]/50 p-5 shadow-sm space-y-3.5">
                    <div className="flex items-center justify-between">
                      <h2 className="text-[15px] font-semibold text-[var(--text)]">
                        New Knowledge Card · {selectedProp === 'global' ? 'Global Handbook' : currentProperty?.name_en}
                      </h2>
                      <button
                        type="button"
                        onClick={() => setAddingKb(false)}
                        className="p-1 rounded-lg hover:bg-[var(--surface-hover)] text-[var(--text-secondary)] cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <select
                        value={kbDraft.category}
                        onChange={(e) => setKbDraft((d) => ({ ...d, category: e.target.value as KbCategory }))}
                        className="apple-input h-9 px-3 text-[13.5px]"
                      >
                        {KB_CATEGORIES.map((c) => (
                          <option key={c} value={c}>
                            {getCategoryMeta(c).label}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={kbDraft.question}
                        onChange={(e) => setKbDraft((d) => ({ ...d, question: e.target.value }))}
                        placeholder="Card title (e.g., Ski Gear & Drying Room)"
                        className="apple-input h-9 px-3 text-[13.5px] sm:col-span-2"
                      />
                    </div>
                    <textarea
                      rows={4}
                      value={kbDraft.answerEn}
                      onChange={(e) => setKbDraft((d) => ({ ...d, answerEn: e.target.value }))}
                      placeholder="• Write clear bullet points so staff and AI can reference accurately..."
                      className="apple-input w-full p-3 text-[14px] leading-relaxed resize-y"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                      <label className="inline-flex items-center gap-2 text-[13px] text-[var(--text-secondary)] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={kbDraft.needsReview}
                          onChange={(e) => setKbDraft((d) => ({ ...d, needsReview: e.target.checked }))}
                          className="rounded accent-amber-500"
                        />
                        <span>Flag for owner review</span>
                      </label>
                      <div className="flex items-center gap-2">
                        <button type="button" onClick={() => setAddingKb(false)} className="apple-btn !min-h-[34px] text-[13px]">
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={saveNewKb}
                          className="apple-btn apple-btn-primary !min-h-[34px] text-[13px]"
                        >
                          <Save className="w-3.5 h-3.5" />
                          <span>Save Card</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* CORE 2-COLUMN BENTO GRID */}
                <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-stretch">
                  {coreEntries.map((entry) => {
                    const meta = getCategoryMeta(entry.category, entry.question);
                    const Icon = meta.icon;
                    const isEditing = editingKbId === entry.id;
                    const needsReview = entry.needs_review === 1;

                    return (
                      <article
                        key={entry.id}
                        className={`rounded-2xl border transition-all group flex flex-col ${
                          needsReview
                            ? 'bg-amber-500/[0.045] border-amber-500/35'
                            : 'bg-[var(--surface)] border-[var(--border)] hover:border-[var(--border-strong)]'
                        }`}
                      >
                        {isEditing ? (
                          <div className="p-4 space-y-3">
                            <div className="flex items-center gap-2">
                              <select
                                value={kbDraft.category}
                                onChange={(e) => setKbDraft((d) => ({ ...d, category: e.target.value as KbCategory }))}
                                className="apple-input h-8 px-2.5 text-[12.5px]"
                              >
                                {KB_CATEGORIES.map((c) => (
                                  <option key={c} value={c}>
                                    {getCategoryMeta(c).label}
                                  </option>
                                ))}
                              </select>
                              <input
                                type="text"
                                value={kbDraft.question}
                                onChange={(e) => setKbDraft((d) => ({ ...d, question: e.target.value }))}
                                className="apple-input h-8 px-2.5 text-[13.5px] font-medium flex-1 min-w-0"
                              />
                            </div>
                            <textarea
                              rows={5}
                              value={kbDraft.answerEn}
                              onChange={(e) => setKbDraft((d) => ({ ...d, answerEn: e.target.value }))}
                              className="apple-input w-full p-2.5 text-[13.5px] leading-relaxed resize-y"
                            />
                            <div className="flex flex-wrap items-center gap-3">
                              <label className="inline-flex items-center gap-1.5 text-[12.5px] text-[var(--text-secondary)] cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={kbDraft.needsReview}
                                  onChange={(e) => setKbDraft((d) => ({ ...d, needsReview: e.target.checked }))}
                                  className="accent-amber-500"
                                />
                                <span>Needs review</span>
                              </label>
                              {kbDraft.needsReview && (
                                <input
                                  type="text"
                                  value={kbDraft.reviewNote}
                                  onChange={(e) => setKbDraft((d) => ({ ...d, reviewNote: e.target.value }))}
                                  placeholder="What needs confirmation?"
                                  className="apple-input h-8 px-2.5 text-[12.5px] flex-1 min-w-[180px]"
                                />
                              )}
                            </div>
                            <div className="flex items-center justify-between pt-1 border-t border-[var(--border)]">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => archiveKb(entry)}
                                className="inline-flex items-center gap-1 text-[12.5px] text-[var(--danger)] hover:underline cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span>Archive</span>
                              </button>
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => setEditingKbId(null)}
                                  className="apple-btn !min-h-[32px] h-8 px-3 text-[12.5px]"
                                >
                                  Cancel
                                </button>
                                {needsReview && (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => saveEditKb(entry.id, true)}
                                    className="apple-btn !min-h-[32px] h-8 px-3 text-[12.5px] !bg-[var(--ok-soft)] !text-[var(--ok)] !border-transparent"
                                  >
                                    <Check className="w-3.5 h-3.5" />
                                    <span>Save & Verify</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => saveEditKb(entry.id)}
                                  className="apple-btn apple-btn-primary !min-h-[32px] h-8 px-3 text-[12.5px]"
                                >
                                  <Save className="w-3.5 h-3.5" />
                                  <span>Save</span>
                                </button>
                              </div>
                            </div>
                          </div>
                        ) : (
                          <>
                            <div className="px-4.5 pt-4 pb-3">
                              <div className="flex items-center justify-between gap-2 mb-3">
                                <div className="flex items-center gap-2.5 min-w-0">
                                  <div className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${meta.tintClass}`}>
                                    <Icon className="w-4 h-4" strokeWidth={1.9} />
                                  </div>
                                  <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-[var(--text)] truncate">
                                    {entry.question}
                                  </h3>
                                </div>

                                <div className="flex items-center gap-1.5 shrink-0">
                                  {needsReview && (
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => markKbVerified(entry)}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11.5px] font-semibold bg-amber-500/15 text-amber-600 dark:text-amber-400 hover:bg-[var(--ok-soft)] hover:text-[var(--ok)] transition-colors cursor-pointer"
                                      title="Mark verified"
                                    >
                                      <Check className="w-3 h-3" />
                                      <span>Verify</span>
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => startEditKb(entry)}
                                    className="p-1.5 rounded-lg text-[var(--text-secondary)] opacity-60 group-hover:opacity-100 hover:bg-[var(--surface-hover)] hover:text-[var(--text)] transition-all cursor-pointer"
                                    title="Edit card"
                                  >
                                    <Edit3 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>

                              <StructuredFactBody text={entry.answer_en} />
                            </div>

                            {needsReview && entry.review_note && (
                              <div className="mt-auto px-4.5 py-2.5 border-t border-amber-500/20 bg-amber-500/[0.06] text-[12.5px] text-amber-700 dark:text-amber-300/95 flex items-start gap-2 rounded-b-2xl">
                                <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                                <span>{entry.review_note}</span>
                              </div>
                            )}
                          </>
                        )}
                      </article>
                    );
                  })}
                </div>

                {/* OPEN DECISIONS / CONFLICTS SECTION (kept cleanly separated at bottom of Overview) */}
                {conflictEntries.length > 0 && (
                  <div className="pt-2 space-y-3">
                    <div className="flex items-center justify-between">
                      <h2 className="text-[13px] font-semibold uppercase tracking-[0.06em] text-[var(--text-secondary)]">
                        Open Conflicts &amp; Policy Decisions ({conflictEntries.length})
                      </h2>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveView('review');
                          setReviewScope('property');
                        }}
                        className="text-[12.5px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                      >
                        Open focused review →
                      </button>
                    </div>
                    <div className="grid grid-cols-1 xl:grid-cols-2 gap-3.5">
                      {conflictEntries.map((entry) => {
                        const isEditing = editingKbId === entry.id;
                        const needsReview = entry.needs_review === 1;
                        return (
                          <article
                            key={entry.id}
                            className={`rounded-2xl border p-4 transition-all ${
                              needsReview
                                ? 'bg-amber-500/[0.05] border-amber-500/35'
                                : 'bg-[var(--surface)] border-[var(--border)]'
                            }`}
                          >
                            {isEditing ? (
                              <div className="space-y-2.5">
                                <input
                                  type="text"
                                  value={kbDraft.question}
                                  onChange={(e) => setKbDraft((d) => ({ ...d, question: e.target.value }))}
                                  className="apple-input w-full h-8 px-2.5 text-[13.5px] font-medium"
                                />
                                <textarea
                                  rows={3}
                                  value={kbDraft.answerEn}
                                  onChange={(e) => setKbDraft((d) => ({ ...d, answerEn: e.target.value }))}
                                  className="apple-input w-full p-2.5 text-[13.5px] leading-relaxed"
                                />
                                <div className="flex items-center justify-between pt-1">
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => archiveKb(entry)}
                                    className="text-[12.5px] text-[var(--danger)] hover:underline cursor-pointer"
                                  >
                                    Archive
                                  </button>
                                  <div className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={() => setEditingKbId(null)}
                                      className="apple-btn !min-h-[30px] h-8 px-2.5 text-[12.5px]"
                                    >
                                      Cancel
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => saveEditKb(entry.id, true)}
                                      className="apple-btn apple-btn-primary !min-h-[30px] h-8 px-3 text-[12.5px]"
                                    >
                                      <Check className="w-3.5 h-3.5" />
                                      <span>Resolve &amp; Verify</span>
                                    </button>
                                  </div>
                                </div>
                              </div>
                            ) : (
                              <div className="space-y-2">
                                <div className="flex items-start justify-between gap-2">
                                  <div className="flex items-center gap-2 min-w-0">
                                    <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
                                    <h3 className="text-[14.5px] font-semibold text-[var(--text)] leading-snug">
                                      {entry.question}
                                    </h3>
                                  </div>
                                  <div className="flex items-center gap-1 shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => startEditKb(entry)}
                                      className="px-2.5 py-1 rounded-lg text-[12px] font-medium bg-[var(--surface)] border border-[var(--border)] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer transition-colors"
                                    >
                                      Decide
                                    </button>
                                  </div>
                                </div>
                                <p className="text-[13.5px] leading-relaxed text-[var(--text)]/88">{entry.answer_en}</p>
                                {entry.review_note && needsReview && (
                                  <p className="text-[12.5px] text-amber-700 dark:text-amber-300/90 font-medium">
                                    → {entry.review_note}
                                  </p>
                                )}
                              </div>
                            )}
                          </article>
                        );
                      })}
                    </div>
                  </div>
                )}

                {filteredEntries.length === 0 && (
                  <div className="py-16 text-center rounded-2xl border border-dashed border-[var(--border-strong)] text-[14px] text-[var(--text-secondary)]">
                    No matching knowledge cards found.
                  </div>
                )}
              </div>
            ) : activeView === 'review' ? (
              /* ====================== VIEW 2: FOCUSED REVIEW QUEUE ====================== */
              <div className="max-w-[820px] mx-auto space-y-4 pb-8">
                {/* Scope Switcher */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-[17px] font-semibold text-[var(--text)]">Decision Queue</h2>
                    <p className="text-[13px] text-[var(--text-secondary)]">
                      Confirm verified dining spots and resolve OTA listing mismatches.
                    </p>
                  </div>
                  <div className="inline-flex p-0.5 rounded-xl bg-[var(--surface-2)] border border-[var(--border)]">
                    <button
                      type="button"
                      onClick={() => setReviewScope('property')}
                      className={`px-3 py-1 rounded-[10px] text-[12.5px] font-medium cursor-pointer transition-all ${
                        reviewScope === 'property'
                          ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
                      }`}
                    >
                      {selectedProp === 'global' ? 'Global' : currentProperty?.name_en || 'Property'} ({propertyReviewEntries.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setReviewScope('all')}
                      className={`px-3 py-1 rounded-[10px] text-[12.5px] font-medium cursor-pointer transition-all ${
                        reviewScope === 'all'
                          ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
                      }`}
                    >
                      All 14 Units ({totalPortfolioReviews})
                    </button>
                  </div>
                </div>

                {visibleReviewEntries.length === 0 ? (
                  <div className="rounded-2xl bg-[var(--surface)] border border-[var(--border)] py-16 px-6 text-center space-y-2">
                    <CheckCircle2 className="w-10 h-10 text-[var(--ok)] mx-auto" strokeWidth={1.6} />
                    <h3 className="text-[16px] font-semibold text-[var(--text)]">All caught up</h3>
                    <p className="text-[13.5px] text-[var(--text-secondary)] max-w-md mx-auto">
                      Every knowledge card in {reviewScope === 'all' ? 'your portfolio' : currentProperty?.name_en || 'this section'} is verified and ready for AI drafts.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3.5">
                    {visibleReviewEntries.map((entry) => {
                      const isEditing = editingKbId === entry.id;
                      const meta = getCategoryMeta(entry.category, entry.question);
                      const Icon = meta.icon;

                      return (
                        <article
                          key={entry.id}
                          className="rounded-2xl bg-[var(--surface)] border border-amber-500/35 border-l-[3px] border-l-amber-500 overflow-hidden shadow-[0_1px_2px_rgba(0,0,0,0.03)]"
                        >
                          <div className="p-4.5 space-y-3">
                            {/* Header */}
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <div className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${meta.tintClass}`}>
                                  <Icon className="w-4 h-4" />
                                </div>
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    {reviewScope === 'all' && (
                                      <span className="text-[11.5px] font-semibold px-2 py-0.5 rounded-md bg-[var(--surface-2)] text-[var(--text)]">
                                        {entry.property_name || 'Global'}
                                      </span>
                                    )}
                                    <h3 className="text-[15px] font-semibold text-[var(--text)]">{entry.question}</h3>
                                  </div>
                                </div>
                              </div>
                              <span className="text-[11.5px] font-medium px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400">
                                Needs Decision
                              </span>
                            </div>

                            {/* Decision prompt */}
                            {entry.review_note && (
                              <div className="rounded-xl bg-amber-500/[0.08] border border-amber-500/20 px-3.5 py-2.5 text-[13px] text-amber-700 dark:text-amber-300">
                                <span className="font-semibold">Decision needed: </span>
                                {entry.review_note}
                              </div>
                            )}

                            {/* Body or Inline Resolution Editor */}
                            {isEditing ? (
                              <div className="space-y-3 pt-1">
                                <textarea
                                  rows={5}
                                  value={kbDraft.answerEn}
                                  onChange={(e) => setKbDraft((d) => ({ ...d, answerEn: e.target.value }))}
                                  className="apple-input w-full p-3 text-[13.5px] leading-relaxed resize-y"
                                  placeholder="Enter your confirmed decision / updated facts..."
                                />
                                <div className="flex items-center justify-between">
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => archiveKb(entry)}
                                    className="inline-flex items-center gap-1 text-[12.5px] text-[var(--danger)] hover:underline cursor-pointer"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                    <span>Dismiss / Archive</span>
                                  </button>
                                  <div className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={() => setEditingKbId(null)}
                                      className="apple-btn !min-h-[34px] text-[13px]"
                                    >
                                      Cancel
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => saveEditKb(entry.id, true)}
                                      className="apple-btn apple-btn-primary !min-h-[34px] text-[13px]"
                                    >
                                      <Check className="w-3.5 h-3.5" />
                                      <span>Save &amp; Mark Verified</span>
                                    </button>
                                  </div>
                                </div>
                              </div>
                            ) : (
                              <>
                                <StructuredFactBody text={entry.answer_en} />
                                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border)]">
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => archiveKb(entry)}
                                    className="text-[12.5px] text-[var(--text-secondary)] hover:text-[var(--danger)] cursor-pointer transition-colors"
                                  >
                                    Dismiss
                                  </button>
                                  <div className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={() => startEditKb(entry)}
                                      className="apple-btn !min-h-[34px] h-8 px-3 text-[13px]"
                                    >
                                      <Edit3 className="w-3.5 h-3.5" />
                                      <span>Edit &amp; Resolve</span>
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => markKbVerified(entry)}
                                      className="apple-btn !min-h-[34px] h-8 px-3 text-[13px] !bg-[var(--ok-soft)] !text-[var(--ok)] !border-transparent hover:opacity-90"
                                    >
                                      <Check className="w-3.5 h-3.5" />
                                      <span>Confirm As-Is</span>
                                    </button>
                                  </div>
                                </div>
                              </>
                            )}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
              /* ====================== VIEW 3: 2-PANE FAQ STUDIO ====================== */
              <div className="grid grid-cols-1 lg:grid-cols-[260px_minmax(0,1fr)] gap-4 items-start pb-8">
                {/* Mobile FAQ Topic Dropdown (instant above-the-fold preview on phone) */}
                <div className="lg:hidden">
                  <select
                    aria-label="Select FAQ topic"
                    value={selectedFaq?.faq_key || ''}
                    onChange={(e) => {
                      setAddingFaq(false);
                      setSelectedFaqKey(e.target.value);
                    }}
                    className="apple-input w-full !min-h-[42px] h-[42px] px-3 text-[14.5px] font-medium"
                  >
                    {filteredFaqs.map((faq) => (
                      <option key={faq.id} value={faq.faq_key}>
                        {faq.needs_review === 1 ? '● ' : '✓ '}
                        {faq.title}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Desktop Left Topic List */}
                <div className="hidden lg:block rounded-2xl bg-[var(--surface)] border border-[var(--border)] overflow-hidden">
                  <div className="px-3.5 py-2.5 border-b border-[var(--border)] flex items-center justify-between">
                    <span className="text-[12px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                      FAQ Topics ({filteredFaqs.length})
                    </span>
                    <span className="text-[11.5px] text-[var(--text-secondary)]">{LANG_LABELS[faqLang]}</span>
                  </div>
                  <div className="divide-y divide-[var(--border)] max-h-[580px] overflow-y-auto">
                    {filteredFaqs.map((faq) => {
                      const active = !addingFaq && selectedFaq?.faq_key === faq.faq_key;
                      const needsRev = faq.needs_review === 1;
                      return (
                        <button
                          key={faq.id}
                          type="button"
                          onClick={() => {
                            setAddingFaq(false);
                            setSelectedFaqKey(faq.faq_key);
                          }}
                          className={`w-full px-3.5 py-2.5 text-left flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                            active
                              ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-semibold'
                              : 'text-[var(--text)] hover:bg-[var(--surface-hover)]'
                          }`}
                        >
                          <span className="text-[13.5px] leading-snug truncate">{faq.title}</span>
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              needsRev ? 'bg-amber-500' : 'bg-[var(--ok)]/75'
                            }`}
                            title={needsRev ? 'Needs review' : 'Verified'}
                          />
                        </button>
                      );
                    })}
                    {filteredFaqs.length === 0 && (
                      <div className="p-4 text-[13px] text-[var(--text-secondary)] text-center">No matching FAQs</div>
                    )}
                  </div>
                </div>

                {/* Right Preview / Editor Pane */}
                <div className="rounded-2xl bg-[var(--surface)] border border-[var(--border)] overflow-hidden shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
                  {addingFaq || selectedFaq ? (
                    <>
                      {/* FAQ Toolbar */}
                      <div className="px-4.5 py-3 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2 min-w-0">
                          <MessageSquareText className="w-4 h-4 text-[var(--accent)] shrink-0" />
                          <h2 className="text-[15.5px] font-semibold text-[var(--text)] truncate">
                            {addingFaq ? 'New FAQ Template' : selectedFaq?.title}
                          </h2>
                          {!addingFaq && selectedFaq?.needs_review === 1 && (
                            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 shrink-0">
                              Review
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {/* Language Switcher */}
                          <div className="inline-flex p-0.5 rounded-lg bg-[var(--surface-2)] border border-[var(--border)]">
                            {MESSAGE_LANGS.map((l) => (
                              <button
                                key={l}
                                type="button"
                                onClick={() => setFaqLang(l)}
                                className={`px-2.5 py-1 rounded-md text-[12px] font-medium cursor-pointer transition-colors ${
                                  faqLang === l
                                    ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm'
                                    : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
                                }`}
                              >
                                {LANG_LABELS[l]}
                              </button>
                            ))}
                          </div>

                          {/* Preview / Edit toggle */}
                          {!addingFaq && (
                            <div className="inline-flex p-0.5 rounded-lg bg-[var(--surface-2)] border border-[var(--border)]">
                              <button
                                type="button"
                                onClick={() => setFaqMode('preview')}
                                className={`px-2.5 py-1 rounded-md text-[12px] font-medium cursor-pointer ${
                                  faqMode === 'preview'
                                    ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm'
                                    : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
                                }`}
                              >
                                Preview
                              </button>
                              <button
                                type="button"
                                onClick={() => setFaqMode('edit')}
                                className={`px-2.5 py-1 rounded-md text-[12px] font-medium cursor-pointer ${
                                  faqMode === 'edit'
                                    ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm'
                                    : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
                                }`}
                              >
                                Edit
                              </button>
                            </div>
                          )}
                        </div>
                      </div>

                      {faqMode === 'preview' && !addingFaq && selectedFaq ? (
                        /* LIVE GUEST PREVIEW */
                        <div className="p-5 space-y-4">
                          <div className="flex items-center justify-between text-[12px] text-[var(--text-secondary)]">
                            <span>
                              Live preview · <strong className="text-[var(--text)]">{currentProperty?.name_en}</strong> ·{' '}
                              {LANG_LABELS[faqLang]}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                copyText(
                                  renderLiveFaqPreview(selectedFaq.body, currentProperty, faqLang),
                                  `faq_${selectedFaq.id}`,
                                  'rendered FAQ'
                                )
                              }
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-[var(--text)] font-medium cursor-pointer transition-colors"
                            >
                              {copiedKey === `faq_${selectedFaq.id}` ? (
                                <Check className="w-3.5 h-3.5 text-[var(--ok)]" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                              <span>Copy Reply</span>
                            </button>
                          </div>

                          {/* Simulated Guest Message Card */}
                          <div className="rounded-2xl bg-[var(--surface-2)]/65 border border-[var(--border)] p-4.5 text-[14.5px] leading-[1.65] whitespace-pre-wrap text-[var(--text)]">
                            {renderLiveFaqPreview(selectedFaq.body, currentProperty, faqLang)}
                          </div>

                          {selectedFaq.needs_review === 1 && selectedFaq.review_note && (
                            <div className="rounded-xl bg-amber-500/[0.08] border border-amber-500/25 px-3.5 py-2.5 text-[13px] text-amber-700 dark:text-amber-300 flex items-start gap-2">
                              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                              <span>{selectedFaq.review_note}</span>
                            </div>
                          )}

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                            <span className="text-[12px] text-[var(--text-secondary)]">
                              Available in Messages → <strong>FAQ</strong> dropdown
                            </span>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => setFaqMode('edit')}
                                className="apple-btn !min-h-[34px] h-8 px-3 text-[13px]"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                                <span>Edit Template</span>
                              </button>
                              {selectedFaq.needs_review === 1 && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => saveFaq(true)}
                                  className="apple-btn !min-h-[34px] h-8 px-3 text-[13px] !bg-[var(--ok-soft)] !text-[var(--ok)] !border-transparent"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                  <span>Mark Verified</span>
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      ) : (
                        /* TEMPLATE EDITOR */
                        <div className="p-5 space-y-3.5">
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <label className="space-y-1">
                              <span className="text-[12px] font-medium text-[var(--text-secondary)]">Title</span>
                              <input
                                type="text"
                                value={faqDraft.title}
                                onChange={(e) => setFaqDraft((d) => ({ ...d, title: e.target.value }))}
                                placeholder="e.g., Ski Gear & Drying Room"
                                className="apple-input w-full h-9 px-3 text-[13.5px]"
                              />
                            </label>
                            {addingFaq && (
                              <label className="space-y-1">
                                <span className="text-[12px] font-medium text-[var(--text-secondary)]">
                                  Key (auto-generated if blank)
                                </span>
                                <input
                                  type="text"
                                  value={faqDraft.faqKey}
                                  onChange={(e) => setFaqDraft((d) => ({ ...d, faqKey: e.target.value }))}
                                  placeholder="e.g., ski_gear"
                                  className="apple-input w-full h-9 px-3 text-[13.5px]"
                                />
                              </label>
                            )}
                          </div>

                          {/* Compact Variable Chips */}
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[11.5px] text-[var(--text-secondary)] mr-1">Insert:</span>
                            {FAQ_CHIPS.map((chip) => (
                              <button
                                key={chip}
                                type="button"
                                onClick={() => insertChip(chip)}
                                className="px-2 py-0.5 rounded-md text-[11.5px] font-mono bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] border border-[var(--border)] text-[var(--text)]/85 cursor-pointer transition-colors"
                              >
                                {`{{${chip}}}`}
                              </button>
                            ))}
                          </div>

                          <textarea
                            ref={faqTextareaRef}
                            rows={11}
                            value={faqDraft.body}
                            onChange={(e) => setFaqDraft((d) => ({ ...d, body: e.target.value }))}
                            className="apple-input w-full p-3.5 text-[14px] leading-relaxed font-sans resize-y"
                          />

                          <div className="flex flex-wrap items-center gap-3">
                            <label className="inline-flex items-center gap-2 text-[12.5px] text-[var(--text-secondary)] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={faqDraft.needsReview}
                                onChange={(e) => setFaqDraft((d) => ({ ...d, needsReview: e.target.checked }))}
                                className="accent-amber-500"
                              />
                              <span>Flag for review</span>
                            </label>
                            {faqDraft.needsReview && (
                              <input
                                type="text"
                                value={faqDraft.reviewNote}
                                onChange={(e) => setFaqDraft((d) => ({ ...d, reviewNote: e.target.value }))}
                                placeholder="Review note..."
                                className="apple-input h-8 px-2.5 text-[12.5px] flex-1 min-w-[200px]"
                              />
                            )}
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border)]">
                            {!addingFaq && selectedFaq ? (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => deleteFaq(selectedFaq)}
                                className="inline-flex items-center gap-1 text-[12.5px] text-[var(--danger)] hover:underline cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span>Delete</span>
                              </button>
                            ) : (
                              <span />
                            )}

                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setAddingFaq(false);
                                  setFaqMode('preview');
                                }}
                                className="apple-btn !min-h-[34px] h-8 px-3 text-[13px]"
                              >
                                Cancel
                              </button>
                              {faqDraft.needsReview && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => saveFaq(true)}
                                  className="apple-btn !min-h-[34px] h-8 px-3 text-[13px] !bg-[var(--ok-soft)] !text-[var(--ok)] !border-transparent"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                  <span>Save &amp; Verify</span>
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => saveFaq(false)}
                                className="apple-btn apple-btn-primary !min-h-[34px] h-8 px-3.5 text-[13px]"
                              >
                                <Save className="w-3.5 h-3.5" />
                                <span>Save Template</span>
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="p-12 text-center text-[14px] text-[var(--text-secondary)]">
                      Select an FAQ topic on the left to preview or edit.
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
