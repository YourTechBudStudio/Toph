import { useVirtualizer } from '@tanstack/react-virtual';
import { Search, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';

import type { DesktopApi, PolishRulePresetSummary } from '@toph/desktop-contracts';

import { DictationCard } from '../dictation-card';
import { useDictationHistory } from './use-dictation-history';

const PREFETCH_THRESHOLD_ITEMS = 5;

export function DictationHistoryList({
  client,
  historyRevision,
  rulePresets,
  scrollContainerRef,
  emptyState,
}: {
  client: DesktopApi;
  historyRevision: number;
  rulePresets: PolishRulePresetSummary[];
  scrollContainerRef: RefObject<HTMLElement | null>;
  emptyState: ReactNode;
}) {
  const {
    query,
    setQuery,
    clearQuery,
    activeQuery,
    items,
    hasMore,
    isInitialLoading,
    isLoadingMore,
    error,
    loadMore,
  } = useDictationHistory({ client, historyRevision });

  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);

  useLayoutEffect(() => {
    const updateOffset = () => {
      const listEl = listContainerRef.current;
      const scrollEl = scrollContainerRef.current;
      if (!listEl || !scrollEl) {
        return;
      }
      const nextMargin = Math.max(
        0,
        listEl.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop,
      );
      setScrollMargin(nextMargin);
    };
    updateOffset();
    window.addEventListener('resize', updateOffset);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(updateOffset);
      if (scrollContainerRef.current) {
        observer.observe(scrollContainerRef.current);
      }
      if (listContainerRef.current?.parentElement) {
        observer.observe(listContainerRef.current.parentElement);
      }
    }
    return () => {
      window.removeEventListener('resize', updateOffset);
      observer?.disconnect();
    };
  }, [error, items.length, scrollContainerRef]);

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => 96,
    overscan: 6,
    scrollMargin,
    initialRect: { width: 720, height: 600 },
    observeElementRect: (instance, cb) => {
      const element = instance.scrollElement;
      if (!element) {
        return;
      }
      const emit = () => {
        const rect = element.getBoundingClientRect();
        if (rect.height > 0) {
          cb({ width: rect.width, height: rect.height });
        }
      };
      emit();
      if (typeof ResizeObserver === 'undefined') {
        return;
      }
      const observer = new ResizeObserver(emit);
      observer.observe(element);
      return () => {
        observer.disconnect();
      };
    },
    getItemKey: (index) => items[index]?.id ?? index,
  });

  const virtualItems = virtualizer.getVirtualItems();
  const lastVirtualIndex = virtualItems.at(-1)?.index ?? -1;

  useEffect(() => {
    if (
      lastVirtualIndex >= 0 &&
      lastVirtualIndex >= items.length - PREFETCH_THRESHOLD_ITEMS &&
      hasMore &&
      !isLoadingMore
    ) {
      loadMore();
    }
  }, [hasMore, isLoadingMore, items.length, lastVirtualIndex, loadMore]);

  const isSearching = activeQuery.trim().length > 0;

  return (
    <section>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="m-0 font-display text-lg tracking-[-0.02em] text-text-secondary">Recent</h2>

        <div className="relative w-full max-w-64">
          <Search
            size={14}
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-text-tertiary"
          />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search dictations…"
            aria-label="Search dictations"
            className="w-full rounded-full border border-white/8 bg-white/4 py-1.5 pr-8 pl-8 text-sm text-text-primary placeholder:text-text-tertiary transition-colors duration-150 focus:border-white/20 focus:bg-white/6 focus:outline-hidden [&::-webkit-search-cancel-button]:hidden"
          />
          {query.length > 0 && (
            <button
              type="button"
              onClick={clearQuery}
              aria-label="Clear search"
              className="absolute top-1/2 right-2 inline-flex size-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-text-tertiary transition-colors hover:bg-white/8 hover:text-text-primary"
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="mb-3 rounded-2xl border border-accent-red/20 bg-accent-red/10 px-4 py-3 text-sm text-accent-red"
        >
          {error}
        </div>
      )}

      {items.length > 0 ? (
        <div ref={listContainerRef}>
          <div
            className="relative overflow-hidden rounded-3xl border border-white/6 bg-canvas-elevated/55"
            style={{ height: `${virtualizer.getTotalSize()}px` }}
          >
            {virtualItems.map((virtualRow) => {
              const session = items[virtualRow.index];
              if (!session) {
                return null;
              }
              const isLast = virtualRow.index === items.length - 1;
              return (
                <div
                  key={virtualRow.key}
                  data-index={virtualRow.index}
                  ref={virtualizer.measureElement}
                  className={isLast ? undefined : 'border-b border-white/6'}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    transform: `translateY(${virtualRow.start - virtualizer.options.scrollMargin}px)`,
                  }}
                >
                  <DictationCard session={session} rulePresets={rulePresets} client={client} />
                </div>
              );
            })}
          </div>

          {hasMore && (
            <div className="mt-3 flex justify-center">
              <button
                type="button"
                onClick={loadMore}
                disabled={isLoadingMore}
                className="cursor-pointer rounded-full border border-white/8 bg-white/3 px-4 py-1.5 text-xs font-medium text-text-secondary transition-colors hover:bg-white/7 hover:text-text-primary disabled:cursor-default disabled:opacity-60"
              >
                {isLoadingMore ? 'Loading more…' : 'Load more'}
              </button>
            </div>
          )}
        </div>
      ) : isInitialLoading ? (
        <div className="rounded-2xl border border-white/6 bg-white/2 p-6 text-center text-sm text-text-tertiary">
          Loading dictations…
        </div>
      ) : isSearching ? (
        <div className="grid gap-1.5 rounded-2xl border border-dashed border-white/10 bg-white/2 p-6 text-center">
          <p className="m-0 font-display text-base text-text-primary">No matching dictations</p>
          <span className="text-sm text-text-secondary">
            Try a different keyword or clear your search.
          </span>
        </div>
      ) : (
        emptyState
      )}
    </section>
  );
}
