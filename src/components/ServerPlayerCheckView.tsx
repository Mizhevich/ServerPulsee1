import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookmarkPlus,
  Check,
  Clock,
  ExternalLink,
  Globe,
  History,
  Loader2,
  MapPin,
  Radio,
  RefreshCw,
  Search,
  Server,
  Star,
  UserCheck,
  UserSearch,
  UserX,
  Users,
  Wifi,
} from 'lucide-react';
import type { FreeGameServerItem } from '../types/tracker.ts';
import type { CloudSavedServer } from '../hooks/useUserAccountData.ts';
import {
  CopyValueButton,
  formatDateTimeRu,
  formatDurationRu,
  formatRelativeTimeRu,
} from './Formatters.tsx';

interface ServerPlayerMatchEntry {
  nickname: string;
  isOnline: boolean;
  lastSeenAt: string | null;
  firstSeenAt: string | null;
  sessionDurationSeconds: number | null;
  source: 'a2s_live' | 'gamemonitoring' | 'local_cache';
  sourceLabel: string;
  exactMatch: boolean;
}

interface ServerPlayerCheckResponse {
  status: 'online' | 'offline' | 'not_found';
  checkedAt: string;
  queryNickname: string;
  server: {
    id: string | null;
    name: string;
    ip: string;
    gamePort: number;
    queryPort: number;
    game: string;
    map: string | null;
    players: number | null;
    maxPlayers: number | null;
    pingMs: number | null;
  };
  matchedPlayer: ServerPlayerMatchEntry | null;
  similarMatches: ServerPlayerMatchEntry[];
  rosterSample: Array<{
    nickname: string;
    isOnline: boolean;
    lastSeenAt: string | null;
    sessionDurationSeconds: number | null;
  }>;
  totalRosterChecked: number;
  sourcesUsed: string[];
}

interface SelectedServerTarget {
  id?: string | null;
  name: string;
  ip: string;
  gamePort: number;
  queryPort?: number;
  game: string;
  map?: string | null;
  players?: number | null;
  maxPlayers?: number | null;
  country?: string | null;
}

const GAME_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'rust', label: 'Rust' },
  { id: 'dayz', label: 'DayZ' },
  { id: 'cs2', label: 'CS2' },
  { id: 'garrysmod', label: "Garry's Mod" },
  { id: 'ark', label: 'ARK' },
  { id: 'squad', label: 'Squad' },
];

interface ServerPlayerCheckViewProps {
  isAuthenticated: boolean;
  savedServers: CloudSavedServer[];
  onLookupPlayer: (query: string) => void;
  onSaveCloudServer: (srv: {
    ip: string;
    port: number;
    name: string;
    game: string;
  }) => Promise<void>;
}

export function ServerPlayerCheckView({
  isAuthenticated,
  savedServers,
  onLookupPlayer,
  onSaveCloudServer,
}: ServerPlayerCheckViewProps) {
  const [selectedGame, setSelectedGame] = useState<string>('rust');
  const [serverQuery, setServerQuery] = useState<string>('');
  const [discoveredServers, setDiscoveredServers] = useState<FreeGameServerItem[]>([]);
  const [loadingServers, setLoadingServers] = useState<boolean>(false);
  const [serversError, setServersError] = useState<string | null>(null);

  const [manualMode, setManualMode] = useState<boolean>(false);
  const [manualAddress, setManualAddress] = useState<string>('');
  const [manualName, setManualName] = useState<string>('');

  const [selectedServer, setSelectedServer] = useState<SelectedServerTarget | null>(null);
  const [nickname, setNickname] = useState<string>('');

  const [checking, setChecking] = useState<boolean>(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [result, setResult] = useState<ServerPlayerCheckResponse | null>(null);
  const [rosterFilter, setRosterFilter] = useState<string>('');
  const [savedNotice, setSavedNotice] = useState<boolean>(false);

  const nickInputRef = useRef<HTMLInputElement | null>(null);

  const fetchServers = useCallback(async (game: string, q: string) => {
    setLoadingServers(true);
    setServersError(null);
    try {
      const params = new URLSearchParams();
      params.set('game', game);
      if (q.trim()) params.set('q', q.trim());
      const res = await fetch(`/api/servers/discover?${params.toString()}`);
      const data = (await res.json()) as { servers?: FreeGameServerItem[]; error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Не удалось загрузить каталог серверов');
      }
      const list = data.servers ?? [];
      setDiscoveredServers(list);
    } catch (err) {
      setServersError(err instanceof Error ? err.message : 'Ошибка загрузки серверов');
    } finally {
      setLoadingServers(false);
    }
  }, []);

  useEffect(() => {
    void fetchServers(selectedGame, '');
  }, [selectedGame, fetchServers]);

  const handleSearchServersSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void fetchServers(selectedGame, serverQuery);
  };

  const handleSelectDiscovered = (srv: FreeGameServerItem) => {
    setManualMode(false);
    setSelectedServer({
      id: srv.id,
      name: srv.name,
      ip: srv.ip,
      gamePort: srv.gamePort,
      queryPort: srv.queryPort,
      game: srv.game,
      map: srv.map,
      players: srv.players,
      maxPlayers: srv.maxPlayers,
      country: srv.country,
    });
    setResult(null);
    setCheckError(null);
    setSavedNotice(false);
    setTimeout(() => nickInputRef.current?.focus(), 60);
  };

  const handleSelectSaved = (srv: CloudSavedServer) => {
    setManualMode(false);
    setSelectedServer({
      id: null,
      name: srv.name,
      ip: srv.ip,
      gamePort: srv.port,
      queryPort: srv.port,
      game: srv.game || 'Game Server',
    });
    setResult(null);
    setCheckError(null);
    setSavedNotice(false);
    setTimeout(() => nickInputRef.current?.focus(), 60);
  };

  const handleApplyManualServer = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = manualAddress.trim().replace(/^client\.connect\s+/i, '');
    const match = raw.match(/^([a-zA-Z0-9.-]+):(\d{2,5})$/);
    if (!match) {
      setCheckError('Введите адрес сервера в формате IP:Port, например 185.189.255.14:28015');
      return;
    }
    const ip = match[1];
    const port = Number(match[2]);
    if (!Number.isFinite(port) || port < 1 || port > 65535) {
      setCheckError('Некорректный порт сервера');
      return;
    }
    setCheckError(null);
    setSelectedServer({
      id: null,
      name: manualName.trim() || `${ip}:${port}`,
      ip,
      gamePort: port,
      queryPort: port,
      game: GAME_OPTIONS.find((g) => g.id === selectedGame)?.label ?? 'Game Server',
    });
    setResult(null);
    setSavedNotice(false);
    setTimeout(() => nickInputRef.current?.focus(), 60);
  };

  const runPlayerCheck = useCallback(
    async (targetServer: SelectedServerTarget, targetNick: string) => {
      const trimmedNick = targetNick.trim();
      if (trimmedNick.length < 2) {
        setCheckError('Введите ник игрока (минимум 2 символа).');
        return;
      }
      setChecking(true);
      setCheckError(null);
      try {
        const res = await fetch('/api/servers/check-player', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            serverId: targetServer.id ?? undefined,
            ip: targetServer.ip,
            gamePort: targetServer.gamePort,
            queryPort: targetServer.queryPort ?? targetServer.gamePort,
            serverName: targetServer.name,
            game: targetServer.game,
            nickname: trimmedNick,
          }),
        });
        const data = (await res.json()) as ServerPlayerCheckResponse & { error?: string };
        if (!res.ok) {
          throw new Error(data.error || 'Не удалось проверить игрока на сервере');
        }
        setResult(data);
        setRosterFilter('');
      } catch (err) {
        setCheckError(err instanceof Error ? err.message : 'Ошибка проверки сервера');
      } finally {
        setChecking(false);
      }
    },
    []
  );

  const handleCheckSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedServer) {
      setCheckError('Сначала выберите сервер из списка или укажите IP:Port.');
      return;
    }
    void runPlayerCheck(selectedServer, nickname);
  };

  const handleInspectRosterPlayer = (playerNick: string) => {
    setNickname(playerNick);
    if (selectedServer) {
      void runPlayerCheck(selectedServer, playerNick);
    }
  };

  const handleSaveCurrentServer = async () => {
    if (!selectedServer || !isAuthenticated) return;
    try {
      await onSaveCloudServer({
        ip: selectedServer.ip,
        port: selectedServer.gamePort,
        name: result?.server.name || selectedServer.name,
        game: result?.server.game || selectedServer.game,
      });
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2500);
    } catch {
      // Ignore transient save errors
    }
  };

  const filteredRoster = useMemo(() => {
    if (!result?.rosterSample) return [];
    const q = rosterFilter.trim().toLowerCase();
    if (!q) return result.rosterSample;
    return result.rosterSample.filter((p) => p.nickname.toLowerCase().includes(q));
  }, [result, rosterFilter]);

  const isSelectedSaved = useMemo(() => {
    if (!selectedServer) return false;
    return savedServers.some(
      (s) => s.ip === selectedServer.ip && s.port === selectedServer.gamePort
    );
  }, [savedServers, selectedServer]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-white tracking-tight flex items-center gap-2.5">
            <UserSearch className="w-6 h-6 text-sky-400" />
            <span>Проверка игрока на конкретном сервере</span>
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Выберите сервер, введите ник игрока — сервис проверит прямой онлайн (A2S) и историю
            посещений (когда был в сети последний раз и длительность сессии).
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column: Server Picker */}
        <section className="lg:col-span-5 bg-slate-900/70 border border-slate-800/90 rounded-xl p-4 sm:p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <Server className="w-4 h-4 text-sky-400" />
              <span>1. Выберите сервер</span>
            </h2>
            <button
              type="button"
              onClick={() => setManualMode((v) => !v)}
              className={`text-xs px-2.5 py-1 rounded-md border transition-colors cursor-pointer ${
                manualMode
                  ? 'bg-sky-500/20 border-sky-500/50 text-sky-300'
                  : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              {manualMode ? 'Каталог серверов' : 'Ввести IP:Port вручную'}
            </button>
          </div>

          {/* Saved Servers Quick Chips */}
          {savedServers.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] uppercase tracking-wider text-slate-500 font-medium flex items-center gap-1.5">
                <Star className="w-3 h-3 text-amber-400" />
                <span>Ваши избранные серверы</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {savedServers.map((srv) => {
                  const active =
                    selectedServer?.ip === srv.ip && selectedServer?.gamePort === srv.port;
                  return (
                    <button
                      key={srv.id}
                      type="button"
                      onClick={() => handleSelectSaved(srv)}
                      className={`text-xs px-2.5 py-1.5 rounded-lg border transition-colors cursor-pointer max-w-full truncate ${
                        active
                          ? 'bg-sky-600/25 border-sky-500 text-white'
                          : 'bg-slate-950/80 border-slate-800 text-slate-300 hover:border-slate-700 hover:text-white'
                      }`}
                      title={`${srv.name} (${srv.ip}:${srv.port})`}
                    >
                      {srv.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {manualMode ? (
            <form onSubmit={handleApplyManualServer} className="space-y-3 pt-1">
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">
                  IP и порт сервера (можно вставить с client.connect)
                </label>
                <input
                  type="text"
                  value={manualAddress}
                  onChange={(e) => setManualAddress(e.target.value)}
                  placeholder="185.189.255.14:28015"
                  className="w-full px-3 py-2 text-sm font-mono bg-slate-950 border border-slate-800 focus:border-sky-500 rounded-lg text-white placeholder-slate-500 outline-none"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">
                  Название сервера (необязательно)
                </label>
                <input
                  type="text"
                  value={manualName}
                  onChange={(e) => setManualName(e.target.value)}
                  placeholder="Например: Magic Rust #1"
                  className="w-full px-3 py-2 text-sm bg-slate-950 border border-slate-800 focus:border-sky-500 rounded-lg text-white placeholder-slate-500 outline-none"
                />
              </div>
              <button
                type="submit"
                className="w-full py-2 px-4 text-sm font-medium bg-sky-600 hover:bg-sky-500 text-white rounded-lg transition-colors cursor-pointer"
              >
                Выбрать этот сервер
              </button>
            </form>
          ) : (
            <>
              {/* Game Selector */}
              <div className="flex flex-wrap gap-1.5">
                {GAME_OPTIONS.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => {
                      setSelectedGame(g.id);
                      setServerQuery('');
                    }}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                      selectedGame === g.id
                        ? 'bg-sky-500/20 border-sky-500/60 text-sky-200'
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {g.label}
                  </button>
                ))}
              </div>

              {/* Search Servers Form */}
              <form onSubmit={handleSearchServersSubmit} className="flex gap-2">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={serverQuery}
                    onChange={(e) => setServerQuery(e.target.value)}
                    placeholder="Название сервера или IP (Magic, Grand, Rustoria...)"
                    className="w-full pl-9 pr-3 py-2 text-sm bg-slate-950 border border-slate-800 focus:border-sky-500 rounded-lg text-white placeholder-slate-500 outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loadingServers}
                  className="px-3.5 py-2 text-sm font-medium bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-white rounded-lg transition-colors cursor-pointer shrink-0"
                >
                  {loadingServers ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Найти'}
                </button>
              </form>

              {serversError && (
                <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
                  {serversError}
                </div>
              )}

              {/* Server List */}
              <div className="space-y-1.5 max-h-[460px] overflow-y-auto pr-1">
                {loadingServers && discoveredServers.length === 0 ? (
                  <div className="py-10 flex flex-col items-center justify-center text-slate-400 text-xs gap-2">
                    <Loader2 className="w-5 h-5 animate-spin text-sky-400" />
                    <span>Загружаем список серверов...</span>
                  </div>
                ) : discoveredServers.length === 0 ? (
                  <div className="py-8 text-center text-xs text-slate-500">
                    Серверы не найдены. Попробуйте другое название или введите IP:Port вручную.
                  </div>
                ) : (
                  discoveredServers.map((srv) => {
                    const isSelected =
                      selectedServer?.ip === srv.ip &&
                      selectedServer?.gamePort === srv.gamePort;
                    return (
                      <button
                        key={`${srv.id}-${srv.ip}-${srv.gamePort}`}
                        type="button"
                        onClick={() => handleSelectDiscovered(srv)}
                        className={`w-full text-left p-3 rounded-lg border transition-all cursor-pointer ${
                          isSelected
                            ? 'bg-sky-500/15 border-sky-500 shadow-sm shadow-sky-950/40'
                            : 'bg-slate-950/70 border-slate-800/80 hover:border-slate-700 hover:bg-slate-900/90'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-xs font-medium text-white line-clamp-2 leading-snug">
                            {srv.name}
                          </span>
                          <span className="text-[11px] font-mono tabular-nums px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 text-emerald-400 shrink-0">
                            {srv.players}/{srv.maxPlayers}
                          </span>
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
                          <span className="font-mono text-slate-500">
                            {srv.ip}:{srv.gamePort}
                          </span>
                          {srv.map && (
                            <span className="inline-flex items-center gap-1 truncate max-w-[140px]">
                              <MapPin className="w-3 h-3 text-slate-500 shrink-0" />
                              <span className="truncate">{srv.map}</span>
                            </span>
                          )}
                          {srv.country && (
                            <span className="inline-flex items-center gap-1 uppercase text-slate-500">
                              <Globe className="w-3 h-3" />
                              {srv.country}
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </>
          )}
        </section>

        {/* Right Column: Nickname Input & Check Result */}
        <section className="lg:col-span-7 space-y-5">
          {/* Step 2: Check Form */}
          <div className="bg-slate-900/70 border border-slate-800/90 rounded-xl p-4 sm:p-5 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                <Radio className="w-4 h-4 text-sky-400" />
                <span>2. Введите ник игрока</span>
              </h2>
              {selectedServer && isAuthenticated && (
                <button
                  type="button"
                  onClick={() => void handleSaveCurrentServer()}
                  disabled={savedNotice || isSelectedSaved}
                  className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-md bg-slate-950 border border-slate-800 hover:border-slate-700 text-slate-300 disabled:opacity-60 transition-colors cursor-pointer"
                >
                  {savedNotice || isSelectedSaved ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                      <span>В избранном</span>
                    </>
                  ) : (
                    <>
                      <BookmarkPlus className="w-3.5 h-3.5 text-sky-400" />
                      <span>Сохранить сервер</span>
                    </>
                  )}
                </button>
              )}
            </div>

            {selectedServer ? (
              <div className="p-3 rounded-lg bg-slate-950/90 border border-sky-500/30 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs text-sky-400 font-medium">Выбранный сервер</div>
                  <div className="text-sm font-semibold text-white truncate">
                    {selectedServer.name}
                  </div>
                  <div className="text-xs font-mono text-slate-400 mt-0.5">
                    {selectedServer.ip}:{selectedServer.gamePort} · {selectedServer.game}
                  </div>
                </div>
                {typeof selectedServer.players === 'number' &&
                  typeof selectedServer.maxPlayers === 'number' && (
                    <div className="text-xs font-mono px-2.5 py-1 rounded-md bg-slate-900 border border-slate-800 text-emerald-400 shrink-0">
                      Онлайн: {selectedServer.players}/{selectedServer.maxPlayers}
                    </div>
                  )}
              </div>
            ) : (
              <div className="p-3.5 rounded-lg bg-slate-950/60 border border-dashed border-slate-800 text-xs text-slate-400">
                Выберите любой сервер в списке слева или нажмите «Ввести IP:Port вручную».
              </div>
            )}

            <form onSubmit={handleCheckSubmit} className="flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1">
                <UserSearch className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  ref={nickInputRef}
                  type="text"
                  value={nickname}
                  onChange={(e) => setNickname(e.target.value)}
                  placeholder="Ник игрока (или часть ника)..."
                  className="w-full pl-10 pr-3.5 py-2.5 text-sm bg-slate-950 border border-slate-800 focus:border-sky-500 rounded-lg text-white placeholder-slate-500 outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={checking || !selectedServer}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white rounded-lg transition-colors cursor-pointer shrink-0"
              >
                {checking ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Проверяем...</span>
                  </>
                ) : (
                  <>
                    <Search className="w-4 h-4" />
                    <span>Проверить статус</span>
                  </>
                )}
              </button>
            </form>

            {checkError && (
              <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
                {checkError}
              </div>
            )}
          </div>

          {/* Step 3: Result Display */}
          {result && (
            <div className="space-y-4">
              {/* Main Status Banner */}
              <div
                className={`rounded-xl border p-5 space-y-4 ${
                  result.status === 'online'
                    ? 'bg-emerald-950/30 border-emerald-500/40'
                    : result.status === 'offline'
                      ? 'bg-amber-950/20 border-amber-500/35'
                      : 'bg-slate-900/80 border-slate-800'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div
                      className={`p-2.5 rounded-lg border shrink-0 ${
                        result.status === 'online'
                          ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400'
                          : result.status === 'offline'
                            ? 'bg-amber-500/15 border-amber-500/40 text-amber-400'
                            : 'bg-slate-800 border-slate-700 text-slate-400'
                      }`}
                    >
                      {result.status === 'online' ? (
                        <UserCheck className="w-6 h-6" />
                      ) : result.status === 'offline' ? (
                        <History className="w-6 h-6" />
                      ) : (
                        <UserX className="w-6 h-6" />
                      )}
                    </div>

                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`text-xs font-bold uppercase tracking-wider px-2 py-0.5 rounded ${
                            result.status === 'online'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : result.status === 'offline'
                                ? 'bg-amber-500/20 text-amber-300'
                                : 'bg-slate-800 text-slate-300'
                          }`}
                        >
                          {result.status === 'online'
                            ? 'ОНЛАЙН НА СЕРВЕРЕ'
                            : result.status === 'offline'
                              ? 'ОФФЛАЙН'
                              : 'НЕ НАЙДЕН НА СЕРВЕРЕ'}
                        </span>
                        {result.matchedPlayer && !result.matchedPlayer.exactMatch && (
                          <span className="text-[11px] px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30">
                            Похожий ник
                          </span>
                        )}
                      </div>

                      <h3 className="text-xl font-bold text-white mt-1.5">
                        {result.matchedPlayer ? result.matchedPlayer.nickname : result.queryNickname}
                      </h3>

                      <p className="text-xs text-slate-300 mt-0.5">
                        {result.status === 'online'
                          ? `Сейчас играет на «${result.server.name}»`
                          : result.status === 'offline'
                            ? `Был замечен на «${result.server.name}», сейчас вышел с сервера`
                            : `Среди ${result.totalRosterChecked} игроков сервера «${result.server.name}» совпадений не найдено`}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={checking}
                      onClick={() =>
                        selectedServer && void runPlayerCheck(selectedServer, nickname)
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 rounded-lg transition-colors cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
                      <span>Обновить</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onLookupPlayer(result.matchedPlayer?.nickname || result.queryNickname)
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-sky-600 hover:bg-sky-500 text-white rounded-lg transition-colors cursor-pointer"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Профиль Steam</span>
                    </button>
                  </div>
                </div>

                {/* Detailed Metrics Grid when matched */}
                {result.matchedPlayer && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                    <div className="p-3 rounded-lg bg-slate-950/70 border border-slate-800/80">
                      <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
                        <Clock className="w-3.5 h-3.5 text-sky-400" />
                        <span>
                          {result.status === 'online'
                            ? 'Последняя активность'
                            : 'Последний раз в сети'}
                        </span>
                      </div>
                      <div className="text-sm font-semibold text-white mt-1">
                        {result.status === 'online'
                          ? 'Прямо сейчас'
                          : formatRelativeTimeRu(result.matchedPlayer.lastSeenAt)}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5 font-mono">
                        {formatDateTimeRu(result.matchedPlayer.lastSeenAt)}
                      </div>
                    </div>

                    <div className="p-3 rounded-lg bg-slate-950/70 border border-slate-800/80">
                      <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
                        <Wifi className="w-3.5 h-3.5 text-emerald-400" />
                        <span>
                          {result.status === 'online'
                            ? 'Время текущей сессии'
                            : 'Длительность прошлой сессии'}
                        </span>
                      </div>
                      <div className="text-sm font-semibold text-white mt-1">
                        {formatDurationRu(result.matchedPlayer.sessionDurationSeconds)}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                        {result.matchedPlayer.sourceLabel}
                      </div>
                    </div>

                    <div className="p-3 rounded-lg bg-slate-950/70 border border-slate-800/80">
                      <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
                        <History className="w-3.5 h-3.5 text-amber-400" />
                        <span>Впервые замечен</span>
                      </div>
                      <div className="text-sm font-semibold text-white mt-1">
                        {result.matchedPlayer.firstSeenAt
                          ? formatRelativeTimeRu(result.matchedPlayer.firstSeenAt)
                          : 'Нет данных'}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5 font-mono">
                        {result.matchedPlayer.firstSeenAt
                          ? formatDateTimeRu(result.matchedPlayer.firstSeenAt)
                          : 'Фиксируется при повторных проверках'}
                      </div>
                    </div>
                  </div>
                )}

                {result.status === 'not_found' && (
                  <div className="p-3.5 rounded-lg bg-slate-950/60 border border-slate-800 text-xs text-slate-300 leading-relaxed space-y-1">
                    <p>
                      Игрок <strong>{result.queryNickname}</strong> сейчас не в сети на этом сервере
                      и не появлялся в недавней истории сервера.
                    </p>
                    <p className="text-slate-400">
                      Совет: если у игрока в нике есть клан-тег или спецсимволы, введите часть ника
                      или просмотрите список игроков сервера ниже.
                    </p>
                  </div>
                )}

                {/* Server Connection Footer */}
                <div className="pt-3 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                  <div className="flex flex-wrap items-center gap-2">
                    <CopyValueButton
                      value={`client.connect ${result.server.ip}:${result.server.gamePort}`}
                      label={`client.connect ${result.server.ip}:${result.server.gamePort}`}
                    />
                    {result.server.map && (
                      <span className="px-2 py-1 rounded bg-slate-950 border border-slate-800 text-slate-300">
                        Карта: {result.server.map}
                      </span>
                    )}
                    {result.server.players !== null && result.server.maxPlayers !== null && (
                      <span className="px-2 py-1 rounded bg-slate-950 border border-slate-800 text-emerald-400 font-mono">
                        {result.server.players}/{result.server.maxPlayers}
                      </span>
                    )}
                    {result.server.pingMs !== null && (
                      <span className="px-2 py-1 rounded bg-slate-950 border border-slate-800 text-slate-300 font-mono">
                        {result.server.pingMs} мс
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] text-slate-500">
                    Проверено: {formatDateTimeRu(result.checkedAt)}
                  </span>
                </div>
              </div>

              {/* Similar Matches */}
              {result.similarMatches.length > 0 && (
                <div className="bg-slate-900/70 border border-slate-800/90 rounded-xl p-4 space-y-3">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Другие похожие ники на этом сервере ({result.similarMatches.length})
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {result.similarMatches.map((m) => (
                      <button
                        key={m.nickname}
                        type="button"
                        onClick={() => handleInspectRosterPlayer(m.nickname)}
                        className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-slate-950/80 hover:bg-slate-900 border border-slate-800 text-left transition-colors cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-white truncate">
                            {m.nickname}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {m.isOnline
                              ? `Онлайн · ${formatDurationRu(m.sessionDurationSeconds)}`
                              : `Был ${formatRelativeTimeRu(m.lastSeenAt)}`}
                          </div>
                        </div>
                        <span
                          className={`text-[10px] font-semibold px-2 py-0.5 rounded shrink-0 ${
                            m.isOnline
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {m.isOnline ? 'ОНЛАЙН' : 'ОФФЛАЙН'}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Server Live & Recent Roster */}
              {result.rosterSample.length > 0 && (
                <div className="bg-slate-900/70 border border-slate-800/90 rounded-xl p-4 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Users className="w-4 h-4 text-sky-400" />
                      <h3 className="text-sm font-semibold text-white">
                        Игроки на сервере (онлайн и недавние)
                      </h3>
                      <span className="text-xs text-slate-400 font-mono">
                        ({result.totalRosterChecked})
                      </span>
                    </div>
                    <input
                      type="text"
                      value={rosterFilter}
                      onChange={(e) => setRosterFilter(e.target.value)}
                      placeholder="Фильтр по списку..."
                      className="px-3 py-1.5 text-xs bg-slate-950 border border-slate-800 focus:border-sky-500 rounded-lg text-white placeholder-slate-500 outline-none sm:w-52"
                    />
                  </div>

                  <div className="max-h-72 overflow-y-auto divide-y divide-slate-800/70 rounded-lg border border-slate-800/80 bg-slate-950/60">
                    {filteredRoster.map((p) => (
                      <div
                        key={p.nickname}
                        onClick={() => handleInspectRosterPlayer(p.nickname)}
                        className="flex items-center justify-between gap-3 px-3 py-2 hover:bg-slate-900/90 transition-colors cursor-pointer"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              p.isOnline ? 'bg-emerald-400' : 'bg-slate-600'
                            }`}
                          />
                          <span className="text-xs font-medium text-slate-100 truncate">
                            {p.nickname}
                          </span>
                        </div>
                        <div className="flex items-center gap-3 text-[11px] shrink-0">
                          {p.sessionDurationSeconds !== null && (
                            <span className="text-slate-500 font-mono hidden sm:inline">
                              {formatDurationRu(p.sessionDurationSeconds)}
                            </span>
                          )}
                          <span
                            className={
                              p.isOnline ? 'text-emerald-400 font-medium' : 'text-slate-400'
                            }
                          >
                            {p.isOnline ? 'Онлайн' : formatRelativeTimeRu(p.lastSeenAt)}
                          </span>
                        </div>
                      </div>
                    ))}
                    {filteredRoster.length === 0 && (
                      <div className="py-6 text-center text-xs text-slate-500">
                        Нет совпадений по фильтру
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
