import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { AppNotification } from '../types';

/**
 * Notifications are Jam-only by product decision: every other source
 * (artist drops, sync summaries, milestones, console test hooks) was
 * removed. This pins both the surviving API surface and the one-time
 * filter that drops legacy non-Jam entries from persisted storage.
 */
// Seeds may use the PRE-removal union on purpose: they emulate storage
// written by an older session.
type LegacyRow = Partial<Omit<AppNotification, 'type'>> & { type?: string };
const seed = (items: LegacyRow[]) => {
  localStorage.setItem(
    'sadda_notifications_v1',
    JSON.stringify(items.map((n, i) => ({ id: `n${i}`, timestamp: Date.now(), read: false, ...n })))
  );
};

const Harness = ({ children }: { children: ReactNode }) => <>{children}</>;

describe('NotificationContext (Jam-only)', () => {
  afterEach(() => {
    cleanup();
    localStorage.removeItem('sadda_notifications_v1');
  });

  it('exposes only Jam-related notify helpers', async () => {
    seed([]);
    let value: Record<string, unknown> | null = null;
    const { useNotifications, NotificationProvider } = await import('./NotificationContext');
    const Probe = () => {
      value = useNotifications() as unknown as Record<string, unknown>;
      return null;
    };
    render(
      <NotificationProvider>
        <Harness>
          <Probe />
        </Harness>
      </NotificationProvider>
    );
    expect(typeof value!.notifyJamActivity).toBe('function');
    expect('notifyArtistDrop' in value!).toBe(false);
    expect('notifySyncComplete' in value!).toBe(false);
    expect('notifyMilestone' in value!).toBe(false);
  });

  it('drops legacy non-Jam notifications from persisted storage on load', async () => {
    seed([
      { type: 'drop', title: 'New SoundCloud Drop', appName: 'SoundCloud' },
      { type: 'sync', title: 'Spotify Sync Complete', appName: 'Spotify' },
      { type: 'milestone', title: 'Milestone', appName: 'Sadda' },
      { type: 'social', title: 'Alex joined your Jam Room', appName: 'Jam' },
      { type: 'jam', title: 'Jam', appName: 'Jam' },
    ]);
    const { useNotifications, NotificationProvider } = await import('./NotificationContext');
    let list: AppNotification[] = [];
    const Probe = () => {
      list = useNotifications().notifications;
      return null;
    };
    render(
      <NotificationProvider>
        <Harness>
          <Probe />
        </Harness>
      </NotificationProvider>
    );
    await waitFor(() => expect(list.length).toBe(2));
    expect(list.every((n) => n.type === 'jam' || n.appName === 'Jam')).toBe(true);
    expect(list.some((n) => n.title.includes('Jam Room'))).toBe(true);
  });
});
