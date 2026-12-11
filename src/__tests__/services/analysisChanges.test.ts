/// <reference types="jest" />

import type {
  Book,
  PhraseAnalysis,
  SegmentAnalysis,
  TextAnalysis,
  TokenAnalysis,
} from 'interlinearizer';
import { describeChange, describeScriptureEdit } from '../../services/analysisChanges';
import { DraftRepository } from '../../services/draftRepository';
import type { AppliedChangeSet, ChangeSet } from '../../types/analysis-repository';
import { emptyAnalysis, emptyDraft } from '../../types/empty-factories';
import { scopeRecordOf } from '../../utils/change-set';
import {
  creating,
  deleting,
  FIXTURE_STAMPS,
  makePhraseLink,
  makeSegmentLink,
  makeTokenLink,
  makeVerseBook,
  memoryStorage,
  seedRepository,
  silentLogger,
  tokenRefOf,
  updating,
} from '../test-helpers';

const book = makeVerseBook([
  { sid: 'GEN 29:1', text: 'Then Jacob went on his journey' },
  { sid: 'GEN 29:2', text: 'And he looked' },
  { sid: 'GEN 29:3', text: 'And thither were all the flocks gathered' },
]);
const ref = (surfaceText: string) => tokenRefOf(book, surfaceText);

async function repositoryOver(analysis: Partial<TextAnalysis> = {}): Promise<DraftRepository> {
  const { storage } = memoryStorage();
  const repository = new DraftRepository(storage, 'src', silentLogger());
  await seedRepository(repository, {
    ...emptyDraft('src'),
    analysis: { ...emptyAnalysis(), ...analysis },
  });
  return repository;
}

const held = (bookId: string): Book | undefined => (bookId === 'GEN' ? book : undefined);

describe('describeChange', () => {
  it("names the range of the segment a token link was put on, the link's analysis, and its token's form", async () => {
    const link = makeTokenLink('ta-he', ref('he'), { surfaceText: 'He' });
    const changes: AppliedChangeSet = {
      intent: 'writeGloss',
      tokenAnalysisLinks: { puts: [link], deletes: [] },
    };
    const inverse: ChangeSet = { intent: 'writeGloss', tokenAnalysisLinks: deleting([link]) };

    const change = await describeChange(await repositoryOver(), { changes, inverse }, held);

    expect(change).toStrictEqual({
      books: [{ bookId: 'GEN', ranges: [{ start: 1, end: 2 }] }],
      analysisIds: ['ta-he'],
      forms: ['he'],
      queries: ['getCatalogRows', 'getConcordance'],
    });
  });

  it("names the form of a removed token link's token", async () => {
    const link = makeTokenLink('ta-he', ref('he'), { surfaceText: 'He' });
    const changes: AppliedChangeSet = {
      intent: 'writeGloss',
      tokenAnalysisLinks: { puts: [], deletes: [link.id], removed: [link] },
    };
    const inverse: ChangeSet = {
      intent: 'writeGloss',
      tokenAnalysisLinks: creating([link]),
    };

    const change = await describeChange(await repositoryOver(), { changes, inverse }, held);

    expect(change.forms).toStrictEqual(['he']);
  });

  it('names where a moved link was and where it went, joining neighboring segments into one range', async () => {
    const before = makeTokenLink('ta-a', ref('Then'), { id: 'tl' });
    const after = makeTokenLink('ta-b', ref('And'), { id: 'tl' });
    const elsewhere = makeTokenLink('ta-c', ref('flocks'));
    const changes: AppliedChangeSet = {
      intent: 'move',
      tokenAnalysisLinks: { puts: [after, elsewhere], deletes: [] },
    };
    const inverse: ChangeSet = {
      intent: 'move',
      tokenAnalysisLinks: {
        creates: [],
        updates: [{ before: after, after: before }],
        deletes: [elsewhere],
      },
    };

    const change = await describeChange(await repositoryOver(), { changes, inverse }, held);

    expect(change.books).toStrictEqual([{ bookId: 'GEN', ranges: [{ start: 0, end: 3 }] }]);
    expect(change.analysisIds).toStrictEqual(['ta-a', 'ta-b', 'ta-c']);
  });

  it('names a book the host holds no outline for whole', async () => {
    const link = makeTokenLink('ta', 'EXO 1:1:0');
    const changes: AppliedChangeSet = {
      intent: 'x',
      tokenAnalysisLinks: { puts: [link], deletes: [] },
    };
    const inverse: ChangeSet = { intent: 'x', tokenAnalysisLinks: deleting([link]) };

    const change = await describeChange(await repositoryOver(), { changes, inverse }, held);

    expect(change.books).toStrictEqual([{ bookId: 'EXO' }]);
  });

  it('names whole each book whose boundaries the change moved, and only those', async () => {
    const scope = scopeRecordOf(emptyDraft('src'));
    const split = {
      removedVerseStarts: ['EXO 1:2:0'],
      addedStarts: [{ tokenRef: ref('he'), surfaceText: 'he' }],
    };
    const link = makeTokenLink('ta', ref('Then'));
    const changes: AppliedChangeSet = {
      intent: 'splitSegment',
      scope: { ...scope, segmentation: split },
      tokenAnalysisLinks: { puts: [link], deletes: [] },
    };
    const inverse: ChangeSet = {
      intent: 'splitSegment',
      scope: {
        before: { ...scope, segmentation: split },
        after: { ...scope, segmentation: { removedVerseStarts: ['EXO 1:2:0'], addedStarts: [] } },
      },
      tokenAnalysisLinks: deleting([link]),
    };

    const change = await describeChange(await repositoryOver(), { changes, inverse }, held);

    expect(change.books).toStrictEqual([{ bookId: 'GEN' }]);
  });

  it('names a link on a token the text no longer holds nowhere', async () => {
    const link = makeTokenLink('ta', 'GEN 29:9:0', { status: 'stale' });
    const changes: AppliedChangeSet = {
      intent: 'x',
      tokenAnalysisLinks: { puts: [], deletes: [link.id], removed: [link] },
    };
    const inverse: ChangeSet = { intent: 'x', tokenAnalysisLinks: creating([link]) };

    const change = await describeChange(await repositoryOver(), { changes, inverse }, held);

    expect(change.books).toStrictEqual([]);
  });

  it("names the segment of each of a phrase link's tokens", async () => {
    const link = makePhraseLink('pl', [ref('went'), ref('flocks')]);
    const changes: AppliedChangeSet = {
      intent: 'x',
      phraseAnalysisLinks: { puts: [link], deletes: [] },
    };
    const inverse: ChangeSet = { intent: 'x', phraseAnalysisLinks: deleting([link]) };

    const change = await describeChange(await repositoryOver(), { changes, inverse }, held);

    expect(change).toStrictEqual({
      books: [
        {
          bookId: 'GEN',
          ranges: [
            { start: 0, end: 1 },
            { start: 2, end: 3 },
          ],
        },
      ],
      analysisIds: ['pl'],
      forms: [],
      queries: [],
    });
  });

  it('names a payload change by its analysis alone', async () => {
    const edited: TokenAnalysis = { id: 'ta', ...FIXTURE_STAMPS, surfaceText: 'And' };
    const changes: AppliedChangeSet = {
      intent: 'writeAnalysisGloss',
      tokenAnalyses: { puts: [edited], deletes: [] },
    };
    const inverse: ChangeSet = {
      intent: 'writeAnalysisGloss',
      tokenAnalyses: updating({ before: edited, after: { ...edited, gloss: { en: 'x' } } }),
    };

    const change = await describeChange(await repositoryOver(), { changes, inverse }, held);

    expect(change).toStrictEqual({
      books: [],
      analysisIds: ['ta'],
      forms: ['and'],
      queries: ['getCatalogRows', 'getConcordance'],
    });
  });

  it('names the concordance but not the catalog when the change moved boundaries, which move the words of a segment scope', async () => {
    const scope = scopeRecordOf(emptyDraft('src'));
    const merged = { removedVerseStarts: [ref('And')], addedStarts: [] };
    const changes: AppliedChangeSet = {
      intent: 'mergeSegments',
      scope: { ...scope, segmentation: merged },
    };
    const inverse: ChangeSet = {
      intent: 'mergeSegments',
      scope: { before: { ...scope, segmentation: merged }, after: scope },
    };

    const change = await describeChange(await repositoryOver(), { changes, inverse }, held);

    expect(change.queries).toStrictEqual(['getConcordance', 'getStaleSummary']);
  });

  describe('a segment link', () => {
    async function rangesFor(segmentId: string, status: 'stale' | 'approved' = 'stale') {
      const link = makeSegmentLink('sa', segmentId, { id: 'sl', status });
      const changes: AppliedChangeSet = {
        intent: 'x',
        segmentAnalysisLinks: { puts: [], deletes: ['sl'], removed: [link] },
      };
      const inverse: ChangeSet = {
        intent: 'x',
        segmentAnalysisLinks: creating([link]),
      };
      return (await describeChange(await repositoryOver(), { changes, inverse }, held)).books;
    }

    it('names its own segment', async () => {
      expect(await rangesFor('GEN 29:2')).toStrictEqual([
        { bookId: 'GEN', ranges: [{ start: 1, end: 2 }], staleTranslations: true },
      ]);
    });

    it('names the segment covering a vanished segment it was on', async () => {
      expect(await rangesFor(ref('flocks'))).toStrictEqual([
        { bookId: 'GEN', ranges: [{ start: 2, end: 3 }], staleTranslations: true },
      ]);
    });

    it('names the segment an orphan of a lost verse follows', async () => {
      expect(await rangesFor('GEN 29:7')).toStrictEqual([
        { bookId: 'GEN', ranges: [{ start: 2, end: 3 }], staleTranslations: true },
      ]);
    });

    it('names the first segment for an orphan ahead of every verse', async () => {
      expect(await rangesFor('GEN 29:0')).toStrictEqual([
        { bookId: 'GEN', ranges: [{ start: 0, end: 1 }], staleTranslations: true },
      ]);
    });

    it('leaves the book unflagged when the link is not stale', async () => {
      expect(await rangesFor('GEN 29:2', 'approved')).toStrictEqual([
        { bookId: 'GEN', ranges: [{ start: 1, end: 2 }] },
      ]);
    });

    it('names nothing in a book holding no text to show it beside', async () => {
      const empty: Book = { ...book, segments: [] };
      const link = makeSegmentLink('sa', 'GEN 29:2', { id: 'sl', status: 'stale' });
      const changes: AppliedChangeSet = {
        intent: 'x',
        segmentAnalysisLinks: { puts: [link], deletes: [] },
      };
      const inverse: ChangeSet = { intent: 'x', segmentAnalysisLinks: deleting([link]) };

      const change = await describeChange(
        await repositoryOver(),
        { changes, inverse },
        () => empty,
      );

      expect(change.books).toStrictEqual([]);
    });
  });

  describe('the stale summary', () => {
    it('is named when a link was or becomes stale', async () => {
      const link = makeTokenLink('ta', ref('And'));
      const changes: AppliedChangeSet = {
        intent: 'x',
        tokenAnalysisLinks: { puts: [{ ...link, status: 'stale' }], deletes: [] },
      };
      const inverse: ChangeSet = {
        intent: 'x',
        tokenAnalysisLinks: updating({ before: { ...link, status: 'stale' }, after: link }),
      };

      const change = await describeChange(await repositoryOver(), { changes, inverse }, held);

      expect(change.queries).toContain('getStaleSummary');
    });

    it('flags a stale translation that the change deleted, though its undo would restore it approved', async () => {
      const link = makeSegmentLink('sa', 'GEN 29:1', { id: 'sl' });
      const changes: AppliedChangeSet = {
        intent: 'x',
        segmentAnalysisLinks: {
          puts: [],
          deletes: ['sl'],
          removed: [{ ...link, status: 'stale' }],
        },
      };
      const inverse: ChangeSet = { intent: 'x', segmentAnalysisLinks: creating([link]) };

      const change = await describeChange(await repositoryOver(), { changes, inverse }, held);

      expect(change.queries).toContain('getStaleSummary');
      expect(change.books).toStrictEqual([
        expect.objectContaining({ bookId: 'GEN', staleTranslations: true }),
      ]);
    });

    it('leaves the book unflagged for a stale token link, which places no translation', async () => {
      const link = makeTokenLink('ta', ref('And'));
      const changes: AppliedChangeSet = {
        intent: 'x',
        tokenAnalysisLinks: { puts: [{ ...link, status: 'stale' }], deletes: [] },
      };
      const inverse: ChangeSet = {
        intent: 'x',
        tokenAnalysisLinks: updating({ before: { ...link, status: 'stale' }, after: link }),
      };

      const change = await describeChange(await repositoryOver(), { changes, inverse }, held);

      expect(change.books.some(({ staleTranslations }) => staleTranslations)).toBe(false);
    });

    it('is named when the change moved boundaries, which can move where a stale translation shows', async () => {
      const scope = scopeRecordOf(emptyDraft('src'));
      const merged = { removedVerseStarts: [ref('And')], addedStarts: [] };
      const changes: AppliedChangeSet = {
        intent: 'mergeSegments',
        scope: { ...scope, segmentation: merged },
      };
      const inverse: ChangeSet = {
        intent: 'mergeSegments',
        scope: { before: { ...scope, segmentation: merged }, after: scope },
      };

      const change = await describeChange(await repositoryOver(), { changes, inverse }, held);

      expect(change.queries).toContain('getStaleSummary');
    });

    it('flags the book of a stale token link that the change put or removed', async () => {
      const link = makeTokenLink('ta', ref('And'));
      const changes: AppliedChangeSet = {
        intent: 'x',
        tokenAnalysisLinks: { puts: [{ ...link, status: 'stale' }], deletes: [] },
      };
      const inverse: ChangeSet = {
        intent: 'x',
        tokenAnalysisLinks: updating({ before: { ...link, status: 'stale' }, after: link }),
      };

      const change = await describeChange(await repositoryOver(), { changes, inverse }, held);

      expect(change.books).toStrictEqual([
        expect.objectContaining({ bookId: 'GEN', staleGlosses: true }),
      ]);
    });

    it('flags the book of a stale phrase link that the change put', async () => {
      const link = makePhraseLink('pl', [ref('he'), ref('Jacob')]);
      const changes: AppliedChangeSet = {
        intent: 'x',
        phraseAnalysisLinks: { puts: [{ ...link, status: 'stale' }], deletes: [] },
      };
      const inverse: ChangeSet = {
        intent: 'x',
        phraseAnalysisLinks: updating({ before: { ...link, status: 'stale' }, after: link }),
      };

      const change = await describeChange(await repositoryOver(), { changes, inverse }, held);

      expect(change.books).toStrictEqual([
        expect.objectContaining({ bookId: 'GEN', staleGlosses: true }),
      ]);
    });

    it('flags the book of a stale phrase link that the change removed', async () => {
      const link = makePhraseLink('pl', [ref('he'), ref('Jacob')]);
      const changes: AppliedChangeSet = {
        intent: 'x',
        phraseAnalysisLinks: { puts: [link], deletes: [] },
      };
      const inverse: ChangeSet = {
        intent: 'x',
        phraseAnalysisLinks: updating({ before: link, after: { ...link, status: 'stale' } }),
      };

      const change = await describeChange(await repositoryOver(), { changes, inverse }, held);

      expect(change.books).toStrictEqual([
        expect.objectContaining({ bookId: 'GEN', staleGlosses: true }),
      ]);
    });

    it('is named when a phrase payload a stale link names changes', async () => {
      const phrasePayload: PhraseAnalysis = {
        id: 'pa',
        ...FIXTURE_STAMPS,
        surfaceText: 'created the',
      };
      const repository = await repositoryOver({
        phraseAnalyses: [phrasePayload],
        phraseAnalysisLinks: [
          { ...makePhraseLink('pa', [ref('he'), ref('Jacob')]), status: 'stale' },
        ],
      });
      const changes: AppliedChangeSet = {
        intent: 'x',
        phraseAnalyses: { puts: [{ ...phrasePayload, gloss: { en: 'y' } }], deletes: [] },
      };
      const inverse: ChangeSet = {
        intent: 'x',
        phraseAnalyses: updating({
          before: { ...phrasePayload, gloss: { en: 'y' } },
          after: phrasePayload,
        }),
      };

      const change = await describeChange(repository, { changes, inverse }, held);

      expect(change.queries).toStrictEqual(['getStaleSummary']);
    });

    it('leaves the book unflagged for glosses when no stale token link changed', async () => {
      const link = makeTokenLink('ta', ref('And'));
      const changes: AppliedChangeSet = {
        intent: 'x',
        tokenAnalysisLinks: { puts: [link], deletes: [] },
      };
      const inverse: ChangeSet = { intent: 'x', tokenAnalysisLinks: deleting([link]) };

      const change = await describeChange(await repositoryOver(), { changes, inverse }, held);

      expect(change.books).toStrictEqual([
        expect.not.objectContaining({ staleGlosses: expect.anything() }),
      ]);
    });

    it('is named when a payload a stale link names changes', async () => {
      const segmentPayload: SegmentAnalysis = {
        id: 'sa',
        ...FIXTURE_STAMPS,
        surfaceText: 'And he looked',
      };
      const repository = await repositoryOver({
        segmentAnalyses: [segmentPayload],
        segmentAnalysisLinks: [makeSegmentLink('sa', 'GEN 29:2', { id: 'sl', status: 'stale' })],
      });
      const changes: AppliedChangeSet = {
        intent: 'x',
        segmentAnalyses: {
          puts: [{ ...segmentPayload, freeTranslation: { en: 'y' } }],
          deletes: [],
        },
      };
      const inverse: ChangeSet = {
        intent: 'x',
        segmentAnalyses: updating({
          before: { ...segmentPayload, freeTranslation: { en: 'y' } },
          after: segmentPayload,
        }),
      };

      const change = await describeChange(repository, { changes, inverse }, held);

      expect(change.queries).toStrictEqual(['getStaleSummary']);
    });

    it('is not named for a change no stale link reaches', async () => {
      const segmentPayload: SegmentAnalysis = {
        id: 'sa',
        ...FIXTURE_STAMPS,
        surfaceText: 'And he looked',
      };
      const repository = await repositoryOver({
        segmentAnalyses: [segmentPayload],
        segmentAnalysisLinks: [makeSegmentLink('sa', 'GEN 29:2', { id: 'sl' })],
      });
      const changes: AppliedChangeSet = {
        intent: 'x',
        segmentAnalyses: {
          puts: [{ ...segmentPayload, freeTranslation: { en: 'y' } }],
          deletes: [],
        },
      };
      const inverse: ChangeSet = {
        intent: 'x',
        segmentAnalyses: updating({
          before: { ...segmentPayload, freeTranslation: { en: 'y' } },
          after: segmentPayload,
        }),
      };

      const change = await describeChange(repository, { changes, inverse }, held);

      expect(change.queries).toStrictEqual([]);
    });
  });
});

describe('describeScriptureEdit', () => {
  it('names the edited book whole, with every query', () => {
    expect(describeScriptureEdit('GEN', [])).toStrictEqual({
      books: [{ bookId: 'GEN' }],
      analysisIds: [],
      forms: [],
      queries: ['getCatalogRows', 'getConcordance', 'getStaleSummary'],
    });
  });

  it('names whole each book its passes touched, and each analysis and form once', () => {
    const passes = [
      {
        books: [{ bookId: 'GEN', ranges: [{ start: 0, end: 1 }] }],
        analysisIds: ['ta'],
        forms: ['a'],
        queries: [],
      },
      { books: [{ bookId: 'EXO' }], analysisIds: ['ta', 'tb'], forms: ['a', 'b'], queries: [] },
    ];

    expect(describeScriptureEdit('GEN', passes)).toStrictEqual({
      books: [{ bookId: 'GEN' }, { bookId: 'EXO' }],
      analysisIds: ['ta', 'tb'],
      forms: ['a', 'b'],
      queries: ['getCatalogRows', 'getConcordance', 'getStaleSummary'],
    });
  });
});
