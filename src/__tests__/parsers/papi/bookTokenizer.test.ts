/// <reference types="jest" />

import { tokenizeBook } from 'parsers/papi/bookTokenizer';
import type { RawBook } from 'parsers/papi/usjBookExtractor';
import { makeRawBook } from '../../test-helpers';

describe('tokenizeBook', () => {
  it('maps bookCode and contentHash onto the Book', () => {
    const raw = makeRawBook([]);
    const book = tokenizeBook(raw);
    expect(book.bookRef).toBe('GEN');
    expect(book.id).toBe('GEN');
    expect(book.textVersion).toBe('abc123');
  });

  it('produces no segments when there are no verses', () => {
    expect(tokenizeBook(makeRawBook([])).segments).toEqual([]);
  });

  it('forwards duplicate verse SIDs onto the Book', () => {
    const raw = { ...makeRawBook([{ sid: 'GEN 1:1', text: 'First.' }]) };
    raw.duplicateVerseIds = ['GEN 1:1'];
    expect(tokenizeBook(raw).duplicateVerseIds).toEqual(['GEN 1:1']);
  });

  it('reports no duplicate verse SIDs when the raw book has none', () => {
    expect(
      tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text: 'First.' }])).duplicateVerseIds,
    ).toEqual([]);
  });

  it('forwards invalid verse SIDs onto the Book', () => {
    const raw = {
      ...makeRawBook([{ sid: 'GEN 1:1', text: 'First.' }]),
      invalidVerseIds: ['GEN 1:'],
    };
    expect(tokenizeBook(raw).invalidVerseIds).toEqual(['GEN 1:']);
  });

  it('produces one segment per verse in order', () => {
    const raw = makeRawBook([
      { sid: 'GEN 1:1', text: 'First.' },
      { sid: 'GEN 1:2', text: 'Second.' },
    ]);
    const { segments } = tokenizeBook(raw);
    expect(segments).toHaveLength(2);
    expect(segments[0].id).toBe('GEN 1:1');
    expect(segments[1].id).toBe('GEN 1:2');
  });

  it('sets baselineText to the raw verse text', () => {
    const text =
      'Then Jacob went on his journey, and came into the land of the people of the east.';
    const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 29:1', text }]));
    expect(segments[0].baselineText).toBe(text);
  });

  it('sets startRef and endRef from the verse SID', () => {
    const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text: 'Hello.' }]));
    expect(segments[0].startRef).toEqual({ book: 'GEN', chapter: 1, verse: 1 });
    expect(segments[0].endRef).toEqual({ book: 'GEN', chapter: 1, verse: 1 });
  });

  it('records a single verse start at offset 0 carrying the verbatim number', () => {
    const { segments } = tokenizeBook(
      makeRawBook([{ sid: 'GEN 1:3', number: '3-4', text: 'Combined verse.' }]),
    );
    expect(segments[0].verseStarts).toEqual([{ charStart: 0, number: '3-4', chapter: 1 }]);
  });

  it('tokenizes front matter apart from the segments, naming the heading a paragraph became', () => {
    const book = tokenizeBook(
      makeRawBook(
        [
          { heading: 'mt1', verseId: 'GEN 1:0', text: 'The Book' },
          { sid: 'GEN 1:1', text: 'Light.' },
        ],
        [
          { marker: 'id', text: 'English' },
          { marker: 'mt1', text: 'The Book', headingId: 'GEN 1:0/mt1' },
        ],
      ),
    );
    expect(book.segments.map((segment) => segment.id)).toEqual(['GEN 1:0/mt1', 'GEN 1:1']);
    expect(
      book.frontMatter?.map(({ marker, baselineText, segmentId }) => [
        marker,
        baselineText,
        segmentId,
      ]),
    ).toEqual([
      ['id', 'English', undefined],
      ['mt1', 'The Book', 'GEN 1:0/mt1'],
    ]);
    expect(book.frontMatter?.[1].tokens.map(({ ref, surfaceText }) => [ref, surfaceText])).toEqual([
      ['GEN front1:0', 'The'],
      ['GEN front1:4', 'Book'],
    ]);
  });

  it('gives a book with no front matter none', () => {
    expect(tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text: 'Light.' }]))).not.toHaveProperty(
      'frontMatter',
    );
  });

  it('builds a verse-0 segment from a verse-0 SID (Psalm superscription)', () => {
    const raw: RawBook = {
      bookCode: 'PSA',
      writingSystem: 'en',
      contentHash: 'abc123',
      duplicateVerseIds: [],
      invalidVerseIds: [],
      frontMatter: [],
      segments: [{ kind: 'verse', sid: 'PSA 3:0', number: '0', text: 'A Psalm by David.' }],
    };
    const { segments } = tokenizeBook(raw);
    expect(segments).toHaveLength(1);
    expect(segments[0].id).toBe('PSA 3:0');
    expect(segments[0].startRef).toEqual({ book: 'PSA', chapter: 3, verse: 0 });
    expect(segments[0].endRef).toEqual({ book: 'PSA', chapter: 3, verse: 0 });
    expect(segments[0].tokens.map((t) => t.surfaceText)).toEqual([
      'A',
      'Psalm',
      'by',
      'David',
      '.',
    ]);
  });

  it('upholds the charStart/charEnd invariant for every token', () => {
    const text = 'They came to Elim, where there were twelve springs of water.';
    const { segments } = tokenizeBook(makeRawBook([{ sid: 'EXO 15:27', text }]));
    segments[0].tokens.forEach((token) =>
      expect(text.slice(token.charStart, token.charEnd)).toBe(token.surfaceText),
    );
  });

  it('labels word tokens as word', () => {
    const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text: 'Hello world' }]));
    const { tokens } = segments[0];
    expect(tokens.length).toBeGreaterThan(0);
    expect(tokens.every((t) => t.type === 'word')).toBe(true);
  });

  it('labels punctuation tokens as punctuation', () => {
    const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text: '., ;!' }]));
    const { tokens } = segments[0];
    expect(tokens.length).toBeGreaterThan(0);
    expect(tokens.every((t) => t.type === 'punctuation')).toBe(true);
  });

  it('produces mixed word and punctuation tokens in the correct order', () => {
    const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text: 'Hello, world.' }]));
    const types = segments[0].tokens.map((t) => t.type);
    expect(types).toEqual(['word', 'punctuation', 'word', 'punctuation']);
  });

  it('does not produce tokens for whitespace', () => {
    const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text: '   ' }]));
    expect(segments[0].tokens).toEqual([]);
  });

  it('gives every token a unique ref that can be used to look it up', () => {
    const text = 'A B C.';
    const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text }]));
    const { tokens } = segments[0];
    const refs = tokens.map((t) => t.ref);
    expect(new Set(refs).size).toBe(refs.length);
    refs.forEach((ref, i) => {
      expect(tokens.find((t) => t.ref === ref)).toBe(tokens[i]);
    });
  });

  it('assigns unique refs across segments', () => {
    const raw = makeRawBook([
      { sid: 'GEN 1:1', text: 'Word.' },
      { sid: 'GEN 1:2', text: 'Word.' },
    ]);
    const book = tokenizeBook(raw);
    book.segments.forEach((s) => {
      s.tokens.forEach((t) => {
        expect(t.ref.startsWith(s.id)).toBe(true);
      });
    });
    const refs = book.segments.flatMap((s) => s.tokens.map((t) => t.ref));
    expect(new Set(refs).size).toBe(refs.length);
  });

  it('assigns writingSystem to every token', () => {
    const raw: RawBook = {
      ...makeRawBook([{ sid: 'GEN 1:1', text: 'Hello.' }]),
      writingSystem: 'kmr',
    };
    const { segments } = tokenizeBook(raw);
    const { tokens } = segments[0];
    expect(tokens.length).toBeGreaterThan(0);
    expect(tokens.every((t) => t.writingSystem === 'kmr')).toBe(true);
  });

  it('produces an empty token list for an empty verse', () => {
    const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text: '' }]));
    expect(segments[0].tokens).toEqual([]);
  });

  it('handles Unicode letters (non-ASCII word characters)', () => {
    const text = 'Ελληνικά.';
    const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text }]));
    const wordTokens = segments[0].tokens.filter((t) => t.type === 'word');
    const punctTokens = segments[0].tokens.filter((t) => t.type === 'punctuation');
    expect(wordTokens).toHaveLength(1);
    expect(wordTokens[0].surfaceText).toBe('Ελληνικά');
    expect(punctTokens).toHaveLength(1);
    expect(punctTokens[0].surfaceText).toBe('.');
    expect(punctTokens[0].type).toBe('punctuation');
  });

  it('treats a combining-mark sequence as a single word token', () => {
    // 'ñ' is the letter n followed by a combining tilde (U+0303).
    // the combining mark must be absorbed so the whole sequence is one token, not split.
    const text = 'ñ';
    expect(text.length).toBe(2); // n (U+006E) + combining tilde (U+0303)
    const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text }]));
    expect(segments[0].tokens).toHaveLength(1);
    expect(segments[0].tokens[0].type).toBe('word');
    expect(segments[0].tokens[0].surfaceText).toBe('ñ');
  });

  it('throws when a verse SID book code does not match rawBook.bookCode', () => {
    const raw: RawBook = { ...makeRawBook([{ sid: 'EXO 1:1', text: 'text' }]), bookCode: 'GEN' };
    expect(() => tokenizeBook(raw)).toThrow(
      expect.objectContaining({
        name: 'SyntaxError',
        message: expect.stringContaining('does not match book code'),
      }),
    );
  });

  it.each(['GEN 1:', 'not-a-ref', ''])('throws on malformed verse SID "%s"', (sid) => {
    expect(() => tokenizeBook(makeRawBook([{ sid, text: 'text' }]))).toThrow(SyntaxError);
  });

  describe('headings', () => {
    const book = tokenizeBook(
      makeRawBook([
        { sid: 'GEN 29:14', text: 'He lived with him for a month.' },
        { heading: 's1', verseId: 'GEN 29:14', text: 'Jacob Serves Laban' },
        { sid: 'GEN 29:15', text: 'Laban said to Jacob.' },
      ]),
    );
    const heading = book.segments[1];

    it('keeps a heading in document order among the verses', () => {
      expect(book.segments.map((s) => s.id)).toEqual(['GEN 29:14', 'GEN 29:14/s1', 'GEN 29:15']);
    });

    it('anchors a heading at its place in the verse it falls within', () => {
      const ref = { book: 'GEN', chapter: 29, verse: 14, charIndex: 30 };
      expect(heading.startRef).toEqual(ref);
      expect(heading.endRef).toEqual(ref);
    });

    it('marks a heading with its marker and verse and gives it no verse starts', () => {
      expect(heading.heading).toEqual({ marker: 's1', verseId: 'GEN 29:14', verseNumber: '14' });
      expect(heading.verseStarts).toEqual([]);
    });

    it('tokenizes a heading under refs prefixed by its id', () => {
      expect(heading.baselineText).toBe('Jacob Serves Laban');
      expect(heading.tokens.map((t) => t.ref)).toEqual([
        'GEN 29:14/s1:0',
        'GEN 29:14/s1:6',
        'GEN 29:14/s1:13',
      ]);
    });

    it('gives a verse segment no heading', () => {
      expect(book.segments[0].heading).toBeUndefined();
    });

    it('throws when a heading verse SID book code does not match rawBook.bookCode', () => {
      const raw: RawBook = {
        ...makeRawBook([{ heading: 's1', verseId: 'EXO 1:1', text: 'Heading' }]),
        bookCode: 'GEN',
      };
      expect(() => tokenizeBook(raw)).toThrow(
        expect.objectContaining({ message: expect.stringContaining('does not match book code') }),
      );
    });
  });

  describe('a verse resumed after a mid-verse heading', () => {
    const book = tokenizeBook(
      makeRawBook([
        { sid: 'PSA 1:1', text: 'Blessed is the man' },
        { heading: 's1', verseId: 'PSA 1:1', text: 'Interlude', charIndex: 18 },
        { sid: 'PSA 1:1', text: 'who walks.', charOffset: 19 },
      ]),
    );
    const resumed = book.segments[2];

    it('keys the resumed piece by its first token, as a split verse keys its later piece', () => {
      expect(book.segments.map((s) => s.id)).toEqual(['PSA 1:1', 'PSA 1:1/s1', 'PSA 1:1:19']);
    });

    it('counts the resumed piece’s token refs from the verse’s start', () => {
      expect(resumed.tokens.map((t) => t.ref)).toEqual(['PSA 1:1:19', 'PSA 1:1:23', 'PSA 1:1:28']);
    });

    it('anchors the resumed piece at its offset in the verse', () => {
      expect(resumed.startRef).toEqual({ book: 'PSA', chapter: 1, verse: 1, charIndex: 19 });
    });

    it('marks the resumed piece’s verse start a continuation', () => {
      expect(resumed.verseStarts).toEqual([
        { charStart: 0, number: '1', chapter: 1, isContinuation: true },
      ]);
    });
  });

  describe('word-internal joiners', () => {
    it("tokenizes don't (ASCII apostrophe) as a single word token", () => {
      const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text: "don't" }]));
      expect(segments[0].tokens).toHaveLength(1);
      expect(segments[0].tokens[0].type).toBe('word');
      expect(segments[0].tokens[0].surfaceText).toBe("don't");
    });

    it('tokenizes don’t (U+2019 right single quote) as a single word token', () => {
      const text = 'don’t';
      const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text }]));
      expect(segments[0].tokens).toHaveLength(1);
      expect(segments[0].tokens[0].type).toBe('word');
      expect(segments[0].tokens[0].surfaceText).toBe(text);
    });

    it("tokenizes l'homme as a single word token", () => {
      const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text: "l'homme" }]));
      expect(segments[0].tokens).toHaveLength(1);
      expect(segments[0].tokens[0].type).toBe('word');
      expect(segments[0].tokens[0].surfaceText).toBe("l'homme");
    });

    it('tokenizes well-known as a single word token', () => {
      const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text: 'well-known' }]));
      expect(segments[0].tokens).toHaveLength(1);
      expect(segments[0].tokens[0].type).toBe('word');
      expect(segments[0].tokens[0].surfaceText).toBe('well-known');
    });

    it('tokenizes "it\'s well-known" as two word tokens', () => {
      const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text: "it's well-known" }]));
      const wordTokens = segments[0].tokens.filter((t) => t.type === 'word');
      expect(wordTokens).toHaveLength(2);
      expect(wordTokens[0].surfaceText).toBe("it's");
      expect(wordTokens[1].surfaceText).toBe('well-known');
    });

    it("tokenizes 'hello' as a single word token (both leading and trailing apostrophes absorbed)", () => {
      const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text: "'hello'" }]));
      expect(segments[0].tokens).toHaveLength(1);
      expect(segments[0].tokens[0].type).toBe('word');
      expect(segments[0].tokens[0].surfaceText).toBe("'hello'");
    });

    it('tokenizes a standalone apostrophe as punctuation (no following word character)', () => {
      const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text: "'" }]));
      expect(segments[0].tokens).toHaveLength(1);
      expect(segments[0].tokens[0].type).toBe('punctuation');
    });

    it("tokenizes word-initial U+0027 as part of the word (e.g. Hebrew aleph romanization 'erets)", () => {
      const text = "'erets";
      const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text }]));
      expect(segments[0].tokens).toHaveLength(1);
      expect(segments[0].tokens[0].type).toBe('word');
      expect(segments[0].tokens[0].surfaceText).toBe(text);
    });

    it('tokenizes word-initial U+2019 as part of the word', () => {
      const text = '’erets';
      const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text }]));
      expect(segments[0].tokens).toHaveLength(1);
      expect(segments[0].tokens[0].type).toBe('word');
      expect(segments[0].tokens[0].surfaceText).toBe(text);
    });

    it("tokenizes word-final U+0027 as part of the word (e.g. Hebrew aleph romanization bara')", () => {
      const text = "bara'";
      const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text }]));
      expect(segments[0].tokens).toHaveLength(1);
      expect(segments[0].tokens[0].type).toBe('word');
      expect(segments[0].tokens[0].surfaceText).toBe(text);
    });

    it('tokenizes word-final U+2019 as part of the word (e.g. Hebrew aleph romanization bara’)', () => {
      const text = 'bara’';
      const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text }]));
      expect(segments[0].tokens).toHaveLength(1);
      expect(segments[0].tokens[0].type).toBe('word');
      expect(segments[0].tokens[0].surfaceText).toBe(text);
    });
    it('tokenizes U+02BC (modifier letter apostrophe) as a word character regardless of position', () => {
      // U+02BC is \p{L} so it is inherently a word character — no special handling needed.
      const text = 'ʼerets';
      const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text }]));
      expect(segments[0].tokens).toHaveLength(1);
      expect(segments[0].tokens[0].type).toBe('word');
      expect(segments[0].tokens[0].surfaceText).toBe(text);
    });

    it('tokenizes end- as word then punctuation (trailing joiner is not absorbed)', () => {
      const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text: 'end-' }]));
      expect(segments[0].tokens).toHaveLength(2);
      expect(segments[0].tokens[0].type).toBe('word');
      expect(segments[0].tokens[0].surfaceText).toBe('end');
      expect(segments[0].tokens[1].type).toBe('punctuation');
      expect(segments[0].tokens[1].surfaceText).toBe('-');
    });

    it('tokenizes -start as punctuation then word (leading joiner is not absorbed)', () => {
      const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text: '-start' }]));
      expect(segments[0].tokens).toHaveLength(2);
      expect(segments[0].tokens[0].type).toBe('punctuation');
      expect(segments[0].tokens[0].surfaceText).toBe('-');
      expect(segments[0].tokens[1].type).toBe('word');
      expect(segments[0].tokens[1].surfaceText).toBe('start');
    });

    it('tokenizes a--b as a single word token (greedy double-joiner absorption)', () => {
      const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text: 'a--b' }]));
      expect(segments[0].tokens).toHaveLength(1);
      expect(segments[0].tokens[0].type).toBe('word');
      expect(segments[0].tokens[0].surfaceText).toBe('a--b');
    });

    it('tokenizes U+2010 (hyphen) between word characters as a single word token', () => {
      const text = 'well‐known';
      const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text }]));
      expect(segments[0].tokens).toHaveLength(1);
      expect(segments[0].tokens[0].type).toBe('word');
      expect(segments[0].tokens[0].surfaceText).toBe(text);
    });

    it('tokenizes U+2011 (non-breaking hyphen) between word characters as a single word token', () => {
      const text = 'well‑known';
      const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text }]));
      expect(segments[0].tokens).toHaveLength(1);
      expect(segments[0].tokens[0].type).toBe('word');
      expect(segments[0].tokens[0].surfaceText).toBe(text);
    });

    it('tokenizes an unspaced U+2014 (em dash) as punctuation between two words', () => {
      const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text: 'sky—for' }]));
      expect(segments[0].tokens.map((t) => [t.surfaceText, t.type])).toEqual([
        ['sky', 'word'],
        ['—', 'punctuation'],
        ['for', 'word'],
      ]);
    });

    it('tokenizes an unspaced U+2013 (en dash) as punctuation between two words', () => {
      const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text: 'ground–man' }]));
      expect(segments[0].tokens.map((t) => [t.surfaceText, t.type])).toEqual([
        ['ground', 'word'],
        ['–', 'punctuation'],
        ['man', 'word'],
      ]);
    });

    it('tokenizes an unspaced U+2012 (figure dash) as punctuation between two words', () => {
      const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text: 'a‒b' }]));
      expect(segments[0].tokens.map((t) => [t.surfaceText, t.type])).toEqual([
        ['a', 'word'],
        ['‒', 'punctuation'],
        ['b', 'word'],
      ]);
    });

    it('tokenizes an unspaced U+2015 (horizontal bar) as punctuation between two words', () => {
      const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text: 'a―b' }]));
      expect(segments[0].tokens.map((t) => [t.surfaceText, t.type])).toEqual([
        ['a', 'word'],
        ['―', 'punctuation'],
        ['b', 'word'],
      ]);
    });

    it('emits each character of a multi-character em dash run as its own punctuation token', () => {
      const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text: 'a——b' }]));
      expect(segments[0].tokens.map((t) => [t.surfaceText, t.type])).toEqual([
        ['a', 'word'],
        ['—', 'punctuation'],
        ['—', 'punctuation'],
        ['b', 'word'],
      ]);
    });

    it('upholds the charStart/charEnd invariant for tokens around an unspaced em dash', () => {
      const text = 'ground—man, and birds of the sky—for';
      const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text }]));
      segments[0].tokens.forEach((token) =>
        expect(text.slice(token.charStart, token.charEnd)).toBe(token.surfaceText),
      );
    });

    it('upholds the charStart/charEnd invariant for joiner-containing tokens', () => {
      const text = "it's well-known, don’t you think?";
      const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text }]));
      segments[0].tokens.forEach((token) =>
        expect(text.slice(token.charStart, token.charEnd)).toBe(token.surfaceText),
      );
    });
  });

  it('classifies astral-plane letters (surrogate pairs) as word tokens', () => {
    // Gothic letters U+10330–U+1034F are outside the BMP; each code point is two UTF-16 code
    // units, so classification must test the full surfaceText string, not a lone leading surrogate.
    const text = '𐌰𐌱𐌲';
    const { segments } = tokenizeBook(makeRawBook([{ sid: 'GEN 1:1', text }]));
    expect(segments[0].tokens).toHaveLength(1);
    expect(segments[0].tokens[0].type).toBe('word');
    expect(segments[0].tokens[0].surfaceText).toBe(text);
  });
});
