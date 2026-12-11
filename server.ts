import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import path from 'path';
import type { SystemIntegrationStatus } from './src/types/tracker.ts';
import {
  ensureTelegramWebhookForHost,
  getTelegramBotInstance,
  getTelegramBotStatus,
  handleBotCommand,
  initTelegramBot,
  sendTelegramPushMessage,
} from './server/bot/telegram.ts';
import { queryA2SServer } from './server/services/a2s.ts';
import { runMultiApiPlayerLookup } from './server/services/aggregator.ts';
import {
  indexTopRustServersInBackground,
  searchGameMonitoringServers,
} from './server/services/gamemonitoring.ts';
import {
  pollAllMonitoredServers,
  pollSingleMonitoredServer,
  runServerlessBackgroundTick,
  startBackgroundPollers,
} from './server/services/poller.ts';
import {
  addMonitoredServer,
  clearAllSightings,
  clearRecentQueries,
  createOrGetTelegramPairing,
  getStoreSnapshot,
  getTelegramPairingByToken,
  removeMonitoredServer,
  removeOfflineMonitoredServers,
  removeWatchlistItem,
  syncUserWatchlistToTelegram,
  unlinkTelegramByChatId,
} from './server/store/trackerStore.ts';

const PORT = Number(process.env.PORT) || 3000;

export const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));

function getRequestOrigin(req: express.Request): string | undefined {
  const host = req.get('x-forwarded-host') || req.get('host');
  if (!host) return undefined;
  const proto = req.get('x-forwarded-proto') || (host.includes('localhost') ? 'http' : 'https');
  return `${proto}://${host}`;
}

// Fast 24/7 uptime healthcheck & serverless cron endpoint
app.get(['/health', '/api/health', '/api/cron/poll'], async (req, res) => {
  if (process.env.VERCEL) {
    await ensureTelegramWebhookForHost(getRequestOrigin(req));
    await runServerlessBackgroundTick(sendTelegramPushMessage);
  }
  res.json({ ok: true, uptime: Math.round(process.uptime()) });
});

// 1. Public-safe system status (no envVar names, secret hints, or key status exposed)
app.get('/api/status', async (req, res) => {
  if (process.env.VERCEL) {
    await ensureTelegramWebhookForHost(getRequestOrigin(req));
  }
  const store = getStoreSnapshot();
  const tg = getTelegramBotStatus();

  const payload: SystemIntegrationStatus = {
    telegramBot: {
      running: tg.running,
      username: tg.username,
    },
    stats: {
      monitoredServers: store.monitoredServers.length,
      cachedSightings: store.sightings.length,
    },
  };

  res.json(payload);
});

  // 2. Multi-API Player & Server Lookup (returns full API source diagnostics for Admin)
  app.post('/api/lookup', async (req, res) => {
    const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
    if (!query || query.length > 200) {
      res
        .status(400)
        .json({ error: 'Введите корректный ник, SteamID или ссылку на профиль Steam.' });
      return;
    }
    try {
      const result = await runMultiApiPlayerLookup(query, 'web');
      const adminCaller = isRequestAdmin(req);
      res.json(adminCaller ? result : { ...result, sources: [] });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Ошибка выполнения поиска',
      });
    }
  });

  // 3. Direct A2S UDP Server Query
  app.post('/api/a2s/query', async (req, res) => {
    const ip = typeof req.body?.ip === 'string' ? req.body.ip.trim() : '';
    const port = Number(req.body?.port);
    if (!ip || !Number.isInteger(port) || port < 1 || port > 65535) {
      res.status(400).json({ error: 'Укажите корректный IP/домен и порт (1–65535).' });
      return;
    }
    try {
      const info = await queryA2SServer(ip, port);
      res.json(info);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Сервер не отвечает на A2S-запрос',
      });
    }
  });

  // 4. Free GameMonitoring Server Discovery (no API key)
  app.get('/api/servers/discover', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const game = typeof req.query.game === 'string' ? req.query.game : undefined;
    try {
      const servers = await searchGameMonitoringServers(q, game, 18);
      res.json({ servers });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Ошибка поиска серверов GameMonitoring',
      });
    }
  });

  // 4b. Auto-import live populated servers into local A2S monitoring (100% free)
  app.post('/api/servers/auto-import', async (req, res) => {
    const game = typeof req.body?.game === 'string' ? req.body.game : 'rust';
    try {
      const discovered = await searchGameMonitoringServers('', game, 10);
      const candidates = discovered.filter((s) => s.players > 0).slice(0, 6);
      let importedCount = 0;

      for (const srv of candidates) {
        try {
          const info = await queryA2SServer(srv.ip, srv.queryPort);
          const entry = addMonitoredServer({
            id: `${info.ip}:${info.port}`,
            ip: info.ip,
            port: info.port,
            label: info.name || srv.name,
            game: info.game || srv.game,
            map: info.map || srv.map,
            players: info.players,
            maxPlayers: info.maxPlayers,
            lastPolledAt: info.queriedAt,
            lastError: null,
            addedAt: new Date().toISOString(),
          });
          await pollSingleMonitoredServer(entry.id);
          importedCount += 1;
        } catch {
          // Skip servers that reject direct A2S UDP
        }
      }

      res.json({ importedCount });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Ошибка авто-импорта серверов',
      });
    }
  });

  // 5. Monitored A2S Servers Management & Sightings
  app.get('/api/servers/monitored', (_req, res) => {
    const store = getStoreSnapshot();
    res.json({
      servers: store.monitoredServers,
      sightings: store.sightings.slice(0, 60),
    });
  });

  app.post('/api/servers/monitored', async (req, res) => {
    const ip = typeof req.body?.ip === 'string' ? req.body.ip.trim() : '';
    const port = Number(req.body?.port);
    if (!ip || !Number.isInteger(port) || port < 1 || port > 65535) {
      res.status(400).json({ error: 'Некорректный IP или порт.' });
      return;
    }

    try {
      const info = await queryA2SServer(ip, port);
      const entry = addMonitoredServer({
        id: `${info.ip}:${info.port}`,
        ip: info.ip,
        port: info.port,
        label: info.name || `${info.ip}:${info.port}`,
        game: info.game || null,
        map: info.map || null,
        players: info.players,
        maxPlayers: info.maxPlayers,
        lastPolledAt: info.queriedAt,
        lastError: null,
        addedAt: new Date().toISOString(),
      });
      await pollSingleMonitoredServer(entry.id);
      res.json({ server: entry, info });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Не удалось подключиться к серверу по A2S',
      });
    }
  });

  app.post('/api/servers/monitored/:id/poll', async (req, res) => {
    const id = decodeURIComponent(req.params.id);
    const info = await pollSingleMonitoredServer(id);
    if (!info) {
      res.status(404).json({ error: 'Сервер не найден или не ответил на A2S-запрос.' });
      return;
    }
    res.json({ info });
  });

  // Public callers cannot enumerate or wipe global watchlists (personal watchlists live in Firebase per-user)
  app.get('/api/watchlist', (_req, res) => {
    res.json({ items: [] });
  });

  // Admin authentication helper (no hardcoded credentials; uses runtime env/secrets or generated local owner key)
  const ADMIN_KEY_FILE = path.resolve(process.cwd(), 'data', 'admin-owner-key.txt');
  const ADMIN_EMAIL_FILE = path.resolve(process.cwd(), 'data', 'admin-owner-email.txt');

  function ensureLocalOwnerKey(): string {
    try {
      const dataDir = path.dirname(ADMIN_KEY_FILE);
      if (!fs.existsSync(dataDir)) {
        fs.mkdirSync(dataDir, { recursive: true });
      }
      if (fs.existsSync(ADMIN_KEY_FILE)) {
        const existing = fs.readFileSync(ADMIN_KEY_FILE, 'utf-8').trim();
        if (existing.length >= 8) return existing;
      }
      const generated = crypto.randomBytes(8).toString('hex');
      fs.writeFileSync(ADMIN_KEY_FILE, generated, 'utf-8');
      return generated;
    } catch {
      return process.env.ADMIN_KEY?.trim() || crypto.randomBytes(8).toString('hex');
    }
  }

  function getValidAdminKeys(): string[] {
    const keys: string[] = [];
    const envKey = process.env.ADMIN_KEY?.trim();
    if (envKey) keys.push(envKey);
    const tgToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
    if (tgToken && tgToken.length >= 20) {
      keys.push(tgToken.slice(-10));
      keys.push(tgToken);
    }
    const localKey = ensureLocalOwnerKey();
    if (localKey) keys.push(localKey);
    return keys;
  }

  function createAdminSessionToken(): string {
    const primarySecret =
      process.env.ADMIN_KEY?.trim() ||
      process.env.TELEGRAM_BOT_TOKEN?.trim() ||
      ensureLocalOwnerKey();
    return crypto
      .createHmac('sha256', primarySecret)
      .update('serverpulsee_owner_session_v1')
      .digest('hex');
  }

  function isRequestAdmin(req: express.Request): boolean {
    const token = (req.header('x-admin-token') || '').trim();
    if (!token) return false;
    const expected = createAdminSessionToken();
    if (token.length !== expected.length) return false;
    return crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected));
  }

  const BUILTIN_ADMIN_EMAILS = ['undone655@gmail.com', 'migosasha97@gmail.com'];

  function getFirebaseWebApiKey(): string | null {
    if (process.env.FIREBASE_API_KEY?.trim()) {
      return process.env.FIREBASE_API_KEY.trim();
    }
    try {
      const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
      if (fs.existsSync(cfgPath)) {
        const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as { apiKey?: string };
        if (parsed.apiKey?.trim()) return parsed.apiKey.trim();
      }
    } catch {
      // Ignore config read errors
    }
    return null;
  }

  function getAllowedAdminEmails(): Set<string> {
    const allowed = new Set<string>(BUILTIN_ADMIN_EMAILS);
    const fromEnv = [process.env.ADMIN_EMAIL || '', process.env.ADMIN_EMAILS || '']
      .join(',')
      .split(/[,\s;]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    for (const email of fromEnv) allowed.add(email);
    try {
      if (fs.existsSync(ADMIN_EMAIL_FILE)) {
        const fileEmails = fs
          .readFileSync(ADMIN_EMAIL_FILE, 'utf-8')
          .split(/[\r\n,\s;]+/)
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean);
        for (const email of fileEmails) allowed.add(email);
      }
    } catch {
      // Ignore file read errors
    }
    return allowed;
  }

  async function verifyGoogleOrFirebaseIdToken(
    idToken: string
  ): Promise<{ email: string; displayName: string; uid: string } | null> {
    const firebaseApiKey = getFirebaseWebApiKey();
    if (firebaseApiKey) {
      try {
        const lookupRes = await fetch(
          `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseApiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ idToken }),
          }
        );
        if (lookupRes.ok) {
          const data = (await lookupRes.json()) as {
            users?: Array<{
              localId?: string;
              email?: string;
              emailVerified?: boolean;
              displayName?: string;
            }>;
          };
          const u = data.users?.[0];
          if (u?.email && u.emailVerified === true) {
            return {
              email: u.email.trim().toLowerCase(),
              displayName: (u.displayName || u.email.split('@')[0] || 'Администратор').trim(),
              uid: u.localId || 'owner_flade2',
            };
          }
        }
      } catch {
        // Fall through to OAuth tokeninfo fallback
      }
    }

    try {
      const verifyRes = await fetch(
        `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`
      );
      if (verifyRes.ok) {
        const info = (await verifyRes.json()) as {
          email?: string;
          email_verified?: string;
          name?: string;
          sub?: string;
        };
        if (info.email && info.email_verified === 'true') {
          return {
            email: info.email.trim().toLowerCase(),
            displayName: (info.name || info.email.split('@')[0] || 'Администратор').trim(),
            uid: info.sub || 'owner_flade2',
          };
        }
      }
    } catch {
      // Ignore fallback errors
    }

    return null;
  }

  app.post('/api/admin/login', async (req, res) => {
    const login = typeof req.body?.login === 'string' ? req.body.login.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
    const idToken = typeof req.body?.idToken === 'string' ? req.body.idToken.trim() : '';

    // Option 1: Verified Firebase / Google ID token for allowed admin emails
    if (idToken) {
      const verified = await verifyGoogleOrFirebaseIdToken(idToken);
      const allowedEmails = getAllowedAdminEmails();
      if (verified && allowedEmails.has(verified.email)) {
        res.json({
          ok: true,
          adminToken: createAdminSessionToken(),
          ownerProfile: {
            uid: verified.uid,
            displayName: `${verified.displayName} (Админ)`,
            email: verified.email,
            syncToken: 'owner_flade2_master_sync_token',
          },
        });
        return;
      }
      if (!password) {
        res.status(403).json({ error: 'Этот Google-аккаунт не входит в список администраторов.' });
        return;
      }
    }

    // Option 2: Direct owner login + secret key
    const validLogins = ['flade2', 'admin', 'flade_admin', 'mizhevich'];
    const validKeys = getValidAdminKeys();
    const loginOk = !login || validLogins.includes(login);
    const keyOk = password.length >= 6 && validKeys.includes(password);

    if (!loginOk || !keyOk) {
      res.status(401).json({
        error: 'Неверный логин или секретный ключ администратора.',
      });
      return;
    }

    res.json({
      ok: true,
      adminToken: createAdminSessionToken(),
      ownerProfile: {
        uid: 'owner_flade2',
        displayName: 'Flade2 (Владелец)',
        email: 'undone655@gmail.com',
        syncToken: 'owner_flade2_master_sync_token',
      },
    });
  });

  function buildAdminApiIntegrationsList() {
    const tg = getTelegramBotStatus();
    const hasSteamKey = Boolean(process.env.STEAM_API_KEY?.trim());
    const hasFaceitKey = Boolean(process.env.FACEIT_API_KEY?.trim());
    const hasCfTools = Boolean(
      process.env.CFTOOLS_APP_ID?.trim() && process.env.CFTOOLS_SECRET?.trim()
    );
    const hasTgToken = Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim());
    const store = getStoreSnapshot();

    return [
      {
        id: 'steam_community',
        name: 'Steam Community XML / MiniProfile / AjaxAliases',
        category: 'Steam Core',
        endpoint: 'steamcommunity.com',
        mode: 'Бесплатный (без ключа)',
        status: 'active' as const,
        latencyMs: null as number | null,
        details: 'Профили Steam, прошлые ники (AjaxAliases), уровень, друзья, статус В игре и Rich Presence',
      },
      {
        id: 'steam_web_api',
        name: 'Steam Web API (ISteamUser / GetPlayerBans / GetServersAtAddress)',
        category: 'Steam Core',
        endpoint: 'api.steampowered.com',
        mode: hasSteamKey ? 'API-ключ подключён' : 'Публичный режим (GetServersAtAddress + XML)',
        status: 'active' as const,
        latencyMs: null as number | null,
        details: hasSteamKey
          ? 'Расширенный доступ к VAC/Game-банам, списку игр и времени в играх'
          : 'Работает проверка портов IP (GetServersAtAddress) и XML-резерв без ключа',
      },
      {
        id: 'gamemonitoring',
        name: 'GameMonitoring Server & Player API',
        category: 'Игровые серверы',
        endpoint: 'api.gamemonitoring.ru',
        mode: 'Бесплатный (без ключа)',
        status: 'active' as const,
        latencyMs: null as number | null,
        details: 'Каталог серверов Rust, DayZ, CS2, Garry’s Mod, ARK, Squad и поиск игроков онлайн',
      },
      {
        id: 'rust_multi',
        name: 'Rust Multi-Source Indexer (BattleMetrics Public + Rust Servers)',
        category: 'Rust',
        endpoint: 'api.battlemetrics.com / gamemonitoring',
        mode: 'Бесплатный (без ключа)',
        status: 'active' as const,
        latencyMs: null as number | null,
        details: 'Фоновая индексация топ-серверов Rust, поиск по нику, рейты (x2/x5), FPS, карта и дата вайпа',
      },
      {
        id: 'valve_a2s',
        name: 'Valve A2S UDP Direct Query Engine',
        category: 'Прямой протокол',
        endpoint: 'UDP dgram (A2S_INFO / A2S_PLAYER / A2S_RULES)',
        mode: 'Встроенный UDP-движок',
        status: 'active' as const,
        latencyMs: null as number | null,
        details: `Прямой опрос игровых серверов по IP:Port · В мониторинге: ${store.monitoredServers.length} серв.`,
      },
      {
        id: 'opendota',
        name: 'OpenDota Dota 2 API',
        category: 'Игры Valve',
        endpoint: 'api.opendota.com',
        mode: 'Бесплатный (без ключа)',
        status: 'active' as const,
        latencyMs: null as number | null,
        details: 'История матчей Dota 2, время последней игры и регион сервера по SteamID3',
      },
      {
        id: 'minecraft',
        name: 'Mojang UUID API & MCSrvStat',
        category: 'Minecraft',
        endpoint: 'api.mojang.com / api.mcsrvstat.us',
        mode: 'Бесплатный (без ключа)',
        status: 'active' as const,
        latencyMs: null as number | null,
        details: 'Поиск лицензионных профилей Minecraft (UUID) и прямой опрос серверов Minecraft',
      },
      {
        id: 'geoip',
        name: 'GeoIP Server Locator',
        category: 'Сеть и локация',
        endpoint: 'ipwho.is / ip-api.com',
        mode: 'Бесплатный (без ключа)',
        status: 'active' as const,
        latencyMs: null as number | null,
        details: 'Определение страны, города, хостинг-провайдера и ASN найденного игрового сервера',
      },
      {
        id: 'faceit',
        name: 'FACEIT CS2 Data API',
        category: 'CS2',
        endpoint: 'open.faceit.com',
        mode: hasFaceitKey ? 'API-ключ подключён' : 'Публичный поиск (резерв)',
        status: hasFaceitKey ? ('active' as const) : ('standby' as const),
        latencyMs: null as number | null,
        details: hasFaceitKey
          ? 'Полный доступ к ELO, уровню FACEIT и дате последнего матча CS2'
          : 'Работает публичный веб-поиск профиля (для детального ELO можно задать FACEIT_API_KEY)',
      },
      {
        id: 'cftools',
        name: 'CFTools Cloud DayZ API',
        category: 'DayZ',
        endpoint: 'data.cftools.cloud',
        mode: hasCfTools ? 'OAuth2 App подключён' : 'Опциональный модуль',
        status: hasCfTools ? ('active' as const) : ('standby' as const),
        latencyMs: null as number | null,
        details: hasCfTools
          ? 'Активен поиск CFTools ID и истории сессий DayZ'
          : 'В режиме ожидания (активируется при добавлении CFTOOLS_APP_ID и CFTOOLS_SECRET)',
      },
      {
        id: 'telegram_bot',
        name: 'Telegram Bot API (grammY Engine)',
        category: 'Уведомления и Бот',
        endpoint: 'api.telegram.org',
        mode: tg.running
          ? `Онлайн (${tg.mode === 'webhook' ? 'Webhook' : '24/7 Polling'})`
          : hasTgToken
            ? 'Переподключение...'
            : 'Локальный симулятор (токен не задан)',
        status: tg.running ? ('active' as const) : ('standby' as const),
        latencyMs: null as number | null,
        details: tg.username
          ? `Подключён бот @${tg.username} · Команды /find, /rust, /watch, /link активны`
          : 'Симулятор команд на сайте активен; для живого бота используется TELEGRAM_BOT_TOKEN',
      },
      {
        id: 'firebase_cloud',
        name: 'Firebase Auth & Cloud Firestore',
        category: 'Аккаунты и БД',
        endpoint: 'firestore.googleapis.com / identitytoolkit',
        mode: getFirebaseWebApiKey() ? 'Подключено (Google Auth + Firestore)' : 'Не настроено',
        status: getFirebaseWebApiKey() ? ('active' as const) : ('standby' as const),
        latencyMs: null as number | null,
        details: `Облачные аккаунты, история проверок и админ-доступ (${Array.from(getAllowedAdminEmails()).join(', ')})`,
      },
    ];
  }

  app.get('/api/admin/overview', (req, res) => {
    if (!isRequestAdmin(req)) {
      res.status(403).json({ error: 'Доступ только для владельца.' });
      return;
    }
    const store = getStoreSnapshot();
    const tg = getTelegramBotStatus();
    res.json({
      totalLookups: store.totalLookups,
      monitoredCount: store.monitoredServers.length,
      sightingsCount: store.sightings.length,
      watchlistCount: store.watchlist.length,
      linkedTelegramChats: store.telegramLinks.filter((l) => Boolean(l.chatId)).length,
      botStatus: tg,
      apiIntegrations: buildAdminApiIntegrationsList(),
      recentQueries: store.recentQueries.slice(0, 35),
      globalWatchlist: store.watchlist.slice(0, 50),
      telegramLinks: store.telegramLinks
        .filter((l) => Boolean(l.chatId))
        .map((l) => ({
          chatId: l.chatId,
          telegramUsername: l.telegramUsername,
          linkedAt: l.linkedAt,
          watchedCount: l.pendingWatchlist?.length ?? 0,
        })),
    });
  });

  app.post('/api/admin/test-apis', async (req, res) => {
    if (!isRequestAdmin(req)) {
      res.status(403).json({ error: 'Доступ только для владельца.' });
      return;
    }

    const baseList = buildAdminApiIntegrationsList();

    async function timedCheck(url: string, timeoutMs = 4500): Promise<{ ok: boolean; ms: number; note?: string }> {
      const start = Date.now();
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const resp = await fetch(url, {
          signal: ctrl.signal,
          headers: { 'User-Agent': 'ServerPulsee-Diagnostic/1.0' },
        });
        return { ok: resp.ok, ms: Date.now() - start, note: `HTTP ${resp.status}` };
      } catch (err) {
        return {
          ok: false,
          ms: Date.now() - start,
          note: err instanceof Error ? err.message : 'Timeout',
        };
      } finally {
        clearTimeout(timer);
      }
    }

    const [steamXml, steamApi, gmCheck, bmCheck, odCheck, mojangCheck, geoCheck] =
      await Promise.all([
        timedCheck('https://steamcommunity.com/id/gabelogannewell?xml=1'),
        timedCheck(
          'https://api.steampowered.com/ISteamApps/GetServersAtAddress/v0001?addr=185.207.214.208&format=json'
        ),
        timedCheck('https://api.gamemonitoring.ru/servers?game=rust&limit=2'),
        timedCheck('https://api.battlemetrics.com/servers?filter[game]=rust&page[size]=1'),
        timedCheck('https://api.opendota.com/api/health'),
        timedCheck('https://api.mcsrvstat.us/3/mc.hypixel.net'),
        timedCheck('https://ipwho.is/1.1.1.1'),
      ]);

    const checksById: Record<string, { ok: boolean; ms: number; note?: string }> = {
      steam_community: steamXml,
      steam_web_api: steamApi,
      gamemonitoring: gmCheck,
      rust_multi: bmCheck,
      opendota: odCheck,
      minecraft: mojangCheck,
      geoip: geoCheck,
    };

    const tested = baseList.map((item) => {
      const check = checksById[item.id];
      if (!check) {
        return item;
      }
      return {
        ...item,
        status: check.ok ? ('active' as const) : ('error' as const),
        latencyMs: check.ms,
        details: `${item.details} · Ответ: ${check.note ?? 'OK'} (${check.ms} мс)`,
      };
    });

    res.json({ ok: true, apiIntegrations: tested });
  });

  app.post('/api/admin/poll-all', async (req, res) => {
    if (!isRequestAdmin(req)) {
      res.status(403).json({ error: 'Доступ только для владельца.' });
      return;
    }
    await Promise.allSettled([
      pollAllMonitoredServers(),
      indexTopRustServersInBackground(),
    ]);
    res.json({ ok: true, polled: getStoreSnapshot().monitoredServers.length });
  });

  app.post('/api/admin/prune-offline', (req, res) => {
    if (!isRequestAdmin(req)) {
      res.status(403).json({ error: 'Доступ только для владельца.' });
      return;
    }
    const removed = removeOfflineMonitoredServers();
    res.json({ ok: true, removed });
  });

  app.post('/api/admin/clear-sightings', (req, res) => {
    if (!isRequestAdmin(req)) {
      res.status(403).json({ error: 'Доступ только для владельца.' });
      return;
    }
    const removed = clearAllSightings();
    res.json({ ok: true, removed });
  });

  app.post('/api/admin/clear-queries', (req, res) => {
    if (!isRequestAdmin(req)) {
      res.status(403).json({ error: 'Доступ только для владельца.' });
      return;
    }
    const removed = clearRecentQueries();
    res.json({ ok: true, removed });
  });

  app.delete('/api/admin/watchlist/:id', (req, res) => {
    if (!isRequestAdmin(req)) {
      res.status(403).json({ error: 'Доступ только для владельца.' });
      return;
    }
    const id = decodeURIComponent(req.params.id);
    const removed = removeWatchlistItem(id, null);
    res.json({ ok: true, removed });
  });

  app.post('/api/admin/broadcast', async (req, res) => {
    if (!isRequestAdmin(req)) {
      res.status(403).json({ error: 'Доступ только для владельца.' });
      return;
    }
    const text = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (!text || text.length > 1000) {
      res.status(400).json({ error: 'Введите текст сообщения (до 1000 символов).' });
      return;
    }
    const store = getStoreSnapshot();
    const chatIds = Array.from(
      new Set(
        [
          ...store.telegramLinks.map((l) => l.chatId),
          ...store.watchlist.map((w) => w.chatId),
        ].filter((c): c is string => Boolean(c))
      )
    );
    let sent = 0;
    for (const chatId of chatIds) {
      await sendTelegramPushMessage(
        chatId,
        `📢 <b>Сообщение от администратора ServerPulsee:</b>\n\n${text
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')}`
      );
      sent += 1;
    }
    res.json({ ok: true, sent });
  });

  app.delete('/api/servers/monitored/:id', (req, res) => {
    if (!isRequestAdmin(req)) {
      res.status(403).json({ error: 'Удаление серверов доступно только администратору.' });
      return;
    }
    const id = decodeURIComponent(req.params.id);
    const removed = removeMonitoredServer(id);
    res.json({ ok: true, removed });
  });

  // 7. Interactive Telegram Bot Simulator (runs real bot command handler)
  app.post('/api/bot/simulate', async (req, res) => {
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (!message || message.length > 250) {
      res.status(400).json({ error: 'Введите команду или запрос для бота.' });
      return;
    }
    try {
      const response = await handleBotCommand(message, null);
      res.json(response);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Ошибка выполнения команды бота',
      });
    }
  });

  // 8. Optional Telegram Webhook Endpoint
  app.post('/api/telegram/webhook', async (req, res) => {
    const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
    if (expectedSecret) {
      const incoming = req.header('x-telegram-bot-api-secret-token');
      if (incoming !== expectedSecret) {
        res.status(403).json({ error: 'Forbidden' });
        return;
      }
    }
    await initTelegramBot();
    const bot = getTelegramBotInstance();
    if (!bot) {
      res.status(503).json({ error: 'Bot not initialized' });
      return;
    }
    try {
      await bot.handleUpdate(req.body);
      res.sendStatus(200);
    } catch (err) {
      console.error('Webhook update error:', err);
      res.sendStatus(500);
    }
  });

  // 8a. Verified Bot Avatar Binary Download (PNG & JPG for @BotFather)
  app.get('/api/bot/avatar.:ext', (req, res) => {
    const ext = req.params.ext === 'jpg' ? 'jpg' : req.params.ext === 'png' ? 'png' : null;
    if (!ext) {
      res.status(404).json({ error: 'Format not supported' });
      return;
    }
    const filename =
      ext === 'png'
        ? 'serverpulsee_avatar.png'
        : 'serverpulsee_thematic_avatar_1796845455097.jpg';
    const srcPath = path.resolve(process.cwd(), 'src', 'assets', 'images', filename);
    const distFilePath = path.resolve(process.cwd(), 'dist', 'src', 'assets', 'images', filename);
    const targetPath = fs.existsSync(srcPath) ? srcPath : distFilePath;
    if (!fs.existsSync(targetPath)) {
      res.status(404).json({ error: 'Avatar file not found' });
      return;
    }
    res.setHeader('Content-Type', ext === 'png' ? 'image/png' : 'image/jpeg');
    res.setHeader('Content-Disposition', `attachment; filename="serverpulsee_avatar.${ext}"`);
    res.sendFile(targetPath);
  });

  // 8a-dev. ZIP export endpoint
  app.get(['/dev-download/serverpulsee.zip', '/serverpulsee-full.zip'], (_req, res) => {
    const publicZip = path.resolve(process.cwd(), 'public', 'serverpulsee-full.zip');
    const tmpZip = '/tmp/serverpulsee-full.zip';
    const targetZip = fs.existsSync(publicZip) ? publicZip : tmpZip;
    if (!fs.existsSync(targetZip)) {
      res.status(404).send('Archive not prepared');
      return;
    }
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="serverpulsee-full.zip"');
    res.sendFile(targetZip);
  });

  // 8b. Website Account <-> Telegram Pairing & Watchlist Sync
  app.post('/api/telegram/pairing', (req, res) => {
    const syncToken = typeof req.body?.syncToken === 'string' ? req.body.syncToken.trim() : '';
    if (!/^[a-zA-Z0-9_-]{12,64}$/.test(syncToken)) {
      res.status(400).json({ error: 'Некорректный токен синхронизации.' });
      return;
    }
    const rec = createOrGetTelegramPairing(syncToken);
    res.json({
      linked: Boolean(rec.chatId),
      pairingCode: rec.pairingCode,
      expiresAt: rec.expiresAt,
      telegramUsername: rec.telegramUsername,
    });
  });

  app.get('/api/telegram/pairing', (req, res) => {
    const syncToken = typeof req.query.syncToken === 'string' ? req.query.syncToken.trim() : '';
    if (!/^[a-zA-Z0-9_-]{12,64}$/.test(syncToken)) {
      res.status(400).json({ error: 'Некорректный токен синхронизации.' });
      return;
    }
    const rec = getTelegramPairingByToken(syncToken);
    res.json({
      linked: Boolean(rec?.chatId),
      pairingCode: rec?.pairingCode ?? null,
      expiresAt: rec?.expiresAt ?? null,
      telegramUsername: rec?.telegramUsername ?? null,
    });
  });

  app.post('/api/telegram/unlink', (req, res) => {
    const syncToken = typeof req.body?.syncToken === 'string' ? req.body.syncToken.trim() : '';
    if (!/^[a-zA-Z0-9_-]{12,64}$/.test(syncToken)) {
      res.status(400).json({ error: 'Некорректный токен синхронизации.' });
      return;
    }
    const rec = getTelegramPairingByToken(syncToken);
    const unlinked = rec?.chatId ? unlinkTelegramByChatId(rec.chatId) : false;
    res.json({ unlinked });
  });

  app.post('/api/account/sync-watchlist', (req, res) => {
    const syncToken = typeof req.body?.syncToken === 'string' ? req.body.syncToken.trim() : '';
    if (!/^[a-zA-Z0-9_-]{12,64}$/.test(syncToken)) {
      res.status(400).json({ error: 'Некорректный токен синхронизации.' });
      return;
    }
    const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
    const safeItems = rawItems
      .filter((x: unknown): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
      .slice(0, 50)
      .map((x: Record<string, unknown>) => ({
        id: String(x.id ?? '').slice(0, 64),
        query: String(x.query ?? '').slice(0, 200),
        nickname: String(x.nickname ?? '').slice(0, 80),
        steamId64: String(x.steamId64 ?? '').slice(0, 32),
        lastServerName: String(x.lastServerName ?? '').slice(0, 160),
        lastOnlineState: String(x.lastOnlineState ?? 'offline').slice(0, 120),
        lastSeenAt: String(x.lastSeenAt ?? '').slice(0, 64),
        notifyTelegram: x.notifyTelegram !== false,
      }))
      .filter((x: { id: string; query: string }) => Boolean(x.id && x.query));

    const summary = syncUserWatchlistToTelegram(syncToken, safeItems);
    res.json(summary);
  });

async function startServer() {
  const distPath = path.resolve(process.cwd(), 'dist');
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(distPath);

  if (isProd) {
    app.use(express.static(distPath));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ServerPulsee server listening on http://0.0.0.0:${PORT}`);
    void initTelegramBot();
    startBackgroundPollers(sendTelegramPushMessage);
  });
}

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection (kept alive):', reason);
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught exception (kept alive):', err);
});

if (!process.env.VERCEL) {
  startServer().catch((err) => {
    console.error('Fatal server startup error:', err);
    process.exit(1);
  });
}

