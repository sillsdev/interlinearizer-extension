import papi, { logger } from '@papi/frontend';
import type { SerializedVerseRef } from '@sillsdev/scripture';
import { useEffect, useRef, useState } from 'react';
import { PageClient } from '../cache/pageClient';
import type {
  BookOutline,
  OutlineBoundaries,
  SegmentPages,
  SegmentPagesLoad,
} from '../types/segment-pages';
import useLatestRef from './useLatestRef';
import useSessionChange from './useSessionChange';
import { EXTEND_CHUNK, INITIAL_WINDOW_HALF, findAnchorIndex } from './useSegmentWindow';
import { decodeBookOutline } from '../utils/outline-wire';
import { decodeSegmentPage } from '../utils/page-wire';
import { perfTimeAsync } from '../utils/perf-marks';

/** Arguments for {@link useSessionPages}. */
export interface UseSessionPagesArgs {
  /** The session whose draft sets the book's segment boundaries; nothing is fetched without one. */
  sessionId: string | undefined;
  /** The book to serve; nothing is fetched without one. */
  bookId: string | undefined;
  /**
   * The verse that the view opens on; the pages around it load before the outline is first
   * published.
   */
  scrRef: SerializedVerseRef;
}

/** Return value of {@link useSessionPages}. */
export type UseSessionPagesResult = SegmentPagesLoad & {
  /**
   * Holds the book's pages and their analysis, and sends the session's edits; `undefined` until the
   * book's first pages load.
   */
  client: PageClient | undefined;
  /**
   * The session's latest published client: `client` once the book's pages load, and the previous
   * book's client until then. `undefined` until the session's first pages load.
   */
  heldClient: PageClient | undefined;
};

/** The boundaries of an outline that a session did not ask for, which no view reads. */
const NO_BOUNDARIES: OutlineBoundaries = {
  formerBoundaries: {},
  unmergeableStarts: [],
  lostBoundaries: [],
};

/** The segment list that `client` serves for `outline`, the `version`th outline published from it. */
function segmentPagesOf(client: PageClient, outline: BookOutline, version: number): SegmentPages {
  return {
    bookRef: outline.bookRef,
    outline: outline.segments,
    segmentationVersion: version,
    /* v8 ignore next -- a session's outline always names its boundaries */
    boundaries: outline.boundaries ?? NO_BOUNDARIES,
    duplicateVerseIds: outline.duplicateVerseIds,
    invalidVerseIds: outline.invalidVerseIds,
    segmentAt: (index) => client.segmentAt(index),
    heldRuns: () => client.heldRuns(),
    load: (start, end, caller) => client.load(start, end, caller),
    release: (caller) => client.release(caller),
    failureAt: (index) => client.failureAt(index),
    retryFailed: () => client.retryFailed(),
    subscribe: (onChange) => client.subscribe(onChange),
    loadedVersion: () => client.loadedVersion(),
  };
}

/** Decodes a page query's reply, `undefined` meaning the source has no text for the book. */
function decoded<T>(json: string | undefined, decode: (json: string) => T): T | undefined {
  return json === undefined ? undefined : decode(json);
}

/**
 * Serves the loaded book's segment list from a session: its outline, segmented by the session's
 * draft, and the pages asked for, with their analysis. A new outline is published once the pages
 * around the ranges asked for have loaded. The first outline fails, as a failed outline read does,
 * when any of those pages fails every retry. Takes in each change the session reports, including
 * those that arrive before the first outline is published.
 */
export default function useSessionPages({
  sessionId,
  bookId,
  scrRef,
}: Readonly<UseSessionPagesArgs>): UseSessionPagesResult {
  const [published, setPublished] = useState<{
    key: string;
    sessionId: string;
    client: PageClient;
    pages: SegmentPages;
  }>();
  const [failure, setFailure] = useState<{ key: string; message: string }>();
  const scrRefRef = useLatestRef(scrRef);
  /** The current book's client, published or not. */
  const activeClientRef = useRef<PageClient | undefined>(undefined);
  const key = sessionId && bookId ? `${sessionId}:${bookId}` : undefined;

  useEffect(() => {
    if (!sessionId || !bookId || !key) return undefined;
    setFailure((was) => (was?.key === key ? undefined : was));
    let isCurrent = true;
    const address = { sessionId };
    const client = new PageClient({
      getOutline: async () =>
        decoded(
          await papi.commands.sendCommand('interlinearizer.getBookOutline', address, bookId),
          decodeBookOutline,
        ),
      getSegments: (start, end) =>
        perfTimeAsync('page-fetch', async () =>
          decoded(
            await papi.commands.sendCommand(
              'interlinearizer.getSegments',
              address,
              bookId,
              start,
              end,
            ),
            decodeSegmentPage,
          ),
        ),
      getPool: async (forms) =>
        JSON.parse(
          await papi.commands.sendCommand('interlinearizer.getPoolAnalyses', address, [...forms]),
        ),
    });
    activeClientRef.current = client;
    let shown: BookOutline | undefined;
    let version = 0;
    let ready = false;
    const publish = () => {
      const { outline } = client;
      if (!isCurrent || !outline || outline === shown) return;
      shown = outline;
      version += 1;
      setPublished({ key, sessionId, client, pages: segmentPagesOf(client, outline, version) });
    };
    // The published segment list reads the client's segments live. Publishing in the same tick
    // that the client shows a new outline keeps the list from reading new segments by old indexes.
    const unsubscribe = client.subscribe(() => {
      if (ready) publish();
    });
    (async () => {
      try {
        await client.open();
        const { outline } = client;
        /* v8 ignore next -- open resolves only once an outline has loaded */
        if (!outline) return;
        const anchor = findAnchorIndex(outline.segments, scrRefRef.current);
        const reach = INITIAL_WINDOW_HALF + EXTEND_CHUNK;
        client.load(anchor - reach, anchor + reach + 1, 'list');
        await client.settled();
        if (!isCurrent) return;
        if (client.failedPages.size > 0) {
          const message = `Interlinearizer: could not load the segments of ${bookId}`;
          logger.warn(message);
          setFailure({ key, message });
          return;
        }
        ready = true;
        publish();
      } catch (e) {
        /* v8 ignore next -- a view that closed before its outline read failed has nowhere to show the failure */
        if (!isCurrent) return;
        logger.warn(`Interlinearizer: could not load the outline of ${bookId}: ${e}`);
        setFailure({ key, message: e instanceof Error ? e.message : String(e) });
      }
    })();
    return () => {
      isCurrent = false;
      activeClientRef.current = undefined;
      unsubscribe();
    };
  }, [sessionId, bookId, key, scrRefRef]);

  const client = published?.key === key ? published?.client : undefined;
  useSessionChange(sessionId, (change) => activeClientRef.current?.hear(change));

  const isFailed = !!key && failure?.key === key;
  return {
    pages: client && published?.pages,
    isLoading: !client && !isFailed,
    error: isFailed ? failure.message : undefined,
    client,
    heldClient: published?.sessionId === sessionId ? published?.client : undefined,
  };
}
