import React from 'react';
import { SFSymbol, type SFSymbolName } from '../icons/SFSymbol';
import { cn } from '../../lib/utils';

/**
 * Single empty-state pattern for the whole app.
 * Circle tint icon + title + optional message + optional action.
 */
export const EmptyState: React.FC<{
  icon?: SFSymbolName;
  title: string;
  message?: string;
  action?: React.ReactNode;
  className?: string;
}> = ({ icon = 'music.note', title, message, action, className }) => (
  <div className={cn('flex flex-col items-center justify-center py-16 text-center animate-fade-in', className)}>
    <div className="w-16 h-16 rounded-full bg-tint flex items-center justify-center mb-4">
      <SFSymbol name={icon} className="w-7 h-7 text-neutral-400" />
    </div>
    <p className="text-sm text-ink-muted">{title}</p>
    {message && <p className="text-xs text-ink-faint mt-1 max-w-xs">{message}</p>}
    {action && <div className="mt-4">{action}</div>}
  </div>
);
