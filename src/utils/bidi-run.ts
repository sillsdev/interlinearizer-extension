import bidiFactory, { type BidiCharTypeName } from 'bidi-js';
import type { TextDirection } from '../components/TextDirectionContext';

const bidi = bidiFactory();

/**
 * For each bidi class, a Basic Multilingual Plane character of that class, to stand in for a
 * supplementary character. `bidi-js` classifies a string one UTF-16 code unit at a time and reads
 * either half of a surrogate pair as `L`.
 */
const BMP_STAND_IN: Record<BidiCharTypeName, string> = {
  L: 'a',
  R: 'א',
  AL: 'ا',
  EN: '0',
  ES: '+',
  ET: '#',
  AN: '\u0660',
  CS: ',',
  B: '\u2029',
  S: '\t',
  WS: ' ',
  ON: '!',
  BN: '\u200B',
  NSM: '\u0300',
  LRO: '\u202D',
  RLO: '\u202E',
  LRE: '\u202A',
  RLE: '\u202B',
  PDF: '\u202C',
  LRI: '\u2066',
  RLI: '\u2067',
  FSI: '\u2068',
  PDI: '\u2069',
};

/**
 * Makes a lookup that gives the direction of the run that `text.slice(start, end)` renders in,
 * within a paragraph flowing in `paragraph` direction.
 *
 * A slice takes the direction that the Unicode Bidirectional Algorithm resolves for its last
 * character. `start` must be less than `end`.
 */
export function runDirectionsOf(
  text: string,
  paragraph: TextDirection,
): (start: number, end: number) => TextDirection {
  // Two stand-ins per pair keep every level at its code unit's index in `text`.
  const classified = text.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, (pair) =>
    BMP_STAND_IN[bidi.getBidiCharTypeName(pair)].repeat(2),
  );
  const { levels } = bidi.getEmbeddingLevels(classified, paragraph);
  return (_start, end) => (levels[end - 1] % 2 ? 'rtl' : 'ltr');
}
