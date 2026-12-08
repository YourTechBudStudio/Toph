import type { SQLiteDatabase } from 'expo-sqlite';
import { useEffect } from 'react';
import { create } from 'zustand';

import {
  HISTORY_PAGE_SIZE,
  MAX_HISTORY_PAGE_LIMIT,
  type HistoryCursor,
  type SqliteBindValue,
} from '@toph/dictation-core';

import { appFile } from '../../../storage/app-files';
import { openRawDatabase } from '../../../storage/database';
import type { Dictation } from './dictation-view';
import {
  pruneSessionAudio,
  readDictation,
  readHistoryPage,
  type HistorySqlite,
} from './history-records';

const SEARCH_DEBOUNCE_MS = 150;

interface HistoryState {
  /** The first read has settled, whether or not it worked. */
  readonly loaded: boolean;
  /** The search text as typed. */
  readonly query: string;
  /** The query `dictations` were read for; lags `query` while a search is debounced. */
  readonly shownQuery: string;
  /** Retained dictations matching `shownQuery`, newest first, as far as pages have loaded. */
  readonly dictations: readonly Dictation[];
  /** Every dictation matching `shownQuery`, loaded or not. */
  readonly totalCount: number;
  /** Where the next page starts; null once the last page has loaded. */
  readonly nextCursor: HistoryCursor | null;
  readonly loadingMore: boolean;
  /** Dictations opened by id that may sit outside the loaded page; null when none exists. */
  readonly opened: Readonly<Record<string, Dictation | null>>;
}

const useHistoryStore = create<HistoryState>()(() => ({
  loaded: false,
  query: '',
  shownQuery: '',
  dictations: [],
  totalCount: 0,
  nextCursor: null,
  loadingMore: false,
  opened: {},
}));

function historySqlite(sqlite: SQLiteDatabase): HistorySqlite {
  return {
    all: <Row>(sql: string, params: readonly SqliteBindValue[]) =>
      sqlite.getAllSync<Row>(sql, [...params]),
    run: (sql, params) => {
      sqlite.runSync(sql, [...params]);
    },
  };
}

/**
 * Bumped by every read that replaces the list (reload or search), so a slower read that started
 * earlier, including a page appended by `loadMore`, cannot overwrite a newer one.
 */
let generation = 0;

/** Reads the first `limit` rows for `query` and replaces the list, unless a newer read started. */
async function replaceList(query: string, limit: number): Promise<void> {
  const current = ++generation;
  const db = historySqlite(await openRawDatabase());
  const page = readHistoryPage(db, { limit, cursor: null, query });
  if (current !== generation) {
    return;
  }
  useHistoryStore.setState({
    loaded: true,
    shownQuery: query,
    dictations: page.dictations,
    totalCount: page.totalCount,
    nextCursor: page.nextCursor,
    loadingMore: false,
  });
}

/**
 * Re-reads the list for the current search, keeping as many rows as are loaded so the list
 * neither flashes empty nor jumps. Rejects when the database is unusable.
 */
export async function reloadHistory(): Promise<void> {
  const { query, dictations } = useHistoryStore.getState();
  await replaceList(
    query,
    Math.min(MAX_HISTORY_PAGE_LIMIT, Math.max(HISTORY_PAGE_SIZE, dictations.length)),
  );
}

/** Appends the next page, if there is one and none is loading. Never rejects. */
export async function loadMore(): Promise<void> {
  const { loaded, nextCursor, loadingMore, shownQuery } = useHistoryStore.getState();
  if (!loaded || nextCursor === null || loadingMore) {
    return;
  }
  const current = generation;
  useHistoryStore.setState({ loadingMore: true });
  try {
    const db = historySqlite(await openRawDatabase());
    const page = readHistoryPage(db, {
      limit: HISTORY_PAGE_SIZE,
      cursor: nextCursor,
      query: shownQuery,
    });
    if (current !== generation) {
      return;
    }
    useHistoryStore.setState((state) => ({
      dictations: [...state.dictations, ...page.dictations],
      totalCount: page.totalCount,
      nextCursor: page.nextCursor,
      loadingMore: false,
    }));
  } catch (error) {
    console.warn('[toph:history] could not load more history', error);
    if (current === generation) {
      useHistoryStore.setState({ loadingMore: false });
    }
  }
}

let searchTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Sets the search text at once and reads its first page after a short pause in typing. Clearing
 * the search reads at once. Never rejects: a failed search logs and keeps the current list.
 */
export function setSearchQuery(query: string): void {
  useHistoryStore.setState({ query });
  clearTimeout(searchTimer);
  const search = () => {
    replaceList(query, HISTORY_PAGE_SIZE).catch((error: unknown) => {
      console.warn('[toph:history] could not search history', error);
    });
  };
  if (query.trim().length === 0) {
    search();
  } else {
    searchTimer = setTimeout(search, SEARCH_DEBOUNCE_MS);
  }
}

/**
 * Applies core's audio retention (newest 100 sessions, at most 7 days) to the files on disk.
 * Pruned sessions stay in history unchanged, so the list needs no reload. Rejects on the first
 * failure; the rest are retried at the next run.
 */
export async function pruneAudio(): Promise<void> {
  const db = historySqlite(await openRawDatabase());
  pruneSessionAudio(db, {
    now: Date.now(),
    deleteAudioDirectory: (rawAudioPath) => {
      const directory = appFile(rawAudioPath).parentDirectory;
      if (directory.exists) {
        directory.delete();
      }
    },
  });
}

let loading: Promise<void> | undefined;

/**
 * The first read, once per JS runtime, then a background audio prune so the 7-day limit applies
 * even without a new dictation. Never rejects: on failure it logs and shows an empty list.
 */
export function loadHistory(): Promise<void> {
  loading ??= reloadHistory()
    .catch((error: unknown) => {
      console.warn('[toph:history] could not load history', error);
      useHistoryStore.setState({ loaded: true, dictations: [], totalCount: 0, nextCursor: null });
    })
    .finally(() => {
      pruneAudio().catch((error: unknown) => {
        console.warn('[toph:history] could not prune audio at startup', error);
      });
    });
  return loading;
}

export function useHistory(): {
  loaded: boolean;
  query: string;
  /** Whether the list shows search results rather than all history. */
  searching: boolean;
  dictations: readonly Dictation[];
  totalCount: number;
  /** More pages remain to load. */
  hasMore: boolean;
} {
  const loaded = useHistoryStore((state) => state.loaded);
  const query = useHistoryStore((state) => state.query);
  const searching = useHistoryStore((state) => state.shownQuery.trim().length > 0);
  const dictations = useHistoryStore((state) => state.dictations);
  const totalCount = useHistoryStore((state) => state.totalCount);
  const hasMore = useHistoryStore((state) => state.nextCursor !== null);
  return { loaded, query, searching, dictations, totalCount, hasMore };
}

/** Reads one dictation into `opened` once; a failed read logs and counts as not found. */
async function openDictation(id: string): Promise<void> {
  let dictation: Dictation | null = null;
  try {
    dictation = readDictation(historySqlite(await openRawDatabase()), id);
  } catch (error) {
    console.warn('[toph:history] could not read dictation', error);
  }
  useHistoryStore.setState((state) => ({ opened: { ...state.opened, [id]: dictation } }));
}

/**
 * The dictation with this id: from the loaded list when it is there, otherwise read once from the
 * database, since a search or reload can leave it outside the loaded rows. Undefined while that
 * read is pending; null when no such dictation exists.
 */
export function useDictation(id: string): Dictation | null | undefined {
  const dictation = useHistoryStore(
    (state) =>
      state.dictations.find((candidate) => candidate.id === id) ??
      (id in state.opened ? state.opened[id] : undefined),
  );
  const needsRead = dictation === undefined;

  useEffect(() => {
    if (needsRead) {
      void openDictation(id);
    }
  }, [id, needsRead]);

  return dictation;
}
