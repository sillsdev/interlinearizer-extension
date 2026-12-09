/// <reference types="jest" />

import type { TextAnalysis } from 'interlinearizer';
import {
  sessionConcordanceHandlers,
  type ConcordanceRequest,
  type ConcordanceRowsRequest,
} from '../../services/sessionConcordanceHandlers';
import { indexBook, type BookConcordance } from '../../utils/concordance';
import * as languageTags from '../../utils/language-tags';
import { BOOK, GLOSSED, sessionOver } from '../cache/session-source';
import { makeVerseBook } from '../test-helpers';

/**
 * The concordance handlers over a session of a draft holding `analysis`, {@link GLOSSED} by default,
 * on a source whose whole text is `books`, {@link BOOK} alone by default, or still being read.
 */
async function handlersOver({
  analysis = GLOSSED,
  books = [indexBook(BOOK)],
  writingSystem = () => 'en',
}: {
  analysis?: Partial<TextAnalysis>;
  books?: BookConcordance[] | 'unread' | (() => BookConcordance[]);
  writingSystem?: () => string;
} = {}) {
  const { sessions, sessionId, edit } = await sessionOver(analysis);
  const logger = { error: jest.fn() };
  const handlers = sessionConcordanceHandlers({
    sessions,
    logger,
    getConcordanceBooks: () => {
      if (books === 'unread') return undefined;
      return typeof books === 'function' ? books() : books;
    },
    getWritingSystem: async () => writingSystem(),
  });
  return { handlers, sessionId, edit, logger };
}

/** A request for the concordance's first row, most frequent first. */
const FIRST_ROW: ConcordanceRowsRequest = {
  sort: 'occurrenceCount',
  currentBook: 'GEN',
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
      bookCount: 1,
      rows: [
        {
          form: 'and',
          displayText: 'And',
          occurrenceCount: 3,
          occurrenceCountInBook: 3,
          analyzedCount: 0,
          status: 'unanalyzed',
        },
        {
          form: 'jacob',
          displayText: 'Jacob',
          occurrenceCount: 2,
          occurrenceCountInBook: 2,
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
      request: { sort: 'form', reversed: true, currentBook: 'GEN', offset: 0, count: 1 },
    });

    expect(JSON.parse(json).rows.map((row: { form: string }) => row.form)).toEqual(['went']);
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
      request: { form: 'jacob', offset: 0, count: 2 },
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
      request: { form: 'light', offset: 0, count: 2 },
    });

    expect(JSON.parse(json)).toEqual({ total: 0, tallies: [], occurrences: [] });
  });

  it("serves a form's row, counted against the book it names", async () => {
    const { handlers, sessionId } = await handlersOver();

    const json = await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: { rowOf: 'jacob', currentBook: 'EXO' },
    });

    expect(JSON.parse(json)).toEqual({
      row: {
        form: 'jacob',
        displayText: 'Jacob',
        occurrenceCount: 2,
        occurrenceCountInBook: 0,
        analyzedCount: 1,
        status: 'partlyAnalyzed',
      },
    });
  });

  it('serves no row for a form the text lacks', async () => {
    const { handlers, sessionId } = await handlersOver();

    const json = await handlers['interlinearizer.getConcordance']({
      sessionId,
      request: { rowOf: 'light', currentBook: 'GEN' },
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
    ['a negative offset', { sort: 'occurrenceCount', currentBook: 'GEN', offset: -1, count: 2 }],
    ['a negative count', { sort: 'occurrenceCount', currentBook: 'GEN', offset: 0, count: -5 }],
    ['a fractional count', { sort: 'occurrenceCount', currentBook: 'GEN', offset: 0, count: 1.5 }],
    ["a negative offset into a form's occurrences", { form: 'and', offset: -1, count: 2 }],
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
