import { useCallback, useEffect, useState } from 'react';
import { Bookmark, Download, Plus, RefreshCw, Search, Server, ShieldAlert, Trash2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import type { CloudWatchItem } from '../hooks/useUserAccountData.ts';
import type {
  FreeGameServerItem,
  MonitoredServerEntry,
  SightingEntry,
} from '../types/tracker.ts';
import {
  CopyValueButton,
  formatDateTimeRu,
  formatDurationRu,
  formatRelativeTimeRu,
} from './Formatters.tsx';

interface ServerMonitorViewProps {
  onLookupPlayer: (query: string) => void;
  onChanged: () => void;
  isAuthenticated?: boolean;
  cloudWatchlist?: CloudWatchItem[];
  onDeleteCloudWatch?: (id: string) => Promise<void>;
  onSaveCloudServer?: (srv: { ip: string; port: number; name: string; game: string }) => Promise<void>;
  onRequireAuth?: () => void;
}

const GAME_FILTERS = [
  { id: 'all', label: 'Все игры' },
  { id: 'rust', label: 'Rust' },
  { id: 'dayz', label: 'DayZ' },
  { id: 'cs2', label: 'CS2' },
  { id: 'garrysmod', label: 'Garry’s Mod' },
  { id: 'ark', label: 'ARK' },
  { id: 'squad', label: 'Squad' },
  { id: 'tf2', label: 'TF2' },
];

export function ServerMonitorView({
  onLookupPlayer,
  onChanged,
  isAuthenticated = false,
  cloudWatchlist = [],
  onDeleteCloudWatch,
  onSaveCloudServer,
  onRequireAuth,
}: ServerMonitorViewProps) {
  const { isAdmin, adminToken } = useAuth();
  const [monitored, setMonitored] = useState<MonitoredServerEntry[]>([]);
  const [sightings, setSightings] = useState<SightingEntry[]>([]);
  const [loadingData, setLoadingData] = useState(true);
  const [adminBusy, setAdminBusy] = useState(false);
  const [adminNotice, setAdminNotice] = useState<string | null>(null);

  const [ipPortInput, setIpPortInput] = useState('');
  const [addingServer, setAddingServer] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const [discoverQuery, setDiscoverQuery] = useState('');
  const [discoverGame, setDiscoverGame] = useState('rust');
  const [discoverResults, setDiscoverResults] = useState<FreeGameServerItem[]>([]);
  const [discoverLoading, setDiscoverLoading] = useState(false);
  const [autoImporting, setAutoImporting] = useState(false);
  const [autoImportNotice, setAutoImportNotice] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoadingData(true);
    try {
      const srvRes = await fetch('/api/servers/monitored');
      if (srvRes.ok) {
        const srvData = (await srvRes.json()) as {
          servers: MonitoredServerEntry[];
          sightings: SightingEntry[];
        };
        setMonitored(srvData.servers ?? []);
        setSightings(srvData.sightings ?? []);
      }
    } finally {
      setLoadingData(false);
    }
  }, []);

  const loadDiscoverInitial = useCallback(async () => {
    setDiscoverLoading(true);
    try {
      const res = await fetch('/api/servers/discover?game=rust');
      if (res.ok) {
        const data = (await res.json()) as { servers: FreeGameServerItem[] };
        setDiscoverResults(data.servers ?? []);
      }
    } finally {
      setDiscoverLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
    void loadDiscoverInitial();
  }, [loadAll, loadDiscoverInitial]);

  const handleAddServer = async (ip: string, port: number) => {
    setAddingServer(true);
    setAddError(null);
    try {
      const res = await fetch('/api/servers/monitored', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ip, port }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Не удалось подключиться к серверу');
      }
      setIpPortInput('');
      await loadAll();
      onChanged();
    } catch (err) {
      setAddError(err instanceof Error ? err.message : 'Ошибка добавления сервера');
    } finally {
      setAddingServer(false);
    }
  };

  const handleAddFromInput = (e: React.FormEvent) => {
    e.preventDefault();
    const m = ipPortInput.trim().match(/^([a-zA-Z0-9.-]+):(\d{2,5})$/);
    if (!m) {
      setAddError('Введите адрес в формате IP:Port, например 185.207.214.208:35443');
      return;
    }
    void handleAddServer(m[1], Number(m[2]));
  };

  const handleAutoImport = async () => {
    setAutoImporting(true);
    setAutoImportNotice(null);
    try {
      const res = await fetch('/api/servers/auto-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ game: discoverGame === 'all' ? 'rust' : discoverGame }),
      });
      const data = (await res.json()) as { importedCount?: number; error?: string };
      if (!res.ok) throw new Error(data.error ?? 'Ошибка импорта');
      setAutoImportNotice(
        `Подключено ${data.importedCount ?? 0} живых серверов и проиндексированы их игроки.`
      );
      await loadAll();
      onChanged();
    } catch (err) {
      setAutoImportNotice(err instanceof Error ? err.message : 'Ошибка импорта');
    } finally {
      setAutoImporting(false);
    }
  };

  const handlePollServer = async (id: string) => {
    await fetch(`/api/servers/monitored/${encodeURIComponent(id)}/poll`, {
      method: 'POST',
    });
    await loadAll();
    onChanged();
  };

  const handleAdminDeleteServer = async (id: string) => {
    if (!adminToken) return;
    setAdminBusy(true);
    setAdminNotice(null);
    try {
      const res = await fetch(`/api/servers/monitored/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { 'x-admin-token': adminToken },
      });
      if (res.ok) {
        setAdminNotice(`Сервер ${id} удалён администратором`);
        await loadAll();
        onChanged();
      }
    } finally {
      setAdminBusy(false);
    }
  };

  const handleAdminBulkAction = async (
    endpoint: '/api/admin/poll-all' | '/api/admin/prune-offline' | '/api/admin/clear-sightings',
    successLabel: string
  ) => {
    if (!adminToken) return;
    setAdminBusy(true);
    setAdminNotice(null);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'x-admin-token': adminToken },
      });
      if (res.ok) {
        setAdminNotice(successLabel);
        await loadAll();
        onChanged();
      }
    } finally {
      setAdminBusy(false);
    }
  };

  const handleDiscoverServers = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setDiscoverLoading(true);
    try {
      const params = new URLSearchParams();
      if (discoverQuery.trim()) params.set('q', discoverQuery.trim());
      if (discoverGame) params.set('game', discoverGame);
      const res = await fetch(`/api/servers/discover?${params.toString()}`);
      if (res.ok) {
        const data = (await res.json()) as { servers: FreeGameServerItem[] };
        setDiscoverResults(data.servers ?? []);
      }
    } finally {
      setDiscoverLoading(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Add Server & Free GameMonitoring Discovery Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <section className="lg:col-span-5 bg-slate-900/70 border border-slate-800 rounded-xl p-6">
          <h1 className="text-lg font-semibold text-slate-100">
            Проверить и добавить сервер
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            Сервер опрашивается регулярно и сохраняет список игроков с длительностью текущей
            сессии.
          </p>

          <form onSubmit={handleAddFromInput} className="mt-4 flex gap-2.5">
            <input
              type="text"
              value={ipPortInput}
              onChange={(e) => setIpPortInput(e.target.value)}
              placeholder="IP:QueryPort (например 185.207.214.208:35443)"
              className="flex-1 h-10 px-3.5 bg-slate-950 border border-slate-800 rounded-lg text-sm font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
            />
            <button
              type="submit"
              disabled={addingServer || !ipPortInput.trim()}
              className="h-10 px-4 bg-sky-600 hover:bg-sky-500 disabled:bg-slate-800 disabled:text-slate-500 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>{addingServer ? 'Проверка...' : 'Добавить'}</span>
            </button>
          </form>

          {addError && <p className="mt-2.5 text-xs text-red-400">{addError}</p>}

          <div className="mt-4 pt-4 border-t border-slate-800">
            <button
              type="button"
              disabled={autoImporting}
              onClick={() => void handleAutoImport()}
              className="w-full h-9 px-3 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 text-xs font-medium rounded-lg inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-sky-400" />
              <span>
                {autoImporting ? 'Загрузка топ-серверов...' : 'Подгрузить популярные серверы'}
              </span>
            </button>
            {autoImportNotice && (
              <p className="mt-2 text-xs text-emerald-400">{autoImportNotice}</p>
            )}
          </div>
        </section>

        {/* Server Discovery */}
        <section className="lg:col-span-7 bg-slate-900/70 border border-slate-800 rounded-xl p-6">
          <div>
            <h2 className="text-lg font-semibold text-slate-100">Каталог игровых серверов</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Находите активные серверы Rust, DayZ, CS2 и других игр по названию и онлайну
            </p>
          </div>

          <form onSubmit={handleDiscoverServers} className="mt-4 flex flex-col sm:flex-row gap-2.5">
            <input
              type="text"
              value={discoverQuery}
              onChange={(e) => setDiscoverQuery(e.target.value)}
              placeholder="Название сервера (например Horizon, Rust, DayZ)..."
              className="flex-1 h-10 px-3.5 bg-slate-950 border border-slate-800 rounded-lg text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
            />
            <select
              value={discoverGame}
              onChange={(e) => setDiscoverGame(e.target.value)}
              className="h-10 px-3 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-200 focus:outline-none focus:border-sky-500"
            >
              {GAME_FILTERS.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.label}
                </option>
              ))}
            </select>
            <button
              type="submit"
              disabled={discoverLoading}
              className="h-10 px-4 bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Search className="w-3.5 h-3.5" />
              <span>{discoverLoading ? 'Поиск...' : 'Найти серверы'}</span>
            </button>
          </form>

          {discoverResults.length > 0 && (
            <div className="mt-4 border-t border-slate-800 pt-3 max-h-60 overflow-y-auto divide-y divide-slate-800/70">
              {discoverResults.map((srv) => (
                <div
                  key={srv.id}
                  className="py-2.5 flex items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-slate-200 truncate">{srv.name}</div>
                    <div className="text-slate-400 font-mono mt-0.5">
                      {srv.ip}:{srv.queryPort} · {srv.game} · {srv.players}/{srv.maxPlayers}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {isAuthenticated && onSaveCloudServer && (
                      <button
                        type="button"
                        onClick={() =>
                          void onSaveCloudServer({
                            ip: srv.ip,
                            port: srv.queryPort,
                            name: srv.name,
                            game: srv.game,
                          })
                        }
                        className="p-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded text-xs cursor-pointer"
                        title="В избранное аккаунта"
                      >
                        <Bookmark className="w-3.5 h-3.5 text-sky-400" />
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={addingServer}
                      onClick={() => void handleAddServer(srv.ip, srv.queryPort)}
                      className="px-2.5 py-1.5 bg-sky-600/20 hover:bg-sky-600/30 border border-sky-500/40 text-sky-300 rounded text-xs whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      + Мониторить
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Monitored A2S Servers Table */}
      <section className="bg-slate-900/70 border border-slate-800 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-100">
              Отслеживаемые серверы ({monitored.length})
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Регулярное обновление статуса сервера и списка игроков
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isAdmin && (
              <>
                <span className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-500/15 border border-amber-500/30 text-[11px] font-medium text-amber-300">
                  <ShieldAlert className="w-3.5 h-3.5" />
                  <span>Админ-режим</span>
                </span>
                <button
                  type="button"
                  disabled={adminBusy}
                  onClick={() =>
                    void handleAdminBulkAction(
                      '/api/admin/poll-all',
                      'Запущен принудительный опрос всех серверов и переиндексация Rust'
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs text-amber-200 bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Опросить все сейчас</span>
                </button>
                <button
                  type="button"
                  disabled={adminBusy}
                  onClick={() =>
                    void handleAdminBulkAction(
                      '/api/admin/prune-offline',
                      'Недоступные серверы очищены из списка'
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs text-red-200 bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Удалить недоступные</span>
                </button>
                <button
                  type="button"
                  disabled={adminBusy}
                  onClick={() =>
                    void handleAdminBulkAction(
                      '/api/admin/clear-sightings',
                      'База зафиксированных сессий очищена'
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs text-slate-300 bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <span>Очистить сессии</span>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => void loadAll()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Обновить</span>
            </button>
          </div>
        </div>

        {adminNotice && (
          <div className="px-6 py-2.5 bg-amber-500/10 border-b border-amber-500/20 text-xs text-amber-300">
            {adminNotice}
          </div>
        )}

        {loadingData ? (
          <div className="p-6 text-xs text-slate-400">Загрузка списка серверов...</div>
        ) : monitored.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-400">
            Нет добавленных серверов. Нажмите «Подгрузить популярные серверы» или найдите нужный
            сервер в каталоге выше.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-xs font-medium text-slate-400 bg-slate-950/50">
                  <th className="py-3 px-4">Сервер</th>
                  <th className="py-3 px-4">Адрес</th>
                  <th className="py-3 px-4">Игра / Карта</th>
                  <th className="py-3 px-4 text-right">Игроки</th>
                  <th className="py-3 px-4">Последний опрос</th>
                  <th className="py-3 px-4 text-right">Действия</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80 text-xs">
                {monitored.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-800/30">
                    <td className="py-3 px-4 font-medium text-slate-100 max-w-[260px]">
                      <div className="truncate">{s.label}</div>
                      {s.lastError && (
                        <div className="text-[11px] text-red-400 truncate">{s.lastError}</div>
                      )}
                    </td>
                    <td className="py-3 px-4 font-mono">
                      <CopyValueButton value={`${s.ip}:${s.port}`} />
                    </td>
                    <td className="py-3 px-4 text-slate-300 whitespace-nowrap">
                      {s.game ?? '—'}
                      {s.map ? ` · ${s.map}` : ''}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200">
                      {s.players}/{s.maxPlayers}
                    </td>
                    <td className="py-3 px-4 text-slate-400 font-mono tabular-nums whitespace-nowrap">
                      {formatRelativeTimeRu(s.lastPolledAt)}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handlePollServer(s.id)}
                          className="p-1.5 text-slate-400 hover:text-sky-400 transition-colors cursor-pointer"
                          title="Обновить"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                        </button>
                        {isAdmin && (
                          <button
                            type="button"
                            disabled={adminBusy}
                            onClick={() => void handleAdminDeleteServer(s.id)}
                            className="p-1.5 text-red-400 hover:text-red-300 hover:bg-red-500/15 rounded transition-colors cursor-pointer"
                            title="Удалить сервер (Админ)"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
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

      {/* Two-Column: Personal Watchlist & Captured Sightings */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <section className="lg:col-span-5 bg-slate-900/70 border border-slate-800 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">
              Ваши отслеживаемые игроки ({isAuthenticated ? cloudWatchlist.length : 0})
            </h2>
            {isAuthenticated && <span className="text-[11px] text-sky-400">Ваш аккаунт</span>}
          </div>
          {!isAuthenticated ? (
            <div className="p-6 text-xs text-slate-400 space-y-3">
              <p>
                Войдите в личный аккаунт, чтобы отслеживать игроков и получать уведомления в
                Telegram.
              </p>
              {onRequireAuth && (
                <button
                  type="button"
                  onClick={onRequireAuth}
                  className="px-3.5 py-2 bg-sky-600 hover:bg-sky-500 text-white rounded-lg font-medium cursor-pointer"
                >
                  Перейти ко входу
                </button>
              )}
            </div>
          ) : cloudWatchlist.length === 0 ? (
            <div className="p-6 text-xs text-slate-400">
              Список наблюдения пуст. Найдите игрока во вкладке «Поиск игрока» и нажмите
              «Отслеживать».
            </div>
          ) : (
            <div className="divide-y divide-slate-800/80">
              {cloudWatchlist.map((w) => (
                <div
                  key={w.id}
                  className="px-5 py-3 flex items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onLookupPlayer(w.steamId64 || w.query)}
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
                  <button
                    type="button"
                    onClick={() => onDeleteCloudWatch && void onDeleteCloudWatch(w.id)}
                    className="p-1.5 text-slate-500 hover:text-red-400 transition-colors shrink-0 cursor-pointer"
                    title="Удалить из наблюдения"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="lg:col-span-7 bg-slate-900/70 border border-slate-800 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">
              Недавняя активность игроков
            </h2>
            <span className="text-xs font-mono text-slate-500 tabular-nums">
              {sightings.length} записей
            </span>
          </div>
          {sightings.length === 0 ? (
            <div className="p-6 text-xs text-slate-400 flex items-center gap-2">
              <Server className="w-4 h-4 text-slate-500 shrink-0" />
              <span>
                Фиксации появятся после первого опроса добавленных серверов с активными игроками.
              </span>
            </div>
          ) : (
            <div className="overflow-x-auto max-h-96 overflow-y-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-800 text-xs font-medium text-slate-400 bg-slate-950/50">
                    <th className="py-2.5 px-4">Игрок</th>
                    <th className="py-2.5 px-4">Сервер</th>
                    <th className="py-2.5 px-4 text-right">Сессия</th>
                    <th className="py-2.5 px-4 text-right">Зафиксирован</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80 text-xs">
                  {sightings.slice(0, 30).map((s) => (
                    <tr key={s.id} className="hover:bg-slate-800/30">
                      <td className="py-2.5 px-4">
                        <button
                          type="button"
                          onClick={() => onLookupPlayer(s.nickname)}
                          className="font-medium text-sky-400 hover:underline cursor-pointer"
                        >
                          {s.nickname}
                        </button>
                      </td>
                      <td className="py-2.5 px-4 text-slate-300 max-w-[220px] truncate">
                        {s.serverName}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300">
                        {formatDurationRu(s.durationSeconds)}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-400 whitespace-nowrap">
                        {formatDateTimeRu(s.lastSeenAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
