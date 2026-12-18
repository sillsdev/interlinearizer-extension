import type {
  AssignmentStatus,
  DraftProject,
  PhraseAnalysis,
  PhraseAnalysisLink,
  SegmentAnalysis,
  SegmentAnalysisLink,
  TextAnalysis,
  TokenAnalysis,
} from 'interlinearizer';
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- named only for its doc links
import type { normalizeSurfaceForm } from '../utils/analysis-identity';
import type { TextCountsByTag } from '../utils/text-counts';

/** Text records by key. */
export interface KeyValueStorage {
  /** Resolves `undefined` when nothing is stored at `key`. */
  read(key: string): Promise<string | undefined>;
  write(key: string, data: string): Promise<void>;
  /** Succeeds as well when nothing is stored at `key`. */
  delete(key: string): Promise<void>;
}

/** Where warnings about stored records go. */
export interface WarningLogger {
  warn(message: string, ...details: unknown[]): void;
}

/** What an {@link AnalysisRepository} lets its caller do. */
export interface RepositoryCapabilities {
  /** Whether every write is refused, as it is for a Paratext 9 import. */
  readOnly: boolean;
}

/**
 * Thrown where a draft that could not be read for some books would overwrite stored analysis with
 * only what it could read.
 */
export class UnreadableBooksError extends Error {
  /** Book codes whose stored analysis could not be read. */
  readonly books: readonly string[];

  constructor(message: string, books: readonly string[]) {
    super(message);
    this.name = 'UnreadableBooksError';
    this.books = books;
  }
}

/** A stored draft as read, with the books it could not vouch for. */
export type DraftExport = {
  /** The draft, holding no analysis for the books in `unreadableBooks`. */
  draft: DraftProject;
  /**
   * Book codes whose stored analysis could not be read, so the draft carries none for them. A copy
   * must not take that absence for the book having been wiped.
   */
  unreadableBooks: string[];
};

/** A project's own record, in the shape of a draft without its analysis or `dirty` flag. */
export type ScopeRecord = Omit<DraftProject, 'analysis' | 'dirty'>;

/** A summary of the stored analysis, read without returning its records. */
export type AnalysisState = {
  /** Whether the analysis holds no records and moves no boundaries. */
  empty: boolean;

  /** Whether any segment analysis has a free translation. */
  hasFreeTranslations: boolean;

  /**
   * The `textVersion` that each book's analysis was last re-anchored to, by book code, as
   * {@link ApplyOptions.anchoredTo} recorded it. A later {@link ApplyOptions.unanchored} drops a
   * book. A book not listed may hold analysis anchored to any text. A repository that records no
   * such versions lists none.
   */
  anchoredVersions: Record<string, string>;
};

/** A summary of a stored draft, read without returning its records. */
export type DraftState = AnalysisState & {
  /** Whether the draft holds changes not saved to its project. */
  dirty: boolean;

  /** As {@link DraftExport.unreadableBooks}. */
  unreadableBooks: string[];
};

/** Payloads of every kind, one list per kind. */
export type AnalysisPayloads = Pick<
  TextAnalysis,
  'tokenAnalyses' | 'phraseAnalyses' | 'segmentAnalyses'
>;

/** A record as a command read it and as its edit leaves it, under one id. */
export type RecordUpdate<T> = {
  before: T;
  after: T;
};

/**
 * Creates, updates and deletes of one record kind. An update writes only the fields that differ
 * between its `before` and its `after`, key by key for a multistring or feature map. A field that
 * the update leaves alone keeps any value that another commit wrote after the read.
 */
export type RecordChanges<T> = {
  /**
   * Records to store under ids that no stored record has. A repository that keeps a deleted record
   * under the id writes the fields that differ from that record, then brings the record back.
   */
  creates: T[];
  /** Edits to stored records; an edit of a record not stored is skipped. */
  updates: RecordUpdate<T>[];
  /**
   * Records to remove, whole as read; a record not stored is skipped. Only the id reaches the
   * store.
   */
  deletes: T[];
};

/**
 * One command's changes, applied all-or-nothing. A record kind it leaves alone is absent, and an id
 * appears at most once in a kind's creates, updates and deletes together.
 */
export type ChangeSet = {
  /** Names the command that made the changes. */
  intent: string;
  /** The draft's record apart from its analysis, such as its boundaries; absent when left alone. */
  scope?: RecordUpdate<ScopeRecord>;
} & {
  [Kind in keyof TextAnalysis]?: RecordChanges<TextAnalysis[Kind][number]>;
};

/** What an apply changed in one record kind. */
export type AppliedRecords<T> = {
  /** Records the apply created or updated, as stored. */
  puts: T[];
  /** Ids of the records the apply removed. */
  deletes: string[];
  /** The records that `deletes` names, as stored before the apply; absent when there are none. */
  removed?: T[];
  /**
   * The links among `deletes` that a deleted analysis took with it, as stored before the apply;
   * absent when there are none.
   */
  taken?: T[];
};

/** What an apply changed, by record kind; a kind it left alone is absent. */
export type AppliedChangeSet = {
  /** The intent of the changes applied. */
  intent: string;
  /** The scope's record as the apply left it; absent when the changes carry no scope update. */
  scope?: ScopeRecord;
} & {
  [Kind in keyof TextAnalysis]?: AppliedRecords<TextAnalysis[Kind][number]>;
};

/** How an apply treats the recorded anchor versions. */
export type ApplyOptions = {
  /**
   * Records that once the changes apply, the analysis of the book `bookCode` is anchored to the
   * text whose `textVersion` is given, as a re-anchor pass leaves it. A repository that records no
   * such versions ignores it.
   *
   * A repository may leave the version unrecorded for a book that the draft holds no analysis or
   * boundary edits in and records no version for. An apply that changes nothing else may then write
   * nothing, so that viewing text alone stores no draft.
   */
  anchoredTo?: { bookCode: string; textVersion: string };

  /**
   * Book codes whose recorded `textVersion` is dropped once the changes apply, so that no later
   * session skips the book's next re-anchor pass. A repository that records no such versions
   * ignores it.
   */
  unanchored?: readonly string[];
};

/** How an apply to a draft treats its unsaved mark and its recorded anchor versions. */
export type DraftApplyOptions = ApplyOptions & {
  /**
   * Leave the draft as saved or unsaved as it was, for bookkeeping such as a re-anchor pass rather
   * than an edit. Absent, the draft is marked unsaved.
   */
  keepDirty?: boolean;
};

/** What applying a {@link ChangeSet} tells its caller. */
export type ApplyResult = {
  /**
   * What the apply changed: each record created or updated, as stored, and the id of each record
   * deleted. A skipped update or delete is left out, and so is an update that changed nothing. A
   * delete is added for each link that a deleted analysis took with it.
   */
  applied: AppliedChangeSet;
};

/** What applying a {@link ChangeSet} to a draft tells its caller. */
export type DraftApplyResult = ApplyResult & {
  /** Whether the draft was marked unsaved before the changes applied. */
  wasDirty: boolean;

  /** Whether the draft is marked unsaved once the changes apply. */
  dirty: boolean;
};

/** Links of every kind, one list per kind. */
export type AnalysisLinks = Pick<
  TextAnalysis,
  'tokenAnalysisLinks' | 'phraseAnalysisLinks' | 'segmentAnalysisLinks'
>;

/** The analysis id each token approves, keyed by the approval's normalized form, then by token ref. */
export type ApprovalsByForm = Record<string, Record<string, string>>;

/** How many places a {@link TokenAnalysisSummary} lists at least, for each status it lists. */
export const SUMMARY_PLACE_COUNT = 12;

/**
 * A token analysis with totals of the token links to it. A token counts once per status however
 * many links carry it to the analysis, and a token approved to two analyses counts toward both.
 */
export type TokenAnalysisSummary = Readonly<{
  analysis: Readonly<TokenAnalysis>;
  /**
   * How many tokens hold an approved link to the analysis, by book code, leaving out books with
   * none.
   */
  approvalsByBook: Readonly<Record<string, number>>;
  /** How many tokens hold a stale link to the analysis, by book code, leaving out books with none. */
  staleByBook: Readonly<Record<string, number>>;
  /**
   * The refs of the tokens approving the analysis in its first verses, in canonical order: whole
   * verses, as few as hold {@link SUMMARY_PLACE_COUNT} tokens, or every verse when all of them
   * together hold fewer. Verses are listed whole because where a heading sits in its verse decides
   * the order of the verse's tokens.
   */
  firstApprovals: readonly string[];
  /** As {@link firstApprovals}, for the tokens holding a stale link to the analysis. */
  firstStale: readonly string[];
}>;

/**
 * A difference between a repository's kept indexes and ones built afresh from its records. It can
 * also be a difference between a stored shard and the records that shard should hold.
 */
export type IndexDifference = {
  /**
   * The record kind, `<kind> by <index name>` for a derived index, or `<kind> in shard` for a
   * stored shard.
   */
  index: string;
  /** The record id, the key whose entries differ in a derived index, or a shard's book code. */
  key: string;
  /**
   * Ids filed under `key` in the fresh index and not the kept one; where `index` names a record
   * kind, also the id of a record whose kept copy differs. For a shard, the ids of the records it
   * lacks or holds a different copy of.
   */
  missing: string[];
  /**
   * Ids filed under `key` in the kept index and not the fresh one; where `index` names a record
   * kind, also the id of a record whose kept copy differs. For a shard, the ids of the records it
   * should not hold or holds a different copy of.
   */
  extra: string[];
};

/**
 * Reads and writes the analysis of one interlinear project or of one source project's draft; a
 * read-only repository only reads, as for a Paratext 9 import. Every repository returns the
 * analysis in a draft's shape. Every call is async and takes and returns only JSON-plain values, so
 * an implementation may sit behind a network boundary or another language. Once a call settles, the
 * caller may change an analysis or records it passed in or got back without changing what is
 * stored. Lists of records come back in no promised order, and a lookup by several keys returns
 * each record once.
 *
 * Calls for one stored analysis must not overlap, whether on one repository or several. After one
 * repository writes it, any other that had already loaded or written it must load it again through
 * {@link exportAll} before its next write or lookup; {@link DraftAnalysisRepository.exportForCopy}
 * does not count.
 */
export interface AnalysisRepository {
  /** Fixed for the repository's lifetime. */
  readonly capabilities: RepositoryCapabilities;

  /**
   * Loads the whole stored analysis with its project's own record. When nothing is stored, a
   * writable repository loads an empty one for the source project. A repository that cannot read
   * part of what is stored loads that part as empty, so one damaged record never hides the rest.
   *
   * @throws {Error} If the repository is read-only and nothing is stored for it to read.
   * @throws {SyntaxError} If a stored value contains invalid JSON.
   * @throws {Error} If what is stored was written by a newer build.
   * @throws If storage rejects a read.
   */
  exportAll(): Promise<DraftExport>;

  /**
   * Applies `changes` to the stored analysis whole or not at all. Nothing stored counts as an empty
   * analysis. Deleting an analysis also deletes each stored link that names it and that the changes
   * leave alone. A repository that stores the draft's envelope stamps the envelope with this
   * build's model version.
   *
   * @throws {ReadOnlyAnalysisError} If the repository is read-only; nothing is applied.
   * @throws {Error} If an id appears more than once in one record kind's changes, an update's
   *   `before` and `after` name different ids, a create names a stored record's id, or the scope's
   *   record names another source project; nothing is applied.
   * @throws {Error} If the changes reach a book whose stored analysis could not be read; nothing is
   *   applied.
   * @throws {Error} If the changes create or update a link that names a stored analysis they
   *   delete; nothing is applied.
   * @throws {Error} If the changes create or update a link that names an analysis not stored, in an
   *   implementation that refuses such a link rather than storing it; nothing is applied.
   * @throws {SyntaxError} If a stored value contains invalid JSON.
   * @throws {Error} If what is stored was written by a newer build; nothing is applied.
   * @throws If storage rejects a read or a write. The analysis as this repository holds it is
   *   unchanged, though storage may hold some of the changes.
   */
  apply(changes: ChangeSet, options?: ApplyOptions): Promise<ApplyResult>;

  /**
   * The whole analysis and its project's own record, as the lookups read them.
   *
   * @throws Whatever {@link AnalysisRepository.exportAll} throws.
   */
  getWholeDraft(): Promise<DraftProject>;

  /**
   * The project's own record, as {@link AnalysisRepository.exportAll} would load it.
   *
   * @throws Whatever {@link AnalysisRepository.exportAll} throws.
   */
  getScope(): Promise<ScopeRecord>;

  /**
   * The state of the stored analysis, as {@link AnalysisRepository.exportAll} would load it.
   *
   * @throws Whatever {@link AnalysisRepository.exportAll} throws.
   */
  getState(): Promise<AnalysisState>;

  /**
   * The token analyses stored under `ids`; an id with none stored under it is skipped.
   *
   * @throws Whatever {@link AnalysisRepository.exportAll} throws.
   */
  getTokenAnalyses(ids: string[]): Promise<TokenAnalysis[]>;

  /**
   * The phrase analyses stored under `ids`; an id with none stored under it is skipped.
   *
   * @throws Whatever {@link AnalysisRepository.exportAll} throws.
   */
  getPhraseAnalyses(ids: string[]): Promise<PhraseAnalysis[]>;

  /**
   * The segment analyses stored under `ids`; an id with none stored under it is skipped.
   *
   * @throws Whatever {@link AnalysisRepository.exportAll} throws.
   */
  getSegmentAnalyses(ids: string[]): Promise<SegmentAnalysis[]>;

  /**
   * The phrase links stored under `ids`; an id with none stored under it is skipped.
   *
   * @throws Whatever {@link AnalysisRepository.exportAll} throws.
   */
  getPhraseAnalysisLinks(ids: string[]): Promise<PhraseAnalysisLink[]>;

  /**
   * The token links on any of `tokenRefs`, and the phrase links touching any of them.
   *
   * @throws Whatever {@link AnalysisRepository.exportAll} throws.
   */
  findLinksByToken(
    tokenRefs: string[],
  ): Promise<Pick<AnalysisLinks, 'tokenAnalysisLinks' | 'phraseAnalysisLinks'>>;

  /**
   * The segment links on any of `segmentIds`.
   *
   * @throws Whatever {@link AnalysisRepository.exportAll} throws.
   */
  findLinksBySegment(segmentIds: string[]): Promise<SegmentAnalysisLink[]>;

  /**
   * The links of every kind to any of `analysisIds`, limited to `statuses` when given.
   *
   * @throws Whatever {@link AnalysisRepository.exportAll} throws.
   */
  findLinksToAnalyses(analysisIds: string[], statuses?: AssignmentStatus[]): Promise<AnalysisLinks>;

  /**
   * The links of every kind into any of `bookCodes`, limited to `statuses` when given.
   *
   * @throws Whatever {@link AnalysisRepository.exportAll} throws.
   */
  findLinksInBooks(bookCodes: string[], statuses?: AssignmentStatus[]): Promise<AnalysisLinks>;

  /**
   * The codes of the books that links of every kind point into, each once and in no set order. A
   * code need not be one of the canon's.
   *
   * @throws Whatever {@link AnalysisRepository.exportAll} throws.
   */
  findLinkedBooks(): Promise<string[]>;

  /**
   * The token analyses whose surface text {@link normalizeSurfaceForm} maps to one of
   * `normalizedForms`.
   *
   * @throws Whatever {@link AnalysisRepository.exportAll} throws.
   */
  findTokenAnalysesByForm(normalizedForms: string[]): Promise<TokenAnalysis[]>;

  /**
   * The phrase analyses whose surface text {@link normalizeSurfaceForm} maps to one of
   * `normalizedForms`.
   *
   * @throws Whatever {@link AnalysisRepository.exportAll} throws.
   */
  findPhraseAnalysesByForm(normalizedForms: string[]): Promise<PhraseAnalysis[]>;

  /**
   * How many tokens approve each of `analysisIds`. A token approves the analysis that its approved
   * link names. Where a token has several approved links naming stored payloads, the approval
   * tie-break picks one. An id that no token approves is left out.
   *
   * @throws Whatever {@link AnalysisRepository.exportAll} throws.
   */
  countApprovals(analysisIds: string[]): Promise<Record<string, number>>;

  /**
   * The approvals filed under each of `normalizedForms`, leaving out a form with none. A token
   * approves the analysis that its approved link names. Where a token has several approved links
   * naming stored payloads, the approval tie-break picks one. The approval is filed under that
   * link's token surface text as {@link normalizeSurfaceForm} maps it.
   *
   * @throws Whatever {@link AnalysisRepository.exportAll} throws.
   */
  findApprovalsByForm(normalizedForms: string[]): Promise<ApprovalsByForm>;

  /**
   * Every token analysis, with totals of the token links to it. The summaries may be shared between
   * calls, so callers must not change them.
   *
   * @throws Whatever {@link AnalysisRepository.exportAll} throws.
   */
  summarizeTokenAnalyses(): Promise<readonly TokenAnalysisSummary[]>;

  /**
   * How much text the analysis holds in each language, leaving out languages with none. Blank text
   * counts as none.
   *
   * @throws Whatever {@link AnalysisRepository.exportAll} throws.
   */
  countTextByTag(): Promise<TextCountsByTag>;

  /**
   * The payloads holding text under `tag`, blank text included: a token analysis's gloss or one of
   * its morphemes' glosses, a phrase analysis's gloss, or a segment analysis's free translation.
   *
   * @throws Whatever {@link AnalysisRepository.exportAll} throws.
   */
  findPayloadsWithTextIn(tag: string): Promise<AnalysisPayloads>;

  /**
   * Reports where the derived indexes the repository keeps differ from ones built afresh from its
   * records, for debugging, leaving the kept ones as they are. A repository keeping none reports
   * nothing. A repository that stores its records in shards also reports where a stored shard
   * differs from the records it should hold.
   *
   * @throws If storage rejects a read, or a sharded repository's stored value is not valid JSON.
   */
  checkIndexes(): Promise<IndexDifference[]>;
}

/**
 * An {@link AnalysisRepository} over a draft, or over a read-only import read in a draft's shape. It
 * adds the draft's unsaved mark and the copy that Save takes.
 */
export interface DraftAnalysisRepository extends AnalysisRepository {
  /** Tells a {@link DraftAnalysisRepository} apart from other repositories at runtime. */
  readonly keepsDraft: true;
  /**
   * Loads the whole stored draft for copying into a project, or, from a writable repository, an
   * empty one for the source project when none is stored.
   *
   * @throws {Error} If the repository is read-only and nothing is stored for it to read.
   * @throws {SyntaxError} If the draft's stored value contains invalid JSON.
   * @throws {Error} If the stored draft was written by a newer build.
   * @throws {Error} If the draft itself is unreadable, so no book in it can be vouched for.
   * @throws If storage rejects a read.
   */
  exportForCopy(): Promise<DraftExport>;

  /**
   * Records the stored draft as saved to its project, leaving its content as it stands. A draft
   * never saved, or already clean, is left alone.
   *
   * @throws {ReadOnlyAnalysisError} If the repository is read-only; nothing is written.
   * @throws {Error} If the stored draft was written by a newer build, or is unreadable; nothing is
   *   written.
   * @throws If storage rejects a read or a write.
   */
  markClean(): Promise<void>;

  /**
   * As {@link AnalysisRepository.apply}, and marks the draft unsaved unless `options` keeps the
   * mark.
   *
   * @throws Whatever {@link AnalysisRepository.apply} throws.
   */
  apply(changes: ChangeSet, options?: DraftApplyOptions): Promise<DraftApplyResult>;

  /**
   * The state of the draft, as {@link AnalysisRepository.exportAll} would load it.
   *
   * @throws Whatever {@link AnalysisRepository.exportAll} throws.
   */
  getDraftState(): Promise<DraftState>;

  /**
   * The payloads of every kind that no link names.
   *
   * @throws Whatever {@link AnalysisRepository.exportAll} throws.
   */
  findUnlinkedPayloads(): Promise<AnalysisPayloads>;
}

/** Whether `repository` is a {@link DraftAnalysisRepository}. */
export function isDraftRepository(
  repository: AnalysisRepository,
): repository is DraftAnalysisRepository {
  return 'keepsDraft' in repository;
}
