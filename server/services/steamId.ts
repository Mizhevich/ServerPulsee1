import type { ParsedPlayerInput } from '../../src/types/tracker.ts';

const STEAM_ID64_BASE = 76561197960265728n;

export function accountIdToSteamId64(accountId: number): string {
  return (STEAM_ID64_BASE + BigInt(accountId)).toString();
}

export function steamId64ToAccountId(steamId64: string): number {
  const id = BigInt(steamId64);
  const diff = id - STEAM_ID64_BASE;
  if (diff < 0n || diff > 4294967295n) {
    return 0;
  }
  return Number(diff);
}

export function steamId64ToSteamId2(steamId64: string): string {
  const accountId = BigInt(steamId64ToAccountId(steamId64));
  const y = accountId % 2n;
  const z = (accountId - y) / 2n;
  return `STEAM_0:${y.toString()}:${z.toString()}`;
}

export function steamId64ToSteamId3(steamId64: string): string {
  const accountId = steamId64ToAccountId(steamId64);
  return `[U:1:${accountId}]`;
}

export function isValidSteamId64(value: string): boolean {
  if (!/^7656119\d{10}$/.test(value)) return false;
  try {
    const id = BigInt(value);
    return id >= STEAM_ID64_BASE && id <= STEAM_ID64_BASE + 4294967295n;
  } catch {
    return false;
  }
}

export function parsePlayerInput(rawInput: string): ParsedPlayerInput {
  const raw = rawInput.trim();
  const strippedConnect = raw.replace(/^(?:client\.)?connect\s+/i, '').trim();

  // Check IP:Port (e.g. 185.189.255.10:28015, client.connect 80.242.59.21:10000, or play.example.com:27015)
  const serverMatch = strippedConnect.match(/^([a-zA-Z0-9.-]+):(\d{2,5})$/);
  if (serverMatch) {
    const port = Number(serverMatch[2]);
    if (port >= 1 && port <= 65535 && serverMatch[1].includes('.')) {
      return {
        raw,
        kind: 'server_address',
        serverIp: serverMatch[1],
        serverPort: port,
      };
    }
  }

  // Check Steam profile URL with numeric SteamID64
  const profileUrlMatch = raw.match(
    /(?:https?:\/\/)?(?:www\.)?steamcommunity\.com\/profiles\/(7656119\d{10})\/?/i
  );
  if (profileUrlMatch) {
    const steamId64 = profileUrlMatch[1];
    return {
      raw,
      kind: 'steam_url_profile',
      steamId64,
      steamId2: steamId64ToSteamId2(steamId64),
      steamId3: steamId64ToSteamId3(steamId64),
      accountId: steamId64ToAccountId(steamId64),
    };
  }

  // Check Steam vanity URL (/id/username)
  const vanityUrlMatch = raw.match(
    /(?:https?:\/\/)?(?:www\.)?steamcommunity\.com\/id\/([a-zA-Z0-9_-]{2,64})\/?/i
  );
  if (vanityUrlMatch) {
    return {
      raw,
      kind: 'steam_url_vanity',
      vanityName: vanityUrlMatch[1],
    };
  }

  // Check raw SteamID64
  if (isValidSteamId64(raw)) {
    return {
      raw,
      kind: 'steamid64',
      steamId64: raw,
      steamId2: steamId64ToSteamId2(raw),
      steamId3: steamId64ToSteamId3(raw),
      accountId: steamId64ToAccountId(raw),
    };
  }

  // Check SteamID2 (STEAM_0:1:123456 or STEAM_1:0:123456)
  const steam2Match = raw.match(/^STEAM_[01]:([01]):(\d{1,10})$/i);
  if (steam2Match) {
    const y = BigInt(steam2Match[1]);
    const z = BigInt(steam2Match[2]);
    const accountIdBig = z * 2n + y;
    const steamId64 = (STEAM_ID64_BASE + accountIdBig).toString();
    return {
      raw,
      kind: 'steamid2',
      steamId64,
      steamId2: `STEAM_0:${y.toString()}:${z.toString()}`,
      steamId3: steamId64ToSteamId3(steamId64),
      accountId: Number(accountIdBig),
    };
  }

  // Check SteamID3 ([U:1:123456] or U:1:123456)
  const steam3Match = raw.match(/^\[?U:1:(\d{1,10})\]?$/i);
  if (steam3Match) {
    const accountId = Number(steam3Match[1]);
    const steamId64 = accountIdToSteamId64(accountId);
    return {
      raw,
      kind: 'steamid3',
      steamId64,
      steamId2: steamId64ToSteamId2(steamId64),
      steamId3: `[U:1:${accountId}]`,
      accountId,
    };
  }

  // Fallback: Nickname (could also be tested as vanity name if alphanumeric)
  return {
    raw,
    kind: 'nickname',
    nickname: raw,
  };
}
