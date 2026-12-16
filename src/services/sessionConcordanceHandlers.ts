import type { CommandHandlers } from 'papi-shared-types';
import type { TokenAnalysis } from 'interlinearizer';
import type { AnalysisRepository, ApprovalsByForm } from '../types/analysis-repository';
import type { AnalysisSessions, Session } from './analysisSessions';
import type * as bookService from './bookService';
import {
  CONCORDANCE_SCOPE_KINDS,
  CONCORDANCE_SEARCH_FIELDS,
  CONCORDANCE_SORTS,
  CONCORDANCE_STATUSES,
  ConcordanceEntryList,
  approvedAnalysisOf,
  buildGlossIndex,
  deriveConcordanceRows,
  filterConcordanceEntries,
  searchConcordanceEntries,
  segmentWords,
  tallyAnalyses,
  type BookConcordance,
  type ConcordanceAnalysisTally,
  type ConcordanceFilters,
  type ConcordanceOccurrence,
  type ConcordanceOrder,
  type ConcordanceScope,
  type ConcordanceSearch,
  type ConcordanceSort,
  type ConcordanceStatus,
  type GlossIndex,
  type ListScope,
  type ScopedEntry,
  type SectionRange,
} from '../utils/concordance';
import { foldSearchQuery } from '../utils/search-fold';
import { collatorForTag } from '../utils/language-tags';

/**
 * A page of a session's concordance rows within a scope, in the order it asks for and narrowed by
 * its search and filters.
 */
export type ConcordanceRowsRequest = ConcordanceOrder &
  Readonly<{
    search?: ConcordanceSearch;
    filters?: ConcordanceFilters;
    offset: number;
    count: number;
  }>;

/** A page of one form's occurrences within a scope. */
export type ConcordanceOccurrencesRequest = Readonly<{
  /** The normalized form whose occurrences are paged. */
  form: string;
  scope: ConcordanceScope;
  offset: number;
  count: number;
}>;

/** One form's row within a scope, wherever it ranks. */
export type ConcordanceRowRequest = Readonly<{
  /** The normalized form whose row is asked for. */
  rowOf: string;
  scope: ConcordanceScope;
  /** The sort of the listing that the row's place is asked in; absent to ask no place. */
  sort?: ConcordanceSort;
  /** Reverses the order that `sort` sets. */
  reversed?: boolean;
  /** A search that the row must match, or it is not found. */
  search?: ConcordanceSearch;
  /** Filters that the row must pass, or it is not found. */
  filters?: ConcordanceFilters;
}>;

/** The sections of one book. */
export type ConcordanceSectionsRequest = Readonly<{
  /** The book's id, such as `GEN`. */
  sectionsOf: string;
}>;

/** What a view asks of a session's concordance. */
export type ConcordanceRequest =
  | ConcordanceRowsRequest
  | ConcordanceOccurrencesRequest
  | ConcordanceRowRequest
  | ConcordanceSectionsRequest;

/** One word form of the source text as the concordance lists it within a scope. */
export type ConcordanceRowSummary = Readonly<{
  /** The normalized form every occurrence matches under, which identifies the row. */
  form: string;
  /** The form's most frequent spelling, ties going to the earliest. */
  displayText: string;
  /** How often the form occurs in the whole text. */
  occurrenceCount: number;
  occurrenceCountInScope: number;
  /** Occurrences within the scope whose token carries an approved analysis. */
  analyzedCount: number;
  /** How much of the form is analyzed within the scope. */
  status: ConcordanceStatus;
}>;

/** A page of a session's concordance rows. */
export type ConcordancePage = Readonly<{
  /** How many rows the scope, the search and the filters keep. */
  total: number;
  /** How many forms the whole text holds, whatever the scope, the search and the filters keep. */
  formCount: number;
  /**
   * How many books of the text the concordance holds, leaving out those that hold no text and those
   * that failed to read.
   */
  bookCount: number;
  rows: readonly ConcordanceRowSummary[];
}>;

/** One form's row, wherever it ranks. */
export type ConcordanceRowAnswer = Readonly<{
  /**
   * Absent when the form has no occurrence within the scope, or the request's search or filters
   * reject its row.
   */
  row?: ConcordanceRowSummary;
  /**
   * The row's zero-based place in the listing that the request's sort orders and its search and
   * filters narrow. Absent when the request names no sort, and whenever `row` is absent.
   */
  index?: number;
}>;

/** An occurrence as the concordance lists it, with the analysis its token is approved to. */
export type ConcordanceListedOccurrence = ConcordanceOccurrence &
  Readonly<{
    /** Absent where the token carries no approved analysis of the form. */
    analysisId?: string;
  }>;

/**
 * A page of one form's occurrences within a scope, with the analyses that those occurrences are
 * approved to.
 */
export type ConcordanceOccurrencePage = Readonly<{
  /** How many occurrences the form has within the scope. */
  total: number;
  /**
   * Every analysis that the form's occurrences within the scope are approved to, the most used
   * first.
   */
  tallies: readonly ConcordanceAnalysisTally[];
  occurrences: readonly ConcordanceListedOccurrence[];
}>;

/** What the concordance handlers reach beyond the sessions' analysis. */
export type SessionConcordanceHost = Readonly<{
  sessions: AnalysisSessions;
  logger: Readonly<{ error: (message: string, error: unknown) => void }>;
  getConcordanceBooks: typeof bookService.getConcordanceBooks;
  getWritingSystem: typeof bookService.getWritingSystem;
  getSegmentedBook: typeof bookService.getSegmentedBook;
}>;

/** The rows of `entries`, joined to the approvals of their forms. */
async function summarizeRows(
  repository: AnalysisRepository,
  entries: readonly ScopedEntry[],
): Promise<ConcordanceRowSummary[]> {
  const approved = await repository.findApprovalsByForm(entries.map(({ entry }) => entry.form));
  return deriveConcordanceRows(entries, approved).map(
    ({ entry, occurrenceCountInScope, analyzedCount, status }) => ({
      form: entry.form,
      displayText: entry.displayText,
      occurrenceCount: entry.occurrences.length,
      occurrenceCountInScope,
      analyzedCount,
      status,
    }),
  );
}

/**
 * The approvals of `forms`, and the token analyses that those approvals name.
 *
 * @throws Whatever reading the repository's approvals or analyses throws.
 */
async function approvedAnalysesOf(
  repository: AnalysisRepository,
  forms: string[],
): Promise<{ approved: ApprovalsByForm; analyses: TokenAnalysis[] }> {
  const approved = await repository.findApprovalsByForm(forms);
  const analyses = await repository.getTokenAnalyses([
    ...new Set(Object.values(approved).flatMap(Object.values)),
  ]);
  return { approved, analyses };
}

/** Throws on a scope of unknown kind. */
function assertScopeValid(scope: ConcordanceScope): void {
  if (!CONCORDANCE_SCOPE_KINDS.includes(scope.kind))
    throw new Error(`Unknown concordance scope ${scope.kind}`);
}

/** Throws on a filter no view sends: an unknown status, or a count bound that is no count. */
function assertFiltersValid({
  statuses,
  minOccurrences,
  maxOccurrences,
}: ConcordanceFilters): void {
  const unknown = statuses?.find((status) => !CONCORDANCE_STATUSES.includes(status));
  if (unknown !== undefined) throw new Error(`Unknown concordance status ${unknown}`);
  [minOccurrences, maxOccurrences].forEach((bound) => {
    if (bound !== undefined && !(Number.isInteger(bound) && bound >= 0))
      throw new Error(`Concordance occurrence bounds must be non-negative integers, not ${bound}`);
  });
}

/**
 * `filters` when they narrow anything, else `undefined`.
 *
 * @throws If `filters` name an unknown status or a count bound that is no count.
 */
function narrowingFilters(filters: ConcordanceFilters | undefined): ConcordanceFilters | undefined {
  if (!filters) return undefined;
  assertFiltersValid(filters);
  const { statuses, minOccurrences, maxOccurrences } = filters;
  return statuses?.length || minOccurrences || maxOccurrences !== undefined ? filters : undefined;
}

/**
 * `search` when its query folds to something, else `undefined`.
 *
 * @throws If `search` names an unknown field.
 */
function narrowingSearch(search: ConcordanceSearch | undefined): ConcordanceSearch | undefined {
  if (!search) return undefined;
  if (!CONCORDANCE_SEARCH_FIELDS.includes(search.field))
    throw new Error(`Unknown concordance search field ${search.field}`);
  return foldSearchQuery(search.text) ? search : undefined;
}

type ArgsOf<C extends keyof CommandHandlers> = Parameters<CommandHandlers[C]>[0];

/** Refuses a `sort` that is no {@link ConcordanceSort}, as one from across PAPI can be. */
function assertSort(sort: ConcordanceSort): void {
  if (!CONCORDANCE_SORTS.includes(sort)) throw new Error(`Unknown concordance sort ${sort}`);
}

/** The handlers of the commands that read a session's concordance, keyed by command name. */
export function sessionConcordanceHandlers({
  sessions,
  logger,
  getConcordanceBooks,
  getWritingSystem,
  getSegmentedBook,
}: SessionConcordanceHost) {
  /**
   * The entries merged from each array of books, with the tag they were collated by. A page is
   * asked for each time the list grows, and merging every book again for each would repeat the
   * costliest step. An entry lasts only as long as its array, which lasts as long as its read.
   */
  const built = new WeakMap<
    readonly BookConcordance[],
    Readonly<{ writingSystem: string; entries: ConcordanceEntryList }>
  >();

  /** The entries of `books`, built afresh unless {@link built} holds them under `writingSystem`. */
  function entriesOf(
    writingSystem: string,
    books: readonly BookConcordance[],
  ): ConcordanceEntryList {
    const kept = built.get(books);
    if (kept?.writingSystem === writingSystem) return kept.entries;
    const entries = new ConcordanceEntryList(books, collatorForTag(writingSystem));
    built.set(books, { writingSystem, entries });
    return entries;
  }

  /**
   * The gloss index that each session's latest gloss search built, with the state that it was built
   * against. Later searches reuse it until the session's history changes the stored analysis, the
   * analysis language changes, or the text is read again.
   */
  const glossIndexes = new WeakMap<
    Session,
    Readonly<{
      entries: ConcordanceEntryList;
      analysisLanguage: string;
      revision: number;
      index: GlossIndex;
    }>
  >();

  /**
   * The gloss index of `entries` in `session`, built afresh unless {@link glossIndexes} holds a
   * current one.
   *
   * @throws Whatever reading the session's approvals or analyses throws.
   */
  async function glossIndexOf(
    session: Session,
    entries: ConcordanceEntryList,
  ): Promise<GlossIndex> {
    const { analysisLanguage, history, repository } = session;
    const kept = glossIndexes.get(session);
    if (
      kept?.entries === entries &&
      kept.analysisLanguage === analysisLanguage &&
      kept.revision === history.revision
    )
      return kept.index;
    const { approved, analyses } = await approvedAnalysesOf(repository, entries.forms);
    const index = buildGlossIndex(approved, analyses, analysisLanguage);
    glossIndexes.set(session, { entries, analysisLanguage, revision: history.revision, index });
    return index;
  }

  /**
   * `scope` as the entries read it, with a segment scope's segment found in the session's
   * segmentation. A segment that the session's book lacks, or a book that the source lacks, covers
   * no words.
   *
   * @returns `undefined` when `books` were indexed from other text of the segment scope's book than
   *   the session's book holds, as they are until the whole-text read catches up with an edit.
   * @throws If the session's segmentation cannot be read, or the book of a segment scope cannot be
   *   read or tokenized.
   */
  async function listScopeOf(
    session: Session,
    scope: ConcordanceScope,
    books: readonly BookConcordance[],
  ): Promise<ListScope | undefined> {
    if (scope.kind !== 'segment') return scope;
    const book = await getSegmentedBook(
      session.scope.sourceProjectId,
      scope.book,
      (await session.repository.getScope()).segmentation,
    );
    const indexed = books.find((b) => b.book === scope.book);
    if (book && indexed && indexed.textVersion !== book.textVersion) return undefined;
    const words = book && segmentWords(book, scope.segment);
    return { kind: 'segment', book: scope.book, ...(words ?? { start: 0, end: 0 }) };
  }

  async function getConcordance({
    sessionId,
    request,
  }: ArgsOf<'interlinearizer.getConcordance'>): Promise<string> {
    try {
      if (
        !('rowOf' in request || 'sectionsOf' in request) &&
        ![request.offset, request.count].every((n) => Number.isInteger(n) && n >= 0)
      )
        throw new Error(
          `Concordance offset and count must be non-negative integers, not ${request.offset} and ${request.count}`,
        );
      return await sessions.run(sessionId, async (session) => {
        const { sourceProjectId } = session.scope;
        const books = getConcordanceBooks(sourceProjectId);
        if (!books) return 'null';
        const writingSystem = await getWritingSystem(sourceProjectId);
        const entries = entriesOf(writingSystem, books);
        if ('sectionsOf' in request) {
          const sections: readonly SectionRange[] = entries.sectionsOf(request.sectionsOf);
          return JSON.stringify(sections);
        }
        const { repository } = session;
        assertScopeValid(request.scope);
        const scope = await listScopeOf(session, request.scope, books);
        if (!scope) return 'null';
        if ('form' in request) {
          const scoped = entries.findInScope(request.form, scope);
          const occurrences = scoped?.occurrences ?? [];
          const { approved, analyses } = scoped
            ? await approvedAnalysesOf(repository, [request.form])
            : { approved: {}, analyses: [] };
          const analysesById = new Map(analyses.map((ta) => [ta.id, ta]));
          const page: ConcordanceOccurrencePage = {
            total: occurrences.length,
            tallies: tallyAnalyses(
              request.form,
              occurrences,
              approved,
              analysesById,
              session.analysisLanguage,
            ),
            occurrences: occurrences
              .slice(request.offset, request.offset + request.count)
              .map((occurrence) => {
                const analysisId = approvedAnalysisOf(approved, request.form, occurrence);
                return analysisId === undefined ? occurrence : { ...occurrence, analysisId };
              }),
          };
          return JSON.stringify(page);
        }
        const searching = narrowingSearch(request.search);
        const narrowing = narrowingFilters(request.filters);
        const filtered = async (scoped: readonly ScopedEntry[]) => {
          const matched = searching
            ? await searchConcordanceEntries(scoped, searching, () =>
                glossIndexOf(session, entries),
              )
            : scoped;
          return narrowing
            ? filterConcordanceEntries(matched, narrowing, (forms) =>
                repository.findApprovalsByForm(forms),
              )
            : matched;
        };
        if ('rowOf' in request) {
          const { rowOf, sort, reversed } = request;
          if (sort !== undefined) assertSort(sort);
          const scoped = entries.findInScope(rowOf, scope);
          const kept = scoped ? await filtered([scoped]) : [];
          if (kept.length === 0) return JSON.stringify({});
          const row = (await summarizeRows(repository, kept))[0];
          const answer: ConcordanceRowAnswer =
            sort === undefined
              ? { row }
              : {
                  row,
                  index: (await filtered(entries.inOrder({ sort, reversed, scope }))).findIndex(
                    ({ entry }) => entry.form === rowOf,
                  ),
                };
          return JSON.stringify(answer);
        }
        assertSort(request.sort);
        const { offset, count } = request;
        let total: number;
        let pageEntries: readonly ScopedEntry[];
        if (searching || narrowing) {
          const kept = await filtered(entries.inOrder({ ...request, scope }));
          total = kept.length;
          pageEntries = kept.slice(offset, offset + count);
        } else {
          ({ total, entries: pageEntries } = entries.page({ ...request, scope }, offset, count));
        }
        const page: ConcordancePage = {
          total,
          formCount: entries.length,
          bookCount: books.length,
          rows: await summarizeRows(repository, pageEntries),
        };
        return JSON.stringify(page);
      });
    } catch (e) {
      logger.error(`Interlinearizer: failed to serve the concordance of session ${sessionId}`, e);
      throw e;
    }
  }

  return {
    'interlinearizer.getConcordance': getConcordance,
  } satisfies Partial<CommandHandlers>;
}
