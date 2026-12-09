/// <reference types="jest" />

import type { TokenAnalysis } from 'interlinearizer';
import { Collator } from 'platform-bible-utils';
import type { ApprovalsByForm } from '../../types/analysis-repository';
import { FIXTURE_STAMPS, makeVerseBook } from '../test-helpers';
import {
  CONTEXT_RADIUS,
  ConcordanceEntryList,
  type ConcordanceOrder,
  approvedAnalysisOf,
  buildConcordanceEntries,
  contextLine,
  deriveConcordanceRows,
  indexBook,
  tallyAnalyses,
  type ConcordanceOccurrence,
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

/** Builds an occurrence of the form at `charStart` in `contextText`. */
function occurrenceIn(contextText: string, form: string): ConcordanceOccurrence {
  const charStart = contextText.indexOf(form);
  return {
    tokenRef: `GEN 1:1:${charStart}`,
    book: 'GEN',
    chapter: 1,
    verse: 1,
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
        surfaceText: 'encamped',
        contextText: 'They encamped there by the waters.',
        charStart: 5,
        charEnd: 13,
      },
    ]);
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

  it('counts occurrences per book', () => {
    const genesis = indexBook(makeVerseBook([{ sid: 'GEN 1:1', text: 'light light' }]));
    const exodus = indexBook(makeVerseBook([{ sid: 'EXO 1:1', text: 'light' }]));

    const [entry] = buildConcordanceEntries([genesis, exodus], collator);

    expect(Object.fromEntries(entry.countByBook)).toEqual({ GEN: 2, EXO: 1 });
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

  it('finds an entry by its form', () => {
    const book = indexBook(makeVerseBook([{ sid: 'GEN 1:1', text: 'zeal Light' }]));
    const list = new ConcordanceEntryList([book], collator);

    expect(list.find('light')?.displayText).toBe('Light');
    expect(list.find('dark')).toBeUndefined();
  });

  describe('sliceInOrder', () => {
    /** "light" thrice in Genesis, "dark" twice in Exodus, "apple" and "zeal" once in Genesis. */
    function twoBookList() {
      return new ConcordanceEntryList(
        [
          indexBook(makeVerseBook([{ sid: 'GEN 1:1', text: 'zeal light light light apple' }])),
          indexBook(makeVerseBook([{ sid: 'EXO 1:1', text: 'dark dark' }])),
        ],
        collator,
      );
    }

    /** The forms of every entry of `list` in `order`. */
    function formsIn(list: ConcordanceEntryList, order: ConcordanceOrder) {
      return list.sliceInOrder(order, 0, list.length).map((e) => e.form);
    }

    it('orders the most frequent first, unreversed', () => {
      expect(formsIn(twoBookList(), { sort: 'occurrenceCount', currentBook: 'GEN' })).toEqual([
        'light',
        'dark',
        'apple',
        'zeal',
      ]);
    });

    it('orders the least frequent first, ties still collated, when reversed', () => {
      expect(
        formsIn(twoBookList(), { sort: 'occurrenceCount', reversed: true, currentBook: 'GEN' }),
      ).toEqual(['apple', 'zeal', 'dark', 'light']);
    });

    it('orders by how often each form occurs in the current book', () => {
      expect(formsIn(twoBookList(), { sort: 'occurrenceCountInBook', currentBook: 'EXO' })).toEqual(
        ['dark', 'apple', 'light', 'zeal'],
      );
    });

    it('orders forms by the collator', () => {
      expect(formsIn(twoBookList(), { sort: 'form', currentBook: 'GEN' })).toEqual([
        'apple',
        'dark',
        'light',
        'zeal',
      ]);
    });

    it('orders forms in reverse when reversed', () => {
      expect(formsIn(twoBookList(), { sort: 'form', reversed: true, currentBook: 'GEN' })).toEqual([
        'zeal',
        'light',
        'dark',
        'apple',
      ]);
    });

    it('slices the ordered entries', () => {
      const list = twoBookList();

      expect(
        list.sliceInOrder({ sort: 'form', currentBook: 'GEN' }, 1, 3).map((e) => e.form),
      ).toEqual(['dark', 'light']);
    });

    it('sorts an order once however often it is sliced', () => {
      const counting = new Collator('en');
      const compare = jest.spyOn(counting, 'compare');
      const list = new ConcordanceEntryList(
        [indexBook(makeVerseBook([{ sid: 'GEN 1:1', text: 'zeal apple light' }]))],
        counting,
      );
      list.sliceInOrder({ sort: 'form', currentBook: 'GEN' }, 0, 1);
      const compared = compare.mock.calls.length;

      list.sliceInOrder({ sort: 'form', currentBook: 'GEN' }, 1, 2);

      expect(compare).toHaveBeenCalledTimes(compared);
    });

    it('sorts the per-book order afresh for another book', () => {
      const list = twoBookList();
      formsIn(list, { sort: 'occurrenceCountInBook', currentBook: 'EXO' });

      expect(formsIn(list, { sort: 'occurrenceCountInBook', currentBook: 'GEN' })).toEqual([
        'light',
        'apple',
        'zeal',
        'dark',
      ]);
    });
  });
});

describe('approvedAnalysisOf', () => {
  const book = indexBook(makeVerseBook([{ sid: 'GEN 1:1', text: 'dark dark' }]));
  const [entry] = buildConcordanceEntries([book], collator);
  const [first, second] = entry.occurrences;

  it('finds the analysis an occurrence is approved to', () => {
    const approved = approvals([['a1', 'GEN 1:1:0', 'dark']]);

    expect(approvedAnalysisOf(approved, entry, first)).toBe('a1');
    expect(approvedAnalysisOf(approved, entry, second)).toBeUndefined();
  });

  it('ignores an approval recorded against a different word at the same place', () => {
    const approved = approvals([['a1', 'GEN 1:1:0', 'light']]);

    expect(approvedAnalysisOf(approved, entry, first)).toBeUndefined();
  });
});

describe('deriveConcordanceRows', () => {
  const genesis = indexBook(makeVerseBook([{ sid: 'GEN 1:1', text: 'light light' }]));
  const exodus = indexBook(makeVerseBook([{ sid: 'EXO 1:1', text: 'light' }]));
  const entries = buildConcordanceEntries([genesis, exodus], collator);

  it('marks a form with every occurrence approved as analyzed', () => {
    const approved = approvals([
      ['a1', 'GEN 1:1:0', 'light'],
      ['a1', 'GEN 1:1:6', 'light'],
      ['a1', 'EXO 1:1:0', 'light'],
    ]);

    expect(deriveConcordanceRows(entries, approved, 'GEN')[0]).toMatchObject({
      analyzedCount: 3,
      status: 'analyzed',
    });
  });

  it('marks a form with some occurrences approved as partly analyzed', () => {
    const approved = approvals([['a1', 'GEN 1:1:0', 'light']]);

    expect(deriveConcordanceRows(entries, approved, 'GEN')[0]).toMatchObject({
      analyzedCount: 1,
      status: 'partlyAnalyzed',
    });
  });

  it('marks a form with no occurrence approved as unanalyzed', () => {
    expect(deriveConcordanceRows(entries, {}, 'GEN')[0]).toMatchObject({
      analyzedCount: 0,
      status: 'unanalyzed',
    });
  });

  it('does not count an occurrence whose token was approved as a different word', () => {
    const approved = approvals([['a1', 'GEN 1:1:0', 'dark']]);

    expect(deriveConcordanceRows(entries, approved, 'GEN')[0]).toMatchObject({
      analyzedCount: 0,
      status: 'unanalyzed',
    });
  });

  it('does not count an approval of the form at a place the form no longer occurs', () => {
    const approved = approvals([
      ['a1', 'GEN 1:1:0', 'light'],
      ['a1', 'GEN 1:2:0', 'light'],
    ]);

    expect(deriveConcordanceRows(entries, approved, 'GEN')[0]).toMatchObject({
      analyzedCount: 1,
      status: 'partlyAnalyzed',
    });
  });

  it('counts the occurrences in the current book', () => {
    expect(deriveConcordanceRows(entries, {}, 'EXO')[0].occurrenceCountInBook).toBe(1);
  });

  it('counts none in a current book the form does not occur in', () => {
    expect(deriveConcordanceRows(entries, {}, 'LEV')[0].occurrenceCountInBook).toBe(0);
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

    expect(tallyAnalyses(entry, approved, records, 'en')).toEqual([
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

    expect(tallyAnalyses(entry, approved, records, 'en').map((t) => t.analysisId)).toEqual([
      'first',
      'second',
    ]);
  });

  it('leaves out an approval recorded against a different word', () => {
    const approved = approvals([['a1', 'GEN 1:1:0', 'light']]);

    expect(tallyAnalyses(entry, approved, new Map(), 'en')).toEqual([]);
  });

  it('reads an analysis with no gloss in the language as unglossed', () => {
    const approved = approvals([['a1', 'GEN 1:1:0']]);
    const records = new Map([['a1', analysis('a1', 'word')]]);

    expect(tallyAnalyses(entry, approved, records, 'fr')[0].gloss).toBe('');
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
