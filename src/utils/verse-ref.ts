import type { SerializedVerseRef } from '@sillsdev/scripture';
import type { ScriptureRef } from 'interlinearizer';
import type { OutlineSegment } from '../types/segment-pages';
import { verseOfTokenRef } from './reanchor-analysis';

/**
 * Whether the two refs name the same verse, bridging {@link ScriptureRef}'s `chapter`/`verse` field
 * names to {@link SerializedVerseRef}'s `chapterNum`/`verseNum`.
 */
export function isSameVerse(ref: ScriptureRef, scrRef: SerializedVerseRef): boolean {
  return (
    ref.book === scrRef.book && ref.chapter === scrRef.chapterNum && ref.verse === scrRef.verseNum
  );
}

/**
 * Parses the leading verse range out of a verbatim USJ verse label. `"7"` yields `7`–`7`, a
 * hyphenated range `"3-4"` yields `3`–`4`, and a range starting at a verse part, `"10b-12"`, yields
 * `10`–`12`. A label beginning with no digits (an empty or note-only marker) yields `undefined`.
 * The one place the label grammar is defined.
 */
function parseVerseLabel(verseStartNumber: string): { first: number; last: number } | undefined {
  // Accept an ASCII hyphen or any common Unicode dash (U+2010–U+2015: hyphen, non-breaking hyphen,
  // figure/en/em dash, horizontal bar) as the range separator: while USFM ranges are conventionally
  // ASCII-hyphenated, a source rendered with a typographic dash must still resolve its later verses
  // for containment. `\uXXXX` escapes keep auto-formatters from rewriting the dash characters.
  const match = /^(\d+)[a-z]?(?:[-\u2010-\u2015](\d+))?/.exec(verseStartNumber);
  if (!match) return undefined;
  const first = Number(match[1]);
  const last = match[2] === undefined ? first : Number(match[2]);
  return { first, last };
}

/**
 * The first verse number named by a verbatim USJ verse label, or `undefined` when the label names
 * no verse.
 */
export function firstVerseNumber(verseStartNumber: string): number | undefined {
  return parseVerseLabel(verseStartNumber)?.first;
}

/**
 * Whether a verbatim USJ verse label names the given verse. A range matches any verse between its
 * endpoints inclusive; a label that parses to no digits matches nothing.
 */
export function verseLabelCovers(verseStartNumber: string, verseNum: number): boolean {
  const range = parseVerseLabel(verseStartNumber);
  if (!range) return false;
  return verseNum >= range.first && verseNum <= range.last;
}

/**
 * Whether the segment contains the verse named by the ref. Used wherever a verse must resolve to
 * its owning segment, such as navigation and active-verse highlighting.
 *
 * Containment is tested against the segment's covered source verses rather than a lexicographic
 * start-to-end interval: for a cross-chapter merge (say `1:2`..`2:1`) the interval would over-claim
 * every verse in the start chapter above `2`. Character anchors are ignored, so every portion of a
 * split verse contains it.
 *
 * A heading contains every verse named by the verse marker it falls within.
 */
export function segmentContainsVerse(
  segment: Pick<OutlineSegment, 'startRef' | 'heading' | 'verseStarts'>,
  scrRef: SerializedVerseRef,
): boolean {
  if (segment.startRef.book !== scrRef.book) return false;
  if (segment.heading)
    return (
      segment.startRef.chapter === scrRef.chapterNum &&
      verseLabelCovers(segment.heading.verseNumber, scrRef.verseNum)
    );
  return segment.verseStarts.some(
    (vs) => vs.chapter === scrRef.chapterNum && verseLabelCovers(vs.number, scrRef.verseNum),
  );
}

/**
 * Converts an internal {@link ScriptureRef} to the platform's {@link SerializedVerseRef} shape,
 * dropping any character anchor.
 */
export function toSerializedVerseRef(ref: ScriptureRef): SerializedVerseRef {
  return { book: ref.book, chapterNum: ref.chapter, verseNum: ref.verse };
}

/**
 * Reads the verse and character offset that a segment id or token ref names. A verse's SID names
 * offset `0`. A token ref, or the id of a segment that begins mid-verse, is the SID followed by `:`
 * and the offset.
 */
export function positionOf(id: string): { verse: string; offset: number } {
  const refPart = id.slice(id.indexOf(' ') + 1);
  if (refPart.split(':').length < 3) return { verse: id, offset: 0 };
  const verse = verseOfTokenRef(id);
  return { verse, offset: Number(id.slice(verse.length + 1)) };
}

/** The verse a token ref or segment id names, a heading's being the verse it is filed under. */
export function verseOfId(id: string): SerializedVerseRef {
  const space = id.indexOf(' ');
  const [chapter, verse] = id.slice(space + 1).split(':');
  return {
    book: id.slice(0, space),
    chapterNum: Number(chapter),
    /* v8 ignore next -- every id the text yields names a verse number */
    verseNum: firstVerseNumber(verse) ?? 0,
  };
}

/**
 * Whether two token refs fall in a common verse: the same book and chapter, with verse labels that
 * name at least one verse in common. A heading's token counts as being in the verse that its
 * heading is filed under.
 */
export function tokensShareVerse(tokenRefA: string, tokenRefB: string): boolean {
  const verseLabelsA = verseLabelsOf(tokenRefA);
  const verseLabelsB = verseLabelsOf(tokenRefB);
  if (verseLabelsA.bookAndChapter !== verseLabelsB.bookAndChapter) return false;
  const rangeA = parseVerseLabel(verseLabelsA.label);
  const rangeB = parseVerseLabel(verseLabelsB.label);
  /* v8 ignore next -- every token ref the text yields names a verse number */
  if (!rangeA || !rangeB) return false;
  return rangeA.first <= rangeB.last && rangeB.first <= rangeA.last;
}

/** Splits a token ref into its book and chapter, and its verse label with any heading suffix cut. */
function verseLabelsOf(tokenRef: string): { bookAndChapter: string; label: string } {
  const [bookAndChapter, versePart] = tokenRef.split(':');
  return { bookAndChapter, label: versePart.split('/')[0] };
}
