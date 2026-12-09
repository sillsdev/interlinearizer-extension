import type { CommandHandlers } from 'papi-shared-types';
import type { AnalysisRepository } from '../types/analysis-repository';
import type { AnalysisSessions } from './analysisSessions';
import type * as bookService from './bookService';
import {
  CONCORDANCE_SORTS,
  ConcordanceEntryList,
  approvedAnalysisOf,
  deriveConcordanceRows,
  type ConcordanceEntry,
  tallyAnalyses,
  type BookConcordance,
  type ConcordanceAnalysisTally,
  type ConcordanceOccurrence,
  type ConcordanceOrder,
  type ConcordanceStatus,
} from '../utils/concordance';
import { collatorForTag } from '../utils/language-tags';

/** A page of a session's concordance rows, counted against one book, in the order it asks for. */
export type ConcordanceRowsRequest = ConcordanceOrder &
  Readonly<{
    offset: number;
    count: number;
  }>;

/** A page of one form's occurrences. */
export type ConcordanceOccurrencesRequest = Readonly<{
  /** The normalized form whose occurrences are paged. */
  form: string;
  offset: number;
  count: number;
}>;

/** One form's row, wherever it ranks, counted against one book. */
export type ConcordanceRowRequest = Readonly<{
  /** The normalized form whose row is asked for. */
  rowOf: string;
  /** Book code that the per-book occurrence count is taken in. */
  currentBook: string;
}>;

/** What a view asks of a session's concordance. */
export type ConcordanceRequest =
  ConcordanceRowsRequest | ConcordanceOccurrencesRequest | ConcordanceRowRequest;

/** One word form of the source text as the concordance lists it. */
export type ConcordanceRowSummary = Readonly<{
  /** The normalized form every occurrence matches under, which identifies the row. */
  form: string;
  /** The form's most frequent spelling, ties going to the earliest. */
  displayText: string;
  occurrenceCount: number;
  occurrenceCountInBook: number;
  /** Occurrences whose token carries an approved analysis. */
  analyzedCount: number;
  status: ConcordanceStatus;
}>;

/** A page of a session's concordance rows. */
export type ConcordancePage = Readonly<{
  /** How many rows the whole concordance holds. */
  total: number;
  /**
   * How many books of the text the concordance holds, leaving out those that hold no text and those
   * that failed to read.
   */
  bookCount: number;
  rows: readonly ConcordanceRowSummary[];
}>;

/** One form's row, wherever it ranks. */
export type ConcordanceRowAnswer = Readonly<{
  /** Absent when the text holds no such form. */
  row?: ConcordanceRowSummary;
}>;

/** An occurrence as the concordance lists it, with the analysis its token is approved to. */
export type ConcordanceListedOccurrence = ConcordanceOccurrence &
  Readonly<{
    /** Absent where the token carries no approved analysis of the form. */
    analysisId?: string;
  }>;

/** A page of one form's occurrences, with the analyses that all of them are approved to. */
export type ConcordanceOccurrencePage = Readonly<{
  /** How many occurrences the form has. */
  total: number;
  /** Every analysis the form's occurrences are approved to, the most used first. */
  tallies: readonly ConcordanceAnalysisTally[];
  occurrences: readonly ConcordanceListedOccurrence[];
}>;

/** What the concordance handlers reach beyond the sessions' analysis. */
export type SessionConcordanceHost = Readonly<{
  sessions: AnalysisSessions;
  logger: Readonly<{ error: (message: string, error: unknown) => void }>;
  getConcordanceBooks: typeof bookService.getConcordanceBooks;
  getWritingSystem: typeof bookService.getWritingSystem;
}>;

/** The rows of `entries`, counted against `currentBook`. */
async function summarizeRows(
  repository: AnalysisRepository,
  entries: readonly ConcordanceEntry[],
  currentBook: string,
): Promise<ConcordanceRowSummary[]> {
  const approved = await repository.findApprovalsByForm(entries.map(({ form }) => form));
  return deriveConcordanceRows(entries, approved, currentBook).map(
    ({ entry, occurrenceCountInBook, analyzedCount, status }) => ({
      form: entry.form,
      displayText: entry.displayText,
      occurrenceCount: entry.occurrences.length,
      occurrenceCountInBook,
      analyzedCount,
      status,
    }),
  );
}

type ArgsOf<C extends keyof CommandHandlers> = Parameters<CommandHandlers[C]>[0];

/** The handlers of the commands that read a session's concordance, keyed by command name. */
export function sessionConcordanceHandlers({
  sessions,
  logger,
  getConcordanceBooks,
  getWritingSystem,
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

  async function getConcordance({
    sessionId,
    request,
  }: ArgsOf<'interlinearizer.getConcordance'>): Promise<string> {
    try {
      if (
        !('rowOf' in request) &&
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
        const { repository } = session;
        if ('form' in request) {
          const entry = entries.find(request.form);
          const occurrences = entry?.occurrences ?? [];
          const approved = entry ? await repository.findApprovalsByForm([entry.form]) : {};
          const analyses = await repository.getTokenAnalyses([
            ...new Set(Object.values(approved).flatMap(Object.values)),
          ]);
          const analysesById = new Map(analyses.map((ta) => [ta.id, ta]));
          const page: ConcordanceOccurrencePage = {
            total: occurrences.length,
            tallies: entry
              ? tallyAnalyses(entry, approved, analysesById, session.analysisLanguage)
              : [],
            occurrences: occurrences
              .slice(request.offset, request.offset + request.count)
              .map((occurrence) => {
                const analysisId = entry && approvedAnalysisOf(approved, entry, occurrence);
                return analysisId === undefined ? occurrence : { ...occurrence, analysisId };
              }),
          };
          return JSON.stringify(page);
        }
        if ('rowOf' in request) {
          const entry = entries.find(request.rowOf);
          const answer: ConcordanceRowAnswer = entry
            ? { row: (await summarizeRows(repository, [entry], request.currentBook))[0] }
            : {};
          return JSON.stringify(answer);
        }
        if (!CONCORDANCE_SORTS.includes(request.sort))
          throw new Error(`Unknown concordance sort ${request.sort}`);
        const pageEntries = entries.sliceInOrder(
          request,
          request.offset,
          request.offset + request.count,
        );
        const rows = await summarizeRows(repository, pageEntries, request.currentBook);
        const page: ConcordancePage = { total: entries.length, bookCount: books.length, rows };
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
