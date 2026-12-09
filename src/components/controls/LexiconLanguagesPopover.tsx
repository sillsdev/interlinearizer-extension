import { useLocalizedStrings } from '@papi/frontend/react';
import { BookAlert, BookOpen, Star } from 'lucide-react';
import { Button, Popover, PopoverContent, PopoverTrigger } from 'platform-bible-react';
import { formatReplacementString } from 'platform-bible-utils';
import { useState } from 'react';
import useSubmitGuard from '../../hooks/useSubmitGuard';
import type { AnalysisLanguagesChange } from '../../types/analysis-languages-change';
import { languageNameForTag } from '../../utils/language-tags';

const STRING_KEYS = [
  '%interlinearizer_lexiconLanguages_button%',
  '%interlinearizer_lexiconLanguages_button_warning%',
  '%interlinearizer_lexiconLanguages_heading%',
  '%interlinearizer_lexiconLanguages_primaryMissing%',
  '%interlinearizer_lexiconLanguages_isPrimary%',
  '%interlinearizer_lexiconLanguages_addLanguage%',
  '%interlinearizer_lexiconLanguages_makePrimaryLanguage%',
  '%interlinearizer_lexiconLanguages_addAll%',
  '%interlinearizer_languageChips_add%',
  '%interlinearizer_languageChips_makePrimary%',
] as const satisfies `%${string}%`[];

type LexiconLanguagesPopoverProps = Readonly<{
  /** The linked lexicon's analysis languages, in the lexicon's order. */
  lexiconLanguages: readonly string[];
  /** The project's analysis languages, primary first. */
  languages: readonly string[];
  /** Interface languages to name languages in, most preferred first. */
  locales?: readonly string[];
  /**
   * The language the view shows glosses in. Making a lexicon language primary shows it instead,
   * because the warning promises lexicon glosses in the view.
   */
  viewLanguage?: string;
  /** Applies a change. Absent to list the lexicon's languages without offering to change any. */
  onChange?: (change: AnalysisLanguagesChange) => Promise<void>;
  /** Whether the actions are unavailable for a reason outside the popover. */
  disabled?: boolean;
}>;

/**
 * A lexicon icon that opens the linked lexicon's analysis languages, each offered for adding to the
 * project or making its primary. The icon warns while the project's primary analysis language is
 * not one of the lexicon's, because the view shows glosses in the primary by default and the
 * lexicon has none in it. Tags match only when identical.
 */
export default function LexiconLanguagesPopover({
  lexiconLanguages,
  languages,
  locales,
  viewLanguage,
  onChange,
  disabled = false,
}: LexiconLanguagesPopoverProps) {
  const [localizedStrings] = useLocalizedStrings(STRING_KEYS);
  const { isSubmitting, runGuarded } = useSubmitGuard();
  const [isOpen, setIsOpen] = useState(false);

  const [primary] = languages;
  const isPrimaryMissing = primary !== undefined && !lexiconLanguages.includes(primary);
  const missing = lexiconLanguages.filter((tag) => !languages.includes(tag));
  const isBusy = disabled || isSubmitting;

  const apply = (change: AnalysisLanguagesChange) =>
    runGuarded(async () => {
      await onChange?.(change);
    });

  const label =
    localizedStrings[
      isPrimaryMissing
        ? '%interlinearizer_lexiconLanguages_button_warning%'
        : '%interlinearizer_lexiconLanguages_button%'
    ];
  const Icon = isPrimaryMissing ? BookAlert : BookOpen;

  return (
    <Popover onOpenChange={setIsOpen} open={isOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="tw:size-7"
          aria-label={label}
          title={label}
          data-testid="lexicon-languages-button"
        >
          <Icon className="tw:size-4" />
        </Button>
      </PopoverTrigger>
      {isOpen && (
        <PopoverContent
          align="start"
          aria-label={localizedStrings['%interlinearizer_lexiconLanguages_button%']}
          className="tw:flex tw:w-auto tw:min-w-64 tw:flex-col tw:gap-2"
          data-testid="lexicon-languages-panel"
        >
          <p className="tw:text-sm tw:font-medium">
            {localizedStrings['%interlinearizer_lexiconLanguages_heading%']}
          </p>
          <ul className="tw:flex tw:flex-col tw:gap-1">
            {lexiconLanguages.map((tag) => {
              const name = languageNameForTag(tag, locales);
              const isListed = languages.includes(tag);
              return (
                <li
                  key={tag}
                  className="tw:flex tw:items-center tw:gap-2 tw:text-sm"
                  data-testid={`lexicon-language-${tag}`}
                >
                  <span>
                    {name} <span className="tw:font-mono tw:text-muted-foreground">{tag}</span>
                  </span>
                  <span className="tw:ml-auto tw:flex tw:gap-1">
                    {tag === primary ? (
                      <span className="tw:inline-flex tw:items-center tw:gap-1 tw:text-muted-foreground">
                        <Star aria-hidden className="tw:size-3 tw:fill-current" />
                        {localizedStrings['%interlinearizer_lexiconLanguages_isPrimary%']}
                      </span>
                    ) : (
                      onChange && (
                        <>
                          {!isListed && (
                            <Button
                              variant="outline"
                              size="sm"
                              className="tw:h-7 tw:px-2"
                              disabled={isBusy}
                              aria-label={formatReplacementString(
                                localizedStrings['%interlinearizer_lexiconLanguages_addLanguage%'],
                                { language: name },
                              )}
                              onClick={() => apply({ analysisLanguages: [...languages, tag] })}
                            >
                              {localizedStrings['%interlinearizer_languageChips_add%']}
                            </Button>
                          )}
                          <Button
                            variant="outline"
                            size="sm"
                            className="tw:h-7 tw:px-2"
                            disabled={isBusy}
                            aria-label={formatReplacementString(
                              localizedStrings[
                                '%interlinearizer_lexiconLanguages_makePrimaryLanguage%'
                              ],
                              { language: name },
                            )}
                            onClick={() =>
                              apply({
                                analysisLanguages: [
                                  tag,
                                  ...languages.filter((other) => other !== tag),
                                ],
                                ...(viewLanguage !== undefined && {
                                  show: { from: viewLanguage, to: tag },
                                }),
                              })
                            }
                          >
                            {localizedStrings['%interlinearizer_languageChips_makePrimary%']}
                          </Button>
                        </>
                      )
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
          {isPrimaryMissing && (
            <p
              className="tw:text-xs tw:text-muted-foreground"
              data-testid="lexicon-primary-missing"
            >
              {formatReplacementString(
                localizedStrings['%interlinearizer_lexiconLanguages_primaryMissing%'],
                { language: languageNameForTag(primary, locales) },
              )}
            </p>
          )}
          {onChange && missing.length > 1 && (
            <Button
              variant="secondary"
              size="sm"
              className="tw:self-end"
              disabled={isBusy}
              onClick={() => apply({ analysisLanguages: [...languages, ...missing] })}
            >
              {localizedStrings['%interlinearizer_lexiconLanguages_addAll%']}
            </Button>
          )}
        </PopoverContent>
      )}
    </Popover>
  );
}
