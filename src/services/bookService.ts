import papi, { logger } from '@papi/backend';
import { Canon } from '@sillsdev/scripture';
import type { Book, ReadonlyBook, ReadonlySegment, SegmentationDelta } from 'interlinearizer';
import { tokenizeBook } from 'parsers/papi/bookTokenizer';
import { resegmentBook } from 'parsers/papi/resegmentBook';
import { extractBookFromUsj, type UsjDocument } from 'parsers/papi/usjBookExtractor';
import { isPlatformError } from 'platform-bible-utils';
import type { IUSJBookProjectDataProvider } from 'platform-scripture';
import type { TextReadStatus } from '../types/text-read-status';
import { normalizeSurfaceForm } from '../utils/analysis-identity';
import { presentBookIds } from '../utils/books-present';
import { indexBook, type BookConcordance } from '../utils/concordance';
import { FormIndex, formsOfBook } from '../utils/form-index';
import { perfTime, perfTrack } from '../utils/perf-marks';
import { reanchorSegmentation, segmentationForBook } from '../utils/segmentation';

interface BookTextWatch {
  /** The text as first delivered; `undefined` when the project has no text for the book. */
  text: Promise<UsjDocument | undefined>;
  /** The read's number among reads of the book, given as it subscribes. */
  readNumber: Promise<number>;
  stop: () => Promise<void>;
}

/** A source project's book, kept tokenized until its text changes or the project closes. */
interface HeldBook {
  bookId: string;
  writingSystem: string;
  /** `undefined` when the project has no text for the book. */
  book: Promise<ReadonlyBook | undefined>;
  /** The book once tokenized; absent until then, and when the project has no text for it. */
  tokenized?: ReadonlyBook;
  /** The book segmented by the boundaries last asked for, keyed by the JSON of the book's own. */
  segmented?: { key: string; segments: readonly ReadonlySegment[] };
  watch: BookTextWatch;
}

/** Each source project's most recently requested book. */
const latestBooks = new Map<string, HeldBook>();

/**
 * Each source project's open book, the one last asked for as open. It stays kept while other books
 * are read, and its edits are reported to {@link onBookTextChanged}'s listeners.
 */
const openBooks = new Map<string, HeldBook>();

/** Tells a request whether its project closed while it was under way. */
const closeCounts = new Map<string, number>();

/**
 * Tells a request for the open book whether a later one, which picks the open book instead, has
 * started.
 */
const outlineCounts = new Map<string, number>();

/**
 * How many books a whole-text read reads at once. Enough to keep the provider busy while earlier
 * books are tokenized, few enough to bound the fetches in flight.
 */
const READ_CONCURRENCY = 4;

/**
 * A source project's whole text, read book by book. Each book's forms and occurrences are filed,
 * and the book is watched for edits.
 */
interface TextRead {
  /**
   * The text's books in canonical order, with the tag their text is written in; rejects when they,
   * or the provider of their text, could not be got.
   */
  listed: Promise<{ bookIds: string[]; writingSystem: string }>;
  /** The provider each book is read from, got as the books are listed. */
  usjPdp: Promise<IUSJBookProjectDataProvider>;
  /** The tag the books are tokenized under; `''` until the books are known. */
  writingSystem: string;
  /** Whether every book has been read once. */
  isRead: boolean;
  /** Books read at least once, whether or not they failed. */
  readBookIds: Set<string>;
  /** Books whose latest read failed. */
  failedBookIds: Set<string>;
  /** Books whose latest read found text. */
  textBookIds: Set<string>;
  forms: FormIndex;
  /** The occurrences of each book whose latest read found text, by book id. */
  concordances: Map<string, BookConcordance>;
  /**
   * {@link concordances} in canonical order, kept until they change so that the same books keep the
   * same array.
   */
  orderedConcordances?: readonly BookConcordance[];
  /** Stops watching each book the read has started, by book id. */
  watches: Map<string, () => Promise<void>>;
}

/**
 * Each source project's whole-text read. A read starts with the first status asked for, or with
 * {@link startTextRead}. It ends with {@link stopTextRead}, or once its books could not be listed.
 * Closing the project ends it too, except between {@link startTextRead} and {@link stopTextRead}.
 */
const textReads = new Map<string, TextRead>();

/**
 * The source projects that {@link startTextRead} has been called for, and {@link stopTextRead} has
 * not been called for since.
 */
const heldReads = new Set<string>();

/** What each source project's whole-text read waits on before it fetches or tokenizes a book. */
const readHolds = new Map<string, Set<Promise<unknown>>>();

/**
 * Holds the source project's whole-text read until `until` settles: the read fetches and tokenizes
 * no further book meanwhile, so that work it would share the host with goes first. The open book's
 * text is still read again at once when it changes, so that the view need not wait out the hold.
 */
export function holdTextRead(sourceProjectId: string, until: Promise<unknown>): void {
  const holds = readHolds.get(sourceProjectId) ?? new Set<Promise<unknown>>();
  readHolds.set(sourceProjectId, holds);
  const hold = Promise.allSettled([until]).finally(() => {
    holds.delete(hold);
    if (holds.size === 0 && readHolds.get(sourceProjectId) === holds)
      readHolds.delete(sourceProjectId);
  });
  holds.add(hold);
}

/** Settles once no hold on the source project's whole-text read remains. Never rejects. */
async function readHeldOff(sourceProjectId: string): Promise<void> {
  let holds = readHolds.get(sourceProjectId);
  while (holds?.size) {
    // eslint-disable-next-line no-await-in-loop
    await Promise.all(holds);
    holds = readHolds.get(sourceProjectId);
  }
}

/** Receives the source project and book of each edit to a watched book's text. */
type BookTextListener = (sourceProjectId: string, bookId: string) => void;

const bookTextListeners = new Set<BookTextListener>();

function reportEdit(sourceProjectId: string, bookId: string): void {
  bookTextListeners.forEach((listener) => listener(sourceProjectId, bookId));
}

/**
 * Receives the source project and tokenized text of each book that a whole-text read takes in, and
 * of the open book once it is edited. Also receives whether the text is an edit's.
 */
type BookReadListener = (sourceProjectId: string, book: ReadonlyBook, edited: boolean) => void;

const bookReadListeners = new Set<BookReadListener>();

/**
 * The latest number given to a read of a book. Keyed by source project, then book id.
 *
 * Reads are numbered as they subscribe, because a read that subscribes later sees text at least as
 * new.
 */
const startedReads = new Map<string, Map<string, number>>();

/**
 * The number of the latest read that found a book's text, or found that it has none. Keyed by
 * source project, then book id.
 */
const finishedReads = new Map<string, Map<string, number>>();

function startRead(sourceProjectId: string, bookId: string): number {
  const started = startedReads.get(sourceProjectId) ?? new Map<string, number>();
  const readNumber = (started.get(bookId) ?? 0) + 1;
  started.set(bookId, readNumber);
  startedReads.set(sourceProjectId, started);
  return readNumber;
}

/**
 * Passes `book` to {@link onBookRead}'s listeners, as an edit's when `edited`, unless a read
 * numbered above `readNumber` has already found the book's text, or found that it has none. A read
 * that found no text passes nothing, and earlier reads that finish after it pass nothing either.
 */
function finishRead(
  sourceProjectId: string,
  bookId: string,
  readNumber: number,
  book: ReadonlyBook | undefined,
  edited: boolean,
): void {
  const finished = finishedReads.get(sourceProjectId) ?? new Map<string, number>();
  if ((finished.get(bookId) ?? 0) > readNumber) return;
  finished.set(bookId, readNumber);
  finishedReads.set(sourceProjectId, finished);
  if (book) bookReadListeners.forEach((listener) => listener(sourceProjectId, book, edited));
}

/** Receives the source project and the books holding text, of a whole-text read with none failed. */
type TextReadListener = (sourceProjectId: string, textBookIds: string[]) => void;

const textReadListeners = new Set<TextReadListener>();

/**
 * Receives the source project of a whole-text read that moved, and whether {@link isFormInText}'s
 * answers may have changed with it.
 */
type TextReadProgressListener = (sourceProjectId: string, formsChanged: boolean) => void;

const textReadProgressListeners = new Set<TextReadProgressListener>();

/**
 * Tells {@link onTextReadProgress}'s listeners that a whole-text read moved.
 *
 * @param sourceProjectId The project whose text is read.
 * @param read The read that moved.
 * @param wasAnswering Whether {@link isFormInText} answered from `read` before the move.
 */
function reportProgress(sourceProjectId: string, read: TextRead, wasAnswering: boolean): void {
  const formsChanged = wasAnswering || textBookIdsOf(read) !== undefined;
  textReadProgressListeners.forEach((listener) => listener(sourceProjectId, formsChanged));
}

/**
 * Resolves the writing system tag of the source project's text, `und` when the project declares
 * none.
 */
export async function getWritingSystem(sourceProjectId: string): Promise<string> {
  const basePdp = await papi.projectDataProviders.get('platform.base', sourceProjectId);
  const languageTag = await basePdp.getSetting('platform.languageTag');
  return typeof languageTag === 'string' && languageTag !== '' ? languageTag : 'und';
}

/** Watches a book's USJ, calling `onChange` on each delivery after the first. */
function watchBookText(
  sourceProjectId: string,
  bookId: string,
  onChange: () => void,
  usjPdp = papi.projectDataProviders.get('platformScripture.USJ_Book', sourceProjectId),
): BookTextWatch {
  const {
    promise: text,
    resolve: resolveText,
    reject: rejectText,
  } = Promise.withResolvers<UsjDocument | undefined>();
  let isFirstDelivery = true;
  const subscribed = usjPdp.then((pdp) => ({
    readNumber: startRead(sourceProjectId, bookId),
    // PAPI calls back after the first delivery only for text that differs from the last, or for
    // an error reading it again.
    unsubscribe: pdp.subscribeBookUSJ({ book: bookId, chapterNum: 1, verseNum: 1 }, (usj) => {
      if (!isFirstDelivery) {
        onChange();
        return;
      }
      isFirstDelivery = false;
      if (isPlatformError(usj)) rejectText(new Error(usj.message));
      else resolveText(usj);
    }),
  }));
  const subscription = subscribed.then(({ unsubscribe }) => unsubscribe);
  subscription.catch(rejectText);
  const readNumber = subscribed.then((watched) => watched.readNumber);
  // Rejects only alongside `text`, whose readers handle the failure.
  readNumber.catch(() => undefined);

  return {
    text,
    readNumber,
    stop: async () => {
      // Unsubscribing ahead of the first delivery would leave `text` unsettled.
      await text.catch(() => undefined);
      const unsubscribe = await subscription.catch(() => undefined);
      await unsubscribe?.().catch(
        /* v8 ignore next -- defensive: core's unsubscriber never rejects */
        (e) => logger.warn(`Could not stop watching ${bookId} of project ${sourceProjectId}: ${e}`),
      );
    },
  };
}

/** Stops watching `watch`'s book, and forgets it wherever the source project keeps it. */
function releaseBook(sourceProjectId: string, watch: BookTextWatch): Promise<void> {
  if (latestBooks.get(sourceProjectId)?.watch === watch) latestBooks.delete(sourceProjectId);
  if (openBooks.get(sourceProjectId)?.watch === watch) openBooks.delete(sourceProjectId);
  return watch.stop();
}

/** Stops watching `held`'s book once the source project keeps it neither as latest nor as open. */
function dropUnlessKept(sourceProjectId: string, held: HeldBook | undefined): void {
  if (!held) return;
  if (latestBooks.get(sourceProjectId) === held || openBooks.get(sourceProjectId) === held) return;
  held.watch.stop();
}

function holdBook(sourceProjectId: string, bookId: string, writingSystem: string): HeldBook {
  const watch = watchBookText(sourceProjectId, bookId, () => {
    const isOpen = openBooks.get(sourceProjectId)?.watch === watch;
    releaseBook(sourceProjectId, watch);
    if (!isOpen) return;
    // Read again at once, so the book stays watched and a refetch started by the listeners sees
    // the edit.
    const reheld = holdBook(sourceProjectId, bookId, writingSystem);
    openBooks.set(sourceProjectId, reheld);
    // The whole-text read's watch may have first read the book before the edit or after it, so the
    // read itself reads the book again over a new watch and reports the edit.
    const read = textReads.get(sourceProjectId);
    if (read?.watches.has(bookId)) rereadTextBook(sourceProjectId, read, bookId);
    else reportOpenBookEdit(sourceProjectId, reheld);
  });
  const book = perfTrack('readBook:usj', watch.text).then(
    (usj) =>
      usj &&
      perfTime('readBook:tokenize', () => tokenizeBook(extractBookFromUsj(usj, writingSystem)), {
        writingSystem,
      }),
  );
  const held: HeldBook = { bookId, writingSystem, book, watch };
  book
    .then((tokenized) => {
      held.tokenized = tokenized;
      return tokenized;
    })
    .catch(() => releaseBook(sourceProjectId, watch));
  return held;
}

/**
 * Unless the project closes meanwhile, passes the open book's edited text to {@link onBookRead}'s
 * listeners once the book is read again, then reports the edit. A book that fails to read again, or
 * has no text, is reported all the same.
 *
 * When a read of the book that started later finishes before this text arrives, the edit is
 * reported without its text. That read found text at least as new, or found none.
 */
async function reportOpenBookEdit(sourceProjectId: string, held: HeldBook): Promise<void> {
  const closeCount = closeCounts.get(sourceProjectId);
  const delivered = await Promise.all([held.book, held.watch.readNumber]).then(
    ([book, readNumber]) => ({ book, readNumber }),
    () => undefined,
  );
  if (closeCounts.get(sourceProjectId) !== closeCount) return;
  if (delivered)
    finishRead(sourceProjectId, held.bookId, delivered.readNumber, delivered.book, true);
  reportEdit(sourceProjectId, held.bookId);
}

/**
 * Finds the source project's book tokenized under the project's language tag, and keeps it as the
 * project's latest book, and as its open book too when `isOpen` and no later request for the open
 * book has started. A kept book is served again until its text changes, another book takes its
 * place, or {@link closeProject} lets it go.
 */
async function keepBook(
  sourceProjectId: string,
  bookId: string,
  isOpen = false,
): Promise<HeldBook> {
  const closeCount = closeCounts.get(sourceProjectId);
  const outlineCount = (outlineCounts.get(sourceProjectId) ?? 0) + 1;
  if (isOpen) outlineCounts.set(sourceProjectId, outlineCount);
  const writingSystem = await getWritingSystem(sourceProjectId);
  if (closeCounts.get(sourceProjectId) !== closeCount) {
    // The project closed while its tag was read, so the book is served but not kept.
    const book = holdBook(sourceProjectId, bookId, writingSystem);
    releaseBook(sourceProjectId, book.watch);
    return book;
  }
  const latest = latestBooks.get(sourceProjectId);
  const open = openBooks.get(sourceProjectId);
  const held =
    [latest, open].find(
      (kept) => kept?.bookId === bookId && kept.writingSystem === writingSystem,
    ) ?? holdBook(sourceProjectId, bookId, writingSystem);
  latestBooks.set(sourceProjectId, held);
  if (isOpen && outlineCounts.get(sourceProjectId) === outlineCount)
    openBooks.set(sourceProjectId, held);
  dropUnlessKept(sourceProjectId, latest);
  dropUnlessKept(sourceProjectId, open);
  return held;
}

/**
 * Segments `held`'s book by the boundaries that `segmentation` sets in it, once for the latest
 * boundaries asked for, timed as part of `call`.
 */
function segmentsOf(
  held: HeldBook,
  book: ReadonlyBook,
  segmentation: SegmentationDelta | undefined,
  call: 'getBookOutline' | 'getSegmentedBook' | 'heldBook',
): readonly ReadonlySegment[] {
  const delta = segmentationForBook(segmentation, held.bookId);
  const key = delta ? JSON.stringify(delta) : '';
  if (held.segmented?.key !== key) {
    const segments = perfTime(
      `${call}:resegment`,
      () => resegmentBook(book, reanchorSegmentation(book, delta)).segments,
    );
    held.segmented = { key, segments };
  }
  return held.segmented.segments;
}

/**
 * Calls `listener` whenever the Scripture text changes in a book the service watches, until the
 * returned function is called. A source project's watched books are its open book, the one last
 * asked for as open, and every book its whole-text read has read. Once the listener is called, a
 * request for the book reads the edit, and the whole-text read's answers include it.
 */
export function onBookTextChanged(listener: BookTextListener): () => boolean {
  bookTextListeners.add(listener);
  return () => bookTextListeners.delete(listener);
}

/**
 * Calls `listener` with each book of a source project that holds text, until the returned function
 * is called. A book is passed when the whole-text read first reaches it, and again each time its
 * text changes, flagged as edited. The open book's edited text is passed even before the read
 * reaches that book.
 *
 * For a change, `listener` is called before {@link onBookTextChanged}'s listeners hear of it. The
 * change's text is not passed when a read of the book that started later has finished first. That
 * read passed text at least as new, or found none. A book whose read fails, or that holds no text,
 * is not passed.
 */
export function onBookRead(listener: BookReadListener): () => boolean {
  bookReadListeners.add(listener);
  return () => bookReadListeners.delete(listener);
}

/**
 * Calls `listener` with the books of a source project that hold text, until the returned function
 * is called. `listener` is first called once the whole-text read has read every book with none
 * failed.
 *
 * `listener` is called again whenever a book gains or loses its text. `listener` is also called
 * when a retried read succeeds and no other book's read is still failing.
 */
export function onTextRead(listener: TextReadListener): () => boolean {
  textReadListeners.add(listener);
  return () => textReadListeners.delete(listener);
}

/**
 * Calls `listener` each time a source project's whole-text read files a book, whether read or
 * failed, and again once every book is filed. A book that an edit sends back to the read is filed
 * again. Calling the returned function stops the calls.
 */
export function onTextReadProgress(listener: TextReadProgressListener): () => boolean {
  textReadProgressListeners.add(listener);
  return () => textReadProgressListeners.delete(listener);
}

/**
 * Reads a book of the source project, segmented by the boundaries that `segmentation` sets in it.
 * The book becomes the project's open book, whose edits {@link onBookTextChanged} reports.
 *
 * @returns `undefined` when the project has no text for the book.
 * @throws If the book cannot be read or tokenized.
 */
export async function getOpenBook(
  sourceProjectId: string,
  bookId: string,
  segmentation?: SegmentationDelta,
): Promise<ReadonlyBook | undefined> {
  const held = await keepBook(sourceProjectId, bookId, true);
  const book = await held.book;
  if (!book) return undefined;
  return { ...book, segments: segmentsOf(held, book, segmentation, 'getBookOutline') };
}

/**
 * The source project's book, segmented by the boundaries that `segmentation` sets in it, when the
 * project keeps a tokenized copy as its open or latest book. Reads nothing.
 *
 * @returns `undefined` when the project keeps no tokenized copy of the book.
 */
export function heldBook(
  sourceProjectId: string,
  bookId: string,
  segmentation?: SegmentationDelta,
): ReadonlyBook | undefined {
  const held = [openBooks.get(sourceProjectId), latestBooks.get(sourceProjectId)].find(
    (kept) => kept?.bookId === bookId && kept.tokenized,
  );
  const book = held?.tokenized;
  if (!held || !book) return undefined;
  return { ...book, segments: segmentsOf(held, book, segmentation, 'heldBook') };
}

/**
 * Finds the source project's book as the project's open or latest book holds it, so that the book
 * keeps the language tag it was last read under. A book the project keeps as neither is read under
 * the project's language tag and kept as the project's latest.
 */
async function keptBook(sourceProjectId: string, bookId: string): Promise<HeldBook> {
  return (
    [openBooks.get(sourceProjectId), latestBooks.get(sourceProjectId)].find(
      (kept) => kept?.bookId === bookId,
    ) ?? keepBook(sourceProjectId, bookId)
  );
}

/**
 * Reads a book of the source project, tokenized one segment per verse: the book that a session's
 * pages resegment.
 *
 * @returns `undefined` when the project has no text for the book.
 * @throws If the book's text or the project's language tag cannot be read, or the text cannot be
 *   tokenized.
 */
export async function getVerseBook(
  sourceProjectId: string,
  bookId: string,
): Promise<ReadonlyBook | undefined> {
  return (await keptBook(sourceProjectId, bookId)).book;
}

/**
 * Reads a book of the source project, tokenized one segment per verse. The book becomes the
 * project's open book, whose edits {@link onBookTextChanged} reports.
 *
 * @returns `undefined` when the project has no text for the book.
 * @throws If the book's text or the project's language tag cannot be read, or the text cannot be
 *   tokenized.
 */
export async function getOpenVerseBook(
  sourceProjectId: string,
  bookId: string,
): Promise<ReadonlyBook | undefined> {
  return (await keepBook(sourceProjectId, bookId, true)).book;
}

/**
 * Reads a book of the source project, segmented by the boundaries that `segmentation` sets in it,
 * as a session's pages segment it.
 *
 * @returns `undefined` when the project has no text for the book.
 * @throws If the book cannot be read or tokenized.
 */
export async function getSegmentedBook(
  sourceProjectId: string,
  bookId: string,
  segmentation?: SegmentationDelta,
): Promise<ReadonlyBook | undefined> {
  const held = await keptBook(sourceProjectId, bookId);
  const book = await held.book;
  if (!book) return undefined;
  return { ...book, segments: segmentsOf(held, book, segmentation, 'getSegmentedBook') };
}

/** Lets go of the source project's kept copies of `bookId`, holding its open book again at once. */
function rereadHeldBook(sourceProjectId: string, bookId: string): void {
  const open = openBooks.get(sourceProjectId);
  new Set([latestBooks.get(sourceProjectId), open]).forEach((held) => {
    if (held?.bookId === bookId) releaseBook(sourceProjectId, held.watch);
  });
  if (open?.bookId === bookId)
    openBooks.set(sourceProjectId, holdBook(sourceProjectId, bookId, open.writingSystem));
}

/**
 * Files the forms and occurrences of `bookId` in `read`, and watches the book until the read ends
 * or reads it again. The book's text is passed to {@link onBookRead}'s listeners, as an edit's when
 * `edited`, unless the whole-text read has ended, or a later read of the book supersedes this one.
 * An edit to the book lets go of its kept copies, and is reported once the book is read again.
 *
 * @returns Once the book's text has arrived, whether this read filed the book as read or failed.
 */
async function readTextBook(
  sourceProjectId: string,
  read: TextRead,
  bookId: string,
  edited: boolean,
): Promise<boolean> {
  read.watches.get(bookId)?.();
  const { text, readNumber, stop } = watchBookText(
    sourceProjectId,
    bookId,
    () => {
      if (textReads.get(sourceProjectId) !== read || read.watches.get(bookId) !== stop) return;
      rereadHeldBook(sourceProjectId, bookId);
      rereadTextBook(sourceProjectId, read, bookId);
    },
    read.usjPdp,
  );
  read.watches.set(bookId, stop);
  const delivered = await Promise.all([perfTrack('readText:usj', text), readNumber])
    .then(
      async ([usj, number]): Promise<{ book?: Book; forms: Set<string>; readNumber: number }> => {
        if (!usj) return { forms: new Set<string>(), readNumber: number };
        const isOpenBookEdit = edited && openBooks.get(sourceProjectId)?.bookId === bookId;
        if (!isOpenBookEdit && readHolds.has(sourceProjectId)) await readHeldOff(sourceProjectId);
        return perfTime('readText:tokenize', () => {
          const book = tokenizeBook(extractBookFromUsj(usj, read.writingSystem));
          return { book, forms: formsOfBook(book), readNumber: number };
        });
      },
    )
    .catch((e) => {
      logger.warn(`Could not read ${bookId} of project ${sourceProjectId}: ${e}`);
      return undefined;
    });
  if (textReads.get(sourceProjectId) !== read) return false;
  // A later read of the book reads newer text, so this one files only a book none has filed.
  if (read.watches.get(bookId) !== stop && read.readBookIds.has(bookId)) return false;
  const wasAnswering = textBookIdsOf(read) !== undefined;
  read.orderedConcordances = undefined;
  if (delivered) {
    read.forms.setBook(bookId, delivered.forms);
    read.failedBookIds.delete(bookId);
    if (delivered.book) {
      read.textBookIds.add(bookId);
      read.concordances.set(bookId, indexBook(delivered.book));
    } else {
      read.textBookIds.delete(bookId);
      read.concordances.delete(bookId);
    }
  } else {
    read.failedBookIds.add(bookId);
    read.concordances.delete(bookId);
  }
  read.readBookIds.add(bookId);
  reportProgress(sourceProjectId, read, wasAnswering);
  if (delivered) finishRead(sourceProjectId, bookId, delivered.readNumber, delivered.book, edited);
  return true;
}

/** Whether every book of `read`'s text has been read, none failing. */
function isReadWhole(read: TextRead): boolean {
  return read.isRead && read.failedBookIds.size === 0;
}

/** The books of `read`'s text that hold text, once every book is read and none failed. */
function textBookIdsOf(read: TextRead): string[] | undefined {
  if (!isReadWhole(read)) return undefined;
  return [...read.textBookIds];
}

/** Tells {@link onTextRead}'s listeners which books hold text, once `read` knows. */
function reportTextRead(sourceProjectId: string, read: TextRead): void {
  const textBookIds = textBookIdsOf(read);
  if (textBookIds)
    textReadListeners.forEach((listener) => listener(sourceProjectId, [...textBookIds]));
}

/**
 * Reads `bookId` of `read`'s text again, then reports its edit unless the read has ended, a later
 * read of the book will report it, or the book failed to read both before and again. Reports the
 * books holding text first when the read changes which they are, or when the read clears a
 * failure.
 */
async function rereadTextBook(
  sourceProjectId: string,
  read: TextRead,
  bookId: string,
): Promise<void> {
  const wasFailed = read.failedBookIds.has(bookId);
  const hadText = read.textBookIds.has(bookId);
  if (!(await readTextBook(sourceProjectId, read, bookId, true))) return;
  const isFailed = read.failedBookIds.has(bookId);
  if (!isFailed && (wasFailed || hadText !== read.textBookIds.has(bookId)))
    reportTextRead(sourceProjectId, read);
  // Core calls back with an error after every save while a book can't be read.
  if (!wasFailed || !isFailed) reportEdit(sourceProjectId, bookId);
}

/**
 * Lists the source project's books in canonical order, with the tag their text is written in.
 *
 * @throws If the project's book list or language tag cannot be read.
 */
export async function listBooks(
  sourceProjectId: string,
): Promise<{ bookIds: string[]; writingSystem: string }> {
  const basePdp = await papi.projectDataProviders.get('platform.base', sourceProjectId);
  const [booksPresent, writingSystem] = await Promise.all([
    basePdp.getSetting('platformScripture.booksPresent'),
    getWritingSystem(sourceProjectId),
  ]);
  return { bookIds: presentBookIds(booksPresent), writingSystem };
}

/**
 * Reads each of `bookIds` of `read`'s text, at most {@link READ_CONCURRENCY} at a time, stopping
 * once the read ends.
 */
async function readTextBooks(
  sourceProjectId: string,
  read: TextRead,
  bookIds: readonly string[],
): Promise<void> {
  const unread = [...bookIds];
  const readNext = async (): Promise<void> => {
    const bookId = unread.shift();
    if (bookId === undefined || textReads.get(sourceProjectId) !== read) return;
    if (readHolds.has(sourceProjectId)) {
      await readHeldOff(sourceProjectId);
      if (textReads.get(sourceProjectId) !== read) return;
    }
    await readTextBook(sourceProjectId, read, bookId, false);
    await readNext();
  };
  await Promise.all(Array.from({ length: READ_CONCURRENCY }, readNext));
}

/** Reads each book of `read`'s text once the books are listed. Resolves once the read ends. */
async function readText(sourceProjectId: string, read: TextRead): Promise<void> {
  const isCurrent = () => textReads.get(sourceProjectId) === read;
  const listed = await read.listed.catch(() => {
    // Dropped before the failure reaches any request, so the next request starts the read again.
    if (isCurrent()) textReads.delete(sourceProjectId);
    return undefined;
  });
  if (!listed || !isCurrent()) return;
  read.writingSystem = listed.writingSystem;
  await readTextBooks(sourceProjectId, read, listed.bookIds);
  if (!isCurrent()) return;
  read.isRead = true;
  reportProgress(sourceProjectId, read, false);
  reportTextRead(sourceProjectId, read);
}

/** Starts reading the source project's whole text. */
function beginTextRead(sourceProjectId: string): TextRead {
  const usjPdp = papi.projectDataProviders.get('platformScripture.USJ_Book', sourceProjectId);
  const read: TextRead = {
    listed: Promise.all([listBooks(sourceProjectId), usjPdp]).then(([listed]) => listed),
    usjPdp,
    writingSystem: '',
    isRead: false,
    readBookIds: new Set(),
    failedBookIds: new Set(),
    textBookIds: new Set(),
    forms: new FormIndex(),
    concordances: new Map(),
    watches: new Map(),
  };
  textReads.set(sourceProjectId, read);
  perfTrack('readText', readText(sourceProjectId, read));
  return read;
}

/**
 * Reports how far reading the source project's whole text has got, starting the read when the
 * project has none. The read keeps a form index, which {@link isFormInText} answers from, and each
 * book's occurrences, which {@link getConcordanceBooks} serves. Until the read ends, it watches each
 * book it has read and reports the book's edits through {@link onBookTextChanged}.
 *
 * @returns Once the text's books are known, the `TextReadStatus` as JSON.
 * @throws If the books or the provider of their text cannot be got. The read is dropped, so the
 *   next request starts it again.
 */
export async function getTextReadStatus(sourceProjectId: string): Promise<string> {
  const read = textReads.get(sourceProjectId) ?? beginTextRead(sourceProjectId);
  const { bookIds } = await read.listed;
  const { readBookIds, failedBookIds } = read;
  const status: TextReadStatus = {
    booksAttempted: readBookIds.size,
    bookCount: bookIds.length,
    failedBookIds: bookIds.filter((bookId) => failedBookIds.has(bookId)),
  };
  return JSON.stringify(status);
}

/**
 * Whether the source project's whole text holds `form`, matched as analyses match forms.
 *
 * @returns `undefined` until every book has been read, and while any book's latest read has failed.
 */
export function isFormInText(sourceProjectId: string, form: string): boolean | undefined {
  const read = textReads.get(sourceProjectId);
  if (!read || !isReadWhole(read)) return undefined;
  return read.forms.has(normalizeSurfaceForm(form));
}

/**
 * The occurrences of each book of the source project's text, in canonical order, leaving out books
 * that hold no text and books whose latest read failed. Answers with the same array until a book's
 * occurrences change or the read ends.
 *
 * @returns `undefined` until every book has been read.
 */
export function getConcordanceBooks(
  sourceProjectId: string,
): readonly BookConcordance[] | undefined {
  const read = textReads.get(sourceProjectId);
  if (!read?.isRead) return undefined;
  read.orderedConcordances ??= [...read.concordances.values()].sort(
    (a, b) => Canon.bookIdToNumber(a.book) - Canon.bookIdToNumber(b.book),
  );
  return read.orderedConcordances;
}

/**
 * Reads again each book whose latest read of the source project's whole text failed, so that a
 * failure that has passed need not wait for an edit to the book. Does nothing until every book has
 * been read once.
 *
 * @returns Once each of those books has been read again.
 */
export async function retryFailedBooks(sourceProjectId: string): Promise<void> {
  const read = textReads.get(sourceProjectId);
  if (!read?.isRead || read.failedBookIds.size === 0) return;
  await readTextBooks(sourceProjectId, read, [...read.failedBookIds]);
  if (textReads.get(sourceProjectId) === read) reportTextRead(sourceProjectId, read);
}

/**
 * Starts reading the source project's whole text afresh, ending any read already under way, so that
 * {@link onBookRead}'s listeners hear again of each book holding text, and {@link onTextRead}'s hear
 * once the read is done. A failure to list the books is left for {@link getTextReadStatus} to
 * report.
 *
 * The read lasts until {@link stopTextRead}; closing the project leaves it running.
 *
 * @returns Once the read it replaced has stopped watching its books; the new read goes on.
 */
export function startTextRead(sourceProjectId: string): Promise<void> {
  heldReads.add(sourceProjectId);
  const ended = endTextRead(sourceProjectId);
  beginTextRead(sourceProjectId);
  return ended;
}

/** Ends the source project's whole-text read, leaving the books its view keeps. */
export async function stopTextRead(sourceProjectId: string): Promise<void> {
  heldReads.delete(sourceProjectId);
  await endTextRead(sourceProjectId);
}

/** Forgets the source project's whole-text read, and stops watching each book it read. */
async function endTextRead(sourceProjectId: string): Promise<void> {
  const read = textReads.get(sourceProjectId);
  textReads.delete(sourceProjectId);
  await Promise.all([...(read?.watches.values() ?? [])].map((stop) => stop()));
}

/** Lets go of the books kept for the source project. */
async function releaseKeptBooks(sourceProjectId: string): Promise<void> {
  const kept = new Set([latestBooks.get(sourceProjectId), openBooks.get(sourceProjectId)]);
  await Promise.all([...kept].map((held) => held && releaseBook(sourceProjectId, held.watch)));
}

/**
 * Lets go of the books kept for the source project, and of any a request under way would keep. Ends
 * the project's whole-text read too, except between {@link startTextRead} and {@link stopTextRead}.
 */
export async function closeProject(sourceProjectId: string): Promise<void> {
  closeCounts.set(sourceProjectId, (closeCounts.get(sourceProjectId) ?? 0) + 1);
  await Promise.all([
    releaseKeptBooks(sourceProjectId),
    !heldReads.has(sourceProjectId) && endTextRead(sourceProjectId),
  ]);
}

/**
 * Lets go of every book kept, and ends every whole-text read, those {@link startTextRead} began
 * included.
 */
export async function closeAllProjects(): Promise<void> {
  const sourceProjectIds = new Set([
    ...latestBooks.keys(),
    ...openBooks.keys(),
    ...textReads.keys(),
  ]);
  heldReads.clear();
  await Promise.all(
    [...sourceProjectIds].map((sourceProjectId) =>
      Promise.all([releaseKeptBooks(sourceProjectId), endTextRead(sourceProjectId)]),
    ),
  );
}
