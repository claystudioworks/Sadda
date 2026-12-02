import React, { useImperativeHandle, useRef } from 'react';
import { Input } from '@pikoloo/darwin-ui';
import { SFSymbol } from '../icons/SFSymbol';

export interface SearchInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size'> {
  inputSize?: 'sm' | 'md' | 'lg';
  onClear?: () => void;
  showShortcut?: boolean;
  shortcutText?: string;
  wrapperClassName?: string;
}

export const SearchInput = React.forwardRef<HTMLInputElement, SearchInputProps>(
  ({ value, onClear, inputSize = 'md', showShortcut: _showShortcut, shortcutText: _shortcutText,
    wrapperClassName, className, placeholder = 'Search...', id = 'darwin-search-input', ...props }, ref) => {
    const inputRef = useRef<HTMLInputElement>(null);
    useImperativeHandle(ref, () => inputRef.current as HTMLInputElement);
    const hasValue = Boolean(value && String(value).length > 0);

    return (
      <div className={`relative w-full ${wrapperClassName || ''}`}>
      <Input
        {...props}
        ref={inputRef}
        id={id}
        type="text"
        size={inputSize}
        value={value}
        placeholder={placeholder}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        className={`${className || ''} ${hasValue && onClear ? 'pe-9' : ''}`}
        leftIcon={<SFSymbol name="magnifyingglass" className="block w-4 h-4" strokeWidth={2} />}
      />
        {hasValue && onClear && (
          <button
            type="button"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onClear();
              inputRef.current?.focus();
            }}
            className="absolute end-3 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-200 cursor-pointer"
            title="Clear search"
            aria-label="Clear search"
          >
            <SFSymbol name="xmark.circle.fill" className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    );
  }
);

SearchInput.displayName = 'SearchInput';
