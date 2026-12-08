import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import {
  ensureHistorySearchIndex,
  listHistoryPageIds,
  type HistoryPageIdsRequest,
  type SqliteQueryExecutor,
} from '../../src/index';

const NOW = 1_750_000_000_000;

function createTestDatabase(): { raw: DatabaseSync; executor: SqliteQueryExecutor } {
  const raw = new DatabaseSync(':memory:');
  raw.exec(`
    CREATE TABLE recording_sessions (
      id TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL,
      ended_at INTEGER,
      status TEXT NOT NULL,
      selected_output_id TEXT,
      audio_pruned_at INTEGER
    );
    CREATE TABLE session_outputs (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      text TEXT NOT NULL
    );
  `);
  ensureHistorySearchIndex({
    exec: (sql) => raw.exec(sql),
    hasRow: (sql) => raw.prepare(sql).get() !== undefined,
  });
  const executor: SqliteQueryExecutor = {
    all: <Row>(sql: string, params: readonly (string | number | null)[]) =>
      raw.prepare(sql).all(...params) as Row[],
  };
  return { raw, executor };
}

function insertSession(
  raw: DatabaseSync,
  session: { id: string; createdAt: number; endedAt?: number | null; status?: string },
  outputs: Array<{ kind: 'raw_concat' | 'polished'; text: string }> = [],
): void {
  raw
    .prepare(
      'INSERT INTO recording_sessions (id, created_at, ended_at, status) VALUES (?, ?, ?, ?)',
    )
    .run(session.id, session.createdAt, session.endedAt ?? null, session.status ?? 'completed');
  outputs.forEach((output, index) => {
    raw
      .prepare('INSERT INTO session_outputs (id, session_id, kind, text) VALUES (?, ?, ?, ?)')
      .run(`${session.id}_out_${index}`, session.id, output.kind, output.text);
  });
}

function collectAllPages(
  executor: SqliteQueryExecutor,
  request: Omit<HistoryPageIdsRequest, 'cursor'>,
): { ids: string[]; totalCounts: number[] } {
  const ids: string[] = [];
  const totalCounts: number[] = [];
  let cursor: HistoryPageIdsRequest['cursor'] = null;
  do {
    const page = listHistoryPageIds(executor, { ...request, cursor });
    ids.push(...page.ids);
    totalCounts.push(page.totalCount);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return { ids, totalCounts };
}

test('listHistoryPageIds pages newest-first by coalesce(ended_at, created_at) then id', () => {
  const { raw, executor } = createTestDatabase();
  // Ties on the sort timestamp straddle page boundaries; ended_at null falls back to created_at.
  for (let index = 0; index < 12; index += 1) {
    const timestamp = NOW - Math.floor(index / 3) * 1_000;
    insertSession(raw, {
      id: `s_${String(index).padStart(2, '0')}`,
      createdAt: timestamp - 500,
      endedAt: index % 2 === 0 ? timestamp : null,
    });
  }
  insertSession(raw, { id: 'cancelled', createdAt: NOW, status: 'cancelled' });
  insertSession(raw, { id: 'removed', createdAt: NOW, status: 'removed' });

  const expected = listHistoryPageIds(executor, { limit: 500 }).ids;
  assert.equal(expected.length, 12);
  assert.ok(!expected.includes('cancelled') && !expected.includes('removed'));

  const { ids, totalCounts } = collectAllPages(executor, { limit: 5 });
  assert.deepEqual(ids, expected);
  assert.equal(new Set(ids).size, 12);
  assert.deepEqual(totalCounts, [12, 12, 12]);
});

test('listHistoryPageIds clamps the limit and reports no cursor on the last page', () => {
  const { raw, executor } = createTestDatabase();
  insertSession(raw, { id: 'a', createdAt: NOW - 2, endedAt: NOW - 2 });
  insertSession(raw, { id: 'b', createdAt: NOW - 1, endedAt: NOW - 1 });

  const first = listHistoryPageIds(executor, { limit: 0 });
  assert.deepEqual(first.ids, ['b']);
  assert.deepEqual(first.nextCursor, { sortTimestamp: NOW - 1, id: 'b' });

  const second = listHistoryPageIds(executor, { limit: 1, cursor: first.nextCursor });
  assert.deepEqual(second, { ids: ['a'], nextCursor: null, totalCount: 2 });
});

test('listHistoryPageIds searches polished and raw transcripts once per session', () => {
  const { raw, executor } = createTestDatabase();
  insertSession(raw, { id: 'polished_only', createdAt: NOW - 3 }, [
    { kind: 'raw_concat', text: 'um the meeting' },
    { kind: 'polished', text: 'The quarterly meeting.' },
  ]);
  insertSession(raw, { id: 'raw_only', createdAt: NOW - 2, status: 'failed' }, [
    { kind: 'raw_concat', text: "quarterly numbers don't add up" },
  ]);
  insertSession(raw, { id: 'both', createdAt: NOW - 1 }, [
    { kind: 'raw_concat', text: 'quarterly plan' },
    { kind: 'polished', text: 'Quarterly plan.' },
  ]);
  insertSession(raw, { id: 'unrelated', createdAt: NOW }, [
    { kind: 'polished', text: 'Groceries.' },
  ]);

  assert.deepEqual(listHistoryPageIds(executor, { query: 'quart' }), {
    ids: ['both', 'raw_only', 'polished_only'],
    nextCursor: null,
    totalCount: 3,
  });
  assert.deepEqual(listHistoryPageIds(executor, { query: "don't" }).ids, ['raw_only']);
  assert.deepEqual(collectAllPages(executor, { query: 'quarterly', limit: 1 }).ids, [
    'both',
    'raw_only',
    'polished_only',
  ]);
});

test('listHistoryPageIds treats blank queries as unfiltered and unsearchable ones as empty', () => {
  const { raw, executor } = createTestDatabase();
  insertSession(raw, { id: 'a', createdAt: NOW }, [{ kind: 'polished', text: 'Hello.' }]);

  assert.equal(listHistoryPageIds(executor, { query: '   ' }).totalCount, 1);
  assert.deepEqual(listHistoryPageIds(executor, { query: '???' }), {
    ids: [],
    nextCursor: null,
    totalCount: 0,
  });
  assert.deepEqual(listHistoryPageIds(executor, { query: 'C++ (test' }).ids, []);
});
