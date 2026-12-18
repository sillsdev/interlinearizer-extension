
import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { AssignmentStatus, MorphemeAnalysis, SenseRef, TokenAnalysis } from 'interlinearizer';
import type { ResolvedTokenAnalysis } from '../../utils/suggestion-engine';

type GlossMap = Record<string, string>;
type MockCtxValue = {
  glosses: GlossMap;
  dispatch: (tokenRef: string, surfaceText: string, value: string) => void;
  language: string;
};
const MockCtx = createContext<MockCtxValue>({
  glosses: {},
  dispatch: () => {},
  language: 'und',
});

/**
 * Test-only provider that seeds glosses from `initialAnalysis` and keeps them in local state,
 * forwarding updates to `onGlossChange` without depending on the real AnalysisStore.
 */
export function MockAnalysisProvider({
  children,
  initialAnalysis,
  analysisLanguage,
  onGlossChange,
}: Readonly<{
  children: ReactNode;
  initialAnalysis?: {
    tokenAnalyses: { id: string; gloss?: GlossMap }[];
    tokenAnalysisLinks: {
      analysisId: string;
      status: AssignmentStatus;
      token: { tokenRef: string };
    }[];
  };
  analysisLanguage: string;
  onGlossChange?: (tokenRef: string, value: string) => void;
}>) {
  const byId = new Map((initialAnalysis?.tokenAnalyses ?? []).map((ta) => [ta.id, ta]));
  const seed: GlossMap = (initialAnalysis?.tokenAnalysisLinks ?? [])
    .filter((link) => link.status === 'approved')
    .reduce((acc, link) => {
      const gloss = byId.get(link.analysisId)?.gloss?.[analysisLanguage];
      return gloss === undefined ? acc : { ...acc, [link.token.tokenRef]: gloss };
    }, {});
  const [glosses, setGlosses] = useState<GlossMap>(seed);
  const dispatch = useCallback(
    (tokenRef: string, _surfaceText: string, value: string) => {
      setGlosses((prev) => ({ ...prev, [tokenRef]: value }));
      onGlossChange?.(tokenRef, value);
    },
    [onGlossChange],
  );
  const ctx = useMemo(
    () => ({ glosses, dispatch, language: analysisLanguage }),
    [glosses, dispatch, analysisLanguage],
  );
  return <MockCtx value={ctx}>{children}</MockCtx>;
}

/**
 * Returns the committed gloss for a token, or an empty string if none is set.
 */
export function useGloss(tokenRef: string) {
  return useContext(MockCtx).glosses[tokenRef] ?? '';
}

/** Reports no sense ref in mock context. */
export function useGlossSenseRef(_tokenRef: string): SenseRef | undefined {
  return undefined;
}

/**
 * Returns the dispatch function that updates a token's gloss in mock context.
 */
export function useGlossDispatch() {
  return useContext(MockCtx).dispatch;
}

/** Empty morphemes array returned by {@link useMorphemes} when no breakdown exists. */
const EMPTY_MORPHEMES: readonly MorphemeAnalysis[] = [];

/**
 * Returns the morpheme breakdown for a token. Always returns an empty array in mock context.
 */
export function useMorphemes(_tokenRef: string): readonly MorphemeAnalysis[] {
  return EMPTY_MORPHEMES;
}

/**
 * Returns the BCP 47 analysis language mirroring the `analysisLanguage` prop passed to the mock
 * provider, or `'und'` outside a provider.
 */
export function useAnalysisLanguage(): string {
  return useContext(MockCtx).language;
}

/**
 * Returns a no-op dispatch for writing morpheme breakdowns in mock context.
 */
export function useMorphemeBreakdownDispatch(): (
  tokenRef: string,
  surfaceText: string,
  forms: string[],
  writingSystem: string,
) => void {
  return () => {};
}

/**
 * Returns a no-op dispatch for deleting morpheme breakdowns in mock context.
 */
export function useMorphemeDeleteDispatch(): (tokenRef: string) => void {
  return () => {};
}

/**
 * Reports, once the editor is open, a shared payload whose reset loses nothing, so a breakdown edit
 * takes its unconfirmed path by default. Tests covering the confirm step mock this module member
 * directly.
 */
export function useBreakdownPreview(
  _tokenRef: string,
  isOpen: boolean,
): { solelyOwned: boolean; resetLosesAnnotation: boolean } | undefined {
  return isOpen ? { solelyOwned: false, resetLosesAnnotation: false } : undefined;
}

/** Reports no approved analysis in mock context; tests covering one mock this module member directly. */
export function useApprovedAnalysisId(): string | undefined {
  return undefined;
}

/** Reports no stale breakdown in mock context; tests covering one mock this module member directly. */
export function useStaleMorphemesAnalysisId(): string | undefined {
  return undefined;
}

/** Returns a no-op dispatch for confirming a stale breakdown in mock context. */
export function useConfirmMorphemesDispatch(): (analysisId: string, tokenRef?: string) => void {
  return () => {};
}

/**
 * Returns a no-op dispatch for writing morpheme glosses in mock context.
 */
export function useMorphemeGlossDispatch(): (
  tokenRef: string,
  morphemeId: string,
  value: string,
) => void {
  return () => {};
}

/**
 * No-op stand-in for the real pending-edits reporter. The mock has no provider-level editing
 * accounting, so it simply ignores the flag.
 */
export function useReportGlossEditing(_isEditing: boolean): void {}

/**
 * Returns the merged token analysis in mock context. The mock pool is empty, so it never derives
 * a suggestion — always `undefined`. Suggestion behavior is covered against the real store.
 */
export function useResolvedTokenAnalysis(
  _tokenRef: string,
  _surfaceText: string,
  _enabled?: boolean,
): ResolvedTokenAnalysis | undefined {
  return undefined;
}

/**
 * Returns the cleared-token suggestion preview in mock context. The mock pool is empty, so it never
 * previews a suggestion — always `undefined`. Clearing behavior is covered against the real store.
 */
export function useSuggestionAfterClearing(
  _tokenRef: string,
  _surfaceText: string,
  _enabled: boolean,
): ResolvedTokenAnalysis | undefined {
  return undefined;
}

/** Reads nothing in mock context, whose pool is empty. */
export function useAllSuggestions(_surfaceText: string, _enabled: boolean): void {}

/** Reports no unapproved record in mock context; tests covering one mock this module member directly. */
export function useUnapprovedTokenAnalysis(
  _tokenRef: string,
  _enabled: boolean,
): TokenAnalysis | undefined {
  return undefined;
}

/**
 * What {@link useAnalysisReadOnly} returns. Module state, so `resetMocks` does not clear it: a test
 * that sets it must reset it in `afterEach` via {@link __setMockAnalysisReadOnly}.
 */
let mockReadOnly = false;

/** Test-only setter for what {@link useAnalysisReadOnly} returns. */
export function __setMockAnalysisReadOnly(value: boolean): void {
  mockReadOnly = value;
}

/** Returns whether the analysis renders read-only in mock context; defaults to `false`. */
export function useAnalysisReadOnly(): boolean {
  return mockReadOnly;
}

/**
 * Returns a no-op dispatch for approving an analysis (accept / promote) in mock context.
 */
export function useApproveAnalysisDispatch(): (
  tokenRef: string,
  surfaceText: string,
  analysisId: string,
) => void {
  return () => {};
}
