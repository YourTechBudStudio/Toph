import { useCallback, useEffect, useRef, useState } from 'react';

import {
  MAX_HISTORY_PAGE_LIMIT,
  type DesktopApi,
  type DictationSessionRecord,
  type HistoryCursor,
} from '@toph/desktop-contracts';

export const HISTORY_PAGE_SIZE = 25;
const SEARCH_DEBOUNCE_MS = 180;

export interface DictationHistoryState {
  query: string;
  setQuery: (next: string) => void;
  clearQuery: () => void;
  activeQuery: string;
  items: DictationSessionRecord[];
  totalCount: number;
  hasMore: boolean;
  isInitialLoading: boolean;
  isLoadingMore: boolean;
  error: string | null;
  loadMore: () => void;
}

export function useDictationHistory({
  client,
  historyRevision,
}: {
  client: Pick<DesktopApi, 'listHistory'>;
  historyRevision: number;
}): DictationHistoryState {
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [items, setItems] = useState<DictationSessionRecord[]>([]);
  const [nextCursor, setNextCursor] = useState<HistoryCursor | null>(null);
  const [totalCount, setTotalCount] = useState(0);
  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const requestGenerationRef = useRef(0);
  const loadedCountRef = useRef(0);
  const lastFetchedQueryRef = useRef<string | null>(null);
  const loadingMoreRef = useRef(false);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length === 0) {
      setDebouncedQuery('');
      return;
    }

    const timer = setTimeout(() => {
      setDebouncedQuery(query);
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
    };
  }, [query]);

  useEffect(() => {
    const queryChanged = lastFetchedQueryRef.current !== debouncedQuery;
    const limit = queryChanged
      ? HISTORY_PAGE_SIZE
      : Math.min(MAX_HISTORY_PAGE_LIMIT, Math.max(HISTORY_PAGE_SIZE, loadedCountRef.current));
    lastFetchedQueryRef.current = debouncedQuery;

    const generation = requestGenerationRef.current + 1;
    requestGenerationRef.current = generation;
    loadingMoreRef.current = false;
    setIsLoadingMore(false);
    setError(null);

    let cancelled = false;
    void client
      .listHistory({
        limit,
        cursor: null,
        query: debouncedQuery.trim().length > 0 ? debouncedQuery : undefined,
      })
      .then((response) => {
        if (cancelled || requestGenerationRef.current !== generation) {
          return;
        }
        loadedCountRef.current = response.items.length;
        setItems(response.items);
        setNextCursor(response.nextCursor);
        setTotalCount(response.totalCount);
        setIsInitialLoading(false);
      })
      .catch((fetchError: unknown) => {
        if (cancelled || requestGenerationRef.current !== generation) {
          return;
        }
        console.error('Toph could not load dictation history.', fetchError);
        setError('Could not load dictation history.');
        setIsInitialLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [client, debouncedQuery, historyRevision]);

  const loadMore = useCallback(() => {
    if (!nextCursor || loadingMoreRef.current) {
      return;
    }

    const generation = requestGenerationRef.current;
    loadingMoreRef.current = true;
    setIsLoadingMore(true);

    void client
      .listHistory({
        limit: HISTORY_PAGE_SIZE,
        cursor: nextCursor,
        query: debouncedQuery.trim().length > 0 ? debouncedQuery : undefined,
      })
      .then((response) => {
        if (requestGenerationRef.current !== generation) {
          return;
        }
        setItems((previous) => {
          const existingIds = new Set(previous.map((item) => item.id));
          const merged = [
            ...previous,
            ...response.items.filter((item) => !existingIds.has(item.id)),
          ];
          loadedCountRef.current = merged.length;
          return merged;
        });
        setNextCursor(response.nextCursor);
        setTotalCount(response.totalCount);
      })
      .catch((fetchError: unknown) => {
        if (requestGenerationRef.current !== generation) {
          return;
        }
        console.error('Toph could not load more dictation history.', fetchError);
      })
      .finally(() => {
        if (requestGenerationRef.current === generation) {
          loadingMoreRef.current = false;
          setIsLoadingMore(false);
        }
      });
  }, [client, debouncedQuery, nextCursor]);

  const clearQuery = useCallback(() => {
    setQuery('');
    setDebouncedQuery('');
  }, []);

  return {
    query,
    setQuery,
    clearQuery,
    activeQuery: debouncedQuery,
    items,
    totalCount,
    hasMore: nextCursor !== null,
    isInitialLoading,
    isLoadingMore,
    error,
    loadMore,
  };
}
