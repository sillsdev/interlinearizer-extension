/// <reference types="jest" />

import { ReadOnlyAnalysisError } from '../../types/read-only-analysis-error';
import {
  followSyncWriteLock,
  isMoveRefusedWhileSyncLocked,
  isSyncLocked,
  moveRefusedWhileSyncLocked,
  readSyncLockedProjects,
} from '../../utils/sync-write-lock';

describe('readSyncLockedProjects', () => {
  it('reads the blocked ids, upper-cased', () => {
    expect(readSyncLockedProjects({ isBlocking: true, projectIds: ['abc', 'Def'] })).toEqual([
      'ABC',
      'DEF',
    ]);
  });

  it('reads none from a snapshot that is not blocking', () => {
    expect(readSyncLockedProjects({ isBlocking: false, projectIds: ['abc'] })).toEqual([]);
  });

  it.each([
    ['undefined', undefined],
    ['a string', 'abc'],
    ['an object missing its ids', { isBlocking: true }],
    ['an object missing its flag', { projectIds: ['abc'] }],
    ['ids that are not an array', { isBlocking: true, projectIds: 'abc' }],
  ])('reads none from %s', (_case, snapshot) => {
    expect(readSyncLockedProjects(snapshot)).toEqual([]);
  });

  it('skips ids that are not strings', () => {
    expect(readSyncLockedProjects({ isBlocking: true, projectIds: ['abc', 7] })).toEqual(['ABC']);
  });
});

describe('isSyncLocked', () => {
  it('matches a project ignoring case', () => {
    expect(isSyncLocked(['ABC'], 'abc')).toBe(true);
  });

  it('does not match a project left out', () => {
    expect(isSyncLocked(['ABC'], 'def')).toBe(false);
  });
});

describe('moveRefusedWhileSyncLocked', () => {
  it('refuses as read-only analysis, naming the project', () => {
    const refusal = moveRefusedWhileSyncLocked('proj-1');

    expect(refusal).toBeInstanceOf(ReadOnlyAnalysisError);
    expect(refusal.message).toBe(
      'Interlinearizer: proj-1 cannot move to the C# store while Send/Receive runs',
    );
  });
});

describe('isMoveRefusedWhileSyncLocked', () => {
  it.each([
    ['as thrown', moveRefusedWhileSyncLocked('proj-1')],
    [
      'once it has crossed PAPI as a plain object',
      { message: moveRefusedWhileSyncLocked('proj-1').message },
    ],
  ])('knows the refusal %s', (_case, failure) => {
    expect(isMoveRefusedWhileSyncLocked(failure)).toBe(true);
  });

  it('knows the refusal from its message alone', () => {
    expect(isMoveRefusedWhileSyncLocked(moveRefusedWhileSyncLocked('proj-1').message)).toBe(true);
  });

  it.each([
    ['another error', new Error('storage is down')],
    ['undefined', undefined],
    ['an object whose message is not a string', { message: 1 }],
  ])('does not know %s', (_case, failure) => {
    expect(isMoveRefusedWhileSyncLocked(failure)).toBe(false);
  });
});

describe('followSyncWriteLock', () => {
  /**
   * Follows a gate whose starting snapshot waits until the test reports or fails it. Returns
   * controls to do so and to send the gate's event.
   */
  function follow() {
    let handler: (snapshot: unknown) => void = () => {};
    let report: (snapshot: unknown) => void = () => {};
    let fail: (error: Error) => void = () => {};
    const unsubscribe = jest.fn(() => true);
    const onChange = jest.fn<void, [string[]]>();
    const warn = jest.fn<void, [string, unknown]>();
    const stop = followSyncWriteLock(
      (listener) => {
        handler = listener;
        return unsubscribe;
      },
      () =>
        new Promise((resolve, reject) => {
          report = resolve;
          fail = reject;
        }),
      onChange,
      warn,
    );
    const settle = () => new Promise(process.nextTick);
    return {
      send: (snapshot: unknown) => handler(snapshot),
      report: async (snapshot: unknown) => {
        report(snapshot);
        await settle();
      },
      fail: async (error: Error) => {
        fail(error);
        await settle();
      },
      stop,
      unsubscribe,
      onChange,
      warn,
    };
  }

  it('reports the blocked ids of the starting snapshot', async () => {
    const { report, onChange } = follow();

    await report({ isBlocking: true, projectIds: ['p1'] });

    expect(onChange.mock.calls).toEqual([[['P1']]]);
  });

  it("reports the blocked ids of each event's snapshot", () => {
    const { send, onChange } = follow();

    send({ isBlocking: true, projectIds: ['p1'] });
    send({ isBlocking: false, projectIds: [] });

    expect(onChange.mock.calls).toEqual([[['P1']], [[]]]);
  });

  it.each([
    [
      'a lock',
      { isBlocking: true, projectIds: ['p1'] },
      { isBlocking: false, projectIds: [] },
      ['P1'],
    ],
    [
      'an unlock',
      { isBlocking: false, projectIds: [] },
      { isBlocking: true, projectIds: ['p1'] },
      [],
    ],
  ])(
    'keeps %s that an event brought over a starting snapshot reported after it',
    async (_case, event, starting, expected) => {
      const { send, report, onChange } = follow();
      send(event);

      await report(starting);

      expect(onChange.mock.calls).toEqual([[expected]]);
    },
  );

  it('warns of a starting snapshot that cannot be read', async () => {
    const { fail, onChange, warn } = follow();
    const error = new Error('not registered');

    await fail(error);

    expect(warn).toHaveBeenCalledWith(
      'Interlinearizer: could not read whether Send/Receive blocks edits',
      error,
    );
    expect(onChange).not.toHaveBeenCalled();
  });

  it('stops listening for the event once stopped', () => {
    const { stop, unsubscribe } = follow();

    stop();

    expect(unsubscribe).toHaveBeenCalled();
  });

  it('drops a starting snapshot reported once stopped', async () => {
    const { stop, report, onChange } = follow();
    stop();

    await report({ isBlocking: true, projectIds: ['p1'] });

    expect(onChange).not.toHaveBeenCalled();
  });
});
