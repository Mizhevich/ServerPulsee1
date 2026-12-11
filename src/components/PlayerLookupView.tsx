import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Bookmark,
  ExternalLink,
  Search,
  Server,
  ShieldAlert,
  ShieldCheck,
  User,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import type { PlayerLookupResult } from '../types/tracker.ts';
import {
  CopyValueButton,
  formatDateTimeRu,
  formatDurationRu,
  formatRelativeTimeRu,
  isSafeHttpOrSteamUrl,
} from './Formatters.tsx';

interface PlayerLookupViewProps {
  onWatchAdded: () => void;
  initialQuery?: string;
  isAuthenticated?: boolean;
  telegramLinked?: boolean;
  onRecordCloudLookup?: (result: PlayerLookupResult) => Promise<void>;
  onAddCloudWatch?: (result: PlayerLookupResult) => Promise<void>;
  onSaveCloudServer?: (srv: { ip: string; port: number; name: string; game: string }) => Promise<void>;
  onRequireAuth?: () => void;
}

const EXAMPLE_QUERIES = [
  { label: 'Magic Rust (серверы Rust)', value: 'Magic Rust' },
  { label: 'bernice (игрок Rust)', value: 'bernice' },
  { label: 'Gabe Newell (Steam URL)', value: 'https://steamcommunity.com/id/gabelogannewell' },
];

export function PlayerLookupView({
  onWatchAdded: _onWatchAdded,
  initialQuery = '',
  isAuthenticated = false,
  telegramLinked = false,
  onRecordCloudLookup,
  onAddCloudWatch,
  onSaveCloudServer,
  onRequireAuth,
}: PlayerLookupViewProps) {
  const { isAdmin, adminToken } = useAuth();
  const [query, setQuery] = useState(initialQuery);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<PlayerLookupResult | null>(null);
  const [watchNotice, setWatchNotice] = useState<string | null>(null);
  const [watchingLoading, setWatchingLoading] = useState(false);
  const [savedServerKeys, setSavedServerKeys] = useState<Record<string, boolean>>({});

  const runSearch = useCallback(
    async (targetQuery: string) => {
      const trimmed = targetQuery.trim();
      if (!trimmed) return;
      setLoading(true);
      setError(null);
      setWatchNotice(null);

      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (isAdmin && adminToken) {
          headers['x-admin-token'] = adminToken;
        }
        const res = await fetch('/api/lookup', {
          method: 'POST',
          headers,
          body: JSON.stringify({ query: trimmed }),
        });
        const data = (await res.json()) as PlayerLookupResult & { error?: string };
        if (!res.ok) {
          throw new Error(data.error ?? 'Ошибка выполнения запроса');
        }
        setResult(data);
        if (isAuthenticated && onRecordCloudLookup) {
          void onRecordCloudLookup(data).catch(() => {});
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Не удалось выполнить поиск');
      } finally {
        setLoading(false);
      }
    },
    [adminToken, isAdmin, isAuthenticated, onRecordCloudLookup]
  );

  useEffect(() => {
    if (initialQuery.trim()) {
      void runSearch(initialQuery);
    }
  }, [initialQuery, runSearch]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runSearch(query);
  };

  const handleAddWatch = async () => {
    if (!result) return;
    if (!isAuthenticated || !onAddCloudWatch) {
      setWatchNotice('Войдите в аккаунт во вкладке «Аккаунт», чтобы сохранять игроков и получать уведомления');
      onRequireAuth?.();
      return;
    }
    setWatchingLoading(true);
    setWatchNotice(null);
    try {
      await onAddCloudWatch(result);
      setWatchNotice(
        telegramLinked
          ? 'Игрок добавлен в наблюдение и синхронизирован с Telegram-ботом (/watchlist).'
          : 'Игрок сохранён в аккаунте. Чтобы видеть его в Telegram-боте (/watchlist), привяжите Telegram во вкладке «Аккаунт».'
      );
    } catch (err) {
      setWatchNotice(err instanceof Error ? err.message : 'Ошибка');
    } finally {
      setWatchingLoading(false);
    }
  };

  const handleBookmarkServer = async (srv: {
    ip: string;
    port: number;
    name: string;
    game: string;
  }) => {
    if (!onSaveCloudServer) return;
    const key = `${srv.ip}:${srv.port}`;
    await onSaveCloudServer(srv);
    setSavedServerKeys((prev) => ({ ...prev, [key]: true }));
  };

  return (
    <div className="space-y-8">
      {/* Search Bar Section */}
      <section className="bg-slate-900/70 border border-slate-800 rounded-xl p-6">
        <div className="max-w-3xl">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-100 text-balance">
            Поиск игрока и игрового сервера
          </h1>
          <p className="mt-1.5 text-sm text-slate-400">
            Введите ссылку на профиль Steam, SteamID64, STEAM_0:X:Y, [U:1:X], никнейм или адрес
            сервера IP:Port — система покажет статус, сервер (включая Rust) и историю сессий.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="https://steamcommunity.com/id/... или 7656119... или ник или 185.x.x.x:28015"
              className="w-full h-11 pl-10 pr-4 bg-slate-950 border border-slate-800 rounded-lg text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-sky-500 transition-colors"
            />
          </div>
          <button
            type="submit"
            disabled={loading || !query.trim()}
            className="h-11 px-6 bg-sky-600 hover:bg-sky-500 disabled:bg-slate-800 disabled:text-slate-500 text-white text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {loading ? 'Поиск...' : 'Найти игрока'}
          </button>
        </form>

        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-slate-400">
          <span>Быстрая проверка:</span>
          {EXAMPLE_QUERIES.map((ex) => (
            <button
              key={ex.value}
              type="button"
              onClick={() => {
                setQuery(ex.value);
                void runSearch(ex.value);
              }}
              className="text-sky-400 hover:text-sky-300 hover:underline transition-colors cursor-pointer whitespace-nowrap"
            >
              {ex.label}
            </button>
          ))}
        </div>
      </section>

      {error && (
        <div className="bg-red-950/40 border border-red-900/70 rounded-xl p-4 flex items-start gap-3 text-sm text-red-200">
          <AlertTriangle className="w-4 h-4 text-red-400 mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading && (
        <div className="bg-slate-900/50 border border-slate-800 rounded-xl p-6 space-y-4 animate-pulse">
          <div className="flex items-center gap-4">
            <div className="w-16 h-16 rounded-lg bg-slate-800" />
            <div className="space-y-2 flex-1">
              <div className="h-5 w-48 bg-slate-800 rounded" />
              <div className="h-4 w-72 bg-slate-800 rounded" />
            </div>
          </div>
          <div className="h-10 bg-slate-800 rounded" />
          <div className="h-10 bg-slate-800 rounded" />
        </div>
      )}

      {!loading && !result && !error && (
        <section className="bg-slate-900/40 border border-slate-800 rounded-xl p-8 text-center">
          <p className="text-sm text-slate-300 font-medium">
            Отправьте запрос выше, чтобы получить сводку по серверу и времени онлайна
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Поддерживаются ссылки Steam, SteamID всех форматов, ники игроков и прямые IP:Port
            серверов.
          </p>
        </section>
      )}

      {!loading && result && (
        <div className="space-y-6">
          {/* Warnings */}
          {result.warnings.length > 0 && (
            <div className="bg-amber-950/30 border border-amber-900/60 rounded-xl px-4 py-3 text-xs text-amber-200 space-y-1">
              {result.warnings.map((w, idx) => (
                <div key={idx} className="flex items-start gap-2">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-400 mt-0.5 shrink-0" />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}

          {/* Steam Profiles Matched by Nickname */}
          {result.steamCandidates && result.steamCandidates.length > 1 && (
            <section className="bg-slate-900/70 border border-slate-800 rounded-xl overflow-hidden">
              <div className="px-5 py-3 border-b border-slate-800 flex items-center justify-between gap-3 flex-wrap">
                <div>
                  <h3 className="text-sm font-semibold text-slate-100">
                    Профили Steam по нику «{result.query}» ({result.steamCandidates.length})
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Нажмите на нужный профиль, чтобы открыть его точный SteamID64, историю ников и
                    серверы
                  </p>
                </div>
              </div>
              <div className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {result.steamCandidates.slice(0, 9).map((cand) => {
                  const isSelected = result.steam?.steamId64 === cand.steamId64;
                  return (
                    <button
                      key={cand.steamId64}
                      type="button"
                      onClick={() => {
                        setQuery(cand.steamId64);
                        void runSearch(cand.steamId64);
                      }}
                      className={`text-left p-3 rounded-lg border transition-colors flex items-center gap-3 cursor-pointer ${
                        isSelected
                          ? 'bg-sky-950/40 border-sky-500/50'
                          : 'bg-slate-950/70 border-slate-800 hover:border-slate-700 hover:bg-slate-900'
                      }`}
                    >
                      {cand.avatarUrl ? (
                        <img
                          src={cand.avatarUrl}
                          alt={cand.nickname}
                          referrerPolicy="no-referrer"
                          className="w-10 h-10 rounded-md object-cover border border-slate-800 shrink-0"
                        />
                      ) : (
                        <div className="w-10 h-10 rounded-md bg-slate-800 flex items-center justify-center shrink-0">
                          <User className="w-4 h-4 text-slate-400" />
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-semibold text-slate-100 truncate">
                            {cand.nickname}
                          </span>
                          {cand.steamLevel !== null && (
                            <span className="text-[10px] font-mono text-slate-400 shrink-0">
                              LVL {cand.steamLevel}
                            </span>
                          )}
                        </div>
                        {cand.inGameName ? (
                          <div className="text-[11px] text-emerald-400 truncate mt-0.5">
                            В игре: {cand.inGameName}
                          </div>
                        ) : cand.location ? (
                          <div className="text-[11px] text-slate-400 truncate mt-0.5">
                            {cand.location}
                          </div>
                        ) : (
                          <div className="text-[11px] text-slate-500 font-mono truncate mt-0.5">
                            {cand.steamId64}
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* Primary Steam Profile & Active Server Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
            {/* Steam Identity */}
            <div className="lg:col-span-7 bg-slate-900/70 border border-slate-800 rounded-xl p-6 flex flex-col justify-between">
              <div>
                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-center gap-4 min-w-0">
                    {result.steam?.avatarUrl ? (
                      <img
                        src={result.steam.avatarUrl}
                        alt={result.steam.nickname}
                        referrerPolicy="no-referrer"
                        className="w-16 h-16 rounded-lg object-cover border border-slate-800 shrink-0"
                      />
                    ) : (
                      <div className="w-16 h-16 rounded-lg bg-slate-800 border border-slate-700 flex items-center justify-center shrink-0">
                        <User className="w-7 h-7 text-slate-400" />
                      </div>
                    )}

                    <div className="min-w-0">
                      <div className="flex items-center gap-2.5 flex-wrap">
                        <h2 className="text-xl font-semibold text-slate-100 truncate">
                          {result.steam?.nickname ??
                            result.a2sLiveServer?.name ??
                            result.parsed.nickname ??
                            result.query}
                        </h2>
                        {result.steam && (
                          <span
                            className={`text-xs font-medium ${
                              result.steam.onlineState === 'in_game' ||
                              result.steam.onlineState === 'online'
                                ? 'text-emerald-400'
                                : 'text-slate-400'
                            }`}
                          >
                            {result.steam.onlineStateLabel}
                          </span>
                        )}
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400">
                        {result.steam ? (
                          <>
                            <span>
                              Профиль:{' '}
                              {result.steam.privacyState === 'public'
                                ? 'открытый'
                                : result.steam.privacyState === 'private'
                                  ? 'скрытый'
                                  : result.steam.privacyState === 'friends_only'
                                    ? 'для друзей'
                                    : 'неизвестно'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>
                              Последний выход: {formatDateTimeRu(result.steam.lastLogoff)}
                            </span>
                            {result.steam.steamLevel !== null && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>Уровень Steam: {result.steam.steamLevel}</span>
                              </>
                            )}
                            {result.steam.countryCode && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>Страна: {result.steam.countryCode}</span>
                              </>
                            )}
                          </>
                        ) : (
                          <span>Запрос: {result.query}</span>
                        )}
                      </div>
                      {result.steam?.richPresence && (
                        <div className="mt-1 text-xs text-sky-400">
                          Статус в игре: {result.steam.richPresence}
                        </div>
                      )}
                      {result.steam && result.steam.aliasHistory.length > 0 && (
                        <div className="mt-1.5 text-xs text-slate-400">
                          Прошлые ники:{' '}
                          <span className="text-slate-200">
                            {result.steam.aliasHistory
                              .slice(0, 6)
                              .map((a) => a.name)
                              .join(', ')}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleAddWatch}
                    disabled={watchingLoading}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 hover:text-white bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Bell className="w-3.5 h-3.5 text-sky-400" />
                    <span>{watchingLoading ? 'Сохранение...' : 'Отслеживать'}</span>
                  </button>
                </div>

                {watchNotice && (
                  <p className="mt-3 text-xs text-emerald-400">{watchNotice}</p>
                )}

                {/* SteamID Identifiers */}
                {(result.steam || result.parsed.steamId64) && (
                  <div className="mt-5 pt-4 border-t border-slate-800 flex flex-wrap items-center gap-2">
                    <CopyValueButton
                      value={result.steam?.steamId64 ?? result.parsed.steamId64 ?? ''}
                      label={`ID64: ${result.steam?.steamId64 ?? result.parsed.steamId64}`}
                    />
                    {(result.steam?.steamId2 ?? result.parsed.steamId2) && (
                      <CopyValueButton
                        value={result.steam?.steamId2 ?? result.parsed.steamId2 ?? ''}
                      />
                    )}
                    {(result.steam?.steamId3 ?? result.parsed.steamId3) && (
                      <CopyValueButton
                        value={result.steam?.steamId3 ?? result.parsed.steamId3 ?? ''}
                      />
                    )}
                    {result.steam?.profileUrl &&
                      isSafeHttpOrSteamUrl(result.steam.profileUrl) && (
                        <a
                          href={result.steam.profileUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-sky-400 hover:text-sky-300 ml-auto whitespace-nowrap"
                        >
                          <span>Профиль Steam</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                  </div>
                )}
              </div>

              {/* Bans & Recent Games Footer */}
              {result.steam && (
                <div className="mt-4 pt-4 border-t border-slate-800 flex flex-wrap items-center justify-between gap-4 text-xs">
                  <div className="flex items-center gap-2">
                    {result.steam.vacBanned || result.steam.numberOfGameBans > 0 ? (
                      <span className="inline-flex items-center gap-1.5 text-red-400 font-medium">
                        <ShieldAlert className="w-4 h-4" />
                        VAC: {result.steam.numberOfVacBans} · Game-баны:{' '}
                        {result.steam.numberOfGameBans}
                        {result.steam.daysSinceLastBan !== null
                          ? ` (${result.steam.daysSinceLastBan} дн. назад)`
                          : ''}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-emerald-400">
                        <ShieldCheck className="w-4 h-4" />
                        VAC и Game-банов не обнаружено
                      </span>
                    )}
                  </div>

                  {(result.steam.recentGames.length > 0 ||
                    result.steam.topOwnedGames.length > 0 ||
                    result.steam.friendsCount !== null) && (
                    <div className="text-slate-400 truncate max-w-md">
                      {result.steam.friendsCount !== null
                        ? `Друзей: ${result.steam.friendsCount} · `
                        : ''}
                      {result.steam.recentGames.length > 0
                        ? `Недавние: ${result.steam.recentGames
                            .slice(0, 2)
                            .map((g) => `${g.name} (${Math.round(g.playtime2WeeksMinutes / 60)}ч)`)
                            .join(', ')}`
                        : `Топ игр: ${result.steam.topOwnedGames
                            .slice(0, 3)
                            .map((g) => `${g.name} (${Math.round(g.playtimeForeverMinutes / 60)}ч)`)
                            .join(', ')}`}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Current Server Verdict */}
            <div className="lg:col-span-5 bg-slate-900/70 border border-slate-800 rounded-xl p-6 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-slate-400">
                    Текущий игровой сервер
                  </span>
                  {result.currentServer ? (
                    <span className="text-xs font-medium text-emerald-400">
                      Онлайн сейчас
                    </span>
                  ) : (
                    <span className="text-xs font-medium text-slate-500">
                      Не на сервере
                    </span>
                  )}
                </div>

                {result.currentServer ? (
                  <div className="mt-3 space-y-3">
                    <h3 className="text-lg font-semibold text-slate-100 leading-snug">
                      {result.currentServer.serverName}
                    </h3>
                    <div className="grid grid-cols-2 gap-y-2 gap-x-4 text-xs">
                      <div>
                        <div className="text-slate-500">Игра / Карта</div>
                        <div className="text-slate-200 mt-0.5 truncate">
                          {result.currentServer.game}
                          {result.currentServer.map ? ` · ${result.currentServer.map}` : ''}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-500">Игроков на сервере</div>
                        <div className="text-slate-200 font-mono tabular-nums mt-0.5">
                          {result.currentServer.playersOnline !== null &&
                          result.currentServer.maxPlayers !== null
                            ? `${result.currentServer.playersOnline} / ${result.currentServer.maxPlayers}`
                            : '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-500">Время в сессии</div>
                        <div className="text-slate-200 font-mono tabular-nums mt-0.5">
                          {formatDurationRu(result.currentServer.sessionDurationSeconds)}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-500">Источник</div>
                        <div className="text-slate-200 mt-0.5">
                          {result.currentServer.sourceLabel}
                        </div>
                      </div>
                    </div>

                    {result.serverGeo && (result.serverGeo.country || result.serverGeo.isp) && (
                      <div className="text-xs text-slate-400">
                        Локация сервера:{' '}
                        <span className="text-slate-200">
                          {result.serverGeo.country ?? '—'}
                          {result.serverGeo.city ? `, ${result.serverGeo.city}` : ''}
                          {result.serverGeo.isp ? ` · ${result.serverGeo.isp}` : ''}
                        </span>
                      </div>
                    )}

                    {result.currentServer.ip && result.currentServer.port && (
                      <div className="pt-3 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2">
                        <CopyValueButton
                          value={`${result.currentServer.ip}:${result.currentServer.port}`}
                        />
                        <div className="flex items-center gap-2">
                          {isAuthenticated && onSaveCloudServer && (
                            <button
                              type="button"
                              onClick={() =>
                                void handleBookmarkServer({
                                  ip: result.currentServer!.ip!,
                                  port: result.currentServer!.port!,
                                  name: result.currentServer!.serverName,
                                  game: result.currentServer!.game,
                                })
                              }
                              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                            >
                              <Bookmark className="w-3.5 h-3.5 text-sky-400" />
                              <span>
                                {savedServerKeys[
                                  `${result.currentServer.ip}:${result.currentServer.port}`
                                ]
                                  ? 'Сохранено'
                                  : 'В избранное'}
                              </span>
                            </button>
                          )}
                          {isSafeHttpOrSteamUrl(result.currentServer.connectUrl) && (
                            <a
                              href={result.currentServer.connectUrl ?? '#'}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg transition-colors whitespace-nowrap shrink-0"
                            >
                              <Server className="w-3.5 h-3.5" />
                              <span>Подключиться</span>
                            </a>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="mt-4 text-sm text-slate-400 space-y-2">
                    <p>
                      В данный момент активная игровая сессия не зафиксирована.
                    </p>
                    {result.sessions[0] && (
                      <p className="text-xs text-slate-300">
                        Последний известный сервер:{' '}
                        <span className="font-medium text-white">
                          {result.sessions[0].serverName}
                        </span>{' '}
                        ({formatRelativeTimeRu(result.sessions[0].lastSeen)})
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* Extra Game-Specific APIs (FACEIT / OpenDota / CFTools) */}
              {(result.faceit || result.opendota || result.cftools) && (
                <div className="mt-4 pt-4 border-t border-slate-800 space-y-2 text-xs">
                  {result.faceit && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-400">
                        FACEIT CS2: <span className="text-slate-200">{result.faceit.nickname}</span>
                        {result.faceit.elo !== null
                          ? ` · ${result.faceit.elo} ELO (Ур. ${result.faceit.level ?? '—'})`
                          : ''}
                      </span>
                      {isSafeHttpOrSteamUrl(result.faceit.url) && (
                        <a
                          href={result.faceit.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-sky-400 hover:underline whitespace-nowrap"
                        >
                          Профиль
                        </a>
                      )}
                    </div>
                  )}
                  {result.opendota && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-400">
                        OpenDota:{' '}
                        <span className="text-slate-200">
                          {result.opendota.lastMatchAt
                            ? `матч ${formatRelativeTimeRu(result.opendota.lastMatchAt)} (${
                                result.opendota.clusterRegion ?? 'Valve'
                              })`
                            : 'профиль найден'}
                        </span>
                      </span>
                      {isSafeHttpOrSteamUrl(result.opendota.url) && (
                        <a
                          href={result.opendota.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-sky-400 hover:underline whitespace-nowrap"
                        >
                          OpenDota
                        </a>
                      )}
                    </div>
                  )}
                  {result.cftools && (
                    <div className="text-slate-400">
                      CFTools DayZ ID:{' '}
                      <span className="font-mono text-slate-200">{result.cftools.cftoolsId}</span>
                    </div>
                  )}
                  {result.minecraft?.profile && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-400">
                        Minecraft Mojang:{' '}
                        <span className="text-slate-200">{result.minecraft.profile.username}</span>
                      </span>
                      <span className="font-mono text-slate-400 truncate max-w-[160px]">
                        {result.minecraft.profile.uuid}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Server History Table */}
          <section className="bg-slate-900/70 border border-slate-800 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between gap-4">
              <div>
                <h3 className="text-base font-semibold text-slate-100">
                  История серверов и сессий
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Обнаруженные активные и прошлые игровые сессии игрока
                </p>
              </div>
              <span className="text-xs font-mono text-slate-400 tabular-nums">
                {result.sessions.length} записей
              </span>
            </div>

            {result.sessions.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-400">
                Серверные сессии по данному запросу не найдены. Если профиль Steam скрыт или игрок
                сейчас на приватном сервере, добавьте нужный сервер во вкладке «Мониторинг серверов»
                по IP:Port.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 text-xs font-medium text-slate-400 bg-slate-950/50">
                      <th className="py-3 px-4">Сервер / Матч</th>
                      <th className="py-3 px-4">Игра и карта</th>
                      <th className="py-3 px-4">Совпавший ник</th>
                      <th className="py-3 px-4">Статус</th>
                      <th className="py-3 px-4">Последний онлайн</th>
                      <th className="py-3 px-4">Источник</th>
                      <th className="py-3 px-4 text-right">Адрес</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80 text-xs">
                    {result.sessions.map((s) => (
                      <tr key={s.id} className="hover:bg-slate-800/30 transition-colors">
                        <td className="py-3 px-4 font-medium text-slate-100 max-w-[280px]">
                          <div className="truncate" title={s.serverName}>
                            {s.serverName}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-slate-300 whitespace-nowrap">
                          {s.game}
                          {s.map ? ` · ${s.map}` : ''}
                        </td>
                        <td className="py-3 px-4 text-slate-300 whitespace-nowrap">
                          {s.matchedNickname}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          {s.isOnlineNow ? (
                            <span className="text-emerald-400 font-medium">На сервере</span>
                          ) : (
                            <span className="text-slate-400">Офлайн</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-slate-300 font-mono tabular-nums whitespace-nowrap">
                          <div>{formatDateTimeRu(s.lastSeen)}</div>
                          <div className="text-[11px] text-slate-500">
                            {formatRelativeTimeRu(s.lastSeen)}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-slate-400 whitespace-nowrap">
                          {s.sourceLabel}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                          <div className="inline-flex items-center gap-2 justify-end">
                            {s.ip && s.port ? (
                              <CopyValueButton value={`${s.ip}:${s.port}`} />
                            ) : (
                              <span className="text-slate-500">—</span>
                            )}
                            {isSafeHttpOrSteamUrl(s.externalUrl) && (
                              <a
                                href={s.externalUrl ?? '#'}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-sky-400 hover:text-sky-300"
                                title="Открыть источник"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                              </a>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Matched Rust Servers (when query matches Rust server names) */}
          {result.matchedRustServers && result.matchedRustServers.length > 0 && (
            <section className="bg-slate-900/70 border border-slate-800 rounded-xl overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between gap-4">
                <div>
                  <h3 className="text-base font-semibold text-slate-100">
                    Найденные серверы Rust ({result.matchedRustServers.length})
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Сортировка по текущему онлайну · Нажмите «Игроки онлайн» для просмотра списка
                    игроков
                  </p>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 text-xs font-medium text-slate-400 bg-slate-950/50">
                      <th className="py-3 px-4">Сервер Rust</th>
                      <th className="py-3 px-4">Страна</th>
                      <th className="py-3 px-4 text-right">Онлайн</th>
                      <th className="py-3 px-4">Подключение (F1)</th>
                      <th className="py-3 px-4 text-right">Опрос</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80 text-xs">
                    {result.matchedRustServers.map((srv) => (
                      <tr key={srv.id} className="hover:bg-slate-800/30">
                        <td className="py-3 px-4 font-medium text-slate-100 max-w-[300px]">
                          <div className="truncate" title={srv.name}>
                            {srv.name}
                          </div>
                          {(srv.map || srv.rate || srv.fps) && (
                            <div className="text-[11px] text-slate-500">
                              {[srv.map, srv.rate ? `Рейт ${srv.rate}` : null, srv.fps ? `${srv.fps} FPS` : null]
                                .filter(Boolean)
                                .join(' · ')}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-slate-300 font-mono">
                          {srv.country ?? '—'}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200 whitespace-nowrap">
                          {srv.players}/{srv.maxPlayers}
                        </td>
                        <td className="py-3 px-4 font-mono">
                          <CopyValueButton value={`client.connect ${srv.ip}:${srv.gamePort}`} />
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5 justify-end">
                            {isAuthenticated && onSaveCloudServer && (
                              <button
                                type="button"
                                onClick={() =>
                                  void handleBookmarkServer({
                                    ip: srv.ip,
                                    port: srv.queryPort,
                                    name: srv.name,
                                    game: srv.game,
                                  })
                                }
                                className="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded text-xs cursor-pointer"
                                title="Сохранить в личном кабинете"
                              >
                                {savedServerKeys[`${srv.ip}:${srv.queryPort}`] ? '✓' : '★'}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                const addr = `${srv.ip}:${srv.queryPort}`;
                                setQuery(addr);
                                void runSearch(addr);
                              }}
                              className="px-2.5 py-1 bg-sky-600/20 hover:bg-sky-600/30 border border-sky-500/40 text-sky-300 rounded text-xs cursor-pointer"
                            >
                              Игроки онлайн
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Live Server Roster */}
          {result.a2sLiveServer && (
            <section className="bg-slate-900/70 border border-slate-800 rounded-xl overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h3 className="text-base font-semibold text-slate-100">
                    Игроки онлайн на сервере
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5 font-mono">
                    {result.a2sLiveServer.ip}:{result.a2sLiveServer.gamePort ?? result.a2sLiveServer.port}{' '}
                    · Карта {result.a2sLiveServer.map} · Пинг {result.a2sLiveServer.pingMs} мс
                    {result.a2sLiveServer.wipeAt
                      ? ` · Вайп ${formatDateTimeRu(result.a2sLiveServer.wipeAt)}`
                      : ''}
                  </p>
                </div>
                <span className="text-xs font-mono text-slate-300 tabular-nums">
                  {result.a2sLiveServer.players} / {result.a2sLiveServer.maxPlayers} игроков
                  {result.a2sLiveServer.queuePlayers
                    ? ` (очередь: ${result.a2sLiveServer.queuePlayers})`
                    : ''}
                </span>
              </div>

              {result.a2sLiveServer.playerList.length === 0 ? (
                <div className="p-6 text-xs text-slate-400">
                  Сервер в сети, но скрыл список игроков или сейчас пуст.
                </div>
              ) : (
                <div className="overflow-x-auto max-h-80 overflow-y-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-800 text-xs font-medium text-slate-400 bg-slate-950/50">
                        <th className="py-2.5 px-4">Никнейм</th>
                        <th className="py-2.5 px-4 text-right">Счёт</th>
                        <th className="py-2.5 px-4 text-right">Время в сессии</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80 text-xs">
                      {result.a2sLiveServer.playerList.map((p, idx) => (
                        <tr key={`${p.index}-${idx}`} className="hover:bg-slate-800/30">
                          <td className="py-2.5 px-4 text-slate-100 font-medium">{p.name}</td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300">
                            {p.score}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300">
                            {formatDurationRu(p.durationSeconds)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {/* Admin-only API Diagnostics for this lookup */}
          {isAdmin && result.sources && result.sources.length > 0 && (
            <section className="bg-slate-900/80 border border-amber-500/40 rounded-xl overflow-hidden">
              <div className="px-6 py-3.5 border-b border-slate-800 bg-amber-500/10 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-amber-400" />
                  <h3 className="text-sm font-semibold text-white">
                    Диагностика опрошенных API в этом поиске (Admin)
                  </h3>
                </div>
                <span className="text-xs font-mono text-amber-300">
                  {result.sources.length} источников
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 text-xs font-medium text-slate-400 bg-slate-950/60">
                      <th className="py-2.5 px-4">API / Модуль</th>
                      <th className="py-2.5 px-4">Статус ответа</th>
                      <th className="py-2.5 px-4 text-right">Задержка</th>
                      <th className="py-2.5 px-4">Результат и детали</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80 text-xs">
                    {result.sources.map((src, idx) => (
                      <tr key={`${src.id}_${idx}`} className="hover:bg-slate-800/30">
                        <td className="py-2.5 px-4 font-medium text-slate-100 whitespace-nowrap">
                          {src.name}
                        </td>
                        <td className="py-2.5 px-4 whitespace-nowrap">
                          {src.status === 'ok' ? (
                            <span className="text-emerald-400 font-medium">● Данные получены</span>
                          ) : src.status === 'partial' ? (
                            <span className="text-sky-400 font-medium">◐ Частичные данные</span>
                          ) : src.status === 'not_found' ? (
                            <span className="text-slate-300">○ Проверен (нет совпадений)</span>
                          ) : src.status === 'needs_key' ? (
                            <span className="text-amber-300">– Резервный режим (без ключа)</span>
                          ) : src.status === 'rate_limited' ? (
                            <span className="text-amber-400">⏳ Лимит запросов API</span>
                          ) : (
                            <span className="text-red-400 font-medium">✕ Ошибка</span>
                          )}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                          {src.latencyMs !== null ? `${src.latencyMs} мс` : '—'}
                        </td>
                        <td className="py-2.5 px-4 text-slate-300">{src.summary}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
