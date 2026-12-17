import type {
  AnalysisChange,
  AnalysisQuery,
  ChangeId,
  ReadonlyBook,
  SegmentationDelta,
  SessionAnalysisChange,
} from 'interlinearizer';
import {
  type AnalysisRepository,
  type ChangeSet,
  type DraftAnalysisRepository,
  type DraftState,
} from '../types/analysis-repository';
import { ReadOnlyAnalysisError } from '../types/read-only-analysis-error';
import { StoreOffError } from '../types/store-off-error';
import type { InterlinearProjectSummary } from '../types/interlinear-project-summary';
import type { CommandReply } from '../types/command-reply';
import type { EditStep } from '../types/edit-step';
import { booksMissingFrom } from '../utils/analysis-book';
import { isEmptyChangeSet, mergeChangeSets } from '../utils/change-set';
import { perfTimeAsync } from '../utils/perf-marks';
import { isSyncLocked } from '../utils/sync-write-lock';
import { missingBook, withFormCounts } from '../utils/reanchor-analysis';
import {
  booksResegmented,
  describeChange,
  describeScriptureEdit,
  type AppliedChange,
} from './analysisChanges';
import { assertApprovalRule } from './commands/approvalRule';
import { ChangeBuffer } from './commands/changeBuffer';
import { settleAll } from './draftRepository';
import { EditHistory, type EditOptions, type HistoryMove } from './editHistory';
import { reanchorRestored, reanchorStoredBook } from './reanchorPasses';
import { readTouchedPoolBuckets } from './sessionPages';
import type { AnalysisEditOutcome } from '../utils/edit-outcome';
import type { GlossRetagCounts } from '../utils/retag-glosses';
import type { LanguageTextCounts } from '../utils/text-counts';

/** BCP 47 tag for a language that cannot be determined. */
export const UNDETERMINED_LANGUAGE = 'und';

/**
 * What a session opens: a source project's draft, paired with the interlinear project it saves to
 * when it has one, or a Paratext 9 import on its own. On the C# store, which keeps no drafts, a
 * session opens the interlinear project itself. Every edit is stored in that project at once.
 */
export type SessionScope =
  | {
      kind: 'draft';
      sourceProjectId: string;
      /** The interlinear project the draft saves to; absent when it has none. */
      interlinearProjectId?: string;
    }
  | { kind: 'csharp'; sourceProjectId: string; interlinearProjectId: string }
  | { kind: 'pt9Import'; sourceProjectId: string; interlinearProjectId: string };

/** What opening a session tells its caller. */
export type OpenedSession = {
  /** Addresses the session in every later call. */
  sessionId: string;
  /** Whether the session refuses edits, as it does for a Paratext 9 import. */
  readOnly: boolean;
  /** Whether any segment of the opened analysis had a free translation when it opened. */
  hasFreeTranslations: boolean;
  /**
   * Whether the source project had no interlinear project of the id that the open named. The
   * session then opened on the draft, which saves to no project.
   */
  projectMissing: boolean;
  /** The books whose stored analysis could not be read, which the session opened without. */
  unreadableBooks: string[];
  /** Whether the session edits its interlinear project on the C# store, which keeps no draft. */
  onCSharpStore: boolean;
  /**
   * Whether the C# store was on, with a host to open it, when this session opened, as
   * {@link AnalysisSessions.setCSharpStore} turns on.
   */
  projectsOpenOnCSharpStore: boolean;
  /**
   * The interlinear project that the open created, because it named none while projects opened on
   * the C# store; `undefined` when it created none.
   */
  createdProject?: InterlinearProjectSummary;
};

/** How a session applies an edit. */
export type SessionEditOptions = {
  /** As {@link EditOptions}; given as a function, it is read from the session in the edit's turn. */
  unsavedMark?: EditOptions['unsavedMark'] | ((session: Session) => EditOptions['unsavedMark']);
  changeId?: ChangeId;
};

/** What an edit command returns besides what it stages. */
export type EditOutcome = {
  /** The books to re-anchor the draft to, with the staged changes in place. */
  reanchorTo?: readonly ReadonlyBook[];
  /** The step to record the edit as, which an undo or redo of the edit hands back. */
  step?: EditStep;
  /**
   * Asks the reply to say whether any segment of the draft that the edit leaves has a free
   * translation.
   */
  reportsFreeTranslations?: boolean;
  /** The token analyses that clearing glosses left empty, and so removed. */
  emptiedAnalysisIds?: string[];
  /** Where a catalog edit left the record it was aimed at. */
  outcome?: AnalysisEditOutcome;
  /** What changing the analysis languages moved, when it was asked to move glosses. */
  glossRetag?: GlossRetagCounts;
  /** What changing the analysis languages deleted, when it was asked to delete text. */
  deletedText?: LanguageTextCounts;
};

/** What a session answers an edit with. */
export type EditReply = CommandReply &
  Pick<EditOutcome, 'emptiedAnalysisIds' | 'outcome' | 'glossRetag' | 'deletedText'> & {
    /**
     * Whether any segment of the draft that the edit leaves has a free translation. Present only
     * when the edit's command asks for it.
     */
    hasFreeTranslations?: boolean;
  };

type DraftScope = Exclude<SessionScope, { kind: 'csharp' }>;

/** A session's scope paired with the repository that the scope opens. */
type SessionStore =
  | {
      /** Changes only when the project that the draft saves to changes. */
      scope: DraftScope;
      readonly repository: DraftAnalysisRepository;
    }
  | {
      scope: Extract<SessionScope, { kind: 'csharp' }>;
      readonly repository: AnalysisRepository;
    };

/** An open session, as seen by the commands sent to it. */
export type Session = SessionStore & {
  readonly id: string;
  /** Every edit to the session's analysis is applied through it, so that undo can revert each one. */
  readonly history: EditHistory;
  /** BCP 47 tag of the language that glosses are read and written in. */
  analysisLanguage: string;
};

/** What sessions reach projects and storage through. */
export interface SessionHost {
  /**
   * The summary of `interlinearProjectId` among `sourceProjectId`'s interlinear projects, or
   * `undefined` when the source has none by that id.
   */
  findProject(
    sourceProjectId: string,
    interlinearProjectId: string,
  ): Promise<InterlinearProjectSummary | undefined>;
  /**
   * Creates an interlinear project over the source project, with no analysis, in the analysis
   * languages given.
   */
  createProject(
    sourceProjectId: string,
    analysisLanguages: string[],
  ): Promise<InterlinearProjectSummary>;
  /**
   * The source project's draft repository. Every handle for a source reaches the same repository,
   * one call at a time.
   */
  openDraftRepository(sourceProjectId: string): DraftAnalysisRepository;
  /** Releases the source project's draft repository once the calls already queued on it settle. */
  releaseDraftRepository(sourceProjectId: string): Promise<void>;
  /** A read-only repository over the Paratext 9 import `interlinearProjectId`. */
  openPt9ImportRepository(interlinearProjectId: string): DraftAnalysisRepository;
  /**
   * A repository over the interlinear project `project` on the C# store. A host without it opens
   * each interlinear project other than an import on its draft.
   */
  openCSharpRepository?(project: InterlinearProjectSummary): Promise<AnalysisRepository>;
  /** Whether the C# store holds the analysis of the interlinear project `interlinearProjectId`. */
  isStoreProject(interlinearProjectId: string): Promise<boolean>;
  /**
   * Releases what the C# store holds open for the source project, which a later command on the
   * source opens again. A host that gives {@link openCSharpRepository} gives this too.
   */
  releaseCSharpSource?(sourceProjectId: string): Promise<void>;
  /** The platform's interface languages, most preferred first. */
  getInterfaceLanguages(): Promise<string[]>;
  /** Starts reading the source project's whole text afresh, without waiting on the read. */
  startTextRead(sourceProjectId: string): Promise<void>;
  /** Ends the source project's whole-text read. */
  stopTextRead(sourceProjectId: string): Promise<void>;
  /**
   * Holds the source project's whole-text read from fetching or tokenizing books until `until`
   * settles.
   */
  holdTextRead(sourceProjectId: string, until: Promise<unknown>): void;
  /**
   * The source project's book, segmented by the boundaries that `segmentation` sets in it, or
   * `undefined` when the host holds no tokenized copy of the book. Reads nothing.
   */
  heldBook(
    sourceProjectId: string,
    bookId: string,
    segmentation: SegmentationDelta | undefined,
  ): ReadonlyBook | undefined;
  /**
   * Reads the source project's book, tokenized one segment per verse, and makes it the book whose
   * edits are reported.
   *
   * @returns `undefined` when the project has no text for the book.
   */
  getOpenVerseBook(sourceProjectId: string, bookId: string): Promise<ReadonlyBook | undefined>;
  /** Tells listeners what a change to a session's analysis touched. */
  reportChange(change: SessionAnalysisChange): void;
}

/** How many of a session's latest replies it keeps, to answer an edit sent again. */
const KEPT_REPLIES = 16;

/**
 * Describes what an applied change touched, reading each book as segmented by the boundaries that
 * the change leaves.
 */
async function describeApplied(
  host: SessionHost,
  session: Session,
  applied: AppliedChange,
): Promise<AnalysisChange> {
  const { segmentation } = await session.repository.getScope();
  const { sourceProjectId } = session.scope;
  return describeChange(session.repository, applied, (bookId) =>
    host.heldBook(sourceProjectId, bookId, segmentation),
  );
}

/** Reports `change` unless it touched nothing, saying so when it `keepsUnsavedMark`. */
function report(
  host: SessionHost,
  session: Session,
  change: AnalysisChange,
  changeId: string,
  keepsUnsavedMark = false,
) {
  if (change.books.length === 0 && change.analysisIds.length === 0 && change.queries.length === 0)
    return;
  host.reportChange({
    sessionId: session.id,
    changeId,
    ...change,
    ...(keepsUnsavedMark && { keepsUnsavedMark }),
  });
}

/**
 * Returns what an applied change touched, and reports that unless the change touched nothing. Reads
 * each book as segmented by the boundaries that the change leaves.
 */
async function reportApplied(
  host: SessionHost,
  session: Session,
  applied: AppliedChange,
  changeId: string,
): Promise<AnalysisChange> {
  const change = await describeApplied(host, session, applied);
  report(host, session, change, changeId);
  return change;
}

/** Replies to an applied change, reporting what it touched. */
async function replyTo(
  host: SessionHost,
  session: Session,
  applied: AppliedChange,
  changeId: string,
): Promise<CommandReply> {
  const { books } = await reportApplied(host, session, applied, changeId);
  const pool = await readTouchedPoolBuckets(session.repository, applied);
  return {
    changeId,
    changes: applied.changes,
    ...pool,
    resegmentedBooks: booksResegmented(applied),
    staleTranslationBooks: books
      .filter(({ staleTranslations }) => staleTranslations)
      .map(({ bookId }) => bookId),
    staleGlossBooks: books.filter(({ staleGlosses }) => staleGlosses).map(({ bookId }) => bookId),
    canUndo: session.history.canUndo,
    canRedo: session.history.canRedo,
    // The C# store commits each edit, so nothing is left unsaved.
    ...(session.scope.kind === 'csharp' && { dirty: false }),
  };
}

/**
 * Re-anchors the session's draft to `book` and reports what the pass changed. When `unreported` is
 * given, the pass is added to it instead of reported.
 *
 * The pass is recorded in the session's history only when the draft links into the book or holds
 * boundary edits in it. An undo or redo re-anchors only the books whose passes are recorded.
 */
async function reanchorNow(
  host: SessionHost,
  session: Session,
  book: ReadonlyBook,
  unreported?: AnalysisChange[],
): Promise<void> {
  const applied = await reanchorStoredBook(session.repository, session.history, book);
  if (!applied) return;
  const change = await describeApplied(host, session, applied);
  if (unreported) unreported.push(change);
  else report(host, session, change, crypto.randomUUID(), true);
}

/**
 * Re-anchors the session's draft to `book`'s current text, as no undo step, unless the session last
 * re-anchored the book to that text. Until the session first re-anchors a book, a book that storage
 * records as anchored to that text is only noted as passed.
 *
 * @throws Whatever reading the draft or applying the changes throws; nothing is applied, and the
 *   book is not counted as re-anchored.
 * @throws Whatever describing the applied changes throws; the changes stay applied.
 */
async function reanchorUnlessAnchored(
  host: SessionHost,
  entry: OpenSession,
  book: ReadonlyBook,
  unreported?: AnalysisChange[],
): Promise<void> {
  const { session, anchoredVersions, storedVersions } = entry;
  if (anchoredVersions.get(book.bookRef) === book.textVersion) return;
  const stored = storedVersions.get(book.bookRef);
  storedVersions.delete(book.bookRef);
  if (stored === book.textVersion) session.history.notePass(book);
  else await reanchorNow(host, session, book, unreported);
  anchoredVersions.set(book.bookRef, book.textVersion);
}

/**
 * Applies an edit's staged changes as one undo step, re-anchored to `reanchorTo`. The snapshots
 * that the changes write record their form's count, in each verse that the host holds text for.
 * Drops the stored anchor stamp of each book that `reanchorTo` names, in storage and in
 * `storedVersions`. No stamp could stay true there, because an undo can restore the book's analysis
 * anchored to older text.
 *
 * @throws As {@link AnalysisSessions.edit} does.
 */
async function applyStaged(
  host: SessionHost,
  session: Session,
  storedVersions: Map<string, string> | undefined,
  buffer: ChangeBuffer,
  staged: ChangeSet,
  reanchorTo: void | readonly ReadonlyBook[],
  options: Pick<EditOptions, 'unsavedMark' | 'step'>,
): Promise<AppliedChange & { step?: EditStep }> {
  await buffer.assertLinkedAnalysesStored();
  await assertApprovalRule(buffer, session.repository);
  const scope = staged.scope?.after ?? (await session.repository.getScope());
  if (scope.analysisLanguages.length === 0) {
    staged.scope = {
      before: staged.scope?.before ?? scope,
      after: { ...scope, analysisLanguages: [session.analysisLanguage] },
    };
  }
  const { sourceProjectId } = session.scope;
  const counted = withFormCounts(staged, (bookId) =>
    host.heldBook(sourceProjectId, bookId, undefined),
  );
  const reanchored =
    reanchorTo && reanchorTo.length > 0
      ? await reanchorRestored(session.repository)(counted, reanchorTo)
      : undefined;
  const changes = reanchored ? mergeChangeSets(counted, reanchored) : counted;
  const { unsavedMark, step } = options;
  const unanchored = reanchorTo?.map(({ bookRef }) => bookRef);
  const applied = await session.history.apply(changes, {
    unsavedMark,
    step,
    ...(unanchored && { unanchored }),
  });
  unanchored?.forEach((bookCode) => storedVersions?.delete(bookCode));
  if (unsavedMark) await noteIfEmpty(session);
  return { ...applied, ...(step && { step }) };
}

/** A session whose repository keeps a draft, as it does everywhere but on the C# store. */
export type DraftSession = Session & Extract<SessionStore, { scope: DraftScope }>;

function isOnDraft(store: SessionStore): store is Extract<SessionStore, { scope: DraftScope }> {
  return store.scope.kind !== 'csharp';
}

/**
 * Asserts that the session keeps a draft, for a draft-only action that `act` names in the error.
 *
 * @throws {Error} If the session keeps no draft, as on the C# store.
 */
export function assertOnDraft(session: Session, act: string): asserts session is DraftSession {
  if (!isOnDraft(session))
    throw new Error(
      `Interlinearizer: session ${session.id} edits ${session.scope.interlinearProjectId} on the C# store, which keeps no draft to ${act}`,
    );
}

/**
 * The state of the session's draft; a session with no draft reads as saved and whole.
 *
 * @throws Whatever {@link AnalysisRepository.exportAll} throws.
 */
export async function draftStateOf(store: SessionStore): Promise<DraftState> {
  return isOnDraft(store)
    ? store.repository.getDraftState()
    : { ...(await store.repository.getState()), dirty: false, unreadableBooks: [] };
}

async function noteIfEmpty(session: Session): Promise<void> {
  if ((await session.repository.getState()).empty) session.history.noteEmpty();
}

/** Runs `step`, calling `markApplied` when the session's history applied anything meanwhile. */
async function noticingApplies<T>(
  session: Session,
  markApplied: () => void,
  step: () => Promise<T>,
): Promise<T> {
  const before = session.history.applied;
  try {
    return await step();
  } finally {
    if (session.history.applied !== before) markApplied();
  }
}

type OpenSession = {
  session: Session;
  /** Settles once every command sent to the session so far has settled; never rejects. */
  queue: Promise<unknown>;
  /**
   * `'closing'` from the moment a close is sent. Once the session is unreachable, the state holds
   * the close, which settles once the repository is released.
   */
  state: 'open' | 'closing' | { closed: Promise<void> };
  /**
   * The latest replies, by change id, oldest first. A reply that rejects before its change applied
   * anything is dropped.
   */
  replies: Map<string, Promise<EditReply | undefined>>;
  /** What each pass to a book's edited text changed, by book, until the edit is reported. */
  editPasses: Map<string, AnalysisChange[]>;
  /**
   * The `textVersion` that the session last anchored each book to, as the book opened or its text
   * arrived. A book that opened with no text maps to `''`.
   */
  anchoredVersions: Map<string, string>;
  /**
   * The `textVersion` that storage recorded each book as anchored to when the session opened, for
   * each book the session has not yet re-anchored.
   */
  storedVersions: Map<string, string>;
  /** The `textVersion` of the latest text passed in for each book, whether read or edited. */
  deliveredVersions: Map<string, string>;
  /** How many texts have been passed in for each book, whether read or edited. */
  deliveryCounts: Map<string, number>;
  /** Settles once every pass of the whole-text read sent so far has settled; never rejects. */
  readPasses: Promise<void>;
  /** The start of the source's whole-text read, set from the session's first ask for it. */
  textRead?: Promise<void>;
};

/**
 * The open sessions, at most one per source project. Each runs the commands sent to it one at a
 * time, in the order they were sent.
 */
export class AnalysisSessions {
  private readonly host: SessionHost;

  private readonly sessions = new Map<string, OpenSession>();

  private readonly sessionsBySource = new Map<string, OpenSession>();

  /**
   * Each source project's opens and closes, chained so an open never interleaves with the close of
   * the session it replaces.
   */
  private readonly lifecycles = new Map<string, Promise<unknown>>();

  /**
   * The id of the project that an open naming no project created for each source project, kept
   * until an open of that source succeeds, so that a retry reopens it rather than creating
   * another.
   */
  private readonly unopenedCreations = new Map<string, string>();

  /** The upper-cased ids of the source projects that Send/Receive blocks edits on. */
  private syncLockedProjectIds: readonly string[] = [];

  /** Whether sessions opened from now on open their interlinear project on the C# store. */
  private onCSharpStore = false;

  constructor(host: SessionHost) {
    this.host = host;
  }

  /**
   * Sets the source projects whose sessions refuse edits while Send/Receive runs, replacing those
   * set before. The ids must be upper-cased.
   */
  setSyncLockedSources(projectIds: readonly string[]): void {
    this.syncLockedProjectIds = projectIds;
  }

  /**
   * Turns on or off opening each later session's interlinear project, other than a Paratext 9
   * import, on the C# store. A session there edits the project itself rather than a draft. Off
   * until turned on, which activation does unless the stored choice is off or cannot be read.
   */
  setCSharpStore(on: boolean): void {
    this.onCSharpStore = on;
  }

  /**
   * Guards a write that is made outside any session's edits, such as a copy or a delete, on the
   * source project `sourceProjectId`.
   *
   * @throws {ReadOnlyAnalysisError} If Send/Receive blocks edits on `sourceProjectId`.
   */
  refuseWritesWhileSyncLocked(sourceProjectId: string): void {
    if (isSyncLocked(this.syncLockedProjectIds, sourceProjectId)) {
      throw new ReadOnlyAnalysisError(
        `Interlinearizer: ${sourceProjectId} is read-only while Send/Receive runs`,
      );
    }
  }

  /** Whether a session opened now opens its interlinear project on the C# store. */
  opensOnCSharpStore(): boolean {
    return this.onCSharpStore && this.host.openCSharpRepository !== undefined;
  }

  /**
   * Opens a session read-only on the Paratext 9 import `importProjectId` when given, otherwise on
   * the source project's draft, which saves to `interlinearProjectId` when given. When the source
   * has no project of the id named, the session opens on the draft, which then saves to no project.
   * A draft that holds analysis is then marked unsaved, unless the missing project was an import,
   * which the draft never saved to. While {@link setCSharpStore} is on and the host can open the C#
   * store, a session on a named interlinear project other than an import edits that project there
   * rather than a draft. Otherwise, an open of a project that the store holds is refused, because
   * the draft lacks that project's analysis. While the store is on, an open that names no project
   * creates a project there and edits it. When no open of the source has succeeded since such an
   * open created a project and failed, it reopens that project instead. Opening closes the source's
   * earlier session, if any. The new session starts on what storage holds, with nothing to undo.
   * Opening builds the repository's indexes. It reads none of the source's text;
   * {@link startTextRead} starts that.
   *
   * The session starts on the opened scope's first analysis language. When the scope lists none, it
   * starts on the platform's first interface language, or {@link UNDETERMINED_LANGUAGE} when the
   * platform lists none either. A project that the open creates lists that same language.
   *
   * @throws {Error} If both ids are given, or an id names a project of the wrong kind.
   * @throws {StoreOffError} If the session would open the named project on its draft, and the C#
   *   store holds that project's analysis.
   * @throws Whatever creating or finding the project, checking whether the C# store holds it,
   *   opening it on the C# store, loading the scope's analysis, or marking the draft unsaved
   *   throws; the source is left with no session.
   */
  open(
    sourceProjectId: string,
    interlinearProjectId?: string,
    importProjectId?: string,
  ): Promise<OpenedSession> {
    return this.onLifecycle(sourceProjectId, async () => {
      if (interlinearProjectId !== undefined && importProjectId !== undefined)
        throw new Error(
          `Interlinearizer: cannot open a session on both ${interlinearProjectId} and the Paratext 9 import ${importProjectId}`,
        );
      const replaced = this.sessionsBySource.get(sourceProjectId);
      if (replaced) await this.closeNow(replaced);

      const named = importProjectId ?? interlinearProjectId;
      // The C# store keeps no draft to hold work before a project exists.
      const createdProject =
        named === undefined && this.opensOnCSharpStore()
          ? await this.projectForUnnamedOpen(sourceProjectId)
          : undefined;
      const project =
        createdProject ??
        (named === undefined ? undefined : await this.host.findProject(sourceProjectId, named));
      if (project && Boolean(project.pt9Import) !== (importProjectId !== undefined))
        throw new Error(
          importProjectId === undefined
            ? `Interlinearizer: cannot save a draft to the Paratext 9 import ${named}`
            : `Interlinearizer: ${named} is not a Paratext 9 import`,
        );
      if (
        project &&
        !project.pt9Import &&
        !this.opensOnCSharpStore() &&
        (await this.host.isStoreProject(project.id))
      )
        throw new StoreOffError(
          `Interlinearizer: ${project.id} is on the C# store, which is off, so it was not opened`,
        );
      const projectMissing = named !== undefined && !project;
      const store = await this.openScope(sourceProjectId, project);
      const { repository } = store;
      const opened = await draftStateOf(store);
      // Kept unsaved, because the draft is all that is left of the missing project's work.
      if (projectMissing && importProjectId === undefined && !opened.empty && !opened.dirty)
        await repository.apply({ intent: 'detachFromProject' });
      const session: Session = {
        ...store,
        id: crypto.randomUUID(),
        history: new EditHistory(repository, reanchorRestored(repository), () =>
          this.refuseWhileSyncLocked(session),
        ),
        analysisLanguage:
          (await repository.getScope()).analysisLanguages[0] ?? (await this.fallbackLanguage()),
      };
      const entry: OpenSession = {
        session,
        state: 'open',
        queue: Promise.resolve(),
        replies: new Map(),
        editPasses: new Map(),
        anchoredVersions: new Map(),
        storedVersions: new Map(Object.entries(opened.anchoredVersions)),
        deliveredVersions: new Map(),
        deliveryCounts: new Map(),
        readPasses: Promise.resolve(),
      };
      if (opened.empty) session.history.noteEmpty();
      this.unopenedCreations.delete(sourceProjectId);
      this.sessions.set(session.id, entry);
      this.sessionsBySource.set(sourceProjectId, entry);
      return {
        sessionId: session.id,
        readOnly: repository.capabilities.readOnly,
        hasFreeTranslations: opened.hasFreeTranslations,
        projectMissing,
        unreadableBooks: opened.unreadableBooks,
        onCSharpStore: store.scope.kind === 'csharp',
        projectsOpenOnCSharpStore: this.opensOnCSharpStore(),
        ...(createdProject && { createdProject }),
      };
    });
  }

  /**
   * Closes the session, refusing every command sent to it from now on. Resolves once the commands
   * sent before have settled and its repository is released. Closing a session that is not open
   * does nothing.
   */
  close(sessionId: string): Promise<void> {
    const entry = this.sessions.get(sessionId);
    if (!entry) return Promise.resolve();
    if (entry.state === 'open') entry.state = 'closing';
    return this.onLifecycle(entry.session.scope.sourceProjectId, () => this.closeNow(entry));
  }

  /**
   * Closes the source project's session, if any, then runs `step` before any later open of the
   * source. A session opened afterward starts on what `step` leaves stored.
   *
   * @throws Whatever closing the session or `step` throws.
   */
  closeAndRun<T>(sourceProjectId: string, step: () => Promise<T>): Promise<T> {
    return this.onLifecycle(sourceProjectId, async () => {
      const open = this.sessionsBySource.get(sourceProjectId);
      if (open) await this.closeNow(open);
      return step();
    });
  }

  /**
   * Closes every session, including any whose open is still underway. Settles after every close has
   * settled.
   *
   * @throws Whatever a failing close throws.
   */
  async closeAll(): Promise<void> {
    await Promise.all(this.lifecycles.values());
    await settleAll([...this.sessions.keys()].map((sessionId) => this.close(sessionId)));
  }

  /**
   * Sets the language that the session's glosses are read and written in, unchecked against the
   * languages its draft lists. A read-only session takes it too, since it changes nothing stored. A
   * switch to a different language is reported as a change that names every query whose answer is
   * read in that language.
   *
   * @throws {Error} If the session is not open.
   */
  setAnalysisLanguage(sessionId: string, analysisLanguage: string): Promise<void> {
    return this.run(sessionId, async (session) => {
      if (session.analysisLanguage === analysisLanguage) return;
      session.analysisLanguage = analysisLanguage;
      report(
        this.host,
        session,
        {
          books: [],
          analysisIds: [],
          forms: [],
          queries: ['getCatalogRows', 'getConcordance', 'getSegments'],
        },
        crypto.randomUUID(),
        true,
      );
    });
  }

  /**
   * Starts reading the session source's whole text, unless the session has already started it. The
   * read lasts until the session closes. Waits on no command sent to the session.
   *
   * @throws {Error} If the session is not open.
   */
  startTextRead(sessionId: string): Promise<void> {
    const entry = this.sessions.get(sessionId);
    if (entry?.state !== 'open') {
      return Promise.reject(new Error(`Interlinearizer: no session ${sessionId} is open`));
    }
    entry.textRead ??= this.host.startTextRead(entry.session.scope.sourceProjectId);
    return entry.textRead;
  }

  /**
   * Runs `command` on the session once every command sent to it before has settled.
   *
   * @throws {Error} If the session is not open.
   * @throws Whatever `command` throws; later commands still run.
   */
  run<T>(sessionId: string, command: (session: Session) => Promise<T>): Promise<T> {
    const entry = this.sessions.get(sessionId);
    if (entry?.state !== 'open') {
      return Promise.reject(new Error(`Interlinearizer: no session ${sessionId} is open`));
    }
    const result = entry.queue.then(() => command(entry.session));
    entry.queue = result.catch(() => {});
    return result;
  }

  /**
   * Runs `edit` as {@link run} does, refusing it on a read-only session without running it.
   *
   * @throws {ReadOnlyAnalysisError} If the session is read-only.
   * @throws {Error} If the session is not open.
   * @throws Whatever `edit` throws; later commands still run.
   */
  runEdit<T>(sessionId: string, edit: (session: Session) => Promise<T>): Promise<T> {
    const entry = this.sessions.get(sessionId);
    if (entry?.session.repository.capabilities.readOnly) {
      return Promise.reject(
        new ReadOnlyAnalysisError(`Interlinearizer: session ${sessionId} is read-only`),
      );
    }
    const result = this.run(sessionId, edit);
    if (entry) this.host.holdTextRead(entry.session.scope.sourceProjectId, result);
    return result;
  }

  /**
   * Runs `command` as one edit of the session's analysis, in the session's turn. What it stages
   * applies as one undo step, marking the draft unsaved unless `options` says otherwise. A command
   * staging nothing applies nothing. When the draft lists no analysis languages, the step adds the
   * session's analysis language.
   *
   * When `command` returns books to re-anchor to, the step also re-anchors the draft, as the staged
   * changes leave it, to each book's text in turn.
   *
   * Reports what the changes touched. An edit sent again under a change id that the session has
   * applied gets that edit's reply, or its error, and applies nothing.
   *
   * @returns The changes applied, naming `intent`, with the pool buckets they touched, the step
   *   they were recorded as, and the rest of what `command` returns besides the books to re-anchor
   *   to and the free-translation request.
   * @throws {ReadOnlyAnalysisError} If the session is read-only, or Send/Receive blocks edits on
   *   its source.
   * @throws {ApprovalRuleError} If the changes would give a token or segment a second approved
   *   link, or put a token in a second approved phrase; nothing is applied.
   * @throws {LinkedAnalysisDeleteError} If a link that the changes keep would name an analysis that
   *   isn't stored once they apply; nothing is applied.
   * @throws {Error} If the session is not open.
   * @throws Whatever the command, reading the draft, or applying its changes throws; nothing is
   *   applied.
   * @throws Whatever reading the touched pool buckets or describing the change throws; the changes
   *   stay applied.
   * @throws Whatever marking the draft saved throws; the changes stay applied.
   */
  async edit(
    sessionId: string,
    intent: string,
    command: (buffer: ChangeBuffer, session: Session) => Promise<void | EditOutcome>,
    options?: SessionEditOptions,
  ): Promise<EditReply> {
    const { changeId = crypto.randomUUID(), unsavedMark } = options ?? {};
    const entry = this.sessions.get(sessionId);
    const reply = await this.once(sessionId, changeId, (markApplied) =>
      this.runAnalysisEdit(sessionId, (session) =>
        noticingApplies(session, markApplied, async (): Promise<EditReply> => {
          const buffer = new ChangeBuffer(session.repository);
          const { reanchorTo, step, reportsFreeTranslations, ...outcome } =
            (await perfTimeAsync(`${intent}:stage`, () => command(buffer, session))) ?? {};
          const editOptions = {
            unsavedMark: typeof unsavedMark === 'function' ? unsavedMark(session) : unsavedMark,
            step,
          };
          const freeTranslations = async () =>
            reportsFreeTranslations
              ? {
                  hasFreeTranslations: (await session.repository.getState()).hasFreeTranslations,
                }
              : {};
          const staged = buffer.toChangeSet(intent);
          if (!isEmptyChangeSet(staged)) {
            const applied = await perfTimeAsync(`${intent}:apply`, () =>
              applyStaged(
                this.host,
                session,
                entry?.storedVersions,
                buffer,
                staged,
                reanchorTo,
                editOptions,
              ),
            );
            const answered = await perfTimeAsync(`${intent}:reply`, () =>
              replyTo(this.host, session, applied, changeId),
            );
            return {
              ...answered,
              ...(applied.step && { step: applied.step }),
              ...outcome,
              ...(await freeTranslations()),
            };
          }
          if (editOptions.unsavedMark === 'clear') {
            await session.history.markRestoredClean();
            await noteIfEmpty(session);
          }
          const extra = { ...outcome, ...(await freeTranslations()) };
          return {
            changeId,
            changes: { intent },
            poolBuckets: {},
            poolAnalyses: [],
            resegmentedBooks: [],
            staleTranslationBooks: [],
            staleGlossBooks: [],
            canUndo: session.history.canUndo,
            canRedo: session.history.canRedo,
            ...extra,
          };
        }),
      ),
    );
    /* v8 ignore next -- defensive: only a caller reusing the change id of an empty undo gets none */
    if (!reply) throw new Error(`Interlinearizer: change ${changeId} was not an edit`);
    return reply;
  }

  /**
   * Stages `command` in the session's turn and reports what it would change, applying nothing. A
   * read-only session answers too.
   *
   * @returns The changes `command` staged, naming `intent`.
   * @throws {Error} If the session is not open.
   * @throws Whatever the command throws.
   */
  preview(
    sessionId: string,
    intent: string,
    command: (buffer: ChangeBuffer, session: Session) => Promise<unknown>,
  ): Promise<ChangeSet> {
    return this.run(sessionId, async (session) => {
      const buffer = new ChangeBuffer(session.repository);
      await command(buffer, session);
      return buffer.toChangeSet(intent);
    });
  }

  /**
   * Reverts the session's latest edit not yet undone, re-anchoring what it restores to the current
   * text of each book re-anchored since. Marks the draft saved when it restores content the draft
   * was saved with, and unsaved otherwise.
   *
   * Reports what the undo touched under `changeId`, named afresh when absent. An undo sent again
   * under a change id the session has applied gets that undo's reply, or its error, undoing nothing
   * more.
   *
   * @returns What the repository reports that the undo changed, re-anchoring included, with the
   *   pool buckets that the undo touched, or `undefined` when there is none.
   * @throws {ReadOnlyAnalysisError} If the session is read-only, or Send/Receive blocks edits on
   *   its source.
   * @throws {Error} If the session is not open.
   * @throws Whatever re-anchoring or applying the changes throws; nothing is applied, and the edit
   *   stays the next to undo.
   * @throws Whatever reading the touched pool buckets or describing the change throws; the undo
   *   stays applied.
   * @throws Whatever marking the draft saved throws; the undo stays applied.
   */
  undo(
    sessionId: string,
    changeId: string = crypto.randomUUID(),
  ): Promise<CommandReply | undefined> {
    return this.moveThroughHistory(sessionId, changeId, (history) => history.undo());
  }

  /**
   * Redoes the session's latest undone edit, re-anchoring what it restores to the current text of
   * each book re-anchored since. Marks the draft saved when it restores content the draft was saved
   * with, and unsaved otherwise.
   *
   * Reports what the redo touched under `changeId`, named afresh when absent. A redo sent again
   * under a change id the session has applied gets that redo's reply, or its error, redoing nothing
   * more.
   *
   * @returns What the repository reports that the redo changed, re-anchoring included, with the
   *   pool buckets that the redo touched, or `undefined` when there is none.
   * @throws {ReadOnlyAnalysisError} If the session is read-only, or Send/Receive blocks edits on
   *   its source.
   * @throws {Error} If the session is not open.
   * @throws Whatever re-anchoring or applying the changes throws; nothing is applied, and the edit
   *   stays the next to redo.
   * @throws Whatever reading the touched pool buckets or describing the change throws; the redo
   *   stays applied.
   * @throws Whatever marking the draft saved throws; the redo stays applied.
   */
  redo(
    sessionId: string,
    changeId: string = crypto.randomUUID(),
  ): Promise<CommandReply | undefined> {
    return this.moveThroughHistory(sessionId, changeId, (history) => history.redo());
  }

  /**
   * In the session's turn, sets the project that the session's draft saves to:
   * `interlinearProjectId`, or none when it is absent. What there is to undo is kept.
   *
   * @throws {ReadOnlyAnalysisError} If the session is read-only.
   * @throws {Error} If the session is not open, the session edits a project on the C# store, the
   *   source project has no interlinear project `interlinearProjectId`, or that project is a
   *   Paratext 9 import; the target is left as it was.
   * @throws Whatever finding the project throws; the target is left as it was.
   */
  setSaveTarget(sessionId: string, interlinearProjectId: string | undefined): Promise<void> {
    return this.runEdit(sessionId, async (session) => {
      assertOnDraft(session, 'save to another project');
      const { sourceProjectId } = session.scope;
      const scope = await this.resolveScope(sourceProjectId, interlinearProjectId);
      if (!scope)
        throw new Error(
          `Interlinearizer: source project ${sourceProjectId} has no interlinear project ${interlinearProjectId}`,
        );
      if (scope.kind === 'pt9Import')
        throw new Error(
          `Interlinearizer: cannot save a draft to the Paratext 9 import ${interlinearProjectId}`,
        );
      session.scope = scope;
    });
  }

  /**
   * In the session's turn, leaves the session's draft with no project to save to, now that its
   * project is deleted. No state that the history holds counts as saved any more, and the draft is
   * marked unsaved.
   *
   * An empty draft has nothing to lose, so its saved states are the exception. The current state
   * stays saved when the draft is empty, as does each empty state that the session opened on or
   * saved.
   *
   * @throws {ReadOnlyAnalysisError} If the session is read-only.
   * @throws {Error} If the session is not open, or edits a project on the C# store.
   * @throws Whatever reading the draft or marking it unsaved throws.
   */
  detachFromProject(sessionId: string): Promise<void> {
    return this.runEdit(sessionId, async (session) => {
      assertOnDraft(session, 'detach from its project');
      const draft = session.repository;
      session.scope = { kind: 'draft', sourceProjectId: session.scope.sourceProjectId };
      const { empty, dirty } = await draft.getDraftState();
      session.history.forgetSaves(empty && !dirty);
      if (!empty && !dirty) await draft.apply({ intent: 'detachFromProject' });
    });
  }

  /**
   * In the session's turn, forgets every edit that the source project's session could undo or redo,
   * so that none writes over changes made elsewhere since. Does nothing when the source has no
   * session open or only a read-only one.
   */
  clearHistory(sourceProjectId: string): Promise<void> {
    const entry = this.writableEntry(sourceProjectId);
    if (!entry) return Promise.resolve();
    return this.run(entry.session.id, async () => entry.session.history.clear());
  }

  /** Whether an open session edits the interlinear project `interlinearProjectId` on the C# store. */
  editsOnCSharpStore(interlinearProjectId: string): boolean {
    return [...this.sessions.values()].some(
      ({ session: { scope } }) =>
        scope.kind === 'csharp' && scope.interlinearProjectId === interlinearProjectId,
    );
  }

  /** The id of the session open on the source project, or `undefined` when the source has none open. */
  sessionIdFor(sourceProjectId: string): string | undefined {
    return this.sessionsBySource.get(sourceProjectId)?.session.id;
  }

  /**
   * Re-anchors the draft of the source project's session to `book`'s current text, in the session's
   * turn and as no undo step. What a later undo or redo restores into the book is re-anchored to
   * that text too. A book the text lacks is passed as a book with no segments. Does nothing when
   * the source has no session open or only a read-only one, or when the session last re-anchored
   * the book to the same text. Until the session first re-anchors the book, it also does nothing
   * when storage records the book as anchored to that text. When `edited`, what the pass changes is
   * reported with the edit to the book's text, by {@link reportScriptureEdit}, rather than on its
   * own.
   *
   * A pass not `edited` is the whole-text read's. It joins the session's turn only once the read's
   * pass before it settles, so that a command sent meanwhile waits for one pass at most. It does
   * nothing when a later text of the book has been passed since, or when a close is sent to the
   * session before the pass reaches its turn.
   *
   * @throws Whatever reading the draft or applying the changes throws; nothing is applied.
   * @throws Whatever describing the applied changes throws; the changes stay applied.
   */
  reanchorBook(sourceProjectId: string, book: ReadonlyBook, edited = false): Promise<void> {
    const entry = this.writableEntry(sourceProjectId);
    if (!entry) return Promise.resolve();
    const { session, editPasses, deliveredVersions, deliveryCounts } = entry;
    deliveredVersions.set(book.bookRef, book.textVersion);
    deliveryCounts.set(book.bookRef, (deliveryCounts.get(book.bookRef) ?? 0) + 1);
    if (edited) {
      return this.run(session.id, async () => {
        const unreported = editPasses.get(book.bookRef) ?? [];
        editPasses.set(book.bookRef, unreported);
        await reanchorUnlessAnchored(this.host, entry, book, unreported);
      });
    }
    return this.runReadPass(entry, async () => {
      if (deliveredVersions.get(book.bookRef) !== book.textVersion) return;
      await reanchorUnlessAnchored(this.host, entry, book);
    });
  }

  /**
   * Re-anchors the session's draft to the current text of `bookId` when the session opens the book,
   * in the session's turn and as no undo step. Commands sent later see the re-anchored draft. Does
   * nothing when the session is not open or is read-only, when the source has no text for the book,
   * or when the session last re-anchored the book to the same text. Until the session first
   * re-anchors the book, it also does nothing when storage records the book as anchored to that
   * text.
   *
   * @throws Whatever reading the book or the draft, or applying the changes, throws; nothing is
   *   applied, and the next open of the book tries again.
   * @throws Whatever describing the applied changes throws; the changes stay applied.
   */
  reanchorOpenedBook(sessionId: string, bookId: string): Promise<void> {
    const entry = this.sessions.get(sessionId);
    if (entry?.state !== 'open' || entry.session.repository.capabilities.readOnly) {
      return Promise.resolve();
    }
    return this.run(sessionId, async (session) => {
      const book = await this.host.getOpenVerseBook(session.scope.sourceProjectId, bookId);
      if (book) await reanchorUnlessAnchored(this.host, entry, book);
      else entry.anchoredVersions.set(bookId, '');
    });
  }

  /**
   * Reports an edit to the source project's book through the session open on the source, in that
   * session's turn. The report names the book whole, along with what each pass to the edited text
   * changed. Does nothing when the source has no session open.
   *
   * @throws {Error} If the session is closing.
   */
  reportScriptureEdit(sourceProjectId: string, bookId: string): Promise<void> {
    const entry = this.sessionsBySource.get(sourceProjectId);
    if (!entry) return Promise.resolve();
    return this.run(entry.session.id, async (session) => {
      const passes = entry.editPasses.get(bookId) ?? [];
      entry.editPasses.delete(bookId);
      report(this.host, session, describeScriptureEdit(bookId, passes), crypto.randomUUID(), true);
    });
  }

  /**
   * Reports through the session open on the source project, in that session's turn, that its
   * whole-text read moved. The report names the read status, and names the catalog too when
   * `formsChanged`. The report also says that it leaves the draft as saved as it was. Does nothing
   * when the source has no session open.
   *
   * @throws {Error} If the session is closing.
   */
  reportTextReadProgress(sourceProjectId: string, formsChanged: boolean): Promise<void> {
    const entry = this.sessionsBySource.get(sourceProjectId);
    if (!entry) return Promise.resolve();
    return this.run(entry.session.id, async (session) => {
      const queries: AnalysisQuery[] = ['getTextReadStatus'];
      if (formsChanged) queries.push('getCatalogRows');
      report(
        this.host,
        session,
        { books: [], analysisIds: [], forms: [], queries },
        crypto.randomUUID(),
        true,
      );
    });
  }

  /**
   * Re-anchors the draft of the source project's session, as {@link reanchorBook} does, to each book
   * the text lacks. A book the text lacks is a linked book that `textBookIds` does not list. The
   * pass is the whole-text read's, so it waits as {@link reanchorBook} describes. It skips a book
   * whose text has been passed to {@link reanchorBook} after this call, because `textBookIds`
   * predates that text.
   *
   * @throws Whatever reading the draft or applying the changes throws; the books before stay
   *   re-anchored.
   * @throws Whatever describing the applied changes throws; the failing book's pass stays applied,
   *   as do those before it.
   */
  reanchorMissingBooks(sourceProjectId: string, textBookIds: readonly string[]): Promise<void> {
    const entry = this.writableEntry(sourceProjectId);
    if (!entry) return Promise.resolve();
    const { session, anchoredVersions, storedVersions, deliveryCounts } = entry;
    const countsBefore = new Map(deliveryCounts);
    return this.runReadPass(entry, async () => {
      const missing = booksMissingFrom(
        await session.repository.findLinkedBooks(),
        textBookIds,
      ).filter((bookCode) => deliveryCounts.get(bookCode) === countsBefore.get(bookCode));
      await missing.reduce<Promise<void>>(async (previous, bookCode) => {
        await previous;
        // The versions are dropped first, because describing the pass can fail after the pass applies.
        anchoredVersions.delete(bookCode);
        storedVersions.delete(bookCode);
        await reanchorNow(this.host, session, missingBook(bookCode));
      }, Promise.resolve());
    });
  }

  /**
   * Settles once every command and pass of the whole-text read sent so far to the source project's
   * session has settled, at once when the source has no session open. Never rejects.
   */
  async settled(sourceProjectId: string): Promise<void> {
    const entry = this.sessionsBySource.get(sourceProjectId);
    await entry?.readPasses;
    await entry?.queue;
  }

  /** Moves through the session's history by `move`, as {@link undo} describes. */
  private moveThroughHistory(
    sessionId: string,
    changeId: string,
    move: (history: EditHistory) => Promise<HistoryMove | undefined>,
  ): Promise<CommandReply | undefined> {
    return this.once(sessionId, changeId, (markApplied) =>
      this.runAnalysisEdit(sessionId, (session) =>
        noticingApplies(session, markApplied, async () => {
          const moved = await move(session.history);
          if (!moved) return undefined;
          const reply = await replyTo(this.host, session, moved, changeId);
          return { ...reply, ...(moved.step && { step: moved.step }), dirty: moved.dirty };
        }),
      ),
    );
  }

  /**
   * Answers with the reply to `changeId`, running `send` only when the session keeps no reply to
   * that change id. Forgets a reply that rejects before `send` marks its change applied, so that
   * the change can be sent again. Keeps one that rejects after, so that sending it again applies
   * nothing.
   */
  private once<R extends EditReply | undefined>(
    sessionId: string,
    changeId: string,
    send: (markApplied: () => void) => Promise<R>,
  ): Promise<R | EditReply | undefined> {
    let applied = false;
    const entry = this.sessions.get(sessionId);
    const kept = entry?.replies.get(changeId);
    if (kept) return kept;
    const reply = send(() => {
      applied = true;
    });
    if (!entry) return reply;
    entry.replies.set(changeId, reply);
    if (entry.replies.size > KEPT_REPLIES) entry.replies.delete([...entry.replies.keys()][0]);
    reply.catch(() => {
      if (!applied && entry.replies.get(changeId) === reply) entry.replies.delete(changeId);
    });
    return reply;
  }

  /**
   * Runs `edit` in the session's command queue. Refuses `edit` if, when `edit`'s turn comes,
   * Send/Receive blocks edits on the session's source.
   *
   * @throws {ReadOnlyAnalysisError} If the session is read-only, or Send/Receive blocks edits on
   *   its source.
   * @throws {Error} If the session is not open.
   * @throws Whatever `edit` throws; later commands still run.
   */
  private runAnalysisEdit<T>(
    sessionId: string,
    edit: (session: Session) => Promise<T>,
  ): Promise<T> {
    return this.runEdit(sessionId, async (session) => {
      this.refuseWhileSyncLocked(session);
      return edit(session);
    });
  }

  /** @throws {ReadOnlyAnalysisError} If Send/Receive blocks edits on the session's source. */
  private refuseWhileSyncLocked(session: Session): void {
    if (isSyncLocked(this.syncLockedProjectIds, session.scope.sourceProjectId)) {
      throw new ReadOnlyAnalysisError(
        `Interlinearizer: session ${session.id} is read-only while Send/Receive runs`,
      );
    }
  }

  /** The source project's open session, unless it has none or only a read-only one. */
  private writableEntry(sourceProjectId: string): OpenSession | undefined {
    const entry = this.sessionsBySource.get(sourceProjectId);
    return entry && !entry.session.repository.capabilities.readOnly ? entry : undefined;
  }

  /**
   * Runs `pass` in the session's turn once the whole-text read's passes sent before have settled.
   * Skips `pass` when a close is sent to the session before `pass` reaches its turn.
   */
  private runReadPass(entry: OpenSession, pass: () => Promise<void>): Promise<void> {
    const result = entry.readPasses.then(() =>
      entry.state === 'open'
        ? this.run(entry.session.id, async () => {
            if (entry.state === 'open') await pass();
          })
        : undefined,
    );
    entry.readPasses = result.catch(() => {});
    return result;
  }

  /**
   * Finds the project that an earlier open naming no project created but failed to open, or else
   * creates one and records it for such a retry.
   */
  private async projectForUnnamedOpen(sourceProjectId: string): Promise<InterlinearProjectSummary> {
    const unopenedId = this.unopenedCreations.get(sourceProjectId);
    const unopened =
      unopenedId === undefined
        ? undefined
        : await this.host.findProject(sourceProjectId, unopenedId);
    if (unopened) return unopened;
    const created = await this.host.createProject(sourceProjectId, [await this.fallbackLanguage()]);
    this.unopenedCreations.set(sourceProjectId, created.id);
    return created;
  }

  /**
   * The platform's first interface language, or {@link UNDETERMINED_LANGUAGE} when the platform
   * lists none.
   */
  private async fallbackLanguage(): Promise<string> {
    return (await this.host.getInterfaceLanguages())[0] || UNDETERMINED_LANGUAGE;
  }

  /**
   * The scope and repository of a session on the source project's interlinear project `project`, or
   * on the source's draft when `project` is absent.
   */
  private async openScope(
    sourceProjectId: string,
    project: InterlinearProjectSummary | undefined,
  ): Promise<SessionStore> {
    if (!project) {
      return {
        scope: { kind: 'draft', sourceProjectId },
        repository: this.host.openDraftRepository(sourceProjectId),
      };
    }
    const interlinearProjectId = project.id;
    if (project.pt9Import) {
      return {
        scope: { kind: 'pt9Import', sourceProjectId, interlinearProjectId },
        repository: this.host.openPt9ImportRepository(interlinearProjectId),
      };
    }
    if (this.host.openCSharpRepository && this.opensOnCSharpStore()) {
      try {
        return {
          scope: { kind: 'csharp', sourceProjectId, interlinearProjectId },
          repository: await this.host.openCSharpRepository(project),
        };
      } catch (e) {
        // The open's own failure is the one to report; a failed release only leaves the source open.
        await this.host.releaseCSharpSource?.(sourceProjectId).catch(() => {});
        throw e;
      }
    }
    return {
      scope: { kind: 'draft', sourceProjectId, interlinearProjectId },
      repository: this.host.openDraftRepository(sourceProjectId),
    };
  }

  /**
   * Resolves the scope for a session on the source project, paired with `interlinearProjectId` when
   * given. Answers `undefined` when the source has no such project.
   */
  private async resolveScope(
    sourceProjectId: string,
    interlinearProjectId: string | undefined,
  ): Promise<DraftScope | undefined> {
    if (interlinearProjectId === undefined) return { kind: 'draft', sourceProjectId };
    const project = await this.host.findProject(sourceProjectId, interlinearProjectId);
    if (!project) return undefined;
    return {
      kind: project.pt9Import ? 'pt9Import' : 'draft',
      sourceProjectId,
      interlinearProjectId,
    };
  }

  /**
   * Closes the session, releasing its repository only once. Every later call returns the first
   * close, so each caller hears whether that close failed.
   */
  private closeNow(entry: OpenSession): Promise<void> {
    if (typeof entry.state !== 'object') entry.state = { closed: this.release(entry) };
    return entry.state.closed;
  }

  /**
   * Makes the session unreachable by id or source. Once the commands sent to it settle, ends the
   * whole-text read that the session asked for, and releases what its store holds open.
   */
  private async release(entry: OpenSession): Promise<void> {
    const { id, scope } = entry.session;
    this.sessions.delete(id);
    this.sessionsBySource.delete(scope.sourceProjectId);
    await entry.queue;
    if (entry.textRead) await this.host.stopTextRead(scope.sourceProjectId);
    if (scope.kind === 'draft') await this.host.releaseDraftRepository(scope.sourceProjectId);
    if (scope.kind === 'csharp') await this.host.releaseCSharpSource?.(scope.sourceProjectId);
  }

  /** Runs `step` once every open and close of the source project enqueued before has settled. */
  private onLifecycle<T>(sourceProjectId: string, step: () => Promise<T>): Promise<T> {
    const result = (this.lifecycles.get(sourceProjectId) ?? Promise.resolve()).then(step);
    let settled: Promise<void>;
    const cleanup = () => {
      if (this.lifecycles.get(sourceProjectId) === settled) this.lifecycles.delete(sourceProjectId);
    };
    settled = result.then(cleanup, cleanup);
    this.lifecycles.set(sourceProjectId, settled);
    return result;
  }
}
