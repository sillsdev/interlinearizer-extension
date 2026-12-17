import papi, { logger } from '@papi/frontend';
import type { DraftEnvelope, DraftStart, SessionEditArgs } from 'interlinearizer';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { getErrorMessage } from 'platform-bible-utils';
import type { HeardChange } from '../cache/pageClient';
import { DraftEnvelopeStore } from '../cache/draftEnvelope';
import type { SegmentationDispatch } from '../components/SegmentationStore';
import type { CommandReply } from '../types/command-reply';
import {
  analysisLanguagesChangeOutcomeOf,
  type AnalysisLanguagesChange,
} from '../types/analysis-languages-change';
import type { EditStep } from '../types/edit-step';
import type { InterlinearProjectSummary } from '../types/interlinear-project-summary';
import { isTextCountsByTag, type TextCountsByTag } from '../utils/text-counts';
import type {
  ProjectApi,
  ProjectViewOptions,
  DraftCopyResult,
  NewDraftConfig,
} from '../types/project-api';
import useLatestRef from './useLatestRef';
import useSessionChange from './useSessionChange';
import useSessionPages from './useSessionPages';
import useStoreMoveProgress from './useStoreMoveProgress';
import { isNewerModelVersionRefusal } from '../types/model-version';
import { isSessionKept } from '../types/session-kept';

/**
 * How long a move to the C# store may go without reporting progress before the view gives up on the
 * open.
 */
export const MOVE_STALL_MS = 60_000;

/** The session open on the source, with what opening it answered. */
type OpenedSession = Readonly<{
  sessionId: string;
  readOnly: boolean;
  hasFreeTranslations: boolean;
  projectMissing: boolean;
  onCSharpStore: boolean;
  projectsOpenOnCSharpStore: boolean;
  createdProject?: InterlinearProjectSummary;
  envelope: DraftEnvelopeStore;
}>;

const NO_ENVELOPE = new DraftEnvelopeStore(async () => {
  /* v8 ignore next -- a stand-in that no read is asked of, used until a session opens */
  throw new Error('Interlinearizer: no session is open');
});

/**
 * Keeps a session on the host over `sourceProjectId`: read-only on the Paratext 9 import
 * `importProjectId` when given, otherwise on `saveTargetId`. While projects open on the C# store,
 * the session edits that project itself, or creates one when the view names none. Otherwise it
 * edits the draft that saves to `saveTargetId`. It closes on unmount, and when the source, the
 * import, or the import's version changes. On the C# store, a change of `saveTargetId` opens a
 * fresh session on the new project, closing any session that is open. On a draft, New and Open have
 * the host start the draft over, then open a fresh session, which has nothing to undo. Undo, redo,
 * discards and boundary edits are commands to the session.
 *
 * Of the draft, the view holds only its envelope and the pages it shows. The whole analysis stays
 * on the host, which serves the view one page at a time.
 */
export default function useSessionProject(
  sourceProjectId: string,
  {
    saveTargetId,
    importProjectId,
    importVersion,
    bookId,
    scrRef,
    onProjectMissing,
    onProjectCreated,
  }: ProjectViewOptions,
): ProjectApi {
  const [opened, setOpened] = useState<OpenedSession>();
  const openedRef = useLatestRef(opened);
  const [isDraftNewer, setIsDraftNewer] = useState(false);
  const [openError, setOpenError] = useState<string>();
  const [moveStalled, setMoveStalled] = useState(false);
  /** Whether projects open on the C# store, as the host last said; `undefined` until it has. */
  const [storeOn, setStoreOn] = useState<boolean>();
  const moveStalledRef = useLatestRef(moveStalled);
  /** Bumped to open a fresh session on the same project. */
  const [openCount, setOpenCount] = useState(0);
  const [draftVersion, setDraftVersion] = useState(0);
  const [isSaving, setIsSaving] = useState(false);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const historyFlags = useRef({ canUndo: false, canRedo: false });
  const historyRevision = useRef(0);
  const revisionListeners = useRef(new Set<() => void>());
  /** Notes a move through the history, and what it leaves to undo and redo. */
  const noteHistory = useCallback((flags: { canUndo?: boolean; canRedo?: boolean }) => {
    historyRevision.current += 1;
    revisionListeners.current.forEach((listener) => listener());
    // Unchanged flags set no state, so the view does not render again for them.
    const next = { ...historyFlags.current, ...flags };
    if (next.canUndo !== historyFlags.current.canUndo) setCanUndo(next.canUndo);
    if (next.canRedo !== historyFlags.current.canRedo) setCanRedo(next.canRedo);
    historyFlags.current = next;
  }, []);
  const [hasFreeTranslations, setHasFreeTranslations] = useState(false);

  /** The interlinear project that the latest open saves to, if any. */
  const openingTargetRef = useRef<string | undefined>(undefined);
  /** The interlinear project that the open session was opened on, or was last told to save to. */
  const targetRef = useRef<string | undefined>(undefined);
  const saveTargetRef = useLatestRef(saveTargetId);
  const onProjectMissingRef = useLatestRef(onProjectMissing);
  const onProjectCreatedRef = useLatestRef(onProjectCreated);
  /** The project the view names now, which New or Open may change while a session opens. */
  const namedProjectRef = useLatestRef(importProjectId ?? saveTargetId);

  useEffect(() => {
    let isCurrent = true;
    const saveTarget = importProjectId === undefined ? saveTargetRef.current : undefined;
    const interlinearProjectId = importProjectId ?? saveTarget;
    openingTargetRef.current = saveTarget;
    let sessionId: string | undefined;
    const opening = (async () => {
      try {
        const reply: Omit<OpenedSession, 'envelope'> = JSON.parse(
          await papi.commands.sendCommand('interlinearizer.openSession', {
            sourceProjectId,
            ...(saveTarget !== undefined && { interlinearProjectId: saveTarget }),
            ...(importProjectId !== undefined && { importProjectId }),
          }),
        );
        ({ sessionId } = reply);
        const address = { sessionId };
        const envelope = new DraftEnvelopeStore(async () =>
          JSON.parse(await papi.commands.sendCommand('interlinearizer.getDraftEnvelope', address)),
        );
        if (isCurrent) await envelope.refresh();
        // A view whose move stalled shows that failure. Its cleanup closes the session.
        if (!isCurrent || moveStalledRef.current) return reply.sessionId;
        targetRef.current = reply.createdProject?.id ?? interlinearProjectId;
        if (reply.createdProject) openingTargetRef.current = reply.createdProject.id;
        if (reply.projectMissing && namedProjectRef.current === interlinearProjectId)
          onProjectMissingRef.current?.();
        if (reply.createdProject && namedProjectRef.current === undefined)
          onProjectCreatedRef.current?.(reply.createdProject);
        setOpened({ ...reply, envelope });
        setHasFreeTranslations(reply.hasFreeTranslations);
        noteHistory({ canUndo: false, canRedo: false });
        setDraftVersion((version) => version + 1);
        return reply.sessionId;
      } catch (e) {
        // A view gone meanwhile has nowhere to show the failure. Its cleanup closes any session that
        // opened.
        if (isCurrent) {
          logger.error(`Interlinearizer: failed to open a session on ${sourceProjectId}`, e);
          if (isNewerModelVersionRefusal(e)) setIsDraftNewer(true);
          else setOpenError(getErrorMessage(e));
        }
        return sessionId;
      }
    })();
    // Asked apart from the open, so that the answer arrives even when no session opens.
    (async () => {
      try {
        const on = await papi.commands.sendCommand('interlinearizer.projectsOpenOnCSharpStore');
        if (isCurrent) setStoreOn(on);
      } catch (e) {
        logger.error('Interlinearizer: could not ask whether projects open on the C# store', e);
      }
    })();
    return () => {
      isCurrent = false;
      setOpened(undefined);
      setIsDraftNewer(false);
      setOpenError(undefined);
      setMoveStalled(false);
      // Closed once opened, so a session still opening when the view moves on is not left open.
      opening
        .then((openedId) =>
          openedId === undefined
            ? undefined
            : papi.commands.sendCommand('interlinearizer.closeSession', { sessionId: openedId }),
        )
        .catch((e) => logger.error('Interlinearizer: failed to close a session', e));
    };
  }, [
    sourceProjectId,
    importProjectId,
    importVersion,
    openCount,
    noteHistory,
    saveTargetRef,
    onProjectMissingRef,
    onProjectCreatedRef,
    namedProjectRef,
    moveStalledRef,
  ]);

  const projectsOpenOnCSharpStore = opened ? opened.projectsOpenOnCSharpStore : storeOn;

  // On the C# store, a save target that changes while no session is open, as during a move or after
  // a failed open, needs a fresh open.
  useEffect(() => {
    if (opened || importProjectId !== undefined || !projectsOpenOnCSharpStore) return;
    if (openingTargetRef.current === saveTargetId) return;
    setOpenCount((count) => count + 1);
  }, [opened, importProjectId, projectsOpenOnCSharpStore, saveTargetId]);

  const sessionId = opened?.sessionId;
  const envelope = opened?.envelope ?? NO_ENVELOPE;

  // A draft's session follows the project that the draft saves to, keeping what there is to undo.
  // While projects open on the C# store, a session edits its project itself, so another project
  // needs a fresh session.
  useEffect(() => {
    if (!opened || opened.readOnly || targetRef.current === saveTargetId) return;
    targetRef.current = saveTargetId;
    if (opened.projectsOpenOnCSharpStore) {
      setOpened(undefined);
      setOpenCount((count) => count + 1);
      return;
    }
    papi.commands
      .sendCommand('interlinearizer.setSaveTarget', {
        sessionId: opened.sessionId,
        ...(saveTargetId !== undefined && { interlinearProjectId: saveTargetId }),
      })
      .catch((e) =>
        logger.error(`Interlinearizer: failed to save the draft to ${saveTargetId}`, e),
      );
  }, [opened, saveTargetId]);

  const detachFromProject = useCallback(async () => {
    /* v8 ignore next -- a project is deleted from a dialog over a view whose session has opened */
    if (sessionId === undefined) return;
    targetRef.current = undefined;
    try {
      await papi.commands.sendCommand('interlinearizer.detachFromProject', { sessionId });
      await envelope.refresh();
    } catch (e) {
      logger.error('Interlinearizer: failed to detach the draft from its project', e);
    }
  }, [sessionId, envelope]);
  const draft = useSyncExternalStore(
    useCallback((listener: () => void) => envelope.subscribe(listener), [envelope]),
    () => envelope.envelope,
  );
  const moveProgress = useStoreMoveProgress(
    sourceProjectId,
    importProjectId === undefined ? saveTargetId : undefined,
  );
  const moving =
    !opened &&
    openError === undefined &&
    !moveStalled &&
    !!moveProgress &&
    moveProgress.moved < moveProgress.total;
  const movedSoFar = moveProgress?.moved;
  useEffect(() => {
    if (!moving) return undefined;
    const timer = setTimeout(() => setMoveStalled(true), MOVE_STALL_MS);
    return () => clearTimeout(timer);
  }, [moving, movedSoFar]);
  const pages = useSessionPages({ sessionId, bookId, scrRef });
  const { client, heldClient } = pages;

  /** Fetches the draft's envelope again, logging a failure. */
  const refreshEnvelope = useCallback(() => {
    envelope
      .refresh()
      .catch((e) => logger.warn('Interlinearizer: could not read the draft again', e));
  }, [envelope]);

  /**
   * Fetches the draft's envelope again for a reported change, unless the change leaves the draft as
   * saved as it was.
   */
  const takeHeard = useCallback(
    ({ keepsUnsavedMark }: HeardChange) => {
      if (!keepsUnsavedMark) refreshEnvelope();
    },
    [refreshEnvelope],
  );

  useSessionChange(sessionId, (change) => {
    // With pages loaded, the client tells which changes its replies left out.
    if (!client) takeHeard(change);
  });
  useEffect(() => client?.subscribeHeard(takeHeard), [client, takeHeard]);

  /**
   * Marks the draft as a reply's changes leave it, and notes what the reply says is left to undo
   * and redo, telling each history listener.
   */
  const takeReply = useCallback(
    (reply: CommandReply) => {
      envelope.take(reply.changes, reply.dirty);
      noteHistory({ canUndo: reply.canUndo, canRedo: reply.canRedo });
      if ('hasFreeTranslations' in reply && typeof reply.hasFreeTranslations === 'boolean')
        setHasFreeTranslations(reply.hasFreeTranslations);
    },
    [envelope, noteHistory],
  );
  // Held, so that a reply to an edit sent while the next book loads still reaches the whole draft.
  useEffect(() => heldClient?.subscribeReplies(takeReply), [heldClient, takeReply]);

  /**
   * Sends an edit through the client so that its reply lands in the pages. Before the first pages
   * load, the edit goes straight to the session, and its reply updates only the whole draft.
   *
   * @returns The reply, or `undefined` when no session is open or the edit applied nothing.
   * @throws If the pages' outline has not loaded yet, or whatever the edit's command throws.
   */
  const sendEditOrThrow = useCallback(
    async (
      call: (args: SessionEditArgs) => Promise<string | undefined>,
    ): Promise<CommandReply | undefined> => {
      /* v8 ignore next -- edits come only from a view whose session has opened */
      if (sessionId === undefined) return undefined;
      if (!heldClient) {
        const json = await call({ sessionId, changeId: crypto.randomUUID() });
        const reply: CommandReply | undefined = json === undefined ? undefined : JSON.parse(json);
        if (reply) takeReply(reply);
        return reply;
      }
      return heldClient.send(async (changeId) => {
        const reply = await call({ sessionId, changeId });
        return reply === undefined ? undefined : JSON.parse(reply);
      });
    },
    [heldClient, sessionId, takeReply],
  );

  /**
   * Sends an edit through the client so that its reply lands in the pages. A failure is logged and
   * resolves `undefined`.
   */
  const sendEdit = useCallback(
    async (
      failing: string,
      call: (args: SessionEditArgs) => Promise<string | undefined>,
    ): Promise<CommandReply | undefined> => {
      try {
        return await sendEditOrThrow(call);
      } catch (e) {
        logger.error(`Interlinearizer: failed to ${failing}`, e);
        return undefined;
      }
    },
    [sendEditOrThrow],
  );

  const move = useCallback(
    async (
      command: 'interlinearizer.undoEdit' | 'interlinearizer.redoEdit',
    ): Promise<EditStep | undefined> => {
      let movedNothing = false;
      const reply = await sendEdit(command, async (args) => {
        const json = await papi.commands.sendCommand(command, args);
        movedNothing = json === undefined;
        return json;
      });
      // A failed move leaves the flags as they were, because no reply came to report them.
      if (movedNothing) {
        const side = command === 'interlinearizer.undoEdit' ? 'canUndo' : 'canRedo';
        noteHistory({ [side]: false });
      }
      return reply?.step;
    },
    [sendEdit, noteHistory],
  );

  /**
   * Starts the stored draft over from `from`, then opens a fresh session on whatever draft is
   * stored.
   *
   * @throws If the host cannot start the draft over. A failure before the host starts closing the
   *   session keeps that session, with its edits to undo; any later failure opens a fresh session
   *   on the draft stored before.
   */
  const startOver = useCallback(
    async (from: DraftStart) => {
      const kept = openedRef.current;
      // Dropped first, so that a save target changed meanwhile reaches the session that follows.
      setOpened(undefined);
      try {
        await papi.commands.sendCommand('interlinearizer.startDraftOver', {
          sourceProjectId,
          from,
        });
      } catch (e) {
        if (isSessionKept(e)) {
          setOpened(kept);
          throw e;
        }
        setOpenCount((count) => count + 1);
        throw e;
      }
      setOpenCount((count) => count + 1);
    },
    [sourceProjectId, openedRef],
  );

  const loadFromProject = useCallback(
    (interlinearProjectId: string) => startOver({ interlinearProjectId }),
    [startOver],
  );

  const newDraft = useCallback(
    (config: NewDraftConfig) =>
      startOver({
        analysisLanguages: config.analysisLanguages,
        ...(config.suggestedDescription !== undefined && {
          suggestedDescription: config.suggestedDescription,
        }),
      }),
    [startOver],
  );

  const commitDraft = useCallback(
    async (copy: (snapshot: DraftEnvelope, sessionId: string) => Promise<DraftCopyResult>) => {
      const snapshot = envelope.envelope;
      /* v8 ignore next -- the envelope is read only once the session has opened */
      if (!snapshot || isSaving || sessionId === undefined) return false;
      setIsSaving(true);
      try {
        const copied = await copy(snapshot, sessionId);
        // A copy from the C# store leaves the session's project as it was.
        if (!opened?.onCSharpStore) await envelope.refresh();
        return copied !== false;
      } finally {
        setIsSaving(false);
      }
    },
    [envelope, isSaving, sessionId, opened],
  );

  /**
   * Sends a discard, which replaces the draft's content wholesale.
   *
   * @throws If the pages' outline has not loaded yet, or whatever the discard's command throws.
   */
  const discard = useCallback(
    async (call: (args: SessionEditArgs) => Promise<string>) => {
      /* v8 ignore next -- a discard's command always replies */
      if (!(await sendEditOrThrow(call))) return;
      // The reply leaves out how the discard left the draft's unsaved mark.
      refreshEnvelope();
      setDraftVersion((version) => version + 1);
    },
    [sendEditOrThrow, refreshEnvelope],
  );

  const boundaries = useMemo<SegmentationDispatch>(
    () => ({
      merge: (secondSegmentStartRef) => {
        sendEdit('merge segments', (args) =>
          papi.commands.sendCommand('interlinearizer.mergeSegments', {
            ...args,
            secondSegmentStartRef,
          }),
        );
      },
      split: (tokenRef) => {
        sendEdit('split a segment', (args) =>
          papi.commands.sendCommand('interlinearizer.splitSegment', { ...args, tokenRef }),
        );
      },
      move: (fromRef, toRef) => {
        sendEdit('move a boundary', (args) =>
          papi.commands.sendCommand('interlinearizer.moveBoundary', { ...args, fromRef, toRef }),
        );
      },
    }),
    [sendEdit],
  );

  const setAnalysisLanguage = useCallback(
    (tag: string) => {
      /* v8 ignore next -- handed out only on the view of an open session */
      if (sessionId === undefined) return;
      papi.commands
        .sendCommand('interlinearizer.setAnalysisLanguage', { sessionId, analysisLanguage: tag })
        .catch((e) => logger.error(`Interlinearizer: failed to set the language to ${tag}`, e));
    },
    [sessionId],
  );

  const getDraftSnapshot = useCallback(() => envelope.envelope, [envelope]);
  const discardBook = useCallback(
    (bookCode: string) =>
      discard((args) =>
        papi.commands.sendCommand('interlinearizer.discardBook', { ...args, bookCode }),
      ),
    [discard],
  );
  const discardAll = useCallback(
    () => discard((args) => papi.commands.sendCommand('interlinearizer.discardAll', args)),
    [discard],
  );

  /**
   * Gives the draft new analysis languages as one undoable step, moving or deleting any text the
   * change names.
   *
   * @throws If no session is open, or whatever the edit's command throws.
   */
  const changeAnalysisLanguages = useCallback(
    async (change: AnalysisLanguagesChange) => {
      const call = (args: SessionEditArgs) =>
        papi.commands.sendCommand('interlinearizer.changeAnalysisLanguages', {
          ...args,
          analysisLanguages: change.analysisLanguages,
          ...(change.retag && { retag: { ...change.retag } }),
          ...(change.deleteTextOf !== undefined && { deleteTextOf: change.deleteTextOf }),
          ...(change.show && { show: { ...change.show } }),
        });
      if (sessionId === undefined)
        throw new Error('Interlinearizer: no session is open to change its analysis languages');
      return analysisLanguagesChangeOutcomeOf(await sendEditOrThrow(call));
    },
    [sessionId, sendEditOrThrow],
  );
  /**
   * Counts the draft's glosses and free translations under each language tag that has any.
   *
   * @returns The counts, or `{}` when the host's answer is malformed.
   * @throws If no session is open, or whatever the query throws.
   */
  const countLanguageText = useCallback(async (): Promise<TextCountsByTag> => {
    if (sessionId === undefined)
      throw new Error('Interlinearizer: no session is open to count its language text');
    const counts: unknown = JSON.parse(
      await papi.commands.sendCommand('interlinearizer.countLanguageText', { sessionId }),
    );
    return isTextCountsByTag(counts) ? counts : {};
  }, [sessionId]);
  const getHistoryRevision = useCallback(() => historyRevision.current, []);
  const subscribeToHistoryRevisions = useCallback((listener: () => void) => {
    revisionListeners.current.add(listener);
    return () => revisionListeners.current.delete(listener);
  }, []);
  const undo = useCallback(() => move('interlinearizer.undoEdit'), [move]);
  const redo = useCallback(() => move('interlinearizer.redoEdit'), [move]);

  return {
    isDraftLoading: !opened || !draft,
    isDraftNewer,
    openError,
    moveProgress: moving ? moveProgress : undefined,
    moveStalled,
    draft,
    draftVersion,
    dirty: draft?.dirty ?? false,
    onCSharpStore: opened?.onCSharpStore ?? false,
    projectsOpenOnCSharpStore,
    getDraftSnapshot,
    isSaving,
    commitDraft,
    loadFromProject,
    newDraft,
    discardBook,
    discardAll,
    changeAnalysisLanguages,
    countLanguageText,
    detachFromProject,
    canUndo,
    canRedo,
    getHistoryRevision,
    subscribeToHistoryRevisions,
    undo,
    redo,
    session: opened && {
      sessionId: opened.sessionId,
      readOnly: opened.readOnly,
      pages,
      client: heldClient,
      hasFreeTranslations,
      boundaries,
      setAnalysisLanguage,
    },
  };
}
