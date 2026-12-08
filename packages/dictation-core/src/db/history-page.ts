import { MAX_HISTORY_PAGE_LIMIT, type HistoryCursor } from '@toph/desktop-contracts';

import { buildFtsMatchQuery, HISTORY_SEARCH_FTS_TABLE } from './history-search';
import { retainableSessionStatuses } from './retention';

/** Default number of sessions in one history page. */
export const HISTORY_PAGE_SIZE = 25;

export type SqliteBindValue = string | number | null;

/**
 * Minimal synchronous read adapter for parameterized queries, implemented by both desktop
 * (`better-sqlite3`) and mobile (`expo-sqlite`).
 */
export interface SqliteQueryExecutor {
  all<Row>(sql: string, params: readonly SqliteBindValue[]): Row[];
}

export interface HistoryPageIdsRequest {
  /** Clamped to `1..MAX_HISTORY_PAGE_LIMIT`; defaults to `HISTORY_PAGE_SIZE`. */
  limit?: number;
  /** The previous page's `nextCursor`; omitted or null for the first page. */
  cursor?: HistoryCursor | null;
  /** Free-form search text, matched against polished and raw transcripts via FTS5. */
  query?: string;
}

export interface HistoryPageIds {
  /** Session ids for this page, newest first by `(coalesce(ended_at, created_at), id)`. */
  ids: string[];
  nextCursor: HistoryCursor | null;
  /** Every session matching the query, across all pages. */
  totalCount: number;
}

const EMPTY_PAGE: HistoryPageIds = { ids: [], nextCursor: null, totalCount: 0 };

/**
 * Selects one keyset page of retainable session ids for history, newest first.
 *
 * An empty or whitespace-only `query` lists all history. A non-empty query with no searchable
 * terms (e.g. `"???"`) matches nothing rather than falling back to all history. Search uses an
 * uncorrelated `IN` subquery so SQLite evaluates the FTS5 match once per page.
 */
export function listHistoryPageIds(
  db: SqliteQueryExecutor,
  request: HistoryPageIdsRequest = {},
): HistoryPageIds {
  const limit = Math.max(
    1,
    Math.min(MAX_HISTORY_PAGE_LIMIT, Math.trunc(request.limit ?? HISTORY_PAGE_SIZE)),
  );
  const trimmedQuery = request.query?.trim() ?? '';
  const ftsMatchQuery = trimmedQuery.length > 0 ? buildFtsMatchQuery(trimmedQuery) : null;
  if (trimmedQuery.length > 0 && ftsMatchQuery === null) {
    return EMPTY_PAGE;
  }

  const conditions = [`rs.status in (${retainableSessionStatuses.map(() => '?').join(', ')})`];
  const params: SqliteBindValue[] = [...retainableSessionStatuses];
  if (ftsMatchQuery !== null) {
    conditions.push(
      `rs.id in (select session_id from ${HISTORY_SEARCH_FTS_TABLE} where ${HISTORY_SEARCH_FTS_TABLE} match ?)`,
    );
    params.push(ftsMatchQuery);
  }

  const baseWhere = conditions.join(' and ');
  const [countRow] = db.all<{ total: number }>(
    `select count(*) as total from recording_sessions rs where ${baseWhere}`,
    params,
  );
  const totalCount = countRow?.total ?? 0;
  if (totalCount === 0) {
    return EMPTY_PAGE;
  }

  if (request.cursor) {
    conditions.push(
      '(coalesce(rs.ended_at, rs.created_at) < ? or (coalesce(rs.ended_at, rs.created_at) = ? and rs.id < ?))',
    );
    params.push(request.cursor.sortTimestamp, request.cursor.sortTimestamp, request.cursor.id);
  }

  const rows = db.all<{ id: string; sortTimestamp: number }>(
    `select rs.id as id, coalesce(rs.ended_at, rs.created_at) as sortTimestamp
     from recording_sessions rs
     where ${conditions.join(' and ')}
     order by coalesce(rs.ended_at, rs.created_at) desc, rs.id desc
     limit ?`,
    [...params, limit + 1],
  );

  const hasMore = rows.length > limit;
  const visible = hasMore ? rows.slice(0, limit) : rows;
  const last = visible.at(-1);
  return {
    ids: visible.map((row) => row.id),
    nextCursor: hasMore && last ? { sortTimestamp: last.sortTimestamp, id: last.id } : null,
    totalCount,
  };
}
