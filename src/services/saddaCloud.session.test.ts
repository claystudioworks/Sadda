import { describe, expect, it, vi, beforeEach } from 'vitest';

// Guard for perf F4: concurrent getSessionUser() calls must share one
// supabase.auth.getSession() round-trip, and any auth event must invalidate.
const getSessionMock = vi.fn();
let authHandler: ((event: string) => void) | null = null;

vi.mock('./supabaseClient', () => ({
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

const userA = { id: 'u1', email: 'a@x.com' };

// Fresh module per test: the session cache is module state by design, so each
// test re-imports to start cold (mirrors a fresh app session).
async function loadFresh() {
  vi.resetModules();
  authHandler = null;
  getSessionMock.mockReset();
  getSessionMock.mockResolvedValue({ data: { session: { user: userA } } });
  return import('./saddaCloud');
}

beforeEach(() => {
  authHandler = null;
  getSessionMock.mockReset();
});

describe('getSessionUser cache (F4)', () => {
  it('dedupes concurrent callers into one getSession round-trip', async () => {
    const { getSessionUser } = await loadFresh();
    const [a, b, c] = await Promise.all([getSessionUser(), getSessionUser(), getSessionUser()]);
    expect(getSessionMock).toHaveBeenCalledTimes(1);
    expect(a).toBe(userA);
    expect(b).toBe(userA);
    expect(c).toBe(userA);
  });

  it('serves sequential callers from cache without refetching', async () => {
    const { getSessionUser } = await loadFresh();
    await getSessionUser();
    await getSessionUser();
    expect(getSessionMock).toHaveBeenCalledTimes(1);
  });

  it('invalidates on auth state change', async () => {
    const { getSessionUser } = await loadFresh();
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
    const { getSessionUser } = await loadFresh();
    getSessionMock.mockResolvedValue({ data: { session: null } });
    expect(await getSessionUser()).toBeNull();
    expect(await getSessionUser()).toBeNull();
    expect(getSessionMock).toHaveBeenCalledTimes(1);
  });
});
