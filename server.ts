import 'dotenv/config';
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
import { searchGameMonitoringServers } from './server/services/gamemonitoring.ts';
import {
  pollSingleMonitoredServer,
  runServerlessBackgroundTick,
  startBackgroundPollers,
} from './server/services/poller.ts';
import {
  addMonitoredServer,
  createOrGetTelegramPairing,
  getStoreSnapshot,
  getTelegramPairingByToken,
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

  // 2. Multi-API Player & Server Lookup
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
      res.json({ ...result, sources: [] });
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

  app.delete('/api/servers/monitored/:id', (_req, res) => {
    res.status(403).json({ error: 'Удаление общих серверов недоступно в публичном режиме.' });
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

  // 8a-dev. Private developer-only ZIP export (blocked with 404 on shared ais-pre-* and public domains)
  app.get('/dev-download/serverpulsee.zip', (req, res) => {
    const rawHost = (req.get('x-forwarded-host') || req.get('host') || '').toLowerCase();
    const isDevHost =
      rawHost.startsWith('ais-dev-') ||
      rawHost.startsWith('localhost:') ||
      rawHost === 'localhost' ||
      rawHost.startsWith('127.0.0.1');
    if (!isDevHost) {
      res.status(404).send('Not found');
      return;
    }
    const zipPath = '/tmp/serverpulsee-full.zip';
    if (!fs.existsSync(zipPath)) {
      res.status(404).send('Archive not prepared');
      return;
    }
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="serverpulsee-full.zip"');
    res.sendFile(zipPath);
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

