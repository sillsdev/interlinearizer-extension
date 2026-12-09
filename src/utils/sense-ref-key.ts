import type { SenseRef } from 'interlinearizer';

/** One key per sense, so refs equal in every field share it. */
export function senseRefKey({ authority, projectId, senseId }: SenseRef): string {
  return JSON.stringify([authority, projectId, senseId]);
}
