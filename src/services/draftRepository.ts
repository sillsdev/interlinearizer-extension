import type { DraftProject, TextAnalysis } from 'interlinearizer';
import type {
  AppliedChangeSet,
  ApplyOptions,
  DraftAnalysisRepository,
  DraftApplyOptions,
  DraftApplyResult,
  ChangeSet,
  DraftExport,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- named only for its doc links
  AnalysisState,
  IndexDifference,
  KeyValueStorage,
  RepositoryCapabilities,
  WarningLogger,
} from '../types/analysis-repository';
import { emptyAnalysis, emptyDraft } from '../types/empty-factories';
import { assertSupportedModelVersion, CURRENT_MODEL_VERSION } from '../types/model-version';
import {
  hasLinkWithoutId,
  isDraftProject,
  isStringArray,
  isStringRecord,
  isTextAnalysis,
} from '../types/type-guards';
import { mergeAnalyses, splitAnalysisByBook } from '../utils/analysis-book';
import { reportAnalysisViolations, reportInvariantViolations } from '../utils/analysis-violations';
import { applyChangeSet, isEmptyChangeSet } from '../utils/change-set';
import { jsonCopy } from '../utils/json-copy';
import { perfTime, perfTimeAsync, perfTimeAsyncExcluding } from '../utils/perf-marks';
import { segmentationForBook } from '../utils/segmentation';
import { AnalysisIndex } from './analysisIndex';
import { IndexedRepository, type IndexedDraft } from './indexedRepository';
import { draftAnalysisKey, draftJournalKey, draftKey } from './storageKeys';

/**
 * Waits for every operation to settle, so that a rejection leaves none of them still in flight.
 *
 * @throws Whatever the first rejecting operation threw, in argument order.
 */
export async function settleAll(operations: readonly Promise<unknown>[]): Promise<void> {
  const outcomes = await Promise.allSettled(operations);
  const failure = outcomes.find((outcome) => outcome.status === 'rejected');
  if (failure?.status === 'rejected') throw failure.reason;
}

/**
 * Names the shards an interrupted save could strand or leave out of step with the draft, so a later
 * process can still find them. Storage cannot enumerate keys, so a shard the manifest does not name
 * is otherwise unreachable.
 */
interface ShardJournal {
  /**
   * Books whose shard this save wrote before the envelope came to name them. A load reads these,
   * recovering work an interrupted save would otherwise strand.
   */
  adding: string[];
  /**
   * Books whose orphaned shard awaits deletion, already dropped from the envelope. A load must not
   * read these, or the wipe that recorded them would undo itself.
   */
  removing: string[];
  /**
   * Books whose shard a save set out to rewrite since an envelope last landed. Until a save settles
   * them, storage may hold changes there that the draft lacks, so each apply compares them as well.
   * Absent means none.
   */
  unsettled?: string[];
}

/** A shard journal as read. */
type JournalRead = ShardJournal & {
  /**
   * Set when storage held a journal this build could not use. The books that journal named as
   * `unsettled` are then unknown.
   */
  damaged?: true;
};

/** A journal naming no shards, which is what a cleared or unusable one recovers as. */
function emptyShardJournal(): ShardJournal {
  return { adding: [], removing: [] };
}

/** Type guard for a JSON-parsed value that must be a {@link ShardJournal}. */
function isShardJournal(value: unknown): value is ShardJournal {
  if (!value || typeof value !== 'object') return false;
  return (
    'adding' in value &&
    isStringArray(value.adding) &&
    'removing' in value &&
    isStringArray(value.removing) &&
    (!('unsettled' in value) || isStringArray(value.unsettled))
  );
}

/** The record kinds a shard holds, as {@link TextAnalysis} names its lists. */
export const RECORD_KINDS = [
  'tokenAnalyses',
  'tokenAnalysisLinks',
  'phraseAnalyses',
  'phraseAnalysisLinks',
  'segmentAnalyses',
  'segmentAnalysisLinks',
] as const satisfies readonly (keyof TextAnalysis)[];

function serializedById(records: readonly { id: string }[]): Map<string, string> {
  return new Map(records.map((record) => [record.id, JSON.stringify(record)]));
}

/**
 * Where a book's stored shard differs from the part of the draft it should hold, with one
 * difference for each record kind that differs. Records are matched by id, so their order does not
 * count.
 */
function shardDifferencesOf(
  bookCode: string,
  expected: TextAnalysis,
  stored: TextAnalysis,
): IndexDifference[] {
  return RECORD_KINDS.flatMap((kind): IndexDifference[] => {
    const wanted = serializedById(expected[kind]);
    const held = serializedById(stored[kind]);
    const missing = [...wanted].filter(([id, json]) => held.get(id) !== json).map(([id]) => id);
    const extra = [...held].filter(([id, json]) => wanted.get(id) !== json).map(([id]) => id);
    if (missing.length === 0 && extra.length === 0) return [];
    return [{ index: `${kind} in shard`, key: bookCode, missing, extra }];
  });
}

/** A draft as stored: its `analysis` always empty, with the analysis itself held in shards. */
type StoredDraft = DraftProject & {
  /**
   * Book codes of the shards holding this draft's analysis. Storage cannot enumerate keys, so
   * nothing else can say which shards a draft owns.
   */
  analysisBooks: string[];
  /**
   * As {@link AnalysisState.anchoredVersions}. Kept in the envelope because the envelope lands only
   * after every shard that its save rewrites.
   */
  anchoredVersions?: Record<string, string>;
};

/**
 * Separates a validated draft from its shard manifest and its anchored versions. The manifest is
 * absent when the analysis is stored inline. Either is dropped when unusable.
 */
function withoutShardManifest(
  draft: DraftProject,
): DraftProject & Partial<Pick<StoredDraft, 'analysisBooks' | 'anchoredVersions'>> {
  const {
    analysisBooks,
    anchoredVersions,
    ...rest
  }: DraftProject & { analysisBooks?: unknown; anchoredVersions?: unknown } = draft;
  return {
    ...rest,
    ...(isStringArray(analysisBooks) && { analysisBooks }),
    ...(isStringRecord(anchoredVersions) && { anchoredVersions }),
  };
}

/** One book's shard as loaded. */
type LoadedShard =
  | {
      analysis: TextAnalysis;
      state: 'loaded';
      /** The shard as stored. */
      raw: string;
    }
  | {
      /** Empty, standing in for content this build cannot recover. */
      analysis: TextAnalysis;
      /**
       * Whether the shard still occupies storage, which decides whether anything is left to keep
       * reachable.
       */
      state: 'unusable' | 'absent';
    };

type BookShard = LoadedShard & { bookCode: string };

/** A sharded draft's envelope, its analysis still to be read from the shards its manifest names. */
type ShardedEnvelope = { draft: DraftProject; analysisBooks: string[] };

/** Names a draft in the violation reports logged while it loads. */
function describeLoadedDraft(sourceProjectId: string): string {
  return `draft for source project ${sourceProjectId} on load`;
}

/**
 * A source project's draft, stored as an envelope plus one analysis shard per book. A save rewrites
 * only the shards whose content changed since this instance last loaded or saved them. Nothing
 * overwrites a draft written by a newer build.
 *
 * Calls on one instance must not overlap.
 *
 * The repository imports nothing from PAPI and reaches storage only through a
 * {@link KeyValueStorage}. That keeps it runnable in plain Node, straight over the storage files.
 */
export class DraftRepository extends IndexedRepository implements DraftAnalysisRepository {
  readonly capabilities: RepositoryCapabilities = { readOnly: false };

  readonly keepsDraft = true;

  private readonly storage: KeyValueStorage;

  private readonly logger: WarningLogger;

  private readonly sourceProjectId: string;

  /**
   * Each book's shard as last loaded or saved, serialized. A book missing here counts as changed,
   * so a lost entry costs a write, not correctness. A loaded shard keeps its stored string.
   */
  private shardContents = new Map<string, string>();

  /**
   * Books whose shard the last load could not use. Such a book reaches the caller as empty. A save
   * keeps its shard and manifest entry as they stand, whatever the draft carries for the book.
   */
  private unreadableShards = new Set<string>();

  /**
   * As {@link AnalysisState.anchoredVersions}, as last loaded or saved. A whole save starts it over
   * empty, because nothing says what text the saved draft was anchored to.
   */
  private anchored = new Map<string, string>();

  /** Whether this instance has loaded the stored draft, so it knows which shards it cannot read. */
  private loaded = false;

  /** Whether the last load found the stored draft readable, rather than loading it as empty. */
  private lastLoadReadable = false;

  /**
   * Whether {@link current} holds what storage holds. False when it was loaded from an unreadable
   * draft, or once an apply to it fails, until the next load.
   */
  private keptInStep = false;

  /**
   * The draft this instance last applied changes to or answered a lookup from, with the index over
   * its records. A whole save drops it, since its caller may hold another draft, and so does
   * {@link exportAll}, which reads storage afresh.
   */
  private current: IndexedDraft | undefined;

  /**
   * A copy of what {@link exportAll} last loaded, until an index build takes it or a whole save
   * drops it.
   */
  private exported: DraftProject | undefined;

  constructor(storage: KeyValueStorage, sourceProjectId: string, logger: WarningLogger) {
    super();
    this.storage = storage;
    this.logger = logger;
    this.sourceProjectId = sourceProjectId;
  }

  /**
   * Loads the stored draft. A draft never saved loads as a fresh empty one. So does a draft that
   * fails validation or belongs to another source project, and it is logged.
   *
   * A draft written by a newer build is refused, not discarded, so the build that can read it still
   * finds it. A save refuses to overwrite it too.
   *
   * A book whose shard is missing or unusable loads as empty and is named among the unreadable
   * books. Later saves keep that shard and its manifest entry until one of them starts the draft
   * over.
   *
   * A shard holding a link with no id is unusable. A draft holding such a link inline loads as a
   * fresh empty draft. Both are logged.
   *
   * A save interrupted before its envelope landed leaves shards the manifest does not name. A book
   * first analyzed in that save still loads with its work.
   *
   * @throws {SyntaxError} If the draft's stored value contains invalid JSON.
   * @throws {Error} If the stored draft's `modelVersion` is higher than this build's.
   * @throws If storage rejects a read.
   */
  async exportAll(): Promise<DraftExport> {
    this.current = undefined;
    this.exported = undefined;
    const loaded = await this.read(false);
    this.exported = jsonCopy(loaded.draft);
    return loaded;
  }

  /**
   * Loads the stored draft as {@link exportAll} does, for copying into a project, without refreshing
   * the draft that lookups and {@link apply} work from. A draft never saved exports as a fresh empty
   * one.
   *
   * @throws {SyntaxError} If the draft's stored value contains invalid JSON.
   * @throws {Error} If the stored draft's `modelVersion` is higher than this build's.
   * @throws {Error} If the draft fails validation, belongs to another source project, or holds a
   *   link with no id inline, since then no book in it can be vouched for.
   * @throws If storage rejects a read.
   */
  async exportForCopy(): Promise<DraftExport> {
    return this.read(true);
  }

  /**
   * The draft this instance keeps, for copying into a project without reading storage again, with
   * the books whose shard could not be read. It is what {@link exportForCopy} would load, in content
   * if not in record order.
   *
   * The draft is shared, not copied, so the caller must not change it. A later apply leaves it
   * unchanged.
   *
   * @returns `undefined` when this instance keeps no draft, or cannot vouch that it holds what
   *   storage holds: it was loaded from an unreadable draft, or an apply to it failed since it was
   *   loaded.
   */
  keptForCopy(): DraftExport | undefined {
    const kept = this.current;
    if (!kept || !this.keptInStep) return undefined;
    return { draft: kept.draft, unreadableBooks: this.unreadableBooks() };
  }

  /**
   * Records the stored draft, and the draft this instance keeps, as clean, rewriting only the
   * stored envelope. A stored draft never saved, or already clean, is left alone.
   *
   * @throws {SyntaxError} If the draft's stored value contains invalid JSON; nothing is written.
   * @throws {Error} If the stored draft was written by a newer build, fails validation, or belongs
   *   to another source project; nothing is written.
   * @throws If storage rejects the read or the write.
   */
  async markClean(): Promise<void> {
    const { sourceProjectId, storage } = this;
    const raw = await storage.read(draftKey(sourceProjectId));
    if (raw === undefined) return;
    const parsed: unknown = JSON.parse(raw);
    assertSupportedModelVersion(parsed, `draft for source project ${sourceProjectId}`);
    if (!isDraftProject(parsed) || parsed.sourceProjectId !== sourceProjectId)
      throw new Error(
        `Interlinearizer: stored draft for source project ${sourceProjectId} failed validation; not marking it clean`,
      );
    if (parsed.dirty) {
      await storage.write(
        draftKey(sourceProjectId),
        JSON.stringify({ ...parsed, modelVersion: CURRENT_MODEL_VERSION, dirty: false }),
      );
    }
    // An apply that keeps the mark takes it from the kept draft, which must not still read unsaved.
    if (this.current) {
      this.current = { ...this.current, draft: { ...this.current.draft, dirty: false } };
    }
    if (this.exported) this.exported = { ...this.exported, dirty: false };
  }

  /**
   * Starts the draft over as `draft`, replacing the stored one whole apart from the
   * {@link CURRENT_MODEL_VERSION} stamp. Stored analysis that could not be read is discarded, so the
   * save writes or wipes those books like any other. A draft written by a newer build is left as it
   * stands.
   *
   * No storage transaction spans the shards, so an interrupted save can leave books from two saves.
   * It never leaves a listed book without its shard. Each shard counts as saved once it lands, so
   * the save after a failed one rewrites only the books still missing.
   *
   * Recovery survives a restart. The next load finds a shard the envelope never came to name, and a
   * later save retries a failed deletion. A book dropped from the analysis leaves no shard behind.
   *
   * Starting over is not part of {@link DraftAnalysisRepository}, because it must run with no
   * session open on the draft; the host calls it on `DraftRepository` directly.
   *
   * A save that fails leaves no storage call of its own in flight. Once the draft has landed, a
   * wiped book's shard that could not be deleted, or a shard journal that could not be updated, is
   * no failure of the save: each is logged, and a later save retries it.
   *
   * @throws {Error} If the stored draft was written by a newer build; nothing is written.
   * @throws If storage rejects a read; nothing is written.
   * @throws If storage rejects a write.
   */
  async startOver(draft: DraftProject): Promise<void> {
    await this.save(draft);
  }

  /**
   * Applies the changes to the draft this instance keeps. When it keeps none, the draft comes from
   * what {@link exportAll} loaded since the last whole save, or else from storage. An update writes
   * only the fields that differ between its `before` and its `after`. Rewrites only the books whose
   * content the changes alter, so an edit to a payload rewrites every book linking it. A draft
   * loaded inline is written whole. Marks the draft unsaved unless `options` keeps the mark.
   *
   * An apply writes nothing when it changes no record and no unsaved mark, and its only other
   * effect would be to record the version that `options.anchoredTo` gives. The book must be one
   * that the draft holds no analysis or boundary edits in and records no version for. So viewing
   * text alone stores no draft.
   *
   * After a failed apply, the next apply that writes also brings back in step any book the failure
   * left out of step with the draft. In the same instance, that apply restores the book as it was.
   * After a reload or restart, the reloaded draft keeps the first copy of each payload in manifest
   * order, so a book may take the failed edit instead. The next apply that writes brings such a
   * book back in step even when the shard journal won't parse or is malformed. If the journal is
   * lost, {@link checkIndexes} still reports such a book.
   *
   * What an apply stores matches a whole save of the same draft in content, not order. The manifest
   * may list the books in another order, and a link that an update moves into a book comes last in
   * that book's shard.
   *
   * @throws {Error} If an id appears more than once in one record kind's changes, an update's
   *   `before` and `after` name different ids, a create names a stored record's id, or the scope's
   *   record names another source project; nothing is written.
   * @throws {Error} If the changes create or update a link that names a stored analysis they
   *   delete; nothing is written.
   * @throws {Error} If the changes reach a book whose shard could not be read; nothing is written.
   * @throws {SyntaxError} If the draft's stored value contains invalid JSON.
   * @throws {Error} If the stored draft was written by a newer build; nothing is written.
   * @throws If storage rejects a read or a write; this instance's draft is left as it was.
   */
  async apply(changes: ChangeSet, options?: DraftApplyOptions): Promise<DraftApplyResult> {
    const kept = await this.indexed();
    const { draft: base, index } = kept;
    const copied = jsonCopy(changes);
    const { draft: changed, applied } = applyChangeSet(base, copied);
    const draft = options?.keepDirty ? { ...changed, dirty: base.dirty } : changed;
    const result: DraftApplyResult = {
      applied: jsonCopy(applied),
      wasDirty: base.dirty,
      dirty: draft.dirty,
    };
    if (this.storesNothing(applied, draft.dirty, kept, options)) return result;
    const reached = index.reach(applied);
    const storedBooks = await perfTimeAsync('saveDraft:read', () =>
      this.assertStoredDraftIsWritable(),
    );
    const refused = [...reached].filter((bookCode) => this.unreadableShards.has(bookCode));
    if (refused.length > 0) {
      throw new Error(
        `Interlinearizer: the draft for ${this.sourceProjectId} could not read the stored analysis of ${refused.join(', ')}, so it refuses changes there`,
      );
    }
    index.apply(applied);
    const anchored = new Map(this.anchored);
    if (options?.anchoredTo)
      anchored.set(options.anchoredTo.bookCode, options.anchoredTo.textVersion);
    options?.unanchored?.forEach((bookCode) => anchored.delete(bookCode));
    try {
      await this.writeReachedBooks(draft, index, reached, storedBooks, anchored);
    } catch (e) {
      // The index already holds the changes, so it is built afresh over the draft as it was.
      this.current = { draft: base, index: new AnalysisIndex(base.analysis) };
      // Storage may hold part of the failed changes.
      this.keptInStep = false;
      throw e;
    }
    this.current = { draft, index };
    this.anchored = anchored;
    return result;
  }

  /**
   * Reports where the kept index differs from one built afresh from the records, for debugging.
   * Also reports where a stored shard differs from its book's part of the kept draft. Reports
   * nothing while no index is kept.
   *
   * Even after the shard journal is lost, the shard check finds a book that a failed apply left out
   * of step. Shards are compared by content, not order. A draft stored inline is skipped.
   *
   * @throws {SyntaxError} If the draft's stored value contains invalid JSON.
   * @throws If storage rejects a read.
   */
  override async checkIndexes(): Promise<IndexDifference[]> {
    const kept = this.current;
    if (!kept) return [];
    return [...(await super.checkIndexes()), ...(await this.shardDifferences(kept.draft))];
  }

  /**
   * The draft this instance keeps and the index over its records. When none is kept, the draft is
   * what the latest {@link exportAll} loaded. If that call never ran or failed, or a whole save came
   * after it, the draft is read afresh from storage.
   *
   * @throws Whatever {@link exportAll} throws.
   */
  protected async indexed(): Promise<IndexedDraft> {
    if (!this.current) {
      const draft = this.exported ?? (await this.read(false)).draft;
      this.exported = undefined;
      this.current = { draft, index: new AnalysisIndex(draft.analysis) };
      // No load runs between the one that read the draft and this.
      this.keptInStep = this.lastLoadReadable;
    }
    return this.current;
  }

  protected keptIndex(): IndexedDraft | undefined {
    return this.current;
  }

  protected unreadableBooks(): string[] {
    return [...this.unreadableShards].sort();
  }

  protected anchoredVersions(): Record<string, string> {
    return Object.fromEntries(this.anchored);
  }

  /**
   * Saves `draft` as {@link startOver} describes.
   *
   * @throws {Error} If the stored draft was written by a newer build; nothing is written.
   * @throws If storage rejects a read; nothing is written.
   * @throws If storage rejects a write.
   */
  private async save(draft: DraftProject): Promise<void> {
    this.current = undefined;
    this.exported = undefined;
    if (!this.loaded) {
      try {
        await this.read(false);
      } catch (e) {
        // An unparseable draft names no shard to keep, and this save replaces it.
        if (!(e instanceof SyntaxError)) throw e;
      }
    }
    const storedBooks = await perfTimeAsync('saveDraft:read', () =>
      this.assertStoredDraftIsWritable(),
    );
    const byBook = perfTime('saveDraft:compare', () => splitAnalysisByBook(draft.analysis));
    this.unreadableShards.clear();
    this.anchored = new Map();
    const journaled = await perfTimeAsync('saveDraft:read', () => this.readShardJournal());
    await this.writeDraft(draft, storedBooks, journaled, [...byBook.keys()], byBook, this.anchored);
  }

  /**
   * Loads the stored draft as {@link readDraft} does, noting that this instance has loaded it.
   *
   * @throws Whatever {@link readDraft} throws.
   */
  private async read(strictEnvelope: boolean): Promise<DraftExport> {
    this.lastLoadReadable = false;
    const { readable = true, ...exported } = await this.readDraft(strictEnvelope);
    this.loaded = true;
    this.lastLoadReadable = readable;
    return exported;
  }

  /**
   * Whether an apply has nothing to store, as {@link apply} describes, given what it `applied` to
   * `kept` and whether it leaves the draft marked `dirty`.
   */
  private storesNothing(
    applied: AppliedChangeSet,
    dirty: boolean,
    { draft, index }: IndexedDraft,
    options: ApplyOptions | undefined,
  ): boolean {
    const bookCode = options?.anchoredTo?.bookCode;
    return (
      bookCode !== undefined &&
      isEmptyChangeSet(applied) &&
      dirty === draft.dirty &&
      // A recorded version must still be replaced or dropped. Left as it was, it could name text
      // that later analysis in the book is not anchored to.
      ![bookCode, ...(options?.unanchored ?? [])].some((code) => this.anchored.has(code)) &&
      !index.linkedBooks().includes(bookCode) &&
      segmentationForBook(draft.segmentation, bookCode) === undefined
    );
  }

  /**
   * Saves `draft` over a stored draft whose manifest names `storedBooks`, as {@link startOver}
   * describes, taking each book's analysis from the `index` kept over it. Compares only the
   * partitions in `reached`, those the shard journal names as unsettled, and those this instance
   * holds no saved content for, such as every book of a draft loaded inline. When the journal is
   * damaged, compares every partition.
   *
   * @throws If storage rejects a read, or a write before the envelope lands.
   */
  private async writeReachedBooks(
    draft: DraftProject,
    index: AnalysisIndex,
    reached: ReadonlySet<string>,
    storedBooks: readonly string[],
    anchored: ReadonlyMap<string, string>,
  ): Promise<void> {
    const { shardContents: saved, unreadableShards: unreadable } = this;
    const journaled = await perfTimeAsync('saveDraft:read', () => this.readShardJournal());
    const { books, partitions } = perfTime('saveDraft:compare', () => {
      const keys = index.partitionKeys().filter((bookCode) => !unreadable.has(bookCode));
      const unsaved = keys.filter((bookCode) => !saved.has(bookCode));
      const comparing = journaled.damaged
        ? keys
        : [...reached, ...(journaled.unsettled ?? []), ...unsaved];
      const compared = new Map<string, TextAnalysis>();
      new Set(comparing).forEach((bookCode) => {
        const partition = index.partition(bookCode);
        if (partition && keys.includes(bookCode)) compared.set(bookCode, partition);
      });
      return { books: keys, partitions: compared };
    });
    await this.writeDraft(draft, storedBooks, journaled, books, partitions, anchored);
  }

  /**
   * Saves `draft` as {@link startOver} describes, comparing only `partitions` against what this
   * instance last loaded or saved and rewriting those that differ.
   *
   * @param draft - The draft whose envelope is written; its analysis is not read.
   * @param storedBooks - The books the stored draft's manifest names.
   * @param journaled - The shard journal as stored before this save.
   * @param books - The key of every partition the draft carries, less the books whose shard could
   *   not be read.
   * @param partitions - Keyed by book; every key is in `books`.
   * @param anchored - As {@link AnalysisState.anchoredVersions}, by book code.
   * @throws If storage rejects a write before the envelope lands.
   */
  private async writeDraft(
    draft: DraftProject,
    storedBooks: readonly string[],
    journaled: ShardJournal,
    books: readonly string[],
    partitions: ReadonlyMap<string, TextAnalysis>,
    anchored: ReadonlyMap<string, string>,
  ): Promise<void> {
    const { sourceProjectId, storage, shardContents: saved, unreadableShards: unreadable } = this;
    const carried = new Set(books);

    // Books this save no longer carries, less those held back because the load could not read them.
    // The stored manifest and the journal also list shards the load did not see, such as one
    // awaiting deletion. A journaled addition whose shard never landed deletes as a no-op.
    const knownShards = new Set([
      ...saved.keys(),
      ...storedBooks,
      ...journaled.adding,
      ...journaled.removing,
    ]);
    const wiped = [...knownShards].filter(
      (bookCode) => !carried.has(bookCode) && !unreadable.has(bookCode),
    );

    const shards = perfTime('saveDraft:compare', () =>
      [...partitions].map(([bookCode, partition]) => {
        const json = JSON.stringify(partition);
        return { bookCode, json, changed: saved.get(bookCode) !== json };
      }),
    );

    // A book the stored manifest already names is not stranded: the manifest alone keeps it reachable.
    const stranded = books.filter((bookCode) => !storedBooks.includes(bookCode));
    // A book stays unsettled until an envelope lands after its rewrite, even when this save finds
    // its shard already rewritten by a failed one.
    const unsettled = [
      ...new Set([
        ...shards.filter(({ changed }) => changed).map(({ bookCode }) => bookCode),
        ...(journaled.unsettled ?? []).filter((bookCode) => carried.has(bookCode)),
      ]),
    ];

    // Journal every shard this save could strand or leave half-written before writing any.
    await perfTimeAsync('saveDraft:write', () =>
      this.writeShardJournal({ adding: stranded, removing: wiped, unsettled }),
    );
    await perfTimeAsync('saveDraft:write', () =>
      settleAll(
        shards.map(async ({ bookCode, json, changed }) => {
          if (changed) await storage.write(draftAnalysisKey(sourceProjectId, bookCode), json);
          saved.set(bookCode, json);
        }),
      ),
    );

    const envelope: StoredDraft = {
      ...draft,
      modelVersion: CURRENT_MODEL_VERSION,
      analysis: emptyAnalysis(),
      analysisBooks: [...books, ...unreadable],
      ...(anchored.size > 0 && { anchoredVersions: Object.fromEntries(anchored) }),
    };
    await perfTimeAsync('saveDraft:write', () =>
      storage.write(draftKey(sourceProjectId), JSON.stringify(envelope)),
    );

    // A wiped book's shard would otherwise be orphaned. Deleting it only after the envelope stops
    // naming the book means a failure here never leaves the manifest naming a missing shard.
    const undeleted = await this.deleteWipedShards(wiped);

    // With the envelope naming every shard this save added, only a failed deletion is still owed.
    // The draft itself has landed, so a failed deletion or journal update is logged, not thrown.
    // A caller that took either for a failed save would send the same draft again for nothing.
    // The next save retries the journal either way.
    try {
      await perfTimeAsync('saveDraft:write', () =>
        this.writeShardJournal({ adding: [], removing: undeleted }),
      );
    } catch (e) {
      this.logger.warn(
        `Interlinearizer: could not update the shard journal for ${sourceProjectId}:`,
        e,
      );
    }
  }

  /**
   * Deletes the shards of the `wiped` books. A failed deletion is logged, not thrown. A later save
   * retries it.
   *
   * @returns The books whose shard could not be deleted.
   */
  private async deleteWipedShards(wiped: readonly string[]): Promise<string[]> {
    const { sourceProjectId, storage, shardContents: saved } = this;
    const undeleted: string[] = [];
    const deletions = await perfTimeAsync('saveDraft:write', () =>
      Promise.allSettled(
        wiped.map(async (bookCode) => {
          try {
            await storage.delete(draftAnalysisKey(sourceProjectId, bookCode));
          } catch (e) {
            // Kept in the journal, so a later save retries the deletion even across a restart.
            undeleted.push(bookCode);
            throw e;
          }
          // Dropped only once the shard is gone, so a later save in this process retries a failed
          // deletion.
          saved.delete(bookCode);
        }),
      ),
    );
    const failed = deletions.find((outcome) => outcome.status === 'rejected');
    if (failed?.status === 'rejected') {
      this.logger.warn(
        `Interlinearizer: could not delete the orphaned analysis shards ${undeleted.join(', ')} of ${sourceProjectId}; a later save retries:`,
        failed.reason,
      );
    }
    return undeleted;
  }

  /**
   * Loads the stored draft as {@link exportAll} describes, with the books whose shard could not be
   * read. Loading a sharded draft also resets the shard contents and unreadable books this instance
   * keeps.
   *
   * @throws {SyntaxError} If the draft's stored value contains invalid JSON.
   * @throws {Error} If the stored draft's `modelVersion` is higher than this build's.
   * @throws {Error} If `strictEnvelope` and the draft itself is unreadable.
   * @throws If storage rejects a read.
   */
  private async readDraft(strictEnvelope: boolean): Promise<DraftExport & { readable?: false }> {
    const envelope = await this.readEnvelope(strictEnvelope);
    if ('unreadableBooks' in envelope) return envelope;
    const { draft, analysisBooks } = envelope;
    const { shards, orphaned } = await this.readShards(analysisBooks);
    const unreadableBooks = this.recordLoadedShards(shards, orphaned);
    return perfTime('getDraft:parse', () => {
      // Invariants are checked on the merged analysis, because a link and its payload can sit in
      // different shards. Each shard's shape was checked as it loaded.
      const analysis = mergeAnalyses(shards.map((shard) => shard.analysis));
      reportInvariantViolations(this.logger, analysis, describeLoadedDraft(this.sourceProjectId));
      return { draft: { ...draft, analysis }, unreadableBooks };
    });
  }

  /**
   * Reads the stored envelope, recording the anchored versions it names.
   *
   * @returns The whole load when the draft is absent, unreadable, or stored inline. Otherwise the
   *   envelope of a sharded draft.
   * @throws {SyntaxError} If the draft's stored value contains invalid JSON.
   * @throws {Error} If the stored draft's `modelVersion` is higher than this build's.
   * @throws {Error} If `strictEnvelope` and the draft itself is unreadable.
   * @throws If storage rejects the read.
   */
  private async readEnvelope(
    strictEnvelope: boolean,
  ): Promise<(DraftExport & { readable?: false }) | ShardedEnvelope> {
    const { sourceProjectId, storage } = this;
    /**
     * Rejects an unreadable draft when `strictEnvelope`; otherwise logs it, and the draft loads as
     * empty.
     */
    const unreadable = (message: string): DraftExport & { readable: false } => {
      if (strictEnvelope) throw new Error(message);
      this.logger.warn(message);
      return { draft: emptyDraft(sourceProjectId), unreadableBooks: [], readable: false };
    };
    this.anchored = new Map();
    const raw = await perfTimeAsync('getDraft:read', () => storage.read(draftKey(sourceProjectId)));
    if (raw === undefined) return { draft: emptyDraft(sourceProjectId), unreadableBooks: [] };
    const parsed: unknown = perfTime('getDraft:parse', () => JSON.parse(raw));
    // Refuse a newer build's draft before validating it. A later shape need not pass this build's
    // guard, and failing validation is what resets the draft to empty.
    assertSupportedModelVersion(parsed, `draft for source project ${sourceProjectId}`);
    if (
      !!parsed &&
      typeof parsed === 'object' &&
      'analysis' in parsed &&
      hasLinkWithoutId(parsed.analysis)
    ) {
      return unreadable(
        `Interlinearizer: draft for source project ${sourceProjectId} has links without ids; loading it empty`,
      );
    }
    if (!isDraftProject(parsed) || parsed.sourceProjectId !== sourceProjectId)
      return unreadable(
        'Interlinearizer: stored draft failed validation; resetting to empty draft',
      );
    const { analysisBooks, anchoredVersions, ...draft } = withoutShardManifest(parsed);
    this.anchored = new Map(Object.entries(anchoredVersions ?? {}));
    // A draft with no manifest carries its analysis inline, with no shards to read.
    if (!analysisBooks) {
      perfTime('getDraft:parse', () =>
        reportAnalysisViolations(this.logger, draft.analysis, describeLoadedDraft(sourceProjectId)),
      );
      return { draft, unreadableBooks: [] };
    }
    return { draft, analysisBooks };
  }

  /**
   * Reads the shards of the `analysisBooks` a manifest names. A save interrupted before its
   * envelope landed leaves shards this manifest never came to name. Those shards are read too. The
   * anchored versions of the books such a save may have rewritten are dropped.
   *
   * @returns `shards`, every shard read with the manifest's books first, and `orphaned`, the books
   *   read that the manifest does not name.
   * @throws If storage rejects a read.
   */
  private async readShards(
    analysisBooks: readonly string[],
  ): Promise<{ shards: BookShard[]; orphaned: string[] }> {
    const { sourceProjectId, storage } = this;
    const keyOf = (bookCode: string) => draftAnalysisKey(sourceProjectId, bookCode);
    return perfTimeAsyncExcluding('getDraft:read', 'getDraft:parse', async () => {
      const { adding, unsettled, damaged } = await this.readShardJournal();
      // An interrupted save may have rewritten these shards with analysis anchored to other text.
      if (damaged) this.anchored.clear();
      (unsettled ?? []).forEach((bookCode) => this.anchored.delete(bookCode));
      const orphaned = adding.filter((bookCode) => !analysisBooks.includes(bookCode));
      const shards = await Promise.all(
        [...analysisBooks, ...orphaned].map(async (bookCode): Promise<BookShard> => {
          const shardRaw = await storage.read(keyOf(bookCode));
          return {
            bookCode,
            ...perfTime('getDraft:parse', () => this.parseAnalysisShard(shardRaw, keyOf(bookCode))),
          };
        }),
      );
      return { shards, orphaned };
    });
  }

  /**
   * Records what each of the `shards` holds, so the next save can tell which books changed. A book
   * in `orphaned` is left out when its shard is absent.
   *
   * @returns The books whose shard could not be used.
   */
  private recordLoadedShards(shards: readonly BookShard[], orphaned: readonly string[]): string[] {
    // An unusable shard is recorded apart, because its empty stand-in is not what storage holds.
    // Dropping an orphaned book whose shard is still stored would strand that shard, with neither
    // the manifest nor the journal naming it.
    const kept = shards.filter(
      ({ bookCode, state }) => state !== 'absent' || !orphaned.includes(bookCode),
    );
    const unreadableBooks = kept
      .filter(({ state }) => state !== 'loaded')
      .map(({ bookCode }) => bookCode);
    perfTime('getDraft:compare', () => {
      this.shardContents = new Map(
        kept.flatMap((shard): [string, string][] =>
          shard.state === 'loaded' ? [[shard.bookCode, shard.raw]] : [],
        ),
      );
    });
    this.unreadableShards = new Set(unreadableBooks);
    return unreadableBooks;
  }

  /**
   * Where each stored shard differs from its book's part of `draft`, as {@link checkIndexes}
   * describes.
   *
   * @throws {SyntaxError} If the draft's stored value contains invalid JSON.
   * @throws If storage rejects a read.
   */
  private async shardDifferences(draft: DraftProject): Promise<IndexDifference[]> {
    const { sourceProjectId, storage } = this;
    const raw = await storage.read(draftKey(sourceProjectId));
    const stored: unknown = raw === undefined ? undefined : JSON.parse(raw);
    if (!isDraftProject(stored)) return [];
    const { analysisBooks } = withoutShardManifest(stored);
    if (!analysisBooks) return [];
    const expected = splitAnalysisByBook(draft.analysis);
    const books = [...new Set([...expected.keys(), ...analysisBooks])];
    // Read one shard after another, so only one is held in memory at a time.
    return books.reduce(async (prior, bookCode) => {
      const differences = await prior;
      const key = draftAnalysisKey(sourceProjectId, bookCode);
      const held = this.parseAnalysisShard(await storage.read(key), key).analysis;
      const wanted = expected.get(bookCode) ?? emptyAnalysis();
      return [...differences, ...shardDifferencesOf(bookCode, wanted, held)];
    }, Promise.resolve<IndexDifference[]>([]));
  }

  /**
   * Parses one book's shard as read from `key`. A missing or unusable shard is treated as empty, so
   * one lost book does not fail the whole load. A shard holding a link with no id is unusable.
   */
  private parseAnalysisShard(raw: string | undefined, key: string): LoadedShard {
    if (raw === undefined) return { analysis: emptyAnalysis(), state: 'absent' };
    try {
      const parsed: unknown = JSON.parse(raw);
      if (hasLinkWithoutId(parsed)) {
        this.logger.warn(
          `Interlinearizer: analysis shard ${key} has links without ids; treating as empty`,
        );
        return { analysis: emptyAnalysis(), state: 'unusable' };
      }
      if (!isTextAnalysis(parsed)) {
        this.logger.warn(
          `Interlinearizer: analysis shard ${key} failed validation; treating as empty`,
        );
        return { analysis: emptyAnalysis(), state: 'unusable' };
      }
      return { analysis: parsed, state: 'loaded', raw };
    } catch {
      this.logger.warn(
        `Interlinearizer: analysis shard ${key} is not valid JSON; treating as empty`,
      );
      return { analysis: emptyAnalysis(), state: 'unusable' };
    }
  }

  /**
   * Guards an otherwise blind save against clobbering a draft this build cannot read. The draft in
   * hand says nothing about storage. A caller whose load was refused holds an empty draft stamped
   * with this revision, and saving it would overwrite the very record the refusal protected.
   *
   * An absent or unparseable draft carries no stamp to refuse, so the save replaces it. A read that
   * fails for any other reason cannot rule that record out. A refused save costs a retry; an
   * overwritten record is gone for good.
   *
   * @returns The book codes the stored draft's manifest names, empty when there is no readable
   *   manifest to name them.
   * @throws {Error} If the stored draft's `modelVersion` is higher than this build's.
   * @throws If storage rejects the read.
   */
  private async assertStoredDraftIsWritable(): Promise<string[]> {
    const raw = await this.storage.read(draftKey(this.sourceProjectId));
    if (raw === undefined) return [];
    let stored: unknown;
    try {
      stored = JSON.parse(raw);
    } catch {
      return [];
    }
    assertSupportedModelVersion(stored, `draft for source project ${this.sourceProjectId}`);
    if (!isDraftProject(stored)) return [];
    const { analysisBooks } = withoutShardManifest(stored);
    return analysisBooks ?? [];
  }

  /**
   * Reads the shard journal. A missing, unparseable or malformed journal recovers as empty. An
   * unparseable or malformed one is also marked damaged. Every book it names is checked against
   * storage or the draft before anything acts on it, so a stale entry costs at most a write.
   *
   * Losing a journal costs more. A shard it names under `adding` is orphaned. A book it names under
   * `unsettled` can stay out of step with the draft until a save reaches it. Marking a damaged
   * journal lets the next save compare every book instead.
   *
   * @throws If storage rejects the read.
   */
  private async readShardJournal(): Promise<JournalRead> {
    const { sourceProjectId } = this;
    const raw = await this.storage.read(draftJournalKey(sourceProjectId));
    if (raw === undefined) return emptyShardJournal();
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isShardJournal(parsed)) return parsed;
      this.logger.warn(
        `Interlinearizer: shard journal for ${sourceProjectId} is malformed; treating as empty`,
      );
    } catch {
      this.logger.warn(
        `Interlinearizer: shard journal for ${sourceProjectId} is not valid JSON; treating as empty`,
      );
    }
    return { ...emptyShardJournal(), damaged: true };
  }

  /**
   * Writes the shard journal, or deletes it when it names nothing, so a settled draft leaves none
   * behind.
   *
   * @throws If storage rejects the write or the deletion.
   */
  private async writeShardJournal(journal: ShardJournal): Promise<void> {
    const key = draftJournalKey(this.sourceProjectId);
    if (
      journal.adding.length === 0 &&
      journal.removing.length === 0 &&
      (journal.unsettled ?? []).length === 0
    ) {
      await this.storage.delete(key);
      return;
    }
    await this.storage.write(key, JSON.stringify(journal));
  }
}
