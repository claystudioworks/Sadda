import { useMemo } from 'react';

export interface PlatformInfo {
  isMac: boolean;
  isWindows: boolean;
  isLinux: boolean;
  metaKey: '⌘' | 'Ctrl';
  metaWord: 'Cmd' | 'Ctrl';
  altKey: '⌥' | 'Alt';
  shiftKey: '⇧' | 'Shift';
}

function detectIsMac(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const platform = navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || '';
  return /Mac|iPhone|iPad|iPod/i.test(platform);
}

function detectIsWindows(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const platform = navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || '';
  return /Win/i.test(platform);
}

export function usePlatform(): PlatformInfo {
  return useMemo(() => {
    const isMac = detectIsMac();
    const isWindows = detectIsWindows();
    const isLinux = !isMac && !isWindows;

    return {
      isMac,
      isWindows,
      isLinux,
      metaKey: isMac ? '⌘' : 'Ctrl',
      metaWord: isMac ? 'Cmd' : 'Ctrl',
      altKey: isMac ? '⌥' : 'Alt',
      shiftKey: isMac ? '⇧' : 'Shift',
    };
  }, []);
}
