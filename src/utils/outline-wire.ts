import type { BookOutline, OutlineSegment } from '../types/segment-pages';

/**
 * A segment that starts one verse at its first character and is keyed by that verse, as `[chapter,
 * verse, tokenCount, wordTokenCount, textLength, flags, orphanedCardCount]`. `flags` adds
 * {@link STALE_GLOSS} for `hasStaleGloss` and {@link STALE_FREE_TRANSLATION} for
 * `hasStaleFreeTranslation`. Trailing zeros after `textLength` are left off.
 */
type VerseRow = readonly number[];

/** A book outline as it crosses PAPI: a verse segment as a {@link VerseRow}, any other whole. */
type WireOutline = Omit<BookOutline, 'segments'> & {
  segments: readonly (VerseRow | OutlineSegment)[];
};

const STALE_GLOSS = 1;
const STALE_FREE_TRANSLATION = 2;

/** The keys that a segment may hold and still be written as a {@link VerseRow}. */
const VERSE_SEGMENT_KEYS = new Set([
  'id',
  'startRef',
  'verseStarts',
  'tokenCount',
  'wordTokenCount',
  'textLength',
  'orphanedCardCount',
  'hasStaleGloss',
  'hasStaleFreeTranslation',
]);

function hasOnlyKeys(value: object, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => key in value);
}

/** The segment as a {@link VerseRow}, or `undefined` when a row would not give it back exactly. */
function verseRowOf(bookRef: string, segment: OutlineSegment): VerseRow | undefined {
  const { id, startRef, verseStarts } = segment;
  const { chapter, verse } = startRef;
  const [verseStart] = verseStarts;
  if (
    !Object.keys(segment).every((key) => VERSE_SEGMENT_KEYS.has(key)) ||
    !hasOnlyKeys(startRef, ['book', 'chapter', 'verse']) ||
    startRef.book !== bookRef ||
    id !== `${bookRef} ${chapter}:${verse}` ||
    verseStarts.length !== 1 ||
    !hasOnlyKeys(verseStart, ['charStart', 'number', 'chapter']) ||
    verseStart.charStart !== 0 ||
    verseStart.number !== String(verse) ||
    verseStart.chapter !== chapter
  )
    return undefined;
  const row = [
    chapter,
    verse,
    segment.tokenCount,
    segment.wordTokenCount,
    segment.textLength,
    (segment.hasStaleGloss ? STALE_GLOSS : 0) +
      (segment.hasStaleFreeTranslation ? STALE_FREE_TRANSLATION : 0),
    segment.orphanedCardCount ?? 0,
  ];
  while (row.length > 5 && row[row.length - 1] === 0) row.pop();
  return row;
}

function isVerseRow(segment: VerseRow | OutlineSegment): segment is VerseRow {
  return Array.isArray(segment);
}

function segmentOfRow(bookRef: string, row: VerseRow): OutlineSegment {
  const [chapter, verse, tokenCount, wordTokenCount, textLength, flags = 0, orphanedCardCount] =
    row;
  return {
    id: `${bookRef} ${chapter}:${verse}`,
    startRef: { book: bookRef, chapter, verse },
    verseStarts: [{ charStart: 0, number: String(verse), chapter }],
    tokenCount,
    wordTokenCount,
    textLength,
    ...(orphanedCardCount !== undefined && { orphanedCardCount }),
    ...(flags % 2 === STALE_GLOSS && { hasStaleGloss: true }),
    ...(flags >= STALE_FREE_TRANSLATION && { hasStaleFreeTranslation: true }),
  };
}

/**
 * Writes an outline as a JSON string for PAPI, with each verse segment as a row of numbers rather
 * than an object repeating its field names. {@link decodeBookOutline} reads it back.
 */
export function encodeBookOutline(outline: BookOutline): string {
  const wire: WireOutline = {
    ...outline,
    segments: outline.segments.map((segment) => verseRowOf(outline.bookRef, segment) ?? segment),
  };
  return JSON.stringify(wire);
}

/** Reads an outline that {@link encodeBookOutline} wrote. */
export function decodeBookOutline(json: string): BookOutline {
  const wire: WireOutline = JSON.parse(json);
  return {
    ...wire,
    segments: wire.segments.map((segment) =>
      isVerseRow(segment) ? segmentOfRow(wire.bookRef, segment) : segment,
    ),
  };
}
