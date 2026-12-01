/**
 * @file The Send/Receive write gate's command and event, restated from core's
 *   `paratext-bible-send-receive` declarations, which `papi.d.ts` does not carry. A declaration
 *   that drifts from core's is a build error wherever both are present, so the two change
 *   together.
 *
 *   Core marks both experimental. Their payloads arrive unchecked.
 */

declare module 'papi-shared-types' {
  /** Commands the Interlinearizer sends but does not register. */
  export interface CommandHandlers {
    /**
     * The write gate's current snapshot, so a subscriber starts from it rather than from unblocked.
     * Rejects when core's backend has not registered the command yet, as at a cold start.
     */
    'paratextBibleSendReceive.getAutoSyncBlocking': () => Promise<{
      isBlocking: boolean;
      projectIds: string[];
    }>;
  }

  export interface NetworkEvents {
    /**
     * Emitted whenever the write gate arms or disarms, for every kind of sync, carrying the gate's
     * whole snapshot: whether it blocks edits on any project, and the ids of those it blocks. Only
     * Paratext 10 builds arm the gate.
     */
    'paratextBibleSendReceive.onSyncWriteLockChanged': {
      isBlocking: boolean;
      projectIds: string[];
    };
  }
}
