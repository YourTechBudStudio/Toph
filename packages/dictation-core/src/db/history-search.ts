export const HISTORY_SEARCH_FTS_TABLE = 'session_outputs_fts';

/**
 * Minimal synchronous SQLite adapter implemented by both desktop (`better-sqlite3`)
 * and mobile (`expo-sqlite`) so `dictation-core` stays Node- and driver-free.
 */
export interface SqliteExecutor {
  exec(sql: string): void;
  hasRow(sql: string): boolean;
}

const CREATE_FTS_TABLE_SQL = `
CREATE VIRTUAL TABLE IF NOT EXISTS ${HISTORY_SEARCH_FTS_TABLE} USING fts5(
  output_id UNINDEXED,
  session_id UNINDEXED,
  text
);
`.trim();

const CREATE_FTS_TRIGGERS_SQL = `
CREATE TRIGGER IF NOT EXISTS session_outputs_fts_ai
AFTER INSERT ON session_outputs
BEGIN
  INSERT INTO ${HISTORY_SEARCH_FTS_TABLE} (output_id, session_id, text)
  VALUES (new.id, new.session_id, new.text);
END;

CREATE TRIGGER IF NOT EXISTS session_outputs_fts_ad
AFTER DELETE ON session_outputs
BEGIN
  DELETE FROM ${HISTORY_SEARCH_FTS_TABLE} WHERE output_id = old.id;
END;

CREATE TRIGGER IF NOT EXISTS session_outputs_fts_au
AFTER UPDATE OF text ON session_outputs
BEGIN
  DELETE FROM ${HISTORY_SEARCH_FTS_TABLE} WHERE output_id = old.id;
  INSERT INTO ${HISTORY_SEARCH_FTS_TABLE} (output_id, session_id, text)
  VALUES (new.id, new.session_id, new.text);
END;
`.trim();

const BACKFILL_FTS_SQL = `
INSERT INTO ${HISTORY_SEARCH_FTS_TABLE} (output_id, session_id, text)
SELECT id, session_id, text
FROM session_outputs;
`.trim();

const HAS_FTS_TABLE_SQL = `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '${HISTORY_SEARCH_FTS_TABLE}'`;

/**
 * Ensures the `session_outputs_fts` virtual table and synchronization triggers exist.
 * When the table is created for the first time, backfills all existing `session_outputs` rows
 * atomically inside a savepoint. Subsequent calls are a fast metadata-only no-op.
 */
export function ensureHistorySearchIndex(db: SqliteExecutor): void {
  if (db.hasRow(HAS_FTS_TABLE_SQL)) {
    db.exec(CREATE_FTS_TRIGGERS_SQL);
    return;
  }

  db.exec('SAVEPOINT toph_history_search_init');
  try {
    db.exec(CREATE_FTS_TABLE_SQL);
    db.exec(CREATE_FTS_TRIGGERS_SQL);
    db.exec(BACKFILL_FTS_SQL);
    db.exec('RELEASE SAVEPOINT toph_history_search_init');
  } catch (error) {
    db.exec('ROLLBACK TO SAVEPOINT toph_history_search_init');
    db.exec('RELEASE SAVEPOINT toph_history_search_init');
    throw error;
  }
}

/**
 * Idempotently restores sessions that were auto-pruned by the legacy pruner (which set
 * `status = 'removed'` without clearing `selected_output_id` or deleting `session_outputs`).
 * Manually deleted sessions have `selected_output_id IS NULL` and remain untouched.
 */
export function recoverLegacyPrunedSessions(db: SqliteExecutor, now = Date.now()): void {
  const timestamp = Math.trunc(now);
  if (!Number.isFinite(timestamp)) {
    throw new RangeError('Recovery timestamp must be a finite number.');
  }

  db.exec(`
    UPDATE recording_sessions
    SET status = 'completed',
        audio_pruned_at = coalesce(ended_at, created_at, ${timestamp})
    WHERE status = 'removed'
      AND selected_output_id IS NOT NULL;
  `);
}

const HAS_SEARCHABLE_CHAR = /[\p{L}\p{N}]/u;

/**
 * Converts free-form user search input into a safe SQLite FTS5 prefix MATCH query.
 * Every whitespace-separated token is quoted so FTS5 operators (`AND`, `OR`, `NOT`, `NEAR`,
 * `-`, `:`, parentheses, etc.) are treated as literals, with `*` appended for prefix matching.
 * Returns `null` when no searchable tokens remain.
 */
export function buildFtsMatchQuery(rawQuery: string): string | null {
  const normalized = rawQuery.replaceAll('"', ' ').trim();
  if (normalized.length === 0) {
    return null;
  }

  const terms: string[] = [];
  for (const part of normalized.split(/\s+/)) {
    if (!HAS_SEARCHABLE_CHAR.test(part)) {
      continue;
    }
    terms.push(`"${part}"*`);
  }

  return terms.length > 0 ? terms.join(' AND ') : null;
}
