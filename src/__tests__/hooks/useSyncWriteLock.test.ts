/// <reference types="jest" />

import papi, { logger } from '@papi/frontend';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useEvent } from 'platform-bible-react';
import useSyncWriteLock from '../../hooks/useSyncWriteLock';

const LOCK_EVENT = () => () => true;

/** The write gate's snapshot, as `getAutoSyncBlocking` reports it. */
type SyncSnapshot = { isBlocking: boolean; projectIds: string[] };

/** Relays `snapshot` to the hook's latest listener, as the platform does. */
function relay(snapshot: unknown): void {
  const handler = [...jest.mocked(useEvent).mock.calls]
    .reverse()
    .find(([event]) => event === LOCK_EVENT)?.[1];
  if (typeof handler !== 'function') throw new Error('nothing listens for the lock event');
  act(() => handler(snapshot));
}

/** Makes the platform's snapshot wait until the test reports it. */
function holdSnapshot(): (snapshot: SyncSnapshot) => Promise<void> {
  let report: (snapshot: SyncSnapshot) => void = () => {};
  jest.mocked(papi.commands.sendCommand).mockReturnValue(
    new Promise<SyncSnapshot>((resolve) => {
      report = resolve;
    }),
  );
  return async (snapshot) => {
    await act(async () => report(snapshot));
  };
}

beforeEach(() => {
  jest.mocked(papi.network.getNetworkEvent).mockReturnValue(LOCK_EVENT);
  jest.mocked(papi.commands.sendCommand).mockResolvedValue({ isBlocking: false, projectIds: [] });
});

describe('useSyncWriteLock', () => {
  it('reads as unlocked before the platform says otherwise', () => {
    holdSnapshot();
    const { result } = renderHook(() => useSyncWriteLock('p1'));

    expect(result.current).toBe(false);
  });

  it('starts from the snapshot that the platform reports', async () => {
    jest
      .mocked(papi.commands.sendCommand)
      .mockResolvedValue({ isBlocking: true, projectIds: ['P1'] });
    const { result } = renderHook(() => useSyncWriteLock('p1'));

    await waitFor(() => expect(result.current).toBe(true));
    expect(papi.commands.sendCommand).toHaveBeenCalledWith(
      'paratextBibleSendReceive.getAutoSyncBlocking',
    );
  });

  it('locks when the event names the project', () => {
    holdSnapshot();
    const { result } = renderHook(() => useSyncWriteLock('p1'));

    relay({ isBlocking: true, projectIds: ['p1'] });

    expect(result.current).toBe(true);
  });

  it('stays unlocked when the event names only another project', () => {
    holdSnapshot();
    const { result } = renderHook(() => useSyncWriteLock('p1'));

    relay({ isBlocking: true, projectIds: ['p2'] });

    expect(result.current).toBe(false);
  });

  it('unlocks when the event lifts the block', () => {
    holdSnapshot();
    const { result } = renderHook(() => useSyncWriteLock('p1'));
    relay({ isBlocking: true, projectIds: ['p1'] });

    relay({ isBlocking: false, projectIds: [] });

    expect(result.current).toBe(false);
  });

  it('keeps what the event said over a snapshot reported after it', async () => {
    const report = holdSnapshot();
    const { result } = renderHook(() => useSyncWriteLock('p1'));
    relay({ isBlocking: false, projectIds: [] });

    await report({ isBlocking: true, projectIds: ['p1'] });

    expect(result.current).toBe(false);
  });

  it('logs a snapshot that the platform cannot report, staying unlocked', async () => {
    jest.mocked(papi.commands.sendCommand).mockRejectedValue(new Error('not registered'));
    const { result } = renderHook(() => useSyncWriteLock('p1'));

    await waitFor(() =>
      expect(logger.warn).toHaveBeenCalledWith(
        'Interlinearizer: could not read whether Send/Receive blocks edits',
        expect.any(Error),
      ),
    );
    expect(result.current).toBe(false);
  });
});
