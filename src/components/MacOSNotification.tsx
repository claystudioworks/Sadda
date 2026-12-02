import React, { useState, useEffect, useRef } from 'react';
import { motion } from 'framer-motion';
import { ActiveMacOSNotification } from '../types';
import saddaLogoUrl from '../assets/sadda-logo.png';
import { SFSymbol } from './icons/SFSymbol';

interface MacOSNotificationProps {
  notification: ActiveMacOSNotification;
  onDismiss: (id: string) => void;
  onAction?: (notification: ActiveMacOSNotification) => void;
}

export const MacOSNotification: React.FC<MacOSNotificationProps> = ({
  notification,
  onDismiss,
  onAction,
}) => {
  const [isHovered, setIsHovered] = useState(false);
  const remainingTimeRef = useRef<number>(notification.duration ?? 5000);
  const startTimeRef = useRef<number>(Date.now());
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const duration = notification.duration ?? 5000;
  const isAutoDismiss = duration > 0;

  // Handle timer with pause-on-hover
  useEffect(() => {
    if (!isAutoDismiss) return;

    if (isHovered) {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      const elapsed = Date.now() - startTimeRef.current;
      remainingTimeRef.current = Math.max(0, remainingTimeRef.current - elapsed);
    } else {
      startTimeRef.current = Date.now();
      timerRef.current = setTimeout(() => {
        onDismiss(notification.id);
      }, remainingTimeRef.current);
    }

    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
    };
  }, [isHovered, isAutoDismiss, notification.id, onDismiss]);

  const handleCardClick = (e: React.MouseEvent) => {
    // If click was on close button or action button, ignore
    if ((e.target as HTMLElement).closest('button')) {
      return;
    }
    if (notification.onClick) {
      notification.onClick();
    } else if (onAction) {
      onAction(notification);
    }
  };

  const handleActionClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (typeof notification.action === 'object') {
      if ('onClick' in notification.action && typeof notification.action.onClick === 'function') {
        notification.action.onClick();
      } else if (onAction) {
        onAction(notification);
      }
    }
    onDismiss(notification.id);
  };

  const handleDismissClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (notification.onClose) {
      notification.onClose();
    }
    onDismiss(notification.id);
  };

  // Render Icon
  const renderIcon = () => {
    const icon = notification.icon;
    const coverUrl = notification.coverUrl || (typeof icon === 'string' && (icon.startsWith('http') || icon.startsWith('data:') || icon.startsWith('/')) ? icon : undefined);

    if (coverUrl) {
      return (
        <img
          src={coverUrl}
          alt="Notification Icon"
          className="w-full h-full object-cover rounded-lg"
          onError={(e) => {
            // Fallback if image fails to load
            (e.target as HTMLElement).style.display = 'none';
          }}
        />
      );
    }

    if (React.isValidElement(icon)) {
      return icon;
    }

    // Provider specific icons
    const provider = notification.provider || (typeof icon === 'string' ? icon.toLowerCase() : '');
    
    if (provider === 'soundcloud') {
      return (
        <div className="w-full h-full rounded-lg bg-gradient-to-br from-[#ff7700] to-[#ff3300] flex items-center justify-center shadow-inner">
          <SFSymbol name="soundcloud" className="w-5 h-5 text-white" />
        </div>
      );
    }

    if (provider === 'spotify') {
      return (
        <div className="w-full h-full rounded-lg bg-[#1DB954] flex items-center justify-center shadow-inner">
          <SFSymbol name="spotify" className="w-5 h-5 text-black" />
        </div>
      );
    }

    if (provider === 'jam') {
      return (
        <div className="w-full h-full rounded-lg bg-primary flex items-center justify-center">
          <SFSymbol name="music.quarternote.3" className="w-5 h-5 text-white" />
        </div>
      );
    }

    // Default Sadda App Icon
    return (
      <div className="w-full h-full ak-frame ak-frame-lg/1 bg-neutral-900/90 flex items-center justify-center overflow-hidden shadow-inner ak-frame-border border-white/10">
        <img
          src={saddaLogoUrl}
          alt="Sadda"
          className="w-full h-full object-contain"
        />
      </div>
    );
  };

  const appName = notification.appName || (notification.provider ? notification.provider.toUpperCase() : 'Sadda');
  const timeLabel = notification.timeLabel || 'now';
  const bodyText = notification.message || notification.body || '';
  const actionLabel = notification.action?.label;

  return (
    <motion.div
      initial={{ x: 420, opacity: 0, scale: 0.95 }}
      animate={{ x: 0, opacity: 1, scale: 1 }}
      exit={{ x: 420, opacity: 0, scale: 0.92, transition: { duration: 0.32, ease: [0.4, 0, 1, 1] } }}
      transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
      drag="x"
      dragConstraints={{ left: 0, right: 350 }}
      dragElastic={{ right: 0.5, left: 0.1 }}
      onDragEnd={(_, info) => {
        if (info.offset.x > 80 || info.velocity.x > 400) {
          onDismiss(notification.id);
        }
      }}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      onClick={handleCardClick}
      data-composition-id="macos-notification"
      className="group relative select-none w-[380px] max-w-[calc(100vw-32px)] cursor-pointer overflow-hidden rounded-[16px] p-4 text-start pointer-events-auto font-text"
      style={{
        background: 'rgba(30, 30, 30, 0.85)',
        backdropFilter: 'blur(40px)',
        WebkitBackdropFilter: 'blur(40px)',
        boxShadow: '0 8px 32px rgba(0, 0, 0, 0.45), inset 0 0 0 0.5px rgba(255, 255, 255, 0.12)',
        border: '1px solid rgba(255, 255, 255, 0.08)',
      }}
    >


      {/* Hover Close Button (macOS style circle button) */}
      <button
        type="button"
        onClick={handleDismissClick}
        title="Close"
        aria-label="Dismiss notification"
        className="absolute top-2 right-2 w-5 h-5 rounded-full bg-white/10 hover:bg-white/25 text-white/70 hover:text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition duration-150 z-20 cursor-pointer"
      >
        <SFSymbol name="xmark" size={10} className="shrink-0" />
      </button>

      <div className="flex items-start gap-3">
        {/* App Icon */}
        <div className="app-icon w-9 h-9 rounded-lg flex-shrink-0 overflow-hidden shadow-sm">
          {renderIcon()}
        </div>

        {/* Content */}
        <div className="notification-content flex-1 min-w-0 pe-2">
          {/* Header (App Name + Time Label) */}
          <div className="notification-header flex justify-between items-center mb-[2px]">
            <span className="app-name text-xs-plus font-semibold text-white/50 truncate me-2">
              {appName}
            </span>
            <span className="time-label text-xs-plus font-normal text-white/35 flex-shrink-0">
              {timeLabel}
            </span>
          </div>

          {/* Title */}
          <div className="notification-title text-sm-plus font-semibold text-white leading-[1.3] mb-[2px] truncate">
            {notification.title}
          </div>

          {/* Body */}
          {bodyText && (
            <div
              className="notification-body text-xs-plus font-normal text-white/60 leading-[1.35]"
              style={{
                display: '-webkit-box',
                WebkitLineClamp: 2,
                WebkitBoxOrient: 'vertical',
                overflow: 'hidden',
              }}
            >
              {bodyText}
            </div>
          )}

          {/* Optional Action Button */}
          {actionLabel && (
            <div className="mt-2.5 flex justify-end">
              <button
                type="button"
                onClick={handleActionClick}
                className="px-3 py-1 text-xs font-medium rounded-full bg-white/15 hover:bg-white/25 text-white transition-colors duration-150 shadow-sm cursor-pointer"
              >
                {actionLabel}
              </button>
            </div>
          )}
        </div>
      </div>
    </motion.div>
  );
};
