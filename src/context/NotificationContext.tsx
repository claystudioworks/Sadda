import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { AppNotification, ActiveMacOSNotification, MacOSNotificationOptions } from '../types';
import { createLogger } from '../utils/logger';
import { registerGlobalNotificationHelpers } from '../utils/consoleNotificationScript';

const log = createLogger('NotificationContext');

const STORAGE_KEY = 'sadda_notifications_v1';

/**
 * Notifications are Jam-only by product decision: the artist-drop, sync,
 * milestone and console-test sources were removed, along with the
 * filter-tab API that never had UI.
 */
interface NotificationContextValue {
  notifications: AppNotification[];
  unreadCount: number;
  activeBanners: ActiveMacOSNotification[];
  triggerNotification: (
    titleOrOptions: MacOSNotificationOptions | string,
    message?: string,
    options?: Partial<MacOSNotificationOptions>
  ) => string;
  dismissBanner: (id: string) => void;
  addNotification: (
    notification: Omit<AppNotification, 'id' | 'timestamp' | 'read'> & {
      id?: string;
      timestamp?: number;
      read?: boolean;
      silentBanner?: boolean;
    }
  ) => void;
  markAsRead: (id: string) => void;
  markAllAsRead: () => void;
  removeNotification: (id: string) => void;
  clearAll: () => void;
  notifyJamActivity: (title: string, message: string, roomId?: string) => void;
}

const NotificationContext = createContext<NotificationContextValue | null>(null);

const DEFAULT_NOTIFICATIONS: AppNotification[] = [];

/** Jam is the only notification source. Anything else is dropped at the door. */
const isJamNotification = (n: { type?: string; appName?: string; provider?: string }): boolean =>
  n.type === 'jam' || n.appName === 'Jam' || n.provider === 'jam';

export const NotificationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [notifications, setNotifications] = useState<AppNotification[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          // Notifications are Jam-only: drop any legacy artist-drop / sync /
          // milestone entries from older sessions instead of resurfacing them.
          return parsed.filter(
            (n: AppNotification) => n && (n.type === 'jam' || n.appName === 'Jam')
          );
        }
      }
    } catch (e) {
      log.warn('Failed to load notifications from storage:', e);
    }
    return DEFAULT_NOTIFICATIONS;
  });

  const [bannerQueue, setBannerQueue] = useState<ActiveMacOSNotification[]>([]);
  const activeBanners = useMemo(() => bannerQueue.slice(0, 4), [bannerQueue]);

  // Save to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(notifications));
    } catch (e) {
      log.warn('Failed to save notifications to storage:', e);
    }
  }, [notifications]);

  // Try to dispatch native OS notification if supported
  const sendNativeNotification = useCallback((title: string, body: string, icon?: string) => {
    try {
      if (typeof window !== 'undefined' && 'Notification' in window) {
        if (Notification.permission === 'granted') {
          new Notification(title, {
            body,
            icon: icon || '/favicon.ico',
            silent: false,
          });
        } else if (Notification.permission !== 'denied') {
          Notification.requestPermission().then((permission) => {
            if (permission === 'granted') {
              new Notification(title, { body, icon: icon || '/favicon.ico' });
            }
          });
        }
      }
    } catch (err) {
      log.debug('Native notification skipped:', err);
    }
  }, []);

  // Dismiss a floating banner by ID (advances next queued banner automatically)
  const dismissBanner = useCallback((id: string) => {
    setBannerQueue((prev) => prev.filter((banner) => banner.id !== id));
  }, []);

  // Trigger a floating macOS notification banner
  const triggerNotification = useCallback(
    (
      titleOrOptions: MacOSNotificationOptions | string,
      message?: string,
      options?: Partial<MacOSNotificationOptions>
    ): string => {
      let finalOptions: MacOSNotificationOptions;
      if (typeof titleOrOptions === 'string') {
        finalOptions = {
          title: titleOrOptions,
          message: message || '',
          ...options,
        };
      } else {
        finalOptions = { ...titleOrOptions };
      }

      if (!isJamNotification(finalOptions)) {
        log.debug('Dropped non-Jam notification', { title: finalOptions.title, appName: finalOptions.appName });
        return '';
      }

      const notifId = finalOptions.id || `macos_notif_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const activeItem: ActiveMacOSNotification = {
        ...finalOptions,
        id: notifId,
        timestamp: Date.now(),
        duration: finalOptions.duration ?? 5000,
      };

      // Add to banner queue (FIFO order; visible banners are capped at 4)
      setBannerQueue((prev) => {
        const withoutCurrent = prev.filter((b) => b.id !== notifId);
        return [...withoutCurrent, activeItem];
      });

      // Also persist to notifications list
      const appNotif: AppNotification = {
        id: notifId,
        type: finalOptions.type || 'social',
        title: finalOptions.title,
        message: finalOptions.message || finalOptions.body || '',
        timestamp: Date.now(),
        read: false,
        appName: finalOptions.appName,
        provider: finalOptions.provider,
        track: finalOptions.track,
        coverUrl: finalOptions.coverUrl || (typeof finalOptions.icon === 'string' && finalOptions.icon.startsWith('http') ? finalOptions.icon : undefined),
        action: finalOptions.action,
      };

      setNotifications((prev) => {
        const filtered = prev.filter((n) => n.id !== notifId);
        return [appNotif, ...filtered].slice(0, 50);
      });

      sendNativeNotification(
        appNotif.title,
        appNotif.message,
        appNotif.coverUrl || appNotif.avatarUrl
      );

      return notifId;
    },
    [sendNativeNotification]
  );

  // Expose global console script hooks
  useEffect(() => {
    registerGlobalNotificationHelpers(
      (opts) => triggerNotification(opts),
      (id) => dismissBanner(id)
    );
  }, [triggerNotification, dismissBanner]);

  const addNotification = useCallback(
    (
      notification: Omit<AppNotification, 'id' | 'timestamp' | 'read'> & {
        id?: string;
        timestamp?: number;
        read?: boolean;
        silentBanner?: boolean;
      }
    ) => {
      if (!isJamNotification(notification)) {
        log.debug('Dropped non-Jam notification', { title: notification.title, appName: notification.appName });
        return;
      }
      const notifId = notification.id || `notif_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const newNotif: AppNotification = {
        id: notifId,
        timestamp: notification.timestamp || Date.now(),
        read: notification.read ?? false,
        ...notification,
      };

      setNotifications((prev) => {
        // Prevent duplicate IDs
        const filtered = prev.filter((n) => n.id !== newNotif.id);
        // Keep max 50 recent notifications
        return [newNotif, ...filtered].slice(0, 50);
      });

      // Unless explicitly silentBanner, trigger the floating macOS notification banner
      if (!notification.silentBanner) {
        const activeItem: ActiveMacOSNotification = {
          id: notifId,
          title: newNotif.title,
          message: newNotif.message,
          timestamp: newNotif.timestamp,
          appName: newNotif.appName || (newNotif.provider ? newNotif.provider.toUpperCase() : undefined),
          provider: newNotif.provider,
          coverUrl: newNotif.coverUrl || newNotif.avatarUrl,
          track: newNotif.track,
          action: newNotif.action,
          duration: 5000,
        };

        setBannerQueue((prev) => {
          const withoutCurrent = prev.filter((b) => b.id !== notifId);
          return [...withoutCurrent, activeItem];
        });
      }

      sendNativeNotification(newNotif.title, newNotif.message, newNotif.coverUrl || newNotif.avatarUrl);
    },
    [sendNativeNotification]
  );

  const markAsRead = useCallback((id: string) => {
    setNotifications((prev) =>
      prev.map((n) => (n.id === id ? { ...n, read: true } : n))
    );
  }, []);

  const markAllAsRead = useCallback(() => {
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
  }, []);

  const removeNotification = useCallback((id: string) => {
    setNotifications((prev) => prev.filter((n) => n.id !== id));
    dismissBanner(id);
  }, [dismissBanner]);

  const clearAll = useCallback(() => {
    setNotifications([]);
    setBannerQueue([]);
  }, []);



  const notifyJamActivity = useCallback(
    (title: string, message: string, roomId?: string) => {
      addNotification({
        type: 'jam',
        title,
        message,
        appName: 'Jam',
        provider: 'jam',
        action: {
          label: 'Open Jam',
          type: 'join_jam',
          payload: roomId,
        },
      });
    },
    [addNotification]
  );


  const unreadCount = notifications.filter((n) => !n.read).length;

  return (
    <NotificationContext.Provider
      value={{
        notifications,
        unreadCount,
        activeBanners,
        triggerNotification,
        dismissBanner,
        addNotification,
        markAsRead,
        markAllAsRead,
        removeNotification,
        clearAll,
        notifyJamActivity,
      }}
    >
      {children}
    </NotificationContext.Provider>
  );
};

export const useNotifications = (): NotificationContextValue => {
  const ctx = useContext(NotificationContext);
  if (!ctx) {
    throw new Error('useNotifications must be used within a NotificationProvider');
  }
  return ctx;
};

