import type { TextDirection } from '../components/TextDirectionContext';

/**
 * Scripts whose letters, and digits not classed below, Unicode gives a strong right-to-left bidi
 * class.
 */
const RTL_SCRIPT =
  /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Samaritan}\p{Script=Mandaic}\p{Script=Adlam}\p{Script=Hanifi_Rohingya}\p{Script=Mende_Kikakui}\p{Script=Yezidi}]/u;

/**
 * Other characters that have a strong left-to-right bidi class, such as `Ⅳ` and the left-to-right
 * mark.
 */
const LTR_OTHER = /[\p{Nl}\u200E]/u;

/** Other characters that have a strong right-to-left bidi class, such as `؟` and `׃`. */
const RTL_OTHER =
  /[\u05BE\u05C0\u05C3\u05C6\u05F3\u05F4\u0608\u060B\u060D\u061B-\u061F\u0640\u066D\u06D4\u06FD\u06FE\u0700-\u070D\u070F\u07FE\u07FF\u0830-\u083E\u085E\u0888\u200F\uFBB2-\uFBC2\uFDFC]/u;

/** Characters of the Arabic Number bidi class, which count as right-to-left wherever they stand. */
const ARABIC_NUMBER =
  /[\u0600-\u0605\u0660-\u0669\u066B\u066C\u06DD\u0890\u0891\u08E2\u{10D30}-\u{10D39}\u{10D40}-\u{10D49}\u{10E60}-\u{10E7E}]/u;

/**
 * Digits of the European Number bidi class, Persian digits included. Their direction is that of the
 * strong character before them, or the paragraph's when there is none.
 */
const EUROPEAN_DIGIT = /[0-9\u06F0-\u06F9\uFF10-\uFF19\u{1D7CE}-\u{1D7FF}\u{1FBF0}-\u{1FBF9}]/u;

/** The closing bracket of each opening bracket that is paired when resolving directions. */
const CLOSING_BRACKET = new Map([
  ['(', ')'],
  ['[', ']'],
  ['{', '}'],
]);

/**
 * How a character steers the direction of the neutrals beside it.
 *
 * @returns `'ltr'` or `'rtl'` for a strong character. `'an'` for an Arabic Number, `'en'` for a
 *   European digit. Undefined for a neutral.
 */
function directionClass(char: string): TextDirection | 'an' | 'en' | undefined {
  if (ARABIC_NUMBER.test(char)) return 'an';
  if (EUROPEAN_DIGIT.test(char)) return 'en';
  if (RTL_OTHER.test(char)) return 'rtl';
  if (LTR_OTHER.test(char)) return 'ltr';
  if (!/[\p{L}\p{Nd}]/u.test(char)) return undefined;
  return RTL_SCRIPT.test(char) ? 'rtl' : 'ltr';
}

/** The last direction in `directions` at or before `start`, or undefined when there is none. */
function lastDirection(
  directions: readonly (TextDirection | undefined)[],
  start: number,
): TextDirection | undefined {
  for (let i = start; i >= 0; i -= 1) if (directions[i]) return directions[i];
  return undefined;
}

/**
 * The direction that each character of `text` gives the neutrals beside it, indexed by UTF-16
 * offset.
 *
 * A neutral has no entry, nor does the second half of a surrogate pair. A European digit takes the
 * direction of the strong character before it, or `paragraph` when there is none. A bracket pair
 * takes the direction that the bidi algorithm's rule N0 gives it.
 */
function resolveDirections(text: string, paragraph: TextDirection): (TextDirection | undefined)[] {
  const directions: (TextDirection | undefined)[] = [];
  const openers: { closer: string; index: number }[] = [];
  const pairs: [number, number][] = [];
  let lastStrong = paragraph;
  let index = 0;
  [...text].forEach((char) => {
    const found = directionClass(char);
    if (found === 'en') directions[index] = lastStrong;
    else if (found === 'an') directions[index] = 'rtl';
    else if (found) {
      directions[index] = found;
      lastStrong = found;
    } else {
      const closer = CLOSING_BRACKET.get(char);
      if (closer) openers.push({ closer, index });
      else {
        const opener = openers.findLastIndex((entry) => entry.closer === char);
        if (opener >= 0) {
          pairs.push([openers[opener].index, index]);
          openers.length = opener;
        }
      }
    }
    index += char.length;
  });
  pairs
    .sort((a, b) => a[0] - b[0])
    .forEach(([open, close]) => {
      const inside = directions.slice(open + 1, close);
      let direction: TextDirection;
      if (inside.includes(paragraph)) direction = paragraph;
      else {
        const opposite = inside.find((found) => found !== undefined);
        if (!opposite) return;
        direction = lastDirection(directions, open - 1) === opposite ? opposite : paragraph;
      }
      directions[open] = direction;
      directions[close] = direction;
    });
  return directions;
}

/** The first direction in `directions` at or after `start`, or undefined when there is none. */
function nextDirection(
  directions: readonly (TextDirection | undefined)[],
  start: number,
): TextDirection | undefined {
  for (let i = start; i < directions.length; i += 1) if (directions[i]) return directions[i];
  return undefined;
}

/**
 * Makes a lookup that gives the direction of the run that `text.slice(start, end)` renders in,
 * within a paragraph flowing in `paragraph` direction.
 *
 * A slice holding a strongly directional character, digit or paired bracket takes the direction
 * resolved for the last one. A neutral slice takes the direction of the text on both sides when
 * they agree, and the paragraph's otherwise, as the Unicode Bidirectional Algorithm resolves
 * neutrals. Isolates, embeddings, the rarer weak types, and brackets missing from
 * {@link CLOSING_BRACKET} are ignored.
 */
export function runDirectionsOf(
  text: string,
  paragraph: TextDirection,
): (start: number, end: number) => TextDirection {
  const directions = resolveDirections(text, paragraph);
  return (start, end) => {
    for (let i = end - 1; i >= start; i -= 1) {
      const inSlice = directions[i];
      if (inSlice) return inSlice;
    }
    const leading = lastDirection(directions, start - 1) ?? paragraph;
    const trailing = nextDirection(directions, end) ?? paragraph;
    return leading === trailing ? leading : paragraph;
  };
}
