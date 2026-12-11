import { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  BellOff,
  Check,
  Copy,
  History,
  KeyRound,
  Link2,
  LogIn,
  LogOut,
  Megaphone,
  RefreshCw,
  Save,
  Server,
  ShieldCheck,
  Trash2,
  Unlink,
  UserCheck,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import type {
  CloudLookupRecord,
  CloudSavedServer,
  CloudWatchItem,
} from '../hooks/useUserAccountData.ts';
import { CopyValueButton, formatRelativeTimeRu } from './Formatters.tsx';

interface AccountViewProps {
  watchlist: CloudWatchItem[];
  lookups: CloudLookupRecord[];
  savedServers: CloudSavedServer[];
  onToggleWatchTelegram: (item: CloudWatchItem) => Promise<void>;
  onDeleteWatch: (id: string) => Promise<void>;
  onDeleteLookup: (id: string) => Promise<void>;
  onDeleteSavedServer: (id: string) => Promise<void>;
  onLookupQuery: (query: string) => void;
}

export function AccountView({
  watchlist,
  lookups,
  savedServers,
  onToggleWatchTelegram,
  onDeleteWatch,
  onDeleteLookup,
  onDeleteSavedServer,
  onLookupQuery,
}: AccountViewProps) {
  const {
    user,
    authReady,
    signingIn,
    authError,
    profile,
    privateInfo,
    isAdmin,
    adminToken,
    adminBootstrapAvailable,
    signInWithGoogle,
    registerWithPassword,
    loginWithPassword,
    bootstrapAdminAccount,
    loginAsOwner,
    logout,
    saveAccountProfile,
  } = useAuth();

  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [userLoginInput, setUserLoginInput] = useState('');
  const [userPasswordInput, setUserPasswordInput] = useState('');
  const [userDisplayNameInput, setUserDisplayNameInput] = useState('');

  const [ownerLoginInput, setOwnerLoginInput] = useState('Undone');
  const [ownerKeyInput, setOwnerKeyInput] = useState('');
  const [ownerEmailInput, setOwnerEmailInput] = useState('undone655@gmail.com');

  const [displayName, setDisplayName] = useState('');
  const [steamId64, setSteamId64] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileNotice, setProfileNotice] = useState<string | null>(null);

  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [pairingLoading, setPairingLoading] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [pairingNotice, setPairingNotice] = useState<string | null>(null);

  const [adminOverview, setAdminOverview] = useState<{
    totalLookups: number;
    monitoredCount: number;
    sightingsCount: number;
    watchlistCount: number;
    linkedTelegramChats: number;
    botStatus: { running: boolean; username: string | null; mode: string };
    apiIntegrations?: Array<{
      id: string;
      name: string;
      category: string;
      endpoint: string;
      mode: string;
      status: 'active' | 'standby' | 'error';
      latencyMs: number | null;
      details: string;
    }>;
    recentQueries: Array<{
      query: string;
      resolvedNickname: string | null;
      steamId64: string | null;
      serverName: string | null;
      isOnlineNow: boolean;
      queriedAt: string;
      via: 'web' | 'telegram';
    }>;
    globalWatchlist: Array<{
      id: string;
      query: string;
      nickname: string;
      steamId64: string | null;
      chatId: string | null;
      lastServerName: string | null;
    }>;
  } | null>(null);
  const [adminActionBusy, setAdminActionBusy] = useState(false);
  const [testingApis, setTestingApis] = useState(false);
  const [adminActionNotice, setAdminActionNotice] = useState<string | null>(null);
  const [broadcastMessage, setBroadcastMessage] = useState('');

  const loadAdminOverview = useCallback(async () => {
    if (!isAdmin || !adminToken) return;
    try {
      const res = await fetch('/api/admin/overview', {
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'x-admin-token': adminToken,
        },
      });
      if (res.ok) {
        const data = await res.json();
        setAdminOverview(data);
      }
    } catch {
      // Ignore transient network errors
    }
  }, [adminToken, isAdmin]);

  useEffect(() => {
    if (isAdmin && adminToken) {
      void loadAdminOverview();
    } else {
      setAdminOverview(null);
    }
  }, [adminToken, isAdmin, loadAdminOverview]);

  const handleUserPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userLoginInput.trim() || !userPasswordInput) return;
    if (authMode === 'register') {
      await registerWithPassword(
        userLoginInput.trim(),
        userPasswordInput,
        userDisplayNameInput.trim() || undefined
      );
    } else {
      await loginWithPassword(userLoginInput.trim(), userPasswordInput);
    }
  };

  const handleOwnerLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ownerKeyInput.trim()) return;
    if (adminBootstrapAvailable) {
      await bootstrapAdminAccount(
        ownerLoginInput.trim(),
        ownerKeyInput,
        ownerEmailInput.trim() || undefined
      );
    } else {
      await loginAsOwner(ownerLoginInput.trim(), ownerKeyInput);
    }
  };

  const handleAdminPost = async (endpoint: string, label: string, body?: Record<string, unknown>) => {
    if (!adminToken) return;
    setAdminActionBusy(true);
    setAdminActionNotice(null);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
          'x-admin-token': adminToken,
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (res.ok) {
        setAdminActionNotice(label);
        await loadAdminOverview();
      }
    } finally {
      setAdminActionBusy(false);
    }
  };

  const handleAdminDeleteWatch = async (id: string) => {
    if (!adminToken) return;
    setAdminActionBusy(true);
    try {
      const res = await fetch(`/api/admin/watchlist/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'x-admin-token': adminToken,
        },
      });
      if (res.ok) {
        await loadAdminOverview();
      }
    } finally {
      setAdminActionBusy(false);
    }
  };

  const handleTestAllApis = async () => {
    if (!adminToken) return;
    setTestingApis(true);
    setAdminActionNotice(null);
    try {
      const res = await fetch('/api/admin/test-apis', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'x-admin-token': adminToken,
        },
      });
      if (res.ok) {
        const data = (await res.json()) as {
          apiIntegrations?: NonNullable<typeof adminOverview>['apiIntegrations'];
        };
        if (data.apiIntegrations) {
          setAdminOverview((prev) =>
            prev ? { ...prev, apiIntegrations: data.apiIntegrations } : prev
          );
          setAdminActionNotice(
            'Выполнен живой пинг всех подключённых API — задержка и статусы обновлены'
          );
        }
      }
    } finally {
      setTestingApis(false);
    }
  };

  const handleBroadcastSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!broadcastMessage.trim()) return;
    await handleAdminPost(
      '/api/admin/broadcast',
      'Сообщение отправлено всем привязанным чатам Telegram',
      { message: broadcastMessage.trim() }
    );
    setBroadcastMessage('');
  };

  useEffect(() => {
    if (profile) {
      setDisplayName(profile.displayName);
      setSteamId64(profile.steamId64);
    }
  }, [profile]);

  useEffect(() => {
    const syncToken = privateInfo?.telegramLinkToken;
    if (!syncToken) return;
    let active = true;
    void fetch(`/api/telegram/pairing?syncToken=${encodeURIComponent(syncToken)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then(
        async (
          data: {
            linked?: boolean;
            pairingCode?: string | null;
            telegramUsername?: string | null;
          } | null
        ) => {
          if (!active || !data) return;
          if (data.pairingCode) {
            setPairingCode(data.pairingCode);
          } else if (!data.linked) {
            const createRes = await fetch('/api/telegram/pairing', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ syncToken }),
            });
            if (active && createRes.ok) {
              const created = (await createRes.json()) as { pairingCode?: string };
              if (created.pairingCode) setPairingCode(created.pairingCode);
            }
          }
          if (data.linked && profile && !profile.telegramLinked) {
            void saveAccountProfile({
              telegramLinked: true,
              telegramUsername: data.telegramUsername ?? '',
            });
          }
        }
      )
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [privateInfo?.telegramLinkToken, profile, saveAccountProfile]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    setProfileNotice(null);
    try {
      await saveAccountProfile({
        displayName,
        steamId64,
      });
      setProfileNotice('Профиль сохранён в облаке');
    } catch (err) {
      setProfileNotice(err instanceof Error ? err.message : 'Ошибка сохранения');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleGeneratePairing = async () => {
    if (!privateInfo?.telegramLinkToken) return;
    setPairingLoading(true);
    setPairingNotice(null);
    try {
      const res = await fetch('/api/telegram/pairing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ syncToken: privateInfo.telegramLinkToken }),
      });
      const data = (await res.json()) as {
        linked?: boolean;
        pairingCode?: string;
        telegramUsername?: string | null;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error ?? 'Ошибка создания кода');
      if (data.pairingCode) setPairingCode(data.pairingCode);
      if (data.linked) {
        await saveAccountProfile({
          telegramLinked: true,
          telegramUsername: data.telegramUsername ?? '',
        });
        setPairingNotice('Telegram уже привязан к этому аккаунту');
      }
    } catch (err) {
      setPairingNotice(err instanceof Error ? err.message : 'Ошибка генерации кода');
    } finally {
      setPairingLoading(false);
    }
  };

  const handleCheckPairing = async () => {
    if (!privateInfo?.telegramLinkToken) return;
    setPairingLoading(true);
    setPairingNotice(null);
    try {
      const res = await fetch(
        `/api/telegram/pairing?syncToken=${encodeURIComponent(privateInfo.telegramLinkToken)}`
      );
      const data = (await res.json()) as {
        linked?: boolean;
        telegramUsername?: string | null;
      };
      if (data.linked) {
        await saveAccountProfile({
          telegramLinked: true,
          telegramUsername: data.telegramUsername ?? '',
        });
        setPairingNotice('Привязка подтверждена — уведомления активны');
      } else {
        setPairingNotice('Код пока не активирован в Telegram-боте');
      }
    } finally {
      setPairingLoading(false);
    }
  };

  const handleUnlinkTelegram = async () => {
    if (!privateInfo?.telegramLinkToken) return;
    setPairingLoading(true);
    try {
      await fetch('/api/telegram/unlink', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ syncToken: privateInfo.telegramLinkToken }),
      });
      await saveAccountProfile({ telegramLinked: false, telegramUsername: '' });
      setPairingNotice('Telegram отвязан от аккаунта');
    } finally {
      setPairingLoading(false);
    }
  };

  const handleCopyCommand = async () => {
    if (!pairingCode) return;
    await navigator.clipboard.writeText(`/link ${pairingCode}`);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 1800);
  };

  if (!authReady) {
    return (
      <section className="bg-slate-900/70 border border-slate-800 rounded-xl p-8 text-sm text-slate-400">
        Проверка авторизации...
      </section>
    );
  }

  if (!profile) {
    return (
      <div className="max-w-5xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Standard User Login / Registration + Google OAuth */}
        <section className="lg:col-span-7 bg-slate-900/70 border border-slate-800 rounded-xl p-7 space-y-5">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-xl bg-sky-600/15 border border-sky-500/30 flex items-center justify-center shrink-0">
                <UserCheck className="w-5 h-5 text-sky-400" />
              </div>
              <div>
                <h1 className="text-xl font-semibold text-slate-100">Аккаунт ServerPulsee</h1>
                <p className="text-xs text-slate-400">
                  Вход через Google или регистрация по логину и паролю
                </p>
              </div>
            </div>

            <div className="inline-flex rounded-lg bg-slate-950 border border-slate-800 p-1">
              <button
                type="button"
                onClick={() => setAuthMode('login')}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  authMode === 'login'
                    ? 'bg-sky-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Вход
              </button>
              <button
                type="button"
                onClick={() => setAuthMode('register')}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  authMode === 'register'
                    ? 'bg-sky-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Регистрация
              </button>
            </div>
          </div>

          {authError && (
            <div className="p-3 rounded-lg bg-red-950/40 border border-red-900/70 text-xs text-red-200">
              {authError}
            </div>
          )}

          <form onSubmit={handleUserPasswordSubmit} className="space-y-3">
            <div>
              <label className="block text-xs text-slate-400 mb-1">
                {authMode === 'register' ? 'Придумайте логин (латиница / цифры)' : 'Логин или email'}
              </label>
              <input
                type="text"
                required
                value={userLoginInput}
                onChange={(e) => setUserLoginInput(e.target.value)}
                placeholder={authMode === 'register' ? 'например: player_rust' : 'Ваш логин'}
                className="w-full h-10 px-3.5 bg-slate-950 border border-slate-800 rounded-lg text-sm text-slate-100 focus:outline-none focus:border-sky-500"
              />
            </div>

            {authMode === 'register' && (
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  Отображаемый ник (необязательно)
                </label>
                <input
                  type="text"
                  value={userDisplayNameInput}
                  onChange={(e) => setUserDisplayNameInput(e.target.value)}
                  placeholder="Ваш игровой ник"
                  className="w-full h-10 px-3.5 bg-slate-950 border border-slate-800 rounded-lg text-sm text-slate-100 focus:outline-none focus:border-sky-500"
                />
              </div>
            )}

            <div>
              <label className="block text-xs text-slate-400 mb-1">Пароль</label>
              <input
                type="password"
                required
                minLength={6}
                value={userPasswordInput}
                onChange={(e) => setUserPasswordInput(e.target.value)}
                placeholder="Минимум 6 символов"
                className="w-full h-10 px-3.5 bg-slate-950 border border-slate-800 rounded-lg text-sm text-slate-100 focus:outline-none focus:border-sky-500"
              />
            </div>

            <button
              type="submit"
              disabled={signingIn || !userLoginInput.trim() || !userPasswordInput}
              className="w-full h-10 px-5 bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-sm font-medium rounded-lg inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <LogIn className="w-4 h-4" />
              <span>
                {signingIn
                  ? 'Подождите...'
                  : authMode === 'register'
                    ? 'Создать аккаунт по логину и паролю'
                    : 'Войти по логину и паролю'}
              </span>
            </button>
          </form>

          <div className="relative flex items-center py-1">
            <div className="flex-grow border-t border-slate-800" />
            <span className="shrink-0 mx-3 text-[11px] uppercase tracking-wider text-slate-500">
              или через Google
            </span>
            <div className="flex-grow border-t border-slate-800" />
          </div>

          <button
            type="button"
            disabled={signingIn}
            onClick={() => void signInWithGoogle()}
            className="w-full h-10 px-5 bg-slate-800 hover:bg-slate-700 border border-slate-700 disabled:opacity-50 text-slate-100 text-sm font-medium rounded-lg inline-flex items-center justify-center gap-2.5 transition-colors cursor-pointer"
          >
            <LogIn className="w-4 h-4 text-sky-400" />
            <span>{signingIn ? 'Вход...' : 'Войти через Google (почта)'}</span>
          </button>

          <p className="text-[11px] text-slate-500 leading-relaxed">
            Почты <span className="font-mono text-slate-400">undone655@gmail.com</span> и{' '}
            <span className="font-mono text-slate-400">migosasha97@gmail.com</span> автоматически
            получают права администратора при входе через Google.
          </p>
        </section>

        {/* Owner / Admin Setup or Login Card */}
        <section className="lg:col-span-5 bg-slate-900/70 border border-amber-500/30 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-amber-500/15 border border-amber-500/30 flex items-center justify-center shrink-0">
              <KeyRound className="w-4 h-4 text-amber-400" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-100">
                {adminBootstrapAvailable
                  ? 'Создать учётку администратора'
                  : 'Вход администратора'}
              </h2>
              <p className="text-xs text-slate-400">
                {adminBootstrapAvailable
                  ? 'Первичная настройка: задайте свой логин и пароль админа (1 раз)'
                  : 'Доступ к панели управления, статусу всех API и Telegram-боту'}
              </p>
            </div>
          </div>

          <form onSubmit={handleOwnerLoginSubmit} className="space-y-3">
            <div>
              <label className="block text-xs text-slate-400 mb-1">Логин администратора</label>
              <input
                type="text"
                required
                value={ownerLoginInput}
                onChange={(e) => setOwnerLoginInput(e.target.value)}
                placeholder="Undone"
                className="w-full h-10 px-3.5 bg-slate-950 border border-slate-800 rounded-lg text-sm text-slate-100 focus:outline-none focus:border-amber-500"
              />
            </div>

            {adminBootstrapAvailable && (
              <div>
                <label className="block text-xs text-slate-400 mb-1">Почта администратора</label>
                <input
                  type="email"
                  value={ownerEmailInput}
                  onChange={(e) => setOwnerEmailInput(e.target.value)}
                  placeholder="undone655@gmail.com"
                  className="w-full h-10 px-3.5 bg-slate-950 border border-slate-800 rounded-lg text-sm text-slate-100 focus:outline-none focus:border-amber-500"
                />
              </div>
            )}

            <div>
              <label className="block text-xs text-slate-400 mb-1">
                {adminBootstrapAvailable
                  ? 'Задайте пароль администратора (от 8 символов)'
                  : 'Пароль администратора / ADMIN_KEY'}
              </label>
              <input
                type="password"
                required
                minLength={adminBootstrapAvailable ? 8 : 6}
                value={ownerKeyInput}
                onChange={(e) => setOwnerKeyInput(e.target.value)}
                placeholder={
                  adminBootstrapAvailable ? 'Придумайте надёжный пароль...' : 'Ваш пароль админа...'
                }
                className="w-full h-10 px-3.5 bg-slate-950 border border-slate-800 rounded-lg text-sm font-mono text-slate-100 focus:outline-none focus:border-amber-500"
              />
            </div>

            <button
              type="submit"
              disabled={signingIn || !ownerKeyInput.trim()}
              className="w-full h-10 px-4 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-xs font-medium rounded-lg inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <ShieldCheck className="w-4 h-4" />
              <span>
                {signingIn
                  ? 'Проверка...'
                  : adminBootstrapAvailable
                    ? 'Создать админа и войти'
                    : 'Войти как Администратор'}
              </span>
            </button>
          </form>
        </section>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {/* Owner / Admin Control Panel (Visible ONLY to the authenticated owner) */}
      {isAdmin && (
        <section className="bg-slate-900/80 border border-amber-500/40 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-800 bg-amber-500/10 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-lg bg-amber-500/20 border border-amber-500/40 flex items-center justify-center shrink-0">
                <ShieldCheck className="w-5 h-5 text-amber-400" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-white">
                  Панель управления владельца (Admin)
                </h2>
                <p className="text-xs text-amber-200/80">
                  Полный контроль над мониторингом, базой игроков, логами поисков и Telegram-ботом
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={adminActionBusy}
                onClick={() =>
                  void handleAdminPost(
                    '/api/admin/poll-all',
                    'Выполнен принудительный опрос всех серверов и обновление индекса Rust'
                  )
                }
                className="h-9 px-3.5 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Опросить все серверы</span>
              </button>
              <button
                type="button"
                disabled={adminActionBusy}
                onClick={() =>
                  void handleAdminPost(
                    '/api/admin/prune-offline',
                    'Недоступные серверы удалены из базы мониторинга'
                  )
                }
                className="h-9 px-3.5 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5 text-red-400" />
                <span>Удалить мёртвые серверы</span>
              </button>
              <button
                type="button"
                disabled={adminActionBusy}
                onClick={() =>
                  void handleAdminPost(
                    '/api/admin/clear-sightings',
                    'Кэш зафиксированных сессий игроков очищен'
                  )
                }
                className="h-9 px-3.5 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
              >
                <span>Очистить кэш сессий</span>
              </button>
              <button
                type="button"
                disabled={adminActionBusy}
                onClick={() =>
                  void handleAdminPost(
                    '/api/admin/clear-queries',
                    'Глобальный лог поисковых запросов очищен'
                  )
                }
                className="h-9 px-3.5 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
              >
                <span>Очистить лог поисков</span>
              </button>
            </div>
          </div>

          {adminActionNotice && (
            <div className="px-6 py-2.5 bg-emerald-500/10 border-b border-emerald-500/20 text-xs text-emerald-300">
              {adminActionNotice}
            </div>
          )}

          <div className="p-6 space-y-6">
            {/* Global KPIs */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              <div className="p-4 rounded-lg bg-slate-950 border border-slate-800">
                <div className="text-xs text-slate-400">Всего проверок игроков</div>
                <div className="mt-1 text-xl font-mono font-semibold text-white tabular-nums">
                  {adminOverview?.totalLookups ?? 0}
                </div>
              </div>
              <div className="p-4 rounded-lg bg-slate-950 border border-slate-800">
                <div className="text-xs text-slate-400">Серверов в мониторинге</div>
                <div className="mt-1 text-xl font-mono font-semibold text-sky-400 tabular-nums">
                  {adminOverview?.monitoredCount ?? 0}
                </div>
              </div>
              <div className="p-4 rounded-lg bg-slate-950 border border-slate-800">
                <div className="text-xs text-slate-400">Сессий игроков в базе</div>
                <div className="mt-1 text-xl font-mono font-semibold text-emerald-400 tabular-nums">
                  {adminOverview?.sightingsCount ?? 0}
                </div>
              </div>
              <div className="p-4 rounded-lg bg-slate-950 border border-slate-800">
                <div className="text-xs text-slate-400">Привязанных Telegram</div>
                <div className="mt-1 text-xl font-mono font-semibold text-amber-400 tabular-nums">
                  {adminOverview?.linkedTelegramChats ?? 0}
                </div>
              </div>
            </div>

            {/* Connected APIs & Live Status Table (Admin Only) */}
            <div className="border border-slate-800 rounded-xl overflow-hidden bg-slate-950/70">
              <div className="px-5 py-3.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-white">
                    Подключённые API, протоколы и статус интеграций (
                    {adminOverview?.apiIntegrations?.length ?? 0})
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Все источники данных игрока, серверов, геолокации и уведомлений
                  </p>
                </div>
                <button
                  type="button"
                  disabled={testingApis || adminActionBusy}
                  onClick={() => void handleTestAllApis()}
                  className="h-8 px-3.5 bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${testingApis ? 'animate-spin' : ''}`} />
                  <span>
                    {testingApis ? 'Проверка связи с API...' : 'Проверить пинг всех API (Live Ping)'}
                  </span>
                </button>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 text-xs font-medium text-slate-400 bg-slate-950">
                      <th className="py-2.5 px-4">Модуль / API</th>
                      <th className="py-2.5 px-4">Категория</th>
                      <th className="py-2.5 px-4">Хост / Протокол</th>
                      <th className="py-2.5 px-4">Режим работы</th>
                      <th className="py-2.5 px-4">Статус</th>
                      <th className="py-2.5 px-4 text-right">Пинг</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80 text-xs">
                    {(adminOverview?.apiIntegrations ?? []).map((api) => (
                      <tr key={api.id} className="hover:bg-slate-900/60">
                        <td className="py-3 px-4">
                          <div className="font-medium text-slate-100">{api.name}</div>
                          <div className="text-[11px] text-slate-400 mt-0.5">{api.details}</div>
                        </td>
                        <td className="py-3 px-4 text-slate-300 whitespace-nowrap">
                          {api.category}
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-300 whitespace-nowrap">
                          {api.endpoint}
                        </td>
                        <td className="py-3 px-4 text-slate-300 whitespace-nowrap">{api.mode}</td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          {api.status === 'active' ? (
                            <span className="inline-flex items-center gap-1.5 text-emerald-400 font-medium">
                              <span className="w-2 h-2 rounded-full bg-emerald-400" />
                              <span>Активен</span>
                            </span>
                          ) : api.status === 'standby' ? (
                            <span className="inline-flex items-center gap-1.5 text-amber-300 font-medium">
                              <span className="w-2 h-2 rounded-full bg-amber-400" />
                              <span>Резерв / Ожидание</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 text-red-400 font-medium">
                              <span className="w-2 h-2 rounded-full bg-red-400" />
                              <span>Ошибка связи</span>
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200 whitespace-nowrap">
                          {api.latencyMs !== null ? `${api.latencyMs} мс` : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Telegram Bot Broadcast */}
            <form
              onSubmit={handleBroadcastSubmit}
              className="p-4 rounded-lg bg-slate-950 border border-slate-800 flex flex-col sm:flex-row gap-3 items-stretch sm:items-center"
            >
              <div className="flex items-center gap-2 text-xs font-medium text-slate-300 shrink-0">
                <Megaphone className="w-4 h-4 text-amber-400" />
                <span>Рассылка в Telegram-бот:</span>
              </div>
              <input
                type="text"
                maxLength={500}
                value={broadcastMessage}
                onChange={(e) => setBroadcastMessage(e.target.value)}
                placeholder="Текст объявления для всех привязанных пользователей бота..."
                className="flex-1 h-9 px-3 bg-slate-900 border border-slate-800 rounded-lg text-xs text-slate-100 focus:outline-none focus:border-amber-500"
              />
              <button
                type="submit"
                disabled={adminActionBusy || !broadcastMessage.trim()}
                className="h-9 px-4 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-xs font-medium rounded-lg shrink-0 cursor-pointer"
              >
                Отправить всем
              </button>
            </form>

            {/* Two-column: Global Search Log & Global Watchlist */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-7 border border-slate-800 rounded-lg overflow-hidden bg-slate-950/60">
                <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between text-xs font-semibold text-slate-200">
                  <span>Живой лог всех поисков на сайте и в боте</span>
                  <span className="text-slate-500 font-mono">
                    {adminOverview?.recentQueries.length ?? 0} записей
                  </span>
                </div>
                {!adminOverview || adminOverview.recentQueries.length === 0 ? (
                  <div className="p-4 text-xs text-slate-500">Запросов пока нет.</div>
                ) : (
                  <div className="max-h-64 overflow-y-auto divide-y divide-slate-800/70 text-xs">
                    {adminOverview.recentQueries.map((q, idx) => (
                      <div
                        key={`${q.queriedAt}_${idx}`}
                        className="px-4 py-2.5 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={() => onLookupQuery(q.steamId64 || q.query)}
                            className="font-medium text-sky-400 hover:underline truncate block cursor-pointer"
                          >
                            {q.resolvedNickname || q.query}
                          </button>
                          <div className="text-slate-500 truncate">
                            {q.serverName || 'Сервер не найден'} ·{' '}
                            {q.via === 'telegram' ? 'через Telegram' : 'через сайт'}
                          </div>
                        </div>
                        <div className="text-right font-mono text-[11px] text-slate-500 shrink-0">
                          {formatRelativeTimeRu(q.queriedAt)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="lg:col-span-5 border border-slate-800 rounded-lg overflow-hidden bg-slate-950/60">
                <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between text-xs font-semibold text-slate-200">
                  <span>Все отслеживания сервера</span>
                  <span className="text-slate-500 font-mono">
                    {adminOverview?.globalWatchlist.length ?? 0}
                  </span>
                </div>
                {!adminOverview || adminOverview.globalWatchlist.length === 0 ? (
                  <div className="p-4 text-xs text-slate-500">Глобальный список пуст.</div>
                ) : (
                  <div className="max-h-64 overflow-y-auto divide-y divide-slate-800/70 text-xs">
                    {adminOverview.globalWatchlist.map((w) => (
                      <div
                        key={w.id}
                        className="px-4 py-2.5 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="font-medium text-slate-200 truncate">{w.nickname}</div>
                          <div className="text-slate-500 truncate">
                            {w.lastServerName || 'Ожидается'} · Чат: {w.chatId || '—'}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleAdminDeleteWatch(w.id)}
                          className="p-1.5 text-slate-500 hover:text-red-400 cursor-pointer"
                          title="Удалить из глобального наблюдения"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Account Overview & Profile Form */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <section className="lg:col-span-7 bg-slate-900/70 border border-slate-800 rounded-xl p-6">
          <div className="flex items-start justify-between gap-4 pb-5 border-b border-slate-800">
            <div className="flex items-center gap-3.5 min-w-0">
              {user?.photoURL ? (
                <img
                  src={user.photoURL}
                  alt={profile.displayName}
                  referrerPolicy="no-referrer"
                  className="w-12 h-12 rounded-lg object-cover border border-slate-700 shrink-0"
                />
              ) : (
                <div className="w-12 h-12 rounded-lg bg-slate-800 border border-slate-700 flex items-center justify-center shrink-0">
                  <UserCheck className="w-5 h-5 text-sky-400" />
                </div>
              )}
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h1 className="text-lg font-semibold text-slate-100 truncate">
                    {profile.displayName}
                  </h1>
                  {isAdmin && (
                    <span className="px-2 py-0.5 text-[11px] font-semibold bg-amber-500/20 border border-amber-500/40 text-amber-300 rounded">
                      ADMIN
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-400 truncate">
                  {privateInfo?.email || user?.email || 'Аккаунт владельца'}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => void logout()}
              className="px-3 py-1.5 text-xs text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Выйти</span>
            </button>
          </div>

          <form onSubmit={handleSaveProfile} className="mt-5 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">
                  Отображаемый никнейм
                </label>
                <input
                  type="text"
                  required
                  maxLength={60}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full h-10 px-3.5 bg-slate-950 border border-slate-800 rounded-lg text-sm text-slate-100 focus:outline-none focus:border-sky-500"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">
                  Ваш SteamID64 (опционально)
                </label>
                <input
                  type="text"
                  maxLength={32}
                  value={steamId64}
                  onChange={(e) => setSteamId64(e.target.value)}
                  placeholder="7656119..."
                  className="w-full h-10 px-3.5 bg-slate-950 border border-slate-800 rounded-lg text-sm font-mono text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-sky-500"
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-4">
              <div className="text-xs text-emerald-400">{profileNotice ?? ''}</div>
              <button
                type="submit"
                disabled={savingProfile || !displayName.trim()}
                className="h-9 px-4 bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{savingProfile ? 'Сохранение...' : 'Сохранить профиль'}</span>
              </button>
            </div>
          </form>
        </section>

        {/* Telegram Sync Pairing Card */}
        <section className="lg:col-span-5 bg-slate-900/70 border border-slate-800 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-100">Синхронизация с Telegram</h2>
            <span
              className={`text-xs font-medium ${
                profile.telegramLinked ? 'text-emerald-400' : 'text-slate-400'
              }`}
            >
              {profile.telegramLinked ? 'Привязан' : 'Не привязан'}
            </span>
          </div>

          <p className="text-xs text-slate-400 leading-relaxed">
            Отправьте одноразовый код нашему Telegram-боту командой{' '}
            <code className="text-sky-300 font-mono">/link</code>, чтобы получать уведомления о
            входе игроков на сервер.
          </p>

          {profile.telegramLinked ? (
            <div className="p-4 rounded-lg bg-slate-950 border border-slate-800 space-y-3">
              <div className="text-xs text-slate-300">
                Аккаунт привязан к{' '}
                <span className="font-mono text-emerald-400">
                  {profile.telegramUsername || 'Telegram-чату'}
                </span>
              </div>
              <button
                type="button"
                disabled={pairingLoading}
                onClick={() => void handleUnlinkTelegram()}
                className="h-9 px-3.5 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Unlink className="w-3.5 h-3.5 text-red-400" />
                <span>Отвязать Telegram</span>
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {pairingCode ? (
                <div className="p-3.5 rounded-lg bg-slate-950 border border-slate-800 space-y-2.5">
                  <div className="text-xs text-slate-400">Отправьте боту в Telegram:</div>
                  <div className="flex items-center justify-between gap-2">
                    <code className="text-sm font-mono text-sky-300">/link {pairingCode}</code>
                    <button
                      type="button"
                      onClick={() => void handleCopyCommand()}
                      className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs rounded inline-flex items-center gap-1 cursor-pointer"
                    >
                      {copiedCode ? (
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{copiedCode ? 'Скопировано' : 'Копировать'}</span>
                    </button>
                  </div>
                </div>
              ) : null}

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={pairingLoading}
                  onClick={() => void handleGeneratePairing()}
                  className="h-9 px-4 bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  <span>{pairingCode ? 'Обновить код' : 'Получить код привязки'}</span>
                </button>
                {pairingCode && (
                  <button
                    type="button"
                    disabled={pairingLoading}
                    onClick={() => void handleCheckPairing()}
                    className="h-9 px-3.5 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Проверить статус</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {pairingNotice && <p className="text-xs text-sky-300">{pairingNotice}</p>}
        </section>
      </div>

      {/* Personal Watchlist & Saved Servers */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <section className="lg:col-span-6 bg-slate-900/70 border border-slate-800 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">
              Ваш список наблюдения ({watchlist.length})
            </h2>
            <span className="text-xs text-slate-500">Облако + Telegram</span>
          </div>

          {watchlist.length === 0 ? (
            <div className="p-6 text-xs text-slate-400">
              Вы ещё не добавили игроков. Найдите игрока во вкладке «Поиск игрока» и нажмите
              «Отслеживать».
            </div>
          ) : (
            <div className="divide-y divide-slate-800/80">
              {watchlist.map((w) => (
                <div
                  key={w.id}
                  className="px-5 py-3 flex items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onLookupQuery(w.steamId64 || w.query)}
                      className="font-medium text-sky-400 hover:underline truncate block cursor-pointer"
                    >
                      {w.nickname}
                    </button>
                    <div className="text-slate-400 truncate mt-0.5">
                      {w.lastServerName
                        ? `Последний сервер: ${w.lastServerName}`
                        : 'Сервер пока не зафиксирован'}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => void onToggleWatchTelegram(w)}
                      className={`p-1.5 rounded transition-colors cursor-pointer ${
                        w.notifyTelegram
                          ? 'text-emerald-400 hover:bg-slate-800'
                          : 'text-slate-500 hover:bg-slate-800'
                      }`}
                      title={
                        w.notifyTelegram
                          ? 'Уведомления в Telegram включены'
                          : 'Уведомления в Telegram отключены'
                      }
                    >
                      {w.notifyTelegram ? (
                        <Bell className="w-3.5 h-3.5" />
                      ) : (
                        <BellOff className="w-3.5 h-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => void onDeleteWatch(w.id)}
                      className="p-1.5 text-slate-500 hover:text-red-400 transition-colors cursor-pointer"
                      title="Удалить"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="lg:col-span-6 bg-slate-900/70 border border-slate-800 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">
              Избранные серверы Rust / A2S ({savedServers.length})
            </h2>
            <Server className="w-4 h-4 text-slate-500" />
          </div>

          {savedServers.length === 0 ? (
            <div className="p-6 text-xs text-slate-400">
              Добавляйте нужные серверы Rust или A2S в избранное из результатов поиска или
              мониторинга.
            </div>
          ) : (
            <div className="divide-y divide-slate-800/80">
              {savedServers.map((srv) => (
                <div
                  key={srv.id}
                  className="px-5 py-3 flex items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onLookupQuery(`${srv.ip}:${srv.port}`)}
                      className="font-medium text-slate-100 hover:text-sky-400 truncate block text-left cursor-pointer"
                    >
                      {srv.name}
                    </button>
                    <div className="mt-1 flex items-center gap-2">
                      <CopyValueButton value={`${srv.ip}:${srv.port}`} />
                      {srv.game && <span className="text-slate-500">{srv.game}</span>}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void onDeleteSavedServer(srv.id)}
                    className="p-1.5 text-slate-500 hover:text-red-400 transition-colors shrink-0 cursor-pointer"
                    title="Удалить"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Personal Search History */}
      <section className="bg-slate-900/70 border border-slate-800 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <History className="w-4 h-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              История ваших проверок ({lookups.length})
            </h2>
          </div>
          <span className="text-xs text-slate-500">Видна только вам</span>
        </div>

        {lookups.length === 0 ? (
          <div className="p-6 text-xs text-slate-400">
            История появится автоматически после первого поиска игрока или сервера.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-xs font-medium text-slate-400 bg-slate-950/50">
                  <th className="py-2.5 px-4">Запрос / Игрок</th>
                  <th className="py-2.5 px-4">Сервер</th>
                  <th className="py-2.5 px-4">Статус</th>
                  <th className="py-2.5 px-4">Когда</th>
                  <th className="py-2.5 px-4 text-right">Удалить</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80 text-xs">
                {lookups.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-800/30">
                    <td className="py-2.5 px-4">
                      <button
                        type="button"
                        onClick={() => onLookupQuery(item.steamId64 || item.query)}
                        className="font-medium text-sky-400 hover:underline cursor-pointer"
                      >
                        {item.resolvedNickname || item.query}
                      </button>
                      {item.steamId64 && (
                        <div className="text-[11px] font-mono text-slate-500">{item.steamId64}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-slate-300 max-w-[260px] truncate">
                      {item.serverName || '—'}
                      {item.game ? ` · ${item.game}` : ''}
                    </td>
                    <td className="py-2.5 px-4 whitespace-nowrap">
                      {item.isOnlineNow ? (
                        <span className="text-emerald-400 font-medium">Онлайн</span>
                      ) : (
                        <span className="text-slate-400">Офлайн</span>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-slate-400 font-mono whitespace-nowrap">
                      {formatRelativeTimeRu(new Date(item.createdAtMs).toISOString())}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => void onDeleteLookup(item.id)}
                        className="p-1.5 text-slate-500 hover:text-red-400 transition-colors cursor-pointer"
                        title="Удалить запись"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
