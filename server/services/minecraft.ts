import type { ApiSourceDiagnostic, MinecraftLookupInfo } from '../../src/types/tracker.ts';

const MC_TIMEOUT_MS = 5500;

async function fetchMc(url: string): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MC_TIMEOUT_MS);
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'ServerTraceBot/1.0' },
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function lookupMinecraftPlayer(username: string): Promise<{
  profile: MinecraftLookupInfo['profile'];
  diagnostic: ApiSourceDiagnostic;
}> {
  const startedAt = Date.now();
  const clean = username.trim();
  if (!/^[a-zA-Z0-9_]{3,16}$/.test(clean)) {
    return {
      profile: null,
      diagnostic: {
        id: 'minecraft',
        name: 'Mojang / Minecraft (Бесплатно)',
        status: 'not_found',
        configured: true,
        latencyMs: 0,
        summary: 'Формат ника не соответствует профилю Minecraft',
      },
    };
  }

  try {
    const res = await fetchMc(
      `https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(clean)}`
    );
    if (!res.ok) {
      return {
        profile: null,
        diagnostic: {
          id: 'minecraft',
          name: 'Mojang / Minecraft (Бесплатно)',
          status: 'not_found',
          configured: true,
          latencyMs: Date.now() - startedAt,
          summary: 'Лицензионный профиль Minecraft с таким ником не найден',
        },
      };
    }
    const json = (await res.json()) as { id?: string; name?: string };
    if (!json.id || !json.name) {
      return {
        profile: null,
        diagnostic: {
          id: 'minecraft',
          name: 'Mojang / Minecraft (Бесплатно)',
          status: 'not_found',
          configured: true,
          latencyMs: Date.now() - startedAt,
          summary: 'Профиль Mojang не найден',
        },
      };
    }

    return {
      profile: {
        uuid: json.id,
        username: json.name,
        avatarUrl: `https://mc-heads.net/avatar/${encodeURIComponent(json.id)}/64`,
      },
      diagnostic: {
        id: 'minecraft',
        name: 'Mojang / Minecraft (Бесплатно)',
        status: 'ok',
        configured: true,
        latencyMs: Date.now() - startedAt,
        summary: `Найден Minecraft-аккаунт ${json.name} (UUID)`,
      },
    };
  } catch (err) {
    return {
      profile: null,
      diagnostic: {
        id: 'minecraft',
        name: 'Mojang / Minecraft (Бесплатно)',
        status: 'error',
        configured: true,
        latencyMs: Date.now() - startedAt,
        summary: err instanceof Error ? err.message : 'Ошибка Mojang API',
      },
    };
  }
}

export async function queryMinecraftServer(address: string): Promise<{
  server: MinecraftLookupInfo['server'];
  diagnostic: ApiSourceDiagnostic;
}> {
  const startedAt = Date.now();
  const clean = address.trim();
  if (!clean || !/^[a-zA-Z0-9.-]+(:\d{2,5})?$/.test(clean)) {
    return {
      server: null,
      diagnostic: {
        id: 'minecraft',
        name: 'mcsrvstat.us v3 (Бесплатно)',
        status: 'error',
        configured: true,
        latencyMs: 0,
        summary: 'Некорректный адрес Minecraft-сервера',
      },
    };
  }

  try {
    const res = await fetchMc(`https://api.mcsrvstat.us/3/${encodeURIComponent(clean)}`);
    if (!res.ok) {
      return {
        server: null,
        diagnostic: {
          id: 'minecraft',
          name: 'mcsrvstat.us v3 (Бесплатно)',
          status: 'not_found',
          configured: true,
          latencyMs: Date.now() - startedAt,
          summary: 'Сервер Minecraft недоступен',
        },
      };
    }
    const json = (await res.json()) as {
      online?: boolean;
      ip?: string;
      port?: number;
      hostname?: string;
      version?: string;
      motd?: { clean?: string[] };
      players?: {
        online?: number;
        max?: number;
        list?: Array<{ name?: string }>;
      };
    };

    if (!json.online) {
      return {
        server: null,
        diagnostic: {
          id: 'minecraft',
          name: 'mcsrvstat.us v3 (Бесплатно)',
          status: 'not_found',
          configured: true,
          latencyMs: Date.now() - startedAt,
          summary: 'Minecraft-сервер офлайн или не отвечает',
        },
      };
    }

    const host = json.hostname ?? json.ip ?? clean;
    const port = json.port ?? 25565;
    const motd = (json.motd?.clean ?? []).join(' ').trim() || host;
    const sample = (json.players?.list ?? [])
      .map((p) => p.name ?? '')
      .filter(Boolean);

    return {
      server: {
        host,
        port,
        online: true,
        motd,
        version: json.version ?? null,
        playersOnline: json.players?.online ?? 0,
        playersMax: json.players?.max ?? 0,
        playerSample: sample,
      },
      diagnostic: {
        id: 'minecraft',
        name: 'mcsrvstat.us v3 (Бесплатно)',
        status: 'ok',
        configured: true,
        latencyMs: Date.now() - startedAt,
        summary: `${host}:${port} (${json.players?.online ?? 0}/${json.players?.max ?? 0})`,
      },
    };
  } catch (err) {
    return {
      server: null,
      diagnostic: {
        id: 'minecraft',
        name: 'mcsrvstat.us v3 (Бесплатно)',
        status: 'error',
        configured: true,
        latencyMs: Date.now() - startedAt,
        summary: err instanceof Error ? err.message : 'Ошибка mcsrvstat.us',
      },
    };
  }
}
