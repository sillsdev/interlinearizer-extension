/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import type { SerializedVerseRef } from '@sillsdev/scripture';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Book, PhraseAnalysisLink, ScriptureRef, Segment, Token } from 'interlinearizer';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { resegmentBook } from 'parsers/papi/resegmentBook';
import Interlinearizer from '../../components/Interlinearizer';
import type { OpenWordIn } from '../../components/WordContextMenu';
import {
  InterlinearNavProvider,
  useInterlinearNav,
  type InterlinearNav,
} from '../../components/InterlinearNavContext';
import {
  useSegmentation,
  type SegmentationContextValue,
  type SegmentationDispatch,
} from '../../components/SegmentationStore';
import type { SegmentDisplayMode } from '../../components/SegmentView';
import { RECENTER_FADE_MS } from '../../components/recenter-fade';
import { TextDirectionProvider, type TextDirection } from '../../components/TextDirectionContext';
import { EXTEND_CHUNK, INITIAL_WINDOW_HALF } from '../../hooks/useSegmentWindow';
import type { PageFailure, SegmentPages } from '../../types/segment-pages';
import type { StaleFreeTranslation } from '../../utils/stale-free-translations';
import {
  defaultScrRef,
  EMPTY_GEN_BOOK,
  GEN_1_1_BOOK,
  makePhraseLink,
  makeSegment,
  makeVerseBook,
  makeWordToken,
  type ScrollGroupTuple,
  segmentPagesOf,
} from '../test-helpers';
import {
  allFalseViewOptions,
  mockKeyAsValueLocalizedStrings,
  resizeObserverInstances,
  TrackingResizeObserver,
} from './test-helpers';

jest.mock('lucide-react', () => ({
  __esModule: true,
  /** Stub for the LocateFixed icon; renders a minimal SVG so icon-presence assertions work. */
  LocateFixed: () => <svg data-testid="locate-fixed-icon" />,
  /** Stub for the Merge icon used by the between-rows merge control. */
  Merge: () => <svg data-testid="merge-icon" />,
}));

/**
 * Props captured from ContinuousView renders so tests can assert on what Interlinearizer passes
 * down.
 */
type CapturedContinuousViewProps = {
  /** The full tokenized book. */
  book: Book;
  /** The `Token.ref` string of the currently focused token, if any. */
  focusedTokenRef: string | undefined;
  /** Called when the strip changes focus via arrow nav or click. */
  onFocusedTokenRefChange: (ref: string) => void;
  /** Token ref → segment id lookup. */
  tokenSegmentMap: ReadonlyMap<string, string>;
  /** Word token ref → token lookup. */
  wordTokenByRef: ReadonlyMap<string, Token & { type: 'word' }>;
};
let capturedContinuousViewProps: CapturedContinuousViewProps | undefined;

/**
 * The segmentation context value seen by the stubbed ContinuousView. It carries the dispatch that
 * Interlinearizer passes through, so tests can invoke its methods directly.
 */
let capturedSegmentation: SegmentationContextValue | undefined;

/** Props captured from SegmentView renders so tests can assert on what Interlinearizer passes down. */
type CapturedSegmentViewProps = {
  /** The segment the component is asked to render. */
  segment: Segment;
  /** Per-verse-start inline superscript labels (chapter-qualified at a chapter transition). */
  verseStartLabels?: readonly string[];
  /** The segment's verse/range gutter label. */
  gutterLabel?: string;
  /** Controls whether tokens are rendered as chips or as raw baseline text. */
  displayMode: SegmentDisplayMode;
  /** Height a stand-in reserves for the chips it is standing in for. */
  placeholderHeightPx?: number;
  /** The `Token.ref` string of the currently focused token, if any. */
  focusedTokenRef: string | undefined;
  /** Whether this segment corresponds to the currently active verse. */
  isActive: boolean;
  /** Called when the user selects a token. */
  onSelect: (ref: ScriptureRef, tokenRef?: string) => void;
  /** PhraseId currently hovered anywhere in the interlinearizer. */
  hoveredPhraseId: string | undefined;
  /** Called when the pointer enters or leaves a phrase box. */
  onHoverPhrase: (phraseId: string | undefined) => void;
};
let capturedSegmentViewPropsList: CapturedSegmentViewProps[] = [];

/** Stable spy for `updatePhrase`. */
const mockUpdatePhrase = jest.fn();

/** Stable spies for `createPhrase` / `deletePhrase`, asserted on by the segmentation dispatch test. */
const mockCreatePhrase = jest.fn();
const mockDeletePhrase = jest.fn();

/**
 * Phrase-link-by-id map served by the mocked `usePhraseLinkByIdMap`. The segmentation dispatch test
 * seeds it with a phrase that straddles a boundary, and the top-level `beforeEach` clears it.
 */
const mockPhraseLinkById = new Map<string, PhraseAnalysisLink>();

/** Read once per `Interlinearizer` render, so this doubles as a render counter. */
let phraseLinkByIdMapReads = 0;

/** What the mocked `useAnalysisReadOnly` reports; reset in `beforeEach`. */
let mockReadOnly = false;

/**
 * Stale free translations each segment reviews, served by the mocked
 * `usePlacedStaleFreeTranslations`.
 */
const mockStaleBySegment = new Map<string, readonly StaleFreeTranslation[]>();

/** Orphaned translations by the segment they follow, served by `usePlacedStaleFreeTranslations`. */
const mockOrphanedAfter = new Map<string, readonly StaleFreeTranslation[]>();

/** Orphaned translations ahead of the book, served by `usePlacedStaleFreeTranslations`. */
const mockOrphanedAhead: StaleFreeTranslation[] = [];

/** Segments the mocked `useSegmentsWithApprovedTranslation` reports holding an approved translation. */
const mockApprovedSegments = new Set<string>();

jest.mock('../../components/AnalysisStore', () => ({
  __esModule: true,
  useAnalysisReadOnly: () => mockReadOnly,
  /** No segment carries a free translation, so a read-only height table charges none for one. */
  useFreeTranslationsBySegment: () => new Map<string, string>(),
  usePlacedStaleFreeTranslations: () => ({
    bySegment: mockStaleBySegment,
    orphanedAfter: mockOrphanedAfter,
    orphanedAhead: mockOrphanedAhead,
  }),
  useSegmentsWithApprovedTranslation: () => mockApprovedSegments,
  /**
   * Pass-through provider stub that renders children directly, keeping AnalysisStore.tsx out of
   * scope.
   */
  SessionAnalysisProvider({ children }: Readonly<{ children: ReactNode }>) {
    return children;
  },
  useGloss: () => '',
  useGlossDispatch: () => () => {},
  useApprovedAnalysisId: () => undefined,
  /** Returns an empty map; cross-segment arc logic is a layout effect that no-ops in jsdom. */
  usePhraseLinkMap: () => new Map(),
  /**
   * Returns the test-owned phrase-link map so straddled-boundary tests can seed phrases the
   * component's `straddledBoundaryRefs` memo sees.
   */
  usePhraseLinkByIdMap: () => {
    phraseLinkByIdMapReads += 1;
    return mockPhraseLinkById;
  },
  usePhraseDispatch: () => ({
    createPhrase: (...args: Parameters<typeof mockCreatePhrase>) => mockCreatePhrase(...args),
    updatePhrase: (...args: Parameters<typeof mockUpdatePhrase>) => mockUpdatePhrase(...args),
    deletePhrase: (...args: Parameters<typeof mockDeletePhrase>) => mockDeletePhrase(...args),
  }),
}));

jest.mock('../../components/ContinuousView', () => ({
  __esModule: true,
  /**
   * ContinuousView stub; captures its props and the segmentation context so tests can invoke the
   * dispatch directly.
   */
  default: function ContinuousViewStub(
    props: Omit<CapturedContinuousViewProps, 'focusedTokenRef' | 'onFocusedTokenRefChange'>,
  ) {
    // Read lazily (not via an outer import) because jest.mock factories are hoisted.
    // eslint-disable-next-line global-require, @typescript-eslint/no-require-imports
    const { useFocus, useFocusActions } = require('../../components/FocusStore');
    const focusedTokenRef: string | undefined = useFocus().tokenRef;
    const { focusToken } = useFocusActions();
    capturedContinuousViewProps = {
      ...props,
      focusedTokenRef,
      onFocusedTokenRefChange: (ref: string) => focusToken(ref, 'strip'),
    };
    capturedSegmentation = useSegmentation();
    return <div data-focused-token-ref={focusedTokenRef ?? ''} data-testid="continuous-view" />;
  },
}));

jest.mock('../../components/OrphanedFreeTranslationCard', () => ({
  __esModule: true,
  // The list spreads the real key list into its own, so the stub must still export it.
  ORPHANED_CARD_STRING_KEYS: jest.requireActual('../../components/OrphanedFreeTranslationCard')
    .ORPHANED_CARD_STRING_KEYS,
  default: ({ translation }: Readonly<{ translation: StaleFreeTranslation }>) => (
    <div data-analysis-id={translation.analysisId} data-testid="orphaned-free-translation" />
  ),
}));

jest.mock('../../components/SegmentView', () => ({
  __esModule: true,
  // The list spreads the real key list into its own, so the stub must still export it.
  SEGMENT_STRING_KEYS: jest.requireActual('../../components/SegmentView').SEGMENT_STRING_KEYS,
  /** Named export stub for SegmentView; captures received props and renders a minimal div. */
  SegmentView: ({
    segment,
    isActive,
    hoveredPhraseId,
    onHoverPhrase,
    ...rest
  }: CapturedSegmentViewProps) => {
    capturedSegmentViewPropsList.push({
      segment,
      isActive,
      hoveredPhraseId,
      onHoverPhrase,
      ...rest,
    });
    return (
      <div
        aria-current={isActive ? 'true' : undefined}
        data-testid="segment-view"
        data-segment-id={segment.id}
      />
    );
  },
  /** Default export stub for SegmentView; captures received props and renders a minimal div. */
  default: function MockSegmentView({
    segment,
    isActive,
    hoveredPhraseId,
    onHoverPhrase,
    ...rest
  }: CapturedSegmentViewProps) {
    capturedSegmentViewPropsList.push({
      segment,
      isActive,
      hoveredPhraseId,
      onHoverPhrase,
      ...rest,
    });
    return (
      <div
        aria-current={isActive ? 'true' : undefined}
        data-testid="segment-view"
        data-segment-id={segment.id}
        data-word-ref={segment.tokens.find((token) => token.type === 'word')?.ref}
      />
    );
  },
}));

jest.mock('../../components/controls/EditPhraseControls', () => ({
  __esModule: true,
  /** Minimal EditPhraseControls stub exposing the done button the toolbar tests assert on. */
  default: () => (
    <div data-testid="edit-phrase-controls">
      <button data-testid="done-edit-btn" type="button">
        Done
      </button>
    </div>
  ),
}));

jest.mock('../../components/modals/UnlinkPhraseConfirm', () => ({
  __esModule: true,
  /** Minimal UnlinkPhraseConfirm stub exposing the confirm container the toolbar tests assert on. */
  default: () => <div data-testid="unlink-confirm" />,
}));

/** Pre-built Book with no segments. */
const GEN_EMPTY_BOOK: Book = { ...EMPTY_GEN_BOOK };

/**
 * Builds a GEN book with `count` single-token verses in chapter 1. Used to exercise the segment
 * window's recenter fade, which only triggers when the new active verse is outside the rendered
 * window — impossible with the small fixtures above.
 */
function makeLargeBook(count: number): Book {
  const segments: Segment[] = [];
  for (let v = 1; v <= count; v += 1) {
    segments.push({
      id: `GEN 1:${v}`,
      startRef: { book: 'GEN', chapter: 1, verse: v },
      endRef: { book: 'GEN', chapter: 1, verse: v },
      baselineText: 'word',
      tokens: [makeWordToken(`GEN 1:${v}:0`, 'word')],
      verseStarts: [{ charStart: 0, number: String(v), chapter: 1 }],
    });
  }
  return { ...EMPTY_GEN_BOOK, segments };
}

/** How a page failed, for segments that a test's pages report as failed. */
const FAILED: PageFailure = { isRetrying: false };

/** Book with two segments in GEN 1. */
const GEN_1_MULTI_BOOK: Book = {
  ...EMPTY_GEN_BOOK,
  segments: [
    makeSegment('GEN 1:1', 'In the beginning.', [makeWordToken('GEN 1:1:0', 'In')]),
    makeSegment('GEN 1:2', 'And the earth.', [makeWordToken('GEN 1:2:0', 'And')]),
  ],
};

/**
 * GEN book with a token-less (empty) verse marker between two token-bearing verses. A merge into an
 * empty predecessor cannot take effect (the empty verse forces its own segment boundary), so the
 * list must offer no merge button for the segment after the empty one.
 */
const GEN_1_EMPTY_MIDDLE_BOOK: Book = {
  ...EMPTY_GEN_BOOK,
  segments: [
    makeSegment('GEN 1:1', 'Alpha.', [makeWordToken('GEN 1:1:0', 'Alpha')]),
    makeSegment('GEN 1:2', '', []),
    makeSegment('GEN 1:3', 'Gamma.', [makeWordToken('GEN 1:3:0', 'Gamma')]),
  ],
};

/** GEN book with a section heading between two verses. */
const GEN_1_MID_HEADING_BOOK = makeVerseBook([
  { sid: 'GEN 1:1', text: 'Alpha.' },
  { heading: 's1', verseId: 'GEN 1:1', text: 'The Heading' },
  { sid: 'GEN 1:2', text: 'Gamma.' },
]);

/**
 * Two-chapter GEN book: chapter 1 has verses 1-2, chapter 2 has verses 1-2. Exercises the
 * focus-reseed guard against a host click echoed back at chapter granularity.
 */
/** Builds a single-chapter book with enough segments that the window mounts only part of it. */
function makeManySegmentBook(count: number): Book {
  return {
    ...EMPTY_GEN_BOOK,
    segments: Array.from({ length: count }, (_unused, i) =>
      makeSegment(`GEN 1:${i + 1}`, 'Word.', [makeWordToken(`GEN 1:${i + 1}:0`, 'Word')]),
    ),
  };
}

const GEN_TWO_CHAPTER_BOOK: Book = {
  ...EMPTY_GEN_BOOK,
  segments: [1, 2].flatMap((chapter) =>
    [1, 2].map((verse) =>
      makeSegment(`GEN ${chapter}:${verse}`, 'Word.', [
        makeWordToken(`GEN ${chapter}:${verse}:0`, 'Word'),
      ]),
    ),
  ),
};

/**
 * GEN book whose verse 1 has two word tokens (so it can be split into portions "1a"/"1b") and verse
 * 2 one word. The default one-segment-per-verse form; {@link GEN_V1_SPLIT_BOOK} is its split
 * counterpart.
 */
const GEN_SPLITTABLE_V1_BOOK: Book = {
  ...EMPTY_GEN_BOOK,
  segments: [
    makeSegment('GEN 1:1', 'In beginning.', [
      makeWordToken('GEN 1:1:0', 'In'),
      makeWordToken('GEN 1:1:3', 'beginning', 3),
    ]),
    makeSegment('GEN 1:2', 'And the earth.', [makeWordToken('GEN 1:2:0', 'And')]),
  ],
};

/**
 * {@link GEN_SPLITTABLE_V1_BOOK} with verse 1 split before its second word, so verse 1 becomes two
 * portions ("1a" = segment `GEN 1:1` holding `GEN 1:1:0`; "1b" = segment `GEN 1:1:3` holding `GEN
 * 1:1:3`). Both portions' verse ranges contain verse 1, so a verse-1 navigation resolves to the
 * first portion.
 */
const GEN_V1_SPLIT_BOOK: Book = resegmentBook(GEN_SPLITTABLE_V1_BOOK, {
  removedVerseStarts: [],
  addedStarts: [{ tokenRef: 'GEN 1:1:3', surfaceText: 'beginning' }],
});

/** GEN book whose chapter 1 opens with a verse-0 superscription segment before verse 1. */
const GEN_SUPERSCRIPTION_BOOK: Book = {
  ...EMPTY_GEN_BOOK,
  segments: [
    makeSegment('GEN 1:0', 'A song.', [makeWordToken('GEN 1:0:0', 'A')]),
    makeSegment('GEN 1:1', 'In the beginning.', [makeWordToken('GEN 1:1:0', 'In')]),
  ],
};

/**
 * Wraps an `<Interlinearizer>` element in an {@link InterlinearNavProvider} so the component's
 * `useInterlinearNav` call resolves. `Interlinearizer` writes the reference through the context's
 * `navigate` (which calls the scroll-group hook's setter), so navigation assertions hang off the
 * `navigate` spy supplied here. The reference the provider itself adopts stays put unless a
 * `scrRef` is supplied — behavior keyed on the context's own reference needs one that moves across
 * renders.
 */
function withNav(
  ui: ReactNode,
  navigate: (r: SerializedVerseRef) => void = () => {},
  scrRef: SerializedVerseRef = defaultScrRef,
): ReactNode {
  const scrollGroupHook = (): ScrollGroupTuple => [
    scrRef,
    navigate,
    undefined,
    () => {},
    undefined,
  ];
  return (
    <InterlinearNavProvider useWebViewScrollGroupScrRef={scrollGroupHook}>
      {ui}
    </InterlinearNavProvider>
  );
}

/**
 * Renders an Interlinearizer component with sensible defaults, allowing individual props to be
 * overridden per test. Wrapped in an {@link InterlinearNavProvider} via {@link withNav}; `navigate`
 * is the spy that captures references the component writes through the context.
 */
function renderInterlinearizer({
  book = GEN_1_1_BOOK,
  pages = segmentPagesOf(book),
  continuousScroll = false,
  scrRef = defaultScrRef,
  navigate = () => {},
  showMorphology = false,
  showFreeTranslation = false,
  segmentationDispatch,
  formerBoundaries,
  unmergeableStarts,
  textDirection,
  onOpenWordIn,
}: {
  book?: Book;
  pages?: SegmentPages;
  continuousScroll?: boolean;
  scrRef?: SerializedVerseRef;
  navigate?: (r: SerializedVerseRef) => void;
  showMorphology?: boolean;
  showFreeTranslation?: boolean;
  segmentationDispatch?: SegmentationDispatch;
  formerBoundaries?: ReadonlyMap<string, string>;
  unmergeableStarts?: ReadonlySet<string>;
  textDirection?: TextDirection;
  onOpenWordIn?: OpenWordIn;
} = {}) {
  const view = (
    <Interlinearizer
      onOpenWordIn={onOpenWordIn}
      pages={pages}
      continuousScroll={continuousScroll}
      segmentationDispatch={segmentationDispatch}
      formerBoundaries={formerBoundaries}
      unmergeableStarts={unmergeableStarts}
      scrRef={scrRef}
      phraseMode={{ kind: 'view' }}
      setPhraseMode={() => {}}
      viewOptions={{
        ...allFalseViewOptions,
        showMorphology,
        showFreeTranslation,
      }}
    />
  );
  return render(
    withNav(
      textDirection === undefined ? (
        view
      ) : (
        <TextDirectionProvider value={textDirection}>{view}</TextDirectionProvider>
      ),
      navigate,
    ),
  );
}

beforeEach(() => {
  // jsdom does not implement scrollIntoView; stub it globally so components that call it don't throw.
  Element.prototype.scrollIntoView = jest.fn();
  // The phrase-link map is a plain Map (not a jest mock), so resetMocks does not clear it.
  mockPhraseLinkById.clear();
  mockStaleBySegment.clear();
  mockOrphanedAfter.clear();
  mockOrphanedAhead.length = 0;
  mockApprovedSegments.clear();
  capturedSegmentation = undefined;
  mockReadOnly = false;
  // The merge control's label comes from a localized string.
  mockKeyAsValueLocalizedStrings();
});

/** A windowed book whose segment GEN 1:190 falls below the window. */
const STALE_BELOW_WINDOW = {
  book: makeManySegmentBook(200),
  scrRef: { book: 'GEN', chapterNum: 1, verseNum: 100 },
  continuousScroll: false,
  showFreeTranslation: true,
};

/** Renders the Interlinearizer and reads its trailing spacer's height, unmounting it again. */
function trailingSpacerPx(options: Parameters<typeof renderInterlinearizer>[0]): number {
  const { container, unmount } = renderInterlinearizer(options);
  const spacer = container.querySelector('[data-trailing-spacer]');
  if (!(spacer instanceof HTMLElement)) throw new Error('trailing spacer not found');
  const height = Number.parseFloat(spacer.style.height);
  unmount();
  return height;
}

describe('Interlinearizer', () => {
  beforeEach(() => {
    capturedContinuousViewProps = undefined;
    capturedSegmentViewPropsList = [];
  });

  it('renders a SegmentView when the tokenized book has a segment for the current reference', () => {
    renderInterlinearizer();

    expect(screen.getAllByTestId('segment-view')).toHaveLength(1);
  });

  it('lays the segments out left to right outside a direction provider', () => {
    renderInterlinearizer();

    expect(screen.getByTestId('segment-view').closest('[dir]')).toHaveAttribute('dir', 'ltr');
  });

  it('lays the segments out right to left for RTL source text', () => {
    renderInterlinearizer({ textDirection: 'rtl' });

    expect(screen.getByTestId('segment-view').closest('[dir]')).toHaveAttribute('dir', 'rtl');
  });

  it('shows a no-verse message when the tokenized book has no segments at all', () => {
    renderInterlinearizer({ book: GEN_EMPTY_BOOK });

    expect(screen.getByText('%interlinearizer_segmentList_noVerseData%')).toBeInTheDocument();
  });

  it('passes per-verse-start superscript labels to the segment views', () => {
    renderInterlinearizer({ book: GEN_1_MULTI_BOOK });

    // Verse 1 opens the book's first chapter, so its superscript is chapter-qualified; verse 2 is
    // a bare number.
    expect(capturedSegmentViewPropsList[0].verseStartLabels).toEqual(['1:1']);
    expect(capturedSegmentViewPropsList[1].verseStartLabels).toEqual(['2']);
  });

  it('passes a superscript label for every absorbed verse start of a merged segment', () => {
    const merged = resegmentBook(GEN_1_MULTI_BOOK, {
      removedVerseStarts: ['GEN 1:2:0'],
      addedStarts: [],
    });
    renderInterlinearizer({ book: merged });

    expect(screen.getAllByTestId('segment-view')).toHaveLength(1);
    // The merged segment absorbs verses 1 and 2; verse 1 opens the chapter so it is qualified.
    expect(capturedSegmentViewPropsList[0].verseStartLabels).toEqual(['1:1', '2']);
  });

  it('passes each segment its bare verse gutter label', () => {
    renderInterlinearizer({ book: GEN_1_MULTI_BOOK });

    expect(capturedSegmentViewPropsList[0].gutterLabel).toBe('1');
    expect(capturedSegmentViewPropsList[1].gutterLabel).toBe('2');
  });

  it('passes a merged segment its covered-verse range gutter label', () => {
    const merged = resegmentBook(GEN_1_MULTI_BOOK, {
      removedVerseStarts: ['GEN 1:2:0'],
      addedStarts: [],
    });
    renderInterlinearizer({ book: merged });

    // The merged segment covers verses 1 and 2, so its gutter label is the range 1–2.
    expect(capturedSegmentViewPropsList[0].gutterLabel).toBe('1–2');
  });

  it('renders a SegmentView for every segment in the current chapter', () => {
    renderInterlinearizer({ book: GEN_1_MULTI_BOOK });

    expect(screen.getAllByTestId('segment-view')).toHaveLength(2);
    expect(capturedSegmentViewPropsList[0].segment.id).toBe('GEN 1:1');
    expect(capturedSegmentViewPropsList[1].segment.id).toBe('GEN 1:2');
  });

  it('passes isActive=true only to the segment matching the current verse', () => {
    renderInterlinearizer({ book: GEN_1_MULTI_BOOK });

    // defaultScrRef is GEN 1:1
    expect(capturedSegmentViewPropsList[0].isActive).toBe(true);
    expect(capturedSegmentViewPropsList[1].isActive).toBeFalsy();
  });

  it('renders all segments when the reference names a verse absent from the data', () => {
    const missingVerseRef: SerializedVerseRef = { book: 'GEN', chapterNum: 1, verseNum: 99 };
    renderInterlinearizer({ book: GEN_1_MULTI_BOOK, scrRef: missingVerseRef });

    expect(screen.getAllByTestId('segment-view')).toHaveLength(2);
  });

  it('calls navigate with the segment ref when a segment fires onSelect', () => {
    const mockNavigate = jest.fn();
    renderInterlinearizer({ book: GEN_1_MULTI_BOOK, navigate: mockNavigate });

    capturedSegmentViewPropsList[1].onSelect?.({ book: 'GEN', chapter: 1, verse: 2 });

    expect(mockNavigate).toHaveBeenCalledWith({ book: 'GEN', chapterNum: 1, verseNum: 2 });
  });

  it('keeps the active verse as chips before any segment has hydrated', () => {
    // Hydration fills the viewport over later frames; the active verse is exempt from that pacing
    // because it holds the focused gloss input.
    renderInterlinearizer({
      book: GEN_1_MULTI_BOOK,
      scrRef: { book: 'GEN', chapterNum: 1, verseNum: 2 },
      continuousScroll: false,
    });

    const active = capturedSegmentViewPropsList.filter((p) => p.isActive);
    expect(active.length).toBeGreaterThan(0);
    active.forEach((p) => expect(p.displayMode).toBe('token-chip'));
  });

  it('stands in with plain text for a segment whose chips have not hydrated yet', () => {
    renderInterlinearizer({
      book: GEN_1_MULTI_BOOK,
      scrRef: { book: 'GEN', chapterNum: 1, verseNum: 2 },
      continuousScroll: false,
    });

    const inactive = capturedSegmentViewPropsList.filter((p) => !p.isActive);
    expect(inactive.length).toBeGreaterThan(0);
    inactive.forEach((p) => expect(p.displayMode).toBe('baseline-text'));
  });

  it('withholds the focused token from a segment waiting for its chips', () => {
    // An unhydrated segment's plain text is a stand-in, so it draws no focused word.
    // Real animation frames keep hydration, which steps once a frame, from running in this
    // synchronous test, so every segment but the active one keeps its stand-in.
    jest.useFakeTimers({ doNotFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    try {
      const { rerender } = renderInterlinearizer({
        book: GEN_1_MULTI_BOOK,
        continuousScroll: true,
      });
      if (!capturedContinuousViewProps)
        throw new Error('Expected ContinuousView to have been rendered');
      const { onFocusedTokenRefChange } = capturedContinuousViewProps;
      act(() => {
        onFocusedTokenRefChange('GEN 1:2:0');
      });

      rerender(
        withNav(
          <Interlinearizer
            pages={segmentPagesOf(GEN_1_MULTI_BOOK)}
            continuousScroll={false}
            scrRef={{ book: 'GEN', chapterNum: 1, verseNum: 2 }}
            phraseMode={{ kind: 'view' }}
            setPhraseMode={() => {}}
            viewOptions={{ ...allFalseViewOptions }}
          />,
        ),
      );
      capturedSegmentViewPropsList = [];
      act(() => jest.advanceTimersByTime(RECENTER_FADE_MS));

      const waiting = capturedSegmentViewPropsList.filter((p) => p.displayMode === 'baseline-text');
      expect(waiting.length).toBeGreaterThan(0);
      waiting.forEach((p) => expect(p.focusedTokenRef).toBeUndefined());
    } finally {
      jest.useRealTimers();
    }
  });

  it('passes the strip-focused token to its plain-text segment when continuousScroll is true', () => {
    renderInterlinearizer({ book: GEN_SUPERSCRIPTION_BOOK, continuousScroll: true });

    if (!capturedContinuousViewProps)
      throw new Error('Expected ContinuousView to have been rendered');
    const { onFocusedTokenRefChange } = capturedContinuousViewProps;
    act(() => {
      onFocusedTokenRefChange('GEN 1:0:0');
    });

    const focused = capturedSegmentViewPropsList.findLast((p) => p.segment.id === 'GEN 1:0');
    expect(focused?.focusedTokenRef).toBe('GEN 1:0:0');
  });

  it('passes displayMode="baseline-text" to all SegmentViews when continuousScroll is true', () => {
    renderInterlinearizer({ book: GEN_1_MULTI_BOOK, continuousScroll: true });

    capturedSegmentViewPropsList.forEach((p) => expect(p.displayMode).toBe('baseline-text'));
  });

  it('renders ContinuousView when continuousScroll is true', () => {
    renderInterlinearizer({ continuousScroll: true });

    expect(screen.getByTestId('continuous-view')).toBeInTheDocument();
  });

  it('does not render ContinuousView when continuousScroll is false', () => {
    renderInterlinearizer({ continuousScroll: false });

    expect(screen.queryByTestId('continuous-view')).not.toBeInTheDocument();
  });

  it('renders ContinuousView above the chapter segment rows when both are present', () => {
    const { container } = renderInterlinearizer({
      book: GEN_1_MULTI_BOOK,
      continuousScroll: true,
    });

    const continuousView = screen.getByTestId('continuous-view');
    const allElements = Array.from(
      container.querySelectorAll('[data-testid="continuous-view"], [data-testid="segment-view"]'),
    );
    expect(allElements[0]).toBe(continuousView);
  });

  it('calls navigate with the segment ref when a token is clicked', () => {
    const mockNavigate = jest.fn();
    renderInterlinearizer({
      book: GEN_1_MULTI_BOOK,
      navigate: mockNavigate,
    });

    act(() => {
      capturedSegmentViewPropsList[1].onSelect?.(
        { book: 'GEN', chapter: 1, verse: 2 },
        'GEN 1:2:0',
      );
    });

    expect(mockNavigate).toHaveBeenCalledWith({ book: 'GEN', chapterNum: 1, verseNum: 2 });
  });

  it('writes a verse-0 reference to the host when a verse-0 token is selected', () => {
    // Selecting a superscription token navigates the host to verse 0 like any other verse. Default
    // scrRef is GEN 1:1, so this is a real verse change.
    const mockNavigate = jest.fn();
    renderInterlinearizer({ book: GEN_SUPERSCRIPTION_BOOK, navigate: mockNavigate });

    act(() => {
      capturedSegmentViewPropsList[0].onSelect?.(
        { book: 'GEN', chapter: 1, verse: 0 },
        'GEN 1:0:0',
      );
    });

    expect(mockNavigate).toHaveBeenCalledWith({ book: 'GEN', chapterNum: 1, verseNum: 0 });
  });

  it('writes a verse-0 reference to the host when a verse-0 token is focused from the strip', () => {
    const mockNavigate = jest.fn();
    renderInterlinearizer({
      book: GEN_SUPERSCRIPTION_BOOK,
      continuousScroll: true,
      navigate: mockNavigate,
    });

    if (!capturedContinuousViewProps)
      throw new Error('Expected ContinuousView to have been rendered');
    const { onFocusedTokenRefChange } = capturedContinuousViewProps;

    act(() => {
      onFocusedTokenRefChange('GEN 1:0:0');
    });

    expect(mockNavigate).toHaveBeenCalledWith({ book: 'GEN', chapterNum: 1, verseNum: 0 });
    expect(capturedContinuousViewProps.focusedTokenRef).toBe('GEN 1:0:0');
  });

  it('moves the active-segment highlight to a verse-0 segment when its token is focused', () => {
    renderInterlinearizer({
      book: GEN_SUPERSCRIPTION_BOOK,
      scrRef: { book: 'GEN', chapterNum: 1, verseNum: 1 },
    });

    // Active verse (1) is highlighted; the verse-0 superscription is not, yet.
    const before = Object.fromEntries(
      capturedSegmentViewPropsList.map((p) => [p.segment.id, p.isActive]),
    );
    expect(before['GEN 1:0']).toBeFalsy();
    expect(before['GEN 1:1']).toBe(true);

    const { onSelect } = capturedSegmentViewPropsList[0];
    capturedSegmentViewPropsList = [];
    act(() => {
      onSelect({ book: 'GEN', chapter: 1, verse: 0 }, 'GEN 1:0:0');
    });

    // Focusing the superscription's token moves the active highlight onto its segment.
    const after = Object.fromEntries(
      capturedSegmentViewPropsList.map((p) => [p.segment.id, p.isActive]),
    );
    expect(after['GEN 1:0']).toBe(true);
    expect(after['GEN 1:1']).toBeFalsy();
  });

  it('passes the clicked token through to ContinuousView as focusedTokenRef', () => {
    jest.useFakeTimers();
    try {
      // Render in token-chip mode first so onSelect is available on SegmentView props.
      const { rerender } = renderInterlinearizer({
        book: GEN_1_MULTI_BOOK,
        continuousScroll: false,
      });

      const { onSelect } = capturedSegmentViewPropsList[1];
      if (typeof onSelect !== 'function') throw new Error('Expected onSelect to be a function');

      act(() => {
        onSelect({ book: 'GEN', chapter: 1, verse: 2 }, 'GEN 1:2:0');
      });

      // Switch to continuous-scroll mode so ContinuousView is rendered and its props captured. The
      // strip mount is gated behind the recenter fade, so advance past it.
      capturedSegmentViewPropsList = [];
      rerender(
        withNav(
          <Interlinearizer
            pages={segmentPagesOf(GEN_1_MULTI_BOOK)}
            continuousScroll
            scrRef={{ book: 'GEN', chapterNum: 1, verseNum: 2 }}
            phraseMode={{ kind: 'view' }}
            setPhraseMode={() => {}}
            viewOptions={{ ...allFalseViewOptions }}
          />,
        ),
      );
      act(() => jest.advanceTimersByTime(RECENTER_FADE_MS));

      if (!capturedContinuousViewProps)
        throw new Error('Expected ContinuousView to have been rendered');
      expect(capturedContinuousViewProps.focusedTokenRef).toBe('GEN 1:2:0');
    } finally {
      jest.useRealTimers();
    }
  });

  it('updates scrRef when ContinuousView reports focus moving into a different verse', () => {
    const mockNavigate = jest.fn();
    renderInterlinearizer({
      book: GEN_1_MULTI_BOOK,
      continuousScroll: true,
      navigate: mockNavigate,
    });

    if (!capturedContinuousViewProps)
      throw new Error('Expected ContinuousView to have been rendered');
    const { onFocusedTokenRefChange } = capturedContinuousViewProps;

    act(() => {
      // GEN 1:2:0 belongs to verse 2, which differs from the current scrRef (verse 1).
      onFocusedTokenRefChange('GEN 1:2:0');
    });

    expect(mockNavigate).toHaveBeenCalledWith({ book: 'GEN', chapterNum: 1, verseNum: 2 });
  });

  it('does not echo scrRef when the focused token belongs to a different book than scrRef', () => {
    // During an external book change scrRef names the new book before its data loads, so the
    // mounted book (and its focused token) still belong to the previous book. Here the mounted book
    // is GEN but scrRef names EXO, so a GEN focus move must not echo back as scrRef.
    const mockNavigate = jest.fn();
    renderInterlinearizer({
      book: GEN_1_MULTI_BOOK,
      continuousScroll: true,
      scrRef: { book: 'EXO', chapterNum: 1, verseNum: 1 },
      navigate: mockNavigate,
    });

    if (!capturedContinuousViewProps)
      throw new Error('Expected ContinuousView to have been rendered');
    mockNavigate.mockClear();
    const { onFocusedTokenRefChange } = capturedContinuousViewProps;

    act(() => {
      // GEN 1:2:0 is in book GEN, which differs from the current scrRef's book (EXO).
      onFocusedTokenRefChange('GEN 1:2:0');
    });

    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('does not update scrRef when ContinuousView focus stays within the current verse', () => {
    const mockNavigate = jest.fn();
    renderInterlinearizer({
      book: GEN_1_MULTI_BOOK,
      continuousScroll: true,
      scrRef: { book: 'GEN', chapterNum: 1, verseNum: 1 },
      navigate: mockNavigate,
    });

    if (!capturedContinuousViewProps)
      throw new Error('Expected ContinuousView to have been rendered');
    mockNavigate.mockClear();
    const { onFocusedTokenRefChange } = capturedContinuousViewProps;

    act(() => {
      onFocusedTokenRefChange('GEN 1:1:0');
    });

    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('carries the strip focus into segment view when switching off continuousScroll', () => {
    jest.useFakeTimers();
    try {
      const { rerender } = renderInterlinearizer({
        book: GEN_1_MULTI_BOOK,
        continuousScroll: true,
      });

      if (!capturedContinuousViewProps)
        throw new Error('Expected ContinuousView to have been rendered');
      const { onFocusedTokenRefChange } = capturedContinuousViewProps;

      act(() => {
        onFocusedTokenRefChange('GEN 1:2:0');
      });

      // Switch to segment view — Interlinearizer should carry the strip focus over. The display mode
      // is gated behind the recenter fade, so advance past it for the segments to render in
      // token-chip mode with the focus applied.
      capturedSegmentViewPropsList = [];
      rerender(
        withNav(
          <Interlinearizer
            pages={segmentPagesOf(GEN_1_MULTI_BOOK)}
            continuousScroll={false}
            scrRef={{ book: 'GEN', chapterNum: 1, verseNum: 2 }}
            phraseMode={{ kind: 'view' }}
            setPhraseMode={() => {}}
            viewOptions={{ ...allFalseViewOptions }}
          />,
        ),
      );
      act(() => jest.advanceTimersByTime(RECENTER_FADE_MS));

      const focused = capturedSegmentViewPropsList.find((p) => p.focusedTokenRef === 'GEN 1:2:0');
      expect(focused).toBeDefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it('falls back to the active-verse first word when switching off continuousScroll with no strip position', () => {
    jest.useFakeTimers();
    try {
      // Start in continuous mode without ContinuousView ever reporting a strip position.
      const { rerender } = renderInterlinearizer({
        book: GEN_1_MULTI_BOOK,
        continuousScroll: true,
        scrRef: { book: 'GEN', chapterNum: 1, verseNum: 1 },
      });

      // Switch to segment view without any strip position having been reported.
      capturedSegmentViewPropsList = [];
      rerender(
        withNav(
          <Interlinearizer
            pages={segmentPagesOf(GEN_1_MULTI_BOOK)}
            continuousScroll={false}
            scrRef={{ book: 'GEN', chapterNum: 1, verseNum: 1 }}
            phraseMode={{ kind: 'view' }}
            setPhraseMode={() => {}}
            viewOptions={{ ...allFalseViewOptions }}
          />,
        ),
      );
      act(() => jest.advanceTimersByTime(RECENTER_FADE_MS));

      // The fallback focuses the first word of GEN 1:1 ('GEN 1:1:0').
      const focused = capturedSegmentViewPropsList.find((p) => p.focusedTokenRef === 'GEN 1:1:0');
      expect(focused).toBeDefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it('preserves an existing focusedTokenRef when switching off continuousScroll with no strip position', () => {
    // Start in segment mode and focus a specific token.
    const { rerender } = renderInterlinearizer({
      book: GEN_1_MULTI_BOOK,
      continuousScroll: false,
    });

    // Click a token to set focusedTokenRef to 'GEN 1:2:0'.
    const { onSelect } = capturedSegmentViewPropsList[1];
    if (typeof onSelect !== 'function') throw new Error('Expected onSelect to be a function');
    act(() => {
      onSelect({ book: 'GEN', chapter: 1, verse: 2 }, 'GEN 1:2:0');
    });

    // Switch to continuous mode (without strip reporting any position).
    capturedSegmentViewPropsList = [];
    rerender(
      withNav(
        <Interlinearizer
          pages={segmentPagesOf(GEN_1_MULTI_BOOK)}
          continuousScroll
          scrRef={defaultScrRef}
          phraseMode={{ kind: 'view' }}
          setPhraseMode={() => {}}
          viewOptions={{ ...allFalseViewOptions }}
        />,
      ),
    );

    // Switch back to segment mode — existing focusedTokenRef should be preserved.
    capturedSegmentViewPropsList = [];
    rerender(
      withNav(
        <Interlinearizer
          pages={segmentPagesOf(GEN_1_MULTI_BOOK)}
          continuousScroll={false}
          scrRef={defaultScrRef}
          phraseMode={{ kind: 'view' }}
          setPhraseMode={() => {}}
          viewOptions={{ ...allFalseViewOptions }}
        />,
      ),
    );

    // 'GEN 1:2:0' was already focused, so the fallback must not overwrite it.
    const stillFocused = capturedSegmentViewPropsList.find(
      (p) => p.focusedTokenRef === 'GEN 1:2:0',
    );
    expect(stillFocused).toBeDefined();
  });

  it('keeps the clicked token focused when the host echoes the click back as the clicked verse', () => {
    // Active verse starts at GEN 1:1. Click a token in a later chapter/verse (GEN 2:2), setting
    // focus to 'GEN 2:2:0'; the host then echoes the navigation back as the clicked verse (GEN 2:2).
    // The reseed guard must see focus already in the active verse and leave the clicked token alone.
    const { rerender } = renderInterlinearizer({
      book: GEN_TWO_CHAPTER_BOOK,
      continuousScroll: false,
    });

    const clicked = capturedSegmentViewPropsList.find((p) => p.segment.id === 'GEN 2:2');
    if (!clicked || typeof clicked.onSelect !== 'function') {
      throw new Error('Expected an onSelect for the GEN 2:2 segment');
    }
    act(() => {
      clicked.onSelect?.({ book: 'GEN', chapter: 2, verse: 2 }, 'GEN 2:2:0');
    });

    // Host delivers the echo of the actual clicked verse.
    capturedSegmentViewPropsList = [];
    rerender(
      withNav(
        <Interlinearizer
          pages={segmentPagesOf(GEN_TWO_CHAPTER_BOOK)}
          continuousScroll={false}
          scrRef={{ book: 'GEN', chapterNum: 2, verseNum: 2 }}
          phraseMode={{ kind: 'view' }}
          setPhraseMode={() => {}}
          viewOptions={{ ...allFalseViewOptions }}
        />,
      ),
    );

    // Focus must remain on the deliberately clicked token.
    const stillFocused = capturedSegmentViewPropsList.find(
      (p) => p.focusedTokenRef === 'GEN 2:2:0',
    );
    expect(stillFocused).toBeDefined();
  });

  it('reseeds focus to the first word of the active verse on an external within-chapter jump', () => {
    // A genuine external jump within a chapter (GEN 2:1 → GEN 2:2) must move focus to the newly-named
    // verse's first word. The segment view's focus highlight lags through the recenter fade, so
    // advance past it.
    jest.useFakeTimers();
    try {
      const { rerender } = renderInterlinearizer({
        book: GEN_TWO_CHAPTER_BOOK,
        scrRef: { book: 'GEN', chapterNum: 2, verseNum: 1 },
        continuousScroll: false,
      });

      capturedSegmentViewPropsList = [];
      rerender(
        withNav(
          <Interlinearizer
            pages={segmentPagesOf(GEN_TWO_CHAPTER_BOOK)}
            continuousScroll={false}
            scrRef={{ book: 'GEN', chapterNum: 2, verseNum: 2 }}
            phraseMode={{ kind: 'view' }}
            setPhraseMode={() => {}}
            viewOptions={{ ...allFalseViewOptions }}
          />,
        ),
      );
      act(() => jest.advanceTimersByTime(RECENTER_FADE_MS));

      const reseeded = capturedSegmentViewPropsList.find((p) => p.focusedTokenRef === 'GEN 2:2:0');
      expect(reseeded).toBeDefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps focus on a clicked non-first portion of a split verse', () => {
    // Verse 1 is split into portions "1a" (GEN 1:1) and "1b" (GEN 1:1:3). Focus starts on verse 2.
    // Clicking a token in "1b" sets focus to 'GEN 1:1:3' and navigates to verse 1; the host echoes
    // verse 1 back, firing the reseed effect. Its guard must recognize the focused token already
    // sits in a segment containing verse 1 and leave it alone, not reseed to portion "1a".
    const { rerender } = render(
      withNav(
        <Interlinearizer
          pages={segmentPagesOf(GEN_V1_SPLIT_BOOK)}
          continuousScroll={false}
          scrRef={{ book: 'GEN', chapterNum: 1, verseNum: 2 }}
          phraseMode={{ kind: 'view' }}
          setPhraseMode={() => {}}
          viewOptions={{ ...allFalseViewOptions }}
        />,
      ),
    );

    const secondPortion = capturedSegmentViewPropsList.find((p) => p.segment.id === 'GEN 1:1:3');
    if (!secondPortion || typeof secondPortion.onSelect !== 'function') {
      throw new Error('Expected an onSelect for the "1b" split portion (GEN 1:1:3)');
    }
    act(() => {
      secondPortion.onSelect?.({ book: 'GEN', chapter: 1, verse: 1 }, 'GEN 1:1:3');
    });

    // Host delivers the echo of the clicked verse (verse 1).
    capturedSegmentViewPropsList = [];
    rerender(
      withNav(
        <Interlinearizer
          pages={segmentPagesOf(GEN_V1_SPLIT_BOOK)}
          continuousScroll={false}
          scrRef={{ book: 'GEN', chapterNum: 1, verseNum: 1 }}
          phraseMode={{ kind: 'view' }}
          setPhraseMode={() => {}}
          viewOptions={{ ...allFalseViewOptions }}
        />,
      ),
    );

    // Focus stays on the deliberately clicked "1b" token, not reseeded to "1a"'s first word.
    const stillFocused = capturedSegmentViewPropsList.find(
      (p) => p.focusedTokenRef === 'GEN 1:1:3',
    );
    expect(stillFocused).toBeDefined();
    const reseededToFirstPortion = capturedSegmentViewPropsList.find(
      (p) => p.focusedTokenRef === 'GEN 1:1:0',
    );
    expect(reseededToFirstPortion).toBeUndefined();
  });

  it('shows no focused word in a read-only analysis but keeps the active segment', () => {
    mockReadOnly = true;
    renderInterlinearizer({
      book: GEN_1_MULTI_BOOK,
      scrRef: { book: 'GEN', chapterNum: 1, verseNum: 1 },
    });
    const second = capturedSegmentViewPropsList.find((p) => p.segment.id === 'GEN 1:2');
    if (!second?.onSelect) throw new Error('Expected an onSelect for GEN 1:2');

    capturedSegmentViewPropsList = [];
    act(() => {
      second.onSelect?.({ book: 'GEN', chapter: 1, verse: 2 }, 'GEN 1:2:0');
    });

    expect(capturedSegmentViewPropsList.length).toBeGreaterThan(0);
    capturedSegmentViewPropsList.forEach((p) => expect(p.focusedTokenRef).toBeUndefined());
    const active = capturedSegmentViewPropsList.filter((p) => p.isActive);
    expect(active.at(-1)?.segment.id).toBe('GEN 1:2');
  });

  it('reseeds focus out of a split portion on an external jump to a verse it does not contain', () => {
    // Focus sits in portion "1b" (GEN 1:1:3), which contains verse 1 but not verse 2. A genuine
    // external jump to verse 2 lands outside the focused token's segment, so the containment guard
    // lets the reseed run and moves focus to verse 2's first word. The segment view's focus highlight
    // lags through the recenter fade, so advance past it.
    jest.useFakeTimers();
    try {
      const { rerender } = render(
        withNav(
          <Interlinearizer
            pages={segmentPagesOf(GEN_V1_SPLIT_BOOK)}
            continuousScroll={false}
            scrRef={{ book: 'GEN', chapterNum: 1, verseNum: 1 }}
            phraseMode={{ kind: 'view' }}
            setPhraseMode={() => {}}
            viewOptions={{ ...allFalseViewOptions }}
          />,
        ),
      );

      // Focus the second portion so focus sits off the verse's first word.
      const secondPortion = capturedSegmentViewPropsList.find((p) => p.segment.id === 'GEN 1:1:3');
      if (!secondPortion || typeof secondPortion.onSelect !== 'function') {
        throw new Error('Expected an onSelect for the "1b" split portion (GEN 1:1:3)');
      }
      act(() => {
        secondPortion.onSelect?.({ book: 'GEN', chapter: 1, verse: 1 }, 'GEN 1:1:3');
      });

      // External jump to verse 2 — a verse the focused portion does not contain.
      capturedSegmentViewPropsList = [];
      rerender(
        withNav(
          <Interlinearizer
            pages={segmentPagesOf(GEN_V1_SPLIT_BOOK)}
            continuousScroll={false}
            scrRef={{ book: 'GEN', chapterNum: 1, verseNum: 2 }}
            phraseMode={{ kind: 'view' }}
            setPhraseMode={() => {}}
            viewOptions={{ ...allFalseViewOptions }}
          />,
        ),
      );
      act(() => jest.advanceTimersByTime(RECENTER_FADE_MS));

      const reseeded = capturedSegmentViewPropsList.find((p) => p.focusedTokenRef === 'GEN 1:2:0');
      expect(reseeded).toBeDefined();
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * Stubs the list's scroll position. The pinned-chapter header resolves the segment at the top
   * edge from this offset through the height table, so a test positions the list by scrolling
   * rather than by stubbing each segment's rect.
   *
   * @param offset - Scroll offset in pixels; `0` is the top of the book, and an offset past a
   *   chapter's first segment resolves to that chapter.
   */
  function stubScrollTop(offset: number): void {
    jest.spyOn(HTMLElement.prototype, 'scrollTop', 'get').mockImplementation(function scrollTop(
      this: HTMLElement,
    ) {
      return this.className.includes('overflow-y-auto') ? offset : 0;
    });
  }

  /** Offset far enough into {@link GEN_TWO_CHAPTER_BOOK} to land past its chapter-1 segments. */
  const INTO_CHAPTER_2_PX = 100_000;

  it('pins a book-and-chapter header for the chapter at the top of the list', () => {
    stubScrollTop(0);
    renderInterlinearizer({
      book: GEN_TWO_CHAPTER_BOOK,
      scrRef: { book: 'GEN', chapterNum: 1, verseNum: 1 },
      continuousScroll: false,
    });

    // A single pinned overlay (not a header per chapter) shows the localized book name plus the
    // chapter of the topmost visible segment.
    expect(screen.getByText('Genesis 1')).toBeInTheDocument();
    expect(screen.queryByText('Genesis 2')).not.toBeInTheDocument();
  });

  it('pins the chapter of the top segment even when that chapter starts merged mid-segment', () => {
    // Merge GEN 2:1 into GEN 1:2, so the segment containing chapter 2's first token starts in
    // chapter 1. Scrolling so that merged segment is at the top pins its start chapter (1) — the
    // overlay follows the topmost segment, and a merged chapter start reads as its host's chapter.
    const merged = resegmentBook(GEN_TWO_CHAPTER_BOOK, {
      removedVerseStarts: ['GEN 2:1:0'],
      addedStarts: [],
    });
    stubScrollTop(0);
    renderInterlinearizer({
      book: merged,
      scrRef: { book: 'GEN', chapterNum: 1, verseNum: 1 },
      continuousScroll: false,
    });

    expect(screen.getByText('Genesis 1')).toBeInTheDocument();
  });

  /**
   * Lays out the mounted segments as `heightPx`-tall boxes stacked from the container's top edge,
   * offset upward by `scrolledPastPx`. jsdom performs no layout and reports every rect as zero, so
   * the pinned-chapter reading only consults rects once they carry real geometry; this supplies
   * it.
   */
  function stubSegmentLayout(container: Element, heightPx: number, scrolledPastPx: number): void {
    const scrollContainer = container.querySelector('.tw\\:overflow-y-auto');
    if (!scrollContainer) throw new Error('scroll container not found');
    jest
      .spyOn(scrollContainer, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(0, 0, 500, 500));
    container.querySelectorAll('[data-segment-id]').forEach((el, i) => {
      const top = i * heightPx - scrolledPastPx;
      jest.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, top, 500, heightPx));
    });
  }

  it('pins the chapter of the segment the layout actually puts at the top edge', () => {
    jest.useFakeTimers();
    try {
      // A scroll offset the height table resolves deep into chapter 2, against a layout that still
      // has chapter 1's first segment at the top edge.
      stubScrollTop(INTO_CHAPTER_2_PX);
      const { container } = renderInterlinearizer({
        book: GEN_TWO_CHAPTER_BOOK,
        scrRef: { book: 'GEN', chapterNum: 2, verseNum: 1 },
        continuousScroll: false,
      });

      stubSegmentLayout(container, 100, 0);
      const scrollContainer = container.querySelector('.tw\\:overflow-y-auto');
      if (!scrollContainer) throw new Error('scroll container not found');
      act(() => {
        scrollContainer.dispatchEvent(new Event('scroll'));
        jest.runOnlyPendingTimers();
      });

      expect(screen.getByText('Genesis 1')).toBeInTheDocument();
      expect(screen.queryByText('Genesis 2')).not.toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it('walks down to the top segment when the layout scrolled the table guess above the edge', () => {
    jest.useFakeTimers();
    try {
      // Three 100px segments scrolled past the top edge leave the fourth — a chapter-2 segment —
      // as the first one still reaching it, while the table's offset names the very first segment.
      stubScrollTop(0);
      const { container } = renderInterlinearizer({
        book: GEN_TWO_CHAPTER_BOOK,
        scrRef: { book: 'GEN', chapterNum: 1, verseNum: 1 },
        continuousScroll: false,
      });

      stubSegmentLayout(container, 100, 300);
      const scrollContainer = container.querySelector('.tw\\:overflow-y-auto');
      if (!scrollContainer) throw new Error('scroll container not found');
      act(() => {
        scrollContainer.dispatchEvent(new Event('scroll'));
        jest.runOnlyPendingTimers();
      });

      expect(screen.getByText('Genesis 2')).toBeInTheDocument();
      expect(screen.queryByText('Genesis 1')).not.toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * GEN book with more segments per chapter than the window mounts at once, so a window anchored at
   * chapter 1's start holds only chapter-1 segments.
   */
  const GEN_LONG_TWO_CHAPTER_BOOK: Book = {
    ...EMPTY_GEN_BOOK,
    segments: [1, 2].flatMap((chapter) =>
      Array.from({ length: 40 }, (_, i) => i + 1).map((verse) =>
        makeSegment(`GEN ${chapter}:${verse}`, 'Word.', [
          makeWordToken(`GEN ${chapter}:${verse}:0`, 'Word'),
        ]),
      ),
    ),
  };

  it('pins the top segment chapter when the table guess overshoots the mounted range', () => {
    jest.useFakeTimers();
    try {
      // An offset the height table resolves into chapter 2, against a layout whose mounted
      // chapter-1 boxes all sit at or below the top edge.
      stubScrollTop(INTO_CHAPTER_2_PX);
      const { container } = renderInterlinearizer({
        book: GEN_LONG_TWO_CHAPTER_BOOK,
        scrRef: { book: 'GEN', chapterNum: 1, verseNum: 1 },
        continuousScroll: false,
      });

      stubSegmentLayout(container, 100, 0);
      const scrollContainer = container.querySelector('.tw\\:overflow-y-auto');
      if (!scrollContainer) throw new Error('scroll container not found');
      act(() => {
        scrollContainer.dispatchEvent(new Event('scroll'));
        jest.runOnlyPendingTimers();
      });

      expect(screen.getByText('Genesis 1')).toBeInTheDocument();
      expect(screen.queryByText('Genesis 2')).not.toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it('pins the top segment chapter when the table guess falls below the mounted range', () => {
    jest.useFakeTimers();
    try {
      // An offset the height table resolves to the book's first segment, against a layout scrolled
      // far enough that a chapter-2 segment is the first one reaching the top edge.
      stubScrollTop(0);
      const { container } = renderInterlinearizer({
        book: GEN_TWO_CHAPTER_BOOK,
        scrRef: { book: 'GEN', chapterNum: 2, verseNum: 1 },
        continuousScroll: false,
      });

      stubSegmentLayout(container, 100, 300);
      const scrollContainer = container.querySelector('.tw\\:overflow-y-auto');
      if (!scrollContainer) throw new Error('scroll container not found');
      act(() => {
        scrollContainer.dispatchEvent(new Event('scroll'));
        jest.runOnlyPendingTimers();
      });

      expect(screen.getByText('Genesis 2')).toBeInTheDocument();
      expect(screen.queryByText('Genesis 1')).not.toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it('pins the table guess when the mounted run starts below the top edge', () => {
    jest.useFakeTimers();
    try {
      stubScrollTop(INTO_CHAPTER_2_PX);
      const { container } = renderInterlinearizer({
        book: GEN_LONG_TWO_CHAPTER_BOOK,
        scrRef: { book: 'GEN', chapterNum: 2, verseNum: 30 },
        continuousScroll: false,
      });
      expect(screen.getByText('Genesis 2')).toBeInTheDocument();

      // A drag to the top of the book, read before the window leaves chapter 2: the offset resolves
      // to the book's first segment, and the mounted chapter-2 run sits wholly below the top edge.
      stubScrollTop(0);
      stubSegmentLayout(container, 100, -50);
      const scrollContainer = container.querySelector('.tw\\:overflow-y-auto');
      if (!scrollContainer) throw new Error('scroll container not found');
      act(() => {
        scrollContainer.dispatchEvent(new Event('scroll'));
        jest.runOnlyPendingTimers();
      });

      expect(screen.getByText('Genesis 1')).toBeInTheDocument();
      expect(screen.queryByText('Genesis 2')).not.toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it('pins the table guess when the mounted run ends above the top edge', () => {
    jest.useFakeTimers();
    try {
      stubScrollTop(0);
      const { container } = renderInterlinearizer({
        book: GEN_LONG_TWO_CHAPTER_BOOK,
        scrRef: { book: 'GEN', chapterNum: 1, verseNum: 1 },
        continuousScroll: false,
      });
      expect(screen.getByText('Genesis 1')).toBeInTheDocument();

      // A drag deep into chapter 2, read before the window leaves chapter 1: the mounted chapter-1
      // run sits wholly above the top edge.
      stubScrollTop(INTO_CHAPTER_2_PX);
      stubSegmentLayout(container, 100, INTO_CHAPTER_2_PX);
      const scrollContainer = container.querySelector('.tw\\:overflow-y-auto');
      if (!scrollContainer) throw new Error('scroll container not found');
      act(() => {
        scrollContainer.dispatchEvent(new Event('scroll'));
        jest.runOnlyPendingTimers();
      });

      expect(screen.getByText('Genesis 2')).toBeInTheDocument();
      expect(screen.queryByText('Genesis 1')).not.toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it('re-reads the pinned chapter when the window moves without a scroll event or resize', () => {
    jest.useFakeTimers();
    try {
      stubScrollTop(0);
      const { rerender } = renderInterlinearizer({
        book: GEN_LONG_TWO_CHAPTER_BOOK,
        scrRef: { book: 'GEN', chapterNum: 1, verseNum: 1 },
        continuousScroll: false,
      });
      expect(screen.getByText('Genesis 1')).toBeInTheDocument();

      stubScrollTop(INTO_CHAPTER_2_PX);
      rerender(
        withNav(
          <Interlinearizer
            pages={segmentPagesOf(GEN_LONG_TWO_CHAPTER_BOOK)}
            continuousScroll={false}
            scrRef={{ book: 'GEN', chapterNum: 2, verseNum: 30 }}
            phraseMode={{ kind: 'view' }}
            setPhraseMode={() => {}}
            viewOptions={{ ...allFalseViewOptions }}
          />,
        ),
      );
      act(() => jest.advanceTimersByTime(RECENTER_FADE_MS));

      expect(screen.getByText('Genesis 2')).toBeInTheDocument();
      expect(screen.queryByText('Genesis 1')).not.toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it('re-reads the pinned chapter when a segment at the top edge resizes', () => {
    const originalResizeObserver = global.ResizeObserver;
    resizeObserverInstances.length = 0;
    global.ResizeObserver = TrackingResizeObserver;
    try {
      // An offset inside chapter 1's last segment, as the table predicts it.
      stubScrollTop(150);
      const { container } = renderInterlinearizer({
        book: GEN_TWO_CHAPTER_BOOK,
        scrRef: { book: 'GEN', chapterNum: 1, verseNum: 1 },
        continuousScroll: false,
      });
      expect(screen.getByText('Genesis 1')).toBeInTheDocument();

      // Chapter 1's segments settle shorter than the table predicts, lifting chapter 2's first
      // segment to the top edge while the scroll offset stays put.
      stubSegmentLayout(container, 60, 150);
      const wrapper = container.querySelector('[data-leading-spacer]')?.parentElement;
      if (!wrapper) throw new Error('segment wrapper not found');
      act(() => {
        resizeObserverInstances
          .filter((observer) => observer.targets.includes(wrapper))
          .forEach((observer) => observer.callback([], observer));
      });

      expect(screen.getByText('Genesis 2')).toBeInTheDocument();
      expect(screen.queryByText('Genesis 1')).not.toBeInTheDocument();
    } finally {
      global.ResizeObserver = originalResizeObserver;
    }
  });

  it('pins the later chapter when a later-chapter segment is at the top of the list', () => {
    stubScrollTop(INTO_CHAPTER_2_PX);
    renderInterlinearizer({
      book: GEN_TWO_CHAPTER_BOOK,
      scrRef: { book: 'GEN', chapterNum: 2, verseNum: 1 },
      continuousScroll: false,
    });

    expect(screen.getByText('Genesis 2')).toBeInTheDocument();
    expect(screen.queryByText('Genesis 1')).not.toBeInTheDocument();
  });

  it('updates the pinned chapter on scroll, coalesced to one read per animation frame', () => {
    jest.useFakeTimers();
    try {
      // Mount with chapter 1 at the top.
      stubScrollTop(0);
      const { container } = renderInterlinearizer({
        book: GEN_TWO_CHAPTER_BOOK,
        scrRef: { book: 'GEN', chapterNum: 1, verseNum: 1 },
        continuousScroll: false,
      });
      expect(screen.getByText('Genesis 1')).toBeInTheDocument();

      // Scroll so a chapter-2 segment reaches the top, then fire two scroll events in the same frame.
      // The rAF gate coalesces them into a single read, which settles the header on chapter 2.
      stubScrollTop(INTO_CHAPTER_2_PX);
      const scrollContainer = container.querySelector('.tw\\:overflow-y-auto');
      if (!scrollContainer) throw new Error('scroll container not found');
      act(() => {
        scrollContainer.dispatchEvent(new Event('scroll'));
        scrollContainer.dispatchEvent(new Event('scroll'));
        jest.runOnlyPendingTimers();
      });

      expect(screen.getByText('Genesis 2')).toBeInTheDocument();
      expect(screen.queryByText('Genesis 1')).not.toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it('cancels a scroll-scheduled animation frame when unmounted before it runs', () => {
    jest.useFakeTimers();
    try {
      stubScrollTop(0);
      const { container, unmount } = renderInterlinearizer({
        book: GEN_TWO_CHAPTER_BOOK,
        scrRef: { book: 'GEN', chapterNum: 1, verseNum: 1 },
        continuousScroll: false,
      });

      // Fire a scroll to queue the coalescing rAFs (the chapter tracker's and the re-seat's), then
      // unmount before the frames run. Each effect's cleanup must cancel its own frame. Other
      // cleanups may also cancel frames, so capture the handles the scroll schedules and match them
      // specifically rather than asserting on any call.
      const scrollContainer = container.querySelector('.tw\\:overflow-y-auto');
      if (!scrollContainer) throw new Error('scroll container not found');
      const scheduledHandles: number[] = [];
      const rafSpy = jest.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => {
        const handle = scheduledHandles.length + 1;
        scheduledHandles.push(handle);
        return handle;
      });
      const cancelSpy = jest.spyOn(globalThis, 'cancelAnimationFrame');
      act(() => {
        scrollContainer.dispatchEvent(new Event('scroll'));
      });
      // One frame per scroll-driven reader: the window's re-seat, the pinned-chapter read, and the
      // compensation anchor's deferred re-baseline.
      expect(scheduledHandles).toHaveLength(3);
      act(() => {
        unmount();
      });

      scheduledHandles.forEach((handle) => expect(cancelSpy).toHaveBeenCalledWith(handle));
      rafSpy.mockRestore();
    } finally {
      jest.useRealTimers();
    }
  });

  it('reserves the height of the segments above the mounted window', () => {
    // A book far larger than the mounted window, so segments sit above and below it.
    const book = makeManySegmentBook(200);
    const { container } = renderInterlinearizer({
      book,
      scrRef: { book: 'GEN', chapterNum: 1, verseNum: 100 },
      continuousScroll: false,
    });

    const spacer = container.querySelector('[data-leading-spacer]');
    if (!(spacer instanceof HTMLElement)) throw new Error('leading spacer not found');
    expect(Number.parseFloat(spacer.style.height)).toBeGreaterThan(0);
  });

  it('reserves the height of the segments below the mounted window', () => {
    const book = makeManySegmentBook(200);
    const { container } = renderInterlinearizer({
      book,
      scrRef: { book: 'GEN', chapterNum: 1, verseNum: 100 },
      continuousScroll: false,
    });

    const spacer = container.querySelector('[data-trailing-spacer]');
    if (!(spacer instanceof HTMLElement)) throw new Error('trailing spacer not found');
    expect(Number.parseFloat(spacer.style.height)).toBeGreaterThan(0);
  });

  it('reserves less trailing height when no merge control occupies the gaps', () => {
    // The merge control is what makes a row gap tall; a read-only analysis renders none, so charging
    // every gap for one would promise scroll range the list does not have and strand the reader
    // short of the last segment.
    const book = makeManySegmentBook(200);
    const scrRef = { book: 'GEN', chapterNum: 1, verseNum: 100 };

    const editable = renderInterlinearizer({ book, scrRef, continuousScroll: false });
    const editableSpacer = editable.container.querySelector('[data-trailing-spacer]');
    if (!(editableSpacer instanceof HTMLElement)) throw new Error('trailing spacer not found');
    const editableHeight = Number.parseFloat(editableSpacer.style.height);
    editable.unmount();

    mockReadOnly = true;
    const readOnly = renderInterlinearizer({ book, scrRef, continuousScroll: false });
    const readOnlySpacer = readOnly.container.querySelector('[data-trailing-spacer]');
    if (!(readOnlySpacer instanceof HTMLElement)) throw new Error('trailing spacer not found');

    expect(Number.parseFloat(readOnlySpacer.style.height)).toBeLessThan(editableHeight);
  });

  it('charges a merge-control gap only where the control renders', () => {
    // An empty verse offers no first token to merge at, and neither does its predecessor, so neither
    // shows a control; charging either gap models space nothing occupies, compounding down the book.
    const segments = Array.from({ length: 200 }, (_unused, i) =>
      i === 10
        ? makeSegment(`GEN 1:${i + 1}`, '', [])
        : makeSegment(`GEN 1:${i + 1}`, 'Word.', [makeWordToken(`GEN 1:${i + 1}:0`, 'Word')]),
    );
    const book: Book = { ...EMPTY_GEN_BOOK, segments };
    const scrRef = { book: 'GEN', chapterNum: 1, verseNum: 100 };

    // Read-only renders no merge controls at all, so its table charges no merge gaps: the difference
    // between the two is exactly the gaps the editable view charges.
    mockReadOnly = true;
    const readOnly = renderInterlinearizer({ book, scrRef, continuousScroll: false });
    const readOnlySpacer = readOnly.container.querySelector('[data-leading-spacer]');
    if (!(readOnlySpacer instanceof HTMLElement)) throw new Error('leading spacer not found');
    const readOnlyPx = Number.parseFloat(readOnlySpacer.style.height);
    readOnly.unmount();

    mockReadOnly = false;
    const editable = renderInterlinearizer({ book, scrRef, continuousScroll: false });
    const editableSpacer = editable.container.querySelector('[data-leading-spacer]');
    if (!(editableSpacer instanceof HTMLElement)) throw new Error('leading spacer not found');

    // The spacer sums indices 0..86, so it carries the gaps above indices 1..86. Every one is
    // charged except the empty segment at index 10 and index 11, whose predecessor is that empty
    // segment.
    const MERGE_CONTROL_GAP_PX = 24;
    const chargeable = 86 - 2;
    expect(Number.parseFloat(editableSpacer.style.height) - readOnlyPx).toBe(
      chargeable * MERGE_CONTROL_GAP_PX,
    );
  });

  it('reserves no free-translation row for a read-only segment that has no translation', () => {
    // The editable view renders the input under every segment; the read-only view renders nothing
    // for a segment without a translation, so charging it the row would promise scroll range the
    // list does not have.
    const book = makeManySegmentBook(200);
    const scrRef = { book: 'GEN', chapterNum: 1, verseNum: 100 };
    mockReadOnly = true;

    const withRow = renderInterlinearizer({ book, scrRef, continuousScroll: false });
    const withRowSpacer = withRow.container.querySelector('[data-trailing-spacer]');
    if (!(withRowSpacer instanceof HTMLElement)) throw new Error('trailing spacer not found');
    const withRowHeight = Number.parseFloat(withRowSpacer.style.height);
    withRow.unmount();

    const shown = renderInterlinearizer({
      book,
      scrRef,
      continuousScroll: false,
      showFreeTranslation: true,
    });
    const shownSpacer = shown.container.querySelector('[data-trailing-spacer]');
    if (!(shownSpacer instanceof HTMLElement)) throw new Error('trailing spacer not found');

    expect(Number.parseFloat(shownSpacer.style.height)).toBe(withRowHeight);
  });

  it('reserves the stale translations a segment below the window lists for review', () => {
    const without = trailingSpacerPx(STALE_BELOW_WINDOW);
    mockStaleBySegment.set('GEN 1:190', [
      { linkId: 'link-sa-1', analysisId: 'sa-1', segmentId: 'GEN 1:190', text: 'A' },
      { linkId: 'link-sa-2', analysisId: 'sa-2', segmentId: 'GEN 1:190', text: 'B' },
    ]);

    // The review heading plus a row for each listed translation.
    expect(trailingSpacerPx(STALE_BELOW_WINDOW) - without).toBe(20 + 2 * 32);
  });

  it('reserves only the buttons of a stale translation the input adopts, however long', () => {
    const without = trailingSpacerPx(STALE_BELOW_WINDOW);
    mockStaleBySegment.set('GEN 1:190', [
      { linkId: 'link-sa-1', analysisId: 'sa-1', segmentId: 'GEN 1:190', text: 'a'.repeat(200) },
    ]);

    // The text sits in the one-line input, leaving the review its heading and a button row.
    expect(trailingSpacerPx(STALE_BELOW_WINDOW) - without).toBe(20 + 32);
  });

  it('reserves the placeholder a stale translation with no text in the language shows', () => {
    mockKeyAsValueLocalizedStrings({
      '%interlinearizer_freeTranslationInput_staleNoText%': 'a'.repeat(200),
    });
    const without = trailingSpacerPx(STALE_BELOW_WINDOW);
    mockStaleBySegment.set('GEN 1:190', [
      { linkId: 'link-sa-1', analysisId: 'sa-1', segmentId: 'GEN 1:190', text: '' },
    ]);

    expect(trailingSpacerPx(STALE_BELOW_WINDOW) - without).toBe(20 + 32 + 2 * 20 + 4);
  });

  it('reserves the wrapped lines of a long stale translation listed beside an approved one', () => {
    const without = trailingSpacerPx(STALE_BELOW_WINDOW);
    mockApprovedSegments.add('GEN 1:190');
    mockStaleBySegment.set('GEN 1:190', [
      { linkId: 'link-sa-1', analysisId: 'sa-1', segmentId: 'GEN 1:190', text: 'a'.repeat(200) },
    ]);

    // The text wraps onto two lines at the fallback wrap width jsdom leaves, its buttons below them.
    expect(trailingSpacerPx(STALE_BELOW_WINDOW) - without).toBe(20 + 32 + 2 * 20 + 4);
  });

  it('reserves no stale-translation review for a read-only segment', () => {
    // The read-only view shows no review, so charging for one would promise scroll range the list
    // does not have.
    mockReadOnly = true;
    const without = trailingSpacerPx(STALE_BELOW_WINDOW);
    mockStaleBySegment.set('GEN 1:190', [
      { linkId: 'link-sa-1', analysisId: 'sa-1', segmentId: 'GEN 1:190', text: 'A' },
    ]);

    expect(trailingSpacerPx(STALE_BELOW_WINDOW)).toBe(without);
  });

  it('reserves the cards orphaned after a segment below the window', () => {
    const without = trailingSpacerPx(STALE_BELOW_WINDOW);
    mockOrphanedAfter.set('GEN 1:190', [
      { linkId: 'link-sa-1', analysisId: 'sa-1', segmentId: 'GEN 1:190:9', text: 'A' },
      { linkId: 'link-sa-2', analysisId: 'sa-2', segmentId: 'GEN 1:190:9', text: 'B' },
    ]);

    // Each card's gap and height.
    expect(trailingSpacerPx(STALE_BELOW_WINDOW) - without).toBe(2 * (8 + 66));
  });

  it('reserves a long orphaned translation no more than a short one', () => {
    const without = trailingSpacerPx(STALE_BELOW_WINDOW);
    mockOrphanedAfter.set('GEN 1:190', [
      { linkId: 'link-sa-1', analysisId: 'sa-1', segmentId: 'GEN 1:190:9', text: 'a'.repeat(200) },
    ]);

    expect(trailingSpacerPx(STALE_BELOW_WINDOW) - without).toBe(8 + 66);
  });

  it('reserves the cards orphaned ahead of the book above the window', () => {
    const leadingSpacerPx = () => {
      const { container, unmount } = renderInterlinearizer(STALE_BELOW_WINDOW);
      const spacer = container.querySelector('[data-leading-spacer]');
      if (!(spacer instanceof HTMLElement)) throw new Error('leading spacer not found');
      const height = Number.parseFloat(spacer.style.height);
      unmount();
      return height;
    };
    const without = leadingSpacerPx();
    mockOrphanedAhead.push({
      linkId: 'link-sa-1',
      analysisId: 'sa-1',
      segmentId: 'GEN 1:0',
      text: 'A',
    });

    expect(leadingSpacerPx() - without).toBe(8 + 66);
  });

  it('reserves no orphaned cards for a read-only analysis', () => {
    mockReadOnly = true;
    const without = trailingSpacerPx(STALE_BELOW_WINDOW);
    mockOrphanedAfter.set('GEN 1:190', [
      { linkId: 'link-sa-1', analysisId: 'sa-1', segmentId: 'GEN 1:190:9', text: 'A' },
    ]);

    expect(trailingSpacerPx(STALE_BELOW_WINDOW)).toBe(without);
  });

  it('reserves a stand-in its own box, leaving out the cards orphaned after it', () => {
    const standInPx = () => {
      capturedSegmentViewPropsList = [];
      const { unmount } = renderInterlinearizer(STALE_BELOW_WINDOW);
      const props = capturedSegmentViewPropsList.findLast((p) => p.segment.id === 'GEN 1:110');
      unmount();
      return props?.placeholderHeightPx;
    };
    const without = standInPx();
    mockOrphanedAfter.set('GEN 1:110', [
      { linkId: 'link-sa-1', analysisId: 'sa-1', segmentId: 'GEN 1:110:9', text: 'A' },
    ]);

    expect(without).toEqual(expect.any(Number));
    expect(standInPx()).toBe(without);
  });

  it('shows a translation orphaned after a segment as a card right after it', () => {
    mockOrphanedAfter.set('GEN 1:1', [
      { linkId: 'link-sa-1', analysisId: 'sa-1', segmentId: 'GEN 1:9', text: 'A' },
    ]);

    renderInterlinearizer({ book: makeManySegmentBook(3), showFreeTranslation: true });

    expect(screen.getByTestId('orphaned-free-translation').previousElementSibling).toHaveAttribute(
      'data-segment-id',
      'GEN 1:1',
    );
  });

  it('shows the translations orphaned ahead of the book in a block before its first segment', () => {
    mockOrphanedAhead.push({
      linkId: 'link-sa-1',
      analysisId: 'sa-1',
      segmentId: 'GEN 1:0',
      text: 'A',
    });

    const { container } = renderInterlinearizer({
      book: makeManySegmentBook(3),
      showFreeTranslation: true,
    });

    const ahead = container.querySelector('[data-orphaned-ahead]');
    expect(ahead).toContainElement(screen.getByTestId('orphaned-free-translation'));
    expect(ahead?.nextElementSibling).toHaveAttribute('data-segment-id', 'GEN 1:1');
  });

  it('shows no block ahead of the book when nothing is orphaned there', () => {
    const { container } = renderInterlinearizer({
      book: makeManySegmentBook(3),
      showFreeTranslation: true,
    });

    expect(container.querySelector('[data-orphaned-ahead]')).toBeNull();
  });

  it('shows no orphaned translations while free translations are hidden', () => {
    mockOrphanedAfter.set('GEN 1:1', [
      { linkId: 'link-sa-1', analysisId: 'sa-1', segmentId: 'GEN 1:9', text: 'A' },
    ]);
    mockOrphanedAhead.push({
      linkId: 'link-sa-2',
      analysisId: 'sa-2',
      segmentId: 'GEN 1:0',
      text: 'A',
    });

    renderInterlinearizer({ book: makeManySegmentBook(3), showFreeTranslation: false });

    expect(screen.queryByTestId('orphaned-free-translation')).toBeNull();
  });

  it('shows no orphaned translations in a read-only analysis', () => {
    mockReadOnly = true;
    mockOrphanedAfter.set('GEN 1:1', [
      { linkId: 'link-sa-1', analysisId: 'sa-1', segmentId: 'GEN 1:9', text: 'A' },
    ]);
    mockOrphanedAhead.push({
      linkId: 'link-sa-2',
      analysisId: 'sa-2',
      segmentId: 'GEN 1:0',
      text: 'A',
    });

    renderInterlinearizer({ book: makeManySegmentBook(3), showFreeTranslation: true });

    expect(screen.queryByTestId('orphaned-free-translation')).toBeNull();
  });

  it('reserves nothing above a window that starts at the first segment', () => {
    const book = makeManySegmentBook(40);
    const { container } = renderInterlinearizer({
      book,
      scrRef: { book: 'GEN', chapterNum: 1, verseNum: 1 },
      continuousScroll: false,
    });

    const spacer = container.querySelector('[data-leading-spacer]');
    if (!(spacer instanceof HTMLElement)) throw new Error('leading spacer not found');
    expect(Number.parseFloat(spacer.style.height)).toBe(0);
  });

  it('leaves the first mounted segment its gap when the window starts mid-book', () => {
    const book = makeManySegmentBook(200);
    const { container } = renderInterlinearizer({
      book,
      scrRef: { book: 'GEN', chapterNum: 1, verseNum: 100 },
      continuousScroll: false,
    });

    const sentinel = container.querySelector('[data-sentinel="top"]');
    if (!(sentinel instanceof HTMLElement)) throw new Error('top sentinel not found');
    const afterSentinel = sentinel.nextElementSibling;
    if (!(afterSentinel instanceof HTMLElement)) throw new Error('nothing below the top sentinel');
    // A merge control widens the gap the first mounted segment is owed, so both branches have to
    // land on the offset the height table models rather than on one shared number.
    const hasMergeControl =
      afterSentinel.querySelector('[data-testid="segment-merge-btn"]') instanceof HTMLElement;
    const SENTINEL_HEIGHT_PX = 1;
    const MERGE_ROW_HEIGHT_PX = 16;
    const ROW_GAP_PX = 8;
    const MERGE_CONTROL_GAP_PX = 24;
    const realized = hasMergeControl
      ? SENTINEL_HEIGHT_PX + ROW_GAP_PX + MERGE_ROW_HEIGHT_PX + ROW_GAP_PX
      : SENTINEL_HEIGHT_PX + ROW_GAP_PX;
    const modeled = ROW_GAP_PX + (hasMergeControl ? MERGE_CONTROL_GAP_PX : 0);
    expect(realized + Number.parseFloat(sentinel.style.marginBottom)).toBe(modeled);
  });

  it('cancels the whole gap below the sentinel when the window starts at the first segment', () => {
    const book = makeManySegmentBook(40);
    const { container } = renderInterlinearizer({
      book,
      scrRef: { book: 'GEN', chapterNum: 1, verseNum: 1 },
      continuousScroll: false,
    });

    const sentinel = container.querySelector('[data-sentinel="top"]');
    if (!(sentinel instanceof HTMLElement)) throw new Error('top sentinel not found');
    expect(sentinel.style.marginBottom).toBe('-9px');
  });

  it('re-seats the mounted window when the scrollbar jumps past it', () => {
    jest.useFakeTimers();
    try {
      const book = makeManySegmentBook(60);
      const { container } = renderInterlinearizer({
        book,
        scrRef: { book: 'GEN', chapterNum: 1, verseNum: 1 },
        continuousScroll: false,
      });
      const scrollContainer = container.querySelector('.tw\\:overflow-y-auto');
      if (!scrollContainer) throw new Error('scroll container not found');

      act(() => {
        jest.runOnlyPendingTimers();
      });
      const before = container.querySelector('[data-segment-id]')?.getAttribute('data-segment-id');
      // The mounted run has scrolled up out of the viewport, whose rect jsdom reports as zero.
      const bottomSentinel = container.querySelector('[data-sentinel="bottom"]');
      if (!bottomSentinel) throw new Error('bottom sentinel not found');
      jest
        .spyOn(bottomSentinel, 'getBoundingClientRect')
        .mockReturnValue(new DOMRect(0, -200, 0, 0));
      act(() => {
        Object.defineProperty(scrollContainer, 'scrollTop', { value: 6_000, configurable: true });
        scrollContainer.dispatchEvent(new Event('scroll'));
        jest.runOnlyPendingTimers();
      });

      const after = container.querySelector('[data-segment-id]')?.getAttribute('data-segment-id');
      expect(after).not.toBe(before);
    } finally {
      jest.useRealTimers();
    }
  });

  it('shows the scroll container scrollbar', () => {
    const { container } = renderInterlinearizer({ continuousScroll: false });
    const scrollContainer = container.querySelector('.tw\\:overflow-y-auto');
    if (!scrollContainer) throw new Error('scroll container not found');
    expect(scrollContainer.className).not.toContain('no-scrollbar');
  });

  it('renders the snap-to-active-verse button when segments are present', () => {
    renderInterlinearizer({ book: GEN_1_MULTI_BOOK });

    expect(
      screen.getByRole('button', { name: '%interlinearizer_segmentList_scrollToActiveVerse%' }),
    ).toBeInTheDocument();
  });

  it('does not render the snap-to-active-verse button when there are no segments', () => {
    renderInterlinearizer({ book: GEN_EMPTY_BOOK });

    expect(
      screen.queryByRole('button', { name: '%interlinearizer_segmentList_scrollToActiveVerse%' }),
    ).not.toBeInTheDocument();
  });

  it('names the snap-to-active-verse action on hover', () => {
    // The tooltip text rides the Tooltip component; the mock projects it onto the trigger as `title`.
    mockKeyAsValueLocalizedStrings({
      '%interlinearizer_segmentList_scrollToActiveVerse%': 'Scroll to current reference',
    });
    renderInterlinearizer({ book: GEN_1_MULTI_BOOK });

    expect(screen.getByRole('button', { name: 'Scroll to current reference' })).toHaveAttribute(
      'title',
      'Scroll to current reference',
    );
  });

  it('snap button fades, recenters, then scrolls the active segment to the top', () => {
    jest.useFakeTimers();
    try {
      renderInterlinearizer({ book: GEN_1_1_BOOK });

      act(() => {
        screen
          .getByRole('button', { name: '%interlinearizer_segmentList_scrollToActiveVerse%' })
          .click();
      });

      // The button always fade-recenters (so a verse outside the window still comes into view), so the
      // snap only lands after the fade timeout rebuilds the window behind the curtain.
      act(() => {
        jest.advanceTimersByTime(RECENTER_FADE_MS);
      });

      expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({
        behavior: 'auto',
        block: 'start',
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('leaves focusedTokenRef undefined when switching off continuousScroll with no strip position and no matching segment', () => {
    // scrRef points to verse 99 which does not exist in GEN_1_MULTI_BOOK.
    const { rerender } = renderInterlinearizer({
      book: GEN_1_MULTI_BOOK,
      continuousScroll: true,
      scrRef: { book: 'GEN', chapterNum: 1, verseNum: 99 },
    });

    capturedSegmentViewPropsList = [];
    rerender(
      withNav(
        <Interlinearizer
          pages={segmentPagesOf(GEN_1_MULTI_BOOK)}
          continuousScroll={false}
          scrRef={{ book: 'GEN', chapterNum: 1, verseNum: 99 }}
          phraseMode={{ kind: 'view' }}
          setPhraseMode={() => {}}
          viewOptions={{ ...allFalseViewOptions }}
        />,
      ),
    );

    // No segment matches verse 99 so focusedTokenRef stays undefined for all views.
    capturedSegmentViewPropsList.forEach((p) => expect(p.focusedTokenRef).toBeUndefined());
  });

  it('renders EditPhraseControls toolbar when phraseMode is edit', () => {
    render(
      withNav(
        <Interlinearizer
          pages={segmentPagesOf(GEN_1_1_BOOK)}
          continuousScroll={false}
          scrRef={defaultScrRef}
          phraseMode={{
            kind: 'edit',
            phraseId: 'phrase-1',
            originalTokens: [{ tokenRef: 'GEN 1:1:0', surfaceText: 'In' }],
          }}
          setPhraseMode={() => {}}
          viewOptions={{ ...allFalseViewOptions }}
        />,
      ),
    );
    expect(screen.getByTestId('done-edit-btn')).toBeInTheDocument();
  });

  it('renders UnlinkPhraseConfirm toolbar when phraseMode is confirm-unlink', () => {
    render(
      withNav(
        <Interlinearizer
          pages={segmentPagesOf(GEN_1_1_BOOK)}
          continuousScroll={false}
          scrRef={defaultScrRef}
          phraseMode={{ kind: 'confirm-unlink', phraseId: 'phrase-1' }}
          setPhraseMode={() => {}}
          viewOptions={{ ...allFalseViewOptions }}
        />,
      ),
    );
    expect(screen.getByTestId('unlink-confirm')).toBeInTheDocument();
  });

  it('calls updatePhrase with originalTokens and resets to view mode when revert:true is set', () => {
    const setPhraseMode = jest.fn();
    const originalTokens = [{ tokenRef: 'GEN 1:1:0', surfaceText: 'In' }];
    render(
      withNav(
        <Interlinearizer
          pages={segmentPagesOf(GEN_1_1_BOOK)}
          continuousScroll={false}
          scrRef={defaultScrRef}
          phraseMode={{ kind: 'edit', phraseId: 'phrase-1', originalTokens, revert: true }}
          setPhraseMode={setPhraseMode}
          viewOptions={{ ...allFalseViewOptions }}
        />,
      ),
    );
    expect(mockUpdatePhrase).toHaveBeenCalledWith('phrase-1', originalTokens);
    expect(setPhraseMode).toHaveBeenCalledWith({ kind: 'view' });
  });

  it('calls updatePhrase and resets to view mode even when the phrase has 0 tokens (all removed)', () => {
    const setPhraseMode = jest.fn();
    render(
      withNav(
        <Interlinearizer
          pages={segmentPagesOf(GEN_1_1_BOOK)}
          continuousScroll={false}
          scrRef={defaultScrRef}
          phraseMode={{ kind: 'edit', phraseId: 'phrase-1', originalTokens: [], revert: true }}
          setPhraseMode={setPhraseMode}
          viewOptions={{ ...allFalseViewOptions }}
        />,
      ),
    );
    expect(mockUpdatePhrase).toHaveBeenCalledWith('phrase-1', []);
    expect(setPhraseMode).toHaveBeenCalledWith({ kind: 'view' });
  });

  it('fades the segment list out while recentering on a far-away verse, then back in', () => {
    jest.useFakeTimers();
    try {
      const book = makeLargeBook(60);
      const props = {
        book,
        pages: segmentPagesOf(book),
        continuousScroll: false,
        phraseMode: { kind: 'view' } as const,
        setPhraseMode: () => {},
        viewOptions: { ...allFalseViewOptions },
      };
      const { container, rerender } = render(
        withNav(
          <Interlinearizer {...props} scrRef={{ book: 'GEN', chapterNum: 1, verseNum: 1 }} />,
        ),
      );

      // The inner list-fade wrapper (distinguished by tw:gap-2) is the one that fades for external
      // navigation; the outer interlinearizer wrapper only fades on a continuous-scroll toggle.
      const list = container.querySelector('.tw\\:gap-2.tw\\:transition-opacity');
      expect(list).toHaveStyle({ opacity: '1' });

      // Navigate far past the rendered window so the hook fades out before rebuilding.
      act(() => {
        rerender(
          withNav(
            <Interlinearizer {...props} scrRef={{ book: 'GEN', chapterNum: 1, verseNum: 50 }} />,
          ),
        );
      });
      expect(container.querySelector('.tw\\:gap-2.tw\\:transition-opacity')).toHaveStyle({
        opacity: '0',
      });

      act(() => {
        jest.advanceTimersByTime(RECENTER_FADE_MS);
      });
      expect(container.querySelector('.tw\\:gap-2.tw\\:transition-opacity')).toHaveStyle({
        opacity: '1',
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not fade the segment list when navigation is originated by an internal segment click', () => {
    jest.useFakeTimers();
    const book = makeLargeBook(60);

    // Stateful wrapper so a segment click's navigate flows back as the scrRef prop, exercising the
    // internal-nav classification that suppresses the recenter fade. `setRef` is wired as the
    // context's navigate sink (via withNav), so `navigate(ref, 'internal')` updates the prop here.
    let updateRef: (r: SerializedVerseRef) => void = () => {};
    /**
     * Stateful wrapper that feeds its own `ref` state as the `scrRef` prop to
     * {@link Interlinearizer}, letting `updateRef` simulate navigate calls from outside the
     * component tree.
     */
    function Wrapper() {
      const [ref, setRef] = useState<SerializedVerseRef>({
        book: 'GEN',
        chapterNum: 1,
        verseNum: 1,
      });
      updateRef = setRef;
      return (
        <Interlinearizer
          pages={segmentPagesOf(book)}
          continuousScroll={false}
          scrRef={ref}
          phraseMode={{ kind: 'view' }}
          setPhraseMode={() => {}}
          viewOptions={{ ...allFalseViewOptions }}
        />
      );
    }
    try {
      const { container } = render(withNav(<Wrapper />, (r) => updateRef(r)));

      // Click a segment far down the list (still mounted) — an internal nav, so no fade.
      const select = capturedSegmentViewPropsList.find((p) => p.segment.id === 'GEN 1:7')?.onSelect;
      if (typeof select !== 'function')
        throw new Error('Expected GEN 1:7 onSelect to be a function');
      act(() => select({ book: 'GEN', chapter: 1, verse: 7 }, 'GEN 1:7:0'));

      // Target the inner list wrapper (tw:gap-2) — the one that fades on external nav via isFaded.
      // The bare .tw:transition-opacity selector would return the outer mode-toggle wrapper instead,
      // whose opacity is never driven here.
      expect(container.querySelector('.tw\\:gap-2.tw\\:transition-opacity')).toHaveStyle({
        opacity: '1',
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('fades the whole interlinearizer out and back in across a continuous-scroll toggle', () => {
    jest.useFakeTimers();
    try {
      const book = makeLargeBook(60);
      const props = {
        book,
        pages: segmentPagesOf(book),
        scrRef: { book: 'GEN', chapterNum: 1, verseNum: 1 },
        phraseMode: { kind: 'view' } as const,
        setPhraseMode: () => {},
        viewOptions: { ...allFalseViewOptions },
      };
      const { container, rerender } = render(
        withNav(<Interlinearizer {...props} continuousScroll={false} />),
      );

      // The outer wrapper (tw:flex-1, distinct from the inner list's tw:gap-2 wrapper) starts opaque.
      const outer = container.querySelector('.tw\\:flex-1.tw\\:transition-opacity');
      expect(outer).toHaveStyle({ opacity: '1' });

      // Toggle continuous scroll on: the whole view fades out until the mode swap lands at midpoint.
      act(() => {
        rerender(withNav(<Interlinearizer {...props} continuousScroll />));
      });
      expect(container.querySelector('.tw\\:flex-1.tw\\:transition-opacity')).toHaveStyle({
        opacity: '0',
      });

      // At the recenter midpoint the rendered mode catches up and the view fades back in.
      act(() => {
        jest.advanceTimersByTime(RECENTER_FADE_MS);
      });
      expect(container.querySelector('.tw\\:flex-1.tw\\:transition-opacity')).toHaveStyle({
        opacity: '1',
      });
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('word menu', () => {
  it('hands a word right-clicked in the view to onOpenWordIn', async () => {
    const onOpenWordIn = jest.fn();
    renderInterlinearizer({ onOpenWordIn });

    await userEvent.pointer({ keys: '[MouseRight]', target: screen.getByTestId('segment-view') });
    await userEvent.click(
      screen.getByRole('menuitem', { name: '%interlinearizer_wordMenu_openInConcordance%' }),
    );

    expect(onOpenWordIn).toHaveBeenCalledWith('concordance', {
      surfaceText: 'In',
      analysisId: undefined,
    });
  });
});

// ---------------------------------------------------------------------------
// Segmentation dispatch
// ---------------------------------------------------------------------------

describe('segmentation dispatch', () => {
  it('hands the dispatch straight through, leaving the phrases a boundary cuts to the session', () => {
    const raw: SegmentationDispatch = { merge: jest.fn(), split: jest.fn(), move: jest.fn() };
    mockPhraseLinkById.set('p1', makePhraseLink('p1', ['GEN 1:1:0', 'GEN 1:2:0']));
    renderInterlinearizer({
      book: GEN_1_MULTI_BOOK,
      continuousScroll: true,
      segmentationDispatch: raw,
    });

    capturedSegmentation?.dispatch.split('GEN 1:2:0');

    expect(raw.split).toHaveBeenCalledWith('GEN 1:2:0');
    expect(mockDeletePhrase).not.toHaveBeenCalled();
  });
});

describe('segment pages', () => {
  /** `book`'s pages, with only its first `loaded` segments loaded. */
  function partlyLoaded(book: Book, loaded: number): SegmentPages {
    return {
      ...segmentPagesOf(book),
      segmentAt: (index) => (index < loaded ? book.segments[index] : undefined),
    };
  }

  it('renders a segment once its page loads', () => {
    let loaded = 1;
    let version = 0;
    const listeners = new Set<() => void>();
    const pages: SegmentPages = {
      ...segmentPagesOf(GEN_1_MULTI_BOOK),
      segmentAt: (index) => (index < loaded ? GEN_1_MULTI_BOOK.segments[index] : undefined),
      subscribe: (onChange) => {
        listeners.add(onChange);
        return () => listeners.delete(onChange);
      },
      loadedVersion: () => version,
    };
    renderInterlinearizer({ book: GEN_1_MULTI_BOOK, pages });

    act(() => {
      loaded = 2;
      version += 1;
      listeners.forEach((listener) => listener());
    });

    expect(screen.getAllByTestId('segment-view')).toHaveLength(2);
    expect(screen.queryByTestId('segment-placeholder')).not.toBeInTheDocument();
  });

  it('holds the place of a segment whose page has not loaded at its predicted height', () => {
    renderInterlinearizer({ book: GEN_1_MULTI_BOOK, pages: partlyLoaded(GEN_1_MULTI_BOOK, 1) });

    expect(screen.getAllByTestId('segment-view')).toHaveLength(1);
    const placeholder = screen.getByTestId('segment-placeholder');
    expect(placeholder).toHaveAttribute('data-segment-id', 'GEN 1:2');
    expect(placeholder).toHaveAttribute('aria-busy', 'true');
    expect(placeholder.style.height).not.toBe('');
  });

  it('names the verses that it mounts which failed to load', () => {
    mockKeyAsValueLocalizedStrings({ '%interlinearizer_pageLoad_failed%': 'Failed: {places}' });
    const book = makeLargeBook(6);
    renderInterlinearizer({
      book,
      pages: { ...partlyLoaded(book, 2), failureAt: (index) => (index >= 2 ? FAILED : undefined) },
    });

    expect(screen.getByRole('alert')).toHaveTextContent('Failed: Genesis 1:3–6');
  });

  it('names the verses being asked for again apart from those given up', () => {
    mockKeyAsValueLocalizedStrings({
      '%interlinearizer_pageLoad_failed%': 'Failed: {places}',
      '%interlinearizer_pageLoad_retrying%': 'Retrying: {places}',
    });
    const book = makeLargeBook(6);
    const retrying: PageFailure = { isRetrying: true };
    renderInterlinearizer({
      book,
      pages: {
        ...partlyLoaded(book, 2),
        failureAt: (index) => {
          if (index < 2) return undefined;
          return index < 4 ? retrying : FAILED;
        },
      },
    });

    const [first, second] = screen.getAllByRole('alert');
    expect(first).toHaveTextContent('Failed: Genesis 1:5–6');
    expect(second).toHaveTextContent('Retrying: Genesis 1:3–4');
  });

  it('names in one banner the verses given up that do not adjoin', () => {
    mockKeyAsValueLocalizedStrings({ '%interlinearizer_pageLoad_failed%': 'Failed: {places}' });
    const book = makeLargeBook(6);
    renderInterlinearizer({
      book,
      pages: {
        ...partlyLoaded(book, 2),
        failureAt: (index) => (index === 2 || index >= 4 ? FAILED : undefined),
      },
    });

    expect(screen.getByRole('alert')).toHaveTextContent('Failed: Genesis 1:3, 1:5–6');
  });

  it('says nothing of a failed segment beyond those it mounts', () => {
    const book = makeLargeBook(300);
    const lastIndex = book.segments.length - 1;
    renderInterlinearizer({
      book,
      pages: {
        ...segmentPagesOf(book),
        segmentAt: (index) => (index === lastIndex ? undefined : book.segments[index]),
        failureAt: (index) => (index === lastIndex ? FAILED : undefined),
      },
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('stops marking the place of a segment whose page failed to load as busy', () => {
    renderInterlinearizer({
      book: GEN_1_MULTI_BOOK,
      pages: {
        ...partlyLoaded(GEN_1_MULTI_BOOK, 1),
        failureAt: (index) => (index >= 1 ? FAILED : undefined),
      },
    });

    expect(screen.getByTestId('segment-placeholder')).toHaveAttribute('aria-busy', 'false');
  });

  it('marks the place of a segment whose page is being asked for again as busy', () => {
    renderInterlinearizer({
      book: GEN_1_MULTI_BOOK,
      pages: {
        ...partlyLoaded(GEN_1_MULTI_BOOK, 1),
        failureAt: (index) => (index >= 1 ? { ...FAILED, isRetrying: true } : undefined),
      },
    });

    expect(screen.getByTestId('segment-placeholder')).toHaveAttribute('aria-busy', 'true');
  });

  it("says nothing has failed while a segment's page loads", () => {
    renderInterlinearizer({ book: GEN_1_MULTI_BOOK, pages: partlyLoaded(GEN_1_MULTI_BOOK, 1) });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('asks the pages to retry what failed when the reader asks to try again', async () => {
    const user = userEvent.setup();
    const pages = {
      ...partlyLoaded(GEN_1_MULTI_BOOK, 1),
      failureAt: (index: number) => (index >= 1 ? FAILED : undefined),
    };
    renderInterlinearizer({ book: GEN_1_MULTI_BOOK, pages });

    await user.click(screen.getByRole('button', { name: '%interlinearizer_pageLoad_retry%' }));

    expect(pages.retryFailed).toHaveBeenCalledTimes(1);
  });

  it('marks the place of an active segment whose page has not loaded', () => {
    renderInterlinearizer({
      book: GEN_1_MULTI_BOOK,
      pages: partlyLoaded(GEN_1_MULTI_BOOK, 0),
      scrRef: { book: 'GEN', chapterNum: 1, verseNum: 2 },
    });

    expect(
      screen
        .getAllByTestId('segment-placeholder')
        .map((el) => el.getAttribute('aria-current') ?? undefined),
    ).toEqual([undefined, 'true']);
  });

  it('marks the scroll track at an unloaded segment that the outline flags stale', () => {
    const pages = partlyLoaded(GEN_1_MULTI_BOOK, 1);
    renderInterlinearizer({
      book: GEN_1_MULTI_BOOK,
      pages: {
        ...pages,
        outline: pages.outline.map((segment, index) =>
          index === 1 ? { ...segment, hasStaleGloss: true } : segment,
        ),
      },
    });

    expect(
      screen.getByTestId('stale-scroll-marks').querySelector('[data-stale-segment-id="GEN 1:2"]'),
    ).toBeInTheDocument();
  });

  it('keeps the merge gap above a segment whose page has not loaded, without its button', () => {
    renderInterlinearizer({ book: GEN_1_MULTI_BOOK, pages: partlyLoaded(GEN_1_MULTI_BOOK, 1) });

    expect(screen.queryByTestId('segment-merge-btn')).not.toBeInTheDocument();
    expect(screen.getByTestId('segment-placeholder').previousElementSibling).toHaveClass('tw:h-4');
  });

  it('asks for the pages of the mounted window, a chunk beyond each edge', () => {
    const book = makeLargeBook(60);
    const pages = segmentPagesOf(book);

    renderInterlinearizer({ book, pages, scrRef: { book: 'GEN', chapterNum: 1, verseNum: 30 } });

    expect(pages.load).toHaveBeenCalledWith(
      29 - INITIAL_WINDOW_HALF - EXTEND_CHUNK,
      30 + INITIAL_WINDOW_HALF + EXTEND_CHUNK,
      'list',
    );
  });

  it("asks for the mounted window's pages after the active verse's, so the next outline loads them again", () => {
    const book = makeLargeBook(60);
    const pages = segmentPagesOf(book);

    renderInterlinearizer({ book, pages, scrRef: { book: 'GEN', chapterNum: 1, verseNum: 30 } });

    expect(pages.load).toHaveBeenLastCalledWith(
      29 - INITIAL_WINDOW_HALF - EXTEND_CHUNK,
      30 + INITIAL_WINDOW_HALF + EXTEND_CHUNK,
      'list',
    );
  });

  it('asks for the pages around a verse navigated to', () => {
    const book = makeLargeBook(60);
    const pages = segmentPagesOf(book);
    const props = { book, pages, phraseMode: { kind: 'view' } as const };
    const { rerender } = render(
      withNav(
        <Interlinearizer
          {...props}
          continuousScroll={false}
          setPhraseMode={() => {}}
          viewOptions={allFalseViewOptions}
          scrRef={{ book: 'GEN', chapterNum: 1, verseNum: 1 }}
        />,
      ),
    );

    rerender(
      withNav(
        <Interlinearizer
          {...props}
          continuousScroll={false}
          setPhraseMode={() => {}}
          viewOptions={allFalseViewOptions}
          scrRef={{ book: 'GEN', chapterNum: 1, verseNum: 50 }}
        />,
      ),
    );

    expect(pages.load).toHaveBeenCalledWith(49 - EXTEND_CHUNK, 50 + EXTEND_CHUNK, 'list');
  });
});

describe('between-rows merge control', () => {
  it('shows an always-visible, always-enabled merge button between rows even while Alt is not held', () => {
    const raw: SegmentationDispatch = { merge: jest.fn(), split: jest.fn(), move: jest.fn() };
    renderInterlinearizer({ book: GEN_1_MULTI_BOOK, segmentationDispatch: raw });
    // Two rows -> exactly one gap between them, always carrying the rail and an enabled merge button
    // (no Alt required).
    expect(screen.queryByTestId('segment-row-gap')).not.toBeInTheDocument();
    const buttons = screen.getAllByTestId('segment-merge-btn');
    expect(buttons).toHaveLength(1);
    expect(screen.getAllByTestId('segment-merge-indicator')).toHaveLength(1);
    expect(buttons[0]).toBeEnabled();
    fireEvent.click(buttons[0]);
    // Merging removes the boundary at the lower segment's first token.
    expect(raw.merge).toHaveBeenCalledWith('GEN 1:2:0');
  });

  it('renders no merge affordance when only one segment row is mounted', () => {
    renderInterlinearizer({ book: GEN_1_1_BOOK });
    expect(screen.queryByTestId('segment-row-gap')).not.toBeInTheDocument();
    expect(screen.queryByTestId('segment-merge-indicator')).not.toBeInTheDocument();
    expect(screen.queryByTestId('segment-merge-btn')).not.toBeInTheDocument();
  });

  it('offers no merge button for a segment whose predecessor is an empty verse (the merge would be a no-op)', () => {
    // v1[Alpha] · v2[empty] · v3[Gamma]: merging v3 up cannot cross the empty v2 (it forces its own
    // boundary), so the button — which would silently persist a dead boundary — must not appear.
    renderInterlinearizer({ book: GEN_1_EMPTY_MIDDLE_BOOK });
    expect(screen.queryByTestId('segment-merge-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('segment-merge-indicator')).not.toBeInTheDocument();
  });

  it('offers no merge button beside a heading', () => {
    renderInterlinearizer({ book: GEN_1_MID_HEADING_BOOK });
    expect(screen.queryByTestId('segment-merge-btn')).not.toBeInTheDocument();
  });

  it('carries both the Alt-split hint and the plain merge string in the merge tooltip', () => {
    // CSS shows one of the two by Alt state. The strings are stubbed as resolved values because an
    // unresolved key renders no tooltip at all.
    mockKeyAsValueLocalizedStrings({
      '%interlinearizer_boundaryControl_merge%': 'Merge',
      '%interlinearizer_boundaryControl_mergeAltHint%': 'Merge. Hold {key} to split.',
    });
    renderInterlinearizer({ book: GEN_1_MULTI_BOOK });
    const button = screen.getByTestId('segment-merge-btn');
    expect(button).toHaveAttribute('aria-label', 'Merge');
    expect(button).toHaveAttribute('title', 'Merge. Hold Alt to split.Merge');
  });

  it('renders no merge control for a read-only analysis', () => {
    // Omitted rather than disabled: a read-only analysis offers no boundary editing at all.
    mockReadOnly = true;
    renderInterlinearizer({ book: GEN_1_MULTI_BOOK });
    expect(screen.queryByTestId('segment-merge-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('segment-merge-indicator')).not.toBeInTheDocument();
  });

  it('renders no merge control while a phrase mode is active', () => {
    // A merge mid-mode could re-segment the phrase the mode UI is operating on, so the between-rows
    // control is omitted entirely (not merely disabled) throughout a phrase edit.
    render(
      withNav(
        <Interlinearizer
          pages={segmentPagesOf(GEN_1_MULTI_BOOK)}
          continuousScroll={false}
          scrRef={defaultScrRef}
          phraseMode={{
            kind: 'edit',
            phraseId: 'phrase-1',
            originalTokens: [{ tokenRef: 'GEN 1:1:0', surfaceText: 'In' }],
          }}
          setPhraseMode={() => {}}
          viewOptions={{ ...allFalseViewOptions }}
        />,
      ),
    );
    expect(screen.queryByTestId('segment-merge-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('segment-merge-indicator')).not.toBeInTheDocument();
  });
});

describe('heading divider', () => {
  it('draws a divider above a heading that follows verse text', () => {
    renderInterlinearizer({ book: GEN_1_MID_HEADING_BOOK });
    expect(screen.getByTestId('heading-divider').nextElementSibling).toHaveAttribute(
      'data-segment-id',
      'GEN 1:1/s1',
    );
  });

  it('draws no divider above a heading that opens the book', () => {
    const { container } = renderInterlinearizer({
      book: makeVerseBook([
        { heading: 's1', verseId: 'GEN 1:0', text: 'The Heading' },
        { sid: 'GEN 1:1', text: 'Alpha.' },
      ]),
    });
    expect(container.querySelector('[data-segment-id]')).toHaveAttribute(
      'data-segment-id',
      'GEN 1:0/s1',
    );
    expect(screen.queryByTestId('heading-divider')).not.toBeInTheDocument();
  });

  it('draws no divider above introduction prose, but one above a heading that follows it', () => {
    renderInterlinearizer({
      book: makeVerseBook([
        { heading: 'mt1', verseId: 'GEN 1:0', text: 'The Book' },
        { heading: 'ip', verseId: 'GEN 1:0', text: 'Alpha tells of beginnings.' },
        { heading: 'is1', verseId: 'GEN 1:0', text: 'Overview' },
        { heading: 'iq1', verseId: 'GEN 1:0', text: 'A line.' },
        { sid: 'GEN 1:1', text: 'Alpha.' },
      ]),
    });
    expect(
      screen
        .getAllByTestId('heading-divider')
        .map((divider) => divider.nextElementSibling?.getAttribute('data-segment-id')),
    ).toEqual(['GEN 1:0/is1']);
  });

  it('draws one divider above a run of consecutive headings, at its first', () => {
    renderInterlinearizer({
      book: makeVerseBook([
        { sid: 'GEN 1:1', text: 'Alpha.' },
        { heading: 'ms1', verseId: 'GEN 1:1', text: 'Part Two' },
        { heading: 'mr', verseId: 'GEN 1:1', text: 'Chapters 1-2' },
        { heading: 's1', verseId: 'GEN 1:1', text: 'The Heading' },
        { sid: 'GEN 1:2', text: 'Beta.' },
      ]),
    });
    expect(
      screen
        .getAllByTestId('heading-divider')
        .map((divider) => divider.nextElementSibling?.getAttribute('data-segment-id')),
    ).toEqual(['GEN 1:1/ms1']);
  });

  it('draws no divider between verse segments', () => {
    renderInterlinearizer({ book: GEN_1_MULTI_BOOK });
    expect(screen.queryByTestId('heading-divider')).not.toBeInTheDocument();
  });
});

describe('Alt-held wiring', () => {
  it('marks the document root while Alt is held', () => {
    renderInterlinearizer({ book: GEN_1_MULTI_BOOK });
    window.dispatchEvent(new KeyboardEvent('keydown', { altKey: true }));
    expect(document.documentElement).toHaveAttribute('data-alt-held');
  });
});

describe('focus preservation across segmentation edits', () => {
  /** GEN book whose verse 1 has two word tokens and verse 2 one — lets focus sit off a verse start. */
  const GEN_TWO_TOKEN_V1_BOOK: Book = {
    ...EMPTY_GEN_BOOK,
    segments: [
      makeSegment('GEN 1:1', 'In beginning.', [
        makeWordToken('GEN 1:1:0', 'In'),
        makeWordToken('GEN 1:1:3', 'beginning', 3),
      ]),
      makeSegment('GEN 1:2', 'And the earth.', [makeWordToken('GEN 1:2:0', 'And')]),
    ],
  };

  /**
   * Builds the wrapped `<Interlinearizer>` element, so an initial render and a post-edit rerender
   * share identical props apart from the book.
   */
  function interlinearizerEl(book: Book, scrRef: SerializedVerseRef): ReactNode {
    return withNav(
      <Interlinearizer
        pages={segmentPagesOf(book)}
        continuousScroll
        scrRef={scrRef}
        phraseMode={{ kind: 'view' }}
        setPhraseMode={() => {}}
        viewOptions={allFalseViewOptions}
      />,
    );
  }

  it('keeps the focused token when a merge removes the active verse segment start', () => {
    const scrRef: SerializedVerseRef = { book: 'GEN', chapterNum: 1, verseNum: 2 };
    const { rerender } = render(interlinearizerEl(GEN_1_MULTI_BOOK, scrRef));
    expect(capturedContinuousViewProps?.focusedTokenRef).toBe('GEN 1:2:0');
    // Merge verse 2 into verse 1 — the exact transform the loader applies on a boundary edit. No
    // segment starts at the active verse afterwards, but the focused token still exists.
    const merged = resegmentBook(GEN_1_MULTI_BOOK, {
      removedVerseStarts: ['GEN 1:2:0'],
      addedStarts: [],
    });
    rerender(interlinearizerEl(merged, scrRef));
    expect(capturedContinuousViewProps?.focusedTokenRef).toBe('GEN 1:2:0');
  });

  it('leaves Interlinearizer unrendered by a focus move inside the active verse', () => {
    // A move at arrow-step rate must re-render only the views that read focus.
    const scrRef: SerializedVerseRef = { book: 'GEN', chapterNum: 1, verseNum: 1 };
    render(interlinearizerEl(GEN_TWO_TOKEN_V1_BOOK, scrRef));
    const rendersBefore = phraseLinkByIdMapReads;

    act(() => capturedContinuousViewProps?.onFocusedTokenRefChange('GEN 1:1:3'));

    expect(capturedContinuousViewProps?.focusedTokenRef).toBe('GEN 1:1:3');
    expect(phraseLinkByIdMapReads).toBe(rendersBefore);
  });

  it('keeps a deliberately-focused token across a merge into the active verse', () => {
    const scrRef: SerializedVerseRef = { book: 'GEN', chapterNum: 1, verseNum: 1 };
    const { rerender } = render(interlinearizerEl(GEN_TWO_TOKEN_V1_BOOK, scrRef));
    act(() => capturedContinuousViewProps?.onFocusedTokenRefChange('GEN 1:1:3'));
    expect(capturedContinuousViewProps?.focusedTokenRef).toBe('GEN 1:1:3');
    // Merge verse 2 into verse 1; the active verse's segment survives (same start), so the
    // deliberately-focused token must not be clobbered back to the verse's first word.
    const merged = resegmentBook(GEN_TWO_TOKEN_V1_BOOK, {
      removedVerseStarts: ['GEN 1:2:0'],
      addedStarts: [],
    });
    rerender(interlinearizerEl(merged, scrRef));
    expect(capturedContinuousViewProps?.focusedTokenRef).toBe('GEN 1:1:3');
  });
});

describe('former boundaries', () => {
  it('provides the supplied formerBoundaries map to the views through the segmentation context', () => {
    // Anchor word ref → removed default start ref (distinct when the verse opens with punctuation).
    const formerBoundaries: ReadonlyMap<string, string> = new Map([['GEN 1:2:1', 'GEN 1:2:0']]);
    renderInterlinearizer({
      book: GEN_1_MULTI_BOOK,
      continuousScroll: true,
      formerBoundaries,
    });
    expect(capturedSegmentation?.formerBoundaries).toBe(formerBoundaries);
  });

  it('defaults formerBoundaries to an empty map when the loader supplies none', () => {
    renderInterlinearizer({ book: GEN_1_MULTI_BOOK, continuousScroll: true });
    expect(capturedSegmentation?.formerBoundaries?.size).toBe(0);
  });
});

describe('unmergeable starts', () => {
  it('provides the supplied unmergeableStarts set to the views through the segmentation context', () => {
    const unmergeableStarts: ReadonlySet<string> = new Set(['GEN 1:1:0']);
    renderInterlinearizer({ book: GEN_1_MULTI_BOOK, continuousScroll: true, unmergeableStarts });
    expect(capturedSegmentation?.unmergeableStarts).toBe(unmergeableStarts);
  });
});

describe('straddled boundary refs', () => {
  /**
   * Renders with continuous scroll on (so the stubbed ContinuousView captures the segmentation
   * context) over `book`'s pages, whose analysis holds `phraseLinks`, and returns the
   * straddled-boundary set the views receive.
   */
  function renderAndCaptureStraddled(
    book: Book,
    phraseLinks: PhraseAnalysisLink[] = [],
  ): ReadonlySet<string> {
    const pages = segmentPagesOf(book);
    const held = pages.heldRuns().map((page) => ({
      ...page,
      analysis: {
        tokenAnalysisLinks: [],
        phraseAnalysisLinks: phraseLinks,
        segmentAnalysisLinks: [],
        tokenAnalyses: [],
        phraseAnalyses: [],
        segmentAnalyses: [],
        poolBuckets: {},
        staleFreeTranslations: { bySegment: {}, orphanedAfter: {}, orphanedAhead: [] },
        phraseSpans: {},
      },
    }));
    renderInterlinearizer({
      book,
      pages: { ...pages, heldRuns: () => held },
      continuousScroll: true,
    });
    const straddled = capturedSegmentation?.straddledBoundaryRefs;
    if (!straddled) throw new Error('expected a captured straddled-boundary set');
    return straddled;
  }

  it('blocks the word refs that a boundary placed before would cut a phrase of the pages at', () => {
    const straddled = renderAndCaptureStraddled(makeLargeBook(4), [
      makePhraseLink('p1', ['GEN 1:1:0', 'GEN 1:2:0', 'GEN 1:3:0']),
    ]);

    expect([...straddled]).toStrictEqual(['GEN 1:2:0', 'GEN 1:3:0']);
  });

  it('exposes an empty set when no phrase links exist', () => {
    const straddled = renderAndCaptureStraddled(makeLargeBook(4));
    expect(straddled.size).toBe(0);
  });
});

describe('segmentationVersion pass-through', () => {
  /**
   * Builds the wrapped `<Interlinearizer>` element for the pass-through tests, varying only the
   * book and the segmentation version its pages carry between renders.
   */
  function versionedEl(book: Book, segmentationVersion: number): ReactNode {
    return withNav(
      <Interlinearizer
        pages={segmentPagesOf(book, segmentationVersion)}
        continuousScroll={false}
        scrRef={defaultScrRef}
        phraseMode={{ kind: 'view' }}
        setPhraseMode={() => {}}
        viewOptions={{ ...allFalseViewOptions }}
      />,
    );
  }

  it('redraws in place without a recenter fade when a boundary edit bumps segmentationVersion', () => {
    const { container, rerender } = render(versionedEl(GEN_1_MULTI_BOOK, 0));
    const merged = resegmentBook(GEN_1_MULTI_BOOK, {
      removedVerseStarts: ['GEN 1:2:0'],
      addedStarts: [],
    });
    act(() => {
      rerender(versionedEl(merged, 1));
    });
    // Were the prop dropped on the way to the segment window, the segments-identity change would be
    // classified as a re-tokenization and fade the list out.
    expect(container.querySelector('.tw\\:gap-2.tw\\:transition-opacity')).toHaveStyle({
      opacity: '1',
    });
  });

  it('fades the list for a segments change without a segmentationVersion bump', () => {
    jest.useFakeTimers();
    try {
      const { container, rerender } = render(versionedEl(GEN_1_MULTI_BOOK, 0));
      const merged = resegmentBook(GEN_1_MULTI_BOOK, {
        removedVerseStarts: ['GEN 1:2:0'],
        addedStarts: [],
      });
      act(() => {
        rerender(versionedEl(merged, 0));
      });
      // Same segments change, same version: a re-tokenization, so the recenter fade runs. This
      // guards the positive case above against passing vacuously in a setup where fades never fire.
      expect(container.querySelector('.tw\\:gap-2.tw\\:transition-opacity')).toHaveStyle({
        opacity: '0',
      });
      act(() => {
        jest.advanceTimersByTime(RECENTER_FADE_MS);
      });
      expect(container.querySelector('.tw\\:gap-2.tw\\:transition-opacity')).toHaveStyle({
        opacity: '1',
      });
    } finally {
      jest.useRealTimers();
    }
  });
});

/** Two-token LUK book, so a focus request can name a token that is not the segment's first. */
const LUK_1_1_BOOK: Book = {
  ...EMPTY_GEN_BOOK,
  id: 'LUK',
  bookRef: 'LUK',
  segments: [
    makeSegment('LUK 1:1', 'Since many', [
      makeWordToken('LUK 1:1:0', 'Since'),
      makeWordToken('LUK 1:1:6', 'many', 6),
    ]),
  ],
};

describe('cross-book focus requests', () => {
  /** Nav surface captured from inside the provider so a test can request a focus. */
  let capturedNav: InterlinearNav | undefined;

  /** Publishes the nav surface so a test can request a focus through it. Renders no markup. */
  function NavProbe() {
    capturedNav = useInterlinearNav();
    return undefined;
  }

  /**
   * Renders a book alongside the probe inside one nav provider, so a focus requested through the
   * probe reaches the same provider the view consumes. The continuous strip is on because its stub
   * is what exposes the focused token ref to assertions. The provider's own reference tracks the
   * book rendered, so swapping books is a navigation rather than a bare remount — that reference is
   * what decides whether a pending focus request survives.
   */
  function withProbe(book: Book): ReactNode {
    const scrRef = { book: book.bookRef, chapterNum: 1, verseNum: 1 };
    return withNav(
      <>
        <NavProbe />
        <Interlinearizer
          pages={segmentPagesOf(book)}
          continuousScroll
          scrRef={scrRef}
          phraseMode={{ kind: 'view' }}
          setPhraseMode={() => {}}
          viewOptions={allFalseViewOptions}
        />
      </>,
      undefined,
      scrRef,
    );
  }

  beforeEach(() => {
    capturedNav = undefined;
    capturedContinuousViewProps = undefined;
  });

  it('focuses a token requested while a different book was loaded', () => {
    // The catalog spans every analyzed book while the editor holds one at a time, so a usage click
    // routinely names a book that is not loaded. The request is made against the outgoing book and
    // must still be honored once the requested book's data arrives.
    const { rerender } = render(withProbe(GEN_1_1_BOOK));

    act(() => capturedNav?.requestFocusToken('LUK 1:1:6'));
    act(() => rerender(withProbe(LUK_1_1_BOOK)));

    expect(capturedContinuousViewProps?.focusedTokenRef).toBe('LUK 1:1:6');
  });

  it('focuses a token requested for the verse already on screen', () => {
    // Two usages of one analysis can sit in the same verse, so a usage click need not change the
    // book or the reference. Nothing about the loaded book changes — the request itself is the only
    // event — so it cannot be claimed off a book or scrRef change.
    render(withProbe(LUK_1_1_BOOK));
    expect(capturedContinuousViewProps?.focusedTokenRef).toBe('LUK 1:1:0');

    act(() => capturedNav?.requestFocusToken('LUK 1:1:6'));

    expect(capturedContinuousViewProps?.focusedTokenRef).toBe('LUK 1:1:6');
  });

  it('leaves focus alone when a request names this book but no word token in it', () => {
    // Reachable from a ref that has gone stale against a re-tokenized book, or one naming a token
    // that is not a word.
    render(withProbe(LUK_1_1_BOOK));
    expect(capturedContinuousViewProps?.focusedTokenRef).toBe('LUK 1:1:0');

    act(() => capturedNav?.requestFocusToken('LUK 1:1:99'));

    expect(capturedContinuousViewProps?.focusedTokenRef).toBe('LUK 1:1:0');
  });

  it('discards an unresolvable request rather than leaving it pending', () => {
    // Holding it would let a request outlive the load it was made for and claim a focus on some
    // unrelated later navigation.
    render(withProbe(LUK_1_1_BOOK));

    act(() => capturedNav?.requestFocusToken('LUK 1:1:99'));

    expect(capturedNav?.consumeFocusRequest('LUK')).toBeUndefined();
  });
});
