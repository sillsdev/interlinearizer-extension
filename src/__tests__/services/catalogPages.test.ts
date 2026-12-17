/// <reference types="jest" />

import type { MultiString, TextAnalysis, TokenAnalysisLink } from 'interlinearizer';
import { AnalysisIndex } from '../../services/analysisIndex';
import { emptyAnalysis } from '../../types/empty-factories';
import { FIXTURE_STAMPS } from '../test-helpers';
import {
  CATALOG_FIRST_PLACES,
  countUsages,
  displayedSenseRefs,
  getCatalogPage,
  getCatalogPlaces,
  getHomographRows,
  getRowsByIds,
  locateCatalogRows,
  restoreUntagged,
  summarizeSelection,
  type CatalogPageRequest,
} from '../../services/catalogPages';
import type { CatalogScope } from '../../utils/analysis-query';
import { testSenseRef } from '../components/test-helpers';

const scope: CatalogScope = { analysisLanguage: 'en', currentBook: 'GEN' };

/** Builds a request that neither searches nor filters, sorted by surface form, from the start. */
function makeRequest(overrides: Partial<CatalogPageRequest> = {}): CatalogPageRequest {
  return {
    search: '',
    sort: 'surfaceText',
    filters: {},
    sourceLanguageTag: 'en',
    offset: 0,
    count: 50,
    ...overrides,
  };
}

/** Builds a link from `tokenRef` to the analysis, approved unless `status` says otherwise. */
function link(
  analysisId: string,
  tokenRef: string,
  status: TokenAnalysisLink['status'] = 'approved',
): TokenAnalysisLink {
  return {
    id: `${tokenRef}:${analysisId}`,
    ...FIXTURE_STAMPS,
    analysisId,
    status,
    token: { tokenRef, surfaceText: 'word' },
  };
}

/**
 * One analysis used at more places, and stale at more places, than a page carries. Its places run
 * from verse 1 in document order.
 */
function muchUsed(): TextAnalysis {
  const verses = Array.from({ length: CATALOG_FIRST_PLACES + 3 }, (_unused, index) => index + 1);
  return {
    ...emptyAnalysis(),
    tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'word' }],
    tokenAnalysisLinks: [
      ...verses.map((verse) => link('ta-1', `GEN 1:${verse}:0`)),
      ...verses.map((verse) => link('ta-1', `GEN 2:${verse}:0`, 'stale')),
    ],
  };
}

/** An analysis of five words, one analysis each, so sorting by surface form orders them a–e. */
function fiveWords(): TextAnalysis {
  return {
    ...emptyAnalysis(),
    tokenAnalyses: ['d', 'b', 'e', 'a', 'c'].map((surfaceText) => ({
      ...FIXTURE_STAMPS,
      id: `ta-${surfaceText}`,
      surfaceText,
    })),
    tokenAnalysisLinks: [link('ta-a', 'GEN 1:1:0')],
  };
}

const formInText = () => true;

const MANGO_SENSE = testSenseRef('mango');

/** Rows glossed `apple` and `zebra`, and a row glossed only by {@link MANGO_SENSE}. */
function lexiconGlossed(): TextAnalysis {
  return {
    ...emptyAnalysis(),
    tokenAnalyses: [
      { ...FIXTURE_STAMPS, id: 'ta-zebra', surfaceText: 'a', gloss: { en: 'zebra' } },
      { ...FIXTURE_STAMPS, id: 'ta-mango', surfaceText: 'b', glossSenseRef: MANGO_SENSE },
      { ...FIXTURE_STAMPS, id: 'ta-apple', surfaceText: 'c', gloss: { en: 'apple' } },
    ],
  };
}

/**
 * Reads {@link MANGO_SENSE} as glossed `mango` in English and `aaa` in French, which would sort
 * ahead of `apple`.
 */
const readMango = () => ({ gloss: { fr: 'aaa', en: 'mango' } });

/** The summaries a repository over `analysis` would give. */
function summariesOf(analysis: TextAnalysis) {
  return new AnalysisIndex(analysis).summarizeTokenAnalyses();
}

/** The page `request` asks for over `analysis`. */
function pageOf(
  analysis: TextAnalysis,
  pageScope: CatalogScope,
  request: CatalogPageRequest,
  isFormInText: (form: string) => boolean | undefined,
) {
  return getCatalogPage(summariesOf(analysis), pageScope, request, isFormInText);
}

describe('getCatalogPage', () => {
  it('returns the rows from the offset onward, as many as the count asks for', () => {
    const page = pageOf(fiveWords(), scope, makeRequest({ offset: 1, count: 2 }), formInText);

    expect(page.rows.map((r) => r.surfaceText)).toEqual(['b', 'c']);
  });

  it('keeps only rows whose form the text lacks under the not-in-text filter', () => {
    const page = pageOf(
      fiveWords(),
      scope,
      makeRequest({ filters: { notInText: true } }),
      (form) => form !== 'b' && form !== 'd',
    );

    expect(page.rows.map((r) => r.surfaceText)).toEqual(['b', 'd']);
  });

  it('orders the rows the sort key ties on by their text, up to the page end', () => {
    const tied: TextAnalysis = {
      ...fiveWords(),
      tokenAnalysisLinks: [link('ta-e', 'GEN 1:1:0'), link('ta-e', 'GEN 1:2:0')],
    };

    const page = pageOf(tied, scope, makeRequest({ sort: 'usageCount', count: 3 }), formInText);

    expect(page.rows.map((r) => r.surfaceText)).toEqual(['e', 'a', 'b']);
  });

  it('orders the rows in reverse when the request asks', () => {
    const page = pageOf(
      fiveWords(),
      scope,
      makeRequest({ sort: 'surfaceText', reversed: true, count: 2 }),
      formInText,
    );

    expect(page.rows.map((r) => r.surfaceText)).toEqual(['e', 'd']);
  });

  it('counts every row the query keeps, beyond the page', () => {
    const page = pageOf(fiveWords(), scope, makeRequest({ offset: 1, count: 1 }), formInText);

    expect(page.keptCount).toBe(5);
  });

  it('counts only the rows the query keeps', () => {
    const page = pageOf(fiveWords(), scope, makeRequest({ search: 'b' }), formInText);

    expect(page.keptCount).toBe(1);
  });

  it("places a row's first usages among the headings the scope places", () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'word' }],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:5'), link('ta-1', 'GEN 1:1/s1:0')],
    };
    const headingFirst: CatalogScope = {
      ...scope,
      headingPlacements: new Map([['GEN 1:1/s1', { charIndex: 0, order: 0 }]]),
    };

    const [row] = pageOf(analysis, headingFirst, makeRequest(), formInText).rows;

    expect(row.firstUsages.map((usage) => usage.tokenRef)).toEqual(['GEN 1:1/s1:0', 'GEN 1:1:5']);
  });

  it('flags each row whose normalized form another row shares', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'Run' },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'run' },
        { ...FIXTURE_STAMPS, id: 'ta-3', surfaceText: 'dog' },
      ],
    };

    const page = pageOf(analysis, scope, makeRequest(), formInText);

    expect(Object.fromEntries(page.rows.map((r) => [r.analysisId, r.hasHomograph]))).toEqual({
      'ta-1': true,
      'ta-2': true,
      'ta-3': false,
    });
  });

  it("marks each row whose form the text lacks, once the text's forms are known", () => {
    const page = pageOf(fiveWords(), scope, makeRequest(), (form) => form !== 'b');

    expect(page.rows.filter((r) => r.isNotInText).map((r) => r.analysisId)).toEqual(['ta-b']);
  });

  it('marks no row as not in the text while the text is unread', () => {
    const page = pageOf(fiveWords(), scope, makeRequest(), () => undefined);

    expect(page.rows.some((r) => r.isNotInText)).toBe(false);
  });

  it("carries only a row's first usages, counting them all", () => {
    const [row] = pageOf(muchUsed(), scope, makeRequest(), formInText).rows;

    expect(row.firstUsages.map((usage) => usage.tokenRef)).toEqual(
      Array.from({ length: CATALOG_FIRST_PLACES }, (_unused, index) => `GEN 1:${index + 1}:0`),
    );
    expect(row.usageCount).toBe(CATALOG_FIRST_PLACES + 3);
  });

  it("carries only a row's first stale places, counting them all", () => {
    const [row] = pageOf(muchUsed(), scope, makeRequest(), formInText).rows;

    expect(row.firstStaleLocations.map((place) => place.tokenRef)).toEqual(
      Array.from({ length: CATALOG_FIRST_PLACES }, (_unused, index) => `GEN 2:${index + 1}:0`),
    );
    expect(row.staleCount).toBe(CATALOG_FIRST_PLACES + 3);
  });

  it("leaves out each row's search text, which only the query reads", () => {
    const page = pageOf(fiveWords(), scope, makeRequest(), formInText);

    expect(page.rows.some((row) => 'searchText' in row)).toBe(false);
  });

  it('counts every row the draft holds, whatever the query keeps', () => {
    const page = pageOf(
      fiveWords(),
      scope,
      makeRequest({ search: 'nothing matches this' }),
      formInText,
    );

    expect(page.rowCount).toBe(5);
  });

  it('keeps the facets of a list of summaries it has paged before', () => {
    const summaries = summariesOf(fiveWords());
    const { facets } = getCatalogPage(summaries, scope, makeRequest(), formInText);

    expect(getCatalogPage(summaries, scope, makeRequest({ search: 'b' }), formInText).facets).toBe(
      facets,
    );
  });

  it('offers facets taken against every row, not only the rows the filters keep', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'run', pos: 'verb' },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'dog', pos: 'noun' },
      ],
    };

    const page = pageOf(analysis, scope, makeRequest({ filters: { pos: ['noun'] } }), formInText);

    expect(page.facets.pos).toEqual(['noun', 'verb']);
  });
});

describe('getCatalogPage over lexicon senses', () => {
  it("orders a row glossed only by its sense by the sense's gloss in the scope's language", () => {
    const page = getCatalogPage(
      summariesOf(lexiconGlossed()),
      scope,
      makeRequest({ sort: 'gloss' }),
      formInText,
      readMango,
    );

    expect(page.rows.map(({ analysisId }) => analysisId)) //
      .toEqual(['ta-apple', 'ta-mango', 'ta-zebra']);
  });
});

describe('displayedSenseRefs', () => {
  it('lists the sense of a row that has no gloss of its own', () => {
    expect(displayedSenseRefs(summariesOf(lexiconGlossed()), scope)).toEqual([MANGO_SENSE]);
  });

  /** One row linked to {@link MANGO_SENSE}, with `gloss` of its own. */
  function linkedRow(gloss: MultiString): TextAnalysis {
    return {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-linked', surfaceText: 'a', gloss, glossSenseRef: MANGO_SENSE },
      ],
    };
  }

  it("lists the sense of a row glossed only outside the scope's language", () => {
    expect(displayedSenseRefs(summariesOf(linkedRow({ fr: 'mangue' })), scope)).toEqual([
      MANGO_SENSE,
    ]);
  });

  it('leaves out the sense of a row whose own gloss it displays', () => {
    expect(displayedSenseRefs(summariesOf(linkedRow({ en: 'mango' })), scope)).toEqual([]);
  });
});

describe('locateCatalogRows', () => {
  it('places every kept row in listing order when no ids are named', () => {
    const located = locateCatalogRows(
      summariesOf(fiveWords()),
      scope,
      makeRequest({ search: '' }),
      formInText,
    );

    expect(located).toEqual([
      ['ta-a', 0],
      ['ta-b', 1],
      ['ta-c', 2],
      ['ta-d', 3],
      ['ta-e', 4],
    ]);
  });

  it('places only the named rows, at their places in the whole listing', () => {
    const located = locateCatalogRows(summariesOf(fiveWords()), scope, makeRequest(), formInText, [
      'ta-d',
      'ta-b',
    ]);

    expect(located).toEqual([
      ['ta-b', 1],
      ['ta-d', 3],
    ]);
  });

  it('leaves out a named row the query does not keep', () => {
    const located = locateCatalogRows(
      summariesOf(fiveWords()),
      scope,
      makeRequest({ search: 'b' }),
      formInText,
      ['ta-b', 'ta-d'],
    );

    expect(located).toEqual([['ta-b', 0]]);
  });

  it("places a row glossed only by its sense by the sense's gloss", () => {
    const located = locateCatalogRows(
      summariesOf(lexiconGlossed()),
      scope,
      makeRequest({ sort: 'gloss' }),
      formInText,
      ['ta-mango'],
      readMango,
    );

    expect(located).toEqual([['ta-mango', 1]]);
  });
});

describe('countUsages', () => {
  it('counts a token approving several of the analyses once', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'run' },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'run' },
      ],
      tokenAnalysisLinks: [
        link('ta-1', 'GEN 1:1:0'),
        link('ta-2', 'GEN 1:1:0'),
        link('ta-2', 'GEN 1:2:0'),
      ],
    };

    expect(countUsages(analysis, ['ta-1', 'ta-2'])).toBe(2);
  });

  it('leaves out tokens whose link to the analysis is not approved', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'run' }],
      tokenAnalysisLinks: [
        link('ta-1', 'GEN 1:1:0'),
        { ...link('ta-1', 'GEN 1:2:0'), status: 'stale' },
      ],
    };

    expect(countUsages(analysis, ['ta-1'])).toBe(1);
  });
});

describe('getRowsByIds', () => {
  it('returns the rows of the named analyses, in the order named', () => {
    const rows = getRowsByIds(fiveWords(), scope, ['ta-c', 'ta-a']);

    expect(rows.map((r) => r.analysisId)).toEqual(['ta-c', 'ta-a']);
  });

  it('leaves out an id no analysis carries', () => {
    const rows = getRowsByIds(fiveWords(), scope, ['ta-gone', 'ta-a']);

    expect(rows.map((r) => r.analysisId)).toEqual(['ta-a']);
  });
});

describe('getCatalogPlaces', () => {
  const verses = Array.from({ length: CATALOG_FIRST_PLACES + 3 }, (_unused, index) => index + 1);

  it('lists every usage, when asked for as many, and every stale place, in document order', () => {
    const places = getCatalogPlaces(muchUsed(), scope, 'ta-1', verses.length);

    expect(places?.usages.map((usage) => usage.tokenRef)).toEqual(
      verses.map((verse) => `GEN 1:${verse}:0`),
    );
    expect(places?.staleLocations.map((place) => place.tokenRef)).toEqual(
      verses.map((verse) => `GEN 2:${verse}:0`),
    );
  });

  it('lists only the first usages it is asked for, but every stale place', () => {
    const places = getCatalogPlaces(muchUsed(), scope, 'ta-1', 2);

    expect(places?.usages.map((usage) => usage.tokenRef)).toEqual(['GEN 1:1:0', 'GEN 1:2:0']);
    expect(places?.staleLocations).toHaveLength(verses.length);
  });

  it('lists nothing for an id no analysis carries', () => {
    expect(getCatalogPlaces(muchUsed(), scope, 'ta-gone', verses.length)).toBeUndefined();
  });
});

describe('getHomographRows', () => {
  /**
   * Three analyses of one form in different cases, used once, three times and twice, beside a
   * fourth of another form.
   */
  function homographs(): TextAnalysis {
    return {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'Run' },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'run' },
        { ...FIXTURE_STAMPS, id: 'ta-3', surfaceText: 'RUN' },
        { ...FIXTURE_STAMPS, id: 'ta-4', surfaceText: 'dog' },
      ],
      tokenAnalysisLinks: [
        link('ta-1', 'GEN 1:1:0'),
        link('ta-2', 'GEN 1:2:0'),
        link('ta-2', 'GEN 1:3:0'),
        link('ta-2', 'GEN 1:4:0'),
        link('ta-3', 'GEN 1:5:0'),
        link('ta-3', 'GEN 1:6:0'),
      ],
    };
  }

  it("returns every row sharing the analysis's normalized form, most used first", () => {
    const rows = getHomographRows(homographs(), scope, 'ta-1');

    expect(rows.map((r) => r.analysisId)).toEqual(['ta-2', 'ta-3', 'ta-1']);
  });

  it('returns no rows for an id no analysis carries', () => {
    expect(getHomographRows(homographs(), scope, 'ta-gone')).toEqual([]);
  });
});

describe('summarizeSelection', () => {
  /**
   * Two homographs and a third word. All but the second are glossed; they are used once, twice and
   * once.
   */
  function selectable(): TextAnalysis {
    return {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'Run', gloss: { en: 'go' } },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'run', gloss: { en: ' ' } },
        { ...FIXTURE_STAMPS, id: 'ta-3', surfaceText: 'dog', gloss: { en: 'hound' } },
      ],
      tokenAnalysisLinks: [
        link('ta-1', 'GEN 1:1:0'),
        link('ta-2', 'GEN 1:2:0'),
        link('ta-2', 'GEN 1:3:0'),
        link('ta-3', 'GEN 1:4:0'),
      ],
    };
  }

  it('counts the distinct tokens the selected analyses are used at', () => {
    expect(summarizeSelection(selectable(), scope, ['ta-1', 'ta-3']).usageCount).toBe(2);
  });

  it('names the selected analyses carrying a gloss in the analysis language, in the order given', () => {
    expect(summarizeSelection(selectable(), scope, ['ta-3', 'ta-2', 'ta-1']).glossedIds).toEqual([
      'ta-3',
      'ta-1',
    ]);
  });

  it('offers to merge homographs into the most used of them', () => {
    expect(summarizeSelection(selectable(), scope, ['ta-1', 'ta-2']).merge).toEqual({
      survivorId: 'ta-2',
      mergedIds: ['ta-1'],
    });
  });

  it('breaks a tie in use for the survivor by the order given', () => {
    const analysis = selectable();
    const tied = {
      ...analysis,
      tokenAnalysisLinks: analysis.tokenAnalysisLinks.filter(
        (l) => l.token.tokenRef !== 'GEN 1:3:0',
      ),
    };

    expect(summarizeSelection(tied, scope, ['ta-2', 'ta-1']).merge?.survivorId).toBe('ta-2');
  });

  it('offers no merge of analyses of different forms', () => {
    expect(summarizeSelection(selectable(), scope, ['ta-1', 'ta-3']).merge).toBeUndefined();
  });

  it('offers no merge of a single analysis', () => {
    expect(summarizeSelection(selectable(), scope, ['ta-1']).merge).toBeUndefined();
  });
});

describe('restoreUntagged', () => {
  it('brings back the untagged choice that a trip through JSON turns to null', () => {
    const sent = {
      books: ['GEN'],
      pos: [undefined, 'noun'],
      confidence: [undefined],
      features: { case: [undefined, 'nom'] },
      stale: true,
    };

    expect(restoreUntagged(JSON.parse(JSON.stringify(sent)))).toStrictEqual(sent);
  });

  it('leaves absent choices absent', () => {
    expect(restoreUntagged({ stale: true })).toStrictEqual({ stale: true });
  });
});
