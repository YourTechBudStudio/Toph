import { strict as assert } from 'node:assert';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import Database from 'better-sqlite3';

import type { ProviderUsageEvent, SessionOutput } from '@toph/dictation-core';

import type { TophDataPaths } from '../../src/main/paths.ts';
import type { RecordingSessionStore } from '../../src/main/stores/session-store.ts';
import { registerTsExtensionResolver } from '../helpers/ts-extension-resolver.ts';

registerTsExtensionResolver();

const { retainedAudioMaxAgeMs, retainedAudioMaxSessions } = await import('@toph/dictation-core');
const { createRecordingSessionStore } = await import('../../src/main/stores/session-store.ts');

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

async function createTempPaths() {
  const dataDirectory = await mkdtemp(join(tmpdir(), 'toph-history-store-test-'));
  const paths = {
    dataDirectory,
    authPath: join(dataDirectory, 'auth.json'),
    settingsPath: join(dataDirectory, 'settings.json'),
    databasePath: join(dataDirectory, 'toph.db'),
    pricingDirectory: join(dataDirectory, 'pricing'),
    modelsDevCachePath: join(dataDirectory, 'pricing', 'models-dev.json'),
    recordingsDirectory: join(dataDirectory, 'recordings'),
    diagnosticsDirectory: join(dataDirectory, 'diagnostics'),
    transcriptionDiagnosticsPath: join(dataDirectory, 'diagnostics', 'transcription.jsonl'),
    shortcutTriggerScriptPath: join(dataDirectory, 'shortcut-trigger.sh'),
  } satisfies TophDataPaths;

  return { dataDirectory, paths };
}

async function createStore() {
  const { dataDirectory, paths } = await createTempPaths();
  const store = await createRecordingSessionStore({ paths, migrationsFolder });
  return {
    store,
    paths,
    async dispose() {
      store.close();
      await rm(dataDirectory, { recursive: true, force: true });
    },
  };
}

function makeOutput(
  sessionId: string,
  id: string,
  text: string,
  options: { kind?: 'raw_concat' | 'polished'; createdAt?: number } = {},
): SessionOutput {
  return {
    id,
    sessionId,
    kind: options.kind ?? 'polished',
    text,
    sourceOutputId: null,
    provider: 'test',
    model: 'test-model',
    rulePresetId: 'engineer',
    rulePresetHash: 'rule-hash',
    createdAt: options.createdAt ?? Date.now(),
  };
}

function makeUsageEvent(
  sessionId: string,
  id: string,
  relatedEntityId: string,
  costMicros: number,
  createdAt: number,
): ProviderUsageEvent {
  return {
    id,
    sessionId,
    operationKind: 'inference',
    relatedEntityKind: 'session_output',
    relatedEntityId,
    provider: 'test',
    model: 'test-model',
    billingMode: 'metered',
    audioDurationMs: null,
    billableDurationMs: null,
    inputTokens: 10,
    cachedInputTokens: null,
    outputTokens: 10,
    estimatedCostUsdMicros: costMicros,
    costSource: 'provider_reported',
    pricingCatalogProviderId: null,
    pricingCatalogModelId: null,
    providerRequestId: null,
    providerResponseJson: null,
    createdAt,
  };
}

async function createCompletedSession(
  store: RecordingSessionStore,
  options: {
    endedAt: number;
    text: string;
    rawText?: string;
    costMicros?: number;
    writeAudio?: boolean;
  },
) {
  const session = await store.createRecordingSession({
    transcriptionProviderId: 'openai-sub',
    transcriptionModel: 'chatgpt-backend-transcribe',
  });
  if (options.writeAudio ?? true) {
    await writeFile(session.rawAudioPath, Buffer.from('RIFFtest'));
  }
  await store.markRecorded({
    sessionId: session.id,
    endedAt: options.endedAt,
    durationMs: 2_000,
  });
  await store.insertPlannedBatches({
    sessionId: session.id,
    batches: [
      {
        id: `batch-${session.id}`,
        sequence: 0,
        sourceDurationMs: 2_000,
        derivedAudioDurationMs: 2_000,
        createdLive: false,
        sourceRanges: [],
      },
    ],
  });

  if (options.rawText) {
    await store.createSessionOutput({
      output: makeOutput(session.id, `raw-${session.id}`, options.rawText, {
        kind: 'raw_concat',
        createdAt: options.endedAt,
      }),
    });
  }

  const outputId = `out-${session.id}`;
  await store.createSessionOutput({
    output: makeOutput(session.id, outputId, options.text, {
      kind: 'polished',
      createdAt: options.endedAt,
    }),
    usageEvent:
      options.costMicros !== undefined
        ? makeUsageEvent(session.id, `usage-${session.id}`, outputId, options.costMicros, options.endedAt)
        : undefined,
  });
  await store.selectSessionOutput({ sessionId: session.id, outputId });
  return session;
}

test('audio pruning deletes wav files past 100 sessions or 7 days while preserving transcripts, status, and 28-day stats', async () => {
  const { store, dispose } = await createStore();
  try {
    const now = 1_800_000_000_000;
    const oldSession = await createCompletedSession(store, {
      endedAt: now - retainedAudioMaxAgeMs - 60_000,
      text: 'Ancient transcript stays in stats and history',
      costMicros: 500,
    });
    const failedOldSession = await store.createRecordingSession({
      transcriptionProviderId: 'openai-sub',
      transcriptionModel: 'chatgpt-backend-transcribe',
    });
    await writeFile(failedOldSession.rawAudioPath, Buffer.from('RIFFfailed'));
    await store.markRecorded({
      sessionId: failedOldSession.id,
      endedAt: now - retainedAudioMaxAgeMs - 120_000,
      durationMs: 1_000,
    });
    await store.markFailed({
      sessionId: failedOldSession.id,
      errorMessage: 'Network timeout',
    });

    const recentSessions = [];
    for (let index = 0; index < retainedAudioMaxSessions + 2; index += 1) {
      recentSessions.push(
        await createCompletedSession(store, {
          endedAt: now - (retainedAudioMaxSessions + 2 - index) * 1_000,
          text: `Recent dictation number ${index}`,
          costMicros: 100,
        }),
      );
    }

    await store.pruneRetainedSessions({ now });

    // Old sessions + the 2 oldest recent sessions beyond 100 should have pruned audio.
    for (const pruned of [oldSession, failedOldSession, recentSessions[0]!, recentSessions[1]!]) {
      assert.equal(existsSync(pruned.rawAudioPath), false);
      const row = await store.getSession(pruned.id);
      assert.equal(row?.audioPrunedAt, now);
      assert.notEqual(row?.status, 'removed');
    }

    // Newest 100 sessions keep their audio on disk and remain unpruned.
    const newest = recentSessions.at(-1)!;
    assert.equal(existsSync(newest.rawAudioPath), true);
    assert.equal((await store.getSession(newest.id))?.audioPrunedAt, null);

    // Pruned session cannot be rerun even though its DB row still exists.
    await assert.rejects(
      () =>
        store.prepareSessionForRerun(oldSession.id, {
          transcriptionProviderId: 'openai-sub',
          transcriptionModel: 'chatgpt-backend-transcribe',
        }),
      /no longer has retained audio/,
    );

    // 28-day stats still include all completed sessions (1 old + 102 recent = 103).
    const stats = await store.getDashboardStats({
      now,
      rollingWindowDays: 28,
      typingWpm: 50,
    });
    assert.equal(stats.meteredSpendUsdMicros, 500 + (retainedAudioMaxSessions + 2) * 100);
    assert.ok(stats.words > 400);

    // History still includes all 104 retainable sessions (including pruned failed session).
    const page = await store.listHistoryPage({ limit: 500 });
    assert.equal(page.totalCount, retainedAudioMaxSessions + 4);
    const failedEntry = page.items.find((item) => item.session.id === failedOldSession.id);
    assert.ok(failedEntry);
    assert.equal(failedEntry.session.status, 'failed');
    assert.equal(failedEntry.session.audioPrunedAt, now);
    assert.equal(failedEntry.rawAudioAvailable, false);
  } finally {
    await dispose();
  }
});

test('startup recovers legacy auto-pruned sessions while keeping manually deleted sessions removed', async () => {
  const { dataDirectory, paths } = await createTempPaths();
  try {
    // Seed a database with one legacy auto-pruned session and one manually deleted session.
    const initialStore = await createRecordingSessionStore({ paths, migrationsFolder });
    const legacySession = await createCompletedSession(initialStore, {
      endedAt: 1_700_000_000_000,
      text: 'Legacy auto pruned transcript',
      costMicros: 250,
    });
    const manuallyDeleted = await createCompletedSession(initialStore, {
      endedAt: 1_700_000_001_000,
      text: 'Manually deleted transcript',
      costMicros: 250,
    });
    await initialStore.removeSession(manuallyDeleted.id);
    initialStore.close();

    // Simulate legacy pruner overwriting status = 'removed' without clearing selected_output_id.
    const rawDb = new Database(paths.databasePath);
    rawDb
      .prepare("update recording_sessions set status = 'removed', audio_pruned_at = null where id = ?")
      .run(legacySession.id);
    rawDb.close();

    // Reopen store: bootstrap recovery should restore legacySession and leave manuallyDeleted removed.
    const reopened = await createRecordingSessionStore({ paths, migrationsFolder });
    try {
      const recovered = await reopened.getSession(legacySession.id);
      assert.equal(recovered?.status, 'completed');
      assert.equal(recovered?.audioPrunedAt, 1_700_000_000_000);

      const deleted = await reopened.getSession(manuallyDeleted.id);
      assert.equal(deleted?.status, 'removed');
      assert.equal(deleted?.selectedOutputId, null);

      const history = await reopened.listHistoryPage({ limit: 25 });
      assert.deepEqual(
        history.items.map((item) => item.session.id),
        [legacySession.id],
      );
      assert.equal(history.items[0]?.rawAudioAvailable, false);
    } finally {
      reopened.close();
    }
  } finally {
    await rm(dataDirectory, { recursive: true, force: true });
  }
});

test('manual delete wipes outputs, batches, usage, audio, and removes session from history, search, and stats', async () => {
  const { store, dispose } = await createStore();
  try {
    const now = 1_800_000_000_000;
    const kept = await createCompletedSession(store, {
      endedAt: now - 1_000,
      text: 'Alpha retained transcript',
      costMicros: 300,
    });
    const deleted = await createCompletedSession(store, {
      endedAt: now,
      text: 'Zephyr deleted transcript',
      costMicros: 700,
    });

    await store.removeSession(deleted.id);

    assert.equal(existsSync(deleted.rawAudioPath), false);
    assert.equal((await store.getSession(deleted.id))?.status, 'removed');

    const history = await store.listHistoryPage({ limit: 25 });
    assert.deepEqual(
      history.items.map((item) => item.session.id),
      [kept.id],
    );

    const searchDeleted = await store.listHistoryPage({ query: 'Zephyr' });
    assert.equal(searchDeleted.totalCount, 0);
    assert.deepEqual(searchDeleted.items, []);

    const stats = await store.getDashboardStats({
      now,
      rollingWindowDays: 28,
      typingWpm: 50,
    });
    assert.equal(stats.meteredSpendUsdMicros, 300);
    assert.equal(stats.words, 3);
  } finally {
    await dispose();
  }
});

test('keyset pagination returns stable non-overlapping pages including equal sort timestamps', async () => {
  const { store, dispose } = await createStore();
  try {
    const sharedTimestamp = 1_800_000_000_000;
    const createdIds: string[] = [];
    for (let index = 0; index < 7; index += 1) {
      const session = await createCompletedSession(store, {
        endedAt: index < 3 ? sharedTimestamp : sharedTimestamp + index * 1_000,
        text: `Paginated item ${index}`,
      });
      createdIds.push(session.id);
    }

    const seenIds: string[] = [];
    let cursor = null;
    let pageCount = 0;
    do {
      const page = await store.listHistoryPage({ limit: 2, cursor });
      assert.equal(page.totalCount, 7);
      seenIds.push(...page.items.map((item) => item.session.id));
      cursor = page.nextCursor;
      pageCount += 1;
    } while (cursor !== null);

    assert.equal(pageCount, 4);
    assert.equal(seenIds.length, 7);
    assert.equal(new Set(seenIds).size, 7);
    assert.deepEqual([...seenIds].sort(), [...createdIds].sort());
  } finally {
    await dispose();
  }
});

test('FTS5 search matches polished and raw transcripts, stays in sync on rerun, and handles punctuation safely', async () => {
  const { store, dispose } = await createStore();
  try {
    const now = 1_800_000_000_000;
    const sessionA = await createCompletedSession(store, {
      endedAt: now - 2_000,
      rawText: 'raw unpolished C++ kubernetes phrase',
      text: 'Polished final sentence about TypeScript',
    });
    const sessionB = await createCompletedSession(store, {
      endedAt: now - 1_000,
      text: "Don't forget the O'Reilly book at 10:30",
    });

    // Matches raw_concat transcript even though selected output is polished.
    const rawHit = await store.listHistoryPage({ query: 'kuber' });
    assert.deepEqual(
      rawHit.items.map((item) => item.session.id),
      [sessionA.id],
    );

    // Matches polished transcript.
    const polishedHit = await store.listHistoryPage({ query: 'TypeScript' });
    assert.deepEqual(
      polishedHit.items.map((item) => item.session.id),
      [sessionA.id],
    );

    // Handles punctuation / FTS5 special characters without throwing.
    const punctuationHit = await store.listHistoryPage({ query: "O'Reilly 10:30" });
    assert.deepEqual(
      punctuationHit.items.map((item) => item.session.id),
      [sessionB.id],
    );

    // Non-empty punctuation-only query returns zero matches rather than all history.
    const punctuationOnly = await store.listHistoryPage({ query: '??? ---' });
    assert.equal(punctuationOnly.totalCount, 0);
    assert.deepEqual(punctuationOnly.items, []);

    // Rerun preparation clears non-selected raw output; FTS5 trigger removes stale raw text.
    await store.prepareSessionForRerun(sessionA.id, {
      transcriptionProviderId: 'openai-sub',
      transcriptionModel: 'chatgpt-backend-transcribe',
    });
    const afterPrepare = await store.listHistoryPage({ query: 'kubernetes' });
    assert.equal(afterPrepare.totalCount, 0);

    // New output written after rerun is immediately searchable.
    await store.createSessionOutput({
      output: makeOutput(sessionA.id, `rerun-${sessionA.id}`, 'Refreshed transcript about Rust'),
    });
    await store.selectSessionOutput({ sessionId: sessionA.id, outputId: `rerun-${sessionA.id}` });
    const afterRerun = await store.listHistoryPage({ query: 'Rust' });
    assert.deepEqual(
      afterRerun.items.map((item) => item.session.id),
      [sessionA.id],
    );
  } finally {
    await dispose();
  }
});
