import type { Unsubscriber } from 'platform-bible-utils';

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
