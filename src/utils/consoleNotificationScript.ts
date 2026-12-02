import { MacOSNotificationOptions } from '../types';

declare global {
  interface Window {
    triggerNotification?: (
      titleOrOptions: MacOSNotificationOptions | string,
      message?: string,
      options?: Partial<MacOSNotificationOptions>
    ) => string;
    dismissNotification?: (id: string) => void;
    __notificationDispatcher?: (options: MacOSNotificationOptions) => string;
    __notificationDismissDispatcher?: (id: string) => void;
  }
}

/**
 * Wires NotificationContext's banner dispatcher onto window.triggerNotification.
 * JamContext calls it for Jam activity banners; it is the only producer now
 * that notifications are Jam-only (the dev-console test hooks and their
 * SoundCloud/Spotify variants were removed with the other sources).
 */
export function registerGlobalNotificationHelpers(
  dispatch: (options: MacOSNotificationOptions) => string,
  dismiss: (id: string) => void
) {
  const triggerHandler = (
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
    return dispatch(finalOptions);
  };

  window.__notificationDispatcher = dispatch;
  window.__notificationDismissDispatcher = dismiss;
  window.triggerNotification = triggerHandler;
  window.dismissNotification = dismiss;
}
