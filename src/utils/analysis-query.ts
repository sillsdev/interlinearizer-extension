import { Canon } from '@sillsdev/scripture';
import type {
  Confidence,
  MorphemeAnalysis,
  MultiString,
  ReadonlySegment,
  SenseRef,
  TextAnalysis,
  TokenAnalysis,
  TokenAnalysisLink,
} from 'interlinearizer';
import type { Collator } from 'platform-bible-utils';
import type { TokenAnalysisSummary } from '../types/analysis-repository';
import { bookOfRef } from './analysis-book';
import { normalizeSurfaceForm } from './analysis-identity';
import { multiStringText } from './multi-string';
import { foldForSearch } from './search-fold';
import { firstVerseNumber } from './verse-ref';

/** The values every row is derived relative to. */
export interface CatalogScope {
  /** BCP 47 tag whose gloss each row displays. */
  analysisLanguage: string;
  /** Book code the per-book usage count is taken against. */
  currentBook: string;
  /**
   * Where headings sit, by heading segment id. A heading absent from it has its usages follow all
   * of its verse's text.
   */
  headingPlacements?: ReadonlyMap<string, HeadingPlacement>;
}

/** Where a heading sits in its book, for ordering its usages among its verse's text. */
export interface HeadingPlacement {
  /** Offset in the owning verse's text at which the heading sits, in UTF-16 code units. */
  charIndex: number;
  /** Position of the heading's segment in its book, ordering headings that share an offset. */
  order: number;
}

/**
 * One distinct token analysis, with the totals the catalog narrows, orders and offers filters by.
 * It lists no places beyond the first, so it costs the same however much the analysis is used.
 */
export interface CatalogEntry {
  analysisId: string;
  surfaceText: string;
  /** `surfaceText` normalized as the text's word forms are, for finding it in the text. */
  form: string;
  /**
   * Gloss in the scope's analysis language; `''` when the analysis has none, blank counting as
   * none.
   */
  gloss: string;
  /** Every gloss the analysis carries, the scope's analysis language among them. */
  glosses?: MultiString;
  /** Lexicon sense the whole analysis resolves to. */
  glossSenseRef?: SenseRef;
  morphemes: readonly MorphemeAnalysis[];
  /** Whether `morphemes` were split from a different spelling than `surfaceText`. */
  morphemesStale?: boolean;
  pos?: string;
  /** Morphosyntactic features, each feature name mapped to the analysis's value for it. */
  features?: Readonly<Record<string, string>>;
  confidence?: Confidence;
  /** Places in the whole draft where the analysis is applied. */
  usageCount: number;
  /** Places in the scope's book where the analysis is applied. */
  usageCountInBook: number;
  /** The first place the analysis is applied, in document order. */
  firstUsage?: CatalogUsage;
  /**
   * How many places the analysis went stale at. Counted toward no usage count, a stale place not
   * being one where the analysis applies.
   */
  staleCount: number;
  /** Books the analysis is stale in. */
  staleBooks: readonly string[];
  /** Books the analysis is used or stale in. */
  books: ReadonlySet<string>;
  /** Everything a search query is matched against, folded. */
  searchText: string;
}

/** A {@link CatalogEntry}, with every place the analysis is applied or stale at. */
export interface CatalogRow extends CatalogEntry {
  /** Every place the analysis is applied, in document order. */
  usages: readonly CatalogUsage[];
  /** Every place the analysis was applied until the text there changed under it, in document order. */
  staleLocations: readonly CatalogUsage[];
}

/** How the rows are ordered. */
export type CatalogSort =
  'usageCount' | 'usageCountInBook' | 'surfaceText' | 'gloss' | 'firstUsage';

/** The sorts that order rows by their usages, so they tie every row that has none. */
export const USAGE_SORTS: ReadonlySet<CatalogSort> = new Set([
  'usageCount',
  'usageCountInBook',
  'firstUsage',
]);

/**
 * Which rows are kept. An absent filter is inactive, as is an empty selection. A selection of a
 * field an analysis holds one value of accepts `undefined` as the choice for rows carrying no value
 * for it, so each such field can be filtered for what it lacks as well as for what it carries.
 */
export interface CatalogFilters {
  /**
   * Keeps rows used or stale in at least one of these books. A row neither used nor stale anywhere
   * sits in no book, so an active selection drops every such row.
   */
  books?: readonly string[];
  /** Keeps rows carrying one of these parts of speech. */
  pos?: readonly (string | undefined)[];
  /** Keeps rows carrying one of these confidence levels. */
  confidence?: readonly (Confidence | undefined)[];
  /** Keeps rows matching every named feature, each against its own accepted values. */
  features?: Readonly<Record<string, readonly (string | undefined)[]>>;
  /**
   * Keeps only rows neither used nor stale anywhere. Those sit in no book, so a book selection
   * alongside keeps none.
   */
  zeroUsages?: boolean;
  /** Keeps only rows with a stale location, in one of the selected books where `books` is active. */
  stale?: boolean;
  /**
   * Keeps only rows whose form {@link CatalogQuery.isFormInText} says the text lacks, and none while
   * the text is unread.
   */
  notInText?: boolean;
  /** Keeps rows according to whether they carry a gloss in the scope's analysis language. */
  gloss?: 'has' | 'lacks';
  /** Keeps rows according to whether they carry a morpheme breakdown. */
  morphemes?: 'has' | 'lacks';
}

/** The filters set by a single toggle rather than by a selection of values. */
export const TOGGLE_FILTER_KEYS = [
  'zeroUsages',
  'stale',
  'notInText',
  'gloss',
  'morphemes',
] as const satisfies readonly (keyof CatalogFilters)[];

/** How the caller narrows and orders the rows. */
export interface CatalogQuery {
  /**
   * Matched as a plain substring against each row's folded text, ignoring surrounding whitespace;
   * `''` matches everything, as does anything the fold empties — a query of combining marks alone
   * leaves the list at its full width rather than emptying it.
   */
  search: string;
  sort: CatalogSort;
  /**
   * Reverses the order that {@link CatalogQuery.sort} sets, leaving the rows that it ties in order.
   * A gloss sort still lists the rows with no gloss in the scope's language last.
   */
  reversed?: boolean;
  filters: CatalogFilters;
  /** Collates surface forms, so ordering follows the source language rather than code points. */
  surfaceCollator: Collator;
  /** Collates glosses, so ordering follows the analysis language rather than code points. */
  glossCollator: Collator;
  /**
   * The gloss in the scope's analysis language of the lexicon sense that `ref` names, `''` when
   * none is known. A row with no gloss of its own sorts by its sense's gloss, the gloss it
   * displays. Absent, such a row sorts as one with no gloss.
   */
  senseGloss?: (ref: SenseRef) => string;
  /**
   * Whether the source text holds a normalized word form, `undefined` until every book has been
   * read. Absent, the text counts as unread.
   */
  isFormInText?: (form: string) => boolean | undefined;
}

/**
 * One place in the text an analysis is linked at, read off the token ref and the scope's heading
 * placements — the catalog never resolves the token itself.
 */
export interface CatalogUsage {
  tokenRef: string;
  book: string;
  chapter: number;
  verse: number;
  /** Zero-based UTF-16 offset of the token within its segment's baseline text. */
  charStart: number;
  /** Present when the token lies in a heading, which is filed under the verse it falls within. */
  inHeading?: true;
  /** Where the scope places the heading the token lies in. */
  headingPlacement?: HeadingPlacement;
}

/**
 * Maps each heading among a book's segments, taken in document order, to where it sits, for a
 * {@link CatalogScope} to order heading usages by.
 */
export function placeHeadings(
  segments: readonly ReadonlySegment[],
): ReadonlyMap<string, HeadingPlacement> {
  const placements = new Map<string, HeadingPlacement>();
  segments.forEach((segment, order) => {
    if (!segment.heading) return;
    /* v8 ignore next -- a heading segment always carries its place in the verse */
    placements.set(segment.id, { charIndex: segment.startRef.charIndex ?? 0, order });
  });
  return placements;
}

/** A mark that a sid may carry beside its chapter or verse number, as the scripture library accepts. */
const RIGHT_TO_LEFT_MARK = '\u200F';

/**
 * Reads the location a token ref names. A ref is a segment id plus the token's character offset
 * (`"GEN 1:1:0"`, or `"GEN 1:1/s1:0"` in a heading), so all but a heading's place within its verse
 * is recoverable from the string. The SID's verse portion is verbatim USJ, so a bridged verse
 * resolves to the first verse it names.
 *
 * Every part is taken as the tokenizer wrote it rather than validated: a ref reaching here names a
 * token of a tokenized book, never anything a user typed.
 */
export function parseUsage(
  tokenRef: string,
  headingPlacements: ReadonlyMap<string, HeadingPlacement> | undefined,
): CatalogUsage {
  const [chapterPart, versePart, charPart] = tokenRef
    .slice(tokenRef.indexOf(' ') + 1)
    .replaceAll(RIGHT_TO_LEFT_MARK, '')
    .split(':');
  const inHeading = versePart.includes('/');
  const headingPlacement = inHeading
    ? headingPlacements?.get(tokenRef.slice(0, tokenRef.lastIndexOf(':')))
    : undefined;
  return {
    tokenRef,
    book: bookOfRef(tokenRef),
    chapter: Number(chapterPart),
    /* v8 ignore next -- a sid whose verse portion starts with no digit cannot reach a token ref */
    verse: firstVerseNumber(versePart) ?? 0,
    charStart: Number(charPart),
    ...(inHeading && { inHeading: true }),
    ...(headingPlacement && { headingPlacement }),
  };
}

/** Sorts after every verse offset and segment position a book can hold. */
const UNPLACED = Number.MAX_SAFE_INTEGER;

function offsetInVerse(usage: CatalogUsage): number {
  if (!usage.inHeading) return usage.charStart;
  return usage.headingPlacement?.charIndex ?? UNPLACED;
}

/**
 * Orders two usages by document position, taking books in canonical rather than alphabetical order.
 * A heading the scope places sits at its offset in its verse, ahead of the text starting there. An
 * unplaced heading's usages follow all of its verse's text, and those of several unplaced headings
 * under one verse are ordered by offset. Usages left tied, such as those at one offset of verses
 * `1a` and `1b`, are ordered ordinally by ref.
 *
 * Total over the refs a tokenized book produces, whose parts are all present and whose book code is
 * canonical. A code outside the canon has no number to be placed by and would lead the list rather
 * than trail it.
 */
export function compareDocumentOrder(a: CatalogUsage, b: CatalogUsage): number {
  return (
    Canon.bookIdToNumber(a.book) - Canon.bookIdToNumber(b.book) ||
    a.chapter - b.chapter ||
    a.verse - b.verse ||
    offsetInVerse(a) - offsetInVerse(b) ||
    Number(!a.inHeading) - Number(!b.inHeading) ||
    (a.headingPlacement?.order ?? UNPLACED) - (b.headingPlacement?.order ?? UNPLACED) ||
    a.charStart - b.charStart ||
    (a.tokenRef < b.tokenRef ? -1 : Number(a.tokenRef > b.tokenRef))
  );
}

/**
 * Files the places each analysis's links of `status` name under its id, each list in document
 * order.
 *
 * A token counts once however many links carry it to the same analysis, so a duplicate approval
 * leaves a row's count equal to the analysis's frequency in the suggestion pool, which counts the
 * tokens an approval sits on rather than the approvals themselves. The two part company only over a
 * token approved to two analyses at once: both rows count it, while the pool credits one. No write
 * path builds that state, so it arrives only in imported or hand-edited data, and no later write
 * repairs it.
 */
function groupLocationsByAnalysisId(
  links: readonly TokenAnalysisLink[],
  status: 'approved' | 'stale',
  headingPlacements: ReadonlyMap<string, HeadingPlacement> | undefined,
): ReadonlyMap<string, CatalogUsage[]> {
  const byId = links.reduce((acc, l) => {
    if (l.status !== status) return acc;
    const usages = acc.get(l.analysisId) ?? new Map<string, CatalogUsage>();
    usages.set(l.token.tokenRef, parseUsage(l.token.tokenRef, headingPlacements));
    return acc.set(l.analysisId, usages);
  }, new Map<string, Map<string, CatalogUsage>>());
  return new Map(
    [...byId].map(([id, usages]) => [id, [...usages.values()].sort(compareDocumentOrder)]),
  );
}

/** Separates the fields a match may not span, and so the one character no field may hold. */
const FIELD_SEPARATOR = '\n';

/**
 * Reads a line ending as the ordinary space it stands for between words, taking every line and
 * paragraph break Unicode defines, so a field arriving from another format reads as a typed one
 * does.
 */
function collapseLineEndings(text: string): string {
  return text.replace(/\r\n?|[\n\v\f\u0085\u2028\u2029]/g, ' ');
}

/**
 * The folded text each analysis is searched by, held against the record it was folded from, so a
 * write re-folds the one analysis it replaced. A record edited in place keeps its old fold, so
 * callers must replace a record rather than edit it. Nothing enforces this.
 */
const searchTextByAnalysis = new WeakMap<TokenAnalysis, string>();

/**
 * Assembles the folded text a search matches an analysis by, drawing on its forms and on every
 * gloss it carries whatever the language, so a gloss stays findable in a language the project does
 * not declare. No match spans two of the assembled fields: a line ending inside a field contributes
 * a space, so the separator between fields is the only one in the text.
 */
function buildSearchText(ta: TokenAnalysis): string {
  const cached = searchTextByAnalysis.get(ta);
  if (cached !== undefined) return cached;

  const morphemeText = (ta.morphemes ?? []).flatMap((m) => [
    m.form,
    ...Object.values(m.gloss ?? {}),
  ]);
  const searchText = foldForSearch(
    [ta.surfaceText, ...Object.values(ta.gloss ?? {}), ...morphemeText]
      .map(collapseLineEndings)
      .join(FIELD_SEPARATOR),
  );
  searchTextByAnalysis.set(ta, searchText);
  return searchText;
}

/**
 * Derives one row per distinct token analysis. Nothing here reads the tokenized text beyond where
 * the scope places headings, so the catalog reports what was recorded rather than whether the text
 * a usage points at still says the same thing.
 */
export function buildCatalogRows(
  analysis: Pick<TextAnalysis, 'tokenAnalyses' | 'tokenAnalysisLinks'>,
  scope: CatalogScope,
): readonly CatalogRow[] {
  const usagesByAnalysisId = groupLocationsByAnalysisId(
    analysis.tokenAnalysisLinks,
    'approved',
    scope.headingPlacements,
  );
  const staleByAnalysisId = groupLocationsByAnalysisId(
    analysis.tokenAnalysisLinks,
    'stale',
    scope.headingPlacements,
  );

  return analysis.tokenAnalyses.map((ta) => {
    const usages = usagesByAnalysisId.get(ta.id) ?? [];
    const staleLocations = staleByAnalysisId.get(ta.id) ?? [];
    return {
      ...payloadFields(ta, scope),
      usageCount: usages.length,
      usageCountInBook: usages.filter((u) => u.book === scope.currentBook).length,
      ...(usages[0] && { firstUsage: usages[0] }),
      staleCount: staleLocations.length,
      staleBooks: [...new Set(staleLocations.map((u) => u.book))],
      books: new Set([...usages, ...staleLocations].map((u) => u.book)),
      usages,
      staleLocations,
    };
  });
}

/** The fields of a catalog entry that the analysis itself carries, apart from where it is used. */
function payloadFields(ta: TokenAnalysis, scope: CatalogScope) {
  return {
    analysisId: ta.id,
    surfaceText: ta.surfaceText,
    form: normalizeSurfaceForm(ta.surfaceText),
    gloss: multiStringText(ta.gloss, scope.analysisLanguage),
    glosses: ta.gloss,
    glossSenseRef: ta.glossSenseRef,
    morphemes: ta.morphemes ?? [],
    morphemesStale: ta.morphemesStale,
    pos: ta.pos,
    features: ta.features,
    confidence: ta.confidence,
    searchText: buildSearchText(ta),
  };
}

/** Adds up a count kept per book. */
function sumOf(countsByBook: Readonly<Record<string, number>>): number {
  return Object.values(countsByBook).reduce((total, count) => total + count, 0);
}

/**
 * Places the tokens that `tokenRefs` name, in document order, their headings placed as the scope
 * places them.
 */
export function placeUsages(tokenRefs: readonly string[], scope: CatalogScope): CatalogUsage[] {
  return tokenRefs
    .map((tokenRef) => parseUsage(tokenRef, scope.headingPlacements))
    .sort(compareDocumentOrder);
}

/**
 * The first of the places that `tokenRefs` name, which must be in document order but for where
 * headings sit in their verses.
 */
function firstPlace(
  tokenRefs: readonly string[],
  headingPlacements: CatalogScope['headingPlacements'],
): CatalogUsage | undefined {
  if (tokenRefs.length === 0) return undefined;
  let first = parseUsage(tokenRefs[0], headingPlacements);
  // Only headings move within their verse once placed, so the first place is in the first verse.
  for (let i = 1; i < tokenRefs.length; i += 1) {
    const next = parseUsage(tokenRefs[i], headingPlacements);
    if (next.book !== first.book || next.chapter !== first.chapter || next.verse !== first.verse)
      break;
    if (compareDocumentOrder(next, first) < 0) first = next;
  }
  return first;
}

/** An entry kept against its summary, with what it was derived relative to. */
type KeptEntry = Readonly<{
  entry: CatalogEntry;
  analysisLanguage: string;
  currentBook: string;
  /** Whether where the scope places headings can change the entry's first usage. */
  placesHeadings: boolean;
}>;

/**
 * Each summary's entry, kept so that a summary shared between calls is derived again only for
 * another scope.
 */
const keptEntries = new WeakMap<TokenAnalysisSummary, KeptEntry>();

/** Whether a heading's token is among the first verse's approvals, so placing it may reorder them. */
function headingInFirstVerse(firstApprovals: readonly string[]): boolean {
  const first = firstPlace(firstApprovals, undefined);
  return firstApprovals.some((tokenRef) => {
    const usage = parseUsage(tokenRef, undefined);
    return (
      usage.inHeading &&
      usage.book === first?.book &&
      usage.chapter === first.chapter &&
      usage.verse === first.verse
    );
  });
}

function entryOf(summary: TokenAnalysisSummary, scope: CatalogScope): CatalogEntry {
  const kept = keptEntries.get(summary);
  if (
    kept &&
    !kept.placesHeadings &&
    kept.analysisLanguage === scope.analysisLanguage &&
    kept.currentBook === scope.currentBook
  )
    return kept.entry;
  const { analysis, approvalsByBook, staleByBook, firstApprovals } = summary;
  const firstUsage = firstPlace(firstApprovals, scope.headingPlacements);
  const entry: CatalogEntry = {
    ...payloadFields(analysis, scope),
    usageCount: sumOf(approvalsByBook),
    usageCountInBook: approvalsByBook[scope.currentBook] ?? 0,
    ...(firstUsage && { firstUsage }),
    staleCount: sumOf(staleByBook),
    staleBooks: Object.keys(staleByBook),
    books: new Set([...Object.keys(approvalsByBook), ...Object.keys(staleByBook)]),
  };
  keptEntries.set(summary, {
    entry,
    analysisLanguage: scope.analysisLanguage,
    currentBook: scope.currentBook,
    placesHeadings: headingInFirstVerse(firstApprovals),
  });
  return entry;
}

/**
 * Derives one entry per summarized token analysis, as {@link buildCatalogRows} derives its rows but
 * from the totals a repository keeps rather than from every link. Entries are kept against their
 * summaries, so a summary must not change once passed.
 */
export function buildCatalogEntries(
  summaries: readonly TokenAnalysisSummary[],
  scope: CatalogScope,
): readonly CatalogEntry[] {
  return summaries.map((summary) => entryOf(summary, scope));
}

/** Orders two rows by where each is first applied, an unused analysis coming after every used one. */
function compareFirstUsage(a: CatalogEntry, b: CatalogEntry): number {
  if (!a.firstUsage) return b.firstUsage ? 1 : 0;
  if (!b.firstUsage) return -1;
  return compareDocumentOrder(a.firstUsage, b.firstUsage);
}

/** The gloss a row displays: its own, else its sense's when `query` can read that. */
function displayedGloss(row: CatalogEntry, query: CatalogQuery): string {
  if (row.gloss || !row.glossSenseRef) return row.gloss;
  return query.senseGloss?.(row.glossSenseRef) ?? '';
}

/** Orders a row that displays no gloss after one that displays one. */
function compareGlossPresence(a: CatalogEntry, b: CatalogEntry, query: CatalogQuery): number {
  return Number(!displayedGloss(a, query)) - Number(!displayedGloss(b, query));
}

/**
 * Orders two rows by the gloss each displays, a row displaying none coming after every one that
 * displays one.
 */
function compareGloss(a: CatalogEntry, b: CatalogEntry, query: CatalogQuery): number {
  return (
    compareGlossPresence(a, b, query) ||
    query.glossCollator.compare(displayedGloss(a, query), displayedGloss(b, query))
  );
}

/**
 * The choices the rows offer for each closed-vocabulary field, each field's list offered as a
 * filter.
 *
 * For a field an analysis holds one value of, carrying no value is a choice of its own, listed as
 * `undefined` after the values, so a field a single row is tagged with is still offered — that
 * choice narrows the list to the tagged row, and its counterpart answers which analyses are still
 * missing the field. A facet is absent only when the rows are all in one of these states, since a
 * dropdown offering the state everything is already in filters nothing.
 *
 * Books are listed by value alone: an analysis in no book is one neither used nor stale anywhere,
 * which {@link CatalogFilters} keeps on its own terms. A draft confined to a single book therefore
 * offers no books facet even where such rows sit alongside the rest: they are reachable on those
 * terms, the others only once a second book is in play.
 *
 * Assignment status is not a facet: an analysis is used at some places and stale at others rather
 * than holding one status, so staleness is filtered on its own terms.
 */
export interface CatalogFacets {
  /** Canonical order. */
  books?: readonly string[];
  pos?: readonly (string | undefined)[];
  confidence?: readonly (Confidence | undefined)[];
  /** Distinct choices per feature name, each name judged on its own. */
  features?: Readonly<Record<string, readonly (string | undefined)[]>>;
}

/**
 * Collects the distinct values the rows carry for one field holding several at a time, sorted, or
 * `undefined` when fewer than two are present.
 */
function multiValueFacet<T>(
  rows: readonly CatalogEntry[],
  valuesOf: (row: CatalogEntry) => Iterable<T>,
  compare?: (a: T, b: T) => number,
): readonly T[] | undefined {
  const distinct = new Set(rows.flatMap((row) => [...valuesOf(row)]));
  return distinct.size < 2 ? undefined : [...distinct].sort(compare);
}

/**
 * Assembles the choices for one field holding a value at a time — the distinct values sorted, then
 * `undefined` where the field goes untagged — or `undefined` when fewer than two choices result, a
 * lone choice being the state everything is already in.
 */
function valueChoices<T>(
  present: ReadonlySet<T>,
  anyUntagged: boolean,
  compare?: (a: T, b: T) => number,
): readonly (T | undefined)[] | undefined {
  const sorted = [...present].sort(compare);
  const choices = anyUntagged ? [...sorted, undefined] : sorted;
  return choices.length < 2 ? undefined : choices;
}

/**
 * Collects the choices the rows offer for one field holding a value at a time, or `undefined` when
 * the rows are all in one state.
 */
function singleValueFacet<T>(
  rows: readonly CatalogEntry[],
  valueOf: (row: CatalogEntry) => T | undefined,
  compare?: (a: T, b: T) => number,
): readonly (T | undefined)[] | undefined {
  const present = new Set<T>();
  let anyUntagged = false;
  rows.forEach((row) => {
    const value = valueOf(row);
    if (value === undefined) anyUntagged = true;
    else present.add(value);
  });
  return valueChoices(present, anyUntagged, compare);
}

/**
 * Collects a facet per feature name that earns one, or `undefined` when no name does. A row counts
 * as untagged for every name its own feature map omits.
 */
function featureFacets(rows: readonly CatalogEntry[]): CatalogFacets['features'] {
  const tallies = new Map<string, { values: Set<string>; taggedRows: number }>();
  rows.forEach((row) => {
    Object.entries(row.features ?? {}).forEach(([name, value]) => {
      const tally = tallies.get(name) ?? { values: new Set<string>(), taggedRows: 0 };
      tally.values.add(value);
      tally.taggedRows += 1;
      tallies.set(name, tally);
    });
  });
  const facets = [...tallies].reduce<Record<string, readonly (string | undefined)[]>>(
    (acc, [name, { values, taggedRows }]) => {
      const choices = valueChoices(values, taggedRows < rows.length);
      if (choices) acc[name] = choices;
      return acc;
    },
    {},
  );
  return Object.keys(facets).length === 0 ? undefined : facets;
}

/** Confidence levels from strongest to weakest. */
const CONFIDENCE_ORDER: readonly Confidence[] = ['high', 'medium', 'low', 'guess'];

/**
 * Derives the filter facets worth offering against these rows.
 *
 * @param rows Every entry the catalog lists, never what {@link applyCatalogQuery} narrowed them to:
 *   a facet judged against the rows its own selection kept collapses as soon as that selection is
 *   made, leaving nothing to widen it back by.
 */
export function deriveFacets(rows: readonly CatalogEntry[]): CatalogFacets {
  return {
    books: multiValueFacet(
      rows,
      (row) => row.books,
      (a, b) => Canon.bookIdToNumber(a) - Canon.bookIdToNumber(b),
    ),
    pos: singleValueFacet(rows, (row) => row.pos),
    confidence: singleValueFacet(
      rows,
      (row) => row.confidence,
      (a, b) => CONFIDENCE_ORDER.indexOf(a) - CONFIDENCE_ORDER.indexOf(b),
    ),
    features: featureFacets(rows),
  };
}

/**
 * Whether a chosen-value selection narrows anything. An empty selection is inactive rather than
 * unsatisfiable, so clearing every choice restores the full list.
 */
function isActive<T>(selected: readonly T[] | undefined): selected is readonly T[] {
  return selected !== undefined && selected.length > 0;
}

/**
 * Drops from a selection every choice its facet no longer offers, or the whole selection when the
 * facet is gone.
 *
 * @returns The selection itself when every choice survives; `undefined` where nothing is left to
 *   keep, so an emptied selection reads as no filter rather than as one nothing satisfies.
 */
function retainOffered<T>(
  selected: readonly T[] | undefined,
  offered: readonly T[] | undefined,
): readonly T[] | undefined {
  if (!isActive(selected)) return undefined;
  if (!offered) return undefined;
  const kept = selected.filter((choice) => offered.includes(choice));
  if (kept.length === selected.length) return selected;
  return kept.length === 0 ? undefined : kept;
}

/** Copies one filter across where `from` sets it, leaving it absent rather than `undefined`. */
function copyDefinedFilter<K extends keyof CatalogFilters>(
  from: CatalogFilters,
  to: CatalogFilters,
  key: K,
): void {
  if (from[key] !== undefined) to[key] = from[key];
}

/** Whether two feature selections name the same values for the same features. */
function sameFeatureSelections(
  a: CatalogFilters['features'],
  b: CatalogFilters['features'],
): boolean {
  const namesA = Object.keys(a ?? {});
  const namesB = Object.keys(b ?? {});
  if (namesA.length !== namesB.length) return false;
  return namesA.every((name) => a?.[name] === b?.[name]);
}

/**
 * Narrows a set of filters to the choices the facets still offer, so a selection cannot outlive the
 * choice it names.
 *
 * A facet collapses as the rows behind it change — an edit that removes the last row in the only
 * other book leaves {@link deriveFacets} offering no books facet at all — while the selection naming
 * that book lives on. Left alone the pair strands the reader: the listing is narrowed to nothing by
 * a filter whose control is no longer on screen to widen it back by.
 *
 * @returns The given filters unchanged when every selection is still offered, so storing the result
 *   back over them settles rather than looping.
 */
export function reconcileFilters(filters: CatalogFilters, facets: CatalogFacets): CatalogFilters {
  const features = Object.entries(filters.features ?? {}).reduce<
    Record<string, readonly (string | undefined)[]>
  >((acc, [name, values]) => {
    const kept = retainOffered(values, facets.features?.[name]);
    if (kept) acc[name] = kept;
    return acc;
  }, {});

  const books = retainOffered(filters.books, facets.books);
  const pos = retainOffered(filters.pos, facets.pos);
  const confidence = retainOffered(filters.confidence, facets.confidence);
  const keptFeatures = Object.keys(features).length === 0 ? undefined : features;

  // Built field by field rather than by overriding a spread of `filters`: a withdrawn selection is
  // absent rather than `undefined`, and spreading the original first would keep the stale key.
  const reconciled: CatalogFilters = {
    ...(books && { books }),
    ...(pos && { pos }),
    ...(confidence && { confidence }),
    ...(keptFeatures && { features: keptFeatures }),
  };
  TOGGLE_FILTER_KEYS.forEach((key) => copyDefinedFilter(filters, reconciled, key));

  // The value filters are the only ones a facet can withdraw: the rest are offered unconditionally,
  // so nothing can strand them.
  const isUnchanged =
    books === filters.books &&
    pos === filters.pos &&
    confidence === filters.confidence &&
    sameFeatureSelections(keptFeatures, filters.features);
  return isUnchanged ? filters : reconciled;
}

/**
 * Whether a field holding one value at a time is in a state its selection accepts, carrying no
 * value being the state the selection's `undefined` choice accepts.
 */
function passesValue<T>(
  selected: readonly (T | undefined)[] | undefined,
  value: T | undefined,
): boolean {
  return !isActive(selected) || selected.includes(value);
}

/** Whether the row satisfies every feature named in the selection, each judged on its own values. */
function passesFeatures(row: CatalogEntry, selected: CatalogFilters['features']): boolean {
  if (!selected) return true;
  return Object.entries(selected).every(([name, values]) =>
    passesValue(values, row.features?.[name]),
  );
}

/** Whether the row survives every active filter. */
function passesFilters(
  row: CatalogEntry,
  filters: CatalogFilters,
  isFormInText: ((form: string) => boolean | undefined) | undefined,
): boolean {
  const { books } = filters;
  if (isActive(books) && !books.some((book) => row.books.has(book))) return false;
  if (!passesValue(filters.pos, row.pos)) return false;
  if (!passesValue(filters.confidence, row.confidence)) return false;
  if (!passesFeatures(row, filters.features)) return false;
  if (filters.zeroUsages && (row.usageCount > 0 || row.staleCount > 0)) return false;
  if (filters.stale && !row.staleBooks.some((book) => !isActive(books) || books.includes(book)))
    return false;
  if (filters.notInText && isFormInText?.(row.form) !== false) return false;
  if (filters.gloss && (row.gloss !== '') !== (filters.gloss === 'has')) return false;
  if (filters.morphemes) {
    const hasMorphemes = row.morphemes.length > 0;
    if (hasMorphemes !== (filters.morphemes === 'has')) return false;
  }
  return true;
}

/**
 * Orders two rows by the query's sort key: counts descending, so the most used lead; text and first
 * usage ascending. {@link CatalogQuery.reversed} reverses the order, except that a gloss sort keeps
 * the rows with no gloss in the scope's language last.
 */
function compareBySortKey(a: CatalogEntry, b: CatalogEntry, query: CatalogQuery): number {
  const blanksLast = query.sort === 'gloss' ? compareGlossPresence(a, b, query) : 0;
  const order = compareByUnreversedKey(a, b, query);
  return blanksLast || (query.reversed ? -order : order);
}

/**
 * Orders two rows by the query's sort key, ignoring {@link CatalogQuery.reversed}.
 *
 * A key added to {@link CatalogSort} fails to compile here until this orders it too.
 */
function compareByUnreversedKey(a: CatalogEntry, b: CatalogEntry, query: CatalogQuery): number {
  switch (query.sort) {
    case 'usageCount':
      return b.usageCount - a.usageCount;
    case 'usageCountInBook':
      return b.usageCountInBook - a.usageCountInBook;
    case 'surfaceText':
      return query.surfaceCollator.compare(a.surfaceText, b.surfaceText);
    case 'gloss':
      return compareGloss(a, b, query);
    case 'firstUsage':
      return compareFirstUsage(a, b);
    // no default
  }
}

/** Orders two rows by their form ascending, falling back to their gloss. */
function compareByText(a: CatalogEntry, b: CatalogEntry, query: CatalogQuery): number {
  return query.surfaceCollator.compare(a.surfaceText, b.surfaceText) || compareGloss(a, b, query);
}

/**
 * Orders two rows for the listing, falling back to their text where the sort key cannot separate
 * them, and then to their ids. The order holds still as unrelated analyses are recorded, and never
 * ties.
 */
function compareBySort(a: CatalogEntry, b: CatalogEntry, query: CatalogQuery): number {
  return (
    compareBySortKey(a, b, query) ||
    compareByText(a, b, query) ||
    (a.analysisId < b.analysisId ? -1 : Number(a.analysisId > b.analysisId))
  );
}

/**
 * Narrows rows to those the query's search and filters keep, in the order given.
 *
 * Separate from {@link buildCatalogRows} so a keystroke re-runs only this pass: the analysis changes
 * on every gloss blur, and rebuilding rows per keystroke would re-fold unchanged text.
 */
export function narrowCatalog<Entry extends CatalogEntry>(
  rows: readonly Entry[],
  query: CatalogQuery,
): Entry[] {
  // A line ending typed or pasted into the query reads as the ordinary space it stands for, rather
  // than as the separator a match may not span, so it is collapsed here rather than inside
  // foldForSearch, which also folds each row's search text, where the separators survive. Trimming
  // follows the fold rather than preceding it: a spacing diacritic decomposes to a bare space, so
  // it is whitespace only once folded.
  const search = foldForSearch(collapseLineEndings(query.search)).trim();
  return rows.filter(
    (row) =>
      row.searchText.includes(search) && passesFilters(row, query.filters, query.isFormInText),
  );
}

/** Orders two rows by the query's sort key alone, leaving rows it cannot separate tied. */
export function catalogKeyOrder(query: CatalogQuery): (a: CatalogEntry, b: CatalogEntry) => number {
  return (a, b) => compareBySortKey(a, b, query);
}

/** Orders two rows as the query asks. Rows with different ids never tie. */
export function catalogOrder(query: CatalogQuery): (a: CatalogEntry, b: CatalogEntry) => number {
  return (a, b) => compareBySort(a, b, query);
}

/** Narrows rows to those the query's search and filters keep, in the order it asks for. */
export function applyCatalogQuery<Entry extends CatalogEntry>(
  rows: readonly Entry[],
  query: CatalogQuery,
): readonly Entry[] {
  return narrowCatalog(rows, query).sort(catalogOrder(query));
}
