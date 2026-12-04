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
import { useCallback, useEffect, useState } from 'react';
import type { SystemHealthOverview } from '@/lib/services/health';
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
type SettingsSection = 'health' | 'operations' | 'ai' | 'team' | 'tax';

export function AppShell({
  initialUser,
  initialSendMode,
}: {
  initialUser: UserSessionInfo;
  initialSendMode: SendMode;
}) {
  const router = useRouter();
  const isAdmin = initialUser.role === 'owner';
  const [activeTab, setActiveTab] = useState<TabKey>('messages');
  const [focusReservationId, setFocusReservationId] = useState<number | null>(null);
  const [focusOpsMonth, setFocusOpsMonth] = useState<string | null>(null);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('health');
  const [lang, setLang] = useState<UiLang>(initialUser.uiLang);
  const [sendMode, setSendMode] = useState<SendMode>(initialSendMode);
  const [sseTick, setSseTick] = useState(0);
  const [health, setHealth] = useState<SystemHealthOverview | null>(null);

  const loadHealth = useCallback(async () => {
    try {
      const res = await fetch('/api/health');
      if (res.ok) {
        const data = (await res.json()) as { health: SystemHealthOverview };
        setHealth(data.health || null);
      }
    } catch {
      // ignore transient network glitches
    }
  }, []);

  useEffect(() => {
    void loadHealth();
  }, [loadHealth, sseTick]);

  useEffect(() => {
    const source = new EventSource('/api/events');
    source.onmessage = () => setSseTick((n) => n + 1);
    return () => source.close();
  }, []);

  async function handleSignOut() {
    await fetch('/api/auth/logout', { method: 'POST' });
    router.replace('/login');
    router.refresh();
  }

  function openSettingsAt(sec: SettingsSection) {
    if (!isAdmin) return;
    setSettingsSection(sec);
    setActiveTab('settings');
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
  }> = [
    { key: 'home', label: lang === 'ja' ? 'ホーム' : 'Home', icon: Home },
    { key: 'messages', label: lang === 'ja' ? '受信箱' : 'Inbox', icon: MessageSquare },
    { key: 'ops', label: lang === 'ja' ? '運営' : 'Ops', icon: ClipboardCheck },
    { key: 'pricing', label: lang === 'ja' ? '料金' : 'Price', icon: TrendingUp },
    { key: 'reviews', label: lang === 'ja' ? 'レビュー' : 'Reviews', icon: Star },
    { key: 'reports', label: lang === 'ja' ? '集計' : 'Reports', icon: BarChart3 },
    { key: 'properties', label: lang === 'ja' ? '物件' : 'Units', icon: Building2 },
    {
      key: 'settings',
      label: lang === 'ja' ? '設定' : 'Settings',
      icon: Settings,
      hidden: !isAdmin,
      dot: health ? healthDotColor : undefined,
    },
  ];

  return (
    <div className="h-dvh w-screen overflow-hidden flex flex-col bg-[var(--bg)]" suppressHydrationWarning>
      <main className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
        {activeTab === 'settings' && isAdmin ? (
          <SettingsView
            user={initialUser}
            lang={lang}
            initialSection={settingsSection}
            onLangChange={setLang}
            onSendModeChange={setSendMode}
            onNavigateTab={(tab) => setActiveTab(tab)}
            onSignOut={handleSignOut}
          />
        ) : activeTab === 'properties' ? (
          <PropertiesView user={initialUser} lang={lang} sseTick={sseTick} />
        ) : activeTab === 'pricing' ? (
          <PricingView
            user={initialUser}
            lang={lang}
            sseTick={sseTick}
            onOpenSettings={() => openSettingsAt('operations')}
          />
        ) : activeTab === 'home' ? (
          <HomeView
            user={initialUser}
            lang={lang}
            sseTick={sseTick}
            onViewReservation={(resId) => {
              setFocusReservationId(resId);
              setActiveTab('messages');
            }}
            onViewCleaningSchedule={(targetMonth) => {
              setFocusOpsMonth(targetMonth || 'this');
              setActiveTab('ops');
            }}
            onViewPricing={() => setActiveTab('pricing')}
          />
        ) : activeTab === 'ops' ? (
          <OpsView user={initialUser} lang={lang} sseTick={sseTick} initialMonth={focusOpsMonth} />
        ) : activeTab === 'reviews' ? (
          <ReviewsView user={initialUser} lang={lang} sseTick={sseTick} />
        ) : activeTab === 'reports' ? (
          <ReportsView
            user={initialUser}
            lang={lang}
            sseTick={sseTick}
            onOpenTaxSettings={() => openSettingsAt('tax')}
          />
        ) : (
          <MessagesView
            user={initialUser}
            lang={lang}
            sendMode={sendMode}
            sseTick={sseTick}
            readOnly={sendMode === 'SHADOW_SAFE'}
            initialReservationId={focusReservationId}
          />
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
                  onClick={() => setActiveTab(btn.key)}
                  className="relative flex flex-col items-center justify-center py-0.5 px-1.5 sm:px-3 cursor-pointer transition-colors"
                  style={{ color: active ? 'var(--accent)' : 'var(--text-secondary)' }}
                >
                  <Icon className="w-[19px] h-[19px] sm:w-5 sm:h-5" strokeWidth={1.85} />
                  <span className="text-[10.5px] sm:text-[12px] mt-0.5 font-medium leading-none">{btn.label}</span>
                  {btn.dot && (
                    <span className={`absolute top-0 right-1.5 w-2 h-2 rounded-full ${btn.dot}`} />
                  )}
                </button>
              );
            })}
        </div>

        <div className="hidden sm:flex items-center gap-3">
          {isAdmin && health && (
            <button
              type="button"
              onClick={() => openSettingsAt('health')}
              className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-[12px] font-semibold bg-[var(--surface-2)] border border-[var(--border)] cursor-pointer"
              title="System Health"
            >
              <span className={`w-2 h-2 rounded-full ${healthDotColor}`} />
              <span>{health.errorCount > 0 ? `${health.errorCount} err` : 'OK'}</span>
            </button>
          )}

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
