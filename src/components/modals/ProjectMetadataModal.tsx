import papi, { logger } from '@papi/frontend';
import { useLocalizedStrings } from '@papi/frontend/react';
import { Button, Input, Label, Textarea } from 'platform-bible-react';
import { formatReplacementString } from 'platform-bible-utils';
import { useCallback, useMemo, useState } from 'react';
import useSubmitGuard from '../../hooks/useSubmitGuard';
import type { AnalysisLanguagesChange } from '../../types/analysis-languages-change';
import type { TextCountsByTag } from '../../utils/text-counts';
import AnalysisLanguageChips from '../controls/AnalysisLanguageChips';
import LexiconLanguagesPopover from '../controls/LexiconLanguagesPopover';
import { ModalShell } from './ModalShell';

/** Localized string keys requested for this modal's rendered text. */
const PROJECT_METADATA_MODAL_STRING_KEYS: `%${string}%`[] = [
  '%interlinearizer_modal_metadata_title%',
  '%interlinearizer_modal_metadata_name_label%',
  '%interlinearizer_modal_metadata_name_placeholder%',
  '%interlinearizer_modal_metadata_description_label%',
  '%interlinearizer_modal_metadata_description_placeholder%',
  '%interlinearizer_modal_metadata_analysis_language_label%',
  '%interlinearizer_modal_metadata_languages_openToEdit%',
  '%interlinearizer_modal_metadata_created_label%',
  '%interlinearizer_modal_metadata_modified_label%',
  '%interlinearizer_modal_metadata_save%',
  '%interlinearizer_modal_metadata_close%',
  '%interlinearizer_modal_metadata_lastSynced_label%',
];

/** Props for {@link ProjectMetadataModal}. */
type ProjectMetadataModalProps = Readonly<{
  /** UUID of the active interlinearizer project. */
  interlinearProjectId: string;
  /** Optional user-facing name of the project. */
  name?: string;
  /** Optional user-facing description of the project. */
  description?: string;
  /** Short name of the source project, which the title ends with. */
  sourceShortName: string;
  /** Optional Platform.Bible project ID of the target text for bilateral alignment projects. */
  targetProjectId?: string;
  /** BCP 47 tags for the analysis languages, primary first. */
  analysisLanguages: string[];
  /**
   * The linked lexicon's analysis languages, in the lexicon's order. Empty while no lexicon is
   * linked or its languages are unknown, which leaves the lexicon icon out.
   */
  lexiconLanguages?: readonly string[];
  /** Interface languages to name languages in, most preferred first. */
  locales?: readonly string[];
  /** The language the view shows glosses in, which making a lexicon language primary changes. */
  viewLanguage?: string;
  /** ISO 8601 creation timestamp. */
  createdAt: string;
  /** ISO 8601 timestamp of the most recent modification. */
  updatedAt: string;
  /**
   * When the project is a Paratext 9 import, the ISO 8601 timestamp of the import that produced its
   * current content. Its presence switches the modal to the read-only variant: every field renders
   * as static text and there is no Save.
   */
  pt9ImportedAt?: string;
  /** Whether the language actions and Save are disabled for a reason outside the form. */
  isSaveBlocked?: boolean;
  /** Whether Send/Receive blocks edits on the source. It disables the language actions, not Save. */
  isSyncLocked?: boolean;
  /** Counts the glosses and free translations of every language code that has any. */
  countLanguageText?: () => Promise<TextCountsByTag>;
  /**
   * Calls `listener` after each edit, undo, or redo of the draft, until the returned function is
   * called.
   */
  subscribeToDraftEdits?: (listener: () => void) => () => void;
  /**
   * Applies a change to the analysis languages immediately, without waiting for Save. Absent when
   * the languages can't change here.
   */
  onChangeLanguages?: (change: AnalysisLanguagesChange) => Promise<void>;
  /** Callback invoked when the modal should be dismissed without saving. */
  onClose: () => void;
  /** Optional callback invoked with updated metadata after a successful save. */
  onProjectSaved?: (updated: { name?: string; description?: string; updatedAt?: string }) => void;
}>;

/**
 * Modal that displays and allows editing of an interlinearizer project's metadata. Name and
 * description are edited and saved together. The open project's analysis languages change one
 * action at a time, without waiting for Save. Read-only fields are the creation and modification
 * dates and, for an import, the last sync.
 */
export function ProjectMetadataModal({
  interlinearProjectId,
  name,
  description,
  sourceShortName,
  targetProjectId,
  analysisLanguages,
  lexiconLanguages = [],
  locales,
  viewLanguage,
  createdAt,
  updatedAt,
  pt9ImportedAt,
  isSaveBlocked = false,
  isSyncLocked = false,
  countLanguageText,
  subscribeToDraftEdits,
  onChangeLanguages,
  onClose,
  onProjectSaved,
}: ProjectMetadataModalProps) {
  const [localizedStrings, stringsLoading] = useLocalizedStrings(
    PROJECT_METADATA_MODAL_STRING_KEYS,
  );

  const [editName, setEditName] = useState(name ?? '');
  const [editDescription, setEditDescription] = useState(description ?? '');
  // Guards Save against double-submit; `isSubmitting` disables the controls while it runs.
  const { isSubmitting, runGuarded } = useSubmitGuard();

  const readOnly = pt9ImportedAt !== undefined;

  const formattedDate = useMemo(() => new Date(createdAt).toLocaleString(), [createdAt]);
  const formattedModifiedDate = useMemo(() => new Date(updatedAt).toLocaleString(), [updatedAt]);
  const formattedLastSynced = useMemo(
    () => (pt9ImportedAt === undefined ? undefined : new Date(pt9ImportedAt).toLocaleString()),
    [pt9ImportedAt],
  );

  /**
   * Sends the updated name and description to the backend, then hands the edited fields to the
   * caller and closes the modal. Logs a failure without notifying, because the backend already
   * shows the error. Save is disabled when the name is blank, because a name may not be cleared.
   */
  const saveMetadata = useCallback(async () => {
    const newName = editName.trim();
    const newDescription = editDescription.trim() || undefined;
    try {
      const updatedProjectJson = await papi.commands.sendCommand(
        'interlinearizer.updateProjectMetadata',
        interlinearProjectId,
        newName,
        newDescription,
        targetProjectId,
      );
      if (!updatedProjectJson) return;
      // The returned project carries the refreshed `updatedAt`; a payload without one leaves it out.
      const parsed: unknown = JSON.parse(updatedProjectJson);
      const rawUpdatedAt =
        parsed && typeof parsed === 'object' && 'updatedAt' in parsed
          ? parsed.updatedAt
          : undefined;
      const refreshedUpdatedAt = typeof rawUpdatedAt === 'string' ? rawUpdatedAt : undefined;
      onProjectSaved?.({
        name: newName,
        description: newDescription,
        ...(refreshedUpdatedAt !== undefined && { updatedAt: refreshedUpdatedAt }),
      });
      onClose();
    } catch (e) {
      logger.error('Interlinearizer: failed to save project metadata', e);
    }
  }, [editName, editDescription, interlinearProjectId, targetProjectId, onProjectSaved, onClose]);

  const handleSave = useCallback(() => runGuarded(saveMetadata), [runGuarded, saveMetadata]);

  // Guarded with Save, so the modal can't be dismissed or saved while a language change runs.
  const handleChangeLanguages = useMemo(
    () =>
      onChangeLanguages &&
      ((change: AnalysisLanguagesChange) => runGuarded(() => onChangeLanguages(change))),
    [onChangeLanguages, runGuarded],
  );

  const languagesDisabled = isSaveBlocked || isSyncLocked || isSubmitting;

  /* v8 ignore next */ if (stringsLoading) return undefined;

  const lexiconIcon = lexiconLanguages.length > 0 && (
    <LexiconLanguagesPopover
      lexiconLanguages={lexiconLanguages}
      languages={analysisLanguages}
      locales={locales}
      viewLanguage={viewLanguage}
      onChange={handleChangeLanguages}
      disabled={languagesDisabled}
    />
  );

  return (
    <ModalShell
      titleTestId="project-metadata-modal-title"
      title={formatReplacementString(localizedStrings['%interlinearizer_modal_metadata_title%'], {
        projectName: sourceShortName,
      })}
      width="tw:w-lg"
      onClose={isSubmitting ? undefined : onClose}
      allowsUndo
    >
      {/* Editable fields; static rows for a read-only import, whose values the import stamps. */}
      {readOnly ? (
        <dl className="tw:flex tw:flex-col tw:gap-2 tw:mb-4" data-testid="metadata-readonly-fields">
          <MetadataRow
            label={localizedStrings['%interlinearizer_modal_metadata_name_label%']}
            value={name ?? ''}
          />
          <MetadataRow
            label={localizedStrings['%interlinearizer_modal_metadata_description_label%']}
            value={description ?? ''}
          />
          <div className="tw:flex tw:flex-col tw:gap-0.5">
            <dt className="tw:section-label" id="metadata-languages-label">
              {localizedStrings['%interlinearizer_modal_metadata_analysis_language_label%']}
            </dt>
            <dd>
              <AnalysisLanguageChips
                languages={analysisLanguages}
                labelledBy="metadata-languages-label"
                trailing={lexiconIcon}
              />
            </dd>
          </div>
        </dl>
      ) : (
        <div className="tw:flex tw:flex-col tw:gap-3 tw:mb-4">
          <div className="tw:flex tw:flex-col tw:gap-1">
            <Label className="tw:section-label" htmlFor="metadata-edit-name">
              {localizedStrings['%interlinearizer_modal_metadata_name_label%']}
            </Label>
            <Input
              id="metadata-edit-name"
              className="tw:modal-metadata-input"
              value={editName}
              placeholder={localizedStrings['%interlinearizer_modal_metadata_name_placeholder%']}
              onChange={(e) => setEditName(e.target.value)}
              disabled={isSubmitting}
            />
          </div>

          <div className="tw:flex tw:flex-col tw:gap-1">
            <Label className="tw:section-label" htmlFor="metadata-edit-description">
              {localizedStrings['%interlinearizer_modal_metadata_description_label%']}
            </Label>
            <Textarea
              id="metadata-edit-description"
              className="tw:modal-metadata-input tw:resize-none"
              rows={2}
              value={editDescription}
              placeholder={
                localizedStrings['%interlinearizer_modal_metadata_description_placeholder%']
              }
              onChange={(e) => setEditDescription(e.target.value)}
              disabled={isSubmitting}
            />
          </div>

          <div className="tw:flex tw:flex-col tw:gap-1">
            <span className="tw:section-label" id="metadata-languages-label">
              {localizedStrings['%interlinearizer_modal_metadata_analysis_language_label%']}
            </span>
            <AnalysisLanguageChips
              languages={analysisLanguages}
              labelledBy="metadata-languages-label"
              countText={countLanguageText}
              subscribeToEdits={subscribeToDraftEdits}
              onChange={handleChangeLanguages}
              disabled={languagesDisabled}
              trailing={lexiconIcon}
            />
            {!onChangeLanguages && (
              <p className="tw:text-xs tw:text-muted-foreground">
                {localizedStrings['%interlinearizer_modal_metadata_languages_openToEdit%']}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Read-only metadata */}
      <dl className="tw:flex tw:flex-col tw:gap-2 tw:mb-5">
        <MetadataRow
          label={localizedStrings['%interlinearizer_modal_metadata_created_label%']}
          value={formattedDate}
        />
        <MetadataRow
          label={localizedStrings['%interlinearizer_modal_metadata_modified_label%']}
          value={formattedModifiedDate}
        />
        {formattedLastSynced !== undefined && (
          <MetadataRow
            label={localizedStrings['%interlinearizer_modal_metadata_lastSynced_label%']}
            value={formattedLastSynced}
          />
        )}
      </dl>

      <div className="tw:flex tw:gap-2 tw:justify-end">
        <Button variant="secondary" onClick={onClose} disabled={isSubmitting}>
          {localizedStrings['%interlinearizer_modal_metadata_close%']}
        </Button>
        {!readOnly && (
          <Button
            onClick={handleSave}
            disabled={isSaveBlocked || isSubmitting || editName.trim() === ''}
          >
            {localizedStrings['%interlinearizer_modal_metadata_save%']}
          </Button>
        )}
      </div>
    </ModalShell>
  );
}

/**
 * A single label/value row inside the read-only metadata description list.
 *
 * @param props.label - Localized field label shown as `<dt>`.
 * @param props.value - Value string shown as `<dd>`.
 */
function MetadataRow({ label, value }: Readonly<{ label: string; value: string }>) {
  return (
    <div className="tw:flex tw:flex-col tw:gap-0.5">
      <dt className="tw:section-label">{label}</dt>
      <dd className="tw:text-sm tw:break-words tw:text-foreground">{value}</dd>
    </div>
  );
}
