import { useEffect, useState } from 'react';
import {
  Bell,
  BellOff,
  Check,
  Copy,
  History,
  Link2,
  LogIn,
  LogOut,
  RefreshCw,
  Save,
  Server,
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
    signInWithGoogle,
    logout,
    saveAccountProfile,
  } = useAuth();

  const [displayName, setDisplayName] = useState('');
  const [steamId64, setSteamId64] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileNotice, setProfileNotice] = useState<string | null>(null);

  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [pairingLoading, setPairingLoading] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [pairingNotice, setPairingNotice] = useState<string | null>(null);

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

  if (!user || !profile) {
    return (
      <div className="max-w-2xl mx-auto space-y-6">
        <section className="bg-slate-900/70 border border-slate-800 rounded-xl p-8">
          <div className="w-12 h-12 rounded-xl bg-sky-600/15 border border-sky-500/30 flex items-center justify-center mb-5">
            <UserCheck className="w-6 h-6 text-sky-400" />
          </div>
          <h1 className="text-2xl font-semibold text-slate-100">
            Создать личный аккаунт ServerPulsee
          </h1>
          <p className="mt-2 text-sm text-slate-400 leading-relaxed">
            Войдите через Google за один клик, чтобы автоматически создать персональный профиль и
            синхронизировать список отслеживаемых игроков, историю проверок и избранные серверы
            Rust между сайтом и Telegram-ботом.
          </p>

          <ul className="mt-5 space-y-2 text-xs text-slate-300">
            <li>• Персональный список наблюдения с пуш-уведомлениями в Telegram</li>
            <li>• Облачная история всех ваших проверок по SteamID, нику и IP</li>
            <li>• Избранные серверы Rust и Valve A2S с быстрым подключением</li>
          </ul>

          {authError && (
            <div className="mt-4 p-3 rounded-lg bg-red-950/40 border border-red-900/70 text-xs text-red-200">
              {authError}
            </div>
          )}

          <button
            type="button"
            disabled={signingIn}
            onClick={() => void signInWithGoogle()}
            className="mt-6 h-11 px-6 bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-sm font-medium rounded-lg inline-flex items-center gap-2.5 transition-colors cursor-pointer"
          >
            <LogIn className="w-4 h-4" />
            <span>{signingIn ? 'Вход...' : 'Создать аккаунт / Войти через Google'}</span>
          </button>
        </section>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {/* Account Overview & Profile Form */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <section className="lg:col-span-7 bg-slate-900/70 border border-slate-800 rounded-xl p-6">
          <div className="flex items-start justify-between gap-4 pb-5 border-b border-slate-800">
            <div className="flex items-center gap-3.5 min-w-0">
              {user.photoURL ? (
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
                <h1 className="text-lg font-semibold text-slate-100 truncate">
                  {profile.displayName}
                </h1>
                <p className="text-xs text-slate-400 truncate">
                  {privateInfo?.email || user.email || 'Google-аккаунт'}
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
