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
