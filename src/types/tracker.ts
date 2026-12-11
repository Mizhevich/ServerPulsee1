export type InputKind =
  | 'steam_url_profile'
  | 'steam_url_vanity'
  | 'steamid64'
  | 'steamid2'
  | 'steamid3'
  | 'server_address'
  | 'nickname';

export interface ParsedPlayerInput {
  raw: string;
  kind: InputKind;
  steamId64?: string;
  steamId2?: string;
  steamId3?: string;
  accountId?: number;
  vanityName?: string;
  nickname?: string;
  serverIp?: string;
  serverPort?: number;
}

export type ApiSourceStatus =
  | 'ok'
  | 'partial'
  | 'not_found'
  | 'needs_key'
  | 'rate_limited'
  | 'error';

export interface ApiSourceDiagnostic {
  id:
    | 'steam'
    | 'steam_aliases'
    | 'gamemonitoring'
    | 'a2s'
    | 'minecraft'
    | 'geoip'
    | 'cftools'
    | 'faceit'
    | 'opendota'
    | 'local_cache';
  name: string;
  status: ApiSourceStatus;
  configured: boolean;
  latencyMs: number;
  summary: string;
}

export interface SteamAliasEntry {
  name: string;
  changedAt: string;
}

export interface SteamProfileInfo {
  steamId64: string;
  steamId2: string;
  steamId3: string;
  accountId: number;
  nickname: string;
  avatarUrl: string;
  profileUrl: string;
  privacyState: 'public' | 'private' | 'friends_only' | 'unknown';
  onlineState: 'online' | 'in_game' | 'away' | 'snooze' | 'offline' | 'unknown';
  onlineStateLabel: string;
  lastLogoff: string | null;
  timeCreated: string | null;
  countryCode: string | null;
  steamLevel: number | null;
  friendsCount: number | null;
  richPresence: string | null;
  aliasHistory: SteamAliasEntry[];
  currentGameId: string | null;
  currentGameName: string | null;
  currentServerIp: string | null;
  vacBanned: boolean;
  numberOfVacBans: number;
  numberOfGameBans: number;
  daysSinceLastBan: number | null;
  recentGames: Array<{
    appId: number;
    name: string;
    playtime2WeeksMinutes: number;
    playtimeForeverMinutes: number;
  }>;
  topOwnedGames: Array<{
    appId: number;
    name: string;
    playtimeForeverMinutes: number;
  }>;
  sourceMode: 'web_api' | 'community_xml';
}

export interface ServerSessionRecord {
  id: string;
  source:
    | 'steam_api'
    | 'a2s_live'
    | 'gamemonitoring'
    | 'minecraft'
    | 'cftools'
    | 'faceit'
    | 'opendota'
    | 'local_a2s';
  sourceLabel: string;
  serverName: string;
  serverId?: string;
  ip: string | null;
  port: number | null;
  game: string;
  map: string | null;
  isOnlineNow: boolean;
  firstSeen: string | null;
  lastSeen: string | null;
  sessionDurationSeconds: number | null;
  playersOnline: number | null;
  maxPlayers: number | null;
  matchedNickname: string;
  connectUrl: string | null;
  externalUrl: string | null;
  confidence: 'exact_steamid' | 'verified_live' | 'nickname_match';
}

export interface A2SPlayerEntry {
  index: number;
  name: string;
  score: number;
  durationSeconds: number;
}

export interface A2SServerInfo {
  ip: string;
  port: number;
  gamePort?: number;
  name: string;
  map: string;
  folder: string;
  game: string;
  appId: number;
  players: number;
  maxPlayers: number;
  queuePlayers?: number;
  bots: number;
  serverType: string;
  environment: string;
  passwordProtected: boolean;
  vacEnabled: boolean;
  version: string;
  wipeAt?: string | null;
  pingMs: number;
  playerList: A2SPlayerEntry[];
  queriedAt: string;
}

export interface ServerGeoInfo {
  ip: string;
  country: string | null;
  countryCode: string | null;
  city: string | null;
  isp: string | null;
}

export interface MinecraftLookupInfo {
  profile: {
    uuid: string;
    username: string;
    avatarUrl: string;
  } | null;
  server: {
    host: string;
    port: number;
    online: boolean;
    motd: string;
    version: string | null;
    playersOnline: number;
    playersMax: number;
    playerSample: string[];
  } | null;
}

export interface FreeGameServerItem {
  id: string;
  name: string;
  ip: string;
  gamePort: number;
  queryPort: number;
  game: string;
  gameAppId: number;
  map: string | null;
  players: number;
  maxPlayers: number;
  country: string | null;
  url: string;
  wipeAt?: string | null;
  rate?: string | null;
  fps?: number | null;
  source?: string;
}

export interface SteamSearchCandidate {
  steamId64: string;
  accountId: number;
  nickname: string;
  avatarUrl: string;
  profileUrl: string;
  location: string | null;
  steamLevel: number | null;
  inGameName: string | null;
  inGameAppId: string | null;
  richPresence: string | null;
  exactMatch: boolean;
}

export interface PlayerLookupResult {
  query: string;
  parsed: ParsedPlayerInput;
  queriedAt: string;
  steam: SteamProfileInfo | null;
  steamCandidates?: SteamSearchCandidate[];
  currentServer: ServerSessionRecord | null;
  serverGeo: ServerGeoInfo | null;
  sessions: ServerSessionRecord[];
  matchedRustServers: FreeGameServerItem[];
  a2sLiveServer: A2SServerInfo | null;
  minecraft: MinecraftLookupInfo | null;
  faceit: {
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
  opendota: {
    accountId: number;
    nickname: string | null;
    rankTier: number | null;
    lastMatchAt: string | null;
    lastMatchHeroId: number | null;
    clusterRegion: string | null;
    url: string;
  } | null;
  cftools: {
    cftoolsId: string;
    lastSeen: string | null;
    playtimeSeconds: number | null;
    serverName: string | null;
  } | null;
  sources: ApiSourceDiagnostic[];
  warnings: string[];
}

export interface MonitoredServerEntry {
  id: string;
  ip: string;
  port: number;
  label: string;
  game: string | null;
  map: string | null;
  players: number;
  maxPlayers: number;
  lastPolledAt: string | null;
  lastError: string | null;
  addedAt: string;
}

export interface WatchlistEntry {
  id: string;
  query: string;
  steamId64: string | null;
  nickname: string;
  chatId: string | null;
  lastOnlineState: string | null;
  lastServerName: string | null;
  lastSeenAt: string | null;
  createdAt: string;
}

export interface SightingEntry {
  id: string;
  nickname: string;
  steamId64: string | null;
  serverIp: string;
  serverPort: number;
  serverName: string;
  game: string;
  map: string | null;
  durationSeconds: number;
  lastSeenAt: string;
}

export interface SystemIntegrationStatus {
  telegramBot: {
    running: boolean;
    username: string | null;
  };
  stats: {
    monitoredServers: number;
    cachedSightings: number;
  };
}
