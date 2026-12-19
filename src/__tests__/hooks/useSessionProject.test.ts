/// <reference types="jest" />

import papi, { logger } from '@papi/frontend';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useEvent } from 'platform-bible-react';
import useSessionProject, { MOVE_STALL_MS } from '../../hooks/useSessionProject';
import type { ScopeRecord } from '../../types/analysis-repository';
import type { InterlinearProjectSummary } from '../../types/interlinear-project-summary';
import {
  fakeHost,
  hostSettled,
  relayChange,
  relayMoveProgress,
  replyOnCSharpStore,
  CREATED_PROJECT,
  replyProjectMissing,
  serveNetworkEvents,
  STORED_PROJECT,
} from '../cache/fake-host';
import { glossing, ref } from '../cache/session-source';
import { makeVerseBook } from '../test-helpers';
import { sessionKept } from '../../types/session-kept';

const SCR_REF = { book: 'GEN', chapterNum: 1, verseNum: 1 };

type ViewProps = Partial<Record<'saveTargetId' | 'importProjectId' | 'importVersion', string>>;

/** The message of the error that refuses a draft stamped past this build's model version. */
const NEWER_DRAFT_REFUSAL =
  'Interlinearizer: draft for source project src has model version 2, which is newer than this build supports (1)';

/**
 * Renders the hook over the source `src`, saving to `saveTargetId` or viewing `importProjectId`,
 * calling `onProjectMissing` when its session opens on a missing project, and `onProjectCreated`
 * when its session creates a project.
 */
function renderProject(
  saveTargetId?: string,
  importProjectId?: string,
  onProjectMissing?: () => void,
  onProjectCreated?: (project: InterlinearProjectSummary) => void,
) {
  const initialProps: ViewProps = { saveTargetId, importProjectId };
  return renderHook(
    (props: ViewProps) =>
      useSessionProject('src', {
        saveTargetId: props.saveTargetId,
        importProjectId: props.importProjectId,
        importVersion: props.importVersion,
        bookId: 'GEN',
        scrRef: SCR_REF,
        onProjectMissing,
        onProjectCreated,
      }),
    { initialProps },
  );
}

/** Renders the hook with no book open, so that no pages load. */
function renderWithoutBook() {
  return renderHook(() =>
    useSessionProject('src', {
      saveTargetId: undefined,
      importProjectId: undefined,
      importVersion: undefined,
      bookId: undefined,
      scrRef: SCR_REF,
    }),
  );
}

/** How often the WebView has read a session's draft envelope. */
function envelopeReads(): number {
  return jest
    .mocked(papi.commands.sendCommand)
    .mock.calls.filter(([command]) => command === 'interlinearizer.getDraftEnvelope').length;
}

/** Renders the hook and waits until its session's draft and pages have loaded. */
async function renderLoaded() {
  const host = await fakeHost();
  const rendered = renderProject();
  await waitFor(() => expect(rendered.result.current.session?.client).toBeDefined());
  return { host, ...rendered };
}

/**
 * Renders the hook as {@link renderLoaded} does, then leaves only the latest render's change
 * listeners for the host to relay changes to, as the platform does.
 */
async function renderCurrent() {
  const loaded = await renderLoaded();
  jest.mocked(useEvent).mockClear();
  loaded.rerender({});
  return loaded;
}

describe('useSessionProject', () => {
  it('opens a session on the source, showing its draft once it has loaded', async () => {
    await fakeHost();

    const { result } = renderProject();

    expect(result.current.isDraftLoading).toBe(true);
    await waitFor(() => expect(result.current.isDraftLoading).toBe(false));
    expect(result.current.draft?.analysisLanguages).toStrictEqual(['en']);
    expect(papi.commands.sendCommand).toHaveBeenCalledWith('interlinearizer.openSession', {
      sourceProjectId: 'src',
    });
  });

  it('opens the session on the interlinear project the draft saves to', async () => {
    await fakeHost();

    renderProject('proj-1');

    await waitFor(() =>
      expect(papi.commands.sendCommand).toHaveBeenCalledWith('interlinearizer.openSession', {
        sourceProjectId: 'src',
        interlinearProjectId: 'proj-1',
      }),
    );
  });

  it('closes a session that opens after the view has unmounted', async () => {
    await fakeHost();
    const { unmount } = renderProject();

    unmount();

    await waitFor(() =>
      expect(papi.commands.sendCommand).toHaveBeenCalledWith('interlinearizer.closeSession', {
        sessionId: expect.any(String),
      }),
    );
  });

  it('closes its session once unmounted', async () => {
    const { result, unmount } = await renderLoaded();
    const sessionId = result.current.session?.sessionId;

    unmount();

    await waitFor(() =>
      expect(papi.commands.sendCommand).toHaveBeenCalledWith('interlinearizer.closeSession', {
        sessionId,
      }),
    );
  });

  it('marks the draft unsaved for its own edit without reading the draft again', async () => {
    const { result } = await renderCurrent();
    const reads = envelopeReads();

    await glossWell(result, 'spring');

    expect(result.current.dirty).toBe(true);
    expect(envelopeReads()).toBe(reads);
  });

  it("reads the draft's envelope without its analysis or boundaries", async () => {
    const { result } = await renderLoaded();

    expect(result.current.draft).not.toHaveProperty('analysis');
    expect(result.current.draft).not.toHaveProperty('segmentation');
  });

  it("does not render again for an edit that leaves the draft's envelope as it was", async () => {
    await fakeHost();
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useSessionProject('src', {
        saveTargetId: undefined,
        importProjectId: undefined,
        importVersion: undefined,
        bookId: 'GEN',
        scrRef: SCR_REF,
      });
    });
    await waitFor(() => expect(result.current.session?.client).toBeDefined());
    await glossWell(result, 'spring');
    const before = renders;

    await glossWell(result, 'ground');

    expect(renders).toBe(before);
  });

  it('reads the draft again once the session reports a change it did not send', async () => {
    const { result, host } = await renderCurrent();

    await act(async () => {
      await host.sessions.edit(
        result.current.session?.sessionId ?? '',
        'writeGloss',
        glossing('well', 'spring'),
      );
    });

    await waitFor(() => expect(result.current.dirty).toBe(true));
  });

  it('reads the draft again on a reported change while no pages are loaded', async () => {
    await fakeHost();
    const { result } = renderHook(() =>
      useSessionProject('src', {
        saveTargetId: undefined,
        importProjectId: undefined,
        importVersion: undefined,
        bookId: undefined,
        scrRef: SCR_REF,
      }),
    );
    await waitFor(() => expect(result.current.isDraftLoading).toBe(false));
    const reads = envelopeReads();

    relayChange({
      sessionId: result.current.session?.sessionId,
      changeId: 'reported',
      books: [],
      analysisIds: [],
      forms: [],
      queries: [],
    });

    await waitFor(() => expect(envelopeReads()).toBe(reads + 1));
  });

  it('leaves the draft saved, reading nothing again, for a re-anchor pass the session reports', async () => {
    const { result, host } = await renderCurrent();
    const edited = makeVerseBook([
      { sid: 'GEN 29:1', text: 'Then Jacob went on his long journey' },
      { sid: 'GEN 29:2', text: 'And he looked, and behold a well' },
      { sid: 'GEN 29:4', text: 'And Jacob said' },
    ]);
    const reads = envelopeReads();

    await act(async () => {
      await host.sessions.reanchorBook('src', edited);
    });

    expect(result.current.dirty).toBe(false);
    expect(envelopeReads()).toBe(reads);
  });

  it('reads nothing again for the passes of a Scripture edit the session reports', async () => {
    const { result, host } = await renderCurrent();
    const edited = makeVerseBook([
      { sid: 'GEN 29:1', text: 'Then Jacob went on his long journey' },
      { sid: 'GEN 29:2', text: 'And he looked, and behold a well' },
      { sid: 'GEN 29:4', text: 'And Jacob said' },
    ]);
    const reads = envelopeReads();

    await act(async () => {
      await host.sessions.reanchorBook('src', edited, true);
      await host.sessions.reportScriptureEdit('src', 'GEN');
    });

    expect(result.current.dirty).toBe(false);
    expect(envelopeReads()).toBe(reads);
  });
});

/** Glosses "well" through the hook's session, as a gloss input would. */
async function glossWell(result: { current: ReturnType<typeof useSessionProject> }, value: string) {
  await act(async () => {
    await result.current.session?.client?.send((changeId) =>
      papi.commands
        .sendCommand('interlinearizer.writeGloss', {
          sessionId: result.current.session?.sessionId ?? '',
          changeId,
          tokenRef: ref('well'),
          surfaceText: 'well',
          value,
        })
        .then((reply) => JSON.parse(reply)),
    );
  });
}

/** A reply in the shape that the host gives a discard, for an edit that changed nothing. */
const EMPTY_REPLY = JSON.stringify({
  changeId: 'c',
  changes: { intent: 'x' },
  poolBuckets: {},
  poolAnalyses: [],
  resegmentedBooks: [],
  staleTranslationBooks: [],
  staleGlossBooks: [],
  canUndo: true,
  canRedo: false,
  hasFreeTranslations: true,
});

/**
 * Holds the first open, as a move does, until the returned function is called; later opens get the
 * host's answer.
 */
function holdOpen(): () => void {
  const answer = jest.mocked(papi.commands.sendCommand).getMockImplementation();
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let opens = 0;
  jest.mocked(papi.commands.sendCommand).mockImplementation(async (...call) => {
    if (call[0] === 'interlinearizer.openSession') {
      opens += 1;
      if (opens === 1) await held;
    }
    return answer?.(...call);
  });
  return release;
}

describe('useSessionProject moving to the C# store', () => {
  beforeEach(serveNetworkEvents);

  /** Relays the host's progress of moving `proj-1` over `src`. */
  function relayMove(moved: number, total: number): void {
    relayMoveProgress({ sourceProjectId: 'src', interlinearProjectId: 'proj-1', moved, total });
  }

  it('shows how far the move of the project it opens has got while the session opens', () => {
    jest.mocked(papi.commands.sendCommand).mockImplementation(() => new Promise(() => {}));
    const { result } = renderProject('proj-1');

    relayMove(5, 10);

    expect(result.current.moveProgress).toStrictEqual({ moved: 5, total: 10 });
  });

  it('shows no progress once the move has finished', () => {
    jest.mocked(papi.commands.sendCommand).mockImplementation(() => new Promise(() => {}));
    const { result } = renderProject('proj-1');

    relayMove(10, 10);

    expect(result.current.moveProgress).toBeUndefined();
  });

  describe('giving up on a move that stops reporting', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('opens a session whose slow move keeps reporting progress', async () => {
      await fakeHost();
      const release = holdOpen();
      const { result } = renderProject('proj-1');

      relayMove(1, 10);
      act(() => jest.advanceTimersByTime(MOVE_STALL_MS - 1));
      relayMove(5, 10);
      act(() => jest.advanceTimersByTime(MOVE_STALL_MS - 1));
      relayMove(10, 10);
      release();

      await waitFor(() => expect(result.current.isDraftLoading).toBe(false));
      expect(result.current.moveStalled).toBe(false);
    });

    it(`fails the open once its move goes ${MOVE_STALL_MS} ms without reporting progress`, () => {
      jest.mocked(papi.commands.sendCommand).mockImplementation(() => new Promise(() => {}));
      const { result } = renderProject('proj-1');

      relayMove(5, 10);
      act(() => jest.advanceTimersByTime(MOVE_STALL_MS));

      expect(result.current.moveStalled).toBe(true);
      expect(result.current.moveProgress).toBeUndefined();
    });

    it('never reports a stall for an open that failed partway through its move', async () => {
      jest.mocked(papi.commands.sendCommand).mockImplementation(async (...call) => {
        if (call[0] === 'interlinearizer.openSession') throw new Error('apply failed');
        return new Promise(() => {});
      });
      const { result } = renderProject('proj-1');
      relayMove(5, 10);
      await waitFor(() => expect(result.current.openError).toBe('apply failed'));

      act(() => jest.advanceTimersByTime(MOVE_STALL_MS));

      expect(result.current.moveStalled).toBe(false);
    });

    it('never fails an open whose move does not report', () => {
      jest.mocked(papi.commands.sendCommand).mockImplementation(() => new Promise(() => {}));
      const { result } = renderProject('proj-1');

      act(() => jest.advanceTimersByTime(MOVE_STALL_MS * 2));

      expect(result.current.moveStalled).toBe(false);
    });

    it('keeps a stalled open failed when the session opens late', async () => {
      await fakeHost();
      const release = holdOpen();
      const { result } = renderProject('proj-1');
      relayMove(5, 10);
      act(() => jest.advanceTimersByTime(MOVE_STALL_MS));

      release();
      await waitFor(() => expect(envelopeReads()).toBe(1));

      expect(result.current.session).toBeUndefined();
      expect(result.current.moveStalled).toBe(true);
    });

    it('closes the session that a stalled open got late once unmounted', async () => {
      await fakeHost();
      const release = holdOpen();
      const { unmount } = renderProject('proj-1');
      relayMove(5, 10);
      act(() => jest.advanceTimersByTime(MOVE_STALL_MS));
      release();
      await waitFor(() => expect(envelopeReads()).toBe(1));

      unmount();

      await waitFor(() =>
        expect(papi.commands.sendCommand).toHaveBeenCalledWith('interlinearizer.closeSession', {
          sessionId: expect.any(String),
        }),
      );
    });
  });

  it('shows no progress once the session has opened', async () => {
    await fakeHost();
    const { result } = renderProject('proj-1');
    await waitFor(() => expect(result.current.isDraftLoading).toBe(false));

    relayMove(5, 10);

    expect(result.current.moveProgress).toBeUndefined();
  });
});

describe('useSessionProject history', () => {
  it('undoes an edit through the session, handing back its step', async () => {
    const { result } = await renderLoaded();
    await glossWell(result, 'spring');
    expect(result.current.canUndo).toBe(true);

    let step: unknown;
    await act(async () => {
      step = await result.current.undo();
    });

    expect(step).toStrictEqual({ location: ref('well') });
    expect(result.current).toMatchObject({ canUndo: false, canRedo: true });
  });

  it('shows an undo back to the saved draft as saved, without reading the draft again', async () => {
    const { result } = await renderCurrent();
    await glossWell(result, 'spring');
    const reads = envelopeReads();

    await act(async () => {
      await result.current.undo();
    });

    expect(result.current.dirty).toBe(false);
    expect(envelopeReads()).toBe(reads);
  });

  it('shows a redo away from the saved draft as unsaved, without reading the draft again', async () => {
    const { result } = await renderCurrent();
    await glossWell(result, 'spring');
    await act(async () => {
      await result.current.undo();
    });
    const reads = envelopeReads();

    await act(async () => {
      await result.current.redo();
    });

    expect(result.current.dirty).toBe(true);
    expect(envelopeReads()).toBe(reads);
  });

  it('redoes an undone edit through the session', async () => {
    const { result } = await renderLoaded();
    await glossWell(result, 'spring');
    await act(async () => {
      await result.current.undo();
    });

    let step: unknown;
    await act(async () => {
      step = await result.current.redo();
    });

    expect(step).toStrictEqual({ location: ref('well') });
    expect(result.current).toMatchObject({ canUndo: true, canRedo: false });
  });

  it("reads the draft as the session's latest read of it stands", async () => {
    const { result } = await renderLoaded();

    expect(result.current.getDraftSnapshot()).toBe(result.current.draft);
  });

  it('finds nothing to undo in a fresh session', async () => {
    const { result } = await renderLoaded();

    let step: unknown = 'none yet';
    await act(async () => {
      step = await result.current.undo();
    });

    expect(step).toBeUndefined();
    expect(result.current.canUndo).toBe(false);
  });

  it('tells each history listener when the history moves, until it unsubscribes', async () => {
    const { result } = await renderLoaded();
    const listener = jest.fn();
    const unsubscribe = result.current.subscribeToHistoryRevisions(listener);
    const before = result.current.getHistoryRevision();

    await glossWell(result, 'spring');
    unsubscribe();
    await glossWell(result, 'pit');

    expect(listener).toHaveBeenCalledTimes(1);
    expect(result.current.getHistoryRevision()).toBeGreaterThan(before);
  });

  it('logs an undo the session refuses', async () => {
    const { result } = await renderLoaded();
    jest.mocked(papi.commands.sendCommand).mockRejectedValueOnce(new Error('read-only'));

    await act(async () => {
      await result.current.undo();
    });

    expect(logger.error).toHaveBeenCalledWith(
      'Interlinearizer: failed to interlinearizer.undoEdit',
      expect.any(Error),
    );
  });

  it('keeps the edit to undo when an undo fails', async () => {
    const { result } = await renderLoaded();
    await glossWell(result, 'spring');
    jest.mocked(papi.commands.sendCommand).mockRejectedValueOnce(new Error('closed'));

    await act(async () => {
      await result.current.undo();
    });

    expect(result.current).toMatchObject({ canUndo: true, canRedo: false });
  });

  it('keeps the edit to undo when there is nothing to redo', async () => {
    const { result } = await renderLoaded();
    await glossWell(result, 'spring');

    let step: unknown = 'none yet';
    await act(async () => {
      step = await result.current.redo();
    });

    expect(step).toBeUndefined();
    expect(result.current).toMatchObject({ canUndo: true, canRedo: false });
  });
});

describe('useSessionProject saving', () => {
  it('saves the draft as it stands through its session, reading it again once saved', async () => {
    const { result } = await renderLoaded();
    await glossWell(result, 'spring');
    const copy = jest.fn(async () => true);

    let saved: boolean | undefined;
    await act(async () => {
      saved = await result.current.commitDraft(copy);
    });

    expect(saved).toBe(true);
    expect(copy).toHaveBeenCalledWith(
      expect.objectContaining({ sourceProjectId: 'src' }),
      result.current.session?.sessionId,
    );
    expect(result.current.isSaving).toBe(false);
  });

  it('reports a copy that did not land as unsaved', async () => {
    const { result } = await renderLoaded();

    let saved: boolean | undefined;
    await act(async () => {
      saved = await result.current.commitDraft(async () => false);
    });

    expect(saved).toBe(false);
  });

  it('holds a second save while one runs', async () => {
    const { result } = await renderLoaded();
    let finish: (copied: boolean) => void = () => {};
    let first: Promise<boolean> | undefined;
    act(() => {
      first = result.current.commitDraft(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
    });
    expect(result.current.isSaving).toBe(true);

    let second: boolean | undefined;
    await act(async () => {
      second = await result.current.commitDraft(async () => true);
    });
    await act(async () => {
      finish(true);
      await first;
    });

    expect(second).toBe(false);
  });
});

describe('useSessionProject starting over', () => {
  it('opens a fresh session on a new, empty draft', async () => {
    const { result } = await renderLoaded();
    const { sessionId } = result.current.session ?? {};
    const version = result.current.draftVersion;
    await glossWell(result, 'spring');

    await act(async () => {
      result.current.newDraft({ analysisLanguages: ['fr'], suggestedDescription: 'N' });
    });

    await waitFor(() => expect(result.current.session?.sessionId).not.toBe(sessionId));
    await waitFor(() => expect(result.current.draft?.analysisLanguages).toStrictEqual(['fr']));
    expect(result.current.dirty).toBe(false);
    expect(result.current.draftVersion).toBeGreaterThan(version);
    expect(result.current.canUndo).toBe(false);
  });

  it("opens a fresh session on a project's content", async () => {
    const { result } = await renderLoaded();
    const { sessionId } = result.current.session ?? {};

    await act(async () => {
      result.current.loadFromProject(STORED_PROJECT.id);
    });

    await waitFor(() => expect(result.current.session?.sessionId).not.toBe(sessionId));
    await waitFor(() =>
      expect(result.current.draft).toMatchObject({
        analysisLanguages: ['de'],
        targetProjectId: 'tgt',
      }),
    );
  });

  it('sends the host the id of the project that Open copies, never its content', async () => {
    const { result } = await renderLoaded();

    await act(async () => result.current.loadFromProject(STORED_PROJECT.id));

    expect(papi.commands.sendCommand).toHaveBeenCalledWith('interlinearizer.startDraftOver', {
      sourceProjectId: 'src',
      from: { interlinearProjectId: STORED_PROJECT.id },
    });
  });

  it('sends the host the configuration that New starts the draft over with', async () => {
    const { result } = await renderLoaded();

    await act(async () =>
      result.current.newDraft({ analysisLanguages: ['fr'], suggestedDescription: 'N' }),
    );

    expect(papi.commands.sendCommand).toHaveBeenCalledWith('interlinearizer.startDraftOver', {
      sourceProjectId: 'src',
      from: { analysisLanguages: ['fr'], suggestedDescription: 'N' },
    });
  });

  it('hands out the same callbacks across renders', async () => {
    const { result, rerender } = await renderLoaded();
    const before = result.current;

    rerender({});

    const after = result.current;
    expect(after.getDraftSnapshot).toBe(before.getDraftSnapshot);
    expect(after.discardBook).toBe(before.discardBook);
    expect(after.discardAll).toBe(before.discardAll);
    expect(after.getHistoryRevision).toBe(before.getHistoryRevision);
    expect(after.subscribeToHistoryRevisions).toBe(before.subscribeToHistoryRevisions);
    expect(after.undo).toBe(before.undo);
    expect(after.redo).toBe(before.redo);
  });

  it('keeps the description a new draft was started with, for Save As to suggest', async () => {
    const { result } = await renderLoaded();

    await act(async () => {
      result.current.newDraft({ analysisLanguages: ['fr'], suggestedDescription: 'D' });
    });

    await waitFor(() => expect(result.current.draft?.suggestedDescription).toBe('D'));
  });

  it('rejects a draft it could not start over, and opens the session again on what is stored', async () => {
    const { result } = await renderLoaded();
    const { sessionId } = result.current.session ?? {};
    jest.mocked(papi.commands.sendCommand).mockRejectedValueOnce(new Error('disk full'));

    await act(async () => {
      await expect(result.current.newDraft({ analysisLanguages: ['fr'] })).rejects.toThrow(
        'disk full',
      );
    });

    await waitFor(() => expect(result.current.session?.sessionId).not.toBe(sessionId));
  });

  it('keeps the session, and its edit to undo, when the host refuses to start over before closing it', async () => {
    const { result } = await renderLoaded();
    await glossWell(result, 'spring');
    const { sessionId } = result.current.session ?? {};
    jest
      .mocked(papi.commands.sendCommand)
      .mockRejectedValueOnce({ message: sessionKept(new Error('on the C# store')).message });

    await act(async () => {
      await expect(result.current.loadFromProject(STORED_PROJECT.id)).rejects.toMatchObject({
        message: expect.stringContaining('on the C# store'),
      });
    });

    expect(result.current.session?.sessionId).toBe(sessionId);
    expect(result.current.canUndo).toBe(true);
    await act(async () => {
      await result.current.undo();
    });
    expect(result.current.canUndo).toBe(false);
    expect(papi.commands.sendCommand).not.toHaveBeenCalledWith('interlinearizer.closeSession', {
      sessionId,
    });
  });

  it('tells the view once its session opens on a project the source does not have', async () => {
    await fakeHost();
    replyProjectMissing('gone');
    const onProjectMissing = jest.fn();

    const { result } = renderProject('gone', undefined, onProjectMissing);

    await waitFor(() => expect(result.current.session).toBeDefined());
    expect(onProjectMissing).toHaveBeenCalledTimes(1);
  });

  it('asks no session to save to a missing project while the view still names it', async () => {
    await fakeHost();
    replyProjectMissing('gone');

    const { result } = renderProject('gone', undefined, jest.fn());

    await waitFor(() => expect(result.current.session).toBeDefined());
    expect(papi.commands.sendCommand).not.toHaveBeenCalledWith(
      'interlinearizer.setSaveTarget',
      expect.anything(),
    );
  });

  it('tells the view nothing once its session opens on a project the source has', async () => {
    await fakeHost();
    const onProjectMissing = jest.fn();

    const { result } = renderProject('proj-1', undefined, onProjectMissing);

    await waitFor(() => expect(result.current.session).toBeDefined());
    expect(onProjectMissing).not.toHaveBeenCalled();
  });

  it('saves to the project the view names by the time a session on a missing project opens', async () => {
    await fakeHost();
    let open = () => {};
    replyProjectMissing(
      'gone',
      new Promise((resolve) => {
        open = resolve;
      }),
    );
    const onProjectMissing = jest.fn();
    const { result, rerender } = renderProject('gone', undefined, onProjectMissing);

    rerender({ saveTargetId: 'proj-2' });
    await act(async () => open());

    await waitFor(() =>
      expect(papi.commands.sendCommand).toHaveBeenCalledWith('interlinearizer.setSaveTarget', {
        sessionId: result.current.session?.sessionId,
        interlinearProjectId: 'proj-2',
      }),
    );
    expect(onProjectMissing).not.toHaveBeenCalled();
  });

  it('retargets its session, keeping it open, when the project the draft saves to changes', async () => {
    await fakeHost();
    const { result, rerender } = renderProject();
    await waitFor(() => expect(result.current.session).toBeDefined());
    const { sessionId } = result.current.session ?? {};

    rerender({ saveTargetId: 'proj-2' });

    await waitFor(() =>
      expect(papi.commands.sendCommand).toHaveBeenCalledWith('interlinearizer.setSaveTarget', {
        sessionId,
        interlinearProjectId: 'proj-2',
      }),
    );
    expect(result.current.session?.sessionId).toBe(sessionId);
  });

  it('opens the fresh session on a save target that changed while starting over', async () => {
    const { result, rerender } = await renderLoaded();
    const { sessionId } = result.current.session ?? {};

    await act(async () => {
      result.current.loadFromProject(STORED_PROJECT.id);
      rerender({ saveTargetId: 'proj-2' });
    });

    await waitFor(() =>
      expect(papi.commands.sendCommand).toHaveBeenCalledWith('interlinearizer.openSession', {
        sourceProjectId: 'src',
        interlinearProjectId: 'proj-2',
      }),
    );
    expect(papi.commands.sendCommand).not.toHaveBeenCalledWith(
      'interlinearizer.setSaveTarget',
      expect.objectContaining({ sessionId }),
    );
  });

  it('opens a fresh session when the view moves to a Paratext 9 import', async () => {
    await fakeHost();
    const { result, rerender } = renderProject();
    await waitFor(() => expect(result.current.session).toBeDefined());

    rerender({ importProjectId: 'import-1' });

    await waitFor(() =>
      expect(papi.commands.sendCommand).toHaveBeenCalledWith('interlinearizer.openSession', {
        sourceProjectId: 'src',
        importProjectId: 'import-1',
      }),
    );
  });

  it('opens a fresh session when a sync moves the import to a new version', async () => {
    await fakeHost();
    const { result, rerender } = renderProject(undefined, 'import-1');
    await waitFor(() => expect(result.current.session).toBeDefined());
    const { sessionId } = result.current.session ?? {};

    rerender({ importProjectId: 'import-1', importVersion: 'synced' });

    await waitFor(() =>
      expect(papi.commands.sendCommand).toHaveBeenCalledWith('interlinearizer.closeSession', {
        sessionId,
      }),
    );
    expect(papi.commands.sendCommand).toHaveBeenCalledWith('interlinearizer.openSession', {
      sourceProjectId: 'src',
      importProjectId: 'import-1',
    });
    await waitFor(() => expect(result.current.session?.sessionId).not.toBe(sessionId));
  });

  it('logs a save target the session refuses', async () => {
    await fakeHost(async (command) => {
      if (command === 'interlinearizer.setSaveTarget') throw new Error('no such project');
      return undefined;
    });
    const { result, rerender } = renderProject();
    await waitFor(() => expect(result.current.session).toBeDefined());

    rerender({ saveTargetId: 'gone' });

    await waitFor(() =>
      expect(logger.error).toHaveBeenCalledWith(
        'Interlinearizer: failed to save the draft to gone',
        expect.any(Error),
      ),
    );
  });

  it('detaches its session from a deleted project, reading the draft again', async () => {
    const { result } = await renderLoaded();
    await glossWell(result, 'spring');

    await act(async () => {
      await result.current.detachFromProject();
    });

    expect(papi.commands.sendCommand).toHaveBeenCalledWith('interlinearizer.detachFromProject', {
      sessionId: result.current.session?.sessionId,
    });
  });

  it('logs a detach the session refuses', async () => {
    const { result } = await renderLoaded();
    jest.mocked(papi.commands.sendCommand).mockRejectedValueOnce(new Error('closed'));

    await act(async () => {
      await result.current.detachFromProject();
    });

    expect(logger.error).toHaveBeenCalledWith(
      'Interlinearizer: failed to detach the draft from its project',
      expect.any(Error),
    );
  });

  it('closes, without logging, a session whose draft fails to load after the view moved on', async () => {
    let failLoad: () => void = () => {};
    await fakeHost(undefined, (command) =>
      command === 'interlinearizer.getDraftEnvelope'
        ? new Promise((_resolve, reject) => {
            failLoad = () => reject(new Error('session closed'));
          })
        : undefined,
    );
    const { unmount } = renderProject();
    await waitFor(() =>
      expect(papi.commands.sendCommand).toHaveBeenCalledWith(
        'interlinearizer.getDraftEnvelope',
        expect.anything(),
      ),
    );

    unmount();
    await act(async () => failLoad());

    await waitFor(() =>
      expect(papi.commands.sendCommand).toHaveBeenCalledWith(
        'interlinearizer.closeSession',
        expect.anything(),
      ),
    );
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('logs a session that fails to open', async () => {
    jest.mocked(papi.commands.sendCommand).mockRejectedValue(new Error('no draft'));

    renderProject();

    await waitFor(() =>
      expect(logger.error).toHaveBeenCalledWith(
        'Interlinearizer: failed to open a session on src',
        expect.any(Error),
      ),
    );
  });

  it('notes no newer draft when the session fails to open for another reason', async () => {
    jest.mocked(papi.commands.sendCommand).mockRejectedValue(new Error('no draft'));

    const { result } = renderProject();

    await waitFor(() => expect(logger.error).toHaveBeenCalled());
    expect(result.current.isDraftNewer).toBe(false);
  });

  it('notes a draft that a newer build stored when the session refuses to open on it', async () => {
    jest.mocked(papi.commands.sendCommand).mockRejectedValue(new Error(NEWER_DRAFT_REFUSAL));

    const { result } = renderProject();

    await waitFor(() => expect(result.current.isDraftNewer).toBe(true));
  });

  it('reports no open error when a newer build stored the draft', async () => {
    jest.mocked(papi.commands.sendCommand).mockRejectedValue(new Error(NEWER_DRAFT_REFUSAL));

    const { result } = renderProject();

    await waitFor(() => expect(result.current.isDraftNewer).toBe(true));
    expect(result.current.openError).toBeUndefined();
  });

  it('clears the note of a newer draft once the view moves to another project', async () => {
    jest
      .mocked(papi.commands.sendCommand)
      .mockRejectedValueOnce(new Error(NEWER_DRAFT_REFUSAL))
      .mockRejectedValue(new Error('no draft'));
    const { result, rerender } = renderProject();
    await waitFor(() => expect(result.current.isDraftNewer).toBe(true));

    rerender({ importProjectId: 'import-1' });

    await waitFor(() => expect(result.current.isDraftNewer).toBe(false));
  });

  it('reports why a session failed to open', async () => {
    jest.mocked(papi.commands.sendCommand).mockRejectedValue(new Error('no draft'));

    const { result } = renderProject();

    await waitFor(() => expect(result.current.openError).toBe('no draft'));
  });

  it('reports why a session failed to open when the command rejects with a plain object', async () => {
    jest.mocked(papi.commands.sendCommand).mockRejectedValue({ code: 0, message: 'held twice' });

    const { result } = renderProject();

    await waitFor(() => expect(result.current.openError).toBe('held twice'));
  });

  it('clears the open error when the view opens a session again', async () => {
    jest.mocked(papi.commands.sendCommand).mockRejectedValue(new Error('no draft'));
    const { result, rerender } = renderProject();
    await waitFor(() => expect(result.current.openError).toBe('no draft'));
    await fakeHost();

    rerender({ importVersion: 'next' });

    await waitFor(() => expect(result.current.isDraftLoading).toBe(false));
    expect(result.current.openError).toBeUndefined();
  });
});

describe('useSessionProject edits sent to the session', () => {
  /** Renders the hook over a host that answers each edit in this suite with {@link EMPTY_REPLY}. */
  async function renderAnswering() {
    const host = await fakeHost(async (command) =>
      command === 'interlinearizer.getTextReadStatus' ? undefined : EMPTY_REPLY,
    );
    const rendered = renderProject();
    await waitFor(() => expect(rendered.result.current.session?.client).toBeDefined());
    return { host, ...rendered };
  }

  it.each([
    [
      'discardBook',
      (project: ReturnType<typeof useSessionProject>) => project.discardBook('GEN'),
      { bookCode: 'GEN' },
    ],
    ['discardAll', (project: ReturnType<typeof useSessionProject>) => project.discardAll(), {}],
  ])('sends %s, replacing the draft', async (command, discard, fields) => {
    const { result } = await renderAnswering();
    const version = result.current.draftVersion;

    await act(async () => {
      await discard(result.current);
    });

    expect(papi.commands.sendCommand).toHaveBeenCalledWith(`interlinearizer.${command}`, {
      sessionId: result.current.session?.sessionId,
      changeId: expect.any(String),
      ...fields,
    });
    expect(result.current.draftVersion).toBe(version + 1);
    expect(result.current.session?.hasFreeTranslations).toBe(true);
  });

  it('reads the draft again after a discard, which may leave it saved', async () => {
    const { result } = await renderAnswering();
    const reads = envelopeReads();

    await act(async () => {
      await result.current.discardAll();
    });

    expect(envelopeReads()).toBe(reads + 1);
  });

  it('leaves the draft as it was and rethrows when a discard fails', async () => {
    await fakeHost(async (command) => {
      if (command === 'interlinearizer.discardAll') throw new Error('refused');
      return undefined;
    });
    const { result } = renderProject();
    await waitFor(() => expect(result.current.session?.client).toBeDefined());
    const version = result.current.draftVersion;
    const reads = envelopeReads();

    await act(async () => {
      await expect(result.current.discardAll()).rejects.toThrow('refused');
    });

    expect(result.current.draftVersion).toBe(version);
    expect(envelopeReads()).toBe(reads);
  });

  it("changes the draft's languages from the reply alone, marking the draft unsaved", async () => {
    let scope: ScopeRecord | undefined;
    await fakeHost(async (command) => {
      if (command === 'interlinearizer.getTextReadStatus') return undefined;
      if (command !== 'interlinearizer.changeAnalysisLanguages') return EMPTY_REPLY;
      return JSON.stringify({
        ...JSON.parse(EMPTY_REPLY),
        changes: { intent: 'changeAnalysisLanguages', scope },
      });
    });
    const { result } = renderProject();
    await waitFor(() => expect(result.current.session?.client).toBeDefined());
    const { draft } = result.current;
    if (!draft) throw new Error('the draft did not load');
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- named only to leave it out
    const { dirty, ...envelope } = draft;
    scope = { ...envelope, analysisLanguages: ['es', 'en'] };
    const reads = envelopeReads();
    let outcome: unknown;

    await act(async () => {
      outcome = await result.current.changeAnalysisLanguages({ analysisLanguages: ['es', 'en'] });
    });

    expect(papi.commands.sendCommand).toHaveBeenCalledWith(
      'interlinearizer.changeAnalysisLanguages',
      {
        sessionId: result.current.session?.sessionId,
        changeId: expect.any(String),
        analysisLanguages: ['es', 'en'],
      },
    );
    expect(outcome).toStrictEqual({});
    expect(result.current.draft).toMatchObject({ analysisLanguages: ['es', 'en'], dirty: true });
    expect(envelopeReads()).toBe(reads);
  });

  it.each([
    [
      'moves glosses',
      { analysisLanguages: ['es'], retag: { from: 'en', to: 'es' } },
      {
        glossRetag: {
          words: 2,
          morphemes: 1,
          freeTranslations: 0,
          skipped: { glosses: 0, freeTranslations: 0 },
        },
      },
    ],
    [
      'deletes glosses',
      { analysisLanguages: ['es'], deleteTextOf: 'en' },
      { deletedText: { glosses: 2, freeTranslations: 1 } },
    ],
  ])('hands back what the languages change did when it %s', async (_case, change, outcome) => {
    await fakeHost(async (command) => {
      if (command === 'interlinearizer.getTextReadStatus') return undefined;
      if (command === 'interlinearizer.changeAnalysisLanguages')
        return JSON.stringify({ ...JSON.parse(EMPTY_REPLY), ...outcome });
      return EMPTY_REPLY;
    });
    const { result } = renderProject();
    await waitFor(() => expect(result.current.session?.client).toBeDefined());
    let handedBack: unknown;

    await act(async () => {
      handedBack = await result.current.changeAnalysisLanguages(change);
    });

    expect(papi.commands.sendCommand).toHaveBeenCalledWith(
      'interlinearizer.changeAnalysisLanguages',
      expect.objectContaining(change),
    );
    expect(handedBack).toStrictEqual(outcome);
  });

  it("changes the draft's languages before the book's pages load", async () => {
    await fakeHost();
    const { result } = renderWithoutBook();
    await waitFor(() => expect(result.current.isDraftLoading).toBe(false));

    await act(async () => {
      await result.current.changeAnalysisLanguages({
        analysisLanguages: ['es'],
        retag: { from: 'en', to: 'es' },
      });
    });

    expect(result.current.session?.client).toBeUndefined();
    await waitFor(() => expect(result.current.draft?.analysisLanguages).toStrictEqual(['es']));
    expect(result.current.canUndo).toBe(true);
  });

  it.each([
    ['undoes', 'undo', ['en']],
    ['redoes', 'redo', ['es']],
  ] as const)(
    "%s a language change before the book's pages load",
    async (_case, move, languages) => {
      await fakeHost();
      const { result } = renderWithoutBook();
      await waitFor(() => expect(result.current.isDraftLoading).toBe(false));
      await act(async () => {
        await result.current.changeAnalysisLanguages({ analysisLanguages: ['es'] });
      });

      await act(async () => {
        await result.current.undo();
        if (move === 'redo') await result.current.redo();
      });

      expect(result.current.session?.client).toBeUndefined();
      await waitFor(() => expect(result.current.draft?.analysisLanguages).toStrictEqual(languages));
    },
  );

  it.each([
    [
      'the counts',
      JSON.stringify({ fr: { glosses: 2, freeTranslations: 1 } }),
      { fr: { glosses: 2, freeTranslations: 1 } },
    ],
    ['no counts for a malformed answer', JSON.stringify(['fr']), {}],
  ])("hands back %s of the draft's language text", async (_case, answer, counts) => {
    await fakeHost(async (command) => {
      if (command === 'interlinearizer.getTextReadStatus') return undefined;
      if (command === 'interlinearizer.countLanguageText') return answer;
      return EMPTY_REPLY;
    });
    const { result } = renderProject();
    await waitFor(() => expect(result.current.session?.sessionId).toBeDefined());

    expect(await result.current.countLanguageText()).toStrictEqual(counts);
    expect(papi.commands.sendCommand).toHaveBeenCalledWith('interlinearizer.countLanguageText', {
      sessionId: result.current.session?.sessionId,
    });
  });

  it("finds nothing to undo before the book's pages load when no edit was made", async () => {
    await fakeHost();
    const { result } = renderWithoutBook();
    await waitFor(() => expect(result.current.isDraftLoading).toBe(false));
    const { draft } = result.current;

    let step: unknown = 'none yet';
    await act(async () => {
      step = await result.current.undo();
    });

    expect(step).toBeUndefined();
    expect(result.current.draft).toBe(draft);
    expect(result.current.canUndo).toBe(false);
  });

  it('refuses to count language text while no session is open', async () => {
    jest.mocked(papi.commands.sendCommand).mockImplementation(() => new Promise(() => {}));
    const { result } = renderWithoutBook();

    await expect(result.current.countLanguageText()).rejects.toThrow('no session is open');
  });

  it('refuses to change languages while no session is open', async () => {
    jest.mocked(papi.commands.sendCommand).mockImplementation(() => new Promise(() => {}));
    const { result } = renderWithoutBook();

    await expect(
      result.current.changeAnalysisLanguages({ analysisLanguages: ['es'] }),
    ).rejects.toThrow('no session is open');
  });

  it('logs a draft it cannot read again after a discard', async () => {
    const { result } = await renderAnswering();
    jest
      .mocked(papi.commands.sendCommand)
      .mockImplementation(async (...call) =>
        call[0] === 'interlinearizer.discardAll' ? EMPTY_REPLY : Promise.reject(new Error('gone')),
      );

    await act(async () => {
      await result.current.discardAll();
    });

    expect(logger.warn).toHaveBeenCalledWith(
      'Interlinearizer: could not read the draft again',
      expect.any(Error),
    );
  });

  it.each([
    [
      'mergeSegments',
      (project: ReturnType<typeof useSessionProject>) =>
        project.session?.boundaries.merge('GEN 29:2:0'),
      { secondSegmentStartRef: 'GEN 29:2:0' },
    ],
    [
      'splitSegment',
      (project: ReturnType<typeof useSessionProject>) =>
        project.session?.boundaries.split('GEN 29:1:2'),
      { tokenRef: 'GEN 29:1:2' },
    ],
    [
      'moveBoundary',
      (project: ReturnType<typeof useSessionProject>) =>
        project.session?.boundaries.move('GEN 29:2:0', 'GEN 29:2:1'),
      { fromRef: 'GEN 29:2:0', toRef: 'GEN 29:2:1' },
    ],
  ])('sends %s to the session', async (command, edit, fields) => {
    const { result } = await renderAnswering();

    await act(async () => {
      edit(result.current);
      await result.current.session?.client?.settled();
    });

    await waitFor(() =>
      expect(papi.commands.sendCommand).toHaveBeenCalledWith(`interlinearizer.${command}`, {
        sessionId: result.current.session?.sessionId,
        changeId: expect.any(String),
        ...fields,
      }),
    );
  });

  it("sets the session's analysis language", async () => {
    const { result } = await renderLoaded();

    await act(async () => result.current.session?.setAnalysisLanguage('fr'));

    expect(papi.commands.sendCommand).toHaveBeenCalledWith('interlinearizer.setAnalysisLanguage', {
      sessionId: result.current.session?.sessionId,
      analysisLanguage: 'fr',
    });
  });

  it('logs a language the session refuses', async () => {
    const { result } = await renderLoaded();
    jest.mocked(papi.commands.sendCommand).mockRejectedValueOnce(new Error('closed'));

    await act(async () => result.current.session?.setAnalysisLanguage('fr'));

    expect(logger.error).toHaveBeenCalledWith(
      'Interlinearizer: failed to set the language to fr',
      expect.any(Error),
    );
  });
});

describe('useSessionProject whole-text read', () => {
  /** Renders the hook over a host whose whole-text read stands at `status`, the text unrequested. */
  async function renderUnrequested(status: object) {
    const host = await fakeHost(async (command) =>
      command === 'interlinearizer.getTextReadStatus' ? JSON.stringify(status) : undefined,
    );
    const rendered = renderProject();
    await waitFor(() => expect(rendered.result.current.session).toBeDefined());
    return { host, ...rendered };
  }

  /** Whether the view has asked how far the whole-text read has got, which starts the read. */
  const hasAskedForStatus = () =>
    jest
      .mocked(papi.commands.sendCommand)
      .mock.calls.some(([command]) => command === 'interlinearizer.getTextReadStatus');

  const READ = { booksAttempted: 2, bookCount: 2, failedBookIds: [] };

  it('starts no read when the session opens', async () => {
    const { result } = await renderUnrequested(READ);
    await waitFor(() => expect(result.current.isDraftLoading).toBe(false));

    expect(hasAskedForStatus()).toBe(false);
  });

  it('starts no read on a reported change before the text is requested', async () => {
    const { result } = await renderUnrequested(READ);
    await waitFor(() => expect(result.current.isDraftLoading).toBe(false));

    relayChange({
      sessionId: result.current.session?.sessionId,
      changeId: 'reported',
      books: [],
      analysisIds: [],
      forms: [],
      queries: [],
    });

    expect(hasAskedForStatus()).toBe(false);
  });
});

describe('useSessionProject boundaries', () => {
  it('counts a change of the draft boundaries as a new segmentation', async () => {
    const { result, host } = await renderLoaded();
    const before = result.current.session?.pages.pages?.segmentationVersion ?? 0;

    await act(async () => {
      await result.current.session?.client?.send(async (changeId) =>
        JSON.parse(
          JSON.stringify(
            await host.sessions.edit(
              result.current.session?.sessionId ?? '',
              'split',
              async (buffer) => {
                buffer.putScope({
                  ...(await buffer.getScope()),
                  segmentation: {
                    removedVerseStarts: [],
                    addedStarts: [{ tokenRef: ref('journey'), surfaceText: 'journey' }],
                  },
                });
              },
              { changeId },
            ),
          ),
        ),
      );
    });

    await waitFor(() =>
      expect(result.current.session?.pages.pages?.segmentationVersion).toBe(before + 1),
    );
  });
});

describe('useSessionProject on the C# store', () => {
  /** Renders the hook saving to `saveTargetId` while projects open on the C# store. */
  async function renderOnStore(saveTargetId?: string) {
    await fakeHost();
    replyOnCSharpStore();
    const rendered = renderProject(saveTargetId);
    await waitFor(() => expect(rendered.result.current.session).toBeDefined());
    return rendered;
  }

  /**
   * Renders the hook with no project named while projects open on the C# store. Each project that
   * its session creates goes to `onProjectCreated`, then the view names that project. Resolves once
   * the session has opened.
   */
  async function renderAdopting(onProjectCreated: (project: InterlinearProjectSummary) => void) {
    await fakeHost();
    replyOnCSharpStore();
    let adopt: (project: InterlinearProjectSummary) => void = () => {};
    const rendered = renderProject(undefined, undefined, undefined, (project) => {
      onProjectCreated(project);
      adopt(project);
    });
    adopt = (project) => rendered.rerender({ saveTargetId: project.id });
    await waitFor(() => expect(rendered.result.current.session?.sessionId).toBeDefined());
    return rendered;
  }

  it('tells the view that its session edits its project on the C# store', async () => {
    const { result } = await renderOnStore('proj-1');

    expect(result.current.onCSharpStore).toBe(true);
    expect(result.current.projectsOpenOnCSharpStore).toBe(true);
  });

  it('tells the view the project that its session created when the view named none', async () => {
    const onProjectCreated = jest.fn();

    await renderAdopting(onProjectCreated);

    expect(onProjectCreated).toHaveBeenCalledWith(CREATED_PROJECT);
  });

  it('keeps the session that created a project once the view names that project', async () => {
    await renderAdopting(jest.fn());

    expect(
      jest
        .mocked(papi.commands.sendCommand)
        .mock.calls.filter(([command]) => command === 'interlinearizer.openSession'),
    ).toHaveLength(1);
  });

  it('tells the view nothing of a created project once the view names another meanwhile', async () => {
    await fakeHost();
    let open = () => {};
    replyOnCSharpStore(
      new Promise((resolve) => {
        open = resolve;
      }),
    );
    const onProjectCreated = jest.fn();
    const { result, rerender } = renderProject(undefined, undefined, undefined, onProjectCreated);

    rerender({ saveTargetId: 'proj-2' });
    await act(async () => open());

    await waitFor(() => expect(result.current.session).toBeDefined());
    expect(onProjectCreated).not.toHaveBeenCalled();
  });

  it('opens a fresh session on the project that the view names next, rather than retargeting', async () => {
    const { result, rerender } = await renderOnStore('proj-1');
    const { sessionId } = result.current.session ?? {};

    rerender({ saveTargetId: 'proj-2' });

    await waitFor(() =>
      expect(papi.commands.sendCommand).toHaveBeenCalledWith('interlinearizer.openSession', {
        sourceProjectId: 'src',
        interlinearProjectId: 'proj-2',
      }),
    );
    await waitFor(() => expect(result.current.session?.sessionId).not.toBe(sessionId));
    expect(papi.commands.sendCommand).not.toHaveBeenCalledWith(
      'interlinearizer.setSaveTarget',
      expect.anything(),
    );
  });

  /** Has the {@link fakeHost} refuse the first open and serve the rest. */
  async function failFirstOpen(): Promise<void> {
    let opens = 0;
    await fakeHost(undefined, (command) => {
      if (command !== 'interlinearizer.openSession') return undefined;
      opens += 1;
      return opens === 1 ? Promise.reject(new Error('no draft')) : undefined;
    });
  }

  /** How often the WebView has asked to open a session on `interlinearProjectId`. */
  function opensOn(interlinearProjectId: string): number {
    return jest
      .mocked(papi.commands.sendCommand)
      .mock.calls.filter(
        ([command, args]) =>
          command === 'interlinearizer.openSession' &&
          typeof args === 'object' &&
          !!args &&
          Reflect.get(args, 'interlinearProjectId') === interlinearProjectId,
      ).length;
  }

  it('does not know where projects open until the host says', () => {
    jest.mocked(papi.commands.sendCommand).mockImplementation(() => new Promise(() => {}));

    const { result } = renderProject('proj-1');

    expect(result.current.projectsOpenOnCSharpStore).toBeUndefined();
  });

  it('knows that projects open on the C# store after an open fails', async () => {
    await failFirstOpen();
    replyOnCSharpStore();

    const { result } = renderProject('proj-1');

    await waitFor(() => expect(result.current.openError).toBe('no draft'));
    await waitFor(() => expect(result.current.projectsOpenOnCSharpStore).toBe(true));
  });

  it('opens a session on the project that the view names next after an open fails', async () => {
    await failFirstOpen();
    replyOnCSharpStore();
    const { result, rerender } = renderProject('proj-1');
    await waitFor(() => expect(result.current.projectsOpenOnCSharpStore).toBe(true));
    await waitFor(() => expect(result.current.openError).toBe('no draft'));

    rerender({ saveTargetId: 'proj-2' });

    await waitFor(() => expect(result.current.session).toBeDefined());
    expect(opensOn('proj-2')).toBe(1);
  });

  it('opens a session on the project that the view names next while a move holds the open', async () => {
    await fakeHost();
    replyOnCSharpStore();
    const release = holdOpen();
    const { result, rerender } = renderProject('proj-1');
    await waitFor(() => expect(result.current.projectsOpenOnCSharpStore).toBe(true));

    rerender({ saveTargetId: 'proj-2' });

    await waitFor(() => expect(result.current.session).toBeDefined());
    expect(opensOn('proj-2')).toBe(1);
    release();
    await hostSettled();
  });

  it('opens no session on the project that the view names next while projects open on drafts', async () => {
    jest.mocked(papi.commands.sendCommand).mockImplementation(async (...call) => {
      if (call[0] === 'interlinearizer.projectsOpenOnCSharpStore') return false;
      if (call[0] === 'interlinearizer.openSession') throw new Error('no draft');
      return undefined;
    });
    const { result, rerender } = renderProject('proj-1');
    await waitFor(() => expect(result.current.projectsOpenOnCSharpStore).toBe(false));

    rerender({ saveTargetId: 'proj-2' });
    await act(async () => {});

    expect(opensOn('proj-2')).toBe(0);
  });

  it('reads no envelope again once a copy from the C# store lands', async () => {
    const { result } = await renderOnStore('proj-1');
    await waitFor(() => expect(result.current.draft).toBeDefined());
    const reads = envelopeReads();

    await act(async () => {
      await result.current.commitDraft(async () => true);
    });

    expect(envelopeReads()).toBe(reads);
  });
});
