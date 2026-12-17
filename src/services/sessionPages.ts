import type {
  DraftEnvelope,
  MultiString,
  PhraseAnalysisLink,
  ReadonlyBook,
  ReadonlySegment,
  ReadonlyToken,
  SegmentAnalysis,
  SegmentAnalysisLink,
  SenseRef,
  TokenAnalysis,
  TokenAnalysisLink,
} from 'interlinearizer';
import { isDraftRepository, type AnalysisRepository } from '../types/analysis-repository';
import type { AppliedChange } from './analysisChanges';
import type {
  ReviewJump,
  ReviewSegment,
  ReviewTarget,
  BookOutline,
  PhraseSpanToken,
  PoolBuckets,
  PoolRead,
  SegmentPage,
  StaleGlossPlace,
  StalePhrasePlace,
  StaleSummary,
} from '../types/segment-pages';
import { isWordToken } from '../types/type-guards';
import { envelopeOf } from '../types/draft-envelope';
import { normalizeSurfaceForm } from '../utils/analysis-identity';
import { bookIndexesOf } from '../utils/book-indexes';
import { buildBookOutline } from '../utils/book-outline';
import { adjacentSegmentAmong } from '../utils/page-indexes';
import { outlineBoundaries } from '../utils/segmentation';
import { touched } from '../utils/change-set';
import { senseRefKey } from '../utils/sense-ref-key';
import {
  orphanedCardCountAt,
  placedAmong,
  placedIdsIn,
  placeStaleFreeTranslations,
  type PlacedStaleFreeTranslations,
} from '../utils/stale-free-translations';
import { buildPoolIndex, GLOSSED_SHOWN_UNFOCUSED } from '../utils/suggestion-engine';

/**
 * Reads the pool bucket of each of the normalized `forms`.
 *
 * @throws Whatever the repository's lookups throw.
 */
export async function readPoolBuckets(
  repository: AnalysisRepository,
  forms: readonly string[],
): Promise<PoolRead> {
  const analyses = await repository.findTokenAnalysesByForm([...forms]);
  const analysisById = new Map(analyses.map((analysis) => [analysis.id, analysis]));
  const counts = new Map(Object.entries(await repository.countApprovals([...analysisById.keys()])));
  const index = buildPoolIndex(analysisById, counts);

  const poolBuckets: Record<string, { analysisId: string; frequency: number }[]> = {};
  const poolAnalyses: TokenAnalysis[] = [];
  forms.forEach((form) => {
    const bucket = index.get(form) ?? [];
    poolBuckets[form] = bucket.map(({ analysis, frequency }) => {
      poolAnalyses.push(analysis);
      return { analysisId: analysis.id, frequency };
    });
  });
  return { poolBuckets, poolAnalyses };
}

/**
 * The pool payloads that `tokens` offer before any is focused. Each word token offers its bucket in
 * rank order, less the payloads it rejected or approved, up to {@link GLOSSED_SHOWN_UNFOCUSED} with
 * a gloss in `analysisLanguage`. The rest of a bucket is read once its token is focused.
 */
function offeredUnfocused(
  tokens: readonly ReadonlyToken[],
  links: readonly TokenAnalysisLink[],
  poolBuckets: PoolBuckets,
  poolAnalyses: readonly TokenAnalysis[],
  analysisLanguage: string,
): TokenAnalysis[] {
  const byId = new Map(poolAnalyses.map((analysis) => [analysis.id, analysis]));
  const passedOver = new Map<string, Set<string>>();
  links.forEach(({ analysisId, status, token: { tokenRef } }) => {
    if (status !== 'approved' && status !== 'rejected') return;
    const ids = passedOver.get(tokenRef) ?? new Set();
    passedOver.set(tokenRef, ids.add(analysisId));
  });
  const offered = new Set<TokenAnalysis>();
  tokens.filter(isWordToken).forEach(({ ref, surfaceText }) => {
    const skipped = passedOver.get(ref);
    let glossed = 0;
    poolBuckets[normalizeSurfaceForm(surfaceText)].every(({ analysisId }) => {
      const analysis = byId.get(analysisId);
      /* v8 ignore next -- the pool read brings the payload of every entry of its buckets */
      if (!analysis) return true;
      if (skipped?.has(analysisId)) return true;
      offered.add(analysis);
      if (analysis.gloss?.[analysisLanguage]) glossed += 1;
      return glossed < GLOSSED_SHOWN_UNFOCUSED;
    });
  });
  return [...offered];
}

/** `records` with each id once, the first of each kept. */
function uniqueById<T extends { id: string }>(records: readonly T[]): T[] {
  return [...new Map(records.toReversed().map((record) => [record.id, record])).values()];
}

const NOTHING_PLACED: PlacedStaleFreeTranslations = {
  bySegment: new Map(),
  orphanedAfter: new Map(),
  orphanedAhead: [],
};

/** The book's stale free translations, placed, with the links and payloads they were read from. */
type StalePlacement = {
  placed: PlacedStaleFreeTranslations;
  links: SegmentAnalysisLink[];
  payloads: SegmentAnalysis[];
};

/**
 * Places the stale free translations of `book` as the view does, reading the book's stale segment
 * links from `repository` unless given them. A stale link whose payload is not stored is passed
 * over.
 *
 * @throws Whatever the repository's lookups throw.
 */
async function readStalePlacement(
  repository: AnalysisRepository,
  book: ReadonlyBook,
  segmentAnalysisLinks?: SegmentAnalysisLink[],
): Promise<StalePlacement> {
  const staleLinks =
    segmentAnalysisLinks ??
    (await repository.findLinksInBooks([book.bookRef], ['stale'])).segmentAnalysisLinks;
  const payloads = await repository.getSegmentAnalyses(
    staleLinks.map(({ analysisId }) => analysisId),
  );
  const stored = new Set(payloads.map(({ id }) => id));
  const links = staleLinks.filter(({ analysisId }) => stored.has(analysisId));
  // Placing walks the whole book; a book holding no stale translation skips the walk.
  if (links.length === 0) return { placed: NOTHING_PLACED, links, payloads };
  const stale = links.map(({ id, analysisId, segmentId }) => ({
    linkId: id,
    analysisId,
    segmentId,
    text: '',
  }));
  return { placed: placeStaleFreeTranslations(stale, book), links, payloads };
}

/** A book's stale analyses, summarized, with its stale free translations placed. */
type StaleRead = { summary: StaleSummary; placed: PlacedStaleFreeTranslations };

/**
 * Reads the stale analyses that `book` holds. A stale link whose payload is not stored is passed
 * over.
 *
 * @throws Whatever the repository's lookups throw.
 */
async function readStale(repository: AnalysisRepository, book: ReadonlyBook): Promise<StaleRead> {
  const { tokenAnalysisLinks, phraseAnalysisLinks, segmentAnalysisLinks } =
    await repository.findLinksInBooks([book.bookRef], ['stale']);
  const stored = new Set(
    (await repository.getTokenAnalyses(tokenAnalysisLinks.map(({ analysisId }) => analysisId))).map(
      ({ id }) => id,
    ),
  );
  const storedPhrases = new Set(
    (
      await repository.getPhraseAnalyses(phraseAnalysisLinks.map(({ analysisId }) => analysisId))
    ).map(({ id }) => id),
  );
  const places = new Map<string, StaleGlossPlace>();
  tokenAnalysisLinks.forEach(({ analysisId, token: { tokenRef } }) => {
    if (stored.has(analysisId))
      places.set(JSON.stringify([analysisId, tokenRef]), { analysisId, tokenRef });
  });
  const { tokenDocOrder } = bookIndexesOf(book.segments);
  const orderOf = ({ tokenRef }: { tokenRef: string }) =>
    tokenDocOrder.get(tokenRef) ?? Number.MAX_SAFE_INTEGER;
  const phrases = phraseAnalysisLinks
    .filter(({ analysisId }) => storedPhrases.has(analysisId))
    .map(({ id, tokens }): StalePhrasePlace => {
      const [first] = tokens.toSorted((a, b) => orderOf(a) - orderOf(b));
      return { linkId: id, tokenRef: first.tokenRef };
    });
  const { placed } = await readStalePlacement(repository, book, segmentAnalysisLinks);
  const { bySegment, orphanedAfter, orphanedAhead } = placed;
  return {
    summary: {
      glosses: [...places.values()].sort((a, b) => orderOf(a) - orderOf(b)),
      phrases: phrases.sort((a, b) => orderOf(a) - orderOf(b)),
      freeTranslations: book.segments.flatMap(({ id: segmentId }, index) =>
        [
          ...(index === 0 ? orphanedAhead : []),
          ...(bySegment.get(segmentId) ?? []),
          ...(orphanedAfter.get(segmentId) ?? []),
        ].map(({ analysisId }) => ({ analysisId, segmentId })),
      ),
    },
    placed,
  };
}

/** For each of `links`, by id, the word tokens of the link that `book` holds, with where each sits. */
function spansOf(
  book: ReadonlyBook,
  links: readonly PhraseAnalysisLink[],
): Record<string, readonly PhraseSpanToken[]> {
  const { wordTokenByRef, tokenSegmentMap, tokenDocOrder, gapTextByWordRef } = bookIndexesOf(
    book.segments,
  );
  return Object.fromEntries(
    links.map(({ id, tokens }) => [
      id,
      tokens.flatMap(({ tokenRef }): PhraseSpanToken[] => {
        const token = wordTokenByRef.get(tokenRef);
        const segmentId = tokenSegmentMap.get(tokenRef);
        const docOrder = tokenDocOrder.get(tokenRef);
        if (!token || segmentId === undefined || docOrder === undefined) return [];
        const gapText = gapTextByWordRef.get(tokenRef);
        return [{ token, segmentId, docOrder, ...(gapText !== undefined && { gapText }) }];
      }),
    ]),
  );
}

/**
 * The refs of the tokens of `book` where the view shows a stale gloss, the ids of the segments
 * holding them, and the ids of the segments where it shows a stale free translation.
 */
function staleSegmentsOf(
  book: ReadonlyBook,
  summary: StaleSummary,
): {
  glossTokens: ReadonlySet<string>;
  glossSegments: ReadonlySet<string | undefined>;
  translationSegments: ReadonlySet<string>;
} {
  const { tokenSegmentMap, tokenDocOrder } = bookIndexesOf(book.segments);
  const glossTokens = new Set(
    [
      ...summary.glosses,
      ...summary.phrases.filter(({ tokenRef }) => tokenDocOrder.has(tokenRef)),
    ].map(({ tokenRef }) => tokenRef),
  );
  return {
    glossTokens,
    glossSegments: new Set([...glossTokens].map((tokenRef) => tokenSegmentMap.get(tokenRef))),
    translationSegments: new Set(summary.freeTranslations.map(({ segmentId }) => segmentId)),
  };
}

/** The approved links of `book`, and the payloads they name. */
async function readApproved(repository: AnalysisRepository, book: ReadonlyBook) {
  const { tokenAnalysisLinks, phraseAnalysisLinks } = await repository.findLinksInBooks(
    [book.bookRef],
    ['approved'],
  );
  const idsOf = (links: readonly { analysisId: string }[]) => [
    ...new Set(links.map(({ analysisId }) => analysisId)),
  ];
  return {
    tokenAnalysisLinks,
    phraseAnalysisLinks,
    tokenAnalyses: await repository.getTokenAnalyses(idsOf(tokenAnalysisLinks)),
    phraseAnalyses: await repository.getPhraseAnalyses(idsOf(phraseAnalysisLinks)),
  };
}

/**
 * Lists once each the senses named by approved analyses in `book` that store no gloss in
 * `analysisLanguage`. The view shows such an analysis's gloss only where its sense has one in that
 * language.
 *
 * @throws Whatever the repository's lookups throw.
 */
export async function readSenseRefsToReview(
  repository: AnalysisRepository,
  book: ReadonlyBook,
  analysisLanguage: string,
): Promise<SenseRef[]> {
  const { tokenAnalyses, phraseAnalyses } = await readApproved(repository, book);
  const senseRefs = [
    ...tokenAnalyses.map(({ gloss, glossSenseRef }) => ({ gloss, senseRef: glossSenseRef })),
    ...phraseAnalyses,
  ].flatMap(({ gloss, senseRef }) => (senseRef && !gloss?.[analysisLanguage] ? [senseRef] : []));
  return [...new Map(senseRefs.map((senseRef) => [senseRefKey(senseRef), senseRef])).values()];
}

/**
 * Lists the segments of `book` that need review, in document order. A segment needs review when one
 * of its word tokens has no approved analysis glossed in `analysisLanguage`, or when the view shows
 * a stale analysis in the segment.
 *
 * A word's approved analysis is its own token analysis or a phrase that holds the word. An approved
 * analysis with no gloss stored in `analysisLanguage` counts as glossed when it names a sense among
 * `glossedSenseRefs`, the senses whose gloss the view shows in that language. An approval counts
 * only where its payload is stored, as the view counts it.
 *
 * @throws Whatever the repository's lookups throw.
 */
export async function readSegmentsToReview(
  repository: AnalysisRepository,
  book: ReadonlyBook,
  analysisLanguage: string,
  glossedSenseRefs: readonly SenseRef[],
): Promise<ReviewSegment[]> {
  const { tokenAnalysisLinks, phraseAnalysisLinks, tokenAnalyses, phraseAnalyses } =
    await readApproved(repository, book);
  const glossedSenses = new Set(glossedSenseRefs.map(senseRefKey));
  const isGlossed = (gloss: MultiString | undefined, senseRef: SenseRef | undefined) =>
    !!gloss?.[analysisLanguage] || (!!senseRef && glossedSenses.has(senseRefKey(senseRef)));
  const glossedTokenAnalyses = new Set(
    tokenAnalyses
      .filter(({ gloss, glossSenseRef }) => isGlossed(gloss, glossSenseRef))
      .map(({ id }) => id),
  );
  const glossedPhrases = new Set(
    phraseAnalyses.filter(({ gloss, senseRef }) => isGlossed(gloss, senseRef)).map(({ id }) => id),
  );
  const approved = new Set([
    ...tokenAnalysisLinks
      .filter(({ analysisId }) => glossedTokenAnalyses.has(analysisId))
      .map(({ token: { tokenRef } }) => tokenRef),
    ...phraseAnalysisLinks
      .filter(({ analysisId }) => glossedPhrases.has(analysisId))
      .flatMap(({ tokens }) => tokens.map(({ tokenRef }) => tokenRef)),
  ]);
  const { glossTokens, glossSegments, translationSegments } = staleSegmentsOf(
    book,
    (await readStale(repository, book)).summary,
  );
  return book.segments.flatMap(({ id, tokens }): ReviewSegment[] => {
    const unapproved = tokens.find((token) => isWordToken(token) && !approved.has(token.ref));
    if (unapproved) return [{ segmentId: id, tokenRef: unapproved.ref }];
    // A stale link keeps the ref of a removed token; after a text edit, punctuation can hold that ref.
    const stale = tokens.find((token) => isWordToken(token) && glossTokens.has(token.ref));
    if (stale) return [{ segmentId: id, tokenRef: stale.ref }];
    if (glossSegments.has(id)) return [{ segmentId: id }];
    if (translationSegments.has(id)) return [{ segmentId: id, staleFreeTranslationOnly: true }];
    return [];
  });
}

/**
 * Finds the nearest segment of `book` that needs review, searching from the reader's place in the
 * direction that `jump` gives, without wrapping around. A segment needs review when it shows a
 * stale analysis. It also needs review when one of its words has no approved token or phrase
 * analysis glossed in `analysisLanguage`. An analysis counts as glossed when it names a sense among
 * `glossedSenseRefs`, the senses whose gloss the view shows in that language.
 *
 * @returns Where the jump lands, or `undefined` when no segment needs review that way.
 * @throws Whatever the repository's lookups throw.
 */
export async function readSegmentToReview(
  repository: AnalysisRepository,
  book: ReadonlyBook,
  analysisLanguage: string,
  glossedSenseRefs: readonly SenseRef[],
  jump: ReviewJump,
): Promise<ReviewTarget | undefined> {
  const needing = new Map(
    (await readSegmentsToReview(repository, book, analysisLanguage, glossedSenseRefs)).map(
      ({ segmentId, ...found }) => [segmentId, found],
    ),
  );
  const segment = adjacentSegmentAmong(
    buildBookOutline(book, book.segments).segments,
    [...needing.keys()],
    jump.direction,
    jump.focusedTokenRef,
    jump.scrRef,
    jump.landedSegmentId,
  );
  return segment && { segment, ...needing.get(segment.id) };
}

/**
 * Outlines a book, counting the orphaned free-translation cards that the view shows beside each
 * segment and flagging the segments where it shows a stale analysis. Each count takes in the cards
 * after its segment; the first also takes in those ahead of it. The outline also says what the
 * book's boundary controls need to know of the draft's boundaries.
 *
 * @param repository - The draft whose stale analyses are counted and flagged.
 * @param book - The book, segmented by the draft's boundaries.
 * @param verseBook - The same book, one segment per verse.
 * @throws Whatever the repository's lookups throw.
 */
export async function readBookOutline(
  repository: AnalysisRepository,
  book: ReadonlyBook,
  verseBook: ReadonlyBook,
): Promise<BookOutline> {
  const { summary, placed } = await readStale(repository, book);
  const { glossSegments, translationSegments } = staleSegmentsOf(book, summary);
  const outline = buildBookOutline(book, book.segments);
  return {
    ...outline,
    boundaries: outlineBoundaries(verseBook, (await repository.getScope()).segmentation),
    segments: outline.segments.map((segment, index) => {
      const orphanedCardCount = orphanedCardCountAt(placed, segment.id, index);
      return {
        ...segment,
        ...(orphanedCardCount > 0 && { orphanedCardCount }),
        ...(glossSegments.has(segment.id) && { hasStaleGloss: true }),
        ...(translationSegments.has(segment.id) && { hasStaleFreeTranslation: true }),
      };
    }),
  };
}

/**
 * Reads the draft's envelope: the draft without its analysis or boundaries. When the draft lists no
 * analysis language, the envelope lists `analysisLanguage`. A repository with no draft reads as
 * saved.
 *
 * @throws Whatever the repository's lookups throw.
 */
export async function readDraftEnvelope(
  repository: AnalysisRepository,
  analysisLanguage: string,
): Promise<DraftEnvelope> {
  const envelope = envelopeOf(
    await repository.getScope(),
    isDraftRepository(repository) && (await repository.getDraftState()).dirty,
  );
  return envelope.analysisLanguages.length > 0
    ? envelope
    : { ...envelope, analysisLanguages: [analysisLanguage] };
}

/**
 * Summarizes the stale analyses that `book` holds. A stale link whose payload is not stored is
 * passed over.
 *
 * @param repository - The draft whose stale analyses are summarized.
 * @param book - The book, segmented by the draft's boundaries.
 * @throws Whatever the repository's lookups throw.
 */
export async function readStaleSummary(
  repository: AnalysisRepository,
  book: ReadonlyBook,
): Promise<StaleSummary> {
  return (await readStale(repository, book)).summary;
}

/**
 * Serves a run of a book's segments with the analysis that the draft holds for them. Of each pool
 * bucket, it sends only the payloads that a token offers before it is focused.
 *
 * @param repository - The draft whose analysis is served.
 * @param book - The book, segmented by the draft's boundaries.
 * @param start - Outline index of the first segment served.
 * @param end - Outline index just past the last segment served.
 * @param analysisLanguage - BCP 47 tag of the language whose glosses decide which pool payloads a
 *   token offers.
 * @throws Whatever the repository's lookups throw.
 */
export async function readSegmentPage(
  repository: AnalysisRepository,
  book: ReadonlyBook,
  start: number,
  end: number,
  analysisLanguage: string,
): Promise<SegmentPage<ReadonlySegment>> {
  const from = Math.max(0, start);
  const segments = book.segments.slice(from, Math.max(from, end));
  const tokens = segments.flatMap((segment) => segment.tokens);
  const { tokenAnalysisLinks, phraseAnalysisLinks } = await repository.findLinksByToken(
    tokens.map(({ ref }) => ref),
  );
  const segmentAnalysisLinks = await repository.findLinksBySegment(segments.map(({ id }) => id));
  const { poolBuckets, poolAnalyses } = await readPoolBuckets(repository, [
    ...new Set(tokens.filter(isWordToken).map((token) => normalizeSurfaceForm(token.surfaceText))),
  ]);
  const linked = await repository.getTokenAnalyses([
    ...new Set(tokenAnalysisLinks.map(({ analysisId }) => analysisId)),
  ]);
  const phraseAnalyses = await repository.getPhraseAnalyses([
    ...new Set(phraseAnalysisLinks.map(({ analysisId }) => analysisId)),
  ]);
  const segmentAnalyses = await repository.getSegmentAnalyses([
    ...new Set(segmentAnalysisLinks.map(({ analysisId }) => analysisId)),
  ]);
  const placement = await readStalePlacement(repository, book);
  const segmentIds = segments.map(({ id }) => id);
  const staleFreeTranslations = placedAmong(
    placement.placed,
    segmentIds,
    from === 0,
    ({ linkId }) => linkId,
  );
  const placedLinkIds = placedIdsIn(staleFreeTranslations);
  const placedLinks = placement.links.filter(({ id }) => placedLinkIds.has(id));
  const placedIds = new Set(placedLinks.map(({ analysisId }) => analysisId));
  return {
    textVersion: book.textVersion,
    start: from,
    segments,
    analysis: {
      tokenAnalysisLinks,
      phraseAnalysisLinks,
      segmentAnalysisLinks: uniqueById([...segmentAnalysisLinks, ...placedLinks]),
      tokenAnalyses: uniqueById([
        ...linked,
        ...offeredUnfocused(
          tokens,
          tokenAnalysisLinks,
          poolBuckets,
          poolAnalyses,
          analysisLanguage,
        ),
      ]),
      phraseAnalyses,
      segmentAnalyses: uniqueById([
        ...segmentAnalyses,
        ...placement.payloads.filter(({ id }) => placedIds.has(id)),
      ]),
      poolBuckets,
      staleFreeTranslations,
      phraseSpans: spansOf(book, phraseAnalysisLinks),
    },
  };
}

/**
 * The normalized surface forms whose pool buckets an applied change may have changed, sorted. They
 * are the forms of each token payload as the change left it or as it stood before. They also
 * include the form of the payload named by each token link, as the change left it or as it stood
 * before.
 *
 * @throws Whatever the repository's lookups throw.
 */
export async function touchedForms(
  repository: AnalysisRepository,
  { changes, inverse }: AppliedChange,
): Promise<string[]> {
  const payloads = touched(changes.tokenAnalyses, inverse.tokenAnalyses);
  const known = new Set(payloads.map(({ id }) => id));
  const linkedIds = touched(changes.tokenAnalysisLinks, inverse.tokenAnalysisLinks)
    .map(({ analysisId }) => analysisId)
    .filter((id) => !known.has(id));
  const linked =
    linkedIds.length > 0 ? await repository.getTokenAnalyses([...new Set(linkedIds)]) : [];
  return [
    ...new Set(
      [...payloads, ...linked].map(({ surfaceText }) => normalizeSurfaceForm(surfaceText)),
    ),
  ].sort();
}

/**
 * Reads the pool buckets that an applied change may have changed, from `repository` as the change
 * leaves it.
 *
 * @throws Whatever the repository's lookups throw.
 */
export async function readTouchedPoolBuckets(
  repository: AnalysisRepository,
  applied: AppliedChange,
): Promise<PoolRead> {
  const forms = await touchedForms(repository, applied);
  if (forms.length === 0) return { poolBuckets: {}, poolAnalyses: [] };
  return readPoolBuckets(repository, forms);
}
