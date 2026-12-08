import { drizzle, type ExpoSQLiteDatabase } from 'drizzle-orm/expo-sqlite';
import { migrate } from 'drizzle-orm/expo-sqlite/migrator';
import { openDatabaseSync, type SQLiteDatabase } from 'expo-sqlite';

import { ensureHistorySearchIndex, recoverLegacyPrunedSessions } from '@toph/dictation-core';

import migrations from '../../drizzle/migrations';

export type TophDatabase = ExpoSQLiteDatabase;

interface OpenedDatabase {
  readonly db: TophDatabase;
  readonly sqlite: SQLiteDatabase;
}

let opening: Promise<OpenedDatabase> | undefined;

/**
 * Opens, migrates and prepares the app's one database once per JS runtime: Drizzle migrations,
 * then core's legacy-pruned recovery and the FTS5 history search index. Home and the keyboard's
 * task share it. A failure stays rejected until the app restarts: there is no retry.
 */
function openPreparedDatabase(): Promise<OpenedDatabase> {
  opening ??= (async () => {
    const sqlite = openDatabaseSync('toph.db');
    const db = drizzle(sqlite);
    await migrate(db, migrations);
    const executor = {
      exec: (sql: string) => sqlite.execSync(sql),
      hasRow: (sql: string) => sqlite.getFirstSync(sql) !== null,
    };
    recoverLegacyPrunedSessions(executor);
    ensureHistorySearchIndex(executor);
    return { db, sqlite };
  })();
  return opening;
}

/** The typed Drizzle database, for ordinary reads and writes. */
export async function openDatabase(): Promise<TophDatabase> {
  return (await openPreparedDatabase()).db;
}

/**
 * The raw `expo-sqlite` handle of the same database, for the history module's FTS5 and keyset
 * queries that Drizzle's query builder cannot express.
 */
export async function openRawDatabase(): Promise<SQLiteDatabase> {
  return (await openPreparedDatabase()).sqlite;
}
