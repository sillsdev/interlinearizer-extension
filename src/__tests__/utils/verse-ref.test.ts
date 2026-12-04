/// <reference types="jest" />

import type { SerializedVerseRef } from '@sillsdev/scripture';
import type { Segment } from 'interlinearizer';
import {
  firstVerseNumber,
  positionOf,
  segmentContainsVerse,
  tokensShareVerse,
  verseOfId,
} from '../../utils/verse-ref';
import { makeVerseBook } from '../test-helpers';

/**
 * Builds a minimal token-less {@link Segment} covering the given verses. Containment reads the
 * segment's `verseStarts`, so `covered` enumerates each covered verse as a `[chapter, verse]` pair,
 * mirroring how a merged segment carries one verse start per absorbed verse. `startRef` / `endRef`
 * are taken from the first and last covered verse.
 */
function makeSegment(covered: [number, number][]): Segment {
  const [startChapter, startVerse] = covered[0];
  const [endChapter, endVerse] = covered[covered.length - 1];
  return {
    id: 'seg',
    startRef: { book: 'GEN', chapter: startChapter, verse: startVerse },
    endRef: { book: 'GEN', chapter: endChapter, verse: endVerse },
    baselineText: '',
    tokens: [],
    verseStarts: covered.map(([chapter, verse]) => ({
      charStart: 0,
      number: String(verse),
      chapter,
    })),
  };
}

/**
 * Builds a token-less chapter-1 {@link Segment} over `first`–`last` with one verse start labeled
 * `label`.
 */
function makeLabeledSegment(label: string, first: number, last: number): Segment {
  return {
    id: 'seg',
    startRef: { book: 'GEN', chapter: 1, verse: first },
    endRef: { book: 'GEN', chapter: 1, verse: last },
    baselineText: '',
    tokens: [],
    verseStarts: [{ charStart: 0, number: label, chapter: 1 }],
  };
}

/** Builds a `SerializedVerseRef`, defaulting `book` to the one the test segments use. */
function makeRef(chapterNum: number, verseNum: number, book: string = 'GEN'): SerializedVerseRef {
  return { book, chapterNum, verseNum };
}

describe('segmentContainsVerse', () => {
  it('contains the verse a single-verse segment names', () => {
    expect(segmentContainsVerse(makeSegment([[1, 2]]), makeRef(1, 2))).toBe(true);
  });

  it('does not contain a different verse of the same chapter', () => {
    expect(segmentContainsVerse(makeSegment([[1, 2]]), makeRef(1, 3))).toBe(false);
  });

  it('contains an interior verse of a merged multi-verse segment', () => {
    const seg = makeSegment([
      [1, 1],
      [1, 2],
      [1, 3],
    ]);
    expect(segmentContainsVerse(seg, makeRef(1, 2))).toBe(true);
  });

  it('contains both end verses of a multi-verse segment inclusively', () => {
    const seg = makeSegment([
      [1, 2],
      [1, 3],
      [1, 4],
    ]);
    expect(segmentContainsVerse(seg, makeRef(1, 2))).toBe(true);
    expect(segmentContainsVerse(seg, makeRef(1, 4))).toBe(true);
  });

  it('does not contain verses outside the range', () => {
    const seg = makeSegment([
      [1, 2],
      [1, 3],
      [1, 4],
    ]);
    expect(segmentContainsVerse(seg, makeRef(1, 1))).toBe(false);
    expect(segmentContainsVerse(seg, makeRef(1, 5))).toBe(false);
  });

  it('contains verses across a chapter-crossing range', () => {
    const seg = makeSegment([
      [1, 29],
      [1, 30],
      [2, 1],
      [2, 2],
    ]);
    expect(segmentContainsVerse(seg, makeRef(1, 30))).toBe(true);
    expect(segmentContainsVerse(seg, makeRef(2, 1))).toBe(true);
  });

  it('does not contain verses beyond a chapter-crossing range', () => {
    const seg = makeSegment([
      [1, 29],
      [1, 30],
      [2, 1],
      [2, 2],
    ]);
    expect(segmentContainsVerse(seg, makeRef(1, 28))).toBe(false);
    expect(segmentContainsVerse(seg, makeRef(2, 3))).toBe(false);
  });

  it('does not over-claim a phantom verse past the start chapter of a cross-chapter merge', () => {
    // A merge folds chapter 1's tail into chapter 2's opening, so the segment covers 1:2 and 2:1
    // but no verse between. The host's next-verse button can over-shoot chapter 1's real end to a
    // phantom verse (1:99); a lexicographic startRef..endRef interval would wrongly claim it.
    const seg = makeSegment([
      [1, 2],
      [2, 1],
    ]);
    expect(segmentContainsVerse(seg, makeRef(1, 99))).toBe(false);
    expect(segmentContainsVerse(seg, makeRef(1, 2))).toBe(true);
    expect(segmentContainsVerse(seg, makeRef(2, 1))).toBe(true);
  });

  it('contains a verse named by a verse-start range label', () => {
    const seg = makeLabeledSegment('3-4', 3, 4);
    expect(segmentContainsVerse(seg, makeRef(1, 3))).toBe(true);
    expect(segmentContainsVerse(seg, makeRef(1, 4))).toBe(true);
    expect(segmentContainsVerse(seg, makeRef(1, 5))).toBe(false);
  });

  it('contains the later verse of a range label written with a non-ASCII (en-dash) separator', () => {
    const seg = makeLabeledSegment('3–4', 3, 4);
    expect(segmentContainsVerse(seg, makeRef(1, 4))).toBe(true);
    expect(segmentContainsVerse(seg, makeRef(1, 5))).toBe(false);
  });

  it('contains the verses of a range label that starts at a verse part, up to its end', () => {
    const seg = makeLabeledSegment('10b-12', 10, 12);
    expect(segmentContainsVerse(seg, makeRef(1, 11))).toBe(true);
    expect(segmentContainsVerse(seg, makeRef(1, 12))).toBe(true);
    expect(segmentContainsVerse(seg, makeRef(1, 13))).toBe(false);
  });

  it('does not match a verse start whose label has no digits', () => {
    const seg = makeLabeledSegment('', 1, 1);
    expect(segmentContainsVerse(seg, makeRef(1, 1))).toBe(false);
  });

  it('never contains a verse from another book', () => {
    const seg = makeSegment([
      [1, 1],
      [1, 2],
      [1, 3],
    ]);
    expect(segmentContainsVerse(seg, makeRef(1, 2, 'EXO'))).toBe(false);
  });

  describe('a heading', () => {
    const [, heading] = makeVerseBook([
      { sid: 'GEN 1:2', text: 'Verse two.' },
      { heading: 's1', verseId: 'GEN 1:2', text: 'Heading' },
    ]).segments;

    it('contains the verse it falls within', () => {
      expect(segmentContainsVerse(heading, makeRef(1, 2))).toBe(true);
    });

    it('does not contain the verse after it', () => {
      expect(segmentContainsVerse(heading, makeRef(1, 3))).toBe(false);
    });

    it('does not contain the same verse number in another chapter', () => {
      expect(segmentContainsVerse(heading, makeRef(2, 2))).toBe(false);
    });
  });

  describe('a heading within a bridged verse', () => {
    const [, heading] = makeVerseBook([
      { sid: 'GEN 1:3', number: '3-4', text: 'Bridged verse.' },
      { heading: 's1', verseId: 'GEN 1:3', text: 'Heading' },
    ]).segments;

    it('contains the later verse of the bridge', () => {
      expect(segmentContainsVerse(heading, makeRef(1, 4))).toBe(true);
    });

    it('does not contain the verse after the bridge', () => {
      expect(segmentContainsVerse(heading, makeRef(1, 5))).toBe(false);
    });
  });
});

describe('firstVerseNumber', () => {
  it('returns the number of a plain verse label', () => {
    expect(firstVerseNumber('7')).toBe(7);
  });

  it('returns the first endpoint of a hyphenated range label', () => {
    expect(firstVerseNumber('3-4')).toBe(3);
  });

  it('returns the first endpoint of a range label written with an en-dash', () => {
    expect(firstVerseNumber('3–4')).toBe(3);
  });

  it('returns undefined for a label that begins with no digits', () => {
    expect(firstVerseNumber('')).toBeUndefined();
  });
});

describe('verseOfId', () => {
  it("names a token's verse", () => {
    expect(verseOfId('LUK 2:4:7')).toEqual({ book: 'LUK', chapterNum: 2, verseNum: 4 });
  });

  it("names a verse segment's verse", () => {
    expect(verseOfId('LUK 2:4')).toEqual({ book: 'LUK', chapterNum: 2, verseNum: 4 });
  });

  it('names the verse a heading is filed under', () => {
    expect(verseOfId('LUK 2:4/s1')).toEqual({ book: 'LUK', chapterNum: 2, verseNum: 4 });
  });

  it('names the verse a heading is filed under for a token in it', () => {
    expect(verseOfId('LUK 2:4/s1:0')).toEqual({ book: 'LUK', chapterNum: 2, verseNum: 4 });
  });
});

describe('positionOf', () => {
  it("reads a verse's SID as the verse at offset 0", () => {
    expect(positionOf('GEN 1:2')).toStrictEqual({ verse: 'GEN 1:2', offset: 0 });
  });

  it('reads a token ref as its verse and offset', () => {
    expect(positionOf('GEN 1:2:14')).toStrictEqual({ verse: 'GEN 1:2', offset: 14 });
  });
});

describe('tokensShareVerse', () => {
  it('matches tokens in one verse', () => {
    expect(tokensShareVerse('GEN 1:2:0', 'GEN 1:2:9')).toBe(true);
  });

  it('rejects tokens in different verses', () => {
    expect(tokensShareVerse('GEN 1:2:0', 'GEN 1:3:0')).toBe(false);
  });

  it.each([
    ['chapters', 'GEN 2:2:0'],
    ['books', 'EXO 1:2:0'],
  ])('rejects tokens in one verse number of different %s', (_, other) => {
    expect(tokensShareVerse('GEN 1:2:0', other)).toBe(false);
  });

  it('matches a heading token with a token of the verse its heading is filed under', () => {
    expect(tokensShareVerse('GEN 1:2/s1#2:0', 'GEN 1:2:9')).toBe(true);
  });

  it.each([
    ['a verse the bridge covers', 'GEN 1:3:9'],
    ['an overlapping bridge', 'GEN 1:3-4:0'],
  ])('matches a token in a bridge with a token of %s', (_, other) => {
    expect(tokensShareVerse('GEN 1:2-3:0', other)).toBe(true);
  });

  it('matches a token in a bridge that starts at a verse part with a token of a later verse it covers', () => {
    expect(tokensShareVerse('GEN 1:10b-12:0', 'GEN 1:11:0')).toBe(true);
  });

  it('rejects a token in a bridge and a token of a verse past its end', () => {
    expect(tokensShareVerse('GEN 1:2-3:0', 'GEN 1:4:0')).toBe(false);
  });
});
