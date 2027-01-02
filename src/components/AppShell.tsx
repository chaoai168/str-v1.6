'use client';

import {
  BarChart3,
  Building2,
  ClipboardCheck,
  Home,
  LogOut,
  MessageSquare,
  Settings,
  Star,
  TrendingUp,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SystemHealthOverview } from '@/lib/services/health';
import { routeSseEventToDomains, type SseDomain } from '@/lib/sse-routing';
import type { SendMode, UiLang, UserSessionInfo } from '@/lib/types';
import { HomeView } from './HomeView';
import { MessagesView } from './MessagesView';
import { OpsView } from './OpsView';
import { PricingView } from './PricingView';
import { PropertiesView } from './PropertiesView';
import { ReportsView } from './ReportsView';
import { ReviewsView } from './ReviewsView';
import { SettingsView } from './SettingsView';

type TabKey = 'home' | 'messages' | 'ops' | 'properties' | 'pricing' | 'reviews' | 'reports' | 'settings';
type SettingsSection = 'health' | 'operations' | 'messages' | 'ai' | 'team' | 'tax';

export function AppShell({
  initialUser,
  initialSendMode,
}: {
  initialUser: UserSessionInfo;
  initialSendMode: SendMode;
}) {
  const router = useRouter();
  const isAdmin = initialUser.role === 'owner';
  const isCleaner = initialUser.role === 'cleaner';
  const [activeTab, setActiveTab] = useState<TabKey>(isCleaner ? 'ops' : 'messages');
  const [mountedTabs, setMountedTabs] = useState<TabKey[]>([isCleaner ? 'ops' : 'messages']);
  const [activeAiDraftCount, setActiveAiDraftCount] = useState(0);
  const [focusReservationId, setFocusReservationId] = useState<number | null>(null);
  const [focusReservationNonce, setFocusReservationNonce] = useState(0);
  const [focusOpsMonth, setFocusOpsMonth] = useState<string | null>(null);
  const [focusPricing, setFocusPricing] = useState<{
    groupId?: string;
    focusDate?: string;
    propertyCode?: string;
    nonce: number;
  } | null>(null);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('health');
  const [lang, setLang] = useState<UiLang>(initialUser.uiLang);
  const [sendMode, setSendMode] = useState<SendMode>(initialSendMode);
  const [sseTicks, setSseTicks] = useState<Record<SseDomain, number>>({
    home: 0,
    messages: 0,
    ops: 0,
    pricing: 0,
    reviews: 0,
    reports: 0,
    properties: 0,
    health: 0,
  });
  const pendingDomainsRef = useRef<Set<SseDomain>>(new Set());
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [health, setHealth] = useState<SystemHealthOverview | null>(null);

  const selectTab = useCallback(
    (tab: TabKey) => {
      const targetTab: TabKey = isCleaner ? 'ops' : tab;
      setActiveTab(targetTab);
      setMountedTabs((prev) => (prev.includes(targetTab) ? prev : [...prev, targetTab]));
    },
    [isCleaner]
  );

  const loadHealth = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const res = await fetch('/api/health');
      if (res.ok) {
        const data = (await res.json()) as { health: SystemHealthOverview };
        setHealth(data.health || null);
      }
    } catch {
      // ignore transient network glitches
    }
  }, [isAdmin]);

  useEffect(() => {
    if (!isAdmin) return;
    void loadHealth();
  }, [isAdmin, loadHealth, sseTicks.health]);

  useEffect(() => {
    const source = new EventSource('/api/events');
    source.onmessage = (ev) => {
      const domains = routeSseEventToDomains(ev.data);
      if (domains.length === 0) return;
      for (const d of domains) pendingDomainsRef.current.add(d);
      if (flushTimerRef.current) return;
      flushTimerRef.current = setTimeout(() => {
        flushTimerRef.current = null;
        const batch = Array.from(pendingDomainsRef.current);
        pendingDomainsRef.current.clear();
        if (batch.length === 0) return;
        setSseTicks((prev) => {
          const next = { ...prev };
          for (const d of batch) next[d] = prev[d] + 1;
          return next;
        });
      }, 300);
    };
    return () => {
      source.close();
      if (flushTimerRef.current) {
        clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
      pendingDomainsRef.current.clear();
    };
  }, []);

  async function handleSignOut() {
    await fetch('/api/auth/logout', { method: 'POST' });
    router.replace('/login');
    router.refresh();
  }

  function openSettingsAt(sec: SettingsSection) {
    if (!isAdmin) return;
    setSettingsSection(sec);
    selectTab('settings');
  }

  const healthDotColor =
    health?.overallStatus === 'error'
      ? 'bg-red-500'
      : health?.overallStatus === 'warning'
        ? 'bg-amber-400'
        : 'bg-emerald-500';

  const navButtons: Array<{
    key: TabKey;
    label: string;
    icon: typeof MessageSquare;
    hidden?: boolean;
    dot?: string;
    pulseDot?: boolean;
  }> = [
    { key: 'home', label: lang === 'ja' ? 'ホーム' : 'Home', icon: Home, hidden: isCleaner },
    {
      key: 'messages',
      label: lang === 'ja' ? '受信箱' : 'Inbox',
      icon: MessageSquare,
      hidden: isCleaner,
      dot: activeAiDraftCount > 0 ? 'bg-sky-500' : undefined,
      pulseDot: activeAiDraftCount > 0,
    },
    { key: 'ops', label: lang === 'ja' ? '運営' : 'Ops', icon: ClipboardCheck },
    { key: 'pricing', label: lang === 'ja' ? '料金' : 'Price', icon: TrendingUp, hidden: isCleaner },
    { key: 'reviews', label: lang === 'ja' ? 'レビュー' : 'Reviews', icon: Star, hidden: isCleaner },
    { key: 'reports', label: lang === 'ja' ? '集計' : 'Reports', icon: BarChart3, hidden: isCleaner },
    { key: 'properties', label: lang === 'ja' ? '物件' : 'Units', icon: Building2, hidden: isCleaner },
    {
      key: 'settings',
      label: lang === 'ja' ? '設定' : 'Settings',
      icon: Settings,
      hidden: !isAdmin,
      dot: health ? healthDotColor : undefined,
    },
  ];

  const isMounted = (tab: TabKey) => mountedTabs.includes(tab);
  const paneClass = (tab: TabKey) =>
    activeTab === tab ? 'flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden' : 'hidden';

  return (
    <div className="h-dvh w-screen overflow-hidden flex flex-col bg-[var(--bg)]" suppressHydrationWarning>
      <main className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
        {isMounted('messages') && (
          <div className={paneClass('messages')}>
            <MessagesView
              user={initialUser}
              lang={lang}
              sendMode={sendMode}
              sseTick={sseTicks.messages}
              isActive={activeTab === 'messages'}
              readOnly={sendMode === 'SHADOW_SAFE'}
              initialReservationId={focusReservationId}
              initialReservationNonce={focusReservationNonce}
              onAiDraftCountChange={setActiveAiDraftCount}
            />
          </div>
        )}
        {isMounted('home') && (
          <div className={paneClass('home')}>
            <HomeView
              user={initialUser}
              lang={lang}
              sseTick={sseTicks.home}
              onViewReservation={(resId) => {
                setFocusReservationId(resId);
                setFocusReservationNonce((n) => n + 1);
                selectTab('messages');
              }}
              onViewCleaningSchedule={(targetMonth) => {
                setFocusOpsMonth(targetMonth || 'this');
                selectTab('ops');
              }}
              onViewPricing={(target) => {
                setFocusPricing(target ? { ...target, nonce: Date.now() } : null);
                selectTab('pricing');
              }}
            />
          </div>
        )}
        {isMounted('ops') && (
          <div className={paneClass('ops')}>
            <OpsView user={initialUser} lang={lang} sseTick={sseTicks.ops} initialMonth={focusOpsMonth} />
          </div>
        )}
        {isMounted('pricing') && (
          <div className={paneClass('pricing')}>
            <PricingView
              user={initialUser}
              lang={lang}
              sseTick={sseTicks.pricing}
              isActive={activeTab === 'pricing'}
              initialGroupId={focusPricing?.groupId}
              initialFocusDate={focusPricing?.focusDate}
              initialFocusNonce={focusPricing?.nonce}
              onOpenSettings={() => openSettingsAt('operations')}
            />
          </div>
        )}
        {isMounted('reviews') && (
          <div className={paneClass('reviews')}>
            <ReviewsView user={initialUser} lang={lang} sseTick={sseTicks.reviews} />
          </div>
        )}
        {isMounted('reports') && (
          <div className={paneClass('reports')}>
            <ReportsView
              user={initialUser}
              lang={lang}
              sseTick={sseTicks.reports}
              onOpenTaxSettings={() => openSettingsAt('tax')}
            />
          </div>
        )}
        {isMounted('properties') && (
          <div className={paneClass('properties')}>
            <PropertiesView user={initialUser} lang={lang} sseTick={sseTicks.properties} />
          </div>
        )}
        {isAdmin && isMounted('settings') && (
          <div className={paneClass('settings')}>
            <SettingsView
              user={initialUser}
              lang={lang}
              initialSection={settingsSection}
              onLangChange={setLang}
              onSendModeChange={setSendMode}
              onNavigateTab={(tab) => selectTab(tab)}
              onSignOut={handleSignOut}
            />
          </div>
        )}
      </main>

      <nav
        className="shrink-0 border-t flex items-center justify-between px-1.5 sm:px-5 pt-1.5 pb-[max(8px,env(safe-area-inset-bottom))] bg-[var(--surface)] border-[var(--border)]"
        aria-label="Primary navigation"
      >
        <div className="flex items-center gap-0.5 sm:gap-4 flex-1 sm:flex-none justify-around sm:justify-start">
          {navButtons
            .filter((b) => !b.hidden)
            .map((btn) => {
              const Icon = btn.icon;
              const active = activeTab === btn.key;
              return (
                <button
                  key={btn.key}
                  type="button"
                  onClick={() => selectTab(btn.key)}
                  className="relative flex flex-col items-center justify-center py-0.5 px-1.5 sm:px-3 cursor-pointer transition-colors"
                  style={{ color: active ? 'var(--accent)' : 'var(--text-secondary)' }}
                >
                  <Icon className="w-[19px] h-[19px] sm:w-5 sm:h-5" strokeWidth={1.85} />
                  <span className="text-[10.5px] sm:text-[12px] mt-0.5 font-medium leading-none">{btn.label}</span>
                  {btn.dot && (
                    <span
                      className={`absolute top-0 right-1.5 w-2 h-2 rounded-full ${btn.dot} ${btn.pulseDot ? 'animate-pulse' : ''}`}
                    />
                  )}
                </button>
              );
            })}
        </div>

        <div className={isCleaner ? 'flex items-center gap-3' : 'hidden sm:flex items-center gap-3'}>
          <button
            type="button"
            onClick={handleSignOut}
            className="p-2 rounded-full text-[var(--text-secondary)] hover:text-[var(--text)] cursor-pointer"
            title="Sign out"
            aria-label="Sign out"
          >
            <LogOut className="w-4 h-4" strokeWidth={1.9} />
          </button>
        </div>
      </nav>
    </div>
  );
}
