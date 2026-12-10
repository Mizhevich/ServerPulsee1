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
  signInWithGoogle: () => Promise<void>;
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

  const ensureUserAccountDocs = useCallback(async (firebaseUser: User) => {
    const uid = sanitizeId(firebaseUser.uid);
    if (!firebaseUser.emailVerified) {
      setAuthError('Для работы аккаунта требуется подтверждённый email (Google-аккаунт).');
      return;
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
        setProfile(null);
        setPrivateInfo(null);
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
      if (!msg.includes('popup-closed-by-user')) {
        setAuthError(msg);
      }
    } finally {
      setSigningIn(false);
    }
  }, []);

  const logout = useCallback(async () => {
    setAuthError(null);
    await signOut(auth);
  }, []);

  const saveAccountProfile = useCallback(
    async (patch: {
      displayName?: string;
      steamId64?: string;
      telegramLinked?: boolean;
      telegramUsername?: string;
    }) => {
      if (!user || !profile) return;
      const uid = sanitizeId(user.uid);
      const profileRef = doc(db, 'users', uid);

      const nextDisplayName = (patch.displayName ?? profile.displayName).trim().slice(0, 60) || 'Игрок';
      const nextSteamId64 = (patch.steamId64 ?? profile.steamId64).trim().slice(0, 32);
      const nextTgLinked = patch.telegramLinked ?? profile.telegramLinked;
      const nextTgUsername = (patch.telegramUsername ?? profile.telegramUsername).trim().slice(0, 64);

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
    [profile, user]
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
        signInWithGoogle,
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
