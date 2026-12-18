/// <reference types="jest" />

import papi, { logger } from '@papi/frontend';
import { useData, useProjectSetting, useSetting } from '@papi/frontend/react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useGloss, useGlossDispatch } from '../../components/AnalysisStore';
import InterlinearizerLoader from '../../components/InterlinearizerLoader';
import { MOVE_STALL_MS } from '../../hooks/useSessionProject';
import { emptyPt9ImportReport } from '../../converters/pt9/report';
import type { SegmentationDispatch } from '../../components/SegmentationStore';
import useLexiconRegistry from '../../hooks/useLexiconRegistry';
import useLostBoundaryDismissal from '../../hooks/useLostBoundaryDismissal';
import useOptimisticBooleanSetting from '../../hooks/useOptimisticBooleanSetting';
import useProjectBookIds from '../../hooks/useProjectBookIds';
import useStaleAnalysisDismissal from '../../hooks/useStaleAnalysisDismissal';
import {
  fakeHost,
  relayMoveProgress,
  replyProjectMissing,
  STORED_PROJECT,
} from '../cache/fake-host';
import { ref } from '../cache/session-source';
import { makeScrollGroupHook, makeWebViewState } from '../test-helpers';
import { mockKeyAsValueLocalizedStrings } from './test-helpers';
import { moveRefusedWhileSyncLocked } from '../../utils/sync-write-lock';

jest.mock('../../hooks/useLexiconRegistry');
jest.mock('../../hooks/useLostBoundaryDismissal');
jest.mock('../../hooks/useOptimisticBooleanSetting');
jest.mock('../../hooks/useProjectBookIds');
jest.mock('../../hooks/useStaleAnalysisDismissal');
jest.mock('../../components/StaleAnalysesReporter', () => ({
  __esModule: true,
  default: () => undefined,
}));
const mockCatalogMounted = jest.fn();

jest.mock('../../components/AnalysisCatalogPanel', () => ({
  __esModule: true,
  ANALYSIS_CATALOG_PANEL_STRING_KEYS: [],
  default: function CatalogStub() {
    // eslint-disable-next-line global-require -- jest.mock factories may not close over imports
    const { useEffect } = require('react');
    useEffect(() => mockCatalogMounted(), []);
    return <div data-testid="analysis-catalog-panel" />;
  },
}));
jest.mock('../../components/ContinuousView', () => ({
  __esModule: true,
  default: () => <div data-testid="continuous-view" />,
}));
jest.mock('../../components/controls/ScriptureNavControls', () => ({
  __esModule: true,
  default: () => undefined,
}));

let capturedBoundaries: SegmentationDispatch | undefined;

jest.mock('../../components/modals/ProjectModals', () => ({
  __esModule: true,
  /**
   * Offers Open, New and a Paratext 9 import as buttons, in place of the project dialogs, and shows
   * the active project's id.
   */
  default: ({
    activeProject,
    loadFromProject,
    newDraft,
    onImportPt9,
  }: {
    activeProject: { id: string } | undefined;
    loadFromProject: (projectId: string) => Promise<void>;
    newDraft: (config: { analysisLanguages: string[] }) => Promise<void>;
    onImportPt9: () => void;
  }) => (
    <div>
      <span data-testid="active-project">{activeProject?.id}</span>
      <button type="button" data-testid="open-project" onClick={() => loadFromProject('proj-de')}>
        Open
      </button>
      <button
        type="button"
        data-testid="new-draft"
        onClick={() => newDraft({ analysisLanguages: ['fr'] })}
      >
        New
      </button>
      <button type="button" data-testid="import-pt9" onClick={onImportPt9}>
        Import
      </button>
    </div>
  ),
}));

jest.mock('../../components/modals/DiscardChangesModal', () => ({
  __esModule: true,
  /** Confirms a whole-draft discard from one button, in place of the scope picker. */
  DiscardChangesModal: ({ onConfirm }: { onConfirm: (scope: 'book' | 'all') => void }) => (
    <button type="button" data-testid="discard-all" onClick={() => onConfirm('all')}>
      Discard draft
    </button>
  ),
}));

/** Shows the gloss of "well", and writes one when clicked, as a token chip would. */
function EarthProbe() {
  const gloss = useGloss(ref('well'));
  const write = useGlossDispatch();
  return (
    <button data-testid="well" type="button" onClick={() => write(ref('well'), 'well', 'spring')}>
      {gloss}
    </button>
  );
}

jest.mock('../../components/Interlinearizer', () => ({
  __esModule: true,
  default: ({ segmentationDispatch }: { segmentationDispatch: SegmentationDispatch }) => {
    capturedBoundaries = segmentationDispatch;
    return (
      <div data-testid="interlinearizer">
        <EarthProbe />
      </div>
    );
  },
}));

/** Serves the loader's other hooks as a project with GEN open would. */
function mockLoaderHooks(): void {
  jest.mocked(useProjectBookIds).mockReturnValue({ bookIds: ['GEN'], isLoading: false });
  jest
    .mocked(useOptimisticBooleanSetting)
    .mockReturnValue({ value: false, onChange: jest.fn(), isLoading: false });
  jest.mocked(useLostBoundaryDismissal).mockReturnValue({
    undismissedLostBoundaries: [],
    onDismiss: jest.fn(),
  });
  jest.mocked(useStaleAnalysisDismissal).mockReturnValue({
    glossCount: 0,
    phraseCount: 0,
    freeTranslationCount: 0,
    freeTranslationSegmentIds: [],
    onDismiss: jest.fn(),
  });
  jest.mocked(useLexiconRegistry).mockReturnValue({
    isForeign: () => true,
    resolverWith: () => undefined,
    resolveSense: async () => undefined,
    listEntrySenses: async () => undefined,
    listAnalysisLanguages: async () => undefined,
    subscribeToEdits: async () => async () => true,
    openChooser: undefined,
  });
  jest
    .mocked(useData)
    .mockReturnValue(
      new Proxy({}, { get: () => jest.fn().mockReturnValue([undefined, jest.fn(), false]) }),
    );
  jest.mocked(useSetting).mockReturnValue([[], jest.fn(), jest.fn(), false]);
  jest
    .mocked(useProjectSetting)
    .mockImplementation((_source, _key, defaultState) => [
      defaultState,
      jest.fn(),
      jest.fn(),
      false,
    ]);
  mockKeyAsValueLocalizedStrings();
}

/** The project the draft saves to, as the WebView's stored state holds it. */
const ACTIVE_PROJECT = {
  id: 'proj-1',
  sourceProjectId: 'src',
  analysisLanguages: ['en'],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

/**
 * Renders the loader on the source `src` and waits for its session's view to show.
 *
 * @param state - What the WebView's stored state starts with.
 * @param host - What the fake host answers.
 * @param host.others - Answers the commands that the fake host does not serve.
 * @param host.missingProjectId - A project that the host replies the source does not have.
 */
async function renderLoaded(
  state: Record<string, unknown> = {},
  {
    others,
    missingProjectId,
  }: Readonly<{ others?: Parameters<typeof fakeHost>[0]; missingProjectId?: string }> = {},
) {
  const host = await fakeHost(others);
  if (missingProjectId) replyProjectMissing(missingProjectId);
  jest.mocked(papi.notifications.send).mockResolvedValue('notification-id');
  render(
    <InterlinearizerLoader
      projectId="src"
      webViewId="web-view-1"
      useWebViewScrollGroupScrRef={makeScrollGroupHook()}
      useWebViewState={makeWebViewState(state)}
      updateWebViewDefinition={jest.fn(() => true)}
    />,
  );
  await screen.findByTestId('well');
  return host;
}

beforeEach(() => {
  capturedBoundaries = undefined;
  mockLoaderHooks();
});

describe('InterlinearizerLoader', () => {
  it("shows the session's analysis of the loaded book", async () => {
    await renderLoaded();

    expect(screen.getByTestId('well')).toHaveTextContent('');
    expect(papi.commands.sendCommand).toHaveBeenCalledWith('interlinearizer.openSession', {
      sourceProjectId: 'src',
    });
  });

  it('writes a gloss through the session and shows it from the reply', async () => {
    await renderLoaded();

    fireEvent.click(screen.getByTestId('well'));

    await waitFor(() => expect(screen.getByTestId('well')).toHaveTextContent('spring'));
  });

  it('undoes an edit through the session from the undo key', async () => {
    await renderLoaded();
    fireEvent.click(screen.getByTestId('well'));
    await waitFor(() => expect(screen.getByTestId('well')).toHaveTextContent('spring'));

    act(() => {
      fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    });

    await waitFor(() => expect(screen.getByTestId('well')).toHaveTextContent(''));
    expect(papi.commands.sendCommand).toHaveBeenCalledWith('interlinearizer.undoEdit', {
      sessionId: expect.any(String),
      changeId: expect.any(String),
    });
  });

  it('hands the view boundary edits that the session makes', async () => {
    await renderLoaded();

    // The reply lands inside the same act, many microtasks after the command is sent.
    await act(async () => {
      capturedBoundaries?.merge(ref('And'));
      for (let turn = 0; turn < 200; turn += 1) {
        // eslint-disable-next-line no-await-in-loop
        await Promise.resolve();
      }
    });

    expect(papi.commands.sendCommand).toHaveBeenCalledWith(
      'interlinearizer.mergeSegments',
      expect.objectContaining({ secondSegmentStartRef: ref('And') }),
    );
  });

  it("tells the session the view's analysis language", async () => {
    await renderLoaded();

    expect(papi.commands.sendCommand).toHaveBeenCalledWith('interlinearizer.setAnalysisLanguage', {
      sessionId: expect.any(String),
      analysisLanguage: 'en',
    });
  });
});

describe('InterlinearizerLoader saving', () => {
  it('saves the draft to the active project through its session', async () => {
    await renderLoaded({ activeProject: ACTIVE_PROJECT });

    fireEvent.click(screen.getByTestId('tab-toolbar-save'));

    await waitFor(() =>
      expect(papi.commands.sendCommand).toHaveBeenCalledWith(
        'interlinearizer.saveDraftToProject',
        expect.any(String),
        'src',
        'proj-1',
        expect.any(Object),
      ),
    );
  });
});

describe('InterlinearizerLoader opening on a missing project', () => {
  it('forgets the active project once its session finds the source has no such project', async () => {
    await renderLoaded({ activeProject: ACTIVE_PROJECT }, { missingProjectId: 'proj-1' });

    await waitFor(() => expect(screen.getByTestId('active-project')).toBeEmptyDOMElement());
  });
});

describe('InterlinearizerLoader starting over', () => {
  it('opens a project by sending the host its id', async () => {
    await renderLoaded();

    fireEvent.click(screen.getByTestId('open-project'));

    await waitFor(() =>
      expect(papi.commands.sendCommand).toHaveBeenCalledWith('interlinearizer.startDraftOver', {
        sourceProjectId: 'src',
        from: { interlinearProjectId: STORED_PROJECT.id },
      }),
    );
    await screen.findByTestId('well');
  });

  it('starts a new draft by sending the host its configuration', async () => {
    await renderLoaded();

    fireEvent.click(screen.getByTestId('new-draft'));

    await waitFor(() =>
      expect(papi.commands.sendCommand).toHaveBeenCalledWith('interlinearizer.startDraftOver', {
        sourceProjectId: 'src',
        from: { analysisLanguages: ['fr'] },
      }),
    );
  });
});

describe('InterlinearizerLoader discarding', () => {
  it('discards the draft through its session', async () => {
    await renderLoaded({ activeProject: ACTIVE_PROJECT });

    fireEvent.click(screen.getByTestId('tab-toolbar-discard-changes'));
    fireEvent.click(screen.getByTestId('discard-all'));

    await waitFor(() =>
      expect(papi.commands.sendCommand).toHaveBeenCalledWith('interlinearizer.discardAll', {
        sessionId: expect.any(String),
        changeId: expect.any(String),
      }),
    );
  });
  it('tells the user when the session fails the discard, and closes the dialog', async () => {
    await renderLoaded({ activeProject: ACTIVE_PROJECT });
    const serve = jest.mocked(papi.commands.sendCommand).getMockImplementation();
    jest.mocked(papi.commands.sendCommand).mockImplementation(async (...call) => {
      if (call[0] === 'interlinearizer.discardAll') throw new Error('not stored');
      return serve?.(...call);
    });

    fireEvent.click(screen.getByTestId('tab-toolbar-discard-changes'));
    fireEvent.click(screen.getByTestId('discard-all'));

    await waitFor(() =>
      expect(papi.notifications.send).toHaveBeenCalledWith({
        message: '%interlinearizer_error_discardChanges_unexpected%',
        severity: 'error',
      }),
    );
    expect(logger.error).toHaveBeenCalledWith(
      'Interlinearizer: failed to discard changes',
      expect.any(Error),
    );
    await waitFor(() => expect(screen.queryByTestId('discard-all')).not.toBeInTheDocument());
  });
});

describe('InterlinearizerLoader opening a Paratext 9 import', () => {
  const IMPORT_SUMMARY = {
    ...ACTIVE_PROJECT,
    id: 'import-1',
    pt9Import: { fileHashes: {}, importedAt: '2026-01-01T00:00:00.000Z' },
  };

  it("opens the report's import from its summary", async () => {
    await renderLoaded(
      {},
      {
        others: async (command) => {
          if (command === 'interlinearizer.importPt9Project')
            return JSON.stringify({
              outcome: 'imported',
              projectId: IMPORT_SUMMARY.id,
              report: emptyPt9ImportReport(),
            });
          if (command === 'interlinearizer.getProjectSummary')
            return JSON.stringify(IMPORT_SUMMARY);
          return undefined;
        },
      },
    );

    fireEvent.click(screen.getByTestId('import-pt9'));
    fireEvent.click(
      await screen.findByRole('button', { name: '%interlinearizer_pt9ImportModal_open%' }),
    );

    await screen.findByTestId('pt9-import-banner');
    expect(papi.commands.sendCommand).toHaveBeenCalledWith(
      'interlinearizer.getProjectSummary',
      IMPORT_SUMMARY.id,
    );
  });
});

describe('InterlinearizerLoader moving to the C# store', () => {
  /**
   * Renders the loader on `proj-1` over a host whose open never answers, with `strings` among its
   * localizations.
   *
   * @returns A relay of the move's progress to the loader.
   */
  async function renderMoving(strings: Record<string, string>) {
    await fakeHost(undefined, (command) =>
      command === 'interlinearizer.openSession' ? new Promise(() => {}) : undefined,
    );
    mockKeyAsValueLocalizedStrings(strings);
    // Inside `act`, so the view's lexicon lookup settles before the test goes on.
    await act(async () => {
      render(
        <InterlinearizerLoader
          projectId="src"
          webViewId="web-view-1"
          useWebViewScrollGroupScrRef={makeScrollGroupHook()}
          useWebViewState={makeWebViewState({ activeProject: ACTIVE_PROJECT })}
          updateWebViewDefinition={jest.fn(() => true)}
        />,
      );
    });
    return (moved: number, total: number) =>
      relayMoveProgress({ sourceProjectId: 'src', interlinearProjectId: 'proj-1', moved, total });
  }

  it('shows how far the move has got while the session opens', async () => {
    const relay = await renderMoving({
      '%interlinearizer_loading_storeMove%': 'Moved {moved} of {total}',
    });

    relay(2000, 5000);

    expect(screen.getByText('Moved 2000 of 5000')).toBeInTheDocument();
  });

  it('shows that the move stalled once it goes a minute without reporting progress', async () => {
    const relay = await renderMoving({
      '%interlinearizer_error_storeMoveStalled%': 'The move stalled',
    });
    jest.useFakeTimers();
    try {
      relay(2000, 5000);

      act(() => jest.advanceTimersByTime(MOVE_STALL_MS));

      expect(screen.getByText('The move stalled')).toBeInTheDocument();
      expect(screen.queryByTestId('loading-indicator')).not.toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it('says that the interlinear opens once Send/Receive finishes, in place of the loading indicator', async () => {
    await fakeHost(undefined, (command) =>
      command === 'interlinearizer.openSession'
        ? Promise.reject(moveRefusedWhileSyncLocked('proj-1'))
        : undefined,
    );
    mockKeyAsValueLocalizedStrings({
      '%interlinearizer_status_storeMoveWaitsForSync%': 'Waiting for Send/Receive',
    });

    render(
      <InterlinearizerLoader
        projectId="src"
        webViewId="web-view-1"
        useWebViewScrollGroupScrRef={makeScrollGroupHook()}
        useWebViewState={makeWebViewState({ activeProject: ACTIVE_PROJECT })}
        updateWebViewDefinition={jest.fn(() => true)}
      />,
    );

    expect(await screen.findByText('Waiting for Send/Receive')).toBeInTheDocument();
    expect(screen.queryByTestId('loading-indicator')).not.toBeInTheDocument();
  });
});

describe('InterlinearizerLoader changing book', () => {
  it("keeps the side panel mounted while the next book's pages load", async () => {
    let holdOutlines = false;
    await fakeHost(undefined, (command) =>
      holdOutlines && command === 'interlinearizer.getBookOutline'
        ? new Promise(() => {})
        : undefined,
    );
    jest.mocked(papi.notifications.send).mockResolvedValue('notification-id');
    jest.mocked(useProjectBookIds).mockReturnValue({ bookIds: ['GEN', 'EXO'], isLoading: false });
    const loader = (book: string) => (
      <InterlinearizerLoader
        projectId="src"
        webViewId="web-view-1"
        useWebViewScrollGroupScrRef={makeScrollGroupHook({ book, chapterNum: 1, verseNum: 1 })}
        useWebViewState={makeWebViewState({ sidePanel: 'catalog' })}
        updateWebViewDefinition={jest.fn(() => true)}
      />
    );
    const { rerender } = render(loader('GEN'));
    await screen.findByTestId('well');

    holdOutlines = true;
    rerender(loader('EXO'));

    expect(await screen.findByTestId('loading-indicator')).toBeInTheDocument();
    expect(screen.getByTestId('analysis-catalog-panel')).toBeInTheDocument();
    expect(mockCatalogMounted).toHaveBeenCalledTimes(1);
  });
});

describe('InterlinearizerLoader reading the open book', () => {
  /** Renders the loader on the source `src`, open at GEN 1:1. */
  function renderOnGenesis() {
    render(
      <InterlinearizerLoader
        projectId="src"
        webViewId="web-view-1"
        useWebViewScrollGroupScrRef={makeScrollGroupHook()}
        useWebViewState={makeWebViewState()}
        updateWebViewDefinition={jest.fn(() => true)}
      />,
    );
  }

  /** The names of the commands that the view has sent. */
  const commandsSent = () =>
    jest.mocked(papi.commands.sendCommand).mock.calls.map(([name]) => name);

  it('shows the book from its outline and pages, reading neither the whole analysis nor the whole text', async () => {
    await fakeHost();
    mockLoaderHooks();

    renderOnGenesis();

    expect(await screen.findByTestId('interlinearizer')).toBeInTheDocument();
    expect(commandsSent()).toEqual(
      expect.arrayContaining(['interlinearizer.getBookOutline', 'interlinearizer.getSegments']),
    );
    expect(commandsSent()).not.toContain('interlinearizer.getFullAnalysis');
    expect(commandsSent()).not.toContain('interlinearizer.getTokenizedBook');
  });

  it('asks the session for no outline of a book the project lacks', async () => {
    await fakeHost();
    mockLoaderHooks();
    jest.mocked(useProjectBookIds).mockReturnValue({ bookIds: ['EXO'], isLoading: false });

    renderOnGenesis();

    await waitFor(() => expect(commandsSent()).toContain('interlinearizer.getDraftEnvelope'));
    expect(commandsSent()).not.toContain('interlinearizer.getBookOutline');
  });
});
