import type { AppNotification } from '../types';

/** Jam is the only supported source for new and persisted notifications. */
export function isJamNotification(notification: unknown): boolean {
  if (!notification || typeof notification !== 'object') return false;
  const { type, appName, provider } = notification as { type?: unknown; appName?: unknown; provider?: unknown };
  return type === 'jam' || appName === 'Jam' || provider === 'jam';
}

export function parseStoredJamNotifications(saved: string | null): AppNotification[] {
  if (!saved) return [];
  const entries: unknown = JSON.parse(saved);
  return Array.isArray(entries) ? entries.filter(isJamNotification) : [];
}
