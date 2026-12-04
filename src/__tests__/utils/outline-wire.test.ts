import type { BookOutline, OutlineSegment } from '../../types/segment-pages';
import { decodeBookOutline, encodeBookOutline } from '../../utils/outline-wire';

function verseSegment(extra: Partial<OutlineSegment> = {}): OutlineSegment {
  return {
    id: 'PSA 9:11',
    startRef: { book: 'PSA', chapter: 9, verse: 11 },
    verseStarts: [{ charStart: 0, number: '11', chapter: 9 }],
    tokenCount: 20,
    wordTokenCount: 17,
    textLength: 90,
    ...extra,
  };
}

function outlineOf(...segments: OutlineSegment[]): BookOutline {
  return {
    bookRef: 'PSA',
    textVersion: 'v1',
    segments,
    duplicateVerseIds: ['PSA 3:2'],
    invalidVerseIds: [],
    boundaries: {
      formerBoundaries: { 'PSA 9:12:0': 'PSA 9:12' },
      unmergeableStarts: [],
      lostBoundaries: [],
    },
  };
}

function wireSegments(outline: BookOutline): unknown[] {
  return JSON.parse(encodeBookOutline(outline)).segments;
}

describe('encodeBookOutline', () => {
  it('writes a verse segment as a row of numbers, leaving off trailing zeros', () => {
    expect(wireSegments(outlineOf(verseSegment()))).toStrictEqual([[9, 11, 20, 17, 90]]);
  });

  it('writes stale flags and an orphaned card count into the row', () => {
    const segment = verseSegment({
      orphanedCardCount: 2,
      hasStaleGloss: true,
      hasStaleFreeTranslation: true,
    });

    // Flags 3: a stale gloss (1) and a stale free translation (2).
    expect(wireSegments(outlineOf(segment))).toStrictEqual([[9, 11, 20, 17, 90, 3, 2]]);
  });

  it.each<[string, Partial<OutlineSegment>]>([
    [
      'a heading',
      {
        id: 'PSA 9:0/s1',
        heading: { marker: 's1', verseId: 'PSA 9:0', verseNumber: '0' },
        verseStarts: [],
      },
    ],
    ['the later piece of a split verse', { id: 'PSA 9:11/1' }],
    ['a verse range', { verseStarts: [{ charStart: 0, number: '11-12', chapter: 9 }] }],
    [
      'a verse start past its first character',
      { verseStarts: [{ charStart: 2, number: '11', chapter: 9 }] },
    ],
    [
      'two verse starts',
      {
        verseStarts: [
          { charStart: 0, number: '11', chapter: 9 },
          { charStart: 40, number: '12', chapter: 9 },
        ],
      },
    ],
    [
      'a start ref with a char index',
      { startRef: { book: 'PSA', chapter: 9, verse: 11, charIndex: 0 } },
    ],
  ])('keeps %s whole', (_name, extra) => {
    const segment = verseSegment(extra);

    expect(wireSegments(outlineOf(segment))).toStrictEqual([segment]);
  });
});

describe('decodeBookOutline', () => {
  it('reads back an outline that encodeBookOutline wrote, keys in their original order', () => {
    const outline = outlineOf(
      verseSegment(),
      verseSegment({ orphanedCardCount: 1, hasStaleGloss: true }),
      verseSegment({ hasStaleFreeTranslation: true }),
      verseSegment({ hasStaleGloss: true, hasStaleFreeTranslation: true }),
      verseSegment({ id: 'PSA 9:11/1' }),
    );

    expect(JSON.stringify(decodeBookOutline(encodeBookOutline(outline)))).toBe(
      JSON.stringify(outline),
    );
  });

  it('reads back the zero counts of an empty verse', () => {
    const outline = outlineOf(verseSegment({ tokenCount: 0, wordTokenCount: 0, textLength: 0 }));

    expect(decodeBookOutline(encodeBookOutline(outline))).toStrictEqual(outline);
  });
});
