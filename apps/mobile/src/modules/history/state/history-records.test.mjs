/**
 * History's raw-SQL reads and audio pruning against a real SQLite database built from the app's
 * generated Drizzle migrations, with core's legacy recovery and FTS5 index set up as
 * `openDatabase()` does: count and age pruning, legacy-pruned recovery, keyset pages, search over
 * polished and raw text, and single-dictation reads.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';

import { ensureHistorySearchIndex, recoverLegacyPrunedSessions } from '@toph/dictation-core';

import { pruneSessionAudio, readDictation, readHistoryPage } from './history-records.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = 1_750_000_000_000;
const drizzleFolder = new URL('../../../../drizzle/', import.meta.url);

/** Applies the generated migrations in journal order, then core's setup, like `openDatabase()`. */
function openTestDatabase({ beforeSetup } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  const journal = JSON.parse(readFileSync(new URL('meta/_journal.json', drizzleFolder), 'utf8'));
  for (const { tag } of journal.entries) {
    const migration = readFileSync(new URL(`${tag}.sql`, drizzleFolder), 'utf8');
    for (const statement of migration.split('--> statement-breakpoint')) {
      if (statement.trim().length > 0) {
        sqlite.exec(statement);
      }
    }
  }
  beforeSetup?.(sqlite);
  const executor = {
    exec: (sql) => sqlite.exec(sql),
    hasRow: (sql) => sqlite.prepare(sql).get() !== undefined,
  };
  recoverLegacyPrunedSessions(executor, NOW);
  ensureHistorySearchIndex(executor);
  const db = {
    all: (sql, params) =>
      sqlite
        .prepare(sql)
        .all(...params)
        .map((row) => ({ ...row })),
    run: (sql, params) => {
      sqlite.prepare(sql).run(...params);
    },
  };
  return { sqlite, db };
}

function insertSession(sqlite, { id, endedAt, status = 'completed', outputs = [], selected }) {
  sqlite
    .prepare(
      `insert into recording_sessions
         (id, created_at, started_at, ended_at, duration_ms, raw_audio_path, status, selected_output_id)
       values (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      endedAt - 4_000,
      endedAt - 4_000,
      endedAt,
      4_000,
      `recordings/${id}/raw.wav`,
      status,
      selected ?? null,
    );
  outputs.forEach(({ kind, text }, index) => {
    sqlite
      .prepare(
        `insert into session_outputs (id, session_id, kind, text, created_at) values (?, ?, ?, ?, ?)`,
      )
      .run(`${id}_${kind}_${index}`, id, kind, text, endedAt);
  });
}

function sessionRow(sqlite, id) {
  return {
    ...sqlite
      .prepare('select status, audio_pruned_at from recording_sessions where id = ?')
      .get(id),
  };
}

function outputCount(sqlite, id) {
  return sqlite.prepare('select count(*) as n from session_outputs where session_id = ?').get(id).n;
}

describe('pruneSessionAudio', () => {
  it('prunes audio past the newest 100 and keeps status and outputs', () => {
    const { sqlite, db } = openTestDatabase();
    for (let index = 0; index < 103; index += 1) {
      insertSession(sqlite, {
        id: `s_${String(index).padStart(3, '0')}`,
        endedAt: NOW - (103 - index) * 1_000,
        outputs: [{ kind: 'raw_concat', text: `dictation ${index}` }],
      });
    }
    const deleted = [];

    const count = pruneSessionAudio(db, {
      now: NOW,
      deleteAudioDirectory: (path) => deleted.push(path),
    });

    assert.equal(count, 3);
    assert.deepEqual(deleted.toSorted(), [
      'recordings/s_000/raw.wav',
      'recordings/s_001/raw.wav',
      'recordings/s_002/raw.wav',
    ]);
    assert.deepEqual(sessionRow(sqlite, 's_000'), { status: 'completed', audio_pruned_at: NOW });
    assert.equal(outputCount(sqlite, 's_000'), 1);
    assert.deepEqual(sessionRow(sqlite, 's_003'), { status: 'completed', audio_pruned_at: null });
    // Pruned sessions stay in history.
    assert.equal(readHistoryPage(db, { limit: 500, cursor: null, query: '' }).totalCount, 103);
    // Already pruned sessions are not pruned again.
    assert.equal(pruneSessionAudio(db, { now: NOW, deleteAudioDirectory: assert.fail }), 0);
  });

  it('prunes audio older than 7 days for every retainable status, never cancelled ones', () => {
    const { sqlite, db } = openTestDatabase();
    insertSession(sqlite, { id: 'fresh', endedAt: NOW - 6 * DAY_MS });
    insertSession(sqlite, { id: 'old_done', endedAt: NOW - 8 * DAY_MS });
    insertSession(sqlite, { id: 'old_failed', endedAt: NOW - 8 * DAY_MS, status: 'failed' });
    insertSession(sqlite, { id: 'old_silent', endedAt: NOW - 9 * DAY_MS, status: 'no_speech' });
    insertSession(sqlite, { id: 'old_cancelled', endedAt: NOW - 9 * DAY_MS, status: 'cancelled' });

    pruneSessionAudio(db, { now: NOW, deleteAudioDirectory: () => {} });

    assert.equal(sessionRow(sqlite, 'fresh').audio_pruned_at, null);
    assert.deepEqual(sessionRow(sqlite, 'old_done'), { status: 'completed', audio_pruned_at: NOW });
    assert.deepEqual(sessionRow(sqlite, 'old_failed'), { status: 'failed', audio_pruned_at: NOW });
    assert.deepEqual(sessionRow(sqlite, 'old_silent'), {
      status: 'no_speech',
      audio_pruned_at: NOW,
    });
    assert.equal(sessionRow(sqlite, 'old_cancelled').audio_pruned_at, null);
  });

  it('stops at a failed delete and leaves the rest for the next run', () => {
    const { sqlite, db } = openTestDatabase();
    insertSession(sqlite, { id: 'a', endedAt: NOW - 8 * DAY_MS });
    insertSession(sqlite, { id: 'b', endedAt: NOW - 9 * DAY_MS });

    assert.throws(
      () =>
        pruneSessionAudio(db, {
          now: NOW,
          deleteAudioDirectory: (path) => {
            if (path.includes('/b/')) {
              throw new Error('busy');
            }
          },
        }),
      /busy/,
    );
    assert.equal(sessionRow(sqlite, 'a').audio_pruned_at, NOW);
    assert.equal(sessionRow(sqlite, 'b').audio_pruned_at, null);

    assert.equal(pruneSessionAudio(db, { now: NOW + 1, deleteAudioDirectory: () => {} }), 1);
    assert.equal(sessionRow(sqlite, 'b').audio_pruned_at, NOW + 1);
  });
});

describe('legacy pruned recovery', () => {
  it('restores auto-pruned sessions into history and leaves manual deletes removed', () => {
    const { sqlite, db } = openTestDatabase({
      beforeSetup: (raw) => {
        insertSession(raw, {
          id: 'auto_pruned',
          endedAt: NOW - DAY_MS,
          status: 'removed',
          selected: 'auto_pruned_polished_1',
          outputs: [
            { kind: 'raw_concat', text: 'legacy words' },
            { kind: 'polished', text: 'Legacy words.' },
          ],
        });
        insertSession(raw, { id: 'deleted', endedAt: NOW, status: 'removed' });
      },
    });

    assert.deepEqual(sessionRow(sqlite, 'auto_pruned'), {
      status: 'completed',
      audio_pruned_at: NOW - DAY_MS,
    });
    assert.equal(sessionRow(sqlite, 'deleted').status, 'removed');
    const page = readHistoryPage(db, { limit: 25, cursor: null, query: 'legacy' });
    assert.deepEqual(
      page.dictations.map(({ id, polished, raw }) => ({ id, polished, raw })),
      [{ id: 'auto_pruned', polished: 'Legacy words.', raw: 'legacy words' }],
    );
    assert.equal(readDictation(db, 'deleted'), null);
  });
});

describe('readHistoryPage', () => {
  it('pages newest first with no duplicates or gaps', () => {
    const { sqlite, db } = openTestDatabase();
    for (let index = 0; index < 30; index += 1) {
      // Pairs share a timestamp, so ties straddle the page boundary.
      insertSession(sqlite, {
        id: `s_${String(index).padStart(2, '0')}`,
        endedAt: NOW - Math.floor(index / 2),
      });
    }
    insertSession(sqlite, { id: 'cancelled', endedAt: NOW + 1, status: 'cancelled' });

    const first = readHistoryPage(db, { limit: 25, cursor: null, query: '' });
    assert.equal(first.dictations.length, 25);
    assert.equal(first.totalCount, 30);
    assert.notEqual(first.nextCursor, null);
    const second = readHistoryPage(db, { limit: 25, cursor: first.nextCursor, query: '' });
    assert.equal(second.dictations.length, 5);
    assert.equal(second.nextCursor, null);

    const ids = [...first.dictations, ...second.dictations].map((dictation) => dictation.id);
    assert.equal(new Set(ids).size, 30);
    const all = readHistoryPage(db, { limit: 500, cursor: null, query: '' });
    assert.deepEqual(
      ids,
      all.dictations.map((dictation) => dictation.id),
    );
    // Newest first; ties on the timestamp fall back to the id, descending.
    assert.deepEqual(ids.slice(0, 3), ['s_01', 's_00', 's_03']);
  });

  it('searches polished and raw transcripts, including outputs written after setup', () => {
    const { sqlite, db } = openTestDatabase();
    insertSession(sqlite, {
      id: 'polished',
      endedAt: NOW - 3,
      selected: 'polished_polished_1',
      outputs: [
        { kind: 'raw_concat', text: 'um the meeting' },
        { kind: 'polished', text: 'The quarterly meeting.' },
      ],
    });
    insertSession(sqlite, {
      id: 'raw',
      endedAt: NOW - 2,
      status: 'failed',
      outputs: [{ kind: 'raw_concat', text: "quarterly numbers don't add up" }],
    });
    insertSession(sqlite, {
      id: 'other',
      endedAt: NOW - 1,
      outputs: [{ kind: 'raw_concat', text: 'groceries' }],
    });

    const search = (query) =>
      readHistoryPage(db, { limit: 25, cursor: null, query }).dictations.map(({ id }) => id);
    assert.deepEqual(search('quart'), ['raw', 'polished']);
    assert.deepEqual(search('Quarterly meeting'), ['polished']);
    assert.deepEqual(search("don't"), ['raw']);
    assert.deepEqual(search('???'), []);
    assert.deepEqual(search('  '), ['other', 'raw', 'polished']);

    const [polished] = readHistoryPage(db, {
      limit: 25,
      cursor: null,
      query: 'meeting',
    }).dictations;
    assert.equal(polished.status, 'done');
    assert.equal(polished.polished, 'The quarterly meeting.');
    assert.equal(polished.raw, 'um the meeting');
  });
});

describe('readDictation', () => {
  it('reads one retained dictation and nothing else', () => {
    const { sqlite, db } = openTestDatabase();
    insertSession(sqlite, { id: 'kept', endedAt: NOW, status: 'no_speech' });
    insertSession(sqlite, { id: 'cancelled', endedAt: NOW, status: 'cancelled' });

    assert.equal(readDictation(db, 'kept')?.status, 'no_speech');
    assert.equal(readDictation(db, 'cancelled'), null);
    assert.equal(readDictation(db, 'missing'), null);
  });
});
