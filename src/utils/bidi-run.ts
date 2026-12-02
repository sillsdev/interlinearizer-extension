import type { TextDirection } from '../components/TextDirectionContext';

/** Letters of the scripts that Unicode gives a strong right-to-left bidi class. */
const RTL_LETTER =
  /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Samaritan}\p{Script=Mandaic}\p{Script=Adlam}\p{Script=Hanifi_Rohingya}\p{Script=Mende_Kikakui}\p{Script=Yezidi}]/u;

/** Arabic-script digits, which take a right-to-left run's direction wherever they stand. */
const ARABIC_DIGIT = /[\p{Script=Arabic}\p{Script=Thaana}]/u;

/**
 * How a character steers the direction of the neutrals beside it.
 *
 * @returns `'ltr'` or `'rtl'` for a strong letter or an Arabic-script digit. `'digit'` for a
 *   European digit, whose direction depends on the letter before it. Undefined for a neutral.
 */
function directionClass(char: string): TextDirection | 'digit' | undefined {
  if (/\p{Nd}/u.test(char)) return ARABIC_DIGIT.test(char) ? 'rtl' : 'digit';
  if (!/\p{L}/u.test(char)) return undefined;
  return RTL_LETTER.test(char) ? 'rtl' : 'ltr';
}

/** The direction of the last strong letter in `text`, or `paragraph` when it has none. */
function lastStrongDirection(text: string, paragraph: TextDirection): TextDirection {
  const chars = [...text];
  for (let i = chars.length - 1; i >= 0; i -= 1) {
    const found = directionClass(chars[i]);
    if (found === 'ltr' || found === 'rtl') return found;
  }
  return paragraph;
}

/**
 * The direction that a European digit following `textBefore` gives the neutrals beside it:
 * left-to-right after a left-to-right letter, and right-to-left otherwise.
 */
function digitDirection(textBefore: string, paragraph: TextDirection): TextDirection {
  return lastStrongDirection(textBefore, paragraph) === 'ltr' ? 'ltr' : 'rtl';
}

/** The direction that the last letter or digit of `text` gives the neutrals after it. */
function directionBefore(text: string, paragraph: TextDirection): TextDirection {
  const chars = [...text];
  for (let i = chars.length - 1; i >= 0; i -= 1) {
    const found = directionClass(chars[i]);
    if (found === 'digit') return digitDirection(chars.slice(0, i).join(''), paragraph);
    if (found) return found;
  }
  return paragraph;
}

/**
 * The direction that the first letter or digit of a text gives the neutrals before it.
 *
 * @param text - The text whose first letter or digit decides the direction.
 * @param textBefore - The text that precedes `text`, which decides a leading European digit's
 *   direction.
 * @param paragraph - The direction to fall back on when `text` holds no letter or digit.
 */
function directionAfter(text: string, textBefore: string, paragraph: TextDirection): TextDirection {
  const chars = [...text];
  for (let i = 0; i < chars.length; i += 1) {
    const found = directionClass(chars[i]);
    if (found === 'digit') {
      return digitDirection(textBefore + chars.slice(0, i).join(''), paragraph);
    }
    if (found) return found;
  }
  return paragraph;
}

/**
 * The direction of the run that the slice `text.slice(start, end)` renders in, within a paragraph
 * flowing in `paragraph` direction. A slice holding a letter takes its last letter's direction. A
 * neutral slice takes the direction of the letters on both sides when they agree, and the
 * paragraph's otherwise, as the Unicode Bidirectional Algorithm resolves neutrals. Isolates,
 * embeddings and the rarer weak types are ignored.
 */
export function runDirectionOfSlice(
  text: string,
  start: number,
  end: number,
  paragraph: TextDirection,
): TextDirection {
  const slice = text.slice(start, end);
  const isStrong = (char: string) => {
    const found = directionClass(char);
    return found === 'ltr' || found === 'rtl';
  };
  if ([...slice].some(isStrong)) return lastStrongDirection(slice, paragraph);
  const leading = directionBefore(text.slice(0, end), paragraph);
  const trailing = directionAfter(text.slice(end), text.slice(0, end), paragraph);
  return leading === trailing ? leading : paragraph;
}
