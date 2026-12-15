/// <reference types="jest" />

import type { Book, PhraseAnalysisLink } from 'interlinearizer';
import { resegmentBook } from 'parsers/papi/resegmentBook';
import type { PageAnalysis, SegmentPage } from '../../types/segment-pages';
import { buildBookIndexes } from '../../utils/book-indexes';
import { buildBookOutline } from '../../utils/book-outline';
import {
  adjacentSegmentAmong,
  buildPageIndexes,
  heldSurfaceText,
  outlineRangeOf,
  readerIndexIn,
} from '../../utils/page-indexes';
import { emptyAnalysis } from '../../types/empty-factories';
import { makePhraseLink, makeVerseBook, outlineOf, tokenRefOf } from '../test-helpers';

const BOOK = makeVerseBook([
  { sid: 'GEN 29:1', text: 'Then Jacob went on his journey.' },
  { sid: 'GEN 29:2', text: 'And he looked, and behold a well.' },
  { sid: 'GEN 29:4', text: 'And Jacob said unto them.' },
  { sid: 'GEN 29:5', text: 'And he said unto them.' },
]);
const ref = (surfaceText: string, book: Book = BOOK) => tokenRefOf(book, surfaceText);
const atVerse = (verseNum: number) => ({ book: 'GEN', chapterNum: 29, verseNum });
const OUTSIDE_BOOK = { book: 'EXO', chapterNum: 1, verseNum: 1 };

/** The page of `book` holding the segments at `[start, end)`, with the spans of `links`. */
function pageOf(
  book: Book,
  start: number,
  end: number,
  links: readonly PhraseAnalysisLink[] = [],
): SegmentPage {
  const indexes = buildBookIndexes(book.segments);
  const analysis: PageAnalysis = {
    ...emptyAnalysis(),
    phraseAnalysisLinks: links,
    poolBuckets: {},
    staleFreeTranslations: { bySegment: {}, orphanedAfter: {}, orphanedAhead: [] },
    phraseSpans: Object.fromEntries(
      links.map((link) => [
        link.id,
        link.tokens.flatMap(({ tokenRef }) => {
          const token = indexes.wordTokenByRef.get(tokenRef);
          const segmentId = indexes.tokenSegmentMap.get(tokenRef);
          const docOrder = indexes.tokenDocOrder.get(tokenRef);
          if (!token || segmentId === undefined || docOrder === undefined) return [];
          const gapText = indexes.gapTextByWordRef.get(tokenRef);
          return [{ token, segmentId, docOrder, ...(gapText !== undefined && { gapText }) }];
        }),
      ]),
    ),
  };
  return {
    textVersion: book.textVersion,
    start,
    segments: book.segments.slice(start, end),
    analysis,
  };
}

/** The entries of `map` for those of `keys` that it holds. */
function restricted<V>(map: ReadonlyMap<string, V>, keys: Iterable<string>): Map<string, V> {
  const entries: [string, V][] = [];
  [...keys].forEach((key) => {
    const value = map.get(key);
    if (value !== undefined) entries.push([key, value]);
  });
  return new Map(entries);
}

describe('buildPageIndexes', () => {
  const outline = buildBookOutline(BOOK, BOOK.segments).segments;
  const whole = buildBookIndexes(BOOK.segments);

  it('places the tokens of the pages held as the whole book places them', () => {
    const pages = [pageOf(BOOK, 0, 1), pageOf(BOOK, 2, 3)];
    const refs = [BOOK.segments[0], BOOK.segments[2]].flatMap((s) => s.tokens.map((t) => t.ref));

    const indexes = buildPageIndexes(outline, pages);

    expect(indexes.tokenDocOrder).toStrictEqual(restricted(whole.tokenDocOrder, refs));
    expect(indexes.fullTokenOrder).toStrictEqual(restricted(whole.fullTokenOrder, refs));
    expect(indexes.tokenSegmentMap).toStrictEqual(restricted(whole.tokenSegmentMap, refs));
    expect(indexes.wordTokenByRef).toStrictEqual(restricted(whole.wordTokenByRef, refs));
    expect(indexes.gapTextByWordRef).toStrictEqual(restricted(whole.gapTextByWordRef, refs));
  });

  it('places the tokens of a phrase in a segment not held as the whole book places them', () => {
    const link = makePhraseLink('pl', [ref('well'), ref('his')]);
    const spanned = [ref('well'), ref('his')];

    const indexes = buildPageIndexes(outline, [pageOf(BOOK, 0, 1, [link])]);

    expect(restricted(indexes.tokenDocOrder, spanned)).toStrictEqual(
      restricted(whole.tokenDocOrder, spanned),
    );
    expect(restricted(indexes.tokenSegmentMap, spanned)).toStrictEqual(
      restricted(whole.tokenSegmentMap, spanned),
    );
    expect(restricted(indexes.wordTokenByRef, spanned)).toStrictEqual(
      restricted(whole.wordTokenByRef, spanned),
    );
    expect(restricted(indexes.gapTextByWordRef, spanned)).toStrictEqual(
      restricted(whole.gapTextByWordRef, spanned),
    );
  });

  it('guards by the members the book still holds of a phrase naming one it lacks', () => {
    const link = makePhraseLink('pl', ['GEN 29:9:0', ref('Then'), ref('Jacob')]);

    const indexes = buildPageIndexes(outline, [pageOf(BOOK, 0, 1, [link])]);

    expect(indexes.straddledBoundaryRefs).toStrictEqual(new Set([ref('Jacob')]));
  });

  it('builds over pages carrying no analysis, spanning nothing', () => {
    const { start, segments } = pageOf(BOOK, 0, 1);

    const indexes = buildPageIndexes(outline, [{ start, segments }]);

    expect(indexes.wordTokenByRef.size).toBe(6);
    expect(indexes.straddledBoundaryRefs.size).toBe(0);
  });

  it('lists every segment of the outline, and the segments of the pages held', () => {
    const indexes = buildPageIndexes(outline, [pageOf(BOOK, 1, 2)]);

    expect(indexes.segmentOrder).toStrictEqual(whole.segmentOrder);
    expect([...indexes.outlineSegmentById.values()]).toStrictEqual(outline);
    expect(indexes.segmentById).toStrictEqual(new Map([['GEN 29:2', BOOK.segments[1]]]));
  });

  it('guards the boundaries held that would cut a phrase, as the whole book does', () => {
    const across = makePhraseLink('pl-across', [ref('went'), ref('well')]);
    const within = makePhraseLink('pl-within', [ref('said'), ref('them')]);
    const pages = [pageOf(BOOK, 0, 1, [across]), pageOf(BOOK, 2, 3, [within])];
    const held = [BOOK.segments[0], BOOK.segments[2]].flatMap((s) => s.tokens.map((t) => t.ref));
    const blocked = new Set<string>();
    [across, within].forEach(({ tokens }) => {
      const orders = tokens.map(({ tokenRef }) => whole.tokenDocOrder.get(tokenRef) ?? 0);
      for (let i = Math.min(...orders) + 1; i <= Math.max(...orders); i += 1)
        blocked.add(whole.wordRefByOrder[i]);
    });

    const indexes = buildPageIndexes(outline, pages);

    expect(indexes.straddledBoundaryRefs).toStrictEqual(
      new Set(held.filter((tokenRef) => blocked.has(tokenRef))),
    );
  });
});

describe('outlineRangeOf', () => {
  const headed = makeVerseBook([
    { sid: 'GEN 29:1', text: 'Then Jacob ' },
    { heading: 's1', verseId: 'GEN 29:1', text: 'Jacob Departs', charIndex: 11 },
    { sid: 'GEN 29:1', text: 'went on his journey.', charOffset: 11 },
    { sid: 'GEN 29:2', text: 'And he looked, and behold a well.' },
    { sid: 'GEN 29:4', text: 'And Jacob said unto them.' },
    { sid: 'GEN 29:5', text: 'And he said unto them.' },
  ]);
  const book = resegmentBook(headed, {
    removedVerseStarts: ['GEN 29:5:0'],
    addedStarts: [{ tokenRef: ref('looked', headed), surfaceText: 'looked' }],
  });
  const outline = buildBookOutline(book, book.segments).segments;
  const { tokenSegmentMap, segmentOrder } = buildBookIndexes(book.segments);

  it('finds the segment that holds each token of the book', () => {
    book.segments
      .flatMap((segment) => segment.tokens)
      .forEach(({ ref: tokenRef }) => {
        const index = segmentOrder.get(tokenSegmentMap.get(tokenRef) ?? '');

        expect(outlineRangeOf(outline, tokenRef)).toStrictEqual({
          start: index,
          end: (index ?? 0) + 1,
        });
      });
  });

  it('finds the later piece of a split bridge, whose id names the verse by its SID', () => {
    const bridge = makeVerseBook([{ sid: 'GEN 1:3', number: '3-4', text: 'morning and evening' }]);
    const split = resegmentBook(bridge, {
      removedVerseStarts: [],
      addedStarts: [{ tokenRef: ref('evening', bridge), surfaceText: 'evening' }],
    });

    expect(outlineRangeOf(outlineOf(split.segments), ref('evening', bridge))).toStrictEqual({
      start: 1,
      end: 2,
    });
  });

  it('finds a segment by its id', () => {
    expect(outlineRangeOf(outline, 'GEN 29:4')).toStrictEqual({
      start: segmentOrder.get('GEN 29:4'),
      end: (segmentOrder.get('GEN 29:4') ?? 0) + 1,
    });
  });

  it('finds the segment begun mid-verse that a later verse begins in, by the verse', () => {
    const verses = makeVerseBook([
      { sid: 'GEN 29:1', text: 'Then Jacob went on his journey' },
      { sid: 'GEN 29:2', text: 'And he looked' },
    ]);
    const split = resegmentBook(verses, {
      removedVerseStarts: ['GEN 29:2:0'],
      addedStarts: [{ tokenRef: ref('went', verses), surfaceText: 'went' }],
    });
    const splitOutline = buildBookOutline(split, split.segments).segments;

    expect(outlineRangeOf(splitOutline, 'GEN 29:2')).toStrictEqual({ start: 1, end: 2 });
  });

  it('finds the segment of a lettered verse part, not a later part of the verse', () => {
    const parted = makeVerseBook([
      { sid: 'GEN 29:1a', text: 'Then Jacob' },
      { sid: 'GEN 29:1b', text: 'went on' },
    ]);

    expect(outlineRangeOf(outlineOf(parted.segments), ref('Jacob', parted))).toStrictEqual({
      start: 0,
      end: 1,
    });
  });

  it('finds nothing for a token of a verse the book lacks', () => {
    expect(outlineRangeOf(outline, 'GEN 29:9:0')).toBeUndefined();
  });

  it('finds nothing for a heading the book lacks', () => {
    expect(outlineRangeOf(outline, 'GEN 29:2/s1:0')).toBeUndefined();
  });
});

describe('readerIndexIn', () => {
  const outline = outlineOf(BOOK.segments);

  it('places the reader at the segment holding the focused word rather than the active verse', () => {
    expect(readerIndexIn(outline, ref('looked'), atVerse(1))).toBe(1);
  });

  it('places the reader at the segment the last jump landed on rather than the focused word', () => {
    expect(readerIndexIn(outline, ref('Jacob'), atVerse(1), 'GEN 29:4')).toBe(2);
  });

  it('places the reader at the active verse when the focused word lies in no verse of the outline', () => {
    expect(readerIndexIn(outline, 'GEN 29:9:0', atVerse(2))).toBe(1);
  });

  it('places the reader at the active verse while no word is focused', () => {
    expect(readerIndexIn(outline, undefined, atVerse(4))).toBe(2);
  });

  it('places the reader ahead of the whole book when neither the focus nor the verse is in it', () => {
    expect(readerIndexIn(outline, undefined, OUTSIDE_BOOK)).toBe(-1);
  });
});

describe('adjacentSegmentAmong', () => {
  const outline = outlineOf(BOOK.segments);
  const listed = ['GEN 29:1', 'GEN 29:2', 'GEN 29:5'];

  it("finds the nearest listed segment after the reader's place", () => {
    expect(adjacentSegmentAmong(outline, listed, 'next', undefined, atVerse(2))?.id).toBe(
      'GEN 29:5',
    );
  });

  it('finds nothing past the last listed segment rather than wrapping around', () => {
    expect(adjacentSegmentAmong(outline, listed, 'next', undefined, atVerse(5))).toBeUndefined();
  });

  it("finds the nearest listed segment before the reader's place", () => {
    expect(adjacentSegmentAmong(outline, listed, 'previous', undefined, atVerse(4))?.id).toBe(
      'GEN 29:2',
    );
  });

  it('finds nothing before the first listed segment rather than wrapping around', () => {
    expect(
      adjacentSegmentAmong(outline, listed, 'previous', undefined, atVerse(1)),
    ).toBeUndefined();
  });

  it('finds the first listed segment from ahead of the whole book', () => {
    expect(adjacentSegmentAmong(outline, listed, 'next', undefined, OUTSIDE_BOOK)?.id).toBe(
      'GEN 29:1',
    );
  });
});

describe('heldSurfaceText', () => {
  const outline = buildBookOutline(BOOK, BOOK.segments).segments;
  const pagesHolding = (held: number) => ({
    outline,
    segmentAt: (index: number) => (index < held ? BOOK.segments[index] : undefined),
  });

  it('reads the text of a token whose page has loaded', () => {
    expect(heldSurfaceText(pagesHolding(1), ref('his'))).toBe('his');
  });

  it('reads nothing for a token whose page has not loaded', () => {
    expect(heldSurfaceText(pagesHolding(1), ref('well'))).toBeUndefined();
  });

  it('reads nothing for a token in a verse that the outline does not hold', () => {
    expect(heldSurfaceText(pagesHolding(4), 'GEN 9:9:0')).toBeUndefined();
  });
});
