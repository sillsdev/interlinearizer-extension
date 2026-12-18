/**
 * Prefix of every {@link RemovedSegmentError} message, which identifies the error once PAPI keeps
 * only the message.
 */
const REMOVED_SEGMENT_MESSAGE = 'Interlinearizer: the text no longer has segment';

/** Thrown by a write to a segment that the text, as the session segments it, no longer has. */
export class RemovedSegmentError extends Error {
  constructor(segmentId: string) {
    super(`${REMOVED_SEGMENT_MESSAGE} ${segmentId}`);
    this.name = 'RemovedSegmentError';
  }
}

/**
 * Whether `error` is a {@link RemovedSegmentError}, as thrown or as it arrives through PAPI, which
 * keeps only its message.
 */
export function isRemovedSegmentError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes(REMOVED_SEGMENT_MESSAGE);
}
