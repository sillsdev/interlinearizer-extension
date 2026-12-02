import { runDirectionOfSlice } from '../../utils/bidi-run';

/** The direction of the first `' '` in `text`. */
function spaceDirection(text: string, paragraph: 'ltr' | 'rtl') {
  const start = text.indexOf(' ');
  return runDirectionOfSlice(text, start, start + 1, paragraph);
}

describe('runDirectionOfSlice', () => {
  it('gives a space between two Latin words LTR in RTL text', () => {
    expect(spaceDirection('abc def', 'rtl')).toBe('ltr');
  });

  it('gives a space between two Hebrew words RTL in LTR text', () => {
    expect(spaceDirection('שלום עולם', 'ltr')).toBe('rtl');
  });

  it('gives a space between words of opposite directions the paragraph direction', () => {
    expect(spaceDirection('abc עולם', 'rtl')).toBe('rtl');
    expect(spaceDirection('abc עולם', 'ltr')).toBe('ltr');
  });

  it('looks past neutrals to the nearest letters on both sides', () => {
    expect(spaceDirection('abc, "def', 'rtl')).toBe('ltr');
  });

  it('gives a space at the end of the text the paragraph direction when the letter before differs', () => {
    expect(runDirectionOfSlice('abc ', 3, 4, 'rtl')).toBe('rtl');
  });

  it('gives a space at the start of the text the paragraph direction when the letter after differs', () => {
    expect(runDirectionOfSlice(' abc', 0, 1, 'rtl')).toBe('rtl');
  });

  it('gives a slice holding a letter the direction of its last letter', () => {
    expect(runDirectionOfSlice('שלוםabc', 0, 7, 'rtl')).toBe('ltr');
    expect(runDirectionOfSlice('abcשלום', 0, 7, 'ltr')).toBe('rtl');
  });

  it('treats European digits after the space and a Latin letter as LTR', () => {
    expect(spaceDirection('abc 12', 'rtl')).toBe('ltr');
  });

  it('treats European digits before the space and after a Latin letter as LTR', () => {
    expect(spaceDirection('a1 def', 'rtl')).toBe('ltr');
  });

  it('treats European digits after the space and a Hebrew letter as RTL', () => {
    expect(spaceDirection('שלום 12', 'ltr')).toBe('rtl');
  });

  it('treats European digits before the space and after a Hebrew letter as RTL', () => {
    expect(spaceDirection('ש1 עולם', 'ltr')).toBe('rtl');
  });

  it('treats European digits with no letter before them as RTL in RTL text', () => {
    expect(spaceDirection('12 שלום', 'rtl')).toBe('rtl');
  });

  it('treats Arabic-Indic digits as RTL, even after a Latin letter', () => {
    expect(spaceDirection('abc ١٢', 'rtl')).toBe('rtl');
  });

  it('treats Arabic-Indic digits on both sides of the space as RTL in LTR text', () => {
    expect(spaceDirection('١٢ ١٢', 'ltr')).toBe('rtl');
  });
});
