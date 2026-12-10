import type { ApiSourceDiagnostic } from '../../src/types/tracker.ts';

const FACEIT_V4_BASE = 'https://open.faceit.com/data/v4';
const FACEIT_TIMEOUT_MS = 6000;

export async function lookupFaceitPlayer(
  steamId64?: string,
  nickname?: string
): Promise<{
  data: {
    playerId: string;
    nickname: string;
    elo: number | null;
    level: number | null;
    country: string | null;
    lastMatchAt: string | null;
    lastMatchMap: string | null;
    lastMatchRegion: string | null;
    url: string;
  } | null;
  diagnostic: ApiSourceDiagnostic;
}> {
  const startedAt = Date.now();
  const apiKey = process.env.FACEIT_API_KEY?.trim();

  if (!apiKey) {
    return {
      data: null,
      diagnostic: {
        id: 'faceit',
        name: 'FACEIT Data v4 (Опционально)',
        status: 'needs_key',
        configured: false,
        latencyMs: Date.now() - startedAt,
        summary: 'Бесплатный ключ FACEIT_API_KEY не задан — источник пропущен',
      },
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FACEIT_TIMEOUT_MS);
  try {
    const headers = {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json',
    };

    let playerUrl = '';
    if (steamId64) {
      playerUrl = `${FACEIT_V4_BASE}/players?game=cs2&game_player_id=${encodeURIComponent(
        steamId64
      )}`;
    } else if (nickname) {
      playerUrl = `${FACEIT_V4_BASE}/players?nickname=${encodeURIComponent(nickname)}`;
    } else {
      return {
        data: null,
        diagnostic: {
          id: 'faceit',
          name: 'FACEIT Data v4',
          status: 'not_found',
          configured: true,
          latencyMs: Date.now() - startedAt,
          summary: 'Нет SteamID или ника для запроса',
        },
      };
    }

    const res = await fetch(playerUrl, { signal: controller.signal, headers });
    if (!res.ok) {
      return {
        data: null,
        diagnostic: {
          id: 'faceit',
          name: 'FACEIT Data v4',
          status: 'not_found',
          configured: true,
          latencyMs: Date.now() - startedAt,
          summary: 'Игрок CS2 не найден на FACEIT',
        },
      };
    }

    const pJson = (await res.json()) as {
      player_id: string;
      nickname: string;
      country?: string;
      faceit_url?: string;
      games?: {
        cs2?: { faceit_elo?: number; skill_level?: number; region?: string };
        csgo?: { faceit_elo?: number; skill_level?: number; region?: string };
      };
    };

    let lastMatchAt: string | null = null;
    let lastMatchRegion: string | null = pJson.games?.cs2?.region ?? null;
    const lastMatchMap: string | null = null;

    const historyRes = await fetch(
      `${FACEIT_V4_BASE}/players/${encodeURIComponent(pJson.player_id)}/history?game=cs2&limit=1`,
      { signal: controller.signal, headers }
    );
    if (historyRes.ok) {
      const hJson = (await historyRes.json()) as {
        items?: Array<{ finished_at?: number; started_at?: number; region?: string }>;
      };
      const last = hJson.items?.[0];
      if (last?.finished_at || last?.started_at) {
        const ts = (last.finished_at ?? last.started_at ?? 0) * 1000;
        lastMatchAt = new Date(ts).toISOString();
      }
      if (last?.region) lastMatchRegion = last.region;
    }

    const cs2 = pJson.games?.cs2 ?? pJson.games?.csgo;

    return {
      data: {
        playerId: pJson.player_id,
        nickname: pJson.nickname,
        elo: cs2?.faceit_elo ?? null,
        level: cs2?.skill_level ?? null,
        country: pJson.country ?? null,
        lastMatchAt,
        lastMatchMap,
        lastMatchRegion,
        url:
          pJson.faceit_url?.replace('{lang}', 'en') ??
          `https://www.faceit.com/en/players/${encodeURIComponent(pJson.nickname)}`,
      },
      diagnostic: {
        id: 'faceit',
        name: 'FACEIT Data v4',
        status: 'ok',
        configured: true,
        latencyMs: Date.now() - startedAt,
        summary: `Найден ${pJson.nickname} · ${cs2?.faceit_elo ?? '—'} ELO`,
      },
    };
  } catch (err) {
    return {
      data: null,
      diagnostic: {
        id: 'faceit',
        name: 'FACEIT Data v4',
        status: 'error',
        configured: true,
        latencyMs: Date.now() - startedAt,
        summary: err instanceof Error ? err.message : 'Ошибка FACEIT API',
      },
    };
  } finally {
    clearTimeout(timer);
  }
}
