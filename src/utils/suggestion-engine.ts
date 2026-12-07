/**
 * Pure suggestion-engine core: builds the analysis pool, ranks competing payloads, and derives
 * per-token suggestions. Everything here is a pure function over plain data, so the engine is
 * trivially testable; the memoized selectors that feed it live in `analysis-selectors.ts`.
 *
 * The engine's own suggestions are derived on read and never persisted. The pool is the set of
 * approved analyses in the current draft; a token's persisted non-approved analyses, such as an
 * import's unreviewed records, rank ahead of it.
 */

import type { AssignmentStatus, TokenAnalysis } from 'interlinearizer';
import { normalizeSurfaceForm } from './analysis-identity';

/**
 * Shared empty candidate list returned for every non-homograph match, so the common case never
 * allocates a throwaway array.
 */
const NO_CANDIDATES: readonly TokenAnalysis[] = [];

/** One distinct approved payload in the pool together with how many tokens currently approve it. */
export interface PoolEntry {
  /** The shared approved payload. */
  analysis: TokenAnalysis;
  /** Number of tokens whose approved link points at this payload — its approval frequency. */
  frequency: number;
}

/**
 * The analysis pool indexed for matching: normalized surface form → the distinct approved payloads
 * sharing that form. Each bucket is pre-ranked best-first at build time and never re-sorted per
 * token, so its head is the suggested pick. A single-element bucket is the common case; multiple
 * entries mean a homograph.
 */
export type PoolIndex = ReadonlyMap<string, readonly PoolEntry[]>;

/** What one token is offered: a best pick and the ranked alternatives behind it. */
export interface TokenSuggestion {
  /** The top-ranked payload. */
  suggested: TokenAnalysis;
  /** The remaining payloads, in rank order — the alternatives a reviewer can promote instead. */
  candidates: readonly TokenAnalysis[];
}

/**
 * The merged per-token read the renderer consumes: the token's approved decision when one exists,
 * otherwise what it is offered. The selector producing this yields `undefined`, not modeled here,
 * when the token has neither.
 */
export type ResolvedTokenAnalysis =
  | {
      /** The token has a human-confirmed analysis, canonical for rendering. */
      status: 'approved';
      /** The approved payload. */
      analysis: TokenAnalysis;
      /** What the token is offered, which can include its approved payload; `undefined` for nothing. */
      alternatives?: TokenSuggestion;
    }
  | ({
      /** The token has no approved analysis and is offered one. */
      status: 'suggested';
    } & TokenSuggestion);

/**
 * Orders two competing pool entries best-first, breaking a frequency tie by the lower analysis id.
 * That tiebreak is deterministic and content-independent, so the elected suggestion never flickers
 * between equally-frequent homographs as unrelated edits reorder the pool.
 *
 * @returns A negative number when `a` ranks first, positive when `b` ranks first.
 */
function comparePoolEntries(a: PoolEntry, b: PoolEntry): number {
  if (a.frequency !== b.frequency) return b.frequency - a.frequency;
  return a.analysis.id < b.analysis.id ? -1 : 1;
}

/**
 * Groups the approved analyses into the {@link PoolIndex} used for matching, filing each distinct
 * payload under the normalized form of its surface text along with its approval frequency.
 *
 * Because the write path dedupes identical analyses and only shares a payload across tokens with
 * the same normalized surface form, every token under one key truly competes for the same word — so
 * two entries under one key are genuine homographs, never accidental near-duplicates.
 *
 * Keying on the normalized surface form alone, rather than also the writing system, is correct for
 * v1: the pool is a single source project whose word tokens share one writing system, and NFC keeps
 * different scripts on distinct code points, so equal normalized forms already imply the same
 * writing system.
 */
export function buildPoolIndex(
  analysisById: ReadonlyMap<string, TokenAnalysis>,
  approvedCountByAnalysisId: ReadonlyMap<string, number>,
): PoolIndex {
  const index = new Map<string, PoolEntry[]>();
  approvedCountByAnalysisId.forEach((frequency, analysisId) => {
    const analysis = analysisById.get(analysisId);
    /* v8 ignore next -- every approved id resolves in analysisById, so a missing payload is unreachable */
    if (!analysis) return;
    const key = normalizeSurfaceForm(analysis.surfaceText);
    const bucket = index.get(key);
    if (bucket) bucket.push({ analysis, frequency });
    else index.set(key, [{ analysis, frequency }]);
  });
  // Pre-rank each bucket best-first once here, at pool-build time (a memoized selector recomputes
  // the pool only on approved writes), so per-token derives read the head without re-sorting.
  index.forEach((bucket) => bucket.sort(comparePoolEntries));
  return index;
}

/**
 * Derives one token's suggestion from the pool by matching on its normalized surface form, or
 * `undefined` when nothing matches. Callers are responsible for only asking about tokens that have
 * no approved analysis, since an approved token reads its decision rather than a suggestion.
 *
 * @param poolIndex - The pool to match against, already ranked best-first at build time.
 * @param surfaceText - The token's raw surface text; normalized here before lookup, so callers pass
 *   it verbatim.
 * @param excludeAnalysisId - An approved payload to discount by one approval before ranking,
 *   previewing the suggestion this token would fall back to if its own approval were removed. Used
 *   the instant an approved gloss is cleared, before the empty value commits, so the preview
 *   matches the pool the committed deletion will produce rather than the approved payload's mere
 *   alternatives.
 */
export function deriveTokenSuggestion(
  poolIndex: PoolIndex,
  surfaceText: string,
  excludeAnalysisId?: string,
): TokenSuggestion | undefined {
  const entries = poolIndex.get(normalizeSurfaceForm(surfaceText));
  if (!entries) return undefined;
  // Common path: the bucket arrives already ranked best-first, so read it as-is. When discounting
  // this token's own approval, drop that payload's one approval (removing it when this was its
  // last) and re-rank the remainder before reading the head.
  const ranked =
    excludeAnalysisId === undefined
      ? entries
      : entries
          .map((entry) =>
            entry.analysis.id === excludeAnalysisId
              ? { analysis: entry.analysis, frequency: entry.frequency - 1 }
              : entry,
          )
          .filter((entry) => entry.frequency > 0)
          .sort(comparePoolEntries);
  if (ranked.length === 0) return undefined;
  // The head is the suggested pick and the tail are the candidates — no per-call re-sort on the
  // common path. A non-homograph bucket (the common case) has a single entry, so reuse one shared
  // empty array instead of allocating a throwaway `[]` per call.
  return {
    suggested: ranked[0].analysis,
    candidates: ranked.length > 1 ? ranked.slice(1).map((e) => e.analysis) : NO_CANDIDATES,
  };
}

/**
 * Ranks a token's persisted non-approved analyses, given best-first, ahead of the pool's offer for
 * its surface form, listing a payload found in both once, at its persisted rank.
 *
 * @returns `undefined` when neither offers anything.
 */
export function withPendingAnalyses(
  pending: readonly TokenAnalysis[],
  pool: TokenSuggestion | undefined,
): TokenSuggestion | undefined {
  if (pending.length === 0) return pool;
  const pendingIds = new Set(pending.map((analysis) => analysis.id));
  const ranked = pool
    ? [...pending, ...[pool.suggested, ...pool.candidates].filter((a) => !pendingIds.has(a.id))]
    : pending;
  return {
    suggested: ranked[0],
    candidates: ranked.length > 1 ? ranked.slice(1) : NO_CANDIDATES,
  };
}

/**
 * Leaves the `excluded` payloads out of an offer, the best remaining candidate taking over from an
 * excluded pick.
 *
 * @returns `undefined` when nothing is left to offer.
 */
export function withoutAnalyses(
  offer: TokenSuggestion | undefined,
  excluded: ReadonlySet<string> | undefined,
): TokenSuggestion | undefined {
  if (!offer || !excluded) return offer;
  const ranked = [offer.suggested, ...offer.candidates].filter((a) => !excluded.has(a.id));
  if (ranked.length === 0) return undefined;
  return {
    suggested: ranked[0],
    candidates: ranked.length > 1 ? ranked.slice(1) : NO_CANDIDATES,
  };
}

/** One renderable suggestion entry: a matching payload reduced to what the gloss UI shows of it. */
export interface GlossedSuggestionEntry {
  /** The matching payload's id — the approve/promote target and the React key. */
  id: string;
  /** The payload's gloss in the active analysis language; never blank. */
  gloss: string;
  /**
   * How the row is offered: `'suggested'` for the engine's pick on an un-approved token (the
   * "accept" row), or `'candidate'` for a promotable alternative. Carried on the entry rather than
   * re-derived from row position, so dropping a blank-in-language pick can never leave a candidate
   * masquerading as the accept row.
   */
  status: Extract<AssignmentStatus, 'suggested' | 'candidate'>;
  /**
   * The payload's morpheme forms, rendered beside the gloss as context for the choice and to tell
   * this row from another sharing its gloss. Absent when the payload has no morphological
   * breakdown.
   */
  breakdown?: string;
  /** Whether `breakdown` was split from a different spelling. Absent with no breakdown. */
  breakdownStale?: boolean;
}

/** `undefined` when the payload has no morphological breakdown, so there are no forms to show. */
function breakdownOf(analysis: TokenAnalysis): string | undefined {
  const { morphemes } = analysis;
  if (!morphemes || morphemes.length === 0) return undefined;
  return morphemes.map((morpheme) => morpheme.form).join(' ');
}

/**
 * How many of a token's {@link glossedSuggestionEntries} its chip reads before it is focused, to
 * fill its placeholder and to decide whether to offer the rest.
 */
export const GLOSSED_SHOWN_UNFOCUSED = 2;

/**
 * Flattens the merged per-token read into the entries the gloss UI renders, in rank order, keeping
 * only those with a non-blank gloss in the active language.
 *
 * Single home of suggestion-presentation policy, so every surface offers the same rows rather than
 * re-deriving any of it from row position; {@link GlossedSuggestionEntry} documents what each row
 * carries. At most one entry is `'suggested'`, and often none (an approved token offers only
 * promotions), so read `status` rather than assuming the first row is the accept row.
 *
 * Status is assigned _after_ blank picks are dropped. So when the engine's top pick has no gloss in
 * the active language, the next-ranked glossed match becomes the accept row rather than the whole
 * suggestion vanishing. An approved token's own payload is excluded from its promote list, leaving
 * only genuine alternatives.
 */
export function glossedSuggestionEntries(
  resolved: ResolvedTokenAnalysis | undefined,
  analysisLanguage: string,
): GlossedSuggestionEntry[] {
  if (!resolved) return [];
  let ranked: readonly TokenAnalysis[];
  if (resolved.status === 'suggested') {
    ranked = [resolved.suggested, ...resolved.candidates];
  } else {
    const { alternatives } = resolved;
    if (!alternatives) return [];
    ranked = [alternatives.suggested, ...alternatives.candidates].filter(
      (a) => a.id !== resolved.analysis.id,
    );
  }
  const glossed = ranked
    .map((analysis) => ({
      id: analysis.id,
      gloss: analysis.gloss?.[analysisLanguage] ?? '',
      breakdown: breakdownOf(analysis),
      breakdownStale: analysis.morphemesStale,
    }))
    .filter((entry) => entry.gloss !== '');
  const hasAccept = resolved.status === 'suggested';
  return glossed.map((entry, index) => ({
    id: entry.id,
    gloss: entry.gloss,
    status: hasAccept && index === 0 ? 'suggested' : 'candidate',
    ...(entry.breakdown === undefined ? {} : { breakdown: entry.breakdown }),
    ...(entry.breakdown !== undefined && entry.breakdownStale ? { breakdownStale: true } : {}),
  }));
}

/**
 * Equality predicate for two {@link ResolvedTokenAnalysis} results, for use as a selector's
 * `equalityFn` so a per-token subscription stays referentially stable across unrelated store
 * changes.
 *
 * The selector freshly allocates its wrapper object — and, on the suggested branch, a fresh
 * candidates array — on every call, so a default `Object.is` comparison would re-render every
 * visible suggested token on any store change. Comparing the payloads by reference instead is both
 * correct and cheap, because the pool only ever re-files the same reference-stable store objects:
 * the result is equal whenever the rendered suggestion is unchanged, even when an incidental edit
 * elsewhere rebuilt the pool index around those same payloads.
 */
export function resolvedTokenAnalysisEqual(
  a: ResolvedTokenAnalysis | undefined,
  b: ResolvedTokenAnalysis | undefined,
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  if (a.status === 'approved' && b.status === 'approved') {
    if (a.analysis !== b.analysis) return false;
    const ap = a.alternatives;
    const bp = b.alternatives;
    if (ap === bp) return true;
    if (!ap || !bp) return false;
    return (
      ap.suggested === bp.suggested &&
      ap.candidates.length === bp.candidates.length &&
      ap.candidates.every((c, i) => c === bp.candidates[i])
    );
  }
  if (a.status === 'suggested' && b.status === 'suggested') {
    return (
      a.suggested === b.suggested &&
      a.candidates.length === b.candidates.length &&
      a.candidates.every((candidate, i) => candidate === b.candidates[i])
    );
  }
  // One is approved and the other suggested — different renders.
  return false;
}
