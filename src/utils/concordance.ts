import { Canon } from '@sillsdev/scripture';
import type { Book, ReadonlyBook, Segment, SenseRef, TokenAnalysis } from 'interlinearizer';
import type { Collator } from 'platform-bible-utils';
import type { ApprovalsByForm } from '../types/analysis-repository';
import { isWordToken } from '../types/type-guards';
import { normalizeSurfaceForm } from './analysis-identity';
import { foldSearchFields, foldSearchQuery } from './analysis-query';
import { multiStringText } from './multi-string';
import { segmentContainsVerse, verseOfId } from './verse-ref';

/** One place in the source text where a word form appears, carried with the verse it sits in. */
export interface ConcordanceOccurrence {
  tokenRef: string;
  book: string;
  chapter: number;
  /** First verse the occurrence's verse names, so a bridged verse reads as its opening verse. */
  verse: number;
  /**
   * Index in {@link BookConcordance.sections} of the section the occurrence sits in. A heading that
   * no verse text follows takes the index after the last section.
   */
  section: number;
  /** Id of the segment that the occurrence sits in when its book is segmented one per verse. */
  segment: string;
  /** Zero-based place of the occurrence among the book's words, in document order. */
  position: number;
  /** The form as written at this place. */
  surfaceText: string;
  /** Text of the segment that the occurrence sits in, which its offsets index into. */
  contextText: string;
  /** Zero-based UTF-16 offset of the form within `contextText`. */
  charStart: number;
  /** Exclusive end of the form within `contextText`, in UTF-16 code units. */
  charEnd: number;
}

/** A verse of one chapter, by number. */
export type VersePlace = Readonly<{ chapter: number; verse: number }>;

/**
 * The verses a section spans: from the verse that its first passage of verse text starts in, to the
 * verse that its last one starts in.
 */
export type SectionRange = Readonly<{ start: VersePlace; end: VersePlace }>;

/** A single book's occurrences, filed under the form each one matches under. */
export interface BookConcordance {
  book: string;
  /** Stamp of the text the book was indexed from, equal across readings of unchanged text. */
  textVersion: string;
  /** Each form's occurrences in the book, in document order. */
  occurrencesByForm: ReadonlyMap<string, readonly ConcordanceOccurrence[]>;
  /** How often each of a form's spellings occurs in the book, in order of first appearance. */
  spellingCountsByForm: ReadonlyMap<string, ReadonlyMap<string, number>>;
  /**
   * The book's sections in order. A heading starts a section, together with any headings right
   * after it, and verse text before the first heading forms a section of its own. A book without
   * verse text has none.
   */
  sections: readonly SectionRange[];
}

/** One word form of the source text with every place it occurs, before any analysis is joined in. */
export interface ConcordanceEntry {
  /** The normalized form every occurrence matches under, which identifies the entry. */
  form: string;
  /** The spelling the entry is shown by: its most frequent as-written one, ties to the earliest. */
  displayText: string;
  /** Every as-written spelling of the form, in order of first appearance. */
  spellings: readonly string[];
  /** Every occurrence, in canonical document order. */
  occurrences: readonly ConcordanceOccurrence[];
}

/** How much of the text a concordance view covers, around the reference in view. */
export type ConcordanceScopeKind = 'segment' | 'section' | 'chapter' | 'book' | 'text';

/** Every {@link ConcordanceScopeKind}, from the narrowest. */
export const CONCORDANCE_SCOPE_KINDS: readonly ConcordanceScopeKind[] = [
  'segment',
  'section',
  'chapter',
  'book',
  'text',
];

/** The part of the text a concordance view covers, with only what it needs to find that part. */
export type ConcordanceScope =
  | Readonly<{ kind: 'text' }>
  | Readonly<{ kind: 'book'; book: string }>
  | Readonly<{ kind: 'chapter'; book: string; chapter: number }>
  | Readonly<{
      kind: 'segment';
      book: string;
      /**
       * Id of a segment as the session segments the book, or a verse's SID for the segment where
       * the verse begins.
       */
      segment: string;
    }>
  | Readonly<{
      kind: 'section';
      book: string;
      chapter: number;
      verse: number;
      /**
       * Index of the section in the book's sections; absent, the section is the one holding the
       * verse.
       */
      section?: number;
    }>;

/**
 * A scope as {@link ConcordanceEntryList} reads it. A segment scope covers a run of its book's
 * words, because a segment of the view can merge or split the verses that the list's books are
 * segmented by.
 */
export type ListScope =
  | Exclude<ConcordanceScope, Readonly<{ kind: 'segment' }>>
  | Readonly<{
      kind: 'segment';
      book: string;
      /** {@link ConcordanceOccurrence.position} of the segment's first word. */
      start: number;
      /** Position just past the segment's last word. */
      end: number;
    }>;

/** The scope of `kind` around the verse `chapter`:`verse` of `book`. */
export function scopeAround(
  kind: Exclude<ConcordanceScopeKind, 'segment'>,
  book: string,
  chapter: number,
  verse: number,
): Exclude<ConcordanceScope, Readonly<{ kind: 'segment' }>> {
  switch (kind) {
    case 'text':
      return { kind };
    case 'book':
      return { kind, book };
    case 'chapter':
      return { kind, book, chapter };
    default:
      return { kind, book, chapter, verse };
  }
}

/**
 * The reference that `scope` covers, as a book code with its chapter and verses: `"MAT 2"` for a
 * chapter, `"MAT"` for a book, and `section`'s span for a section, such as `"MAT 2:1–12"` or `"MAT
 * 1:18–2:12"`.
 *
 * @returns `undefined` for the whole text, which no reference covers, and for a section scope
 *   without its `section`.
 */
export function scopeReference(
  scope: Exclude<ConcordanceScope, Readonly<{ kind: 'segment' }>>,
  section: SectionRange | undefined,
): string | undefined {
  switch (scope.kind) {
    case 'text':
      return undefined;
    case 'book':
      return scope.book;
    case 'chapter':
      return `${scope.book} ${scope.chapter}`;
    default: {
      if (!section) return undefined;
      const { start, end } = section;
      const from = `${scope.book} ${start.chapter}:${start.verse}`;
      if (compareVerses(start, end) === 0) return from;
      return start.chapter === end.chapter
        ? `${from}–${end.verse}`
        : `${from}–${end.chapter}:${end.verse}`;
    }
  }
}

/** The key a view orders the concordance's rows by. */
export type ConcordanceSort =
  'occurrenceCount' | 'occurrenceCountInScope' | 'firstOccurrence' | 'form';

/** Every {@link ConcordanceSort}. */
export const CONCORDANCE_SORTS: readonly ConcordanceSort[] = [
  'occurrenceCount',
  'occurrenceCountInScope',
  'firstOccurrence',
  'form',
];

/** How a view orders the concordance's rows, and which part of the text they cover. */
export type ConcordanceOrder = Readonly<{
  sort: ConcordanceSort;
  /** Reverses the order that `sort` sets; entries that `sort` ties keep their collated order. */
  reversed?: boolean;
  scope: ConcordanceScope;
}>;

/** A {@link ConcordanceOrder} over a {@link ListScope}. */
export type ListOrder = Omit<ConcordanceOrder, 'scope'> & Readonly<{ scope: ListScope }>;

/** How much of a form's text has been analyzed. */
export type ConcordanceStatus = 'analyzed' | 'partlyAnalyzed' | 'unanalyzed';

/** Every {@link ConcordanceStatus}, from least to most analyzed. */
export const CONCORDANCE_STATUSES: readonly ConcordanceStatus[] = [
  'unanalyzed',
  'partlyAnalyzed',
  'analyzed',
];

/**
 * Narrows the forms the concordance lists. A field that is absent, or an empty list, narrows
 * nothing. Counts and statuses are taken within the scope, as each row shows them.
 */
export type ConcordanceFilters = Readonly<{
  /** Keeps forms in one of these states. */
  statuses?: readonly ConcordanceStatus[];
  /** Keeps forms that occur at least this many times. */
  minOccurrences?: number;
  /** Keeps forms that occur at most this many times. */
  maxOccurrences?: number;
}>;

/** What a concordance search matches its query against. */
export type ConcordanceSearchField = 'surfaceForm' | 'gloss';

/** Every {@link ConcordanceSearchField}, in the order a view offers them. */
export const CONCORDANCE_SEARCH_FIELDS: readonly ConcordanceSearchField[] = [
  'surfaceForm',
  'gloss',
];

/**
 * Narrows the forms the concordance lists to those that `text` matches as a substring, folded as
 * the analysis catalog's search folds.
 */
export type ConcordanceSearch = Readonly<{
  text: string;
  /**
   * Under `surfaceForm`, a form matches when one of its spellings matches. Under `gloss`, a form
   * matches when an analysis approved on one of its occurrences within the scope has a matching
   * gloss in the analysis language.
   */
  field: ConcordanceSearchField;
}>;

/** The approvals of every form, with the folded gloss of each analysis that they name. */
export type GlossIndex = Readonly<{
  approved: ApprovalsByForm;
  /** Each approved analysis's gloss in the analysis language, folded; absent where it has none. */
  foldedGlosses: ReadonlyMap<string, string>;
}>;

/** An entry with its occurrences within a scope, of which it has at least one. */
export interface ScopedEntry {
  entry: ConcordanceEntry;
  /** The entry's occurrences within the scope, in canonical document order. */
  occurrences: readonly ConcordanceOccurrence[];
}

/** An entry as the concordance lists it, joined to the analyses within a scope. */
export interface ConcordanceRow {
  entry: ConcordanceEntry;
  occurrenceCountInScope: number;
  /** Occurrences within the scope whose token carries an approved analysis. */
  analyzedCount: number;
  /** How much of the form is analyzed within the scope. */
  status: ConcordanceStatus;
}

/** One analysis a form's occurrences are approved to, with how many of them it covers. */
export interface ConcordanceAnalysisTally {
  analysisId: string;
  /** Gloss in the analysis language asked for; `''` when the analysis has none there. */
  gloss: string;
  /** The lexicon sense the analysis's gloss resolves through, if any. */
  glossSenseRef?: SenseRef;
  count: number;
}

/** An occurrence's verse cut down to a line, with the form set apart from the text around it. */
export interface ContextLine {
  before: string;
  form: string;
  after: string;
  /** Whether verse text was cut from ahead of `before`. */
  clippedBefore: boolean;
  /** Whether verse text was cut from after `after`. */
  clippedAfter: boolean;
}

/**
 * How many UTF-16 code units of verse text a context line keeps on each side of the form, before
 * trimming back to the nearest word break.
 */
export const CONTEXT_RADIUS = 40;

/** Orders two verses of a book. */
function compareVerses(a: VersePlace, b: VersePlace): number {
  return a.chapter - b.chapter || a.verse - b.verse;
}

/**
 * The run of words that `book`'s segment `segment` covers, numbered as {@link indexBook} numbers
 * them. A verse's SID that names no segment stands for the segment where the verse begins, alone or
 * within a bridge.
 *
 * @returns The position of the segment's first word and the position just past its last;
 *   `undefined` when `book` holds no such segment.
 */
export function segmentWords(
  book: ReadonlyBook,
  segment: string,
): Readonly<{ start: number; end: number }> | undefined {
  let index = book.segments.findIndex((s) => s.id === segment);
  if (index === -1) {
    const verse = verseOfId(segment);
    index = book.segments.findIndex((s) => !s.heading && segmentContainsVerse(s, verse));
  }
  if (index === -1) return undefined;
  const wordsIn = (s: ReadonlyBook['segments'][number]) => s.tokens.filter(isWordToken).length;
  const start = book.segments.slice(0, index).reduce((sum, s) => sum + wordsIn(s), 0);
  return { start, end: start + wordsIn(book.segments[index]) };
}

/** Files every word of a tokenized book under the form it matches under. */
export function indexBook(book: Book): BookConcordance {
  const occurrencesByForm = new Map<string, ConcordanceOccurrence[]>();
  const spellingCountsByForm = new Map<string, Map<string, number>>();
  const sections: { start: VersePlace; end: VersePlace }[] = [];
  const sectionOfSegment = sectionNumbers(book.segments);
  let position = 0;
  book.segments.forEach((segment, index) => {
    const place = { chapter: segment.startRef.chapter, verse: segment.startRef.verse };
    const section = sectionOfSegment[index];
    if (!segment.heading) {
      if (section === sections.length) sections.push({ start: place, end: place });
      else sections[section].end = place;
    }
    segment.tokens.forEach((token) => {
      if (!isWordToken(token)) return;
      const form = normalizeSurfaceForm(token.surfaceText);
      const occurrences = occurrencesByForm.get(form) ?? [];
      occurrences.push({
        tokenRef: token.ref,
        book: segment.startRef.book,
        chapter: place.chapter,
        verse: place.verse,
        section,
        segment: segment.id,
        position,
        surfaceText: token.surfaceText,
        contextText: segment.baselineText,
        charStart: token.charStart,
        charEnd: token.charEnd,
      });
      position += 1;
      occurrencesByForm.set(form, occurrences);
      const spellingCounts = spellingCountsByForm.get(form) ?? new Map<string, number>();
      spellingCounts.set(token.surfaceText, (spellingCounts.get(token.surfaceText) ?? 0) + 1);
      spellingCountsByForm.set(form, spellingCounts);
    });
  });
  return {
    book: book.bookRef,
    textVersion: book.textVersion,
    occurrencesByForm,
    spellingCountsByForm,
    sections,
  };
}

/**
 * The index in {@link BookConcordance.sections} of each of a book's `segments`, in order. A heading
 * belongs to the section it opens, which is one past the last section when no verse text follows
 * the heading.
 */
export function sectionNumbers(segments: readonly Readonly<Pick<Segment, 'heading'>>[]): number[] {
  let opened = 0;
  /** Whether the next verse text opens a section: true before any verse text, and after a heading. */
  let opensSection = true;
  return segments.map((segment) => {
    if (segment.heading) {
      opensSection = true;
      return opened;
    }
    if (opensSection) {
      opened += 1;
      opensSection = false;
    }
    return opened - 1;
  });
}

/**
 * The index in `sections` of the section holding `place`. A verse that a mid-verse heading divides
 * belongs to the section that it opens in. A place in no section takes the last section starting
 * before it, or the first when every section starts after it. 0 when there are no sections.
 */
export function sectionAt(sections: readonly SectionRange[], place: VersePlace): number {
  const spanning = sections.findIndex(
    ({ start, end }) => compareVerses(start, place) <= 0 && compareVerses(place, end) <= 0,
  );
  if (spanning >= 0) return spanning;
  let found = 0;
  sections.forEach((section, index) => {
    if (compareVerses(section.start, place) <= 0) found = index;
  });
  return found;
}

/** Picks the spelling seen most often, a tie going to the one seen first. */
function mostFrequentSpelling(counts: ReadonlyMap<string, number>): string {
  let best = '';
  let bestCount = 0;
  counts.forEach((count, spelling) => {
    if (count > bestCount) {
      best = spelling;
      bestCount = count;
    }
  });
  return best;
}

/** Merges book indexes into one entry per form across all of them, in no particular order. */
function mergeEntries(books: Iterable<BookConcordance>): ConcordanceEntry[] {
  const inCanonOrder = [...books].sort(
    (a, b) => Canon.bookIdToNumber(a.book) - Canon.bookIdToNumber(b.book),
  );
  type MergedEntry = {
    occurrences: ConcordanceOccurrence[];
    spellingCounts: Map<string, number>;
  };
  const merged = new Map<string, MergedEntry>();
  const entryFor = (form: string): MergedEntry => {
    let entry = merged.get(form);
    if (!entry) {
      entry = { occurrences: [], spellingCounts: new Map() };
      merged.set(form, entry);
    }
    return entry;
  };
  inCanonOrder.forEach(({ occurrencesByForm, spellingCountsByForm }) => {
    occurrencesByForm.forEach((occurrences, form) => {
      const entry = entryFor(form);
      // Pushed one by one: a spread makes each occurrence a call argument, which a very frequent form overflows.
      occurrences.forEach((o) => entry.occurrences.push(o));
    });
    spellingCountsByForm.forEach((counts, form) => {
      const { spellingCounts } = entryFor(form);
      counts.forEach((count, spelling) =>
        spellingCounts.set(spelling, (spellingCounts.get(spelling) ?? 0) + count),
      );
    });
  });

  return [...merged].map(([form, { occurrences, spellingCounts }]): ConcordanceEntry => ({
    form,
    displayText: mostFrequentSpelling(spellingCounts),
    spellings: [...spellingCounts.keys()],
    occurrences,
  }));
}

/** Orders two entries by `collator` on their display spelling, then by form. */
function compareCollated(collator: Collator, a: ConcordanceEntry, b: ConcordanceEntry): number {
  return collator.compare(a.displayText, b.displayText) || (a.form < b.form ? -1 : 1);
}

/** Orders two occurrences by where they sit in the text. */
function compareOccurrences(a: ConcordanceOccurrence, b: ConcordanceOccurrence): number {
  return Canon.bookIdToNumber(a.book) - Canon.bookIdToNumber(b.book) || a.position - b.position;
}

/**
 * Orders two scoped entries by `sort` alone: counts descending, so the most frequent lead; first
 * occurrences in text order; forms by `collator`.
 */
function compareBySortKey(
  sort: ConcordanceSort,
  collator: Collator,
  a: ScopedEntry,
  b: ScopedEntry,
): number {
  switch (sort) {
    case 'occurrenceCount':
      return b.entry.occurrences.length - a.entry.occurrences.length;
    case 'occurrenceCountInScope':
      return b.occurrences.length - a.occurrences.length;
    case 'firstOccurrence':
      return compareOccurrences(a.occurrences[0], b.occurrences[0]);
    case 'form':
      return compareCollated(collator, a.entry, b.entry);
    // no default
  }
}

/**
 * Whether `occurrence` falls within the part of its book that `scope` covers, matching a section
 * scope against the section numbered `section`.
 */
function inScope(
  scope: Exclude<ListScope, Readonly<{ kind: 'text' | 'book' }>>,
  section: number,
  occurrence: ConcordanceOccurrence,
): boolean {
  if (scope.kind === 'section') return occurrence.section === section;
  if (scope.kind === 'segment')
    return occurrence.position >= scope.start && occurrence.position < scope.end;
  return occurrence.chapter === scope.chapter;
}

/**
 * How many scoped orders a list keeps, so that a reader moving verse by verse cannot grow the kept
 * orders without bound.
 */
export const KEPT_ORDERS = 8;

/**
 * A concordance's entries, most-occurring first, ties ordered by `collator` on their display
 * spelling and then by form, so the order is total and stable. A slice near the top skips ordering
 * the long tail of rare forms. {@link ConcordanceEntryList.inOrder} serves them within a scope and
 * in other orders too.
 */
export class ConcordanceEntryList {
  private readonly entries: ConcordanceEntry[];

  private readonly collator: Collator;

  /** Where each run of equally frequent entries starts, ascending. */
  private readonly runStarts: number[] = [];

  /** The starts of the runs already in collated order. */
  private readonly collatedRuns = new Set<number>();

  private readonly byForm: ReadonlyMap<string, ConcordanceEntry>;

  private readonly byBook: ReadonlyMap<string, BookConcordance>;

  /** The scoped entries in each order asked for lately, keyed by {@link orderKey}, oldest first. */
  private readonly ordered = new Map<string, readonly ScopedEntry[]>();

  constructor(books: Iterable<BookConcordance>, collator: Collator) {
    this.collator = collator;
    const bookList = [...books];
    this.byBook = new Map(bookList.map((book) => [book.book, book]));
    this.entries = mergeEntries(bookList).sort(
      (a, b) => b.occurrences.length - a.occurrences.length,
    );
    this.byForm = new Map(this.entries.map((entry) => [entry.form, entry]));
    this.entries.forEach((entry, index) => {
      if (index === 0 || this.entries[index - 1].occurrences.length !== entry.occurrences.length)
        this.runStarts.push(index);
    });
  }

  get length(): number {
    return this.entries.length;
  }

  /** The normalized form of every entry, in no particular order. */
  get forms(): string[] {
    return [...this.byForm.keys()];
  }

  /** The entry of the normalized `form` with its occurrences in `scope`, if it has any there. */
  findInScope(form: string, scope: ListScope): ScopedEntry | undefined {
    const entry = this.byForm.get(form);
    if (!entry) return undefined;
    if (scope.kind === 'text') return { entry, occurrences: entry.occurrences };
    const book = this.byBook.get(scope.book);
    const inBook = book?.occurrencesByForm.get(form);
    if (!book || !inBook) return undefined;
    if (scope.kind === 'book') return { entry, occurrences: inBook };
    const section =
      scope.kind === 'section' ? (scope.section ?? sectionAt(book.sections, scope)) : -1;
    const occurrences = inBook.filter((o) => inScope(scope, section, o));
    return occurrences.length > 0 ? { entry, occurrences } : undefined;
  }

  /** The sections of `book`, empty for a book the list does not hold. */
  sectionsOf(book: string): readonly SectionRange[] {
    return this.byBook.get(book)?.sections ?? [];
  }

  /**
   * The entries from `start` up to, not including, `end`.
   *
   * @param start - Non-negative.
   * @param end - Non-negative. Past the length, the slice stops after the last entry.
   */
  slice(start: number, end: number): readonly ConcordanceEntry[] {
    const to = Math.min(this.entries.length, end);
    for (let run = this.runAt(start); run < this.runStarts.length; run += 1) {
      const runStart = this.runStarts[run];
      if (runStart >= to) break;
      this.collateRun(run);
    }
    return this.entries.slice(start, to);
  }

  /**
   * A page of the entries with an occurrence in `order`'s scope, sorted by `order`, along with how
   * many entries the scope holds. The whole text's default order collates only the runs that the
   * page takes; any other order sorts the whole scope.
   *
   * @param order - The sort and the scope that the page is taken from.
   * @param offset - Non-negative.
   * @param count - Non-negative.
   */
  page(
    order: ListOrder,
    offset: number,
    count: number,
  ): Readonly<{ total: number; entries: readonly ScopedEntry[] }> {
    if (order.scope.kind === 'text' && order.sort === 'occurrenceCount' && !order.reversed)
      return {
        total: this.entries.length,
        entries: this.slice(offset, offset + count).map((entry) => ({
          entry,
          occurrences: entry.occurrences,
        })),
      };
    const ordered = this.inOrder(order);
    return { total: ordered.length, entries: ordered.slice(offset, offset + count) };
  }

  /**
   * Every entry with an occurrence in `order`'s scope, in `order`. The list keeps the last few
   * orders asked for, so that the pages of one listing sort once.
   */
  inOrder(order: ListOrder): readonly ScopedEntry[] {
    const key = orderKey(order);
    const kept = this.ordered.get(key);
    if (kept) return kept;
    const { sort, scope } = order;
    const direction = order.reversed ? -1 : 1;
    const entries = this.scoped(scope).sort(
      (a, b) =>
        direction * compareBySortKey(sort, this.collator, a, b) ||
        compareCollated(this.collator, a.entry, b.entry),
    );
    this.ordered.set(key, entries);
    if (this.ordered.size > KEPT_ORDERS) {
      const [oldest] = this.ordered.keys();
      this.ordered.delete(oldest);
    }
    return entries;
  }

  /** Every entry with an occurrence in `scope`, in no particular order. */
  private scoped(scope: ListScope): ScopedEntry[] {
    if (scope.kind === 'text')
      return this.entries.map((entry) => ({ entry, occurrences: entry.occurrences }));
    const scoped: ScopedEntry[] = [];
    this.byBook.get(scope.book)?.occurrencesByForm.forEach((_, form) => {
      const found = this.findInScope(form, scope);
      if (found) scoped.push(found);
    });
    return scoped;
  }

  /** The index in {@link runStarts} of the run holding entry `index`. */
  private runAt(index: number): number {
    let low = 0;
    let high = this.runStarts.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (this.runStarts[mid] <= index) low = mid;
      else high = mid - 1;
    }
    return low;
  }

  private collateRun(run: number): void {
    const runStart = this.runStarts[run];
    if (this.collatedRuns.has(runStart)) return;
    this.collatedRuns.add(runStart);
    const runEnd = this.runStarts[run + 1] ?? this.entries.length;
    this.entries
      .slice(runStart, runEnd)
      .sort((a, b) => compareCollated(this.collator, a, b))
      .forEach((entry, offset) => {
        this.entries[runStart + offset] = entry;
      });
  }
}

/** A key that tells orders apart. */
function orderKey({ sort, reversed, scope }: ListOrder): string {
  return JSON.stringify([sort, Boolean(reversed), scope]);
}

/**
 * Merges book indexes into one entry per form across all of them, whatever order the books arrive
 * in.
 *
 * @returns Entries in {@link ConcordanceEntryList}'s order.
 */
export function buildConcordanceEntries(
  books: Iterable<BookConcordance>,
  collator: Collator,
): readonly ConcordanceEntry[] {
  const list = new ConcordanceEntryList(books, collator);
  return list.slice(0, list.length);
}

/**
 * The analysis that an occurrence of `form` is approved to. It is `undefined` where the occurrence
 * has no approval, or where its approval names a different word, as can happen after the text of a
 * book the editor has not loaded changes.
 */
export function approvedAnalysisOf(
  approved: ApprovalsByForm,
  form: string,
  occurrence: ConcordanceOccurrence,
): string | undefined {
  return approved[form]?.[occurrence.tokenRef];
}

/** The token refs of each array of occurrences, gathered once per array. */
const tokenRefsByOccurrences = new WeakMap<readonly ConcordanceOccurrence[], ReadonlySet<string>>();

/** The token refs of `occurrences`, gathered once per array. */
function tokenRefsOf(occurrences: readonly ConcordanceOccurrence[]): ReadonlySet<string> {
  let tokenRefs = tokenRefsByOccurrences.get(occurrences);
  if (!tokenRefs) {
    tokenRefs = new Set(occurrences.map(({ tokenRef }) => tokenRef));
    tokenRefsByOccurrences.set(occurrences, tokenRefs);
  }
  return tokenRefs;
}

/** How many of `occurrences` of `form` carry an approval, as {@link approvedAnalysisOf} finds them. */
function countApproved(
  approved: ApprovalsByForm,
  form: string,
  occurrences: readonly ConcordanceOccurrence[],
): number {
  const approvals = approved[form];
  if (!approvals) return 0;
  const approvedRefs = Object.keys(approvals);
  if (occurrences.length <= approvedRefs.length)
    return occurrences.filter(({ tokenRef }) => Object.hasOwn(approvals, tokenRef)).length;
  // Walks the form's approvals rather than its occurrences: a frequent form has far fewer.
  const tokenRefs = tokenRefsOf(occurrences);
  return approvedRefs.filter((tokenRef) => tokenRefs.has(tokenRef)).length;
}

/** How much of `occurrences` is analyzed, given how many of them carry an approval. */
function statusOf(
  occurrences: readonly ConcordanceOccurrence[],
  analyzedCount: number,
): ConcordanceStatus {
  if (analyzedCount === 0) return 'unanalyzed';
  return analyzedCount === occurrences.length ? 'analyzed' : 'partlyAnalyzed';
}

/** Joins each scoped entry to the approved analyses, keeping the entries' order. */
export function deriveConcordanceRows(
  entries: readonly ScopedEntry[],
  approved: ApprovalsByForm,
): readonly ConcordanceRow[] {
  return entries.map(({ entry, occurrences }) => {
    const analyzedCount = countApproved(approved, entry.form, occurrences);
    return {
      entry,
      occurrenceCountInScope: occurrences.length,
      analyzedCount,
      status: statusOf(occurrences, analyzedCount),
    };
  });
}

/**
 * Builds the {@link GlossIndex} of `approved` from `analyses`, the analyses that `approved` names.
 * An analysis with no gloss in `analysisLanguage` is left out of the index.
 */
export function buildGlossIndex(
  approved: ApprovalsByForm,
  analyses: readonly TokenAnalysis[],
  analysisLanguage: string,
): GlossIndex {
  const foldedGlosses = new Map<string, string>();
  analyses.forEach((analysis) => {
    const gloss = multiStringText(analysis.gloss, analysisLanguage);
    if (gloss) foldedGlosses.set(analysis.id, foldSearchFields([gloss]));
  });
  return { approved, foldedGlosses };
}

/** The folded spellings of each entry, folded once per entry. */
const foldedSpellingsByEntry = new WeakMap<ConcordanceEntry, string>();

function foldedSpellingsOf(entry: ConcordanceEntry): string {
  let folded = foldedSpellingsByEntry.get(entry);
  if (folded === undefined) {
    folded = foldSearchFields(entry.spellings);
    foldedSpellingsByEntry.set(entry, folded);
  }
  return folded;
}

/**
 * The scoped entries that `search` matches, in their order. A query that folds to nothing matches
 * every entry. Calls `glossIndex` only for a gloss search whose query folds to something.
 */
export async function searchConcordanceEntries(
  entries: readonly ScopedEntry[],
  search: ConcordanceSearch,
  glossIndex: () => Promise<GlossIndex>,
): Promise<readonly ScopedEntry[]> {
  const query = foldSearchQuery(search.text);
  if (!query) return entries;
  if (search.field === 'surfaceForm')
    return entries.filter(({ entry }) => foldedSpellingsOf(entry).includes(query));
  const { approved, foldedGlosses } = await glossIndex();
  const matching = new Set<string>();
  foldedGlosses.forEach((gloss, analysisId) => {
    if (gloss.includes(query)) matching.add(analysisId);
  });
  if (matching.size === 0) return [];
  return entries.filter(({ entry, occurrences }) => {
    const approvals = approved[entry.form];
    if (!approvals) return false;
    const tokenRefs = tokenRefsOf(occurrences);
    return Object.entries(approvals).some(
      ([tokenRef, analysisId]) => matching.has(analysisId) && tokenRefs.has(tokenRef),
    );
  });
}

/**
 * The scoped entries that `filters` keeps, in their order. Approvals are looked up only when
 * `filters` narrows by status, and only for the forms that its other fields keep.
 */
export async function filterConcordanceEntries(
  entries: readonly ScopedEntry[],
  filters: ConcordanceFilters,
  findApprovalsByForm: (normalizedForms: string[]) => Promise<ApprovalsByForm>,
): Promise<readonly ScopedEntry[]> {
  const { statuses } = filters;
  const min = filters.minOccurrences ?? 0;
  const max = filters.maxOccurrences ?? Infinity;
  const kept = entries.filter(
    ({ occurrences }) => occurrences.length >= min && occurrences.length <= max,
  );
  if (!statuses?.length) return kept;
  const approved = await findApprovalsByForm(kept.map(({ entry }) => entry.form));
  return kept.filter(({ entry, occurrences }) =>
    statuses.includes(statusOf(occurrences, countApproved(approved, entry.form, occurrences))),
  );
}

/**
 * Counts how many of `occurrences` of `form` each approved analysis covers, glossed in
 * `analysisLanguage`.
 *
 * @returns One tally per analysis, the most-used first and ties in order of first use.
 */
export function tallyAnalyses(
  form: string,
  occurrences: readonly ConcordanceOccurrence[],
  approved: ApprovalsByForm,
  analysesById: ReadonlyMap<string, TokenAnalysis>,
  analysisLanguage: string,
): readonly ConcordanceAnalysisTally[] {
  const counts = new Map<string, number>();
  occurrences.forEach((o) => {
    const analysisId = approvedAnalysisOf(approved, form, o);
    if (analysisId !== undefined) counts.set(analysisId, (counts.get(analysisId) ?? 0) + 1);
  });
  return [...counts]
    .map(([analysisId, count]) => {
      const analysis = analysesById.get(analysisId);
      return {
        analysisId,
        gloss: multiStringText(analysis?.gloss, analysisLanguage),
        glossSenseRef: analysis?.glossSenseRef,
        count,
      };
    })
    .sort((a, b) => b.count - a.count);
}

/**
 * Whether `index` falls between the halves of a surrogate pair, where a cut would split a
 * character.
 */
function splitsSurrogatePair(text: string, index: number): boolean {
  const code = text.charCodeAt(index);
  return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * Cuts an occurrence's verse down to the form and up to {@link CONTEXT_RADIUS} code units either
 * side, trimming a cut that lands inside a word back to a word break where the text has one within
 * reach so no partial word shows at an edge.
 */
export function contextLine(occurrence: ConcordanceOccurrence): ContextLine {
  const { contextText: text, charStart, charEnd } = occurrence;

  let from = Math.max(0, charStart - CONTEXT_RADIUS);
  const clippedBefore = from > 0;
  if (clippedBefore && !/\s/.test(text.charAt(from - 1))) {
    const lead = text.slice(from, charStart);
    const wordBreak = lead.search(/\s/);
    if (wordBreak >= 0) from += wordBreak + 1;
    else if (splitsSurrogatePair(text, from)) from += 1;
  }

  let to = Math.min(text.length, charEnd + CONTEXT_RADIUS);
  const clippedAfter = to < text.length;
  if (clippedAfter && !/\s/.test(text.charAt(to))) {
    const tail = text.slice(charEnd, to);
    const wordBreak = tail.search(/\s\S*$/);
    if (wordBreak >= 0) to = charEnd + wordBreak;
    else if (splitsSurrogatePair(text, to)) to -= 1;
  }

  return {
    before: text.slice(from, charStart).trimStart(),
    form: text.slice(charStart, charEnd),
    after: text.slice(charEnd, to).trimEnd(),
    clippedBefore,
    clippedAfter,
  };
}
