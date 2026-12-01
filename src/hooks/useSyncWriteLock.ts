import papi, { logger } from '@papi/frontend';
import { useEvent } from 'platform-bible-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isSyncLocked, readSyncLockedProjects } from '../utils/sync-write-lock';

/**
 * Whether Send/Receive blocks edits on `projectId`. Reads as `false` until the platform says
 * otherwise, and stays `false` when the platform cannot say.
 */
export default function useSyncWriteLock(projectId: string): boolean {
  const [lockedProjectIds, setLockedProjectIds] = useState<readonly string[]>([]);
  // An event's snapshot overrides the one asked for on mount, even when that request settles after
  // the event.
  const heardRef = useRef(false);
  const event = useMemo(
    () => papi.network.getNetworkEvent('paratextBibleSendReceive.onSyncWriteLockChanged'),
    [],
  );
  useEvent(
    event,
    useCallback((snapshot: unknown) => {
      heardRef.current = true;
      setLockedProjectIds(readSyncLockedProjects(snapshot));
    }, []),
  );
  useEffect(() => {
    (async () => {
      const snapshot = await papi.commands.sendCommand(
        'paratextBibleSendReceive.getAutoSyncBlocking',
      );
      if (!heardRef.current) setLockedProjectIds(readSyncLockedProjects(snapshot));
    })().catch((e) =>
      logger.warn('Interlinearizer: could not read whether Send/Receive blocks edits', e),
    );
  }, []);
  return isSyncLocked(lockedProjectIds, projectId);
}
