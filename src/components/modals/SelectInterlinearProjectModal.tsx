import { useLocalizedStrings } from '@papi/frontend/react';
import { EllipsisVertical } from 'lucide-react';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Spinner,
} from 'platform-bible-react';
import { formatReplacementString } from 'platform-bible-utils';
import { useCallback, useRef, useState } from 'react';
import useProjectsForSource from '../../hooks/useProjectsForSource';
import usePt9ImportAvailability from '../../hooks/usePt9ImportAvailability';
import type { InterlinearProjectSummary } from '../../types/interlinear-project-summary';
import { DeleteProjectConfirm } from './DeleteProjectConfirm';
import { ModalShell } from './ModalShell';
import { ProjectSummaryDetails } from './ProjectSummaryDetails';

/** Localized string keys requested for this modal's rendered text. */
const SELECT_INTERLINEAR_PROJECT_STRING_KEYS: `%${string}%`[] = [
  '%interlinearizer_modal_select_title%',
  '%interlinearizer_modal_select_none%',
  '%interlinearizer_modal_select_create_new%',
  '%interlinearizer_modal_select_cancel%',
  '%interlinearizer_modal_select_name_unnamed%',
  '%interlinearizer_modal_select_actions_button_label%',
  '%interlinearizer_modal_select_get_info%',
  '%interlinearizer_modal_select_delete%',
  '%interlinearizer_modal_select_active_badge%',
  '%interlinearizer_modal_select_modified_prefix%',
  '%interlinearizer_modal_select_analysis_count%',
  '%interlinearizer_modal_select_books_more%',
  '%interlinearizer_modal_select_importPt9%',
  '%interlinearizer_readonly_chip%',
  '%interlinearizer_loading%',
];

/**
 * Modal that lists all existing interlinearizer projects for a source project and lets the user
 * select one, view its details or delete it (through its row's menu), or request that a new one be
 * created.
 *
 * @param props.sourceProjectId - Platform.Bible project ID whose interlinear projects to list.
 * @param props.sourceShortName - Short name of the source project, which the title ends with.
 * @param props.activeProjectId - ID of the project currently open as the active Save target, if
 *   any; the matching list entry is highlighted and badged so the user can tell which project the
 *   draft is currently working against.
 * @param props.activeProjectDeletable - When `false`, the active project's row offers no Delete.
 * @param props.isOpening - When `true`, a project the user already chose is still opening, so the
 *   modal's controls go inert for the duration: the open completes regardless, so letting the modal
 *   be dismissed would read as having canceled it, and choosing another project would race the open
 *   already in flight. A caller may leave it `false` for an open the user cannot reach this modal
 *   behind.
 * @param props.onSelect - Called with the chosen project when the user picks an existing one.
 * @param props.onCreateNew - Called when the user chooses to create a new project instead.
 * @param props.onImportPt9 - Called when the user chooses to import the source's Paratext 9
 *   interlinear data; the button only renders when a probe found data and no import exists yet.
 * @param props.onClose - Called when the user cancels without selecting.
 * @param props.onViewInfo - Called with a project when the user chooses Get info from its menu, so
 *   the caller can open the project metadata modal for that project.
 * @param props.onProjectDeleted - Called with a project's UUID once the user has deleted it from
 *   its menu; the modal has already dropped it from the list.
 * @returns The modal overlay with the project list, or nothing while strings are loading.
 */
export function SelectInterlinearProjectModal({
  sourceProjectId,
  sourceShortName,
  activeProjectId,
  activeProjectDeletable = true,
  isOpening = false,
  onSelect,
  onCreateNew,
  onImportPt9,
  onClose,
  onViewInfo,
  onProjectDeleted,
}: Readonly<{
  sourceProjectId: string;
  sourceShortName: string;
  activeProjectId?: string;
  activeProjectDeletable?: boolean;
  isOpening?: boolean;
  onSelect: (project: InterlinearProjectSummary) => void;
  onCreateNew: () => void;
  onImportPt9: () => void;
  onClose: () => void;
  onViewInfo: (project: InterlinearProjectSummary) => void;
  onProjectDeleted: (deletedProjectId: string) => void;
}>) {
  const [localizedStrings, stringsLoading] = useLocalizedStrings(
    SELECT_INTERLINEAR_PROJECT_STRING_KEYS,
  );

  const { projects, isLoading, loadFailed, removeProject } = useProjectsForSource(sourceProjectId);
  const showImportPt9 = usePt9ImportAvailability(sourceProjectId, projects, isLoading);

  /**
   * The project whose deletion awaits the user's confirmation, and the actions button of its row.
   * The confirmation refocuses that button when it closes.
   */
  const [pendingDelete, setPendingDelete] = useState<
    { project: InterlinearProjectSummary; actionsButton?: HTMLButtonElement } | undefined
  >(undefined);

  /** Each listed project's actions button, by project id. */
  const actionsButtons = useRef(new Map<string, HTMLButtonElement>());

  const handleDeleted = useCallback(
    (deletedProjectId: string) => {
      setPendingDelete(undefined);
      removeProject(deletedProjectId);
      onProjectDeleted(deletedProjectId);
    },
    [onProjectDeleted, removeProject],
  );

  /* v8 ignore next */ if (stringsLoading) return undefined;

  return (
    <ModalShell
      titleTestId="select-project-modal-title"
      title={formatReplacementString(localizedStrings['%interlinearizer_modal_select_title%'], {
        projectName: sourceShortName,
      })}
      width="tw:w-lg"
      // The list load deliberately does not suppress dismissal: it is a read-only fetch with
      // nothing to abandon, and withholding `onClose` for it would strand the user behind disabled
      // buttons for as long as the backend takes.
      onClose={isOpening ? undefined : onClose}
    >
      {isLoading && (
        <div
          className="tw:flex tw:items-center tw:gap-2 tw:mb-4"
          data-testid="select-project-loading"
        >
          <Spinner className="tw:size-4" />
          <span className="tw:text-sm tw:text-muted-foreground">
            {localizedStrings['%interlinearizer_loading%']}
          </span>
        </div>
      )}
      {!isLoading && !loadFailed && projects.length === 0 && (
        <p className="tw:text-sm tw:text-muted-foreground tw:mb-4">
          {localizedStrings['%interlinearizer_modal_select_none%']}
        </p>
      )}
      {projects.length > 0 && (
        <ul className="tw:flex tw:flex-col tw:gap-1 tw:mb-4 tw:max-h-96 tw:overflow-y-auto">
          {projects.map((project) => {
            const isActive = project.id === activeProjectId;
            return (
              <li
                key={project.id}
                data-project-id={project.id}
                className={`tw:flex tw:items-center tw:rounded tw:border tw:transition-colors ${
                  isActive
                    ? 'tw:border-primary tw:bg-primary/10 tw:hover:bg-primary/20'
                    : 'tw:border-border tw:bg-muted/40 tw:hover:bg-muted/70'
                }`}
              >
                <button
                  type="button"
                  aria-current={isActive ? 'true' : undefined}
                  disabled={isOpening}
                  className="tw:flex-1 tw:flex tw:px-3 tw:py-2 tw:text-left tw:text-sm tw:min-w-0"
                  onClick={() => onSelect(project)}
                >
                  <ProjectSummaryDetails
                    activeBadgeLabel={
                      localizedStrings['%interlinearizer_modal_select_active_badge%']
                    }
                    analysisCountTemplate={
                      localizedStrings['%interlinearizer_modal_select_analysis_count%']
                    }
                    booksMoreTemplate={
                      localizedStrings['%interlinearizer_modal_select_books_more%']
                    }
                    className="tw:flex-1"
                    isActive={isActive}
                    modifiedPrefix={
                      localizedStrings['%interlinearizer_modal_select_modified_prefix%']
                    }
                    project={project}
                    readOnlyLabel={localizedStrings['%interlinearizer_readonly_chip%']}
                    unnamedLabel={localizedStrings['%interlinearizer_modal_select_name_unnamed%']}
                  />
                </button>
                <DropdownMenu>
                  {/* Disabled on the trigger, because a disabled button still receives the pointerdown
                      that opens the menu. */}
                  <DropdownMenuTrigger asChild disabled={isOpening}>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={
                        localizedStrings['%interlinearizer_modal_select_actions_button_label%']
                      }
                      className="tw:shrink-0 tw:me-1"
                      ref={(button) => {
                        if (button) actionsButtons.current.set(project.id, button);
                        else actionsButtons.current.delete(project.id);
                      }}
                    >
                      <EllipsisVertical className="tw:size-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => onViewInfo(project)}>
                      {localizedStrings['%interlinearizer_modal_select_get_info%']}
                    </DropdownMenuItem>
                    {(!isActive || activeProjectDeletable) && (
                      <DropdownMenuItem
                        variant="destructive"
                        onSelect={() =>
                          setPendingDelete({
                            project,
                            actionsButton: actionsButtons.current.get(project.id),
                          })
                        }
                      >
                        {localizedStrings['%interlinearizer_modal_select_delete%']}
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </li>
            );
          })}
        </ul>
      )}

      <div className="tw:modal-actions">
        <Button variant="secondary" onClick={onClose} disabled={isLoading || isOpening}>
          {localizedStrings['%interlinearizer_modal_select_cancel%']}
        </Button>
        {showImportPt9 && (
          <Button
            data-testid="import-pt9-button"
            variant="secondary"
            onClick={onImportPt9}
            disabled={isOpening}
          >
            {localizedStrings['%interlinearizer_modal_select_importPt9%']}
          </Button>
        )}
        <Button onClick={onCreateNew} disabled={isLoading || isOpening}>
          {localizedStrings['%interlinearizer_modal_select_create_new%']}
        </Button>
      </div>

      {pendingDelete && (
        <DeleteProjectConfirm
          projectId={pendingDelete.project.id}
          projectName={pendingDelete.project.name}
          isPt9Import={pendingDelete.project.pt9Import !== undefined}
          isActiveProject={
            pendingDelete.project.id === activeProjectId &&
            pendingDelete.project.pt9Import === undefined
          }
          onCancel={() => setPendingDelete(undefined)}
          onDeleted={handleDeleted}
          returnFocusTo={pendingDelete.actionsButton}
        />
      )}
    </ModalShell>
  );
}
