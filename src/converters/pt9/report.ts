import { isPt9SetupTextsList, type Pt9SetupTexts } from './setupTexts';

/**
 * Why a cluster could not be converted into an analysis record.
 *
 * - `verseNotFound`: the cluster's verse key matches neither a verse's segment, a heading filed under
 *   that verse, nor the book's front matter (or its book is missing from the project text).
 * - `formMismatch`: no token (or token run, for phrases) folds to the cluster's expected surface.
 *   Subsumes word-division disagreements and text PT9 analyzed that the text layer leaves out, such
 *   as footnotes, which are indistinguishable from plain mismatches without PT9's own text.
 * - `parseFormMismatch`: a parse's forms do not spell out the token that its word cluster anchored
 *   to. The word converts without its morphemes. Deliberate analyses land here too, such as a
 *   suffix written in one form across vowel harmony, a stem's citation form, or a zero morpheme.
 * - `frontMatter`: the cluster analyzes unpublished text ahead of the book's first chapter, such as
 *   its identification line or a remark. The text layer leaves that text out.
 * - `lemmaOrOther`: the cluster is a Lemma or Other-type cluster, inert legacy data in modern PT9.
 * - `duplicateCluster`: a second cluster of the same kind at the same range; only the first converts.
 * - `unparseableLexemeId`: a lexeme carries no id, or one that does not match PT9's
 *   `Type:Form[:Homograph]` grammar.
 * - `blankMorphemeForm`: a lexeme's id parses but names a blank form, such as `Stem::2`.
 */
export type Pt9ClusterDropReason = (typeof PT9_CLUSTER_DROP_REASONS)[number];

/** Every {@link Pt9ClusterDropReason}. */
export const PT9_CLUSTER_DROP_REASONS = [
  'verseNotFound',
  'formMismatch',
  'parseFormMismatch',
  'frontMatter',
  'lemmaOrOther',
  'duplicateCluster',
  'unparseableLexemeId',
  'blankMorphemeForm',
] as const;

/** Conversion outcome counts for one book of one gloss language. */
export interface Pt9BookReport {
  bookId: string;
  /** False when the source project has no text for this book; every verse then drops. */
  bookFound: boolean;
  versesTotal: number;
  /** Verses whose approval hash was present, so their records import as approved. */
  versesHashed: number;
  /** Verses whose key matched no verse or heading segment in the book, nor its front matter. */
  versesNotFound: number;
  clustersTotal: number;
  /** Word and parse clusters that anchored and produced or enriched a token record. */
  clustersConverted: number;
  /** Phrase clusters that anchored and produced a phrase record. */
  phrasesConverted: number;
  clusterDrops: Record<Pt9ClusterDropReason, number>;
  /**
   * Each dropped cluster, grouped by verse in the book's verse order. Empty for a book the project
   * has no text for; `clusterDrops` still counts that book's drops.
   */
  drops: Pt9ClusterDrop[];
  /** Anchors chosen among several candidate tokens rather than matched uniquely. */
  ambiguousAnchors: number;
  /**
   * Punctuation entries that convert to nothing: they describe how a back translation replaces
   * punctuation, which the analysis model has no place for.
   */
  punctuationEntriesIgnored: number;
}

/** One cluster that did not convert, named so a user can find it and redo it. */
export interface Pt9ClusterDrop {
  /** The verse key PT9 filed the cluster under, such as `GEN 1:1`. */
  verseRef: string;
  reason: Pt9ClusterDropReason;
  /** The cluster's lexeme ids as PT9 wrote them, leaving out any lexeme that carries none. */
  lexemeIds: string[];
}

/** Conversion outcome counts for one gloss language across its books. */
export interface Pt9LanguageReport {
  /** The GlossLanguage value as written in the files. */
  rawLanguage: string;
  /** The resolved BCP 47 tag that glosses in this language are keyed by. */
  tag: string;
  /** True when `rawLanguage` was not a valid tag and passed through verbatim. */
  tagIsFallback: boolean;
  books: Pt9BookReport[];
}

/** Outcomes of merging records across gloss languages and across identical analyses. */
export interface Pt9MergeReport {
  /** Token records that carry contributions from more than one language. */
  mergedTokenRecords: number;
  /** Records created because parses genuinely conflicted at one token. */
  parseConflicts: number;
  /** Would-be-approved records demoted to candidate by the one-approved-per-token invariant. */
  approvedDemotedToCandidate: number;
  /** Raw language values that resolved onto one tag, grouped per collision. */
  sameTagCollisions: string[][];
  /** Token analyses folded onto an earlier content-identical one, their links moved with them. */
  identicalPayloadsMerged: number;
  /** Phrase analyses folded onto an earlier content-identical one, their links moved with them. */
  identicalPhrasePayloadsMerged: number;
  /** Token links dropped because a fold left their token holding another link to the same payload. */
  duplicateLinksDropped: number;
  /**
   * Phrase links dropped because a fold left their token run holding another link to the same
   * payload.
   */
  duplicatePhraseLinksDropped: number;
}

/** Gloss and lexicon-reference resolution outcomes. */
export interface Pt9SenseReport {
  /** Glosses resolved from an explicitly selected sense. */
  specificResolved: number;
  /** Glosses resolved through PT9's deterministic single-glossed-sense default. */
  defaultSingleResolved: number;
  /** Lexemes that resolved to no gloss text (dangling sense, empty gloss, or no default). */
  unresolvedGlossText: number;
  entryRefsResolved: number;
  entryRefsUnresolved: number;
  senseRefsResolved: number;
  senseRefsUnresolved: number;
}

/** Bare word-analysis payload outcomes. */
export interface Pt9BarePayloadReport {
  added: number;
  /** Analyses skipped because an identical cluster-derived record already exists. */
  skippedExistingIdentical: number;
  /** Analyses dropped because a lexeme id was unparseable. */
  droppedUnparseable: number;
  /** Analyses dropped because they carried no lexemes at all. */
  droppedEmpty: number;
  /** Analyses dropped because a lexeme's form was blank. */
  droppedBlankForm: number;
}

/** The import report returned to the caller: the quality signal for the whole conversion. */
export interface Pt9ImportReport {
  languages: Pt9LanguageReport[];
  merge: Pt9MergeReport;
  senses: Pt9SenseReport;
  barePayloads: Pt9BarePayloadReport;
  /**
   * Project-relative paths of interlinear files that PT9's own reader never loads, such as
   * Send/Receive merge residue, a copy left by an older Paratext, or a file naming no gloss
   * language or book id. None converts.
   */
  filesPt9NeverLoads: string[];
  /**
   * Interlinear files the source holds that no read could retrieve, because each is larger on its
   * own than one response may carry. Filled in from the probe before any reading, so a report can
   * state exactly which books are absent and why rather than leaving them looking like books that
   * simply held nothing. Empty for a source whose every file is retrievable, which is the normal
   * case.
   */
  filesTooLargeToRead: Pt9UnreadableFile[];
  /** The model and output texts of each PT9 interlinear setup, one entry per setup. */
  setupTexts: Pt9SetupTexts[];
}

/** One interlinear file the source holds that no read could retrieve. */
export interface Pt9UnreadableFile {
  /** The file's project-relative path, which is how the platform names it. */
  path: string;
  /**
   * The book the file declares, so a report can name it the way a user would. Absent when the file
   * declares none or its root element could not be read.
   */
  bookId?: string;
  /** The gloss language the file declares, absent under the same conditions as `bookId`. */
  glossLanguage?: string;
  /** The file's size on disk, against which the ceiling below is the thing it exceeded. */
  sizeBytes: number;
  /** The most on-disk bytes one read may take on, so a report can state the shortfall. */
  maxResponseBytes: number;
}

/** A `clusterDrops` record with every reason at zero. */
export function emptyClusterDrops(): Record<Pt9ClusterDropReason, number> {
  const drops = Object.fromEntries(PT9_CLUSTER_DROP_REASONS.map((reason) => [reason, 0]));
  /* v8 ignore next -- the entries above name every reason */
  if (!countsEveryReason(drops)) throw new Error('A cluster drop reason has no count');
  return drops;
}

/** Whether `counts` holds a count for every {@link Pt9ClusterDropReason}. */
function countsEveryReason(
  counts: Record<string, number>,
): counts is Record<Pt9ClusterDropReason, number> {
  return PT9_CLUSTER_DROP_REASONS.every((reason) => reason in counts);
}

/** A book report with every count at zero. */
export function emptyBookReport(bookId: string, bookFound: boolean): Pt9BookReport {
  return {
    bookId,
    bookFound,
    versesTotal: 0,
    versesHashed: 0,
    versesNotFound: 0,
    clustersTotal: 0,
    clustersConverted: 0,
    phrasesConverted: 0,
    clusterDrops: emptyClusterDrops(),
    drops: [],
    ambiguousAnchors: 0,
    punctuationEntriesIgnored: 0,
  };
}

/** An import report with every count at zero and no languages. */
export function emptyPt9ImportReport(): Pt9ImportReport {
  return {
    languages: [],
    merge: {
      mergedTokenRecords: 0,
      parseConflicts: 0,
      approvedDemotedToCandidate: 0,
      sameTagCollisions: [],
      identicalPayloadsMerged: 0,
      identicalPhrasePayloadsMerged: 0,
      duplicateLinksDropped: 0,
      duplicatePhraseLinksDropped: 0,
    },
    senses: {
      specificResolved: 0,
      defaultSingleResolved: 0,
      unresolvedGlossText: 0,
      entryRefsResolved: 0,
      entryRefsUnresolved: 0,
      senseRefsResolved: 0,
      senseRefsUnresolved: 0,
    },
    barePayloads: {
      added: 0,
      skippedExistingIdentical: 0,
      droppedUnparseable: 0,
      droppedEmpty: 0,
      droppedBlankForm: 0,
    },
    filesPt9NeverLoads: [],
    filesTooLargeToRead: [],
    setupTexts: [],
  };
}

/** Validates one per-book section of a conversion report: identity, counts, and drops. */
function isPt9BookReport(value: unknown): boolean {
  return (
    !!value &&
    typeof value === 'object' &&
    'bookId' in value &&
    typeof value.bookId === 'string' &&
    'bookFound' in value &&
    typeof value.bookFound === 'boolean' &&
    'clustersTotal' in value &&
    typeof value.clustersTotal === 'number' &&
    'clustersConverted' in value &&
    typeof value.clustersConverted === 'number' &&
    'phrasesConverted' in value &&
    typeof value.phrasesConverted === 'number' &&
    'clusterDrops' in value &&
    !!value.clusterDrops &&
    typeof value.clusterDrops === 'object' &&
    Object.values(value.clusterDrops).every((count) => typeof count === 'number') &&
    'drops' in value &&
    Array.isArray(value.drops) &&
    value.drops.every(
      (drop) =>
        !!drop &&
        typeof drop === 'object' &&
        'verseRef' in drop &&
        typeof drop.verseRef === 'string' &&
        'reason' in drop &&
        PT9_CLUSTER_DROP_REASONS.some((reason) => reason === drop.reason) &&
        'lexemeIds' in drop &&
        Array.isArray(drop.lexemeIds) &&
        drop.lexemeIds.every((id: unknown) => typeof id === 'string'),
    )
  );
}

/**
 * Whether a value parsed from the import command's JSON payload is an unreadable-file list. Checks
 * every field `Pt9UnreadableFile` requires, since the payload crossed a JSON boundary and its
 * declared type proves nothing about it.
 *
 * @param value - The parsed value to narrow.
 * @returns Whether it is a list; an empty one qualifies.
 */
export function isPt9UnreadableFileList(value: unknown): value is Pt9UnreadableFile[] {
  return (
    Array.isArray(value) &&
    value.every(
      (file) =>
        !!file &&
        typeof file === 'object' &&
        'path' in file &&
        typeof file.path === 'string' &&
        'sizeBytes' in file &&
        typeof file.sizeBytes === 'number' &&
        'maxResponseBytes' in file &&
        typeof file.maxResponseBytes === 'number',
    )
  );
}

/**
 * Type guard for the conversion report inside the import command's JSON payload. Validates the
 * per-language and per-book fields the report summary folds over; the aggregate sections are only
 * checked for presence.
 */
export function isPt9ImportReport(value: unknown): value is Pt9ImportReport {
  return (
    !!value &&
    typeof value === 'object' &&
    'merge' in value &&
    !!value.merge &&
    typeof value.merge === 'object' &&
    'senses' in value &&
    !!value.senses &&
    typeof value.senses === 'object' &&
    'barePayloads' in value &&
    !!value.barePayloads &&
    typeof value.barePayloads === 'object' &&
    'filesPt9NeverLoads' in value &&
    Array.isArray(value.filesPt9NeverLoads) &&
    value.filesPt9NeverLoads.every((path) => typeof path === 'string') &&
    'filesTooLargeToRead' in value &&
    isPt9UnreadableFileList(value.filesTooLargeToRead) &&
    'setupTexts' in value &&
    isPt9SetupTextsList(value.setupTexts) &&
    'languages' in value &&
    Array.isArray(value.languages) &&
    value.languages.every(
      (language) =>
        !!language &&
        typeof language === 'object' &&
        'tag' in language &&
        typeof language.tag === 'string' &&
        'books' in language &&
        Array.isArray(language.books) &&
        language.books.every(isPt9BookReport),
    )
  );
}
