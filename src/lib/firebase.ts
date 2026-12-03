import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  setPersistence,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

let latestRedirectError = '';
const redirectErrorListeners = new Set<(err: string) => void>();

function notifyRedirectError(msg: string) {
  latestRedirectError = msg;
  for (const cb of redirectErrorListeners) {
    cb(msg);
  }
}

export function subscribeCloudAuthError(cb: (err: string) => void): () => void {
  redirectErrorListeners.add(cb);
  if (latestRedirectError) cb(latestRedirectError);
  return () => {
    redirectErrorListeners.delete(cb);
  };
}

function mapFirebaseAuthError(err: unknown): Error {
  const code = (err as { code?: string })?.code || '';
  const host = typeof window !== 'undefined' ? window.location.hostname : '';
  if (code === 'auth/unauthorized-domain') {
    return new Error(
      `Domain "${host}" is not authorized in Firebase Authentication yet. Add "${host}" in Firebase Console → Authentication → Settings → Authorized domains, then click Connect Google again.`
    );
  }
  if (code === 'auth/popup-blocked') {
    return new Error(
      'Google Sign-In pop-up was blocked by your browser. Click the blocked pop-up icon on the right side of your address bar, select "Always allow pop-ups and redirects", click Done, and try again (or open the app in a full Chrome/Edge tab).'
    );
  }
  if (code === 'auth/popup-closed-by-user') {
    return new Error('Google Sign-In pop-up was closed before finishing. Please try again and select your Google account.');
  }
  if (code === 'auth/cancelled-popup-request') {
    return new Error('Another Google Sign-In window is already open. Complete or close it and click Connect Google again.');
  }
  if (code === 'auth/network-request-failed') {
    return new Error('Network error contacting Google Sign-In. Check your internet connection and try again.');
  }
  if (code === 'auth/operation-not-supported-in-this-environment') {
    return new Error(
      'This browser context blocks storage required for Google Sign-In. Open the app in a full Chrome or Edge browser window.'
    );
  }
  if (code) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    return new Error(`Google Sign-In failed (${code}): ${rawMsg}`);
  }
  return err instanceof Error ? err : new Error(String(err));
}

if (typeof window !== 'undefined') {
  void setPersistence(auth, browserLocalPersistence).catch(() => null);
  void testConnection();
  void getRedirectResult(auth).catch((err) => {
    const mapped = mapFirebaseAuthError(err);
    notifyRedirectError(mapped.message);
  });
}

export function isEmbeddedIframe(): boolean {
  try {
    return typeof window !== 'undefined' && window.self !== window.top;
  } catch {
    return true;
  }
}

export function getGoogleAuthFallbackUrl(isTauri: boolean, backendPort: number): string | null {
  if (typeof window === 'undefined') return null;
  if (isTauri) {
    return `http://localhost:${backendPort || 3000}`;
  }
  if (isEmbeddedIframe()) {
    return window.location.href;
  }
  return null;
}

export async function signInWithGoogleCloud(): Promise<User> {
  notifyRedirectError('');
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    // Call signInWithPopup synchronously with zero preceding await so browser user-gesture is preserved
    const result = await signInWithPopup(auth, provider);
    if (!result.user.emailVerified) {
      throw new Error(
        `Signed in as ${result.user.email || 'Google user'}, but this account email is not verified. Verify your Google email first.`
      );
    }
    return result.user;
  } catch (err) {
    throw mapFirebaseAuthError(err);
  }
}

export async function signOutGoogleCloud(): Promise<void> {
  notifyRedirectError('');
  await signOut(auth);
}

export function subscribeCloudAuth(cb: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, cb);
}

export function formatCloudError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || 'Cloud sync failed');
  try {
    const parsed = JSON.parse(raw) as { error?: string; operationType?: string; path?: string };
    if (parsed && parsed.error) {
      if (parsed.error.toLowerCase().includes('missing or insufficient permissions')) {
        return 'Cloud access denied. Ensure the primary PC has synced to Cloud Sync at least once and your Organisation Licence Key matches.';
      }
      return parsed.error;
    }
  } catch {
    // Plain message
  }
  return raw;
}
