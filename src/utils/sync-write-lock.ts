import type { Unsubscriber } from 'platform-bible-utils';
import { ReadOnlyAnalysisError } from '../types/read-only-analysis-error';

/**
 * Phrase in every {@link moveRefusedWhileSyncLocked} error, by which the error is known from its
 * message alone.
 */
const MOVE_WAITS_FOR_SYNC = 'cannot move to the C# store while Send/Receive runs';

/** The error that refuses to move the saved project `projectId` to the C# store during a sync. */
export function moveRefusedWhileSyncLocked(projectId: string): ReadOnlyAnalysisError {
  return new ReadOnlyAnalysisError(`Interlinearizer: ${projectId} ${MOVE_WAITS_FOR_SYNC}`);
}

/**
 * Whether `failure` is a {@link moveRefusedWhileSyncLocked} error. Accepts the thrown error, or the
 * plain object that it becomes once it crosses PAPI.
 */
export function isMoveRefusedWhileSyncLocked(failure: unknown): boolean {
  const message =
    failure && typeof failure === 'object' && 'message' in failure ? failure.message : failure;
  return typeof message === 'string' && message.includes(MOVE_WAITS_FOR_SYNC);
}

/**
 * The ids, upper-cased, of the projects that a Send/Receive write-gate snapshot blocks edits on. A
 * malformed snapshot reads as blocking none, so that a broken signal never leaves editing locked.
 */
export function readSyncLockedProjects(snapshot: unknown): string[] {
  if (typeof snapshot !== 'object' || !snapshot) return [];
  if (!('isBlocking' in snapshot) || !('projectIds' in snapshot)) return [];
  const { isBlocking, projectIds } = snapshot;
  if (isBlocking !== true || !Array.isArray(projectIds)) return [];
  return projectIds.filter((id) => typeof id === 'string').map((id) => id.toUpperCase());
}

/**
 * Whether `lockedProjectIds` name `projectId`. The ids must be upper-cased, as
 * {@link readSyncLockedProjects} returns them.
 */
export function isSyncLocked(lockedProjectIds: readonly string[], projectId: string): boolean {
  return lockedProjectIds.includes(projectId.toUpperCase());
}

/**
 * Follows which projects Send/Receive's write gate blocks edits on.
 *
 * An event's snapshot overrides the starting one, even when the starting one arrives after the
 * event.
 *
 * @param onLockChanged - The gate's `onSyncWriteLockChanged` event.
 * @param readSnapshot - Reads the gate's starting snapshot, as `getAutoSyncBlocking` does.
 * @param onChange - Receives the blocked ids, upper-cased, from the starting snapshot and from each
 *   event.
 * @param warn - Receives a failure to read the starting snapshot.
 * @returns Stops following. A starting snapshot that arrives afterward is dropped.
 */
export function followSyncWriteLock(
  onLockChanged: (handler: (snapshot: unknown) => void) => Unsubscriber,
  readSnapshot: () => Promise<unknown>,
  onChange: (lockedProjectIds: string[]) => void,
  warn: (message: string, error: unknown) => void,
): Unsubscriber {
  let heard = false;
  let stopped = false;
  const unsubscribe = onLockChanged((snapshot) => {
    heard = true;
    onChange(readSyncLockedProjects(snapshot));
  });
  (async () => {
    const snapshot = await readSnapshot();
    if (!heard && !stopped) onChange(readSyncLockedProjects(snapshot));
  })().catch((e) => warn('Interlinearizer: could not read whether Send/Receive blocks edits', e));
  return () => {
    stopped = true;
    return unsubscribe();
  };
}
