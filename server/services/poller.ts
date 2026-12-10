import type { A2SServerInfo, SightingEntry } from '../../src/types/tracker.ts';
import {
  getStoreSnapshot,
  recordPlayerSightings,
  updateMonitoredServerStatus,
  updateWatchlistItem,
} from '../store/trackerStore.ts';
import { queryA2SServer } from './a2s.ts';
import { runMultiApiPlayerLookup } from './aggregator.ts';
import { indexTopRustServersInBackground } from './gamemonitoring.ts';

let pollerInterval: NodeJS.Timeout | null = null;
let watchlistInterval: NodeJS.Timeout | null = null;
let rustIndexerInterval: NodeJS.Timeout | null = null;

export async function pollSingleMonitoredServer(serverId: string): Promise<A2SServerInfo | null> {
  const store = getStoreSnapshot();
  const entry = store.monitoredServers.find((s) => s.id === serverId);
  if (!entry) return null;

  try {
    const info = await queryA2SServer(entry.ip, entry.port);
    updateMonitoredServerStatus(entry.id, {
      label: info.name || entry.label,
      game: info.game || entry.game,
      map: info.map || entry.map,
      players: info.players,
      maxPlayers: info.maxPlayers,
      lastPolledAt: info.queriedAt,
      lastError: null,
    });

    const sightings: SightingEntry[] = info.playerList.map((p) => ({
      id: `${p.name.toLowerCase()}@${info.ip}:${info.port}`,
      nickname: p.name,
      steamId64: null,
      serverIp: info.ip,
      serverPort: info.port,
      serverName: info.name,
      game: info.game,
      map: info.map,
      durationSeconds: p.durationSeconds,
      lastSeenAt: info.queriedAt,
    }));
    recordPlayerSightings(sightings);
    return info;
  } catch (err) {
    updateMonitoredServerStatus(entry.id, {
      lastPolledAt: new Date().toISOString(),
      lastError: err instanceof Error ? err.message : 'Сервер недоступен',
    });
    return null;
  }
}

export async function pollAllMonitoredServers(): Promise<void> {
  const servers = [...getStoreSnapshot().monitoredServers];
  for (const srv of servers) {
    await pollSingleMonitoredServer(srv.id);
  }
}

let lastServerlessTickAt = 0;

export async function runSingleWatchlistCheck(
  sendTelegramMessage: (chatId: string, htmlText: string) => Promise<void>
): Promise<void> {
  const items = [...getStoreSnapshot().watchlist];
  for (const item of items) {
    if (!item.chatId) continue;
    try {
      const result = await runMultiApiPlayerLookup(item.steamId64 ?? item.query, 'telegram');
      const activeSrv = result.currentServer;
      const newState = activeSrv ? `online:${activeSrv.serverName}` : 'offline';
      const wasOfflineOrDifferent = item.lastOnlineState !== newState && Boolean(activeSrv);

      if (wasOfflineOrDifferent && activeSrv) {
        const name = result.steam?.nickname ?? item.nickname;
        const ipPart =
          activeSrv.ip && activeSrv.port
            ? `\nIP: <code>${activeSrv.ip}:${activeSrv.port}</code>`
            : '';
        await sendTelegramMessage(
          item.chatId,
          `🔔 <b>Игрок ${escapeHtml(name)} зашёл на сервер</b>\n` +
            `Сервер: <b>${escapeHtml(activeSrv.serverName)}</b>\n` +
            `Игра: ${escapeHtml(activeSrv.game)}${ipPart}\n` +
            `Источник: ${escapeHtml(activeSrv.sourceLabel)}`
        );
      }

      updateWatchlistItem(item.id, {
        lastOnlineState: newState,
        lastServerName: activeSrv?.serverName ?? item.lastServerName,
        lastSeenAt: activeSrv?.lastSeen ?? result.steam?.lastLogoff ?? item.lastSeenAt,
      });
    } catch {
      // Continue checking other watchlist entries
    }
  }
}

export async function runServerlessBackgroundTick(
  sendTelegramMessage: (chatId: string, htmlText: string) => Promise<void>
): Promise<void> {
  const now = Date.now();
  if (now - lastServerlessTickAt < 60_000) return;
  lastServerlessTickAt = now;
  await Promise.allSettled([
    indexTopRustServersInBackground(),
    pollAllMonitoredServers(),
    runSingleWatchlistCheck(sendTelegramMessage),
  ]);
}

export function startBackgroundPollers(
  sendTelegramMessage: (chatId: string, htmlText: string) => Promise<void>
): void {
  // Initial Rust player index warm-up 4 seconds after startup
  setTimeout(() => {
    void indexTopRustServersInBackground().catch(() => {});
  }, 4_000);

  if (!rustIndexerInterval) {
    rustIndexerInterval = setInterval(() => {
      void indexTopRustServersInBackground().catch(() => {});
    }, 180_000);
  }

  if (!pollerInterval) {
    pollerInterval = setInterval(() => {
      void pollAllMonitoredServers();
    }, 90_000);
  }

  if (!watchlistInterval) {
    watchlistInterval = setInterval(() => {
      void runSingleWatchlistCheck(sendTelegramMessage);
    }, 180_000);
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

