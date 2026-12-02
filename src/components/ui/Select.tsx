import * as React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { cn } from '../../lib/utils';
import { SFSymbol } from '../icons/SFSymbol';
import { popoverDown } from '../../lib/animation-config';

// ============================================================================
// Types
// ============================================================================

export interface SelectOption {
  value: string;
  label: React.ReactNode;
  disabled?: boolean;
  icon?: React.ReactNode;
}

export interface BaseSelectProps {
  /** Placeholder text when no option is selected */
  placeholder?: string;
  /** Disable the select */
  disabled?: boolean;
  /** Additional container class */
  className?: string;
  /** Additional trigger class */
  triggerClassName?: string;
  /** Additional dropdown menu class */
  dropdownClassName?: string;
  /** Max items to display as text before showing count (multi-select) */
  maxDisplayCount?: number;
  /** Enable frosted glass effect */
  glass?: boolean;
  /** Size variant */
  size?: 'sm' | 'md' | 'lg';
  /** Optional icon on the left of trigger */
  leftIcon?: React.ReactNode;
}

export interface SingleSelectProps extends BaseSelectProps {
  type?: 'single';
  value?: string;
  defaultValue?: string;
  onChange?: (e: { target: { value: string } }) => void;
  onValueChange?: (value: string) => void;
  /** Show a search input in dropdown */
  searchable?: boolean | number;
  /** Options list */
  options?: SelectOption[];
  /** Option children */
  children?: React.ReactNode;
}

export interface MultiSelectProps extends BaseSelectProps {
  type: 'multiple';
  value?: string[];
  defaultValue?: string[];
  onChange?: (values: string[]) => void;
  onValueChange?: (values: string[]) => void;
  /** Options list */
  options?: SelectOption[];
  /** Option children */
  children?: React.ReactNode;
  /** Show tags below the trigger */
  showTags?: boolean;
  /** Show a search input in dropdown */
  searchable?: boolean | number;
}

export type SelectProps = SingleSelectProps | MultiSelectProps;

// ============================================================================
// Option Subcomponent (for JSX children usage)
// ============================================================================

export interface SelectOptionProps {
  value: string;
  children: React.ReactNode;
  disabled?: boolean;
  icon?: React.ReactNode;
}

export const SelectOptionItem: React.FC<SelectOptionProps> = () => null;
SelectOptionItem.displayName = 'Select.Option';

// ============================================================================
// Main Select Component (Darwin UI macOS Native Aesthetic)
// ============================================================================

const sizeClasses = {
  sm: 'h-7 text-xs px-2.5 rounded-control gap-1.5',
  md: 'h-9 text-sm px-3 rounded-xl gap-2',
  lg: 'h-10 text-base px-3.5 rounded-xl gap-2.5',
};

export const SelectBase = React.forwardRef<HTMLDivElement, SelectProps>((props, ref) => {
  const {
    placeholder = 'Select option...',
    disabled = false,
    className,
    triggerClassName,
    dropdownClassName,
    glass = true,
    size = 'md',
    leftIcon,
    options: rawOptions,
    children,
  } = props;

  const isMultiple = props.type === 'multiple';

  // Parse options from props or children
  const options: SelectOption[] = React.useMemo(() => {
    if (rawOptions && rawOptions.length > 0) {
      return rawOptions;
    }
    const extracted: SelectOption[] = [];
    React.Children.forEach(children, (child) => {
      if (React.isValidElement<SelectOptionProps>(child)) {
        extracted.push({
          value: child.props.value,
          label: child.props.children,
          disabled: child.props.disabled,
          icon: child.props.icon,
        });
      }
    });
    return extracted;
  }, [rawOptions, children]);

  // State
  const [isOpen, setIsOpen] = React.useState(false);
  const [searchQuery, setSearchQuery] = React.useState('');
  const containerRef = React.useRef<HTMLDivElement>(null);
  const searchInputRef = React.useRef<HTMLInputElement>(null);

  // Single select state
  const singleValue = !isMultiple ? (props as SingleSelectProps).value : undefined;
  const singleDefaultValue = !isMultiple ? (props as SingleSelectProps).defaultValue : undefined;
  const [internalSingleValue, setInternalSingleValue] = React.useState(
    singleValue !== undefined ? singleValue : singleDefaultValue || ''
  );
  const currentSingleValue = singleValue !== undefined ? singleValue : internalSingleValue;

  // Multi select state
  const multiValue = isMultiple ? (props as MultiSelectProps).value : undefined;
  const multiDefaultValue = isMultiple ? (props as MultiSelectProps).defaultValue : undefined;
  const [internalMultiValue, setInternalMultiValue] = React.useState<string[]>(
    multiValue !== undefined ? multiValue : multiDefaultValue || []
  );
  const currentMultiValue = multiValue !== undefined ? multiValue : internalMultiValue;

  // Close on click outside
  React.useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [isOpen]);

  // Focus search on open
  React.useEffect(() => {
    if (isOpen && searchInputRef.current) {
      setTimeout(() => searchInputRef.current?.focus(), 50);
    } else {
      setSearchQuery('');
    }
  }, [isOpen]);

  // Determine if searchable
  const isSearchable = React.useMemo(() => {
    const s = props.searchable;
    if (typeof s === 'boolean') return s;
    if (typeof s === 'number') return options.length >= s;
    return options.length > 10;
  }, [props.searchable, options.length]);

  // Filtered options
  const filteredOptions = React.useMemo(() => {
    if (!searchQuery.trim()) return options;
    const query = searchQuery.toLowerCase();
    return options.filter((opt) => {
      const labelStr = typeof opt.label === 'string' ? opt.label : String(opt.value);
      return labelStr.toLowerCase().includes(query) || opt.value.toLowerCase().includes(query);
    });
  }, [options, searchQuery]);

  // Handlers
  const handleSelectSingle = (val: string, optionDisabled?: boolean) => {
    if (optionDisabled) return;
    setInternalSingleValue(val);
    setIsOpen(false);

    if (!isMultiple) {
      const singleProps = props as SingleSelectProps;
      singleProps.onValueChange?.(val);
      singleProps.onChange?.({ target: { value: val } });
    }
  };

  const handleToggleMulti = (val: string, optionDisabled?: boolean) => {
    if (optionDisabled) return;
    const multiProps = props as MultiSelectProps;
    let next: string[];
    if (currentMultiValue.includes(val)) {
      next = currentMultiValue.filter((v) => v !== val);
    } else {
      next = [...currentMultiValue, val];
    }
    setInternalMultiValue(next);
    multiProps.onValueChange?.(next);
    multiProps.onChange?.(next);
  };

  // Selected label display
  const selectedDisplay = React.useMemo(() => {
    if (!isMultiple) {
      const found = options.find((o) => o.value === currentSingleValue);
      if (found) {
        return (
          <span className="flex items-center gap-2 truncate">
            {found.icon && <span className="shrink-0">{found.icon}</span>}
            <span className="truncate">{found.label}</span>
          </span>
        );
      }
      return <span className="text-ink-faint truncate">{placeholder}</span>;
    } else {
      if (currentMultiValue.length === 0) {
        return <span className="text-ink-faint truncate">{placeholder}</span>;
      }
      const maxCount = props.maxDisplayCount || 2;
      if (currentMultiValue.length <= maxCount) {
        const labels = currentMultiValue
          .map((v) => options.find((o) => o.value === v)?.label || v)
          .join(', ');
        return <span className="truncate">{labels}</span>;
      }
      return (
        <span className="truncate">
          {currentMultiValue.length} items selected
        </span>
      );
    }
  }, [isMultiple, currentSingleValue, currentMultiValue, options, placeholder, props.maxDisplayCount]);

  return (
    <div
      ref={containerRef}
      className={cn('relative inline-flex flex-col select-none text-start', className)}
    >
      {/* Trigger Button */}
      <button
        type="button"
        disabled={disabled}
        onClick={() => !disabled && setIsOpen((prev) => !prev)}
        className={cn(
          'relative w-full flex items-center justify-between font-medium outline-none transition duration-150 cursor-pointer border',
          sizeClasses[size],
          glass
            ? 'bg-black/[0.03] dark:bg-white/[0.04] hover:bg-black/[0.06] dark:hover:bg-white/[0.08] backdrop-blur-md border-tint-strong'
            : 'bg-surface-hover hover:bg-surface border-tint-strong',
          'text-ink shadow-2xs focus-visible:ring-2 focus-visible:ring-blue-500/50 focus-visible:border-blue-500',
          disabled && 'opacity-40 cursor-not-allowed pointer-events-none',
          isOpen && 'ring-2 ring-blue-500/40 border-blue-500/80',
          triggerClassName
        )}
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          {leftIcon && <span className="shrink-0 text-ink-faint">{leftIcon}</span>}
          <div className="truncate text-start">{selectedDisplay}</div>
        </div>

        {/* macOS Chevron indicator */}
        <div className="shrink-0 flex items-center text-ink-faint ps-1.5">
          <SFSymbol name="chevron.down" className={cn('w-3.5 h-3.5 transition-transform duration-200', isOpen && 'rotate-180')} />
        </div>
      </button>

      {/* Popover Dropdown Menu */}
      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={popoverDown.initial}
            animate={popoverDown.animate}
            exit={popoverDown.exit}
            transition={popoverDown.transition}
            className={cn(
              'absolute z-50 top-full left-0 mt-1.5 w-full min-w-[180px] max-h-60 overflow-hidden rounded-2xl border shadow-xl flex flex-col',
              glass
                ? 'bg-white/80 dark:bg-[#1C1C1E]/80 backdrop-blur-2xl border-tint-strong'
                : 'bg-surface border-tint-strong',
              dropdownClassName
            )}
          >
            {/* Search header */}
            {isSearchable && (
              <div className="p-2 border-b border-tint shrink-0">
                <div className="relative flex items-center">
                  <SFSymbol name="magnifyingglass" className="absolute left-2.5 w-3.5 h-3.5 text-ink-faint" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    autoComplete="off"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search"
                    className="w-full ps-8 pe-3 py-1 text-xs rounded-control bg-tint border border-transparent focus:border-blue-500/50 outline-none text-ink placeholder-ink-faint"
                  />
                </div>
              </div>
            )}

            {/* Options List */}
            <div className="overflow-y-auto overflow-x-hidden p-1 space-y-0.5 max-h-48 scrollbar-thin">
              {filteredOptions.length === 0 ? (
                <div className="py-4 text-center text-xs text-ink-faint">
                  No options found
                </div>
              ) : (
                filteredOptions.map((opt) => {
                  const isSelected = !isMultiple
                    ? opt.value === currentSingleValue
                    : currentMultiValue.includes(opt.value);

                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={opt.disabled}
                      onClick={() =>
                        !isMultiple
                          ? handleSelectSingle(opt.value, opt.disabled)
                          : handleToggleMulti(opt.value, opt.disabled)
                      }
                      className={cn(
                        'w-full flex items-center justify-between px-2.5 py-1.5 text-xs font-medium rounded-control transition-colors cursor-pointer text-start',
                        isSelected
                          ? 'bg-blue-500 text-white font-semibold'
                          : 'text-ink hover:bg-black/5 dark:hover:bg-white/10 active:bg-black/10 dark:active:bg-white/15',
                        opt.disabled && 'opacity-40 cursor-not-allowed pointer-events-none'
                      )}
                    >
                      <div className="flex items-center gap-2 truncate">
                        {opt.icon && (
                          <span className={cn('shrink-0', isSelected ? 'text-white' : 'text-ink-faint')}>
                            {opt.icon}
                          </span>
                        )}
                        <span className="truncate">{opt.label}</span>
                      </div>

                      {/* macOS Checkmark */}
                      {isSelected && (
                        <SFSymbol name="checkmark" className="w-3.5 h-3.5 shrink-0 text-white ms-2" />
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* MultiSelect Tags display if showTags is enabled */}
      {isMultiple && (props as MultiSelectProps).showTags && currentMultiValue.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-2">
          {currentMultiValue.map((val) => {
            const opt = options.find((o) => o.value === val);
            return (
              <span
                key={val}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-control text-xs font-medium bg-black/5 dark:bg-white/10 text-ink border border-black/5 dark:border-white/10 shadow-2xs"
              >
                {opt?.icon && <span className="shrink-0 text-ink-faint">{opt.icon}</span>}
                <span>{opt?.label || val}</span>
                {!disabled && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleToggleMulti(val, false);
                    }}
                    className="opacity-50 hover:opacity-100 transition-opacity p-0.5 rounded-full hover:bg-tint-strong cursor-pointer"
                    aria-label={`Remove ${opt?.label || val}`}
                  >
                    <SFSymbol name="xmark" className="w-2.5 h-2.5" />
                  </button>
                )}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
});

SelectBase.displayName = 'Select';

export const MultiSelect = React.forwardRef<
  HTMLDivElement,
  Omit<MultiSelectProps, 'type'>
>((props, ref) => {
  return <SelectBase {...props} type="multiple" ref={ref} />;
});
MultiSelect.displayName = 'MultiSelect';

export type SelectComponentType = typeof SelectBase & {
  Option: typeof SelectOptionItem;
  Multiple: typeof MultiSelect;
};

export const Select = SelectBase as SelectComponentType;
Select.Option = SelectOptionItem;
Select.Multiple = MultiSelect;
