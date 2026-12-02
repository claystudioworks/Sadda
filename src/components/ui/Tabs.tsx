import React, { createContext, useContext, useId } from 'react';
import { motion } from 'framer-motion';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

interface TabsContextValue {
  value: string;
  onValueChange: (val: string) => void;
  glass?: boolean;
  tabId: string;
}

const TabsContext = createContext<TabsContextValue | undefined>(undefined);

function useTabsContext() {
  const context = useContext(TabsContext);
  if (!context) {
    throw new Error('Tabs components must be used within a Tabs provider');
  }
  return context;
}

export interface TabsProps {
  value: string;
  onValueChange: (value: string) => void;
  children: React.ReactNode;
  className?: string;
  glass?: boolean;
  id?: string;
}

export const Tabs: React.FC<TabsProps> = ({
  value,
  onValueChange,
  children,
  className,
  glass = false,
  id,
}) => {
  const autoId = useId();
  const tabId = id || autoId;

  return (
    <TabsContext.Provider value={{ value, onValueChange, glass, tabId }}>
      <div className={cn('w-full', className)}>{children}</div>
    </TabsContext.Provider>
  );
};

export interface TabsListProps {
  children: React.ReactNode;
  className?: string;
}

export const TabsList: React.FC<TabsListProps> = ({ children, className }) => {
  const { glass } = useTabsContext();

  return (
    <div
      role="tablist"
      className={cn(
        'inline-flex h-10 items-center justify-center ak-frame ak-frame-xl/1 text-zinc-800 dark:text-zinc-200 ak-frame-border select-none',
        glass
          ? 'bg-white/60 dark:bg-zinc-900/60 backdrop-blur-xl border-white/20 dark:border-white/10'
          : 'bg-tint backdrop-blur-sm border-tint-strong',
        className
      )}
    >
      {children}
    </div>
  );
};

export interface TabsTriggerProps {
  value: string;
  children: React.ReactNode;
  className?: string;
  disabled?: boolean;
  icon?: React.ReactNode;
}

export const TabsTrigger: React.FC<TabsTriggerProps> = ({
  value,
  children,
  className,
  disabled,
  icon,
}) => {
  const { value: selectedValue, onValueChange, tabId } = useTabsContext();
  const isSelected = selectedValue === value;

  return (
    <button
      type="button"
      id={`tab-${value}`}
      role="tab"
      aria-selected={isSelected}
      // Only point at the panel that is actually rendered: callers show one
      // panel at a time, so an unconditional aria-controls dangles for the
      // inactive tabs (axe: aria-valid-attr-value).
      aria-controls={isSelected ? `tabpanel-${value}` : undefined}
      disabled={disabled}
      onClick={() => onValueChange(value)}
      className={cn(
        'relative inline-flex items-center justify-center whitespace-nowrap rounded-control px-3 py-1.5 text-sm font-medium transition-colors outline-none cursor-pointer focus-visible:ring-2 focus-visible:ring-blue-500/50 focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-50',
        className
      )}
    >
      {isSelected && (
        <motion.span
          layoutId={`active-tab-${tabId}`}
          className="absolute inset-0 bg-tint-strong rounded-control shadow-xs"
          transition={{ type: 'spring', bounce: 0.12, duration: 0.35 }}
        />
      )}
      <span
        className={cn(
          'relative z-10 inline-flex items-center gap-2 transition-colors duration-150',
          isSelected
            ? 'text-zinc-900 dark:text-zinc-100 font-semibold'
            : 'text-zinc-700 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100 font-medium'
        )}
      >
        {icon && <span className="w-4 h-4 shrink-0 flex items-center justify-center [&>svg]:w-full [&>svg]:h-full">{icon}</span>}
        {children}
      </span>
    </button>
  );
};

export interface TabsContentProps {
  value: string;
  children: React.ReactNode;
  className?: string;
}

export const TabsContent: React.FC<TabsContentProps> = ({
  value,
  children,
  className,
}) => {
  const { value: selectedValue } = useTabsContext();
  if (selectedValue !== value) return null;

  return (
    <motion.div
      id={`tabpanel-${value}`}
      role="tabpanel"
      aria-labelledby={`tab-${value}`}
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={{ duration: 0.15, ease: 'easeOut' }}
      className={cn('mt-2 focus-visible:outline-none', className)}
    >
      {children}
    </motion.div>
  );
};
