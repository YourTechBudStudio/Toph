import {
  listHistoryPageIds,
  retainableSessionStatuses,
  selectSessionsForAudioPruning,
  type HistoryCursor,
  type RecordingSessionStatus,
  type SqliteBindValue,
  type SqliteQueryExecutor,
} from '@toph/dictation-core';

import {
  toDictation,
  type Dictation,
  type DictationOutputFields,
  type DictationSessionFields,
} from './dictation-view';

/**
 * History's reads and audio pruning as raw SQL over a synchronous driver, so they run against
 * `expo-sqlite` in the app and `node:sqlite` under `node --test`. Errors propagate.
 */
export interface HistorySqlite extends SqliteQueryExecutor {
  run(sql: string, params: readonly SqliteBindValue[]): void;
}

export interface HistoryPage {
  /** Newest first. */
  readonly dictations: Dictation[];
  readonly nextCursor: HistoryCursor | null;
  /** Every dictation matching the query, across all pages. */
  readonly totalCount: number;
}

const placeholders = (count: number) => Array.from({ length: count }, () => '?').join(', ');

const SESSION_COLUMNS = `
  id,
  created_at as createdAt,
  duration_ms as durationMs,
  status,
  error_message as errorMessage,
  selected_output_id as selectedOutputId`;

const OUTPUT_COLUMNS = `
  id,
  session_id as sessionId,
  kind,
  text,
  rule_preset_id as rulePresetId`;

type OutputRow = DictationOutputFields & { sessionId: string };

function readDictations(db: SqliteQueryExecutor, ids: readonly string[]): Map<string, Dictation> {
  if (ids.length === 0) {
    return new Map();
  }
  const sessions = db.all<DictationSessionFields>(
    `select ${SESSION_COLUMNS} from recording_sessions
     where id in (${placeholders(ids.length)})
       and status in (${placeholders(retainableSessionStatuses.length)})`,
    [...ids, ...retainableSessionStatuses],
  );
  const outputs = db.all<OutputRow>(
    `select ${OUTPUT_COLUMNS} from session_outputs where session_id in (${placeholders(ids.length)})`,
    ids,
  );
  return new Map(
    sessions.map((session) => [
      session.id,
      toDictation(
        session,
        outputs.filter((output) => output.sessionId === session.id),
      ),
    ]),
  );
}

/**
 * One keyset page of history, newest first, including sessions whose audio was pruned. `query`
 * searches polished and raw transcripts with core's FTS5 rules.
 */
export function readHistoryPage(
  db: SqliteQueryExecutor,
  request: { limit: number; cursor: HistoryCursor | null; query: string },
): HistoryPage {
  const page = listHistoryPageIds(db, request);
  const byId = readDictations(db, page.ids);
  return {
    dictations: page.ids.flatMap((id) => byId.get(id) ?? []),
    nextCursor: page.nextCursor,
    totalCount: page.totalCount,
  };
}

/** One retained dictation by id, or null when it does not exist or is not retainable. */
export function readDictation(db: SqliteQueryExecutor, id: string): Dictation | null {
  return readDictations(db, [id]).get(id) ?? null;
}

/**
 * Applies core's audio retention: deletes the audio directory of each session past the newest
 * 100 or older than 7 days, then stamps its `audio_pruned_at`. The row's status and outputs are
 * kept, so the dictation stays in history. One at a time: a delete that throws stops here, and
 * the rest are retried at the next run. Returns how many sessions were pruned.
 */
export function pruneSessionAudio(
  db: HistorySqlite,
  options: { now: number; deleteAudioDirectory: (rawAudioPath: string) => void },
): number {
  const candidates = db.all<{
    id: string;
    rawAudioPath: string;
    createdAt: number;
    endedAt: number | null;
    status: RecordingSessionStatus;
    audioPrunedAt: number | null;
  }>(
    `select id, raw_audio_path as rawAudioPath, created_at as createdAt, ended_at as endedAt,
            status, audio_pruned_at as audioPrunedAt
     from recording_sessions
     where audio_pruned_at is null
       and status in (${placeholders(retainableSessionStatuses.length)})`,
    retainableSessionStatuses,
  );
  const pruned = selectSessionsForAudioPruning(candidates, { now: options.now });
  for (const session of pruned) {
    options.deleteAudioDirectory(session.rawAudioPath);
    db.run('update recording_sessions set audio_pruned_at = ? where id = ?', [
      options.now,
      session.id,
    ]);
  }
  return pruned.length;
}
