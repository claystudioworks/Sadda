import React, { useState, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { usePlayerStatic } from '../context/PlayerContext';
import { WindowControls } from './WindowControls';
import { SFSymbol } from './icons/SFSymbol';
import { SearchInput } from './common/SearchInput';
import { Tooltip, TooltipTrigger, TooltipContent } from '@pikoloo/darwin-ui';
import { createLogger } from '../utils/logger';
import { popoverDown } from '../lib/animation-config';

const log = createLogger('Topbar');

export const Topbar: React.FC = () => {
  const {
    searchQuery,
    setSearchQuery,
    currentView,
    setCurrentView,
    replaceCurrentView,
    searchHistory,
    addSearchHistory,
    removeSearchHistory,
    clearSearchHistory,
    language,
    t,
    isSidebarCollapsed,
    toggleSidebar,
    canGoBack,
    canGoForward,
    goBack,
    goForward
  } = usePlayerStatic();

  const [isFocused, setIsFocused] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const openHistory = () => {
    setShowHistory(true);
  };

  const closeHistory = () => {
    setShowHistory(false);
    setIsFocused(false);
  };

  useEffect(() => {
    if (isFocused && searchHistory.length > 0) {
      openHistory();
    } else if (!isFocused && showHistory) {
      closeHistory();
    }
  }, [isFocused, searchHistory.length]);

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setSearchQuery(val);
    if (val.trim()) {
      log.debug('Enter search', { query: val.trim() });
      // First keystroke pushes one search entry; subsequent keystrokes
      // REPLACE it in place so typing never spams the back stack.
      if (currentView !== 'search') setCurrentView('search');
      else replaceCurrentView('search');
    } else {
      // Clearing the box navigates nowhere — the empty search view stays
      // put, so Back still returns to the pre-search page.
      log.debug('Clear search (stay)', { query: '' });
    }
  };

  const handleSelectHistoryItem = (queryText: string) => {
    setSearchQuery(queryText);
    setCurrentView('search');
    closeHistory();
  };

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        closeHistory();
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showHistory]);

  return (
    // One row at every width. Left and right regions are equal-width flex
    // siblings (flex-1 basis-0), so the search box sits at the exact centre of
    // the window and the window controls hug the right edge. The old
    // viewport-breakpoint grid dropped search to a second row and un-centred
    // it whenever the webview reported < 768px (DPI scaling / UI zoom).
    <div
      data-tauri-drag-region
      className="flex items-center gap-4 h-[52px] px-3 select-none relative transition-colors duration-300 border-b bg-canvas border-line"
    >
      <div data-tauri-drag-region className="flex flex-1 basis-0 min-w-0 items-center gap-1 justify-start">
        {/* Toggle Sidebar Tooltip */}
        <Tooltip delayDuration={150}>
          <TooltipTrigger asChild>
            <button
              aria-label={language === 'ar' ? 'الشريط الجانبي' : 'Sidebar'}
              onClick={() => {
                log.debug('Toggle sidebar', { collapsed: !isSidebarCollapsed });
                toggleSidebar();
              }}
              className="w-8 h-8 rounded-control text-ink opacity-75 hover:opacity-100 hover:bg-surface-hover transition cursor-pointer flex items-center justify-center shrink-0"
              type="button"
            >
              <SFSymbol name="sidebar.left" className="w-5 h-5" strokeWidth={1.8} />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6} glass>
            {language === 'ar' ? 'الشريط الجانبي' : 'Sidebar'}
          </TooltipContent>
        </Tooltip>

        {/* Profile Button Tooltip */}
        <Tooltip delayDuration={150}>
          <TooltipTrigger asChild>
            <button
              aria-label={language === 'ar' ? 'الملف الشخصي' : 'Profile'}
              onClick={() => setCurrentView('profile')}
              className={`w-8 h-8 rounded-control text-ink opacity-75 hover:opacity-100 hover:bg-surface-hover transition cursor-pointer flex items-center justify-center shrink-0 ${
                currentView === 'profile' ? 'opacity-100 font-semibold bg-surface-hover' : ''
              }`}
              type="button"
            >
              <SFSymbol name="person.crop.circle" className="w-5 h-5" strokeWidth={1.8} />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6} glass>
            {language === 'ar' ? 'الملف الشخصي' : 'Profile'}
          </TooltipContent>
        </Tooltip>

        {/* Back Button Tooltip */}
        <Tooltip delayDuration={200}>
          <TooltipTrigger asChild>
            <button
              aria-label={language === 'ar' ? 'رجوع' : 'Back'}
              onClick={goBack}
              disabled={!canGoBack}
              className={`w-8 h-8 rounded-control text-ink transition flex items-center justify-center shrink-0 ${
                canGoBack
                  ? 'opacity-75 hover:opacity-100 hover:bg-surface-hover cursor-pointer'
                  : 'opacity-30 cursor-not-allowed'
              }`}
              type="button"
            >
              <SFSymbol name={language === 'ar' ? 'chevron.right' : 'chevron.left'} className="w-4 h-4" strokeWidth={2.2} />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6} glass>
            {language === 'ar' ? 'رجوع' : 'Back'}
          </TooltipContent>
        </Tooltip>

        {/* Forward Button Tooltip */}
        <Tooltip delayDuration={200}>
          <TooltipTrigger asChild>
            <button
              aria-label={language === 'ar' ? 'تقدم' : 'Forward'}
              onClick={goForward}
              disabled={!canGoForward}
              className={`w-8 h-8 rounded-control text-ink transition flex items-center justify-center shrink-0 ${
                canGoForward
                  ? 'opacity-75 hover:opacity-100 hover:bg-surface-hover cursor-pointer'
                  : 'opacity-30 cursor-not-allowed'
              }`}
              type="button"
            >
              <SFSymbol name={language === 'ar' ? 'chevron.left' : 'chevron.right'} className="w-4 h-4" strokeWidth={2.2} />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6} glass>
            {language === 'ar' ? 'تقدم' : 'Forward'}
          </TooltipContent>
        </Tooltip>
      </div>

      {/* Centre: shrinks with the window instead of wrapping to a new row. */}
      <div className="relative w-full max-w-lg min-w-[160px] shrink" ref={containerRef}>
        <SearchInput
          id="topbar-search-input"
          value={searchQuery}
          onChange={handleSearchChange}
          onFocus={() => setIsFocused(true)}
          onKeyDown={(e) => {
            // Enter commits the query to Recent Searches right away (typing
            // otherwise commits after an idle pause; see NavigationContext).
            if (e.key === 'Enter' && searchQuery.trim()) addSearchHistory(searchQuery);
          }}
          onClear={() => {
            setSearchQuery('');
            setCurrentView('home');
            closeHistory();
          }}
          placeholder={t.searchPh}
          inputSize="md"
          wrapperClassName="w-full !rounded-xl"
        />

        <AnimatePresence>
          {showHistory && searchHistory.length > 0 && (
            <motion.div
              initial={popoverDown.initial}
              animate={popoverDown.animate}
              exit={popoverDown.exit}
              transition={popoverDown.transition}
              style={{ transformOrigin: 'top center' }}
              className="absolute left-0 right-0 top-11 z-50 ak-frame ak-frame-2xl/1.5 ak-frame-border border-line space-y-1 backdrop-blur-2xl shadow-2xl bg-surface-prompt/95 text-ink shadow-popover overflow-hidden"
            >
              <div className="flex items-center justify-between px-2.5 py-1.5 text-xs text-ink-muted font-medium border-b border-line mb-0.5">
                <span>{language === 'ar' ? 'البحوث الأخيرة' : 'Recent Searches'}</span>
                <button
                  onClick={() => {
                    log.debug('Clear search history');
                    clearSearchHistory();
                    setShowHistory(false);
                  }}
                  className="text-2xs text-link hover:underline cursor-pointer"
                >
                  {language === 'ar' ? 'مسح الكل' : 'Clear All'}
                </button>
              </div>
              <div className="max-h-60 overflow-y-auto space-y-0.5 custom-scrollbar">
                {searchHistory.map((queryText, idx) => (
                  <div
                    key={idx}
                    onClick={() => handleSelectHistoryItem(queryText)}
                    className="flex items-center justify-between px-2.5 py-2 rounded-xl hover:bg-surface-hover cursor-pointer text-xs group text-ink hover:text-ink transition-colors"
                  >
                    <div className="flex items-center gap-2.5 truncate">
                      <SFSymbol name="clock" className="w-3.5 h-3.5 text-ink-muted group-hover:text-ink shrink-0" />
                      <span className="truncate">{queryText}</span>
                    </div>
                    <button
                      aria-label={language === 'ar' ? 'إزالة من سجل البحث' : 'Remove from search history'}
                      onClick={(e) => {
                        e.stopPropagation();
                        log.debug('Remove search history item', { query: queryText });
                        if (searchHistory.length === 1) {
                          setShowHistory(false);
                        }
                        removeSearchHistory(queryText);
                      }}
                      className="opacity-0 group-hover:opacity-60 hover:!opacity-100 ak-frame ak-frame-control/1 text-xs flex items-center justify-center cursor-pointer text-ink-muted hover:text-ink transition-opacity"
                    >
                      <SFSymbol name="xmark" className="w-3 h-3" strokeWidth={2} />
                    </button>
                  </div>
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Right Tools & Window Controls */}
      <div data-tauri-drag-region className="flex flex-1 basis-0 min-w-0 items-center gap-3 justify-end">
        {/* Custom Windows Titlebar Controls (Bell, Minimize, Maximize, Close) */}
        <WindowControls />
      </div>
    </div>
  );
};
