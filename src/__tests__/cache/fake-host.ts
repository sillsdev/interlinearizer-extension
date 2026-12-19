import papi from '@papi/frontend';
import { act } from '@testing-library/react';
import type { Book, DraftProject, SegmentationDelta, TextAnalysis } from 'interlinearizer';
import { useEvent } from 'platform-bible-react';
import * as React from 'react';
import { resegmentBook } from '../../parsers/papi/resegmentBook';
import { segmentationForBook } from '../../utils/segmentation';
import * as tokenCommands from '../../services/commands/tokenCommands';
import { DraftRepository } from '../../services/draftRepository';
import { sessionCatalogHandlers } from '../../services/sessionCatalogHandlers';
import { sessionConcordanceHandlers } from '../../services/sessionConcordanceHandlers';
import { sessionEditHandlers } from '../../services/sessionEditHandlers';
import { sessionPageHandlers } from '../../services/sessionPageHandlers';
import { emptyAnalysis } from '../../types/empty-factories';
import { CURRENT_MODEL_VERSION } from '../../types/model-version';
import type { TextReadStatus } from '../../types/text-read-status';
import { indexBook, type BookConcordance } from '../../utils/concordance';
import { toProjectSummary } from '../../types/interlinear-project-summary';
import { makeStubProject, silentLogger } from '../test-helpers';
import { BOOK, NOW, sessionOver } from './session-source';

/** Stands in for the network event that sessions report their changes on. */
export const ANALYSIS_CHANGED_EVENT = () => () => true;

/** Stands in for the network event that the host reports a move's progress on. */
export const STORE_MOVE_EVENT = () => () => true;

/**
 * Serves {@link ANALYSIS_CHANGED_EVENT} and {@link STORE_MOVE_EVENT} for the network events they
 * stand in for, and a fresh stand-in for every other network event.
 */
export function serveNetworkEvents(): void {
  jest.mocked(papi.network.getNetworkEvent).mockImplementation((name: string) => {
    if (name === 'interlinearizer.onAnalysisChanged') return ANALYSIS_CHANGED_EVENT;
    if (name === 'interlinearizer.onStoreMoveProgress') return STORE_MOVE_EVENT;
    return () => () => true;
  });
}

/**
 * Hands `progress` to the latest listener that a view registered for {@link STORE_MOVE_EVENT}, as
 * the platform relays a move's progress.
 */
export function relayMoveProgress(progress: unknown): void {
  const handler = [...jest.mocked(useEvent).mock.calls]
    .reverse()
    .find(([event]) => event === STORE_MOVE_EVENT)?.[1];
  if (typeof handler !== 'function') throw new Error('nothing listens for the progress event');
  act(() => handler(progress));
}

/** Reads field `key` of a command's argument object, throwing unless it is a string. */
function field(args: unknown, key: string): string {
  const value = typeof args === 'object' && args ? Reflect.get(args, key) : undefined;
  if (typeof value !== 'string') throw new Error(`fake host: ${key} is not a string`);
  return value;
}

/** The commands a {@link fakeHost} is still answering. */
const inFlight = new Set<Promise<unknown>>();

/**
 * Settles once the {@link fakeHost} has answered every command sent so far, along with every command
 * sent while it answers them.
 */
export async function hostSettled(): Promise<void> {
  // Lets the views act on what has settled. Acting on it can send the next commands to wait for.
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
  if (inFlight.size === 0) return;
  await Promise.allSettled([...inFlight]);
  await hostSettled();
}

/** The source text as a {@link fakeHost} reads it whole. */
export type FakeText = Readonly<{
  status: () => TextReadStatus;
  /** Whether the text holds a normalized form, `undefined` until it is read. */
  isFormInText: (form: string) => boolean | undefined;
  /** The occurrences of each book of the text, `undefined` until it is read, and by default. */
  concordanceBooks?: () => BookConcordance[] | undefined;
  /** Stands in for reading the failed books again, doing nothing by default. */
  retry?: () => void;
}>;

/** A text of one book whose whole-text read has not yet read it. */
export function unreadText(): FakeText {
  return {
    status: () => ({ booksAttempted: 0, bookCount: 1, failedBookIds: [] }),
    isFormInText: () => undefined,
  };
}

/**
 * A text of one book, read, holding exactly `forms`, whose concordance indexes `books`, none by
 * default.
 */
export function readText(forms: readonly string[], books: readonly Book[] = []): FakeText {
  return {
    status: () => ({ booksAttempted: 1, bookCount: 1, failedBookIds: [] }),
    isFormInText: (form) => forms.includes(form),
    concordanceBooks: () => books.map(indexBook),
  };
}

/** The project that {@link fakeHost} starts a draft over from, when Open names its id. */
export const STORED_PROJECT = {
  id: 'proj-de',
  analysisLanguages: ['de'],
  targetProjectId: 'tgt',
  segmentation: { removedVerseStarts: [], addedStarts: [] },
};

/**
 * Builds the draft that starting over from `from` writes: a copy of {@link STORED_PROJECT} when
 * `from` names its id, otherwise an empty draft with `from`'s configuration.
 */
function startedDraft(sourceProjectId: string, from: unknown): DraftProject {
  const started = {
    sourceProjectId,
    modelVersion: CURRENT_MODEL_VERSION,
    analysis: emptyAnalysis(),
    dirty: false,
  };
  if (typeof from !== 'object' || !from) throw new Error('fake host: from is not an object');
  if ('interlinearProjectId' in from) {
    if (from.interlinearProjectId !== STORED_PROJECT.id)
      throw new Error(`fake host: no project ${String(from.interlinearProjectId)}`);
    const { analysisLanguages, targetProjectId, segmentation } = STORED_PROJECT;
    return { ...started, analysisLanguages, targetProjectId, segmentation };
  }
  const analysisLanguages = 'analysisLanguages' in from ? from.analysisLanguages : undefined;
  if (!Array.isArray(analysisLanguages)) throw new Error('fake host: no analysisLanguages');
  return {
    ...started,
    analysisLanguages: analysisLanguages.map(String),
    ...('suggestedDescription' in from && {
      suggestedDescription: String(from.suggestedDescription),
    }),
  };
}

/** React's shared internals, whose `actQueue` is set while an `act` scope is open or flushing. */
const REACT_INTERNALS: object = Reflect.get(
  React,
  '__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE',
);

/**
 * Hands `change` to every listener that the views registered for {@link ANALYSIS_CHANGED_EVENT}, as
 * the platform relays a change to each.
 */
export function relayChange(change: unknown): void {
  const handlers = new Set(
    jest
      .mocked(useEvent)
      .mock.calls.filter(([event]) => event === ANALYSIS_CHANGED_EVENT)
      .map(([, handler]) => handler),
  );
  const deliver = () =>
    handlers.forEach((handler) => typeof handler === 'function' && handler(change));
  // A change can land while an awaited `act` flushes its queued work. A nested `act` there would
  // clear that queue on exit, leaving the flush's later updates outside any `act`.
  if (Reflect.get(REACT_INTERNALS, 'actQueue')) deliver();
  else act(deliver);
}

/**
 * A host that answers the WebView's commands from a real {@link sessionOver} session store over
 * `analysis` and `book`, segmenting the book by each session's draft as the host does. The book it
 * pages is the one `textOf` names at each call, `book` by default; it has no text for any other.
 * Any command that `intercept` answers gets that answer instead. A command that the host does not
 * serve resolves to what `others` returns, `undefined` by default. An edit that `others` leaves
 * unanswered runs through the host's own handlers, except `writeGloss`, whose record ids come from
 * the gloss value it writes. The page, catalog and concordance queries run through the host's own
 * handlers. `getTextReadStatus` answers from `others` first, then from `text`, which stands for the
 * whole-text read and is unread by default. A session on a draft that lists no analysis language
 * glosses in the first language that `getInterfaceLanguages` lists, or in `und` when it lists none.
 * `getInterfaceLanguages` lists `en` by default. Every change that a session reports is relayed to
 * the views.
 */
export async function fakeHost(
  others: (command: string, args: unknown[]) => Promise<string | undefined> = async () => undefined,
  intercept: (command: string) => Promise<string | undefined> | undefined = () => undefined,
  {
    analysis,
    book = BOOK,
    textOf = () => book,
    text = unreadText(),
    getInterfaceLanguages,
  }: Readonly<{
    analysis?: Partial<TextAnalysis>;
    book?: Book;
    textOf?: () => Book;
    text?: FakeText;
    getInterfaceLanguages?: () => Promise<string[]>;
  }> = {},
) {
  const made = await sessionOver(analysis, undefined, textOf, getInterfaceLanguages);
  const { sessions, storage } = made;
  made.onChange(relayChange);
  const segmentedText = async (
    _sourceProjectId: string,
    bookId: string,
    segmentation?: SegmentationDelta,
  ) =>
    bookId === textOf().bookRef
      ? resegmentBook(textOf(), segmentationForBook(segmentation, bookId))
      : undefined;
  const verseText = async (_sourceProjectId: string, bookId: string) =>
    bookId === textOf().bookRef ? textOf() : undefined;
  const edits = sessionEditHandlers({
    sessions,
    logger: { error: () => {} },
    getSegmentedBook: segmentedText,
    getVerseBook: verseText,
    getProject: async () => undefined,
  });
  const catalog = sessionCatalogHandlers({
    sessions,
    logger: { error: () => {} },
    getOpenVerseBook: verseText,
    getVerseBook: verseText,
    isFormInText: (_sourceProjectId, form) => text.isFormInText(form),
  });
  const concordance = sessionConcordanceHandlers({
    sessions,
    logger: { error: () => {} },
    getConcordanceBooks: () => text.concordanceBooks?.(),
    getWritingSystem: async () => 'en',
    getSegmentedBook: segmentedText,
  });
  const pages = sessionPageHandlers({
    sessions,
    logger: { error: () => {}, warn: () => {} },
    getOpenBook: segmentedText,
    getOpenVerseBook: verseText,
    getSegmentedBook: segmentedText,
  });
  serveNetworkEvents();
  const serve = async (...call: unknown[]): Promise<string | number | void> => {
    const [command, first, ...rest] = call;
    const intercepted = intercept(String(command));
    if (intercepted) return intercepted;
    switch (command) {
      case 'interlinearizer.openSession':
        // Opened on the draft alone: these sessions know of no interlinear project to save to.
        return JSON.stringify(await sessions.open(field(first, 'sourceProjectId')));
      case 'interlinearizer.closeSession':
        return sessions.close(field(first, 'sessionId'));
      case 'interlinearizer.getDraftEnvelope':
      case 'interlinearizer.getBookOutline':
      case 'interlinearizer.getStaleSummary':
      case 'interlinearizer.listSenseRefsToReview':
      case 'interlinearizer.findSegmentToReview':
      case 'interlinearizer.getSegments':
      case 'interlinearizer.getPoolAnalyses': {
        const handler: (...args: unknown[]) => Promise<string | undefined> = Reflect.get(
          pages,
          String(command),
        );
        return handler(first, ...rest);
      }
      case 'interlinearizer.getTextReadStatus':
        return (await others(String(command), [first, ...rest])) ?? JSON.stringify(text.status());
      case 'interlinearizer.retryTextRead':
        text.retry?.();
        return undefined;
      case 'interlinearizer.getCatalogRows':
      case 'interlinearizer.locateCatalogRows':
      case 'interlinearizer.getSelectionSummary':
      case 'interlinearizer.countUsages':
      case 'interlinearizer.getCatalogRowsByIds':
      case 'interlinearizer.getCatalogPlaces':
      case 'interlinearizer.getHomographRows':
      case 'interlinearizer.previewDeletion': {
        const handler: (args: unknown) => Promise<string | number> = Reflect.get(
          catalog,
          String(command),
        );
        return handler(first);
      }
      case 'interlinearizer.getConcordance': {
        const handler: (args: unknown) => Promise<string> = Reflect.get(
          concordance,
          String(command),
        );
        return handler(first);
      }
      case 'interlinearizer.undoEdit': {
        const reply = await sessions.undo(field(first, 'sessionId'), field(first, 'changeId'));
        return reply && JSON.stringify(reply);
      }
      case 'interlinearizer.redoEdit': {
        const reply = await sessions.redo(field(first, 'sessionId'), field(first, 'changeId'));
        return reply && JSON.stringify(reply);
      }
      case 'interlinearizer.writeGloss':
        return JSON.stringify(
          await sessions.edit(
            field(first, 'sessionId'),
            'writeGloss',
            async (buffer) => {
              await tokenCommands.writeGloss(buffer, {
                tokenRef: field(first, 'tokenRef'),
                surfaceText: field(first, 'surfaceText'),
                value: field(first, 'value'),
                analysisLanguage: 'en',
                analysisId: `ta-${field(first, 'value')}`,
                linkId: `tl-${field(first, 'value')}`,
                now: NOW,
              });
              return { step: { location: field(first, 'tokenRef') } };
            },
            { changeId: field(first, 'changeId') },
          ),
        );
      case 'interlinearizer.startDraftOver': {
        const sourceProjectId = field(first, 'sourceProjectId');
        const from: unknown =
          typeof first === 'object' && first ? Reflect.get(first, 'from') : undefined;
        const draft = startedDraft(sourceProjectId, from);
        await sessions.closeAndRun(sourceProjectId, () =>
          new DraftRepository(storage, sourceProjectId, silentLogger()).startOver(draft),
        );
        return undefined;
      }
      case 'interlinearizer.detachFromProject':
        return sessions.detachFromProject(field(first, 'sessionId'));
      case 'interlinearizer.setAnalysisLanguage':
        return sessions.setAnalysisLanguage(
          field(first, 'sessionId'),
          field(first, 'analysisLanguage'),
        );
      default: {
        const edit: ((args: unknown) => Promise<string>) | undefined = Reflect.get(
          edits,
          String(command),
        );
        const answer = await others(String(command), [first, ...rest]);
        return answer === undefined && edit ? edit(first) : answer;
      }
    }
  };
  jest.mocked(papi.commands.sendCommand).mockImplementation((...call: unknown[]) => {
    const answer = serve(...call);
    inFlight.add(answer);
    answer.finally(() => inFlight.delete(answer)).catch(() => {});
    return answer;
  });
  return made;
}

/**
 * Makes the {@link fakeHost} answer an open on the project `missingId` as if the source has no such
 * project, once `opened` resolves.
 */
export function replyProjectMissing(
  missingId: string,
  opened: Promise<void> = Promise.resolve(),
): void {
  const serve = jest.mocked(papi.commands.sendCommand).getMockImplementation();
  jest.mocked(papi.commands.sendCommand).mockImplementation(async (...call) => {
    const [command, args] = call;
    const reply = await serve?.(...call);
    const arg = (name: string) =>
      args && typeof args === 'object' && name in args ? Reflect.get(args, name) : undefined;
    const named = arg('importProjectId') ?? arg('interlinearProjectId');
    if (command !== 'interlinearizer.openSession' || named !== missingId) return reply;
    await opened;
    return JSON.stringify({ ...JSON.parse(String(reply)), projectMissing: true });
  });
}

/**
 * The project that an open on the C# store creates when it names none, as {@link replyOnCSharpStore}
 * answers.
 */
export const CREATED_PROJECT = { ...toProjectSummary(makeStubProject('created')), name: 'Created' };

/**
 * Makes the {@link fakeHost} answer each open, and each question about where projects open, as if
 * projects open on the C# store. An open that names an interlinear project edits it there, one that
 * names none edits {@link CREATED_PROJECT}, and an import stays off the store. Each open waits on
 * `opened` before it answers.
 */
export function replyOnCSharpStore(opened: Promise<void> = Promise.resolve()): void {
  const serve = jest.mocked(papi.commands.sendCommand).getMockImplementation();
  jest.mocked(papi.commands.sendCommand).mockImplementation(async (...call) => {
    const [command, args] = call;
    if (command === 'interlinearizer.projectsOpenOnCSharpStore') return true;
    const reply = await serve?.(...call);
    if (command !== 'interlinearizer.openSession') return reply;
    await opened;
    const has = (name: string) => Boolean(args && typeof args === 'object' && name in args);
    const isImport = has('importProjectId');
    const named = isImport || has('interlinearProjectId');
    return JSON.stringify({
      ...JSON.parse(String(reply)),
      onCSharpStore: !isImport,
      projectsOpenOnCSharpStore: true,
      ...(!named && { createdProject: CREATED_PROJECT }),
    });
  });
}
