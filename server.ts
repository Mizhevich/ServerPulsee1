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
  checkPlayerOnSpecificServer,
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
  createStoredAccount,
  findStoredAccountByUsername,
  getStoreSnapshot,
  getTelegramPairingByToken,
  hasStoredAdminAccount,
  removeMonitoredServer,
  removeOfflineMonitoredServers,
  removeWatchlistItem,
  syncUserWatchlistToTelegram,
  unlinkTelegramByChatId,
  updateStoredAccountProfile,
  type StoredAccountRecord,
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

  // 4c. Check specific player's online/offline status & last-seen time on a chosen server
  app.post('/api/servers/check-player', async (req, res) => {
    const ip = typeof req.body?.ip === 'string' ? req.body.ip.trim() : '';
    const gamePort = Number(req.body?.gamePort ?? req.body?.port);
    const queryPort = req.body?.queryPort ? Number(req.body.queryPort) : gamePort;
    const nickname = typeof req.body?.nickname === 'string' ? req.body.nickname.trim() : '';
    const serverId = typeof req.body?.serverId === 'string' ? req.body.serverId.trim() : undefined;
    const serverName =
      typeof req.body?.serverName === 'string' ? req.body.serverName.trim().slice(0, 160) : undefined;
    const game = typeof req.body?.game === 'string' ? req.body.game.trim().slice(0, 64) : undefined;

    if (!ip || ip.length > 100 || !Number.isInteger(gamePort) || gamePort < 1 || gamePort > 65535) {
      res.status(400).json({ error: 'Выберите сервер или укажите корректный IP и порт (1–65535).' });
      return;
    }
    if (!nickname || nickname.length < 2 || nickname.length > 80) {
      res.status(400).json({ error: 'Введите ник игрока (от 2 до 80 символов).' });
      return;
    }

    try {
      const result = await checkPlayerOnSpecificServer({
        serverId,
        ip,
        gamePort,
        queryPort: Number.isInteger(queryPort) && queryPort > 0 && queryPort <= 65535 ? queryPort : gamePort,
        serverName,
        game,
        nickname,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Ошибка проверки игрока на сервере',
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

  // Authentication & session signing (env secrets + in-memory random fallback; no hardcoded credentials or plaintext key files)
  const RUNTIME_SESSION_SECRET = crypto.randomBytes(32).toString('hex');
  const BUILTIN_ADMIN_EMAILS = ['undone655@gmail.com', 'migosasha97@gmail.com'];
  const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

  interface SessionTokenPayload {
    uid: string;
    role: 'user' | 'admin';
    username: string;
    exp: number;
  }

  function getSessionSigningSecret(): string {
    return (
      process.env.SESSION_SECRET?.trim() ||
      process.env.ADMIN_KEY?.trim() ||
      process.env.TELEGRAM_BOT_TOKEN?.trim() ||
      RUNTIME_SESSION_SECRET
    );
  }

  function createSignedSessionToken(payload: Omit<SessionTokenPayload, 'exp'>): string {
    const body: SessionTokenPayload = {
      ...payload,
      exp: Date.now() + SESSION_TTL_MS,
    };
    const encoded = Buffer.from(JSON.stringify(body), 'utf-8').toString('base64url');
    const sig = crypto
      .createHmac('sha256', getSessionSigningSecret())
      .update(encoded)
      .digest('base64url');
    return `${encoded}.${sig}`;
  }

  function verifySignedSessionToken(token: string): SessionTokenPayload | null {
    const trimmed = token.trim();
    const dotIdx = trimmed.indexOf('.');
    if (dotIdx <= 0) return null;
    const encoded = trimmed.slice(0, dotIdx);
    const sig = trimmed.slice(dotIdx + 1);
    if (!encoded || !sig) return null;

    const expectedSig = crypto
      .createHmac('sha256', getSessionSigningSecret())
      .update(encoded)
      .digest('base64url');

    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }

    try {
      const parsed = JSON.parse(
        Buffer.from(encoded, 'base64url').toString('utf-8')
      ) as Partial<SessionTokenPayload>;
      if (
        typeof parsed.uid !== 'string' ||
        (parsed.role !== 'user' && parsed.role !== 'admin') ||
        typeof parsed.username !== 'string' ||
        typeof parsed.exp !== 'number' ||
        parsed.exp < Date.now()
      ) {
        return null;
      }
      return {
        uid: parsed.uid,
        role: parsed.role,
        username: parsed.username,
        exp: parsed.exp,
      };
    } catch {
      return null;
    }
  }

  function extractRequestSession(req: express.Request): SessionTokenPayload | null {
    const authHeader = (req.header('authorization') || '').trim();
    if (authHeader.toLowerCase().startsWith('bearer ')) {
      const bearerSession = verifySignedSessionToken(authHeader.slice(7));
      if (bearerSession) return bearerSession;
    }
    const adminHeader = (req.header('x-admin-token') || '').trim();
    if (adminHeader) {
      return verifySignedSessionToken(adminHeader);
    }
    return null;
  }

  function isRequestAdmin(req: express.Request): boolean {
    const session = extractRequestSession(req);
    return Boolean(session && session.role === 'admin');
  }

  function hashPassword(password: string): { salt: string; hash: string } {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(password, salt, 64).toString('hex');
    return { salt, hash };
  }

  function verifyPassword(password: string, salt: string, storedHash: string): boolean {
    if (!password || !salt || !storedHash) return false;
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(storedHash, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  }

  function timingSafeStringMatch(input: string, secret: string): boolean {
    const a = crypto.createHash('sha256').update(input).digest();
    const b = crypto.createHash('sha256').update(secret).digest();
    return crypto.timingSafeEqual(a, b);
  }

  function serializeAccountForClient(account: StoredAccountRecord) {
    return {
      uid: account.uid,
      username: account.username,
      displayName: account.displayName,
      email: account.email,
      role: account.role,
      steamId64: account.steamId64,
      telegramLinked: account.telegramLinked,
      telegramUsername: account.telegramUsername,
      syncToken: account.telegramLinkToken,
    };
  }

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

  function isValidUsername(raw: string): boolean {
    return /^[a-zA-Z0-9_.-]{3,32}$/.test(raw);
  }

  // Auth status (indicates whether first-run admin setup form should be shown)
  app.get('/api/auth/status', (_req, res) => {
    const envAdminConfigured = Boolean(process.env.ADMIN_KEY?.trim());
    const adminClaimed = hasStoredAdminAccount();
    res.json({
      envAdminConfigured,
      adminClaimed,
      adminBootstrapAvailable: !envAdminConfigured && !adminClaimed,
    });
  });

  // One-time atomic first-run admin setup/claim route (locks itself once claimed or when ADMIN_KEY env is set)
  app.post('/api/auth/admin-bootstrap', (req, res) => {
    if (process.env.ADMIN_KEY?.trim()) {
      res.status(409).json({
        error: 'Пароль администратора уже задан через переменную окружения ADMIN_KEY.',
      });
      return;
    }
    if (hasStoredAdminAccount()) {
      res.status(409).json({
        error: 'Учётная запись администратора уже создана. Войдите по логину и паролю.',
      });
      return;
    }

    const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const email =
      typeof req.body?.email === 'string' ? req.body.email.trim().slice(0, 120) : 'undone655@gmail.com';

    if (!isValidUsername(username)) {
      res.status(400).json({
        error: 'Логин должен содержать от 3 до 32 символов (латиница, цифры, _ . -).',
      });
      return;
    }
    if (password.length < 8 || password.length > 128) {
      res.status(400).json({ error: 'Пароль администратора должен быть от 8 до 128 символов.' });
      return;
    }
    if (findStoredAccountByUsername(username)) {
      res.status(409).json({ error: 'Этот логин уже занят.' });
      return;
    }

    const { salt, hash } = hashPassword(password);
    const now = new Date().toISOString();
    const record = createStoredAccount({
      uid: `admin_${crypto.randomBytes(6).toString('hex')}`,
      username,
      usernameLower: username.toLowerCase(),
      displayName: `${username} (Админ)`,
      email,
      role: 'admin',
      passwordSalt: salt,
      passwordHash: hash,
      steamId64: '',
      telegramLinked: false,
      telegramUsername: '',
      telegramLinkToken: crypto.randomBytes(16).toString('hex'),
      createdAt: now,
      updatedAt: now,
    });

    const token = createSignedSessionToken({
      uid: record.uid,
      role: 'admin',
      username: record.username,
    });

    res.status(201).json({
      ok: true,
      token,
      adminToken: token,
      isAdmin: true,
      account: serializeAccountForClient(record),
    });
  });

  // Standard user registration by username + password (always role: 'user')
  app.post('/api/auth/register', (req, res) => {
    const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const displayName =
      typeof req.body?.displayName === 'string' && req.body.displayName.trim()
        ? req.body.displayName.trim().slice(0, 60)
        : username;
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().slice(0, 120) : '';

    if (!isValidUsername(username)) {
      res.status(400).json({
        error: 'Логин должен содержать от 3 до 32 символов (латиница, цифры, _ . -).',
      });
      return;
    }
    if (password.length < 6 || password.length > 128) {
      res.status(400).json({ error: 'Пароль должен содержать от 6 до 128 символов.' });
      return;
    }
    if (findStoredAccountByUsername(username)) {
      res.status(409).json({ error: 'Пользователь с таким логином уже зарегистрирован.' });
      return;
    }

    const { salt, hash } = hashPassword(password);
    const now = new Date().toISOString();
    const record = createStoredAccount({
      uid: `usr_${crypto.randomBytes(6).toString('hex')}`,
      username,
      usernameLower: username.toLowerCase(),
      displayName,
      email,
      role: 'user',
      passwordSalt: salt,
      passwordHash: hash,
      steamId64: '',
      telegramLinked: false,
      telegramUsername: '',
      telegramLinkToken: crypto.randomBytes(16).toString('hex'),
      createdAt: now,
      updatedAt: now,
    });

    const token = createSignedSessionToken({
      uid: record.uid,
      role: 'user',
      username: record.username,
    });

    res.status(201).json({
      ok: true,
      token,
      isAdmin: false,
      account: serializeAccountForClient(record),
    });
  });

  // Standard & admin login by username/email + password
  app.post('/api/auth/login', (req, res) => {
    const login = typeof req.body?.login === 'string' ? req.body.login.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!login || !password) {
      res.status(400).json({ error: 'Введите логин и пароль.' });
      return;
    }

    // Configured ADMIN_KEY environment variable always overrides fallback admin credentials
    const envAdminKey = process.env.ADMIN_KEY?.trim();
    const adminAliases = new Set(['undone', 'admin', 'flade2', 'undone655@gmail.com', 'migosasha97@gmail.com']);
    if (envAdminKey && adminAliases.has(login.toLowerCase()) && timingSafeStringMatch(password, envAdminKey)) {
      const token = createSignedSessionToken({
        uid: 'owner_undone',
        role: 'admin',
        username: login,
      });
      res.json({
        ok: true,
        token,
        adminToken: token,
        isAdmin: true,
        account: {
          uid: 'owner_undone',
          username: 'Undone',
          displayName: 'Undone (Админ)',
          email: 'undone655@gmail.com',
          role: 'admin',
          steamId64: '',
          telegramLinked: false,
          telegramUsername: '',
          syncToken: 'owner_flade2_master_sync_token',
        },
      });
      return;
    }

    const stored = findStoredAccountByUsername(login);
    if (!stored || !verifyPassword(password, stored.passwordSalt, stored.passwordHash)) {
      res.status(401).json({ error: 'Неверный логин или пароль.' });
      return;
    }

    const token = createSignedSessionToken({
      uid: stored.uid,
      role: stored.role,
      username: stored.username,
    });

    res.json({
      ok: true,
      token,
      adminToken: stored.role === 'admin' ? token : null,
      isAdmin: stored.role === 'admin',
      account: serializeAccountForClient(stored),
    });
  });

  // Update authenticated username/password account profile
  app.patch('/api/auth/profile', (req, res) => {
    const session = extractRequestSession(req);
    if (!session) {
      res.status(401).json({ error: 'Требуется авторизация.' });
      return;
    }
    const updated = updateStoredAccountProfile(session.uid, {
      displayName: typeof req.body?.displayName === 'string' ? req.body.displayName : undefined,
      steamId64: typeof req.body?.steamId64 === 'string' ? req.body.steamId64 : undefined,
      telegramLinked:
        typeof req.body?.telegramLinked === 'boolean' ? req.body.telegramLinked : undefined,
      telegramUsername:
        typeof req.body?.telegramUsername === 'string' ? req.body.telegramUsername : undefined,
    });
    if (!updated) {
      res.json({ ok: true });
      return;
    }
    res.json({ ok: true, account: serializeAccountForClient(updated) });
  });

  app.post('/api/admin/login', async (req, res) => {
    const login = typeof req.body?.login === 'string' ? req.body.login.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const idToken = typeof req.body?.idToken === 'string' ? req.body.idToken.trim() : '';

    // Option 1: Verified Firebase / Google ID token for allowed admin emails
    if (idToken) {
      const verified = await verifyGoogleOrFirebaseIdToken(idToken);
      const allowedEmails = getAllowedAdminEmails();
      if (verified && allowedEmails.has(verified.email)) {
        const token = createSignedSessionToken({
          uid: verified.uid,
          role: 'admin',
          username: verified.email,
        });
        res.json({
          ok: true,
          adminToken: token,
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

    // Option 2: Server-configured ADMIN_KEY override
    const envAdminKey = process.env.ADMIN_KEY?.trim();
    const validAdminAliases = new Set(['', 'undone', 'admin', 'flade2', 'undone655@gmail.com', 'migosasha97@gmail.com']);
    if (envAdminKey && validAdminAliases.has(login.toLowerCase()) && timingSafeStringMatch(password, envAdminKey)) {
      const token = createSignedSessionToken({
        uid: 'owner_undone',
        role: 'admin',
        username: login || 'Undone',
      });
      res.json({
        ok: true,
        adminToken: token,
        ownerProfile: {
          uid: 'owner_undone',
          displayName: 'Undone (Владелец)',
          email: 'undone655@gmail.com',
          syncToken: 'owner_flade2_master_sync_token',
        },
      });
      return;
    }

    // Option 3: Stored claimed admin account (scrypt verified)
    const stored = login ? findStoredAccountByUsername(login) : undefined;
    if (stored && stored.role === 'admin' && verifyPassword(password, stored.passwordSalt, stored.passwordHash)) {
      const token = createSignedSessionToken({
        uid: stored.uid,
        role: 'admin',
        username: stored.username,
      });
      res.json({
        ok: true,
        adminToken: token,
        ownerProfile: {
          uid: stored.uid,
          displayName: stored.displayName,
          email: stored.email,
          syncToken: stored.telegramLinkToken,
        },
      });
      return;
    }

    res.status(401).json({
      error: 'Неверный логин или пароль администратора.',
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
        endpoint: 'gamemonitoring.net/api',
        mode: 'Бесплатный (без ключа)',
        status: 'active' as const,
        latencyMs: null as number | null,
        details: 'Каталог серверов Rust, DayZ, CS2, Garry’s Mod, ARK, Squad и поиск игроков онлайн',
      },
      {
        id: 'rust_multi',
        name: 'Rust Multi-Source Indexer (Just-Wiped + Tsarvar + GameMonitoring)',
        category: 'Rust',
        endpoint: 'just-wiped.net / tsarvar.com',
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
          ? tg.mode === 'standby'
            ? 'Активен на другом сервере (Standby)'
            : `Онлайн (${tg.mode === 'webhook' ? 'Webhook' : '24/7 Polling'})`
          : hasTgToken
            ? 'Переподключение...'
            : 'Локальный симулятор (токен не задан)',
        status: tg.running ? ('active' as const) : ('standby' as const),
        latencyMs: null as number | null,
        details: tg.username
          ? tg.mode === 'standby'
            ? `Бот @${tg.username} уже принимает команды на основном сервере (Hugging Face); отправка уведомлений и рассылка активны`
            : `Подключён бот @${tg.username} · Команды /find, /rust, /watch, /link активны`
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

    async function timedCheck(
      url: string,
      timeoutMs = 5500,
      headers?: Record<string, string>
    ): Promise<{ ok: boolean; ms: number; note?: string }> {
      const start = Date.now();
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const resp = await fetch(url, {
          signal: ctrl.signal,
          headers: {
            'User-Agent': 'ServerPulsee-Diagnostic/1.0',
            ...headers,
          },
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

    const browserUa =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

    const [steamXml, steamApi, gmCheck, rustCheck, odCheck, mojangCheck, geoCheck] =
      await Promise.all([
        timedCheck('https://steamcommunity.com/id/gabelogannewell?xml=1'),
        timedCheck(
          'https://api.steampowered.com/ISteamApps/GetServersAtAddress/v0001?addr=185.207.214.208&format=json'
        ),
        timedCheck('https://gamemonitoring.net/api/servers?game=252490&sort=numplayers&limit=2', 5500, {
          Accept: 'application/json',
        }),
        timedCheck('https://just-wiped.net/rust_servers', 5500, {
          'User-Agent': browserUa,
          Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
        }),
        timedCheck('https://api.opendota.com/api/health'),
        timedCheck('https://api.mcsrvstat.us/3/mc.hypixel.net'),
        timedCheck('https://ipwho.is/1.1.1.1'),
      ]);

    const checksById: Record<string, { ok: boolean; ms: number; note?: string }> = {
      steam_community: steamXml,
      steam_web_api: steamApi,
      gamemonitoring: gmCheck,
      rust_multi: rustCheck,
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

