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

/** The direction of the `' '` just before `word` in `text`. */
function spaceBeforeDirection(text: string, word: string, paragraph: 'ltr' | 'rtl') {
  const end = text.indexOf(word);
  return runDirectionOfSlice(text, end - 1, end, paragraph);
}

describe('runDirectionsOf', () => {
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

  it('treats Persian digits after a Latin letter as LTR', () => {
    expect(spaceDirection('read۱۲ کتاب', 'ltr')).toBe('ltr');
  });

  it('treats Persian digits after a Persian letter as RTL', () => {
    expect(spaceDirection('کتاب۱۲ read', 'rtl')).toBe('rtl');
  });

  it('does not let Arabic-Indic digits decide the direction of European digits after them', () => {
    expect(spaceDirection('abc١٢12 def', 'rtl')).toBe('ltr');
  });

  it('treats Devanagari digits as LTR, even after a Hebrew letter', () => {
    expect(spaceDirection('ש१२ abc', 'rtl')).toBe('ltr');
  });

  it.each(['؟', '؛', '׃'])('treats the punctuation mark %s as RTL', (mark) => {
    expect(spaceDirection(`abc${mark} def`, 'rtl')).toBe('rtl');
  });

  it('treats a left-to-right mark as LTR', () => {
    expect(spaceBeforeDirection('Why؟ \u200E12 שלום', 'שלום', 'ltr')).toBe('ltr');
  });

  it('treats a Roman numeral as LTR', () => {
    expect(spaceBeforeDirection('Why؟ Ⅳ שלום', 'שלום', 'ltr')).toBe('ltr');
  });

  it('gives brackets around opposite-direction text the paragraph direction after paragraph-direction text', () => {
    expect(spaceBeforeDirection('שלום (abc) def', 'def', 'rtl')).toBe('rtl');
    expect(spaceBeforeDirection('abc (שלום) עולם', 'עולם', 'ltr')).toBe('ltr');
  });

  it('gives brackets around opposite-direction text that direction when text of that direction precedes them', () => {
    expect(spaceBeforeDirection('abc (def) ghi', 'ghi', 'rtl')).toBe('ltr');
  });

  it('gives brackets around opposite-direction text the paragraph direction with no text before them', () => {
    expect(spaceBeforeDirection('(abc) def', 'def', 'rtl')).toBe('rtl');
  });

  it('gives brackets holding paragraph-direction text the paragraph direction', () => {
    expect(spaceBeforeDirection('abc (שלום def) ghi', 'ghi', 'rtl')).toBe('rtl');
  });

  it('leaves brackets holding no strong text neutral', () => {
    expect(spaceBeforeDirection('abc (,) def', 'def', 'rtl')).toBe('ltr');
  });

  it('leaves an unmatched closing bracket neutral', () => {
    expect(spaceBeforeDirection('שלום abc) def', 'def', 'rtl')).toBe('ltr');
  });

  it("gives a slice holding a paired bracket the bracket's direction", () => {
    const text = 'שלום (abc) def';
    expect(runDirectionOfSlice(text, text.indexOf(')'), text.indexOf('def'), 'rtl')).toBe('rtl');
  });

  it('resolves an outer bracket pair before the pair nested in it', () => {
    const text = 'abc ((def) שלום) ghi';
    const close = text.indexOf(')');
    expect(runDirectionOfSlice(text, close, close + 1, 'rtl')).toBe('rtl');
  });
});
