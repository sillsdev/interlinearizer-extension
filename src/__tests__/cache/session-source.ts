import type {
  AnalysisChange,
  Book,
  ChangeId,
  SegmentationDelta,
  TextAnalysis,
} from 'interlinearizer';
import { AnalysisSessions, type EditOutcome, type Session } from '../../services/analysisSessions';
import type { ChangeBuffer } from '../../services/commands/changeBuffer';
import * as tokenCommands from '../../services/commands/tokenCommands';
import { DraftRepository } from '../../services/draftRepository';
import { readBookOutline, readPoolBuckets, readSegmentPage } from '../../services/sessionPages';
import type { PoolRead, SegmentPage } from '../../types/segment-pages';
import { emptyAnalysis, emptyDraft } from '../../types/empty-factories';
import { decodeSegmentPage, encodeSegmentPage } from '../../utils/page-wire';
import {
  FIXTURE_STAMPS,
  makeTokenLink,
  makeVerseBook,
  memoryStorage,
  seedRepository,
  silentLogger,
  tokenRefOf,
} from '../test-helpers';

export const BOOK = makeVerseBook([
  { sid: 'GEN 29:1', text: 'Then Jacob went on his journey' },
  { sid: 'GEN 29:2', text: 'And he looked, and behold a well' },
  { sid: 'GEN 29:4', text: 'And Jacob said' },
]);
export const ref = (surfaceText: string) => tokenRefOf(BOOK, surfaceText);
export const NOW = '2026-06-01T00:00:00.000Z';

export const GLOSSED: Partial<TextAnalysis> = {
  tokenAnalyses: [
    { id: 'ta-jacob', ...FIXTURE_STAMPS, surfaceText: 'Jacob', gloss: { en: 'Jacob' } },
  ],
  tokenAnalysisLinks: [
    makeTokenLink('ta-jacob', ref('Jacob'), { surfaceText: 'Jacob', id: 'tl-jacob' }),
  ],
};

/** A change as a session reports it. */
export type ReportedChange = AnalysisChange & { changeId: ChangeId };

/**
 * A session over a draft holding `analysis` and `segmentation`, on a source whose text is `book`,
 * or what `book` returns at each read, with a way to read its outline and pages as the host serves
 * them. A session on a draft that lists no analysis language glosses in the first language that
 * `getInterfaceLanguages` lists, or in `und` when it lists none. `getInterfaceLanguages` lists `en`
 * by default. Each listener passed to `onChange` hears every change that the session reports, at
 * the moment it is reported.
 */
export async function sessionOver(
  analysis: Partial<TextAnalysis> = GLOSSED,
  segmentation: SegmentationDelta | undefined = undefined,
  book: Book | (() => Book) = BOOK,
  getInterfaceLanguages: () => Promise<string[]> = async () => ['en'],
) {
  const textOf = typeof book === 'function' ? book : () => book;
  const { storage } = memoryStorage();
  const listeners = new Set<(change: ReportedChange) => void>();
  const onChange = (listener: (change: ReportedChange) => void) => {
    listeners.add(listener);
  };
  await seedRepository(new DraftRepository(storage, 'src', silentLogger()), {
    ...emptyDraft('src'),
    analysisLanguages: ['en'],
    analysis: { ...emptyAnalysis(), ...analysis },
    ...(segmentation && { segmentation }),
  });
  const sessions = new AnalysisSessions({
    findProject: async () => undefined,
    createProject: async () => {
      throw new Error('no projects created here');
    },
    openDraftRepository: (source) => new DraftRepository(storage, source, silentLogger()),
    releaseDraftRepository: async () => {},
    isStoreProject: async () => false,
    openPt9ImportRepository: () => {
      throw new Error('no imports here');
    },
    getInterfaceLanguages,
    startTextRead: async () => {},
    stopTextRead: async () => {},
    holdTextRead: () => {},
    heldBook: () => textOf(),
    getOpenVerseBook: async () => textOf(),
    reportChange: (change) => listeners.forEach((listener) => listener(change)),
  });
  const { sessionId } = await sessions.open('src');
  // Sent through the wire format, as the host sends a page, so that the cache holds segments of its own.
  const fetchPage = async (
    start: number,
    end: number,
    read: Book = textOf(),
  ): Promise<SegmentPage> =>
    decodeSegmentPage(
      encodeSegmentPage(
        await sessions.run(sessionId, (session) =>
          readSegmentPage(session.repository, read, start, end, session.analysisLanguage),
        ),
      ),
    );
  const fetchPool = async (forms: readonly string[]): Promise<PoolRead> =>
    JSON.parse(
      JSON.stringify(
        await sessions.run(sessionId, (session) => readPoolBuckets(session.repository, forms)),
      ),
    );
  const fetchOutline = (read: Book = textOf()) =>
    sessions.run(sessionId, (session) => readBookOutline(session.repository, read, read));
  const outline = await fetchOutline();
  const edit = (
    intent: string,
    command: (buffer: ChangeBuffer, session: Session) => Promise<void | EditOutcome>,
    changeId?: ChangeId,
  ) => sessions.edit(sessionId, intent, command, { changeId });
  return {
    sessions,
    sessionId,
    fetchPage,
    fetchPool,
    fetchOutline,
    outline,
    edit,
    onChange,
    storage,
    book: textOf(),
  };
}

/** A page's analysis with each list in id order, so two pages compare without regard to order. */
export function comparable(page: SegmentPage | undefined) {
  if (!page?.analysis) return page;
  const byId = <T extends { id: string }>(list: readonly T[]) =>
    [...list].sort((a, b) => a.id.localeCompare(b.id));
  const { analysis } = page;
  return {
    ...page,
    analysis: {
      ...analysis,
      tokenAnalysisLinks: byId(analysis.tokenAnalysisLinks),
      phraseAnalysisLinks: byId(analysis.phraseAnalysisLinks),
      segmentAnalysisLinks: byId(analysis.segmentAnalysisLinks),
      tokenAnalyses: byId(analysis.tokenAnalyses),
      phraseAnalyses: byId(analysis.phraseAnalyses),
      segmentAnalyses: byId(analysis.segmentAnalyses),
    },
  };
}

export const glossing = (surfaceText: string, value: string) => (buffer: ChangeBuffer) =>
  tokenCommands.writeGloss(buffer, {
    tokenRef: ref(surfaceText),
    surfaceText,
    value,
    analysisLanguage: 'en',
    analysisId: `ta-${value}`,
    linkId: `tl-${value}`,
    now: NOW,
  });
