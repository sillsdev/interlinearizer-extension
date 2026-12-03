import { runDirectionsOf } from '../../utils/bidi-run';

/** The direction of the slice `text.slice(start, end)`. */
function runDirectionOfSlice(text: string, start: number, end: number, paragraph: 'ltr' | 'rtl') {
  return runDirectionsOf(text, paragraph)(start, end);
}

/** The direction of the first `' '` in `text`. */
function spaceDirection(text: string, paragraph: 'ltr' | 'rtl') {
  const start = text.indexOf(' ');
  return runDirectionOfSlice(text, start, start + 1, paragraph);
}

describe('runDirectionsOf', () => {
  it('gives a space between two Latin words LTR in RTL text', () => {
    expect(spaceDirection('abc def', 'rtl')).toBe('ltr');
  });

  it('gives a space between two Hebrew words RTL in LTR text', () => {
    expect(spaceDirection('שלום עולם', 'ltr')).toBe('rtl');
  });

  it('gives a space between an Adlam word and a Latin word the paragraph direction', () => {
    expect(spaceDirection('𞤀𞤣 abc', 'rtl')).toBe('rtl');
  });

  it('gives a space between two Adlam words RTL in LTR text', () => {
    expect(spaceDirection('𞤀𞤣 𞤤𞤢', 'ltr')).toBe('rtl');
  });

  it('gives a space between words of opposite directions the paragraph direction', () => {
    expect(spaceDirection('abc עולם', 'rtl')).toBe('rtl');
    expect(spaceDirection('abc עולם', 'ltr')).toBe('ltr');
  });

  it('gives a slice holding letters the direction of its last letter', () => {
    expect(runDirectionOfSlice('שלוםabc', 0, 7, 'rtl')).toBe('ltr');
    expect(runDirectionOfSlice('abcשלום', 0, 7, 'ltr')).toBe('rtl');
  });
});
