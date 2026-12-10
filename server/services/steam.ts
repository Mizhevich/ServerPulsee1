import type {
  ApiSourceDiagnostic,
  SteamAliasEntry,
  SteamProfileInfo,
} from '../../src/types/tracker.ts';
import {
  steamId64ToAccountId,
  steamId64ToSteamId2,
  steamId64ToSteamId3,
} from './steamId.ts';

const REQUEST_TIMEOUT_MS = 6500;

function extractXmlTag(xml: string, tag: string): string | null {
  const regex = new RegExp(`<${tag}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/${tag}>`, 'i');
  const match = xml.match(regex);
  return match ? match[1].trim() : null;
}

function mapPersonaState(state: number | undefined, gameExtraInfo?: string): {
  onlineState: SteamProfileInfo['onlineState'];
  label: string;
} {
  if (gameExtraInfo) {
    return { onlineState: 'in_game', label: `В игре: ${gameExtraInfo}` };
  }
  switch (state) {
    case 1:
      return { onlineState: 'online', label: 'В сети' };
    case 2:
      return { onlineState: 'away', label: 'Занят' };
    case 3:
      return { onlineState: 'away', label: 'Нет на месте' };
    case 4:
      return { onlineState: 'snooze', label: 'Спит' };
    case 5:
      return { onlineState: 'online', label: 'Хочет обменяться' };
    case 6:
      return { onlineState: 'online', label: 'Хочет поиграть' };
    default:
      return { onlineState: 'offline', label: 'Не в сети' };
  }
}

async function fetchWithTimeout(url: string): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'ServerTraceBot/1.0 (+https://steamcommunity.com)',
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 100% Free, no-key Steam Alias History JSON endpoint.
 */
async function fetchSteamAliasHistory(steamId64: string): Promise<SteamAliasEntry[]> {
  try {
    const res = await fetchWithTimeout(
      `https://steamcommunity.com/profiles/${encodeURIComponent(steamId64)}/ajaxaliases/`
    );
    if (!res.ok) return [];
    const json = (await res.json()) as Array<{
      newname?: string;
      timechanged?: string;
    }>;
    if (!Array.isArray(json)) return [];
    return json
      .filter((item) => typeof item.newname === 'string' && item.newname.trim().length > 0)
      .slice(0, 12)
      .map((item) => ({
        name: item.newname!.trim(),
        changedAt: item.timechanged ?? '',
      }));
  } catch {
    return [];
  }
}

/**
 * 100% Free, no-key Steam MiniProfile JSON endpoint.
 * Returns Steam level, avatar, persona_name, and live in_game rich presence!
 */
async function fetchSteamMiniProfile(accountId: number): Promise<{
  level: number | null;
  personaName: string | null;
  inGameName: string | null;
  inGameAppId: string | null;
  richPresence: string | null;
} | null> {
  if (!accountId || accountId <= 0) return null;
  try {
    const res = await fetchWithTimeout(
      `https://steamcommunity.com/miniprofile/${accountId}/json`
    );
    if (!res.ok) return null;
    const json = (await res.json()) as {
      level?: number;
      persona_name?: string;
      in_game?: {
        name?: string;
        appid?: number | string;
        rich_presence?: string;
      };
    };
    return {
      level: typeof json.level === 'number' ? json.level : null,
      personaName: json.persona_name ?? null,
      inGameName: json.in_game?.name ?? null,
      inGameAppId: json.in_game?.appid ? String(json.in_game.appid) : null,
      richPresence: json.in_game?.rich_presence ?? null,
    };
  } catch {
    return null;
  }
}

/**
 * 100% Free, no-key Steam Web API endpoint to check all game servers hosted at a given IP.
 */
export async function getSteamServersAtAddress(ip: string): Promise<
  Array<{ addr: string; appid: number; gamedir: string; gameport: number }>
> {
  try {
    const res = await fetchWithTimeout(
      `https://api.steampowered.com/ISteamApps/GetServersAtAddress/v1/?addr=${encodeURIComponent(
        ip
      )}`
    );
    if (!res.ok) return [];
    const json = (await res.json()) as {
      response?: {
        success?: boolean;
        servers?: Array<{
          addr?: string;
          appid?: number;
          gamedir?: string;
          gameport?: number;
        }>;
      };
    };
    return (json.response?.servers ?? [])
      .filter((s) => s.addr && s.appid)
      .map((s) => ({
        addr: s.addr ?? '',
        appid: s.appid ?? 0,
        gamedir: s.gamedir ?? '',
        gameport: s.gameport ?? 0,
      }));
  } catch {
    return [];
  }
}

export async function resolveVanityToSteamId64(vanity: string): Promise<string | null> {
  const cleanVanity = vanity.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleanVanity || cleanVanity.length < 2) return null;

  const apiKey = process.env.STEAM_API_KEY?.trim();
  if (apiKey) {
    try {
      const url = `https://api.steampowered.com/ISteamUser/ResolveVanityURL/v1/?key=${encodeURIComponent(
        apiKey
      )}&vanityurl=${encodeURIComponent(cleanVanity)}`;
      const res = await fetchWithTimeout(url);
      if (res.ok) {
        const data = (await res.json()) as {
          response?: { success?: number; steamid?: string };
        };
        if (data.response?.success === 1 && data.response.steamid) {
          return data.response.steamid;
        }
      }
    } catch {
      // Fallback to XML below
    }
  }

  try {
    const xmlUrl = `https://steamcommunity.com/id/${encodeURIComponent(cleanVanity)}/?xml=1`;
    const res = await fetchWithTimeout(xmlUrl);
    if (res.ok) {
      const xml = await res.text();
      const id64 = extractXmlTag(xml, 'steamID64');
      if (id64 && /^7656119\d{10}$/.test(id64)) {
        return id64;
      }
    }
  } catch {
    // Ignore XML fetch errors
  }

  return null;
}

async function fetchSteamXmlProfile(steamId64: string): Promise<SteamProfileInfo | null> {
  const accountId = steamId64ToAccountId(steamId64);
  const [xmlRes, miniProfile, aliasHistory] = await Promise.all([
    fetchWithTimeout(`https://steamcommunity.com/profiles/${encodeURIComponent(steamId64)}/?xml=1`),
    fetchSteamMiniProfile(accountId),
    fetchSteamAliasHistory(steamId64),
  ]);

  if (!xmlRes.ok) return null;
  const xml = await xmlRes.text();
  const parsedId = extractXmlTag(xml, 'steamID64');
  if (!parsedId) return null;

  const nickname =
    extractXmlTag(xml, 'steamID') ?? miniProfile?.personaName ?? steamId64;
  const avatarUrl =
    extractXmlTag(xml, 'avatarFull') ??
    extractXmlTag(xml, 'avatarMedium') ??
    '';
  const rawOnline = (extractXmlTag(xml, 'onlineState') ?? '').toLowerCase();
  const stateMessage = extractXmlTag(xml, 'stateMessage') ?? '';
  const cleanStateMessage = stateMessage.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const rawPrivacy = (extractXmlTag(xml, 'privacyState') ?? '').toLowerCase();
  const vacFlag = extractXmlTag(xml, 'vacBanned') === '1';

  let onlineState: SteamProfileInfo['onlineState'] = 'offline';
  let onlineStateLabel = 'Не в сети';
  let currentGameName: string | null = miniProfile?.inGameName ?? null;
  const currentGameId: string | null = miniProfile?.inGameAppId ?? null;

  if (rawOnline === 'in-game' || currentGameName) {
    onlineState = 'in_game';
    const gameMatch = cleanStateMessage.match(/In-Game\s+(.+)/i);
    if (!currentGameName && gameMatch) {
      currentGameName = gameMatch[1].trim();
    }
    onlineStateLabel = currentGameName
      ? `В игре: ${currentGameName}`
      : cleanStateMessage || 'В игре';
  } else if (rawOnline === 'online') {
    onlineState = 'online';
    onlineStateLabel = 'В сети';
  }

  const privacyState: SteamProfileInfo['privacyState'] =
    rawPrivacy === 'public'
      ? 'public'
      : rawPrivacy === 'friendsonly'
        ? 'friends_only'
        : rawPrivacy === 'private'
          ? 'private'
          : 'unknown';

  return {
    steamId64: parsedId,
    steamId2: steamId64ToSteamId2(parsedId),
    steamId3: steamId64ToSteamId3(parsedId),
    accountId: steamId64ToAccountId(parsedId),
    nickname,
    avatarUrl,
    profileUrl: `https://steamcommunity.com/profiles/${parsedId}`,
    privacyState,
    onlineState,
    onlineStateLabel,
    lastLogoff: null,
    timeCreated: null,
    countryCode: null,
    steamLevel: miniProfile?.level ?? null,
    friendsCount: null,
    richPresence: miniProfile?.richPresence ?? null,
    aliasHistory,
    currentGameId,
    currentGameName,
    currentServerIp: null,
    vacBanned: vacFlag,
    numberOfVacBans: vacFlag ? 1 : 0,
    numberOfGameBans: 0,
    daysSinceLastBan: null,
    recentGames: [],
    topOwnedGames: [],
    sourceMode: 'community_xml',
  };
}

export async function lookupSteamProfile(steamId64: string): Promise<{
  profile: SteamProfileInfo | null;
  diagnostic: ApiSourceDiagnostic;
}> {
  const startedAt = Date.now();
  const apiKey = process.env.STEAM_API_KEY?.trim();
  const accountId = steamId64ToAccountId(steamId64);

  if (apiKey) {
    try {
      const [
        summaryRes,
        bansRes,
        recentRes,
        ownedRes,
        friendsRes,
        miniProfile,
        aliasHistory,
      ] = await Promise.all([
        fetchWithTimeout(
          `https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/?key=${encodeURIComponent(
            apiKey
          )}&steamids=${encodeURIComponent(steamId64)}`
        ),
        fetchWithTimeout(
          `https://api.steampowered.com/ISteamUser/GetPlayerBans/v1/?key=${encodeURIComponent(
            apiKey
          )}&steamids=${encodeURIComponent(steamId64)}`
        ),
        fetchWithTimeout(
          `https://api.steampowered.com/IPlayerService/GetRecentlyPlayedGames/v1/?key=${encodeURIComponent(
            apiKey
          )}&steamid=${encodeURIComponent(steamId64)}&count=5`
        ),
        fetchWithTimeout(
          `https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/?key=${encodeURIComponent(
            apiKey
          )}&steamid=${encodeURIComponent(steamId64)}&include_appinfo=1&include_played_free_games=1`
        ),
        fetchWithTimeout(
          `https://api.steampowered.com/ISteamUser/GetFriendList/v1/?key=${encodeURIComponent(
            apiKey
          )}&steamid=${encodeURIComponent(steamId64)}&relationship=friend`
        ),
        fetchSteamMiniProfile(accountId),
        fetchSteamAliasHistory(steamId64),
      ]);

      if (summaryRes.ok) {
        const summaryJson = (await summaryRes.json()) as {
          response?: {
            players?: Array<{
              steamid: string;
              personaname: string;
              profileurl: string;
              avatarfull: string;
              personastate?: number;
              communityvisibilitystate?: number;
              lastlogoff?: number;
              timecreated?: number;
              loccountrycode?: string;
              gameid?: string;
              gameextrainfo?: string;
              gameserverip?: string;
            }>;
          };
        };

        const player = summaryJson.response?.players?.[0];
        if (!player) {
          return {
            profile: null,
            diagnostic: {
              id: 'steam',
              name: 'Steam Web API',
              status: 'not_found',
              configured: true,
              latencyMs: Date.now() - startedAt,
              summary: 'Профиль SteamID64 не найден',
            },
          };
        }

        let vacBanned = false;
        let numberOfVacBans = 0;
        let numberOfGameBans = 0;
        let daysSinceLastBan: number | null = null;

        if (bansRes.ok) {
          const bansJson = (await bansRes.json()) as {
            players?: Array<{
              VACBanned?: boolean;
              NumberOfVACBans?: number;
              NumberOfGameBans?: number;
              DaysSinceLastBan?: number;
            }>;
          };
          const b = bansJson.players?.[0];
          if (b) {
            vacBanned = Boolean(b.VACBanned);
            numberOfVacBans = b.NumberOfVACBans ?? 0;
            numberOfGameBans = b.NumberOfGameBans ?? 0;
            daysSinceLastBan =
              typeof b.DaysSinceLastBan === 'number' && (vacBanned || numberOfGameBans > 0)
                ? b.DaysSinceLastBan
                : null;
          }
        }

        const recentGames: SteamProfileInfo['recentGames'] = [];
        if (recentRes.ok) {
          const recentJson = (await recentRes.json()) as {
            response?: {
              games?: Array<{
                appid: number;
                name: string;
                playtime_2weeks?: number;
                playtime_forever?: number;
              }>;
            };
          };
          for (const g of recentJson.response?.games ?? []) {
            recentGames.push({
              appId: g.appid,
              name: g.name,
              playtime2WeeksMinutes: g.playtime_2weeks ?? 0,
              playtimeForeverMinutes: g.playtime_forever ?? 0,
            });
          }
        }

        let topOwnedGames: SteamProfileInfo['topOwnedGames'] = [];
        if (ownedRes.ok) {
          const ownedJson = (await ownedRes.json()) as {
            response?: {
              games?: Array<{
                appid: number;
                name?: string;
                playtime_forever?: number;
              }>;
            };
          };
          topOwnedGames = (ownedJson.response?.games ?? [])
            .filter((g) => (g.playtime_forever ?? 0) > 0 && g.name)
            .sort((a, b) => (b.playtime_forever ?? 0) - (a.playtime_forever ?? 0))
            .slice(0, 6)
            .map((g) => ({
              appId: g.appid,
              name: g.name!,
              playtimeForeverMinutes: g.playtime_forever ?? 0,
            }));
        }

        let friendsCount: number | null = null;
        if (friendsRes.ok) {
          const friendsJson = (await friendsRes.json()) as {
            friendslist?: { friends?: Array<unknown> };
          };
          if (Array.isArray(friendsJson.friendslist?.friends)) {
            friendsCount = friendsJson.friendslist!.friends.length;
          }
        }

        const stateMapped = mapPersonaState(
          player.personastate,
          player.gameextrainfo ?? miniProfile?.inGameName ?? undefined
        );
        const privacyState: SteamProfileInfo['privacyState'] =
          player.communityvisibilitystate === 3
            ? 'public'
            : player.communityvisibilitystate === 2
              ? 'friends_only'
              : player.communityvisibilitystate === 1
                ? 'private'
                : 'unknown';

        const serverIp =
          player.gameserverip && player.gameserverip !== '0.0.0.0:0'
            ? player.gameserverip
            : null;

        const profile: SteamProfileInfo = {
          steamId64: player.steamid,
          steamId2: steamId64ToSteamId2(player.steamid),
          steamId3: steamId64ToSteamId3(player.steamid),
          accountId: steamId64ToAccountId(player.steamid),
          nickname: player.personaname,
          avatarUrl: player.avatarfull,
          profileUrl: player.profileurl,
          privacyState,
          onlineState: stateMapped.onlineState,
          onlineStateLabel: stateMapped.label,
          lastLogoff: player.lastlogoff
            ? new Date(player.lastlogoff * 1000).toISOString()
            : null,
          timeCreated: player.timecreated
            ? new Date(player.timecreated * 1000).toISOString()
            : null,
          countryCode: player.loccountrycode ?? null,
          steamLevel: miniProfile?.level ?? null,
          friendsCount,
          richPresence: miniProfile?.richPresence ?? null,
          aliasHistory,
          currentGameId: player.gameid ?? miniProfile?.inGameAppId ?? null,
          currentGameName: player.gameextrainfo ?? miniProfile?.inGameName ?? null,
          currentServerIp: serverIp,
          vacBanned,
          numberOfVacBans,
          numberOfGameBans,
          daysSinceLastBan,
          recentGames,
          topOwnedGames,
          sourceMode: 'web_api',
        };

        return {
          profile,
          diagnostic: {
            id: 'steam',
            name: 'Steam Web API (Бесплатно)',
            status: 'ok',
            configured: true,
            latencyMs: Date.now() - startedAt,
            summary: serverIp
              ? `Профиль получен · активный сервер ${serverIp}`
              : `Профиль получен (${profile.onlineStateLabel})`,
          },
        };
      }
    } catch (err) {
      return {
        profile: null,
        diagnostic: {
          id: 'steam',
          name: 'Steam Web API',
          status: 'error',
          configured: true,
          latencyMs: Date.now() - startedAt,
          summary: err instanceof Error ? err.message : 'Ошибка запроса Steam Web API',
        },
      };
    }
  }

  try {
    const xmlProfile = await fetchSteamXmlProfile(steamId64);
    if (xmlProfile) {
      return {
        profile: xmlProfile,
        diagnostic: {
          id: 'steam',
          name: 'Steam XML + MiniProfile (Без ключа)',
          status: 'ok',
          configured: true,
          latencyMs: Date.now() - startedAt,
          summary: xmlProfile.richPresence
            ? `Профиль получен · Rich Presence: ${xmlProfile.richPresence}`
            : `Профиль получен (${xmlProfile.onlineStateLabel})`,
        },
      };
    }
    return {
      profile: null,
      diagnostic: {
        id: 'steam',
        name: 'Steam XML + MiniProfile',
        status: 'not_found',
        configured: true,
        latencyMs: Date.now() - startedAt,
        summary: 'Профиль не найден или скрыт',
      },
    };
  } catch (err) {
    return {
      profile: null,
      diagnostic: {
        id: 'steam',
        name: 'Steam XML + MiniProfile',
        status: 'error',
        configured: true,
        latencyMs: Date.now() - startedAt,
        summary: err instanceof Error ? err.message : 'Ошибка загрузки профиля Steam',
      },
    };
  }
}
