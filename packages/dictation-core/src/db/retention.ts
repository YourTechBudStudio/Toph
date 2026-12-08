import type { RecordingSessionStatus } from './schema';

/** Maximum number of sessions whose audio files are kept on disk. */
export const retainedAudioMaxSessions = 100;

/** Maximum age (7 days) before a session's audio files are pruned from disk. */
export const retainedAudioMaxAgeMs = 7 * 24 * 60 * 60 * 1000;

/**
 * @deprecated Replaced by `retainedAudioMaxSessions` and `selectSessionsForAudioPruning`.
 * Retained temporarily until desktop and mobile migrate off count-only status pruning.
 */
export const retainedSessionCount = 10;

/** Statuses that count toward retention and appear in history. `cancelled` and `removed` never do. */
export const retainableSessionStatuses = [
  'recorded',
  'segmented',
  'completed',
  'failed',
  'no_speech',
  'recording_failed',
] as const;

const retainableSessionStatusSet = new Set<RecordingSessionStatus>(retainableSessionStatuses);

export interface AudioPruneCandidate {
  id: string;
  createdAt: number;
  endedAt: number | null;
  status: RecordingSessionStatus;
  audioPrunedAt: number | null;
}

export interface SelectSessionsForAudioPruningOptions {
  now: number;
  maxSessions?: number;
  maxAgeMs?: number;
}

function compareNewestFirst(a: AudioPruneCandidate, b: AudioPruneCandidate): number {
  const aTimestamp = a.endedAt ?? a.createdAt;
  const bTimestamp = b.endedAt ?? b.createdAt;
  if (bTimestamp !== aTimestamp) {
    return bTimestamp - aTimestamp;
  }
  if (b.createdAt !== a.createdAt) {
    return b.createdAt - a.createdAt;
  }
  if (a.id < b.id) {
    return 1;
  }
  if (a.id > b.id) {
    return -1;
  }
  return 0;
}

/**
 * Selects retainable sessions with unpruned audio that exceed either the session-count limit
 * or the maximum age relative to `now`, ordered newest-first before applying the cutoffs.
 */
export function selectSessionsForAudioPruning<T extends AudioPruneCandidate>(
  sessions: readonly T[],
  options: SelectSessionsForAudioPruningOptions,
): T[] {
  const maxSessions = options.maxSessions ?? retainedAudioMaxSessions;
  const maxAgeMs = options.maxAgeMs ?? retainedAudioMaxAgeMs;

  const eligible = sessions
    .filter(
      (session) => session.audioPrunedAt === null && retainableSessionStatusSet.has(session.status),
    )
    .sort(compareNewestFirst);

  return eligible.filter((session, index) => {
    const sortTimestamp = session.endedAt ?? session.createdAt;
    return index >= maxSessions || options.now - sortTimestamp > maxAgeMs;
  });
}
