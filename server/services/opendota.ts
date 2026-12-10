import type { ApiSourceDiagnostic } from '../../src/types/tracker.ts';

const OPENDOTA_BASE = 'https://api.opendota.com/api';
const OPENDOTA_TIMEOUT_MS = 6000;

const DOTA_CLUSTER_REGIONS: Record<number, string> = {
  111: 'US West',
  121: 'US East',
  131: 'Europe West',
  132: 'Europe West',
  133: 'Europe West',
  134: 'Europe West',
  135: 'Europe West',
  136: 'Europe West',
  137: 'Europe West',
  138: 'Europe West',
  144: 'South Korea',
  151: 'SE Asia',
  152: 'SE Asia',
  153: 'SE Asia',
  154: 'SE Asia',
  161: 'China',
  171: 'Australia',
  181: 'Russia (Stockholm)',
  182: 'Russia (Stockholm)',
  183: 'Russia (Stockholm)',
  184: 'Russia (Stockholm)',
  185: 'Russia (Stockholm)',
  186: 'Russia (Stockholm)',
  187: 'Russia (Stockholm)',
  188: 'Russia (Stockholm)',
  191: 'Europe East (Vienna)',
  192: 'Europe East (Vienna)',
  193: 'Europe East (Vienna)',
  201: 'South America',
  202: 'South America',
  204: 'South America',
  211: 'South Africa',
  223: 'China',
  231: 'China',
  242: 'Chile',
  251: 'Peru',
  261: 'India',
  271: 'Japan',
};

export async function lookupOpenDotaPlayer(accountId?: number): Promise<{
  data: {
    accountId: number;
    nickname: string | null;
    rankTier: number | null;
    lastMatchAt: string | null;
    lastMatchHeroId: number | null;
    clusterRegion: string | null;
    url: string;
  } | null;
  diagnostic: ApiSourceDiagnostic;
}> {
  const startedAt = Date.now();
  if (!accountId || accountId <= 0) {
    return {
      data: null,
      diagnostic: {
        id: 'opendota',
        name: 'OpenDota API',
        status: 'not_found',
        configured: true,
        latencyMs: Date.now() - startedAt,
        summary: 'Для OpenDota требуется SteamID / AccountID',
      },
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OPENDOTA_TIMEOUT_MS);
  try {
    const [playerRes, matchesRes] = await Promise.allSettled([
      fetch(`${OPENDOTA_BASE}/players/${accountId}`, { signal: controller.signal }),
      fetch(`${OPENDOTA_BASE}/players/${accountId}/recentMatches`, { signal: controller.signal }),
    ]);

    if (playerRes.status !== 'fulfilled' || !playerRes.value.ok) {
      return {
        data: null,
        diagnostic: {
          id: 'opendota',
          name: 'OpenDota API',
          status: 'not_found',
          configured: true,
          latencyMs: Date.now() - startedAt,
          summary: 'Профиль Dota 2 не найден',
        },
      };
    }

    const pJson = (await playerRes.value.json()) as {
      rank_tier?: number | null;
      profile?: { personaname?: string; account_id?: number };
    };

    let lastMatchAt: string | null = null;
    let lastMatchHeroId: number | null = null;
    let clusterRegion: string | null = null;

    if (matchesRes.status === 'fulfilled' && matchesRes.value.ok) {
      const mJson = (await matchesRes.value.json()) as Array<{
        start_time?: number;
        duration?: number;
        hero_id?: number;
        cluster?: number;
      }>;
      const last = mJson?.[0];
      if (last?.start_time) {
        const endTs = (last.start_time + (last.duration ?? 0)) * 1000;
        lastMatchAt = new Date(endTs).toISOString();
      }
      if (last?.hero_id) lastMatchHeroId = last.hero_id;
      if (last?.cluster) {
        clusterRegion = DOTA_CLUSTER_REGIONS[last.cluster] ?? `Cluster #${last.cluster}`;
      }
    }

    if (!pJson.profile && !lastMatchAt) {
      return {
        data: null,
        diagnostic: {
          id: 'opendota',
          name: 'OpenDota API',
          status: 'not_found',
          configured: true,
          latencyMs: Date.now() - startedAt,
          summary: 'Матчи Dota 2 не открыты для публичного доступа',
        },
      };
    }

    return {
      data: {
        accountId,
        nickname: pJson.profile?.personaname ?? null,
        rankTier: pJson.rank_tier ?? null,
        lastMatchAt,
        lastMatchHeroId,
        clusterRegion,
        url: `https://www.opendota.com/players/${accountId}`,
      },
      diagnostic: {
        id: 'opendota',
        name: 'OpenDota API',
        status: 'ok',
        configured: true,
        latencyMs: Date.now() - startedAt,
        summary: lastMatchAt
          ? `Последний матч Dota 2 найден (${clusterRegion ?? 'регион неизвестен'})`
          : 'Профиль Dota 2 найден',
      },
    };
  } catch (err) {
    return {
      data: null,
      diagnostic: {
        id: 'opendota',
        name: 'OpenDota API',
        status: 'error',
        configured: true,
        latencyMs: Date.now() - startedAt,
        summary: err instanceof Error ? err.message : 'Ошибка OpenDota API',
      },
    };
  } finally {
    clearTimeout(timer);
  }
}
