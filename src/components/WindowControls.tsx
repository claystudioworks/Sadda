import React, { useState, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { usePlayerStatic } from '../context/PlayerContext';
import { useNotifications } from '../context/NotificationContext';
import { isTauriEnvironment } from '../utils/tauriBackend';
import { createLogger } from '../utils/logger';
import { popoverDown } from '../lib/animation-config';
import { SFSymbol } from './icons/SFSymbol';
import type { NavView } from '../types';
import { Tooltip, TooltipTrigger, TooltipContent } from '@pikoloo/darwin-ui';

const log = createLogger('WindowControls');

interface WindowControlsProps {
  showBell?: boolean;
}

export const WindowControls: React.FC<WindowControlsProps> = ({ showBell = true }) => {
  const { language, playTrack, setCurrentView, openPlaylist, openArtistPage, windowControlsStyle, closeToMinimize } = usePlayerStatic();
  const {
    notifications,
    unreadCount,
    markAllAsRead,
    markAsRead,
    removeNotification,
    clearAll,
  } = useNotifications();

  const [showNotifications, setShowNotifications] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const closeNotifications = () => {
    setShowNotifications(false);
  };

  const toggleNotifications = () => {
    if (showNotifications) {
      closeNotifications();
    } else {
      setShowNotifications(true);
      if (unreadCount > 0) {
        markAllAsRead();
      }
    }
  };

  // Close notifications popover on click outside
  useEffect(() => {
    if (!showNotifications) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        closeNotifications();
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showNotifications]);

  const handleMinimize = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isTauriEnvironment()) {
      try {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        await getCurrentWindow().minimize();
        log.debug('Window minimized');
      } catch (err) {
        log.warn('Tauri minimize error:', err);
      }
    } else {
      log.debug('Minimize ignored (not in Tauri environment)');
    }
  };

  const handleMaximize = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isTauriEnvironment()) {
      try {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        await getCurrentWindow().toggleMaximize();
        log.debug('Window maximize toggled');
      } catch (err) {
        log.warn('Tauri toggleMaximize error:', err);
      }
    } else {
      log.debug('Maximize ignored (not in Tauri environment)');
    }
  };

  const handleClose = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isTauriEnvironment()) {
      try {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        if (closeToMinimize) {
          await getCurrentWindow().hide();
          log.debug('Window hidden (close-to-minimize enabled)');
        } else {
          await getCurrentWindow().close();
          log.debug('Window closed');
        }
      } catch (err) {
        log.warn('Tauri close/hide error:', err);
      }
    } else {
      log.debug('Close ignored (not in Tauri environment)');
    }
  };

  const handleItemClick = (notif: (typeof notifications)[0]) => {
    markAsRead(notif.id);
    if (notif.action && 'type' in notif.action) {
      const { type, payload } = notif.action;
      if (type === 'play_track') {
        const trackToPlay = payload || notif.track;
        if (trackToPlay) playTrack(trackToPlay);
      } else if (type === 'open_view' && typeof payload === 'string') {
        setCurrentView(payload as NavView);
      } else if (type === 'open_playlist' && payload) {
        openPlaylist(payload);
      } else if (type === 'open_artist' && payload) {
        openArtistPage(payload);
      }
    } else if (notif.track) {
      playTrack(notif.track);
    }
    closeNotifications();
  };

  return (
    <div ref={containerRef} className="flex items-center gap-4 relative select-none z-50">
      {/* 1. Bell Icon (Notification Toggle with Unread Badge) */}
      {showBell && (
        <Tooltip delayDuration={150}>
          <TooltipTrigger asChild>
            <button
              onClick={(e) => {
                e.stopPropagation();
                toggleNotifications();
              }}
              className="relative w-7 h-7 rounded-control text-ink opacity-75 hover:opacity-100 hover:bg-surface-hover transition flex items-center justify-center cursor-pointer shrink-0"
              type="button"
              aria-label="Notifications"
            >
              <SFSymbol name="bell" className="w-4 h-4" />
              {unreadCount > 0 && (
                <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-[#FF3B30] ring-2 ring-canvas" />
              )}
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6} glass>
            {language === 'ar' ? 'الإشعارات' : 'Notifications'}
          </TooltipContent>
        </Tooltip>
      )}

      {/* 2. Window Controls (macOS Traffic Lights or Standard) */}
      {windowControlsStyle === 'traffic-lights' ? (
        <div className="group flex items-center gap-2 px-1 py-1 shrink-0">
          {/* Close (Red) */}
          <button
            onClick={handleClose}
            type="button"
            title="Close"
            aria-label="Close window"
            className="w-3 h-3 rounded-full bg-[#FF5F56] border border-[#E0443E]/60 flex items-center justify-center cursor-pointer transition-transform active:scale-90 relative overflow-hidden"
          >
            <SFSymbol name="xmark" className="w-2 h-2 opacity-0 group-hover:opacity-100 text-black/60 transition-opacity" />
          </button>

          {/* Minimize (Yellow) */}
          <button
            onClick={handleMinimize}
            type="button"
            title="Minimize"
            aria-label="Minimize window"
            className="w-3 h-3 rounded-full bg-[#FFBD2E] border border-[#DEA123]/60 flex items-center justify-center cursor-pointer transition-transform active:scale-90 relative overflow-hidden"
          >
            <SFSymbol name="minus" className="w-2 h-2 opacity-0 group-hover:opacity-100 text-black/60 transition-opacity" />
          </button>

          {/* Zoom / Maximize (Green) */}
          <button
            onClick={handleMaximize}
            type="button"
            title="Zoom"
            aria-label="Zoom window"
            className="w-3 h-3 rounded-full bg-[#27C93F] border border-[#1AAB29]/60 flex items-center justify-center cursor-pointer transition-transform active:scale-90 relative overflow-hidden"
          >
            <SFSymbol name="plus" className="w-2 h-2 opacity-0 group-hover:opacity-100 text-black/60 transition-opacity" />
          </button>
        </div>
      ) : (
        <div className="flex items-center gap-2">
          {/* Minimize Button (Dash —) */}
          <button
            onClick={handleMinimize}
            aria-label="Minimize window"
            className="w-8 h-8 rounded-control text-ink opacity-75 hover:opacity-100 hover:bg-surface-hover flex items-center justify-center cursor-pointer shrink-0 window-control-btn"
            style={{ transition: 'none' }}
            type="button"
          >
            <SFSymbol name="minus" className="w-4 h-4" />
          </button>

          {/* Maximize / Restore Button (Square ▢) */}
          <button
            onClick={handleMaximize}
            aria-label="Maximize window"
            className="w-8 h-8 rounded-control text-ink opacity-75 hover:opacity-100 hover:bg-surface-hover flex items-center justify-center cursor-pointer shrink-0 window-control-btn"
            style={{ transition: 'none' }}
            type="button"
          >
            <SFSymbol name="square" className="w-4 h-4" />
          </button>

          {/* Close Button (Cross ✕) */}
          <button
            onClick={handleClose}
            aria-label="Close window"
            className="w-8 h-8 rounded-control text-ink opacity-75 hover:opacity-100 hover:bg-primary hover:text-white flex items-center justify-center cursor-pointer shrink-0 window-control-btn"
            style={{ transition: 'none' }}
            type="button"
          >
            <SFSymbol name="xmark" className="w-4.5 h-4.5" />
          </button>
        </div>
      )}

      {/* Notifications Dropdown Popover */}
      <AnimatePresence>
        {showBell && showNotifications && (
          <motion.div
            initial={popoverDown.initial}
            animate={popoverDown.animate}
            exit={popoverDown.exit}
            transition={popoverDown.transition}
            style={{ transformOrigin: language === 'ar' ? 'top left' : 'top right' }}
            className="absolute top-10 right-0 w-80 max-h-[420px] flex flex-col ak-frame ak-frame-2xl/3.5 ak-frame-border border-line shadow-2xl backdrop-blur-2xl z-50 text-xs bg-surface-prompt text-ink isolate"
          >
          <div className="flex items-center justify-between font-semibold pb-2 border-b border-line shrink-0">
            <div className="flex items-center gap-2">
              <span>{language === 'ar' ? 'الإشعارات' : 'Notifications'}</span>
              {notifications.length > 0 && (
                <span className="text-3xs font-medium px-1.5 py-0.5 rounded-full bg-surface-hover opacity-70">
                  {notifications.length}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {notifications.length > 0 && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    clearAll();
                  }}
                  className="text-2xs text-ink-muted hover:text-ink transition-colors cursor-pointer"
                >
                  {language === 'ar' ? 'مسح الكل' : 'Clear All'}
                </button>
              )}
              <button
                aria-label={language === 'ar' ? 'إغلاق الإشعارات' : 'Close notifications'}
                onClick={(e) => {
                  e.stopPropagation();
                  closeNotifications();
                }}
                className="opacity-50 hover:opacity-100 p-0.5 rounded transition-opacity cursor-pointer flex items-center justify-center"
              >
                <SFSymbol name="xmark" className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {notifications.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-8 text-center space-y-2">
              <div className="w-10 h-10 rounded-full bg-surface-hover flex items-center justify-center text-ink-muted">
                <SFSymbol name="bell" className="w-5 h-5" />
              </div>
              <p className="font-medium opacity-80 text-xs">
                {language === 'ar' ? 'لا توجد إشعارات جديدة' : 'No new notifications'}
              </p>
              <p className="text-2xs max-w-[220px] text-ink-muted">
                {language === 'ar' ? 'ستظهر نشاطات الجلسة المشتركة هنا.' : 'Jam session activity will appear here.'}
              </p>
            </div>
          ) : (
            <div className="overflow-y-auto max-h-[340px] divide-y divide-line pe-1 mt-1 flex flex-col gap-1">
              {notifications.map((notif) => (
                <div
                  key={notif.id}
                  onClick={() => handleItemClick(notif)}
                  className="group relative ak-frame ak-frame-xl/2.5 hover:bg-surface-hover transition cursor-pointer flex items-start gap-2.5"
                >
                  {notif.coverUrl ? (
                    <img
                      src={notif.coverUrl}
                      alt=""
                      className="w-8 h-8 rounded-control object-cover shrink-0 mt-0.5"
                    />
                  ) : (
                    <div className="w-8 h-8 rounded-control bg-surface-hover border border-tint flex items-center justify-center text-ink-muted font-semibold text-3xs shrink-0 mt-0.5">
                      {notif.appName ? notif.appName.slice(0, 2).toUpperCase() : 'HF'}
                    </div>
                  )}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-1 mb-0.5">
                      <span className="text-2xs font-semibold truncate text-ink">
                        {notif.title}
                      </span>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          removeNotification(notif.id);
                        }}
                        className="opacity-0 group-hover:opacity-60 hover:!opacity-100 p-0.5 transition-opacity"
                        title="Delete"
                        aria-label={language === 'ar' ? 'حذف الإشعار' : 'Delete notification'}
                      >
                        <SFSymbol name="xmark" className="w-3 h-3" />
                      </button>
                    </div>
                    <p className="text-2xs text-ink-muted line-clamp-2 leading-relaxed">
                      {notif.message}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
