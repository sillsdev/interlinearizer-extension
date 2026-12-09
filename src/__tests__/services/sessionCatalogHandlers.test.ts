/// <reference types="jest" />

import type { TextAnalysis } from 'interlinearizer';
import {
  sessionCatalogHandlers,
  type CatalogRowsRequest,
  type SessionCatalogHost,
} from '../../services/sessionCatalogHandlers';
import { CATALOG_FIRST_PLACES } from '../../services/catalogPages';
import { FIXTURE_STAMPS, makeTokenLink, makeVerseBook, tokenRefOf } from '../test-helpers';
import { BOOK, glossing, ref, sessionOver } from '../cache/session-source';
import { testSenseRef } from '../components/test-helpers';

/** An analysis of the word "said", approved at its one use. */
const SAID: Partial<TextAnalysis> = {
  tokenAnalyses: [
    { id: 'ta-said', ...FIXTURE_STAMPS, surfaceText: 'said', gloss: { en: 'spoke' } },
  ],
  tokenAnalysisLinks: [makeTokenLink('ta-said', ref('said'), { surfaceText: 'said' })],
};

const MANGO_SENSE = testSenseRef('mango');

/** {@link SAID}, glossed `spoke`, beside an analysis glossed only by {@link MANGO_SENSE}. */
const SAID_AND_MANGO: Partial<TextAnalysis> = {
  tokenAnalyses: [
    ...(SAID.tokenAnalyses ?? []),
    { id: 'ta-mango', ...FIXTURE_STAMPS, surfaceText: 'fruit', glossSenseRef: MANGO_SENSE },
  ],
  tokenAnalysisLinks: SAID.tokenAnalysisLinks,
};

/** Reads every sense as glossed `mango`, recording what it was asked for. */
function readingMango() {
  return jest.fn<
    ReturnType<SessionCatalogHost['readSenses']>,
    Parameters<SessionCatalogHost['readSenses']>
  >(async () => () => ({ gloss: { en: 'mango' } }));
}

/** A request for the first page of every row, sorted by surface form, against Genesis. */
function makeRequest(overrides: Partial<CatalogRowsRequest> = {}): CatalogRowsRequest {
  return {
    currentBook: 'GEN',
    search: '',
    sort: 'surfaceText',
    filters: {},
    sourceLanguageTag: 'en',
    offset: 0,
    count: 50,
    ...overrides,
  };
}

/**
 * The catalog handlers over a session of a draft holding `analysis`, {@link SAID} by default, on a
 * source whose text holds every form unless `isFormInText` says otherwise.
 */
async function handlersOver({
  analysis = SAID,
  isFormInText = () => true,
  readSenses = async () => () => undefined,
  refreshSenses = async () => {},
}: {
  analysis?: Partial<TextAnalysis>;
  isFormInText?: (sourceProjectId: string, form: string) => boolean | undefined;
  readSenses?: SessionCatalogHost['readSenses'];
  refreshSenses?: SessionCatalogHost['refreshSenses'];
} = {}) {
  const { sessions, sessionId, edit } = await sessionOver(analysis);
  const handlers = sessionCatalogHandlers({
    sessions,
    logger: { error: jest.fn() },
    getOpenVerseBook: async () => BOOK,
    getVerseBook: async () => BOOK,
    isFormInText,
    readSenses,
    refreshSenses,
  });
  return { handlers, sessionId, edit };
}

/** The ids of the rows a served page carries, in order. */
function rowIds(json: string): string[] {
  const { rows }: { rows: { analysisId: string }[] } = JSON.parse(json);
  return rows.map(({ analysisId }) => analysisId);
}

describe('getCatalogRows', () => {
  it("serves a page of the session's catalog as JSON, each row's books as a list", async () => {
    const { handlers, sessionId } = await handlersOver();

    const json = await handlers['interlinearizer.getCatalogRows']({
      sessionId,
      request: makeRequest(),
    });

    expect(JSON.parse(json).rows).toEqual([
      expect.objectContaining({
        analysisId: 'ta-said',
        gloss: 'spoke',
        usageCount: 1,
        books: ['GEN'],
      }),
    ]);
  });

  it("keeps a row whose form the session's source text lacks under the not-in-text filter", async () => {
    const { handlers, sessionId } = await handlersOver({
      isFormInText: (source, form) => (source === 'src' ? form !== 'said' : true),
    });

    const json = await handlers['interlinearizer.getCatalogRows']({
      sessionId,
      request: makeRequest({ filters: { notInText: true } }),
    });

    expect(rowIds(json)).toEqual(['ta-said']);
  });

  it('keeps no row under the not-in-text filter while the text is still being read', async () => {
    const { handlers, sessionId } = await handlersOver({ isFormInText: () => undefined });

    const json = await handlers['interlinearizer.getCatalogRows']({
      sessionId,
      request: makeRequest({ filters: { notInText: true } }),
    });

    expect(rowIds(json)).toEqual([]);
  });

  it('serves the catalog when the source has no text for the current book', async () => {
    const { sessions, sessionId } = await sessionOver(SAID);
    const handlers = sessionCatalogHandlers({
      sessions,
      logger: { error: jest.fn() },
      getOpenVerseBook: async () => undefined,
      getVerseBook: async () => undefined,
      isFormInText: () => true,
      readSenses: async () => () => undefined,
      refreshSenses: async () => {},
    });

    const json = await handlers['interlinearizer.getCatalogRows']({
      sessionId,
      request: makeRequest({ currentBook: 'EXO' }),
    });

    expect(rowIds(json)).toEqual(['ta-said']);
  });

  it('serves the catalog, logging the failure, when the current book cannot be read', async () => {
    const { sessions, sessionId } = await sessionOver(SAID);
    const logger = { error: jest.fn() };
    const handlers = sessionCatalogHandlers({
      sessions,
      logger,
      getOpenVerseBook: async () => {
        throw new Error('unreadable');
      },
      getVerseBook: async () => undefined,
      isFormInText: () => true,
      readSenses: async () => () => undefined,
      refreshSenses: async () => {},
    });

    const json = await handlers['interlinearizer.getCatalogRows']({
      sessionId,
      request: makeRequest(),
    });

    expect(rowIds(json)).toEqual(['ta-said']);
    expect(logger.error).toHaveBeenCalledWith(
      'Interlinearizer: could not read GEN to place its headings',
      expect.any(Error),
    );
  });

  it('serves what an edit in the session left', async () => {
    const { handlers, sessionId, edit } = await handlersOver();
    await edit('gloss', glossing('journey', 'trip'));

    const json = await handlers['interlinearizer.getCatalogRows']({
      sessionId,
      request: makeRequest(),
    });

    expect(rowIds(json)).toEqual(['ta-trip', 'ta-said']);
  });
});

describe('getCatalogRows over lexicon senses', () => {
  it("reads the source's displayed senses to order rows by gloss", async () => {
    const readSenses = readingMango();
    const { handlers, sessionId } = await handlersOver({ analysis: SAID_AND_MANGO, readSenses });

    const json = await handlers['interlinearizer.getCatalogRows']({
      sessionId,
      request: makeRequest({ sort: 'gloss' }),
    });

    expect(readSenses).toHaveBeenCalledWith('src', [MANGO_SENSE]);
    expect(rowIds(json)).toEqual(['ta-mango', 'ta-said']);
  });

  it('reads no senses for an order other than gloss', async () => {
    const readSenses = jest.fn<
      ReturnType<SessionCatalogHost['readSenses']>,
      Parameters<SessionCatalogHost['readSenses']>
    >();
    const { handlers, sessionId } = await handlersOver({ analysis: SAID_AND_MANGO, readSenses });

    await handlers['interlinearizer.getCatalogRows']({ sessionId, request: makeRequest() });

    expect(readSenses).not.toHaveBeenCalled();
  });
});

describe('refreshLexiconSenses', () => {
  it("has the senses of the session's source read again", async () => {
    const refreshSenses = jest.fn(async () => {});
    const { handlers, sessionId } = await handlersOver({ refreshSenses });

    await handlers['interlinearizer.refreshLexiconSenses']({ sessionId });

    expect(refreshSenses).toHaveBeenCalledWith('src');
  });

  it('refuses a session that is not open', async () => {
    const { handlers } = await handlersOver();

    await expect(
      handlers['interlinearizer.refreshLexiconSenses']({ sessionId: 'no-such-session' }),
    ).rejects.toThrow('no session no-such-session is open');
  });
});

describe('locateCatalogRows', () => {
  it("places rows by the gloss each displays, reading the source's senses", async () => {
    const { handlers, sessionId } = await handlersOver({
      analysis: SAID_AND_MANGO,
      readSenses: readingMango(),
    });

    const json = await handlers['interlinearizer.locateCatalogRows']({
      sessionId,
      request: makeRequest({ sort: 'gloss' }),
    });

    expect(JSON.parse(json)).toEqual([
      ['ta-mango', 0],
      ['ta-said', 1],
    ]);
  });

  it('places every kept row in listing order when no ids are named', async () => {
    const { handlers, sessionId, edit } = await handlersOver();
    await edit('gloss', glossing('journey', 'trip'));

    const json = await handlers['interlinearizer.locateCatalogRows']({
      sessionId,
      request: makeRequest(),
    });

    expect(JSON.parse(json)).toEqual([
      ['ta-trip', 0],
      ['ta-said', 1],
    ]);
  });

  it('places every kept row when the ids arrive as null', async () => {
    const { handlers, sessionId } = await handlersOver();

    const json = await handlers['interlinearizer.locateCatalogRows']({
      sessionId,
      request: makeRequest(),
      // eslint-disable-next-line no-null/no-null -- JSON writes an absent list as null
      analysisIds: null,
    });

    expect(JSON.parse(json)).toEqual([['ta-said', 0]]);
  });

  it('places only the named rows that the request keeps', async () => {
    const { handlers, sessionId, edit } = await handlersOver();
    await edit('gloss', glossing('journey', 'trip'));

    const json = await handlers['interlinearizer.locateCatalogRows']({
      sessionId,
      request: makeRequest({ search: 'said' }),
      analysisIds: ['ta-trip', 'ta-said'],
    });

    expect(JSON.parse(json)).toEqual([['ta-said', 0]]);
  });

  it("keeps a row whose form the session's source text lacks under the not-in-text filter", async () => {
    const { handlers, sessionId } = await handlersOver({
      isFormInText: (source, form) => (source === 'src' ? form !== 'said' : true),
    });

    const json = await handlers['interlinearizer.locateCatalogRows']({
      sessionId,
      request: makeRequest({ filters: { notInText: true } }),
    });

    expect(JSON.parse(json)).toEqual([['ta-said', 0]]);
  });
});

describe('countUsages', () => {
  it('counts the distinct tokens in the session that approve any of the analyses', async () => {
    const { handlers, sessionId, edit } = await handlersOver();
    await edit('gloss', glossing('journey', 'trip'));

    await expect(
      handlers['interlinearizer.countUsages']({ sessionId, analysisIds: ['ta-said', 'ta-trip'] }),
    ).resolves.toBe(2);
  });
});

describe('getCatalogRowsByIds', () => {
  it("serves the rows of the named analyses in the session's draft, each row's books as a list", async () => {
    const { handlers, sessionId } = await handlersOver();

    const json = await handlers['interlinearizer.getCatalogRowsByIds']({
      sessionId,
      currentBook: 'GEN',
      analysisIds: ['ta-gone', 'ta-said'],
    });

    expect(JSON.parse(json)).toEqual([
      expect.objectContaining({ analysisId: 'ta-said', books: ['GEN'] }),
    ]);
  });
});

describe('getCatalogPlaces', () => {
  it("serves every place of the analysis in the session's draft", async () => {
    const { handlers, sessionId } = await handlersOver();

    const json = await handlers['interlinearizer.getCatalogPlaces']({
      sessionId,
      currentBook: 'GEN',
      analysisId: 'ta-said',
      usageCount: CATALOG_FIRST_PLACES,
    });

    expect(JSON.parse(json)).toEqual({
      usages: [expect.objectContaining({ tokenRef: tokenRefOf(BOOK, 'said') })],
      staleLocations: [],
    });
  });

  it('answers null for an id no analysis carries', async () => {
    const { handlers, sessionId } = await handlersOver();

    const json = await handlers['interlinearizer.getCatalogPlaces']({
      sessionId,
      currentBook: 'GEN',
      analysisId: 'ta-gone',
      usageCount: CATALOG_FIRST_PLACES,
    });

    expect(json).toBe('null');
  });
});

describe('getHomographRows', () => {
  it("serves the rows sharing the analysis's form in the session's draft", async () => {
    const { handlers, sessionId } = await handlersOver({
      analysis: {
        ...SAID,
        tokenAnalyses: [
          ...(SAID.tokenAnalyses ?? []),
          { id: 'ta-told', ...FIXTURE_STAMPS, surfaceText: 'Said', gloss: { en: 'told' } },
        ],
      },
    });

    const json = await handlers['interlinearizer.getHomographRows']({
      sessionId,
      currentBook: 'GEN',
      analysisId: 'ta-said',
    });

    expect(JSON.parse(json).map((row: { analysisId: string }) => row.analysisId)).toEqual([
      'ta-said',
      'ta-told',
    ]);
  });
});

describe('getSelectionSummary', () => {
  it("summarizes the selected analyses of the session's draft", async () => {
    const { handlers, sessionId } = await handlersOver();

    const json = await handlers['interlinearizer.getSelectionSummary']({
      sessionId,
      request: makeRequest(),
      analysisIds: ['ta-said'],
    });

    expect(JSON.parse(json)).toEqual({
      analysisIds: ['ta-said'],
      usageCount: 1,
      glossedIds: ['ta-said'],
    });
  });

  it('takes the selected analyses in listing order', async () => {
    const { handlers, sessionId, edit } = await handlersOver();
    await edit('gloss', glossing('journey', 'trip'));

    const json = await handlers['interlinearizer.getSelectionSummary']({
      sessionId,
      request: makeRequest(),
      analysisIds: ['ta-said', 'ta-trip'],
    });

    expect(JSON.parse(json).analysisIds).toEqual(['ta-trip', 'ta-said']);
  });

  it('leaves out the selected analyses the listing does not keep', async () => {
    const { handlers, sessionId, edit } = await handlersOver();
    await edit('gloss', glossing('journey', 'trip'));

    const json = await handlers['interlinearizer.getSelectionSummary']({
      sessionId,
      request: makeRequest({ search: 'said' }),
      analysisIds: ['ta-said', 'ta-trip'],
    });

    expect(JSON.parse(json)).toEqual({
      analysisIds: ['ta-said'],
      usageCount: 1,
      glossedIds: ['ta-said'],
    });
  });
});

describe('previewDeletion', () => {
  const EXODUS = makeVerseBook([{ sid: 'EXO 1:1', text: 'said nothing' }]);

  it('names the fallback of a token in a book other than the open one', async () => {
    const { sessions, sessionId } = await sessionOver({
      tokenAnalyses: [
        { id: 'ta-said', ...FIXTURE_STAMPS, surfaceText: 'said', gloss: { en: 'spoke' } },
        { id: 'ta-told', ...FIXTURE_STAMPS, surfaceText: 'said', gloss: { en: 'told' } },
      ],
      tokenAnalysisLinks: [
        makeTokenLink('ta-said', tokenRefOf(EXODUS, 'said'), { surfaceText: 'said' }),
        makeTokenLink('ta-told', ref('said'), { surfaceText: 'said' }),
      ],
    });
    const handlers = sessionCatalogHandlers({
      sessions,
      logger: { error: jest.fn() },
      getOpenVerseBook: async () => BOOK,
      getVerseBook: async (_source, bookId) => (bookId === 'EXO' ? EXODUS : BOOK),
      isFormInText: () => true,
      readSenses: async () => () => undefined,
      refreshSenses: async () => {},
    });

    const json = await handlers['interlinearizer.previewDeletion']({
      sessionId,
      analysisId: 'ta-said',
    });

    expect(JSON.parse(json)).toEqual({
      kind: 'fallback',
      usageCount: 1,
      fallbackGloss: 'told',
      unappliedCount: 0,
    });
  });

  it('leaves the fallback uncertain, logging the failure, when its book cannot be read', async () => {
    const { sessions, sessionId } = await sessionOver({
      tokenAnalyses: [
        { id: 'ta-said', ...FIXTURE_STAMPS, surfaceText: 'said', gloss: { en: 'spoke' } },
        { id: 'ta-told', ...FIXTURE_STAMPS, surfaceText: 'said', gloss: { en: 'told' } },
      ],
      tokenAnalysisLinks: [
        makeTokenLink('ta-said', tokenRefOf(EXODUS, 'said'), { surfaceText: 'said' }),
        makeTokenLink('ta-told', ref('said'), { surfaceText: 'said' }),
      ],
    });
    const logger = { error: jest.fn() };
    const handlers = sessionCatalogHandlers({
      sessions,
      logger,
      getOpenVerseBook: async () => BOOK,
      getVerseBook: async (_source, bookId) => {
        if (bookId === 'EXO') throw new Error('unreadable');
        return BOOK;
      },
      isFormInText: () => true,
      readSenses: async () => () => undefined,
      refreshSenses: async () => {},
    });

    const json = await handlers['interlinearizer.previewDeletion']({
      sessionId,
      analysisId: 'ta-said',
    });

    expect(JSON.parse(json)).toEqual(
      expect.objectContaining({ kind: 'fallback', uncertain: true }),
    );
    expect(logger.error).toHaveBeenCalledWith(
      'Interlinearizer: could not read EXO to preview a deletion',
      expect.any(Error),
    );
  });

  it('is certain when an approving token is gone from a book it read', async () => {
    const { sessions, sessionId } = await sessionOver({
      tokenAnalyses: [
        { id: 'ta-said', ...FIXTURE_STAMPS, surfaceText: 'said', gloss: { en: 'spoke' } },
      ],
      tokenAnalysisLinks: [makeTokenLink('ta-said', 'EXO 1:1:99', { surfaceText: 'said' })],
    });
    const handlers = sessionCatalogHandlers({
      sessions,
      logger: { error: jest.fn() },
      getOpenVerseBook: async () => BOOK,
      getVerseBook: async () => EXODUS,
      isFormInText: () => true,
      readSenses: async () => () => undefined,
      refreshSenses: async () => {},
    });

    const json = await handlers['interlinearizer.previewDeletion']({
      sessionId,
      analysisId: 'ta-said',
    });

    expect(JSON.parse(json)).toEqual({ kind: 'blank', usageCount: 1, unappliedCount: 0 });
  });

  it('answers null for an id no analysis carries', async () => {
    const { handlers, sessionId } = await handlersOver();

    await expect(
      handlers['interlinearizer.previewDeletion']({ sessionId, analysisId: 'ta-gone' }),
    ).resolves.toBe('null');
  });
});

describe('a session not open', () => {
  const sessionId = 'no-such-session';
  const queries: [
    string,
    (handlers: ReturnType<typeof sessionCatalogHandlers>) => Promise<unknown>,
  ][] = [
    [
      'getCatalogRows',
      (h) => h['interlinearizer.getCatalogRows']({ sessionId, request: makeRequest() }),
    ],
    [
      'locateCatalogRows',
      (h) => h['interlinearizer.locateCatalogRows']({ sessionId, request: makeRequest() }),
    ],
    ['countUsages', (h) => h['interlinearizer.countUsages']({ sessionId, analysisIds: [] })],
    [
      'getCatalogRowsByIds',
      (h) =>
        h['interlinearizer.getCatalogRowsByIds']({
          sessionId,
          currentBook: 'GEN',
          analysisIds: [],
        }),
    ],
    [
      'getCatalogPlaces',
      (h) =>
        h['interlinearizer.getCatalogPlaces']({
          sessionId,
          currentBook: 'GEN',
          analysisId: 'ta-said',
          usageCount: CATALOG_FIRST_PLACES,
        }),
    ],
    [
      'getHomographRows',
      (h) =>
        h['interlinearizer.getHomographRows']({
          sessionId,
          currentBook: 'GEN',
          analysisId: 'ta-said',
        }),
    ],
    [
      'getSelectionSummary',
      (h) =>
        h['interlinearizer.getSelectionSummary']({
          sessionId,
          request: makeRequest(),
          analysisIds: [],
        }),
    ],
    [
      'previewDeletion',
      (h) => h['interlinearizer.previewDeletion']({ sessionId, analysisId: 'ta-said' }),
    ],
  ];

  it.each(queries)('logs and rethrows %s', async (_name, query) => {
    const { sessions } = await sessionOver(SAID);
    const logger = { error: jest.fn() };
    const handlers = sessionCatalogHandlers({
      sessions,
      logger,
      getOpenVerseBook: async () => BOOK,
      getVerseBook: async () => BOOK,
      isFormInText: () => true,
      readSenses: async () => () => undefined,
      refreshSenses: async () => {},
    });

    await expect(query(handlers)).rejects.toThrow(`no session ${sessionId} is open`);
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});
