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

interface AuthStatusResponse {
  envAdminConfigured: boolean;
  adminClaimed: boolean;
  adminBootstrapAvailable: boolean;
}

interface ServerAccountPayload {
  uid: string;
  username: string;
  displayName: string;
  email: string;
  role: 'user' | 'admin';
  steamId64: string;
  telegramLinked: boolean;
  telegramUsername: string;
  syncToken: string;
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
  sessionToken: string | null;
  adminBootstrapAvailable: boolean;
  signInWithGoogle: () => Promise<void>;
  registerWithPassword: (
    username: string,
    password: string,
    displayName?: string,
    email?: string
  ) => Promise<boolean>;
  loginWithPassword: (login: string, password: string) => Promise<boolean>;
  bootstrapAdminAccount: (username: string, password: string, email?: string) => Promise<boolean>;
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
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [adminBootstrapAvailable, setAdminBootstrapAvailable] = useState(false);

  const refreshAuthStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/status');
      if (res.ok) {
        const data = (await res.json()) as Partial<AuthStatusResponse>;
        setAdminBootstrapAvailable(Boolean(data.adminBootstrapAvailable));
      }
    } catch {
      // Ignore transient fetch errors
    }
  }, []);

  useEffect(() => {
    void refreshAuthStatus();
  }, [refreshAuthStatus]);

  const applyServerAccountSession = useCallback(
    (token: string, account: ServerAccountPayload, isAdminRole: boolean) => {
      setSessionToken(token);
      setIsAdmin(isAdminRole);
      setAdminToken(isAdminRole ? token : null);
      setProfile({
        uid: account.uid,
        displayName: account.displayName,
        steamId64: account.steamId64 || '',
        telegramLinked: Boolean(account.telegramLinked),
        telegramUsername: account.telegramUsername || '',
      });
      setPrivateInfo({
        uid: account.uid,
        email: account.email || account.username,
        telegramLinkToken: account.syncToken || generateSyncToken(),
      });
    },
    []
  );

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
          setSessionToken(adminData.adminToken);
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
      }
      setAuthReady(true);
    });
    return unsubscribe;
  }, [ensureUserAccountDocs]);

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
          `Домен "${host}" ещё не разрешён в Firebase Auth. Добавьте его в Firebase Console → Authentication → Settings → Authorized domains, либо войдите по логину и паролю.`
        );
      } else if (!msg.includes('popup-closed-by-user')) {
        setAuthError(msg);
      }
    } finally {
      setSigningIn(false);
    }
  }, []);

  const registerWithPassword = useCallback(
    async (
      username: string,
      password: string,
      displayName?: string,
      email?: string
    ): Promise<boolean> => {
      setSigningIn(true);
      setAuthError(null);
      try {
        const res = await fetch('/api/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password, displayName, email }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          token?: string;
          isAdmin?: boolean;
          account?: ServerAccountPayload;
          error?: string;
        };
        if (!res.ok || !data.token || !data.account) {
          setAuthError(data.error ?? 'Не удалось создать аккаунт.');
          return false;
        }
        applyServerAccountSession(data.token, data.account, Boolean(data.isAdmin));
        return true;
      } catch (err) {
        setAuthError(err instanceof Error ? err.message : 'Ошибка регистрации');
        return false;
      } finally {
        setSigningIn(false);
      }
    },
    [applyServerAccountSession]
  );

  const loginWithPassword = useCallback(
    async (login: string, password: string): Promise<boolean> => {
      setSigningIn(true);
      setAuthError(null);
      try {
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ login, password }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          token?: string;
          isAdmin?: boolean;
          account?: ServerAccountPayload;
          error?: string;
        };
        if (!res.ok || !data.token || !data.account) {
          setAuthError(data.error ?? 'Неверный логин или пароль.');
          return false;
        }
        applyServerAccountSession(data.token, data.account, Boolean(data.isAdmin));
        return true;
      } catch (err) {
        setAuthError(err instanceof Error ? err.message : 'Ошибка входа');
        return false;
      } finally {
        setSigningIn(false);
      }
    },
    [applyServerAccountSession]
  );

  const bootstrapAdminAccount = useCallback(
    async (username: string, password: string, email?: string): Promise<boolean> => {
      setSigningIn(true);
      setAuthError(null);
      try {
        const res = await fetch('/api/auth/admin-bootstrap', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password, email }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          token?: string;
          isAdmin?: boolean;
          account?: ServerAccountPayload;
          error?: string;
        };
        if (!res.ok || !data.token || !data.account) {
          setAuthError(data.error ?? 'Не удалось создать учётку администратора.');
          await refreshAuthStatus();
          return false;
        }
        applyServerAccountSession(data.token, data.account, true);
        setAdminBootstrapAvailable(false);
        return true;
      } catch (err) {
        setAuthError(err instanceof Error ? err.message : 'Ошибка создания администратора');
        return false;
      } finally {
        setSigningIn(false);
      }
    },
    [applyServerAccountSession, refreshAuthStatus]
  );

  const loginAsOwner = useCallback(
    async (login: string, password: string): Promise<boolean> => {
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
          setAuthError(data.error ?? 'Неверный логин или пароль администратора.');
          return false;
        }
        setSessionToken(data.adminToken);
        setIsAdmin(true);
        setAdminToken(data.adminToken);
        setProfile({
          uid: data.ownerProfile.uid,
          displayName: data.ownerProfile.displayName,
          steamId64: '',
          telegramLinked: false,
          telegramUsername: '',
        });
        setPrivateInfo({
          uid: data.ownerProfile.uid,
          email: data.ownerProfile.email,
          telegramLinkToken: data.ownerProfile.syncToken,
        });
        return true;
      } catch (err) {
        setAuthError(err instanceof Error ? err.message : 'Ошибка входа администратора');
        return false;
      } finally {
        setSigningIn(false);
      }
    },
    []
  );

  const logout = useCallback(async () => {
    setAuthError(null);
    setSessionToken(null);
    setIsAdmin(false);
    setAdminToken(null);
    setProfile(null);
    setPrivateInfo(null);
    if (user) {
      await signOut(auth);
    }
    void refreshAuthStatus();
  }, [refreshAuthStatus, user]);

  const saveAccountProfile = useCallback(
    async (patch: {
      displayName?: string;
      steamId64?: string;
      telegramLinked?: boolean;
      telegramUsername?: string;
    }) => {
      if (!profile) return;
      const nextDisplayName =
        (patch.displayName ?? profile.displayName).trim().slice(0, 60) || 'Игрок';
      const nextSteamId64 = (patch.steamId64 ?? profile.steamId64).trim().slice(0, 32);
      const nextTgLinked = patch.telegramLinked ?? profile.telegramLinked;
      const nextTgUsername = (patch.telegramUsername ?? profile.telegramUsername).trim().slice(0, 64);

      if (!user) {
        if (sessionToken) {
          try {
            await fetch('/api/auth/profile', {
              method: 'PATCH',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${sessionToken}`,
              },
              body: JSON.stringify({
                displayName: nextDisplayName,
                steamId64: nextSteamId64,
                telegramLinked: nextTgLinked,
                telegramUsername: nextTgUsername,
              }),
            });
          } catch {
            // Keep local state updated
          }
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
    [profile, sessionToken, user]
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
        sessionToken,
        adminBootstrapAvailable,
        signInWithGoogle,
        registerWithPassword,
        loginWithPassword,
        bootstrapAdminAccount,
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
