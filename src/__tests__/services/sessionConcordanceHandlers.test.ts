/// <reference types="jest" />

import type { SegmentationDelta, TextAnalysis } from 'interlinearizer';
import { resegmentBook } from '../../parsers/papi/resegmentBook';
import {
  sessionConcordanceHandlers,
  type ConcordanceRequest,
  type ConcordanceRowsRequest,
} from '../../services/sessionConcordanceHandlers';
import { ConcordanceEntryList, indexBook, type BookConcordance } from '../../utils/concordance';
import * as languageTags from '../../utils/language-tags';
import { segmentationForBook } from '../../utils/segmentation';
import { DraftRepository } from '../../services/draftRepository';
import { BOOK, GLOSSED, glossing, ref, sessionOver } from '../cache/session-source';
import { FIXTURE_STAMPS, makeTokenLink, makeVerseBook, tokenRefOf } from '../test-helpers';

/**
 * The concordance handlers over a session of a draft holding `analysis`, {@link GLOSSED} by default,
 * on a source whose whole text is `books`, {@link BOOK} alone by default, or still being read. The
 * session's draft sets `segmentation` in {@link BOOK}, the only book it segments.
 */
async function handlersOver({
  analysis = GLOSSED,
  books = [indexBook(BOOK)],
  writingSystem = () => 'en',
  segmentation,
}: {
  analysis?: Partial<TextAnalysis>;
  books?: BookConcordance[] | 'unread' | (() => BookConcordance[]);
  writingSystem?: () => string;
  segmentation?: SegmentationDelta;
} = {}) {
  const { sessions, sessionId, edit } = await sessionOver(analysis, segmentation);
  const logger = { error: jest.fn() };
  const handlers = sessionConcordanceHandlers({
    sessions,
    logger,
    getConcordanceBooks: () => {
      if (books === 'unread') return undefined;
      return typeof books === 'function' ? books() : books;
    },
    getWritingSystem: async () => writingSystem(),
    getSegmentedBook: async (_sourceProjectId, bookId, segmentedBy) =>
      bookId === BOOK.bookRef
        ? resegmentBook(BOOK, segmentationForBook(segmentedBy, bookId))
        : undefined,
  });
  return { handlers, sessions, sessionId, edit, logger };
}

/** A request for the concordance's first row, most frequent first. */
const FIRST_ROW: ConcordanceRowsRequest = {
  sort: 'occurrenceCount',
  scope: { kind: 'text' },
  offset: 0,
  count: 1,
};

describe('getConcordance', () => {
  it('serves a page of the rows, the most frequent forms first', async () => {
    const { handlers, sessionId } = await handlersOver();

    const json = await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: { ...FIRST_ROW, count: 2 },
    });

    expect(JSON.parse(json)).toEqual({
      total: 13,
      formCount: 13,
      bookCount: 1,
      rows: [
        {
          form: 'and',
          displayText: 'And',
          occurrenceCount: 3,
          occurrenceCountInScope: 3,
          analyzedCount: 0,
          status: 'unanalyzed',
        },
        {
          form: 'jacob',
          displayText: 'Jacob',
          occurrenceCount: 2,
          occurrenceCountInScope: 2,
          analyzedCount: 1,
          status: 'partlyAnalyzed',
        },
      ],
    });
  });

  it('serves a page in the order it asks for', async () => {
    const { handlers, sessionId } = await handlersOver();

    const json = await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: { ...FIRST_ROW, sort: 'form', reversed: true },
    });

    expect(JSON.parse(json).rows.map((row: { form: string }) => row.form)).toEqual(['went']);
  });

  it('serves only the rows within a segment scope', async () => {
    const { handlers, sessionId } = await handlersOver();

    const json = await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: {
        ...FIRST_ROW,
        count: 40,
        scope: { kind: 'segment', book: 'GEN', segment: 'GEN 29:4' },
      },
    });

    const page = JSON.parse(json);
    expect(page.rows.map((row: { form: string }) => row.form)).toEqual(['and', 'jacob', 'said']);
    expect(page.total).toBe(3);
  });

  it('serves "null" for a segment scope while the index holds other text of its book', async () => {
    const { handlers, sessionId } = await handlersOver({
      books: [{ ...indexBook(BOOK), textVersion: 'before-the-edit' }],
    });

    const json = await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: { ...FIRST_ROW, scope: { kind: 'segment', book: 'GEN', segment: 'GEN 29:4' } },
    });

    expect(json).toBe('null');
  });

  /**
   * The forms of the rows within the segment `segment` of a session whose draft sets
   * `segmentation`, in collated order.
   */
  async function formsInSegment(segmentation: SegmentationDelta, segment: string) {
    const { handlers, sessionId } = await handlersOver({ segmentation });
    const json = await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: {
        ...FIRST_ROW,
        sort: 'form',
        count: 40,
        scope: { kind: 'segment', book: 'GEN', segment },
      },
    });
    return JSON.parse(json).rows.map((row: { form: string }) => row.form);
  }

  it('serves the rows of every verse that a segment of the session merges', async () => {
    const merged = { removedVerseStarts: ['GEN 29:4:0'], addedStarts: [] };

    expect(await formsInSegment(merged, 'GEN 29:2')).toEqual([
      'a',
      'and',
      'behold',
      'he',
      'jacob',
      'looked',
      'said',
      'well',
    ]);
  });

  it('serves the rows of the later piece of a verse that the session splits', async () => {
    const split = {
      removedVerseStarts: [],
      addedStarts: [{ tokenRef: ref('went'), surfaceText: 'went' }],
    };

    expect(await formsInSegment(split, ref('went'))).toEqual(['his', 'journey', 'on', 'went']);
  });

  it("serves no rows for a segment that the session's book lacks", async () => {
    expect(await formsInSegment({ removedVerseStarts: [], addedStarts: [] }, 'GEN 30:1')).toEqual(
      [],
    );
  });

  it('serves no rows in a book that the concordance lacks', async () => {
    const { handlers, sessionId } = await handlersOver();

    const json = await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: { ...FIRST_ROW, scope: { kind: 'book', book: 'EXO' } },
    });

    expect(JSON.parse(json)).toStrictEqual({ total: 0, formCount: 13, bookCount: 1, rows: [] });
  });

  it("serves a book's sections, split at its headings", async () => {
    const headed = makeVerseBook([
      { sid: 'GEN 1:1', text: 'In the beginning' },
      { heading: 's1', verseId: 'GEN 1:1', text: 'Days' },
      { sid: 'GEN 1:2', text: 'it was good' },
      { sid: 'GEN 1:3', text: 'day' },
    ]);
    const { handlers, sessionId } = await handlersOver({ books: [indexBook(headed)] });

    const json = await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: { sectionsOf: 'GEN' },
    });

    expect(JSON.parse(json)).toStrictEqual([
      { start: { chapter: 1, verse: 1 }, end: { chapter: 1, verse: 1 } },
      { start: { chapter: 1, verse: 2 }, end: { chapter: 1, verse: 3 } },
    ]);
  });

  it('serves no sections for a book that the concordance lacks', async () => {
    const { handlers, sessionId } = await handlersOver();

    const json = await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: { sectionsOf: 'EXO' },
    });

    expect(JSON.parse(json)).toStrictEqual([]);
  });

  it('rejects an unknown scope', async () => {
    const { handlers, sessionId } = await handlersOver();
    // Round-tripped through JSON, as a request arrives over PAPI, to get a scope the type forbids.
    const request = JSON.parse(JSON.stringify({ ...FIRST_ROW, scope: { kind: 'shelf' } }));

    await expect(
      handlers['interlinearizer.getConcordance']({ sessionId, request }),
    ).rejects.toThrow('Unknown concordance scope shelf');
  });

  it('serves only the rows that the filters keep, counting them', async () => {
    const { handlers, sessionId } = await handlersOver();

    const json = await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: { ...FIRST_ROW, count: 40, filters: { statuses: ['partlyAnalyzed'] } },
    });

    const page = JSON.parse(json);
    expect(page.rows.map((row: { form: string }) => row.form)).toEqual(['jacob']);
    expect(page.total).toBe(1);
    expect(page.formCount).toBe(13);
  });

  it('pages through the filtered rows', async () => {
    const { handlers, sessionId } = await handlersOver();

    const json = await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: { ...FIRST_ROW, offset: 1, count: 1, filters: { maxOccurrences: 2 } },
    });

    expect(JSON.parse(json).rows.map((row: { form: string }) => row.form)).toEqual(['a']);
  });

  it('serves only the rows whose spelling the search matches, counting them', async () => {
    const { handlers, sessionId } = await handlersOver();

    const json = await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: { ...FIRST_ROW, count: 40, search: { text: 'WE', field: 'surfaceForm' } },
    });

    const page = JSON.parse(json);
    expect(page.rows.map((row: { form: string }) => row.form)).toEqual(['well', 'went']);
    expect(page.total).toBe(2);
    expect(page.formCount).toBe(13);
  });

  it('serves only the rows whose approved gloss the search matches', async () => {
    const { handlers, sessionId, edit } = await handlersOver();
    await edit('writeGloss', glossing('well', 'spring'));

    const json = await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: { ...FIRST_ROW, count: 40, search: { text: 'SPR', field: 'gloss' } },
    });

    expect(JSON.parse(json).rows.map((row: { form: string }) => row.form)).toEqual(['well']);
  });

  it('reads the analyses once across the keystrokes of a gloss search', async () => {
    const { handlers, sessionId } = await handlersOver();
    const getTokenAnalyses = jest.spyOn(DraftRepository.prototype, 'getTokenAnalyses');

    await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: { ...FIRST_ROW, search: { text: 'j', field: 'gloss' } },
    });
    await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: { ...FIRST_ROW, search: { text: 'ja', field: 'gloss' } },
    });

    expect(getTokenAnalyses).toHaveBeenCalledTimes(1);
  });

  it('finds a gloss written since the last gloss search', async () => {
    const { handlers, sessionId, edit } = await handlersOver();
    const request: ConcordanceRequest = {
      ...FIRST_ROW,
      search: { text: 'spring', field: 'gloss' },
    };
    await handlers['interlinearizer.getConcordance']({ sessionId, request });
    await edit('writeGloss', glossing('well', 'spring'));

    const json = await handlers['interlinearizer.getConcordance']({ sessionId, request });

    expect(JSON.parse(json).rows.map((row: { form: string }) => row.form)).toEqual(['well']);
  });

  it('finds a gloss approved at a place that a re-anchor pass has moved since the last gloss search', async () => {
    const withDeepWell = makeVerseBook([
      { sid: 'GEN 29:1', text: 'Then Jacob went on his journey' },
      { sid: 'GEN 29:2', text: 'And he looked, and behold a deep well' },
      { sid: 'GEN 29:4', text: 'And Jacob said' },
    ]);
    const { handlers, sessions, sessionId } = await handlersOver({
      analysis: {
        tokenAnalyses: [
          { id: 'ta-spring', ...FIXTURE_STAMPS, surfaceText: 'well', gloss: { en: 'spring' } },
        ],
        tokenAnalysisLinks: [
          makeTokenLink('ta-spring', tokenRefOf(withDeepWell, 'well'), { surfaceText: 'well' }),
        ],
      },
    });
    const request: ConcordanceRequest = {
      ...FIRST_ROW,
      search: { text: 'spring', field: 'gloss' },
    };
    await handlers['interlinearizer.getConcordance']({ sessionId, request });
    await sessions.reanchorBook('src', BOOK);

    const json = await handlers['interlinearizer.getConcordance']({ sessionId, request });

    expect(JSON.parse(json).rows.map((row: { form: string }) => row.form)).toEqual(['well']);
  });

  it('drops a gloss that an undo removes since the last gloss search', async () => {
    const { handlers, sessions, sessionId, edit } = await handlersOver();
    const request: ConcordanceRequest = {
      ...FIRST_ROW,
      search: { text: 'spring', field: 'gloss' },
    };
    await edit('writeGloss', glossing('well', 'spring'));
    await handlers['interlinearizer.getConcordance']({ sessionId, request });
    await sessions.undo(sessionId);

    const json = await handlers['interlinearizer.getConcordance']({ sessionId, request });

    expect(JSON.parse(json).rows).toEqual([]);
  });

  it('finds a gloss on a form that the text has gained since the last gloss search', async () => {
    let books = [indexBook(makeVerseBook([{ sid: 'GEN 29:1', text: 'Then Jacob went' }]))];
    const { handlers, sessionId } = await handlersOver({
      books: () => books,
      analysis: {
        tokenAnalyses: [
          { id: 'ta-spring', ...FIXTURE_STAMPS, surfaceText: 'well', gloss: { en: 'spring' } },
        ],
        tokenAnalysisLinks: [makeTokenLink('ta-spring', ref('well'), { surfaceText: 'well' })],
      },
    });
    const request: ConcordanceRequest = {
      ...FIRST_ROW,
      search: { text: 'spring', field: 'gloss' },
    };
    await handlers['interlinearizer.getConcordance']({ sessionId, request });
    books = [indexBook(BOOK)];

    const json = await handlers['interlinearizer.getConcordance']({ sessionId, request });

    expect(JSON.parse(json).rows.map((row: { form: string }) => row.form)).toEqual(['well']);
  });

  it('matches glosses in the analysis language switched to since the last gloss search', async () => {
    const { handlers, sessions, sessionId } = await handlersOver();
    const request: ConcordanceRequest = { ...FIRST_ROW, search: { text: 'jacob', field: 'gloss' } };
    await handlers['interlinearizer.getConcordance']({ sessionId, request });
    await sessions.setAnalysisLanguage(sessionId, 'fr');

    const json = await handlers['interlinearizer.getConcordance']({ sessionId, request });

    expect(JSON.parse(json).rows).toEqual([]);
  });

  it.each<[string, Partial<ConcordanceRowsRequest>]>([
    ['the filters narrow nothing', { filters: { statuses: [], minOccurrences: 0 } }],
    ['the search is blank', { search: { text: ' ', field: 'surfaceForm' } }],
  ])('serves the default order without sorting every form when %s', async (_case, narrowing) => {
    const { handlers, sessionId } = await handlersOver();
    const inOrder = jest.spyOn(ConcordanceEntryList.prototype, 'inOrder');

    const json = await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: { ...FIRST_ROW, ...narrowing },
    });

    expect(JSON.parse(json).rows.map((row: { form: string }) => row.form)).toEqual(['and']);
    expect(inOrder).not.toHaveBeenCalled();
  });

  it('rejects an unknown search field', async () => {
    const { handlers, sessionId } = await handlersOver();
    // Round-tripped through JSON, as a request arrives over PAPI, to get a field the type forbids.
    const request = JSON.parse(
      JSON.stringify({ ...FIRST_ROW, search: { text: 'a', field: 'lemma' } }),
    );

    await expect(
      handlers['interlinearizer.getConcordance']({ sessionId, request }),
    ).rejects.toThrow('Unknown concordance search field lemma');
  });

  it('rejects an unknown status filter', async () => {
    const { handlers, sessionId } = await handlersOver();
    // Round-tripped through JSON, as a request arrives over PAPI, to get a status the type forbids.
    const request = JSON.parse(JSON.stringify({ ...FIRST_ROW, filters: { statuses: ['done'] } }));

    await expect(
      handlers['interlinearizer.getConcordance']({ sessionId, request }),
    ).rejects.toThrow('Unknown concordance status done');
  });

  it.each([-1, 1.5])('rejects an occurrence bound of %p', async (bound) => {
    const { handlers, sessionId } = await handlersOver();

    await expect(
      handlers['interlinearizer.getConcordance']({
        sessionId,
        request: { ...FIRST_ROW, filters: { maxOccurrences: bound } },
      }),
    ).rejects.toThrow(`Concordance occurrence bounds must be non-negative integers, not ${bound}`);
  });

  it('logs and rethrows on an unknown sort', async () => {
    const { handlers, sessionId, logger } = await handlersOver();
    // Round-tripped through JSON, as a request arrives over PAPI, to get a sort the type forbids.
    const request = JSON.parse(JSON.stringify({ ...FIRST_ROW, sort: 'loudest' }));

    await expect(
      handlers['interlinearizer.getConcordance']({ sessionId, request }),
    ).rejects.toThrow('Unknown concordance sort loudest');
    expect(logger.error).toHaveBeenCalledWith(
      `Interlinearizer: failed to serve the concordance of session ${sessionId}`,
      expect.any(Error),
    );
  });

  it('serves null while the source text is still being read', async () => {
    const { handlers, sessionId } = await handlersOver({ books: 'unread' });

    const json = await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: { ...FIRST_ROW, count: 2 },
    });

    expect(JSON.parse(json)).toBeNull();
  });

  it("serves a page of a form's occurrences, each with the analysis it is approved to", async () => {
    const { handlers, sessionId } = await handlersOver();

    const json = await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: { form: 'jacob', scope: { kind: 'text' }, offset: 0, count: 2 },
    });

    expect(JSON.parse(json)).toEqual({
      total: 2,
      tallies: [{ analysisId: 'ta-jacob', gloss: 'Jacob', count: 1 }],
      occurrences: [
        {
          tokenRef: 'GEN 29:1:5',
          book: 'GEN',
          chapter: 29,
          verse: 1,
          section: 0,
          segment: 'GEN 29:1',
          position: 1,
          surfaceText: 'Jacob',
          contextText: 'Then Jacob went on his journey',
          charStart: 5,
          charEnd: 10,
          analysisId: 'ta-jacob',
        },
        {
          tokenRef: 'GEN 29:4:4',
          book: 'GEN',
          chapter: 29,
          verse: 4,
          section: 0,
          segment: 'GEN 29:4',
          position: 14,
          surfaceText: 'Jacob',
          contextText: 'And Jacob said',
          charStart: 4,
          charEnd: 9,
        },
      ],
    });
  });

  it('serves no occurrences of a form the text lacks', async () => {
    const { handlers, sessionId } = await handlersOver();

    const json = await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: { form: 'light', scope: { kind: 'text' }, offset: 0, count: 2 },
    });

    expect(JSON.parse(json)).toEqual({ total: 0, tallies: [], occurrences: [] });
  });

  it("serves only a form's occurrences within the scope, with their tallies", async () => {
    const { handlers, sessionId } = await handlersOver();

    const json = await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: {
        form: 'jacob',
        scope: { kind: 'segment', book: 'GEN', segment: 'GEN 29:4' },
        offset: 0,
        count: 2,
      },
    });

    const page = JSON.parse(json);
    expect(page.occurrences.map((o: { tokenRef: string }) => o.tokenRef)).toEqual(['GEN 29:4:4']);
    expect(page.tallies).toEqual([]);
  });

  it("serves a form's row, counted and judged within the scope it names", async () => {
    const { handlers, sessionId } = await handlersOver();

    const json = await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: { rowOf: 'jacob', scope: { kind: 'segment', book: 'GEN', segment: 'GEN 29:4' } },
    });

    expect(JSON.parse(json)).toEqual({
      row: {
        form: 'jacob',
        displayText: 'Jacob',
        occurrenceCount: 2,
        occurrenceCountInScope: 1,
        analyzedCount: 0,
        status: 'unanalyzed',
      },
    });
  });

  it.each([
    [false, 0],
    [true, 1],
  ])(
    "places a form's row where the search's listing ranks it, reversed %s",
    async (reversed, index) => {
      const { handlers, sessionId } = await handlersOver();

      const json = await handlers['interlinearizer.getConcordance']({
        sessionId,
        request: {
          rowOf: 'well',
          sort: 'form',
          reversed,
          scope: { kind: 'text' },
          search: { text: 'we', field: 'surfaceForm' },
        },
      });

      expect(JSON.parse(json)).toEqual({ row: expect.objectContaining({ form: 'well' }), index });
    },
  );

  it("logs and rethrows on an unknown sort to place a form's row by", async () => {
    const { handlers, sessionId, logger } = await handlersOver();
    // Round-tripped through JSON, as a request arrives over PAPI, to get a sort the type forbids.
    const request = JSON.parse(
      JSON.stringify({ rowOf: 'well', sort: 'loudest', scope: { kind: 'text' } }),
    );

    await expect(
      handlers['interlinearizer.getConcordance']({ sessionId, request }),
    ).rejects.toThrow('Unknown concordance sort loudest');
    expect(logger.error).toHaveBeenCalledWith(
      `Interlinearizer: failed to serve the concordance of session ${sessionId}`,
      expect.any(Error),
    );
  });

  it("serves a form's row that the filters keep", async () => {
    const { handlers, sessionId } = await handlersOver();

    const json = await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: {
        rowOf: 'jacob',
        scope: { kind: 'text' },
        filters: { statuses: ['partlyAnalyzed'] },
      },
    });

    expect(JSON.parse(json).row.form).toBe('jacob');
  });

  it('serves no row for a form that the search rejects', async () => {
    const { handlers, sessionId } = await handlersOver();

    const json = await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: {
        rowOf: 'jacob',
        scope: { kind: 'text' },
        search: { text: 'well', field: 'surfaceForm' },
      },
    });

    expect(JSON.parse(json)).toEqual({});
  });

  it('serves no row for a form that the filters reject', async () => {
    const { handlers, sessionId } = await handlersOver();

    const json = await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: {
        rowOf: 'jacob',
        scope: { kind: 'segment', book: 'GEN', segment: 'GEN 29:4' },
        filters: { minOccurrences: 2 },
      },
    });

    expect(JSON.parse(json)).toEqual({});
  });

  it('serves no row for a form that the scope lacks', async () => {
    const { handlers, sessionId } = await handlersOver();

    const json = await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: { rowOf: 'jacob', scope: { kind: 'book', book: 'EXO' } },
    });

    expect(JSON.parse(json)).toEqual({});
  });

  it('serves no row for a form the text lacks', async () => {
    const { handlers, sessionId } = await handlersOver();

    const json = await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: { rowOf: 'light', scope: { kind: 'text' } },
    });

    expect(JSON.parse(json)).toEqual({});
  });

  it('logs and rethrows when the session is not open', async () => {
    const { handlers, logger } = await handlersOver();

    await expect(
      handlers['interlinearizer.getConcordance']({
        sessionId: 'closed',
        request: { ...FIRST_ROW, count: 2 },
      }),
    ).rejects.toThrow();
    expect(logger.error).toHaveBeenCalledWith(
      'Interlinearizer: failed to serve the concordance of session closed',
      expect.any(Error),
    );
  });

  it.each<[string, ConcordanceRequest]>([
    ['a negative offset', { ...FIRST_ROW, offset: -1 }],
    ['a negative count', { ...FIRST_ROW, count: -5 }],
    ['a fractional count', { ...FIRST_ROW, count: 1.5 }],
    [
      "a negative offset into a form's occurrences",
      { form: 'and', scope: { kind: 'text' }, offset: -1, count: 2 },
    ],
  ])('logs and rethrows on %s', async (_, request) => {
    const { handlers, sessionId, logger } = await handlersOver();

    await expect(
      handlers['interlinearizer.getConcordance']({ sessionId, request }),
    ).rejects.toThrow('Concordance offset and count must be non-negative integers');
    expect(logger.error).toHaveBeenCalledWith(
      `Interlinearizer: failed to serve the concordance of session ${sessionId}`,
      expect.any(Error),
    );
  });

  it('serves a book as it was last read', async () => {
    let books = [indexBook(BOOK)];
    const { handlers, sessionId } = await handlersOver({ books: () => books });
    await handlers['interlinearizer.getConcordance']({ sessionId, request: FIRST_ROW });

    books = [indexBook(makeVerseBook([{ sid: 'GEN 29:1', text: 'light' }]))];
    const json = await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: FIRST_ROW,
    });

    expect(JSON.parse(json).rows.map((row: { form: string }) => row.form)).toEqual(['light']);
  });

  it('merges the same books once across pages', async () => {
    const build = jest.spyOn(languageTags, 'collatorForTag');
    const { handlers, sessionId } = await handlersOver();
    await handlers['interlinearizer.getConcordance']({ sessionId, request: FIRST_ROW });

    await handlers['interlinearizer.getConcordance']({ sessionId, request: FIRST_ROW });

    expect(build).toHaveBeenCalledTimes(1);
  });

  it('merges the same books again under a new language tag', async () => {
    const build = jest.spyOn(languageTags, 'collatorForTag');
    let tag = 'en';
    const { handlers, sessionId } = await handlersOver({ writingSystem: () => tag });
    await handlers['interlinearizer.getConcordance']({ sessionId, request: FIRST_ROW });

    tag = 'tr';
    await handlers['interlinearizer.getConcordance']({ sessionId, request: FIRST_ROW });

    expect(build).toHaveBeenCalledTimes(2);
  });
});
