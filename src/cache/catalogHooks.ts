import papi from '@papi/frontend';
import { useMemo } from 'react';
import {
  restoreUntagged,
  type CatalogPageRow,
  type CatalogPlaces,
  type SelectionSummary,
} from '../services/catalogPages';
import type { CatalogRowsRequest } from '../services/sessionCatalogHandlers';
import type { CatalogFacets, CatalogRow } from '../utils/analysis-query';
import type { AnalysisDeletionOutcome } from '../utils/analysis-selectors';
import { perfTrack } from '../utils/perf-marks';
import { useNamedFetch } from './namedQueryHooks';
import { usePageSession } from './pageHooks';

/** A row as the host sends it, its books listed. */
type WireRow<T extends Pick<CatalogRow, 'books'>> = Omit<T, 'books'> & { books: string[] };

/** A row as the host sent it, its books gathered back into a set. */
function fromWire<T extends Pick<CatalogRow, 'books'>>(
  row: WireRow<T>,
): Omit<T, 'books'> & { books: ReadonlySet<string> } {
  return { ...row, books: new Set(row.books) };
}

/**
 * Fetches up to `count` rows of the session's catalog listing that `request` asks for, starting at
 * `offset`.
 */
async function fetchCatalogPage(
  sessionId: string,
  request: Omit<CatalogRowsRequest, 'offset' | 'count'>,
  offset: number,
  count: number,
): Promise<CatalogView> {
  const page = JSON.parse(
    await papi.commands.sendCommand('interlinearizer.getCatalogRows', {
      sessionId,
      request: { ...request, offset, count },
    }),
  );
  return { ...page, rows: page.rows.map(fromWire), facets: restoreUntagged(page.facets) };
}

/** A page of the session's catalog, as the panel reads it. */
export type CatalogView = Readonly<{
  rows: readonly CatalogPageRow[];
  /** How many rows the request keeps, on this page and off it. */
  keptCount: number;
  facets: CatalogFacets;
  rowCount: number;
}>;

/**
 * The first `count` rows of the session's catalog that `request` keeps, with how many it keeps. The
 * page is fetched again whenever `request` or `count` changes, or a change names the catalog.
 *
 * The last page stays while the next is fetched, so a changed query leaves the list on screen until
 * its rows arrive. A failed fetch leaves the last page too, or none if no page has arrived.
 *
 * @returns The page as `view`, and as `retry` a call that fetches it again. `retry` is `undefined`
 *   unless the latest fetch failed. While a retry is fetched, `retry` stays defined and the same
 *   call. `currentView` is `view` once that page answers this `request` and `count`. It is
 *   `undefined` while the page is kept from an earlier request or count, and after a failed fetch.
 */
export function useCatalogView(
  request: Omit<CatalogRowsRequest, 'offset' | 'count'>,
  count: number,
): Readonly<{
  view: CatalogView | undefined;
  currentView: CatalogView | undefined;
  retry: (() => void) | undefined;
}> {
  const { sessionId } = usePageSession();
  const key = JSON.stringify([request, count]);
  const fetched = useNamedFetch(
    'getCatalogRows',
    'the catalog',
    key,
    async () => perfTrack('catalog-fetch', fetchCatalogPage(sessionId, request, 0, count)),
    { keepPrevious: true },
  );
  const view = fetched?.value;
  const retry = fetched?.failed ? fetched.retry : undefined;
  const currentView = fetched?.previous || fetched?.failed ? undefined : view;
  return useMemo(() => ({ view, currentView, retry }), [view, currentView, retry]);
}

/**
 * Where in the listing of the session's catalog that `request` asks for each kept analysis sits, in
 * listing order: those of `analysisIds`, or every kept one when `analysisIds` is absent.
 */
export async function fetchCatalogPositions(
  sessionId: string,
  request: Omit<CatalogRowsRequest, 'offset' | 'count'>,
  analysisIds?: readonly string[],
): Promise<[analysisId: string, index: number][]> {
  return JSON.parse(
    await papi.commands.sendCommand('interlinearizer.locateCatalogRows', {
      sessionId,
      request,
      analysisIds,
    }),
  );
}

/** What {@link useCatalogPositions} has found. */
export type CatalogPositions = Readonly<{
  /**
   * Each found analysis's index in the listing, by id; `undefined` until the positions arrive, and
   * after a fetch of them fails.
   */
  value: ReadonlyMap<string, number> | undefined;
  /** Fetches again after the latest fetch failed, or `undefined` while none has. */
  retry: (() => void) | undefined;
}>;

/**
 * Where in the listing of the session's catalog that `request` asks for each of `analysisIds` sits,
 * leaving out those the listing does not keep. Fetched again whenever a change names the catalog.
 * Nothing is fetched while `analysisIds` is `undefined`.
 */
export function useCatalogPositions(
  request: Omit<CatalogRowsRequest, 'offset' | 'count'>,
  analysisIds: readonly string[] | undefined,
): CatalogPositions {
  const { sessionId } = usePageSession();
  const key = analysisIds === undefined ? undefined : JSON.stringify([request, analysisIds]);
  const fetched = useNamedFetch(
    'getCatalogRows',
    'catalog positions',
    key,
    async () => new Map(await fetchCatalogPositions(sessionId, request, analysisIds)),
  );
  const value = fetched?.value;
  const retry = fetched?.failed ? fetched.retry : undefined;
  return useMemo(() => ({ value, retry }), [value, retry]);
}

/** What {@link useCatalogRowOf} has found of one analysis's row. */
export type CatalogRowLookup = Readonly<{
  /** The row, once it arrives. */
  row: CatalogPageRow | undefined;
  /** Whether the listing turned out not to hold the analysis. */
  isAbsent: boolean;
  /** Fetches again after the latest fetch failed, or `undefined` while none has. */
  retry: (() => void) | undefined;
}>;

/**
 * The row of `analysisId` in the listing of the session's catalog that `request` asks for, wherever
 * it ranks. Fetched again whenever a change names the catalog. Nothing is fetched while
 * `analysisId` is `undefined`.
 */
export function useCatalogRowOf(
  request: Omit<CatalogRowsRequest, 'offset' | 'count'>,
  analysisId: string | undefined,
): CatalogRowLookup {
  const { sessionId } = usePageSession();
  const positions = useCatalogPositions(
    request,
    useMemo(() => (analysisId === undefined ? undefined : [analysisId]), [analysisId]),
  );
  const index = analysisId === undefined ? undefined : positions.value?.get(analysisId);
  const fetched = useNamedFetch(
    'getCatalogRows',
    'a catalog row',
    index === undefined ? undefined : JSON.stringify([request, index]),
    async () =>
      // Wrapped, so that a listing that has shrunk past the index since its position was read can be
      // told from an answer yet to arrive.
      ({
        found: (
          await fetchCatalogPage(
            sessionId,
            request,
            /* v8 ignore next -- fetched only under a key, which an index gives */
            index ?? 0,
            1,
          )
        ).rows.at(0),
      }),
  );
  const isAbsent =
    (positions.value !== undefined && index === undefined) ||
    (fetched?.value !== undefined && fetched.value.found === undefined);
  const found = fetched?.value?.found;
  const row = found?.analysisId === analysisId ? found : undefined;
  const retry = positions.retry ?? (fetched?.failed ? fetched.retry : undefined);
  return useMemo(() => ({ row, isAbsent, retry }), [row, isAbsent, retry]);
}

/** The rows of the analyses `analysisIds` names, in that order, leaving out unstored ids. */
async function fetchRowsByIds(
  sessionId: string,
  currentBook: string,
  analysisIds: readonly string[],
): Promise<CatalogRow[]> {
  const rows: WireRow<CatalogRow>[] = JSON.parse(
    await papi.commands.sendCommand('interlinearizer.getCatalogRowsByIds', {
      sessionId,
      currentBook,
      analysisIds,
    }),
  );
  return rows.map(fromWire);
}

/**
 * The rows of the analyses `analysisIds` names, by id, leaving out analyses no longer stored;
 * `undefined` until the rows for these ids arrive, and after a fetch of them fails.
 */
export function useCatalogRowsByIds(
  analysisIds: readonly string[],
  currentBook: string,
): ReadonlyMap<string, CatalogRow> | undefined {
  const { sessionId } = usePageSession();
  const key = JSON.stringify([currentBook, analysisIds]);
  return useNamedFetch('getCatalogRows', 'catalog rows', key, async () => {
    const rows = await fetchRowsByIds(sessionId, currentBook, analysisIds);
    return new Map(rows.map((row) => [row.analysisId, row]));
  })?.value;
}

/**
 * The rows sharing the surface form of the analysis `analysisId` names, most used first;
 * `undefined` while `analysisId` is `undefined`, until the rows arrive, and after a fetch of them
 * fails.
 */
export function useHomographRows(
  analysisId: string | undefined,
  currentBook: string,
): readonly CatalogRow[] | undefined {
  const { sessionId } = usePageSession();
  const key = analysisId === undefined ? undefined : JSON.stringify([currentBook, analysisId]);
  return useNamedFetch('getCatalogRows', 'homographs', key, async () => {
    const json = await papi.commands.sendCommand('interlinearizer.getHomographRows', {
      sessionId,
      currentBook,
      /* v8 ignore next -- fetched only under a key, which an id gives */
      analysisId: analysisId ?? '',
    });
    const rows: WireRow<CatalogRow>[] = JSON.parse(json);
    return rows.map(fromWire);
  })?.value;
}

/** What the host has said so far about the places of one catalog row. */
export type CatalogPlacesState =
  | Readonly<{ status: 'loading' }>
  /**
   * The latest fetch failed; `retry` asks again. `places` holds what an earlier fetch sent, or
   * `undefined` when none sent any.
   */
  | Readonly<{ status: 'failed'; retry: () => void; places: CatalogPlaces | undefined }>
  /** No analysis carries the id. */
  | Readonly<{ status: 'missing' }>
  | Readonly<{ status: 'ready'; places: CatalogPlaces }>;

/**
 * The first `usageCount` usages of the analysis that `analysisId` names, and every place it went
 * stale at. Fetched again whenever a change to the session names the catalog. The last answer
 * stands while the next one is fetched, and after that fetch fails. Returns `undefined` while
 * `analysisId` is `undefined`.
 */
export function useCatalogPlaces(
  analysisId: string | undefined,
  currentBook: string,
  usageCount: number,
): CatalogPlacesState | undefined {
  const { sessionId } = usePageSession();
  const key =
    analysisId === undefined ? undefined : JSON.stringify([currentBook, analysisId, usageCount]);
  const fetched = useNamedFetch<CatalogPlaces | 'missing'>(
    'getCatalogRows',
    'catalog places',
    key,
    async () => {
      const places: CatalogPlaces | null = JSON.parse(
        await papi.commands.sendCommand('interlinearizer.getCatalogPlaces', {
          sessionId,
          currentBook,
          /* v8 ignore next -- fetched only under a key, which an id gives */
          analysisId: analysisId ?? '',
          usageCount,
        }),
      );
      return places ?? 'missing';
    },
    { keepPrevious: true },
  );
  if (!fetched) return undefined;
  const { value } = fetched;
  if (fetched.failed && !fetched.retrying)
    return {
      status: 'failed',
      retry: fetched.retry,
      places: value === 'missing' ? undefined : value,
    };
  if (value === 'missing') return { status: 'missing' };
  return value ? { status: 'ready', places: value } : { status: 'loading' };
}

/**
 * What a bulk action would reach over the selected analyses kept by the listing that `request` asks
 * for; `undefined` while none is selected, until it arrives, and after a fetch of it fails.
 */
export function useSelectionSummary(
  request: Omit<CatalogRowsRequest, 'offset' | 'count'>,
  analysisIds: readonly string[],
): SelectionSummary | undefined {
  const { sessionId } = usePageSession();
  const key = analysisIds.length === 0 ? undefined : JSON.stringify([request, analysisIds]);
  return useNamedFetch('getCatalogRows', 'the selection summary', key, async () =>
    JSON.parse(
      await papi.commands.sendCommand('interlinearizer.getSelectionSummary', {
        sessionId,
        request,
        analysisIds,
      }),
    ),
  )?.value;
}

/**
 * What deleting the analysis `analysisId` names would do; `undefined` when no analysis carries the
 * id.
 */
async function fetchDeletionPreview(
  sessionId: string,
  analysisId: string,
): Promise<AnalysisDeletionOutcome | undefined> {
  const outcome: AnalysisDeletionOutcome | null = JSON.parse(
    await papi.commands.sendCommand('interlinearizer.previewDeletion', { sessionId, analysisId }),
  );
  return outcome ?? undefined;
}

/** What the host has said so far about deleting an analysis. */
export type DeletionPreviewState =
  | Readonly<{ status: 'loading' }>
  /** The host could not say; `retry` asks again. */
  | Readonly<{ status: 'failed'; retry: () => void }>
  /** No analysis carries the id. */
  | Readonly<{ status: 'missing' }>
  | Readonly<{ status: 'ready'; outcome: AnalysisDeletionOutcome }>;

/**
 * What deleting the analysis `analysisId` names would do, fetched again whenever a change to the
 * session names the catalog.
 */
export function useDeletionPreview(analysisId: string): DeletionPreviewState {
  const { sessionId } = usePageSession();
  const preview = useNamedFetch<AnalysisDeletionOutcome | 'missing'>(
    'getCatalogRows',
    'the deletion preview',
    analysisId,
    async () => (await fetchDeletionPreview(sessionId, analysisId)) ?? 'missing',
  );
  /* v8 ignore next -- the key is always defined, so a fetch state always comes back */
  if (!preview) return { status: 'loading' };
  if (preview.value === 'missing') return { status: 'missing' };
  if (preview.value) return { status: 'ready', outcome: preview.value };
  return preview.failed && !preview.retrying
    ? { status: 'failed', retry: preview.retry }
    : { status: 'loading' };
}

/** One-off catalog reads, for a count or a row an edit needs before it is sent. */
export function useCatalogReads(currentBook: string) {
  const { sessionId } = usePageSession();
  return useMemo(
    () => ({
      countUsages: (analysisIds: readonly string[]) =>
        papi.commands.sendCommand('interlinearizer.countUsages', { sessionId, analysisIds }),
      previewDeletion: (analysisId: string) => fetchDeletionPreview(sessionId, analysisId),
      rowsByIds: (analysisIds: readonly string[]) =>
        fetchRowsByIds(sessionId, currentBook, analysisIds),
    }),
    [sessionId, currentBook],
  );
}
