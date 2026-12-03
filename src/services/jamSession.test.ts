import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { timers } from '../testSupport/fakeTimers';
import { createJamSession, generateJoinCode, jamChannelName, jamParticipants, parseJoinCode, type JamParticipant } from './jamSession';
import { jamPlaybackEffects, type JamActionBroadcast } from './jamProtocol';
import type { Track } from '../types';

const track: Track = { id: 'song', t: 'Song', a: 'Artist', d: '3:00' };
const emptyPlayback = { currentTrack: null, queue: [], queueIndex: 0, isPlaying: false, elapsedTime: 0, durationTime: 0 };
const hostPlayback = { currentTrack: track, queue: [track], queueIndex: 0, isPlaying: true, elapsedTime: 32, durationTime: 180 };

// Each client uses the production session state machine, with an independent
// transport connection. The hub models presence and routes messages in memory.
function room() {
  const people = new Map<string, JamParticipant>();
  const clients = new Set<ReturnType<typeof createJamSession>>();
  const snapshot = () => Object.fromEntries([...people].map(([id, p]) => [id, [p]]));
  const publishPresence = () => [...clients].forEach((client) => client.presenceChanged(snapshot()));
  function client(id: string, asHost: boolean, connect = true) {
    const mode = mock();
    const ended = mock();
    const sync = mock();
    const playback = mock();
    let status: Parameters<Parameters<typeof createJamSession>[0]['transport']['subscribe']>[0];
    const leavePresence = () => { people.delete(id); publishPresence(); };
    const close = mock(() => { clients.delete(session); leavePresence(); });
    const trackPresence = mock(async (p: JamParticipant) => { people.set(id, p); publishPresence(); });
    const session = createJamSession({
      asHost,
      participant: () => ({ id, name: id, avatar: '', isHost: asHost, joinedAt: Date.now() }),
      transport: {
        subscribe(listener) { status = listener; if (connect) listener('SUBSCRIBED'); },
        track: trackPresence, presence: snapshot, close,
      },
      onReady: mode,
      onSyncRequest() {
        sync();
        const request: JamActionBroadcast = { type: 'sync_request', senderId: id, senderName: id };
        if (!people.has('host')) return;
        const response = jamPlaybackEffects(request, hostPlayback, true)[0];
        if (response?.type === 'sync_response') {
          playback(jamPlaybackEffects({ type: 'sync_response', senderId: 'host', senderName: 'host', payload: response.payload }, emptyPlayback, false));
        }
      },
      onEnd: ended,
      onTrackError: mock(),
    });
    clients.add(session);
    return { session, start: () => session.open(), rejoin: () => status('SUBSCRIBED'),
      fail: () => status('CHANNEL_ERROR'), leavePresence, mode, ended, close, sync, playback, trackPresence };
  }
  return { client, snapshot };
}

describe('Jam join codes', () => {
  it('generates six unambiguous characters and a stable channel name', () => {
    expect(generateJoinCode(() => 0)).toBe('AAA-AAA');
    expect(generateJoinCode(() => 0.999)).toBe('999-999');
    expect(jamChannelName('ABC-234')).toBe('sadda_jam_abc234');
    expect(parseJoinCode(' aBc-2 34 ')).toEqual({ valid: true, code: 'ABC-234' });
  });
  it.each(['abc', 'ABC123', 'ABC-123', 'OI0-234', 'A!B-CDE'])('rejects %s', (code) => {
    expect(parseJoinCode(code)).toEqual({ valid: false, code: null });
  });
});

describe('Jam host and guest integration', () => {
  beforeEach(() => timers.useFakeTimers());
  afterEach(() => timers.useRealTimers());

  it('joins two guests, lists the host first, and syncs each late joiner', async () => {
    const hub = room();
    const host = hub.client('host', true);
    const guest = hub.client('guest', false);
    const other = hub.client('other', false);
    expect(await host.start()).toBe(true);
    expect(await Promise.all([guest.start(), other.start()])).toEqual([true, true]);
    expect(jamParticipants(hub.snapshot(), '').map((p) => p.id)).toEqual(['host', 'guest', 'other']);
    await timers.advanceTimersByTimeAsync(500);
    expect(host.sync).not.toHaveBeenCalled();
    for (const listener of [guest, other]) {
      expect(listener.sync).toHaveBeenCalledOnce();
      expect(listener.playback).toHaveBeenCalledWith([
        { type: 'queue', queue: [track] },
        { type: 'play', track, queue: [track], index: 0 },
        { type: 'position_after_load', seconds: 32, play: true },
      ]);
    }
  });

  it('waits for presence but rejects an empty or abandoned room', async () => {
    const hub = room();
    const guest = hub.client('guest', false);
    const joining = guest.start();
    await timers.advanceTimersByTimeAsync(3750);
    expect(guest.mode).not.toHaveBeenCalled();
    await timers.advanceTimersByTimeAsync(250);
    expect(await joining).toBe(false);
    expect(hub.snapshot()).toEqual({});
    expect(guest.close).toHaveBeenCalledOnce();
    expect(guest.sync).not.toHaveBeenCalled();
  });

  it('waits for a host whose presence arrives after subscription', async () => {
    const hub = room();
    const host = hub.client('host', true, false);
    const guest = hub.client('guest', false);
    const hosting = host.start();
    const joining = guest.start();
    await timers.advanceTimersByTimeAsync(1000);
    expect(guest.mode).not.toHaveBeenCalled();
    host.rejoin();
    await timers.advanceTimersByTimeAsync(250);
    expect(await hosting).toBe(true);
    expect(await joining).toBe(true);
  });

  it('falls back locally for a timed-out host but refuses a late guest subscription', async () => {
    const hub = room();
    const host = hub.client('host', true, false);
    const guest = hub.client('guest', false, false);
    const hosting = host.start();
    const joining = guest.start();
    await timers.advanceTimersByTimeAsync(4000);
    expect(await hosting).toBe(true);
    expect(await joining).toBe(false);
    expect(host.mode).toHaveBeenCalledWith('local');
    guest.rejoin();
    host.rejoin();
    expect(guest.mode).not.toHaveBeenCalled();
    expect(host.trackPresence).not.toHaveBeenCalled();
    expect(hub.snapshot()).toEqual({});
  });

  it('rejects a guest on connection error and cancels in-flight joins cleanly', async () => {
    const hub = room();
    const guest = hub.client('guest', false, false);
    const cancelled = hub.client('cancelled', false);
    const joining = guest.start();
    guest.fail();
    expect(await joining).toBe(false);
    const pending = cancelled.start();
    cancelled.session.close();
    await timers.advanceTimersByTimeAsync(5000);
    expect(await pending).toBe(false);
    expect(cancelled.mode).not.toHaveBeenCalled();
    expect(cancelled.close).toHaveBeenCalledOnce();
  });

  it('ignores a non-host end message, but accepts the current host', async () => {
    const hub = room();
    const guest = hub.client('guest', false);
    await hub.client('host', true).start();
    await guest.start();
    expect(guest.session.endFrom('other')).toBe(false);
    expect(guest.ended).not.toHaveBeenCalled();
    expect(guest.session.endFrom('host')).toBe(true);
    expect(guest.ended).toHaveBeenCalledOnce();
    expect(Object.keys(hub.snapshot())).toEqual(['host']);
    await timers.advanceTimersByTimeAsync(500);
    expect(guest.sync).not.toHaveBeenCalled();
  });

  it('keeps the room open when a guest leaves, then closes guests when host presence disappears', async () => {
    const hub = room();
    const host = hub.client('host', true);
    const guest = hub.client('guest', false);
    const other = hub.client('other', false);
    await host.start();
    await Promise.all([guest.start(), other.start()]);
    other.session.close();
    expect(guest.ended).not.toHaveBeenCalled();
    expect(Object.keys(hub.snapshot())).toEqual(['host', 'guest']);
    host.leavePresence();
    expect(guest.ended).toHaveBeenCalledOnce();
    expect(guest.close).toHaveBeenCalledOnce();
    expect(hub.snapshot()).toEqual({});
  });

  it('re-announces presence and requests fresh sync on reconnect without reopening the session', async () => {
    const hub = room();
    const guest = hub.client('guest', false);
    await hub.client('host', true).start();
    await guest.start();
    await timers.advanceTimersByTimeAsync(500);
    guest.leavePresence();
    guest.rejoin();
    await timers.advanceTimersByTimeAsync(500);
    expect(guest.trackPresence).toHaveBeenCalledTimes(2);
    expect(guest.mode).toHaveBeenCalledOnce();
    expect(guest.sync).toHaveBeenCalledTimes(2);
    expect(Object.keys(hub.snapshot())).toEqual(['host', 'guest']);
  });
});
