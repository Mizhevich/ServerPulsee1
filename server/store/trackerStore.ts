import fs from 'fs';
import path from 'path';
import type {
  MonitoredServerEntry,
  SightingEntry,
  WatchlistEntry,
} from '../../src/types/tracker.ts';

export interface SyncedAccountWatchItem {
  id: string;
  query: string;
  nickname: string;
  steamId64: string;
  lastServerName: string;
  lastOnlineState: string;
  lastSeenAt: string;
  notifyTelegram: boolean;
}

export interface TelegramLinkRecord {
  syncToken: string;
  pairingCode: string;
  expiresAt: string;
  chatId: string | null;
  telegramUsername: string | null;
  linkedAt: string | null;
  pendingWatchlist: SyncedAccountWatchItem[];
}

export interface StoredAccountRecord {
  uid: string;
  username: string;
  usernameLower: string;
  displayName: string;
  email: string;
  role: 'user' | 'admin';
  passwordSalt: string;
  passwordHash: string;
  steamId64: string;
  telegramLinked: boolean;
  telegramUsername: string;
  telegramLinkToken: string;
  createdAt: string;
  updatedAt: string;
}

interface TrackerStoreData {
  monitoredServers: MonitoredServerEntry[];
  sightings: SightingEntry[];
  watchlist: WatchlistEntry[];
  telegramLinks: TelegramLinkRecord[];
  accounts: StoredAccountRecord[];
  totalLookups: number;
  recentQueries: Array<{
    query: string;
    resolvedNickname: string | null;
    steamId64: string | null;
    serverName: string | null;
    isOnlineNow: boolean;
    queriedAt: string;
    via: 'web' | 'telegram';
  }>;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORE_PATH = path.resolve(DATA_DIR, 'tracker-store.json');
const MAX_SIGHTINGS = 40000;

const DEFAULT_STORE: TrackerStoreData = {
  monitoredServers: [],
  sightings: [],
  watchlist: [],
  telegramLinks: [],
  accounts: [],
  totalLookups: 0,
  recentQueries: [],
};

let storeCache: TrackerStoreData | null = null;
let sightingIndexByKey: Map<string, number> | null = null;

function rebuildSightingIndex(store: TrackerStoreData): void {
  sightingIndexByKey = new Map<string, number>();
  for (let i = 0; i < store.sightings.length; i++) {
    const item = store.sightings[i];
    const key = `${item.nickname.toLowerCase()}::${item.serverIp}:${item.serverPort}`;
    sightingIndexByKey.set(key, i);
  }
}

function ensureStoreLoaded(): TrackerStoreData {
  if (storeCache) return storeCache;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (fs.existsSync(STORE_PATH)) {
      const raw = fs.readFileSync(STORE_PATH, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<TrackerStoreData>;
      storeCache = {
        monitoredServers: Array.isArray(parsed.monitoredServers) ? parsed.monitoredServers : [],
        sightings: Array.isArray(parsed.sightings) ? parsed.sightings : [],
        watchlist: Array.isArray(parsed.watchlist) ? parsed.watchlist : [],
        telegramLinks: Array.isArray(parsed.telegramLinks)
          ? parsed.telegramLinks.map((l) => ({
              ...l,
              pendingWatchlist: Array.isArray(l.pendingWatchlist) ? l.pendingWatchlist : [],
            }))
          : [],
        accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
        totalLookups: typeof parsed.totalLookups === 'number' ? parsed.totalLookups : 0,
        recentQueries: Array.isArray(parsed.recentQueries) ? parsed.recentQueries : [],
      };
      rebuildSightingIndex(storeCache);
      return storeCache;
    }
  } catch {
    // Fallback to clean store if JSON is corrupted
  }
  storeCache = structuredClone(DEFAULT_STORE);
  rebuildSightingIndex(storeCache);
  return storeCache;
}

function persistStore(): void {
  const data = ensureStoreLoaded();
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(STORE_PATH, JSON.stringify(data), 'utf-8');
  } catch (err) {
    console.error('Failed to persist tracker store:', err);
  }
}

export function getStoreSnapshot(): TrackerStoreData {
  return ensureStoreLoaded();
}

export function addMonitoredServer(entry: MonitoredServerEntry): MonitoredServerEntry {
  const store = ensureStoreLoaded();
  const existingIdx = store.monitoredServers.findIndex(
    (s) => s.ip === entry.ip && s.port === entry.port
  );
  if (existingIdx >= 0) {
    store.monitoredServers[existingIdx] = {
      ...store.monitoredServers[existingIdx],
      ...entry,
    };
    persistStore();
    return store.monitoredServers[existingIdx];
  }
  store.monitoredServers.unshift(entry);
  if (store.monitoredServers.length > 60) {
    store.monitoredServers = store.monitoredServers.slice(0, 60);
  }
  persistStore();
  return entry;
}

export function removeMonitoredServer(id: string): boolean {
  const store = ensureStoreLoaded();
  const before = store.monitoredServers.length;
  store.monitoredServers = store.monitoredServers.filter((s) => s.id !== id);
  if (store.monitoredServers.length !== before) {
    persistStore();
    return true;
  }
  return false;
}

export function updateMonitoredServerStatus(
  id: string,
  patch: Partial<MonitoredServerEntry>
): void {
  const store = ensureStoreLoaded();
  const idx = store.monitoredServers.findIndex((s) => s.id === id);
  if (idx >= 0) {
    store.monitoredServers[idx] = { ...store.monitoredServers[idx], ...patch };
    persistStore();
  }
}

export function recordPlayerSightings(newSightings: SightingEntry[]): void {
  if (newSightings.length === 0) return;
  const store = ensureStoreLoaded();
  if (!sightingIndexByKey) {
    rebuildSightingIndex(store);
  }

  for (const s of newSightings) {
    const key = `${s.nickname.toLowerCase()}::${s.serverIp}:${s.serverPort}`;
    const existingIdx = sightingIndexByKey!.get(key);
    if (existingIdx !== undefined && store.sightings[existingIdx]) {
      store.sightings[existingIdx] = s;
    } else {
      store.sightings.push(s);
      sightingIndexByKey!.set(key, store.sightings.length - 1);
    }
  }

  if (store.sightings.length > MAX_SIGHTINGS) {
    store.sightings.sort(
      (a, b) => new Date(b.lastSeenAt).getTime() - new Date(a.lastSeenAt).getTime()
    );
    store.sightings = store.sightings.slice(0, MAX_SIGHTINGS);
    rebuildSightingIndex(store);
  }
  persistStore();
}

function stripClanTags(raw: string): string {
  return raw
    .replace(/^(\s*[\[\(\{<][^\]\)\}>]{1,14}[\]\)\}>]\s*)+/g, '')
    .replace(/(\s*[\[\(\{<][^\]\)\}>]{1,14}[\]\)\}>]\s*)+$/g, '')
    .trim()
    .toLowerCase();
}

export function searchLocalSightings(
  nickname: string | null,
  steamId64: string | null
): SightingEntry[] {
  const store = ensureStoreLoaded();
  const needle = nickname?.trim().toLowerCase() ?? '';
  const cleanNeedle = needle ? stripClanTags(needle) : '';
  const matches: SightingEntry[] = [];

  for (const s of store.sightings) {
    if (steamId64 && s.steamId64 && s.steamId64 === steamId64) {
      matches.push(s);
      continue;
    }
    if (needle && needle.length >= 2) {
      const lower = s.nickname.toLowerCase();
      const cleanCandidate = stripClanTags(lower);
      if (lower === needle || (cleanNeedle.length >= 2 && cleanCandidate === cleanNeedle)) {
        matches.push(s);
        continue;
      }
      if (needle.length >= 3) {
        const idx = lower.indexOf(needle);
        if (idx !== -1) {
          const before = idx === 0 ? ' ' : lower[idx - 1];
          const after = idx + needle.length >= lower.length ? ' ' : lower[idx + needle.length];
          if (/[\s\[\]\(\)\{\}\|._\-:/]/.test(before) && /[\s\[\]\(\)\{\}\|._\-:/]/.test(after)) {
            matches.push(s);
          }
        }
      }
    }
  }

  matches.sort(
    (a, b) => new Date(b.lastSeenAt).getTime() - new Date(a.lastSeenAt).getTime()
  );
  return matches.slice(0, 25);
}

export function addWatchlistItem(entry: WatchlistEntry): WatchlistEntry {
  const store = ensureStoreLoaded();
  const existing = store.watchlist.find(
    (w) =>
      (entry.steamId64 && w.steamId64 === entry.steamId64 && w.chatId === entry.chatId) ||
      (w.query.toLowerCase() === entry.query.toLowerCase() && w.chatId === entry.chatId)
  );
  if (existing) return existing;
  store.watchlist.unshift(entry);
  persistStore();
  return entry;
}

export function updateWatchlistItem(id: string, patch: Partial<WatchlistEntry>): void {
  const store = ensureStoreLoaded();
  const idx = store.watchlist.findIndex((w) => w.id === id);
  if (idx >= 0) {
    store.watchlist[idx] = { ...store.watchlist[idx], ...patch };
    persistStore();
  }
}

export function removeWatchlistItem(id: string, chatId?: string | null): boolean {
  const store = ensureStoreLoaded();
  const before = store.watchlist.length;
  store.watchlist = store.watchlist.filter((w) => {
    if (w.id !== id) return true;
    if (chatId && w.chatId && w.chatId !== chatId) return true;
    return false;
  });
  if (store.watchlist.length !== before) {
    persistStore();
    return true;
  }
  return false;
}

export function isTelegramChatLinked(chatId: string): boolean {
  const store = ensureStoreLoaded();
  return store.telegramLinks.some((l) => l.chatId === chatId);
}

export function createOrGetTelegramPairing(syncToken: string): TelegramLinkRecord {
  const store = ensureStoreLoaded();
  const now = Date.now();
  const existing = store.telegramLinks.find((l) => l.syncToken === syncToken);

  if (existing && (existing.chatId || new Date(existing.expiresAt).getTime() > now)) {
    return existing;
  }

  const randomDigits = Math.floor(100000 + Math.random() * 900000);
  const record: TelegramLinkRecord = {
    syncToken,
    pairingCode: `PAIR-${randomDigits}`,
    expiresAt: new Date(now + 24 * 60 * 60 * 1000).toISOString(),
    chatId: existing?.chatId ?? null,
    telegramUsername: existing?.telegramUsername ?? null,
    linkedAt: existing?.linkedAt ?? null,
    pendingWatchlist: existing?.pendingWatchlist ?? [],
  };

  store.telegramLinks = store.telegramLinks.filter((l) => l.syncToken !== syncToken);
  store.telegramLinks.unshift(record);
  if (store.telegramLinks.length > 500) {
    store.telegramLinks = store.telegramLinks.slice(0, 500);
  }
  persistStore();
  return record;
}

export function getTelegramPairingByToken(syncToken: string): TelegramLinkRecord | null {
  const store = ensureStoreLoaded();
  return store.telegramLinks.find((l) => l.syncToken === syncToken) ?? null;
}

function applyAccountWatchlistToChat(
  store: TrackerStoreData,
  syncToken: string,
  chatId: string,
  items: SyncedAccountWatchItem[]
): number {
  const prefix = `acc_${syncToken.slice(0, 8)}_`;
  store.watchlist = store.watchlist.filter(
    (w) => !(w.chatId === chatId && w.id.startsWith(prefix))
  );

  let syncedCount = 0;
  for (const item of items.slice(0, 50)) {
    if (!item.notifyTelegram) continue;
    store.watchlist.unshift({
      id: `${prefix}${item.id}`,
      query: item.query,
      steamId64: item.steamId64 || null,
      nickname: item.nickname || item.query,
      chatId,
      lastOnlineState: item.lastOnlineState || 'offline',
      lastServerName: item.lastServerName || null,
      lastSeenAt: item.lastSeenAt || null,
      createdAt: new Date().toISOString(),
    });
    syncedCount += 1;
  }
  return syncedCount;
}

export function completeTelegramPairing(
  code: string,
  chatId: string,
  telegramUsername: string | null
): { record: TelegramLinkRecord; syncedCount: number } | null {
  const store = ensureStoreLoaded();
  const normalized = code.trim().toUpperCase();
  const now = Date.now();
  const idx = store.telegramLinks.findIndex((l) => l.pairingCode.toUpperCase() === normalized);
  if (idx < 0) return null;

  const target = store.telegramLinks[idx];
  if (new Date(target.expiresAt).getTime() < now && !target.chatId) {
    return null;
  }

  store.telegramLinks[idx] = {
    ...target,
    chatId,
    telegramUsername: telegramUsername ? `@${telegramUsername.replace(/^@/, '')}` : null,
    linkedAt: new Date().toISOString(),
  };

  // Immediately push any watchlist items added on the site before pairing!
  const syncedCount = applyAccountWatchlistToChat(
    store,
    target.syncToken,
    chatId,
    target.pendingWatchlist ?? []
  );

  persistStore();
  return { record: store.telegramLinks[idx], syncedCount };
}

export function unlinkTelegramByChatId(chatId: string): boolean {
  const store = ensureStoreLoaded();
  let changed = false;
  for (let i = 0; i < store.telegramLinks.length; i++) {
    if (store.telegramLinks[i].chatId === chatId) {
      store.telegramLinks[i] = {
        ...store.telegramLinks[i],
        chatId: null,
        telegramUsername: null,
        linkedAt: null,
      };
      changed = true;
    }
  }
  if (changed) {
    store.watchlist = store.watchlist.filter((w) => w.chatId !== chatId);
    persistStore();
  }
  return changed;
}

export function syncUserWatchlistToTelegram(
  syncToken: string,
  items: SyncedAccountWatchItem[]
): {
  linked: boolean;
  syncedCount: number;
  telegramUsername: string | null;
  botItems: WatchlistEntry[];
} {
  const store = ensureStoreLoaded();
  let link = store.telegramLinks.find((l) => l.syncToken === syncToken);
  if (!link) {
    link = createOrGetTelegramPairing(syncToken);
  }

  // Always save latest website watchlist on the link record so even if the user runs /link later, it syncs immediately!
  link.pendingWatchlist = items.slice(0, 50);

  if (!link.chatId) {
    persistStore();
    return {
      linked: false,
      syncedCount: 0,
      telegramUsername: null,
      botItems: [],
    };
  }

  const chatId = link.chatId;
  const prefix = `acc_${syncToken.slice(0, 8)}_`;
  const syncedCount = applyAccountWatchlistToChat(store, syncToken, chatId, items);

  // Return items added directly inside Telegram (/watch) so the website can import them into Firestore too
  const botItems = store.watchlist.filter(
    (w) => w.chatId === chatId && !w.id.startsWith(prefix)
  );

  persistStore();
  return {
    linked: true,
    syncedCount,
    telegramUsername: link.telegramUsername,
    botItems,
  };
}

export function recordLookupEvent(item: {
  query: string;
  resolvedNickname: string | null;
  steamId64: string | null;
  serverName: string | null;
  isOnlineNow: boolean;
  via: 'web' | 'telegram';
}): void {
  const store = ensureStoreLoaded();
  store.totalLookups += 1;
  store.recentQueries.unshift({
    ...item,
    queriedAt: new Date().toISOString(),
  });
  if (store.recentQueries.length > 50) {
    store.recentQueries = store.recentQueries.slice(0, 50);
  }
  persistStore();
}

export function clearAllSightings(): number {
  const store = ensureStoreLoaded();
  const removed = store.sightings.length;
  store.sightings = [];
  rebuildSightingIndex(store);
  persistStore();
  return removed;
}

export function clearRecentQueries(): number {
  const store = ensureStoreLoaded();
  const removed = store.recentQueries.length;
  store.recentQueries = [];
  persistStore();
  return removed;
}

export function removeOfflineMonitoredServers(): number {
  const store = ensureStoreLoaded();
  const before = store.monitoredServers.length;
  store.monitoredServers = store.monitoredServers.filter((s) => !s.lastError);
  const removed = before - store.monitoredServers.length;
  if (removed > 0) {
    persistStore();
  }
  return removed;
}

export function findStoredAccountByUsername(username: string): StoredAccountRecord | undefined {
  const store = ensureStoreLoaded();
  const norm = username.trim().toLowerCase();
  return store.accounts.find((a) => a.usernameLower === norm || (a.email && a.email.toLowerCase() === norm));
}

export function findStoredAccountById(uid: string): StoredAccountRecord | undefined {
  const store = ensureStoreLoaded();
  return store.accounts.find((a) => a.uid === uid);
}

export function hasStoredAdminAccount(): boolean {
  const store = ensureStoreLoaded();
  return store.accounts.some((a) => a.role === 'admin');
}

export function createStoredAccount(record: StoredAccountRecord): StoredAccountRecord {
  const store = ensureStoreLoaded();
  store.accounts.push(record);
  persistStore();
  return record;
}

export function updateStoredAccountProfile(
  uid: string,
  patch: {
    displayName?: string;
    steamId64?: string;
    telegramLinked?: boolean;
    telegramUsername?: string;
  }
): StoredAccountRecord | null {
  const store = ensureStoreLoaded();
  const existing = store.accounts.find((a) => a.uid === uid);
  if (!existing) return null;
  if (typeof patch.displayName === 'string' && patch.displayName.trim()) {
    existing.displayName = patch.displayName.trim().slice(0, 60);
  }
  if (typeof patch.steamId64 === 'string') {
    existing.steamId64 = patch.steamId64.trim().slice(0, 32);
  }
  if (typeof patch.telegramLinked === 'boolean') {
    existing.telegramLinked = patch.telegramLinked;
  }
  if (typeof patch.telegramUsername === 'string') {
    existing.telegramUsername = patch.telegramUsername.trim().slice(0, 64);
  }
  existing.updatedAt = new Date().toISOString();
  persistStore();
  return existing;
}


