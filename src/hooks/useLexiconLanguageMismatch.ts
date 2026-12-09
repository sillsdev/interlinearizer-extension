import type { UseWebViewStateHook } from '@papi/core';
import { logger } from '@papi/frontend';
import { useCallback, useEffect, useState } from 'react';
import type { LexiconRegistry } from '../utils/lexicon-resolvers';

/** The lexicon languages read so far, and the registry they were read through. */
type LexiconLanguagesRead = { registry: LexiconRegistry; languages: readonly string[] };

const NONE: readonly string[] = [];

type LexiconLanguageMismatch = {
  /** The connected lexicon's analysis languages, in the lexicon's order. Empty while unknown. */
  lexiconLanguages: readonly string[];
  /**
   * The connected lexicon's analysis languages, in the lexicon's order, when the project has none
   * of them and the user has not dismissed the notice saying so. Empty otherwise.
   */
  unsharedLanguages: readonly string[];
  /** Dismisses the notice until either the lexicon's languages or the project's change. */
  onDismiss: () => void;
};

/**
 * Tells whether a project shares no analysis language with its connected lexicon. Without a shared
 * language, gloss search, sense pickers, and gloss suggestions have nothing to offer in the
 * project's language. That is a supported configuration, so it is reported and never blocked.
 *
 * The lexicon's languages are read again whenever the connected lexicons change. Tags match only
 * when identical, so `en` and `en-US` are different languages here.
 *
 * @param registry - The lexicons connected for the project.
 * @param projectLanguages - The project's analysis languages. Empty while they are unknown, which
 *   reports no mismatch.
 * @param useWebViewState - Scopes the dismissal to one tab.
 */
export default function useLexiconLanguageMismatch(
  registry: LexiconRegistry,
  projectLanguages: readonly string[],
  useWebViewState: UseWebViewStateHook,
): LexiconLanguageMismatch {
  const [read, setRead] = useState<LexiconLanguagesRead>();

  useEffect(() => {
    let isCurrent = true;
    (async () => {
      try {
        const languages = await registry.listAnalysisLanguages();
        if (isCurrent) setRead({ registry, languages: languages ?? NONE });
      } catch (e) {
        // An unread lexicon reports no mismatch, because guessing one could offer to add languages
        // the project already shares.
        logger.warn("Interlinearizer: could not read the lexicon's analysis languages", e);
      }
    })();
    return () => {
      isCurrent = false;
    };
  }, [registry]);

  // Paired with its registry so a relinked project never shows the previous lexicon's languages.
  const lexiconLanguages = read?.registry === registry ? read.languages : NONE;
  const isMismatch =
    projectLanguages.length > 0 &&
    lexiconLanguages.length > 0 &&
    !lexiconLanguages.some((tag) => projectLanguages.includes(tag));

  /**
   * The pair of language lists the notice was dismissed for. A change to either list raises the
   * notice again, because the user has not seen the mismatch it leaves.
   */
  const [dismissedFor, setDismissedFor] = useWebViewState<string>(
    'dismissedLexiconLanguageMismatch',
    '',
  );
  const mismatchKey = JSON.stringify([lexiconLanguages, projectLanguages]);

  const onDismiss = useCallback(() => setDismissedFor(mismatchKey), [mismatchKey, setDismissedFor]);

  return {
    lexiconLanguages,
    unsharedLanguages: isMismatch && dismissedFor !== mismatchKey ? lexiconLanguages : NONE,
    onDismiss,
  };
}
