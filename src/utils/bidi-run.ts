import bidiFactory from 'bidi-js';
import type { TextDirection } from '../components/TextDirectionContext';

const bidi = bidiFactory();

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
  const { levels } = bidi.getEmbeddingLevels(text, paragraph);
  return (_start, end) => (levels[end - 1] % 2 ? 'rtl' : 'ltr');
}
