import type { FreeGameServerItem } from '../../src/types/tracker.ts';

const SCRAPE_TIMEOUT_MS = 6500;
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number(dec)))
    .trim();
}

function stripTags(input: string): string {
  return decodeHtmlEntities(input.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

async function fetchHtml(url: string): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SCRAPE_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7',
      },
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Direct HTML parser for Just-Wiped (just-wiped.net/rust_servers).
 * Extracts live Rust server name, exact client.connect ip:port, player counts, map, rate, country, and FPS.
 */
export async function searchJustWipedRustServers(
  query: string,
  limit = 12
): Promise<FreeGameServerItem[]> {
  const cleanQ = query.trim();
  const url = cleanQ
    ? `https://just-wiped.net/rust_servers?utf8=%E2%9C%93&q=${encodeURIComponent(cleanQ)}`
    : 'https://just-wiped.net/rust_servers';

  const html = await fetchHtml(url);
  if (!html) return [];

  const articles = html.match(/<article[^>]*class=['"][^'"]*server-tile[^'"]*['"][\s\S]*?<\/article>/gi) ?? [];
  const items: FreeGameServerItem[] = [];

  for (const card of articles) {
    if (items.length >= limit) break;

    const hrefMatch = card.match(/class=["']server-tile__name["'][^>]*href=["'](\/rust_servers\/(\d+)[^"']*)["'][^>]*>([\s\S]*?)<\/a>/i)
      ?? card.match(/href=["'](\/rust_servers\/(\d+)[^"']*)["'][^>]*class=["']server-tile__name["'][^>]*>([\s\S]*?)<\/a>/i);
    const addrMatch = card.match(/<code>\s*(\d{1,3}(?:\.\d{1,3}){3}):(\d{2,5})\s*<\/code>/i);
    if (!hrefMatch || !addrMatch) continue;

    const serverPath = hrefMatch[1];
    const serverId = hrefMatch[2];
    const name = stripTags(hrefMatch[3]);
    const ip = addrMatch[1];
    const gamePort = Number(addrMatch[2]);
    if (!name || !ip || !gamePort) continue;

    const countMatch = card.match(
      /class=["']server-tile__count["'][^>]*>\s*(\d+)\s*<small>\s*\/\s*(\d+)\s*<\/small>/i
    );
    const players = countMatch ? Number(countMatch[1]) : 0;
    const maxPlayers = countMatch ? Number(countMatch[2]) : 0;

    const geoMatch = card.match(/class=["']server-tile__geo["'][^>]*>[\s\S]*?([A-Z]{2})\s*<\/span>/i);
    const country = geoMatch ? geoMatch[1].toUpperCase() : null;

    const mapMatch = card.match(/<dt>\s*Map\s*<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/i);
    const map = mapMatch ? stripTags(mapMatch[1]) : null;

    const rateMatch = card.match(/<dt>\s*Rate\s*<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/i);
    const rateRaw = rateMatch ? stripTags(rateMatch[1]) : '';
    const rate = rateRaw && !rateRaw.includes('unknown') && rateRaw !== '–' ? rateRaw : null;

    const fpsMatch = card.match(/class=["']server-tile__fps["'][^>]*>\s*FPS\s*(\d+)/i);
    const fps = fpsMatch ? Number(fpsMatch[1]) : null;

    const wipeJsonMatch = card.match(/data-local-recurring=["']([^"']+)["']/i);
    let wipeAt: string | null = null;
    if (wipeJsonMatch) {
      try {
        const arr = JSON.parse(decodeHtmlEntities(wipeJsonMatch[1])) as unknown;
        if (Array.isArray(arr) && typeof arr[0] === 'string') {
          wipeAt = arr[0];
        }
      } catch {
        // Ignore wipe parse error
      }
    }

    items.push({
      id: `jw_${serverId}`,
      name,
      ip,
      gamePort,
      queryPort: gamePort,
      game: 'Rust',
      gameAppId: 252490,
      map: map && map !== '–' ? map : null,
      players,
      maxPlayers,
      country,
      url: `https://just-wiped.net${serverPath}`,
      wipeAt,
      rate,
      fps,
      source: 'Just-Wiped',
    });
  }

  return items;
}

/**
 * Direct HTML parser for Tsarvar (tsarvar.com/en/servers/rust).
 * Excellent coverage for RU / CIS / EU Rust servers (e.g. Magic Rust, Grand Rust, etc.).
 */
export async function searchTsarvarRustServers(
  query: string,
  limit = 14
): Promise<FreeGameServerItem[]> {
  const cleanQ = query.trim();
  const url = cleanQ
    ? `https://tsarvar.com/en/servers/rust?match=${encodeURIComponent(cleanQ)}`
    : 'https://tsarvar.com/en/servers/rust';

  const html = await fetchHtml(url);
  if (!html) return [];

  const blocks = html.split(/<li class="srvLs-i\b/i).slice(1);
  const items: FreeGameServerItem[] = [];

  for (const block of blocks) {
    if (items.length >= limit) break;

    const idMatch = block.match(/data-serverId="(\d+)"/i);
    const linkMatch = block.match(/href="(\/en\/servers\/rust\/([0-9a-zA-Z.-]+):(\d{2,5}))"/i);
    const nameMatch = block.match(/class="srvLs-iName"[^>]*>\s*<a[^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch || !nameMatch) continue;

    const pathUrl = linkMatch[1];
    const ip = linkMatch[2];
    const port = Number(linkMatch[3]);
    const name = stripTags(nameMatch[1]);
    if (!ip || !port || !name) continue;

    const curMatch = block.match(/class="srvLs-iPlCur"[^>]*>\s*(\d+)/i);
    const maxMatch = block.match(/class="srvLs-iPlMax"[^>]*>\s*(\d+)/i);
    const players = curMatch ? Number(curMatch[1]) : 0;
    const maxPlayers = maxMatch ? Number(maxMatch[1]) : 0;

    const mapMatch = block.match(/class="srvLs-iMap"[^>]*>([\s\S]*?)<\/a>/i);
    const map = mapMatch ? stripTags(mapMatch[1]) : null;

    const geoMatch = block.match(/href="\/en\/servers\/rust\/country:([A-Z]{2})"/i);
    const country = geoMatch ? geoMatch[1].toUpperCase() : null;

    items.push({
      id: `tv_${idMatch?.[1] ?? `${ip}_${port}`}`,
      name,
      ip,
      gamePort: port,
      queryPort: port,
      game: 'Rust',
      gameAppId: 252490,
      map,
      players,
      maxPlayers,
      country,
      url: `https://tsarvar.com${pathUrl}`,
      source: 'Tsarvar',
    });
  }

  return items;
}

/**
 * Merges and deduplicates Rust server entries from GameMonitoring, Just-Wiped, and Tsarvar
 * by IP + gamePort, preserving the richest metadata and preferring real/unspoofed player counts.
 */
export function mergeAndRankRustServers(
  lists: FreeGameServerItem[][],
  limit = 18
): FreeGameServerItem[] {
  const byAddr = new Map<string, FreeGameServerItem>();

  for (const list of lists) {
    for (const srv of list) {
      // Filter obviously fake-pop entries where current players exceed maxPlayers by >25%
      if (srv.maxPlayers > 0 && srv.players > srv.maxPlayers * 1.25 && srv.players > 400) {
        continue;
      }
      const key = `${srv.ip}:${srv.gamePort}`;
      const existing = byAddr.get(key);
      if (!existing) {
        byAddr.set(key, srv);
        continue;
      }
      // Prefer whichever entry has known distinct queryPort or richer wipe/rate/fps metadata
      byAddr.set(key, {
        ...existing,
        name: existing.name.length >= srv.name.length ? existing.name : srv.name,
        queryPort:
          existing.queryPort !== existing.gamePort
            ? existing.queryPort
            : srv.queryPort !== srv.gamePort
              ? srv.queryPort
              : existing.queryPort,
        players: Math.max(existing.players, srv.players),
        maxPlayers: Math.max(existing.maxPlayers, srv.maxPlayers),
        map: existing.map ?? srv.map,
        country: existing.country ?? srv.country,
        wipeAt: existing.wipeAt ?? srv.wipeAt,
        rate: existing.rate ?? srv.rate,
        fps: existing.fps ?? srv.fps,
        source: existing.source ?? srv.source,
      });
    }
  }

  return Array.from(byAddr.values())
    .sort((a, b) => b.players - a.players)
    .slice(0, limit);
}
