import papi from '@papi/frontend';
import type { NetworkEvents } from 'papi-shared-types';
import { useEvent } from 'platform-bible-react';
import { useCallback, useMemo, useState } from 'react';
import type { MoveProgress } from '../services/storeProjects';

type MoveProgressEvent = NetworkEvents['interlinearizer.onStoreMoveProgress'];

/**
 * The latest progress heard of moving the saved project `interlinearProjectId` over
 * `sourceProjectId` to the C# store, or `undefined` when none is heard. Reports are heard only
 * while the hook is given that project.
 */
export default function useStoreMoveProgress(
  sourceProjectId: string,
  interlinearProjectId: string | undefined,
): MoveProgress | undefined {
  const event = useMemo(
    () => papi.network.getNetworkEvent('interlinearizer.onStoreMoveProgress'),
    [],
  );
  const [heard, setHeard] = useState<MoveProgressEvent>();
  useEvent(
    event,
    useCallback(
      (progress: MoveProgressEvent) => {
        if (
          progress.sourceProjectId === sourceProjectId &&
          progress.interlinearProjectId === interlinearProjectId
        )
          setHeard(progress);
      },
      [sourceProjectId, interlinearProjectId],
    ),
  );
  if (
    heard?.sourceProjectId !== sourceProjectId ||
    heard.interlinearProjectId !== interlinearProjectId
  )
    return undefined;
  return { moved: heard.moved, total: heard.total };
}
