import { requestStoreApi, setBearerToken, setCookieMode } from './api';
import { calcRemainingDays, normalizeQuotaState } from './format';
import type { StoreMembershipInfo, StoreSessionState } from './types';

let cachedSession: StoreSessionState | null = null;
let inflightSession: Promise<StoreSessionState> | null = null;

const listeners = new Set<(state: StoreSessionState) => void>();

function notify(state: StoreSessionState): void {
  listeners.forEach((fn) => {
    try {
      fn(state);
    } catch {
      /* ignore */
    }
  });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('store:session-changed', { detail: state }));
  }
}

export function subscribeSession(fn: (state: StoreSessionState) => void): () => void {
  listeners.add(fn);
  if (cachedSession) fn(cachedSession);
  return () => listeners.delete(fn);
}

function normalizeMembership(raw: unknown): StoreMembershipInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const expiresAt = typeof r.expiresAt === 'string' && r.expiresAt ? r.expiresAt : null;
  const active = r.active === true;
  return {
    active,
    expiresAt,
    orderId: typeof r.orderId === 'string' ? r.orderId : null,
    skuId: typeof r.skuId === 'string' ? r.skuId : 'store-pro',
    remainingDays: active ? calcRemainingDays(expiresAt) : 0,
  };
}

export async function getSession(forceRefresh = false): Promise<StoreSessionState> {
  if (cachedSession && !forceRefresh) return cachedSession;
  if (inflightSession && !forceRefresh) return inflightSession;

  inflightSession = (async () => {
    try {
      const data = await requestStoreApi<Record<string, unknown>>('/api/store/auth/session');
      if (data.cookieMode === 'bearer' || data.cookieMode === 'cookie') {
        setCookieMode(data.cookieMode);
      }
      const authenticated = data.authenticated === true && Boolean(data.user);
      const userRec = authenticated ? (data.user as Record<string, unknown>) : null;
      const state: StoreSessionState = {
        authenticated,
        user: userRec
          ? {
              userId: typeof userRec.userId === 'string' ? userRec.userId : undefined,
              email: typeof userRec.email === 'string' ? userRec.email : '',
              displayName: typeof userRec.displayName === 'string' ? userRec.displayName : null,
              emailVerified: userRec.emailVerified === true,
            }
          : null,
        membership: authenticated ? normalizeMembership(data.membership) : null,
        quota: authenticated && data.quota ? normalizeQuotaState(data.quota) : null,
        cookieMode: data.cookieMode === 'bearer' ? 'bearer' : 'cookie',
      };
      cachedSession = state;
      notify(state);
      return state;
    } catch {
      const unauth: StoreSessionState = {
        authenticated: false,
        user: null,
        membership: null,
        quota: null,
      };
      cachedSession = unauth;
      notify(unauth);
      return unauth;
    } finally {
      inflightSession = null;
    }
  })();

  return inflightSession;
}

export function clearSessionCache(): void {
  cachedSession = null;
}

export async function loginAccount(email: string, password: string): Promise<StoreSessionState> {
  const res = await requestStoreApi<Record<string, unknown>>('/api/store/auth/login', {
    method: 'POST',
    body: { email: email.trim(), password },
  });
  if (typeof res.sessionToken === 'string' && res.sessionToken) {
    setCookieMode('bearer');
    setBearerToken(res.sessionToken);
  }
  clearSessionCache();
  return getSession(true);
}

export async function registerAccount(
  email: string,
  password: string,
  code?: string,
): Promise<StoreSessionState> {
  const body: Record<string, unknown> = { email: email.trim(), password };
  if (code && code.trim()) body.code = code.trim();
  const res = await requestStoreApi<Record<string, unknown>>('/api/store/auth/register', {
    method: 'POST',
    body,
  });
  if (typeof res.sessionToken === 'string' && res.sessionToken) {
    setCookieMode('bearer');
    setBearerToken(res.sessionToken);
  }
  clearSessionCache();
  return getSession(true);
}

export async function logoutAccount(): Promise<void> {
  try {
    await requestStoreApi('/api/store/auth/logout', { method: 'POST', body: {} });
  } catch {
    /* always clear local state */
  }
  setBearerToken(null);
  const unauth: StoreSessionState = {
    authenticated: false,
    user: null,
    membership: null,
    quota: null,
  };
  cachedSession = unauth;
  notify(unauth);
}
