import type { ApiSourceDiagnostic } from '../../src/types/tracker.ts';

const CFTOOLS_BASE = 'https://data.cftools.cloud/v1';
const CFTOOLS_TIMEOUT_MS = 6500;

let cachedToken: { token: string; expiresAt: number } | null = null;

async function getCfToolsToken(): Promise<{ token: string | null; reason?: string }> {
  const appId = process.env.CFTOOLS_APP_ID?.trim();
  const secret = process.env.CFTOOLS_SECRET?.trim();
  if (!appId || !secret) return { token: null };

  if (appId.startsWith('http') || secret.startsWith('http')) {
    return {
      token: null,
      reason:
        'В CFTOOLS_APP_ID или CFTOOLS_SECRET вставлена ссылка вместо кода. Нужны Application ID и Secret.',
    };
  }

  if (cachedToken && Date.now() < cachedToken.expiresAt - 60_000) {
    return { token: cachedToken.token };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CFTOOLS_TIMEOUT_MS);
  try {
    const res = await fetch(`${CFTOOLS_BASE}/auth/register`, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ application_id: appId, secret }),
    });
    if (!res.ok) {
      return {
        token: null,
        reason: `CFTools отклонил ключи (HTTP ${res.status}) — проверьте Application ID и Secret`,
      };
    }
    const json = (await res.json()) as { token?: string };
    if (json.token) {
      cachedToken = {
        token: json.token,
        expiresAt: Date.now() + 23 * 60 * 60 * 1000,
      };
      return { token: json.token };
    }
    return { token: null, reason: 'CFTools не вернул токен авторизации' };
  } finally {
    clearTimeout(timer);
  }
}

export async function lookupCfToolsPlayer(steamId64?: string): Promise<{
  data: {
    cftoolsId: string;
    lastSeen: string | null;
    playtimeSeconds: number | null;
    serverName: string | null;
  } | null;
  diagnostic: ApiSourceDiagnostic;
}> {
  const startedAt = Date.now();
  const appId = process.env.CFTOOLS_APP_ID?.trim();
  const secret = process.env.CFTOOLS_SECRET?.trim();

  if (!appId || !secret) {
    return {
      data: null,
      diagnostic: {
        id: 'cftools',
        name: 'CFTools Cloud (DayZ)',
        status: 'needs_key',
        configured: false,
        latencyMs: Date.now() - startedAt,
        summary: 'Требуются CFTOOLS_APP_ID и CFTOOLS_SECRET для DayZ-статистики',
      },
    };
  }

  if (!steamId64) {
    return {
      data: null,
      diagnostic: {
        id: 'cftools',
        name: 'CFTools Cloud (DayZ)',
        status: 'not_found',
        configured: true,
        latencyMs: Date.now() - startedAt,
        summary: 'Для поиска в CFTools требуется SteamID64',
      },
    };
  }

  try {
    const authRes = await getCfToolsToken();
    if (!authRes.token) {
      return {
        data: null,
        diagnostic: {
          id: 'cftools',
          name: 'CFTools Cloud (DayZ)',
          status: 'error',
          configured: true,
          latencyMs: Date.now() - startedAt,
          summary: authRes.reason ?? 'Не удалось авторизоваться в CFTools API',
        },
      };
    }
    const token = authRes.token;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CFTOOLS_TIMEOUT_MS);
    try {
      const res = await fetch(
        `${CFTOOLS_BASE}/users/lookup?identifier=${encodeURIComponent(steamId64)}`,
        {
          signal: controller.signal,
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      if (!res.ok) {
        return {
          data: null,
          diagnostic: {
            id: 'cftools',
            name: 'CFTools Cloud (DayZ)',
            status: 'not_found',
            configured: true,
            latencyMs: Date.now() - startedAt,
            summary: 'Игрок не найден в базе CFTools',
          },
        };
      }
      const json = (await res.json()) as {
        status?: boolean;
        cftools_id?: string;
        updated_at?: string;
      };
      if (!json.cftools_id) {
        return {
          data: null,
          diagnostic: {
            id: 'cftools',
            name: 'CFTools Cloud (DayZ)',
            status: 'not_found',
            configured: true,
            latencyMs: Date.now() - startedAt,
            summary: 'Профиль CFTools не найден',
          },
        };
      }

      return {
        data: {
          cftoolsId: json.cftools_id,
          lastSeen: json.updated_at ?? null,
          playtimeSeconds: null,
          serverName: null,
        },
        diagnostic: {
          id: 'cftools',
          name: 'CFTools Cloud (DayZ)',
          status: 'ok',
          configured: true,
          latencyMs: Date.now() - startedAt,
          summary: `Найден CFTools ID ${json.cftools_id}`,
        },
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    return {
      data: null,
      diagnostic: {
        id: 'cftools',
        name: 'CFTools Cloud (DayZ)',
        status: 'error',
        configured: true,
        latencyMs: Date.now() - startedAt,
        summary: err instanceof Error ? err.message : 'Ошибка запроса CFTools',
      },
    };
  }
}
