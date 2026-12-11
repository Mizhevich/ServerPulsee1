import type {
  ApiSourceDiagnostic,
  FreeGameServerItem,
  ServerSessionRecord,
  SightingEntry,
} from '../../src/types/tracker.ts';
import { getStoreSnapshot, recordPlayerSightings } from '../store/trackerStore.ts';
import { queryA2SServer } from './a2s.ts';
import {
  mergeAndRankRustServers,
  searchJustWipedRustServers,
  searchTsarvarRustServers,
} from './rustSources.ts';

const GM_BASE = 'https://gamemonitoring.net/api';
const GM_TIMEOUT_MS = 7000;

export const GAME_APP_IDS: Record<string, number> = {
  rust: 252490,
  dayz: 221100,
  cs2: 730,
  garrysmod: 4000,
  ark: 346110,
  squad: 393380,
  tf2: 440,
  unturned: 304930,
};

async function gmFetch(pathWithQuery: string): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GM_TIMEOUT_MS);
  try {
    return await fetch(`${GM_BASE}${pathWithQuery}`, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'ServerPulsee/1.0',
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

interface GmServerRaw {
  id: number;
  name?: string;
  ip?: string;
  port?: number;
  query?: number;
  game?: number;
  map?: string;
  numplayers?: number;
  maxplayers?: number;
  country?: string;
  status?: boolean;
  last_update?: number;
  wipe?: number;
  app?: {
    name?: string;
    steam_id?: number;
    url?: string;
  };
}

interface GmPlayerRaw {
  name?: string;
  created?: number;
  last_online?: number;
  last_session_time?: number;
}

function mapGmServer(s: GmServerRaw): FreeGameServerItem | null {
  if (!s.ip || !s.port) return null;
  const queryPort = typeof s.query === 'number' && s.query > 0 ? s.query : s.port;
  const appSlug = s.app?.url ?? 'rust';
  const wipeAt =
    typeof s.wipe === 'number' && s.wipe > 1_500_000_000
      ? new Date(s.wipe * 1000).toISOString()
      : null;
  return {
    id: String(s.id),
    name: s.name ?? `Server #${s.id}`,
    ip: s.ip,
    gamePort: s.port,
    queryPort,
    game: s.app?.name ?? `App ${s.game ?? ''}`,
    gameAppId: s.app?.steam_id ?? s.game ?? 0,
    map: s.map ?? null,
    players: s.numplayers ?? 0,
    maxPlayers: s.maxplayers ?? 0,
    country: s.country ?? null,
    url: `https://gamemonitoring.net/${appSlug}/servers/${s.id}`,
    wipeAt,
    source: 'GameMonitoring',
  };
}

function stripClanTags(raw: string): string {
  return raw
    .replace(/^(\s*[\[\(\{<][^\]\)\}>]{1,14}[\]\)\}>]\s*)+/g, '')
    .replace(/(\s*[\[\(\{<][^\]\)\}>]{1,14}[\]\)\}>]\s*)+$/g, '')
    .trim()
    .toLowerCase();
}

/**
 * Exact, clan-tag-stripped, or word-boundary match so "[CLAN] Undone" matches "Undone"
 * while avoiding false positives like "max" matching "maximus123".
 */
function matchesPlayerNickname(candidateRaw: string, cleanTerms: string[]): {
  matched: boolean;
  exact: boolean;
} {
  const candidate = candidateRaw.trim().toLowerCase();
  if (!candidate) return { matched: false, exact: false };
  const strippedCandidate = stripClanTags(candidate);

  for (const term of cleanTerms) {
    if (candidate === term) {
      return { matched: true, exact: true };
    }
    const strippedTerm = stripClanTags(term);
    if (strippedTerm.length >= 2 && strippedCandidate === strippedTerm) {
      return { matched: true, exact: true };
    }
  }

  for (const term of cleanTerms) {
    if (term.length < 3) continue;
    const idx = candidate.indexOf(term);
    if (idx === -1) continue;
    const before = idx === 0 ? ' ' : candidate[idx - 1];
    const after = idx + term.length >= candidate.length ? ' ' : candidate[idx + term.length];
    const isBoundaryBefore = /[\s\[\]\(\)\{\}\|._\-:/]/.test(before);
    const isBoundaryAfter = /[\s\[\]\(\)\{\}\|._\-:/]/.test(after);
    if (isBoundaryBefore && isBoundaryAfter) {
      return { matched: true, exact: false };
    }
  }

  return { matched: false, exact: false };
}

export async function searchGameMonitoringServers(
  query: string,
  gameKey = 'rust',
  limit = 20,
  country?: string
): Promise<FreeGameServerItem[]> {
  const params = new URLSearchParams();
  if (query.trim()) params.set('name', query.trim());
  if (gameKey && gameKey !== 'all' && GAME_APP_IDS[gameKey]) {
    params.set('game', String(GAME_APP_IDS[gameKey]));
  }
  if (country) {
    params.set('country', country);
  }
  params.set('sort', 'numplayers');
  params.set('limit', String(limit));

  const gmPromise = (async (): Promise<FreeGameServerItem[]> => {
    const res = await gmFetch(`/servers?${params.toString()}`);
    if (!res.ok) {
      throw new Error(`GameMonitoring API error: ${res.status}`);
    }
    const json = (await res.json()) as {
      response?: { items?: GmServerRaw[] };
    };
    return (json.response?.items ?? [])
      .map(mapGmServer)
      .filter((item): item is FreeGameServerItem => item !== null);
  })();

  // For Rust, enrich results by also parsing Tsarvar and Just-Wiped directly!
  if (gameKey === 'rust' && !country) {
    const [gmRes, jwRes, tvRes] = await Promise.allSettled([
      gmPromise,
      searchJustWipedRustServers(query, Math.min(limit, 12)),
      searchTsarvarRustServers(query, Math.min(limit, 14)),
    ]);
    const lists: FreeGameServerItem[][] = [];
    if (gmRes.status === 'fulfilled') lists.push(gmRes.value);
    if (tvRes.status === 'fulfilled') lists.push(tvRes.value);
    if (jwRes.status === 'fulfilled') lists.push(jwRes.value);
    if (lists.length > 0) {
      return mergeAndRankRustServers(lists, limit);
    }
  }

  return gmPromise;
}

export async function getGameMonitoringServerPlayers(
  serverId: string
): Promise<GmPlayerRaw[]> {
  const res = await gmFetch(`/servers/${encodeURIComponent(serverId)}/players`);
  if (!res.ok) return [];
  const json = (await res.json()) as {
    response?: { items?: GmPlayerRaw[] };
  };
  return json.response?.items ?? [];
}

// Short in-memory cache of verified populated Rust servers (Global + RU)
let cachedTopRustServers: { items: GmServerRaw[]; fetchedAt: number } | null = null;

function isPlausibleLiveGmServer(srv: GmServerRaw): boolean {
  if (srv.status === false) return false;
  const cur = srv.numplayers ?? 0;
  const max = srv.maxplayers ?? 0;
  if (cur <= 0) return false;
  // Filter spoofed fake-pop Rust servers claiming e.g. 1700 players
  if (max > 0 && cur > max * 1.2 && cur > 400) return false;
  if (cur > 1200 && max === 0) return false;
  return true;
}

async function getTopRustServers(): Promise<GmServerRaw[]> {
  if (cachedTopRustServers && Date.now() - cachedTopRustServers.fetchedAt < 90_000) {
    return cachedTopRustServers.items;
  }

  const [globalP1, globalP2, ruRes, deRes] = await Promise.allSettled([
    gmFetch('/servers?game=252490&sort=numplayers&limit=100'),
    gmFetch('/servers?game=252490&sort=numplayers&limit=60&offset=100'),
    gmFetch('/servers?game=252490&country=RU&sort=numplayers&limit=50'),
    gmFetch('/servers?game=252490&country=DE&sort=numplayers&limit=35'),
  ]);

  const byId = new Map<number, GmServerRaw>();
  for (const r of [ruRes, deRes, globalP1, globalP2]) {
    if (r.status !== 'fulfilled' || !r.value.ok) continue;
    const json = (await r.value.json()) as { response?: { items?: GmServerRaw[] } };
    for (const srv of json.response?.items ?? []) {
      if (isPlausibleLiveGmServer(srv) && !byId.has(srv.id)) {
        byId.set(srv.id, srv);
      }
    }
  }

  const items = Array.from(byId.values()).sort(
    (a, b) => (b.numplayers ?? 0) - (a.numplayers ?? 0)
  );
  cachedTopRustServers = { items, fetchedAt: Date.now() };
  return items;
}

let bgRotationCursor = 0;

/**
 * Background indexer: continuously rotates across top 160 Rust servers + top CS2 / DayZ / GMod
 * servers and saves active players into local trackerStore (up to 40,000 sightings) so searches
 * by nickname return instant hits even across thousands of players.
 */
export async function indexTopRustServersInBackground(): Promise<number> {
  const rustServers = await getTopRustServers();
  const totalRust = rustServers.length;
  const rustSliceSize = 48;
  const start = totalRust > 0 ? bgRotationCursor % totalRust : 0;
  bgRotationCursor += rustSliceSize;

  const batch: GmServerRaw[] = [];
  for (let i = 0; i < Math.min(rustSliceSize, totalRust); i++) {
    batch.push(rustServers[(start + i) % totalRust]);
  }

  // Also grab top 12 populated DayZ / CS2 / Garry's Mod servers to broaden multi-game nickname index
  const extraGames = await Promise.allSettled([
    gmFetch('/servers?game=221100&sort=numplayers&limit=6'), // DayZ
    gmFetch('/servers?game=730&sort=numplayers&limit=6'), // CS2
    gmFetch('/servers?game=4000&sort=numplayers&limit=4'), // Garry's Mod
  ]);
  const seenBatchIds = new Set(batch.map((s) => s.id));
  for (const r of extraGames) {
    if (r.status !== 'fulfilled' || !r.value.ok) continue;
    try {
      const json = (await r.value.json()) as { response?: { items?: GmServerRaw[] } };
      for (const srv of json.response?.items ?? []) {
        if (isPlausibleLiveGmServer(srv) && !seenBatchIds.has(srv.id)) {
          seenBatchIds.add(srv.id);
          batch.push(srv);
        }
      }
    } catch {
      // Ignore extra game parse errors
    }
  }

  const sightings: SightingEntry[] = [];
  for (let i = 0; i < batch.length; i += 12) {
    const chunk = batch.slice(i, i + 12);
    const results = await Promise.allSettled(
      chunk.map(async (srv) => ({
        srv,
        players: await getGameMonitoringServerPlayers(String(srv.id)),
      }))
    );

    for (const r of results) {
      if (r.status !== 'fulfilled') continue;
      const { srv, players } = r.value;
      const mapped = mapGmServer(srv);
      if (!mapped) continue;

      for (const p of players) {
        const pName = (p.name ?? '').trim();
        if (!pName) continue;
        const lastOnlineMs =
          typeof p.last_online === 'number' && p.last_online > 1_000_000_000
            ? Math.min(p.last_online * 1000, Date.now())
            : Date.now();
        sightings.push({
          id: `${pName.toLowerCase()}@${mapped.ip}:${mapped.queryPort}`,
          nickname: pName,
          steamId64: null,
          serverIp: mapped.ip,
          serverPort: mapped.queryPort,
          serverName: mapped.name,
          game: mapped.game,
          map: mapped.map,
          durationSeconds:
            typeof p.last_session_time === 'number' && p.last_session_time > 0
              ? p.last_session_time
              : 0,
          lastSeenAt: new Date(lastOnlineMs).toISOString(),
        });
      }
    }
  }

  if (sightings.length > 0) {
    recordPlayerSightings(sightings);
  }
  return sightings.length;
}

/**
 * Multi-source Rust-focused scan across GameMonitoring + Tsarvar + Just-Wiped.
 * Enforces boundary matching and accurate online recency checks to prevent false positives.
 */
export async function lookupPlayerOnGameMonitoring(
  searchTerms: string[],
  gameHintAppId?: number
): Promise<{
  sessions: ServerSessionRecord[];
  matchedServers: FreeGameServerItem[];
  diagnostic: ApiSourceDiagnostic;
}> {
  const startedAt = Date.now();
  const cleanTerms = Array.from(
    new Set(searchTerms.map((t) => t.trim().toLowerCase()).filter((t) => t.length >= 2))
  );

  if (cleanTerms.length === 0) {
    return {
      sessions: [],
      matchedServers: [],
      diagnostic: {
        id: 'gamemonitoring',
        name: 'Мониторинги Rust (GameMonitoring + Tsarvar + Just-Wiped)',
        status: 'not_found',
        configured: true,
        latencyMs: Date.now() - startedAt,
        summary: 'Нет ника для поиска по серверам',
      },
    };
  }

  try {
    const candidateById = new Map<number, GmServerRaw>();

    if (!gameHintAppId || gameHintAppId === 252490) {
      const rustServers = await getTopRustServers();
      for (const s of rustServers.slice(0, 60)) {
        candidateById.set(s.id, s);
      }
    } else {
      const res = await gmFetch(
        `/servers?game=${gameHintAppId}&sort=numplayers&limit=25`
      );
      if (res.ok) {
        const json = (await res.json()) as { response?: { items?: GmServerRaw[] } };
        for (const s of json.response?.items ?? []) {
          if (isPlausibleLiveGmServer(s)) candidateById.set(s.id, s);
        }
      }
    }

    // Search Rust servers by name across GameMonitoring + Tsarvar + Just-Wiped
    let matchedServers: FreeGameServerItem[] = [];
    if (cleanTerms[0].length >= 3) {
      try {
        matchedServers = await searchGameMonitoringServers(cleanTerms[0], 'rust', 12);
      } catch {
        // Ignore server-name search failure
      }
    }

    const candidates = Array.from(candidateById.values());
    const sessions: ServerSessionRecord[] = [];
    const passiveSightings: SightingEntry[] = [];
    const seen = new Set<string>();
    let totalPlayersScanned = 0;
    const nowMs = Date.now();

    for (let i = 0; i < candidates.length; i += 15) {
      const slice = candidates.slice(i, i + 15);
      const rosterChecks = await Promise.allSettled(
        slice.map(async (srv) => ({
          srv,
          players: await getGameMonitoringServerPlayers(String(srv.id)),
        }))
      );

      for (const check of rosterChecks) {
        if (check.status !== 'fulfilled') continue;
        const { srv, players } = check.value;
        const mapped = mapGmServer(srv);
        if (!mapped) continue;
        totalPlayersScanned += players.length;

        const srvLastUpdateMs =
          typeof srv.last_update === 'number' && srv.last_update > 1_000_000_000
            ? srv.last_update * 1000
            : nowMs;

        for (const p of players) {
          const pName = (p.name ?? '').trim();
          if (!pName) continue;
          const lower = pName.toLowerCase();

          const lastOnlineMs =
            typeof p.last_online === 'number' && p.last_online > 1_000_000_000
              ? Math.min(p.last_online * 1000, nowMs)
              : srvLastUpdateMs;
          const lastOnlineIso = new Date(lastOnlineMs).toISOString();

          passiveSightings.push({
            id: `${lower}@${mapped.ip}:${mapped.queryPort}`,
            nickname: pName,
            steamId64: null,
            serverIp: mapped.ip,
            serverPort: mapped.queryPort,
            serverName: mapped.name,
            game: mapped.game,
            map: mapped.map,
            durationSeconds:
              typeof p.last_session_time === 'number' && p.last_session_time > 0
                ? p.last_session_time
                : 0,
            lastSeenAt: lastOnlineIso,
          });

          const matchCheck = matchesPlayerNickname(pName, cleanTerms);
          if (!matchCheck.matched) continue;

          const key = `gm:${srv.id}:${lower}`;
          if (seen.has(key)) continue;
          seen.add(key);

          // Only consider the player live online if seen within 20 min of latest poll / current time
          const isRecent =
            nowMs - lastOnlineMs < 20 * 60_000 &&
            Math.abs(srvLastUpdateMs - lastOnlineMs) < 20 * 60_000;

          sessions.push({
            id: key,
            source: 'gamemonitoring',
            sourceLabel: isRecent ? 'Мониторинг Rust (Онлайн)' : 'Мониторинг Rust (Недавно)',
            serverName: mapped.name,
            serverId: mapped.id,
            ip: mapped.ip,
            port: mapped.queryPort,
            game: mapped.game,
            map: mapped.map,
            isOnlineNow: isRecent,
            firstSeen: null,
            lastSeen: lastOnlineIso,
            sessionDurationSeconds:
              typeof p.last_session_time === 'number' && p.last_session_time > 0
                ? p.last_session_time
                : null,
            playersOnline: mapped.players,
            maxPlayers: mapped.maxPlayers,
            matchedNickname: pName,
            connectUrl: `steam://connect/${mapped.ip}:${mapped.gamePort}`,
            externalUrl: mapped.url,
            confidence: matchCheck.exact ? 'verified_live' : 'nickname_match',
          });
        }
      }
    }

    if (passiveSightings.length > 0) {
      recordPlayerSightings(passiveSightings);
    }

    return {
      sessions,
      matchedServers,
      diagnostic: {
        id: 'gamemonitoring',
        name: 'Мониторинги Rust (GameMonitoring + Tsarvar + Just-Wiped)',
        status: sessions.length > 0 || matchedServers.length > 0 ? 'ok' : 'not_found',
        configured: true,
        latencyMs: Date.now() - startedAt,
        summary:
          sessions.length > 0
            ? `Найден на ${sessions.length} сервере(ах) (проверено ${totalPlayersScanned} игроков на ${candidates.length} серверах)`
            : `Проверено ${candidates.length} серверов (${totalPlayersScanned} игроков онлайн)${
                matchedServers.length > 0
                  ? ` · найдено ${matchedServers.length} серверов по названию`
                  : ''
              }`,
      },
    };
  } catch (err) {
    return {
      sessions: [],
      matchedServers: [],
      diagnostic: {
        id: 'gamemonitoring',
        name: 'Мониторинги Rust (GameMonitoring + Tsarvar + Just-Wiped)',
        status: 'error',
        configured: true,
        latencyMs: Date.now() - startedAt,
        summary: err instanceof Error ? err.message : 'Ошибка опроса серверов Rust',
      },
    };
  }
}

export interface ServerPlayerMatchEntry {
  nickname: string;
  isOnline: boolean;
  lastSeenAt: string | null;
  firstSeenAt: string | null;
  sessionDurationSeconds: number | null;
  source: 'a2s_live' | 'gamemonitoring' | 'local_cache';
  sourceLabel: string;
  exactMatch: boolean;
}

export interface ServerPlayerCheckResponse {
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

export async function checkPlayerOnSpecificServer(params: {
  serverId?: string;
  ip: string;
  gamePort: number;
  queryPort?: number;
  serverName?: string;
  game?: string;
  nickname: string;
}): Promise<ServerPlayerCheckResponse> {
  const cleanIp = params.ip.trim();
  const gamePort = params.gamePort;
  let queryPort = params.queryPort && params.queryPort > 0 ? params.queryPort : gamePort;
  const queryNickname = params.nickname.trim();
  const cleanNeedle = queryNickname.toLowerCase();
  const strippedNeedle = stripClanTags(cleanNeedle);
  const nowMs = Date.now();
  const sourcesUsed: string[] = [];

  // 1. Resolve GameMonitoring server metadata/id if not numeric GM id
  let resolvedGmServer: GmServerRaw | null = null;
  let gmNumericId =
    params.serverId && /^\d+$/.test(params.serverId.trim()) ? params.serverId.trim() : null;

  if (!gmNumericId) {
    try {
      const searchRes = await gmFetch(
        `/servers?search=${encodeURIComponent(cleanIp)}&limit=10`
      );
      if (searchRes.ok) {
        const json = (await searchRes.json()) as { response?: { items?: GmServerRaw[] } };
        const items = json.response?.items ?? [];
        resolvedGmServer =
          items.find((s) => s.ip === cleanIp && (s.port === gamePort || s.query === queryPort)) ??
          items.find((s) => s.ip === cleanIp) ??
          null;
        if (resolvedGmServer) {
          gmNumericId = String(resolvedGmServer.id);
          if (typeof resolvedGmServer.query === 'number' && resolvedGmServer.query > 0) {
            queryPort = resolvedGmServer.query;
          }
        }
      }
    } catch {
      // Ignore GM lookup fallback errors
    }
  }

  // 2. Run Valve A2S UDP + GameMonitoring roster in parallel
  const [a2sAttempt, gmPlayersAttempt] = await Promise.allSettled([
    queryA2SServer(cleanIp, queryPort),
    gmNumericId ? getGameMonitoringServerPlayers(gmNumericId) : Promise.resolve([]),
  ]);

  const a2sInfo = a2sAttempt.status === 'fulfilled' ? a2sAttempt.value : null;
  const gmPlayers = gmPlayersAttempt.status === 'fulfilled' ? gmPlayersAttempt.value : [];

  if (a2sInfo) {
    sourcesUsed.push('Valve A2S UDP (прямой опрос)');
  }
  if (gmPlayers.length > 0) {
    sourcesUsed.push(`GameMonitoring (${gmPlayers.length} игроков в базе сервера)`);
  }

  const serverName =
    a2sInfo?.name ||
    resolvedGmServer?.name ||
    params.serverName?.trim() ||
    `${cleanIp}:${gamePort}`;
  const serverGame = a2sInfo?.game || resolvedGmServer?.app?.name || params.game || 'Game Server';
  const serverMap = a2sInfo?.map || resolvedGmServer?.map || null;
  const playersCount = a2sInfo?.players ?? resolvedGmServer?.numplayers ?? null;
  const maxPlayersCount = a2sInfo?.maxPlayers ?? resolvedGmServer?.maxplayers ?? null;

  // Build unified roster entries by lowercase nickname
  const byLowerName = new Map<
    string,
    {
      nickname: string;
      isOnline: boolean;
      lastSeenAt: string | null;
      firstSeenAt: string | null;
      sessionDurationSeconds: number | null;
      source: 'a2s_live' | 'gamemonitoring' | 'local_cache';
      sourceLabel: string;
    }
  >();

  const sightingsToStore: SightingEntry[] = [];

  // 2a. Local historical sightings for this exact server IP
  const store = getStoreSnapshot();
  const localForServer = store.sightings.filter((s) => s.serverIp === cleanIp);
  if (localForServer.length > 0) {
    sourcesUsed.push(`Локальная история (${localForServer.length} записей)`);
  }
  for (const s of localForServer) {
    const lower = s.nickname.trim().toLowerCase();
    if (!lower) continue;
    const seenMs = new Date(s.lastSeenAt).getTime();
    const recentLocal = Number.isFinite(seenMs) && nowMs - seenMs < 10 * 60_000;
    byLowerName.set(lower, {
      nickname: s.nickname,
      isOnline: recentLocal,
      lastSeenAt: s.lastSeenAt,
      firstSeenAt: null,
      sessionDurationSeconds: s.durationSeconds > 0 ? s.durationSeconds : null,
      source: 'local_cache',
      sourceLabel: 'Локальная история сервера',
    });
  }

  // 2b. GameMonitoring roster (includes both active & offline timestamps + firstSeen `created`)
  const srvLastUpdateMs =
    resolvedGmServer &&
    typeof resolvedGmServer.last_update === 'number' &&
    resolvedGmServer.last_update > 1_000_000_000
      ? resolvedGmServer.last_update * 1000
      : nowMs;

  // Determine the freshest last_online timestamp among GM players so we accurately tell who is currently online vs offline
  let maxGmOnlineMs = 0;
  for (const p of gmPlayers) {
    if (typeof p.last_online === 'number' && p.last_online > 1_000_000_000) {
      const ms = Math.min(p.last_online * 1000, nowMs);
      if (ms > maxGmOnlineMs) maxGmOnlineMs = ms;
    }
  }
  const gmFreshReferenceMs = maxGmOnlineMs > 0 ? maxGmOnlineMs : srvLastUpdateMs;

  for (const p of gmPlayers) {
    const pName = (p.name ?? '').trim();
    if (!pName) continue;
    const lower = pName.toLowerCase();
    const lastOnlineMs =
      typeof p.last_online === 'number' && p.last_online > 1_000_000_000
        ? Math.min(p.last_online * 1000, nowMs)
        : null;
    const createdMs =
      typeof p.created === 'number' && p.created > 1_000_000_000
        ? Math.min(p.created * 1000, nowMs)
        : null;

    const isOnlineGm =
      lastOnlineMs !== null
        ? nowMs - lastOnlineMs < 20 * 60_000 && Math.abs(gmFreshReferenceMs - lastOnlineMs) < 15 * 60_000
        : false;

    const lastSeenIso = lastOnlineMs ? new Date(lastOnlineMs).toISOString() : null;
    const firstSeenIso = createdMs ? new Date(createdMs).toISOString() : null;
    const dur =
      typeof p.last_session_time === 'number' && p.last_session_time > 0
        ? p.last_session_time
        : null;

    if (lastSeenIso) {
      sightingsToStore.push({
        id: `${lower}@${cleanIp}:${queryPort}`,
        nickname: pName,
        steamId64: null,
        serverIp: cleanIp,
        serverPort: queryPort,
        serverName,
        game: serverGame,
        map: serverMap,
        durationSeconds: dur ?? 0,
        lastSeenAt: lastSeenIso,
      });
    }

    const prev = byLowerName.get(lower);
    const prevMs = prev?.lastSeenAt ? new Date(prev.lastSeenAt).getTime() : 0;
    if (!prev || (lastOnlineMs && lastOnlineMs >= prevMs)) {
      byLowerName.set(lower, {
        nickname: pName,
        isOnline: isOnlineGm,
        lastSeenAt: lastSeenIso ?? prev?.lastSeenAt ?? null,
        firstSeenAt: firstSeenIso ?? prev?.firstSeenAt ?? null,
        sessionDurationSeconds: dur ?? prev?.sessionDurationSeconds ?? null,
        source: 'gamemonitoring',
        sourceLabel: isOnlineGm ? 'GameMonitoring (Онлайн)' : 'GameMonitoring (История)',
      });
    }
  }

  // 2c. Direct Live Valve A2S UDP player list (ground truth for who is connected RIGHT NOW!)
  if (a2sInfo && a2sInfo.playerList.length > 0) {
    const a2sOnlineNames = new Set<string>();
    const a2sIso = a2sInfo.queriedAt;

    for (const p of a2sInfo.playerList) {
      const pName = p.name.trim();
      if (!pName) continue;
      const lower = pName.toLowerCase();
      a2sOnlineNames.add(lower);

      sightingsToStore.push({
        id: `${lower}@${cleanIp}:${queryPort}`,
        nickname: pName,
        steamId64: null,
        serverIp: cleanIp,
        serverPort: queryPort,
        serverName,
        game: serverGame,
        map: serverMap,
        durationSeconds: Math.round(p.durationSeconds),
        lastSeenAt: a2sIso,
      });

      const prev = byLowerName.get(lower);
      byLowerName.set(lower, {
        nickname: pName,
        isOnline: true,
        lastSeenAt: a2sIso,
        firstSeenAt: prev?.firstSeenAt ?? null,
        sessionDurationSeconds: Math.round(p.durationSeconds),
        source: 'a2s_live',
        sourceLabel: 'Valve A2S UDP (Прямой онлайн)',
      });
    }

    // If A2S returned a full live roster and someone from GM/cache is NOT in A2S, mark them offline!
    if (a2sInfo.players > 0 && a2sInfo.playerList.length >= Math.min(a2sInfo.players, 5)) {
      for (const [lower, entry] of byLowerName.entries()) {
        if (!a2sOnlineNames.has(lower) && entry.isOnline) {
          entry.isOnline = false;
          entry.sourceLabel = 'Был онлайн (подтверждено по A2S — вышел)';
        }
      }
    }
  }

  if (sightingsToStore.length > 0) {
    recordPlayerSightings(sightingsToStore);
  }

  // 3. Match queried nickname (exact -> clan-tag stripped -> partial substring)
  const matches: ServerPlayerMatchEntry[] = [];
  for (const entry of byLowerName.values()) {
    const lower = entry.nickname.toLowerCase();
    const stripped = stripClanTags(lower);

    if (lower === cleanNeedle || (strippedNeedle.length >= 2 && stripped === strippedNeedle)) {
      matches.push({ ...entry, exactMatch: true });
    } else if (
      cleanNeedle.length >= 2 &&
      (lower.includes(cleanNeedle) || (strippedNeedle.length >= 3 && stripped.includes(strippedNeedle)))
    ) {
      matches.push({ ...entry, exactMatch: false });
    }
  }

  matches.sort((a, b) => {
    if (a.exactMatch !== b.exactMatch) return a.exactMatch ? -1 : 1;
    if (a.isOnline !== b.isOnline) return a.isOnline ? -1 : 1;
    const tA = a.lastSeenAt ? new Date(a.lastSeenAt).getTime() : 0;
    const tB = b.lastSeenAt ? new Date(b.lastSeenAt).getTime() : 0;
    return tB - tA;
  });

  const primaryMatch = matches[0] ?? null;
  const similarMatches = matches.slice(1, 12);

  // Prepare live/recent roster sample so user can browse who is playing on this server
  const rosterSample = Array.from(byLowerName.values())
    .sort((a, b) => {
      if (a.isOnline !== b.isOnline) return a.isOnline ? -1 : 1;
      const tA = a.lastSeenAt ? new Date(a.lastSeenAt).getTime() : 0;
      const tB = b.lastSeenAt ? new Date(b.lastSeenAt).getTime() : 0;
      return tB - tA;
    })
    .slice(0, 60)
    .map((e) => ({
      nickname: e.nickname,
      isOnline: e.isOnline,
      lastSeenAt: e.lastSeenAt,
      sessionDurationSeconds: e.sessionDurationSeconds,
    }));

  return {
    status: primaryMatch ? (primaryMatch.isOnline ? 'online' : 'offline') : 'not_found',
    checkedAt: new Date().toISOString(),
    queryNickname,
    server: {
      id: gmNumericId,
      name: serverName,
      ip: cleanIp,
      gamePort,
      queryPort,
      game: serverGame,
      map: serverMap,
      players: playersCount,
      maxPlayers: maxPlayersCount,
      pingMs: a2sInfo?.pingMs ?? null,
    },
    matchedPlayer: primaryMatch,
    similarMatches,
    rosterSample,
    totalRosterChecked: byLowerName.size,
    sourcesUsed,
  };
}

