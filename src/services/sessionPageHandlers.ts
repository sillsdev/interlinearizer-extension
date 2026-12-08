import type { SegmentationDelta } from 'interlinearizer';
import type { CommandHandlers } from 'papi-shared-types';
import type { AnalysisSessions, Session } from './analysisSessions';
import type * as bookService from './bookService';
import {
  readBookOutline,
  readDraftEnvelope,
  readPoolBuckets,
  readSegmentPage,
  readSegmentNeedingAttention,
  readSenseRefsToReview,
  readStaleSummary,
} from './sessionPages';
import { perfTime, perfTimeAsync } from '../utils/perf-marks';
import { encodeBookOutline } from '../utils/outline-wire';
import { encodeSegmentPage } from '../utils/page-wire';

/** What the page handlers reach beyond the sessions' analysis. */
export type SessionPageHost = Readonly<{
  sessions: AnalysisSessions;
  logger: Readonly<{
    error: (message: string, error: unknown) => void;
    warn: (message: string, error: unknown) => void;
  }>;
  getOpenBook: typeof bookService.getOpenBook;
  getOpenVerseBook: typeof bookService.getOpenVerseBook;
  getSegmentedBook: typeof bookService.getSegmentedBook;
}>;

type ArgsOf<C extends keyof CommandHandlers> = Parameters<CommandHandlers[C]>[0];

/** The session that a page command reads. */
type SessionAddress = Readonly<{ sessionId: string }>;

/** The boundaries that the session's draft sets. */
async function sessionBoundaries(session: Session): Promise<SegmentationDelta | undefined> {
  return (await session.repository.getScope()).segmentation;
}

/**
 * The handlers of the commands that read a session's draft envelope and the pages and lookups
 * derived from it, keyed by command name.
 */
export function sessionPageHandlers({
  sessions,
  logger,
  getOpenBook,
  getOpenVerseBook,
  getSegmentedBook,
}: SessionPageHost) {
  async function getDraftEnvelope({
    sessionId,
  }: ArgsOf<'interlinearizer.getDraftEnvelope'>): Promise<string> {
    try {
      return JSON.stringify(
        await sessions.run(sessionId, ({ repository, analysisLanguage }) =>
          readDraftEnvelope(repository, analysisLanguage),
        ),
      );
    } catch (e) {
      logger.error(`Interlinearizer: failed to read the draft envelope of session ${sessionId}`, e);
      throw e;
    }
  }

  /**
   * Outlines a book of the session's source. The draft is first re-anchored to the book's text,
   * unless the session last re-anchored that book to the same text. A failed re-anchor is only
   * logged.
   */
  async function getBookOutline(
    { sessionId }: SessionAddress,
    bookId: string,
  ): Promise<string | undefined> {
    try {
      return await perfTimeAsync('getBookOutline', () => {
        sessions
          .reanchorOpenedBook(sessionId, bookId)
          .catch((e) =>
            logger.warn(
              `Interlinearizer: could not re-anchor ${bookId} of session ${sessionId}`,
              e,
            ),
          );
        return sessions.run(sessionId, async (session) => {
          const book = await getOpenBook(
            session.scope.sourceProjectId,
            bookId,
            await sessionBoundaries(session),
          );
          const verseBook = await getOpenVerseBook(session.scope.sourceProjectId, bookId);
          if (!book || !verseBook) return undefined;
          const outline = await readBookOutline(session.repository, book, verseBook);
          return perfTime('getBookOutline:serialize', () => encodeBookOutline(outline));
        });
      });
    } catch (e) {
      logger.error(`Interlinearizer: failed to outline book ${bookId} of session ${sessionId}`, e);
      throw e;
    }
  }

  async function getStaleSummary({
    sessionId,
    bookId,
  }: ArgsOf<'interlinearizer.getStaleSummary'>): Promise<string | undefined> {
    try {
      return await sessions.run(sessionId, async (session) => {
        const book = await getOpenBook(
          session.scope.sourceProjectId,
          bookId,
          await sessionBoundaries(session),
        );
        return book && JSON.stringify(await readStaleSummary(session.repository, book));
      });
    } catch (e) {
      logger.error(
        `Interlinearizer: failed to summarize the stale analyses of book ${bookId} of session ${sessionId}`,
        e,
      );
      throw e;
    }
  }

  async function listSenseRefsToReview({
    sessionId,
    bookId,
  }: ArgsOf<'interlinearizer.listSenseRefsToReview'>): Promise<string | undefined> {
    try {
      return await sessions.run(sessionId, async (session) => {
        const book = await getOpenBook(
          session.scope.sourceProjectId,
          bookId,
          await sessionBoundaries(session),
        );
        return (
          book &&
          JSON.stringify(
            await readSenseRefsToReview(session.repository, book, session.analysisLanguage),
          )
        );
      });
    } catch (e) {
      logger.error(
        `Interlinearizer: failed to list the senses to review in book ${bookId} of session ${sessionId}`,
        e,
      );
      throw e;
    }
  }

  async function findSegmentNeedingAttention({
    sessionId,
    bookId,
    glossedSenseRefs,
    ...jump
  }: ArgsOf<'interlinearizer.findSegmentNeedingAttention'>): Promise<string | undefined> {
    try {
      return await sessions.run(sessionId, async (session) => {
        const book = await getOpenBook(
          session.scope.sourceProjectId,
          bookId,
          await sessionBoundaries(session),
        );
        const target =
          book &&
          (await readSegmentNeedingAttention(
            session.repository,
            book,
            session.analysisLanguage,
            glossedSenseRefs,
            jump,
          ));
        return target && JSON.stringify(target);
      });
    } catch (e) {
      logger.error(
        `Interlinearizer: failed to find the segment needing attention in book ${bookId} of session ${sessionId}`,
        e,
      );
      throw e;
    }
  }

  async function getSegments(
    { sessionId }: SessionAddress,
    bookId: string,
    start: number,
    end: number,
  ): Promise<string | undefined> {
    try {
      return await perfTimeAsync('getSegments', () =>
        sessions.run(sessionId, async (session) => {
          const book = await getSegmentedBook(
            session.scope.sourceProjectId,
            bookId,
            await sessionBoundaries(session),
          );
          if (!book) return undefined;
          const page = await readSegmentPage(
            session.repository,
            book,
            start,
            end,
            session.analysisLanguage,
          );
          return perfTime('getSegments:serialize', () => encodeSegmentPage(page));
        }),
      );
    } catch (e) {
      logger.error(
        `Interlinearizer: failed to serve segments ${start}-${end} of book ${bookId} of session ${sessionId}`,
        e,
      );
      throw e;
    }
  }

  async function getPoolAnalyses({ sessionId }: SessionAddress, forms: string[]): Promise<string> {
    try {
      return await sessions.run(sessionId, async (session) =>
        JSON.stringify(await readPoolBuckets(session.repository, forms)),
      );
    } catch (e) {
      logger.error(
        `Interlinearizer: failed to read the pool buckets of ${forms.join(', ')} for session ${sessionId}`,
        e,
      );
      throw e;
    }
  }

  return {
    'interlinearizer.getDraftEnvelope': getDraftEnvelope,
    'interlinearizer.getBookOutline': getBookOutline,
    'interlinearizer.getStaleSummary': getStaleSummary,
    'interlinearizer.listSenseRefsToReview': listSenseRefsToReview,
    'interlinearizer.findSegmentNeedingAttention': findSegmentNeedingAttention,
    'interlinearizer.getSegments': getSegments,
    'interlinearizer.getPoolAnalyses': getPoolAnalyses,
  } satisfies Partial<CommandHandlers>;
}
