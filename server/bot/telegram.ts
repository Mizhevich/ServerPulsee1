import { Bot } from 'grammy';
import type { PlayerLookupResult } from '../../src/types/tracker.ts';
import {
  addMonitoredServer,
  addWatchlistItem,
  completeTelegramPairing,
  getStoreSnapshot,
  isTelegramChatLinked,
  removeWatchlistItem,
  unlinkTelegramByChatId,
} from '../store/trackerStore.ts';
import { queryA2SServer } from '../services/a2s.ts';
import { runMultiApiPlayerLookup } from '../services/aggregator.ts';
import { searchGameMonitoringServers } from '../services/gamemonitoring.ts';
import { pollSingleMonitoredServer } from '../services/poller.ts';

let activeBot: Bot | null = null;
let botUsername: string | null = null;
let botRunning = false;
let botMode: 'polling' | 'webhook' | 'standby' | 'inactive' = 'inactive';
let pollingWatchdogStarted = false;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatDateTimeRu(iso: string | null): string {
  if (!iso) return 'неизвестно';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'неизвестно';
  return (
    date.toLocaleString('ru-RU', {
      timeZone: 'Europe/Moscow',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }) + ' MSK'
  );
}

function formatDuration(seconds: number | null): string {
  if (seconds === null || seconds < 0) return '—';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (hrs > 0) return `${hrs}ч ${mins}м`;
  return `${mins}м`;
}

function formatPrivacyRu(privacy: string): string {
  if (privacy === 'public') return 'открытый';
  if (privacy === 'private') return 'скрытый';
  if (privacy === 'friends_only') return 'для друзей';
  return 'неизвестно';
}

export function formatLookupReportHtml(result: PlayerLookupResult): string {
  const lines: string[] = [];

  if (result.steam) {
    const s = result.steam;
    const statusIcon =
      s.onlineState === 'in_game'
        ? '🎮'
        : s.onlineState === 'online'
          ? '🟢'
          : '⚫';
    lines.push(`${statusIcon} <b>${escapeHtml(s.nickname)}</b>`);
    lines.push(`SteamID64: <code>${escapeHtml(s.steamId64)}</code>`);
    if (s.steamId2) lines.push(`SteamID2: <code>${escapeHtml(s.steamId2)}</code>`);
    if (s.steamId3) lines.push(`SteamID3: <code>${escapeHtml(s.steamId3)}</code>`);
    lines.push(
      `Статус: <b>${escapeHtml(s.onlineStateLabel)}</b> · Профиль: ${formatPrivacyRu(s.privacyState)}`
    );
    if (s.lastLogoff) {
      lines.push(`Последний выход из Steam: ${formatDateTimeRu(s.lastLogoff)}`);
    }
    const extraMeta: string[] = [];
    if (s.steamLevel !== null) extraMeta.push(`Уровень: ${s.steamLevel}`);
    if (s.countryCode) extraMeta.push(`Страна: ${escapeHtml(s.countryCode)}`);
    if (s.friendsCount !== null) extraMeta.push(`Друзей: ${s.friendsCount}`);
    if (extraMeta.length > 0) {
      lines.push(extraMeta.join(' · '));
    }
    if (s.richPresence) {
      lines.push(`В игре сейчас: ${escapeHtml(s.richPresence)}`);
    }
    if (s.aliasHistory.length > 0) {
      const aliases = s.aliasHistory
        .slice(0, 5)
        .map((a) => a.name)
        .join(', ');
      lines.push(`Прошлые ники: ${escapeHtml(aliases)}`);
    }
    if (s.vacBanned || s.numberOfGameBans > 0) {
      lines.push(
        `⚠️ Баны: VAC (${s.numberOfVacBans}), Game (${s.numberOfGameBans})${
          s.daysSinceLastBan !== null ? ` · ${s.daysSinceLastBan} дн. назад` : ''
        }`
      );
    } else {
      lines.push(`✅ VAC и Game-банов не обнаружено`);
    }
    if (s.recentGames.length > 0) {
      const gamesText = s.recentGames
        .slice(0, 3)
        .map((g) => `${escapeHtml(g.name)} (${Math.round(g.playtime2WeeksMinutes / 60)}ч за 2 нед.)`)
        .join(', ');
      lines.push(`Недавние игры: ${gamesText}`);
    } else if (s.topOwnedGames.length > 0) {
      const gamesText = s.topOwnedGames
        .slice(0, 3)
        .map((g) => `${escapeHtml(g.name)} (${Math.round(g.playtimeForeverMinutes / 60)}ч)`)
        .join(', ');
      lines.push(`Топ игр: ${gamesText}`);
    }
    if (s.profileUrl) {
      lines.push(`Профиль Steam: ${escapeHtml(s.profileUrl)}`);
    }
    lines.push('');
  } else {
    lines.push(`🔎 <b>Результат поиска:</b> <code>${escapeHtml(result.query)}</code>`);
    if (result.parsed.steamId64) {
      lines.push(`SteamID64: <code>${escapeHtml(result.parsed.steamId64)}</code>`);
    }
    lines.push('');
  }

  if (result.currentServer) {
    const cur = result.currentServer;
    lines.push(`🛰 <b>Сейчас на сервере:</b>`);
    lines.push(`• <b>${escapeHtml(cur.serverName)}</b>`);
    lines.push(
      `• Игра: ${escapeHtml(cur.game)}${cur.map ? ` · Карта: ${escapeHtml(cur.map)}` : ''}`
    );
    if (cur.ip && cur.port) {
      lines.push(`• Адрес: <code>${escapeHtml(cur.ip)}:${cur.port}</code>`);
      lines.push(`• Консоль F1: <code>client.connect ${escapeHtml(cur.ip)}:${cur.port}</code>`);
    }
    if (result.serverGeo && (result.serverGeo.country || result.serverGeo.isp)) {
      lines.push(
        `• Локация: ${escapeHtml(result.serverGeo.country ?? '—')}${
          result.serverGeo.city ? `, ${escapeHtml(result.serverGeo.city)}` : ''
        }${result.serverGeo.isp ? ` · ${escapeHtml(result.serverGeo.isp)}` : ''}`
      );
    }
    if (cur.playersOnline !== null && cur.maxPlayers !== null) {
      lines.push(`• Онлайн сервера: ${cur.playersOnline}/${cur.maxPlayers}`);
    }
    if (cur.sessionDurationSeconds !== null) {
      lines.push(`• Время в сессии: ${formatDuration(cur.sessionDurationSeconds)}`);
    }
    lines.push(`• Источник: ${escapeHtml(cur.sourceLabel)}`);
    lines.push('');
  } else if (result.a2sLiveServer) {
    const a2s = result.a2sLiveServer;
    const connectPort = a2s.gamePort ?? a2s.port;
    lines.push(`🖥 <b>Сервер:</b> <b>${escapeHtml(a2s.name)}</b>`);
    lines.push(`• Консоль F1: <code>client.connect ${escapeHtml(a2s.ip)}:${connectPort}</code>`);
    lines.push(`• Игра: ${escapeHtml(a2s.game)} · Карта: ${escapeHtml(a2s.map)}`);
    lines.push(
      `• Игроки: ${a2s.players}/${a2s.maxPlayers}${
        a2s.queuePlayers ? ` (очередь: ${a2s.queuePlayers})` : ''
      } · Пинг: ${a2s.pingMs} мс`
    );
    if (a2s.wipeAt) {
      lines.push(`• Вайп: ${formatDateTimeRu(a2s.wipeAt)}`);
    }
    if (a2s.playerList.length > 0) {
      lines.push('');
      lines.push(`👥 <b>Сейчас на сервере (топ ${Math.min(12, a2s.playerList.length)}):</b>`);
      for (const p of a2s.playerList.slice(0, 12)) {
        lines.push(`• ${escapeHtml(p.name)} — ${formatDuration(p.durationSeconds)}`);
      }
    }
    lines.push('');
  } else if (result.minecraft?.server) {
    const mc = result.minecraft.server;
    lines.push(`⛏ <b>Minecraft-сервер:</b> <b>${escapeHtml(mc.motd)}</b>`);
    lines.push(`• Адрес: <code>${escapeHtml(mc.host)}:${mc.port}</code>`);
    lines.push(`• Версия: ${escapeHtml(mc.version ?? '—')} · Игроки: ${mc.playersOnline}/${mc.playersMax}`);
    lines.push('');
  }

  if (result.minecraft?.profile) {
    lines.push(
      `⛏ <b>Minecraft Mojang:</b> ${escapeHtml(result.minecraft.profile.username)} (UUID: <code>${escapeHtml(
        result.minecraft.profile.uuid
      )}</code>)`
    );
  }

  const history = result.sessions.filter((s) => !s.isOnlineNow).slice(0, 6);
  if (history.length > 0) {
    lines.push(`🕒 <b>История серверов (${history.length}):</b>`);
    for (const h of history) {
      const addr = h.ip && h.port ? ` (${h.ip}:${h.port})` : '';
      lines.push(
        `• <b>${escapeHtml(h.serverName)}</b>${escapeHtml(addr)}\n  ${escapeHtml(
          h.game
        )} · Был: ${formatDateTimeRu(h.lastSeen)} · [${escapeHtml(h.sourceLabel)}]`
      );
    }
    lines.push('');
  } else if (!result.currentServer && !result.a2sLiveServer) {
    lines.push('ℹ️ Активный сервер или история сессий не найдены.');
    lines.push('');
  }

  if (result.matchedRustServers && result.matchedRustServers.length > 0) {
    lines.push(`🔥 <b>Найденные серверы Rust (${result.matchedRustServers.length}):</b>`);
    for (const r of result.matchedRustServers.slice(0, 6)) {
      const extras = [
        r.rate ? `рейт ${escapeHtml(r.rate)}` : null,
        r.fps ? `${r.fps} FPS` : null,
        r.country ? escapeHtml(r.country) : null,
      ]
        .filter(Boolean)
        .join(' · ');
      lines.push(
        `• <b>${escapeHtml(r.name)}</b>\n  <code>client.connect ${r.ip}:${r.gamePort}</code> · ${r.players}/${r.maxPlayers}${
          extras ? ` · ${extras}` : ''
        }`
      );
    }
    lines.push('');
  }

  if (result.faceit) {
    lines.push(
      `🏆 <b>FACEIT CS2:</b> ${escapeHtml(result.faceit.nickname)} (Уровень ${
        result.faceit.level ?? '—'
      }, ${result.faceit.elo ?? '—'} ELO)${
        result.faceit.lastMatchAt
          ? ` · Матч: ${formatDateTimeRu(result.faceit.lastMatchAt)}`
          : ''
      }`
    );
  }
  if (result.opendota) {
    lines.push(
      `🛡 <b>OpenDota:</b> ${
        result.opendota.lastMatchAt
          ? `Последний матч ${formatDateTimeRu(result.opendota.lastMatchAt)} (${escapeHtml(
              result.opendota.clusterRegion ?? 'Valve'
            )})`
          : 'Профиль найден'
      }`
    );
  }
  if (result.cftools) {
    lines.push(`🎯 <b>CFTools DayZ ID:</b> <code>${escapeHtml(result.cftools.cftoolsId)}</code>`);
  }

  if (result.steamCandidates && result.steamCandidates.length > 1) {
    lines.push('');
    lines.push(`👤 <b>Другие профили Steam по нику (${result.steamCandidates.length}):</b>`);
    for (const c of result.steamCandidates.slice(0, 5)) {
      const gameTag = c.inGameName ? ` · 🎮 ${escapeHtml(c.inGameName)}` : '';
      const lvlTag = c.steamLevel !== null ? ` · LVL ${c.steamLevel}` : '';
      lines.push(
        `• <b>${escapeHtml(c.nickname)}</b>${lvlTag}${gameTag}\n  <code>/find ${c.steamId64}</code>`
      );
    }
  }

  let output = lines.join('\n').trim();
  if (output.length > 3950) {
    output = output.slice(0, 3900) + '\n\n…часть списка сокращена (полные данные на сайте)';
  }
  return output;
}

export async function handleBotCommand(
  rawText: string,
  chatId: string | null = null,
  telegramUsername: string | null = null
): Promise<{ html: string; lookupResult?: PlayerLookupResult }> {
  const text = rawText.trim();
  if (!text) {
    return { html: 'Отправьте Steam-ссылку, SteamID64, ник игрока или IP:порт сервера.' };
  }

  const [cmdRaw, ...rest] = text.split(/\s+/);
  const cmd = cmdRaw.toLowerCase().split('@')[0];
  const arg = rest.join(' ').trim();

  if (cmd === '/start' || cmd === '/help') {
    return {
      html:
        `📡 <b>ServerPulsee Bot — поиск игроков и серверов Steam / Rust</b>\n\n` +
        `Просто отправьте в чат:\n` +
        `• Ссылку на профиль (<code>steamcommunity.com/id/...</code> или <code>/profiles/...</code>)\n` +
        `• <code>SteamID64</code>, <code>STEAM_0:X:Y</code> или <code>[U:1:X]</code>\n` +
        `• Никнейм игрока\n` +
        `• Адрес сервера <code>IP:Port</code>\n\n` +
        `<b>Команды:</b>\n` +
        `/find &lt;запрос&gt; — полная проверка игрока (как на сайте)\n` +
        `/rust &lt;ник | SteamID&gt; — поиск игрока по серверам Rust\n` +
        `/rustservers [название] — топ живых серверов Rust по онлайну\n` +
        `/server &lt;ip:port&gt; — опрос сервера и список игроков онлайн\n` +
        `/addserver &lt;ip:port&gt; — добавить сервер в мониторинг\n` +
        `/watch &lt;игрок&gt; — уведомлять при входе игрока на сервер\n` +
        `/watchlist — ваш список отслеживаемых игроков\n` +
        `/unwatch &lt;id&gt; — удалить из отслеживания\n` +
        `/link &lt;PAIR-XXXXXX&gt; — привязать Telegram к аккаунту на сайте\n` +
        `/unlink — отвязать Telegram от аккаунта сайта\n` +
        `/status — статус работы бота`,
    };
  }

  if (cmd === '/link') {
    if (!chatId) {
      return {
        html:
          `🔗 Чтобы привязать аккаунт сайта к Telegram, отправьте команду ` +
          `<code>/link PAIR-XXXXXX</code> непосредственно нашему боту в Telegram.`,
      };
    }
    if (!arg) {
      return {
        html: 'Укажите код из личного кабинета на сайте: <code>/link PAIR-123456</code>',
      };
    }
    const paired = completeTelegramPairing(arg, chatId, telegramUsername);
    if (!paired) {
      return {
        html: '❌ Код привязки не найден или истёк. Получите новый код во вкладке «Аккаунт» на сайте.',
      };
    }
    return {
      html:
        `✅ <b>Telegram успешно привязан к вашему аккаунту ServerPulsee!</b>\n` +
        (paired.syncedCount > 0
          ? `Синхронизировано игроков с сайта: <b>${paired.syncedCount}</b>.\nПосмотреть список: /watchlist`
          : `Теперь все игроки, которых вы добавите на сайте, будут автоматически появляться в /watchlist и присылать уведомления сюда.`),
    };
  }

  if (cmd === '/unlink') {
    if (!chatId) {
      return { html: 'Эту команду нужно отправить из чата Telegram.' };
    }
    const ok = unlinkTelegramByChatId(chatId);
    return {
      html: ok
        ? '🔓 Telegram-чат отвязан от аккаунта сайта, уведомления остановлены.'
        : 'ℹ️ Этот чат не привязан ни к одному аккаунту сайта.',
    };
  }

  if (cmd === '/rustservers' || cmd === '/servers') {
    try {
      const servers = await searchGameMonitoringServers(arg, 'rust', 8);
      if (servers.length === 0) {
        return { html: 'Серверы Rust по этому запросу не найдены.' };
      }
      const lines = [
        arg
          ? `🔥 <b>Серверы Rust по запросу «${escapeHtml(arg)}»:</b>`
          : `🔥 <b>Топ серверов Rust по онлайну сейчас:</b>`,
      ];
      for (const s of servers) {
        lines.push(
          `• <b>${escapeHtml(s.name)}</b>\n  <code>client.connect ${s.ip}:${s.gamePort}</code> · Онлайн: ${s.players}/${s.maxPlayers}${
            s.rate ? ` · ${escapeHtml(s.rate)}` : ''
          }${s.map ? ` · ${escapeHtml(s.map)}` : ''}`
        );
      }
      return { html: lines.join('\n') };
    } catch (err) {
      return {
        html: `❌ Ошибка поиска серверов Rust: ${escapeHtml(
          err instanceof Error ? err.message : 'Ошибка сервиса'
        )}`,
      };
    }
  }

  if (cmd === '/status') {
    const store = getStoreSnapshot();
    const lines = [
      `📡 <b>ServerPulsee Bot — онлайн 24/7</b>`,
      `• Поиск профилей Steam и прошлых ников: ✅ Активен`,
      `• Поиск по серверам Rust и др.: ✅ Активен`,
      `• Прямой опрос серверов: ✅ Активен`,
      `• Отслеживание и уведомления: ✅ Активен`,
      `\n📊 Серверов в базе: ${store.monitoredServers.length} · Зафиксировано сессий: ${store.sightings.length}`,
    ];
    return { html: lines.join('\n') };
  }

  if (cmd === '/watchlist') {
    if (!chatId) {
      return {
        html: 'Используйте /watchlist в Telegram-боте или посмотрите список во вкладке «Аккаунт» на сайте.',
      };
    }
    const list = getStoreSnapshot().watchlist.filter((w) => w.chatId === chatId);
    const linked = isTelegramChatLinked(chatId);
    if (list.length === 0) {
      return {
        html: linked
          ? '📭 Список наблюдения пуст. Добавьте игрока командой <code>/watch ник_или_ссылка</code> или кнопкой «Отслеживать» на сайте.'
          : '📭 Список наблюдения пуст.\n\n🔗 Чтобы в боте появились игроки, добавленные на сайте, откройте на сайте вкладку <b>«Аккаунт»</b> и отправьте сюда код привязки командой <code>/link PAIR-...</code> (или добавьте игрока напрямую: <code>/watch ник</code>).',
      };
    }
    const lines = [`👁 <b>Ваш список отслеживаемых игроков (${list.length}):</b>`];
    list.forEach((w, idx) => {
      const origin = w.id.startsWith('acc_') ? ' · <i>с сайта</i>' : '';
      lines.push(
        `${idx + 1}. <b>${escapeHtml(w.nickname)}</b>${origin} (ID: <code>${escapeHtml(
          w.id
        )}</code>)\n   Сервер: ${escapeHtml(w.lastServerName ?? 'ожидается')}`
      );
    });
    if (!linked) {
      lines.push(
        `\n💡 Чтобы синхронизировать с сайтом, отправьте код <code>/link PAIR-...</code> из вкладки «Аккаунт».`
      );
    }
    return { html: lines.join('\n') };
  }

  if (cmd === '/unwatch') {
    if (!arg) {
      return { html: 'Укажите номер из /watchlist, ник или ID: <code>/unwatch 1</code>' };
    }
    const list = getStoreSnapshot().watchlist.filter((w) => (chatId ? w.chatId === chatId : true));
    let targetId = arg;
    if (/^\d+$/.test(arg)) {
      const idx = Number(arg) - 1;
      if (idx >= 0 && idx < list.length) {
        targetId = list[idx].id;
      }
    } else {
      const byName = list.find(
        (w) =>
          w.id === arg ||
          w.nickname.toLowerCase() === arg.toLowerCase() ||
          w.query.toLowerCase() === arg.toLowerCase()
      );
      if (byName) targetId = byName.id;
    }
    const ok = removeWatchlistItem(targetId, chatId);
    return {
      html: ok
        ? `✅ Запись удалена из наблюдения.`
        : `⚠️ Запись <code>${escapeHtml(arg)}</code> не найдена.`,
    };
  }

  if (cmd === '/addserver') {
    const match = arg.match(/^([a-zA-Z0-9.-]+):(\d{2,5})$/);
    if (!match) {
      return { html: 'Укажите адрес в формате <code>/addserver IP:PORT</code>' };
    }
    try {
      const info = await queryA2SServer(match[1], Number(match[2]));
      const entry = addMonitoredServer({
        id: `${info.ip}:${info.port}`,
        ip: info.ip,
        port: info.port,
        label: info.name,
        game: info.game,
        map: info.map,
        players: info.players,
        maxPlayers: info.maxPlayers,
        lastPolledAt: info.queriedAt,
        lastError: null,
        addedAt: new Date().toISOString(),
      });
      await pollSingleMonitoredServer(entry.id);
      return {
        html:
          `✅ Сервер добавлен в постоянный мониторинг:\n` +
          `<b>${escapeHtml(info.name)}</b> (<code>${info.ip}:${info.port}</code>)\n` +
          `Игра: ${escapeHtml(info.game)} · Игроки: ${info.players}/${info.maxPlayers}`,
      };
    } catch (err) {
      return {
        html: `❌ Не удалось опросить сервер: ${escapeHtml(
          err instanceof Error ? err.message : 'Сервер не отвечает'
        )}`,
      };
    }
  }

  if (cmd === '/watch') {
    if (!arg) {
      return { html: 'Укажите игрока: <code>/watch SteamID_или_ссылка_или_ник</code>' };
    }
    const lookup = await runMultiApiPlayerLookup(arg, 'telegram');
    const id = `w_${Date.now().toString(36)}`;
    const entry = addWatchlistItem({
      id,
      query: arg,
      steamId64: lookup.steam?.steamId64 ?? lookup.parsed.steamId64 ?? null,
      nickname: lookup.steam?.nickname ?? lookup.parsed.nickname ?? arg,
      chatId,
      lastOnlineState: lookup.currentServer
        ? `online:${lookup.currentServer.serverName}`
        : 'offline',
      lastServerName: lookup.currentServer?.serverName ?? null,
      lastSeenAt: lookup.currentServer?.lastSeen ?? lookup.steam?.lastLogoff ?? null,
      createdAt: new Date().toISOString(),
    });
    return {
      html:
        `🔔 Игрок <b>${escapeHtml(entry.nickname)}</b> добавлен в наблюдение (ID: <code>${entry.id}</code>).\n` +
        `Бот проверит статус и сообщит, когда игрок зайдёт на сервер.`,
      lookupResult: lookup,
    };
  }

  const query = cmd === '/find' || cmd === '/server' || cmd === '/rust' ? arg : text;
  if (!query) {
    return { html: 'Укажите запрос после команды, например: <code>/find s1mple</code>' };
  }

  const lookupResult = await runMultiApiPlayerLookup(query, 'telegram');
  return {
    html: formatLookupReportHtml(lookupResult),
    lookupResult,
  };
}

export async function sendTelegramPushMessage(chatId: string, htmlText: string): Promise<void> {
  if (!activeBot || !botRunning) return;
  try {
    await activeBot.api.sendMessage(chatId, htmlText, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
    });
  } catch (err) {
    console.error('Telegram sendMessage error:', err);
  }
}

function isTelegramConflict409(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { error_code?: unknown }).error_code;
  if (code === 409) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('409') || msg.includes('terminated by other getUpdates');
}

async function runResilientPollingLoop(bot: Bot): Promise<void> {
  if (pollingWatchdogStarted) return;
  pollingWatchdogStarted = true;
  let backoffMs = 5_000;

  while (activeBot === bot) {
    try {
      await bot.start({
        drop_pending_updates: true,
        onStart: () => {
          botRunning = true;
          botMode = 'polling';
          backoffMs = 5_000;
          console.log(`Telegram Bot @${botUsername ?? 'unknown'} polling active`);
        },
      });
      // If bot.start() exits cleanly without stopping intentionally, wait and restart
      if (activeBot !== bot) break;
    } catch (err) {
      if (isTelegramConflict409(err)) {
        // Another live instance (e.g. Hugging Face Space) is already polling this bot token.
        // Keep activeBot in send-only standby mode so both instances never fight over getUpdates.
        botRunning = true;
        botMode = 'standby';
        pollingWatchdogStarted = false;
        console.log(
          `Telegram Bot @${botUsername ?? 'unknown'} is already polling on another instance; staying in send-only standby mode.`
        );
        return;
      }
      botRunning = false;
      console.error(`Telegram polling interrupted, retrying in ${backoffMs / 1000}s:`, err);
    }

    await new Promise((resolve) => setTimeout(resolve, backoffMs));
    backoffMs = Math.min(60_000, backoffMs * 2);
  }
  pollingWatchdogStarted = false;
}

let lastConfiguredWebhookUrl: string | null = null;
let initPromise: Promise<void> | null = null;

export async function initTelegramBot(): Promise<void> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
    if (!token) {
      botRunning = false;
      botMode = 'inactive';
      botUsername = null;
      return;
    }

    try {
      const bot = new Bot(token);

      bot.on('message:text', async (ctx) => {
        try {
          const chatId = String(ctx.chat.id);
          const username = ctx.from?.username ?? null;
          const res = await handleBotCommand(ctx.message.text, chatId, username);
          await ctx.reply(res.html, {
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
          });
        } catch (err) {
          console.error('Error handling Telegram message:', err);
          try {
            await ctx.reply(
              '⚠️ Не удалось обработать запрос. Попробуйте ещё раз через несколько секунд.'
            );
          } catch {
            // Ignore reply failure
          }
        }
      });

      bot.catch((err) => {
        console.error('Telegram bot middleware error:', err.message);
      });

      await bot.init();
      botUsername = bot.botInfo.username ?? null;
      activeBot = bot;

      const isServerless = Boolean(process.env.VERCEL);
      const explicitWebhookUrl =
        process.env.TELEGRAM_WEBHOOK_URL?.trim() ||
        (process.env.VERCEL_PROJECT_PRODUCTION_URL
          ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}/api/telegram/webhook`
          : process.env.VERCEL_URL
            ? `https://${process.env.VERCEL_URL}/api/telegram/webhook`
            : '');

      if (isServerless || (explicitWebhookUrl && explicitWebhookUrl.startsWith('https://'))) {
        if (explicitWebhookUrl && explicitWebhookUrl.startsWith('https://')) {
          const secretToken = process.env.TELEGRAM_WEBHOOK_SECRET?.trim() || undefined;
          await bot.api.setWebhook(explicitWebhookUrl, {
            secret_token: secretToken,
            drop_pending_updates: false,
          });
          lastConfiguredWebhookUrl = explicitWebhookUrl;
          console.log(`Telegram Bot @${botUsername ?? 'unknown'} webhook configured: ${explicitWebhookUrl}`);
        }
        botRunning = true;
        botMode = 'webhook';
        return;
      }

      // Clear any stale webhook before entering resilient 24/7 polling loop
      await bot.api.deleteWebhook({ drop_pending_updates: false }).catch(() => {});
      botRunning = true;
      botMode = 'polling';
      void runResilientPollingLoop(bot);
    } catch (err) {
      console.error('Failed to initialize Telegram Bot:', err);
      botRunning = false;
      botMode = 'inactive';
      initPromise = null;
      if (!process.env.VERCEL) {
        setTimeout(() => {
          void initTelegramBot();
        }, 15_000);
      }
    }
  })();

  return initPromise;
}

export async function ensureTelegramWebhookForHost(originUrl?: string): Promise<void> {
  if (!activeBot) {
    await initTelegramBot();
  }
  if (!activeBot || !process.env.VERCEL) return;
  if (!originUrl || !originUrl.startsWith('https://') || originUrl.includes('localhost')) return;
  const targetWebhook = `${originUrl.replace(/\/$/, '')}/api/telegram/webhook`;
  if (lastConfiguredWebhookUrl === targetWebhook) return;
  try {
    const secretToken = process.env.TELEGRAM_WEBHOOK_SECRET?.trim() || undefined;
    await activeBot.api.setWebhook(targetWebhook, {
      secret_token: secretToken,
      drop_pending_updates: false,
    });
    lastConfiguredWebhookUrl = targetWebhook;
    botRunning = true;
    botMode = 'webhook';
  } catch (err) {
    console.error('Auto webhook setup failed:', err);
  }
}

export function getTelegramBotInstance(): Bot | null {
  return activeBot;
}

export function getTelegramBotStatus(): {
  running: boolean;
  username: string | null;
  mode: 'polling' | 'webhook' | 'standby' | 'inactive';
} {
  return {
    running: botRunning,
    username: botUsername,
    mode: botMode,
  };
}

