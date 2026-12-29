import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  signOut as fbSignOut,
  onAuthStateChanged,
  User,
} from 'firebase/auth';
import config from '../../firebase-applet-config.json';

const firebaseConfig = {
  apiKey: config.apiKey,
  authDomain: config.authDomain,
  projectId: config.projectId,
  storageBucket: config.storageBucket,
  messagingSenderId: config.messagingSenderId,
  appId: config.appId,
};

const app = !getApps().length ? initializeApp(firebaseConfig) : getApps()[0];
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();

export { signInWithPopup, signInWithRedirect, fbSignOut, onAuthStateChanged };
export type { User };

// In-memory server session token ONLY (never stored in localStorage/sessionStorage and never hardcoded)
let activeServerSessionToken: string | null = null;

export function setActiveSessionToken(token: string | null): void {
  activeServerSessionToken = token && token.trim().length > 0 ? token.trim() : null;
}

export function getActiveSessionToken(): string | null {
  return activeServerSessionToken;
}

export async function getAuthToken(): Promise<string | null> {
  if (activeServerSessionToken) {
    return activeServerSessionToken;
  }
  const user = auth.currentUser;
  if (!user) return null;
  try {
    return await user.getIdToken();
  } catch {
    return null;
  }
}

/**
 * Exchanges a verified Firebase ID token for a revocable server-issued session token.
 * Fails closed and clears in-memory session on error.
 */
export async function exchangeFirebaseTokenForSession(idToken: string): Promise<{
  ok: boolean;
  token?: string;
  sessionId?: string;
  expiresAt?: number;
  email?: string;
  error?: string;
  liveGate?: Record<string, any>;
}> {
  if (!idToken || typeof idToken !== 'string') {
    return { ok: false, error: 'Missing Firebase ID token' };
  }
  try {
    const res = await fetch('/api/auth/exchange', {
      method: 'POST',
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.token) {
      setActiveSessionToken(null);
      return { ok: false, error: data?.error || `Authentication failed (HTTP ${res.status})` };
    }
    setActiveSessionToken(String(data.token));
    return {
      ok: true,
      token: String(data.token),
      sessionId: data.sessionId,
      expiresAt: data.expiresAt,
      email: data.email,
      liveGate: data,
    };
  } catch (err: any) {
    setActiveSessionToken(null);
    return { ok: false, error: err?.message || 'Unable to contact authentication server' };
  }
}

export async function revokeServerSession(): Promise<void> {
  const tok = activeServerSessionToken;
  setActiveSessionToken(null);
  if (!tok) return;
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${tok}`,
      },
    });
  } catch {
    // Best-effort server revocation
  }
}

/**
 * Authenticated fetch wrapper that attaches a verified Firebase ID token or
 * server-issued in-memory session token to protected API requests.
 * Never injects hardcoded fallback tokens, admin email headers, or Live unlock headers.
 */
export async function authFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const headers = new Headers(init.headers || {});

  const isApiRequest =
    url.startsWith('/api/') ||
    url.includes('/api/') ||
    url.startsWith('/v2/') ||
    url.includes('/v2/');

  if (isApiRequest) {
    // Strip any accidental caller-supplied spoofed identity/unlock headers
    headers.delete('x-admin-email');
    headers.delete('x-delta-live-unlocked');

    if (!headers.has('Authorization')) {
      const token = await getAuthToken();
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
    }
    headers.set('Cache-Control', 'no-cache, no-store, must-revalidate, proxy-revalidate');
    headers.set('Pragma', 'no-cache');
    headers.set('Expires', '0');
  }

  const response = await fetch(input, {
    cache: 'no-store',
    ...init,
    headers,
  });

  if (response.status === 401 && isApiRequest && typeof window !== 'undefined') {
    setActiveSessionToken(null);
    window.dispatchEvent(new CustomEvent('deltaai:auth-expired', { detail: { url, status: 401 } }));
  }

  return response;
}

export interface AuthEventStreamOptions {
  onEvent: (eventName: string, data: string) => void;
  onError?: (err: unknown) => void;
  onOpen?: () => void;
}

/**
 * Opens an authenticated Server-Sent Events stream using authFetch + ReadableStream
 * so Bearer tokens travel strictly in headers (never in URL query parameters).
 * Returns a cleanup function that aborts the underlying connection.
 */
export function openAuthEventStream(url: string, options: AuthEventStreamOptions): () => void {
  const controller = new AbortController();
  let closed = false;

  const run = async () => {
    try {
      const token = await getAuthToken();
      if (!token || closed) {
        return;
      }

      const res = await authFetch(url, {
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
        },
        signal: controller.signal,
      });

      if (!res.ok || !res.body) {
        options.onError?.(new Error(`SSE stream failed (HTTP ${res.status})`));
        return;
      }

      options.onOpen?.();

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (!closed) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const normalized = buffer.replace(/\r\n/g, '\n');
        const chunks = normalized.split('\n\n');
        buffer = chunks.pop() || '';

        for (const chunk of chunks) {
          if (!chunk || chunk.startsWith(':')) continue;
          let eventName = 'message';
          const dataLines: string[] = [];
          for (const line of chunk.split('\n')) {
            if (line.startsWith('event:')) {
              eventName = line.slice(6).trim() || 'message';
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trimStart());
            }
          }
          if (dataLines.length > 0) {
            options.onEvent(eventName, dataLines.join('\n'));
          }
        }
      }
    } catch (err: any) {
      if (!closed && err?.name !== 'AbortError') {
        options.onError?.(err);
      }
    }
  };

  void run();

  return () => {
    closed = true;
    controller.abort();
  };
}

