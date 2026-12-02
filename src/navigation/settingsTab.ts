/**
 * Lets any screen open Settings on a specific tab (e.g. a "set up sources"
 * prompt jumping to Sources). The Settings page reads the pending tab when it
 * mounts and listens for requests while it is open.
 */
export type SettingsTabId = 'profile' | 'account' | 'sources' | 'equalizer' | 'shortcuts';

const EVENT = 'sadda:settings-tab';
let pending: SettingsTabId | null = null;

/** Ask Settings to show `tab` (call before or after navigating to Settings). */
export function requestSettingsTab(tab: SettingsTabId): void {
  pending = tab;
  window.dispatchEvent(new CustomEvent<SettingsTabId>(EVENT, { detail: tab }));
}

/** The pending request, cleared once read. */
export function takeRequestedSettingsTab(): SettingsTabId | null {
  const tab = pending;
  pending = null;
  return tab;
}

export function onSettingsTabRequest(handler: (tab: SettingsTabId) => void): () => void {
  const listener = (e: Event) => {
    pending = null;
    handler((e as CustomEvent<SettingsTabId>).detail);
  };
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
