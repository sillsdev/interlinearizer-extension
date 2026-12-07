import { X } from 'lucide-react';
import { Button } from 'platform-bible-react';
import { formatReplacementString, type LanguageStrings } from 'platform-bible-utils';
import useSubmitGuard from '../hooks/useSubmitGuard';
import { languageListForTags } from '../utils/language-tags';

/** Localized string keys the notice renders. */
export const LEXICON_LANGUAGE_NOTICE_STRING_KEYS = [
  '%interlinearizer_lexiconLanguages_notice%',
  '%interlinearizer_lexiconLanguages_add%',
  '%interlinearizer_lexiconLanguages_dismiss%',
] as const satisfies `%${string}%`[];

type LexiconLanguageNoticeProps = Readonly<{
  /** The lexicon's analysis languages, none of which the project has. */
  languages: readonly string[];
  /** Interface languages to name `languages` in, most preferred first. */
  locales: readonly string[] | undefined;
  /** Adds `languages` to the project. */
  onAdd: () => Promise<void>;
  onDismiss: () => void;
  /** Resolved localizations covering at least {@link LEXICON_LANGUAGE_NOTICE_STRING_KEYS}. */
  localizedStrings: LanguageStrings;
  /** Applies the strip styling every banner above the view shares. */
  className: string;
}>;

/**
 * Tells the user that the linked lexicon glosses in none of the project's analysis languages, and
 * offers to add the lexicon's languages to the project.
 */
export default function LexiconLanguageNotice({
  languages,
  locales,
  onAdd,
  onDismiss,
  localizedStrings,
  className,
}: LexiconLanguageNoticeProps) {
  const { isSubmitting, runGuarded } = useSubmitGuard();
  return (
    <div className={className} data-testid="lexicon-languages-banner" role="status">
      <span className="tw:text-sm tw:text-muted-foreground">
        {formatReplacementString(localizedStrings['%interlinearizer_lexiconLanguages_notice%'], {
          languages: languageListForTags(languages, locales),
        })}
      </span>
      <Button
        className="tw:ml-auto"
        data-testid="lexicon-languages-add"
        disabled={isSubmitting}
        onClick={() => runGuarded(onAdd)}
        size="sm"
        variant="secondary"
      >
        {localizedStrings['%interlinearizer_lexiconLanguages_add%']}
      </Button>
      <Button
        aria-label={localizedStrings['%interlinearizer_lexiconLanguages_dismiss%']}
        data-testid="lexicon-languages-dismiss"
        onClick={onDismiss}
        size="icon"
        variant="ghost"
      >
        <X className="tw:size-4" />
      </Button>
    </div>
  );
}
