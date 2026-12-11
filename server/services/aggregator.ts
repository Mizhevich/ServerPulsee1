import type {
  A2SServerInfo,
  ApiSourceDiagnostic,
  MinecraftLookupInfo,
  PlayerLookupResult,
  ServerGeoInfo,
  ServerSessionRecord,
  SteamProfileInfo,
  SteamSearchCandidate,
} from '../../src/types/tracker.ts';
import { recordLookupEvent, searchLocalSightings } from '../store/trackerStore.ts';
import { queryA2SServer } from './a2s.ts';
import { lookupCfToolsPlayer } from './cftools.ts';
import { lookupFaceitPlayer } from './faceit.ts';
import { lookupPlayerOnGameMonitoring } from './gamemonitoring.ts';
import { lookupServerGeoIp } from './geoip.ts';
import { lookupMinecraftPlayer, queryMinecraftServer } from './minecraft.ts';
import { lookupOpenDotaPlayer } from './opendota.ts';
import {
  getSteamServersAtAddress,
  lookupSteamProfile,
  resolveVanityToSteamId64,
  searchSteamProfilesByNickname,
} from './steam.ts';
import {
  parsePlayerInput,
  steamId64ToAccountId,
  steamId64ToSteamId2,
  steamId64ToSteamId3,
} from './steamId.ts';

export async function runMultiApiPlayerLookup(
  rawQuery: string,
  via: 'web' | 'telegram' = 'web'
): Promise<PlayerLookupResult> {
  const parsed = parsePlayerInput(rawQuery);
  const sources: ApiSourceDiagnostic[] = [];
  const warnings: string[] = [];

  // Case 0: Direct Server Address (IP:Port or domain like mc.hypixel.net)
  const looksLikeBareDomain =
    parsed.kind === 'nickname' &&
    /^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$/.test(rawQuery.trim());

  if (
    (parsed.kind === 'server_address' && parsed.serverIp && parsed.serverPort) ||
    looksLikeBareDomain
  ) {
    const host = parsed.serverIp ?? rawQuery.trim();
    const port = parsed.serverPort ?? 25565;
    const a2sStart = Date.now();

    const [a2sAttempt, steamAddrAttempt, mcAttempt, geoAttempt] = await Promise.allSettled([
      parsed.serverPort ? queryA2SServer(host, port) : Promise.reject(new Error('No port')),
      getSteamServersAtAddress(host),
      port === 25565 || looksLikeBareDomain
        ? queryMinecraftServer(parsed.serverPort ? `${host}:${port}` : host)
        : Promise.resolve(null),
      lookupServerGeoIp(host),
    ]);

    const a2sInfo: A2SServerInfo | null =
      a2sAttempt.status === 'fulfilled' ? a2sAttempt.value : null;
    const steamAddrServers =
      steamAddrAttempt.status === 'fulfilled' ? steamAddrAttempt.value : [];
    const mcRes = mcAttempt.status === 'fulfilled' ? mcAttempt.value : null;
    const geoRes = geoAttempt.status === 'fulfilled' ? geoAttempt.value : null;

    if (a2sInfo) {
      sources.push({
        id: 'a2s',
        name: 'Valve A2S UDP (Бесплатно)',
        status: 'ok',
        configured: true,
        latencyMs: Date.now() - a2sStart,
        summary: `${a2sInfo.name} (${a2sInfo.players}/${a2sInfo.maxPlayers})`,
      });
    } else if (parsed.serverPort && !mcRes?.server) {
      sources.push({
        id: 'a2s',
        name: 'Valve A2S UDP (Бесплатно)',
        status: 'error',
        configured: true,
        latencyMs: Date.now() - a2sStart,
        summary:
          a2sAttempt.status === 'rejected' && a2sAttempt.reason instanceof Error
            ? a2sAttempt.reason.message
            : 'Сервер не отвечает по A2S',
      });
    }

    if (steamAddrServers.length > 0) {
      sources.push({
        id: 'steam',
        name: 'Steam GetServersAtAddress (Бесплатно)',
        status: 'ok',
        configured: true,
        latencyMs: Date.now() - a2sStart,
        summary: `Подтверждено Steam-портов на IP: ${steamAddrServers.length}`,
      });
    }

    if (mcRes) {
      sources.push(mcRes.diagnostic);
    }
    if (geoRes?.geo) {
      sources.push(geoRes.diagnostic);
    }

    const sessions: ServerSessionRecord[] = [];
    if (a2sInfo) {
      const connectPort = a2sInfo.gamePort ?? a2sInfo.port;
      sessions.push({
        id: `a2s:${a2sInfo.ip}:${a2sInfo.port}`,
        source: 'a2s_live',
        sourceLabel: 'Valve A2S UDP',
        serverName: a2sInfo.name,
        ip: a2sInfo.ip,
        port: connectPort,
        game: a2sInfo.game,
        map: a2sInfo.map,
        isOnlineNow: true,
        firstSeen: null,
        lastSeen: a2sInfo.queriedAt,
        sessionDurationSeconds: null,
        playersOnline: a2sInfo.players,
        maxPlayers: a2sInfo.maxPlayers,
        matchedNickname: a2sInfo.name,
        connectUrl: `steam://connect/${a2sInfo.ip}:${connectPort}`,
        externalUrl: null,
        confidence: 'verified_live',
      });
    } else if (mcRes?.server) {
      sessions.push({
        id: `mc:${mcRes.server.host}:${mcRes.server.port}`,
        source: 'minecraft',
        sourceLabel: 'mcsrvstat.us v3',
        serverName: mcRes.server.motd,
        ip: mcRes.server.host,
        port: mcRes.server.port,
        game: `Minecraft ${mcRes.server.version ?? ''}`.trim(),
        map: null,
        isOnlineNow: true,
        firstSeen: null,
        lastSeen: new Date().toISOString(),
        sessionDurationSeconds: null,
        playersOnline: mcRes.server.playersOnline,
        maxPlayers: mcRes.server.playersMax,
        matchedNickname: mcRes.server.host,
        connectUrl: null,
        externalUrl: null,
        confidence: 'verified_live',
      });
    }

    return {
      query: rawQuery,
      parsed,
      queriedAt: new Date().toISOString(),
      steam: null,
      currentServer: sessions[0] ?? null,
      serverGeo: geoRes?.geo ?? null,
      sessions,
      matchedRustServers: [],
      a2sLiveServer: a2sInfo,
      minecraft: mcRes?.server ? { profile: null, server: mcRes.server } : null,
      faceit: null,
      opendota: null,
      cftools: null,
      sources,
      warnings:
        sessions.length === 0
          ? ['Не удалось опросить сервер по A2S UDP или Minecraft Status API']
          : warnings,
    };
  }

  // Step 1: Resolve SteamID64 via Vanity URL AND live Steam Community Nickname Search
  let steamId64 = parsed.steamId64;
  let steamCandidates: SteamSearchCandidate[] = [];

  if (!steamId64 && parsed.vanityName) {
    steamId64 = (await resolveVanityToSteamId64(parsed.vanityName)) ?? undefined;
    if (steamId64) {
      parsed.steamId64 = steamId64;
      parsed.steamId2 = steamId64ToSteamId2(steamId64);
      parsed.steamId3 = steamId64ToSteamId3(steamId64);
      parsed.accountId = steamId64ToAccountId(steamId64);
    } else {
      warnings.push(`Не удалось разрешить Steam vanity URL «${parsed.vanityName}».`);
    }
  } else if (!steamId64 && parsed.nickname && parsed.nickname.trim().length >= 2) {
    const nickSearchStart = Date.now();
    const vanityCandidatePromise = /^[a-zA-Z0-9_-]{3,32}$/.test(parsed.nickname)
      ? resolveVanityToSteamId64(parsed.nickname)
      : Promise.resolve(null);
    const communitySearchPromise = searchSteamProfilesByNickname(parsed.nickname, 10);

    const [vanityId, foundCandidates] = await Promise.all([
      vanityCandidatePromise,
      communitySearchPromise,
    ]);

    steamCandidates = foundCandidates;

    if (steamCandidates.length > 0) {
      const inGameCount = steamCandidates.filter((c) => Boolean(c.inGameName)).length;
      sources.push({
        id: 'steam',
        name: 'Steam Community Поиск по нику (Бесплатно)',
        status: 'ok',
        configured: true,
        latencyMs: Date.now() - nickSearchStart,
        summary: `Найдено профилей Steam: ${steamCandidates.length}${
          inGameCount > 0 ? ` (в игре сейчас: ${inGameCount})` : ''
        }`,
      });
    }

    // Prefer exact nickname match currently in-game -> exact nickname match -> any in-game candidate -> vanity match -> top candidate
    const activeExactCandidate = steamCandidates.find((c) => c.exactMatch && c.inGameName);
    const exactCandidate = steamCandidates.find((c) => c.exactMatch);
    const activeAnyCandidate = steamCandidates.find((c) => Boolean(c.inGameName));
    const chosenId =
      activeExactCandidate?.steamId64 ??
      exactCandidate?.steamId64 ??
      activeAnyCandidate?.steamId64 ??
      vanityId ??
      steamCandidates[0]?.steamId64;

    if (chosenId) {
      steamId64 = chosenId;
      parsed.steamId64 = chosenId;
      parsed.steamId2 = steamId64ToSteamId2(chosenId);
      parsed.steamId3 = steamId64ToSteamId3(chosenId);
      parsed.accountId = steamId64ToAccountId(chosenId);
    }
  }

  // Step 2: Fetch Steam Profile (includes free ajaxaliases nickname history & miniprofile)
  let steamProfile: SteamProfileInfo | null = null;
  if (steamId64) {
    const steamRes = await lookupSteamProfile(steamId64);
    steamProfile = steamRes.profile;
    sources.push(steamRes.diagnostic);
    if (steamProfile) {
      sources.push({
        id: 'steam_aliases',
        name: 'Steam История ников (Бесплатно)',
        status: steamProfile.aliasHistory.length > 0 ? 'ok' : 'not_found',
        configured: true,
        latencyMs: 0,
        summary:
          steamProfile.aliasHistory.length > 0
            ? `Загружено ${steamProfile.aliasHistory.length} прошлых ников для перекрёстного поиска`
            : 'История смены ников скрыта или пуста',
      });
    }
  } else if (steamCandidates.length === 0) {
    sources.push({
      id: 'steam',
      name: 'Steam XML + MiniProfile',
      status: 'not_found',
      configured: true,
      latencyMs: 0,
      summary: 'Профили Steam с таким ником не найдены — выполнен поиск напрямую по серверам',
    });
  }

  // Build search terms (current nickname + query + top 3 distinctive past aliases >= 4 chars)
  const searchTerms: string[] = [];
  if (steamProfile?.nickname) searchTerms.push(steamProfile.nickname);
  if (parsed.nickname) searchTerms.push(parsed.nickname);
  if (parsed.vanityName && !steamProfile?.nickname) searchTerms.push(parsed.vanityName);
  for (const alias of (steamProfile?.aliasHistory ?? []).slice(0, 3)) {
    if (alias.name.trim().length >= 4) {
      searchTerms.push(alias.name.trim());
    }
  }

  const gameHintAppId =
    steamProfile?.currentGameId && /^\d+$/.test(steamProfile.currentGameId)
      ? Number(steamProfile.currentGameId)
      : undefined;

  // Step 3: Parallel free API checks
  const a2sPromise: Promise<{ info: A2SServerInfo | null; diagnostic: ApiSourceDiagnostic }> =
    (async () => {
      const started = Date.now();
      if (!steamProfile?.currentServerIp) {
        return {
          info: null,
          diagnostic: {
            id: 'a2s',
            name: 'Valve A2S UDP (Бесплатно)',
            status: 'not_found',
            configured: true,
            latencyMs: 0,
            summary: 'Steam не передал активный IP игрового сервера',
          },
        };
      }
      const [host, portStr] = steamProfile.currentServerIp.split(':');
      const port = Number(portStr);
      if (!host || !port) {
        return {
          info: null,
          diagnostic: {
            id: 'a2s',
            name: 'Valve A2S UDP (Бесплатно)',
            status: 'error',
            configured: true,
            latencyMs: Date.now() - started,
            summary: `Некорректный адрес gameserverip: ${steamProfile.currentServerIp}`,
          },
        };
      }
      try {
        const info = await queryA2SServer(host, port);
        return {
          info,
          diagnostic: {
            id: 'a2s',
            name: 'Valve A2S UDP (Бесплатно)',
            status: 'ok',
            configured: true,
            latencyMs: Date.now() - started,
            summary: `Прямой опрос ${info.name} (${info.players}/${info.maxPlayers})`,
          },
        };
      } catch (err) {
        return {
          info: null,
          diagnostic: {
            id: 'a2s',
            name: 'Valve A2S UDP (Бесплатно)',
            status: 'error',
            configured: true,
            latencyMs: Date.now() - started,
            summary: err instanceof Error ? err.message : 'Сервер не отвечает по UDP A2S',
          },
        };
      }
    })();

  const localStart = Date.now();
  const uniqueLocalSightingsMap = new Map<string, ReturnType<typeof searchLocalSightings>[number]>();
  for (const term of Array.from(new Set(searchTerms)).slice(0, 5)) {
    for (const s of searchLocalSightings(term, steamId64 ?? null)) {
      uniqueLocalSightingsMap.set(s.id, s);
    }
  }
  const localSightings = Array.from(uniqueLocalSightingsMap.values());
  const localDiag: ApiSourceDiagnostic = {
    id: 'local_cache',
    name: 'Локальная база A2S (Бесплатно)',
    status: localSightings.length > 0 ? 'ok' : 'not_found',
    configured: true,
    latencyMs: Date.now() - localStart,
    summary:
      localSightings.length > 0
        ? `Найдено ${localSightings.length} фиксаций на серверах`
        : 'Совпадений в локальной базе мониторинга пока нет',
  };

  const optionalPromises = Promise.all([
    process.env.CFTOOLS_APP_ID && process.env.CFTOOLS_SECRET
      ? lookupCfToolsPlayer(steamId64)
      : Promise.resolve(null),
    process.env.FACEIT_API_KEY
      ? lookupFaceitPlayer(steamId64, steamProfile?.nickname ?? parsed.nickname)
      : Promise.resolve(null),
  ]);

  const mcLookupPromise = parsed.nickname
    ? lookupMinecraftPlayer(parsed.nickname)
    : steamProfile?.nickname
      ? lookupMinecraftPlayer(steamProfile.nickname)
      : Promise.resolve(null);

  const [gmResult, openDotaResult, a2sResult, mcResult, optionalResults] = await Promise.all([
    lookupPlayerOnGameMonitoring(searchTerms, gameHintAppId),
    lookupOpenDotaPlayer(parsed.accountId),
    a2sPromise,
    mcLookupPromise,
    optionalPromises,
  ]);

  const [cfResult, faceitResult] = optionalResults;

  sources.push(gmResult.diagnostic, a2sResult.diagnostic, localDiag, openDotaResult.diagnostic);
  if (mcResult) sources.push(mcResult.diagnostic);
  if (cfResult) sources.push(cfResult.diagnostic);
  if (faceitResult) sources.push(faceitResult.diagnostic);

  // Step 4: Merge sessions
  const sessions: ServerSessionRecord[] = [];

  if (steamProfile?.currentServerIp) {
    const [ipStr, portStr] = steamProfile.currentServerIp.split(':');
    const portNum = Number(portStr) || null;
    const matchedPlayer = a2sResult.info?.playerList.find(
      (p) =>
        steamProfile?.nickname &&
        p.name.toLowerCase().includes(steamProfile.nickname.toLowerCase())
    );
    sessions.push({
      id: `steam_live:${steamProfile.currentServerIp}`,
      source: a2sResult.info ? 'a2s_live' : 'steam_api',
      sourceLabel: a2sResult.info ? 'Steam API + A2S Live' : 'Steam Web API',
      serverName: a2sResult.info?.name ?? `Сервер ${steamProfile.currentServerIp}`,
      ip: ipStr ?? null,
      port: portNum,
      game: a2sResult.info?.game ?? steamProfile.currentGameName ?? 'Steam Game',
      map: a2sResult.info?.map ?? null,
      isOnlineNow: true,
      firstSeen: null,
      lastSeen: new Date().toISOString(),
      sessionDurationSeconds: matchedPlayer?.durationSeconds ?? null,
      playersOnline: a2sResult.info?.players ?? null,
      maxPlayers: a2sResult.info?.maxPlayers ?? null,
      matchedNickname: steamProfile.nickname,
      connectUrl: `steam://connect/${steamProfile.currentServerIp}`,
      externalUrl: null,
      confidence: 'verified_live',
    });
  }

  for (const s of localSightings) {
    const ageMs = Date.now() - new Date(s.lastSeenAt).getTime();
    sessions.push({
      id: `local:${s.id}`,
      source: 'local_a2s',
      sourceLabel: 'Локальный индекс A2S',
      serverName: s.serverName,
      ip: s.serverIp,
      port: s.serverPort,
      game: s.game,
      map: s.map,
      isOnlineNow: ageMs < 180_000,
      firstSeen: null,
      lastSeen: s.lastSeenAt,
      sessionDurationSeconds: s.durationSeconds,
      playersOnline: null,
      maxPlayers: null,
      matchedNickname: s.nickname,
      connectUrl: `steam://connect/${s.serverIp}:${s.serverPort}`,
      externalUrl: null,
      confidence: s.steamId64 ? 'exact_steamid' : 'nickname_match',
    });
  }

  sessions.push(...gmResult.sessions);

  if (cfResult?.data && cfResult.data.serverName) {
    sessions.push({
      id: `cftools:${cfResult.data.cftoolsId}`,
      source: 'cftools',
      sourceLabel: 'CFTools Cloud',
      serverName: cfResult.data.serverName,
      ip: null,
      port: null,
      game: 'DayZ',
      map: null,
      isOnlineNow: false,
      firstSeen: null,
      lastSeen: cfResult.data.lastSeen,
      sessionDurationSeconds: cfResult.data.playtimeSeconds,
      playersOnline: null,
      maxPlayers: null,
      matchedNickname: steamProfile?.nickname ?? parsed.nickname ?? cfResult.data.cftoolsId,
      connectUrl: null,
      externalUrl: null,
      confidence: 'exact_steamid',
    });
  }

  if (faceitResult?.data?.lastMatchAt) {
    sessions.push({
      id: `faceit:${faceitResult.data.playerId}`,
      source: 'faceit',
      sourceLabel: 'FACEIT CS2',
      serverName: `FACEIT Matchmaking (${faceitResult.data.lastMatchRegion ?? 'EU'})`,
      ip: null,
      port: null,
      game: 'Counter-Strike 2',
      map: faceitResult.data.lastMatchMap,
      isOnlineNow: false,
      firstSeen: null,
      lastSeen: faceitResult.data.lastMatchAt,
      sessionDurationSeconds: null,
      playersOnline: null,
      maxPlayers: null,
      matchedNickname: faceitResult.data.nickname,
      connectUrl: null,
      externalUrl: faceitResult.data.url,
      confidence: steamId64 ? 'exact_steamid' : 'nickname_match',
    });
  }

  if (openDotaResult.data?.lastMatchAt) {
    sessions.push({
      id: `opendota:${openDotaResult.data.accountId}`,
      source: 'opendota',
      sourceLabel: 'OpenDota (Бесплатно)',
      serverName: `Dota 2 Match (${openDotaResult.data.clusterRegion ?? 'Valve Cluster'})`,
      ip: null,
      port: null,
      game: 'Dota 2',
      map: 'Dota 2 Map',
      isOnlineNow: false,
      firstSeen: null,
      lastSeen: openDotaResult.data.lastMatchAt,
      sessionDurationSeconds: null,
      playersOnline: null,
      maxPlayers: null,
      matchedNickname:
        openDotaResult.data.nickname ??
        steamProfile?.nickname ??
        String(openDotaResult.data.accountId),
      connectUrl: null,
      externalUrl: openDotaResult.data.url,
      confidence: 'exact_steamid',
    });
  }

  // Reconcile Rust nickname-only matches against confirmed public Steam state
  const steamConfirmedNotInRust = Boolean(
    steamProfile &&
      steamProfile.privacyState === 'public' &&
      (steamProfile.onlineState === 'offline' ||
        (steamProfile.currentGameId && steamProfile.currentGameId !== '252490'))
  );

  for (const s of sessions) {
    if (
      steamConfirmedNotInRust &&
      (s.source === 'gamemonitoring' || s.source === 'local_a2s') &&
      s.confidence !== 'exact_steamid'
    ) {
      s.isOnlineNow = false;
    }
  }

  // Deduplicate identical server sessions (prefer verified_live / live / newest)
  const dedupedByServer = new Map<string, ServerSessionRecord>();
  for (const s of sessions) {
    const key =
      s.ip && s.port
        ? `${s.ip}:${s.port}:${s.matchedNickname.toLowerCase()}`
        : s.id;
    const prev = dedupedByServer.get(key);
    if (!prev) {
      dedupedByServer.set(key, s);
      continue;
    }
    const prevScore = (prev.isOnlineNow ? 4 : 0) + (prev.confidence === 'verified_live' ? 2 : 0);
    const curScore = (s.isOnlineNow ? 4 : 0) + (s.confidence === 'verified_live' ? 2 : 0);
    if (curScore > prevScore) {
      dedupedByServer.set(key, s);
    }
  }
  const mergedSessions = Array.from(dedupedByServer.values());

  mergedSessions.sort((a, b) => {
    if (a.isOnlineNow !== b.isOnlineNow) return a.isOnlineNow ? -1 : 1;
    const tA = a.lastSeen ? new Date(a.lastSeen).getTime() : 0;
    const tB = b.lastSeen ? new Date(b.lastSeen).getTime() : 0;
    return tB - tA;
  });

  sessions.length = 0;
  sessions.push(...mergedSessions);

  // Free GeoIP lookup on current/latest server IP
  let serverGeo: ServerGeoInfo | null = null;
  const topIp = sessions.find((s) => s.ip)?.ip ?? null;
  if (topIp) {
    const geoRes = await lookupServerGeoIp(topIp);
    serverGeo = geoRes.geo;
    sources.push(geoRes.diagnostic);
  }

  if (steamProfile?.privacyState === 'private') {
    warnings.push(
      'Профиль Steam скрыт настройками приватности — текущая игра и сервер недоступны через Steam.'
    );
  }

  const currentServer = sessions.find((s) => s.isOnlineNow) ?? null;
  const minecraft: MinecraftLookupInfo | null = mcResult?.profile
    ? { profile: mcResult.profile, server: null }
    : null;

  recordLookupEvent({
    query: rawQuery,
    resolvedNickname: steamProfile?.nickname ?? parsed.nickname ?? null,
    steamId64: steamProfile?.steamId64 ?? steamId64 ?? null,
    serverName: currentServer?.serverName ?? sessions[0]?.serverName ?? null,
    isOnlineNow: Boolean(currentServer),
    via,
  });

  return {
    query: rawQuery,
    parsed,
    queriedAt: new Date().toISOString(),
    steam: steamProfile,
    steamCandidates,
    currentServer,
    serverGeo,
    sessions,
    matchedRustServers: gmResult.matchedServers,
    a2sLiveServer: a2sResult.info,
    minecraft,
    faceit: faceitResult?.data ?? null,
    opendota: openDotaResult.data,
    cftools: cfResult?.data ?? null,
    sources,
    warnings,
  };
}
