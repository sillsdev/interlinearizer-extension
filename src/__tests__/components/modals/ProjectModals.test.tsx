/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import papi, { logger } from '@papi/frontend';
import { useLocalizedStrings } from '@papi/frontend/react';
import type { DraftProject } from 'interlinearizer';
import type { ModalState } from '../../../components/modals/ProjectModals';
import ProjectModals from '../../../components/modals/ProjectModals';
import type { DraftCopyResult } from '../../../types/project-api';
import { emptyAnalysis } from '../../../types/empty-factories';
import { CURRENT_MODEL_VERSION } from '../../../types/model-version';
import type { InterlinearProjectSummary } from '../../../types/interlinear-project-summary';
import type { AnalysisLanguagesChange } from '../../../types/analysis-languages-change';
import type { TextCountsByTag } from '../../../utils/text-counts';
import { makeWebViewState } from '../../test-helpers';

/** Minimal project summary used in tests. */
const MOCK_PROJECT: InterlinearProjectSummary = {
  id: 'proj-1',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  sourceProjectId: 'source-proj',
  analysisLanguages: ['en'],
  name: 'My Project',
};

/** {@link MOCK_PROJECT} with a description. */
const MOCK_PROJECT_WITH_DESCRIPTION: InterlinearProjectSummary = {
  ...MOCK_PROJECT,
  description: 'Project Desc',
};

const MOCK_PROJECT_2: InterlinearProjectSummary = {
  id: 'proj-2',
  createdAt: '2026-02-01T00:00:00Z',
  updatedAt: '2026-02-01T00:00:00Z',
  sourceProjectId: 'source-proj',
  analysisLanguages: ['fr'],
  name: 'French Project',
};

/** A Paratext 9 import row, which the select modal routes to `onOpenImport`, not the draft. */
const MOCK_IMPORT_PROJECT: InterlinearProjectSummary = {
  ...MOCK_PROJECT,
  id: 'import-1',
  pt9Import: { fileHashes: {}, importedAt: '2026-08-01T00:00:00.000Z' },
};

/** A full project (with analysis), as the mocked project-creating commands return. */
const MOCK_FULL_PROJECT = { ...MOCK_PROJECT, analysis: emptyAnalysis() };

/** The strings ProjectModals formats. */
const LOCALIZED: Record<string, string> = {
  '%interlinearizer_retagGlosses_changed%': 'Changed {from} to {to}.',
  '%interlinearizer_retagGlosses_movedWords%': '{words} words.',
  '%interlinearizer_retagGlosses_movedMorphemes%': '{morphemes} morphemes.',
  '%interlinearizer_retagGlosses_movedFreeTranslations%': '{freeTranslations} free translations.',
  '%interlinearizer_retagGlosses_skipped%': '{counts} kept {from}.',
  '%interlinearizer_deleteLanguageText_deleted%': 'Removed {tag} and deleted its {counts}.',
  '%interlinearizer_languageText_glosses%': '{glosses} glosses',
  '%interlinearizer_languageText_freeTranslations%': '{freeTranslations} free translations',
  '%interlinearizer_languageText_both%':
    '{glosses} glosses and {freeTranslations} free translations',
};

/** The change the mocked metadata modal's language button applies; a test may set its own. */
let mockChange: AnalysisLanguagesChange = { analysisLanguages: ['fr', 'en'] };
/** The fields the mocked metadata modal's save button hands back; a test may set its own. */
let mockSavedFields: { name?: string; description?: string; updatedAt?: string } = {
  name: 'Updated',
  updatedAt: '2026-06-15T09:00:00Z',
};
/** What the mocked metadata modal's count button last got. */
let mockCounted: Promise<TextCountsByTag> | undefined;

/** Draft snapshot returned by the default `getDraftSnapshot`. */
const MOCK_DRAFT: DraftProject = {
  sourceProjectId: 'source-proj',
  modelVersion: CURRENT_MODEL_VERSION,
  analysisLanguages: ['en'],
  analysis: emptyAnalysis(),
  dirty: true,
  suggestedDescription: 'Suggested Desc',
};

jest.mock('../../../components/modals/SelectInterlinearProjectModal', () => ({
  __esModule: true,
  SelectInterlinearProjectModal: ({
    activeProjectDeletable,
    isOpening,
    onSelect,
    onCreateNew,
    onClose,
    onViewInfo,
    onProjectDeleted,
  }: {
    activeProjectDeletable?: boolean;
    isOpening?: boolean;
    onSelect: (p: InterlinearProjectSummary) => void;
    onCreateNew: () => void;
    onClose: () => void;
    onViewInfo: (p: InterlinearProjectSummary) => void;
    onProjectDeleted: (id: string) => void;
  }) => (
    <div
      data-testid="select-modal"
      data-is-opening={String(isOpening)}
      data-active-project-deletable={String(activeProjectDeletable)}
    >
      <button type="button" data-testid="select-select" onClick={() => onSelect(MOCK_PROJECT)}>
        Select
      </button>
      <button type="button" data-testid="select-select-2" onClick={() => onSelect(MOCK_PROJECT_2)}>
        Select 2
      </button>
      <button
        type="button"
        data-testid="select-select-import"
        onClick={() => onSelect(MOCK_IMPORT_PROJECT)}
      >
        Select import
      </button>
      <button type="button" data-testid="select-create-new" onClick={onCreateNew}>
        Create new
      </button>
      <button type="button" data-testid="select-close" onClick={onClose}>
        Close
      </button>
      <button type="button" data-testid="select-view-info" onClick={() => onViewInfo(MOCK_PROJECT)}>
        View info
      </button>
      <button
        type="button"
        data-testid="select-view-info-2"
        onClick={() => onViewInfo(MOCK_PROJECT_2)}
      >
        View info 2
      </button>
      <button
        type="button"
        data-testid="select-delete"
        onClick={() => onProjectDeleted(MOCK_PROJECT.id)}
      >
        Delete
      </button>
    </div>
  ),
}));

jest.mock('../../../components/modals/CreateProjectModal', () => ({
  __esModule: true,
  CreateProjectModal: ({
    defaultAnalysisLanguage,
    isSubmitting,
    onClose,
    onCreateDraft,
  }: {
    defaultAnalysisLanguage?: string;
    isSubmitting?: boolean;
    onClose: () => void;
    onCreateDraft: (config: {
      analysisLanguages: string[];
      name?: string;
      description?: string;
    }) => void;
  }) => (
    <div data-testid="create-modal" data-default-lang={defaultAnalysisLanguage}>
      <button data-testid="create-close" disabled={isSubmitting} onClick={onClose} type="button">
        Close
      </button>
      <button
        type="button"
        data-testid="create-submit"
        disabled={isSubmitting}
        onClick={() =>
          onCreateDraft({ analysisLanguages: ['en'], name: 'New', description: 'Desc' })
        }
      >
        Create draft
      </button>
    </div>
  ),
}));

jest.mock('../../../components/modals/SaveAsProjectModal', () => ({
  __esModule: true,
  SaveAsProjectModal: ({
    activeProjectId,
    activeProjectName,
    defaultDescription,
    onSaveNew,
    onOverwrite,
    onClose,
    onCSharpStore,
  }: {
    activeProjectId?: string;
    activeProjectName?: string;
    defaultDescription?: string;
    onSaveNew: (name?: string, description?: string) => void;
    onOverwrite: (p: InterlinearProjectSummary) => void;
    onClose: () => void;
    onCSharpStore?: boolean;
  }) => (
    <div
      data-active-project-id={activeProjectId}
      data-on-c-sharp-store={String(onCSharpStore)}
      data-active-project-name={activeProjectName}
      data-default-description={defaultDescription}
      data-testid="saveas-modal"
    >
      <button
        type="button"
        data-testid="saveas-new"
        onClick={() => onSaveNew('NewName', 'NewDesc')}
      >
        Save new
      </button>
      <button
        type="button"
        data-testid="saveas-overwrite"
        onClick={() => onOverwrite(MOCK_PROJECT)}
      >
        Overwrite
      </button>
      <button type="button" data-testid="saveas-close" onClick={onClose}>
        Close
      </button>
    </div>
  ),
}));

jest.mock('../../../components/modals/DiscardDraftConfirm', () => ({
  __esModule: true,
  DiscardDraftConfirm: ({
    isSubmitting,
    onCancel,
    onConfirm,
  }: {
    isSubmitting?: boolean;
    onCancel: () => void;
    onConfirm: () => void;
  }) => (
    <div data-testid="discard-modal">
      <button
        data-testid="discard-confirm"
        disabled={isSubmitting}
        onClick={onConfirm}
        type="button"
      >
        Discard
      </button>
      <button data-testid="discard-cancel" disabled={isSubmitting} onClick={onCancel} type="button">
        Cancel
      </button>
    </div>
  ),
}));

jest.mock('../../../components/modals/ProjectMetadataModal', () => ({
  __esModule: true,
  ProjectMetadataModal: ({
    analysisLanguages,
    lexiconLanguages,
    viewLanguage,
    isSaveBlocked,
    isSyncLocked,
    countLanguageText,
    onChangeLanguages,
    onClose,
    onProjectSaved,
  }: {
    analysisLanguages: string[];
    lexiconLanguages?: readonly string[];
    viewLanguage?: string;
    isSaveBlocked?: boolean;
    isSyncLocked?: boolean;
    countLanguageText?: () => Promise<TextCountsByTag>;
    onChangeLanguages?: (change: AnalysisLanguagesChange) => Promise<void>;
    onClose: () => void;
    onProjectSaved?: (u: { name?: string; description?: string; updatedAt?: string }) => void;
  }) => (
    <div
      data-testid="metadata-modal"
      data-languages={analysisLanguages.join(',')}
      data-lexicon-languages={lexiconLanguages?.join(',')}
      data-view-language={viewLanguage}
      data-sync-locked={isSyncLocked}
    >
      <button type="button" data-testid="metadata-close" onClick={onClose}>
        Close
      </button>
      {countLanguageText && (
        <button
          type="button"
          data-testid="metadata-count-text"
          onClick={() => {
            mockCounted = countLanguageText();
          }}
        >
          Count
        </button>
      )}
      {onChangeLanguages && (
        <button
          type="button"
          data-testid="metadata-change-languages"
          disabled={isSaveBlocked}
          onClick={() => onChangeLanguages(mockChange)}
        >
          Change languages
        </button>
      )}
      <button
        type="button"
        data-testid="metadata-save"
        disabled={isSaveBlocked}
        onClick={() => {
          onProjectSaved?.(mockSavedFields);
          onClose();
        }}
      >
        Save
      </button>
    </div>
  ),
}));

jest.mock('../../../components/modals/DeleteProjectConfirm', () => ({
  __esModule: true,
  DeleteProjectConfirm: ({
    projectId,
    projectName,
    isPt9Import,
    isActiveProject,
    onCancel,
    onDeleted,
  }: {
    projectId: string;
    projectName?: string;
    isPt9Import: boolean;
    isActiveProject: boolean;
    onCancel: () => void;
    onDeleted: (id: string) => void;
  }) => (
    <div
      data-testid="delete-confirm"
      data-project-name={projectName}
      data-pt9-import={String(isPt9Import)}
      data-active-project={String(isActiveProject)}
    >
      <button type="button" data-testid="delete-confirm-cancel" onClick={onCancel}>
        Cancel
      </button>
      <button type="button" data-testid="delete-confirm-ok" onClick={() => onDeleted(projectId)}>
        Delete
      </button>
    </div>
  ),
}));

/** Props accepted by {@link buildProps}, mirroring ProjectModals' own props. */
type ModalsOverrides = Partial<{
  activeProject: InterlinearProjectSummary | undefined;
  announceUndoable: jest.Mock;
  changeDraftAnalysisLanguages: jest.Mock;
  countDraftLanguageText: jest.Mock;
  subscribeToDraftEdits: jest.Mock;
  defaultAnalysisLanguage: string;
  isDraftLoading: boolean;
  isSyncLocked: boolean;
  lexiconLanguages: string[];
  draftViewLanguage: string;
  hasUnsavedWork: boolean;
  getDraftSnapshot: () => DraftProject | undefined;
  detachFromProject: jest.Mock;
  commitDraft: (
    copy: (snapshot: DraftProject, sessionId: string) => Promise<DraftCopyResult>,
  ) => Promise<boolean>;
  loadFromProject: jest.Mock;
  newDraft: jest.Mock;
  onCSharpStore: boolean;
  projectsOpenOnCSharpStore: boolean | undefined;
  modal: ModalState;
  onImportPt9: jest.Mock;
  onOpenImport: jest.Mock;
  openRequest: { project: InterlinearProjectSummary; requestId: number };
  setModal: jest.Mock;
  useWebViewState: ReturnType<typeof makeWebViewState>;
}>;

/** The session that the draft in these tests is kept in. */
const SESSION_ID = 'session-1';

/**
 * Builds a complete ProjectModals prop set, filling required props with sensible defaults so each
 * test only specifies what it cares about.
 */
function buildProps(overrides: ModalsOverrides = {}) {
  const getDraftSnapshot = overrides.getDraftSnapshot ?? (() => MOCK_DRAFT);
  return {
    activeProject: overrides.activeProject,
    announceUndoable: overrides.announceUndoable ?? jest.fn(),
    changeDraftAnalysisLanguages:
      overrides.changeDraftAnalysisLanguages ?? jest.fn().mockResolvedValue({}),
    countDraftLanguageText: overrides.countDraftLanguageText ?? jest.fn().mockResolvedValue({}),
    subscribeToDraftEdits: overrides.subscribeToDraftEdits ?? jest.fn(() => () => {}),
    defaultAnalysisLanguage: overrides.defaultAnalysisLanguage,
    hasUnsavedWork: overrides.hasUnsavedWork ?? false,
    isDraftLoading: overrides.isDraftLoading ?? false,
    isSyncLocked: overrides.isSyncLocked ?? false,
    lexiconLanguages: overrides.lexiconLanguages ?? [],
    locales: undefined,
    draftViewLanguage: overrides.draftViewLanguage,
    getDraftSnapshot,
    detachFromProject: overrides.detachFromProject ?? jest.fn(),
    commitDraft:
      overrides.commitDraft ??
      (async (copy) => {
        const snapshot = getDraftSnapshot();
        return snapshot ? (await copy(snapshot, SESSION_ID)) !== false : false;
      }),
    loadFromProject: overrides.loadFromProject ?? jest.fn(),
    newDraft: overrides.newDraft ?? jest.fn(),
    onCSharpStore: overrides.onCSharpStore ?? false,
    projectsOpenOnCSharpStore:
      'projectsOpenOnCSharpStore' in overrides ? overrides.projectsOpenOnCSharpStore : false,
    modal: overrides.modal ?? 'none',
    onImportPt9: overrides.onImportPt9 ?? jest.fn(),
    onOpenImport: overrides.onOpenImport ?? jest.fn(),
    openRequest: overrides.openRequest,
    projectId: 'source-proj',
    setModal: overrides.setModal ?? jest.fn(),
    sourceShortName: 'SRC',
    useWebViewState: overrides.useWebViewState ?? makeWebViewState(),
  };
}

/** The host's Save As reply for `project`, having left `omittedBooks` out. */
function savedAs(project: InterlinearProjectSummary, omittedBooks: string[] = []): string {
  return JSON.stringify({ project, omittedBooks });
}

/**
 * A `commitDraft` that runs the copy on {@link MOCK_DRAFT}, under `sessionId`. It records what each
 * copy resolved, so a test can tell whether the draft would count each save as landed.
 */
function recordingCommitDraft(sessionId = SESSION_ID) {
  const outcomes: DraftCopyResult[] = [];
  const commitDraft = jest.fn(
    async (copy: (s: DraftProject, session: string) => Promise<DraftCopyResult>) => {
      const copied = await copy(MOCK_DRAFT, sessionId);
      outcomes.push(copied);
      return copied !== false;
    },
  );
  return { commitDraft, outcomes };
}

/**
 * A `commitDraft` that holds the save until the returned `release` runs the copy on `MOCK_DRAFT`,
 * standing in for the draft's writes still settling.
 */
function heldCommitDraft() {
  let release!: () => void;
  const commitDraft = jest.fn(
    (copy: (s: DraftProject, session: string) => Promise<DraftCopyResult>) =>
      new Promise<boolean>((resolve) => {
        release = () => resolve(copy(MOCK_DRAFT, SESSION_ID).then((copied) => copied !== false));
      }),
  );
  return { commitDraft, release: () => release() };
}

/**
 * Builds a `useWebViewState` stub with optional spies on the setter and/or reset for the
 * `'activeProject'` key, so a test can assert how the active project was updated or cleared. Any
 * unspecified spy — and every key other than `'activeProject'` — gets a no-op. Mirrors
 * {@link makeWebViewState}'s `[value, setter, reset]` shape without type assertions.
 */
function makeWebViewStateWithActiveProjectSpies({
  set = () => {},
  reset = () => {},
}: Readonly<{ set?: (v: unknown) => void; reset?: () => void }> = {}) {
  return <T,>(key: string, defaultValue: T): [T, (v: T) => void, () => void] => [
    defaultValue,
    key === 'activeProject' ? set : () => {},
    key === 'activeProject' ? reset : () => {},
  ];
}

beforeEach(() => {
  jest.mocked(useLocalizedStrings).mockReturnValue([LOCALIZED, false]);
  mockChange = { analysisLanguages: ['fr', 'en'] };
  mockSavedFields = { name: 'Updated', updatedAt: '2026-06-15T09:00:00Z' };
  mockCounted = undefined;
});

describe('ProjectModals', () => {
  beforeEach(() => {
    jest.mocked(papi.notifications.send).mockResolvedValue('notification-id');
    jest.mocked(papi.commands.sendCommand).mockResolvedValue(undefined);
  });

  describe('modal visibility', () => {
    it('renders nothing when modal is none', () => {
      const { container } = render(<ProjectModals {...buildProps({ modal: 'none' })} />);
      expect(container.querySelector('[data-testid]')).toBeNull();
    });

    it('renders the select modal when modal is select', () => {
      render(<ProjectModals {...buildProps({ modal: 'select' })} />);
      expect(screen.getByTestId('select-modal')).toBeInTheDocument();
    });

    it('lets the select modal offer Delete for the active project off the C# store', () => {
      render(<ProjectModals {...buildProps({ modal: 'select' })} />);
      expect(screen.getByTestId('select-modal')).toHaveAttribute(
        'data-active-project-deletable',
        'true',
      );
    });

    it('withholds Delete for the active project from the select modal on the C# store', () => {
      render(<ProjectModals {...buildProps({ modal: 'select', onCSharpStore: true })} />);
      expect(screen.getByTestId('select-modal')).toHaveAttribute(
        'data-active-project-deletable',
        'false',
      );
    });

    it('renders the create modal when modal is create', () => {
      render(<ProjectModals {...buildProps({ modal: 'create' })} />);
      expect(screen.getByTestId('create-modal')).toBeInTheDocument();
    });

    it('renders the save-as modal with the active project name when modal is saveAs', () => {
      render(<ProjectModals {...buildProps({ modal: 'saveAs', activeProject: MOCK_PROJECT })} />);
      expect(screen.getByTestId('saveas-modal')).toHaveAttribute(
        'data-active-project-name',
        MOCK_PROJECT.name,
      );
    });

    it('forwards the active project id to the save-as modal so it can badge that overwrite target', () => {
      render(<ProjectModals {...buildProps({ modal: 'saveAs', activeProject: MOCK_PROJECT })} />);
      expect(screen.getByTestId('saveas-modal')).toHaveAttribute(
        'data-active-project-id',
        'proj-1',
      );
    });

    it("offers the draft's suggested description to the save-as modal off the C# store", () => {
      render(
        <ProjectModals
          {...buildProps({
            modal: 'saveAs',
            activeProject: MOCK_PROJECT_WITH_DESCRIPTION,
          })}
        />,
      );
      expect(screen.getByTestId('saveas-modal')).toHaveAttribute(
        'data-default-description',
        'Suggested Desc',
      );
    });

    it("offers the active project's description to the save-as modal on the C# store", () => {
      render(
        <ProjectModals
          {...buildProps({
            modal: 'saveAs',
            activeProject: MOCK_PROJECT_WITH_DESCRIPTION,
            onCSharpStore: true,
          })}
        />,
      );
      expect(screen.getByTestId('saveas-modal')).toHaveAttribute(
        'data-default-description',
        MOCK_PROJECT_WITH_DESCRIPTION.description,
      );
    });

    it('offers no description to the save-as modal on the C# store when the active project has none', () => {
      render(
        <ProjectModals
          {...buildProps({ modal: 'saveAs', activeProject: MOCK_PROJECT, onCSharpStore: true })}
        />,
      );
      expect(screen.getByTestId('saveas-modal')).not.toHaveAttribute('data-default-description');
    });

    it.each([true, false])(
      'passes whether the session is on the C# store (%s) to the save-as modal',
      (onCSharpStore) => {
        render(
          <ProjectModals
            {...buildProps({ modal: 'saveAs', activeProject: MOCK_PROJECT, onCSharpStore })}
          />,
        );
        expect(screen.getByTestId('saveas-modal')).toHaveAttribute(
          'data-on-c-sharp-store',
          String(onCSharpStore),
        );
      },
    );

    it('renders the metadata modal when modal is metadata and activeProject is set', () => {
      render(<ProjectModals {...buildProps({ modal: 'metadata', activeProject: MOCK_PROJECT })} />);
      expect(screen.getByTestId('metadata-modal')).toBeInTheDocument();
    });

    it('renders nothing when modal is metadata but no active or metadata project', () => {
      const { container } = render(
        <ProjectModals {...buildProps({ modal: 'metadata', activeProject: undefined })} />,
      );
      expect(container.querySelector('[data-testid="metadata-modal"]')).toBeNull();
    });

    it('forwards defaultAnalysisLanguage to the create modal', () => {
      render(<ProjectModals {...buildProps({ modal: 'create', defaultAnalysisLanguage: 'es' })} />);
      expect(screen.getByTestId('create-modal')).toHaveAttribute('data-default-lang', 'es');
    });
  });

  describe('open (select) flow', () => {
    it('loads the chosen project into the draft by id and closes when not dirty', async () => {
      const loadFromProject = jest.fn();
      const setModal = jest.fn();
      render(<ProjectModals {...buildProps({ modal: 'select', loadFromProject, setModal })} />);

      await userEvent.click(screen.getByTestId('select-select'));

      await waitFor(() => expect(setModal).toHaveBeenCalledWith('none'));
      expect(loadFromProject).toHaveBeenCalledWith('proj-1');
    });

    it('makes the chosen project active without loading it into the draft while projects open on the C# store', async () => {
      const loadFromProject = jest.fn();
      const setModal = jest.fn();
      const setActiveProject = jest.fn();
      render(
        <ProjectModals
          {...buildProps({
            modal: 'select',
            loadFromProject,
            setModal,
            projectsOpenOnCSharpStore: true,
            useWebViewState: makeWebViewStateWithActiveProjectSpies({ set: setActiveProject }),
          })}
        />,
      );

      await userEvent.click(screen.getByTestId('select-select'));

      await waitFor(() => expect(setModal).toHaveBeenCalledWith('none'));
      expect(setActiveProject).toHaveBeenCalledWith(MOCK_PROJECT);
      expect(loadFromProject).not.toHaveBeenCalled();
    });

    it('tells the user and opens nothing, keeping the modal, until it is known where projects open', async () => {
      const loadFromProject = jest.fn();
      const setModal = jest.fn();
      const setActiveProject = jest.fn();
      render(
        <ProjectModals
          {...buildProps({
            modal: 'select',
            loadFromProject,
            setModal,
            projectsOpenOnCSharpStore: undefined,
            useWebViewState: makeWebViewStateWithActiveProjectSpies({ set: setActiveProject }),
          })}
        />,
      );

      await userEvent.click(screen.getByTestId('select-select'));

      await waitFor(() =>
        expect(papi.notifications.send).toHaveBeenCalledWith({
          message: '%interlinearizer_info_store_unknown%',
          severity: 'info',
        }),
      );
      expect(loadFromProject).not.toHaveBeenCalled();
      expect(setActiveProject).not.toHaveBeenCalled();
      expect(setModal).not.toHaveBeenCalled();
    });

    it('keeps the active project and the modal when the draft cannot be replaced', async () => {
      const loadFromProject = jest.fn().mockRejectedValue(new Error('disk full'));
      const setModal = jest.fn();
      const setActiveProject = jest.fn();
      render(
        <ProjectModals
          {...buildProps({
            modal: 'select',
            loadFromProject,
            setModal,
            useWebViewState: makeWebViewStateWithActiveProjectSpies({ set: setActiveProject }),
          })}
        />,
      );

      await userEvent.click(screen.getByTestId('select-select'));

      await waitFor(() =>
        expect(papi.notifications.send).toHaveBeenCalledWith({
          message: '%interlinearizer_error_load_projects_failed%',
          severity: 'error',
        }),
      );
      expect(setActiveProject).not.toHaveBeenCalled();
      expect(setModal).not.toHaveBeenCalledWith('none');
    });

    it('leaves the notice to update to the host when the chosen project was saved by a newer build', async () => {
      const loadFromProject = jest
        .fn()
        .mockRejectedValue(
          new Error(
            'Interlinearizer: project p has model version 2, which is newer than this build supports (1)',
          ),
        );
      render(<ProjectModals {...buildProps({ modal: 'select', loadFromProject })} />);

      await userEvent.click(screen.getByTestId('select-select'));

      await waitFor(() =>
        expect(logger.error).toHaveBeenCalledWith(
          'Interlinearizer: failed to open project into draft',
          expect.any(Error),
        ),
      );
      expect(papi.notifications.send).not.toHaveBeenCalled();
    });

    it('marks the select modal as opening while the chosen project loads, and clears it after', async () => {
      let finishLoad: () => void = () => {};
      const loadFromProject = jest.fn(
        () =>
          new Promise<void>((resolve) => {
            finishLoad = resolve;
          }),
      );
      render(<ProjectModals {...buildProps({ modal: 'select', loadFromProject })} />);
      expect(screen.getByTestId('select-modal')).toHaveAttribute('data-is-opening', 'false');

      await userEvent.click(screen.getByTestId('select-select'));
      await waitFor(() =>
        expect(screen.getByTestId('select-modal')).toHaveAttribute('data-is-opening', 'true'),
      );

      finishLoad();
      await waitFor(() =>
        expect(screen.getByTestId('select-modal')).toHaveAttribute('data-is-opening', 'false'),
      );
    });

    it('calls setModal with none when the select modal is closed', async () => {
      const setModal = jest.fn();
      render(<ProjectModals {...buildProps({ modal: 'select', setModal })} />);
      await userEvent.click(screen.getByTestId('select-close'));
      expect(setModal).toHaveBeenCalledWith('none');
    });

    it('calls setModal with create when create new is clicked', async () => {
      const setModal = jest.fn();
      render(<ProjectModals {...buildProps({ modal: 'select', setModal })} />);
      await userEvent.click(screen.getByTestId('select-create-new'));
      expect(setModal).toHaveBeenCalledWith('create');
    });

    it('opens the metadata modal for the chosen project when view info is clicked', async () => {
      const setModal = jest.fn();
      render(<ProjectModals {...buildProps({ modal: 'select', setModal })} />);
      await userEvent.click(screen.getByTestId('select-view-info'));
      expect(setModal).toHaveBeenCalledWith('metadata');
    });
  });

  describe('new (create) flow', () => {
    it('creates the project without seeding the draft while projects open on the C# store', async () => {
      jest
        .mocked(papi.commands.sendCommand)
        .mockResolvedValueOnce(JSON.stringify(MOCK_FULL_PROJECT));
      const newDraft = jest.fn();
      const setActiveProject = jest.fn();
      render(
        <ProjectModals
          {...buildProps({
            modal: 'create',
            newDraft,
            projectsOpenOnCSharpStore: true,
            useWebViewState: makeWebViewStateWithActiveProjectSpies({ set: setActiveProject }),
          })}
        />,
      );

      await userEvent.click(screen.getByTestId('create-submit'));

      await waitFor(() => expect(setActiveProject).toHaveBeenCalledWith(MOCK_PROJECT));
      expect(newDraft).not.toHaveBeenCalled();
    });

    it('tells the user and creates nothing, keeping the modal, until it is known where projects open', async () => {
      const newDraft = jest.fn();
      const setModal = jest.fn();
      const resetActiveProject = jest.fn();
      render(
        <ProjectModals
          {...buildProps({
            modal: 'create',
            newDraft,
            setModal,
            projectsOpenOnCSharpStore: undefined,
            useWebViewState: makeWebViewStateWithActiveProjectSpies({ reset: resetActiveProject }),
          })}
        />,
      );

      await userEvent.click(screen.getByTestId('create-submit'));

      await waitFor(() =>
        expect(papi.notifications.send).toHaveBeenCalledWith({
          message: '%interlinearizer_info_store_unknown%',
          severity: 'info',
        }),
      );
      expect(newDraft).not.toHaveBeenCalled();
      expect(
        jest
          .mocked(papi.commands.sendCommand)
          .mock.calls.some(([command]) => command === 'interlinearizer.createProject'),
      ).toBe(false);
      expect(resetActiveProject).not.toHaveBeenCalled();
      expect(setModal).not.toHaveBeenCalled();
    });

    it('keeps the active project and the modal open when creation fails on the C# store', async () => {
      const setModal = jest.fn();
      const resetActiveProject = jest.fn();
      render(
        <ProjectModals
          {...buildProps({
            modal: 'create',
            setModal,
            projectsOpenOnCSharpStore: true,
            useWebViewState: makeWebViewStateWithActiveProjectSpies({ reset: resetActiveProject }),
          })}
        />,
      );

      await userEvent.click(screen.getByTestId('create-submit'));

      // The default sendCommand mock resolves undefined, which fails to parse as the project.
      await waitFor(() =>
        expect(logger.error).toHaveBeenCalledWith(
          'Interlinearizer: failed to create project from New dialog',
          expect.anything(),
        ),
      );
      expect(resetActiveProject).not.toHaveBeenCalled();
      expect(setModal).not.toHaveBeenCalledWith('none');
    });

    it('seeds the draft, calls createProject on the backend, and closes', async () => {
      // createProject returns a FULL project (analysis included); only its summary should be cached.
      jest
        .mocked(papi.commands.sendCommand)
        .mockResolvedValueOnce(JSON.stringify(MOCK_FULL_PROJECT));
      const newDraft = jest.fn();
      const setModal = jest.fn();
      const setActiveProject = jest.fn();
      const resetActiveProject = jest.fn();
      render(
        <ProjectModals
          {...buildProps({
            modal: 'create',
            newDraft,
            setModal,
            useWebViewState: makeWebViewStateWithActiveProjectSpies({
              set: setActiveProject,
              reset: resetActiveProject,
            }),
          })}
        />,
      );

      await userEvent.click(screen.getByTestId('create-submit'));

      await waitFor(() => expect(setActiveProject).toHaveBeenCalledWith(MOCK_PROJECT));
      expect(setActiveProject.mock.calls[0][0]).not.toHaveProperty('analysis');
      expect(newDraft).toHaveBeenCalledWith({
        analysisLanguages: ['en'],
        suggestedDescription: 'Desc',
      });
      expect(papi.commands.sendCommand).toHaveBeenCalledWith(
        'interlinearizer.createProject',
        'source-proj',
        ['en'],
        undefined,
        'New',
        'Desc',
      );
      expect(resetActiveProject).not.toHaveBeenCalled();
      expect(setModal).toHaveBeenCalledWith('none');
    });

    it('falls back to resetActiveProject and keeps modal open when backend project creation fails', async () => {
      // Default mock returns undefined; JSON.parse(undefined) throws into the catch block.
      const newDraft = jest.fn();
      const setModal = jest.fn();
      const resetActiveProject = jest.fn();
      render(
        <ProjectModals
          {...buildProps({
            modal: 'create',
            newDraft,
            setModal,
            useWebViewState: makeWebViewStateWithActiveProjectSpies({ reset: resetActiveProject }),
          })}
        />,
      );

      await userEvent.click(screen.getByTestId('create-submit'));

      await waitFor(() => expect(resetActiveProject).toHaveBeenCalledTimes(1));
      expect(newDraft).toHaveBeenCalledWith({
        analysisLanguages: ['en'],
        suggestedDescription: 'Desc',
      });
      expect(papi.commands.sendCommand).toHaveBeenCalledWith(
        'interlinearizer.createProject',
        'source-proj',
        ['en'],
        undefined,
        'New',
        'Desc',
      );
      expect(setModal).not.toHaveBeenCalledWith('none');
    });

    it('creates no project and keeps the modal open when the draft cannot be replaced', async () => {
      const newDraft = jest.fn().mockRejectedValue(new Error('disk full'));
      const setModal = jest.fn();
      render(<ProjectModals {...buildProps({ modal: 'create', newDraft, setModal })} />);

      await userEvent.click(screen.getByTestId('create-submit'));

      await waitFor(() =>
        expect(papi.notifications.send).toHaveBeenCalledWith({
          message: '%interlinearizer_error_create_project_failed%',
          severity: 'error',
        }),
      );
      expect(logger.error).toHaveBeenCalledWith(
        'Interlinearizer: failed to start the draft from New dialog',
        expect.any(Error),
      );
      expect(papi.commands.sendCommand).not.toHaveBeenCalled();
      expect(setModal).not.toHaveBeenCalledWith('none');
    });

    it('notifies and falls back to resetActiveProject and keeps modal open when backend returns a non-project shape', async () => {
      jest.mocked(papi.commands.sendCommand).mockResolvedValueOnce(JSON.stringify({ bad: true }));
      const setModal = jest.fn();
      const resetActiveProject = jest.fn();
      render(
        <ProjectModals
          {...buildProps({
            modal: 'create',
            setModal,
            useWebViewState: makeWebViewStateWithActiveProjectSpies({ reset: resetActiveProject }),
          })}
        />,
      );

      await userEvent.click(screen.getByTestId('create-submit'));

      await waitFor(() => expect(resetActiveProject).toHaveBeenCalledTimes(1));
      expect(papi.notifications.send).toHaveBeenCalledWith({
        message: '%interlinearizer_error_create_project_failed%',
        severity: 'error',
      });
      expect(setModal).not.toHaveBeenCalledWith('none');
    });

    it('calls setModal with none when the create modal closes without a select source', async () => {
      const setModal = jest.fn();
      render(<ProjectModals {...buildProps({ modal: 'create', setModal })} />);
      await userEvent.click(screen.getByTestId('create-close'));
      expect(setModal).toHaveBeenCalledWith('none');
    });

    it('returns to the select modal when the create modal was opened from it', async () => {
      const setModal = jest.fn();
      const useWebViewState = makeWebViewState();
      const { rerender } = render(
        <ProjectModals {...buildProps({ modal: 'select', setModal, useWebViewState })} />,
      );
      await userEvent.click(screen.getByTestId('select-create-new'));
      rerender(<ProjectModals {...buildProps({ modal: 'create', setModal, useWebViewState })} />);
      setModal.mockClear();
      await userEvent.click(screen.getByTestId('create-close'));
      expect(setModal).toHaveBeenCalledWith('select');
    });
  });

  describe('discard confirmation (dirty draft)', () => {
    it('confirms before opening a project when the draft is dirty', async () => {
      const loadFromProject = jest.fn();
      render(
        <ProjectModals
          {...buildProps({ modal: 'select', hasUnsavedWork: true, loadFromProject })}
        />,
      );

      await userEvent.click(screen.getByTestId('select-select'));
      // The discard confirm overlays the still-mounted select modal (so confirming Open does not
      // unmount and re-fetch it); the project is not opened yet.
      expect(screen.getByTestId('discard-modal')).toBeInTheDocument();
      expect(screen.getByTestId('select-modal')).toBeInTheDocument();
      expect(loadFromProject).not.toHaveBeenCalled();

      await userEvent.click(screen.getByTestId('discard-confirm'));
      await waitFor(() => expect(loadFromProject).toHaveBeenCalled());
    });

    it('cancels the discard confirm and returns to the select modal', async () => {
      const loadFromProject = jest.fn();
      render(
        <ProjectModals
          {...buildProps({ modal: 'select', hasUnsavedWork: true, loadFromProject })}
        />,
      );

      await userEvent.click(screen.getByTestId('select-select'));
      await userEvent.click(screen.getByTestId('discard-cancel'));

      expect(screen.queryByTestId('discard-modal')).toBeNull();
      expect(screen.getByTestId('select-modal')).toBeInTheDocument();
      expect(loadFromProject).not.toHaveBeenCalled();
    });

    it('confirms before creating a project when the draft is dirty', async () => {
      const newDraft = jest.fn();
      render(
        <ProjectModals {...buildProps({ modal: 'create', hasUnsavedWork: true, newDraft })} />,
      );

      await userEvent.click(screen.getByTestId('create-submit'));
      expect(screen.getByTestId('discard-modal')).toBeInTheDocument();
      // Neither draft nor project creation should start until the user confirms discarding.
      expect(newDraft).not.toHaveBeenCalled();
      expect(papi.commands.sendCommand).not.toHaveBeenCalled();

      await userEvent.click(screen.getByTestId('discard-confirm'));
      await waitFor(() =>
        expect(newDraft).toHaveBeenCalledWith({
          analysisLanguages: ['en'],
          suggestedDescription: 'Desc',
        }),
      );
      expect(papi.commands.sendCommand).toHaveBeenCalledWith(
        'interlinearizer.createProject',
        'source-proj',
        ['en'],
        undefined,
        'New',
        'Desc',
      );
    });

    it('creates the project and closes after confirming the discard on a dirty draft', async () => {
      jest.mocked(papi.commands.sendCommand).mockResolvedValueOnce(JSON.stringify(MOCK_PROJECT));
      const setModal = jest.fn();
      const setActiveProject = jest.fn();
      render(
        <ProjectModals
          {...buildProps({
            modal: 'create',
            hasUnsavedWork: true,
            setModal,
            useWebViewState: makeWebViewStateWithActiveProjectSpies({ set: setActiveProject }),
          })}
        />,
      );

      await userEvent.click(screen.getByTestId('create-submit'));
      expect(screen.getByTestId('discard-modal')).toBeInTheDocument();

      await userEvent.click(screen.getByTestId('discard-confirm'));
      await waitFor(() => expect(setModal).toHaveBeenCalledWith('none'));
      expect(setActiveProject).toHaveBeenCalledWith(MOCK_PROJECT);
    });

    it('disables the discard-confirm button while an open is in flight', async () => {
      let finishLoad: () => void = () => {};
      const loadFromProject = jest.fn(
        () =>
          new Promise<void>((resolve) => {
            finishLoad = resolve;
          }),
      );
      render(
        <ProjectModals
          {...buildProps({ modal: 'select', hasUnsavedWork: true, loadFromProject })}
        />,
      );

      await userEvent.click(screen.getByTestId('select-select'));
      expect(screen.getByTestId('discard-confirm')).toBeEnabled();

      await userEvent.click(screen.getByTestId('discard-confirm'));
      expect(screen.getByTestId('discard-confirm')).toBeDisabled();

      finishLoad();
      await waitFor(() => expect(screen.queryByTestId('discard-modal')).toBeNull());
    });
  });

  describe('save as flow', () => {
    it('has the host create a project from the stored draft through commitDraft, and closes', async () => {
      jest.mocked(papi.commands.sendCommand).mockResolvedValueOnce(savedAs(MOCK_PROJECT));
      const { commitDraft, outcomes } = recordingCommitDraft();
      const setModal = jest.fn();
      render(<ProjectModals {...buildProps({ modal: 'saveAs', commitDraft, setModal })} />);

      await userEvent.click(screen.getByTestId('saveas-new'));

      await waitFor(() => expect(setModal).toHaveBeenCalledWith('none'));
      // One command carrying only metadata: the host copies the analysis from the stored draft.
      expect(papi.commands.sendCommand).toHaveBeenCalledTimes(1);
      expect(papi.commands.sendCommand).toHaveBeenCalledWith(
        'interlinearizer.saveDraftAsProject',
        SESSION_ID,
        'source-proj',
        ['en'],
        undefined,
        'NewName',
        'NewDesc',
      );
      // The copy landed, so the draft counts the save.
      expect(outcomes).toEqual([true]);
    });

    it('saves as a new project through the session that keeps the draft', async () => {
      jest.mocked(papi.commands.sendCommand).mockResolvedValueOnce(savedAs(MOCK_PROJECT));
      const { commitDraft } = recordingCommitDraft();
      render(<ProjectModals {...buildProps({ modal: 'saveAs', commitDraft })} />);

      await userEvent.click(screen.getByTestId('saveas-new'));

      await waitFor(() =>
        expect(papi.commands.sendCommand).toHaveBeenCalledWith(
          'interlinearizer.saveDraftAsProject',
          SESSION_ID,
          'source-proj',
          ['en'],
          undefined,
          'NewName',
          'NewDesc',
        ),
      );
    });

    it('reports a copy that left books out as partial, and closes', async () => {
      jest.mocked(papi.commands.sendCommand).mockResolvedValueOnce(savedAs(MOCK_PROJECT, ['JHN']));
      const { commitDraft, outcomes } = recordingCommitDraft();
      const setModal = jest.fn();
      render(<ProjectModals {...buildProps({ modal: 'saveAs', commitDraft, setModal })} />);

      await userEvent.click(screen.getByTestId('saveas-new'));

      await waitFor(() => expect(setModal).toHaveBeenCalledWith('none'));
      expect(outcomes).toEqual(['partial']);
    });

    it('sends nothing until the draft lets the save run', async () => {
      const { commitDraft, release } = heldCommitDraft();
      jest.mocked(papi.commands.sendCommand).mockResolvedValueOnce(savedAs(MOCK_PROJECT));
      render(<ProjectModals {...buildProps({ modal: 'saveAs', commitDraft })} />);

      await userEvent.click(screen.getByTestId('saveas-new'));
      expect(commitDraft).toHaveBeenCalledTimes(1);
      expect(papi.commands.sendCommand).not.toHaveBeenCalled();

      await act(async () => release());
      expect(papi.commands.sendCommand).toHaveBeenCalledWith(
        'interlinearizer.saveDraftAsProject',
        SESSION_ID,
        'source-proj',
        ['en'],
        undefined,
        'NewName',
        'NewDesc',
      );
    });

    it('does not save as a new project when the draft cannot settle its writes', async () => {
      render(
        <ProjectModals
          {...buildProps({
            modal: 'saveAs',
            commitDraft: () => Promise.reject(new Error('disk full')),
          })}
        />,
      );

      await userEvent.click(screen.getByTestId('saveas-new'));

      await waitFor(() =>
        expect(logger.error).toHaveBeenCalledWith(
          'Interlinearizer: failed to save draft as new project',
          expect.any(Error),
        ),
      );
      expect(papi.commands.sendCommand).not.toHaveBeenCalled();
    });

    it('caches only the summary of the created project on Save As New', async () => {
      const setActiveProject = jest.fn();
      jest.mocked(papi.commands.sendCommand).mockResolvedValueOnce(savedAs(MOCK_FULL_PROJECT));
      render(
        <ProjectModals
          {...buildProps({
            modal: 'saveAs',
            useWebViewState: makeWebViewStateWithActiveProjectSpies({ set: setActiveProject }),
          })}
        />,
      );

      await userEvent.click(screen.getByTestId('saveas-new'));

      await waitFor(() => expect(setActiveProject).toHaveBeenCalledWith(MOCK_PROJECT));
      expect(setActiveProject.mock.calls[0][0]).not.toHaveProperty('analysis');
    });

    it('notifies and reports the save as not landed when save as new returns a non-project shape', async () => {
      jest.mocked(papi.commands.sendCommand).mockResolvedValueOnce(JSON.stringify({ bad: true }));
      const { commitDraft, outcomes } = recordingCommitDraft();
      const setModal = jest.fn();
      render(<ProjectModals {...buildProps({ modal: 'saveAs', commitDraft, setModal })} />);

      await userEvent.click(screen.getByTestId('saveas-new'));

      await waitFor(() => expect(papi.notifications.send).toHaveBeenCalledTimes(1));
      expect(outcomes).toEqual([false]);
      expect(setModal).not.toHaveBeenCalled();
    });

    it('logs and keeps the modal open when saving a new project rejects', async () => {
      jest.mocked(papi.commands.sendCommand).mockRejectedValueOnce(new Error('boom'));
      const setModal = jest.fn();
      render(<ProjectModals {...buildProps({ modal: 'saveAs', setModal })} />);

      await userEvent.click(screen.getByTestId('saveas-new'));

      await waitFor(() =>
        expect(logger.error).toHaveBeenCalledWith(
          'Interlinearizer: failed to save draft as new project',
          expect.any(Error),
        ),
      );
      expect(setModal).not.toHaveBeenCalled();
    });

    it('has the host copy the stored draft into an existing project through commitDraft, and closes', async () => {
      jest.mocked(papi.commands.sendCommand).mockResolvedValueOnce(JSON.stringify(MOCK_PROJECT));
      const { commitDraft, outcomes } = recordingCommitDraft();
      const setModal = jest.fn();
      render(<ProjectModals {...buildProps({ modal: 'saveAs', commitDraft, setModal })} />);

      await userEvent.click(screen.getByTestId('saveas-overwrite'));

      await waitFor(() => expect(setModal).toHaveBeenCalledWith('none'));
      expect(papi.commands.sendCommand).toHaveBeenCalledWith(
        'interlinearizer.saveDraftToProject',
        SESSION_ID,
        'source-proj',
        'proj-1',
        { targetProjectId: undefined },
      );
      expect(outcomes).toEqual([true]);
    });

    it('overwrites a project through the session that keeps the draft', async () => {
      jest.mocked(papi.commands.sendCommand).mockResolvedValueOnce(JSON.stringify(MOCK_PROJECT));
      const { commitDraft } = recordingCommitDraft();
      render(<ProjectModals {...buildProps({ modal: 'saveAs', commitDraft })} />);

      await userEvent.click(screen.getByTestId('saveas-overwrite'));

      await waitFor(() =>
        expect(papi.commands.sendCommand).toHaveBeenCalledWith(
          'interlinearizer.saveDraftToProject',
          SESSION_ID,
          'source-proj',
          'proj-1',
          { targetProjectId: undefined },
        ),
      );
    });

    it('sends no overwrite until the draft lets the save run', async () => {
      const { commitDraft, release } = heldCommitDraft();
      jest.mocked(papi.commands.sendCommand).mockResolvedValueOnce(JSON.stringify(MOCK_PROJECT));
      render(<ProjectModals {...buildProps({ modal: 'saveAs', commitDraft })} />);

      await userEvent.click(screen.getByTestId('saveas-overwrite'));
      expect(commitDraft).toHaveBeenCalledTimes(1);
      expect(papi.commands.sendCommand).not.toHaveBeenCalled();

      await act(async () => release());
      expect(papi.commands.sendCommand).toHaveBeenCalledWith(
        'interlinearizer.saveDraftToProject',
        SESSION_ID,
        'source-proj',
        'proj-1',
        { targetProjectId: undefined },
      );
    });

    it('does not overwrite an existing project when the draft cannot settle its writes', async () => {
      render(
        <ProjectModals
          {...buildProps({
            modal: 'saveAs',
            commitDraft: () => Promise.reject(new Error('disk full')),
          })}
        />,
      );

      await userEvent.click(screen.getByTestId('saveas-overwrite'));

      await waitFor(() =>
        expect(logger.error).toHaveBeenCalledWith(
          'Interlinearizer: failed to overwrite project with draft',
          expect.any(Error),
        ),
      );
      expect(papi.commands.sendCommand).not.toHaveBeenCalled();
    });

    it('caches only the summary of the server-returned project (with its refreshed updatedAt) on overwrite', async () => {
      const setActiveProject = jest.fn();
      // The host returns a FULL project (analysis included) with a bumped updatedAt.
      const refreshedFull = { ...MOCK_FULL_PROJECT, updatedAt: '2026-06-15T09:00:00Z' };
      jest.mocked(papi.commands.sendCommand).mockResolvedValueOnce(JSON.stringify(refreshedFull));
      render(
        <ProjectModals
          {...buildProps({
            modal: 'saveAs',
            useWebViewState: makeWebViewStateWithActiveProjectSpies({ set: setActiveProject }),
          })}
        />,
      );

      await userEvent.click(screen.getByTestId('saveas-overwrite'));

      // The bumped updatedAt (not the seeded one) proves the server response was preferred over the
      // pre-save fallback; projecting it to a summary drops the analysis.
      await waitFor(() =>
        expect(setActiveProject).toHaveBeenCalledWith({
          ...MOCK_PROJECT,
          updatedAt: '2026-06-15T09:00:00Z',
        }),
      );
      expect(setActiveProject.mock.calls[0][0]).not.toHaveProperty('analysis');
    });

    it('logs and keeps the modal open when the overwrite payload is malformed', async () => {
      const setActiveProject = jest.fn();
      const setModal = jest.fn();
      jest.mocked(papi.commands.sendCommand).mockResolvedValueOnce(JSON.stringify({ bad: true }));
      render(
        <ProjectModals
          {...buildProps({
            modal: 'saveAs',
            setModal,
            useWebViewState: makeWebViewStateWithActiveProjectSpies({ set: setActiveProject }),
          })}
        />,
      );

      await userEvent.click(screen.getByTestId('saveas-overwrite'));

      await waitFor(() =>
        expect(logger.error).toHaveBeenCalledWith(
          'Interlinearizer: failed to overwrite project with draft',
          expect.any(Error),
        ),
      );
      expect(setActiveProject).not.toHaveBeenCalled();
      expect(setModal).not.toHaveBeenCalled();
    });

    it('tells the user and leaves the modal open when the overwritten project is gone', async () => {
      const setActiveProject = jest.fn();
      const { commitDraft, outcomes } = recordingCommitDraft();
      const setModal = jest.fn();
      // The command resolves undefined (the blanket default): the project no longer exists.
      render(
        <ProjectModals
          {...buildProps({
            modal: 'saveAs',
            commitDraft,
            setModal,
            useWebViewState: makeWebViewStateWithActiveProjectSpies({ set: setActiveProject }),
          })}
        />,
      );

      await userEvent.click(screen.getByTestId('saveas-overwrite'));

      await waitFor(() =>
        expect(papi.notifications.send).toHaveBeenCalledWith({
          message: '%interlinearizer_error_save_project_missing%',
          severity: 'error',
        }),
      );
      expect(setActiveProject).not.toHaveBeenCalled();
      // Nothing landed, so the draft stays dirty.
      expect(outcomes).toEqual([false]);
      expect(setModal).not.toHaveBeenCalled();
    });

    it("sends the draft's target with the overwrite so the host sets it in the same write", async () => {
      const draftWithConfig: DraftProject = {
        sourceProjectId: 'source-proj',
        modelVersion: CURRENT_MODEL_VERSION,
        analysisLanguages: ['sw', 'fr'],
        targetProjectId: 'tgt-9',
        analysis: emptyAnalysis(),
        dirty: true,
      };
      render(
        <ProjectModals
          {...buildProps({ modal: 'saveAs', getDraftSnapshot: () => draftWithConfig })}
        />,
      );

      await userEvent.click(screen.getByTestId('saveas-overwrite'));

      // One command carries the draft's alignment target; the host takes the languages from the
      // stored draft. The project's own name and description are not sent, so the host keeps them.
      await waitFor(() =>
        expect(papi.commands.sendCommand).toHaveBeenCalledWith(
          'interlinearizer.saveDraftToProject',
          SESSION_ID,
          'source-proj',
          'proj-1',
          { targetProjectId: 'tgt-9' },
        ),
      );
      expect(papi.commands.sendCommand).toHaveBeenCalledTimes(1);
    });

    it('logs and keeps the modal open when overwriting rejects', async () => {
      jest.mocked(papi.commands.sendCommand).mockRejectedValueOnce(new Error('boom'));
      const setModal = jest.fn();
      render(<ProjectModals {...buildProps({ modal: 'saveAs', setModal })} />);

      await userEvent.click(screen.getByTestId('saveas-overwrite'));

      await waitFor(() =>
        expect(logger.error).toHaveBeenCalledWith(
          'Interlinearizer: failed to overwrite project with draft',
          expect.any(Error),
        ),
      );
      expect(setModal).not.toHaveBeenCalled();
    });

    it('calls setModal with none when the save-as modal is closed', async () => {
      const setModal = jest.fn();
      render(<ProjectModals {...buildProps({ modal: 'saveAs', setModal })} />);
      await userEvent.click(screen.getByTestId('saveas-close'));
      expect(setModal).toHaveBeenCalledWith('none');
    });
  });

  describe('metadata flow', () => {
    it('calls setModal with none when the metadata modal closes without a select source', async () => {
      const setModal = jest.fn();
      render(
        <ProjectModals
          {...buildProps({ modal: 'metadata', activeProject: MOCK_PROJECT, setModal })}
        />,
      );
      await userEvent.click(screen.getByTestId('metadata-close'));
      expect(setModal).toHaveBeenCalledWith('none');
    });

    it('returns to the select modal on close when opened via view info', async () => {
      const setModal = jest.fn();
      const useWebViewState = makeWebViewState();
      const { rerender } = render(
        <ProjectModals {...buildProps({ modal: 'select', setModal, useWebViewState })} />,
      );
      await userEvent.click(screen.getByTestId('select-view-info'));
      rerender(<ProjectModals {...buildProps({ modal: 'metadata', setModal, useWebViewState })} />);
      setModal.mockClear();
      await userEvent.click(screen.getByTestId('metadata-close'));
      expect(setModal).toHaveBeenCalledWith('select');
    });

    it('updates the active project when the saved project is the active one', async () => {
      const setModal = jest.fn();
      const setActiveProject = jest.fn();
      render(
        <ProjectModals
          {...buildProps({
            modal: 'metadata',
            activeProject: MOCK_PROJECT,
            setModal,
            useWebViewState: makeWebViewStateWithActiveProjectSpies({ set: setActiveProject }),
          })}
        />,
      );
      await userEvent.click(screen.getByTestId('metadata-save'));
      // The saved name and the server-refreshed updatedAt are merged onto the active project. Its
      // languages stay as stored, because the draft holds any new ones until it is saved.
      expect(setActiveProject).toHaveBeenCalledWith({
        ...MOCK_PROJECT,
        name: 'Updated',
        updatedAt: '2026-06-15T09:00:00Z',
      });
      expect(setModal).toHaveBeenCalledWith('none');
    });

    it('leaves the description key out when the saved description is cleared', async () => {
      mockSavedFields = { name: 'Updated', description: undefined };
      const setActiveProject = jest.fn();
      render(
        <ProjectModals
          {...buildProps({
            modal: 'metadata',
            activeProject: { ...MOCK_PROJECT, description: 'Old' },
            useWebViewState: makeWebViewStateWithActiveProjectSpies({ set: setActiveProject }),
          })}
        />,
      );
      await userEvent.click(screen.getByTestId('metadata-save'));
      expect(setActiveProject).toHaveBeenCalledWith({ ...MOCK_PROJECT, name: 'Updated' });
      expect(setActiveProject.mock.calls[0][0]).not.toHaveProperty('description');
    });

    it("shows the open project's languages from its draft", () => {
      render(
        <ProjectModals
          {...buildProps({
            modal: 'metadata',
            activeProject: MOCK_PROJECT,
            getDraftSnapshot: () => ({ ...MOCK_DRAFT, analysisLanguages: ['fr', 'en'] }),
          })}
        />,
      );

      const modal = screen.getByTestId('metadata-modal');
      expect(modal).toHaveAttribute('data-languages', 'fr,en');
    });

    it("shows an open import's own languages, which no draft holds", () => {
      render(
        <ProjectModals
          {...buildProps({
            modal: 'metadata',
            activeProject: MOCK_IMPORT_PROJECT,
            getDraftSnapshot: () => ({ ...MOCK_DRAFT, analysisLanguages: ['fr'] }),
          })}
        />,
      );

      const modal = screen.getByTestId('metadata-modal');
      expect(modal).toHaveAttribute('data-languages', 'en');
    });

    it('does not update the active project when the saved project is a different one', async () => {
      const setModal = jest.fn();
      const setActiveProject = jest.fn();
      const useWebViewState = makeWebViewStateWithActiveProjectSpies({ set: setActiveProject });
      const { rerender } = render(
        <ProjectModals
          {...buildProps({
            modal: 'select',
            activeProject: MOCK_PROJECT,
            setModal,
            useWebViewState,
          })}
        />,
      );
      // View info for proj-2 while proj-1 is the active project, so the saved id differs.
      await userEvent.click(screen.getByTestId('select-view-info-2'));
      rerender(
        <ProjectModals
          {...buildProps({
            modal: 'metadata',
            activeProject: MOCK_PROJECT,
            setModal,
            useWebViewState,
          })}
        />,
      );
      setModal.mockClear();
      await userEvent.click(screen.getByTestId('metadata-save'));
      // The id guard skips the update because the saved project (proj-2) is not the active one (proj-1).
      expect(setActiveProject).not.toHaveBeenCalled();
      // Opened via the select modal's info icon, so closing returns to the select modal.
      expect(setModal).toHaveBeenCalledWith('select');
    });

    it('does not update the active project when there is none on save', async () => {
      const setModal = jest.fn();
      const setActiveProject = jest.fn();
      const useWebViewState = makeWebViewStateWithActiveProjectSpies({ set: setActiveProject });
      const { rerender } = render(
        <ProjectModals {...buildProps({ modal: 'select', setModal, useWebViewState })} />,
      );
      await userEvent.click(screen.getByTestId('select-view-info'));
      rerender(<ProjectModals {...buildProps({ modal: 'metadata', setModal, useWebViewState })} />);
      setModal.mockClear();
      await userEvent.click(screen.getByTestId('metadata-save'));
      // With no active project, the `activeProject &&` guard short-circuits.
      expect(setActiveProject).not.toHaveBeenCalled();
      expect(setModal).toHaveBeenCalledWith('select');
    });

    describe('a change of analysis languages', () => {
      const MOVED = {
        words: 3,
        morphemes: 2,
        freeTranslations: 0,
        skipped: { glosses: 0, freeTranslations: 0 },
      };
      const RETAG: AnalysisLanguagesChange = {
        analysisLanguages: ['fr'],
        retag: { from: 'en', to: 'fr' },
      };

      /** Renders the metadata modal for the active project. */
      function renderActive(changeDraftAnalysisLanguages: jest.Mock, announceUndoable = jest.fn()) {
        render(
          <ProjectModals
            {...buildProps({
              modal: 'metadata',
              activeProject: MOCK_PROJECT,
              changeDraftAnalysisLanguages,
              announceUndoable,
            })}
          />,
        );
      }

      /** Renders the metadata modal for proj-2 while proj-1 is active. */
      async function renderOther(overrides: ModalsOverrides = {}) {
        const useWebViewState = makeWebViewState();
        const props = { activeProject: MOCK_PROJECT, useWebViewState, ...overrides };
        const { rerender } = render(
          <ProjectModals {...buildProps({ ...props, modal: 'select' })} />,
        );
        await userEvent.click(screen.getByTestId('select-view-info-2'));
        rerender(<ProjectModals {...buildProps({ ...props, modal: 'metadata' })} />);
      }

      it("holds the open project's language actions and Save until its draft has loaded", () => {
        render(
          <ProjectModals
            {...buildProps({
              modal: 'metadata',
              activeProject: MOCK_PROJECT,
              isDraftLoading: true,
            })}
          />,
        );

        expect(screen.getByTestId('metadata-save')).toBeDisabled();
        expect(screen.getByTestId('metadata-change-languages')).toBeDisabled();
      });

      it('tells Project Info that Send/Receive blocks edits, without blocking Save', () => {
        render(
          <ProjectModals
            {...buildProps({ modal: 'metadata', activeProject: MOCK_PROJECT, isSyncLocked: true })}
          />,
        );

        expect(screen.getByTestId('metadata-modal')).toHaveAttribute('data-sync-locked', 'true');
        expect(screen.getByTestId('metadata-save')).toBeEnabled();
      });

      it('blocks Save while Send/Receive blocks edits and projects open on the C# store', () => {
        render(
          <ProjectModals
            {...buildProps({
              modal: 'metadata',
              activeProject: MOCK_PROJECT,
              isSyncLocked: true,
              projectsOpenOnCSharpStore: true,
            })}
          />,
        );

        expect(screen.getByTestId('metadata-save')).toBeDisabled();
      });

      it('blocks Save while Send/Receive blocks edits on a project whose session is on the C# store', () => {
        render(
          <ProjectModals
            {...buildProps({
              modal: 'metadata',
              activeProject: MOCK_PROJECT,
              isSyncLocked: true,
              onCSharpStore: true,
            })}
          />,
        );

        expect(screen.getByTestId('metadata-save')).toBeDisabled();
      });

      it("doesn't block Save during Send/Receive for a project that no session edits on the C# store", async () => {
        await renderOther({
          isSyncLocked: true,
          onCSharpStore: true,
        });

        expect(screen.getByTestId('metadata-save')).toBeEnabled();
      });

      it("gives Project Info the linked lexicon's analysis languages and the draft's view language", () => {
        render(
          <ProjectModals
            {...buildProps({
              modal: 'metadata',
              activeProject: MOCK_PROJECT,
              lexiconLanguages: ['fr', 'es'],
              draftViewLanguage: 'de',
            })}
          />,
        );

        const modal = screen.getByTestId('metadata-modal');
        expect(modal).toHaveAttribute('data-lexicon-languages', 'fr,es');
        expect(modal).toHaveAttribute('data-view-language', 'de');
      });

      it("doesn't let the languages of a project that isn't open change, even while the draft loads", async () => {
        await renderOther({ isDraftLoading: true });

        expect(screen.getByTestId('metadata-save')).toBeEnabled();
        expect(screen.queryByTestId('metadata-change-languages')).toBeNull();
        expect(screen.queryByTestId('metadata-count-text')).toBeNull();
      });

      it("doesn't let an open import's languages change", () => {
        render(
          <ProjectModals
            {...buildProps({ modal: 'metadata', activeProject: MOCK_IMPORT_PROJECT })}
          />,
        );

        expect(screen.queryByTestId('metadata-change-languages')).toBeNull();
      });

      it("counts the open project's text through the session", async () => {
        const counts = { de: { glosses: 1, freeTranslations: 0 } };
        const countDraftLanguageText = jest.fn().mockResolvedValue(counts);
        render(
          <ProjectModals
            {...buildProps({
              modal: 'metadata',
              activeProject: MOCK_PROJECT,
              countDraftLanguageText,
            })}
          />,
        );

        await userEvent.click(screen.getByTestId('metadata-count-text'));

        expect(await mockCounted).toBe(counts);
      });

      it('moves glosses in the draft and offers to undo', async () => {
        mockChange = RETAG;
        const change = jest.fn().mockResolvedValue({ glossRetag: MOVED });
        const announceUndoable = jest.fn();
        renderActive(change, announceUndoable);

        await userEvent.click(screen.getByTestId('metadata-change-languages'));

        expect(change).toHaveBeenCalledWith(RETAG);
        await waitFor(() =>
          expect(announceUndoable).toHaveBeenCalledWith('Changed en to fr. 3 words. 2 morphemes.'),
        );
      });

      it('announces nothing when a move neither moved nor kept anything', async () => {
        mockChange = RETAG;
        const change = jest.fn().mockResolvedValue({
          glossRetag: {
            words: 0,
            morphemes: 0,
            freeTranslations: 0,
            skipped: { glosses: 0, freeTranslations: 0 },
          },
        });
        const announceUndoable = jest.fn();
        renderActive(change, announceUndoable);

        await userEvent.click(screen.getByTestId('metadata-change-languages'));

        await waitFor(() => expect(change).toHaveBeenCalled());
        expect(announceUndoable).not.toHaveBeenCalled();
      });

      it.each([
        [{ glosses: 2, freeTranslations: 0 }, 'Changed en to fr. 2 glosses kept en.'],
        [{ glosses: 0, freeTranslations: 1 }, 'Changed en to fr. 1 free translations kept en.'],
      ])(
        'says how much stayed behind, by kind, when a move moved nothing',
        async (skipped, said) => {
          mockChange = RETAG;
          const change = jest.fn().mockResolvedValue({
            glossRetag: { words: 0, morphemes: 0, freeTranslations: 0, skipped },
          });
          const announceUndoable = jest.fn();
          renderActive(change, announceUndoable);

          await userEvent.click(screen.getByTestId('metadata-change-languages'));

          await waitFor(() => expect(announceUndoable).toHaveBeenCalledWith(said));
        },
      );

      it('says how much text a removal deleted and offers to undo', async () => {
        mockChange = { analysisLanguages: ['en'], deleteTextOf: 'fr' };
        const change = jest
          .fn()
          .mockResolvedValue({ deletedText: { glosses: 2, freeTranslations: 1 } });
        const announceUndoable = jest.fn();
        renderActive(change, announceUndoable);

        await userEvent.click(screen.getByTestId('metadata-change-languages'));

        await waitFor(() =>
          expect(announceUndoable).toHaveBeenCalledWith(
            'Removed fr and deleted its 2 glosses and 1 free translations.',
          ),
        );
      });

      it('announces nothing for a change that moves and deletes no text', async () => {
        const change = jest.fn().mockResolvedValue({});
        const announceUndoable = jest.fn();
        renderActive(change, announceUndoable);

        await userEvent.click(screen.getByTestId('metadata-change-languages'));

        await waitFor(() =>
          expect(change).toHaveBeenCalledWith({ analysisLanguages: ['fr', 'en'] }),
        );
        expect(announceUndoable).not.toHaveBeenCalled();
      });

      it('logs a draft change that fails and tells the user', async () => {
        const change = jest.fn().mockRejectedValue(new Error('refused'));
        renderActive(change);

        await userEvent.click(screen.getByTestId('metadata-change-languages'));

        await waitFor(() =>
          expect(papi.notifications.send).toHaveBeenCalledWith({
            message: '%interlinearizer_error_changeAnalysisLanguages%',
            severity: 'error',
          }),
        );
        expect(logger.error).toHaveBeenCalledWith(
          "Interlinearizer: failed to change the draft's analysis languages",
          expect.any(Error),
        );
      });

      it('swallows a failed error notification after a failed change', async () => {
        jest.mocked(papi.notifications.send).mockRejectedValue(new Error('no bus'));
        const change = jest.fn().mockRejectedValue(new Error('refused'));
        renderActive(change);

        await userEvent.click(screen.getByTestId('metadata-change-languages'));

        await waitFor(() => expect(papi.notifications.send).toHaveBeenCalled());
      });
    });

    it('asks to confirm deleting the active project', () => {
      render(<ProjectModals {...buildProps({ modal: 'delete', activeProject: MOCK_PROJECT })} />);
      const confirm = screen.getByTestId('delete-confirm');
      expect(confirm).toHaveAttribute('data-project-name', MOCK_PROJECT.name);
      expect(confirm).toHaveAttribute('data-pt9-import', 'false');
      expect(confirm).toHaveAttribute('data-active-project', 'true');
    });

    it('tells the delete confirmation when the active project is a Paratext 9 import', () => {
      render(
        <ProjectModals {...buildProps({ modal: 'delete', activeProject: MOCK_IMPORT_PROJECT })} />,
      );
      expect(screen.getByTestId('delete-confirm')).toHaveAttribute('data-pt9-import', 'true');
    });

    it('does not tell the delete confirmation that an active import is the draft Save target', () => {
      render(
        <ProjectModals {...buildProps({ modal: 'delete', activeProject: MOCK_IMPORT_PROJECT })} />,
      );
      expect(screen.getByTestId('delete-confirm')).toHaveAttribute('data-active-project', 'false');
    });

    it('resets and detaches the active project once it is deleted', async () => {
      const setModal = jest.fn();
      const resetActiveProject = jest.fn();
      const detachFromProject = jest.fn();
      render(
        <ProjectModals
          {...buildProps({
            modal: 'delete',
            activeProject: MOCK_PROJECT,
            detachFromProject,
            setModal,
            useWebViewState: makeWebViewStateWithActiveProjectSpies({ reset: resetActiveProject }),
          })}
        />,
      );
      await userEvent.click(screen.getByTestId('delete-confirm-ok'));
      expect(resetActiveProject).toHaveBeenCalledTimes(1);
      expect(detachFromProject).toHaveBeenCalledTimes(1);
      expect(setModal).toHaveBeenCalledWith('none');
    });

    it('leaves the draft attached when the deleted active project is a Paratext 9 import', async () => {
      const resetActiveProject = jest.fn();
      const detachFromProject = jest.fn();
      render(
        <ProjectModals
          {...buildProps({
            modal: 'delete',
            activeProject: MOCK_IMPORT_PROJECT,
            detachFromProject,
            useWebViewState: makeWebViewStateWithActiveProjectSpies({ reset: resetActiveProject }),
          })}
        />,
      );
      await userEvent.click(screen.getByTestId('delete-confirm-ok'));
      expect(resetActiveProject).toHaveBeenCalledTimes(1);
      expect(detachFromProject).not.toHaveBeenCalled();
    });

    it('closes without deleting when the delete confirmation is canceled', async () => {
      const setModal = jest.fn();
      const resetActiveProject = jest.fn();
      render(
        <ProjectModals
          {...buildProps({
            modal: 'delete',
            activeProject: MOCK_PROJECT,
            setModal,
            useWebViewState: makeWebViewStateWithActiveProjectSpies({ reset: resetActiveProject }),
          })}
        />,
      );
      await userEvent.click(screen.getByTestId('delete-confirm-cancel'));
      expect(setModal).toHaveBeenCalledWith('none');
      expect(resetActiveProject).not.toHaveBeenCalled();
    });

    it('resets the active project when the select modal deletes it', async () => {
      const resetActiveProject = jest.fn();
      const detachFromProject = jest.fn();
      render(
        <ProjectModals
          {...buildProps({
            modal: 'select',
            activeProject: MOCK_PROJECT,
            detachFromProject,
            useWebViewState: makeWebViewStateWithActiveProjectSpies({ reset: resetActiveProject }),
          })}
        />,
      );

      await userEvent.click(screen.getByTestId('select-delete'));

      expect(resetActiveProject).toHaveBeenCalledTimes(1);
      expect(detachFromProject).toHaveBeenCalledTimes(1);
    });

    it('does not reset the active project when a different project is deleted', async () => {
      const resetActiveProject = jest.fn();
      const detachFromProject = jest.fn();
      render(
        <ProjectModals
          {...buildProps({
            modal: 'select',
            activeProject: MOCK_PROJECT_2,
            detachFromProject,
            useWebViewState: makeWebViewStateWithActiveProjectSpies({ reset: resetActiveProject }),
          })}
        />,
      );
      // The select mock's Delete targets MOCK_PROJECT while MOCK_PROJECT_2 is active.
      await userEvent.click(screen.getByTestId('select-delete'));
      expect(resetActiveProject).not.toHaveBeenCalled();
      expect(detachFromProject).not.toHaveBeenCalled();
    });

    it('does not reset the active project when there is none on delete', async () => {
      const resetActiveProject = jest.fn();
      render(
        <ProjectModals
          {...buildProps({
            modal: 'select',
            useWebViewState: makeWebViewStateWithActiveProjectSpies({ reset: resetActiveProject }),
          })}
        />,
      );
      await userEvent.click(screen.getByTestId('select-delete'));
      expect(resetActiveProject).not.toHaveBeenCalled();
    });

    it('prefers the metadata project over the active project when both are set', async () => {
      const setModal = jest.fn();
      const useWebViewState = makeWebViewState();
      const { rerender } = render(
        <ProjectModals {...buildProps({ modal: 'select', setModal, useWebViewState })} />,
      );
      await userEvent.click(screen.getByTestId('select-view-info-2'));
      rerender(
        <ProjectModals
          {...buildProps({
            modal: 'metadata',
            activeProject: MOCK_PROJECT,
            setModal,
            useWebViewState,
          })}
        />,
      );
      expect(screen.getByTestId('metadata-modal')).toBeInTheDocument();
    });
  });
});

describe('ProjectModals Paratext 9 import routing', () => {
  beforeEach(() => {
    jest.mocked(papi.notifications.send).mockResolvedValue('notification-id');
    jest.mocked(papi.commands.sendCommand).mockResolvedValue(undefined);
  });

  it('routes an import row to onOpenImport without touching the draft-open flow', async () => {
    const onOpenImport = jest.fn();
    const imported = {
      ...MOCK_PROJECT,
      pt9Import: { fileHashes: {}, importedAt: '2026-08-01T00:00:00.000Z' },
    };
    render(
      <ProjectModals
        {...buildProps({ modal: 'select', hasUnsavedWork: true, onOpenImport: jest.fn() })}
        onOpenImport={onOpenImport}
        openRequest={{ project: imported, requestId: 1 }}
      />,
    );

    await waitFor(() => expect(onOpenImport).toHaveBeenCalledWith(imported));
    // The draft-open flow was bypassed entirely: no project fetch, no discard confirmation.
    expect(jest.mocked(papi.commands.sendCommand)).not.toHaveBeenCalled();
    expect(screen.queryByTestId('discard-modal')).not.toBeInTheDocument();
  });

  it('holds the picker inert while an import is opening', async () => {
    let finishOpen: (() => void) | undefined;
    const onOpenImport = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          finishOpen = resolve;
        }),
    );
    render(<ProjectModals {...buildProps({ modal: 'select' })} onOpenImport={onOpenImport} />);
    expect(screen.getByTestId('select-modal')).toHaveAttribute('data-is-opening', 'false');

    await userEvent.click(screen.getByTestId('select-select-import'));

    expect(onOpenImport).toHaveBeenCalledWith(MOCK_IMPORT_PROJECT);
    expect(screen.getByTestId('select-modal')).toHaveAttribute('data-is-opening', 'true');

    await act(async () => {
      finishOpen?.();
    });

    expect(screen.getByTestId('select-modal')).toHaveAttribute('data-is-opening', 'false');
  });

  it('opens an openRequest project through the draft-open flow', async () => {
    jest
      .mocked(papi.commands.sendCommand)
      .mockResolvedValue(JSON.stringify({ ...MOCK_PROJECT, analysis: MOCK_DRAFT.analysis }));
    const loadFromProject = jest.fn();
    render(
      <ProjectModals
        {...buildProps({ loadFromProject })}
        openRequest={{ project: MOCK_PROJECT, requestId: 1 }}
      />,
    );

    await waitFor(() => expect(loadFromProject).toHaveBeenCalled());
  });
});

describe('ProjectModals metadata for an import', () => {
  it('renders the metadata modal for an import project', () => {
    const imported = {
      ...MOCK_PROJECT,
      pt9Import: { fileHashes: {}, importedAt: '2026-08-01T00:00:00.000Z' },
    };
    render(<ProjectModals {...buildProps({ modal: 'metadata', activeProject: imported })} />);

    expect(screen.getByTestId('metadata-modal')).toBeInTheDocument();
  });
});
