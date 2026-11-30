/// <reference types="jest" />

import { resegmentBook } from '../../parsers/papi/resegmentBook';
import {
  adoptedStaleTranslation,
  nextSegmentAmong,
  orphanedCardCountAt,
  placedAmong,
  placedIdsIn,
  placeStaleFreeTranslations,
  resolvePlaced,
  type StaleFreeTranslation,
  verseLabelOf,
} from '../../utils/stale-free-translations';
import { makeVerseBook, outlineOf } from '../test-helpers';

/** Builds a stale translation of `segmentId`, its id and text derived from it. */
function stale(segmentId: string): StaleFreeTranslation {
  return {
    linkId: `link sa ${segmentId}`,
    analysisId: `sa ${segmentId}`,
    segmentId,
    text: `translation of ${segmentId}`,
  };
}

/** Verses of Genesis 29, each its own segment. */
const verseBook = makeVerseBook([
  { sid: 'GEN 29:1', text: 'Then Jacob went on his journey' },
  { sid: 'GEN 29:2', text: 'And he looked' },
  { sid: 'GEN 29:3', text: 'And thither were all the flocks gathered' },
]);

/** The analysis ids in each list, keyed by segment id. */
function idsBySegment(
  bySegment: ReadonlyMap<string, readonly StaleFreeTranslation[]>,
): Record<string, string[]> {
  return Object.fromEntries(
    [...bySegment].map(([segmentId, list]) => [segmentId, list.map((t) => t.analysisId)]),
  );
}

/** The analysis ids filed under each segment for its own review, keyed by segment id. */
function placed(
  translations: readonly StaleFreeTranslation[],
  book = verseBook,
): Record<string, string[]> {
  return idsBySegment(placeStaleFreeTranslations(translations, book).bySegment);
}

/** The analysis ids orphaned after each segment, keyed by segment id. */
function orphanedAfter(
  translations: readonly StaleFreeTranslation[],
  book = verseBook,
): Record<string, string[]> {
  return idsBySegment(placeStaleFreeTranslations(translations, book).orphanedAfter);
}

/** The analysis ids orphaned ahead of the book's first segment. */
function orphanedAhead(translations: readonly StaleFreeTranslation[], book = verseBook): string[] {
  return placeStaleFreeTranslations(translations, book).orphanedAhead.map((t) => t.analysisId);
}

describe('placeStaleFreeTranslations', () => {
  it('files a translation under the segment it was written for', () => {
    expect(placed([stale('GEN 29:2')])).toEqual({ 'GEN 29:2': ['sa GEN 29:2'] });
  });

  // Merging verse 3 into verse 2 leaves the segment keyed by verse 2 and verse 3's id with none.
  it('files a translation of a merged-away segment under the segment that absorbed it', () => {
    const merged = resegmentBook(verseBook, {
      removedVerseStarts: ['GEN 29:3:0'],
      addedStarts: [],
    });

    expect(placed([stale('GEN 29:3')], merged)).toEqual({ 'GEN 29:2': ['sa GEN 29:3'] });
  });

  // A split piece is keyed by its first token's ref; removing the split leaves that id with none.
  it('files a translation of a vanished split piece under the segment covering where it began', () => {
    expect(placed([stale('GEN 29:1:5')])).toEqual({ 'GEN 29:1': ['sa GEN 29:1:5'] });
  });

  it('files a translation of a split piece that still stands under that piece', () => {
    const split = resegmentBook(verseBook, {
      removedVerseStarts: [],
      addedStarts: [{ tokenRef: 'GEN 29:1:5', surfaceText: 'Jacob' }],
    });

    expect(placed([stale('GEN 29:1:5')], split)).toEqual({ 'GEN 29:1:5': ['sa GEN 29:1:5'] });
  });

  // No token of the verse sits at or before offset 0 when the verse opens with a space.
  it('files a translation under the first segment of its verse when it began before every token', () => {
    const book = makeVerseBook([{ sid: 'GEN 29:1', text: ' Then Jacob went on his journey' }]);

    expect(placed([stale('GEN 29:1')], book)).toEqual({ 'GEN 29:1': ['sa GEN 29:1'] });
  });

  it('lists the translations a segment shows in the order their positions run', () => {
    const merged = resegmentBook(verseBook, {
      removedVerseStarts: ['GEN 29:3:0'],
      addedStarts: [],
    });

    expect(placed([stale('GEN 29:3'), stale('GEN 29:2')], merged)).toEqual({
      'GEN 29:2': ['sa GEN 29:2', 'sa GEN 29:3'],
    });
  });

  it('files a translation of a verse emptied of its words under that verse', () => {
    const book = makeVerseBook([
      { sid: 'GEN 29:1', text: 'Then Jacob went on his journey' },
      { sid: 'GEN 29:2', text: '   ' },
    ]);

    expect(placed([stale('GEN 29:2')], book)).toEqual({ 'GEN 29:2': ['sa GEN 29:2'] });
  });

  // Removing the verse's first s1 heading renumbers the second from `GEN 29:1/s1#2` to `GEN 29:1/s1`.
  it('files a translation of a renumbered-away heading under its verse heading of the same marker', () => {
    const book = makeVerseBook([
      { heading: 's1', verseId: 'GEN 29:1', text: 'New title', charIndex: 0 },
      { sid: 'GEN 29:1', text: 'Then Jacob went on his journey' },
    ]);

    expect(placed([stale('GEN 29:1/s1#2')], book)).toEqual({ 'GEN 29:1/s1': ['sa GEN 29:1/s1#2'] });
  });

  it('files a translation of a deleted heading under the start of its verse', () => {
    const book = makeVerseBook([
      { sid: 'GEN 29:1', text: 'Then Jacob went on his journey' },
      { heading: 's2', verseId: 'GEN 29:1', text: 'Other title' },
    ]);

    expect(placed([stale('GEN 29:1/s1')], book)).toEqual({ 'GEN 29:1': ['sa GEN 29:1/s1'] });
  });

  it('files a translation of a verse since bridged under the bridge', () => {
    const book = makeVerseBook([
      { sid: 'GEN 29:1', text: 'Then Jacob went on his journey' },
      { sid: 'GEN 29:2-3', text: 'And he looked, and behold a well' },
    ]);

    expect(placed([stale('GEN 29:3')], book)).toEqual({ 'GEN 29:2-3': ['sa GEN 29:3'] });
  });

  it('files a translation begun mid-verse in a verse since bridged under the start of the bridge', () => {
    const book = resegmentBook(
      makeVerseBook([
        { sid: 'GEN 29:1', text: 'Then Jacob went on his journey' },
        { sid: 'GEN 29:2-3', text: 'And he looked, and behold a well' },
      ]),
      { removedVerseStarts: [], addedStarts: [{ tokenRef: 'GEN 29:2-3:4', surfaceText: 'he' }] },
    );

    expect(placed([stale('GEN 29:3:4')], book)).toEqual({ 'GEN 29:2-3': ['sa GEN 29:3:4'] });
  });

  it('files a translation of a bridge since split under its first verse', () => {
    expect(placed([stale('GEN 29:2-3')])).toEqual({ 'GEN 29:2': ['sa GEN 29:2-3'] });
  });

  it('files a translation of a verse since bridged under the bridge rather than a heading in it', () => {
    const book = makeVerseBook([
      { sid: 'GEN 29:1', text: 'Then Jacob went on his journey' },
      { heading: 's1', verseId: 'GEN 29:2-3', text: 'Title', charIndex: 0 },
      { sid: 'GEN 29:2-3', text: 'And he looked, and behold a well' },
    ]);

    expect(placed([stale('GEN 29:3')], book)).toEqual({ 'GEN 29:2-3': ['sa GEN 29:3'] });
  });

  it("orphans a translation of a deleted verse that another chapter's bridge numbers", () => {
    const book = makeVerseBook([
      { sid: 'GEN 29:1', text: 'Then Jacob went on his journey' },
      { sid: 'GEN 30:2-3', text: "And Jacob's anger was kindled" },
    ]);

    expect(orphanedAfter([stale('GEN 29:3')], book)).toEqual({ 'GEN 29:1': ['sa GEN 29:3'] });
  });

  it('orphans a translation of a deleted verse after the segment ending the verse before it', () => {
    const book = resegmentBook(
      makeVerseBook([
        { sid: 'GEN 29:1', text: 'Then Jacob went on his journey' },
        { sid: 'GEN 29:3', text: 'And thither were all the flocks gathered' },
      ]),
      { removedVerseStarts: [], addedStarts: [{ tokenRef: 'GEN 29:1:5', surfaceText: 'Jacob' }] },
    );

    expect(orphanedAfter([stale('GEN 29:2')], book)).toEqual({ 'GEN 29:1:5': ['sa GEN 29:2'] });
  });

  it('files a translation of a deleted verse under no segment for review', () => {
    const book = makeVerseBook([
      { sid: 'GEN 29:1', text: 'Then Jacob went on his journey' },
      { sid: 'GEN 29:3', text: 'And thither were all the flocks gathered' },
    ]);

    expect(placed([stale('GEN 29:2')], book)).toEqual({});
  });

  it('orphans a translation of a deleted verse after the last segment of an earlier chapter', () => {
    const book = makeVerseBook([
      { sid: 'GEN 29:1', text: 'Then Jacob went on his journey' },
      { sid: 'GEN 29:3', text: 'And thither were all the flocks gathered' },
      { sid: 'GEN 30:1', text: 'And when Rachel saw' },
    ]);

    expect(orphanedAfter([stale('GEN 29:9')], book)).toEqual({ 'GEN 29:3': ['sa GEN 29:9'] });
  });

  it('orphans a translation of a deleted verse ahead of every other ahead of the book', () => {
    const book = makeVerseBook([
      { sid: 'GEN 29:2', text: 'And he looked' },
      { sid: 'GEN 29:3', text: 'And thither were all the flocks gathered' },
    ]);

    expect(orphanedAhead([stale('GEN 29:1')], book)).toEqual(['sa GEN 29:1']);
  });

  it('orphans nothing ahead of the book when an earlier verse remains', () => {
    const book = makeVerseBook([
      { sid: 'GEN 29:1', text: 'Then Jacob went on his journey' },
      { sid: 'GEN 29:3', text: 'And thither were all the flocks gathered' },
    ]);

    expect(orphanedAhead([stale('GEN 29:2')], book)).toEqual([]);
  });

  it('orphans a translation of a heading whose verse was deleted after the segment before it', () => {
    expect(orphanedAfter([stale('GEN 29:9/s1')])).toEqual({ 'GEN 29:3': ['sa GEN 29:9/s1'] });
  });

  it('lists the translations orphaned after a segment in the order their verses ran', () => {
    const book = makeVerseBook([
      { sid: 'GEN 29:1', text: 'Then Jacob went on his journey' },
      { sid: 'GEN 30:1', text: 'And when Rachel saw' },
    ]);

    expect(orphanedAfter([stale('GEN 29:3'), stale('GEN 29:2')], book)).toEqual({
      'GEN 29:1': ['sa GEN 29:2', 'sa GEN 29:3'],
    });
  });

  it('lists the translations orphaned in one chapter ahead of those in a later one', () => {
    const book = makeVerseBook([
      { sid: 'GEN 29:1', text: 'Then Jacob went on his journey' },
      { sid: 'GEN 31:1', text: 'And he heard the words' },
    ]);

    expect(orphanedAfter([stale('GEN 30:1'), stale('GEN 29:5')], book)).toEqual({
      'GEN 29:1': ['sa GEN 29:5', 'sa GEN 30:1'],
    });
  });

  it('lists the translations orphaned ahead of the book in the order their verses ran', () => {
    const book = makeVerseBook([
      { sid: 'GEN 29:3', text: 'And thither were all the flocks gathered' },
    ]);

    expect(orphanedAhead([stale('GEN 29:2'), stale('GEN 29:1')], book)).toEqual([
      'sa GEN 29:1',
      'sa GEN 29:2',
    ]);
  });

  it('shows a translation nowhere in a book holding no text', () => {
    const placedNowhere = placeStaleFreeTranslations([stale('GEN 29:1')], makeVerseBook([]));

    expect(placedNowhere).toEqual({
      bySegment: new Map(),
      orphanedAfter: new Map(),
      orphanedAhead: [],
    });
  });

  it('shows a translation of another book nowhere', () => {
    expect(placed([stale('EXO 1:1')])).toEqual({});
  });
});

describe('verseLabelOf', () => {
  it('names the verse a segment begun at a verse falls in', () => {
    expect(verseLabelOf('GEN 29:5')).toBe('29:5');
  });

  it('names a verse range verbatim', () => {
    expect(verseLabelOf('GEN 29:5-6')).toBe('29:5-6');
  });

  it('names the verse a segment begun mid-verse falls in', () => {
    expect(verseLabelOf('GEN 29:5:12')).toBe('29:5');
  });

  it('names the verse a heading is filed under', () => {
    expect(verseLabelOf('GEN 29:5/s1#2')).toBe('29:5');
  });
});

describe('adoptedStaleTranslation', () => {
  it('adopts the only stale translation of a segment holding no approved one', () => {
    const only = stale('GEN 29:1');
    expect(adoptedStaleTranslation([only], false)).toBe(only);
  });

  it('adopts nothing for a segment holding an approved translation', () => {
    expect(adoptedStaleTranslation([stale('GEN 29:1')], true)).toBeUndefined();
  });

  it('adopts nothing for a segment showing several stale translations', () => {
    expect(adoptedStaleTranslation([stale('GEN 29:1'), stale('GEN 29:2')], false)).toBeUndefined();
  });

  it('adopts nothing from a stale translation with no text in the active language', () => {
    expect(adoptedStaleTranslation([{ ...stale('GEN 29:1'), text: '' }], false)).toBeUndefined();
  });
});

describe('orphanedCardCountAt', () => {
  const orphans = {
    orphanedAhead: [stale('GEN 29:0')],
    orphanedAfter: new Map([
      ['GEN 29:1', [stale('GEN 29:1a')]],
      ['GEN 29:2', [stale('GEN 29:2a'), stale('GEN 29:2b')]],
    ]),
  };

  it("counts the first segment's cards after it and ahead of every verse", () => {
    expect(orphanedCardCountAt(orphans, 'GEN 29:1', 0)).toBe(2);
  });

  it('counts only the cards after a later segment', () => {
    expect(orphanedCardCountAt(orphans, 'GEN 29:2', 1)).toBe(2);
  });

  it('counts none for a segment with no cards beside it', () => {
    expect(orphanedCardCountAt(orphans, 'GEN 29:3', 2)).toBe(0);
  });
});

describe('placedAmong', () => {
  const placement = {
    bySegment: new Map([['GEN 29:1', [stale('GEN 29:1')]]]),
    orphanedAfter: new Map([
      ['GEN 29:1', [stale('GEN 29:1a')]],
      ['GEN 29:3', [stale('GEN 29:3a')]],
    ]),
    orphanedAhead: [stale('GEN 29:0')],
  };
  const idOf = ({ analysisId }: StaleFreeTranslation) => analysisId;

  it('names those filed among the segments, with those ahead on the first page', () => {
    expect(placedAmong(placement, ['GEN 29:1', 'GEN 29:2'], true, idOf)).toStrictEqual({
      bySegment: { 'GEN 29:1': ['sa GEN 29:1'] },
      orphanedAfter: { 'GEN 29:1': ['sa GEN 29:1a'] },
      orphanedAhead: ['sa GEN 29:0'],
    });
  });

  it('leaves out those ahead of every verse on a later page', () => {
    expect(placedAmong(placement, ['GEN 29:3'], false, idOf)).toStrictEqual({
      bySegment: {},
      orphanedAfter: { 'GEN 29:3': ['sa GEN 29:3a'] },
      orphanedAhead: [],
    });
  });
});

describe('placedIdsIn', () => {
  it('names every placed translation once', () => {
    expect(
      placedIdsIn({
        bySegment: { 'GEN 29:1': ['a'] },
        orphanedAfter: { 'GEN 29:1': ['b', 'a'] },
        orphanedAhead: ['c'],
      }),
    ).toStrictEqual(new Set(['a', 'b', 'c']));
  });
});

describe('resolvePlaced', () => {
  const kept: StaleFreeTranslation = {
    linkId: 'link-sa-1',
    analysisId: 'sa-1',
    segmentId: 'GEN 29:1',
    text: 'one',
  };

  it('names each placed translation by the link it was read from, leaving out one not held', () => {
    expect(
      resolvePlaced(
        {
          bySegment: { 'GEN 29:1': ['link-sa-1', 'link-gone'] },
          orphanedAfter: {},
          orphanedAhead: ['link-sa-1'],
        },
        [kept],
      ),
    ).toStrictEqual({
      bySegment: new Map([['GEN 29:1', [kept]]]),
      orphanedAfter: new Map(),
      orphanedAhead: [kept],
    });
  });

  it('keeps apart the links of a shared payload', () => {
    const other: StaleFreeTranslation = { ...kept, linkId: 'link-other', segmentId: 'GEN 29:8' };

    expect(
      resolvePlaced(
        {
          bySegment: {},
          orphanedAfter: { 'GEN 29:3': ['link-sa-1', 'link-other'] },
          orphanedAhead: [],
        },
        [kept, other],
      ).orphanedAfter,
    ).toStrictEqual(new Map([['GEN 29:3', [kept, other]]]));
  });
});

describe('nextSegmentAmong', () => {
  const [verse1, verse2, verse3] = verseBook.segments;
  const atVerse = (verseNum: number) => ({ book: 'GEN', chapterNum: 29, verseNum });

  it('finds the first listed segment after the one holding the focused word', () => {
    const next = nextSegmentAmong(
      outlineOf(verseBook.segments),
      ['GEN 29:1', 'GEN 29:3'],
      verse1.tokens[0].ref,
      atVerse(1),
    );

    expect(next?.id).toBe('GEN 29:3');
  });

  it('places the reader at the verse when the focused word lies in no verse of the outline', () => {
    const next = nextSegmentAmong(
      outlineOf(verseBook.segments),
      ['GEN 29:1', 'GEN 29:3'],
      'GEN 29:9:0',
      atVerse(2),
    );

    expect(next?.id).toBe('GEN 29:3');
  });

  it('wraps around to the book’s first listed segment past the last', () => {
    const next = nextSegmentAmong(
      outlineOf(verseBook.segments),
      ['GEN 29:1'],
      verse3.tokens[0].ref,
      atVerse(3),
    );

    expect(next?.id).toBe('GEN 29:1');
  });

  it('starts from the segment holding the active verse while no word is focused', () => {
    const next = nextSegmentAmong(
      outlineOf(verseBook.segments),
      ['GEN 29:2', 'GEN 29:3'],
      undefined,
      atVerse(2),
    );

    expect(next?.id).toBe('GEN 29:3');
  });

  it('starts from the focused word rather than the active verse', () => {
    const next = nextSegmentAmong(
      outlineOf(verseBook.segments),
      ['GEN 29:2', 'GEN 29:3'],
      verse2.tokens[0].ref,
      atVerse(1),
    );

    expect(next?.id).toBe('GEN 29:3');
  });

  it('starts from the segment the last jump landed on rather than the focused word', () => {
    const next = nextSegmentAmong(
      outlineOf(verseBook.segments),
      ['GEN 29:2', 'GEN 29:3'],
      verse1.tokens[0].ref,
      atVerse(1),
      'GEN 29:2',
    );

    expect(next?.id).toBe('GEN 29:3');
  });

  it('starts ahead of the whole book when neither the focus nor the verse is in it', () => {
    const next = nextSegmentAmong(
      outlineOf(verseBook.segments),
      ['GEN 29:1', 'GEN 29:3'],
      undefined,
      {
        book: 'EXO',
        chapterNum: 1,
        verseNum: 1,
      },
    );

    expect(next?.id).toBe('GEN 29:1');
  });

  it('finds nothing when the book holds none of the segments', () => {
    expect(
      nextSegmentAmong(outlineOf(verseBook.segments), ['GEN 29:9'], undefined, atVerse(1)),
    ).toBeUndefined();
  });
});
