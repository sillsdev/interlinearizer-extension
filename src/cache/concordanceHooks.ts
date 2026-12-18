import papi, { logger } from '@papi/frontend';
import type { AnalysisQuery, SessionAnalysisChange } from 'interlinearizer';
import { useCallback, useMemo } from 'react';
import type {
  ConcordanceOccurrencePage,
  ConcordancePage,
  ConcordanceRowAnswer,
  ConcordanceRowSummary,
} from '../services/sessionConcordanceHandlers';
import type { TextReadStatus } from '../types/text-read-status';
import type {
  ConcordanceFilters,
  ConcordanceOrder,
  ConcordanceScope,
  ConcordanceSearch,
  SectionRange,
} from '../utils/concordance';
import { useNamedFetch } from './namedQueryHooks';
import { usePageSession } from './pageHooks';

/** A change that names any of these queries leaves a concordance answer out of date. */
const CONCORDANCE_QUERIES: readonly AnalysisQuery[] = ['getConcordance', 'getTextReadStatus'];

/**
 * Whether `change` may alter what the concordance answers about any of the normalized `forms`.
 * Answers `true` whenever the change cannot be ruled out.
 *
 * A change to the analysis alters a form's row or occurrences only through the approvals filed
 * under the form, or the analyses those approvals name. A change that touches either lists the form
 * among its `forms`, folded as the concordance folds its rows. That holds because approving an
 * analysis for a token refuses a token that folds unlike the analysis. The order of the rows
 * changes only with the text. A change to the text names the read status or a book whole. A change
 * that lists no forms may alter every answer, as a switch of the analysis language does.
 */
export function mayAlterConcordance(
  change: SessionAnalysisChange,
  forms: ReadonlySet<string>,
): boolean {
  if (change.queries.includes('getTextReadStatus')) return true;
  if (change.forms.length === 0) return true;
  if (change.books.some(({ ranges }) => !ranges)) return true;
  return change.forms.some((form) => forms.has(form));
}

/** A page of the session's concordance, as the panel reads it. */
export type ConcordanceView = ConcordancePage &
  Readonly<{
    /** Fetches the page again; `undefined` unless the latest fetch of it failed. */
    retry: (() => void) | undefined;
    /**
     * The scope that the page was fetched for. A kept earlier page can carry a scope other than the
     * one asked for.
     */
    scope: ConcordanceScope;
  }>;

/**
 * The first `count` rows that `search` and `filters` keep of the session's concordance, in `order`.
 * Fetched again whenever a change names the concordance or the text's read status, unless the
 * change provably leaves every row on the page as it was. Under a status filter or a gloss search,
 * no change is ruled out, because one that touches any form can move that form into the kept rows.
 * Keeps the last page while the next is fetched. A failed fetch leaves the last page too, with
 * {@link ConcordanceView.retry} set.
 *
 * @returns `null` until the whole text has been read, and, for a segment scope, while that read
 *   lags an edit to the scope's book; `undefined` until the first answer arrives.
 */
export function useConcordanceView(
  order: ConcordanceOrder,
  search: ConcordanceSearch | undefined,
  filters: ConcordanceFilters,
  count: number,
): ConcordanceView | null | undefined {
  const { sessionId } = usePageSession();
  const { sort, reversed, scope } = order;
  const byAnalysis = Boolean(filters.statuses?.length) || search?.field === 'gloss';
  const fetched = useNamedFetch(
    CONCORDANCE_QUERIES,
    'the concordance',
    JSON.stringify([sort, Boolean(reversed), scope, search, filters, count]),
    async (): Promise<(ConcordancePage & Readonly<{ scope: ConcordanceScope }>) | null> => {
      const page: ConcordancePage | null = JSON.parse(
        await papi.commands.sendCommand('interlinearizer.getConcordance', {
          sessionId,
          request: { sort, reversed, scope, search, filters, offset: 0, count },
        }),
      );
      return page && { ...page, scope };
    },
    {
      keepPrevious: true,
      affects: (change, held) =>
        !held ||
        byAnalysis ||
        mayAlterConcordance(change, new Set(held.rows.map(({ form }) => form))),
    },
  );
  const page = fetched?.value;
  const retry = fetched?.failed ? fetched.retry : undefined;
  return useMemo(() => page && { ...page, retry }, [page, retry]);
}

/** What {@link useConcordanceRowOf} has found of one form's row. */
export type ConcordanceRowLookup = Readonly<{
  /**
   * The row; `undefined` until it arrives, after a failed fetch, while the host serves no
   * concordance, and while the form is absent from the scope or rejected by the search or the
   * filters.
   */
  row: ConcordanceRowSummary | undefined;
  /**
   * Whether, once the text was read, the form turned out to be absent from the scope or rejected by
   * the search or the filters.
   */
  isAbsent: boolean;
  /**
   * The row's zero-based place in the listing that `order`, `search` and `filters` give;
   * `undefined` while {@link ConcordanceRowLookup.row} is, and unless the place was asked for.
   */
  index: number | undefined;
  /** Fetches the row again; `undefined` unless the latest fetch of it failed. */
  retry: (() => void) | undefined;
}>;

/**
 * The row of `form` in the session's concordance within `order`'s scope, if `search` and `filters`
 * keep it. When `withPlace` is set, the lookup also gives the row's place in that listing. Ask for
 * the place only when it is needed, because it is costly for the host. Nothing is fetched while
 * `form` is `undefined`.
 *
 * Fetched again whenever a change names the concordance or the text's read status, unless the
 * change provably leaves `form` as it was. While `withPlace` is set under a status filter or a
 * gloss search, no change is ruled out. A change to another form can move that other form into or
 * out of the rows ranked ahead of `form`.
 */
export function useConcordanceRowOf(
  form: string | undefined,
  order: ConcordanceOrder,
  search: ConcordanceSearch | undefined,
  filters: ConcordanceFilters,
  withPlace: boolean,
): ConcordanceRowLookup {
  const { sessionId } = usePageSession();
  const { scope } = order;
  const sort = withPlace ? order.sort : undefined;
  const reversed = withPlace ? order.reversed : undefined;
  const byAnalysis = withPlace && (Boolean(filters.statuses?.length) || search?.field === 'gloss');
  const fetched = useNamedFetch(
    CONCORDANCE_QUERIES,
    "a form's concordance row",
    form === undefined
      ? undefined
      : JSON.stringify([form, sort, Boolean(reversed), scope, search, filters]),
    async (): Promise<ConcordanceRowAnswer | null> =>
      JSON.parse(
        await papi.commands.sendCommand('interlinearizer.getConcordance', {
          sessionId,
          /* v8 ignore next -- fetched only under a key, which a form gives */
          request: { rowOf: form ?? '', sort, reversed, scope, search, filters },
        }),
      ),
    {
      affects: (change) =>
        byAnalysis ||
        /* v8 ignore next -- consulted only for an answer held under a key, which a form gives */
        mayAlterConcordance(change, new Set(form === undefined ? [] : [form])),
    },
  );
  const answer = fetched?.value;
  const row = answer?.row;
  const isAbsent = answer ? !row : false;
  const index = answer?.index;
  const retry = fetched?.failed ? fetched.retry : undefined;
  return useMemo(() => ({ row, isAbsent, index, retry }), [row, isAbsent, index, retry]);
}

/**
 * The first `count` occurrences of `form` within `scope`, with the analyses those occurrences are
 * approved to, glossed in the session's language. Fetched again whenever a change names the
 * concordance or the text's read status, unless the change provably leaves `form` as it was. Kept
 * while the next answer is fetched, until `form` is `undefined`. A failed fetch keeps the last
 * answer too.
 *
 * @returns `detail` as `undefined` while `form` is `undefined`, and until the first answer arrives;
 *   `retry` as `undefined` unless the latest fetch failed.
 */
export function useConcordanceOccurrences(
  form: string | undefined,
  scope: ConcordanceScope,
  count: number,
): Readonly<{
  detail: ConcordanceOccurrencePage | undefined;
  retry: (() => void) | undefined;
}> {
  const { sessionId } = usePageSession();
  const fetched = useNamedFetch(
    CONCORDANCE_QUERIES,
    "a form's occurrences",
    form === undefined ? undefined : JSON.stringify([form, scope, count]),
    async (): Promise<ConcordanceOccurrencePage> =>
      JSON.parse(
        await papi.commands.sendCommand('interlinearizer.getConcordance', {
          sessionId,
          /* v8 ignore next -- fetched only under a key, which a form gives */
          request: { form: form ?? '', scope, offset: 0, count },
        }),
      ),
    {
      keepPrevious: true,
      /* v8 ignore next -- consulted only for an answer held under a key, which a form gives */
      affects: (change) => mayAlterConcordance(change, new Set(form === undefined ? [] : [form])),
    },
  );
  const detail = fetched?.value;
  const retry = fetched?.failed ? fetched.retry : undefined;
  return useMemo(() => ({ detail, retry }), [detail, retry]);
}

/**
 * The sections of `book` in the session's text. Fetched again whenever a change names the text's
 * read status or a book whole, which a change to the text does.
 *
 * @returns `null` until the whole text has been read; `undefined` until the first answer arrives,
 *   and after a failed fetch.
 */
export function useConcordanceSections(book: string): readonly SectionRange[] | null | undefined {
  const { sessionId } = usePageSession();
  const fetched = useNamedFetch(
    CONCORDANCE_QUERIES,
    "a book's sections",
    book,
    async (): Promise<readonly SectionRange[] | null> =>
      JSON.parse(
        await papi.commands.sendCommand('interlinearizer.getConcordance', {
          sessionId,
          request: { sectionsOf: book },
        }),
      ),
    {
      affects: (change) =>
        change.queries.includes('getTextReadStatus') || change.books.some(({ ranges }) => !ranges),
    },
  );
  return fetched?.value;
}

/**
 * How far the session's whole-text read has got. Asking while the text is `wanted` starts the read.
 *
 * @returns `'error'` when the latest fetch of the status failed; `undefined` while the text is not
 *   `wanted`, and until the first answer arrives.
 */
export function useTextReadStatus(wanted: boolean): TextReadStatus | 'error' | undefined {
  const { sessionId } = usePageSession();
  const status = useNamedFetch(
    'getTextReadStatus',
    "the session's text read",
    wanted ? 'text' : undefined,
    async (): Promise<TextReadStatus> =>
      JSON.parse(
        await papi.commands.sendCommand('interlinearizer.getTextReadStatus', { sessionId }),
      ),
    { keepPrevious: true },
  );
  return status?.failed ? 'error' : status?.value;
}

/** A callback that reads again each book of the session's text whose latest read failed. */
export function useRetryTextRead(): () => void {
  const { sessionId } = usePageSession();
  return useCallback(() => {
    papi.commands.sendCommand('interlinearizer.retryTextRead', { sessionId }).catch((e) => {
      logger.warn("Interlinearizer: could not read the session's text again", e);
    });
  }, [sessionId]);
}
