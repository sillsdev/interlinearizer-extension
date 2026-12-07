import type {
  PhraseAnalysis,
  PhraseAnalysisLink,
  Segment,
  SegmentAnalysis,
  SegmentAnalysisLink,
  TextAnalysis,
  TokenAnalysis,
  TokenAnalysisLink,
} from 'interlinearizer';
import type { CommandReply } from '../types/command-reply';
import type {
  BookOutline,
  PhraseSpanToken,
  PlacedFreeTranslations,
  PoolEntryRef,
  PoolRead,
  SegmentPage,
} from '../types/segment-pages';
import { isWordToken } from '../types/type-guards';
import { normalizeSurfaceForm } from '../utils/analysis-identity';
import { indexSegmentTokens, type TokenIndexes } from '../utils/book-indexes';
import { RecordTable } from '../utils/record-table';
import { placedAmong, placedIdsIn } from '../utils/stale-free-translations';

/**
 * What a reply leaves to fetch again: nothing, the held pages, the held pages with the outline's
 * orphaned-card counts and stale flags, or the outline along with each view's latest range.
 */
export type Refetch = 'none' | 'pages' | 'placement' | 'outline';

/** A page request as {@link RecordCache.beginFetch} noted it. */
export type PageRequest = Readonly<{ sentAt: number }>;

function firstWordsOf({ segments }: BookOutline): number[] {
  let words = 0;
  return segments.map(({ wordTokenCount }) => {
    const first = words;
    words += wordTokenCount;
    return first;
  });
}

/** The segments held under one outline, with where their word tokens sit. */
type Layer = {
  outline: BookOutline;
  /** Where each outline segment's word tokens start among the book's word tokens. */
  readonly firstWordAt: readonly number[];
  readonly segments: Map<number, Segment>;
  /** Each word token held or spanned, with where it sits in the book. */
  readonly spanTokens: Map<string, PhraseSpanToken>;
};

function layerOf(outline: BookOutline): Layer {
  return {
    outline,
    firstWordAt: firstWordsOf(outline),
    segments: new Map(),
    spanTokens: new Map(),
  };
}

/**
 * The records a view holds of one book's analysis: the segments of the pages it has fetched, the
 * links and payloads on them, their pool buckets and phrase spans. Fetched pages and command
 * replies both write into the cache. It serves each held range as the host would page that range.
 *
 * A page fetched before a reply was applied never overwrites what that reply wrote.
 *
 * A fresh outline is staged. Its pages fill in while the previous outline's segments stay shown,
 * until {@link RecordCache.showStaged} shows the staged pages in their place. Records are kept
 * across outlines, because they are keyed by id rather than by where their segments sit.
 */
export class RecordCache {
  /** How many replies have been applied and outdated marks made. */
  private revision = 0;

  private layout = 0;

  /** The segments that views read. */
  private shown: Layer;

  /** The segments that pages are taken into: a staged outline's, or else the shown ones. */
  private filling: Layer;

  private readonly tokenLinks = new RecordTable<TokenAnalysisLink, 'tokenRef'>(
    'tokenLink',
    { tokenRef: ({ token }) => [token.tokenRef] },
    [],
  );

  private readonly phraseLinks = new RecordTable<PhraseAnalysisLink, 'tokenRef'>(
    'phraseLink',
    { tokenRef: ({ tokens }) => tokens.map(({ tokenRef }) => tokenRef) },
    [],
  );

  private readonly segmentLinks = new RecordTable<SegmentAnalysisLink, 'segmentId'>(
    'segmentLink',
    { segmentId: ({ segmentId }) => [segmentId] },
    [],
  );

  private readonly tokenAnalyses = new RecordTable<TokenAnalysis, never>('tokenAnalysis', {}, []);

  private readonly phraseAnalyses = new RecordTable<PhraseAnalysis, never>(
    'phraseAnalysis',
    {},
    [],
  );

  private readonly segmentAnalyses = new RecordTable<SegmentAnalysis, never>(
    'segmentAnalysis',
    {},
    [],
  );

  private readonly poolBuckets = new Map<string, readonly PoolEntryRef[]>();

  /** The stale free translations placed at each held segment, and those ahead of the book. */
  private placement: {
    bySegment: Map<string, readonly string[]>;
    orphanedAfter: Map<string, readonly string[]>;
    orphanedAhead: readonly string[];
  } = { bySegment: new Map(), orphanedAfter: new Map(), orphanedAhead: [] };

  /** The revision that last wrote or removed each record or pool bucket, keyed by kind and id. */
  private readonly writtenAt = new Map<string, number>();

  /**
   * The revision at which each token payload was marked outdated. A mark lasts until a reply, or a
   * read sent after the mark, brings the payload again.
   */
  private readonly outdatedAt = new Map<string, number>();

  constructor(outline: BookOutline) {
    this.shown = layerOf(outline);
    this.filling = this.shown;
  }

  /** A number that changes whenever the segments held, or the phrase links over them, change. */
  get layoutRevision(): number {
    return this.layout;
  }

  /** The outline that the shown segments were cut by. */
  get outline(): BookOutline {
    return this.shown.outline;
  }

  /** The outline that pages are taken under: the staged outline, or else the shown one. */
  get fillingOutline(): BookOutline {
    return this.filling.outline;
  }

  /** Whether an outline is staged and not yet shown. */
  get isStaging(): boolean {
    return this.filling !== this.shown;
  }

  /**
   * Stages a fresh outline with none of its pages held, in place of any outline already staged. The
   * shown segments stay until {@link RecordCache.showStaged}, because their indexes may differ under
   * the fresh outline.
   */
  stageOutline(outline: BookOutline): void {
    this.filling = layerOf(outline);
  }

  /** Shows the staged outline with the pages taken under it, letting go of the shown segments. */
  showStaged(): void {
    this.shown = this.filling;
    this.layout += 1;
  }

  /**
   * Takes the orphaned-card counts and stale flags of a fresh outline, keeping the held pages.
   *
   * @returns `true` when it took them. `false`, taking nothing, when `outline` differs from the
   *   filling outline in more than its orphaned-card counts and stale flags.
   */
  takeCounts(outline: BookOutline): boolean {
    const cut = ({ segments, ...rest }: BookOutline) =>
      JSON.stringify({
        ...rest,
        segments: segments.map((segment) => ({
          ...segment,
          orphanedCardCount: undefined,
          hasStaleGloss: undefined,
          hasStaleFreeTranslation: undefined,
        })),
      });
    if (cut(outline) !== cut(this.filling.outline)) return false;
    this.filling.outline = outline;
    return true;
  }

  /**
   * The indexes, in the filling outline, of the segments held under it that read one of
   * `analysisIds` or hold a word token of one of `forms`.
   */
  heldIndexesReading(analysisIds: readonly string[], forms: readonly string[]): number[] {
    const ids = new Set(analysisIds);
    const formSet = new Set(forms);
    const reads = (links: Iterable<{ analysisId: string }>) =>
      [...links].some(({ analysisId }) => ids.has(analysisId));
    return [...this.filling.segments]
      .filter(([index, segment]) => {
        const refs = segment.tokens.map(({ ref }) => ref);
        const placed = [
          ...(this.placement.bySegment.get(segment.id) ?? []),
          ...(this.placement.orphanedAfter.get(segment.id) ?? []),
          ...(index === 0 ? this.placement.orphanedAhead : []),
        ];
        return (
          segment.tokens
            .filter(isWordToken)
            .some(({ surfaceText }) => formSet.has(normalizeSurfaceForm(surfaceText))) ||
          reads(this.tokenLinks.find('tokenRef', refs)) ||
          reads(this.phraseLinks.find('tokenRef', refs)) ||
          reads(this.segmentLinks.find('segmentId', [segment.id])) ||
          reads(this.segmentLinks.get(placed))
        );
      })
      .map(([index]) => index);
  }

  /** Whether the segment at outline index `index` is shown. */
  holds(index: number): boolean {
    return this.shown.segments.has(index);
  }

  /** Whether the segment at index `index` of the filling outline is held. */
  fills(index: number): boolean {
    return this.filling.segments.has(index);
  }

  /** Notes a page request as sent now, for {@link RecordCache.absorb} to judge its page against. */
  beginFetch(): PageRequest {
    return { sentAt: this.revision };
  }

  /**
   * Takes in a page fetched by `request`, holding its segments under the filling outline. Any
   * record or pool bucket that a reply has written or removed since the request was sent stays as
   * that reply left it.
   */
  absorb(page: SegmentPage, request: PageRequest): void {
    const isFresh = (key: string) => (this.writtenAt.get(key) ?? -1) <= request.sentAt;
    this.layout += 1;
    page.segments.forEach((segment, offset) => this.holdSegment(page.start + offset, segment));
    const { analysis } = page;
    /* v8 ignore next -- defensive: a session's pages always carry their analysis */
    if (!analysis) return;
    const refs = page.segments.flatMap((segment) => segment.tokens.map(({ ref }) => ref));
    const segmentIds = page.segments.map(({ id }) => id);

    const putFresh = <T extends { id: string }, I extends string>(
      kind: string,
      table: RecordTable<T, I>,
      list: readonly T[],
    ) => {
      list.forEach((record) => {
        if (isFresh(`${kind}:${record.id}`)) table.put(record);
      });
      return new Set(list.map(({ id }) => id));
    };
    const removeMissing = <T extends { id: string }, I extends string>(
      kind: string,
      table: RecordTable<T, I>,
      held: readonly T[],
      fetched: ReadonlySet<string>,
    ) =>
      held.forEach(({ id }) => {
        if (!fetched.has(id) && isFresh(`${kind}:${id}`)) table.remove(id);
      });
    removeMissing(
      'tokenLink',
      this.tokenLinks,
      this.tokenLinks.find('tokenRef', refs),
      putFresh('tokenLink', this.tokenLinks, analysis.tokenAnalysisLinks),
    );
    removeMissing(
      'phraseLink',
      this.phraseLinks,
      this.phraseLinks.find('tokenRef', refs),
      putFresh('phraseLink', this.phraseLinks, analysis.phraseAnalysisLinks),
    );
    removeMissing(
      'segmentLink',
      this.segmentLinks,
      this.segmentLinks.find('segmentId', segmentIds),
      putFresh('segmentLink', this.segmentLinks, analysis.segmentAnalysisLinks),
    );
    putFresh('tokenAnalysis', this.tokenAnalyses, analysis.tokenAnalyses);
    this.broughtAgain(analysis.tokenAnalyses, request);
    putFresh('phraseAnalysis', this.phraseAnalyses, analysis.phraseAnalyses);
    putFresh('segmentAnalysis', this.segmentAnalyses, analysis.segmentAnalyses);

    Object.entries(analysis.poolBuckets).forEach(([form, bucket]) => {
      if (isFresh(`bucket:${form}`)) this.poolBuckets.set(form, bucket);
    });
    Object.values(analysis.phraseSpans)
      .flat()
      .forEach((spanned) => this.filling.spanTokens.set(spanned.token.ref, spanned));
    this.place(segmentIds, analysis.staleFreeTranslations, page.start === 0);
  }

  /**
   * Applies a command's reply.
   *
   * @returns The first that applies: `'outline'` when the reply moved the book's boundaries,
   *   `'placement'` when it put or removed a stale free translation in the book, and `'pages'` when
   *   it put a phrase link over a token the cache does not hold. Otherwise `'none'`.
   */
  apply({
    changes,
    poolBuckets,
    poolAnalyses,
    resegmentedBooks,
    staleTranslationBooks,
  }: CommandReply): Refetch {
    this.revision += 1;
    if (changes.phraseAnalysisLinks) this.layout += 1;
    const reachesUnheld = (changes.phraseAnalysisLinks?.puts ?? []).some(({ tokens }) =>
      tokens.some(({ tokenRef }) => !this.filling.spanTokens.has(tokenRef)),
    );
    let refetch: Refetch = 'none';
    const { bookRef } = this.filling.outline;
    if (resegmentedBooks.includes(bookRef)) refetch = 'outline';
    else if (staleTranslationBooks.includes(bookRef)) refetch = 'placement';
    else if (reachesUnheld) refetch = 'pages';

    this.write('tokenLink', this.tokenLinks, changes.tokenAnalysisLinks);
    this.write('phraseLink', this.phraseLinks, changes.phraseAnalysisLinks);
    this.write('segmentLink', this.segmentLinks, changes.segmentAnalysisLinks);
    this.write('tokenAnalysis', this.tokenAnalyses, changes.tokenAnalyses);
    this.write('phraseAnalysis', this.phraseAnalyses, changes.phraseAnalyses);
    this.write('segmentAnalysis', this.segmentAnalyses, changes.segmentAnalyses);
    this.write('tokenAnalysis', this.tokenAnalyses, { puts: poolAnalyses, deletes: [] });
    [
      ...(changes.tokenAnalyses?.puts.map(({ id }) => id) ?? []),
      ...(changes.tokenAnalyses?.deletes ?? []),
      ...poolAnalyses.map(({ id }) => id),
    ].forEach((id) => this.outdatedAt.delete(id));
    Object.entries(poolBuckets).forEach(([form, bucket]) => {
      this.poolBuckets.set(form, bucket);
      this.writtenAt.set(`bucket:${form}`, this.revision);
    });
    return refetch;
  }

  /** The segment shown at outline index `index`, if any. */
  segmentAt(index: number): Segment | undefined {
    return this.shown.segments.get(index);
  }

  /**
   * Whether the pool bucket of `form` is held with every payload it names, none of them marked by
   * {@link RecordCache.outdate}.
   */
  holdsPool(form: string): boolean {
    const bucket = this.poolBuckets.get(form);
    return (
      !!bucket &&
      bucket.every(
        ({ analysisId }) =>
          this.tokenAnalyses.hasRecord(analysisId) && !this.outdatedAt.has(analysisId),
      )
    );
  }

  /**
   * Marks the held token payloads among `analysisIds` as changed elsewhere, so that
   * {@link RecordCache.holdsPool} misses any bucket naming them until a reply or a later read brings
   * them again. While `poolReadUnderWay`, also marks the payloads not held, because the read under
   * way may bring them as they were.
   *
   * @returns Whether it marked any payload.
   */
  outdate(analysisIds: readonly string[], poolReadUnderWay: boolean): boolean {
    const marked = poolReadUnderWay
      ? analysisIds
      : analysisIds.filter((id) => this.tokenAnalyses.hasRecord(id));
    if (marked.length === 0) return false;
    this.revision += 1;
    marked.forEach((id) => this.outdatedAt.set(id, this.revision));
    return true;
  }

  /**
   * Takes in pool buckets read by `request`, with their payloads. Any payload or bucket that a
   * reply has written or removed since the request was sent stays as that reply left it.
   */
  absorbPool({ poolBuckets, poolAnalyses }: PoolRead, request: PageRequest): void {
    const isFresh = (key: string) => (this.writtenAt.get(key) ?? -1) <= request.sentAt;
    poolAnalyses.forEach((analysis) => {
      if (isFresh(`tokenAnalysis:${analysis.id}`)) this.tokenAnalyses.put(analysis);
    });
    this.broughtAgain(poolAnalyses, request);
    Object.entries(poolBuckets).forEach(([form, bucket]) => {
      if (isFresh(`bucket:${form}`)) this.poolBuckets.set(form, bucket);
    });
  }

  /** The pool bucket held for each normalized form, ranked best-first as the host ranks them. */
  poolBucketsHeld(): ReadonlyMap<string, readonly PoolEntryRef[]> {
    return this.poolBuckets;
  }

  /** Every record held, as one analysis. */
  heldAnalysis(): TextAnalysis {
    return {
      segmentAnalyses: this.segmentAnalyses.all(),
      segmentAnalysisLinks: this.segmentLinks.all(),
      tokenAnalyses: this.tokenAnalyses.all(),
      tokenAnalysisLinks: this.tokenLinks.all(),
      phraseAnalyses: this.phraseAnalyses.all(),
      phraseAnalysisLinks: this.phraseLinks.all(),
    };
  }

  /** The stale free translations placed among the shown pages, each named by its stale link's id. */
  heldPlacement(): PlacedFreeTranslations {
    return placedAmong(
      this.placement,
      [...this.shown.segments.values()].map(({ id }) => id),
      this.shown.segments.has(0),
      (id) => id,
    );
  }

  /**
   * Serves the segments at outline indexes `[start, end)` with their analysis, as the host would
   * page them. Returns `undefined` unless every one of those segments is shown.
   */
  pageAt(start: number, end: number): SegmentPage | undefined {
    const { shown } = this;
    const from = Math.max(0, start);
    const to = Math.min(shown.outline.segments.length, end);
    const segments: Segment[] = [];
    for (let index = from; index < to; index += 1) {
      const segment = shown.segments.get(index);
      if (!segment) return undefined;
      segments.push(segment);
    }
    const tokens = segments.flatMap((segment) => segment.tokens);
    const refs = tokens.map(({ ref }) => ref);
    const tokenAnalysisLinks = this.tokenLinks.find('tokenRef', refs);
    const phraseAnalysisLinks = this.phraseLinks.find('tokenRef', refs);
    const staleFreeTranslations = placedAmong(
      this.placement,
      segments.map(({ id }) => id),
      from === 0,
      (id) => id,
    );
    const segmentAnalysisLinks = this.segmentLinks.get([
      ...this.segmentLinks
        .find(
          'segmentId',
          segments.map(({ id }) => id),
        )
        .map(({ id }) => id),
      ...placedIdsIn(staleFreeTranslations),
    ]);
    const poolBuckets: Record<string, readonly PoolEntryRef[]> = {};
    tokens.filter(isWordToken).forEach(({ surfaceText }) => {
      const form = normalizeSurfaceForm(surfaceText);
      /* v8 ignore next -- each held page brought the bucket of every form it reads */
      poolBuckets[form] = this.poolBuckets.get(form) ?? [];
    });
    const phraseSpans = Object.fromEntries(
      phraseAnalysisLinks.map(({ id, tokens: members }) => [
        id,
        members.flatMap(({ tokenRef }) => shown.spanTokens.get(tokenRef) ?? []),
      ]),
    );
    return {
      textVersion: shown.outline.textVersion,
      start: from,
      segments,
      analysis: {
        tokenAnalysisLinks,
        phraseAnalysisLinks,
        segmentAnalysisLinks,
        tokenAnalyses: this.tokenAnalyses.get([
          ...tokenAnalysisLinks.map(({ analysisId }) => analysisId),
          ...Object.values(poolBuckets)
            .flat()
            .map(({ analysisId }) => analysisId),
        ]),
        phraseAnalyses: this.phraseAnalyses.get(
          phraseAnalysisLinks.map(({ analysisId }) => analysisId),
        ),
        segmentAnalyses: this.segmentAnalyses.get(
          segmentAnalysisLinks.map(({ analysisId }) => analysisId),
        ),
        poolBuckets,
        staleFreeTranslations,
        phraseSpans,
      },
    };
  }

  /** Holds `segment` at filling outline index `index`, noting where each of its word tokens sits. */
  private holdSegment(index: number, segment: Segment): void {
    const { filling } = this;
    filling.segments.set(index, segment);
    const indexes: TokenIndexes = {
      tokenDocOrder: new Map(),
      fullTokenOrder: new Map(),
      gapTextByWordRef: new Map(),
      tokenSegmentMap: new Map(),
      wordTokenByRef: new Map(),
    };
    // Numbers tokens from 0 because only word positions are kept.
    indexSegmentTokens(segment, indexes, filling.firstWordAt[index], 0);
    indexes.wordTokenByRef.forEach((token, ref) => {
      const gapText = indexes.gapTextByWordRef.get(ref);
      filling.spanTokens.set(ref, {
        token,
        segmentId: segment.id,
        /* v8 ignore next -- the walk numbers every word token it files */
        docOrder: indexes.tokenDocOrder.get(ref) ?? 0,
        ...(gapText !== undefined && { gapText }),
      });
    });
  }

  /** Unmarks each of `payloads` whose mark came before `request` was sent. */
  private broughtAgain(payloads: readonly TokenAnalysis[], request: PageRequest): void {
    payloads.forEach(({ id }) => {
      if ((this.outdatedAt.get(id) ?? Infinity) <= request.sentAt) this.outdatedAt.delete(id);
    });
  }

  /** Files the stale free-translation placement that a page reports, replacing what was held. */
  private place(segmentIds: readonly string[], placed: PlacedFreeTranslations, isFirst: boolean) {
    segmentIds.forEach((id) => {
      this.placement.bySegment.delete(id);
      this.placement.orphanedAfter.delete(id);
      const reviewed = placed.bySegment[id];
      if (reviewed) this.placement.bySegment.set(id, reviewed);
      const orphaned = placed.orphanedAfter[id];
      if (orphaned) this.placement.orphanedAfter.set(id, orphaned);
    });
    if (isFirst) this.placement.orphanedAhead = placed.orphanedAhead;
  }

  private write<T extends { id: string }, I extends string>(
    kind: string,
    table: RecordTable<T, I>,
    changes: { puts: readonly T[]; deletes: readonly string[] } | undefined,
  ): void {
    changes?.puts.forEach((record) => {
      table.put(record);
      this.writtenAt.set(`${kind}:${record.id}`, this.revision);
    });
    changes?.deletes.forEach((id) => {
      table.remove(id);
      this.writtenAt.set(`${kind}:${id}`, this.revision);
    });
  }
}
