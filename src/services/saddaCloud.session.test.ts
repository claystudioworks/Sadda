import { describe, expect, it, beforeEach, mock } from 'bun:test';

// Guard for perf F4: concurrent getSessionUser() calls must share one
// supabase.auth.getSession() round-trip, and any auth event must invalidate.
const getSessionMock = mock();
let authHandler: ((event: string) => void) | null = null;

mock.module('./supabaseClient', () => ({
  isCloudConfigured: () => true,
  supabase: {
    auth: {
      getSession: (...a: unknown[]) => getSessionMock(...a),
      onAuthStateChange: (cb: (event: string) => void) => {
        authHandler = cb;
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
    },
  },
}));

const userA = { id: 'u1', email: 'a@x.com', app_metadata: {}, user_metadata: {}, aud: 'authenticated', created_at: '2026-01-01T00:00:00Z' };

const { getSessionUser } = await import('./saddaCloud');

beforeEach(() => {
  authHandler?.('SIGNED_OUT');
  getSessionMock.mockReset();
  getSessionMock.mockResolvedValue({ data: { session: { user: userA } } });
});

describe('getSessionUser cache (F4)', () => {
  it('dedupes concurrent callers into one getSession round-trip', async () => {
    const [a, b, c] = await Promise.all([getSessionUser(), getSessionUser(), getSessionUser()]);
    expect(getSessionMock).toHaveBeenCalledTimes(1);
    expect(a).toBe(userA);
    expect(b).toBe(userA);
    expect(c).toBe(userA);
  });

  it('serves sequential callers from cache without refetching', async () => {
    await getSessionUser();
    await getSessionUser();
    expect(getSessionMock).toHaveBeenCalledTimes(1);
  });

  it('invalidates on auth state change', async () => {
    await getSessionUser();
    expect(getSessionMock).toHaveBeenCalledTimes(1);
    expect(authHandler).not.toBeNull();
    authHandler!('SIGNED_OUT');
    getSessionMock.mockResolvedValue({ data: { session: null } });
    const u = await getSessionUser();
    expect(u).toBeNull();
    expect(getSessionMock).toHaveBeenCalledTimes(2);
  });

  it('caches a null (signed-out) session too', async () => {
    getSessionMock.mockResolvedValue({ data: { session: null } });
    expect(await getSessionUser()).toBeNull();
    expect(await getSessionUser()).toBeNull();
    expect(getSessionMock).toHaveBeenCalledTimes(1);
  });
});
