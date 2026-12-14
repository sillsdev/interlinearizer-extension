import { VerseRef } from '@sillsdev/scripture';
import type {
  Book,
  FrontMatterParagraph,
  ScriptureRef,
  Segment,
  Token,
  TokenType,
} from 'interlinearizer';

import type { RawBook, RawHeading, RawVerse } from './usjBookExtractor';

/**
 * Unicode property classes that define a "word character" for tokenization purposes.
 *
 * Includes letters, numbers, combining marks, and join-control characters (U+200C ZWNJ / U+200D
 * ZWJ) so that Arabic, Farsi, and Indic script ligatures are not split mid-token.
 *
 * Note: U+02BC (modifier letter apostrophe) and U+02BB (ʻokina) are included in `\p{L}` and are
 * always word characters, despite appearing like punctuation.
 */
const CHAR_SET = String.raw`\p{L}\p{N}\p{M}\p{Join_Control}`;

/**
 * Includes U+0027 and U+2019 at word-initial and word-final positions to handle languages where
 * these characters represent a phonemic glottal stop or similar feature (e.g. Hebrew aleph in
 * romanization, various indigenous-language orthographies).
 *
 * Doesn't include hyphens/dashes.
 */
const GLOTTAL_SET = String.raw`\u0027\u2019`;

/**
 * Characters that join two halves of one word: apostrophes and the shorter hyphens.
 *
 * Excludes \u2012-\u2015, which separate two items rather than joining one word.
 *
 * Written as escapes so auto-formatters cannot convert them to typographic variants.
 */
const JOIN_SET = String.raw`\u0027\u002D\u2010\u2011\u2019`;

/**
 * Matches word tokens and punctuation tokens. Whitespace is not tokenized.
 *
 * A word token is a run of word characters, optionally extended through some leading/trailing
 * glottal characters and word-internal joiners (e.g., apostrophes and hyphens). A joiner is
 * absorbed into the surrounding word only when it is both preceded and followed by word characters.
 * Trailing joiners that are not in GLOTTAL_SET are left as standalone punctuation tokens.
 *
 * Multiple leading or trailing glottal characters are absorbed greedily. Leading hyphens are NOT
 * absorbed.
 *
 * Multiple consecutive word-internal joiners between word characters are absorbed greedily (e.g.
 * `a--b` → one token `a--b`).
 */
const TOKEN_RE = new RegExp(
  String.raw`(?:[${GLOTTAL_SET}]+(?=[${CHAR_SET}]))?[${CHAR_SET}]+(?:[${JOIN_SET}]+(?=[${CHAR_SET}])[${CHAR_SET}]+)*[${GLOTTAL_SET}]*|[^${CHAR_SET}\s]`,
  'gv',
);

/**
 * Tests whether a matched token string contains a word character, to classify it as `word` vs
 * `punctuation`.
 */
const WORD_CONTAIN_RE = new RegExp(`[${CHAR_SET}]`, 'v');

/**
 * Parses a USJ verse SID (e.g. `"GEN 1:1"`) into a {@link ScriptureRef}.
 *
 * @throws {SyntaxError} If `sid` is not a valid scripture reference string.
 */
function parseSid(sid: string): ScriptureRef {
  const { success, verseRef } = VerseRef.tryParse(sid);
  if (!success) throw new SyntaxError(`Invalid verse SID: "${sid}"`);
  return { book: verseRef.book, chapter: verseRef.chapterNum, verse: verseRef.verseNum };
}

/**
 * Splits a segment's plain text into an ordered array of {@link Token}s.
 *
 * Word tokens (`\p{L}\p{N}\p{M}\p{Join_Control}` runs) and punctuation tokens (any single non-word,
 * non-whitespace character) are emitted in document order. Whitespace is not tokenized. Character
 * offsets are zero-based UTF-16 code-unit indices into `text`; `charEnd` is exclusive.
 *
 * Each token inherits `writingSystem` from the book so that downstream consumers (renderers,
 * alignment tools) can identify the script without access to the parent book.
 *
 * @param text - The segment's baseline text.
 * @param refPrefix - Each token ref's prefix: the verse SID, e.g. `"GEN 1:1"`, a heading's id, or a
 *   front-matter paragraph's place in the book, e.g. `"GEN front2"`.
 * @param writingSystem - BCP 47 tag assigned to every emitted token.
 * @param refOffset - Offset of `text` within the text its refs count from.
 */
function tokenizeSegmentText(
  text: string,
  refPrefix: string,
  writingSystem: string,
  refOffset = 0,
): Token[] {
  return Array.from(text.matchAll(TOKEN_RE), (match) => {
    const surfaceText = match[0];
    const charStart = match.index;
    const charEnd = charStart + surfaceText.length;
    const type: TokenType = WORD_CONTAIN_RE.test(surfaceText) ? 'word' : 'punctuation';
    return {
      ref: `${refPrefix}:${refOffset + charStart}`,
      surfaceText,
      writingSystem,
      type,
      charStart,
      charEnd,
    };
  });
}

/**
 * Parses a SID of the book being tokenized.
 *
 * @throws {SyntaxError} If `sid` is not a valid scripture reference string, or names a book other
 *   than `bookCode`.
 */
function parseBookSid(sid: string, bookCode: string): ScriptureRef {
  const ref = parseSid(sid);
  if (ref.book !== bookCode) {
    throw new SyntaxError(`Verse SID "${sid}" does not match book code "${bookCode}"`);
  }
  return ref;
}

/**
 * Builds a verse's segment, with a single verse start at offset 0. A piece resuming the verse after
 * a mid-verse heading is keyed by its first token's ref and flags its verse start a continuation,
 * its token refs counting from the verse's start.
 *
 * @throws {SyntaxError} If `sid` is not a valid reference to a verse of this book.
 */
function verseSegment({ sid, number, text, charOffset }: RawVerse, rawBook: RawBook): Segment {
  const ref = parseBookSid(sid, rawBook.bookCode);
  if (charOffset !== undefined)
    return {
      id: `${sid}:${charOffset}`,
      startRef: { ...ref, charIndex: charOffset },
      endRef: { ...ref },
      baselineText: text,
      tokens: tokenizeSegmentText(text, sid, rawBook.writingSystem, charOffset),
      verseStarts: [{ charStart: 0, number, chapter: ref.chapter, isContinuation: true }],
    };
  return {
    id: sid,
    startRef: { ...ref },
    endRef: { ...ref },
    baselineText: text,
    tokens: tokenizeSegmentText(text, sid, rawBook.writingSystem),
    verseStarts: [{ charStart: 0, number, chapter: ref.chapter }],
  };
}

/**
 * Builds a heading's segment, anchored at its place in the verse it falls within.
 *
 * @throws {SyntaxError} If `verseId` is not a valid reference to a verse of this book.
 */
function headingSegment(
  { id, verseId, verseNumber, marker, charIndex, text }: RawHeading,
  rawBook: RawBook,
): Segment {
  const ref: ScriptureRef = { ...parseBookSid(verseId, rawBook.bookCode), charIndex };
  return {
    id,
    startRef: ref,
    endRef: { ...ref },
    baselineText: text,
    tokens: tokenizeSegmentText(text, id, rawBook.writingSystem),
    verseStarts: [],
    heading: { marker, verseId, verseNumber },
  };
}

/**
 * Tokenizes a {@link RawBook} into the interlinear model's `Book` (text layer only — no analysis).
 *
 * Each `RawVerse` becomes one `Segment`. The verse SID is parsed into `startRef` / `endRef` (both
 * equal — verse-level granularity — except a resumed piece's start, which carries its offset). The
 * verse text is split into `Token`s using Unicode-aware word/punctuation splitting; character
 * offsets are UTF-16 code-unit indices into `Segment.baselineText`. Each segment gets a single
 * `verseStarts` entry at offset 0 carrying the verse's rendered `number` and `chapter`.
 *
 * Each `RawHeading` becomes a heading `Segment` with no verse starts, its refs naming the verse it
 * falls within. Front-matter paragraphs are tokenized alike but kept apart from the segments.
 *
 * Invariant upheld for every token: `segment.baselineText.slice(token.charStart, token.charEnd) ===
 * token.surfaceText`.
 *
 * @throws {SyntaxError} If any verse SID cannot be parsed as a valid scripture reference.
 * @throws {SyntaxError} If any verse SID's book code does not match `rawBook.bookCode`.
 */
export function tokenizeBook(rawBook: RawBook): Book {
  const segments: Segment[] = rawBook.segments.map((raw) =>
    raw.kind === 'heading' ? headingSegment(raw, rawBook) : verseSegment(raw, rawBook),
  );

  const frontMatter = rawBook.frontMatter.map(
    ({ marker, text, headingId }, i): FrontMatterParagraph => ({
      marker,
      baselineText: text,
      tokens: tokenizeSegmentText(text, `${rawBook.bookCode} front${i}`, rawBook.writingSystem),
      ...(headingId !== undefined && { segmentId: headingId }),
    }),
  );

  return {
    id: rawBook.bookCode,
    bookRef: rawBook.bookCode,
    textVersion: rawBook.contentHash,
    segments,
    duplicateVerseIds: rawBook.duplicateVerseIds,
    invalidVerseIds: rawBook.invalidVerseIds,
    ...(frontMatter.length > 0 && { frontMatter }),
  };
}
