import { describe, expect, it, beforeEach, mock } from 'bun:test';

// Guard for perf F7: a full buffer flush costs exactly ONE Supabase multi-row
// insert (+ one cached session lookup) and ONE log_play_events invoke.
const invokeMock = mock();
const insertMock = mock();
const getSessionMock = mock();

mock.module('@tauri-apps/api/core', () => ({
  invoke: (...a: unknown[]) => invokeMock(...a),
}));

// playEventsService and saddaCloud's cached getSessionUser both read
// services/supabaseClient, which throws without env vars — mock it once.
mock.module('../supabaseClient', () => ({
  isCloudConfigured: () => true,
  supabase: {
    auth: { getSession: (...a: unknown[]) => getSessionMock(...a) },
    from: () => ({ insert: (rows: unknown) => insertMock(rows) }),
  },
}));

import { logPlayEvent } from './playEventsService';
import type { Track } from '../../types';

const user = { id: 'u9', email: 'u@x.com' };

function track(i: number): Track {
  return {
    id: `trk_${i}`,
    t: `Real Song Title ${i}`,
    a: 'Real Artist Name',
    d: '3:30',
    durationSec: 210,
  } as Track;
}

beforeEach(() => {
  invokeMock.mockReset();
  insertMock.mockReset();
  getSessionMock.mockReset();
  getSessionMock.mockResolvedValue({ data: { session: { user } } });
  insertMock.mockResolvedValue({ error: null });
  invokeMock.mockResolvedValue(null);
  (globalThis as Record<string, unknown>).window = { __TAURI_INTERNALS__: {} };
  const store: Record<string, string> = {};
  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => { store[k] = v; },
    removeItem: (k: string) => { delete store[k]; },
  };
});

describe('play-event batch flush (F7)', () => {
  it('flushes 10 events as one multi-row insert + one batched invoke', async () => {
    for (let i = 0; i < 10; i++) {
      await logPlayEvent({ track: track(i), msPlayed: 60_000, trackDurationMs: 210_000 });
    }
    // Let the scheduled flush run.
    await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 50));

    // One cached session lookup for the whole batch (F4 cache + F7 batching).
    expect(getSessionMock).toHaveBeenCalledTimes(1);
    // One multi-row Supabase insert with all 10 rows, all scoped to the user.
    expect(insertMock).toHaveBeenCalledTimes(1);
    const rows = insertMock.mock.calls[0][0] as Array<{ user_id: string }>;
    expect(rows).toHaveLength(10);
    for (const row of rows) expect(row.user_id).toBe('u9');
    // One SQLite invoke with the whole batch (not 10 log_play_event calls).
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith(
      'log_play_events',
      expect.objectContaining({ events: expect.any(Array) })
    );
    const evts = (invokeMock.mock.calls[0][1] as { events: unknown[] }).events;
    expect(evts).toHaveLength(10);
  });
});
