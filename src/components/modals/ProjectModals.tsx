import type { UseWebViewStateHook } from '@papi/core';
import papi, { logger } from '@papi/frontend';
import { useLocalizedStrings } from '@papi/frontend/react';
import type { DraftEnvelope } from 'interlinearizer';
import { formatReplacementString, type LanguageStrings } from 'platform-bible-utils';
import { useCallback, useEffect, useState } from 'react';
import useSubmitGuard from '../../hooks/useSubmitGuard';
import { toProjectSummary } from '../../types/interlinear-project-summary';
import type { InterlinearProjectSummary } from '../../types/interlinear-project-summary';
import type { DraftCopyResult, NewDraftConfig } from '../../types/project-api';
import { isInterlinearProjectSummary, isSavedAsProject } from '../../types/type-guards';
import type {
  AnalysisLanguagesChange,
  AnalysisLanguagesChangeOutcome,
} from '../../types/analysis-languages-change';
import type { TextCountsByTag } from '../../utils/text-counts';
import type { GlossRetagCounts } from '../../utils/retag-glosses';
import type { Settles } from '../../utils/settles';
import { CreateProjectModal, type CreateDraftConfig } from './CreateProjectModal';
import {
  describeTextCounts,
  hasText,
  LANGUAGE_TEXT_COUNTS_STRING_KEYS,
} from './language-text-counts';
import { DiscardDraftConfirm } from './DiscardDraftConfirm';
import { DeleteProjectConfirm } from './DeleteProjectConfirm';
import { ProjectMetadataModal } from './ProjectMetadataModal';
import { SaveAsProjectModal } from './SaveAsProjectModal';
import { SelectInterlinearProjectModal } from './SelectInterlinearProjectModal';
import useInterlinearizerWebViewState from '../../hooks/useInterlinearizerWebViewState';
import { isNewerModelVersionRefusal } from '../../types/model-version';

/** Which project-related modal is currently open; `'none'` means no modal is visible. */
export type ModalState =
  'none' | 'select' | 'create' | 'metadata' | 'delete' | 'saveAs' | 'importPt9';

/**
 * A draft-replacing action deferred behind the unsaved-changes confirmation: either creating and
 * persisting a new project (then seeding the draft from it), or opening an existing project into
 * the draft.
 */
type PendingReplace =
  { kind: 'new'; config: CreateDraftConfig } | { kind: 'open'; project: InterlinearProjectSummary };

/** Localized string keys this component formats itself. */
const PROJECT_MODALS_STRING_KEYS: `%${string}%`[] = [
  '%interlinearizer_retagGlosses_changed%',
  '%interlinearizer_retagGlosses_movedWords%',
  '%interlinearizer_retagGlosses_movedMorphemes%',
  '%interlinearizer_retagGlosses_movedFreeTranslations%',
  '%interlinearizer_retagGlosses_skipped%',
  '%interlinearizer_deleteLanguageText_deleted%',
  ...LANGUAGE_TEXT_COUNTS_STRING_KEYS,
];

/** Whether a move has anything to report: text it moved, or text it left hidden under `from`. */
function hasReport({ words, morphemes, freeTranslations, skipped }: GlossRetagCounts): boolean {
  return words + morphemes + freeTranslations > 0 || hasText(skipped);
}

/** Tells the user to try again once the host says where projects open. */
async function notifyStoreUnknown(): Promise<void> {
  await papi.notifications
    .send({ message: '%interlinearizer_info_store_unknown%', severity: 'info' })
    .catch(() => {});
}

/** The message telling the reader what a move from `from` to `to` did, leaving out zero counts. */
function retagMessage(
  from: string,
  to: string,
  counts: GlossRetagCounts,
  localizedStrings: LanguageStrings,
): string {
  const { words, morphemes, freeTranslations, skipped } = counts;
  const moved: [key: `%${string}%`, count: number][] = [
    ['%interlinearizer_retagGlosses_movedWords%', words],
    ['%interlinearizer_retagGlosses_movedMorphemes%', morphemes],
    ['%interlinearizer_retagGlosses_movedFreeTranslations%', freeTranslations],
  ];
  const replacers = { from, to, words, morphemes, freeTranslations };
  return [
    formatReplacementString(localizedStrings['%interlinearizer_retagGlosses_changed%'], replacers),
    ...moved
      .filter(([, count]) => count > 0)
      .map(([key]) => formatReplacementString(localizedStrings[key], replacers)),
    ...(hasText(skipped)
      ? [
          formatReplacementString(localizedStrings['%interlinearizer_retagGlosses_skipped%'], {
            from,
            to,
            counts: describeTextCounts(skipped, localizedStrings),
          }),
        ]
      : []),
  ].join(' ');
}

/**
 * Single mount point for all project-related dialogs. Renders the active one of
 * {@link SelectInterlinearProjectModal}, {@link CreateProjectModal}, {@link ProjectMetadataModal},
 * {@link DeleteProjectConfirm} for the active project, or {@link SaveAsProjectModal}, with the
 * {@link DiscardDraftConfirm} guard overlaid on top when a draft-replacing action is pending (so
 * canceling returns to the underlying modal with its state intact); manages the shared WebView
 * state for the active project; and routes project lifecycle actions through the draft: New creates
 * and persists a project immediately (so it appears in Select right away) and seeds the draft from
 * it; Open loads an existing project into the draft; Save / Save As write the draft's analysis back
 * to the active project or create a new one.
 *
 * @param props.activeProject - The currently active interlinear project (the Save target), read
 *   from WebView state by the parent.
 * @param props.announceUndoable - Announces a message about the step just made, with an offer to
 *   undo that step.
 * @param props.changeDraftAnalysisLanguages - Gives the draft new analysis languages as one
 *   undoable step, moving or deleting any text the change names. Resolves what it did to the text.
 * @param props.countDraftLanguageText - Counts the draft's glosses and free translations under each
 *   language tag that has any.
 * @param props.subscribeToDraftEdits - Calls a listener after each edit, undo, or redo of the
 *   draft, until the returned function is called.
 * @param props.defaultAnalysisLanguage - BCP 47 tag forwarded to {@link CreateProjectModal} as the
 *   initial value of the analysis language field; should be the platform UI language.
 * @param props.isDraftLoading - Whether the draft is still loading. Project Info disables the
 *   active project's language actions and Save until the draft loads, because the project's
 *   analysis languages come from the draft.
 * @param props.isSyncLocked - Whether Send/Receive blocks edits on the source. Project Info
 *   disables the open project's language actions meanwhile, because the session refuses them.
 *   Project Info also disables Save meanwhile, because the host refuses a metadata edit on the C#
 *   store during Send/Receive. That covers every project while the C# store is on, and the active
 *   project while it is open on the store.
 * @param props.lexiconLanguages - The linked lexicon's analysis languages, which Project Info lists
 *   and offers to add. Empty while no lexicon is linked or its languages are unknown.
 * @param props.locales - Interface languages that Project Info names languages in.
 * @param props.draftViewLanguage - The language the draft's view shows glosses in, which making a
 *   lexicon language primary in Project Info changes. Undefined while the view isn't the draft.
 * @param props.hasUnsavedWork - Whether the draft has unsaved work — either committed-but-unsaved
 *   changes or uncommitted text still sitting in a gloss input (matching the tab's unsaved marker).
 *   When true, New / Open are gated behind the discard confirmation so neither kind of unsaved work
 *   is silently lost by the draft-replacing swap. When false, Save As reports the active project as
 *   having nothing to save rather than offering a write that would change nothing.
 * @param props.getDraftSnapshot - Returns the latest draft envelope.
 * @param props.detachFromProject - Records that the active project, the draft's Save target, was
 *   deleted.
 * @param props.commitDraft - Runs a Save As through the draft: once the stored draft is current,
 *   runs the given copy with the draft snapshot and the session's id. Marks the draft synced when
 *   the copy reports it landed whole. Resolves whether the copy landed, or `false` when no save
 *   could run.
 * @param props.loadFromProject - Loads the analysis and config of the project with the given id
 *   into the draft (the "Open" flow). Rejects when the project can't be read or the draft can't be
 *   stored.
 * @param props.newDraft - Seeds the draft with empty analysis and the given config; called before
 *   the New flow creates its project. Settles once the draft is stored, and rejects when it can't
 *   be.
 * @param props.onCSharpStore - Whether the active project is open on the C# store, where the
 *   session edits it in place. The select modal then offers no Delete for that project. Save As
 *   prefills the active project's description, because the session's envelope misses Project Info
 *   edits. Save As's overwrite confirmation then mentions no draft.
 * @param props.projectsOpenOnCSharpStore - Whether interlinear projects open on the C# store, or
 *   `undefined` until the host says. The C# store keeps no draft. When true, Open only makes the
 *   project active, because that opens it, and New creates the project without seeding the draft.
 *   While it is unknown, New and Open refuse with a notification.
 * @param props.modal - Which modal is currently open.
 * @param props.onImportPt9 - Called when the user chooses "Import from Paratext 9" in the select
 *   modal; the caller owns the import run and its modal.
 * @param props.onOpenImport - Called instead of the draft-open flow when the user picks a Paratext
 *   9 import in the select modal: the import opens read-only without touching the draft, so no
 *   unsaved-work confirmation is needed. Resolves once the import is open, which may be after a
 *   sync; the select modal stays inert until then.
 * @param props.openRequest - A project the caller asks to open through the normal draft-open flow,
 *   unsaved-work confirmation included; each new `requestId` performs one open. Used to open a
 *   freshly created editable copy.
 * @param props.projectId - PAPI source project ID passed from the host.
 * @param props.setModal - Setter for which modal is open.
 * @param props.sourceShortName - Short name of the source project, which dialog titles end with.
 * @param props.useWebViewState - Hook for reading and writing values persisted in the WebView's
 *   saved state (survives tab restores).
 * @returns The currently active modal/confirmation, or an empty container when none is open.
 */
export default function ProjectModals({
  activeProject,
  announceUndoable,
  changeDraftAnalysisLanguages,
  countDraftLanguageText,
  subscribeToDraftEdits,
  defaultAnalysisLanguage,
  isDraftLoading,
  isSyncLocked,
  lexiconLanguages,
  locales,
  draftViewLanguage,
  hasUnsavedWork,
  getDraftSnapshot,
  detachFromProject,
  commitDraft,
  loadFromProject,
  newDraft,
  onCSharpStore,
  projectsOpenOnCSharpStore,
  modal,
  onImportPt9,
  onOpenImport,
  openRequest,
  projectId,
  setModal,
  sourceShortName,
  useWebViewState,
}: Readonly<{
  activeProject: InterlinearProjectSummary | undefined;
  announceUndoable: (message: string) => void;
  changeDraftAnalysisLanguages: (
    change: AnalysisLanguagesChange,
  ) => Promise<AnalysisLanguagesChangeOutcome>;
  countDraftLanguageText: () => Promise<TextCountsByTag>;
  subscribeToDraftEdits: (listener: () => void) => () => void;
  defaultAnalysisLanguage?: string;
  isDraftLoading: boolean;
  isSyncLocked: boolean;
  lexiconLanguages: readonly string[];
  locales: readonly string[] | undefined;
  draftViewLanguage: string | undefined;
  hasUnsavedWork: boolean;
  getDraftSnapshot: () => DraftEnvelope | undefined;
  detachFromProject: () => void;
  commitDraft: (
    copy: (snapshot: DraftEnvelope, sessionId: string) => Promise<DraftCopyResult>,
  ) => Promise<boolean>;
  loadFromProject: (projectId: string) => Settles<void>;
  newDraft: (config: NewDraftConfig) => Settles<void>;
  onCSharpStore: boolean;
  projectsOpenOnCSharpStore: boolean | undefined;
  modal: ModalState;
  onImportPt9: () => void;
  onOpenImport: (
    project: InterlinearProjectSummary & {
      pt9Import: NonNullable<InterlinearProjectSummary['pt9Import']>;
    },
  ) => Promise<void>;
  openRequest?: { project: InterlinearProjectSummary; requestId: number };
  projectId: string;
  setModal: (modal: ModalState) => void;
  sourceShortName: string;
  useWebViewState: UseWebViewStateHook;
}>) {
  const [, setActiveProject, resetActiveProject] = useInterlinearizerWebViewState(
    useWebViewState,
    'activeProject',
    undefined,
  );

  /**
   * The project currently open in the metadata modal. Set when the user chooses Get info in the
   * select modal or triggers "Interlinear info" from the menu.
   */
  const [metadataProject, setMetadataProject] = useState<InterlinearProjectSummary | undefined>(
    undefined,
  );

  /**
   * Tracks whether the create modal was opened from the select modal ("Create new" button) or from
   * a top-menu command. `true` means opened via the select modal, so closing without creating
   * restores the select modal; `false` means opened from the menu, so closing dismisses to
   * `'none'`.
   */
  const [createSourceIsSelect, setCreateSourceIsSelect] = useState(false);

  /**
   * Tracks whether the metadata modal was opened from the select modal (Get info) or from the
   * top-menu "Interlinear info" item. `true` means opened via the select modal, so closing the
   * metadata modal restores the select modal; `false` means opened from the menu, so closing
   * dismisses to `'none'`.
   */
  const [metadataSourceIsSelect, setMetadataSourceIsSelect] = useState(false);

  /** A draft-replacing action awaiting confirmation because the draft has unsaved changes. */
  const [pendingReplace, setPendingReplace] = useState<PendingReplace | undefined>(undefined);

  const [localizedStrings] = useLocalizedStrings(PROJECT_MODALS_STRING_KEYS);

  /**
   * Guards the project-creation round-trip against double-submit; `isSubmitting` disables the
   * create modal's Create / Cancel buttons while the backend persists the new project.
   */
  const createGuard = useSubmitGuard();

  /**
   * Guards the discard-and-replace confirmation flow (opening an existing project or starting a new
   * draft) against double-submit; `isSubmitting` disables the DiscardDraftConfirm buttons.
   */
  const replaceGuard = useSubmitGuard();

  /**
   * Guards opening a project straight from the select modal — a Paratext 9 import, or an ordinary
   * project when the draft has no unsaved work, so no confirmation intervenes. `isSubmitting`
   * suppresses that modal's dismissal while the open is in flight. An open deferred behind the
   * confirmation has its own guard.
   */
  const openGuard = useSubmitGuard();

  const resolvedMetadataProject = metadataProject ?? activeProject;

  /** Opens the metadata modal for the project chosen through the select modal's Get info. */
  const handleViewInfo = useCallback(
    (project: InterlinearProjectSummary) => {
      setMetadataProject(project);
      setMetadataSourceIsSelect(true);
      setModal('metadata');
    },
    [setModal],
  );

  /**
   * Applies a change to the draft's analysis languages from Project Info. When the change moved,
   * skipped, or deleted any text, tells the reader, offering to undo it. A failure is logged, and
   * the reader is told.
   */
  const changeDraftLanguages = useCallback(
    async (change: AnalysisLanguagesChange) => {
      try {
        const { glossRetag, deletedText } = await changeDraftAnalysisLanguages(change);
        if (change.retag && glossRetag && hasReport(glossRetag))
          announceUndoable(
            retagMessage(change.retag.from, change.retag.to, glossRetag, localizedStrings),
          );
        if (change.deleteTextOf !== undefined && hasText(deletedText))
          announceUndoable(
            formatReplacementString(
              localizedStrings['%interlinearizer_deleteLanguageText_deleted%'],
              {
                tag: change.deleteTextOf,
                counts: describeTextCounts(deletedText, localizedStrings),
              },
            ),
          );
      } catch (e) {
        logger.error("Interlinearizer: failed to change the draft's analysis languages", e);
        await papi.notifications
          .send({ message: '%interlinearizer_error_changeAnalysisLanguages%', severity: 'error' })
          .catch(() => {});
      }
    },
    [announceUndoable, changeDraftAnalysisLanguages, localizedStrings],
  );

  /**
   * Called when the metadata modal saves changes. When the edited project is the active one, merges
   * the saved fields into `activeProject`, the refreshed `updatedAt` included. A cleared
   * description leaves the key out, as in every other summary the state holds.
   */
  const handleMetadataProjectSaved = useCallback(
    (updated: { name?: string; description?: string; updatedAt?: string }) => {
      if (activeProject && resolvedMetadataProject?.id === activeProject.id)
        setActiveProject(toProjectSummary({ ...activeProject, ...updated }));
    },
    [activeProject, resolvedMetadataProject, setActiveProject],
  );

  /**
   * Clears `activeProject` when the project the user just deleted was the active one, and records
   * that the draft no longer saves to it.
   */
  const handleProjectDeleted = useCallback(
    (deletedId: string) => {
      if (activeProject?.id !== deletedId) return;
      resetActiveProject();
      // An import never held the draft, which still matches the project it last saved to.
      if (activeProject.pt9Import === undefined) detachFromProject();
    },
    [activeProject, detachFromProject, resetActiveProject],
  );

  /**
   * Loads the given project into the draft as a working copy, makes it the Save target, and
   * dismisses the modal. While projects open on the C# store, making the project active opens it,
   * so the draft is left alone. Until the host says where projects open, opens nothing and tells
   * the user to try again. On failure, logs and leaves the draft untouched, notifying the user
   * unless the host already has.
   */
  const openProject = useCallback(
    async (project: InterlinearProjectSummary) => {
      if (projectsOpenOnCSharpStore === undefined) {
        await notifyStoreUnknown();
        return;
      }
      try {
        if (!projectsOpenOnCSharpStore) await loadFromProject(project.id);
        setActiveProject(project);
        setModal('none');
      } catch (e) {
        logger.error('Interlinearizer: failed to open project into draft', e);
        // The host has already told the user to update.
        if (isNewerModelVersionRefusal(e)) return;
        await papi.notifications
          .send({ message: '%interlinearizer_error_load_projects_failed%', severity: 'error' })
          .catch(() => {});
      }
    },
    [loadFromProject, projectsOpenOnCSharpStore, setActiveProject, setModal],
  );

  /**
   * Seeds the draft with the given config, then creates the project in storage with an empty
   * analysis, so that Save targets it. This is the "New" flow: the project is persisted immediately
   * so that it shows up in the Select interlinear dialog right away. While projects open on the C#
   * store, no draft is seeded. Making the project active then opens it. Until the host says where
   * projects open, creates nothing and tells the user to try again.
   *
   * A draft that can't be stored creates no project. When creation fails after the draft was
   * seeded, the active project is reset, because the draft no longer saves to it.
   *
   * The `interlinearizer.createProject` command sends its own error notification before rethrowing,
   * so the catch around it only needs to log.
   *
   * @param config - The configuration collected by the New dialog.
   * @returns `true` if the project was created and persisted successfully; `false` otherwise.
   *   Callers are responsible for closing the modal on success and keeping it open on failure so
   *   the user can retry without re-entering their inputs.
   */
  const createAndPersistProject = useCallback(
    async (config: CreateDraftConfig): Promise<boolean> => {
      if (projectsOpenOnCSharpStore === undefined) {
        await notifyStoreUnknown();
        return false;
      }
      try {
        if (!projectsOpenOnCSharpStore)
          await newDraft({
            analysisLanguages: config.analysisLanguages,
            ...(config.description !== undefined && { suggestedDescription: config.description }),
          });
      } catch (e) {
        logger.error('Interlinearizer: failed to start the draft from New dialog', e);
        await papi.notifications
          .send({ message: '%interlinearizer_error_create_project_failed%', severity: 'error' })
          .catch(() => {});
        return false;
      }
      let created: InterlinearProjectSummary | undefined;
      try {
        const createdJson = await papi.commands.sendCommand(
          'interlinearizer.createProject',
          projectId,
          config.analysisLanguages,
          undefined,
          config.name,
          config.description,
        );
        const parsed: unknown = JSON.parse(createdJson);
        if (isInterlinearProjectSummary(parsed)) {
          created = toProjectSummary(parsed);
        } else {
          await papi.notifications
            .send({ message: '%interlinearizer_error_create_project_failed%', severity: 'error' })
            .catch(() => {});
        }
      } catch (e) {
        logger.error('Interlinearizer: failed to create project from New dialog', e);
      }
      if (created) {
        setActiveProject(created);
      } else if (!projectsOpenOnCSharpStore) {
        resetActiveProject();
      }
      return created !== undefined;
    },
    [newDraft, projectId, projectsOpenOnCSharpStore, resetActiveProject, setActiveProject],
  );

  /**
   * Called when the user selects a project in the select modal. Opens it immediately, or defers
   * behind the unsaved-changes confirmation when the draft has unsaved work.
   */
  const handleSelectProject = useCallback(
    (project: InterlinearProjectSummary) => {
      // A Paratext 9 import opens read-only without touching the draft, so it needs neither the
      // unsaved-work confirmation nor the draft-open flow. Rebuilt with the provenance the check
      // just proved present, since narrowing one property does not narrow the object being passed.
      // Guarded like the draft open beside it: opening an import can take a manifest probe and a
      // whole sync, and an unguarded modal would stay live for the duration - long enough for a
      // second choice to settle first and then be overwritten by the import arriving late.
      const { pt9Import } = project;
      if (pt9Import !== undefined) {
        openGuard.runGuarded(() => onOpenImport({ ...project, pt9Import }));
        return;
      }
      if (hasUnsavedWork) setPendingReplace({ kind: 'open', project });
      else openGuard.runGuarded(() => openProject(project));
    },
    [hasUnsavedWork, onOpenImport, openGuard, openProject],
  );

  // Each new requestId opens the requested project exactly as picking it in the select modal
  // would, unsaved-work confirmation included. Keyed on the id alone so re-renders with the same
  // request do not re-open.
  useEffect(() => {
    if (openRequest) handleSelectProject(openRequest.project);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one open per requestId, not per handler identity
  }, [openRequest?.requestId]);

  /**
   * Creates and persists a project from the given config (guarded against double-submit) and, on
   * success, closes the create modal. Every New flow lands here, so none can diverge on how a
   * project is created; on failure the modal stays open so the user can retry without re-entering
   * their inputs.
   *
   * @param config - The configuration collected by the New dialog.
   */
  const createDraftAndClose = useCallback(
    async (config: CreateDraftConfig) => {
      let success = false;
      await createGuard.runGuarded(async () => {
        success = await createAndPersistProject(config);
      });
      if (success) {
        setCreateSourceIsSelect(false);
        setModal('none');
      }
    },
    [createAndPersistProject, createGuard, setCreateSourceIsSelect, setModal],
  );

  /**
   * Called when the New dialog is submitted. Creates and persists the project immediately, or
   * defers behind the unsaved-changes confirmation when the draft has unsaved work.
   *
   * @param config - The configuration collected by the New dialog.
   */
  const handleCreateDraft = useCallback(
    async (config: CreateDraftConfig) => {
      if (hasUnsavedWork) {
        setPendingReplace({ kind: 'new', config });
        return;
      }
      await createDraftAndClose(config);
    },
    [createDraftAndClose, hasUnsavedWork],
  );

  /**
   * Confirms the deferred draft-replacing action after the user accepts losing unsaved changes. A
   * deferred Open then proceeds exactly as an unguarded one would, error handling and modal
   * dismissal included. A deferred New closes on success; on failure the discard confirm is
   * dismissed but the underlying create modal stays visible so the user can retry.
   */
  const handleConfirmReplace = useCallback(async () => {
    /* v8 ignore next -- the confirm only renders while a pending action exists */
    if (!pendingReplace) return;

    await replaceGuard.runGuarded(async () => {
      try {
        if (pendingReplace.kind === 'open') {
          await openProject(pendingReplace.project);
        } else {
          await createDraftAndClose(pendingReplace.config);
        }
      } finally {
        setPendingReplace(undefined);
      }
    });
  }, [createDraftAndClose, openProject, pendingReplace, replaceGuard]);

  /** Cancels the deferred action, returning to the underlying modal with the draft untouched. */
  const handleCancelReplace = useCallback(() => setPendingReplace(undefined), []);

  /**
   * Saves the current draft as a brand-new project: has the host create the project with the
   * draft's languages / target and copy the stored draft's analysis and segment boundaries into it,
   * then makes it the active Save target and closes. When the project leaves some of the draft's
   * books out, the draft stays unsaved. Backend commands surface their own error notifications;
   * here we only log.
   *
   * @param name - Trimmed project name; never blank.
   * @param description - Trimmed project description, or `undefined`.
   */
  const handleSaveAsNew = useCallback(
    async (name: string, description?: string) => {
      try {
        const saved = await commitDraft(async (snapshot, sessionId) => {
          const { analysisLanguages, targetProjectId } = snapshot;
          const createdJson = await papi.commands.sendCommand(
            'interlinearizer.saveDraftAsProject',
            sessionId,
            projectId,
            analysisLanguages,
            targetProjectId,
            name,
            description,
          );
          const created: unknown = JSON.parse(createdJson);
          if (!isSavedAsProject(created)) {
            await papi.notifications
              .send({ message: '%interlinearizer_error_create_project_failed%', severity: 'error' })
              .catch(() => {});
            return false;
          }
          setActiveProject(toProjectSummary(created.project));
          return created.omittedBooks.length > 0 ? 'partial' : true;
        });
        if (saved) setModal('none');
      } catch (e) {
        logger.error('Interlinearizer: failed to save draft as new project', e);
      }
    },
    [commitDraft, projectId, setActiveProject, setModal],
  );

  /**
   * Overwrites an existing project with the current draft: has the host copy the stored draft's
   * analysis and segment boundaries into the chosen project in one write that also sets the
   * project's declared config (analysis languages / alignment target) from the draft, so the
   * metadata matches the glosses now stored in it. The project's name and description are
   * preserved: overwriting keeps the target's identity. Then makes it the active Save target and
   * closes. A project that no longer exists is reported, with the draft left dirty and the modal
   * open. The backend surfaces its own error notification; here we only log.
   */
  const handleOverwrite = useCallback(
    async (project: InterlinearProjectSummary) => {
      try {
        const saved = await commitDraft(async (snapshot, sessionId) => {
          const config = { targetProjectId: snapshot.targetProjectId };
          const savedJson = await papi.commands.sendCommand(
            'interlinearizer.saveDraftToProject',
            sessionId,
            projectId,
            project.id,
            config,
          );
          // `undefined` means the project no longer exists, so nothing was persisted.
          if (!savedJson) {
            await papi.notifications
              .send({ message: '%interlinearizer_error_save_project_missing%', severity: 'error' })
              .catch(() => {});
            return false;
          }
          const parsedSaved: unknown = JSON.parse(savedJson);
          if (!isInterlinearProjectSummary(parsedSaved))
            throw new Error('Interlinearizer: the saved project came back in an unexpected shape');
          // The server-returned project carries the refreshed `updatedAt`.
          setActiveProject(toProjectSummary(parsedSaved));
          return true;
        });
        if (saved) setModal('none');
      } catch (e) {
        logger.error('Interlinearizer: failed to overwrite project with draft', e);
      }
    },
    [commitDraft, projectId, setActiveProject, setModal],
  );

  /** Called when the user dismisses the Save As modal without saving. */
  const handleSaveAsClose = useCallback(() => setModal('none'), [setModal]);

  /**
   * Called when the user clicks "Create new" in the select modal. Switches to the create modal and
   * records that the create modal was opened from the select modal.
   */
  const handleSelectCreateNew = useCallback(() => {
    setCreateSourceIsSelect(true);
    setModal('create');
  }, [setModal]);

  /** Called when the user dismisses the select modal without choosing a project. */
  const handleSelectClose = useCallback(() => setModal('none'), [setModal]);

  /**
   * Called when the user dismisses the create modal without submitting. Returns to the select modal
   * when it was opened from there; otherwise dismisses to `'none'`.
   */
  const handleCreateClose = useCallback(() => {
    setModal(createSourceIsSelect ? 'select' : 'none');
    setCreateSourceIsSelect(false);
  }, [createSourceIsSelect, setModal]);

  /**
   * Called when the metadata modal is dismissed. Returns to the select modal when it was opened
   * from there; otherwise dismisses to `'none'`.
   */
  const handleMetadataClose = useCallback(() => {
    setModal(metadataSourceIsSelect ? 'select' : 'none');
    setMetadataSourceIsSelect(false);
    setMetadataProject(undefined);
  }, [metadataSourceIsSelect, setModal]);

  const draftSnapshot = getDraftSnapshot();
  // The open project's languages come from its draft, which holds any unsaved change to them. An
  // import is never edited in the draft.
  const metadataLanguagesInDraft =
    resolvedMetadataProject !== undefined &&
    resolvedMetadataProject.id === activeProject?.id &&
    resolvedMetadataProject.pt9Import === undefined;
  const metadataLanguages =
    metadataLanguagesInDraft && draftSnapshot
      ? draftSnapshot.analysisLanguages
      : (resolvedMetadataProject?.analysisLanguages ?? []);

  return (
    <div>
      {modal === 'select' && (
        <SelectInterlinearProjectModal
          sourceProjectId={projectId}
          sourceShortName={sourceShortName}
          activeProjectId={activeProject?.id}
          activeProjectDeletable={!onCSharpStore}
          isOpening={openGuard.isSubmitting}
          onSelect={handleSelectProject}
          onCreateNew={handleSelectCreateNew}
          onImportPt9={onImportPt9}
          onClose={handleSelectClose}
          onViewInfo={handleViewInfo}
          onProjectDeleted={handleProjectDeleted}
        />
      )}

      {modal === 'create' && (
        <CreateProjectModal
          defaultAnalysisLanguage={defaultAnalysisLanguage}
          isSubmitting={createGuard.isSubmitting}
          onClose={handleCreateClose}
          onCreateDraft={handleCreateDraft}
          sourceShortName={sourceShortName}
        />
      )}

      {modal === 'saveAs' && (
        <SaveAsProjectModal
          sourceProjectId={projectId}
          activeProjectId={activeProject?.id}
          hasUnsavedWork={hasUnsavedWork}
          onCSharpStore={onCSharpStore}
          activeProjectName={activeProject?.name}
          defaultDescription={
            onCSharpStore ? activeProject?.description : draftSnapshot?.suggestedDescription
          }
          onSaveNew={handleSaveAsNew}
          onOverwrite={handleOverwrite}
          onClose={handleSaveAsClose}
        />
      )}

      {modal === 'metadata' && resolvedMetadataProject && (
        <ProjectMetadataModal
          interlinearProjectId={resolvedMetadataProject.id}
          sourceShortName={sourceShortName}
          name={resolvedMetadataProject.name}
          description={resolvedMetadataProject.description}
          targetProjectId={resolvedMetadataProject.targetProjectId}
          analysisLanguages={metadataLanguages}
          lexiconLanguages={lexiconLanguages}
          locales={locales}
          viewLanguage={draftViewLanguage}
          createdAt={resolvedMetadataProject.createdAt}
          updatedAt={resolvedMetadataProject.updatedAt}
          pt9ImportedAt={resolvedMetadataProject.pt9Import?.importedAt}
          isSaveBlocked={
            (isDraftLoading && resolvedMetadataProject.id === activeProject?.id) ||
            (isSyncLocked &&
              (projectsOpenOnCSharpStore ||
                (onCSharpStore && resolvedMetadataProject.id === activeProject?.id)))
          }
          isSyncLocked={isSyncLocked}
          countLanguageText={metadataLanguagesInDraft ? countDraftLanguageText : undefined}
          subscribeToDraftEdits={metadataLanguagesInDraft ? subscribeToDraftEdits : undefined}
          onChangeLanguages={metadataLanguagesInDraft ? changeDraftLanguages : undefined}
          onClose={handleMetadataClose}
          onProjectSaved={handleMetadataProjectSaved}
        />
      )}

      {modal === 'delete' && activeProject && (
        <DeleteProjectConfirm
          projectId={activeProject.id}
          projectName={activeProject.name}
          isPt9Import={activeProject.pt9Import !== undefined}
          isActiveProject={activeProject.pt9Import === undefined}
          onCancel={() => setModal('none')}
          onDeleted={(deletedId) => {
            handleProjectDeleted(deletedId);
            setModal('none');
          }}
        />
      )}

      {/* The discard guard overlays the active modal rather than replacing it, so canceling
          returns to that modal with its in-progress input intact, and confirming an Open does not
          unmount (and re-fetch) the still-open select modal underneath. */}
      {pendingReplace && (
        <DiscardDraftConfirm
          isSubmitting={replaceGuard.isSubmitting}
          onCancel={handleCancelReplace}
          onConfirm={handleConfirmReplace}
        />
      )}
    </div>
  );
}
