import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { auth, db, googleProvider, handleFirestoreError, OperationType } from '../firebase.ts';

export interface UserPublicProfile {
  uid: string;
  displayName: string;
  steamId64: string;
  telegramLinked: boolean;
  telegramUsername: string;
}

export interface UserPrivateInfo {
  uid: string;
  email: string;
  telegramLinkToken: string;
}

interface AuthContextValue {
  user: User | null;
  authReady: boolean;
  signingIn: boolean;
  authError: string | null;
  profile: UserPublicProfile | null;
  privateInfo: UserPrivateInfo | null;
  isAdmin: boolean;
  adminToken: string | null;
  signInWithGoogle: () => Promise<void>;
  loginAsOwner: (login: string, password: string) => Promise<boolean>;
  logout: () => Promise<void>;
  saveAccountProfile: (patch: {
    displayName?: string;
    steamId64?: string;
    telegramLinked?: boolean;
    telegramUsername?: string;
  }) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);
const OWNER_STORAGE_KEY = 'serverpulsee_owner_session_v1';

interface StoredOwnerSession {
  adminToken: string;
  displayName: string;
  steamId64: string;
  email: string;
  syncToken: string;
  telegramLinked: boolean;
  telegramUsername: string;
}

function generateSyncToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [profile, setProfile] = useState<UserPublicProfile | null>(null);
  const [privateInfo, setPrivateInfo] = useState<UserPrivateInfo | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [adminToken, setAdminToken] = useState<string | null>(null);

  const loadStoredOwnerSession = useCallback((): StoredOwnerSession | null => {
    try {
      const raw = localStorage.getItem(OWNER_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<StoredOwnerSession>;
      if (!parsed.adminToken) return null;
      return {
        adminToken: String(parsed.adminToken),
        displayName: String(parsed.displayName || 'Flade2 (Владелец)'),
        steamId64: String(parsed.steamId64 || ''),
        email: String(parsed.email || 'owner@serverpulsee'),
        syncToken: String(parsed.syncToken || 'owner_flade2_master_sync_token'),
        telegramLinked: Boolean(parsed.telegramLinked),
        telegramUsername: String(parsed.telegramUsername || ''),
      };
    } catch {
      return null;
    }
  }, []);

  const ensureUserAccountDocs = useCallback(async (firebaseUser: User) => {
    const uid = sanitizeId(firebaseUser.uid);
    if (!firebaseUser.emailVerified) {
      setAuthError('Для работы аккаунта требуется подтверждённый email (Google-аккаунт).');
      return;
    }

    // Check if this Google user is an authorized admin (undone655@gmail.com / migosasha97@gmail.com)
    try {
      const idToken = await firebaseUser.getIdToken();
      const adminRes = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      });
      if (adminRes.ok) {
        const adminData = (await adminRes.json()) as { adminToken?: string };
        if (adminData.adminToken) {
          setIsAdmin(true);
          setAdminToken(adminData.adminToken);
        } else {
          setIsAdmin(false);
          setAdminToken(null);
        }
      } else {
        setIsAdmin(false);
        setAdminToken(null);
      }
    } catch {
      setIsAdmin(false);
      setAdminToken(null);
    }

    const profilePath = `users/${uid}`;
    const privatePath = `users/${uid}/private/info`;
    const profileRef = doc(db, 'users', uid);
    const privateRef = doc(db, 'users', uid, 'private', 'info');

    let loadedProfile: UserPublicProfile;
    try {
      const snap = await getDoc(profileRef);
      if (snap.exists()) {
        const data = snap.data();
        loadedProfile = {
          uid,
          displayName: String(data.displayName ?? firebaseUser.displayName ?? 'Игрок').slice(0, 60),
          steamId64: String(data.steamId64 ?? '').slice(0, 32),
          telegramLinked: Boolean(data.telegramLinked),
          telegramUsername: String(data.telegramUsername ?? '').slice(0, 64),
        };
      } else {
        const safeName = (
          firebaseUser.displayName?.trim() ||
          firebaseUser.email?.split('@')[0] ||
          'Игрок'
        ).slice(0, 60);
        const initialProfile = {
          uid,
          displayName: safeName,
          steamId64: '',
          telegramLinked: false,
          telegramUsername: '',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        await setDoc(profileRef, initialProfile);
        loadedProfile = {
          uid,
          displayName: safeName,
          steamId64: '',
          telegramLinked: false,
          telegramUsername: '',
        };
      }
      setProfile(loadedProfile);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, profilePath);
    }

    try {
      const privSnap = await getDoc(privateRef);
      if (privSnap.exists()) {
        const pData = privSnap.data();
        setPrivateInfo({
          uid,
          email: String(pData.email ?? firebaseUser.email ?? '').slice(0, 120),
          telegramLinkToken: String(pData.telegramLinkToken ?? '').slice(0, 64),
        });
      } else {
        const token = generateSyncToken();
        const safeEmail = (firebaseUser.email ?? '').slice(0, 120);
        await setDoc(privateRef, {
          uid,
          email: safeEmail,
          telegramLinkToken: token,
          updatedAt: serverTimestamp(),
        });
        setPrivateInfo({
          uid,
          email: safeEmail,
          telegramLinkToken: token,
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, privatePath);
    }
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthError(null);
      if (nextUser) {
        try {
          await ensureUserAccountDocs(nextUser);
        } catch (err) {
          setAuthError(
            err instanceof Error ? err.message : 'Не удалось загрузить профиль аккаунта'
          );
        }
      } else {
        const storedOwner = loadStoredOwnerSession();
        if (storedOwner) {
          setIsAdmin(true);
          setAdminToken(storedOwner.adminToken);
          setProfile({
            uid: 'owner_flade2',
            displayName: storedOwner.displayName,
            steamId64: storedOwner.steamId64,
            telegramLinked: storedOwner.telegramLinked,
            telegramUsername: storedOwner.telegramUsername,
          });
          setPrivateInfo({
            uid: 'owner_flade2',
            email: storedOwner.email,
            telegramLinkToken: storedOwner.syncToken,
          });
        } else {
          setIsAdmin(false);
          setAdminToken(null);
          setProfile(null);
          setPrivateInfo(null);
        }
      }
      setAuthReady(true);
    });
    return unsubscribe;
  }, [ensureUserAccountDocs, loadStoredOwnerSession]);

  const signInWithGoogle = useCallback(async () => {
    setSigningIn(true);
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Ошибка входа через Google';
      if (msg.includes('unauthorized-domain')) {
        const host = typeof window !== 'undefined' ? window.location.hostname : '';
        setAuthError(
          `Домен "${host}" ещё не разрешён в Firebase Auth. Добавьте его в Firebase Console → Authentication → Settings → Authorized domains.`
        );
      } else if (!msg.includes('popup-closed-by-user')) {
        setAuthError(msg);
      }
    } finally {
      setSigningIn(false);
    }
  }, []);

  const loginAsOwner = useCallback(async (login: string, password: string): Promise<boolean> => {
    setSigningIn(true);
    setAuthError(null);
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ login, password }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        adminToken?: string;
        ownerProfile?: {
          uid: string;
          displayName: string;
          email: string;
          syncToken: string;
        };
        error?: string;
      };
      if (!res.ok || !data.adminToken || !data.ownerProfile) {
        setAuthError(data.error ?? 'Неверный логин или ключ владельца.');
        return false;
      }
      const session: StoredOwnerSession = {
        adminToken: data.adminToken,
        displayName: data.ownerProfile.displayName,
        steamId64: '',
        email: data.ownerProfile.email,
        syncToken: data.ownerProfile.syncToken,
        telegramLinked: false,
        telegramUsername: '',
      };
      localStorage.setItem(OWNER_STORAGE_KEY, JSON.stringify(session));
      setIsAdmin(true);
      setAdminToken(session.adminToken);
      setProfile({
        uid: data.ownerProfile.uid,
        displayName: session.displayName,
        steamId64: session.steamId64,
        telegramLinked: false,
        telegramUsername: '',
      });
      setPrivateInfo({
        uid: data.ownerProfile.uid,
        email: session.email,
        telegramLinkToken: session.syncToken,
      });
      return true;
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Ошибка входа администратора');
      return false;
    } finally {
      setSigningIn(false);
    }
  }, []);

  const logout = useCallback(async () => {
    setAuthError(null);
    localStorage.removeItem(OWNER_STORAGE_KEY);
    setIsAdmin(false);
    setAdminToken(null);
    setProfile(null);
    setPrivateInfo(null);
    if (user) {
      await signOut(auth);
    }
  }, [user]);

  const saveAccountProfile = useCallback(
    async (patch: {
      displayName?: string;
      steamId64?: string;
      telegramLinked?: boolean;
      telegramUsername?: string;
    }) => {
      if (!profile) return;
      const nextDisplayName = (patch.displayName ?? profile.displayName).trim().slice(0, 60) || 'Игрок';
      const nextSteamId64 = (patch.steamId64 ?? profile.steamId64).trim().slice(0, 32);
      const nextTgLinked = patch.telegramLinked ?? profile.telegramLinked;
      const nextTgUsername = (patch.telegramUsername ?? profile.telegramUsername).trim().slice(0, 64);

      if (!user && isAdmin) {
        const stored = loadStoredOwnerSession();
        if (stored) {
          const updated: StoredOwnerSession = {
            ...stored,
            displayName: nextDisplayName,
            steamId64: nextSteamId64,
            telegramLinked: nextTgLinked,
            telegramUsername: nextTgUsername,
          };
          localStorage.setItem(OWNER_STORAGE_KEY, JSON.stringify(updated));
        }
        setProfile({
          uid: profile.uid,
          displayName: nextDisplayName,
          steamId64: nextSteamId64,
          telegramLinked: nextTgLinked,
          telegramUsername: nextTgUsername,
        });
        return;
      }

      if (!user) return;
      const uid = sanitizeId(user.uid);
      const profileRef = doc(db, 'users', uid);

      try {
        await updateDoc(profileRef, {
          displayName: nextDisplayName,
          steamId64: nextSteamId64,
          telegramLinked: nextTgLinked,
          telegramUsername: nextTgUsername,
          updatedAt: serverTimestamp(),
        });
        setProfile({
          uid,
          displayName: nextDisplayName,
          steamId64: nextSteamId64,
          telegramLinked: nextTgLinked,
          telegramUsername: nextTgUsername,
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
      }
    },
    [isAdmin, loadStoredOwnerSession, profile, user]
  );

  return (
    <AuthContext.Provider
      value={{
        user,
        authReady,
        signingIn,
        authError,
        profile,
        privateInfo,
        isAdmin,
        adminToken,
        signInWithGoogle,
        loginAsOwner,
        logout,
        saveAccountProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}

