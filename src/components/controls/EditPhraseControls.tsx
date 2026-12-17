import { useLocalizedStrings } from '@papi/frontend/react';
import { Button } from 'platform-bible-react';
import type { Dispatch, SetStateAction } from 'react';
import type { PhraseMode } from '../../types/phrase-mode';
import { usePhraseLinkByIdMap } from '../AnalysisStore';

const STRING_KEYS = [
  '%interlinearizer_editPhrase_label%',
  '%interlinearizer_editPhrase_done%',
  '%interlinearizer_editPhrase_cancel%',
] as const satisfies `%${string}%`[];

/** Props for {@link EditPhraseControls}. */
type EditPhraseControlsProps = Readonly<{
  /** The current edit-mode phrase mode value. */
  phraseMode: Extract<PhraseMode, { kind: 'edit' }>;
  /** Setter for `phraseMode`; used to commit (view) or revert (revert flag) the edit. */
  setPhraseMode: Dispatch<SetStateAction<PhraseMode>>;
}>;

/**
 * Renders Done / Cancel buttons for an in-progress phrase edit. Done returns to view mode keeping
 * the edited token list; Cancel sets the `revert` flag which causes the matching `PhraseBox` to
 * restore the phrase's `originalTokens` and return to view mode.
 *
 * A phrase must contain at least two tokens to be meaningful, but edit mode deliberately allows the
 * list to drop to a single token so the user can remove one token and add another (a swap). To
 * prevent a 1-token phrase from being committed, Done is disabled while the live phrase has fewer
 * than two tokens; the user can still Cancel to revert to `originalTokens`.
 *
 * @returns Done / Cancel buttons laid out inline; the host bar supplies the surrounding container
 *   chrome.
 */
export default function EditPhraseControls({ phraseMode, setPhraseMode }: EditPhraseControlsProps) {
  const phraseLinkById = usePhraseLinkByIdMap();
  const liveTokenCount = phraseLinkById.get(phraseMode.phraseId)?.tokens.length ?? 0;
  const [localizedStrings] = useLocalizedStrings(STRING_KEYS);

  return (
    <div className="tw:confirm-controls" data-testid="edit-phrase-controls">
      <span>{localizedStrings['%interlinearizer_editPhrase_label%']}</span>
      <Button
        data-testid="done-edit-btn"
        disabled={liveTokenCount < 2}
        onClick={() => setPhraseMode({ kind: 'view' })}
        size="sm"
        type="button"
      >
        {localizedStrings['%interlinearizer_editPhrase_done%']}
      </Button>
      <Button
        data-testid="cancel-phrase-btn"
        onClick={() => setPhraseMode({ ...phraseMode, revert: true })}
        size="sm"
        type="button"
        variant="secondary"
      >
        {localizedStrings['%interlinearizer_editPhrase_cancel%']}
      </Button>
    </div>
  );
}
