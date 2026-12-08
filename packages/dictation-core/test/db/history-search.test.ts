import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import {
  buildFtsMatchQuery,
  ensureHistorySearchIndex,
  HISTORY_SEARCH_FTS_TABLE,
  recoverLegacyPrunedSessions,
  type SqliteExecutor,
} from '../../src/index';

function createTestDatabase(): { raw: DatabaseSync; executor: SqliteExecutor } {
  const raw = new DatabaseSync(':memory:');
  raw.exec(`
    CREATE TABLE recording_sessions (
      id TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL,
      started_at INTEGER NOT NULL,
      ended_at INTEGER,
      duration_ms INTEGER,
      raw_audio_path TEXT NOT NULL,
      transcription_provider_id TEXT,
      transcription_model TEXT,
      status TEXT NOT NULL,
      selected_output_id TEXT,
      error_message TEXT,
      audio_pruned_at INTEGER
    );

    CREATE TABLE session_outputs (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      text TEXT NOT NULL,
      source_output_id TEXT,
      provider TEXT,
      model TEXT,
      rule_preset_id TEXT,
      rule_preset_hash TEXT,
      created_at INTEGER NOT NULL
    );
  `);

  const executor: SqliteExecutor = {
    exec: (sql) => {
      raw.exec(sql);
    },
    hasRow: (sql) => raw.prepare(sql).get() !== undefined,
  };

  return { raw, executor };
}

function searchSessionIds(raw: DatabaseSync, rawQuery: string): string[] {
  const matchQuery = buildFtsMatchQuery(rawQuery);
  assert.notEqual(matchQuery, null);
  const rows = raw
    .prepare(
      `SELECT DISTINCT session_id FROM ${HISTORY_SEARCH_FTS_TABLE} WHERE ${HISTORY_SEARCH_FTS_TABLE} MATCH ? ORDER BY session_id ASC`,
    )
    .all(matchQuery!) as Array<{ session_id: string }>;
  return rows.map((row) => row.session_id);
}

test('buildFtsMatchQuery sanitizes punctuation, quotes, operators, and empty inputs', () => {
  assert.equal(buildFtsMatchQuery(''), null);
  assert.equal(buildFtsMatchQuery('   \t\n  '), null);
  assert.equal(buildFtsMatchQuery('""" --- +++ () : ***'), null);

  assert.equal(buildFtsMatchQuery('hello'), '"hello"*');
  assert.equal(buildFtsMatchQuery('  hello   world  '), '"hello"* AND "world"*');
  assert.equal(buildFtsMatchQuery('"hello world"'), '"hello"* AND "world"*');
  assert.equal(buildFtsMatchQuery('say"hi"there'), '"say"* AND "hi"* AND "there"*');
  assert.equal(buildFtsMatchQuery("don't"), '"don\'t"*');
  assert.equal(buildFtsMatchQuery('e-mail -excluded'), '"e-mail"* AND "-excluded"*');
  assert.equal(buildFtsMatchQuery('C++ foo:bar (test)'), '"C++"* AND "foo:bar"* AND "(test)"*');
  assert.equal(buildFtsMatchQuery('AND OR NOT NEAR'), '"AND"* AND "OR"* AND "NOT"* AND "NEAR"*');
  assert.equal(buildFtsMatchQuery('--- hello +++ world'), '"hello"* AND "world"*');
  assert.equal(buildFtsMatchQuery('café 123'), '"café"* AND "123"*');
});

test('ensureHistorySearchIndex backfills existing rows once and stays synced on insert/update/delete', () => {
  const { raw, executor } = createTestDatabase();
  try {
    // Pre-existing outputs before FTS5 is initialized (both raw_concat and polished).
    raw.exec(`
      INSERT INTO session_outputs (id, session_id, kind, text, created_at)
      VALUES
        ('out_1_raw', 'sess_1', 'raw_concat', 'um schedule the quarterly roadmap meeting', 1000),
        ('out_1_pol', 'sess_1', 'polished', 'Schedule the quarterly roadmap review.', 1001),
        ('out_2_pol', 'sess_2', 'polished', 'We don''t use C++ for e-mail routing (foo:bar).', 2000);
    `);

    ensureHistorySearchIndex(executor);

    // Matches both raw and polished transcripts of sess_1.
    assert.deepEqual(searchSessionIds(raw, 'meeting'), ['sess_1']);
    assert.deepEqual(searchSessionIds(raw, 'review'), ['sess_1']);
    assert.deepEqual(searchSessionIds(raw, 'quart road'), ['sess_1']);

    // Tricky queries execute cleanly against real SQLite FTS5 without syntax errors.
    assert.deepEqual(searchSessionIds(raw, "don't"), ['sess_2']);
    assert.deepEqual(searchSessionIds(raw, 'e-mail'), ['sess_2']);
    assert.deepEqual(searchSessionIds(raw, 'C++'), ['sess_2']);
    assert.deepEqual(searchSessionIds(raw, 'foo:bar'), ['sess_2']);
    assert.deepEqual(searchSessionIds(raw, '(foo:bar)'), ['sess_2']);
    assert.deepEqual(searchSessionIds(raw, '-routing'), ['sess_2']);
    assert.deepEqual(searchSessionIds(raw, 'OR NOT NEAR'), []);

    // Idempotent re-run does not duplicate rows in session_outputs_fts.
    ensureHistorySearchIndex(executor);
    const countAfterRerun = raw
      .prepare(`SELECT COUNT(*) AS count FROM ${HISTORY_SEARCH_FTS_TABLE}`)
      .get() as { count: number };
    assert.equal(countAfterRerun.count, 3);

    // AFTER INSERT trigger indexes new outputs immediately.
    raw.exec(`
      INSERT INTO session_outputs (id, session_id, kind, text, created_at)
      VALUES ('out_3_pol', 'sess_3', 'polished', 'Deploy the telemetry pipeline tomorrow.', 3000);
    `);
    assert.deepEqual(searchSessionIds(raw, 'telemetry'), ['sess_3']);

    // AFTER UPDATE OF text trigger removes old text and indexes new text.
    raw.exec(`
      UPDATE session_outputs
      SET text = 'Ship the observability dashboard Friday.'
      WHERE id = 'out_3_pol';
    `);
    assert.deepEqual(searchSessionIds(raw, 'telemetry'), []);
    assert.deepEqual(searchSessionIds(raw, 'observability'), ['sess_3']);

    // AFTER DELETE trigger removes deleted outputs from the FTS index.
    raw.exec(`DELETE FROM session_outputs WHERE id = 'out_3_pol';`);
    assert.deepEqual(searchSessionIds(raw, 'observability'), []);
  } finally {
    raw.close();
  }
});

test('recoverLegacyPrunedSessions restores only legacy auto-pruned rows and is idempotent', () => {
  const { raw, executor } = createTestDatabase();
  try {
    raw.exec(`
      INSERT INTO recording_sessions (
        id, created_at, started_at, ended_at, raw_audio_path, status, selected_output_id, audio_pruned_at
      ) VALUES
        ('legacy_with_ended', 1000, 1000, 1500, '/tmp/a/raw.wav', 'removed', 'out_a', NULL),
        ('legacy_no_ended', 2000, 2000, NULL, '/tmp/b/raw.wav', 'removed', 'out_b', NULL),
        ('manual_delete', 3000, 3000, 3500, '/tmp/c/raw.wav', 'removed', NULL, NULL),
        ('active_completed', 4000, 4000, 4500, '/tmp/d/raw.wav', 'completed', 'out_d', NULL),
        ('failed_session', 5000, 5000, 5500, '/tmp/e/raw.wav', 'failed', NULL, NULL);
    `);

    recoverLegacyPrunedSessions(executor, 9999);

    const rows = (
      raw
        .prepare('SELECT id, status, audio_pruned_at FROM recording_sessions ORDER BY id ASC')
        .all() as Array<{ id: string; status: string; audio_pruned_at: number | null }>
    ).map((row) => ({ ...row }));

    assert.deepEqual(rows, [
      { id: 'active_completed', status: 'completed', audio_pruned_at: null },
      { id: 'failed_session', status: 'failed', audio_pruned_at: null },
      { id: 'legacy_no_ended', status: 'completed', audio_pruned_at: 2000 },
      { id: 'legacy_with_ended', status: 'completed', audio_pruned_at: 1500 },
      { id: 'manual_delete', status: 'removed', audio_pruned_at: null },
    ]);

    // Second run is a no-op and preserves timestamps.
    recoverLegacyPrunedSessions(executor, 12345);
    const rowsAfterSecondRun = (
      raw
        .prepare('SELECT id, status, audio_pruned_at FROM recording_sessions ORDER BY id ASC')
        .all() as Array<{ id: string; status: string; audio_pruned_at: number | null }>
    ).map((row) => ({ ...row }));
    assert.deepEqual(rowsAfterSecondRun, rows);

    assert.throws(() => recoverLegacyPrunedSessions(executor, Number.NaN), RangeError);
  } finally {
    raw.close();
  }
});
