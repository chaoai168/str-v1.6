'use client';

import {
  AlertTriangle,
  BedDouble,
  BookOpen,
  Car,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  GitBranch,
  Globe,
  KeyRound,
  MapPin,
  MessageSquareText,
  Plus,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  ShoppingBag,
  SlidersHorizontal,
  Sparkles,
  TrainFront,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PropertySpecs } from '@/lib/property-specs';
import type { PropertyEconomicsRecord } from '@/lib/services/pricing';
import { formatTemplateDisplayName, unitShortSuffix } from '@/lib/template-naming';
import { PropertySpecsCard } from './PropertySpecsCard';
import {
  KB_CATEGORIES,
  MESSAGE_LANGS,
  TEMPLATE_KEYS,
  type FaqTemplateRecord,
  type KbCategory,
  type KbEntryRecord,
  type MessageLang,
  type TemplateKey,
  type TemplateRecord,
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
  id_email: string;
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
  specs: PropertySpecs;
  quick: PropertyQuickVars;
}

interface CompetitorItem {
  property_id: number;
  slot: number;
  name: string;
  airbnb_url: string | null;
  booking_url: string | null;
  rationale: string | null;
}

type ViewTab = 'overview' | 'review' | 'templates' | 'costs';

const FAQ_STARTER_BY_LANG: Record<MessageLang, string> = {
  en: 'Dear {{guest_display_name}},\n\n\n\nWarm regards,\nThe {{property_name}} Team',
  ja: '{{guest_display_name}}様\n\n\n\nよろしくお願いいたします。\n{{property_name}} スタッフ一同',
  'zh-TW': '親愛的 {{guest_display_name}} 您好，\n\n\n\n祝您旅途愉快，\n{{property_name}} 團隊敬上',
  'zh-CN': '亲爱的 {{guest_display_name}} 您好，\n\n\n\n祝您旅途愉快，\n{{property_name}} 团队敬上',
};

function defaultFaqStarterBody(lang: MessageLang): string {
  return FAQ_STARTER_BY_LANG[lang] || FAQ_STARTER_BY_LANG.en;
}

function isUntouchedFaqStarter(body: string): boolean {
  const trimmed = body.trim();
  if (!trimmed) return true;
  return Object.values(FAQ_STARTER_BY_LANG).some((s) => s.trim() === trimmed);
}

const TEMPLATE_CHIPS = [
  'guest_display_name',
  'property_name',
  'room_name',
  'checkin_date',
  'checkout_date',
  'checkin_time',
  'checkout_time',
  'door_code',
  'wifi_id',
  'wifi_password',
  'id_email',
  'checkin_url',
  'access_instruction',
  'checkout_instruction',
  'parking_instruction',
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

const STAGE_LABELS: Record<TemplateKey, string> = {
  R_Cfm: 'Booking Confirmation',
  ID_Chk: 'Pre-Arrival ID Check',
  ID_Remind: 'ID Check Reminder',
  ID_Ok: 'ID Confirmed',
  Chk_In: 'Check-in Instructions',
  Arr_Chk: 'Arrival Check-in',
  Mid_Stay: 'Mid-Stay Check-in',
  Chk_Out: 'Check-out Reminder',
  Review_ABB: 'Airbnb Review Request',
  Review_BKG: 'Booking.com Review Request',
};

const REGION_ORDER = ['Furano', 'Otaru', 'Sapporo'];

const CATEGORY_ORDER: Record<KbCategory, number> = {
  checkin: 1,
  checkout: 2,
  luggage: 3,
  wifi: 4,
  parking: 5,
  house_rules: 6,
  transit: 7,
  local: 8,
  amenities: 9,
  policy: 10,
  conflict: 99,
};

function getCategoryMeta(cat: KbCategory, title?: string) {
  const lower = (title || '').toLowerCase();
  if (cat === 'amenities' && (lower.includes('kitchen') || lower.includes('appliance'))) {
    return { icon: Sparkles, label: 'Kitchen & Appliances', tintClass: 'bg-indigo-500/12 text-indigo-500 dark:text-indigo-400' };
  }
  switch (cat) {
    case 'amenities':
      return { icon: BedDouble, label: 'Spaces & Notes', tintClass: 'bg-blue-500/12 text-blue-600 dark:text-blue-400' };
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
    case 'local':
      return { icon: ShoppingBag, label: 'Essentials', tintClass: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400' };
    case 'conflict':
      return { icon: AlertTriangle, label: 'Open Decision', tintClass: 'bg-amber-500/18 text-amber-600 dark:text-amber-400' };
    default:
      return { icon: BookOpen, label: 'Policy & Guide', tintClass: 'bg-violet-500/12 text-violet-600 dark:text-violet-400' };
  }
}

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
          colonIdx > 1 && colonIdx <= 56 && !prefix.includes('http') && !/\d$/.test(prefix);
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

function checkTemplateSyntax(body: string): string | null {
  if (!body.trim()) return 'Template body cannot be empty.';
  const opens = (body.match(/\{\{#if\s+[a-zA-Z0-9_]+\s*\}\}/g) || []).length;
  const closes = (body.match(/\{\{\/if\}\}/g) || []).length;
  if (opens !== closes) return 'Unbalanced {{#if ...}} / {{/if}} block.';
  const stripped = body
    .replace(/\{\{#if\s+[a-zA-Z0-9_]+\s*\}\}/g, '')
    .replace(/\{\{\/if\}\}/g, '')
    .replace(/\{\{\s*[a-zA-Z0-9_]+\s*\}\}/g, '');
  if (stripped.includes('{{') || stripped.includes('}}')) {
    return 'Malformed placeholder — use {{variable_name}}.';
  }
  return null;
}

function renderLiveTemplate(
  body: string,
  prop: KbProperty | null,
  lang: MessageLang,
  roomNameOverride?: string
): { rendered: string; unresolved: string[] } {
  const sampleGuest = lang === 'ja' ? '田中様' : lang === 'zh-TW' ? '陳先生' : lang === 'zh-CN' ? '陈先生' : 'Alex';
  const q = prop?.quick;
  const propName =
    lang === 'ja'
      ? q?.property_display_name_ja || prop?.name_ja || prop?.name_en || 'Tokinoma'
      : q?.property_name || prop?.name_en || 'Tokinoma';
  const pick = (prefix: 'parking' | 'access_key' | 'co_key') => {
    const keys = [`${prefix}_${lang}`, `${prefix}_en`] as Array<keyof PropertyQuickVars>;
    for (const k of keys) {
      if (q?.[k]) return String(q[k]);
    }
    return '';
  };

  const vars: Record<string, string> = {
    guest_display_name: sampleGuest,
    guest_first: 'Alex',
    guest_last: 'Tanaka',
    property_name: propName,
    room_name: roomNameOverride || '',
    checkin_date:
      lang === 'ja'
        ? '2026年12月18日（金）'
        : lang === 'zh-TW'
          ? '2026年12月18日（週五）'
          : lang === 'zh-CN'
            ? '2026年12月18日（周五）'
            : '18 Dec 2026 (Fri)',
    checkout_date:
      lang === 'ja'
        ? '2026年12月21日（月）'
        : lang === 'zh-TW'
          ? '2026年12月21日（週一）'
          : lang === 'zh-CN'
            ? '2026年12月21日（周一）'
            : '21 Dec 2026 (Mon)',
    nights: '3',
    guests: '4',
    checkin_time: prop?.checkin_time || '15:00',
    checkout_time: prop?.checkout_time || '10:00',
    parking_instruction: pick('parking'),
    access_instruction: pick('access_key'),
    checkout_instruction: pick('co_key'),
    wifi_id: q?.wifi_id || '',
    wifi_password: q?.wifi_password || '',
    door_code: q?.door_code || '',
    id_email: q?.id_email || 'id@hokkaidoseasons.com',
    contact_email: q?.contact_email || '',
    address_en: q?.address_en || '',
    address_jp: q?.address_jp || '',
    google_maps_url: q?.google_maps_url || '',
    map_code: q?.map_code || '',
    manual_url: q?.manual_url || '',
    map_url: q?.map_url || '',
    checkin_url: `https://checkin.hokkaidoseasons.com/c/SAMPLE-LINK?lang=${encodeURIComponent(lang)}`,
  };

  const withCond = body.replace(
    /\{\{#if\s+([a-zA-Z0-9_]+)\s*\}\}([\s\S]*?)\{\{\/if\}\}/g,
    (_m, key: string, inner: string) => (vars[key]?.trim() ? inner : '')
  );

  const unresolved: string[] = [];
  const rendered = withCond.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key: string) => {
    if (!vars[key]?.trim()) {
      if (!unresolved.includes(key)) unresolved.push(key);
      return match;
    }
    return vars[key];
  });

  return { rendered, unresolved };
}

export function PropertiesView({
  user,
  lang,
  sseTick,
}: {
  user: UserSessionInfo;
  lang: UiLang;
  sseTick: number;
}) {
  const isOwner = user.role === 'owner';
  const [properties, setProperties] = useState<KbProperty[]>([]);
  const [fullVarsByProp, setFullVarsByProp] = useState<Record<number, Record<string, string>>>({});
  const [economicsMap, setEconomicsMap] = useState<Record<number, PropertyEconomicsRecord>>({});
  const [competitorsByProp, setCompetitorsByProp] = useState<Record<number, CompetitorItem[]>>({});
  const [globalReviewCount, setGlobalReviewCount] = useState(0);
  const [selectedProp, setSelectedProp] = useState<'global' | number>('global');
  const [mobilePropOpen, setMobilePropOpen] = useState(false);
  const [activeView, setActiveView] = useState<ViewTab>('templates');
  const [reviewScope, setReviewScope] = useState<'property' | 'all'>('property');
  const [search, setSearch] = useState('');

  const [entries, setEntries] = useState<KbEntryRecord[]>([]);
  const [allReviewEntries, setAllReviewEntries] = useState<KbEntryRecord[]>([]);
  const [faqs, setFaqs] = useState<FaqTemplateRecord[]>([]);
  const [stageTemplates, setStageTemplates] = useState<TemplateRecord[]>([]);
  const [templateLang, setTemplateLang] = useState<MessageLang>('en');
  const [selectedItem, setSelectedItem] = useState<{ kind: 'stage'; key: TemplateKey } | { kind: 'faq'; key: string }>({
    kind: 'stage',
    key: 'Chk_In',
  });
  const [templateMode, setTemplateMode] = useState<'preview' | 'edit'>('preview');

  const [revealDoorCode, setRevealDoorCode] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  // Inline M_Var Details Drawer (replaces separate Settings -> M_Var!)
  const [editingDetails, setEditingDetails] = useState(false);
  const [detailsTab, setDetailsTab] = useState<'access' | 'wifi' | 'parking'>('access');
  const [detailsDraft, setDetailsDraft] = useState<{
    checkin_time: string;
    checkout_time: string;
    vars: Record<string, string>;
  }>({ checkin_time: '15:00', checkout_time: '10:00', vars: {} });

  // Inline KB edit/create state
  const [editingKbId, setEditingKbId] = useState<number | null>(null);
  const [addingKb, setAddingKb] = useState(false);
  const [kbDraft, setKbDraft] = useState<{
    category: KbCategory;
    question: string;
    answerEn: string;
    needsReview: boolean;
    reviewNote: string;
  }>({ category: 'policy', question: '', answerEn: '', needsReview: false, reviewNote: '' });

  // Unified Template / FAQ editor draft
  const [addingFaq, setAddingFaq] = useState(false);
  const [tplDraft, setTplDraft] = useState<{
    id?: number;
    key: string;
    title: string;
    body: string;
    needsReview: boolean;
    reviewNote: string;
  }>({ key: '', title: '', body: '', needsReview: false, reviewNote: '' });
  const tplTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Costs & Guardrails draft (syncs to Messages, Pricing, Reports!)
  const [econDraft, setEconDraft] = useState<{
    capacity: string;
    base_guests: string;
    base_rate_b24: string;
    extra_guest_fee: string;
    clean_cost: string;
    mgmt_fee_pct: string;
    utilities_per_night: string;
    floor_40: string;
    floor_50: string;
    soft_ceiling: string;
    fixed_monthly_cost: string;
  } | null>(null);

  const showToast = useCallback((text: string, type: 'ok' | 'err' = 'ok') => setToast({ type, text }), []);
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

  const loadKb = useCallback(
    async (propChoice?: 'global' | number) => {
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
    },
    [selectedProp]
  );

  const loadFullPropertiesAndEconomics = useCallback(async () => {
    const [pRes, eRes, tRes] = await Promise.all([
      fetch('/api/properties'),
      fetch('/api/pricing?mode=economics'),
      fetch('/api/templates'),
    ]);
    if (pRes.ok) {
      const pd = (await pRes.json()) as { properties: Array<{ id: number; variables: Record<string, string> }> };
      const map: Record<number, Record<string, string>> = {};
      for (const p of pd.properties || []) map[p.id] = p.variables || {};
      setFullVarsByProp(map);
    }
    if (eRes.ok) {
      const ed = (await eRes.json()) as { economics: PropertyEconomicsRecord[]; competitors: CompetitorItem[] };
      const emap: Record<number, PropertyEconomicsRecord> = {};
      for (const e of ed.economics || []) emap[e.property_id] = e;
      setEconomicsMap(emap);
      const cmap: Record<number, CompetitorItem[]> = {};
      for (const c of ed.competitors || []) {
        cmap[c.property_id] = cmap[c.property_id] || [];
        cmap[c.property_id].push(c);
      }
      setCompetitorsByProp(cmap);
    }
    if (tRes.ok) {
      const td = (await tRes.json()) as { templates: TemplateRecord[] };
      setStageTemplates(td.templates || []);
    }
  }, []);

  const loadAllReviewEntries = useCallback(async () => {
    const res = await fetch('/api/kb?needsReview=1');
    if (!res.ok) return;
    const data = (await res.json()) as { entries: KbEntryRecord[] };
    setAllReviewEntries(data.entries || []);
  }, []);

  const loadFaqs = useCallback(
    async (propChoice?: 'global' | number, language?: MessageLang) => {
      const choice = propChoice ?? selectedProp;
      const targetLang = language ?? templateLang;
      if (choice === 0) return;
      const propParam = choice === 'global' ? 'global' : String(choice);
      const res = await fetch(`/api/faqs?propertyId=${propParam}&language=${encodeURIComponent(targetLang)}`);
      if (!res.ok) return;
      const data = (await res.json()) as { faqs: FaqTemplateRecord[] };
      setFaqs(data.faqs || []);
    },
    [selectedProp, templateLang]
  );

  useEffect(() => {
    void loadKb('global');
    void loadFullPropertiesAndEconomics();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (sseTick > 0) {
      void loadKb(selectedProp);
      void loadFullPropertiesAndEconomics();
    }
  }, [sseTick]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (selectedProp === 0) return;
    setEditingKbId(null);
    setAddingKb(false);
    setAddingFaq(false);
    setEditingDetails(false);
    setRevealDoorCode(false);
    void loadKb(selectedProp);
    void loadFaqs(selectedProp, templateLang);
  }, [selectedProp]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (selectedProp === 0) return;
    void loadFaqs(selectedProp, templateLang);
  }, [templateLang]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (activeView === 'review' && reviewScope === 'all') void loadAllReviewEntries();
  }, [activeView, reviewScope, loadAllReviewEntries]);

  const currentProperty = useMemo(
    () => (typeof selectedProp === 'number' ? properties.find((p) => p.id === selectedProp) || null : null),
    [properties, selectedProp]
  );

  const currentEcon = useMemo(
    () => (typeof selectedProp === 'number' ? economicsMap[selectedProp] || null : null),
    [economicsMap, selectedProp]
  );

  const econDirtyRef = useRef(false);
  const econPropIdRef = useRef<number | null>(null);

  useEffect(() => {
    if (!currentEcon) {
      econDirtyRef.current = false;
      econPropIdRef.current = null;
      setEconDraft(null);
      return;
    }
    const switchedProp = econPropIdRef.current !== currentEcon.property_id;
    if (!switchedProp && econDirtyRef.current) {
      return;
    }
    econPropIdRef.current = currentEcon.property_id;
    econDirtyRef.current = false;
    setEconDraft({
      capacity: String(currentEcon.capacity),
      base_guests: String(currentEcon.base_guests),
      base_rate_b24: String(currentEcon.base_rate_b24),
      extra_guest_fee: String(currentEcon.extra_guest_fee),
      clean_cost: String(currentEcon.clean_cost),
      mgmt_fee_pct: String(currentEcon.mgmt_fee_pct),
      utilities_per_night: String(currentEcon.utilities_per_night),
      floor_40: String(currentEcon.floor_40),
      floor_50: String(currentEcon.floor_50),
      soft_ceiling: String(currentEcon.soft_ceiling),
      fixed_monthly_cost: String(currentEcon.fixed_monthly_cost),
    });
  }, [currentEcon]);

  // Resolve effective Stage Template (unit override or global default)
  const effectiveStage = useMemo(() => {
    if (selectedItem.kind !== 'stage') return null;
    const propOverride =
      typeof selectedProp === 'number'
        ? stageTemplates.find(
            (t) =>
              t.scope === 'property' &&
              t.property_id === selectedProp &&
              t.template_key === selectedItem.key &&
              t.language === templateLang
          )
        : undefined;
    const globalDef = stageTemplates.find(
      (t) => t.scope === 'global' && t.template_key === selectedItem.key && t.language === templateLang
    );
    return {
      record: propOverride || globalDef || null,
      isOverride: Boolean(propOverride),
      hasGlobal: Boolean(globalDef),
    };
  }, [selectedItem, selectedProp, stageTemplates, templateLang]);

  const selectedFaq = useMemo(
    () =>
      selectedItem.kind === 'faq'
        ? faqs.find((f) => f.faq_key === selectedItem.key && f.language === templateLang) || null
        : null,
    [selectedItem, faqs, templateLang]
  );

  // Sync draft when switching item/language/property, or when not actively editing (never wipe in-progress edits on SSE refresh)
  const tplSyncKeyRef = useRef('');
  useEffect(() => {
    if (addingFaq) return;
    const nextSyncKey = `${selectedProp}:${selectedItem.kind}:${selectedItem.key}:${templateLang}`;
    const selectionChanged = tplSyncKeyRef.current !== nextSyncKey;
    if (!selectionChanged && templateMode === 'edit') return;
    tplSyncKeyRef.current = nextSyncKey;

    if (selectedItem.kind === 'stage') {
      setTplDraft({
        id: effectiveStage?.record?.id,
        key: selectedItem.key,
        title: `${selectedItem.key} — ${STAGE_LABELS[selectedItem.key] || selectedItem.key}`,
        body: effectiveStage?.record?.body || '',
        needsReview: false,
        reviewNote: '',
      });
    } else if (selectedFaq) {
      setTplDraft({
        id: selectedFaq.id,
        key: selectedFaq.faq_key,
        title: selectedFaq.title,
        body: selectedFaq.body,
        needsReview: selectedFaq.needs_review === 1,
        reviewNote: selectedFaq.review_note || '',
      });
    } else if (selectionChanged) {
      setTplDraft((prev) => ({
        id: undefined,
        key: selectedItem.key,
        title: prev.key === selectedItem.key && prev.title ? prev.title : selectedItem.key.replace(/_/g, ' '),
        body: defaultFaqStarterBody(templateLang),
        needsReview: false,
        reviewNote: '',
      }));
    }
  }, [selectedProp, selectedItem, templateLang, effectiveStage, selectedFaq, addingFaq, templateMode]);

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
        return ca !== cb ? ca - cb : a.id - b.id;
      });
  }, [entries, search]);

  const coreEntries = useMemo(() => filteredEntries.filter((e) => e.category !== 'conflict'), [filteredEntries]);
  const conflictEntries = useMemo(() => filteredEntries.filter((e) => e.category === 'conflict'), [filteredEntries]);
  const propertyReviewEntries = useMemo(() => filteredEntries.filter((e) => e.needs_review === 1), [filteredEntries]);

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

  // Actions
  function openDetailsEditor() {
    if (!currentProperty) return;
    const baseVars = { ...(fullVarsByProp[currentProperty.id] || {}) };
    if (!baseVars.id_email) baseVars.id_email = 'id@hokkaidoseasons.com';
    setDetailsDraft({
      checkin_time: currentProperty.checkin_time || '15:00',
      checkout_time: currentProperty.checkout_time || '10:00',
      vars: baseVars,
    });
    setEditingDetails(true);
  }

  async function saveUnitDetails() {
    if (!currentProperty) return;
    setBusy(true);
    try {
      const res = await fetch('/api/properties', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          propertyId: currentProperty.id,
          checkin_time: detailsDraft.checkin_time,
          checkout_time: detailsDraft.checkout_time,
          variables: detailsDraft.vars,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not save details');
      setEditingDetails(false);
      showToast('Unit details updated everywhere (Messages, Templates, FAQs)');
      await Promise.all([loadKb(selectedProp), loadFullPropertiesAndEconomics()]);
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Save failed', 'err');
    } finally {
      setBusy(false);
    }
  }

  async function saveEconomics(recalcFloors = false) {
    if (!currentProperty || !econDraft) return;
    setBusy(true);
    try {
      const res = await fetch('/api/pricing', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          propertyId: currentProperty.id,
          capacity: Number(econDraft.capacity),
          base_guests: Number(econDraft.base_guests),
          base_rate_b24: Number(econDraft.base_rate_b24),
          extra_guest_fee: Number(econDraft.extra_guest_fee),
          clean_cost: Number(econDraft.clean_cost),
          mgmt_fee_pct: Number(econDraft.mgmt_fee_pct),
          utilities_per_night: Number(econDraft.utilities_per_night),
          floor_40: Number(econDraft.floor_40),
          floor_50: Number(econDraft.floor_50),
          soft_ceiling: Number(econDraft.soft_ceiling),
          fixed_monthly_cost: Number(econDraft.fixed_monthly_cost),
          recalc_floors: recalcFloors,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Save failed');
      econDirtyRef.current = false;
      showToast(recalcFloors ? 'Recalculated floors & synced across Pricing, Messages, Reports' : 'Saved costs & synced across Pricing, Messages, Reports');
      await loadFullPropertiesAndEconomics();
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Save failed', 'err');
    } finally {
      setBusy(false);
    }
  }

  async function refreshAfterKbMutation() {
    await loadKb(selectedProp);
    if (activeView === 'review' && reviewScope === 'all') await loadAllReviewEntries();
  }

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
      if (!res.ok) throw new Error('Save failed');
      setAddingKb(false);
      showToast('Added card to Property Knowledge');
      await refreshAfterKbMutation();
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Save failed', 'err');
    } finally {
      setBusy(false);
    }
  }

  async function saveEditKb(id: number, forceVerified?: boolean) {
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
      if (!res.ok) throw new Error('Update failed');
      setEditingKbId(null);
      showToast(forceVerified ? 'Saved & marked verified' : 'Saved changes');
      await refreshAfterKbMutation();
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
        body: JSON.stringify({ id: entry.id, needsReview: false, reviewNote: null, evidenceStatus: 'Verified' }),
      });
      if (!res.ok) throw new Error('Could not verify');
      showToast(`Verified "${entry.question}"`);
      await refreshAfterKbMutation();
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
      await refreshAfterKbMutation();
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Error', 'err');
    } finally {
      setBusy(false);
    }
  }

  async function saveUnifiedTemplate(forceVerified?: boolean, forceBranchForUnit = false) {
    const syntaxErr = checkTemplateSyntax(tplDraft.body);
    if (syntaxErr) {
      showToast(syntaxErr, 'err');
      return;
    }
    setBusy(true);
    try {
      if (!addingFaq && selectedItem.kind === 'stage') {
        // Global by default; only save to property scope when already branched or explicitly branching
        const saveAsBranch =
          typeof selectedProp === 'number' && (forceBranchForUnit || Boolean(effectiveStage?.isOverride));
        const res = await fetch('/api/templates', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            scope: saveAsBranch ? 'property' : 'global',
            propertyId: saveAsBranch ? selectedProp : null,
            templateKey: selectedItem.key,
            language: templateLang,
            body: tplDraft.body,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Template save failed');
        setTemplateMode('preview');
        const branchName = formatTemplateDisplayName(selectedItem.key, currentProperty?.code, true);
        showToast(
          saveAsBranch
            ? forceBranchForUnit
              ? `Branched as ${branchName}`
              : `Saved ${branchName}`
            : `Saved Global ${selectedItem.key}`
        );
        await loadFullPropertiesAndEconomics();
      } else {
        const key = addingFaq
          ? tplDraft.key.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_') ||
            tplDraft.title.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')
          : tplDraft.key;
        const needsReview = forceVerified === true ? false : tplDraft.needsReview;
        const res = await fetch('/api/faqs', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: addingFaq ? undefined : tplDraft.id,
            propertyId: typeof selectedProp === 'number' ? selectedProp : null,
            faqKey: key,
            title: tplDraft.title.trim(),
            language: templateLang,
            body: tplDraft.body,
            needsReview,
            reviewNote: needsReview ? tplDraft.reviewNote.trim() || null : null,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'FAQ save failed');
        setAddingFaq(false);
        setSelectedItem({ kind: 'faq', key });
        setTemplateMode('preview');
        showToast(forceVerified ? 'FAQ saved & verified' : 'FAQ saved');
        await loadFaqs(selectedProp, templateLang);
      }
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Save failed', 'err');
    } finally {
      setBusy(false);
    }
  }

  async function branchStageForUnit() {
    if (selectedItem.kind !== 'stage' || typeof selectedProp !== 'number' || !currentProperty) return;
    const baseBody = tplDraft.body || effectiveStage?.record?.body || '';
    if (!baseBody.trim()) {
      showToast('Template body is empty — edit Global first', 'err');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/templates', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: 'property',
          propertyId: selectedProp,
          templateKey: selectedItem.key,
          language: templateLang,
          body: baseBody,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not branch template');
      const branchName = formatTemplateDisplayName(selectedItem.key, currentProperty.code, true);
      showToast(`Branched as ${branchName}`);
      await loadFullPropertiesAndEconomics();
      setTemplateMode('edit');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Branch failed', 'err');
    } finally {
      setBusy(false);
    }
  }

  async function deleteSelectedFaq() {
    if (selectedItem.kind !== 'faq' || !selectedFaq) return;
    if (!window.confirm(`Delete FAQ "${selectedFaq.title}"?`)) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/faqs?id=${selectedFaq.id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Could not delete FAQ');
      setAddingFaq(false);
      setTemplateMode('preview');
      setSelectedItem({ kind: 'stage', key: 'R_Cfm' });
      showToast(`Deleted FAQ "${selectedFaq.title}"`);
      await loadFaqs(selectedProp, templateLang);
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Delete failed', 'err');
    } finally {
      setBusy(false);
    }
  }

  async function revertStageOverride() {
    if (selectedItem.kind !== 'stage' || typeof selectedProp !== 'number') return;
    setBusy(true);
    try {
      const res = await fetch(
        `/api/templates?propertyId=${selectedProp}&templateKey=${selectedItem.key}&language=all`,
        { method: 'DELETE' }
      );
      if (!res.ok) throw new Error('Could not remove branch');
      const branchName = formatTemplateDisplayName(selectedItem.key, currentProperty?.code, true);
      setTemplateMode('preview');
      showToast(`Removed ${branchName} (all languages) — back to Global ${selectedItem.key}`);
      await loadFullPropertiesAndEconomics();
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Error', 'err');
    } finally {
      setBusy(false);
    }
  }

  function insertChip(chip: string) {
    const token = `{{${chip}}}`;
    const el = tplTextareaRef.current;
    if (!el) {
      setTplDraft((d) => ({ ...d, body: `${d.body}${token}` }));
      return;
    }
    const start = el.selectionStart ?? tplDraft.body.length;
    const end = el.selectionEnd ?? tplDraft.body.length;
    setTplDraft((d) => ({ ...d, body: d.body.slice(0, start) + token + d.body.slice(end) }));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  }

  const verifiedPropCount = properties.filter((p) => p.needsReviewCount === 0).length;
  const livePreview = useMemo(() => {
    const targetProp = currentProperty || properties[0] || null;
    const rn = targetProp ? fullVarsByProp[targetProp.id]?.room_name || '' : '';
    return renderLiveTemplate(tplDraft.body, targetProp, templateLang, rn);
  }, [tplDraft.body, currentProperty, properties, templateLang, fullVarsByProp]);
  const syntaxError = useMemo(() => (templateMode === 'edit' ? checkTemplateSyntax(tplDraft.body) : null), [tplDraft.body, templateMode]);

  return (
    <div className="flex-1 min-h-0 flex overflow-hidden bg-[var(--bg)] relative" data-ui-lang={lang}>
      {toast && (
        <div
          className={`fixed top-4 right-5 z-50 flex items-center gap-2 px-3.5 py-2 rounded-full text-[13px] font-medium shadow-lg border backdrop-blur-md ${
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

      {/* LEFT PROPERTY RAIL (Desktop / iPad / Split-screen) */}
      <aside className="hidden min-[600px]:flex w-[168px] md:w-[192px] lg:w-[216px] shrink-0 flex-col border-r border-[var(--border)] bg-[var(--surface)] min-h-0">
        <div className="px-3 lg:px-4 pt-4 pb-2.5 flex items-center justify-between gap-1">
          <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-secondary)]">
            Properties
          </span>
          <span className="text-[11px] text-[var(--text-secondary)] tabular-nums shrink-0">{properties.length} units</span>
        </div>

        <div className="flex-1 overflow-y-auto px-1.5 lg:px-2.5 pb-3 space-y-4">
          <button
            type="button"
            onClick={() => {
              setSelectedProp('global');
              if (activeView === 'costs') setActiveView('overview');
            }}
            className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-left text-[13.5px] transition-colors cursor-pointer ${
              selectedProp === 'global'
                ? 'bg-[var(--accent)] text-white font-medium shadow-sm'
                : 'text-[var(--text)] hover:bg-[var(--surface-hover)]'
            }`}
          >
            <span className="flex items-center gap-2 min-w-0">
              <Globe className={`w-4 h-4 shrink-0 ${selectedProp === 'global' ? 'text-white/90' : 'text-[var(--text-secondary)]'}`} />
              <span className="truncate">Global Defaults</span>
            </span>
            {globalReviewCount > 0 ? (
              <span
                className={`text-[11px] font-semibold px-1.5 py-0.5 rounded-full tabular-nums ${
                  selectedProp === 'global' ? 'bg-white/20 text-white' : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                }`}
              >
                {globalReviewCount}
              </span>
            ) : (
              <Check className={`w-3.5 h-3.5 shrink-0 ${selectedProp === 'global' ? 'text-white/80' : 'text-[var(--ok)]'}`} />
            )}
          </button>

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
                        active ? 'bg-[var(--accent)] text-white font-medium shadow-sm' : 'text-[var(--text)]/90 hover:bg-[var(--surface-hover)]'
                      }`}
                    >
                      <span className="truncate">{p.name_en}</span>
                      {p.needsReviewCount > 0 ? (
                        <span
                          className={`text-[11px] font-semibold min-w-[20px] text-center px-1.5 rounded-full tabular-nums ${
                            active ? 'bg-white/22 text-white' : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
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

        <div className="p-3 border-t border-[var(--border)] bg-[var(--surface-2)]/50">
          <div className="flex items-center justify-between text-[12px] mb-1.5">
            <span className="text-[var(--text-secondary)] font-medium">Open Decisions</span>
            <span className="font-semibold tabular-nums text-[var(--text)]">{totalPortfolioReviews}</span>
          </div>
          <div className="w-full h-1.5 rounded-full bg-[var(--border)] overflow-hidden mb-2">
            <div
              className="h-full rounded-full bg-[var(--ok)] transition-all duration-300"
              style={{ width: `${properties.length ? Math.round((verifiedPropCount / properties.length) * 100) : 0}%` }}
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

      {/* MOBILE NATIVE iOS PORTFOLIO LIST (Tap any unit -> slides into Detail with < Properties back bar!) */}
      {!mobilePropOpen && (
        <div className="min-[600px]:hidden flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-5">
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-[26px] font-bold tracking-tight text-[var(--text)]">Properties</h1>
              <p className="text-[12.5px] text-[var(--text-secondary)]">
                {properties.length} units · Single source for KB, Variables, Templates &amp; Costs
              </p>
            </div>
            {totalPortfolioReviews > 0 && (
              <button
                type="button"
                onClick={() => {
                  setActiveView('review');
                  setReviewScope('all');
                  setMobilePropOpen(true);
                }}
                className="px-2.5 py-1 rounded-full text-[12px] font-semibold bg-amber-500/15 text-amber-600 dark:text-amber-400 tabular-nums"
              >
                {totalPortfolioReviews} Review ›
              </button>
            )}
          </div>

          {/* Global Defaults Card */}
          <div className="rounded-2xl bg-[var(--surface)] border border-[var(--border)] overflow-hidden">
            <button
              type="button"
              onClick={() => {
                setSelectedProp('global');
                if (activeView === 'costs') setActiveView('overview');
                setMobilePropOpen(true);
              }}
              className="w-full px-4 py-3.5 flex items-center justify-between gap-3 active:bg-[var(--surface-hover)] text-left"
            >
              <div className="flex items-center gap-3">
                <span className="w-8 h-8 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
                  <Globe className="w-4 h-4" />
                </span>
                <div>
                  <div className="text-[15px] font-semibold text-[var(--text)]">Global Defaults</div>
                  <div className="text-[12px] text-[var(--text-secondary)]">Handbook &amp; 10 stage templates</div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {globalReviewCount > 0 && (
                  <span className="text-[11.5px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-500 tabular-nums">
                    {globalReviewCount}
                  </span>
                )}
                <ChevronRight className="w-4 h-4 text-[var(--text-secondary)]" />
              </div>
            </button>
          </div>

          {/* Properties Grouped by Region */}
          {groupedProperties.map(([region, list]) => (
            <div key={region} className="space-y-1.5">
              <div className="px-1 text-[11.5px] font-semibold uppercase tracking-[0.08em] text-[var(--text-secondary)]">
                {region} ({list.length})
              </div>
              <div className="rounded-2xl bg-[var(--surface)] border border-[var(--border)] overflow-hidden divide-y divide-[var(--border)]">
                {list.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setSelectedProp(p.id);
                      setMobilePropOpen(true);
                    }}
                    className="w-full px-4 py-3 flex items-center justify-between gap-3 active:bg-[var(--surface-hover)] text-left"
                  >
                    <div className="min-w-0">
                      <div className="text-[15px] font-semibold text-[var(--text)] truncate">{p.name_en}</div>
                      <div className="text-[12px] text-[var(--text-secondary)] tabular-nums truncate">
                        {p.checkin_time}–{p.checkout_time} · {p.quick.wifi_id || 'Wi-Fi'}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {p.needsReviewCount > 0 ? (
                        <span className="text-[11.5px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-500 tabular-nums">
                          {p.needsReviewCount}
                        </span>
                      ) : (
                        <Check className="w-4 h-4 text-[var(--ok)]" />
                      )}
                      <ChevronRight className="w-4 h-4 text-[var(--text-secondary)]" />
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* MAIN CONTENT CANVAS (Always visible >=600px; visible on mobile when drilled into a property!) */}
      <section className={`${mobilePropOpen ? 'flex' : 'hidden min-[600px]:flex'} flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden`}>
        <header className="shrink-0 border-b border-[var(--border)] bg-[var(--surface)] px-3 md:px-5 lg:px-6 py-2.5 lg:py-3">
          {/* Mobile iOS Back Bar + 4-Segment Control */}
          <div className="min-[600px]:hidden space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setMobilePropOpen(false)}
                className="inline-flex items-center gap-0.5 text-[14.5px] font-medium text-[var(--accent)] shrink-0"
              >
                <ChevronLeft className="w-5 h-5 -ml-1" />
                <span>Properties</span>
              </button>
              <span className="text-[15.5px] font-semibold text-[var(--text)] truncate">
                {selectedProp === 'global' ? 'Global Defaults' : currentProperty?.name_en}
              </span>
              <button
                type="button"
                onClick={() => {
                  if (activeView === 'templates') {
                    setAddingFaq(true);
                    setTemplateMode('edit');
                    setTplDraft({
                      key: '',
                      title: '',
                      body: defaultFaqStarterBody(templateLang),
                      needsReview: false,
                      reviewNote: '',
                    });
                  } else {
                    if (activeView !== 'overview') setActiveView('overview');
                    setAddingKb(true);
                  }
                }}
                className="apple-btn apple-btn-primary !min-h-[32px] h-8 w-8 !px-0 shrink-0"
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-4 p-0.5 rounded-xl bg-[var(--surface-2)] border border-[var(--border)]" role="tablist">
              {(
                [
                  ['overview', 'Overview'],
                  ['review', `Review${currentReviewCount ? ` (${currentReviewCount})` : ''}`],
                  ['templates', 'Templates'],
                  ['costs', 'Costs'],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  disabled={k === 'costs' && selectedProp === 'global'}
                  aria-selected={activeView === k}
                  onClick={() => setActiveView(k)}
                  className={`py-1.5 rounded-[10px] text-[12px] font-medium transition-all cursor-pointer truncate px-1 ${
                    activeView === k ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm' : 'text-[var(--text-secondary)]'
                  } disabled:opacity-40`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Desktop / Split-screen Header */}
          <div className="hidden min-[600px]:flex flex-wrap lg:flex-nowrap max-w-[1180px] mx-auto items-center justify-between gap-2 lg:gap-3">
            <div className="flex items-center gap-2 min-w-0 shrink-0 order-1">
              <h1
                className="text-[18px] lg:text-[20px] font-semibold tracking-tight text-[var(--text)] whitespace-nowrap"
                title={selectedProp === 'global' ? 'Global Defaults' : currentProperty?.name_en || 'Properties'}
              >
                {selectedProp === 'global' ? (
                  <>
                    <span className="hidden xl:inline">Global Defaults</span>
                    <span className="xl:hidden">Global</span>
                  </>
                ) : currentProperty ? (
                  <>
                    <span className="hidden xl:inline">{currentProperty.name_en}</span>
                    <span className="xl:hidden">{unitShortSuffix(currentProperty.code) || currentProperty.name_en}</span>
                  </>
                ) : (
                  'Properties'
                )}
              </h1>
              <span className="text-[11.5px] lg:text-[12px] font-medium px-2 py-0.5 rounded-full bg-[var(--surface-2)] text-[var(--text-secondary)] border border-[var(--border)] whitespace-nowrap">
                {selectedProp === 'global' ? 'All 14 Units' : currentProperty?.region || ''}
              </span>
            </div>

            <div className="order-3 lg:order-2 w-full lg:w-auto inline-flex items-center p-0.5 rounded-xl bg-[var(--surface-2)] border border-[var(--border)] overflow-x-auto" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={activeView === 'overview'}
                onClick={() => setActiveView('overview')}
                className={`flex-1 lg:flex-none px-2.5 lg:px-3.5 py-1.5 rounded-[10px] text-[12.5px] lg:text-[13px] font-medium transition-all cursor-pointer whitespace-nowrap ${
                  activeView === 'overview' ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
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
                className={`flex-1 lg:flex-none px-2.5 lg:px-3.5 py-1.5 rounded-[10px] text-[12.5px] lg:text-[13px] font-medium transition-all flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap ${
                  activeView === 'review' ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
                }`}
              >
                <span>Review</span>
                {currentReviewCount > 0 && (
                  <span className="text-[11px] font-semibold px-1.5 rounded-full bg-amber-500/18 text-amber-600 dark:text-amber-400 tabular-nums">
                    {currentReviewCount}
                  </span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeView === 'templates'}
                onClick={() => setActiveView('templates')}
                className={`flex-1 lg:flex-none px-2.5 lg:px-3.5 py-1.5 rounded-[10px] text-[12.5px] lg:text-[13px] font-medium transition-all flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap ${
                  activeView === 'templates' ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
                }`}
              >
                <span>Templates &amp; FAQs</span>
              </button>
              {selectedProp !== 'global' && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeView === 'costs'}
                  onClick={() => setActiveView('costs')}
                  className={`flex-1 lg:flex-none px-2.5 lg:px-3.5 py-1.5 rounded-[10px] text-[12.5px] lg:text-[13px] font-medium transition-all cursor-pointer whitespace-nowrap ${
                    activeView === 'costs' ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
                  }`}
                >
                  Costs &amp; Floors
                </button>
              )}
            </div>

            <div className="flex items-center gap-2 order-2 lg:order-3">
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-secondary)] pointer-events-none" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search..."
                  className="apple-input h-8 pl-8 pr-7 text-[13px] w-28 md:w-36 lg:w-44"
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
              {activeView === 'templates' ? (
                <button
                  type="button"
                  onClick={() => {
                    setAddingFaq(true);
                    setTemplateMode('edit');
                    setTplDraft({
                      key: '',
                      title: '',
                      body: defaultFaqStarterBody(templateLang),
                      needsReview: false,
                      reviewNote: '',
                    });
                  }}
                  className="apple-btn apple-btn-primary !min-h-[32px] h-8 px-3 text-[13px]"
                >
                  <span>+FAQ</span>
                </button>
              ) : activeView !== 'costs' ? (
                <button
                  type="button"
                  onClick={() => {
                    if (activeView !== 'overview') setActiveView('overview');
                    setAddingKb(true);
                  }}
                  className="apple-btn apple-btn-primary !min-h-[32px] h-8 px-3 text-[13px]"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Create</span>
                </button>
              ) : null}
            </div>
          </div>
        </header>

        {/* SCROLLABLE BODY */}
        <div className="flex-1 min-h-0 overflow-y-auto px-3 md:px-5 lg:px-6 py-4 lg:py-5">
          <div className="max-w-[1180px] mx-auto">
            {loading ? (
              <div className="py-16 text-center text-[14px] text-[var(--text-secondary)]">Loading Property Workspace...</div>
            ) : activeView === 'overview' ? (
              <div className="space-y-5 pb-8">
                {/* LIVE AT-A-GLANCE ESSENTIALS CARD (with inline Edit Details replacing separate M_Var!) */}
                {currentProperty && (
                  <div className="rounded-2xl bg-[var(--surface)] border border-[var(--border)] overflow-hidden shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 sm:divide-x divide-[var(--border)]">
                      <div className="px-4 py-3 flex items-center gap-3">
                        <div className="w-8 h-8 rounded-lg bg-blue-500/12 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                          <Clock className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-secondary)] truncate" title="Check-in / Out">
                            Check-in / Out
                          </div>
                          <div
                            className="text-[14px] font-semibold text-[var(--text)] tabular-nums truncate"
                            title={`${currentProperty.checkin_time || '15:00'} – ${currentProperty.checkout_time || '10:00'}`}
                          >
                            {currentProperty.checkin_time || '15:00'} – {currentProperty.checkout_time || '10:00'}
                          </div>
                        </div>
                      </div>

                      <div className="px-4 py-3 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-8 h-8 rounded-lg bg-cyan-500/12 text-cyan-600 dark:text-cyan-400 flex items-center justify-center shrink-0">
                            <Wifi className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-secondary)] truncate" title="Wi-Fi">Wi-Fi</div>
                            <div
                              className="text-[13.5px] font-semibold text-[var(--text)] truncate"
                              title={currentProperty.quick.wifi_id || 'Not set'}
                            >
                              {currentProperty.quick.wifi_id || 'Not set'}
                            </div>
                          </div>
                        </div>
                        {currentProperty.quick.wifi_password && (
                          <button
                            type="button"
                            onClick={() => copyText(currentProperty.quick.wifi_password, 'wifi', 'Wi-Fi password')}
                            className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11.5px] font-medium bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text)] cursor-pointer"
                            title="Copy Wi-Fi password"
                          >
                            {copiedKey === 'wifi' ? <Check className="w-3 h-3 text-[var(--ok)]" /> : <Copy className="w-3 h-3" />}
                            <span>Pass</span>
                          </button>
                        )}
                      </div>

                      <div className="px-4 py-3 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-8 h-8 rounded-lg bg-teal-500/12 text-teal-600 dark:text-teal-400 flex items-center justify-center shrink-0">
                            <KeyRound className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-secondary)] truncate" title="Keybox / Code">
                              Keybox / Code
                            </div>
                            <div
                              className="text-[14px] font-semibold text-[var(--text)] tabular-nums truncate"
                              title={currentProperty.quick.door_code ? (revealDoorCode ? currentProperty.quick.door_code : 'Click eye to reveal') : 'Not set'}
                            >
                              {currentProperty.quick.door_code ? (revealDoorCode ? currentProperty.quick.door_code : '••••••') : 'Not set'}
                            </div>
                          </div>
                        </div>
                        {currentProperty.quick.door_code && (
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => setRevealDoorCode((v) => !v)}
                              className="p-1.5 rounded-md hover:bg-[var(--surface-hover)] text-[var(--text-secondary)] cursor-pointer"
                              title={revealDoorCode ? 'Hide door code' : 'Show door code'}
                            >
                              {revealDoorCode ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                            </button>
                            <button
                              type="button"
                              onClick={() => copyText(currentProperty.quick.door_code, 'door', 'door code')}
                              className="p-1.5 rounded-md hover:bg-[var(--surface-hover)] text-[var(--text-secondary)] cursor-pointer"
                              title="Copy door code"
                            >
                              {copiedKey === 'door' ? <Check className="w-3.5 h-3.5 text-[var(--ok)]" /> : <Copy className="w-3.5 h-3.5" />}
                            </button>
                          </div>
                        )}
                      </div>

                      <div className="px-4 py-3 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-8 h-8 rounded-lg bg-violet-500/12 text-violet-600 dark:text-violet-400 flex items-center justify-center shrink-0">
                            <MapPin className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-secondary)] truncate" title="Mapcode">Mapcode</div>
                            <div
                              className="text-[13.5px] font-semibold text-[var(--text)] tabular-nums truncate"
                              title={currentProperty.quick.map_code || 'Not set'}
                            >
                              {currentProperty.quick.map_code || 'Not set'}
                            </div>
                          </div>
                        </div>
                        {currentProperty.quick.map_code && (
                          <button
                            type="button"
                            onClick={() => copyText(currentProperty.quick.map_code, 'mapcode', 'Mapcode')}
                            className="p-1.5 rounded-md hover:bg-[var(--surface-hover)] text-[var(--text-secondary)] cursor-pointer shrink-0"
                            title="Copy Mapcode"
                          >
                            {copiedKey === 'mapcode' ? <Check className="w-3.5 h-3.5 text-[var(--ok)]" /> : <Copy className="w-3.5 h-3.5" />}
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Address + Links + Inline Edit Details trigger (strictly 1 row; hover shows full address) */}
                    <div className="px-4 py-2.5 border-t border-[var(--border)] bg-[var(--surface-2)]/40 flex flex-nowrap items-center justify-between gap-3 text-[13px] min-w-0">
                      <div
                        className="flex flex-nowrap items-center gap-3 min-w-0 flex-1 overflow-hidden"
                        title={[currentProperty.quick.address_en, currentProperty.quick.address_jp].filter(Boolean).join(' · ')}
                      >
                        {currentProperty.quick.address_en && (
                          <button
                            type="button"
                            onClick={() => copyText(currentProperty.quick.address_en, 'addr_en', 'English address')}
                            title={currentProperty.quick.address_en}
                            className="text-left text-[var(--text)]/90 hover:text-[var(--accent)] cursor-pointer truncate min-w-0 shrink"
                          >
                            {currentProperty.quick.address_en}
                          </button>
                        )}
                        {currentProperty.quick.address_jp && (
                          <button
                            type="button"
                            onClick={() => copyText(currentProperty.quick.address_jp, 'addr_jp', 'Japanese address')}
                            title={currentProperty.quick.address_jp}
                            className="text-left text-[var(--text-secondary)] hover:text-[var(--accent)] cursor-pointer truncate min-w-0 shrink"
                          >
                            {currentProperty.quick.address_jp}
                          </button>
                        )}
                      </div>

                      <div className="flex flex-nowrap items-center gap-2 shrink-0">
                        {currentProperty.quick.google_maps_url && (
                          <a
                            href={currentProperty.quick.google_maps_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[12px] font-medium bg-[var(--surface)] border border-[var(--border)] text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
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
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[12px] font-medium bg-[var(--surface)] border border-[var(--border)] text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                          >
                            <span>House Guide</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                        {isOwner && (
                          <button
                            type="button"
                            onClick={() => (editingDetails ? setEditingDetails(false) : openDetailsEditor())}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[12px] font-semibold cursor-pointer transition-colors ${
                              editingDetails
                                ? 'bg-[var(--accent)] text-white'
                                : 'bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-85'
                            }`}
                          >
                            <SlidersHorizontal className="w-3 h-3" />
                            <span>{editingDetails ? 'Close' : 'Edit Details'}</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* INLINE MERGED M_VAR EDITOR (zero clipped boxes, generous textareas!) */}
                    {editingDetails && isOwner && (
                      <div className="p-5 border-t border-[var(--border)] bg-[var(--surface)] space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <h3 className="text-[15px] font-semibold text-[var(--text)]">
                              Live Unit Variables — {currentProperty.name_en}
                            </h3>
                            <p className="text-[12.5px] text-[var(--text-secondary)]">
                              Single source of truth. Updates reflect immediately in Messages, Templates, FAQs, and AI Drafts.
                            </p>
                          </div>
                          <div className="inline-flex p-0.5 rounded-lg bg-[var(--surface-2)] border border-[var(--border)]">
                            {(
                              [
                                ['access', 'Access & Keybox'],
                                ['wifi', 'Wi-Fi & Location'],
                                ['parking', 'Parking (4 Langs)'],
                              ] as const
                            ).map(([k, label]) => (
                              <button
                                key={k}
                                type="button"
                                onClick={() => setDetailsTab(k)}
                                className={`px-3 py-1 rounded-md text-[12px] font-medium cursor-pointer ${
                                  detailsTab === k ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm' : 'text-[var(--text-secondary)]'
                                }`}
                              >
                                {label}
                              </button>
                            ))}
                          </div>
                        </div>

                        {detailsTab === 'access' && (
                          <div className="space-y-4">
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                              <label className="space-y-1">
                                <span className="flex items-center justify-between gap-2 text-[12px] font-medium text-[var(--text-secondary)]">
                                  <span className="truncate" title="Check-in Time (HH:mm)">Check-in Time (HH:mm)</span>
                                  <code className="text-[11px] font-mono text-[var(--accent)] shrink-0">{'{{checkin_time}}'}</code>
                                </span>
                                <input
                                  type="text"
                                  value={detailsDraft.checkin_time}
                                  onChange={(e) => setDetailsDraft((d) => ({ ...d, checkin_time: e.target.value }))}
                                  className="apple-input w-full h-9 px-3 text-[14px]"
                                />
                              </label>
                              <label className="space-y-1">
                                <span className="flex items-center justify-between gap-2 text-[12px] font-medium text-[var(--text-secondary)]">
                                  <span className="truncate" title="Check-out Time (HH:mm)">Check-out Time (HH:mm)</span>
                                  <code className="text-[11px] font-mono text-[var(--accent)] shrink-0">{'{{checkout_time}}'}</code>
                                </span>
                                <input
                                  type="text"
                                  value={detailsDraft.checkout_time}
                                  onChange={(e) => setDetailsDraft((d) => ({ ...d, checkout_time: e.target.value }))}
                                  className="apple-input w-full h-9 px-3 text-[14px]"
                                />
                              </label>
                              <label className="space-y-1">
                                <span className="flex items-center justify-between gap-2 text-[12px] font-medium text-[var(--text-secondary)]">
                                  <span className="truncate" title="Keybox / Door Code">Keybox / Door Code</span>
                                  <code className="text-[11px] font-mono text-[var(--accent)] shrink-0">{'{{door_code}}'}</code>
                                </span>
                                <input
                                  type="text"
                                  value={detailsDraft.vars.door_code || ''}
                                  onChange={(e) =>
                                    setDetailsDraft((d) => ({ ...d, vars: { ...d.vars, door_code: e.target.value } }))
                                  }
                                  className="apple-input w-full h-9 px-3 text-[14px] font-mono"
                                />
                              </label>
                            </div>
                            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
                              {(['en', 'ja', 'zh-TW', 'zh-CN'] as const).map((lc) => (
                                <label key={`ak_${lc}`} className="space-y-1">
                                  <span className="flex items-center justify-between gap-2 text-[12px] font-medium text-[var(--text-secondary)]">
                                    <span className="truncate" title={`Check-in Keybox Instructions (${LANG_LABELS[lc]})`}>
                                      Check-in Keybox Instructions ({LANG_LABELS[lc]})
                                    </span>
                                    <code className="text-[11px] font-mono text-[var(--accent)] shrink-0">{'{{access_instruction}}'}</code>
                                  </span>
                                  <textarea
                                    rows={3}
                                    value={detailsDraft.vars[`access_key_${lc}`] || ''}
                                    onChange={(e) =>
                                      setDetailsDraft((d) => ({
                                        ...d,
                                        vars: { ...d.vars, [`access_key_${lc}`]: e.target.value },
                                      }))
                                    }
                                    className="apple-input w-full p-2.5 text-[13.5px] leading-relaxed resize-y"
                                  />
                                </label>
                              ))}
                              {(['en', 'ja', 'zh-TW', 'zh-CN'] as const).map((lc) => (
                                <label key={`ck_${lc}`} className="space-y-1">
                                  <span className="flex items-center justify-between gap-2 text-[12px] font-medium text-[var(--text-secondary)]">
                                    <span className="truncate" title={`Check-out Keybox Instructions (${LANG_LABELS[lc]})`}>
                                      Check-out Keybox Instructions ({LANG_LABELS[lc]})
                                    </span>
                                    <code className="text-[11px] font-mono text-[var(--accent)] shrink-0">{'{{checkout_instruction}}'}</code>
                                  </span>
                                  <textarea
                                    rows={2}
                                    value={detailsDraft.vars[`co_key_${lc}`] || ''}
                                    onChange={(e) =>
                                      setDetailsDraft((d) => ({
                                        ...d,
                                        vars: { ...d.vars, [`co_key_${lc}`]: e.target.value },
                                      }))
                                    }
                                    className="apple-input w-full p-2.5 text-[13.5px] leading-relaxed resize-y"
                                  />
                                </label>
                              ))}
                            </div>
                          </div>
                        )}

                        {detailsTab === 'wifi' && (
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                            {(
                              [
                                ['wifi_id', 'Wi-Fi Network (SSID)'],
                                ['wifi_password', 'Wi-Fi Password'],
                                ['id_email', 'ID Email'],
                                ['contact_email', 'Contact Email'],
                                ['address_en', 'Address (English)'],
                                ['address_jp', 'Address (Japanese)'],
                                ['google_maps_url', 'Google Maps URL'],
                                ['manual_url', 'House Guide URL'],
                                ['map_code', 'Car GPS Mapcode'],
                              ] as const
                            ).map(([k, label]) => (
                              <label key={k} className="space-y-1">
                                <span className="flex items-center justify-between gap-2 text-[12px] font-medium text-[var(--text-secondary)]">
                                  <span className="truncate" title={label}>{label}</span>
                                  <code className="text-[11px] font-mono text-[var(--accent)] shrink-0">{`{{${k}}}`}</code>
                                </span>
                                <input
                                  type="text"
                                  value={detailsDraft.vars[k] || ''}
                                  onChange={(e) =>
                                    setDetailsDraft((d) => ({ ...d, vars: { ...d.vars, [k]: e.target.value } }))
                                  }
                                  className="apple-input w-full h-9 px-3 text-[13.5px]"
                                />
                              </label>
                            ))}
                          </div>
                        )}

                        {detailsTab === 'parking' && (
                          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
                            {(['en', 'ja', 'zh-TW', 'zh-CN'] as const).map((lc) => (
                              <label key={`pk_${lc}`} className="space-y-1">
                                <span className="flex items-center justify-between gap-2 text-[12px] font-medium text-[var(--text-secondary)]">
                                  <span className="truncate" title={`Parking Instruction (${LANG_LABELS[lc]})`}>
                                    Parking Instruction ({LANG_LABELS[lc]})
                                  </span>
                                  <code className="text-[11px] font-mono text-[var(--accent)] shrink-0">{'{{parking_instruction}}'}</code>
                                </span>
                                <textarea
                                  rows={3}
                                  value={detailsDraft.vars[`parking_${lc}`] || ''}
                                  onChange={(e) =>
                                    setDetailsDraft((d) => ({
                                      ...d,
                                      vars: { ...d.vars, [`parking_${lc}`]: e.target.value },
                                    }))
                                  }
                                  className="apple-input w-full p-2.5 text-[13.5px] leading-relaxed resize-y"
                                />
                              </label>
                            ))}
                          </div>
                        )}

                        <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border)]">
                          <button
                            type="button"
                            onClick={() => setEditingDetails(false)}
                            className="apple-btn !min-h-[34px] text-[13px]"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={saveUnitDetails}
                            className="apple-btn apple-btn-primary !min-h-[34px] text-[13px]"
                          >
                            <Save className="w-3.5 h-3.5" />
                            <span>Save Unit Variables</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* STRUCTURED UNIT SPECS (Floors, Bedroom-by-Bedroom, Toilets, Baths, Equipment & Rules) */}
                {currentProperty && (
                  <PropertySpecsCard
                    propertyId={currentProperty.id}
                    propertyName={currentProperty.name_en}
                    specs={currentProperty.specs}
                    isOwner={isOwner}
                    onSaved={async () => {
                      await loadKb(selectedProp);
                    }}
                    onToast={showToast}
                  />
                )}

                {/* Open Decisions Banner */}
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
                          {propertyReviewEntries.slice(0, 2).map((e) => e.question).join(', ')}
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

                {addingKb && (
                  <div className="rounded-2xl bg-[var(--surface)] border border-[var(--accent)]/50 p-5 shadow-sm space-y-3.5">
                    <div className="flex items-center justify-between">
                      <h2 className="text-[15px] font-semibold text-[var(--text)]">
                        New Knowledge Card · {selectedProp === 'global' ? 'Global Defaults' : currentProperty?.name_en}
                      </h2>
                      <button type="button" onClick={() => setAddingKb(false)} className="p-1 text-[var(--text-secondary)] cursor-pointer">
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
                        placeholder="Card title"
                        className="apple-input h-9 px-3 text-[13.5px] sm:col-span-2"
                      />
                    </div>
                    <textarea
                      rows={4}
                      value={kbDraft.answerEn}
                      onChange={(e) => setKbDraft((d) => ({ ...d, answerEn: e.target.value }))}
                      placeholder="• Clear bullet points for staff & AI..."
                      className="apple-input w-full p-3 text-[14px] leading-relaxed resize-y"
                    />
                    <div className="flex justify-end gap-2">
                      <button type="button" onClick={() => setAddingKb(false)} className="apple-btn !min-h-[34px] text-[13px]">
                        Cancel
                      </button>
                      <button type="button" disabled={busy} onClick={saveNewKb} className="apple-btn apple-btn-primary !min-h-[34px] text-[13px]">
                        <Save className="w-3.5 h-3.5" />
                        <span>Save Card</span>
                      </button>
                    </div>
                  </div>
                )}

                {/* 2-Column Bento Cards */}
                <div className="grid grid-cols-1 min-[960px]:grid-cols-2 gap-4 items-stretch">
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
                            <input
                              type="text"
                              value={kbDraft.question}
                              onChange={(e) => setKbDraft((d) => ({ ...d, question: e.target.value }))}
                              className="apple-input w-full h-8 px-2.5 text-[13.5px] font-medium"
                            />
                            <textarea
                              rows={5}
                              value={kbDraft.answerEn}
                              onChange={(e) => setKbDraft((d) => ({ ...d, answerEn: e.target.value }))}
                              className="apple-input w-full p-2.5 text-[13.5px] leading-relaxed resize-y"
                            />
                            <div className="flex items-center justify-between pt-1 border-t border-[var(--border)]">
                              <button type="button" disabled={busy} onClick={() => archiveKb(entry)} className="text-[12.5px] text-[var(--danger)] hover:underline cursor-pointer">
                                Archive
                              </button>
                              <div className="flex items-center gap-2">
                                <button type="button" onClick={() => setEditingKbId(null)} className="apple-btn !min-h-[32px] h-8 px-3 text-[12.5px]">
                                  Cancel
                                </button>
                                <button type="button" disabled={busy} onClick={() => saveEditKb(entry.id, needsReview)} className="apple-btn apple-btn-primary !min-h-[32px] h-8 px-3 text-[12.5px]">
                                  <Save className="w-3.5 h-3.5" />
                                  <span>{needsReview ? 'Save & Verify' : 'Save'}</span>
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
                                  <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-[var(--text)] truncate" title={entry.question}>
                                    {entry.question}
                                  </h3>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  {needsReview && (
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => markKbVerified(entry)}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11.5px] font-semibold bg-amber-500/15 text-amber-600 dark:text-amber-400 hover:bg-[var(--ok-soft)] hover:text-[var(--ok)] cursor-pointer"
                                    >
                                      <Check className="w-3 h-3" />
                                      <span>Verify</span>
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => startEditKb(entry)}
                                    className="p-1.5 rounded-lg text-[var(--text-secondary)] opacity-60 group-hover:opacity-100 hover:bg-[var(--surface-hover)] cursor-pointer"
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

                {/* Open Conflicts */}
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
                    <div className="grid grid-cols-1 min-[960px]:grid-cols-2 gap-3.5">
                      {conflictEntries.map((entry) => (
                        <article
                          key={entry.id}
                          className={`rounded-2xl border p-4 ${
                            entry.needs_review === 1 ? 'bg-amber-500/[0.05] border-amber-500/35' : 'bg-[var(--surface)] border-[var(--border)]'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2 mb-1.5">
                            <div className="flex items-center gap-2 min-w-0">
                              <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
                              <h3 className="text-[14.5px] font-semibold text-[var(--text)] leading-snug">{entry.question}</h3>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setActiveView('review');
                                setReviewScope('property');
                                startEditKb(entry);
                              }}
                              className="px-2.5 py-1 rounded-lg text-[12px] font-medium bg-[var(--surface)] border border-[var(--border)] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer shrink-0"
                            >
                              Decide
                            </button>
                          </div>
                          <p className="text-[13.5px] leading-relaxed text-[var(--text)]/88">{entry.answer_en}</p>
                        </article>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : activeView === 'review' ? (
              /* ====================== REVIEW QUEUE ====================== */
              <div className="max-w-[840px] mx-auto space-y-4 pb-8">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-[17px] font-semibold text-[var(--text)]">Decision Queue</h2>
                    <p className="text-[13px] text-[var(--text-secondary)]">
                      Resolve OTA listing mismatches &amp; policy conflicts (with exact sources).
                    </p>
                  </div>
                  <div className="inline-flex p-0.5 rounded-xl bg-[var(--surface-2)] border border-[var(--border)]">
                    <button
                      type="button"
                      onClick={() => setReviewScope('property')}
                      className={`px-3 py-1 rounded-[10px] text-[12.5px] font-medium cursor-pointer ${
                        reviewScope === 'property' ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm' : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      {selectedProp === 'global' ? 'Global' : currentProperty?.name_en} ({propertyReviewEntries.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setReviewScope('all')}
                      className={`px-3 py-1 rounded-[10px] text-[12.5px] font-medium cursor-pointer ${
                        reviewScope === 'all' ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm' : 'text-[var(--text-secondary)]'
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
                    <p className="text-[13.5px] text-[var(--text-secondary)]">Every card in this scope is verified.</p>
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
                          className="rounded-2xl bg-[var(--surface)] border border-amber-500/35 border-l-[3px] border-l-amber-500 p-4.5 space-y-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2.5">
                              <div className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${meta.tintClass}`}>
                                <Icon className="w-4 h-4" />
                              </div>
                              {reviewScope === 'all' && (
                                <span className="text-[11.5px] font-semibold px-2 py-0.5 rounded-md bg-[var(--surface-2)] text-[var(--text)]">
                                  {entry.property_name || 'Global'}
                                </span>
                              )}
                              <h3 className="text-[15px] font-semibold text-[var(--text)]">{entry.question}</h3>
                            </div>
                            <span className="text-[11.5px] font-medium px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400">
                              Needs Decision
                            </span>
                          </div>

                          {entry.review_note && (
                            <div className="rounded-xl bg-amber-500/[0.08] border border-amber-500/20 px-3.5 py-2 text-[13px] text-amber-700 dark:text-amber-300">
                              <strong>Decision needed:</strong> {entry.review_note}
                            </div>
                          )}

                          {isEditing ? (
                            <div className="space-y-3">
                              <textarea
                                rows={5}
                                value={kbDraft.answerEn}
                                onChange={(e) => setKbDraft((d) => ({ ...d, answerEn: e.target.value }))}
                                className="apple-input w-full p-3 text-[13.5px] leading-relaxed resize-y"
                              />
                              <div className="flex justify-between items-center">
                                <button type="button" disabled={busy} onClick={() => archiveKb(entry)} className="text-[12.5px] text-[var(--danger)] hover:underline cursor-pointer">
                                  Dismiss / Archive
                                </button>
                                <div className="flex gap-2">
                                  <button type="button" onClick={() => setEditingKbId(null)} className="apple-btn !min-h-[34px] text-[13px]">
                                    Cancel
                                  </button>
                                  <button type="button" disabled={busy} onClick={() => saveEditKb(entry.id, true)} className="apple-btn apple-btn-primary !min-h-[34px] text-[13px]">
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
                                <div className="flex items-center gap-3">
                                  <button type="button" disabled={busy} onClick={() => archiveKb(entry)} className="text-[12.5px] text-[var(--text-secondary)] hover:text-[var(--danger)] cursor-pointer">
                                    Dismiss
                                  </button>
                                  {entry.source_ref && /^https?:\/\//i.test(entry.source_ref) && (
                                    <a
                                      href={entry.source_ref}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[12px] font-medium bg-[var(--surface-2)] border border-[var(--border)] text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                                      title={entry.source_ref}
                                    >
                                      <span>Open Source</span>
                                      <ExternalLink className="w-3 h-3" />
                                    </a>
                                  )}
                                </div>
                                <div className="flex gap-2">
                                  <button type="button" onClick={() => startEditKb(entry)} className="apple-btn !min-h-[34px] h-8 px-3 text-[13px]">
                                    <Edit3 className="w-3.5 h-3.5" />
                                    <span>Edit &amp; Resolve</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => markKbVerified(entry)}
                                    className="apple-btn !min-h-[34px] h-8 px-3 text-[13px] !bg-[var(--ok-soft)] !text-[var(--ok)] !border-transparent"
                                  >
                                    <Check className="w-3.5 h-3.5" />
                                    <span>Confirm As-Is</span>
                                  </button>
                                </div>
                              </div>
                            </>
                          )}
                        </article>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : activeView === 'templates' ? (
              /* ====================== UNIFIED TEMPLATES (M_TEMP) & FAQS STUDIO ====================== */
              <div className="grid grid-cols-1 min-[820px]:grid-cols-[205px_minmax(0,1fr)] xl:grid-cols-[255px_minmax(0,1fr)] gap-4 items-start pb-8">
                {/* Mobile selector */}
                <div className="min-[820px]:hidden">
                  <select
                    aria-label="Select template or FAQ"
                    value={selectedItem.kind === 'stage' ? `stage:${selectedItem.key}` : `faq:${selectedItem.key}`}
                    onChange={(e) => {
                      const sep = e.target.value.indexOf(':');
                      const kind = e.target.value.slice(0, sep);
                      const key = e.target.value.slice(sep + 1);
                      setAddingFaq(false);
                      if (kind === 'stage') setSelectedItem({ kind: 'stage', key: key as TemplateKey });
                      else setSelectedItem({ kind: 'faq', key });
                    }}
                    className="apple-input w-full !min-h-[42px] h-[42px] px-3 text-[14.5px] font-medium"
                  >
                    <optgroup label={`Scheduled Stages (${TEMPLATE_KEYS.length})`}>
                      {TEMPLATE_KEYS.map((tk) => (
                        <option key={tk} value={`stage:${tk}`}>
                          {tk} — {STAGE_LABELS[tk]}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label={`Quick FAQs (${faqs.length})`}>
                      {faqs.length === 0 ? (
                        <option value="" disabled>
                          No FAQs for this language yet
                        </option>
                      ) : (
                        faqs.map((f) => (
                          <option key={f.id} value={`faq:${f.faq_key}`}>
                            {f.needs_review === 1 ? '● ' : '✓ '}
                            {f.title}
                          </option>
                        ))
                      )}
                    </optgroup>
                  </select>
                </div>

                {/* Desktop Unified Left List */}
                <div className="hidden min-[820px]:block rounded-2xl bg-[var(--surface)] border border-[var(--border)] overflow-hidden">
                  <div className="px-3.5 py-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)] bg-[var(--surface-2)]/60 border-b border-[var(--border)]">
                    Scheduled Stages ({TEMPLATE_KEYS.length})
                  </div>
                  <div className="divide-y divide-[var(--border)]">
                    {TEMPLATE_KEYS.map((tk) => {
                      const active = !addingFaq && selectedItem.kind === 'stage' && selectedItem.key === tk;
                      const hasOverride =
                        typeof selectedProp === 'number' &&
                        stageTemplates.some(
                          (t) => t.scope === 'property' && t.property_id === selectedProp && t.template_key === tk && t.language === templateLang
                        );
                      return (
                        <button
                          key={tk}
                          type="button"
                          onClick={() => {
                            setAddingFaq(false);
                            setSelectedItem({ kind: 'stage', key: tk });
                          }}
                          className={`w-full px-3.5 py-2 text-left flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                            active ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-semibold' : 'text-[var(--text)] hover:bg-[var(--surface-hover)]'
                          }`}
                        >
                          <div className="min-w-0">
                            <div
                              className="text-[13.5px] truncate"
                              title={formatTemplateDisplayName(tk, currentProperty?.code, hasOverride)}
                            >
                              {formatTemplateDisplayName(tk, currentProperty?.code, hasOverride)}
                            </div>
                            <div className="text-[11px] text-[var(--text-secondary)] truncate" title={STAGE_LABELS[tk]}>{STAGE_LABELS[tk]}</div>
                          </div>
                          {hasOverride && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] shrink-0">
                              <GitBranch className="w-2.5 h-2.5" />
                              <span>Branch</span>
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>

                  <div className="px-3.5 py-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)] bg-[var(--surface-2)]/60 border-y border-[var(--border)]">
                    Quick FAQs ({faqs.length})
                  </div>
                  <div className="divide-y divide-[var(--border)] max-h-[340px] overflow-y-auto">
                    {faqs.length === 0 ? (
                      <div className="px-3.5 py-3 text-[12px] text-[var(--text-secondary)]">No FAQs yet</div>
                    ) : (
                      faqs.map((faq) => {
                        const active = !addingFaq && selectedItem.kind === 'faq' && selectedItem.key === faq.faq_key;
                        return (
                          <button
                            key={faq.id}
                            type="button"
                            onClick={() => {
                              setAddingFaq(false);
                              setSelectedItem({ kind: 'faq', key: faq.faq_key });
                            }}
                            className={`w-full px-3.5 py-2 text-left flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                              active ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-semibold' : 'text-[var(--text)] hover:bg-[var(--surface-hover)]'
                            }`}
                          >
                            <span className="text-[13px] truncate" title={faq.title}>{faq.title}</span>
                            <span className={`w-2 h-2 rounded-full shrink-0 ${faq.needs_review === 1 ? 'bg-amber-500' : 'bg-[var(--ok)]/75'}`} />
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>

                {/* Right Unified Live Preview & Editor Studio */}
                <div className="rounded-2xl bg-[var(--surface)] border border-[var(--border)] overflow-hidden shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
                  <div className="px-4.5 py-3 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2 min-w-0">
                      <MessageSquareText className="w-4 h-4 text-[var(--accent)] shrink-0" />
                      <h2 className="text-[15.5px] font-semibold text-[var(--text)] truncate">
                        {addingFaq
                          ? 'New FAQ Template'
                          : selectedItem.kind === 'stage'
                            ? formatTemplateDisplayName(
                                selectedItem.key,
                                currentProperty?.code,
                                Boolean(effectiveStage?.isOverride)
                              )
                            : tplDraft.title}
                      </h2>
                      {!addingFaq && selectedItem.kind === 'stage' && (
                        <>
                          <span
                            className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full shrink-0 ${
                              effectiveStage?.isOverride
                                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                                : 'bg-[var(--surface-2)] text-[var(--text-secondary)]'
                            }`}
                          >
                            {effectiveStage?.isOverride ? (
                              <>
                                <GitBranch className="w-3 h-3" />
                                <span>Branched · {unitShortSuffix(currentProperty?.code)}</span>
                              </>
                            ) : (
                              <>
                                <Globe className="w-3 h-3" />
                                <span>Global</span>
                              </>
                            )}
                          </span>
                          {typeof selectedProp === 'number' &&
                            (effectiveStage?.isOverride ? (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={revertStageOverride}
                                title={`Remove ${formatTemplateDisplayName(selectedItem.key, currentProperty?.code, true)} and revert to Global ${selectedItem.key}`}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--danger-soft)] text-[var(--danger)] hover:opacity-85 cursor-pointer shrink-0"
                              >
                                <Trash2 className="w-3 h-3" />
                                <span>Remove Branch</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={branchStageForUnit}
                                title={`Create local branch ${formatTemplateDisplayName(selectedItem.key, currentProperty?.code, true)}`}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-85 cursor-pointer shrink-0"
                              >
                                <GitBranch className="w-3 h-3" />
                                <span>Create Branch</span>
                              </button>
                            ))}
                        </>
                      )}
                      {!addingFaq && selectedItem.kind === 'faq' && selectedFaq && (
                        <>
                          {selectedFaq.needs_review === 1 && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => saveUnifiedTemplate(true)}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--ok-soft)] text-[var(--ok)] hover:opacity-85 cursor-pointer shrink-0"
                            >
                              <Check className="w-3 h-3" />
                              <span>Verify</span>
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={busy}
                            onClick={deleteSelectedFaq}
                            title={`Delete FAQ "${selectedFaq.title}"`}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--danger-soft)] text-[var(--danger)] hover:opacity-85 cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>Delete</span>
                          </button>
                        </>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <div className="inline-flex p-0.5 rounded-lg bg-[var(--surface-2)] border border-[var(--border)]">
                        {MESSAGE_LANGS.map((l) => (
                          <button
                            key={l}
                            type="button"
                            onClick={() => {
                              setTemplateLang(l);
                              if (addingFaq) {
                                setTplDraft((prev) =>
                                  isUntouchedFaqStarter(prev.body)
                                    ? { ...prev, body: defaultFaqStarterBody(l) }
                                    : prev
                                );
                              } else if (selectedItem.kind === 'faq' && templateMode === 'edit') {
                                setTemplateMode('preview');
                              }
                            }}
                            className={`px-2.5 py-1 rounded-md text-[12px] font-medium cursor-pointer ${
                              templateLang === l ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm' : 'text-[var(--text-secondary)]'
                            }`}
                          >
                            {LANG_LABELS[l]}
                          </button>
                        ))}
                      </div>

                      {!addingFaq &&
                        !(selectedItem.kind === 'stage' && typeof selectedProp === 'number' && !effectiveStage?.isOverride) && (
                        <div className="inline-flex p-0.5 rounded-lg bg-[var(--surface-2)] border border-[var(--border)]">
                          <button
                            type="button"
                            onClick={() => setTemplateMode('preview')}
                            className={`px-2.5 py-1 rounded-md text-[12px] font-medium cursor-pointer ${
                              templateMode === 'preview' ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm' : 'text-[var(--text-secondary)]'
                            }`}
                          >
                            Preview
                          </button>
                          <button
                            type="button"
                            onClick={() => setTemplateMode('edit')}
                            className={`px-2.5 py-1 rounded-md text-[12px] font-medium cursor-pointer ${
                              templateMode === 'edit' ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm' : 'text-[var(--text-secondary)]'
                            }`}
                          >
                            Edit
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {(templateMode === 'preview' ||
                    (selectedItem.kind === 'stage' && typeof selectedProp === 'number' && !effectiveStage?.isOverride)) &&
                  !addingFaq ? (
                    <div className="p-5 space-y-4">
                      <div className="flex items-center justify-between text-[12.5px] text-[var(--text-secondary)]">
                        <span>
                          Live preview · <strong className="text-[var(--text)]">{currentProperty?.name_en || 'Sample Unit'}</strong> · {LANG_LABELS[templateLang]}
                        </span>
                        <button
                          type="button"
                          onClick={() => copyText(livePreview.rendered, 'tpl_preview', 'rendered message')}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-[var(--text)] font-medium cursor-pointer"
                        >
                          {copiedKey === 'tpl_preview' ? <Check className="w-3.5 h-3.5 text-[var(--ok)]" /> : <Copy className="w-3.5 h-3.5" />}
                          <span>Copy Reply</span>
                        </button>
                      </div>

                      {livePreview.unresolved.length > 0 && (
                        <div className="rounded-xl bg-amber-500/[0.08] border border-amber-500/30 px-3.5 py-2 text-[12.5px] text-amber-700 dark:text-amber-300 flex items-center gap-2">
                          <AlertTriangle className="w-4 h-4 shrink-0" />
                          <span>
                            Missing unit variables: <strong>{livePreview.unresolved.join(', ')}</strong> — edit under Overview → Edit Unit Variables.
                          </span>
                        </div>
                      )}

                      <div className="rounded-2xl bg-[var(--surface-2)]/65 border border-[var(--border)] p-4.5 text-[14.5px] leading-[1.65] whitespace-pre-wrap text-[var(--text)]">
                        {livePreview.rendered || '(Empty template for this language)'}
                      </div>
                    </div>
                  ) : (
                    <div className="p-5 space-y-3.5">
                      {(addingFaq || selectedItem.kind === 'faq') && (
                        <label className="block space-y-1">
                          <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                            FAQ Title ({selectedProp === 'global' ? 'Global' : currentProperty?.name_en || 'Property'})
                          </span>
                          <input
                            type="text"
                            value={tplDraft.title}
                            onChange={(e) => setTplDraft((d) => ({ ...d, title: e.target.value }))}
                            placeholder="Enter FAQ title..."
                            className="apple-input w-full h-9 px-3 text-[14px] font-medium"
                          />
                        </label>
                      )}

                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11.5px] text-[var(--text-secondary)] mr-1">Insert:</span>
                        {TEMPLATE_CHIPS.map((chip) => (
                          <button
                            key={chip}
                            type="button"
                            onClick={() => insertChip(chip)}
                            className="px-2 py-0.5 rounded-md text-[11.5px] font-mono bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] border border-[var(--border)] text-[var(--text)]/85 cursor-pointer"
                          >
                            {`{{${chip}}}`}
                          </button>
                        ))}
                      </div>

                      <textarea
                        ref={tplTextareaRef}
                        rows={12}
                        value={tplDraft.body}
                        onChange={(e) => setTplDraft((d) => ({ ...d, body: e.target.value }))}
                        className="apple-input w-full p-3.5 text-[14px] leading-relaxed resize-y"
                      />

                      {syntaxError && <div className="text-[12.5px] text-[var(--danger)] font-medium">{syntaxError}</div>}

                      <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[var(--border)]">
                        <button
                          type="button"
                          onClick={() => {
                            setAddingFaq(false);
                            setTemplateMode('preview');
                          }}
                          className="apple-btn !min-h-[34px] text-[13px]"
                        >
                          Cancel
                        </button>
                        {!addingFaq &&
                        selectedItem.kind === 'stage' &&
                        typeof selectedProp === 'number' &&
                        !effectiveStage?.isOverride ? (
                          <button
                            type="button"
                            disabled={busy || Boolean(syntaxError)}
                            onClick={() => saveUnifiedTemplate(false, true)}
                            className="apple-btn apple-btn-primary !min-h-[34px] text-[13px]"
                          >
                            <GitBranch className="w-3.5 h-3.5" />
                            <span>
                              Create Branch ({formatTemplateDisplayName(selectedItem.key, currentProperty?.code, true)})
                            </span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={busy || Boolean(syntaxError)}
                            onClick={() => saveUnifiedTemplate(false, false)}
                            className="apple-btn apple-btn-primary !min-h-[34px] text-[13px]"
                          >
                            <Save className="w-3.5 h-3.5" />
                            <span>
                              {!addingFaq && selectedItem.kind === 'stage'
                                ? effectiveStage?.isOverride
                                  ? `Save ${formatTemplateDisplayName(selectedItem.key, currentProperty?.code, true)}`
                                  : `Save Global (${selectedItem.key})`
                                : 'Save Template'}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              /* ====================== COSTS, FLOORS & COMPETITORS (SINGLE SOURCE OF TRUTH) ====================== */
              <div className="space-y-5 pb-8">
                {currentProperty && econDraft ? (
                  <>
                    <div className="rounded-xl bg-[var(--accent-soft)] border border-[var(--accent)]/25 px-4 py-2.5 text-[13px] text-[var(--text)] flex flex-wrap items-center justify-between gap-2">
                      <span>
                        <strong>Connected across all 5 tabs:</strong> Updating cleaning cost, management %, floors, or fixed costs here immediately recalculates <strong>Messages</strong> margin, <strong>Pricing</strong> floors, and <strong>Reports</strong> Net Profit.
                      </span>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      {/* Operating Costs Card */}
                      <div className="rounded-2xl bg-[var(--surface)] border border-[var(--border)] p-5 space-y-4">
                        <h3 className="text-[15.5px] font-semibold text-[var(--text)]">Operating &amp; Fixed Costs</h3>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                          {(
                            [
                              ['clean_cost', 'Actual Cleaning Cost (¥ / stay)'],
                              ['mgmt_fee_pct', 'Management Fee (%)'],
                              ['utilities_per_night', 'Utilities / Night (¥)'],
                              ['fixed_monthly_cost', 'Fixed Monthly Cost (¥ — EBITDA)'],
                            ] as const
                          ).map(([key, label]) => (
                            <label key={key} className="space-y-1">
                              <span className="text-[12px] font-medium text-[var(--text-secondary)]">{label}</span>
                              <input
                                type="number"
                                value={econDraft[key]}
                                onChange={(e) => {
                                  econDirtyRef.current = true;
                                  setEconDraft((d) => (d ? { ...d, [key]: e.target.value } : d));
                                }}
                                className="apple-input w-full h-10 px-3 text-[14.5px] font-semibold tabular-nums"
                              />
                            </label>
                          ))}
                        </div>
                        <div className="text-[12px] text-[var(--text-secondary)] pt-1">
                          OTA Assumptions: Airbnb <strong>{currentEcon?.abb_fee_pct}%</strong> · Booking.com <strong>{currentEcon?.bkg_fee_pct}%</strong>
                        </div>
                      </div>

                      {/* Pricing Floors & Guardrails Card */}
                      <div className="rounded-2xl bg-[var(--surface)] border border-[var(--border)] p-5 space-y-4">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-[15.5px] font-semibold text-[var(--text)]">Pricing Floors &amp; Capacity</h3>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => saveEconomics(true)}
                            className="text-[12px] font-semibold text-[var(--accent)] hover:underline cursor-pointer"
                          >
                            Recalc Floors from Costs
                          </button>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3.5">
                          {(
                            [
                              ['floor_40', '40% Margin Floor (¥)'],
                              ['floor_50', '50% Ref Floor (¥)'],
                              ['soft_ceiling', 'Soft Ceiling (¥)'],
                              ['base_rate_b24', 'Base Rate B24 (¥)'],
                              ['base_guests', 'Base Guests'],
                              ['capacity', 'Max Capacity'],
                            ] as const
                          ).map(([key, label]) => (
                            <label key={key} className="space-y-1">
                              <span className="text-[12px] font-medium text-[var(--text-secondary)]">{label}</span>
                              <input
                                type="number"
                                value={econDraft[key]}
                                onChange={(e) => {
                                  econDirtyRef.current = true;
                                  setEconDraft((d) => (d ? { ...d, [key]: e.target.value } : d));
                                }}
                                className="apple-input w-full h-10 px-3 text-[14.5px] font-semibold tabular-nums"
                              />
                            </label>
                          ))}
                        </div>
                      </div>
                    </div>

                    <div className="flex justify-end">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => saveEconomics(false)}
                        className="apple-btn apple-btn-primary h-10 px-5 text-[14px]"
                      >
                        <Save className="w-4 h-4" />
                        <span>Save Costs &amp; Sync All Tabs</span>
                      </button>
                    </div>

                    {/* Tracked Competitors for this unit */}
                    <div className="rounded-2xl bg-[var(--surface)] border border-[var(--border)] overflow-hidden">
                      <div className="px-5 py-3.5 border-b border-[var(--border)] flex items-center justify-between">
                        <h3 className="text-[15px] font-semibold text-[var(--text)]">
                          Benchmark Competitors ({(competitorsByProp[currentProperty.id] || []).length})
                        </h3>
                        <span className="text-[12px] text-[var(--text-secondary)]">Feeds Pricing Comp Median &amp; Drilldown</span>
                      </div>
                      <div className="divide-y divide-[var(--border)]">
                        {(competitorsByProp[currentProperty.id] || []).length === 0 ? (
                          <div className="p-5 text-[13.5px] text-[var(--text-secondary)]">
                            Shared comp group unit — inherits matched comps from sibling unit in Pricing.
                          </div>
                        ) : (
                          (competitorsByProp[currentProperty.id] || []).map((c) => (
                            <div key={c.slot} className="px-5 py-3 flex flex-wrap items-center justify-between gap-2">
                              <div className="min-w-0">
                                <div className="text-[14px] font-medium text-[var(--text)]">
                                  #{c.slot} · {c.name}
                                </div>
                                {c.rationale && (
                                  <div className="text-[12.5px] text-[var(--text-secondary)] line-clamp-1">{c.rationale}</div>
                                )}
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                {c.airbnb_url && (
                                  <a
                                    href={c.airbnb_url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="text-[12px] px-2.5 py-1 rounded-full bg-[var(--surface-2)] text-[var(--text)] hover:text-[var(--accent)]"
                                  >
                                    Airbnb ↗
                                  </a>
                                )}
                                {c.booking_url && (
                                  <a
                                    href={c.booking_url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="text-[12px] px-2.5 py-1 rounded-full bg-[var(--surface-2)] text-[var(--text)] hover:text-[var(--accent)]"
                                  >
                                    Booking ↗
                                  </a>
                                )}
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="py-12 text-center text-[14px] text-[var(--text-secondary)]">
                    Select a property from the left rail to manage its costs &amp; pricing floors.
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
