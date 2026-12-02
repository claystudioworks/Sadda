/**
 * VirtualList — renders only the rows near the viewport.
 *
 * Lists live inside a shared scroller (MainView's page container) under
 * arbitrary headers, so the list does not own its scroll element: it reads it
 * from <ScrollContainerProvider> (or an explicit `scrollRef`) and offsets
 * itself by its distance from the scroller's top (`scrollMargin`).
 *
 * Fixed-height rows only (every track row is h-14 / 71px queue rows), which
 * keeps it measurement-free: no per-row ResizeObservers, no layout thrash.
 * Selection / range-select stay correct because they work on list data, not
 * mounted DOM (see selectionStore).
 */
import React, { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';

type ScrollRef = React.RefObject<HTMLElement | null>;

const ScrollContainerContext = createContext<ScrollRef | null>(null);

/** Declares the element that scrolls the page content below it. */
export const ScrollContainerProvider: React.FC<{ scrollRef: ScrollRef; children: React.ReactNode }> = ({
  scrollRef,
  children,
}) => <ScrollContainerContext.Provider value={scrollRef}>{children}</ScrollContainerContext.Provider>;

export interface VirtualListProps<T> {
  items: readonly T[];
  /** Row height in px (excluding `gap`). */
  rowHeight: number;
  getKey: (item: T, index: number) => React.Key;
  renderItem: (item: T, index: number) => React.ReactNode;
  /** Space between rows in px (replaces a flex `gap`). */
  gap?: number;
  /** Rows rendered beyond each viewport edge. */
  overscan?: number;
  /** At or below this many rows the list renders plainly — virtualizing 12 rows buys nothing. */
  threshold?: number;
  /** Explicit scroller; defaults to the nearest ScrollContainerProvider. */
  scrollRef?: ScrollRef;
  className?: string;
}

/** Distance from the scroller's content top to `el`, tracked across layout changes above the list. */
function useScrollMargin(listRef: React.RefObject<HTMLDivElement | null>, scrollRef: ScrollRef | null, enabled: boolean) {
  const [margin, setMargin] = useState(0);

  useLayoutEffect(() => {
    const list = listRef.current;
    const scroller = scrollRef?.current;
    if (!enabled || !list || !scroller) return;

    const measure = () => {
      const next =
        list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      setMargin((prev) => (Math.abs(prev - next) < 0.5 ? prev : next));
    };
    measure();

    // Headers above the list can grow (wrapping, late text); the scroller's
    // children resizing is the signal that the list may have moved.
    const ro = new ResizeObserver(measure);
    ro.observe(scroller);
    Array.from(scroller.children).forEach((c) => ro.observe(c));
    ro.observe(list);
    return () => ro.disconnect();
  }, [listRef, scrollRef, enabled]);

  return margin;
}

function VirtualListInner<T>({
  items,
  rowHeight,
  getKey,
  renderItem,
  gap = 0,
  overscan = 8,
  threshold = 40,
  scrollRef: explicitScrollRef,
  className,
}: VirtualListProps<T>) {
  const contextScrollRef = useContext(ScrollContainerContext);
  const scrollRef = explicitScrollRef ?? contextScrollRef;
  const listRef = useRef<HTMLDivElement>(null);
  const virtualize = items.length > threshold && scrollRef !== null;
  const scrollMargin = useScrollMargin(listRef, scrollRef, virtualize);

  const virtualizer = useVirtualizer({
    count: virtualize ? items.length : 0,
    getScrollElement: () => scrollRef?.current ?? null,
    estimateSize: () => rowHeight,
    getItemKey: (index) => getKey(items[index], index),
    overscan,
    gap,
    scrollMargin,
  });

  if (!virtualize) {
    return (
      <div ref={listRef} className={className} style={{ display: 'flex', flexDirection: 'column', gap }}>
        {items.map((item, index) => (
          <React.Fragment key={getKey(item, index)}>{renderItem(item, index)}</React.Fragment>
        ))}
      </div>
    );
  }

  return (
    <div ref={listRef} className={className} style={{ position: 'relative', height: virtualizer.getTotalSize() }}>
      {virtualizer.getVirtualItems().map((v) => (
        <div
          key={v.key}
          data-index={v.index}
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: '100%',
            height: rowHeight,
            transform: `translateY(${v.start - scrollMargin}px)`,
          }}
        >
          {renderItem(items[v.index], v.index)}
        </div>
      ))}
    </div>
  );
}

export const VirtualList = VirtualListInner as <T>(props: VirtualListProps<T>) => React.ReactElement;
