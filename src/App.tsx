import { useCallback, useEffect, useState } from 'react';
import { Bot, LogIn, Menu, Search, Server, UserCheck, UserSearch, X } from 'lucide-react';
import type { SystemIntegrationStatus } from './types/tracker.ts';
import { useAuth } from './context/AuthContext.tsx';
import { useUserAccountData } from './hooks/useUserAccountData.ts';
import { AccountView } from './components/AccountView.tsx';
import { PlayerLookupView } from './components/PlayerLookupView.tsx';
import { ServerMonitorView } from './components/ServerMonitorView.tsx';
import { ServerPlayerCheckView } from './components/ServerPlayerCheckView.tsx';
import { TelegramBotView } from './components/TelegramBotView.tsx';

type ActiveTab = 'lookup' | 'server_check' | 'bot' | 'monitor' | 'account';

const NAV_ITEMS: Array<{
  id: ActiveTab;
  label: string;
  breadcrumb: string;
  icon: typeof Search;
}> = [
  { id: 'lookup', label: 'Поиск игрока', breadcrumb: 'Поиск игрока', icon: Search },
  {
    id: 'server_check',
    label: 'Проверка на сервере',
    breadcrumb: 'Проверка игрока на сервере',
    icon: UserSearch,
  },
  { id: 'bot', label: 'Telegram-бот', breadcrumb: 'Telegram-бот', icon: Bot },
  { id: 'monitor', label: 'Мониторинг серверов', breadcrumb: 'Мониторинг серверов', icon: Server },
  { id: 'account', label: 'Аккаунт', breadcrumb: 'Личный кабинет', icon: UserCheck },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('lookup');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [status, setStatus] = useState<SystemIntegrationStatus | null>(null);
  const [queuedLookup, setQueuedLookup] = useState<string>('');
  const [lookupKey, setLookupKey] = useState(0);

  const { profile, isAdmin, signingIn } = useAuth();
  const {
    isAuthenticated,
    watchlist,
    lookups,
    savedServers,
    addCloudWatchItem,
    toggleWatchTelegram,
    removeCloudWatchItem,
    recordCloudLookup,
    deleteCloudLookup,
    saveCloudServer,
    deleteCloudServer,
  } = useUserAccountData();

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/status');
      if (res.ok) {
        const data = (await res.json()) as SystemIntegrationStatus;
        setStatus(data);
      }
    } catch {
      // Ignore transient network errors
    }
  }, []);

  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus]);

  const activeNav = NAV_ITEMS.find((n) => n.id === activeTab) ?? NAV_ITEMS[0];

  const handleJumpToLookup = (query: string) => {
    setQueuedLookup(query);
    setLookupKey((k) => k + 1);
    setActiveTab('lookup');
  };

  return (
    <div className="min-h-screen bg-[#0B1120] text-slate-100 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col border-r border-slate-800/90 bg-slate-950/80 shrink-0">
        <div className="h-16 px-6 flex items-center border-b border-slate-800/90">
          <a
            href="/"
            className="inline-flex items-center gap-2.5 font-display text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            <img
              src="/src/assets/images/serverpulsee_avatar.png"
              alt="ServerPulsee"
              referrerPolicy="no-referrer"
              className="w-7 h-7 rounded-full object-cover border border-sky-500/40"
            />
            <span>ServerPulsee</span>
          </a>
        </div>

        <nav className="flex-1 px-3 py-5 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isActive
                    ? 'bg-slate-800/90 text-white'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-sky-400' : 'text-slate-500'}`} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-800/90 text-xs text-slate-400 space-y-2">
          {isAuthenticated && profile ? (
            <>
              <div className="flex items-center justify-between">
                <span>Наблюдение</span>
                <span className="font-mono tabular-nums text-slate-200">{watchlist.length}</span>
              </div>
              <div className="flex items-center justify-between">
                <span>Избранные серверы</span>
                <span className="font-mono tabular-nums text-slate-200">{savedServers.length}</span>
              </div>
              <div className="flex items-center justify-between">
                <span>История проверок</span>
                <span className="font-mono tabular-nums text-slate-200">{lookups.length}</span>
              </div>
            </>
          ) : (
            <p className="text-slate-500 leading-relaxed">
              Войдите в аккаунт, чтобы сохранять список наблюдения, серверы Rust и историю.
            </p>
          )}
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/70"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative w-64 bg-slate-950 border-r border-slate-800 flex flex-col z-10">
            <div className="h-16 px-5 flex items-center justify-between border-b border-slate-800">
              <span className="font-display text-lg font-bold text-white">ServerPulsee</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-1.5 text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="p-3 space-y-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-slate-800 text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar Contract: Breadcrumb on left, 1 primary action on right */}
        <header className="h-16 px-6 border-b border-slate-800/90 bg-slate-950/60 flex items-center justify-between gap-6 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-2 text-slate-400 hover:text-white"
              aria-label="Открыть меню"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="text-slate-400 hidden sm:inline">ServerPulsee</span>
              <span className="text-slate-600 hidden sm:inline">/</span>
              <span className="font-medium text-slate-100 truncate">{activeNav.breadcrumb}</span>
            </div>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            {profile ? (
              <button
                type="button"
                onClick={() => setActiveTab('account')}
                className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-100 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <UserCheck className="w-3.5 h-3.5 text-sky-400" />
                <span>{profile.displayName}</span>
                {isAdmin && (
                  <span className="px-1.5 py-0.5 text-[10px] font-bold bg-amber-500/20 border border-amber-500/40 text-amber-300 rounded">
                    ADMIN
                  </span>
                )}
              </button>
            ) : (
              <button
                type="button"
                disabled={signingIn}
                onClick={() => setActiveTab('account')}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>{signingIn ? 'Вход...' : 'Войти в аккаунт'}</span>
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-6 lg:p-8 max-w-7xl w-full mx-auto">
          {activeTab === 'lookup' && (
            <PlayerLookupView
              key={lookupKey}
              initialQuery={queuedLookup}
              isAuthenticated={isAuthenticated}
              telegramLinked={Boolean(profile?.telegramLinked)}
              onRecordCloudLookup={recordCloudLookup}
              onAddCloudWatch={addCloudWatchItem}
              onSaveCloudServer={saveCloudServer}
              onRequireAuth={() => setActiveTab('account')}
              onWatchAdded={() => void fetchStatus()}
            />
          )}
          {activeTab === 'server_check' && (
            <ServerPlayerCheckView
              isAuthenticated={isAuthenticated}
              savedServers={savedServers}
              onLookupPlayer={handleJumpToLookup}
              onSaveCloudServer={saveCloudServer}
            />
          )}
          {activeTab === 'bot' && <TelegramBotView status={status} />}
          {activeTab === 'monitor' && (
            <ServerMonitorView
              isAuthenticated={isAuthenticated}
              cloudWatchlist={watchlist}
              onDeleteCloudWatch={removeCloudWatchItem}
              onSaveCloudServer={saveCloudServer}
              onLookupPlayer={handleJumpToLookup}
              onRequireAuth={() => setActiveTab('account')}
              onChanged={() => void fetchStatus()}
            />
          )}
          {activeTab === 'account' && (
            <AccountView
              watchlist={watchlist}
              lookups={lookups}
              savedServers={savedServers}
              onToggleWatchTelegram={toggleWatchTelegram}
              onDeleteWatch={removeCloudWatchItem}
              onDeleteLookup={deleteCloudLookup}
              onDeleteSavedServer={deleteCloudServer}
              onLookupQuery={handleJumpToLookup}
            />
          )}
        </main>
      </div>
    </div>
  );
}
