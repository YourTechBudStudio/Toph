import assert from 'node:assert/strict';
import test from 'node:test';

import {
  retainableSessionStatuses,
  retainedAudioMaxAgeMs,
  retainedAudioMaxSessions,
  retainedSessionCount,
  selectSessionsForAudioPruning,
  type AudioPruneCandidate,
} from '../../src/index';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = 1_750_000_000_000;

function makeCandidate(
  overrides: Partial<AudioPruneCandidate> & { id: string },
): AudioPruneCandidate {
  return {
    createdAt: NOW - 1_000,
    endedAt: NOW - 1_000,
    status: 'completed',
    audioPrunedAt: null,
    ...overrides,
  };
}

test('exports expected audio retention constants and deprecated alias', () => {
  assert.equal(retainedAudioMaxSessions, 100);
  assert.equal(retainedAudioMaxAgeMs, 7 * DAY_MS);
  assert.equal(retainedSessionCount, 10);
});

test('selectSessionsForAudioPruning enforces the 100-session cap newest-first', () => {
  const sessions = Array.from({ length: 105 }, (_, index) =>
    makeCandidate({
      id: `session_${String(index).padStart(3, '0')}`,
      createdAt: NOW - (105 - index) * 1_000,
      endedAt: NOW - (105 - index) * 1_000,
    }),
  );

  const originalOrder = sessions.map((s) => s.id);
  const pruned = selectSessionsForAudioPruning(sessions, { now: NOW });

  assert.deepEqual(
    sessions.map((s) => s.id),
    originalOrder,
    'does not mutate the caller array',
  );
  assert.deepEqual(
    pruned.map((s) => s.id),
    ['session_004', 'session_003', 'session_002', 'session_001', 'session_000'],
  );
});

test('selectSessionsForAudioPruning enforces the 7-day age boundary', () => {
  const sessions = [
    makeCandidate({ id: 'fresh', endedAt: NOW - 1_000, createdAt: NOW - 1_000 }),
    makeCandidate({
      id: 'exact_boundary',
      endedAt: NOW - retainedAudioMaxAgeMs,
      createdAt: NOW - retainedAudioMaxAgeMs,
    }),
    makeCandidate({
      id: 'one_ms_past',
      endedAt: NOW - retainedAudioMaxAgeMs - 1,
      createdAt: NOW - retainedAudioMaxAgeMs - 1,
    }),
    makeCandidate({
      id: 'ten_days_old',
      endedAt: NOW - 10 * DAY_MS,
      createdAt: NOW - 10 * DAY_MS,
    }),
  ];

  const pruned = selectSessionsForAudioPruning(sessions, { now: NOW });
  assert.deepEqual(
    pruned.map((s) => s.id),
    ['one_ms_past', 'ten_days_old'],
  );
});

test('selectSessionsForAudioPruning applies whichever limit comes first (count or age)', () => {
  const sessions = [
    makeCandidate({ id: 'recent_1', endedAt: NOW - 1 * DAY_MS, createdAt: NOW - 1 * DAY_MS }),
    makeCandidate({ id: 'recent_2', endedAt: NOW - 2 * DAY_MS, createdAt: NOW - 2 * DAY_MS }),
    makeCandidate({ id: 'old_1', endedAt: NOW - 8 * DAY_MS, createdAt: NOW - 8 * DAY_MS }),
    makeCandidate({ id: 'old_2', endedAt: NOW - 9 * DAY_MS, createdAt: NOW - 9 * DAY_MS }),
  ];

  // Count cap is 10, but age cap still prunes both old sessions.
  assert.deepEqual(
    selectSessionsForAudioPruning(sessions, { now: NOW, maxSessions: 10 }).map((s) => s.id),
    ['old_1', 'old_2'],
  );

  // Count cap is 1, so recent_2 plus both old sessions are pruned.
  assert.deepEqual(
    selectSessionsForAudioPruning(sessions, { now: NOW, maxSessions: 1 }).map((s) => s.id),
    ['recent_2', 'old_1', 'old_2'],
  );
});

test('selectSessionsForAudioPruning ignores already-pruned and non-retainable sessions', () => {
  const nonRetainable = ['recording', 'segmenting', 'polishing', 'cancelled', 'removed'] as const;
  const sessions: AudioPruneCandidate[] = [
    ...nonRetainable.map((status) =>
      makeCandidate({
        id: `ignored_${status}`,
        status,
        endedAt: NOW - 30 * DAY_MS,
        createdAt: NOW - 30 * DAY_MS,
      }),
    ),
    makeCandidate({
      id: 'already_pruned',
      status: 'completed',
      audioPrunedAt: NOW - 1_000,
      endedAt: NOW - 30 * DAY_MS,
      createdAt: NOW - 30 * DAY_MS,
    }),
    ...retainableSessionStatuses.map((status, index) =>
      makeCandidate({
        id: `retainable_${status}`,
        status,
        endedAt: NOW - (index + 10) * DAY_MS,
        createdAt: NOW - (index + 10) * DAY_MS,
      }),
    ),
  ];

  const pruned = selectSessionsForAudioPruning(sessions, { now: NOW });
  assert.deepEqual(
    pruned.map((s) => s.id),
    retainableSessionStatuses.map((status) => `retainable_${status}`),
  );
});

test('selectSessionsForAudioPruning falls back to createdAt when endedAt is null and tie-breaks deterministically', () => {
  const t = NOW - 1_000;
  const sessions = [
    makeCandidate({ id: 'a', createdAt: t - 10, endedAt: t }),
    makeCandidate({ id: 'b', createdAt: t, endedAt: null }),
    makeCandidate({ id: 'c', createdAt: t, endedAt: t }),
    makeCandidate({ id: 'd', createdAt: t, endedAt: t }),
  ];

  // Expected newest-first order:
  // 1. d (sort=t, createdAt=t, id='d')
  // 2. c (sort=t, createdAt=t, id='c')
  // 3. b (sort=t, createdAt=t, id='b')
  // 4. a (sort=t, createdAt=t-10, id='a')
  const pruned = selectSessionsForAudioPruning(sessions, { now: NOW, maxSessions: 2 });
  assert.deepEqual(
    pruned.map((s) => s.id),
    ['b', 'a'],
  );
});
