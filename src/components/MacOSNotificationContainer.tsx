import React from 'react';
import { AnimatePresence } from 'framer-motion';
import { useNotifications } from '../context/NotificationContext';
import { usePlayerStatic } from '../context/PlayerContext';
import { MacOSNotification } from './MacOSNotification';
import { ActiveMacOSNotification } from '../types';
import { isNavView } from '../navigation/routes';

export const MacOSNotificationContainer: React.FC = () => {
  const { activeBanners, dismissBanner } = useNotifications();
  const playerContext = usePlayerStatic();

  const handleAction = (notification: ActiveMacOSNotification) => {
    // 1. If explicit onClick provided
    if (notification.onClick) {
      notification.onClick();
      return;
    }

    // 2. If notification has action configuration (typed actions carry a `type`;
    // plain label/onClick buttons are rendered by the notification body itself)
    if (notification.action && 'type' in notification.action) {
      const { type, payload } = notification.action;
      if (type === 'play_track' && playerContext) {
        const trackToPlay = payload || notification.track;
        if (trackToPlay) playerContext.playTrack(trackToPlay);
      } else if (type === 'open_view' && typeof payload === 'string' && playerContext) {
        // Never trust notification payloads blindly: an unknown route would
        // land on a blank view (validated again at the nav layer too).
        if (isNavView(payload)) {
          playerContext.setCurrentView(payload);
        } else if (import.meta.env.DEV) {
          console.warn(`[Notifications] ignoring unknown route: "${payload}"`);
        }
      } else if (type === 'open_playlist' && payload && playerContext) {
        playerContext.openPlaylist(payload);
      } else if (type === 'open_artist' && payload && playerContext) {
        playerContext.openArtistPage(payload);
      }
    } else if (notification.track && playerContext) {
      // Default to playing track if track is attached
      playerContext.playTrack(notification.track);
    }
  };

  return (
    <div
      id="macos-notifications-root"
      className="fixed top-5 right-5 z-system flex flex-col items-end gap-3 pointer-events-none select-none"
      style={{
        maxWidth: '100vw',
        isolation: 'isolate',
      }}
    >
      <AnimatePresence initial={false}>
        {activeBanners.map((notification) => (
          <MacOSNotification
            key={notification.id}
            notification={notification}
            onDismiss={dismissBanner}
            onAction={handleAction}
          />
        ))}
      </AnimatePresence>
    </div>
  );
};
