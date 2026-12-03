import { describe, expect, it } from 'bun:test';
import type { Track } from '../types';
import { applyJamQueueAction, canBroadcastJamPlayback, jamPlaybackEffects, jamQueueRef, shouldBroadcastJamSeek, type JamActionBroadcast } from './jamProtocol';

const track: Track = { id: 'song', t: 'Song', a: 'Artist', d: '3:00', queueSlotId: 'original' };
const action = (type: JamActionBroadcast['type'], payload?: JamActionBroadcast['payload']): JamActionBroadcast => ({ type, payload, senderId: 'host', senderName: 'Host' });
const player = { currentTrack: track, queue: [track], queueIndex: 0, isPlaying: true, elapsedTime: 20, durationTime: 180 };

describe('Jam queue protocol', () => {
  it('deduplicates delivery by slot, not by track ID', () => {
    const queue = [track];
    const replay = action('add_to_queue', jamQueueRef(track));
    expect(applyJamQueueAction(queue, replay)).toBe(queue);
    const added = action('add_to_queue', jamQueueRef({ ...track, queueSlotId: 'repeat' }));
    const next = applyJamQueueAction(queue, added);
    expect(next.map((item) => item.queueSlotId)).toEqual(['original', 'repeat']);
    expect(applyJamQueueAction(next, added)).toBe(next);
    expect(queue).toEqual([track]);
  });

  it('accepts old clients’ full track payloads', () => {
    const legacy = { ...track, queueSlotId: undefined, coverUrl: 'https://example.test/cover.png' };
    expect(applyJamQueueAction([], action('add_to_queue', { track: legacy }))).toEqual([legacy]);
  });

  it('sends small reference-only messages even for a bulk queue with large covers', () => {
    const tracks = Array.from({ length: 60 }, (_, i) => ({ ...track, queueSlotId: `slot_${i}`, coverUrl: `data:image/png;base64,${'a'.repeat(96_000)}` }));
    const refs = tracks.map(jamQueueRef);
    const payload = JSON.stringify(action('add_to_queue_bulk', { refs }));
    expect(payload).not.toContain('coverUrl');
    expect(payload.length).toBeLessThan(64 * 1024);
    expect(applyJamQueueAction([], action('add_to_queue_bulk', { refs })).map((item) => item.queueSlotId)).toEqual(tracks.map((item) => item.queueSlotId));
  });

  it('deduplicates incoming batches and clamps insertion positions', () => {
    const refs = [jamQueueRef(track), jamQueueRef({ ...track, queueSlotId: 'next' })];
    expect(applyJamQueueAction([track], action('queue_insert', { refs: [...refs, ...refs], at: -2 })).map((item) => item.queueSlotId)).toEqual(['next', 'original']);
    expect(applyJamQueueAction([track], action('queue_insert', { refs, at: 20 })).map((item) => item.queueSlotId)).toEqual(['original', 'next']);
  });

  it('reorders and removes by stable slot even when a remote index is stale', () => {
    const queue = [track, { ...track, queueSlotId: 'second' }, { ...track, queueSlotId: 'third' }];
    const reordered = applyJamQueueAction(queue, action('queue_reorder', { queueSlotId: 'third', fromIndex: 0, toIndex: 1 }));
    expect(reordered.map((item) => item.queueSlotId)).toEqual(['original', 'third', 'second']);
    expect(applyJamQueueAction(reordered, action('queue_remove', { queueSlotId: 'third' })).map((item) => item.queueSlotId)).toEqual(['original', 'second']);
    expect(applyJamQueueAction(queue, action('queue_reorder', { fromIndex: 0, toIndex: 99 }))).toBe(queue);
  });
});

describe('Jam playback decisions', () => {
  it('only broadcasts local playback from an active host', () => {
    expect(canBroadcastJamPlayback(true, true, false)).toBe(true);
    expect(canBroadcastJamPlayback(true, false, false)).toBe(false);
    expect(canBroadcastJamPlayback(false, true, false)).toBe(false);
    expect(canBroadcastJamPlayback(true, true, true)).toBe(false);
    expect(shouldBroadcastJamSeek(22.9, 20)).toBe(false);
    expect(shouldBroadcastJamSeek(17, 20)).toBe(true);
  });

  it('loads the track and shared queue on guests, not the host', () => {
    const play = action('play_track', { track, queue: [track], queueIndex: 0 });
    expect(jamPlaybackEffects(play, player, false)).toEqual([{ type: 'queue', queue: [track] }, { type: 'play', track, queue: [track], index: 0 }]);
    expect(jamPlaybackEffects(play, player, true)).toEqual([]);
  });

  it('applies pause/resume and corrects drift only above two seconds', () => {
    const pause = action('toggle_play_pause', { isPlaying: false, elapsedTime: 22 });
    expect(jamPlaybackEffects(pause, player, false)).toEqual([{ type: 'toggle' }]);
    const resume = action('toggle_play_pause', { isPlaying: true, elapsedTime: 23 });
    expect(jamPlaybackEffects(resume, { ...player, isPlaying: false }, false)).toEqual([{ type: 'toggle' }, { type: 'position', seconds: 23 }]);
    expect(jamPlaybackEffects(action('seek_track', { elapsedTime: 0 }), player, false)).toEqual([{ type: 'seek', seconds: 0 }]);
  });

  it('gives an idle host a valid empty sync response and does not start guest playback', () => {
    const idle = { ...player, currentTrack: null, queue: [], isPlaying: false };
    const request = action('sync_request');
    expect(jamPlaybackEffects(request, idle, false)).toEqual([]);
    const [response] = jamPlaybackEffects(request, idle, true, 123);
    expect(response).toEqual({ type: 'sync_response', payload: { ...idle, hostId: '', timestamp: 123 } });
    if (response.type !== 'sync_response') throw new Error('Expected sync response');
    expect(jamPlaybackEffects(action('sync_response', response.payload), player, false)).toEqual([{ type: 'queue', queue: [] }]);
  });
});
