import { logger } from '@papi/frontend';
import type { SenseRef } from 'interlinearizer';
import type { ResolvedSense, SenseCandidate, SenseQuery } from 'interlinearizer/lexicon';
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { createLexiconRegistry, type LexiconRegistry } from '../utils/lexicon-resolvers';
import { multiStringTextByLanguage } from '../utils/multi-string';
import { createSenseCache, type SenseCache } from '../utils/sense-cache';

/** Answers for a tree with no lexicon above it, where every sense misses. */
const NO_LEXICON_SENSES = createSenseCache(async () => undefined);

const LexiconSensesContext = createContext<SenseCache>(NO_LEXICON_SENSES);

/** The lexicons connected beneath {@link LexiconSensesProvider}, none where there is no provider. */
const LexiconRegistryContext = createContext<LexiconRegistry>(createLexiconRegistry([]));

/**
 * Resolves lexicon senses through `registry` for everything beneath this provider. A new registry
 * starts over with no senses resolved. The registry changes when a project's lexicon is chosen or
 * switched, and when lexicon software arrives or leaves.
 *
 * A sense that a connected lexicon reports edited is resolved again, so an edit made elsewhere
 * shows here without a reload.
 */
export function LexiconSensesProvider({
  registry,
  senses: givenSenses,
  children,
}: Readonly<{
  registry: LexiconRegistry;
  /**
   * A cache over `registry`, which code outside this tree can share so that it reads the answers
   * the tree shows. Absent, the provider keeps a cache of its own.
   */
  senses?: SenseCache;
  children: ReactNode;
}>) {
  const ownSenses = useMemo(() => createSenseCache(registry.resolveSense), [registry]);
  const senses = givenSenses ?? ownSenses;

  useEffect(() => {
    let closed = false;
    const watching = registry.subscribeToEdits((refs) => {
      // The watch may report while it is closing.
      if (!closed) senses.refresh(refs);
    });
    return () => {
      closed = true;
      watching
        .then((unsubscribe) => unsubscribe())
        .catch((e: unknown) => logger.debug('Interlinearizer: a lexicon watch did not close', e));
    };
  }, [registry, senses]);

  return (
    <LexiconRegistryContext.Provider value={registry}>
      <LexiconSensesContext.Provider value={senses}>{children}</LexiconSensesContext.Provider>
    </LexiconRegistryContext.Provider>
  );
}

/** A gloss as it is shown. */
export type DisplayedGloss = Readonly<{
  /** The gloss text, `''` when there is none to show. */
  text: string;
  /** Whether `text` is the gloss of the referenced sense, rather than the analysis's own gloss. */
  fromLexicon: boolean;
}>;

/**
 * The gloss to show in `language` for an analysis that stores `gloss` and carries `senseRef`. That
 * is the stored gloss where there is one, else the gloss of the sense `senseRef` points to, else
 * none.
 *
 * A ref that cannot be resolved shows the same as no ref. That covers an unreachable lexicon, a
 * sense that is gone, and a lexicon that is not connected. The ref itself is never changed.
 *
 * The sense is asked for only while no stored gloss covers it. Its gloss is read as
 * {@link multiStringTextByLanguage} reads it.
 */
export function useDisplayedGloss(
  gloss: string,
  senseRef: SenseRef | undefined,
  language: string,
): DisplayedGloss {
  const sense = useLexiconSense(gloss ? undefined : senseRef);

  if (gloss) return { text: gloss, fromLexicon: false };
  const resolved = multiStringTextByLanguage(sense?.gloss, language);
  return { text: resolved, fromLexicon: resolved !== '' };
}

/** A gloss as it is shown, set beside the lexicon sense its analysis links to. */
export type LinkedGloss = DisplayedGloss &
  Readonly<{
    /** The linked sense's gloss in the language asked for, `''` when there is none. */
    senseGloss: string;
    /**
     * Whether the analysis's own gloss and the sense's gloss are both present and say different
     * things. Not an error: a typed gloss takes precedence over the sense.
     */
    differs: boolean;
    /**
     * Whether a connected lexicon has answered for the ref, with a sense or with none. False with
     * no ref, for a ref no connected lexicon answers for, and while the look-up is pending or
     * failed.
     */
    lexiconAnswered: boolean;
    /** Whether a connected lexicon has answered for the ref with a sense. */
    senseFound: boolean;
  }>;

/**
 * The gloss to show in `language` for an analysis that stores `gloss` and carries `senseRef`, along
 * with the sense's own gloss.
 *
 * The stored gloss is shown when present; otherwise the sense's gloss is shown. The sense's gloss
 * is returned even where a stored gloss takes precedence, so that the two glosses can be compared.
 * It is read as {@link multiStringTextByLanguage} reads it, since a lexicon keys glosses by its own
 * writing systems rather than by the project's tag.
 */
export function useLinkedGloss(
  gloss: string,
  senseRef: SenseRef | undefined,
  language: string,
): LinkedGloss {
  const sense = useLexiconSense(senseRef);
  const senses = useContext(LexiconSensesContext);
  const registry = useContext(LexiconRegistryContext);
  const answered = useSyncExternalStore(senses.subscribe, () =>
    senseRef ? senses.hasAnswer(senseRef) : false,
  );
  const lexiconAnswered = senseRef !== undefined && !registry.isForeign(senseRef) && answered;
  const senseGloss = multiStringTextByLanguage(sense?.gloss, language);
  const senseFound = sense !== undefined;

  if (gloss)
    return {
      text: gloss,
      fromLexicon: false,
      senseGloss,
      differs: senseGloss !== '' && senseGloss.trim() !== gloss.trim(),
      lexiconAnswered,
      senseFound,
    };
  return {
    text: senseGloss,
    fromLexicon: senseGloss !== '',
    senseGloss,
    differs: false,
    lexiconAnswered,
    senseFound,
  };
}

/**
 * Searches the connected lexicon for the senses a query matches.
 *
 * @returns The search, bound to the first connected lexicon that can search; `undefined` when none
 *   can. The function keeps its identity while that lexicon stays the same.
 */
export function useLexiconSearch(): ((query: SenseQuery) => Promise<SenseCandidate[]>) | undefined {
  const resolver = useContext(LexiconRegistryContext).resolverWith('search');
  return useMemo(
    () => (resolver ? (query: SenseQuery) => resolver.searchSenses(query) : undefined),
    [resolver],
  );
}

/**
 * Lists every sense of the entry that a sense belongs to, through the lexicon that minted the
 * sense's ref. The function keeps its identity while the connected lexicons stay the same.
 */
export function useEntrySenses(): (ref: SenseRef) => Promise<SenseCandidate[] | undefined> {
  return useContext(LexiconRegistryContext).listEntrySenses;
}

/** Asks for the sense `senseRef` points to, and reads it once it arrives. */
function useLexiconSense(senseRef: SenseRef | undefined): ResolvedSense | undefined {
  const senses = useContext(LexiconSensesContext);

  useEffect(() => {
    if (senseRef) senses.request(senseRef);
  }, [senses, senseRef]);

  return useSyncExternalStore(senses.subscribe, () =>
    senseRef ? senses.peek(senseRef) : undefined,
  );
}
