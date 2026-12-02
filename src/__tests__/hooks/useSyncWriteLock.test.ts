/// <reference types="jest" />

import papi, { logger } from '@papi/frontend';
import { act, renderHook, waitFor } from '@testing-library/react';
import useSyncWriteLock from '../../hooks/useSyncWriteLock';

/**
 * Captures the hook's listener for the lock event. Returns a call that sends the listener a
 * snapshot, and the unsubscriber that the listener returns.
 */
function captureEvent() {
  let handler: ((snapshot: unknown) => void) | undefined;
  const unsubscribe = jest.fn(() => true);
  jest.mocked(papi.network.getNetworkEvent).mockReturnValue((listener) => {
    handler = listener;
    return unsubscribe;
  });
  const send = (snapshot: unknown) => {
    if (!handler) throw new Error('nothing listens for the lock event');
    act(() => handler?.(snapshot));
  };
  return { send, unsubscribe };
}

beforeEach(() => {
  jest.mocked(papi.commands.sendCommand).mockReturnValue(new Promise(() => {}));
});

describe('useSyncWriteLock', () => {
  it('reads as unlocked before the platform says otherwise', () => {
    captureEvent();
    const { result } = renderHook(() => useSyncWriteLock('p1'));

    expect(result.current).toBe(false);
  });

  it('starts from the snapshot that the platform reports', async () => {
    captureEvent();
    jest
      .mocked(papi.commands.sendCommand)
      .mockResolvedValue({ isBlocking: true, projectIds: ['P1'] });
    const { result } = renderHook(() => useSyncWriteLock('p1'));

    await waitFor(() => expect(result.current).toBe(true));
    expect(papi.commands.sendCommand).toHaveBeenCalledWith(
      'paratextBibleSendReceive.getAutoSyncBlocking',
    );
  });

  it("locks when the gate's event names the project", () => {
    const { send } = captureEvent();
    const { result } = renderHook(() => useSyncWriteLock('p1'));

    send({ isBlocking: true, projectIds: ['p1'] });

    expect(result.current).toBe(true);
    expect(papi.network.getNetworkEvent).toHaveBeenCalledWith(
      'paratextBibleSendReceive.onSyncWriteLockChanged',
    );
  });

  it('stays unlocked when the event names only another project', () => {
    const { send } = captureEvent();
    const { result } = renderHook(() => useSyncWriteLock('p1'));

    send({ isBlocking: true, projectIds: ['p2'] });

    expect(result.current).toBe(false);
  });

  it('logs a failed snapshot read', async () => {
    captureEvent();
    const error = new Error('not registered');
    jest.mocked(papi.commands.sendCommand).mockRejectedValue(error);
    renderHook(() => useSyncWriteLock('p1'));

    await waitFor(() =>
      expect(logger.warn).toHaveBeenCalledWith(
        'Interlinearizer: could not read whether Send/Receive blocks edits',
        error,
      ),
    );
  });

  it('stops listening for the event on unmount', () => {
    const { unsubscribe } = captureEvent();
    const { unmount } = renderHook(() => useSyncWriteLock('p1'));

    unmount();

    expect(unsubscribe).toHaveBeenCalled();
  });
});
