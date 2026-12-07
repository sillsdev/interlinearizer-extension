/// <reference types="jest" />

import papi, { logger } from '@papi/frontend';
import { useEvent } from 'platform-bible-react';
import { act, renderHook, waitFor } from '@testing-library/react';
import useSessionPages from '../../hooks/useSessionPages';
import { resegmentBook } from '../../parsers/papi/resegmentBook';
import type { PageFailure } from '../../types/segment-pages';
import { BOOK, glossing, ref, sessionOver } from '../cache/session-source';
import { rankedPool } from '../test-helpers';
import { encodeBookOutline } from '../../utils/outline-wire';
import { encodeSegmentPage } from '../../utils/page-wire';

/** Stands in for the network event that the session reports changes on. */
const ANALYSIS_CHANGED_EVENT = () => () => true;

const SCR_REF = { book: 'GEN', chapterNum: 29, verseNum: 1 };

/** Props of a hook whose book can change. */
type BookProps = { bookId: string | undefined };
const GEN_PROPS: BookProps = { bookId: 'GEN' };

/**
 * Routes the session forms of the page and pool queries to `made`'s session, segmenting the book by
 * the draft's boundaries as the host does, and fails any other command.
 */
function serve(made: Awaited<ReturnType<typeof sessionOver>>) {
  const segmented = async () => {
    const { segmentation } = await made.sessions.run(made.sessionId, (session) =>
      session.repository.getScope(),
    );
    return segmentation ? resegmentBook(BOOK, segmentation) : BOOK;
  };
  jest.mocked(papi.commands.sendCommand).mockImplementation(async (...call: unknown[]) => {
    const [command, address, bookId, start, end] = call;
    const [, , forms] = call;
    if (command === 'interlinearizer.getPoolAnalyses' && Array.isArray(forms))
      return JSON.stringify(await made.fetchPool(forms.map(String)));
    if (typeof address !== 'object' || bookId !== BOOK.bookRef) throw new Error('bad address');
    if (command === 'interlinearizer.getBookOutline')
      return encodeBookOutline(await made.fetchOutline(await segmented()));
    if (command === 'interlinearizer.getSegments' && typeof start === 'number')
      return encodeSegmentPage(await made.fetchPage(start, Number(end), await segmented()));
    throw new Error(`unexpected ${String(command)}`);
  });
}

/** Merges the book's second verse into its first, through `made`'s session. */
function mergeSecondVerse(made: Awaited<ReturnType<typeof sessionOver>>, changeId: string) {
  return made.edit(
    'mergeSegments',
    async (buffer) => {
      buffer.putScope({
        ...(await buffer.getScope()),
        segmentation: { removedVerseStarts: [ref('And')], addedStarts: [] },
      });
    },
    changeId,
  );
}

/** Relays `change` to the hook, as the platform does. */
function relay(change: unknown): void {
  const handler = [...jest.mocked(useEvent).mock.calls]
    .reverse()
    .find(([event]) => event === ANALYSIS_CHANGED_EVENT)?.[1];
  if (typeof handler !== 'function') throw new Error('nothing listens for the change event');
  act(() => handler(change));
}

beforeEach(() => {
  jest.mocked(papi.network.getNetworkEvent).mockReturnValue(ANALYSIS_CHANGED_EVENT);
});

describe('useSessionPages', () => {
  it("publishes the session's outline of the book with the pages around the verse loaded", async () => {
    const made = await sessionOver();
    serve(made);

    const { result } = renderHook(() =>
      useSessionPages({ sessionId: made.sessionId, bookId: 'GEN', scrRef: SCR_REF }),
    );

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.pages?.outline).toStrictEqual(made.outline?.segments);
    expect(result.current.pages?.segmentAt(0)?.id).toBe(BOOK.segments[0].id);
    expect(result.current.pages?.heldRuns()[0]?.segments[0]?.id).toBe(BOOK.segments[0].id);
    expect(papi.commands.sendCommand).toHaveBeenCalledWith(
      'interlinearizer.getBookOutline',
      { sessionId: made.sessionId },
      'GEN',
    );
  });

  it('loads no pages without a session', () => {
    const { result } = renderHook(() =>
      useSessionPages({ sessionId: undefined, bookId: 'GEN', scrRef: SCR_REF }),
    );

    expect(result.current).toMatchObject({ pages: undefined, isLoading: true, error: undefined });
    expect(papi.commands.sendCommand).not.toHaveBeenCalled();
  });

  it('takes in a change the session reports, fetching again what it leaves out of date', async () => {
    const made = await sessionOver();
    serve(made);
    const { result } = renderHook(() =>
      useSessionPages({ sessionId: made.sessionId, bookId: 'GEN', scrRef: SCR_REF }),
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    made.onChange(relay);

    await act(async () => {
      await made.edit('writeGloss', glossing('well', 'spring'));
      await result.current.client?.settled();
    });

    expect(result.current.client?.heldAnalysis().tokenAnalyses.map(({ id }) => id)).toContain(
      'ta-spring',
    );
  });

  it('takes in a change the session reports before the outline is first published', async () => {
    const made = await sessionOver();
    serve(made);
    const serving = jest.mocked(papi.commands.sendCommand).getMockImplementation();
    let releasePages = () => {};
    const pagesHeld = new Promise<void>((resolve) => {
      releasePages = resolve;
    });
    let pageAsked = false;
    jest.mocked(papi.commands.sendCommand).mockImplementation(async (...call) => {
      const reply = await serving?.(...call);
      if (call[0] !== 'interlinearizer.getSegments') return reply;
      pageAsked = true;
      await pagesHeld;
      return reply;
    });
    const { result } = renderHook(() =>
      useSessionPages({ sessionId: made.sessionId, bookId: 'GEN', scrRef: SCR_REF }),
    );
    await waitFor(() => expect(pageAsked).toBe(true));
    made.onChange(relay);

    await act(async () => {
      await made.edit('writeGloss', glossing('well', 'spring'));
      releasePages();
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await act(async () => {
      await result.current.client?.settled();
    });

    expect(result.current.client?.heldAnalysis().tokenAnalyses.map(({ id }) => id)).toContain(
      'ta-spring',
    );
  });

  it("ignores a change another session reports, and the source project's form", async () => {
    const made = await sessionOver();
    serve(made);
    const { result } = renderHook(() =>
      useSessionPages({ sessionId: made.sessionId, bookId: 'GEN', scrRef: SCR_REF }),
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    const { client } = result.current;
    if (!client) throw new Error('no client');
    const hear = jest.spyOn(client, 'hear');

    relay({
      sessionId: 'other',
      changeId: 'c',
      books: [],
      analysisIds: [],
      forms: [],
      queries: [],
    });
    relay({ sourceProjectId: 'src', changeId: 'c', scriptureEdit: { bookId: 'GEN' } });

    expect(hear).not.toHaveBeenCalled();
  });

  it('publishes a new segment list once a boundary edit moves the outline', async () => {
    const made = await sessionOver();
    serve(made);
    const { result } = renderHook(() =>
      useSessionPages({ sessionId: made.sessionId, bookId: 'GEN', scrRef: SCR_REF }),
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    const before = result.current.pages;

    await act(async () => {
      await result.current.client?.send((changeId) => mergeSecondVerse(made, changeId));
      await result.current.client?.settled();
    });

    await waitFor(() => expect(result.current.pages).not.toBe(before));
    expect(result.current.pages?.outline).toHaveLength(2);
    expect(result.current.pages?.segmentationVersion).toBeGreaterThan(
      before?.segmentationVersion ?? Infinity,
    );
  });

  it("keeps serving the published segments while a boundary edit's pages load, then publishes the new list", async () => {
    const made = await sessionOver();
    serve(made);
    const { result } = renderHook(() =>
      useSessionPages({ sessionId: made.sessionId, bookId: 'GEN', scrRef: SCR_REF }),
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    const before = result.current.pages;
    const served = jest.mocked(papi.commands.sendCommand).getMockImplementation();
    let releasePages: () => void = () => {};
    const pagesHeld = new Promise<void>((resolve) => {
      releasePages = resolve;
    });
    jest.mocked(papi.commands.sendCommand).mockImplementation(async (...call) => {
      if (call[0] === 'interlinearizer.getSegments') await pagesHeld;
      return served?.(...call);
    });

    await act(async () => {
      await result.current.client?.send((changeId) => mergeSecondVerse(made, changeId));
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });

    expect(
      jest
        .mocked(papi.commands.sendCommand)
        .mock.calls.filter(([command]) => command === 'interlinearizer.getBookOutline'),
    ).toHaveLength(2);
    expect(result.current.pages).toBe(before);
    expect(before?.segmentAt(0)?.id).toBe(BOOK.segments[0].id);
    await act(async () => {
      releasePages();
      await result.current.client?.settled();
    });

    expect(result.current.pages).not.toBe(before);
    expect(result.current.pages?.outline).toHaveLength(2);
    expect(result.current.pages?.segmentAt(0)?.id).toBe(BOOK.segments[0].id);
  });

  it('serves the segments of a range a view asks for', async () => {
    const made = await sessionOver();
    serve(made);
    const { result } = renderHook(() =>
      useSessionPages({ sessionId: made.sessionId, bookId: 'GEN', scrRef: SCR_REF }),
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    const { pages } = result.current;
    pages?.subscribe(() => {})();
    pages?.release('list');

    await act(async () => {
      pages?.load(0, 3, 'strip');
      await result.current.client?.settled();
    });

    expect(pages?.segmentAt(2)?.id).toBe(BOOK.segments[2].id);
    expect(pages?.loadedVersion()).toBe(result.current.client?.loadedVersion());
  });

  it("reports segment failures, and retries them, through the book's client", async () => {
    const made = await sessionOver();
    serve(made);
    const { result } = renderHook(() =>
      useSessionPages({ sessionId: made.sessionId, bookId: 'GEN', scrRef: SCR_REF }),
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    const { client, pages } = result.current;
    if (!client) throw new Error('no client');
    const failure: PageFailure = { isRetrying: false };
    const failureAt = jest.spyOn(client, 'failureAt').mockReturnValue(failure);
    const retryFailed = jest.spyOn(client, 'retryFailed').mockImplementation(() => {});

    const reported = pages?.failureAt(2);
    pages?.retryFailed();

    expect(reported).toBe(failure);
    expect(failureAt).toHaveBeenCalledWith(2);
    expect(retryFailed).toHaveBeenCalledTimes(1);
  });

  it('reports an outline that fails with something other than an error', async () => {
    jest.mocked(papi.commands.sendCommand).mockRejectedValue('offline');

    const { result } = renderHook(() =>
      useSessionPages({ sessionId: 's-1', bookId: 'GEN', scrRef: SCR_REF }),
    );

    await waitFor(() => expect(result.current.error).toBe('offline'));
  });

  it('reports the pages around the verse when they fail every retry', async () => {
    jest.useFakeTimers();
    try {
      const made = await sessionOver();
      jest.mocked(papi.commands.sendCommand).mockImplementation(async (...call: unknown[]) => {
        if (call[0] === 'interlinearizer.getBookOutline')
          return encodeBookOutline(await made.fetchOutline(BOOK));
        throw new Error('offline');
      });

      const { result } = renderHook(() =>
        useSessionPages({ sessionId: made.sessionId, bookId: 'GEN', scrRef: SCR_REF }),
      );
      await act(() => jest.advanceTimersByTimeAsync(60_000));

      expect(result.current).toMatchObject({
        pages: undefined,
        isLoading: false,
        error: 'Interlinearizer: could not load the segments of GEN',
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('drops the failure of a book once the view returns to it and its pages load', async () => {
    jest.useFakeTimers();
    try {
      const made = await sessionOver();
      jest.mocked(papi.commands.sendCommand).mockImplementation(async (...call: unknown[]) => {
        if (call[0] === 'interlinearizer.getBookOutline')
          return encodeBookOutline(await made.fetchOutline(BOOK));
        throw new Error('offline');
      });
      const { result, rerender } = renderHook(
        ({ bookId }: BookProps) =>
          useSessionPages({ sessionId: made.sessionId, bookId, scrRef: SCR_REF }),
        { initialProps: GEN_PROPS },
      );
      await act(() => jest.advanceTimersByTimeAsync(60_000));
      expect(result.current.error).toBeDefined();

      rerender({ bookId: undefined });
      serve(made);
      rerender({ bookId: 'GEN' });
      await act(() => jest.advanceTimersByTimeAsync(1_000));

      expect(result.current).toMatchObject({ isLoading: false, error: undefined });
      expect(result.current.pages?.outline).toStrictEqual(made.outline?.segments);
    } finally {
      jest.useRealTimers();
    }
  });

  it("holds the previous book's client while the next book's pages load", async () => {
    const made = await sessionOver();
    serve(made);
    const { result, rerender } = renderHook(
      ({ bookId }: BookProps) =>
        useSessionPages({ sessionId: made.sessionId, bookId, scrRef: SCR_REF }),
      { initialProps: GEN_PROPS },
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    const { client } = result.current;

    rerender({ bookId: undefined });

    expect(result.current.client).toBeUndefined();
    expect(result.current.heldClient).toBe(client);
  });

  it("reads a form's whole pool bucket from the session", async () => {
    const made = await sessionOver(rankedPool('looked', { a: 'en', b: 'en', c: 'en' }));
    serve(made);
    const { result } = renderHook(() =>
      useSessionPages({ sessionId: made.sessionId, bookId: 'GEN', scrRef: SCR_REF }),
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(() => result.current.client?.loadPool('looked'));

    expect(papi.commands.sendCommand).toHaveBeenCalledWith(
      'interlinearizer.getPoolAnalyses',
      { sessionId: made.sessionId },
      ['looked'],
    );
    expect(
      result.current.client
        ?.poolIndex()
        .get('looked')
        ?.map(({ analysis }) => analysis.id),
    ).toStrictEqual(['a', 'b', 'c']);
  });

  it('holds no client of another session', async () => {
    const made = await sessionOver();
    serve(made);
    const { result, rerender } = renderHook(
      ({ sessionId }: { sessionId: string }) =>
        useSessionPages({ sessionId, bookId: 'GEN', scrRef: SCR_REF }),
      { initialProps: { sessionId: made.sessionId } },
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    rerender({ sessionId: 'another-session' });

    expect(result.current.heldClient).toBeUndefined();
  });

  it('reports no failure of the pages of a book the view has moved off', async () => {
    jest.useFakeTimers();
    try {
      const made = await sessionOver();
      jest.mocked(papi.commands.sendCommand).mockImplementation(async (...call: unknown[]) => {
        if (call[0] === 'interlinearizer.getBookOutline')
          return encodeBookOutline(await made.fetchOutline(BOOK));
        throw new Error('offline');
      });
      const { result, rerender } = renderHook(
        ({ bookId }: BookProps) =>
          useSessionPages({ sessionId: made.sessionId, bookId, scrRef: SCR_REF }),
        { initialProps: GEN_PROPS },
      );
      await act(() => jest.advanceTimersByTimeAsync(0));

      rerender({ bookId: undefined });
      await act(() => jest.advanceTimersByTimeAsync(60_000));

      expect(logger.warn).not.toHaveBeenCalled();
      expect(result.current.error).toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it('reports a book the source has no text for', async () => {
    jest.mocked(papi.commands.sendCommand).mockResolvedValue(undefined);

    const { result } = renderHook(() =>
      useSessionPages({ sessionId: 's-1', bookId: 'GEN', scrRef: SCR_REF }),
    );

    await waitFor(() => expect(result.current.error).toBeDefined());
  });

  it('reports an outline it cannot read', async () => {
    jest.mocked(papi.commands.sendCommand).mockRejectedValue(new Error('no book'));

    const { result } = renderHook(() =>
      useSessionPages({ sessionId: 's-1', bookId: 'GEN', scrRef: SCR_REF }),
    );

    await waitFor(() => expect(result.current.error).toBe('no book'));
    expect(result.current.isLoading).toBe(false);
  });
});
