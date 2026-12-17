/// <reference types="jest" />

import { foldForSearch, foldSearchFields, foldSearchQuery } from '../../utils/search-fold';

describe('foldForSearch', () => {
  it('folds Greek accents and the iota subscript away', () => {
    expect(foldForSearch('ἀρχῇ')).toBe(foldForSearch('αρχη'));
  });

  it('folds Hebrew points away', () => {
    expect(foldForSearch('שָׁלוֹם')).toBe(foldForSearch('שלום'));
  });

  it('strips a Latin diacritic rather than transliterating it', () => {
    expect(foldForSearch('šālôm')).toBe('salom');
  });

  it('lowercases so a query matches a capitalized form', () => {
    expect(foldForSearch('Ἀρχή')).toBe(foldForSearch('αρχη'));
  });

  it('keeps a spacing combining mark, which spells a vowel rather than decorating one', () => {
    const folded = foldForSearch('कि');
    expect(folded).toBe('कि');
    expect(folded).not.toBe(foldForSearch('क'));
  });

  // The virama that binds the conjunct is nonspacing.
  it('merges a Devanagari conjunct with the cluster written without its joiner', () => {
    expect(foldForSearch('क्ष')).toBe(foldForSearch('कष'));
  });

  // Thai writes this word's vowel and tone as nonspacing marks, leaving the consonant alone.
  it('merges Thai words differing only in the marks that spell their vowels', () => {
    expect(foldForSearch('ที่')).toBe(foldForSearch('ท'));
  });

  it('folds a Greek final sigma to the shape the letter takes mid-word', () => {
    expect(foldForSearch('λόγος')).toBe(foldForSearch('λογοσ'));
  });

  it('folds a Hebrew final form to the shape the letter takes mid-word', () => {
    expect(foldForSearch('שָׁלוֹם')).toBe(foldForSearch('שלומ'));
  });

  it('folds a final sigma reached by lowercasing a capitalized form', () => {
    expect(foldForSearch('ΛΌΓΟΣ')).toBe(foldForSearch('λογοσ'));
  });

  // Arabic shapes its letters as it renders, so plain text needs no folding; text carrying the
  // presentation forms an older encoding spelled out does.
  it('folds Arabic presentation forms to the letters typed for them', () => {
    expect(foldForSearch('ﺑﻴﺖ')).toBe(foldForSearch('بيت'));
  });

  it('folds a lunate sigma, which stands for the letter at either position', () => {
    expect(foldForSearch('ϲοφία')).toBe(foldForSearch('σοφια'));
  });

  it('folds a long s, the word-medial shape an older Latin typography wrote', () => {
    expect(foldForSearch('ſanctus')).toBe(foldForSearch('sanctus'));
  });

  it('keeps a stroked letter, which its script counts as a letter of its own', () => {
    const folded = foldForSearch('łuk');
    expect(folded).toBe('łuk');
    expect(folded).not.toBe(foldForSearch('luk'));
  });

  it('keeps an eszett distinct from the two letters that spell its uppercase', () => {
    const folded = foldForSearch('Straße');
    expect(folded).toBe('straße');
    expect(folded).not.toBe(foldForSearch('strasse'));
  });
});

describe('foldSearchFields', () => {
  it('folds each field and keeps them apart, so no match spans two', () => {
    expect(foldSearchFields(['Brîght', 'Dark'])).toBe('bright\ndark');
  });

  it('reads a line ending within a field as a space', () => {
    expect(foldSearchFields(['bright\r\nlight'])).toBe('bright light');
  });
});

describe('foldSearchQuery', () => {
  it('folds the query and trims it', () => {
    expect(foldSearchQuery(' Brîght ')).toBe('bright');
  });

  it('trims a spacing diacritic that folds to a space', () => {
    expect(foldSearchQuery('\u00b4')).toBe('');
  });

  it('reads a line ending in the query as a space', () => {
    expect(foldSearchQuery('bright\nlight')).toBe('bright light');
  });
});
