import { Canon } from '@sillsdev/scripture';
import type {
  AnalysisChange,
  AnalysisLink,
  AnalysisQuery,
  ChangedBook,
  ReadonlyBook,
  SegmentationDelta,
  SegmentRange,
} from 'interlinearizer';
import type { AnalysisRepository, AppliedChangeSet, ChangeSet } from '../types/analysis-repository';
import { bookOfRef } from '../utils/analysis-book';
import { normalizeSurfaceForm } from '../utils/analysis-identity';
import { bookIndexesOf } from '../utils/book-indexes';
import { touched } from '../utils/change-set';
import { sameSegmentation, segmentationForBook } from '../utils/segmentation';
import { placeStaleFreeTranslations } from '../utils/stale-free-translations';
import { touchedForms } from './sessionPages';

/** What an apply changed, with the changes that undo it. */
export type AppliedChange = Readonly<{ changes: AppliedChangeSet; inverse: ChangeSet }>;

/**
 * Looks up a book as the session's boundaries now segment it. Answers `undefined` when the host
 * holds no outline for the book.
 */
export type HeldBook = (bookId: string) => ReadonlyBook | undefined;

/** The books whose boundaries differ between two deltas. */
export function booksResegmentedBetween(
  before: SegmentationDelta | undefined,
  after: SegmentationDelta | undefined,
): string[] {
  const books = new Set(
    [before, after].flatMap((delta) => [
      ...(delta?.removedVerseStarts ?? []).map(bookOfRef),
      ...(delta?.addedStarts ?? []).map(({ tokenRef }) => bookOfRef(tokenRef)),
    ]),
  );
  return [...books].filter(
    (bookId) =>
      !sameSegmentation(segmentationForBook(before, bookId), segmentationForBook(after, bookId)),
  );
}

/** The books whose boundaries an applied change moved. */
export function booksResegmented({ changes, inverse }: AppliedChange): string[] {
  return changes.scope && inverse.scope
    ? booksResegmentedBetween(inverse.scope.after.segmentation, changes.scope.segmentation)
    : [];
}

/**
 * The outline index of the segment at which the view shows a free translation of `segmentId`. That
 * is the segment itself when the book holds it, else the segment where a stale translation is
 * placed. `undefined` when the view would show the translation nowhere.
 */
function freeTranslationIndex(book: ReadonlyBook, segmentId: string): number | undefined {
  const { segmentOrder } = bookIndexesOf(book.segments);
  const own = segmentOrder.get(segmentId);
  if (own !== undefined) return own;
  const placed = placeStaleFreeTranslations(
    [{ linkId: '', analysisId: '', segmentId, text: '' }],
    book,
  );
  if (placed.orphanedAhead.length > 0) return 0;
  const [placedAt] = [...placed.bySegment.keys(), ...placed.orphanedAfter.keys()];
  return placedAt === undefined ? undefined : segmentOrder.get(placedAt);
}

/** Runs of consecutive indexes, in order. */
export function rangesOf(indexes: ReadonlySet<number>): SegmentRange[] {
  const ranges: { start: number; end: number }[] = [];
  [...indexes]
    .sort((a, b) => a - b)
    .forEach((index) => {
      const last = ranges.at(-1);
      if (last?.end === index) last.end = index + 1;
      else ranges.push({ start: index, end: index + 1 });
    });
  return ranges;
}

/** Whether any of `analysisIds` has a stale link. */
async function anyLinkedStale(
  repository: AnalysisRepository,
  analysisIds: readonly string[],
): Promise<boolean> {
  if (analysisIds.length === 0) return false;
  const links = await repository.findLinksToAnalyses([...analysisIds]);
  return [
    ...links.tokenAnalysisLinks,
    ...links.phraseAnalysisLinks,
    ...links.segmentAnalysisLinks,
  ].some(({ status }) => status === 'stale');
}

/**
 * Describes what an applied change touched, reading `repository` as the change leaves it.
 *
 * The description names each segment on which the change put or removed links, at the place where
 * the view shows it. A book whose boundaries the change moved is named whole, as is a book that the
 * host holds no outline for. Among the books that it names, the description flags each one where
 * the change put or removed a stale free translation. It separately flags each one where the change
 * put or removed a stale token or phrase link. The description also names the analyses whose
 * payloads or links the change put or removed, and the cross-book queries that those analyses or
 * the moved boundaries may change. It names the forms whose pool buckets or approvals the change
 * may have changed, too. Those forms include the normalized surface text of each token link that
 * the change put or removed.
 *
 * @throws Whatever the repository's lookups throw.
 */
export async function describeChange(
  repository: AnalysisRepository,
  applied: AppliedChange,
  heldBook: HeldBook,
): Promise<AnalysisChange> {
  const { changes, inverse } = applied;
  const tokenPayloads = touched(changes.tokenAnalyses, inverse.tokenAnalyses);
  const phrasePayloads = touched(changes.phraseAnalyses, inverse.phraseAnalyses);
  const tokenLinks = touched(changes.tokenAnalysisLinks, inverse.tokenAnalysisLinks);
  const phraseLinks = touched(changes.phraseAnalysisLinks, inverse.phraseAnalysisLinks);
  const segmentPayloads = touched(changes.segmentAnalyses, inverse.segmentAnalyses);
  const segmentLinks = touched(changes.segmentAnalysisLinks, inverse.segmentAnalysisLinks);
  const links: AnalysisLink[] = [...tokenLinks, ...phraseLinks, ...segmentLinks];
  const payloadIds = [...tokenPayloads, ...phrasePayloads, ...segmentPayloads].map(({ id }) => id);

  const resegmented = booksResegmented(applied);
  const wholeBooks = new Set(resegmented);
  const indexesByBook = new Map<string, Set<number>>();
  const books = new Map<string, ReadonlyBook | undefined>();
  const markAt = (bookId: string, indexOf: (book: ReadonlyBook) => number | undefined) => {
    if (wholeBooks.has(bookId)) return;
    if (!books.has(bookId)) books.set(bookId, heldBook(bookId));
    const book = books.get(bookId);
    if (!book) {
      wholeBooks.add(bookId);
      return;
    }
    const index = indexOf(book);
    if (index === undefined) return;
    const indexes = indexesByBook.get(bookId) ?? new Set();
    indexes.add(index);
    indexesByBook.set(bookId, indexes);
  };
  const markToken = (tokenRef: string) =>
    markAt(bookOfRef(tokenRef), (book) => {
      const { tokenSegmentMap, segmentOrder } = bookIndexesOf(book.segments);
      const segmentId = tokenSegmentMap.get(tokenRef);
      return segmentId === undefined ? undefined : segmentOrder.get(segmentId);
    });
  tokenLinks.forEach(({ token }) => markToken(token.tokenRef));
  phraseLinks.forEach(({ tokens }) => tokens.forEach(({ tokenRef }) => markToken(tokenRef)));
  segmentLinks.forEach(({ segmentId }) =>
    markAt(bookOfRef(segmentId), (book) => freeTranslationIndex(book, segmentId)),
  );

  const staleTranslationBooks = new Set(
    segmentLinks
      .filter(({ status }) => status === 'stale')
      .map(({ segmentId }) => bookOfRef(segmentId)),
  );
  const staleGlossBooks = new Set([
    ...tokenLinks
      .filter(({ status }) => status === 'stale')
      .map(({ token }) => bookOfRef(token.tokenRef)),
    ...phraseLinks
      .filter(({ status }) => status === 'stale')
      .flatMap(({ tokens }) => tokens.map(({ tokenRef }) => bookOfRef(tokenRef))),
  ]);
  const changedBooks: ChangedBook[] = [...new Set([...wholeBooks, ...indexesByBook.keys()])]
    .sort((a, b) => Canon.bookIdToNumber(a) - Canon.bookIdToNumber(b))
    .map((bookId) => {
      const indexes = indexesByBook.get(bookId);
      const book: ChangedBook =
        wholeBooks.has(bookId) || !indexes ? { bookId } : { bookId, ranges: rangesOf(indexes) };
      return {
        ...book,
        ...(staleTranslationBooks.has(bookId) && { staleTranslations: true }),
        ...(staleGlossBooks.has(bookId) && { staleGlosses: true }),
      };
    });

  const queries: AnalysisQuery[] = [];
  if (tokenPayloads.length > 0 || tokenLinks.length > 0) queries.push('getCatalogRows');
  // Moving boundaries changes which words a concordance segment scope covers.
  if (tokenPayloads.length > 0 || tokenLinks.length > 0 || resegmented.length > 0)
    queries.push('getConcordance');
  if (
    resegmented.length > 0 ||
    links.some(({ status }) => status === 'stale') ||
    (await anyLinkedStale(repository, [
      ...tokenPayloads.map(({ id }) => id),
      ...phrasePayloads.map(({ id }) => id),
      ...segmentPayloads.map(({ id }) => id),
    ]))
  )
    queries.push('getStaleSummary');

  return {
    books: changedBooks,
    analysisIds: [...new Set([...payloadIds, ...links.map(({ analysisId }) => analysisId)])].sort(),
    forms: [
      ...new Set([
        ...(await touchedForms(repository, applied)),
        ...tokenLinks.map(({ token }) => normalizeSurfaceForm(token.surfaceText)),
      ]),
    ].sort(),
    queries,
  };
}

/**
 * Describes an edit to `bookId`'s text, naming the book whole and every query. Adds what `passes`
 * touched, naming each of their books whole.
 */
export function describeScriptureEdit(
  bookId: string,
  passes: readonly AnalysisChange[],
): AnalysisChange {
  const bookIds = new Set([bookId, ...passes.flatMap(({ books }) => books.map((b) => b.bookId))]);
  return {
    books: [...bookIds].map((id) => ({ bookId: id })),
    analysisIds: [...new Set(passes.flatMap(({ analysisIds }) => analysisIds))],
    forms: [...new Set(passes.flatMap(({ forms }) => forms))],
    queries: ['getCatalogRows', 'getConcordance', 'getStaleSummary'],
  };
}
