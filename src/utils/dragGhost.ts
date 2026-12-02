import { Track } from '../types';

/**
 * Creates an offscreen DOM element styled identically to Spotify's drag pill
 * (e.g. "El Bosta • Fairuz" [+3]), attaches it temporarily, and returns it
 * for e.dataTransfer.setDragImage.
 */
export function createSpotifyDragGhost(track: Track, count: number = 1): HTMLElement {
  const ghost = document.createElement('div');
  ghost.id = 'spotify-drag-ghost';
  ghost.style.position = 'fixed';
  ghost.style.top = '-9999px';
  ghost.style.left = '-9999px';
  ghost.style.zIndex = '999999';
  ghost.style.display = 'inline-flex';
  ghost.style.alignItems = 'center';
  ghost.style.gap = '6px';
  ghost.style.padding = '5px 10px';
  ghost.style.background = '#282828';
  ghost.style.color = '#FFFFFF';
  ghost.style.borderRadius = '6px';
  ghost.style.border = '1px solid rgba(255, 255, 255, 0.12)';
  ghost.style.boxShadow = '0 10px 24px rgba(0, 0, 0, 0.7), 0 2px 6px rgba(0, 0, 0, 0.4)';
  ghost.style.fontFamily = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  ghost.style.fontSize = '12px';
  ghost.style.fontWeight = '600';
  ghost.style.lineHeight = '1.2';
  ghost.style.letterSpacing = '-0.01em';
  ghost.style.pointerEvents = 'none';
  ghost.style.whiteSpace = 'nowrap';

  const text = document.createElement('span');
  text.textContent = `${track.t} • ${track.a}`;
  ghost.appendChild(text);

  if (count > 1) {
    const badge = document.createElement('span');
    badge.textContent = `+${count}`;
    badge.style.background = '#007AFF';
    badge.style.color = '#FFFFFF';
    badge.style.padding = '1px 5px';
    badge.style.borderRadius = '9999px';
    badge.style.fontSize = '10px';
    badge.style.fontWeight = '700';
    badge.style.marginLeft = '2px';
    ghost.appendChild(badge);
  }

  document.body.appendChild(ghost);

  // Clean up ghost from DOM after browser captures drag preview
  setTimeout(() => {
    if (document.body.contains(ghost)) {
      document.body.removeChild(ghost);
    }
  }, 150);

  return ghost;
}
