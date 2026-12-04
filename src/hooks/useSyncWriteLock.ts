import papi, { logger } from '@papi/frontend';
import { useEffect, useState } from 'react';
import { followSyncWriteLock, isSyncLocked } from '../utils/sync-write-lock';

/**
 * Whether Send/Receive blocks edits on `projectId`. Reads as `false` until the platform says
 * otherwise, and stays `false` when the platform cannot say.
 */
export default function useSyncWriteLock(projectId: string): boolean {
  const [lockedProjectIds, setLockedProjectIds] = useState<readonly string[]>([]);
  useEffect(() => {
    const stop = followSyncWriteLock(
      papi.network.getNetworkEvent('paratextBibleSendReceive.onSyncWriteLockChanged'),
      () => papi.commands.sendCommand('paratextBibleSendReceive.getAutoSyncBlocking'),
      setLockedProjectIds,
      (message, e) => logger.warn(message, e),
    );
    return () => {
      stop();
    };
  }, []);
  return isSyncLocked(lockedProjectIds, projectId);
}
