import { describe, expect, it } from 'bun:test';
import { isJamNotification, parseStoredJamNotifications } from './notificationPolicy';

describe('Jam-only notification policy', () => {
  it('drops legacy notifications and keeps Jam records in order', () => {
    const records = [
      { id: 'drop', type: 'drop', appName: 'SoundCloud' },
      { id: 'sync', type: 'sync', appName: 'Spotify' },
      { id: 'milestone', type: 'milestone', appName: 'Sadda' },
      { id: 'listener', type: 'social', appName: 'Jam' },
      { id: 'activity', type: 'jam' },
      { id: 'provider', provider: 'jam' },
    ].map((entry) => ({ title: entry.id, message: '', timestamp: 0, read: false, ...entry }));
    const stored = JSON.stringify([null, ...records]);
    expect(parseStoredJamNotifications(stored).map((notification) => notification.id)).toEqual(['listener', 'activity', 'provider']);
  });

  it('rejects new notifications without a Jam marker', () => {
    expect(isJamNotification({ type: 'social', appName: 'Spotify', provider: 'spotify' })).toBe(false);
    expect(isJamNotification({ title: 'Jam', type: 'social' })).toBe(false);
    expect(isJamNotification({ provider: 'jam' })).toBe(true);
    expect(parseStoredJamNotifications(null)).toEqual([]);
    expect(parseStoredJamNotifications('{}')).toEqual([]);
  });
});
