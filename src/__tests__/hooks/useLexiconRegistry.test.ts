/// <reference types="jest" />

import papi, { logger } from '@papi/frontend';
import { act, renderHook, waitFor } from '@testing-library/react';
import useLexiconRegistry from '../../hooks/useLexiconRegistry';
import { createFwLiteLexiconProvider } from '../../utils/fw-lite-lexicon';
import { FW_LITE_AUTHORITY } from '../../utils/lexicon-authorities';

jest.mock('../../utils/fw-lite-lexicon', () => {
  const provider = {
    authority: 'fw-lite',
    subscribeToAvailability: jest.fn(),
    subscribeToLink: jest.fn(),
    connect: jest.fn(),
    openChooser: jest.fn(),
  };
  return { createFwLiteLexiconProvider: () => provider };
});

const provider = jest.mocked(createFwLiteLexiconProvider(papi, logger));

/** The watches the hook has opened, so a test can report a link the way the provider would. */
let watchers: ((lexiconId: string | undefined) => void)[] = [];
const unsubscribe = jest.fn(async () => true);

/** The availability watches the hook has opened, so a test can report software arriving or leaving. */
let availabilityWatchers: ((available: boolean) => void)[] = [];
const stopWatchingAvailability = jest.fn(async () => true);

/**
 * Serves an availability watch that reports `available` once subscribed and stays open. The report
 * waits a turn, as reaching real software does.
 */
function availabilityReporting(available: boolean) {
  provider.subscribeToAvailability.mockImplementation(async (callback) => {
    availabilityWatchers.push(callback);
    await Promise.resolve();
    callback(available);
    return stopWatchingAvailability;
  });
}

/** Reports through every open availability watch, the way software starting or stopping would. */
async function reportAvailable(available: boolean) {
  await act(async () => {
    availabilityWatchers.forEach((callback) => callback(available));
  });
}

/**
 * Serves a watch that reports `lexiconId` on subscribing, as `subscribeSetting` does, and stays
 * open so a test can report a relink through it.
 */
function watchReporting(lexiconId: string | undefined) {
  provider.subscribeToLink.mockImplementation(async (_projectId, callback) => {
    watchers.push(callback);
    callback(lexiconId);
    return unsubscribe;
  });
}

/** Reports a link through every open watch, the way a changed project setting would. */
async function relinkTo(lexiconId: string | undefined) {
  await act(async () => {
    watchers.forEach((callback) => callback(lexiconId));
  });
}

/** A resolver that answers for FieldWorks Lite and can be searched only when given a lexicon. */
function stubResolver(lexiconId?: string) {
  return {
    authorities: [FW_LITE_AUTHORITY],
    capabilities: {
      search: !!lexiconId,
      create: !!lexiconId,
      allomorphs: false,
      msas: false,
    },
    resolveSense: jest.fn(async () => undefined),
    listEntrySenses: jest.fn(async () => undefined),
    listAnalysisLanguages: jest.fn(async () => undefined),
    searchSenses: jest.fn(async () => []),
    createEntry: jest.fn(async () => {
      throw new Error('unused');
    }),
  };
}

beforeEach(() => {
  watchers = [];
  availabilityWatchers = [];
  stopWatchingAvailability.mockResolvedValue(true);
  jest.mocked(logger).debug.mockClear();
  unsubscribe.mockReset();
  unsubscribe.mockResolvedValue(true);
  provider.connect.mockImplementation(stubResolver);
  availabilityReporting(true);
  mockedOpenChooser().mockResolvedValue(true);
  watchReporting('lex-1');
});

/**
 * Lets the watches' reports land inside `act`, so a test that asserts on the registry after they
 * settle does not race the state updates they make.
 */
async function settleReports() {
  await act(async () => {});
}

/** The provider's chooser, which the mock always has. */
function mockedOpenChooser() {
  const { openChooser } = provider;
  if (!openChooser) throw new Error('Expected the mocked provider to offer a chooser');
  return jest.mocked(openChooser);
}

describe('useLexiconRegistry', () => {
  it('holds no lexicon on the first render, so a consumer never waits on one', () => {
    const { result, unmount } = renderHook(() => useLexiconRegistry('project-1'));

    expect(result.current.resolverWith('search')).toBeUndefined();
    expect(result.current.isForeign({ authority: FW_LITE_AUTHORITY })).toBe(true);
    // Closes the watch before the software answers, so the answer cannot land after the test.
    unmount();
  });

  it('connects the linked lexicon once the software has answered', async () => {
    const { result } = renderHook(() => useLexiconRegistry('project-1'));

    await waitFor(() => expect(result.current.resolverWith('search')).toBeDefined());
    expect(provider.connect).toHaveBeenCalledWith('lex-1');
    expect(provider.subscribeToLink).toHaveBeenCalledWith('project-1', expect.any(Function));
  });

  it('reads a ref of unreachable software as foreign', async () => {
    availabilityReporting(false);

    const { result } = renderHook(() => useLexiconRegistry('project-1'));

    await waitFor(() => expect(provider.subscribeToAvailability).toHaveBeenCalled());
    expect(result.current.isForeign({ authority: FW_LITE_AUTHORITY })).toBe(true);
    expect(provider.subscribeToLink).not.toHaveBeenCalled();
  });

  it('reads a ref of reachable but unlinked software as native, so it renders as a miss', async () => {
    watchReporting(undefined);

    const { result } = renderHook(() => useLexiconRegistry('project-1'));

    await waitFor(() =>
      expect(result.current.isForeign({ authority: FW_LITE_AUTHORITY })).toBe(false),
    );
    expect(result.current.resolverWith('search')).toBeUndefined();
    expect(provider.connect).toHaveBeenLastCalledWith(undefined);
  });

  it('reconnects when the project is relinked while it is open', async () => {
    const { result } = renderHook(() => useLexiconRegistry('project-1'));
    await waitFor(() => expect(result.current.resolverWith('search')).toBeDefined());

    await relinkTo('lex-2');

    expect(provider.connect).toHaveBeenLastCalledWith('lex-2');
  });

  it('drops the lexicon when the link is cleared while the project is open', async () => {
    const { result } = renderHook(() => useLexiconRegistry('project-1'));
    await waitFor(() => expect(result.current.resolverWith('search')).toBeDefined());

    await relinkTo(undefined);

    expect(result.current.resolverWith('search')).toBeUndefined();
    expect(result.current.isForeign({ authority: FW_LITE_AUTHORITY })).toBe(false);
  });

  it('reports no link for a provider whose watch cannot be opened', async () => {
    provider.subscribeToLink.mockRejectedValue(new Error('no such project'));

    const { result } = renderHook(() => useLexiconRegistry('project-1'));

    await waitFor(() => expect(provider.connect).toHaveBeenCalled());
    expect(provider.connect).toHaveBeenLastCalledWith(undefined);
    expect(result.current.isForeign({ authority: FW_LITE_AUTHORITY })).toBe(false);
  });

  it('ignores a link reported after the watch was torn down', async () => {
    const { result, unmount } = renderHook(() => useLexiconRegistry('project-1'));
    await waitFor(() => expect(result.current.resolverWith('search')).toBeDefined());
    const settled = result.current;

    unmount();
    watchers.forEach((callback) => callback('lex-late'));

    expect(result.current).toBe(settled);
    expect(unsubscribe).toHaveBeenCalled();
  });

  it('closes a watch that finishes subscribing after teardown', async () => {
    let finishSubscribing = (): void => {};
    provider.subscribeToLink.mockImplementation(
      async () =>
        new Promise((resolve) => {
          finishSubscribing = () => resolve(unsubscribe);
        }),
    );
    const { unmount } = renderHook(() => useLexiconRegistry('project-1'));
    await waitFor(() => expect(provider.subscribeToLink).toHaveBeenCalled());

    unmount();
    await act(async () => {
      finishSubscribing();
    });

    expect(unsubscribe).toHaveBeenCalled();
  });

  it('hands back one registry across renders, so a consumer can hold on to it', async () => {
    const { result, rerender } = renderHook(() => useLexiconRegistry('project-1'));
    await waitFor(() => expect(result.current.resolverWith('search')).toBeDefined());
    const settled = result.current;

    rerender();

    expect(result.current).toBe(settled);
  });

  it('leaves the registry alone when a watch re-reports the link it already had', async () => {
    const { result } = renderHook(() => useLexiconRegistry('project-1'));
    await waitFor(() => expect(result.current.resolverWith('search')).toBeDefined());
    const settled = result.current;

    await relinkTo('lex-1');

    expect(result.current).toBe(settled);
  });

  it('exposes no lexicon on any render after a project switch until its own link answers', async () => {
    // The registry is read while rendering, so what a render exposes is what a consumer rendered
    // beneath it acts on - including in an effect, which flushes before this hook's own. Reading
    // `result.current` after the switch cannot see that, so every render is recorded as it happens.
    const exposed: (object | undefined)[] = [];
    watchReporting(undefined);
    provider.subscribeToLink.mockImplementation(async (watchedProject, callback) => {
      // Only the project first in view is linked. The project switched to never answers, so any
      // lexicon a render exposes after the switch came from the project before it.
      if (watchedProject === 'project-1') callback('lex-1');
      return unsubscribe;
    });

    const { rerender } = renderHook(
      ({ projectId }) => {
        const registry = useLexiconRegistry(projectId);
        exposed.push(registry.resolverWith('create'));
        return registry;
      },
      { initialProps: { projectId: 'project-1' } },
    );
    await waitFor(() => expect(exposed.at(-1)).toBeDefined());
    const beforeSwitch = exposed.length;

    rerender({ projectId: 'project-2' });

    expect(exposed.slice(beforeSwitch).filter(Boolean)).toEqual([]);
  });

  it('opens no watch when the view closes before the software has answered', async () => {
    let answerAvailable = (): void => {};
    provider.subscribeToAvailability.mockImplementation(
      (callback) =>
        new Promise((resolve) => {
          answerAvailable = () => {
            callback(true);
            resolve(stopWatchingAvailability);
          };
        }),
    );

    const { unmount } = renderHook(() => useLexiconRegistry('project-1'));
    unmount();
    await act(async () => {
      answerAvailable();
    });

    expect(provider.subscribeToLink).not.toHaveBeenCalled();
    expect(stopWatchingAvailability).toHaveBeenCalledTimes(1);
  });

  it('keeps every reachable provider when another rejects instead of answering', async () => {
    provider.subscribeToAvailability.mockRejectedValue(new Error('misbehaving provider'));

    const { result } = renderHook(() => useLexiconRegistry('project-1'));

    await waitFor(() => expect(provider.subscribeToAvailability).toHaveBeenCalled());
    expect(result.current.isForeign({ authority: FW_LITE_AUTHORITY })).toBe(true);
    expect(provider.subscribeToLink).not.toHaveBeenCalled();
  });

  it('reads a reopened project fresh, rather than reusing what its last visit saw', async () => {
    // Leaving a project closes its watch, so its link can be changed without this hook seeing it.
    // Only the first visit to project-1 answers here; the second is left pending, standing in for
    // a link that has since changed.
    const exposed: (object | undefined)[] = [];
    let visits = 0;
    provider.subscribeToLink.mockImplementation(async (watchedProject, callback) => {
      if (watchedProject === 'project-1') {
        visits += 1;
        if (visits === 1) callback('lex-1');
      }
      return unsubscribe;
    });

    const { rerender } = renderHook(
      ({ projectId }) => {
        const registry = useLexiconRegistry(projectId);
        exposed.push(registry.resolverWith('create'));
        return registry;
      },
      { initialProps: { projectId: 'project-1' } },
    );
    await waitFor(() => expect(exposed.at(-1)).toBeDefined());

    // project-2 never answers, so nothing overwrites what the first visit recorded.
    rerender({ projectId: 'project-2' });
    const beforeReturn = exposed.length;
    rerender({ projectId: 'project-1' });

    expect(exposed.slice(beforeReturn).filter(Boolean)).toEqual([]);
  });

  it('says so when a watch it has finished with will not close', async () => {
    unsubscribe.mockRejectedValue(new Error('already gone'));

    const { result, unmount } = renderHook(() => useLexiconRegistry('project-1'));
    await waitFor(() => expect(result.current.resolverWith('search')).toBeDefined());
    unmount();
    await act(async () => {});

    expect(jest.mocked(logger).debug).toHaveBeenCalledWith(
      expect.stringContaining('did not close'),
      expect.any(Error),
    );
  });

  it('answers for the project in view, so a second project gets its own link', async () => {
    const { result, rerender } = renderHook(({ projectId }) => useLexiconRegistry(projectId), {
      initialProps: { projectId: 'project-1' },
    });
    await waitFor(() => expect(result.current.resolverWith('search')).toBeDefined());

    watchers = [];
    watchReporting('lex-2');
    rerender({ projectId: 'project-2' });

    await waitFor(() => expect(provider.connect).toHaveBeenLastCalledWith('lex-2'));
    expect(provider.subscribeToLink).toHaveBeenLastCalledWith('project-2', expect.any(Function));
    expect(unsubscribe).toHaveBeenCalled();
  });

  it('drops a link the watch of a project no longer in view answers with', async () => {
    // A watch that has not been torn down yet answers for the project it subscribed to. Once
    // another project is in view that link names no lexicon this one uses.
    const stillOpen: ((lexiconId: string | undefined) => void)[] = [];
    provider.subscribeToLink.mockImplementation(async (projectId, callback) => {
      if (projectId === 'project-1') {
        stillOpen.push(callback);
        callback('lex-1');
      }
      return unsubscribe;
    });
    const { result, rerender } = renderHook(({ projectId }) => useLexiconRegistry(projectId), {
      initialProps: { projectId: 'project-1' },
    });
    await waitFor(() => expect(result.current.resolverWith('search')).toBeDefined());

    rerender({ projectId: 'project-2' });
    await act(async () => {
      stillOpen.forEach((callback) => callback('lex-1'));
    });

    expect(result.current.resolverWith('search')).toBeUndefined();
  });

  describe('the chooser', () => {
    it('offers one for the project in view while it has no lexicon', async () => {
      watchReporting(undefined);
      const { result } = renderHook(() => useLexiconRegistry('project-1'));
      await waitFor(() => expect(result.current.openChooser).toBeDefined());

      await act(async () => {
        await result.current.openChooser?.();
      });

      expect(mockedOpenChooser()).toHaveBeenCalledWith('project-1');
    });

    it('offers none once the project is linked', async () => {
      watchReporting(undefined);
      const { result } = renderHook(() => useLexiconRegistry('project-1'));
      await waitFor(() => expect(result.current.openChooser).toBeDefined());

      await relinkTo('lex-1');

      expect(result.current.openChooser).toBeUndefined();
    });

    it('offers one again when the project is unlinked while it is open', async () => {
      const { result } = renderHook(() => useLexiconRegistry('project-1'));
      await waitFor(() => expect(result.current.resolverWith('search')).toBeDefined());

      await relinkTo(undefined);

      expect(result.current.openChooser).toBeDefined();
    });

    it('offers none while the link has yet to be read, since the project may be linked', async () => {
      let reportLink: (lexiconId: string | undefined) => void = () => {};
      provider.subscribeToLink.mockImplementation(async (_projectId, callback) => {
        reportLink = callback;
        return unsubscribe;
      });
      const { result } = renderHook(() => useLexiconRegistry('project-1'));
      await waitFor(() => expect(provider.subscribeToLink).toHaveBeenCalled());
      await settleReports();

      expect(result.current.isForeign({ authority: FW_LITE_AUTHORITY })).toBe(false);
      expect(result.current.openChooser).toBeUndefined();

      await act(async () => {
        reportLink(undefined);
      });

      expect(result.current.openChooser).toBeDefined();
    });

    it('offers none when the link cannot be read, since a link may still be there', async () => {
      provider.subscribeToLink.mockRejectedValue(new Error('no such project'));
      const { result } = renderHook(() => useLexiconRegistry('project-1'));
      await waitFor(() => expect(provider.subscribeToLink).toHaveBeenCalled());
      await settleReports();

      expect(result.current.openChooser).toBeUndefined();
    });

    it('offers none for a newly viewed project until its own link has been read', async () => {
      watchReporting(undefined);
      const { result, rerender } = renderHook(({ id }) => useLexiconRegistry(id), {
        initialProps: { id: 'project-1' },
      });
      await waitFor(() => expect(result.current.openChooser).toBeDefined());
      provider.subscribeToLink.mockImplementation(async () => unsubscribe);

      rerender({ id: 'project-2' });
      await settleReports();

      expect(result.current.openChooser).toBeUndefined();
    });

    it('waits for a fresh report from software that is reached again', async () => {
      watchReporting(undefined);
      const { result } = renderHook(() => useLexiconRegistry('project-1'));
      await waitFor(() => expect(result.current.openChooser).toBeDefined());

      await reportAvailable(false);
      provider.subscribeToLink.mockImplementation(async () => unsubscribe);
      await reportAvailable(true);
      await settleReports();

      expect(provider.subscribeToLink).toHaveBeenCalledTimes(2);
      expect(result.current.openChooser).toBeUndefined();
    });

    it('offers none while no software can be reached', async () => {
      availabilityReporting(false);
      watchReporting(undefined);
      const { result } = renderHook(() => useLexiconRegistry('project-1'));
      await settleReports();

      expect(result.current.openChooser).toBeUndefined();
    });
  });

  describe('software that starts or stops after the view opened', () => {
    it('is noticed when it reports in', async () => {
      availabilityReporting(false);
      watchReporting(undefined);
      const { result } = renderHook(() => useLexiconRegistry('project-1'));
      await settleReports();
      expect(result.current.openChooser).toBeUndefined();

      await reportAvailable(true);

      await waitFor(() => expect(result.current.openChooser).toBeDefined());
    });

    it('reads refs as foreign again once it stops', async () => {
      const { result } = renderHook(() => useLexiconRegistry('project-1'));
      await waitFor(() => expect(result.current.resolverWith('search')).toBeDefined());

      await reportAvailable(false);

      expect(result.current.isForeign({ authority: FW_LITE_AUTHORITY })).toBe(true);
      expect(unsubscribe).toHaveBeenCalledTimes(1);
    });

    it('leaves the open link watches alone when the answer has not changed', async () => {
      const { result } = renderHook(() => useLexiconRegistry('project-1'));
      await waitFor(() => expect(result.current.resolverWith('search')).toBeDefined());
      const registry = result.current;
      expect(provider.subscribeToLink).toHaveBeenCalledTimes(1);

      await reportAvailable(true);

      expect(result.current).toBe(registry);
      expect(provider.subscribeToLink).toHaveBeenCalledTimes(1);
      expect(unsubscribe).not.toHaveBeenCalled();
    });

    it('stops watching once the view is gone', async () => {
      const { result, unmount } = renderHook(() => useLexiconRegistry('project-1'));
      await waitFor(() => expect(result.current.resolverWith('search')).toBeDefined());
      const registry = result.current;

      unmount();
      await reportAvailable(false);

      expect(stopWatchingAvailability).toHaveBeenCalledTimes(1);
      expect(result.current).toBe(registry);
    });
  });
});
