/// <reference types="jest" />

import type { AssignmentStatus, SenseRef, TextAnalysis, TokenAnalysisLink } from 'interlinearizer';
import { Collator } from 'platform-bible-utils';
import { emptyAnalysis } from '../../types/empty-factories';
import { FIXTURE_STAMPS, makeVerseBook } from '../test-helpers';
import { testSenseRef } from '../components/test-helpers';
import type { TokenAnalysisSummary } from '../../types/analysis-repository';
import { AnalysisIndex } from '../../services/analysisIndex';
import {
  applyCatalogQuery,
  buildCatalogEntries,
  buildCatalogRows,
  catalogKeyOrder,
  deriveFacets,
  narrowCatalog,
  placeHeadings,
  placeUsages,
  reconcileFilters,
  type CatalogFilters,
  type CatalogQuery,
  type CatalogScope,
} from '../../utils/analysis-query';

const scope: CatalogScope = { analysisLanguage: 'en', currentBook: 'GEN' };

/** Builds a query that neither searches nor filters, so each test varies one dimension. */
function makeQuery(overrides: Partial<CatalogQuery> = {}): CatalogQuery {
  return {
    search: '',
    sort: 'usageCount',
    filters: {},
    surfaceCollator: new Collator('el'),
    glossCollator: new Collator('en'),
    ...overrides,
  };
}

/** Builds a link from `tokenRef` to the analysis, approved unless another status is given. */
function link(
  analysisId: string,
  tokenRef: string,
  status: AssignmentStatus = 'approved',
): TokenAnalysisLink {
  return {
    id: `${tokenRef}:${analysisId}:${status}`,
    ...FIXTURE_STAMPS,
    analysisId,
    status,
    token: { tokenRef, surfaceText: 'word' },
  };
}

describe('buildCatalogRows', () => {
  it('builds one row per token analysis, carrying its id and surface form', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'ἀρχῇ' },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'λόγος' },
      ],
    };

    expect(buildCatalogRows(analysis, scope).map((r) => [r.analysisId, r.surfaceText])).toEqual([
      ['ta-1', 'ἀρχῇ'],
      ['ta-2', 'λόγος'],
    ]);
  });

  it('carries whether a breakdown was split from a different spelling', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        {
          ...FIXTURE_STAMPS,
          id: 'ta-1',
          surfaceText: 'received',
          morphemes: [
            { id: 'm-1', form: 'reciev', writingSystem: 'en' },
            { id: 'm-2', form: 'ed', writingSystem: 'en' },
          ],
          morphemesStale: true,
        },
      ],
    };

    expect(buildCatalogRows(analysis, scope)[0].morphemesStale).toBe(true);
  });

  it('counts each approved link on a payload as a usage', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0'), link('ta-1', 'GEN 1:2:4')],
    };

    expect(buildCatalogRows(analysis, scope)[0].usageCount).toBe(2);
  });

  // The data model allows a token only one approved analysis, so a second link on it is a
  // duplicate rather than a second place the analysis is applied.
  it('counts a token carrying the same approval twice as one usage', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0'), link('ta-1', 'GEN 1:1:0')],
    };

    expect(buildCatalogRows(analysis, scope)[0].usageCount).toBe(1);
  });

  it('does not count a rejected link as a usage', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0', 'rejected')],
    };

    expect(buildCatalogRows(analysis, scope)[0].usageCount).toBe(0);
  });

  it('does not count a stale link as a usage', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0', 'stale')],
    };

    expect(buildCatalogRows(analysis, scope)[0].usageCount).toBe(0);
  });

  it('lists the place a stale link names as a stale location', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:5:12', 'stale')],
    };

    expect(buildCatalogRows(analysis, scope)[0].staleLocations).toEqual([
      { tokenRef: 'GEN 1:5:12', book: 'GEN', chapter: 1, verse: 5, charStart: 12 },
    ]);
  });

  it('lists no stale location for an approved link', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0')],
    };

    expect(buildCatalogRows(analysis, scope)[0].staleLocations).toEqual([]);
  });

  // A shared payload loses one place to an upstream edit while its other tokens still apply it.
  it('lists usages and stale locations side by side on one row', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0'), link('ta-1', 'GEN 1:2:0', 'stale')],
    };

    const [row] = buildCatalogRows(analysis, scope);
    expect(row.usages.map((u) => u.tokenRef)).toEqual(['GEN 1:1:0']);
    expect(row.staleLocations.map((u) => u.tokenRef)).toEqual(['GEN 1:2:0']);
  });

  it('orders stale locations by document position', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
      tokenAnalysisLinks: [
        link('ta-1', 'EXO 1:1:0', 'stale'),
        link('ta-1', 'GEN 2:1:0', 'stale'),
        link('ta-1', 'GEN 1:1:0', 'stale'),
      ],
    };

    expect(buildCatalogRows(analysis, scope)[0].staleLocations.map((u) => u.tokenRef)).toEqual([
      'GEN 1:1:0',
      'GEN 2:1:0',
      'EXO 1:1:0',
    ]);
  });

  it('places a row in the books it is stale in', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0'), link('ta-1', 'EXO 1:1:0', 'stale')],
    };

    expect([...buildCatalogRows(analysis, scope)[0].books]).toEqual(['GEN', 'EXO']);
  });

  it('leaves a stale location out of the per-book count', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0', 'stale')],
    };

    expect(buildCatalogRows(analysis, scope)[0].usageCountInBook).toBe(0);
  });

  it('lists a payload with no links at all as a zero-usage row', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
    };

    expect(buildCatalogRows(analysis, scope)).toHaveLength(1);
    expect(buildCatalogRows(analysis, scope)[0].usageCount).toBe(0);
  });

  it('counts only usages in the scope book toward the per-book count', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
      tokenAnalysisLinks: [
        link('ta-1', 'GEN 1:1:0'),
        link('ta-1', 'GEN 1:2:4'),
        link('ta-1', 'JHN 1:1:0'),
      ],
    };

    const [row] = buildCatalogRows(analysis, scope);
    expect(row.usageCount).toBe(3);
    expect(row.usageCountInBook).toBe(2);
  });

  it('parses a usage location out of the token ref', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:5:12')],
    };

    expect(buildCatalogRows(analysis, scope)[0].usages).toEqual([
      { tokenRef: 'GEN 1:5:12', book: 'GEN', chapter: 1, verse: 5, charStart: 12 },
    ]);
  });

  // A USJ verse sid is verbatim, so a bridged verse reaches the catalog as "GEN 1:3-4".
  it('resolves a bridged verse sid to its first verse', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:3-4:0')],
    };

    expect(buildCatalogRows(analysis, scope)[0].usages[0].verse).toBe(3);
  });

  it.each(['LUK 3\u200F:4:0', 'LUK 3:\u200F4:0'])(
    'orders a usage whose ref %j carries a right-to-left mark by its numbers',
    (marked) => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
        tokenAnalysisLinks: [
          link('ta-1', 'LUK 3:5:0'),
          link('ta-1', marked),
          link('ta-1', 'LUK 3:3:0'),
        ],
      };

      const { usages } = buildCatalogRows(analysis, scope)[0];
      expect(usages.map((u) => u.tokenRef)).toEqual(['LUK 3:3:0', marked, 'LUK 3:5:0']);
      expect(usages[1]).toMatchObject({ chapter: 3, verse: 4 });
    },
  );

  // EXO precedes ACT canonically but follows it alphabetically, so the order cannot come from the
  // ref strings.
  it('orders usages by document position across books', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
      tokenAnalysisLinks: [
        link('ta-1', 'ACT 1:1:0'),
        link('ta-1', 'EXO 2:1:0'),
        link('ta-1', 'EXO 1:2:5'),
        link('ta-1', 'EXO 1:2:0'),
        link('ta-1', 'EXO 1:1:0'),
      ],
    };

    expect(buildCatalogRows(analysis, scope)[0].usages.map((u) => u.tokenRef)).toEqual([
      'EXO 1:1:0',
      'EXO 1:2:0',
      'EXO 1:2:5',
      'EXO 2:1:0',
      'ACT 1:1:0',
    ]);
  });

  it('parses a usage in a heading as filed under its verse', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:5/s1#2:4')],
    };

    expect(buildCatalogRows(analysis, scope)[0].usages).toEqual([
      {
        tokenRef: 'GEN 1:5/s1#2:4',
        book: 'GEN',
        chapter: 1,
        verse: 5,
        charStart: 4,
        inHeading: true,
      },
    ]);
  });

  it('orders a usage in an unplaced heading after the text of the verse it is filed under', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
      tokenAnalysisLinks: [
        link('ta-1', 'GEN 1:3:0'),
        link('ta-1', 'GEN 1:2/s1:0'),
        link('ta-1', 'GEN 1:2:9'),
      ],
    };

    expect(buildCatalogRows(analysis, scope)[0].usages.map((u) => u.tokenRef)).toEqual([
      'GEN 1:2:9',
      'GEN 1:2/s1:0',
      'GEN 1:3:0',
    ]);
  });

  it('orders usages in several unplaced headings under one verse by offset', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:2/s1:5'), link('ta-1', 'GEN 1:2/r:2')],
    };

    expect(buildCatalogRows(analysis, scope)[0].usages.map((u) => u.tokenRef)).toEqual([
      'GEN 1:2/r:2',
      'GEN 1:2/s1:5',
    ]);
  });

  it('orders usages at one offset of suffixed verses by ref', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
      tokenAnalysisLinks: [
        link('ta-1', 'GEN 1:1b:0'),
        link('ta-1', 'GEN 1:1c:0'),
        link('ta-1', 'GEN 1:1a:0'),
      ],
    };

    expect(buildCatalogRows(analysis, scope)[0].usages.map((u) => u.tokenRef)).toEqual([
      'GEN 1:1a:0',
      'GEN 1:1b:0',
      'GEN 1:1c:0',
    ]);
  });

  it('orders a usage in a placed heading ahead of the text it precedes', () => {
    const book = makeVerseBook([
      { heading: 's1', verseId: 'PSA 3:0', text: 'A prayer', charIndex: 0 },
      { sid: 'PSA 3:0', text: 'A psalm of David.' },
    ]);
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'A' }],
      tokenAnalysisLinks: [link('ta-1', 'PSA 3:0:0'), link('ta-1', 'PSA 3:0/s1:0')],
    };

    expect(
      buildCatalogRows(analysis, {
        ...scope,
        headingPlacements: placeHeadings(book.segments),
      })[0].usages.map((u) => u.tokenRef),
    ).toEqual(['PSA 3:0/s1:0', 'PSA 3:0:0']);
  });

  it('orders a usage in a placed mid-verse heading between the text either side of it', () => {
    const book = makeVerseBook([
      {
        sid: 'EXO 15:27',
        text: 'They came to Elim, where there were twelve springs of water, and seventy palm trees. They encamped there by the waters.',
      },
      { heading: 's1', verseId: 'EXO 15:27', text: 'The Waters', charIndex: 85 },
    ]);
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'waters' }],
      tokenAnalysisLinks: [
        link('ta-1', 'EXO 15:27:112'),
        link('ta-1', 'EXO 15:27/s1:4'),
        link('ta-1', 'EXO 15:27:0'),
      ],
    };

    expect(
      buildCatalogRows(analysis, {
        ...scope,
        headingPlacements: placeHeadings(book.segments),
      })[0].usages.map((u) => u.tokenRef),
    ).toEqual(['EXO 15:27:0', 'EXO 15:27/s1:4', 'EXO 15:27:112']);
  });

  it('keeps each placed heading at one offset together, in book order', () => {
    const book = makeVerseBook([
      { sid: 'GEN 29:14', text: 'And he abode with him the space of a month.' },
      { heading: 's1', verseId: 'GEN 29:14', text: 'The Wedding of Jacob' },
      { heading: 'r', verseId: 'GEN 29:14', text: 'Genesis 24 Genesis 28' },
    ]);
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'word' }],
      tokenAnalysisLinks: [
        link('ta-1', 'GEN 29:14/r:0'),
        link('ta-1', 'GEN 29:14/s1:4'),
        link('ta-1', 'GEN 29:14/s1:0'),
      ],
    };

    expect(
      buildCatalogRows(analysis, {
        ...scope,
        headingPlacements: placeHeadings(book.segments),
      })[0].usages.map((u) => u.tokenRef),
    ).toEqual(['GEN 29:14/s1:0', 'GEN 29:14/s1:4', 'GEN 29:14/r:0']);
  });
});

describe('buildCatalogRows place totals', () => {
  /** One analysis used in GEN and EXO, and stale in EXO. */
  const spread: TextAnalysis = {
    ...emptyAnalysis(),
    tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'word' }],
    tokenAnalysisLinks: [
      link('ta-1', 'EXO 1:1:0'),
      link('ta-1', 'GEN 1:2:0'),
      link('ta-1', 'EXO 2:1:0', 'stale'),
      link('ta-1', 'EXO 2:2:0', 'stale'),
    ],
  };

  it('carries the first usage in document order', () => {
    expect(buildCatalogRows(spread, scope)[0].firstUsage?.tokenRef).toBe('GEN 1:2:0');
  });

  it('carries no first usage for an unused analysis', () => {
    const unused = { ...spread, tokenAnalysisLinks: [] };

    expect(buildCatalogRows(unused, scope)[0]).not.toHaveProperty('firstUsage');
  });

  it('counts the stale places and lists the books they are in', () => {
    const [row] = buildCatalogRows(spread, scope);

    expect(row.staleCount).toBe(2);
    expect(row.staleBooks).toEqual(['EXO']);
  });
});

describe('buildCatalogEntries', () => {
  /** A summary of an analysis of `surfaceText`, glossed in English and French, used nowhere. */
  function summary(overrides: Partial<TokenAnalysisSummary> = {}): TokenAnalysisSummary {
    return {
      analysis: {
        ...FIXTURE_STAMPS,
        id: 'ta-1',
        surfaceText: 'Word',
        gloss: { en: 'word', fr: 'mot' },
      },
      approvalsByBook: {},
      staleByBook: {},
      firstApprovals: [],
      firstStale: [],
      ...overrides,
    };
  }

  it('derives each entry as the row of the same analysis, but for its place lists', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'Word', gloss: { en: 'word' }, pos: 'noun' },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'other' },
      ],
      tokenAnalysisLinks: [
        link('ta-1', 'GEN 1:2:0'),
        link('ta-1', 'EXO 1:1:0'),
        link('ta-1', 'GEN 1:1/s1:0'),
        link('ta-1', 'EXO 2:1:0', 'stale'),
      ],
    };
    const placed: CatalogScope = {
      ...scope,
      headingPlacements: new Map([['GEN 1:1/s1', { charIndex: 0, order: 0 }]]),
    };

    const entries = buildCatalogEntries(
      new AnalysisIndex(analysis).summarizeTokenAnalyses(),
      placed,
    );

    expect(entries).toEqual(
      // eslint-disable-next-line @typescript-eslint/no-unused-vars -- named only to leave them out
      buildCatalogRows(analysis, placed).map(({ usages, staleLocations, ...row }) => row),
    );
  });

  it('places the first usage among the headings the scope places', () => {
    const headingLast = summary({
      approvalsByBook: { GEN: 2 },
      firstApprovals: ['GEN 1:1:5', 'GEN 1:1/s1:0'],
    });
    const placed: CatalogScope = {
      ...scope,
      headingPlacements: new Map([['GEN 1:1/s1', { charIndex: 0, order: 0 }]]),
    };

    expect(buildCatalogEntries([headingLast], placed)[0].firstUsage?.tokenRef).toBe('GEN 1:1/s1:0');
  });

  it('takes the first usage from the first verse alone', () => {
    const twoVerses = summary({
      approvalsByBook: { GEN: 2 },
      firstApprovals: ['GEN 1:1:5', 'GEN 1:2:0'],
    });

    expect(buildCatalogEntries([twoVerses], scope)[0].firstUsage?.tokenRef).toBe('GEN 1:1:5');
  });

  it('keeps the entry of a summary it derived for the same language and book', () => {
    const used = summary({ approvalsByBook: { GEN: 1 }, firstApprovals: ['GEN 1:1:0'] });
    const [before] = buildCatalogEntries([used], scope);

    expect(buildCatalogEntries([used], { ...scope })[0]).toBe(before);
  });

  it('derives the entry again for another book', () => {
    const used = summary({ approvalsByBook: { GEN: 1 }, firstApprovals: ['GEN 1:1:0'] });
    buildCatalogEntries([used], scope);

    expect(buildCatalogEntries([used], { ...scope, currentBook: 'EXO' })[0].usageCountInBook).toBe(
      0,
    );
  });

  it('derives the entry again for another analysis language', () => {
    const used = summary();
    buildCatalogEntries([used], scope);

    expect(buildCatalogEntries([used], { ...scope, analysisLanguage: 'fr' })[0].gloss).toBe('mot');
  });

  it('derives the entry again when the scope may place a heading in its first verse anew', () => {
    const headingLast = summary({
      approvalsByBook: { GEN: 2 },
      firstApprovals: ['GEN 1:1:5', 'GEN 1:1/s1:0'],
    });
    buildCatalogEntries([headingLast], scope);

    const [entry] = buildCatalogEntries([headingLast], {
      ...scope,
      headingPlacements: new Map([['GEN 1:1/s1', { charIndex: 0, order: 0 }]]),
    });

    expect(entry.firstUsage?.tokenRef).toBe('GEN 1:1/s1:0');
  });
});

describe('placeUsages', () => {
  it('lists the places in document order, headings placed as the scope places them', () => {
    const placed: CatalogScope = {
      ...scope,
      headingPlacements: new Map([['GEN 1:1/s1', { charIndex: 0, order: 0 }]]),
    };

    expect(
      placeUsages(['GEN 1:2:0', 'GEN 1:1:5', 'GEN 1:1/s1:0'], placed).map((u) => u.tokenRef),
    ).toEqual(['GEN 1:1/s1:0', 'GEN 1:1:5', 'GEN 1:2:0']);
  });
});

describe('placeHeadings', () => {
  it("maps each heading to its offset in its verse and its segment's position in the book", () => {
    const book = makeVerseBook([
      { heading: 's1', verseId: 'PSA 133:0', text: 'A prayer', charIndex: 0 },
      { sid: 'PSA 133:0', text: 'A Song of Ascents.' },
      { sid: 'PSA 133:1', text: 'See how good and how pleasant it is.' },
      { heading: 's2', verseId: 'PSA 133:1', text: 'Selah' },
    ]);

    expect([...placeHeadings(book.segments)]).toEqual([
      ['PSA 133:0/s1', { charIndex: 0, order: 0 }],
      ['PSA 133:1/s2', { charIndex: 36, order: 3 }],
    ]);
  });
});

/** An analysis whose morpheme form and gloss share no text with the token's surface form. */
const analyzedEimi: TextAnalysis = {
  ...emptyAnalysis(),
  tokenAnalyses: [
    {
      ...FIXTURE_STAMPS,
      id: 'ta-1',
      surfaceText: 'ἦν',
      morphemes: [{ id: 'm-1', form: 'εἰμί', writingSystem: 'grc', gloss: { en: 'to be' } }],
    },
  ],
};

/**
 * One analysis holding the same single letter in every field a search reads, so a query for more
 * than that letter can only match by reaching across fields — whichever pair it reaches for, and
 * whatever order they are assembled in.
 */
const singleLetterFields: TextAnalysis = {
  ...emptyAnalysis(),
  tokenAnalyses: [
    {
      ...FIXTURE_STAMPS,
      id: 'ta-1',
      surfaceText: 'a',
      gloss: { en: 'a', fr: 'a' },
      morphemes: [
        { id: 'm-1', form: 'a', writingSystem: 'en', gloss: { en: 'a' } },
        { id: 'm-2', form: 'a', writingSystem: 'en', gloss: { en: 'a' } },
      ],
    },
  ],
};

describe('applyCatalogQuery search', () => {
  it('finds a row by a gloss in a language other than the active one', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        {
          ...FIXTURE_STAMPS,
          id: 'ta-1',
          surfaceText: 'λόγος',
          gloss: { en: 'word', fr: 'parole' },
        },
      ],
    };
    const rows = buildCatalogRows(analysis, scope);

    expect(applyCatalogQuery(rows, makeQuery({ search: 'parole' }))).toHaveLength(1);
  });

  it('finds a row by a morpheme form', () => {
    const rows = buildCatalogRows(analyzedEimi, scope);

    expect(applyCatalogQuery(rows, makeQuery({ search: 'ειμι' }))).toHaveLength(1);
  });

  it('finds a row by a morpheme gloss', () => {
    const rows = buildCatalogRows(analyzedEimi, scope);

    expect(applyCatalogQuery(rows, makeQuery({ search: 'to be' }))).toHaveLength(1);
  });

  // Both words are present, but only as separate fields.
  it('matches the whole query as one substring rather than splitting it into terms', () => {
    const rows = buildCatalogRows(analyzedEimi, scope);

    expect(applyCatalogQuery(rows, makeQuery({ search: 'ην to be' }))).toHaveLength(0);
  });

  // The lone letter matching is what makes the misses meaningful: the text is searchable, and only
  // the reach across a boundary is not.
  it('matches no row on a query reaching past a single field, however it spells the gap', () => {
    const rows = buildCatalogRows(singleLetterFields, scope);
    const hits = (search: string) => applyCatalogQuery(rows, makeQuery({ search })).length;

    expect(hits('a')).toBe(1);
    expect(hits('aa')).toBe(0);
    expect(hits('a a')).toBe(0);
    expect(hits('a\na')).toBe(0);
  });

  // The gloss is one field, so the query has to fold to the space inside it rather than to a
  // carriage return no field can hold.
  it('finds a row on a query carrying a pasted Windows line ending', () => {
    const rows = buildCatalogRows(analyzedEimi, scope);

    expect(applyCatalogQuery(rows, makeQuery({ search: 'to\r\nbe' }))).toHaveLength(1);
  });

  // A gloss holding a line break of its own would otherwise spell the separator no match may span.
  it('finds a row by a gloss whose own line break the query spells as a space', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος', gloss: { en: 'spoken\nword' } },
      ],
    };
    const rows = buildCatalogRows(analysis, scope);

    expect(applyCatalogQuery(rows, makeQuery({ search: 'spoken word' }))).toHaveLength(1);
  });

  // No keyboard types a vertical tab, so a gloss carrying one arrived as imported text.
  it('finds a row by a gloss whose line break is not a newline', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος', gloss: { en: 'spoken\vword' } },
      ],
    };
    const rows = buildCatalogRows(analysis, scope);

    expect(applyCatalogQuery(rows, makeQuery({ search: 'spoken word' }))).toHaveLength(1);
  });

  // The marks fold away, leaving the empty query rather than one nothing can match.
  it('keeps every row on a query made only of combining marks', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'ἀρχῇ' },
      ],
    };
    const rows = buildCatalogRows(analysis, scope);

    expect(applyCatalogQuery(rows, makeQuery({ search: '\u0301\u0308' }))).toHaveLength(2);
  });

  it('ignores whitespace around the query, which a typed or pasted search carries', () => {
    const rows = buildCatalogRows(analyzedEimi, scope);

    expect(applyCatalogQuery(rows, makeQuery({ search: '  to be  ' }))).toHaveLength(1);
  });

  // The tonos folds to a bare space, which is whitespace only once the fold has run.
  it('ignores a leading character of the query that folds to a space', () => {
    const rows = buildCatalogRows(analyzedEimi, scope);

    expect(applyCatalogQuery(rows, makeQuery({ search: '΄to be' }))).toHaveLength(1);
  });

  // Both sides fold, so the word-final sigma the text carries meets the ordinary one typed.
  it('finds a row whose surface form ends in a letter the query spells mid-word', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος', gloss: { en: 'word' } },
      ],
    };
    const rows = buildCatalogRows(analysis, scope);

    expect(applyCatalogQuery(rows, makeQuery({ search: 'λογοσ' }))).toHaveLength(1);
  });
});

describe('applyCatalogQuery sort', () => {
  const analysis: TextAnalysis = {
    ...emptyAnalysis(),
    tokenAnalyses: [
      { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'a' },
      { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'b' },
      { ...FIXTURE_STAMPS, id: 'ta-3', surfaceText: 'c' },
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

  it('orders by usage count, most used first', () => {
    const rows = buildCatalogRows(analysis, scope);

    expect(applyCatalogQuery(rows, makeQuery({ sort: 'usageCount' })).map((r) => r.analysisId)) //
      .toEqual(['ta-2', 'ta-3', 'ta-1']);
  });

  it.each([
    ['usageCount', ['ta-1', 'ta-3', 'ta-2']],
    ['surfaceText', ['ta-3', 'ta-2', 'ta-1']],
  ] as const)('orders by %s in reverse when reversed', (sort, expected) => {
    const rows = buildCatalogRows(analysis, scope);

    expect(
      applyCatalogQuery(rows, makeQuery({ sort, reversed: true })).map((r) => r.analysisId),
    ).toEqual(expected);
  });

  it('collates surface forms by the source language rather than by code point', () => {
    const greek: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'βίβλος' },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'ἀρχή' },
      ],
    };
    // Code-point order would leave these as given: the accented alpha sits in the Greek Extended
    // block, above beta.
    expect('βίβλος' < 'ἀρχή').toBe(true);
    const rows = buildCatalogRows(greek, scope);

    expect(applyCatalogQuery(rows, makeQuery({ sort: 'surfaceText' })).map((r) => r.analysisId)) //
      .toEqual(['ta-2', 'ta-1']);
  });

  it('orders by usage count in the scope book, most used first', () => {
    // ta-1 is the more used analysis overall, ta-2 the more used one in GEN.
    const acrossBooks: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'a' },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'b' },
      ],
      tokenAnalysisLinks: [
        link('ta-1', 'GEN 1:1:0'),
        link('ta-1', 'JHN 1:1:0'),
        link('ta-1', 'JHN 1:2:0'),
        link('ta-2', 'GEN 1:2:0'),
        link('ta-2', 'GEN 1:3:0'),
      ],
    };
    const rows = buildCatalogRows(acrossBooks, scope);

    expect(
      applyCatalogQuery(rows, makeQuery({ sort: 'usageCountInBook' })).map((r) => r.analysisId),
    ).toEqual(['ta-2', 'ta-1']);
  });

  // Swedish collates "ä" after "z"; English collates it near "a". Passing the Swedish collator
  // proves the query's collator decides, not a default.
  it('collates glosses with the query collator', () => {
    const glossed: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'a', gloss: { en: 'äpple' } },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'b', gloss: { en: 'zebra' } },
      ],
    };
    const rows = buildCatalogRows(glossed, scope);
    const sortByGloss = (glossCollator: Collator) =>
      applyCatalogQuery(rows, makeQuery({ sort: 'gloss', glossCollator })).map((r) => r.analysisId);

    expect(sortByGloss(new Collator('sv'))).toEqual(['ta-2', 'ta-1']);
    expect(sortByGloss(new Collator('en'))).toEqual(['ta-1', 'ta-2']);
  });

  // Collating alone would open the list with ta-2: a missing gloss is the empty string, which sorts
  // ahead of every word.
  it('sorts a row with no gloss in the scope language after every glossed one', () => {
    const partlyGlossed: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'a', gloss: { en: 'zebra' } },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'b', gloss: { fr: 'parole' } },
        { ...FIXTURE_STAMPS, id: 'ta-3', surfaceText: 'c', gloss: { en: 'apple' } },
      ],
    };
    const rows = buildCatalogRows(partlyGlossed, scope);

    expect(applyCatalogQuery(rows, makeQuery({ sort: 'gloss' })).map((r) => r.analysisId)) //
      .toEqual(['ta-3', 'ta-1', 'ta-2']);
  });

  it('keeps a row with no gloss in the scope language last when the gloss sort is reversed', () => {
    const partlyGlossed: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'a', gloss: { en: 'zebra' } },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'b', gloss: { fr: 'parole' } },
        { ...FIXTURE_STAMPS, id: 'ta-3', surfaceText: 'c', gloss: { en: 'apple' } },
      ],
    };
    const rows = buildCatalogRows(partlyGlossed, scope);

    expect(
      applyCatalogQuery(rows, makeQuery({ sort: 'gloss', reversed: true })).map(
        (r) => r.analysisId,
      ),
    ).toEqual(['ta-1', 'ta-3', 'ta-2']);
  });

  it('orders two rows that both lack a gloss by surface form', () => {
    const unglossed: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'β' },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'α' },
      ],
    };
    const rows = buildCatalogRows(unglossed, scope);

    expect(applyCatalogQuery(rows, makeQuery({ sort: 'gloss' })).map((r) => r.analysisId)) //
      .toEqual(['ta-2', 'ta-1']);
  });

  describe('a row glossed only by its lexicon sense', () => {
    const senseGlosses: Record<string, string> = {
      'sense-mango': 'mango',
      'sense-aardvark': 'aardvark',
    };
    const senseGloss = (ref: SenseRef) => senseGlosses[ref.senseId] ?? '';
    const byGloss = (glossed: TextAnalysis, overrides: Partial<CatalogQuery> = {}) =>
      applyCatalogQuery(
        buildCatalogRows(glossed, scope),
        makeQuery({ sort: 'gloss', ...overrides }),
      ).map((r) => r.analysisId);
    const betweenTyped: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-zebra', surfaceText: 'a', gloss: { en: 'zebra' } },
        {
          ...FIXTURE_STAMPS,
          id: 'ta-mango',
          surfaceText: 'b',
          glossSenseRef: testSenseRef('sense-mango'),
        },
        { ...FIXTURE_STAMPS, id: 'ta-apple', surfaceText: 'c', gloss: { en: 'apple' } },
      ],
    };

    it("sorts by its sense's gloss among typed glosses", () => {
      expect(byGloss(betweenTyped, { senseGloss })).toEqual(['ta-apple', 'ta-mango', 'ta-zebra']);
    });

    it("sorts by its sense's gloss among typed glosses when reversed", () => {
      expect(byGloss(betweenTyped, { senseGloss, reversed: true })) //
        .toEqual(['ta-zebra', 'ta-mango', 'ta-apple']);
    });

    it('sorts as a row with no gloss when the query reads no senses', () => {
      expect(byGloss(betweenTyped)).toEqual(['ta-apple', 'ta-zebra', 'ta-mango']);
    });

    // The sense's gloss, aardvark, would put ta-linked first.
    it("sorts a row by its own gloss over its sense's", () => {
      const typedOverSense: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          {
            ...FIXTURE_STAMPS,
            id: 'ta-linked',
            surfaceText: 'a',
            gloss: { en: 'zebra' },
            glossSenseRef: testSenseRef('sense-aardvark'),
          },
          { ...FIXTURE_STAMPS, id: 'ta-apple', surfaceText: 'b', gloss: { en: 'apple' } },
        ],
      };

      expect(byGloss(typedOverSense, { senseGloss })).toEqual(['ta-apple', 'ta-linked']);
    });
  });

  // ta-1 is the more used analysis, so a count sort would put it first; ta-2 appears earlier.
  it('orders by the first usage in document order', () => {
    const spread: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'a' },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'b' },
      ],
      tokenAnalysisLinks: [
        link('ta-1', 'JHN 1:1:0'),
        link('ta-1', 'JHN 1:2:0'),
        link('ta-1', 'JHN 1:3:0'),
        link('ta-2', 'GEN 1:1:0'),
      ],
    };
    const rows = buildCatalogRows(spread, scope);

    expect(applyCatalogQuery(rows, makeQuery({ sort: 'firstUsage' })).map((r) => r.analysisId)) //
      .toEqual(['ta-2', 'ta-1']);
  });

  it('puts rows with no usages last in first-usage order', () => {
    const someUnused: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'a' },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'b' },
        { ...FIXTURE_STAMPS, id: 'ta-3', surfaceText: 'c' },
        { ...FIXTURE_STAMPS, id: 'ta-4', surfaceText: 'd' },
      ],
      tokenAnalysisLinks: [
        link('ta-2', 'JHN 1:1:0'),
        link('ta-2', 'JHN 1:2:0'),
        link('ta-2', 'JHN 1:3:0'),
        link('ta-3', 'GEN 1:1:0'),
      ],
    };
    const rows = buildCatalogRows(someUnused, scope);

    expect(applyCatalogQuery(rows, makeQuery({ sort: 'firstUsage' })).map((r) => r.analysisId)) //
      .toEqual(['ta-3', 'ta-2', 'ta-1', 'ta-4']);
  });

  // Every row here is unused, so the count sort separates none of them.
  it('orders rows the sort key cannot separate by surface form', () => {
    const tied: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'γ' },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'β' },
        { ...FIXTURE_STAMPS, id: 'ta-3', surfaceText: 'α' },
      ],
    };
    const rows = buildCatalogRows(tied, scope);

    expect(applyCatalogQuery(rows, makeQuery({ sort: 'usageCount' })).map((r) => r.analysisId)) //
      .toEqual(['ta-3', 'ta-2', 'ta-1']);
  });

  // Both rows are unused, so the reversed count sort separates neither.
  it('keeps rows the reversed sort key cannot separate in surface form order', () => {
    const tied: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'γ' },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'β' },
      ],
    };
    const rows = buildCatalogRows(tied, scope);

    expect(
      applyCatalogQuery(rows, makeQuery({ sort: 'usageCount', reversed: true })).map(
        (r) => r.analysisId,
      ),
    ).toEqual(['ta-2', 'ta-1']);
  });

  it('orders two rows sharing a surface form by gloss', () => {
    const homographs: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'α', gloss: { en: 'second' } },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'α', gloss: { en: 'first' } },
      ],
    };
    const rows = buildCatalogRows(homographs, scope);

    expect(applyCatalogQuery(rows, makeQuery({ sort: 'usageCount' })).map((r) => r.analysisId)) //
      .toEqual(['ta-2', 'ta-1']);
  });
});

describe('applyCatalogQuery ties', () => {
  it('orders rows alike in every sorted field by id', () => {
    const alike: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'α' },
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'α' },
      ],
    };

    expect(
      applyCatalogQuery(buildCatalogRows(alike, scope), makeQuery()).map((r) => r.analysisId),
    ).toEqual(['ta-1', 'ta-2']);
  });
});

/** Analyses with and without a morpheme breakdown. */
const mixedBreakdowns: TextAnalysis = {
  ...emptyAnalysis(),
  tokenAnalyses: [
    {
      ...FIXTURE_STAMPS,
      id: 'ta-1',
      surfaceText: 'a',
      morphemes: [{ id: 'm-1', form: 'a', writingSystem: 'grc' }],
    },
    { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'b' },
  ],
};

/** Analyses tagged across every closed vocabulary, alongside an untagged analysis to filter out. */
const tagged: TextAnalysis = {
  ...emptyAnalysis(),
  tokenAnalyses: [
    {
      ...FIXTURE_STAMPS,
      id: 'ta-1',
      surfaceText: 'a',
      pos: 'noun',
      confidence: 'high',
      features: { Number: 'Sg', Case: 'Nom' },
    },
    {
      ...FIXTURE_STAMPS,
      id: 'ta-2',
      surfaceText: 'b',
      pos: 'verb',
      confidence: 'guess',
      features: { Number: 'Pl' },
    },
    { ...FIXTURE_STAMPS, id: 'ta-3', surfaceText: 'c' },
  ],
};

describe('catalogKeyOrder', () => {
  it('orders rows by the sort key alone, tying rows it cannot separate', () => {
    const rows = buildCatalogRows(
      {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'α' },
          { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'β' },
          { ...FIXTURE_STAMPS, id: 'ta-3', surfaceText: 'γ' },
        ],
        tokenAnalysisLinks: [link('ta-3', 'GEN 1:1:0')],
      },
      scope,
    );
    const byKey = catalogKeyOrder(makeQuery({ sort: 'usageCount' }));

    expect(byKey(rows[0], rows[1])).toBe(0);
    expect(byKey(rows[2], rows[0])).toBeLessThan(0);
  });
});

describe('narrowCatalog', () => {
  it('keeps the rows the query keeps in the order given, sorting none', () => {
    const rows = buildCatalogRows(tagged, scope).toReversed();

    expect(
      narrowCatalog(rows, makeQuery({ filters: { pos: ['noun', 'verb'] } })).map(
        (r) => r.analysisId,
      ),
    ).toEqual(['ta-2', 'ta-1']);
  });
});

describe('applyCatalogQuery filters', () => {
  it('keeps only rows used in one of the selected books', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'a' },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'b' },
        { ...FIXTURE_STAMPS, id: 'ta-3', surfaceText: 'c' },
      ],
      tokenAnalysisLinks: [
        link('ta-1', 'GEN 1:1:0'),
        link('ta-2', 'JHN 1:1:0'),
        link('ta-3', 'GEN 1:2:0'),
        link('ta-3', 'MRK 1:1:0'),
      ],
    };
    const rows = buildCatalogRows(analysis, scope);
    const query = makeQuery({ filters: { books: ['JHN', 'MRK'] } });

    // The query's default sort puts the more-used ta-3 first.
    expect(applyCatalogQuery(rows, query).map((r) => r.analysisId)).toEqual(['ta-3', 'ta-2']);
  });

  it('keeps only unused rows when filtering for zero usages', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'a' },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'b' },
      ],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0')],
    };
    const rows = buildCatalogRows(analysis, scope);
    const query = makeQuery({ filters: { zeroUsages: true } });

    expect(applyCatalogQuery(rows, query).map((r) => r.analysisId)).toEqual(['ta-2']);
  });

  it('leaves a row out of zero usages when it is stale somewhere', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'a' },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'b' },
      ],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0', 'stale')],
    };
    const rows = buildCatalogRows(analysis, scope);
    const query = makeQuery({ filters: { zeroUsages: true } });

    expect(applyCatalogQuery(rows, query).map((r) => r.analysisId)).toEqual(['ta-2']);
  });

  it('keeps only rows with a stale location when filtering for stale', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'a' },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'b' },
        { ...FIXTURE_STAMPS, id: 'ta-3', surfaceText: 'c' },
      ],
      tokenAnalysisLinks: [
        link('ta-1', 'GEN 1:1:0'),
        link('ta-2', 'GEN 1:2:0'),
        link('ta-2', 'GEN 1:3:0', 'stale'),
      ],
    };
    const rows = buildCatalogRows(analysis, scope);
    const query = makeQuery({ filters: { stale: true } });

    expect(applyCatalogQuery(rows, query).map((r) => r.analysisId)).toEqual(['ta-2']);
  });

  it('keeps a row stale only in a selected book when filtering by book', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'a' },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'b' },
      ],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0'), link('ta-2', 'EXO 1:1:0', 'stale')],
    };
    const rows = buildCatalogRows(analysis, scope);
    const query = makeQuery({ filters: { books: ['EXO'] } });

    expect(applyCatalogQuery(rows, query).map((r) => r.analysisId)).toEqual(['ta-2']);
  });

  it('keeps a row stale in a selected book when filtering for stale by book', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'a' }],
      tokenAnalysisLinks: [link('ta-1', 'EXO 1:1:0'), link('ta-1', 'GEN 1:1:0', 'stale')],
    };
    const rows = buildCatalogRows(analysis, scope);
    const query = makeQuery({ filters: { stale: true, books: ['GEN'] } });

    expect(applyCatalogQuery(rows, query).map((r) => r.analysisId)).toEqual(['ta-1']);
  });

  it('leaves out a row stale only outside the selected books when filtering for stale', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'a' }],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0'), link('ta-1', 'EXO 1:1:0', 'stale')],
    };
    const rows = buildCatalogRows(analysis, scope);
    const query = makeQuery({ filters: { stale: true, books: ['GEN'] } });

    expect(applyCatalogQuery(rows, query)).toEqual([]);
  });

  it('keeps only rows whose form the text lacks when filtering for not in the text', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'Abraham' },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'Sarai' },
      ],
    };
    const rows = buildCatalogRows(analysis, scope);
    const query = makeQuery({
      filters: { notInText: true },
      isFormInText: (form) => form === 'abraham' || form === 'sarah',
    });

    expect(applyCatalogQuery(rows, query).map((r) => r.analysisId)).toEqual(['ta-2']);
  });

  it('keeps no row as not in the text while the text is unread', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'Sarai' }],
    };
    const rows = buildCatalogRows(analysis, scope);
    const query = makeQuery({ filters: { notInText: true } });

    expect(applyCatalogQuery(rows, query)).toEqual([]);
  });

  /** One analysis glossed in the scope's language (`ta-1`), one only in another (`ta-2`). */
  const glossedInEnglishAndFrench: TextAnalysis = {
    ...emptyAnalysis(),
    tokenAnalyses: [
      { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'a', gloss: { en: 'word' } },
      { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'b', gloss: { fr: 'parole' } },
    ],
  };

  // ta-2 is glossed, just not in the scope's language, so an any-language check would drop it.
  it('keeps a row glossed only in another language when filtering for a missing gloss', () => {
    const rows = buildCatalogRows(glossedInEnglishAndFrench, scope);
    const query = makeQuery({ filters: { gloss: 'lacks' } });

    expect(applyCatalogQuery(rows, query).map((r) => r.analysisId)).toEqual(['ta-2']);
  });

  // A blank gloss reaches storage only in a project file, never from an edit.
  it('keeps a row whose stored gloss is only whitespace when filtering for a missing gloss', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'a', gloss: { en: 'word' } },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'b', gloss: { en: '  ' } },
      ],
    };
    const rows = buildCatalogRows(analysis, scope);
    const query = makeQuery({ filters: { gloss: 'lacks' } });

    expect(applyCatalogQuery(rows, query).map((r) => r.analysisId)).toEqual(['ta-2']);
  });

  it('keeps only rows glossed in the scope language when filtering for a gloss', () => {
    const rows = buildCatalogRows(glossedInEnglishAndFrench, scope);
    const query = makeQuery({ filters: { gloss: 'has' } });

    expect(applyCatalogQuery(rows, query).map((r) => r.analysisId)).toEqual(['ta-1']);
  });

  it('keeps only rows with a morpheme breakdown when filtering for one', () => {
    const rows = buildCatalogRows(mixedBreakdowns, scope);
    const query = makeQuery({ filters: { morphemes: 'has' } });

    expect(applyCatalogQuery(rows, query).map((r) => r.analysisId)).toEqual(['ta-1']);
  });

  it('keeps only rows without a morpheme breakdown when filtering against one', () => {
    const rows = buildCatalogRows(mixedBreakdowns, scope);
    const query = makeQuery({ filters: { morphemes: 'lacks' } });

    expect(applyCatalogQuery(rows, query).map((r) => r.analysisId)).toEqual(['ta-2']);
  });

  it('keeps only rows carrying one of the selected parts of speech', () => {
    const rows = buildCatalogRows(tagged, scope);
    const query = makeQuery({ filters: { pos: ['noun'] } });

    expect(applyCatalogQuery(rows, query).map((r) => r.analysisId)).toEqual(['ta-1']);
  });

  it('drops a row carrying no part of speech at all when filtering on one', () => {
    const rows = buildCatalogRows(tagged, scope);
    const query = makeQuery({ filters: { pos: ['noun', 'verb'] } });

    expect(applyCatalogQuery(rows, query).map((r) => r.analysisId)).toEqual(['ta-1', 'ta-2']);
  });

  it('keeps only rows carrying no part of speech when that is the selected choice', () => {
    const rows = buildCatalogRows(tagged, scope);
    const query = makeQuery({ filters: { pos: [undefined] } });

    expect(applyCatalogQuery(rows, query).map((r) => r.analysisId)).toEqual(['ta-3']);
  });

  it('keeps rows carrying no feature value alongside those carrying a selected one', () => {
    const rows = buildCatalogRows(tagged, scope);
    const query = makeQuery({ filters: { features: { Case: ['Nom', undefined] } } });

    expect(applyCatalogQuery(rows, query).map((r) => r.analysisId)).toEqual([
      'ta-1',
      'ta-2',
      'ta-3',
    ]);
  });

  it('keeps only rows carrying one of the selected confidence levels', () => {
    const rows = buildCatalogRows(tagged, scope);
    const query = makeQuery({ filters: { confidence: ['guess'] } });

    expect(applyCatalogQuery(rows, query).map((r) => r.analysisId)).toEqual(['ta-2']);
  });

  it('keeps only rows matching the selected value of a feature', () => {
    const rows = buildCatalogRows(tagged, scope);
    const query = makeQuery({ filters: { features: { Number: ['Sg'] } } });

    expect(applyCatalogQuery(rows, query).map((r) => r.analysisId)).toEqual(['ta-1']);
  });

  // ta-1 is the only Sg row, and its Case is Nom rather than Acc, so nothing satisfies both.
  it('requires a row to match every feature named in the selection', () => {
    const rows = buildCatalogRows(tagged, scope);
    const query = makeQuery({ filters: { features: { Number: ['Sg'], Case: ['Acc'] } } });

    expect(applyCatalogQuery(rows, query)).toHaveLength(0);
  });

  it('treats an empty book selection as no filter rather than as an impossible one', () => {
    const rows = buildCatalogRows(tagged, scope);
    const query = makeQuery({ filters: { books: [] } });

    expect(applyCatalogQuery(rows, query)).toHaveLength(rows.length);
  });

  it('treats an empty chosen-value selection as no filter', () => {
    const rows = buildCatalogRows(tagged, scope);
    const query = makeQuery({ filters: { pos: [], confidence: [], features: { Number: [] } } });

    expect(applyCatalogQuery(rows, query)).toHaveLength(rows.length);
  });
});

describe('deriveFacets', () => {
  it('offers a book facet once the rows span more than one book', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'a' },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'b' },
      ],
      tokenAnalysisLinks: [link('ta-1', 'JHN 1:1:0'), link('ta-2', 'GEN 1:1:0')],
    };

    expect(deriveFacets(buildCatalogRows(analysis, scope)).books).toEqual(['GEN', 'JHN']);
  });

  it('hides the book facet when every row sits in one book', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'a' },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'b' },
      ],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0'), link('ta-2', 'GEN 1:2:0')],
    };

    expect(deriveFacets(buildCatalogRows(analysis, scope)).books).toBeUndefined();
  });

  it('offers a part-of-speech facet once the rows disagree', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'a', pos: 'noun' },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'b', pos: 'verb' },
      ],
    };

    expect(deriveFacets(buildCatalogRows(analysis, scope)).pos).toEqual(['noun', 'verb']);
  });

  it('offers a confidence facet once the rows disagree', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'a', confidence: 'high' },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'b', confidence: 'guess' },
      ],
    };

    expect(deriveFacets(buildCatalogRows(analysis, scope)).confidence).toEqual(['high', 'guess']);
  });

  // Number varies across the rows; Case does not, so only Number earns a facet.
  it('offers a facet per feature name the rows disagree on', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        {
          ...FIXTURE_STAMPS,
          id: 'ta-1',
          surfaceText: 'a',
          features: { Case: 'Nom', Number: 'Sg' },
        },
        {
          ...FIXTURE_STAMPS,
          id: 'ta-2',
          surfaceText: 'b',
          features: { Case: 'Nom', Number: 'Pl' },
        },
      ],
    };

    expect(deriveFacets(buildCatalogRows(analysis, scope)).features).toEqual({
      Number: ['Pl', 'Sg'],
    });
  });

  // ta-3 carries no Number, which is a choice of the facet rather than an omission from it.
  it('offers the untagged choice on a feature only some rows carry', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'a', features: { Number: 'Sg' } },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'b', features: { Number: 'Pl' } },
        { ...FIXTURE_STAMPS, id: 'ta-3', surfaceText: 'c' },
      ],
    };

    expect(deriveFacets(buildCatalogRows(analysis, scope)).features).toStrictEqual({
      Number: ['Pl', 'Sg', undefined],
    });
  });

  it('offers a part-of-speech facet where a single row is tagged and the rest are not', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'a', pos: 'noun' },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'b' },
      ],
    };

    expect(deriveFacets(buildCatalogRows(analysis, scope)).pos).toStrictEqual(['noun', undefined]);
  });

  it('hides the part-of-speech facet when every row carries the same one', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'a', pos: 'noun' },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'b', pos: 'noun' },
      ],
    };

    expect(deriveFacets(buildCatalogRows(analysis, scope)).pos).toBeUndefined();
  });

  // Nothing in the app writes pos, features, or confidence yet, so an analysis shaped the way the
  // gloss and morpheme write paths shape it must not raise a dropdown with nothing behind it.
  it('derives no facet from fields no write path populates', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'ἀρχῇ', gloss: { en: 'beginning' } },
        {
          ...FIXTURE_STAMPS,
          id: 'ta-2',
          surfaceText: 'ἦν',
          gloss: { en: 'was' },
          morphemes: [{ id: 'm-1', form: 'εἰμί', writingSystem: 'grc', gloss: { en: 'to be' } }],
        },
      ],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0'), link('ta-2', 'JHN 1:1:0')],
    };

    const facets = deriveFacets(buildCatalogRows(analysis, scope));
    expect(facets.pos).toBeUndefined();
    expect(facets.confidence).toBeUndefined();
    expect(facets.features).toBeUndefined();
    expect(facets.books).toEqual(['GEN', 'JHN']);
  });
});

describe('reconcileFilters', () => {
  it('drops a selection whose facet is no longer offered', () => {
    const filters = reconcileFilters({ books: ['EXO'] }, { books: undefined });

    expect(filters.books).toBeUndefined();
  });

  it('drops only the chosen values the facet stopped offering', () => {
    const filters = reconcileFilters({ books: ['GEN', 'EXO'] }, { books: ['GEN', 'JHN'] });

    expect(filters.books).toEqual(['GEN']);
  });

  it('drops a selection whose every choice the facet stopped offering', () => {
    const filters = reconcileFilters({ books: ['EXO'] }, { books: ['GEN', 'JHN'] });

    expect(filters.books).toBeUndefined();
  });

  it('keeps a selection the facet still offers whole', () => {
    const filters = reconcileFilters({ books: ['GEN'] }, { books: ['GEN', 'JHN'] });

    expect(filters.books).toEqual(['GEN']);
  });

  it('returns the same object when every selection survives', () => {
    const chosen: CatalogFilters = { books: ['GEN'], gloss: 'lacks' };

    expect(reconcileFilters(chosen, { books: ['GEN', 'JHN'] })).toBe(chosen);
  });

  it('leaves the filters no facet governs untouched', () => {
    const filters = reconcileFilters(
      { books: ['EXO'], gloss: 'lacks', zeroUsages: true, stale: true, morphemes: 'has' },
      { books: undefined },
    );

    expect(filters.gloss).toBe('lacks');
    expect(filters.zeroUsages).toBe(true);
    expect(filters.stale).toBe(true);
    expect(filters.morphemes).toBe('has');
  });

  it('keeps the not-in-the-text filter when another selection is withdrawn', () => {
    const filters = reconcileFilters({ books: ['EXO'], notInText: true }, { books: undefined });

    expect(filters.notInText).toBe(true);
  });

  it('drops a feature selection whose name lost its facet', () => {
    const filters = reconcileFilters(
      { features: { case: ['nom'], number: ['sg'] } },
      { features: { number: ['sg', 'pl'] } },
    );

    expect(filters.features).toEqual({ number: ['sg'] });
  });

  it('drops the feature filter entirely once no name survives', () => {
    const filters = reconcileFilters({ features: { case: ['nom'] } }, { features: undefined });

    expect(filters.features).toBeUndefined();
  });

  it('keeps the untagged choice while its facet still offers it', () => {
    const filters = reconcileFilters({ pos: [undefined] }, { pos: ['noun', undefined] });

    expect(filters.pos).toEqual([undefined]);
  });

  // Reconciliation withdraws choices; it does not re-interpret the ones it keeps.
  it('leaves a surviving selection narrowing the same rows', () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'a' },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'b' },
      ],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0'), link('ta-2', 'JHN 1:1:0')],
    };
    const rows = buildCatalogRows(analysis, scope);
    const filters = reconcileFilters({ books: ['GEN'] }, deriveFacets(rows));

    expect(applyCatalogQuery(rows, makeQuery({ filters })).map((row) => row.analysisId)).toEqual([
      'ta-1',
    ]);
  });
});
