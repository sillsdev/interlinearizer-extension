/// <reference types="jest" />

import type { TokenAnalysis } from 'interlinearizer';
import { Collator } from 'platform-bible-utils';
import type { ApprovalsByForm } from '../../types/analysis-repository';
import { resegmentBook } from '../../parsers/papi/resegmentBook';
import { FIXTURE_STAMPS, makeVerseBook, tokenRefOf } from '../test-helpers';
import {
  CONTEXT_RADIUS,
  ConcordanceEntryList,
  KEPT_ORDERS,
  approvedAnalysisOf,
  buildConcordanceEntries,
  buildGlossIndex,
  contextLine,
  deriveConcordanceRows,
  filterConcordanceEntries,
  indexBook,
  scopeAround,
  scopeReference,
  searchConcordanceEntries,
  sectionAt,
  sectionNumbers,
  segmentWords,
  tallyAnalyses,
  type ConcordanceEntry,
  type ConcordanceOccurrence,
  type ConcordanceSearch,
  type GlossIndex,
  type ListOrder,
  type ScopedEntry,
} from '../../utils/concordance';

const collator = new Collator('en');

/** A token's approval of an analysis, filed under `form`, or `word` when none is given. */
type Approval = readonly [analysisId: string, tokenRef: string, form?: string];

/** Builds a token analysis glossed in English. */
function analysis(id: string, gloss?: string): TokenAnalysis {
  return { ...FIXTURE_STAMPS, id, surfaceText: 'word', gloss: gloss ? { en: gloss } : undefined };
}

/** The approvals filed by form, as a repository's `findApprovalsByForm` returns them. */
function approvals(filed: readonly Approval[]): ApprovalsByForm {
  const byForm: Record<string, Record<string, string>> = {};
  filed.forEach(([analysisId, tokenRef, form = 'word']) => {
    byForm[form] = { ...byForm[form], [tokenRef]: analysisId };
  });
  return byForm;
}

/** Each of `entries` with every occurrence it has, as a scope over the whole text holds it. */
function wholeText(entries: readonly ConcordanceEntry[]): ScopedEntry[] {
  return entries.map((entry) => ({ entry, occurrences: entry.occurrences }));
}

/** Builds an occurrence of the form at `charStart` in `contextText`. */
function occurrenceIn(contextText: string, form: string): ConcordanceOccurrence {
  const charStart = contextText.indexOf(form);
  return {
    tokenRef: `GEN 1:1:${charStart}`,
    book: 'GEN',
    chapter: 1,
    verse: 1,
    section: 0,
    segment: 'GEN 1:1',
    position: 0,
    surfaceText: form,
    contextText,
    charStart,
    charEnd: charStart + form.length,
  };
}

describe('indexBook', () => {
  it('files words under the form they match under, dropping punctuation', () => {
    const index = indexBook(makeVerseBook([{ sid: 'GEN 1:1', text: 'The man, the dog.' }]));

    expect([...index.occurrencesByForm.keys()]).toEqual(['the', 'man', 'dog']);
    expect(index.occurrencesByForm.get('the')?.map((o) => o.surfaceText)).toEqual(['The', 'the']);
  });

  it('carries each occurrence with its verse text and location', () => {
    const index = indexBook(
      makeVerseBook([{ sid: 'EXO 15:27', text: 'They encamped there by the waters.' }]),
    );

    expect(index.occurrencesByForm.get('encamped')).toEqual([
      {
        tokenRef: 'EXO 15:27:5',
        book: 'EXO',
        chapter: 15,
        verse: 27,
        section: 0,
        segment: 'EXO 15:27',
        position: 1,
        surfaceText: 'encamped',
        contextText: 'They encamped there by the waters.',
        charStart: 5,
        charEnd: 13,
      },
    ]);
  });

  it('opens a section at verse text after a heading, joining a run of headings', () => {
    const index = indexBook(
      makeVerseBook([
        { sid: 'EXO 1:1', text: 'names' },
        { heading: 'ms', verseId: 'EXO 1:1', text: 'Part' },
        { heading: 's1', verseId: 'EXO 1:1', text: 'Sons' },
        { sid: 'EXO 1:2', text: 'sons' },
      ]),
    );

    expect(index.sections).toEqual([
      { start: { chapter: 1, verse: 1 }, end: { chapter: 1, verse: 1 } },
      { start: { chapter: 1, verse: 2 }, end: { chapter: 1, verse: 2 } },
    ]);
    expect(index.occurrencesByForm.get('part')?.[0].section).toBe(1);
  });

  it('records the segment each occurrence sits in', () => {
    const index = indexBook(
      makeVerseBook([
        { sid: 'EXO 1:1', text: 'names' },
        { heading: 's1', verseId: 'EXO 1:1', text: 'Sons' },
      ]),
    );

    expect(index.occurrencesByForm.get('names')?.[0].segment).toBe('EXO 1:1');
    expect(index.occurrencesByForm.get('sons')?.[0].segment).toBe('EXO 1:1/s1');
  });

  it('stamps the index with the book and the text version it was read from', () => {
    const book = makeVerseBook([{ sid: 'EXO 1:1', text: 'names' }]);

    expect(indexBook(book)).toMatchObject({ book: 'EXO', textVersion: book.textVersion });
  });
});

describe('buildConcordanceEntries', () => {
  it('merges books into document order whatever order they arrive in', () => {
    const genesis = indexBook(makeVerseBook([{ sid: 'GEN 1:1', text: 'light' }]));
    const exodus = indexBook(makeVerseBook([{ sid: 'EXO 1:1', text: 'light' }]));

    const [entry] = buildConcordanceEntries([exodus, genesis], collator);

    expect(entry.occurrences.map((o) => o.book)).toEqual(['GEN', 'EXO']);
  });

  it("lists each form's spellings in order of first appearance", () => {
    const genesis = indexBook(makeVerseBook([{ sid: 'GEN 1:1', text: 'Light light' }]));
    const exodus = indexBook(makeVerseBook([{ sid: 'EXO 1:1', text: 'LIGHT light' }]));

    const [entry] = buildConcordanceEntries([exodus, genesis], collator);

    expect(entry.spellings).toEqual(['Light', 'light', 'LIGHT']);
  });

  it('orders the most-occurring form first', () => {
    const book = indexBook(makeVerseBook([{ sid: 'GEN 1:1', text: 'a b b' }]));

    expect(buildConcordanceEntries([book], collator).map((e) => e.form)).toEqual(['b', 'a']);
  });

  it('orders equally frequent forms by their collated spelling', () => {
    const book = indexBook(makeVerseBook([{ sid: 'GEN 1:1', text: 'zeal Ábel apple' }]));

    expect(buildConcordanceEntries([book], collator).map((e) => e.displayText)).toEqual([
      'Ábel',
      'apple',
      'zeal',
    ]);
  });

  it('breaks a collation tie by form, so the order never depends on arrival', () => {
    const accentBlind = new Collator('en', { sensitivity: 'base' });
    const book = indexBook(makeVerseBook([{ sid: 'GEN 1:1', text: 'resume résumé' }]));

    expect(buildConcordanceEntries([book], accentBlind).map((e) => e.form)).toEqual([
      'resume',
      'résumé',
    ]);
    const reversed = indexBook(makeVerseBook([{ sid: 'GEN 1:1', text: 'résumé resume' }]));
    expect(buildConcordanceEntries([reversed], accentBlind).map((e) => e.form)).toEqual([
      'resume',
      'résumé',
    ]);
  });

  it('shows an entry by its most frequent spelling', () => {
    const book = indexBook(makeVerseBook([{ sid: 'GEN 1:1', text: 'The the the' }]));

    expect(buildConcordanceEntries([book], collator)[0].displayText).toBe('the');
  });

  it('shows an entry by the earliest spelling when spellings are equally frequent', () => {
    const book = indexBook(makeVerseBook([{ sid: 'GEN 1:1', text: 'Abraham abraham' }]));

    expect(buildConcordanceEntries([book], collator)[0].displayText).toBe('Abraham');
  });

  it('shows an entry by its most frequent spelling across books', () => {
    const genesis = indexBook(makeVerseBook([{ sid: 'GEN 1:1', text: 'JACOB JACOB Jacob' }]));
    const exodus = indexBook(makeVerseBook([{ sid: 'EXO 1:1', text: 'Jacob Jacob' }]));

    expect(buildConcordanceEntries([genesis, exodus], collator)[0].displayText).toBe('Jacob');
  });

  it('shows an entry by the spelling earliest in the text when books tie, whatever their order', () => {
    const genesis = indexBook(makeVerseBook([{ sid: 'GEN 1:1', text: 'JACOB' }]));
    const exodus = indexBook(makeVerseBook([{ sid: 'EXO 1:1', text: 'Jacob' }]));

    expect(buildConcordanceEntries([exodus, genesis], collator)[0].displayText).toBe('JACOB');
  });
});

describe('ConcordanceEntryList', () => {
  /** A collator over English, with a spy counting its comparisons. */
  function countingCollator() {
    const counting = new Collator('en');
    return { collator: counting, compare: jest.spyOn(counting, 'compare') };
  }

  /** "light" thrice in Genesis, "dark" twice in Exodus, "apple" and "zeal" once in Genesis. */
  function twoBookList(counting: Collator = collator) {
    return new ConcordanceEntryList(
      [
        indexBook(makeVerseBook([{ sid: 'GEN 1:1', text: 'zeal light light light apple' }])),
        indexBook(makeVerseBook([{ sid: 'EXO 1:1', text: 'dark dark' }])),
      ],
      counting,
    );
  }

  it('lists the form of every entry', () => {
    expect(twoBookList().forms.sort()).toEqual(['apple', 'dark', 'light', 'zeal']);
  });

  it('leaves a run of equally frequent forms uncollated until a slice reaches it', () => {
    const { collator: counting, compare } = countingCollator();
    const book = indexBook(makeVerseBook([{ sid: 'GEN 1:1', text: 'zeal light light apple' }]));
    const list = new ConcordanceEntryList([book], counting);

    expect(list.slice(0, 1).map((e) => e.form)).toEqual(['light']);
    expect(compare).not.toHaveBeenCalled();
  });

  it('collates a run a slice starts inside', () => {
    const book = indexBook(
      makeVerseBook([{ sid: 'GEN 1:1', text: 'light light light dark dark zeal apple' }]),
    );
    const list = new ConcordanceEntryList([book], collator);

    expect(list.slice(3, 4).map((e) => e.form)).toEqual(['zeal']);
    expect(list.slice(2, 3).map((e) => e.form)).toEqual(['apple']);
  });

  it('collates each run once', () => {
    const { collator: counting, compare } = countingCollator();
    const book = indexBook(makeVerseBook([{ sid: 'GEN 1:1', text: 'zeal apple' }]));
    const list = new ConcordanceEntryList([book], counting);
    list.slice(0, 1);
    const compared = compare.mock.calls.length;

    list.slice(1, 2);

    expect(compare).toHaveBeenCalledTimes(compared);
  });

  it('counts every entry, collated or not', () => {
    const book = indexBook(makeVerseBook([{ sid: 'GEN 1:1', text: 'zeal light light apple' }]));

    expect(new ConcordanceEntryList([book], collator).length).toBe(3);
  });

  it('finds an entry by its form, shown in its most frequent spelling', () => {
    const book = indexBook(makeVerseBook([{ sid: 'GEN 1:1', text: 'zeal Light' }]));
    const list = new ConcordanceEntryList([book], collator);

    expect(list.findInScope('light', { kind: 'text' })?.entry.displayText).toBe('Light');
  });

  describe('inOrder', () => {
    const WHOLE_TEXT = { kind: 'text' } as const;

    /** The forms of the entries that `list` holds within `order`'s scope, in `order`. */
    function formsIn(list: ConcordanceEntryList, order: ListOrder) {
      return list.inOrder(order).map(({ entry }) => entry.form);
    }

    it('orders the most frequent first, unreversed', () => {
      expect(formsIn(twoBookList(), { sort: 'occurrenceCount', scope: WHOLE_TEXT })).toEqual([
        'light',
        'dark',
        'apple',
        'zeal',
      ]);
    });

    it('orders the least frequent first, ties still collated, when reversed', () => {
      expect(
        formsIn(twoBookList(), { sort: 'occurrenceCount', reversed: true, scope: WHOLE_TEXT }),
      ).toEqual(['apple', 'zeal', 'dark', 'light']);
    });

    it('lists only the forms of the book that a book scope names', () => {
      expect(
        formsIn(twoBookList(), { sort: 'occurrenceCount', scope: { kind: 'book', book: 'EXO' } }),
      ).toEqual(['dark']);
    });

    it('orders by how often each form occurs within the scope', () => {
      const list = new ConcordanceEntryList(
        [
          indexBook(
            makeVerseBook([
              { sid: 'GEN 1:1', text: 'light dark dark' },
              { sid: 'GEN 2:1', text: 'light light light' },
            ]),
          ),
        ],
        collator,
      );

      expect(
        formsIn(list, {
          sort: 'occurrenceCountInScope',
          scope: { kind: 'chapter', book: 'GEN', chapter: 1 },
        }),
      ).toEqual(['dark', 'light']);
    });

    it('orders forms by where they first occur within the scope', () => {
      expect(
        formsIn(twoBookList(), { sort: 'firstOccurrence', scope: { kind: 'book', book: 'GEN' } }),
      ).toEqual(['zeal', 'light', 'apple']);
    });

    it('orders forms by book, in canonical order, before their place in a book', () => {
      expect(formsIn(twoBookList(), { sort: 'firstOccurrence', scope: WHOLE_TEXT })).toEqual([
        'zeal',
        'light',
        'apple',
        'dark',
      ]);
    });

    it('orders forms by the collator', () => {
      expect(formsIn(twoBookList(), { sort: 'form', scope: WHOLE_TEXT })).toEqual([
        'apple',
        'dark',
        'light',
        'zeal',
      ]);
    });

    it('orders forms in reverse when reversed', () => {
      expect(formsIn(twoBookList(), { sort: 'form', reversed: true, scope: WHOLE_TEXT })).toEqual([
        'zeal',
        'light',
        'dark',
        'apple',
      ]);
    });

    it('sorts an order once however often it is asked for', () => {
      const counting = new Collator('en');
      const compare = jest.spyOn(counting, 'compare');
      const list = twoBookList(counting);
      list.inOrder({ sort: 'form', scope: WHOLE_TEXT });
      const compared = compare.mock.calls.length;

      list.inOrder({ sort: 'form', scope: WHOLE_TEXT });

      expect(compare).toHaveBeenCalledTimes(compared);
    });

    it('sorts an order afresh once enough later orders have pushed it out', () => {
      const counting = new Collator('en');
      const compare = jest.spyOn(counting, 'compare');
      const list = twoBookList(counting);
      list.inOrder({ sort: 'form', scope: WHOLE_TEXT });
      Array.from({ length: KEPT_ORDERS }, (_, verse) =>
        list.inOrder({
          sort: 'form',
          scope: { kind: 'segment', book: 'GEN', start: verse, end: verse + 1 },
        }),
      );
      const compared = compare.mock.calls.length;

      list.inOrder({ sort: 'form', scope: WHOLE_TEXT });

      expect(compare.mock.calls.length).toBeGreaterThan(compared);
    });
  });

  describe('page', () => {
    it("serves the whole text's default order without collating the runs the page leaves out, counting every entry", () => {
      const { collator: counting, compare } = countingCollator();
      const list = twoBookList(counting);

      const { total, entries } = list.page(
        { sort: 'occurrenceCount', scope: { kind: 'text' } },
        0,
        2,
      );

      expect(entries.map(({ entry }) => entry.form)).toEqual(['light', 'dark']);
      expect(total).toBe(4);
      expect(compare).not.toHaveBeenCalled();
    });

    it('serves every occurrence of an entry in the whole text', () => {
      const { entries } = twoBookList().page(
        { sort: 'occurrenceCount', scope: { kind: 'text' } },
        0,
        1,
      );

      expect(entries[0].occurrences).toHaveLength(3);
    });

    it.each<[string, ListOrder, string[], number]>([
      [
        'the whole text reversed',
        { sort: 'occurrenceCount', reversed: true, scope: { kind: 'text' } },
        ['zeal', 'dark', 'light'],
        4,
      ],
      [
        'the whole text by form',
        { sort: 'form', scope: { kind: 'text' } },
        ['dark', 'light', 'zeal'],
        4,
      ],
      [
        'a book reversed',
        { sort: 'occurrenceCount', reversed: true, scope: { kind: 'book', book: 'GEN' } },
        ['zeal', 'light'],
        3,
      ],
    ])(
      'serves %s from the sorted scope, from the offset to the last entry, counting the scope',
      (_, order, forms, scopeTotal) => {
        const afterFirst = 1;
        const pastTheEnd = 5;

        const { total, entries } = twoBookList().page(order, afterFirst, pastTheEnd);

        expect(entries.map(({ entry }) => entry.form)).toEqual(forms);
        expect(total).toBe(scopeTotal);
      },
    );
  });

  describe('findInScope', () => {
    const list = new ConcordanceEntryList(
      [
        indexBook(
          makeVerseBook([
            { sid: 'GEN 1:1', text: 'light dark' },
            { sid: 'GEN 1:2', text: 'light' },
            { sid: 'GEN 2:1', text: 'light' },
          ]),
        ),
      ],
      collator,
    );

    /** The verses of the occurrences of `form` that `list` finds within `scope`. */
    function versesOf(form: string, scope: Parameters<ConcordanceEntryList['findInScope']>[1]) {
      return list
        .findInScope(form, scope)
        ?.occurrences.map(({ chapter, verse }) => `${chapter}:${verse}`);
    }

    it('finds every occurrence within the whole text', () => {
      expect(versesOf('light', { kind: 'text' })).toEqual(['1:1', '1:2', '2:1']);
    });

    it('finds the occurrences within a chapter', () => {
      expect(versesOf('light', scopeAround('chapter', 'GEN', 1, 2))).toEqual(['1:1', '1:2']);
    });

    /** The words of GEN 1:2 in {@link list}. */
    const SEGMENT_1_2 = { kind: 'segment', book: 'GEN', start: 2, end: 3 } as const;

    it("finds the occurrences among a segment's words, leaving out the words before and after them", () => {
      expect(versesOf('light', SEGMENT_1_2)).toEqual(['1:2']);
    });

    it('finds nothing for a form that does not occur within the scope', () => {
      expect(list.findInScope('dark', SEGMENT_1_2)).toBeUndefined();
    });

    it('finds nothing in a book the list does not hold', () => {
      expect(list.findInScope('light', { kind: 'book', book: 'EXO' })).toBeUndefined();
    });

    it('finds nothing for a form the text lacks', () => {
      expect(list.findInScope('water', { kind: 'text' })).toBeUndefined();
    });
  });

  describe('section scopes', () => {
    const list = new ConcordanceEntryList(
      [
        indexBook(
          makeVerseBook([
            { heading: 's1', verseId: 'GEN 1:0', text: 'Beginning' },
            { sid: 'GEN 1:1', text: 'light dark' },
            { sid: 'GEN 1:2', text: 'light' },
            { heading: 's1', verseId: 'GEN 1:2', text: 'Water' },
            { sid: 'GEN 1:3', text: 'light water' },
          ]),
        ),
      ],
      collator,
    );

    it('finds the occurrences in the section around the verse, its heading included', () => {
      expect(
        list
          .findInScope('water', scopeAround('section', 'GEN', 1, 3))
          ?.occurrences.map(({ surfaceText }) => surfaceText),
      ).toEqual(['Water', 'water']);
    });

    it('leaves out the occurrences of other sections', () => {
      expect(
        list
          .findInScope('light', scopeAround('section', 'GEN', 1, 1))
          ?.occurrences.map(({ chapter, verse }) => `${chapter}:${verse}`),
      ).toEqual(['1:1', '1:2']);
    });

    it('lists the sections of a book by the verses they span', () => {
      expect(list.sectionsOf('GEN')).toEqual([
        { start: { chapter: 1, verse: 1 }, end: { chapter: 1, verse: 2 } },
        { start: { chapter: 1, verse: 3 }, end: { chapter: 1, verse: 3 } },
      ]);
    });

    it('finds the occurrences in the section that the scope names, whatever its verse', () => {
      expect(
        list
          .findInScope('light', { kind: 'section', book: 'GEN', chapter: 1, verse: 2, section: 1 })
          ?.occurrences.map(({ chapter, verse }) => `${chapter}:${verse}`),
      ).toEqual(['1:3']);
    });

    it('lists no sections for a book it does not hold', () => {
      expect(list.sectionsOf('EXO')).toEqual([]);
    });
  });
});

describe('sectionAt', () => {
  const sections = [
    { start: { chapter: 1, verse: 3 }, end: { chapter: 1, verse: 9 } },
    { start: { chapter: 1, verse: 10 }, end: { chapter: 2, verse: 4 } },
  ];

  it('finds the section spanning the verse', () => {
    expect(sectionAt(sections, { chapter: 2, verse: 1 })).toBe(1);
  });

  it('finds the last section starting before a verse that no section spans', () => {
    expect(sectionAt(sections, { chapter: 2, verse: 7 })).toBe(1);
  });

  it('finds the first section for a verse ahead of every section', () => {
    expect(sectionAt(sections, { chapter: 1, verse: 1 })).toBe(0);
  });

  describe('where a mid-verse heading divides a verse', () => {
    const divided = indexBook(
      makeVerseBook([
        { sid: 'PSA 1:1', text: 'light ' },
        { heading: 's1', verseId: 'PSA 1:1', charIndex: 6, text: 'Water' },
        { sid: 'PSA 1:1', text: 'dark', charOffset: 6 },
        { sid: 'PSA 1:2', text: 'light' },
      ]),
    ).sections;

    it('finds the section that the verse opens in', () => {
      expect(sectionAt(divided, { chapter: 1, verse: 1 })).toBe(0);
    });

    it('finds the section after the heading from a later verse', () => {
      expect(sectionAt(divided, { chapter: 1, verse: 2 })).toBe(1);
    });
  });
});

describe('sectionNumbers', () => {
  /** A heading segment, reduced to its `heading` field. */
  const HEADING = { heading: { marker: 's1', verseId: 'GEN 1:1', verseNumber: '1' } };

  it('numbers verse text with no heading before it as the first section', () => {
    expect(sectionNumbers([{}, {}])).toEqual([0, 0]);
  });

  it('puts a run of headings in the section that the verse text after them opens', () => {
    expect(sectionNumbers([{}, HEADING, HEADING, {}])).toEqual([0, 1, 1, 1]);
  });

  it('puts headings ahead of any verse text in the first section', () => {
    expect(sectionNumbers([HEADING, {}])).toEqual([0, 0]);
  });

  it('puts a heading that no verse text follows one past the last section', () => {
    expect(sectionNumbers([{}, HEADING])).toEqual([0, 1]);
  });
});

describe('scopeAround', () => {
  it('keeps only the book for a book scope', () => {
    expect(scopeAround('book', 'MAT', 2, 2)).toStrictEqual({ kind: 'book', book: 'MAT' });
  });

  it('keeps the book and chapter for a chapter scope', () => {
    expect(scopeAround('chapter', 'MAT', 2, 2)).toStrictEqual({
      kind: 'chapter',
      book: 'MAT',
      chapter: 2,
    });
  });

  it('keeps the whole reference for a section scope', () => {
    expect(scopeAround('section', 'MAT', 2, 2)).toStrictEqual({
      kind: 'section',
      book: 'MAT',
      chapter: 2,
      verse: 2,
    });
  });

  it('keeps no reference for the whole text', () => {
    expect(scopeAround('text', 'MAT', 2, 2)).toStrictEqual({ kind: 'text' });
  });
});

describe('scopeReference', () => {
  it.each([
    [scopeAround('chapter', 'MAT', 2, 2), 'MAT 2'],
    [scopeAround('book', 'MAT', 2, 2), 'MAT'],
  ])('names %o as %s', (scope, reference) => {
    expect(scopeReference(scope, undefined)).toBe(reference);
  });

  it('names a section within one chapter by its verses', () => {
    const section = { start: { chapter: 2, verse: 1 }, end: { chapter: 2, verse: 12 } };

    expect(scopeReference(scopeAround('section', 'MAT', 2, 2), section)).toBe('MAT 2:1–12');
  });

  it('names a section across chapters by both chapters', () => {
    const section = { start: { chapter: 1, verse: 18 }, end: { chapter: 2, verse: 12 } };

    expect(scopeReference(scopeAround('section', 'MAT', 2, 2), section)).toBe('MAT 1:18–2:12');
  });

  it('names a one-verse section by its verse', () => {
    const section = { start: { chapter: 2, verse: 1 }, end: { chapter: 2, verse: 1 } };

    expect(scopeReference(scopeAround('section', 'MAT', 2, 1), section)).toBe('MAT 2:1');
  });

  it('names no section it was not given', () => {
    expect(scopeReference(scopeAround('section', 'MAT', 2, 1), undefined)).toBeUndefined();
  });

  it('names nothing for the whole text', () => {
    expect(scopeReference({ kind: 'text' }, undefined)).toBeUndefined();
  });
});

describe('approvedAnalysisOf', () => {
  const book = indexBook(makeVerseBook([{ sid: 'GEN 1:1', text: 'dark dark' }]));
  const [entry] = buildConcordanceEntries([book], collator);
  const [first, second] = entry.occurrences;

  it('finds the analysis an occurrence is approved to', () => {
    const approved = approvals([['a1', 'GEN 1:1:0', 'dark']]);

    expect(approvedAnalysisOf(approved, entry.form, first)).toBe('a1');
    expect(approvedAnalysisOf(approved, entry.form, second)).toBeUndefined();
  });

  it('ignores an approval recorded against a different word at the same place', () => {
    const approved = approvals([['a1', 'GEN 1:1:0', 'light']]);

    expect(approvedAnalysisOf(approved, entry.form, first)).toBeUndefined();
  });
});

describe('deriveConcordanceRows', () => {
  const genesis = indexBook(makeVerseBook([{ sid: 'GEN 1:1', text: 'light light' }]));
  const exodus = indexBook(makeVerseBook([{ sid: 'EXO 1:1', text: 'light' }]));
  const entries = wholeText(buildConcordanceEntries([genesis, exodus], collator));

  it('marks a form with every occurrence approved as analyzed', () => {
    const approved = approvals([
      ['a1', 'GEN 1:1:0', 'light'],
      ['a1', 'GEN 1:1:6', 'light'],
      ['a1', 'EXO 1:1:0', 'light'],
    ]);

    expect(deriveConcordanceRows(entries, approved)[0]).toMatchObject({
      analyzedCount: 3,
      status: 'analyzed',
    });
  });

  it('marks a form with some occurrences approved as partly analyzed', () => {
    const approved = approvals([['a1', 'GEN 1:1:0', 'light']]);

    expect(deriveConcordanceRows(entries, approved)[0]).toMatchObject({
      analyzedCount: 1,
      status: 'partlyAnalyzed',
    });
  });

  it('marks a form with no occurrence approved as unanalyzed', () => {
    expect(deriveConcordanceRows(entries, {})[0]).toMatchObject({
      analyzedCount: 0,
      status: 'unanalyzed',
    });
  });

  it('does not count an occurrence whose token was approved as a different word', () => {
    const approved = approvals([['a1', 'GEN 1:1:0', 'dark']]);

    expect(deriveConcordanceRows(entries, approved)[0]).toMatchObject({
      analyzedCount: 0,
      status: 'unanalyzed',
    });
  });

  it('does not count an approval of the form at a place the form no longer occurs', () => {
    const approved = approvals([
      ['a1', 'GEN 1:1:0', 'light'],
      ['a1', 'GEN 1:2:0', 'light'],
    ]);

    expect(deriveConcordanceRows(entries, approved)[0]).toMatchObject({
      analyzedCount: 1,
      status: 'partlyAnalyzed',
    });
  });

  it('counts and judges only the occurrences within the scope', () => {
    const [{ entry }] = entries;
    const inExodus = { entry, occurrences: entry.occurrences.filter((o) => o.book === 'EXO') };
    const approved = approvals([['a1', 'EXO 1:1:0', 'light']]);

    expect(deriveConcordanceRows([inExodus], approved)[0]).toMatchObject({
      occurrenceCountInScope: 1,
      analyzedCount: 1,
      status: 'analyzed',
    });
  });
});

describe('filterConcordanceEntries', () => {
  const genesis = indexBook(makeVerseBook([{ sid: 'GEN 1:1', text: 'light light dark' }]));
  const exodus = indexBook(makeVerseBook([{ sid: 'EXO 1:1', text: 'light water' }]));
  const entries = wholeText(buildConcordanceEntries([genesis, exodus], collator));
  const noApprovals = async () => ({});

  /** The forms of `scoped` that `filters` keeps, with approvals found by `find`. */
  async function keptForms(
    filters: Parameters<typeof filterConcordanceEntries>[1],
    find: Parameters<typeof filterConcordanceEntries>[2] = noApprovals,
    scoped: readonly ScopedEntry[] = entries,
  ): Promise<string[]> {
    return (await filterConcordanceEntries(scoped, filters, find)).map(({ entry }) => entry.form);
  }

  it('keeps every entry, in order, when nothing narrows', async () => {
    expect(await keptForms({ statuses: [] })).toEqual(['light', 'dark', 'water']);
  });

  it('keeps the forms that occur at least the minimum number of times', async () => {
    expect(await keptForms({ minOccurrences: 2 })).toEqual(['light']);
  });

  it('keeps the forms that occur at most the maximum number of times', async () => {
    expect(await keptForms({ maxOccurrences: 1 })).toEqual(['dark', 'water']);
  });

  it('counts only the occurrences within the scope against the bounds', async () => {
    const inGenesis = entries.map(({ entry }) => ({
      entry,
      occurrences: entry.occurrences.filter((o) => o.book === 'GEN'),
    }));

    expect(await keptForms({ maxOccurrences: 2 }, noApprovals, inGenesis)).toEqual([
      'light',
      'dark',
      'water',
    ]);
  });

  it('keeps the forms in one of the statuses', async () => {
    const find = async () => approvals([['a1', 'GEN 1:1:0', 'light']]);

    expect(await keptForms({ statuses: ['partlyAnalyzed', 'analyzed'] }, find)).toEqual(['light']);
  });

  it('looks up approvals only for the forms that its other fields keep', async () => {
    const find = jest.fn(async () => ({}));

    await keptForms({ maxOccurrences: 1, statuses: ['unanalyzed'] }, find);

    expect(find.mock.calls).toEqual([[['dark', 'water']]]);
  });

  it('looks up no approvals without a status filter', async () => {
    const find = jest.fn(async () => ({}));

    await keptForms({ maxOccurrences: 1 }, find);

    expect(find).not.toHaveBeenCalled();
  });
});

describe('searchConcordanceEntries', () => {
  const genesis = indexBook(makeVerseBook([{ sid: 'GEN 1:1', text: 'Light light dark' }]));
  const exodus = indexBook(makeVerseBook([{ sid: 'EXO 1:1', text: 'lîght light water' }]));
  const entries = wholeText(buildConcordanceEntries([genesis, exodus], collator));
  const [light, dark] = entries;
  const [genesisLight, , exodusLight] = light.occurrences;
  const noIndex = async (): Promise<GlossIndex> => ({ approved: {}, foldedGlosses: new Map() });

  /** The forms of `scoped` that `search` matches, with the gloss index that `index` builds. */
  async function matchedForms(
    search: ConcordanceSearch,
    index: () => Promise<GlossIndex> = noIndex,
    scoped: readonly ScopedEntry[] = entries,
  ): Promise<string[]> {
    return (await searchConcordanceEntries(scoped, search, index)).map(({ entry }) => entry.form);
  }

  /**
   * A gloss index of approvals filed under their form, `light` by default, glossed by each analysis
   * id's gloss.
   */
  function glossIndex(
    filed: readonly Approval[],
    glosses: Readonly<Record<string, string>>,
  ): () => Promise<GlossIndex> {
    return async () => ({
      approved: approvals(filed.map(([id, ref, form = 'light']) => [id, ref, form])),
      foldedGlosses: new Map(Object.entries(glosses)),
    });
  }

  it('keeps every entry when the query folds to nothing', async () => {
    expect(await matchedForms({ text: '  ', field: 'surfaceForm' })).toEqual([
      'light',
      'dark',
      'lîght',
      'water',
    ]);
  });

  it('matches a substring of a spelling, folding case and diacritics', async () => {
    expect(await matchedForms({ text: 'IGH', field: 'surfaceForm' })).toEqual(['light', 'lîght']);
  });

  it('reads no gloss index for a surface form search', async () => {
    const index = jest.fn(noIndex);

    await matchedForms({ text: 'l', field: 'surfaceForm' }, index);

    expect(index).not.toHaveBeenCalled();
  });

  it('matches a form by the gloss approved on one of its occurrences', async () => {
    const index = glossIndex([['a1', genesisLight.tokenRef]], { a1: 'brightness' });

    expect(await matchedForms({ text: 'BRIGHT', field: 'gloss' }, index)).toEqual(['light']);
  });

  it('matches no form when no gloss matches', async () => {
    const index = glossIndex([['a1', genesisLight.tokenRef]], { a1: 'brightness' });

    expect(await matchedForms({ text: 'shade', field: 'gloss' }, index)).toEqual([]);
  });

  it('skips a gloss approved only on an occurrence outside the scope', async () => {
    const index = glossIndex([['a1', exodusLight.tokenRef]], { a1: 'brightness' });
    const inGenesis = entries.map(({ entry }) => ({
      entry,
      occurrences: entry.occurrences.filter((o) => o.book === 'GEN'),
    }));

    expect(await matchedForms({ text: 'bright', field: 'gloss' }, index, inGenesis)).toEqual([]);
  });

  it('skips a gloss approved on a token that is no occurrence of the form', async () => {
    const index = glossIndex([['a1', dark.occurrences[0].tokenRef]], { a1: 'brightness' });

    expect(await matchedForms({ text: 'bright', field: 'gloss' }, index)).toEqual([]);
  });
});

describe('buildGlossIndex', () => {
  it("folds each analysis's gloss in the analysis language", () => {
    const index = buildGlossIndex({}, [analysis('a1', 'Brîght')], 'en');

    expect(index.foldedGlosses).toEqual(new Map([['a1', 'bright']]));
  });

  it('leaves out an analysis without a gloss in the analysis language', () => {
    const index = buildGlossIndex({}, [analysis('a1', 'bright')], 'fr');

    expect(index.foldedGlosses).toEqual(new Map());
  });

  it('keeps the approvals it was given', () => {
    const approved = approvals([['a1', 'GEN 1:1:0']]);

    expect(buildGlossIndex(approved, [], 'en').approved).toBe(approved);
  });
});

describe('tallyAnalyses', () => {
  const book = indexBook(makeVerseBook([{ sid: 'GEN 1:1', text: 'word word word word' }]));
  const [entry] = buildConcordanceEntries([book], collator);

  it('counts the occurrences each analysis covers, most-used first', () => {
    const approved = approvals([
      ['rare', 'GEN 1:1:0'],
      ['common', 'GEN 1:1:5'],
      ['common', 'GEN 1:1:10'],
    ]);
    const records = new Map([
      ['rare', analysis('rare', 'utterance')],
      ['common', analysis('common', 'word')],
    ]);

    expect(tallyAnalyses(entry.form, entry.occurrences, approved, records, 'en')).toEqual([
      { analysisId: 'common', gloss: 'word', count: 2 },
      { analysisId: 'rare', gloss: 'utterance', count: 1 },
    ]);
  });

  it('orders equally used analyses by first use', () => {
    const approved = approvals([
      ['second', 'GEN 1:1:5'],
      ['first', 'GEN 1:1:0'],
    ]);
    const records = new Map([
      ['first', analysis('first', 'one')],
      ['second', analysis('second', 'two')],
    ]);

    expect(
      tallyAnalyses(entry.form, entry.occurrences, approved, records, 'en').map(
        (t) => t.analysisId,
      ),
    ).toEqual(['first', 'second']);
  });

  it('leaves out an approval recorded against a different word', () => {
    const approved = approvals([['a1', 'GEN 1:1:0', 'light']]);

    expect(tallyAnalyses(entry.form, entry.occurrences, approved, new Map(), 'en')).toEqual([]);
  });

  it('reads an analysis with no gloss in the language as unglossed', () => {
    const approved = approvals([['a1', 'GEN 1:1:0']]);
    const records = new Map([['a1', analysis('a1', 'word')]]);

    expect(tallyAnalyses(entry.form, entry.occurrences, approved, records, 'fr')[0].gloss).toBe('');
  });
});

describe('contextLine', () => {
  it('keeps a short verse whole', () => {
    expect(contextLine(occurrenceIn('Then Jacob went on his journey', 'went'))).toEqual({
      before: 'Then Jacob ',
      form: 'went',
      after: ' on his journey',
      clippedBefore: false,
      clippedAfter: false,
    });
  });

  it('trims a long verse back to word breaks on both sides', () => {
    const filler = 'lorem ipsum dolor sit amet consectetur sed do eiusmod tempor';
    const text = `${filler} adipiscing ${filler} elit`;

    const line = contextLine(occurrenceIn(text, 'adipiscing'));

    expect(line).toMatchObject({ form: 'adipiscing', clippedBefore: true, clippedAfter: true });
    expect(text).toContain(`${line.before}adipiscing${line.after}`);
    expect(line.before.length).toBeLessThanOrEqual(CONTEXT_RADIUS);
    expect(line.after.length).toBeLessThanOrEqual(CONTEXT_RADIUS);
    expect(filler.split(' ')).toContain(line.before.trim().split(' ')[0]);
    expect(filler.split(' ')).toContain(line.after.trim().split(' ').at(-1));
  });

  it('keeps the whole word when the cut before the form lands on a space', () => {
    const word = 'b'.repeat(CONTEXT_RADIUS - 1);

    const line = contextLine(occurrenceIn(`lead ${word} Jacob`, 'Jacob'));

    expect(line).toMatchObject({ before: `${word} `, clippedBefore: true });
  });

  it('keeps the whole word when the cut after the form lands on a space', () => {
    const word = 'b'.repeat(CONTEXT_RADIUS - 1);

    const line = contextLine(occurrenceIn(`Jacob ${word} tail`, 'Jacob'));

    expect(line).toMatchObject({ after: ` ${word}`, clippedAfter: true });
  });

  it('cuts text written without spaces at the radius', () => {
    const run = '天'.repeat(CONTEXT_RADIUS + 5);
    const line = contextLine(occurrenceIn(`${run}地${run}`, '地'));

    expect(line.before).toBe('天'.repeat(CONTEXT_RADIUS));
    expect(line.after).toBe('天'.repeat(CONTEXT_RADIUS));
  });

  it('never splits a character outside the basic plane at a cut', () => {
    const run = '𠀀'.repeat(CONTEXT_RADIUS);
    const line = contextLine(occurrenceIn(`${run}x地x${run}`, '地'));

    expect(line.before).toBe(`${'𠀀'.repeat(CONTEXT_RADIUS / 2 - 1)}x`);
    expect(line.after).toBe(`x${'𠀀'.repeat(CONTEXT_RADIUS / 2 - 1)}`);
  });
});

/**
 * GEN 1:3 to 1:5 with verse 4 merged into 3 and verse 5 split before "night". Its words sit at
 * positions 0–6 in the merged segment, 7–8 before the split, and 9 after it.
 */
function resegmentedBook() {
  const book = makeVerseBook([
    { sid: 'GEN 1:3', text: 'Let there be light' },
    { sid: 'GEN 1:4', text: 'it was good' },
    { sid: 'GEN 1:5', text: 'day and night' },
  ]);
  return resegmentBook(book, {
    removedVerseStarts: [tokenRefOf(book, 'it')],
    addedStarts: [{ tokenRef: tokenRefOf(book, 'night'), surfaceText: 'night' }],
  });
}

const RESEGMENTED = resegmentedBook();

describe('segmentWords', () => {
  it("finds the words of a segment that merges verses, by the first verse's id", () => {
    expect(segmentWords(RESEGMENTED, 'GEN 1:3')).toEqual({ start: 0, end: 7 });
  });

  it('finds the words of the later piece of a split verse', () => {
    expect(segmentWords(RESEGMENTED, tokenRefOf(RESEGMENTED, 'night'))).toEqual({
      start: 9,
      end: 10,
    });
  });

  it('takes the SID of a merged verse for the segment where the verse begins', () => {
    expect(segmentWords(RESEGMENTED, 'GEN 1:4')).toEqual({ start: 0, end: 7 });
  });

  it('takes the SID of a bridged verse for the bridge', () => {
    const book = makeVerseBook([
      { sid: 'GEN 1:2', text: 'and darkness' },
      { sid: 'GEN 1:3-4', text: 'let there be light' },
    ]);

    expect(segmentWords(book, 'GEN 1:4')).toEqual({ start: 2, end: 6 });
  });

  it('finds no words for a segment the book lacks', () => {
    expect(segmentWords(RESEGMENTED, 'GEN 2:1')).toBeUndefined();
  });
});
