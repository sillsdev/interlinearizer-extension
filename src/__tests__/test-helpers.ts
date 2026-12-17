import type { SerializedVerseRef } from '@sillsdev/scripture';
import type { ExecutionActivationContext, UseWebViewScrollGroupScrRefHook } from '@papi/core';
import type {
  AssignmentStatus,
  Book,
  DraftProject,
  InterlinearProject,
  PhraseAnalysisLink,
  Segment,
  SegmentAnalysisLink,
  TextAnalysis,
  Token,
  TokenAnalysisLink,
} from 'interlinearizer';
import type { LexiconResolver } from 'interlinearizer/lexicon';
import { UnsubscriberAsyncList } from 'platform-bible-utils';
import { useEffect, useState } from 'react';
import { tokenizeBook } from 'parsers/papi/bookTokenizer';
import type { RawBook, RawFrontMatterParagraph } from 'parsers/papi/usjBookExtractor';
import {
  TOKEN_CHIP_LABEL_KEYS,
  type PhraseStripContextValue,
} from '../components/PhraseStripContext';
import type { usePhraseDispatch } from '../cache/sessionEdits';
import { summarizeProject } from '../services/projectSummaries';
import {
  isDraftRepository,
  type AnalysisRepository,
  type DraftAnalysisRepository,
  type KeyValueStorage,
  type RecordChanges,
  type WarningLogger,
} from '../types/analysis-repository';
import { emptyAnalysis } from '../types/empty-factories';
import type { InterlinearProjectSummary } from '../types/interlinear-project-summary';
import { CURRENT_MODEL_VERSION } from '../types/model-version';
import type { SegmentPages, OutlineSegment } from '../types/segment-pages';
import { scopeRecordOf } from '../utils/change-set';

/** Minimal execution token-shaped object for tests (structural match for ExecutionToken). */
const mockExecutionToken: {
  type: 'extension';
  name: string;
  nonce: string;
  getHash: () => string;
} = {
  type: 'extension',
  name: 'interlinearizer-test',
  nonce: 'test-nonce',
  getHash: (): string => 'test-hash',
};

/** Typed read/write pair stored per key in {@link makeWebViewState}. */
type StateSlot<T> = { get: () => T; set: (v: T) => void };

/**
 * Returns a `useWebViewState` hook stub that stores values in typed per-key closures so state
 * persists across re-renders within the same test without requiring any type assertions.
 *
 * A write re-renders every component reading the returned hook, as the real PAPI hook does. Without
 * that, a value only reachable through this state (a panel's open flag, say) could be written but
 * never seen, and its test would fail for a reason the production code has nothing to do with.
 * Notification is store-wide rather than per key: a test render tree is small enough that the extra
 * renders cost nothing, and keying it would be a second thing to keep right.
 *
 * A reset re-renders every reader as a write does, and lands on the resetting caller's default
 * rather than on the `seed` this stub opened with, matching what a real reset leaves behind.
 */
export function makeWebViewState(seed: Record<string, unknown> = {}) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const slots = new Map<string, StateSlot<any>>();
  const listeners = new Set<() => void>();
  return <T>(key: string, defaultValue: T): [T, (v: T) => void, () => void] => {
    // Subscribes this caller to writes. Legitimate hook use: the stub stands in for a hook and is
    // only ever called from a component's render, exactly as the hook it replaces is.
    // eslint-disable-next-line react-hooks/rules-of-hooks
    const [, bumpRenderCount] = useState(0);
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useEffect(() => {
      const listener = () => bumpRenderCount((count) => count + 1);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }, []);

    let slot: StateSlot<T> | undefined = slots.get(key);
    if (slot === undefined) {
      // eslint-disable-next-line no-type-assertion/no-type-assertion
      let stored: T = Object.hasOwn(seed, key) ? (seed[key] as T) : defaultValue;
      slot = {
        get: () => stored,
        set: (v) => {
          stored = v;
          listeners.forEach((listener) => listener());
        },
      };
      slots.set(key, slot);
    }
    const resolvedSlot = slot;
    return [
      resolvedSlot.get(),
      (v: T) => resolvedSlot.set(v),
      () => resolvedSlot.set(defaultValue),
    ];
  };
}

/**
 * Builds a {@link PhraseStripContextValue} for component tests, with no-op callbacks and empty
 * lookups by default. Tests that consume strip context wrap their subject in `PhraseStripProvider`
 * with this value (overriding only the fields they assert on).
 */
export function makePhraseStripContext(
  overrides: Partial<PhraseStripContextValue> = {},
): PhraseStripContextValue {
  return {
    phraseMode: { kind: 'view' },
    setPhraseMode: () => {},
    editPhraseTokens: undefined,
    editPhraseSegmentId: undefined,
    tokenSegmentMap: new Map(),
    tokenDocOrder: new Map(),
    onHoverPhrase: () => {},
    onHoverCandidateTokens: () => {},
    onHoverSplitFreeTokens: () => {},
    showMorphology: false,
    activeSegmentId: undefined,
    unlinkTokensLabel: '',
    phraseGlossLabel: '',
    phraseEditLabel: '',
    phraseUnlinkLabel: '',
    removeTokenFromPhraseTemplate: '',
    addTokenToPhraseTemplate: '',
    boundaryMergeLabel: '',
    boundaryMergeAltHint: '',
    boundarySplitLabel: '',
    glossPlaceholder: '',
    tokenChipLabels: TOKEN_CHIP_LABEL_KEYS,
    skipLinkTransition: false,
    ...overrides,
  };
}

/**
 * Fixed creation / modification stamps for analysis fixtures whose timestamps are not under test.
 * Analysis payloads and links both require the pair, and spreading one constant keeps a literal
 * date out of every fixture; overriding after the spread pins a specific time where a test does
 * assert on one.
 */
export const FIXTURE_STAMPS = {
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

/** Genesis 1:1 serialized verse ref — shared across tests that need a default scroll position. */
export const defaultScrRef: SerializedVerseRef = { book: 'GEN', chapterNum: 1, verseNum: 1 };

/**
 * Tuple shape returned by the PAPI scroll-group hook (`useWebViewScrollGroupScrRef`). Aliased from
 * the platform hook's own return type so it tracks the tuple's arity (e.g. the trailing
 * `sourceProjectId` added by the host) rather than restating — and drifting from — it.
 */
export type ScrollGroupTuple = ReturnType<UseWebViewScrollGroupScrRefHook>;

/**
 * Builds a `useWebViewScrollGroupScrRef` host-hook stub returning the given tuple parts. Every
 * parameter defaults to the common case so a test overrides only what it asserts on.
 *
 * @param ref - The scripture reference the stub reports; defaults to {@link defaultScrRef}.
 * @param setScrRef - The reference setter; defaults to a no-op.
 * @param scrollGroupId - The active scroll-group id; defaults to `undefined` (unlinked).
 * @param setScrollGroupId - The scroll-group setter; defaults to a no-op.
 * @param sourceProjectId - The scroll group's source project id; defaults to `undefined`.
 */
export function makeScrollGroupHook(
  ref: SerializedVerseRef = defaultScrRef,
  setScrRef: (r: SerializedVerseRef) => void = () => {},
  scrollGroupId: number | undefined = undefined,
  setScrollGroupId: (id: number | undefined) => void = () => {},
  sourceProjectId: string | undefined = undefined,
): () => ScrollGroupTuple {
  return () => [ref, setScrRef, scrollGroupId, setScrollGroupId, sourceProjectId];
}

const outlinesBySegments = new WeakMap<readonly Segment[], readonly OutlineSegment[]>();

/** The outline of `segments`, the same array for the same segments. */
export function outlineOf(segments: readonly Segment[]): readonly OutlineSegment[] {
  let outline = outlinesBySegments.get(segments);
  if (!outline) {
    // Not built by the outline util, which only its own suite runs.
    outline = segments.map(({ id, startRef, verseStarts, heading, tokens, baselineText }) => ({
      id,
      startRef,
      verseStarts,
      ...(heading && { heading }),
      tokenCount: tokens.length,
      wordTokenCount: tokens.filter((token) => token.type === 'word').length,
      textLength: baselineText.length,
    }));
    outlinesBySegments.set(segments, outline);
  }
  return outline;
}

const pagesBySegments = new WeakMap<readonly Segment[], Map<string, SegmentPages>>();

/**
 * Serves `book`'s segments as pages that have all loaded, the same pages for the same segments,
 * book and version, so a rerender with them changes nothing. `load`, `release` and `retryFailed`
 * are mocks.
 */
export function segmentPagesOf(book: Book, segmentationVersion = 0): SegmentPages {
  const byKey = pagesBySegments.get(book.segments) ?? new Map<string, SegmentPages>();
  pagesBySegments.set(book.segments, byKey);
  const key = `${book.bookRef}:${segmentationVersion}`;
  let pages = byKey.get(key);
  if (!pages) {
    const held = [{ textVersion: book.textVersion, start: 0, segments: book.segments }];
    pages = {
      bookRef: book.bookRef,
      outline: outlineOf(book.segments),
      segmentationVersion,
      boundaries: { formerBoundaries: {}, unmergeableStarts: [], lostBoundaries: [] },
      duplicateVerseIds: [],
      invalidVerseIds: [],
      segmentAt: (index) => book.segments[index],
      heldRuns: () => held,
      load: jest.fn(),
      release: jest.fn(),
      failureAt: () => undefined,
      retryFailed: jest.fn(),
      subscribe: () => () => {},
      loadedVersion: () => 0,
    };
    byKey.set(key, pages);
  }
  return pages;
}

/**
 * A GEN book with no segments and no skipped verse markers. Spreading it into a fixture defaults
 * every `Book` field the fixture does not test.
 */
export const EMPTY_GEN_BOOK: Book = {
  id: 'GEN',
  bookRef: 'GEN',
  textVersion: 'v1',
  segments: [],
  duplicateVerseIds: [],
  invalidVerseIds: [],
};

/** Pre-built Book with one GEN 1:1 segment and a single word token. */
export const GEN_1_1_BOOK: Book = {
  ...EMPTY_GEN_BOOK,
  segments: [makeSegment('GEN 1:1', 'In the beginning.', [makeWordToken('GEN 1:1:0', 'In')])],
};

/** Minimal elevated privileges for tests (all properties optional per papi type). */
const mockElevatedPrivileges = {
  createProcess: undefined,
  manageExtensions: undefined,
  handleUri: undefined,
  requestRegistryTokens: undefined,
};

/**
 * Builds a minimal ExecutionActivationContext for unit testing activate(). Uses
 * UnsubscriberAsyncList from the platform-bible-utils Jest mock.
 */
export function createTestActivationContext(): ExecutionActivationContext {
  return {
    name: 'interlinearizer-test',
    executionToken: mockExecutionToken,
    elevatedPrivileges: mockElevatedPrivileges,
    registrations: new UnsubscriberAsyncList('test'),
  };
}

/** Builds an {@link InterlinearProjectSummary} fixture with stable defaults. */
export function makeProjectSummary(
  overrides: Partial<InterlinearProjectSummary> = {},
): InterlinearProjectSummary {
  return {
    id: 'proj-uuid',
    createdAt: '2026-01-15T10:30:00.000Z',
    updatedAt: '2026-01-15T10:30:00.000Z',
    sourceProjectId: 'src-proj',
    analysisLanguages: ['en'],
    ...overrides,
  };
}

/**
 * Builds a one-verse `Segment` from a verse sid — `"<book> <chapter>:<verse>"`, e.g. `"GEN 1:1"` —
 * which supplies the segment's id, both of its refs, and the single verse start such a segment
 * carries, so fixtures state only the baseline text and tokens they assert on.
 *
 * Only that one-verse shape is on offer: both refs stay pinned to the sid's own verse and never
 * carry a `charIndex`. A segment spanning several verses, or the continuation piece of a split,
 * builds itself as a literal instead.
 *
 * @throws If the sid names anything but a single verse; a split piece's three-part sid would
 *   otherwise lose its trailing index and yield a segment describing the whole verse.
 */
export function makeSegment(sid: string, baselineText: string, tokens: Token[]): Segment {
  const [book, chapterVerse] = sid.split(' ');
  const parts = chapterVerse?.split(':') ?? [];
  if (parts.length !== 2)
    throw new Error(`makeSegment takes a "<BOOK> <chapter>:<verse>" sid; got "${sid}"`);
  const [chapter, verse] = parts.map(Number);
  const ref = { book, chapter, verse };
  return {
    id: sid,
    startRef: ref,
    endRef: { ...ref },
    baselineText,
    tokens,
    verseStarts: [{ charStart: 0, number: String(verse), chapter }],
  };
}

/** One verse of a book fixture. */
type VerseSpec = {
  sid: string;
  text: string;
  /** Verbatim label the verse renders as; defaults to the verse portion of the sid. */
  number?: string;
  /** Offset of `text` in the whole verse's text, for a piece resuming after a mid-verse heading. */
  charOffset?: number;
};

/** One heading of a book fixture. */
type HeadingSpec = {
  /** USFM marker of the heading paragraph. */
  heading: string;
  /** SID of the verse the heading falls within. */
  verseId: string;
  text: string;
  /** Offset in the verse's text at which the heading sits; defaults to the verse's end. */
  charIndex?: number;
};

/**
 * Builds a `RawBook` fixture from a terse list of verses and headings, and any front matter, taking
 * its book code from the first entry's verse SID (a default code when the list is empty) so call
 * sites state only the sid and text they care about. A heading's id is its verse's SID plus its
 * marker, suffixed with an ordinal when an earlier heading took that id, and its verse number is
 * its verse entry's label, else the SID's verse portion.
 */
export function makeRawBook(
  entries: (VerseSpec | HeadingSpec)[],
  frontMatter: RawFrontMatterParagraph[] = [],
): RawBook {
  const first = entries[0];
  const firstSid = first === undefined || 'sid' in first ? first?.sid : first.verseId;
  const verseTextLength = new Map<string, number>();
  const verseNumbers = new Map<string, string>();
  const headingCounts = new Map<string, number>();
  return {
    bookCode: firstSid?.split(' ')[0] ?? 'GEN',
    writingSystem: 'en',
    contentHash: 'abc123',
    duplicateVerseIds: [],
    invalidVerseIds: [],
    frontMatter,
    segments: entries.map((entry) => {
      if ('sid' in entry) {
        verseTextLength.set(entry.sid, (entry.charOffset ?? 0) + entry.text.length);
        const number = entry.number ?? entry.sid.slice(entry.sid.lastIndexOf(':') + 1);
        verseNumbers.set(entry.sid, number);
        return {
          kind: 'verse',
          sid: entry.sid,
          text: entry.text,
          number,
          ...(entry.charOffset !== undefined && { charOffset: entry.charOffset }),
        };
      }
      const baseId = `${entry.verseId}/${entry.heading}`;
      const ordinal = (headingCounts.get(baseId) ?? 0) + 1;
      headingCounts.set(baseId, ordinal);
      return {
        kind: 'heading',
        id: ordinal === 1 ? baseId : `${baseId}#${ordinal}`,
        verseId: entry.verseId,
        verseNumber:
          verseNumbers.get(entry.verseId) ??
          entry.verseId.slice(entry.verseId.lastIndexOf(':') + 1),
        marker: entry.heading,
        charIndex: entry.charIndex ?? verseTextLength.get(entry.verseId) ?? 0,
        text: entry.text,
      };
    }),
  };
}

/**
 * Builds a tokenized `Book` from a terse list of verses and headings, one segment per entry — the
 * segmentation a book carries before any boundary edits — and any front matter.
 */
export function makeVerseBook(
  entries: (VerseSpec | HeadingSpec)[],
  frontMatter: RawFrontMatterParagraph[] = [],
): Book {
  return tokenizeBook(makeRawBook(entries, frontMatter));
}

/**
 * The ref of the first token of `book` reading `surfaceText`.
 *
 * @throws {Error} If no token of `book` reads `surfaceText`.
 */
export function tokenRefOf(book: Book, surfaceText: string): string {
  const token = book.segments.flatMap((s) => s.tokens).find((t) => t.surfaceText === surfaceText);
  if (!token) throw new Error(`fixture missing token ${surfaceText}`);
  return token.ref;
}

/**
 * Builds a minimal `InterlinearProject` test fixture with stable defaults used across command
 * tests.
 */
export function makeStubProject(id = 'proj-id'): InterlinearProject {
  return {
    id,
    modelVersion: CURRENT_MODEL_VERSION,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    sourceProjectId: 'src-project',
    analysisLanguages: ['en'],
    analysis: emptyAnalysis(),
  };
}

/** The stored project summaries JSON listing `projects`, in order. */
export function storedSummaries(...projects: InterlinearProject[]): string {
  return JSON.stringify({
    modelVersion: CURRENT_MODEL_VERSION,
    summaries: projects.map(summarizeProject),
  });
}

/**
 * Builds a minimal word token for use in component tests. Called without a surface text, it reuses
 * the ref as one, which is appropriate for tests that only need a syntactically valid token and do
 * not assert on surface text independently. The end offset is derived from the start one and the
 * surface text, so the token satisfies the `baselineText.slice(charStart, charEnd) === surfaceText`
 * invariant; a fixture that builds a real baseline passes the token's offset within it.
 */
export function makeWordToken(
  ref: string,
  surfaceText = ref,
  charStart = 0,
): Token & { type: 'word' } {
  return {
    ref,
    surfaceText,
    writingSystem: 'en',
    type: 'word',
    charStart,
    charEnd: charStart + surfaceText.length,
  };
}

/**
 * Builds a minimal punctuation token, defaulting to a full stop for the fixtures where the specific
 * mark does not matter. The end offset is derived as it is for a word token.
 */
export function makePunctToken(
  ref: string,
  surfaceText = '.',
  charStart = 0,
): Token & { type: 'punctuation' } {
  return {
    ref,
    surfaceText,
    writingSystem: 'en',
    type: 'punctuation',
    charStart,
    charEnd: charStart + surfaceText.length,
  };
}

/**
 * Builds an approved `PhraseAnalysisLink` fixture for unit tests.
 *
 * @param phraseId - Both the link's `id` and its `analysisId`, so tests can address the phrase by
 *   one id.
 * @param tokenRefs - The linked token refs, in phrase order.
 * @param surfaceTexts - Surface text for each token, parallel to `tokenRefs`. Defaults to the ref
 *   string when omitted, which is only appropriate when drift detection is not under test.
 */
export function makePhraseLink(
  phraseId: string,
  tokenRefs: string[],
  surfaceTexts?: string[],
): PhraseAnalysisLink {
  return {
    ...FIXTURE_STAMPS,
    id: phraseId,
    analysisId: phraseId,
    status: 'approved',
    tokens: tokenRefs.map((ref, i) => ({
      tokenRef: ref,
      surfaceText: surfaceTexts?.[i] ?? ref,
    })),
  };
}

type TokenLinkFixtureFields = {
  /**
   * The form the link was written against. Defaults to the token ref, which suits a fixture only
   * when drift detection is not under test.
   */
  surfaceText?: string;
  /** Defaults to `'approved'`. */
  status?: AssignmentStatus;
  /** Defaults to an id that differs whenever the token ref, analysis id, or status does. */
  id?: string;
  /** How often the link's form occurred in its verse. Absent unless given. */
  formCount?: number;
};

/** Builds a token link fixture joining `tokenRef` to the payload `analysisId`. */
export function makeTokenLink(
  analysisId: string,
  tokenRef: string,
  {
    surfaceText = tokenRef,
    status = 'approved',
    id = JSON.stringify([tokenRef, analysisId, status]),
    formCount,
  }: TokenLinkFixtureFields = {},
): TokenAnalysisLink {
  const token = { tokenRef, surfaceText, ...(formCount !== undefined && { formCount }) };
  return { ...FIXTURE_STAMPS, id, analysisId, status, token };
}

/**
 * Payloads of `surfaceText`, one per key of `languages`, each glossed with its key in the language
 * mapped to it. Each payload has one fewer approved Exodus link than the one before, so that the
 * form's pool bucket ranks them in key order.
 */
export function rankedPool(
  surfaceText: string,
  languages: Readonly<Record<string, string>>,
): Pick<TextAnalysis, 'tokenAnalyses' | 'tokenAnalysisLinks'> {
  const ids = Object.keys(languages);
  return {
    tokenAnalyses: ids.map((id) => ({
      id,
      ...FIXTURE_STAMPS,
      surfaceText,
      gloss: { [languages[id]]: id },
    })),
    tokenAnalysisLinks: ids.flatMap((id, rank) =>
      Array.from({ length: ids.length - rank }, (_unused, n) =>
        makeTokenLink(id, `EXO 1:${rank + 1}:${n}`),
      ),
    ),
  };
}

/**
 * Builds a segment link fixture joining `segmentId` to the payload `analysisId`, approved unless
 * `status` says otherwise.
 */
export function makeSegmentLink(
  analysisId: string,
  segmentId: string,
  {
    status = 'approved',
    id = JSON.stringify([segmentId, analysisId, status]),
  }: { status?: AssignmentStatus; id?: string } = {},
): SegmentAnalysisLink {
  return { ...FIXTURE_STAMPS, id, analysisId, status, segmentId };
}

/** `analysis`'s record of `kind` under `id`. */
export function recordOf<Kind extends keyof TextAnalysis>(
  analysis: TextAnalysis,
  kind: Kind,
  id: string,
): TextAnalysis[Kind][number] {
  const records: TextAnalysis[Kind][number][] = analysis[kind];
  const record = records.find((candidate) => candidate.id === id);
  if (!record) throw new Error(`No ${kind} record ${id}`);
  return record;
}

/**
 * Reports the host as macOS to the user-agent check behind the platform's `isMacOs`, so a test can
 * assert the Mac wording of a keyboard hint.
 */
export function pretendMacOs(): void {
  jest
    .spyOn(window.navigator, 'userAgent', 'get')
    .mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
}

/**
 * Constructs an ENOENT Error that mirrors the error thrown by `papi.storage.readUserData` when a
 * storage key has never been written.
 */
export function enoentError(): Error {
  return Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' });
}

/**
 * Returns the papi-frontend mock's `projectDataProviders.get` as the raw jest fn, so tests can
 * resolve partial provider objects (only the methods under test) without type assertions against
 * the full provider interface.
 *
 * @throws When the module is not the jest papi-frontend mock.
 */
export function getMockedPdpGet(papiModule: unknown): jest.Mock {
  if (
    !!papiModule &&
    typeof papiModule === 'object' &&
    'projectDataProviders' in papiModule &&
    !!papiModule.projectDataProviders &&
    typeof papiModule.projectDataProviders === 'object' &&
    'get' in papiModule.projectDataProviders &&
    jest.isMockFunction(papiModule.projectDataProviders.get)
  ) {
    return papiModule.projectDataProviders.get;
  }
  throw new Error('Expected the mocked @papi/frontend projectDataProviders.get');
}

/**
 * Reaches one jest fn inside the papi-frontend mock by walking `path`, a chain of property names
 * from the module down to the mock, so a mock that moves or disappears fails loudly here rather
 * than as a puzzling `undefined` in a test.
 *
 * @throws When the path does not lead to a jest fn.
 */
function getMockedPapiFn(papiModule: unknown, path: readonly string[]): jest.Mock {
  const target = path.reduce<unknown>(
    (current, key) =>
      !!current && typeof current === 'object' ? Reflect.get(current, key) : undefined,
    papiModule,
  );
  if (jest.isMockFunction(target)) return target;
  throw new Error(`Expected the mocked @papi/frontend ${path.join('.')}`);
}

/**
 * Returns the papi-frontend mock's `networkObjects.get` as the raw jest fn, so tests can resolve
 * partial network objects (only the methods under test) without type assertions against the full
 * service interface.
 *
 * @throws When the module is not the jest papi-frontend mock.
 */
export function getMockedNetworkObjectGet(papiModule: unknown): jest.Mock {
  return getMockedPapiFn(papiModule, ['networkObjects', 'get']);
}

/**
 * Returns the papi-frontend mock's `networkObjects.onDidCreateNetworkObject` as the raw jest fn, so
 * a test can announce a network object registering mid-session.
 *
 * @throws When the module is not the jest papi-frontend mock.
 */
export function getMockedOnDidCreateNetworkObject(papiModule: unknown): jest.Mock {
  return getMockedPapiFn(papiModule, ['networkObjects', 'onDidCreateNetworkObject']);
}

/**
 * Returns the papi-frontend mock's `commands.sendCommand` as the raw jest fn, so a test can decide
 * what a command another extension registers answers, or that it is not registered at all.
 *
 * @throws When the module is not the jest papi-frontend mock.
 */
export function getMockedSendCommand(papiModule: unknown): jest.Mock {
  return getMockedPapiFn(papiModule, ['commands', 'sendCommand']);
}

/**
 * Returns the papi-frontend mock's `networkObjectStatus.waitForNetworkObject` as the raw jest fn,
 * so a test can decide whether a network object ever registers.
 *
 * @throws When the module is not the jest papi-frontend mock.
 */
export function getMockedWaitForNetworkObject(papiModule: unknown): jest.Mock {
  return getMockedPapiFn(papiModule, ['networkObjectStatus', 'waitForNetworkObject']);
}

/**
 * Storage held in a map seeded from `initial`.
 *
 * @returns The storage, the map backing it, and the keys written so far, in write order, with
 *   repeats.
 */
export function memoryStorage(initial: Record<string, string> = {}) {
  const records = new Map(Object.entries(initial));
  const writes: string[] = [];
  const storage: KeyValueStorage = {
    read: async (key) => records.get(key),
    write: async (key, data) => {
      writes.push(key);
      records.set(key, data);
    },
    delete: async (key) => {
      records.delete(key);
    },
  };
  return { storage, records, writes };
}

/** One record kind's changes that create `records`. */
export function creating<T>(records: T[]): RecordChanges<T> {
  return { creates: records, updates: [], deletes: [] };
}

/** One record kind's changes that update each record from `before` to `after`. */
export function updating<T>(...updates: { before: T; after: T }[]): RecordChanges<T> {
  return { creates: [], updates, deletes: [] };
}

/** One record kind's changes that delete `records`. */
export function deleting<T>(records: T[]): RecordChanges<T> {
  return { creates: [], updates: [], deletes: records };
}

/** Stores `draft`, unsaved mark included, through `repository`, which must hold no draft yet. */
export async function seedRepository(
  repository: AnalysisRepository,
  draft: DraftProject,
): Promise<void> {
  const { analysis } = draft;
  await repository.apply({
    intent: 'seed',
    scope: { before: await repository.getScope(), after: scopeRecordOf(draft) },
    segmentAnalyses: creating(analysis.segmentAnalyses),
    segmentAnalysisLinks: creating(analysis.segmentAnalysisLinks),
    tokenAnalyses: creating(analysis.tokenAnalyses),
    tokenAnalysisLinks: creating(analysis.tokenAnalysisLinks),
    phraseAnalyses: creating(analysis.phraseAnalyses),
    phraseAnalysisLinks: creating(analysis.phraseAnalysisLinks),
  });
  if (!draft.dirty && isDraftRepository(repository)) await repository.markClean();
}

/** `repository` as one over a draft, throwing when it keeps none. */
export function asDraftRepository(repository: AnalysisRepository): DraftAnalysisRepository {
  if (!isDraftRepository(repository)) throw new Error('The repository keeps no draft');
  return repository;
}

/** A logger whose warnings a test can inspect instead of printing. */
export function silentLogger(): WarningLogger & { warn: jest.Mock } {
  return { warn: jest.fn() };
}

/** The phrase edits that {@link usePhraseDispatch} returns. */
export type PhraseDispatch = ReturnType<typeof usePhraseDispatch>;

/**
 * Completes `dispatch` into a {@link PhraseDispatch} with a fresh mock for each edit it lacks:
 * `splitPhrase`, which the session carries out, and `mergePhrases`.
 */
export function withSplitPhrase(
  dispatch: Pick<
    jest.MockedObject<PhraseDispatch>,
    'createPhrase' | 'updatePhrase' | 'deletePhrase'
  > &
    Partial<Pick<jest.MockedObject<PhraseDispatch>, 'mergePhrases' | 'splitPhrase'>>,
): jest.MockedObject<PhraseDispatch> {
  return { mergePhrases: jest.fn(), splitPhrase: jest.fn(), ...dispatch };
}

/** A lexicon that holds nothing and offers no capability, as when none is connected. */
export const nullLexiconResolver: LexiconResolver = {
  authorities: [],
  capabilities: { search: false, create: false, allomorphs: false, msas: false },
  resolveSense: async () => undefined,
  listEntrySenses: async () => undefined,
  listAnalysisLanguages: async () => undefined,
  searchSenses: async () => [],
  createEntry: async () => {
    throw new Error('No lexicon is connected to create an entry in.');
  },
};

/**
 * The intersection-observer Jest stub records instances on the global object and exposes a helper
 * to fire intersections. Declared here so tests read them without type assertions.
 */
declare global {
  // eslint-disable-next-line no-var, vars-on-top
  var triggerIntersection: (el: Element, isIntersecting: boolean) => void;
  // eslint-disable-next-line no-var, vars-on-top
  var ioInstances: {
    targets: Set<Element>;
    callback: (entries: { target: Element; isIntersecting: boolean }[]) => void;
  }[];
}

/**
 * Reports every element in `els` intersecting, in one callback invocation of each observer that
 * watches them all, as a real observer does when several targets cross in the same frame. A render
 * cannot settle between the targets, unlike when each is triggered separately. Repeating an element
 * reports it twice.
 */
export function deliverIntersectingTogether(...els: Element[]): void {
  global.ioInstances.forEach((instance) => {
    if (!els.every((el) => instance.targets.has(el))) return;
    instance.callback(els.map((target) => ({ target, isIntersecting: true })));
  });
}
