/// <reference types="jest" />

import { extractBookFromUsj, type UsjDocument } from 'parsers/papi/usjBookExtractor';

const WS = 'en';

describe('extractBookFromUsj', () => {
  it('extracts bookCode from the book marker', () => {
    const usj: UsjDocument = {
      content: [{ type: 'book', code: 'GEN', content: [] }],
    };
    expect(extractBookFromUsj(usj, WS).bookCode).toBe('GEN');
  });

  it('keeps the first book code when the book repeats its book marker', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'XXC', content: [] },
        { type: 'book', code: 'GLO', content: [] },
      ],
    };
    expect(extractBookFromUsj(usj, WS).bookCode).toBe('XXC');
  });

  it('sets writingSystem from the parameter', () => {
    const usj: UsjDocument = {
      content: [{ type: 'book', code: 'GEN', content: [] }],
    };
    expect(extractBookFromUsj(usj, 'kmr').writingSystem).toBe('kmr');
  });

  it('produces the same contentHash for identical content with different writingSystems', () => {
    const a: UsjDocument = { content: [{ type: 'book', code: 'GEN', content: [] }] };
    const b: UsjDocument = { content: [...a.content] };
    expect(extractBookFromUsj(a, 'en').contentHash).toBe(extractBookFromUsj(b, 'es').contentHash);
  });

  it('produces a different contentHash for different content', () => {
    const a: UsjDocument = { content: [{ type: 'book', code: 'GEN', content: [] }] };
    const c: UsjDocument = { content: [{ type: 'book', code: 'MAT', content: [] }] };
    expect(extractBookFromUsj(a, WS).contentHash).not.toBe(extractBookFromUsj(c, WS).contentHash);
  });

  it('returns no segments when there are no verse markers', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        { type: 'chapter', number: '1', sid: 'GEN 1' },
      ],
    };
    expect(extractBookFromUsj(usj, WS).segments).toEqual([]);
  });

  it('extracts a single verse with its text', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        {
          type: 'para',
          marker: 'p',
          content: [
            { type: 'verse', sid: 'GEN 29:1', number: '1' },
            'Then Jacob went on his journey, and came into the land of the people of the east.',
          ],
        },
      ],
    };
    const result = extractBookFromUsj(usj, WS);
    expect(result.segments).toHaveLength(1);
    expect(result.segments[0]).toEqual({
      kind: 'verse',
      sid: 'GEN 29:1',
      number: '1',
      text: 'Then Jacob went on his journey, and came into the land of the people of the east.',
    });
  });

  it('captures the verse marker number string verbatim, including a range', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        {
          type: 'para',
          marker: 'p',
          content: [{ type: 'verse', sid: 'GEN 1:3', number: '3-4' }, 'Combined verse text.'],
        },
      ],
    };
    const { segments: verses } = extractBookFromUsj(usj, WS);
    expect(verses[0]).toEqual({
      kind: 'verse',
      sid: 'GEN 1:3',
      number: '3-4',
      text: 'Combined verse text.',
    });
  });

  it('falls back to the sid-derived verse number when the marker has no number', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        {
          type: 'para',
          marker: 'p',
          content: [{ type: 'verse', sid: 'GEN 1:7' }, 'Verse without a number attribute.'],
        },
      ],
    };
    const { segments: verses } = extractBookFromUsj(usj, WS);
    expect(verses[0]).toEqual({
      kind: 'verse',
      sid: 'GEN 1:7',
      number: '7',
      text: 'Verse without a number attribute.',
    });
  });

  it('extracts multiple verses in document order', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        {
          type: 'para',
          marker: 'p',
          content: [
            { type: 'verse', sid: 'GEN 1:1' },
            'First verse text.',
            { type: 'verse', sid: 'GEN 1:2' },
            'Second verse text.',
          ],
        },
      ],
    };
    const { segments: verses } = extractBookFromUsj(usj, WS);
    expect(verses).toHaveLength(2);
    expect(verses[0]).toEqual({
      kind: 'verse',
      sid: 'GEN 1:1',
      number: '1',
      text: 'First verse text.',
    });
    expect(verses[1]).toEqual({
      kind: 'verse',
      sid: 'GEN 1:2',
      number: '2',
      text: 'Second verse text.',
    });
  });

  it('accumulates text across multiple paragraphs within a verse', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'PSA', content: [] },
        {
          type: 'para',
          marker: 'q1',
          content: [{ type: 'verse', sid: 'PSA 1:1' }, 'Blessed is the man'],
        },
        {
          type: 'para',
          marker: 'q2',
          content: ['who walks not in the counsel of the wicked.'],
        },
      ],
    };
    const { segments: verses } = extractBookFromUsj(usj, WS);
    expect(verses).toHaveLength(1);
    expect(verses[0].text).toBe('Blessed is the man who walks not in the counsel of the wicked.');
  });

  it('includes text inside inline char nodes', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        {
          type: 'para',
          marker: 'p',
          content: [
            { type: 'verse', sid: 'GEN 29:1' },
            'Then Jacob went on his ',
            { type: 'char', marker: 'bd', content: ['journey'] },
            '.',
          ],
        },
      ],
    };
    const { segments: verses } = extractBookFromUsj(usj, WS);
    expect(verses[0].text).toBe('Then Jacob went on his journey.');
  });

  it('excludes note content from verse text', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        {
          type: 'para',
          marker: 'p',
          content: [
            { type: 'verse', sid: 'GEN 29:2' },
            'And he looked, and behold a well',
            { type: 'note', marker: 'f', content: ['Some footnote text.'] },
            ' in the field.',
          ],
        },
      ],
    };
    const { segments: verses } = extractBookFromUsj(usj, WS);
    expect(verses[0].text).toBe('And he looked, and behold a well in the field.');
  });

  it('produces an empty-text RawVerse when a verse marker has no following text', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        {
          type: 'para',
          marker: 'p',
          content: [
            { type: 'verse', sid: 'GEN 1:1' },
            // no text before the next verse
            { type: 'verse', sid: 'GEN 1:2' },
            'Some text.',
          ],
        },
      ],
    };
    const { segments: verses } = extractBookFromUsj(usj, WS);
    expect(verses).toHaveLength(2);
    expect(verses[0]).toEqual({ kind: 'verse', sid: 'GEN 1:1', number: '1', text: '' });
    expect(verses[1]).toEqual({ kind: 'verse', sid: 'GEN 1:2', number: '2', text: 'Some text.' });
  });

  it('captures text nested directly inside a verse node', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        {
          type: 'para',
          marker: 'p',
          content: [{ type: 'verse', sid: 'GEN 1:1', content: ['Inline verse content.'] }],
        },
      ],
    };
    const { segments: verses } = extractBookFromUsj(usj, WS);
    expect(verses).toHaveLength(1);
    expect(verses[0]).toEqual({
      kind: 'verse',
      sid: 'GEN 1:1',
      number: '1',
      text: 'Inline verse content.',
    });
  });

  it('throws when a verse marker is missing its sid attribute', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        { type: 'para', marker: 'p', content: [{ type: 'verse' }] },
      ],
    };
    expect(() => extractBookFromUsj(usj, WS)).toThrow(
      'verse marker missing required sid attribute',
    );
  });

  it('throws when no book marker with a code attribute is found', () => {
    const usj: UsjDocument = { content: [{ type: 'para', content: ['Some text.'] }] };
    expect(() => extractBookFromUsj(usj, WS)).toThrow('no book marker');
  });

  it('flushes an open verse when a chapter boundary is crossed', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        {
          type: 'para',
          marker: 'p',
          content: [{ type: 'verse', sid: 'GEN 1:31' }, 'Last verse of chapter one.'],
        },
        { type: 'chapter', number: '2', sid: 'GEN 2' },
        {
          type: 'para',
          marker: 'p',
          content: [{ type: 'verse', sid: 'GEN 2:1' }, 'First verse of chapter two.'],
        },
      ],
    };
    const { segments: verses } = extractBookFromUsj(usj, WS);
    expect(verses).toHaveLength(2);
    expect(verses[0]).toEqual({
      kind: 'verse',
      sid: 'GEN 1:31',
      number: '31',
      text: 'Last verse of chapter one.',
    });
    expect(verses[1]).toEqual({
      kind: 'verse',
      sid: 'GEN 2:1',
      number: '1',
      text: 'First verse of chapter two.',
    });
  });

  it('traverses content nested directly inside a chapter node', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        {
          type: 'chapter',
          number: '1',
          sid: 'GEN 1',
          content: [
            {
              type: 'para',
              marker: 'p',
              content: [{ type: 'verse', sid: 'GEN 1:1' }, 'In the beginning.'],
            },
          ],
        },
      ],
    };
    const { segments: verses } = extractBookFromUsj(usj, WS);
    expect(verses).toHaveLength(1);
    expect(verses[0]).toEqual({
      kind: 'verse',
      sid: 'GEN 1:1',
      number: '1',
      text: 'In the beginning.',
    });
  });

  it('emits a heading after the verse whose text it follows', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        { type: 'chapter', number: '29', sid: 'GEN 29' },
        {
          type: 'para',
          marker: 'p',
          content: [
            { type: 'verse', sid: 'GEN 29:14', number: '14' },
            'He lived with him for a month. ',
          ],
        },
        { type: 'para', marker: 's1', content: ['Jacob Serves Laban'] },
        {
          type: 'para',
          marker: 'p',
          content: [{ type: 'verse', sid: 'GEN 29:15', number: '15' }, 'Laban said to Jacob.'],
        },
      ],
    };
    expect(extractBookFromUsj(usj, WS).segments).toEqual([
      { kind: 'verse', sid: 'GEN 29:14', number: '14', text: 'He lived with him for a month.' },
      {
        kind: 'heading',
        id: 'GEN 29:14/s1',
        verseId: 'GEN 29:14',
        verseNumber: '14',
        marker: 's1',
        charIndex: 30,
        text: 'Jacob Serves Laban',
      },
      { kind: 'verse', sid: 'GEN 29:15', number: '15', text: 'Laban said to Jacob.' },
    ]);
  });

  it("labels a heading with its verse marker's number where that differs from its SID", () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        { type: 'chapter', number: '1', sid: 'GEN 1' },
        {
          type: 'para',
          marker: 'p',
          content: [{ type: 'verse', sid: 'GEN 1:3', number: '3-4' }, 'Combined verse text.'],
        },
        { type: 'para', marker: 's1', content: ['Heading'] },
      ],
    };
    expect(extractBookFromUsj(usj, WS).segments[1]).toMatchObject({
      verseId: 'GEN 1:3',
      verseNumber: '3-4',
    });
  });

  it('splits a verse around a mid-verse heading, resuming its text as a piece of its own', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'PSA', content: [] },
        { type: 'chapter', number: '1', sid: 'PSA 1' },
        {
          type: 'para',
          marker: 'p',
          content: [{ type: 'verse', sid: 'PSA 1:1' }, 'Blessed is the man'],
        },
        { type: 'para', marker: 's1', content: ['Interlude'] },
        {
          type: 'para',
          marker: 'p',
          content: ['who walks not in the counsel of the wicked.'],
        },
      ],
    };
    expect(extractBookFromUsj(usj, WS).segments).toEqual([
      { kind: 'verse', sid: 'PSA 1:1', number: '1', text: 'Blessed is the man' },
      {
        kind: 'heading',
        id: 'PSA 1:1/s1',
        verseId: 'PSA 1:1',
        verseNumber: '1',
        marker: 's1',
        charIndex: 18,
        text: 'Interlude',
      },
      {
        kind: 'verse',
        sid: 'PSA 1:1',
        number: '1',
        text: 'who walks not in the counsel of the wicked.',
        charOffset: 19,
      },
    ]);
  });

  it('resumes a verse once after adjacent mid-verse headings, with no piece between them', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'PSA', content: [] },
        { type: 'chapter', number: '1', sid: 'PSA 1' },
        {
          type: 'para',
          marker: 'p',
          content: [{ type: 'verse', sid: 'PSA 1:1' }, 'Blessed is the man'],
        },
        { type: 'para', marker: 's1', content: ['Interlude'] },
        { type: 'para', marker: 'r', content: ['(Psalm 2)'] },
        { type: 'para', marker: 'p', content: ['who walks.'] },
      ],
    };
    expect(
      extractBookFromUsj(usj, WS).segments.map((segment) =>
        segment.kind === 'heading' ? segment.id : segment.text,
      ),
    ).toEqual(['Blessed is the man', 'PSA 1:1/s1', 'PSA 1:1/r', 'who walks.']);
  });

  it('files a heading before verse 1 under verse 0 without emitting a verse 0', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        { type: 'chapter', number: '1', sid: 'GEN 1' },
        { type: 'para', marker: 's1', content: ['The Creation'] },
        {
          type: 'para',
          marker: 'p',
          content: [{ type: 'verse', sid: 'GEN 1:1' }, 'In the beginning.'],
        },
      ],
    };
    expect(extractBookFromUsj(usj, WS).segments).toEqual([
      {
        kind: 'heading',
        id: 'GEN 1:0/s1',
        verseId: 'GEN 1:0',
        verseNumber: '0',
        marker: 's1',
        charIndex: 0,
        text: 'The Creation',
      },
      { kind: 'verse', sid: 'GEN 1:1', number: '1', text: 'In the beginning.' },
    ]);
  });

  it('emits a heading ahead of the superscription it precedes', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'PSA', content: [] },
        { type: 'chapter', number: '133', sid: 'PSA 133' },
        { type: 'para', marker: 's1', content: ['Living Together in Unity'] },
        { type: 'para', marker: 'd', content: ['A Song of Ascents. By David.'] },
        {
          type: 'para',
          marker: 'q1',
          content: [{ type: 'verse', sid: 'PSA 133:1' }, 'See how good and how pleasant it is.'],
        },
      ],
    };
    expect(
      extractBookFromUsj(usj, WS).segments.map((segment) =>
        segment.kind === 'heading' ? segment.id : segment.sid,
      ),
    ).toEqual(['PSA 133:0/s1', 'PSA 133:0', 'PSA 133:1']);
  });

  it('gives each heading of a verse its own id, numbering a repeated marker', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        { type: 'chapter', number: '29', sid: 'GEN 29' },
        {
          type: 'para',
          marker: 'p',
          content: [{ type: 'verse', sid: 'GEN 29:14' }, 'He lived with him for a month.'],
        },
        { type: 'para', marker: 'ms1', content: ['Part One'] },
        { type: 'para', marker: 'mr', content: ['(29:15–30:43)'] },
        { type: 'para', marker: 's1', content: ['Jacob Serves Laban'] },
        { type: 'para', marker: 'r', content: ['(Genesis 31:38-41)'] },
        { type: 'para', marker: 's1', content: ['Jacob Marries Leah and Rachel'] },
        {
          type: 'para',
          marker: 'p',
          content: [{ type: 'verse', sid: 'GEN 29:15' }, 'Laban said to Jacob.'],
        },
      ],
    };
    const headingIds = extractBookFromUsj(usj, WS).segments.flatMap((segment) =>
      segment.kind === 'heading' ? [segment.id] : [],
    );
    expect(headingIds).toEqual([
      'GEN 29:14/ms1',
      'GEN 29:14/mr',
      'GEN 29:14/s1',
      'GEN 29:14/r',
      'GEN 29:14/s1#2',
    ]);
  });

  it('keeps numbering a repeated marker when an explicit verse-0 marker follows an opening heading', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'PSA', content: [] },
        { type: 'chapter', number: '133', sid: 'PSA 133' },
        { type: 'para', marker: 's1', content: ['First'] },
        {
          type: 'para',
          marker: 'q1',
          content: [{ type: 'verse', sid: 'PSA 133:0' }, 'A Song of Ascents.'],
        },
        { type: 'para', marker: 's1', content: ['Second'] },
        {
          type: 'para',
          marker: 'q1',
          content: [{ type: 'verse', sid: 'PSA 133:1' }, 'See how good and how pleasant it is.'],
        },
      ],
    };
    expect(
      extractBookFromUsj(usj, WS).segments.map((segment) =>
        segment.kind === 'heading' ? segment.id : segment.sid,
      ),
    ).toEqual(['PSA 133:0/s1', 'PSA 133:0', 'PSA 133:0/s1#2', 'PSA 133:1']);
  });

  it('takes heading text from inline char nodes, skipping notes, and trims it', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'SNG', content: [] },
        { type: 'chapter', number: '1', sid: 'SNG 1' },
        {
          type: 'para',
          marker: 'sp',
          content: [
            ' The ',
            { type: 'char', marker: 'em', content: ['Beloved'] },
            { type: 'note', marker: 'f', content: ['A footnote.'] },
            { type: 'char', marker: 'em' },
            ' ',
          ],
        },
      ],
    };
    const [heading] = extractBookFromUsj(usj, WS).segments;
    expect(heading.text).toBe('The Beloved');
  });

  it('drops a heading with no text', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        { type: 'chapter', number: '1', sid: 'GEN 1' },
        { type: 'para', marker: 's1', content: [' '] },
        { type: 'para', marker: 's2' },
      ],
    };
    expect(extractBookFromUsj(usj, WS).segments).toEqual([]);
  });

  it("files a heading in the introduction under chapter 1's verse 0, ahead of the chapter's own and numbered with them", () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        { type: 'para', marker: 's1', content: ['About This Book'] },
        { type: 'chapter', number: '1', sid: 'GEN 1' },
        { type: 'para', marker: 's1', content: ['The Creation'] },
      ],
    };
    expect(extractBookFromUsj(usj, WS).segments).toEqual([
      {
        kind: 'heading',
        id: 'GEN 1:0/s1',
        verseId: 'GEN 1:0',
        verseNumber: '0',
        marker: 's1',
        charIndex: 0,
        text: 'About This Book',
      },
      {
        kind: 'heading',
        id: 'GEN 1:0/s1#2',
        verseId: 'GEN 1:0',
        verseNumber: '0',
        marker: 's1',
        charIndex: 0,
        text: 'The Creation',
      },
    ]);
  });

  it('keeps every paragraph ahead of the first chapter as front matter, each published one with text also a heading without its notes', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: ['English: Genesis'] },
        { type: 'para', marker: 'h', content: ['Genesis'] },
        { type: 'para', marker: 'mt1', content: ['Genesis'] },
        { type: 'para', marker: 'is1', content: ['Introduction'] },
        { type: 'para', marker: 'ib' },
        {
          type: 'para',
          marker: 'ip',
          content: [
            'Genesis tells of ',
            { type: 'char', marker: 'bk', content: ['beginnings'] },
            '.',
            { type: 'optbreak' },
            { type: 'note', marker: 'f', content: [' Or origins.'] },
          ],
        },
        { type: 'para', marker: 'ie' },
        { type: 'chapter', number: '1', sid: 'GEN 1' },
        { type: 'para', marker: 'p', content: [{ type: 'verse', sid: 'GEN 1:1' }, 'Light.'] },
      ],
    };
    const introHeading = (marker: string, text: string) => ({
      kind: 'heading',
      id: `GEN 1:0/${marker}`,
      verseId: 'GEN 1:0',
      verseNumber: '0',
      marker,
      charIndex: 0,
      text,
    });
    const rawBook = extractBookFromUsj(usj, WS);
    expect(rawBook.segments).toEqual([
      introHeading('h', 'Genesis'),
      introHeading('mt1', 'Genesis'),
      introHeading('is1', 'Introduction'),
      introHeading('ip', 'Genesis tells of beginnings.'),
      { kind: 'verse', sid: 'GEN 1:1', number: '1', text: 'Light.' },
    ]);
    expect(rawBook.frontMatter).toEqual([
      { marker: 'id', text: 'GEN English: Genesis' },
      { marker: 'h', text: 'Genesis', headingId: 'GEN 1:0/h' },
      { marker: 'mt1', text: 'Genesis', headingId: 'GEN 1:0/mt1' },
      { marker: 'is1', text: 'Introduction', headingId: 'GEN 1:0/is1' },
      { marker: 'ib', text: '' },
      { marker: 'ip', text: 'Genesis tells of beginnings. Or origins.', headingId: 'GEN 1:0/ip' },
      { marker: 'ie', text: '' },
    ]);
  });

  it('keeps the identification line and the unpublished paragraphs ahead of the first chapter as front matter alone', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: ['English: Genesis'] },
        { type: 'para', marker: 'usfm', content: ['3.0'] },
        { type: 'para', marker: 'ide', content: ['UTF-8'] },
        { type: 'para', marker: 'sts', content: ['2'] },
        {
          type: 'para',
          marker: 'rem',
          content: [
            'Checked',
            { type: 'optbreak' },
            ' ',
            { type: 'note', marker: 'f', content: ['once'] },
          ],
        },
        { type: 'para', marker: 'rem' },
        { type: 'chapter', number: '1', sid: 'GEN 1' },
        { type: 'para', marker: 'p', content: [{ type: 'verse', sid: 'GEN 1:1' }, 'Light.'] },
      ],
    };
    const rawBook = extractBookFromUsj(usj, WS);
    expect(rawBook.frontMatter).toEqual([
      { marker: 'id', text: 'GEN English: Genesis' },
      { marker: 'usfm', text: '3.0' },
      { marker: 'ide', text: 'UTF-8' },
      { marker: 'sts', text: '2' },
      { marker: 'rem', text: 'Checked once' },
      { marker: 'rem', text: '' },
    ]);
    expect(rawBook.segments).toEqual([
      { kind: 'verse', sid: 'GEN 1:1', number: '1', text: 'Light.' },
    ]);
  });

  it('keeps an identification line with no text as its book code alone', () => {
    const usj: UsjDocument = { content: [{ type: 'book', code: 'GEN' }] };
    expect(extractBookFromUsj(usj, WS).frontMatter).toEqual([{ marker: 'id', text: 'GEN' }]);
  });

  it('leaves the paragraph carrying the first verse out of front matter when no chapter precedes it', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        { type: 'para', marker: 'p', content: [{ type: 'verse', sid: 'GEN 1:1' }, 'Light.'] },
      ],
    };
    expect(extractBookFromUsj(usj, WS).frontMatter).toEqual([{ marker: 'id', text: 'GEN' }]);
  });

  it('keeps the text ahead of the first verse in its paragraph as front matter when no chapter precedes it', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        {
          type: 'para',
          marker: 'p',
          content: ['Introduction. ', { type: 'verse', sid: 'GEN 1:1' }, 'Light.'],
        },
      ],
    };
    expect(extractBookFromUsj(usj, WS).frontMatter).toEqual([
      { marker: 'id', text: 'GEN' },
      { marker: 'p', text: 'Introduction.' },
    ]);
  });

  it('ends front matter at the first verse when no chapter precedes it', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        { type: 'para', marker: 'q1', content: [{ type: 'verse', sid: 'GEN 1:1' }, 'Light,'] },
        { type: 'para', marker: 'q2', content: ['and more light.'] },
      ],
    };
    expect(extractBookFromUsj(usj, WS).frontMatter).toEqual([{ marker: 'id', text: 'GEN' }]);
  });

  it('drops blank-line paragraphs', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        { type: 'chapter', number: '1', sid: 'GEN 1' },
        { type: 'para', marker: 'p', content: [{ type: 'verse', sid: 'GEN 1:1' }, 'Light.'] },
        { type: 'para', marker: 'b', content: [] },
        { type: 'para', marker: 'ib', content: [] },
      ],
    };
    expect(extractBookFromUsj(usj, WS).segments).toEqual([
      { kind: 'verse', sid: 'GEN 1:1', number: '1', text: 'Light.' },
    ]);
  });

  it('files an introduction heading within a chapter as a heading', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        { type: 'chapter', number: '1', sid: 'GEN 1' },
        { type: 'para', marker: 'p', content: [{ type: 'verse', sid: 'GEN 1:1' }, 'Light.'] },
        { type: 'para', marker: 'is1', content: ['Stray introduction heading'] },
      ],
    };
    expect(extractBookFromUsj(usj, WS).segments).toEqual([
      { kind: 'verse', sid: 'GEN 1:1', number: '1', text: 'Light.' },
      {
        kind: 'heading',
        id: 'GEN 1:1/is1',
        verseId: 'GEN 1:1',
        verseNumber: '1',
        marker: 'is1',
        charIndex: 6,
        text: 'Stray introduction heading',
      },
    ]);
  });

  it('includes text nested inside multiple levels of inline char nodes', () => {
    // The extractor's fallback recurses into any unknown node that has content, so deeply
    // nested char nodes must still contribute their text.
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        {
          type: 'para',
          marker: 'p',
          content: [
            { type: 'verse', sid: 'GEN 29:4' },
            'And ',
            {
              type: 'char',
              marker: 'em',
              content: [
                {
                  type: 'char',
                  marker: 'bd',
                  content: ['Jacob'],
                },
              ],
            },
            ' said.',
          ],
        },
      ],
    };
    const { segments: verses } = extractBookFromUsj(usj, WS);
    expect(verses).toHaveLength(1);
    expect(verses[0].text).toBe('And Jacob said.');
  });

  it('produces a stable contentHash when a node has an optional property explicitly set to undefined', () => {
    const withUndefined: UsjDocument = {
      content: [{ type: 'book', code: 'GEN', marker: undefined, content: [] }],
    };
    const withoutUndefined: UsjDocument = {
      content: [{ type: 'book', code: 'GEN', content: [] }],
    };

    const hash = extractBookFromUsj(withUndefined, WS).contentHash;
    expect(hash).toBe(extractBookFromUsj(withoutUndefined, WS).contentHash);
  });

  it('treats undefined array elements the same as null when computing contentHash', () => {
    // The hash serialization recurses into all object properties, while the verse traversal only
    // follows `content`. Putting undefined inside an extra non-content array exercises the
    // undefined-serialized-as-null path without the traversal tripping over a non-node value.
    type UsjDocumentWithExtra = {
      content: (UsjDocument['content'][number] & { extra?: (undefined | null)[] })[];
    };
    const withUndefined: UsjDocumentWithExtra = {
      content: [{ type: 'book', code: 'GEN', content: [], extra: [undefined] }],
    };
    const withNull: UsjDocumentWithExtra = {
      // eslint-disable-next-line no-null/no-null
      content: [{ type: 'book', code: 'GEN', content: [], extra: [null] }],
    };

    expect(extractBookFromUsj(withUndefined, WS).contentHash).toBe(
      extractBookFromUsj(withNull, WS).contentHash,
    );
  });

  /** A book whose second `GEN 1:1` marker repeats the first, with a well-formed verse after it. */
  const duplicateVerseUsj: UsjDocument = {
    content: [
      { type: 'book', code: 'GEN', content: [] },
      {
        type: 'para',
        marker: 'p',
        content: [
          { type: 'verse', sid: 'GEN 1:1' },
          'First occurrence.',
          { type: 'verse', sid: 'GEN 1:1' },
          'Duplicate.',
          { type: 'verse', sid: 'GEN 1:2' },
          'And the earth.',
        ],
      },
    ],
  };

  it('keeps the first occurrence of a duplicated verse SID', () => {
    const { segments: verses } = extractBookFromUsj(duplicateVerseUsj, WS);
    expect(verses).toEqual([
      { kind: 'verse', sid: 'GEN 1:1', number: '1', text: 'First occurrence.' },
      { kind: 'verse', sid: 'GEN 1:2', number: '2', text: 'And the earth.' },
    ]);
  });

  it('reports the SID of a skipped duplicate verse marker', () => {
    expect(extractBookFromUsj(duplicateVerseUsj, WS).duplicateVerseIds).toEqual(['GEN 1:1']);
  });

  it('reports no duplicates for a well-formed book', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        {
          type: 'para',
          marker: 'p',
          content: [{ type: 'verse', sid: 'GEN 1:1' }, 'In the beginning.'],
        },
      ],
    };
    expect(extractBookFromUsj(usj, WS).duplicateVerseIds).toEqual([]);
  });

  it('reports one entry per skipped marker when a SID repeats more than twice', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        {
          type: 'para',
          marker: 'p',
          content: [
            { type: 'verse', sid: 'GEN 1:1' },
            'First.',
            { type: 'verse', sid: 'GEN 1:1' },
            'Second.',
            { type: 'verse', sid: 'GEN 1:1' },
            'Third.',
          ],
        },
      ],
    };
    expect(extractBookFromUsj(usj, WS).duplicateVerseIds).toEqual(['GEN 1:1', 'GEN 1:1']);
  });

  describe('a verse marker whose SID names no verse', () => {
    /** A `\v` with no number reaches USJ as number "" and a SID with no verse portion. */
    const unnumberedVerseUsj: UsjDocument = {
      content: [
        { type: 'book', code: '1SA', content: [] },
        { type: 'chapter', number: '9', sid: '1SA 9' },
        {
          type: 'para',
          marker: 'p',
          content: [
            { type: 'verse', number: '16', sid: '1SA 9:16' },
            'Sixteen.',
            { type: 'verse', number: '', sid: '1SA 9:' },
            'Orphan.',
            { type: 'verse', number: '18', sid: '1SA 9:18' },
            'Eighteen.',
          ],
        },
      ],
    };

    it('drops the marker and its text, folding nothing into the verse before it', () => {
      expect(extractBookFromUsj(unnumberedVerseUsj, WS).segments).toEqual([
        { kind: 'verse', sid: '1SA 9:16', number: '16', text: 'Sixteen.' },
        { kind: 'verse', sid: '1SA 9:18', number: '18', text: 'Eighteen.' },
      ]);
    });

    it('reports the SID as invalid, not as a duplicate', () => {
      const { invalidVerseIds, duplicateVerseIds } = extractBookFromUsj(unnumberedVerseUsj, WS);
      expect(invalidVerseIds).toEqual(['1SA 9:']);
      expect(duplicateVerseIds).toEqual([]);
    });

    it('drops a numbered marker whose number is not a valid verse', () => {
      // Paratext writes `\v 22-` with its number verbatim in both attributes.
      const usj: UsjDocument = {
        content: [
          { type: 'book', code: '1SA', content: [] },
          { type: 'chapter', number: '9', sid: '1SA 9' },
          {
            type: 'para',
            marker: 'p',
            content: [
              { type: 'verse', number: '21', sid: '1SA 9:21' },
              'Twenty-one.',
              { type: 'verse', number: '22-', sid: '1SA 9:22-' },
              'Orphan.',
            ],
          },
        ],
      };
      const { segments, invalidVerseIds } = extractBookFromUsj(usj, WS);
      expect(segments).toEqual([
        { kind: 'verse', sid: '1SA 9:21', number: '21', text: 'Twenty-one.' },
      ]);
      expect(invalidVerseIds).toEqual(['1SA 9:22-']);
    });

    it('reports one entry per marker when the same invalid SID recurs', () => {
      const usj: UsjDocument = {
        content: [
          { type: 'book', code: '1SA', content: [] },
          {
            type: 'para',
            marker: 'p',
            content: [
              { type: 'verse', number: '', sid: '1SA 9:' },
              { type: 'verse', number: '', sid: '1SA 9:' },
            ],
          },
        ],
      };
      expect(extractBookFromUsj(usj, WS).invalidVerseIds).toEqual(['1SA 9:', '1SA 9:']);
    });

    it('reports no invalid SIDs for a well-formed book', () => {
      expect(extractBookFromUsj(duplicateVerseUsj, WS).invalidVerseIds).toEqual([]);
    });
  });

  it('captures a d descriptive title before verse 1 as verse 0', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'PSA', content: [] },
        { type: 'chapter', number: '133', sid: 'PSA 133' },
        {
          type: 'para',
          marker: 'd',
          content: ['A Song of Ascents. By David.'],
        },
        {
          type: 'para',
          marker: 'q1',
          content: [
            { type: 'verse', sid: 'PSA 133:1' },
            'See how good and how pleasant it is for brothers to live together in unity!',
          ],
        },
      ],
    };
    const { segments: verses } = extractBookFromUsj(usj, WS);
    expect(verses).toHaveLength(2);
    expect(verses[0]).toEqual({
      kind: 'verse',
      sid: 'PSA 133:0',
      number: '0',
      text: 'A Song of Ascents. By David.',
    });
    expect(verses[1]).toEqual({
      kind: 'verse',
      sid: 'PSA 133:1',
      number: '1',
      text: 'See how good and how pleasant it is for brothers to live together in unity!',
    });
  });

  it('captures a verse 0 that ends the document with no following numbered verse', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'PSA', content: [] },
        { type: 'chapter', number: '3', sid: 'PSA 3' },
        { type: 'para', marker: 'd', content: ['A Psalm by David.'] },
      ],
    };
    const { segments: verses } = extractBookFromUsj(usj, WS);
    expect(verses).toEqual([
      { kind: 'verse', sid: 'PSA 3:0', number: '0', text: 'A Psalm by David.' },
    ]);
  });

  it('does not open a verse 0 scope for a chapter node without a number', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        // A chapter node missing its number cannot name a verse-0 SID, so pre-verse content is
        // dropped rather than captured.
        { type: 'chapter', sid: 'GEN 1' },
        { type: 'para', marker: 'd', content: ['Stray title.'] },
        {
          type: 'para',
          marker: 'p',
          content: [{ type: 'verse', sid: 'GEN 1:1' }, 'In the beginning.'],
        },
      ],
    };
    const { segments: verses } = extractBookFromUsj(usj, WS);
    expect(verses).toEqual([
      { kind: 'verse', sid: 'GEN 1:1', number: '1', text: 'In the beginning.' },
    ]);
  });

  it('captures an explicit verse-0 marker as verse 0', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'PSA', content: [] },
        { type: 'chapter', number: '133', sid: 'PSA 133' },
        {
          type: 'para',
          marker: 'q1',
          content: [
            { type: 'verse', sid: 'PSA 133:0' },
            'A Song of Ascents. By David.',
            { type: 'verse', sid: 'PSA 133:1' },
            'See how good and how pleasant it is for brothers to live together in unity!',
          ],
        },
      ],
    };
    const { segments: verses } = extractBookFromUsj(usj, WS);
    expect(verses).toHaveLength(2);
    expect(verses[0]).toEqual({
      kind: 'verse',
      sid: 'PSA 133:0',
      number: '0',
      text: 'A Song of Ascents. By David.',
    });
    expect(verses[1]).toEqual({
      kind: 'verse',
      sid: 'PSA 133:1',
      number: '1',
      text: 'See how good and how pleasant it is for brothers to live together in unity!',
    });
  });

  it('skips an explicit verse-0 marker duplicating a non-empty synthetic verse 0', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'PSA', content: [] },
        { type: 'chapter', number: '133', sid: 'PSA 133' },
        // A `d` descriptive title opens a non-empty synthetic verse 0 (PSA 133:0)...
        { type: 'para', marker: 'd', content: ['A Song of Ascents. By David.'] },
        // ...then an explicit verse-0 marker with the same SID is skipped rather than emitting a
        // second PSA 133:0 verse.
        {
          type: 'para',
          marker: 'q1',
          content: [{ type: 'verse', sid: 'PSA 133:0' }, 'See how good and how pleasant it is.'],
        },
      ],
    };
    const { segments: verses, duplicateVerseIds } = extractBookFromUsj(usj, WS);
    expect(verses).toEqual([
      { kind: 'verse', sid: 'PSA 133:0', number: '0', text: 'A Song of Ascents. By David.' },
    ]);
    expect(duplicateVerseIds).toEqual(['PSA 133:0']);
  });

  it('drops a heading within a skipped duplicate marker', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        { type: 'chapter', number: '1', sid: 'GEN 1' },
        { type: 'para', marker: 'p', content: [{ type: 'verse', sid: 'GEN 1:1' }, 'Light.'] },
        { type: 'para', marker: 'p', content: [{ type: 'verse', sid: 'GEN 1:1' }, 'Again.'] },
        { type: 'para', marker: 's1', content: ['Stray heading'] },
      ],
    };
    expect(extractBookFromUsj(usj, WS).segments).toEqual([
      { kind: 'verse', sid: 'GEN 1:1', number: '1', text: 'Light.' },
    ]);
  });

  it('does not fold a skipped duplicate marker’s text into the preceding verse', () => {
    const usj: UsjDocument = {
      content: [
        { type: 'book', code: 'GEN', content: [] },
        {
          type: 'para',
          marker: 'p',
          content: [
            { type: 'verse', sid: 'GEN 1:1' },
            'In the beginning.',
            { type: 'verse', sid: 'GEN 1:2' },
            'And the earth.',
            // Repeats GEN 1:1; its text must be dropped, not appended to GEN 1:2, whose token
            // offsets are already expressed against the text above.
            { type: 'verse', sid: 'GEN 1:1' },
            'Stray duplicate text.',
          ],
        },
      ],
    };
    const { segments: verses } = extractBookFromUsj(usj, WS);
    expect(verses[1]).toEqual({
      kind: 'verse',
      sid: 'GEN 1:2',
      number: '2',
      text: 'And the earth.',
    });
  });
});
