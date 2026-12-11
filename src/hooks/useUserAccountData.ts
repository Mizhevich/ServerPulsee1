import { useCallback, useEffect, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase.ts';
import { useAuth } from '../context/AuthContext.tsx';
import type { PlayerLookupResult } from '../types/tracker.ts';

export interface CloudWatchItem {
  id: string;
  ownerId: string;
  query: string;
  nickname: string;
  steamId64: string;
  lastServerName: string;
  lastOnlineState: string;
  lastSeenAt: string;
  notifyTelegram: boolean;
  createdAtMs: number;
}

export interface CloudLookupRecord {
  id: string;
  ownerId: string;
  query: string;
  resolvedNickname: string;
  steamId64: string;
  serverName: string;
  game: string;
  isOnlineNow: boolean;
  createdAtMs: number;
}

export interface CloudSavedServer {
  id: string;
  ownerId: string;
  ip: string;
  port: number;
  name: string;
  game: string;
  createdAtMs: number;
}

function makeDocId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
}

function toMillis(ts: unknown): number {
  if (!ts) return Date.now();
  if (typeof (ts as Timestamp).toMillis === 'function') {
    return (ts as Timestamp).toMillis();
  }
  return Date.now();
}

const LOCAL_OWNER_DATA_KEY = 'serverpulsee_owner_data_v1';

interface LocalOwnerData {
  watchlist: CloudWatchItem[];
  lookups: CloudLookupRecord[];
  savedServers: CloudSavedServer[];
}

function loadLocalOwnerData(): LocalOwnerData {
  try {
    const raw = localStorage.getItem(LOCAL_OWNER_DATA_KEY);
    if (!raw) return { watchlist: [], lookups: [], savedServers: [] };
    const parsed = JSON.parse(raw) as Partial<LocalOwnerData>;
    return {
      watchlist: Array.isArray(parsed.watchlist) ? parsed.watchlist : [],
      lookups: Array.isArray(parsed.lookups) ? parsed.lookups : [],
      savedServers: Array.isArray(parsed.savedServers) ? parsed.savedServers : [],
    };
  } catch {
    return { watchlist: [], lookups: [], savedServers: [] };
  }
}

function saveLocalOwnerData(data: LocalOwnerData): void {
  try {
    localStorage.setItem(LOCAL_OWNER_DATA_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage quota errors
  }
}

export function useUserAccountData() {
  const { user, authReady, profile, privateInfo, isAdmin, saveAccountProfile } = useAuth();
  const [watchlist, setWatchlist] = useState<CloudWatchItem[]>([]);
  const [lookups, setLookups] = useState<CloudLookupRecord[]>([]);
  const [savedServers, setSavedServers] = useState<CloudSavedServer[]>([]);
  const [loadingCloud, setLoadingCloud] = useState(false);

  const isLocalOwnerOnly = Boolean(!user && isAdmin && profile);
  const uid = profile ? profile.uid : null;

  useEffect(() => {
    if (!authReady || !uid) {
      setWatchlist([]);
      setLookups([]);
      setSavedServers([]);
      return;
    }

    if (isLocalOwnerOnly) {
      const local = loadLocalOwnerData();
      setWatchlist(local.watchlist);
      setLookups(local.lookups);
      setSavedServers(local.savedServers);
      setLoadingCloud(false);
      return;
    }

    setLoadingCloud(true);

    const wlPath = `users/${uid}/watchlist`;
    const wlQuery = query(collection(db, wlPath), where('ownerId', '==', uid), limit(50));
    const unsubWl = onSnapshot(
      wlQuery,
      (snap) => {
        const items: CloudWatchItem[] = snap.docs.map((d) => {
          const data = d.data();
          return {
            id: String(data.id ?? d.id),
            ownerId: String(data.ownerId ?? uid),
            query: String(data.query ?? ''),
            nickname: String(data.nickname ?? ''),
            steamId64: String(data.steamId64 ?? ''),
            lastServerName: String(data.lastServerName ?? ''),
            lastOnlineState: String(data.lastOnlineState ?? 'offline'),
            lastSeenAt: String(data.lastSeenAt ?? ''),
            notifyTelegram: Boolean(data.notifyTelegram),
            createdAtMs: toMillis(data.createdAt),
          };
        });
        items.sort((a, b) => b.createdAtMs - a.createdAtMs);
        setWatchlist(items);
        setLoadingCloud(false);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, wlPath);
      }
    );

    const lkPath = `users/${uid}/lookups`;
    const lkQuery = query(collection(db, lkPath), where('ownerId', '==', uid), limit(40));
    const unsubLk = onSnapshot(
      lkQuery,
      (snap) => {
        const items: CloudLookupRecord[] = snap.docs.map((d) => {
          const data = d.data();
          return {
            id: String(data.id ?? d.id),
            ownerId: String(data.ownerId ?? uid),
            query: String(data.query ?? ''),
            resolvedNickname: String(data.resolvedNickname ?? ''),
            steamId64: String(data.steamId64 ?? ''),
            serverName: String(data.serverName ?? ''),
            game: String(data.game ?? ''),
            isOnlineNow: Boolean(data.isOnlineNow),
            createdAtMs: toMillis(data.createdAt),
          };
        });
        items.sort((a, b) => b.createdAtMs - a.createdAtMs);
        setLookups(items);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, lkPath);
      }
    );

    const srvPath = `users/${uid}/savedServers`;
    const srvQuery = query(collection(db, srvPath), where('ownerId', '==', uid), limit(50));
    const unsubSrv = onSnapshot(
      srvQuery,
      (snap) => {
        const items: CloudSavedServer[] = snap.docs.map((d) => {
          const data = d.data();
          return {
            id: String(data.id ?? d.id),
            ownerId: String(data.ownerId ?? uid),
            ip: String(data.ip ?? ''),
            port: Number(data.port ?? 0),
            name: String(data.name ?? ''),
            game: String(data.game ?? ''),
            createdAtMs: toMillis(data.createdAt),
          };
        });
        items.sort((a, b) => b.createdAtMs - a.createdAtMs);
        setSavedServers(items);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, srvPath);
      }
    );

    return () => {
      unsubWl();
      unsubLk();
      unsubSrv();
    };
  }, [authReady, isLocalOwnerOnly, uid]);

  // Always sync user's personal watchlist with Telegram backend (even pre-pairing or across tabs)
  useEffect(() => {
    const syncToken = privateInfo?.telegramLinkToken;
    if (!uid || !syncToken) return;
    let cancelled = false;

    void fetch('/api/account/sync-watchlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ syncToken, items: watchlist }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        async (
          data: {
            linked?: boolean;
            telegramUsername?: string | null;
            botItems?: Array<{
              id: string;
              query: string;
              steamId64: string | null;
              nickname: string;
              lastServerName: string | null;
              lastOnlineState: string | null;
              lastSeenAt: string | null;
            }>;
          } | null
        ) => {
          if (cancelled || !data) return;
          if (data.linked && profile && !profile.telegramLinked) {
            await saveAccountProfile({
              telegramLinked: true,
              telegramUsername: data.telegramUsername ?? '',
            }).catch(() => {});
          }
          if (data.linked && Array.isArray(data.botItems) && data.botItems.length > 0) {
            const existingKeys = new Set(
              watchlist.flatMap((w) => [
                w.query.toLowerCase(),
                w.steamId64 ? w.steamId64.toLowerCase() : '',
              ])
            );
            for (const b of data.botItems.slice(0, 10)) {
              const qKey = b.query.toLowerCase();
              const sKey = b.steamId64 ? b.steamId64.toLowerCase() : '';
              if (existingKeys.has(qKey) || (sKey && existingKeys.has(sKey))) continue;
              const safeId = `tg_${b.id}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
              if (isLocalOwnerOnly) {
                const local = loadLocalOwnerData();
                const nextWl: CloudWatchItem = {
                  id: safeId,
                  ownerId: uid,
                  query: b.query.slice(0, 200),
                  nickname: (b.nickname || b.query).slice(0, 80),
                  steamId64: (b.steamId64 || '').slice(0, 32),
                  lastServerName: (b.lastServerName || '').slice(0, 160),
                  lastOnlineState: (b.lastOnlineState || 'offline').slice(0, 120),
                  lastSeenAt: (b.lastSeenAt || '').slice(0, 64),
                  notifyTelegram: true,
                  createdAtMs: Date.now(),
                };
                local.watchlist = [nextWl, ...local.watchlist.filter((x) => x.id !== safeId)];
                saveLocalOwnerData(local);
                setWatchlist(local.watchlist);
              } else {
                await setDoc(doc(db, 'users', uid, 'watchlist', safeId), {
                  id: safeId,
                  ownerId: uid,
                  query: b.query.slice(0, 200),
                  nickname: (b.nickname || b.query).slice(0, 80),
                  steamId64: (b.steamId64 || '').slice(0, 32),
                  lastServerName: (b.lastServerName || '').slice(0, 160),
                  lastOnlineState: (b.lastOnlineState || 'offline').slice(0, 120),
                  lastSeenAt: (b.lastSeenAt || '').slice(0, 64),
                  notifyTelegram: true,
                  createdAt: serverTimestamp(),
                  updatedAt: serverTimestamp(),
                }).catch(() => {});
              }
            }
          }
        }
      )
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [
    uid,
    isLocalOwnerOnly,
    privateInfo?.telegramLinkToken,
    profile?.telegramLinked,
    saveAccountProfile,
    watchlist,
  ]);

  const addCloudWatchItem = useCallback(
    async (lookup: PlayerLookupResult, notifyTelegram = true) => {
      if (!uid) return;
      const id = makeDocId('w');
      const queryStr = (lookup.steam?.steamId64 ?? lookup.query).slice(0, 200);
      const nickname = (
        lookup.steam?.nickname ??
        lookup.a2sLiveServer?.name ??
        lookup.parsed.nickname ??
        lookup.query
      ).slice(0, 80);

      if (isLocalOwnerOnly) {
        const local = loadLocalOwnerData();
        const item: CloudWatchItem = {
          id,
          ownerId: uid,
          query: queryStr || 'player',
          nickname: nickname || 'Игрок',
          steamId64: (lookup.steam?.steamId64 ?? lookup.parsed.steamId64 ?? '').slice(0, 32),
          lastServerName: (lookup.currentServer?.serverName ?? '').slice(0, 160),
          lastOnlineState: (lookup.currentServer
            ? `online:${lookup.currentServer.serverName}`
            : 'offline'
          ).slice(0, 120),
          lastSeenAt: (
            lookup.currentServer?.lastSeen ??
            lookup.steam?.lastLogoff ??
            ''
          ).slice(0, 64),
          notifyTelegram,
          createdAtMs: Date.now(),
        };
        local.watchlist = [item, ...local.watchlist].slice(0, 50);
        saveLocalOwnerData(local);
        setWatchlist(local.watchlist);
        return;
      }

      const path = `users/${uid}/watchlist/${id}`;
      try {
        await setDoc(doc(db, 'users', uid, 'watchlist', id), {
          id,
          ownerId: uid,
          query: queryStr || 'player',
          nickname: nickname || 'Игрок',
          steamId64: (lookup.steam?.steamId64 ?? lookup.parsed.steamId64 ?? '').slice(0, 32),
          lastServerName: (lookup.currentServer?.serverName ?? '').slice(0, 160),
          lastOnlineState: (lookup.currentServer
            ? `online:${lookup.currentServer.serverName}`
            : 'offline'
          ).slice(0, 120),
          lastSeenAt: (
            lookup.currentServer?.lastSeen ??
            lookup.steam?.lastLogoff ??
            ''
          ).slice(0, 64),
          notifyTelegram,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, path);
      }
    },
    [isLocalOwnerOnly, uid]
  );

  const toggleWatchTelegram = useCallback(
    async (item: CloudWatchItem) => {
      if (!uid) return;
      if (isLocalOwnerOnly) {
        const local = loadLocalOwnerData();
        local.watchlist = local.watchlist.map((w) =>
          w.id === item.id ? { ...w, notifyTelegram: !w.notifyTelegram } : w
        );
        saveLocalOwnerData(local);
        setWatchlist(local.watchlist);
        return;
      }
      const path = `users/${uid}/watchlist/${item.id}`;
      try {
        await updateDoc(doc(db, 'users', uid, 'watchlist', item.id), {
          nickname: item.nickname.slice(0, 80),
          steamId64: item.steamId64.slice(0, 32),
          lastServerName: item.lastServerName.slice(0, 160),
          lastOnlineState: item.lastOnlineState.slice(0, 120),
          lastSeenAt: item.lastSeenAt.slice(0, 64),
          notifyTelegram: !item.notifyTelegram,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    },
    [isLocalOwnerOnly, uid]
  );

  const removeCloudWatchItem = useCallback(
    async (id: string) => {
      if (!uid) return;
      if (isLocalOwnerOnly) {
        const local = loadLocalOwnerData();
        local.watchlist = local.watchlist.filter((w) => w.id !== id);
        saveLocalOwnerData(local);
        setWatchlist(local.watchlist);
        return;
      }
      const path = `users/${uid}/watchlist/${id}`;
      try {
        await deleteDoc(doc(db, 'users', uid, 'watchlist', id));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, path);
      }
    },
    [isLocalOwnerOnly, uid]
  );

  const recordCloudLookup = useCallback(
    async (lookup: PlayerLookupResult) => {
      if (!uid) return;
      const id = makeDocId('l');
      if (isLocalOwnerOnly) {
        const local = loadLocalOwnerData();
        const item: CloudLookupRecord = {
          id,
          ownerId: uid,
          query: lookup.query.trim().slice(0, 200) || 'lookup',
          resolvedNickname: (
            lookup.steam?.nickname ??
            lookup.a2sLiveServer?.name ??
            lookup.parsed.nickname ??
            ''
          ).slice(0, 80),
          steamId64: (lookup.steam?.steamId64 ?? lookup.parsed.steamId64 ?? '').slice(0, 32),
          serverName: (
            lookup.currentServer?.serverName ??
            lookup.a2sLiveServer?.name ??
            lookup.sessions[0]?.serverName ??
            ''
          ).slice(0, 160),
          game: (
            lookup.currentServer?.game ??
            lookup.a2sLiveServer?.game ??
            lookup.sessions[0]?.game ??
            ''
          ).slice(0, 64),
          isOnlineNow: Boolean(lookup.currentServer),
          createdAtMs: Date.now(),
        };
        local.lookups = [item, ...local.lookups].slice(0, 40);
        saveLocalOwnerData(local);
        setLookups(local.lookups);
        return;
      }
      const path = `users/${uid}/lookups/${id}`;
      try {
        await setDoc(doc(db, 'users', uid, 'lookups', id), {
          id,
          ownerId: uid,
          query: lookup.query.trim().slice(0, 200) || 'lookup',
          resolvedNickname: (
            lookup.steam?.nickname ??
            lookup.a2sLiveServer?.name ??
            lookup.parsed.nickname ??
            ''
          ).slice(0, 80),
          steamId64: (lookup.steam?.steamId64 ?? lookup.parsed.steamId64 ?? '').slice(0, 32),
          serverName: (
            lookup.currentServer?.serverName ??
            lookup.a2sLiveServer?.name ??
            lookup.sessions[0]?.serverName ??
            ''
          ).slice(0, 160),
          game: (
            lookup.currentServer?.game ??
            lookup.a2sLiveServer?.game ??
            lookup.sessions[0]?.game ??
            ''
          ).slice(0, 64),
          isOnlineNow: Boolean(lookup.currentServer),
          createdAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, path);
      }
    },
    [isLocalOwnerOnly, uid]
  );

  const deleteCloudLookup = useCallback(
    async (id: string) => {
      if (!uid) return;
      if (isLocalOwnerOnly) {
        const local = loadLocalOwnerData();
        local.lookups = local.lookups.filter((l) => l.id !== id);
        saveLocalOwnerData(local);
        setLookups(local.lookups);
        return;
      }
      const path = `users/${uid}/lookups/${id}`;
      try {
        await deleteDoc(doc(db, 'users', uid, 'lookups', id));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, path);
      }
    },
    [isLocalOwnerOnly, uid]
  );

  const saveCloudServer = useCallback(
    async (server: { ip: string; port: number; name: string; game: string }) => {
      if (!uid) return;
      const cleanIp = server.ip.trim().slice(0, 64);
      const cleanPort = Math.min(65535, Math.max(1, Math.round(server.port)));
      if (cleanIp.length < 3) return;
      const safeId = `srv_${cleanIp}_${cleanPort}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);

      if (isLocalOwnerOnly) {
        const local = loadLocalOwnerData();
        const item: CloudSavedServer = {
          id: safeId,
          ownerId: uid,
          ip: cleanIp,
          port: cleanPort,
          name: (server.name.trim() || `${cleanIp}:${cleanPort}`).slice(0, 160),
          game: server.game.trim().slice(0, 64),
          createdAtMs: Date.now(),
        };
        local.savedServers = [
          item,
          ...local.savedServers.filter((s) => s.id !== safeId),
        ].slice(0, 50);
        saveLocalOwnerData(local);
        setSavedServers(local.savedServers);
        return;
      }

      const path = `users/${uid}/savedServers/${safeId}`;
      try {
        await setDoc(doc(db, 'users', uid, 'savedServers', safeId), {
          id: safeId,
          ownerId: uid,
          ip: cleanIp,
          port: cleanPort,
          name: (server.name.trim() || `${cleanIp}:${cleanPort}`).slice(0, 160),
          game: server.game.trim().slice(0, 64),
          createdAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, path);
      }
    },
    [isLocalOwnerOnly, uid]
  );

  const deleteCloudServer = useCallback(
    async (id: string) => {
      if (!uid) return;
      if (isLocalOwnerOnly) {
        const local = loadLocalOwnerData();
        local.savedServers = local.savedServers.filter((s) => s.id !== id);
        saveLocalOwnerData(local);
        setSavedServers(local.savedServers);
        return;
      }
      const path = `users/${uid}/savedServers/${id}`;
      try {
        await deleteDoc(doc(db, 'users', uid, 'savedServers', id));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, path);
      }
    },
    [isLocalOwnerOnly, uid]
  );

  return {
    isAuthenticated: Boolean(uid),
    loadingCloud,
    watchlist,
    lookups,
    savedServers,
    addCloudWatchItem,
    toggleWatchTelegram,
    removeCloudWatchItem,
    recordCloudLookup,
    deleteCloudLookup,
    saveCloudServer,
    deleteCloudServer,
  };
}

