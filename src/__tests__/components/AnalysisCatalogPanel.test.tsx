/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import papi from '@papi/frontend';

import { useLocalizedStrings, useSetting } from '@papi/frontend/react';
import type { SerializedVerseRef } from '@sillsdev/scripture';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  AssignmentStatus,
  Book,
  MorphemeAnalysis,
  SenseRef,
  TextAnalysis,
  TokenAnalysis,
  TokenAnalysisLink,
} from 'interlinearizer';
import type { ResolvedSense, SenseCandidate, SenseQuery } from 'interlinearizer/lexicon';
import {
  createRef,
  useEffect,
  useState,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  type Ref,
} from 'react';
import AnalysisCatalogPanel, {
  ANALYSIS_CATALOG_PANEL_STRING_KEYS,
  type AnalysisCatalogPanelHandle,
} from '../../components/AnalysisCatalogPanel';
import { useGlossDispatch } from '../../components/AnalysisStore';
import { DEFAULT_LIST_SHARE } from '../../components/SidePanelSplit';
import { InterlinearNavProvider, useInterlinearNav } from '../../components/InterlinearNavContext';
import { readText, type FakeText } from '../cache/fake-host';
import { failing, failingOnce, holding } from '../cache/hook-sessions';
import { CATALOG_FIRST_PLACES } from '../../services/catalogPages';
import { emptyAnalysis } from '../../types/empty-factories';
import { normalizeSurfaceForm } from '../../utils/analysis-identity';
import { defaultScrRef, FIXTURE_STAMPS, makeScrollGroupHook, makeVerseBook } from '../test-helpers';
import {
  editsSaved,
  prepareAnalysis,
  savedAnalysis,
  settle,
  type AnalysisProviderProps,
} from './analysis-provider';
import {
  mockKeyAsValueLocalizedStrings,
  TEST_LEXICON_AUTHORITY,
  testSenseRef,
  withLexicon,
} from './test-helpers';

// What the reading status shows is its own concern; these cover only when the panel shows it.
jest.mock('../../components/TextReadingStatus');

/**
 * Configures `useSetting` to report the given interface languages, most preferred first, for
 * `platform.interfaceLanguage` — the only setting the panel reads.
 *
 * @throws {Error} When `useSetting` is called with any other key (message: `useSetting mock:
 *   unexpected key "<key>"`).
 */
function mockInterfaceLanguage(interfaceLanguage: string[] = ['und']): void {
  jest.mocked(useSetting).mockImplementation((key: string) => {
    if (key === 'platform.interfaceLanguage')
      return [interfaceLanguage, jest.fn(), jest.fn(), false];
    throw new Error(`useSetting mock: unexpected key "${key}"`);
  });
}

/**
 * Builds a link from `tokenRef` to the analysis, approved unless another status is given.
 *
 * `surfaceText` defaults to the form these fixtures' analyses overwhelmingly carry, since a
 * snapshot disagreeing with its analysis is what the store reads as baseline drift.
 */
function link(
  analysisId: string,
  tokenRef: string,
  status: AssignmentStatus = 'approved',
  surfaceText = 'ἀρχῇ',
): TokenAnalysisLink {
  return {
    id: `${tokenRef}:${analysisId}:${status}`,
    ...FIXTURE_STAMPS,
    analysisId,
    status,
    token: { tokenRef, surfaceText },
  };
}

/** The token ref {@link FocusRequestProbe} last claimed, or `undefined` when it claimed nothing. */
let claimedFocusRequest: string | undefined;

/**
 * Claims whatever focus request the panel raised for `bookCode`, standing in for the interlinear
 * view, which claims one when the book it names is on screen. Publishes the claim rather than
 * rendering, so a test can read what the panel asked to be focused.
 */
function FocusRequestProbe({ bookCode }: Readonly<{ bookCode: string }>) {
  const { consumeFocusRequest, focusRequestCount } = useInterlinearNav();
  useEffect(() => {
    claimedFocusRequest = consumeFocusRequest(bookCode)?.ref;
    // `focusRequestCount` is the only signal when a request names the verse already on screen.
  }, [bookCode, consumeFocusRequest, focusRequestCount]);
  return undefined;
}

/** Publishes `tokenRef` as the focused word, standing in for the view beside the panel. */
function FocusPublishProbe({ tokenRef }: Readonly<{ tokenRef: string | undefined }>) {
  const { publishedFocus } = useInterlinearNav();
  useEffect(() => publishedFocus.publish(tokenRef), [publishedFocus, tokenRef]);
  return undefined;
}

/**
 * The panel with its strings looked up as the loader looks them up, so a test stubs them through
 * {@link mockKeyAsValueLocalizedStrings}.
 */
function CatalogPanel({
  currentBookName = 'Genesis',
  ...props
}: Omit<ComponentProps<typeof AnalysisCatalogPanel>, 'localizedStrings' | 'currentBookName'> &
  Partial<Pick<ComponentProps<typeof AnalysisCatalogPanel>, 'currentBookName'>>) {
  const [localizedStrings] = useLocalizedStrings(ANALYSIS_CATALOG_PANEL_STRING_KEYS);
  return (
    <AnalysisCatalogPanel
      {...props}
      currentBookName={currentBookName}
      localizedStrings={localizedStrings}
    />
  );
}

/** Options every `renderPanel` call may override. */
type PanelOptions = Partial<{
  ref: Ref<AnalysisCatalogPanelHandle>;
  onClose: () => void;
  onShowConcordance: () => void;
  announceUndoable: (message: string) => void;
  currentBook: string;
  analysis: TextAnalysis;
  analysisLanguage: string;
  /** Receives whether any edit is in progress, so a test can assert on the unsaved indicator. */
  onPendingEditsChange: (pending: boolean) => void;
  /** Records every reference the panel navigates to, through the host scroll-group hook. */
  setScrRef: (ref: SerializedVerseRef) => void;
  /** Reference the host scroll group reports, i.e. where the view already sits. */
  scrRef: SerializedVerseRef;
  /** Book the focus probe stands in for, i.e. the one the view has mounted. */
  mountedBook: string;
  /** Whether the project breaks words into morphemes. Defaults on, so the filter is under test. */
  showMorphology: boolean;
  /** Whether the store holds a read-only analysis, as a Paratext 9 import does. */
  readOnly: boolean;
  /** Live text per token ref. Defaults to {@link undriftedText}. */
  liveSurfaceText: (tokenRef: string) => string | undefined;
  /** The word the view beside the panel has focused, or none. */
  focusedTokenRef: string;
  /** The source text as the host reads it whole. Defaults to one not yet read. */
  text: FakeText;
  /** The book the host pages and reads tokens from. Defaults to {@link GENESIS}. */
  book: Book;
  /** Whether every book has been checked for stale places. Defaults to only the opened ones. */
  /** Senses of the connected lexicon, keyed by sense id. Omitted, no lexicon is connected. */
  senses: Record<string, ResolvedSense>;
  /** Searches the connected lexicon for senses. Omitted, the lexicon cannot search. */
  search: (query: SenseQuery) => Promise<SenseCandidate[]>;
  /** Lists the senses of a linked sense's entry. Omitted, the lexicon lists none. */
  listEntrySenses: (ref: SenseRef) => Promise<SenseCandidate[] | undefined>;
}>;

/** Reads every token as still carrying the form its analysis was recorded under. */
const undriftedText = () => 'ἀρχῇ';

/** The text of Genesis that the session pages; the catalog reads the whole draft beside it. */
const GENESIS = makeVerseBook([{ sid: 'GEN 1:1', text: 'ἐν ἀρχῇ' }]);

/** The analysis provider that the current test's panel renders inside. */
let AnalysisProvider: (props: AnalysisProviderProps) => ReactNode = () => {
  throw new Error('no analysis prepared');
};

/**
 * Prepares the analysis provider over `analysis`, an empty analysis by default, on a source whose
 * whole text the host reads as `text`.
 */
async function prepare(
  analysis: TextAnalysis | undefined,
  text?: FakeText,
  book: Book = GENESIS,
): Promise<void> {
  AnalysisProvider = await prepareAnalysis(analysis ?? emptyAnalysis(), book, text);
}

/** Renders `ui` once the analysis provider over `analysis`, `text` and `book` is prepared. */
async function renderOver(
  analysis: TextAnalysis | undefined,
  ui: ReactElement,
  text?: FakeText,
  book?: Book,
) {
  await prepare(analysis, text, book);
  const rendered = render(ui);
  await settle();
  return rendered;
}

/**
 * Wraps a subject in the seeded analysis store and real navigation provider the panel needs.
 *
 * A navigation provider is remounted — losing the focus request it holds — by any change to the
 * element type above it, so a rerender that swaps the subject has to keep this wrapper in place
 * rather than rebuild an equivalent tree around it.
 */
function PanelProviders({
  children,
  overrides,
}: Readonly<{ children: ReactNode; overrides: PanelOptions }>) {
  return (
    <InterlinearNavProvider
      useWebViewScrollGroupScrRef={makeScrollGroupHook(
        overrides.scrRef ?? defaultScrRef,
        overrides.setScrRef,
      )}
    >
      <AnalysisProvider
        analysisLanguage={overrides.analysisLanguage}
        onPendingEditsChange={overrides.onPendingEditsChange}
        readOnly={overrides.readOnly}
      >
        <FocusRequestProbe bookCode={overrides.mountedBook ?? 'GEN'} />
        <FocusPublishProbe tokenRef={overrides.focusedTokenRef} />
        {children}
      </AnalysisProvider>
    </InterlinearNavProvider>
  );
}

/**
 * Unlinked analyses `${prefix}-${index}`, each of the form `word${index}`. The analysis at `index`
 * is glossed so that it sorts by gloss at `glossRank(index)`.
 */
function manyAnalyses(prefix: string, glossRank: (index: number) => number): TokenAnalysis[] {
  return Array.from({ length: 100 }, (_unused, index) => ({
    ...FIXTURE_STAMPS,
    id: `${prefix}-${index}`,
    surfaceText: `word${index}`,
    gloss: { en: `g${String(glossRank(index)).padStart(3, '0')}` },
  }));
}

/** Split props for a panel whose split the reader has never resized. */
const UNRESIZED_SPLIT = { onSplitShareChange: () => {}, splitShare: DEFAULT_LIST_SHARE };

/** Renders the panel inside a seeded analysis store and a real navigation provider. */
function renderPanel(overrides: PanelOptions = {}) {
  const panel = (
    <PanelProviders overrides={overrides}>
      <CatalogPanel
        ref={overrides.ref}
        announceUndoable={overrides.announceUndoable}
        currentBook={overrides.currentBook ?? 'GEN'}
        liveSurfaceText={overrides.liveSurfaceText ?? undriftedText}
        onClose={overrides.onClose ?? (() => {})}
        onShowConcordance={overrides.onShowConcordance ?? (() => {})}
        {...UNRESIZED_SPLIT}
        showMorphology={overrides.showMorphology ?? true}
        sourceLanguageTag="el"
      />
    </PanelProviders>
  );
  // Without senses the panel is not wrapped, so a test that rerenders through `PanelProviders` keeps
  // the same tree.
  return renderOver(
    overrides.analysis,
    overrides.senses
      ? withLexicon(panel, overrides.senses, overrides.search, overrides.listEntrySenses).ui
      : panel,
    overrides.text,
    overrides.book,
  );
}

/** The panel as {@link renderPanel} mounts it by default, but with `currentBook` open. */
function panelInBook(currentBook: string) {
  return (
    <PanelProviders overrides={{}}>
      <CatalogPanel
        currentBook={currentBook}
        liveSurfaceText={undriftedText}
        onClose={() => {}}
        onShowConcordance={() => {}}
        {...UNRESIZED_SPLIT}
        showMorphology
        sourceLanguageTag="el"
      />
    </PanelProviders>
  );
}

/**
 * The panel as the loader mounts it: conditionally rendered, so its own close control unmounts it
 * and reopening builds a fresh one. That arrangement is what makes the query controls ephemeral.
 */
function ReopenableCatalog() {
  const [isOpen, setIsOpen] = useState(true);
  return (
    <>
      <button data-testid="reopen-catalog" onClick={() => setIsOpen(true)} type="button">
        reopen
      </button>
      {isOpen && (
        <CatalogPanel
          currentBook="GEN"
          liveSurfaceText={undriftedText}
          onClose={() => setIsOpen(false)}
          onShowConcordance={() => {}}
          {...UNRESIZED_SPLIT}
          showMorphology
          sourceLanguageTag="el"
        />
      )}
    </>
  );
}

/** Renders the panel so a test can close and reopen it. */
function renderReopenablePanel(overrides: PanelOptions = {}) {
  return renderOver(
    overrides.analysis,
    <PanelProviders overrides={overrides}>
      <ReopenableCatalog />
    </PanelProviders>,
  );
}

/**
 * Edits a token's gloss in the store the panel is reading, standing in for the interlinear view
 * beside it. Does nothing until {@link GlossEditProbe} has mounted.
 */
let editGloss: (tokenRef: string, surfaceText: string, value: string) => void = () => {};

/** Publishes {@link editGloss}, standing in for the view that writes glosses beside the panel. */
function GlossEditProbe() {
  editGloss = useGlossDispatch();
  return undefined;
}

/** Renders the panel beside a probe that can edit the analysis it is listing. */
function renderPanelWithGlossEditing(overrides: PanelOptions = {}) {
  return renderOver(
    overrides.analysis,
    <PanelProviders overrides={overrides}>
      <GlossEditProbe />
      <CatalogPanel
        currentBook={overrides.currentBook ?? 'GEN'}
        liveSurfaceText={overrides.liveSurfaceText ?? undriftedText}
        onClose={overrides.onClose ?? (() => {})}
        onShowConcordance={overrides.onShowConcordance ?? (() => {})}
        {...UNRESIZED_SPLIT}
        showMorphology={overrides.showMorphology ?? true}
        sourceLanguageTag="el"
      />
    </PanelProviders>,
  );
}

/** The ids of the rows the list is showing, in the order it shows them. */
function listedAnalysisIds(): (string | undefined)[] {
  return screen.getAllByTestId('catalog-row').map((row) => row.dataset.analysisId);
}

/**
 * The search input, located by its placeholder — the only accessible name the platform `SearchBar`
 * gives its input, which takes no `aria-label` and puts its `id` on its wrapper.
 */
function searchBox(): HTMLElement {
  return screen.getByPlaceholderText('%interlinearizer_analysisCatalog_searchPlaceholder%');
}

/** Opens the filter popover, whose controls are mounted only while it is open. */
async function openFilters(): Promise<void> {
  await userEvent.click(screen.getByTestId('catalog-filters-button'));
}

/** Reads the catalog row for `analysisId`, failing the test when the list has no such row. */
/**
 * Opens a row's breakdown editor the way a reader does: by clicking the forms row of the breakdown
 * box, or the define-breakdown control where the analysis has no breakdown yet.
 */
async function openBreakdown(row: HTMLElement): Promise<void> {
  const defineControl = within(row).queryByTestId('catalog-row-breakdown-open');
  if (defineControl) {
    await userEvent.click(defineControl);
    return;
  }
  await userEvent.click(within(row).getAllByTestId('catalog-row-morpheme')[0]);
}

function rowFor(analysisId: string): HTMLElement {
  const row = screen
    .getAllByTestId('catalog-row')
    .find((candidate) => candidate.dataset.analysisId === analysisId);
  if (!row) throw new Error(`no catalog row for "${analysisId}"`);
  return row;
}

/** The detail pane, throwing unless it shows the analysis `analysisId`. */
function detailFor(analysisId: string): HTMLElement {
  const detail = screen.getByTestId('catalog-row-detail');
  if (detail.dataset.analysisId !== analysisId)
    throw new Error(`the detail shows "${detail.dataset.analysisId}", not "${analysisId}"`);
  return detail;
}

/** The analyses the open merge picker offers, in the order it lists them. */
function mergeCandidateIds(): (string | undefined)[] {
  return screen
    .getAllByTestId('catalog-merge-candidate')
    .map((candidate) => candidate.dataset.analysisId);
}

/** The open merge picker's summary cell for one analysis, to scope a query to. */
function mergeCandidateFor(analysisId: string): HTMLElement {
  const candidate = screen
    .getAllByTestId('catalog-merge-candidate')
    .find((element) => element.dataset.analysisId === analysisId);
  if (!candidate) throw new Error(`no merge candidate for "${analysisId}"`);
  return candidate;
}

/** One analysis's checkbox in the open merge panel, which says whether the merge folds it in. */
function mergeCheckFor(analysisId: string): HTMLElement {
  return within(mergeCandidateFor(analysisId)).getByTestId('catalog-merge-check');
}

/** The control that makes one analysis the survivor the rest merge into. */
function mergePromoteFor(analysisId: string): HTMLElement {
  return within(mergeCandidateFor(analysisId)).getByTestId('catalog-merge-promote');
}

/** How many times the panel has asked the host for a row's places. */
function timesPlacesSent(): number {
  return jest
    .mocked(papi.commands.sendCommand)
    .mock.calls.filter(([command]) => command === 'interlinearizer.getCatalogPlaces').length;
}

/** Has the host hold back a row's places until the returned call releases them. */
function holdPlaces(): () => void {
  const serve = jest.mocked(papi.commands.sendCommand).getMockImplementation();
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  jest.mocked(papi.commands.sendCommand).mockImplementation(async (...call) => {
    if (call[0] === 'interlinearizer.getCatalogPlaces') await held;
    return serve?.(...call);
  });
  return release;
}

/** The analysis ids of each gloss clear that the panel sent, in order. */
function clearedGlossIds(): unknown[] {
  return jest
    .mocked(papi.commands.sendCommand)
    .mock.calls.filter(([command]) => command === 'interlinearizer.clearAnalysisGlosses')
    .map(([, args]) => (typeof args === 'object' && args ? Reflect.get(args, 'analysisIds') : []));
}

describe('AnalysisCatalogPanel', () => {
  beforeEach(() => {
    claimedFocusRequest = undefined;
    editGloss = () => {};
    // The merge prompt is resolved because it reaches the reader as tooltip content, which the
    // platform stub refuses to render from an unresolved key.
    mockKeyAsValueLocalizedStrings({
      '%interlinearizer_analysisCatalog_mergePrompt%': 'Every use becomes the one you merge into.',
    });
    mockInterfaceLanguage();
  });

  describe('rows', () => {
    it('says the catalog is empty rather than leaving the panel blank', async () => {
      // A draft records nothing until the first gloss is entered, so the empty catalog is what most
      // readers open the panel to.
      await renderPanel({ analysis: emptyAnalysis() });

      expect(screen.queryAllByTestId('catalog-row')).toHaveLength(0);
      expect(screen.getByTestId('analysis-catalog-panel')).toHaveTextContent(
        '%interlinearizer_analysisCatalog_empty%',
      );
    });

    it('announces the empty catalog rather than leaving it to be noticed', async () => {
      await renderPanel({ analysis: emptyAnalysis() });

      expect(screen.getByRole('status')).toHaveTextContent(
        '%interlinearizer_analysisCatalog_empty%',
      );
    });

    it('offers no query controls over a draft that has recorded nothing', async () => {
      // Every control would narrow an empty listing, and a filter popover over nothing is an
      // invitation to a dead end.
      await renderPanel({ analysis: emptyAnalysis() });

      expect(screen.queryByTestId('catalog-sort')).not.toBeInTheDocument();
      expect(screen.queryByTestId('catalog-filters-button')).not.toBeInTheDocument();
    });

    it('keeps the query controls when a query rather than the draft emptied the listing', async () => {
      // The controls are the only way back to a listing a query has narrowed away, so the case that
      // looks emptiest is the one that most needs them.
      await renderPanel({
        analysis: {
          ...emptyAnalysis(),
          tokenAnalyses: [
            { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος', gloss: { en: 'word' } },
          ],
          tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0')],
        },
      });

      await userEvent.type(searchBox(), 'ζζζ');

      expect(screen.getByTestId('analysis-catalog-panel')).toHaveTextContent(
        '%interlinearizer_analysisCatalog_noMatches%',
      );
      expect(screen.getByTestId('catalog-sort')).toBeInTheDocument();
      expect(screen.getByTestId('catalog-filters-button')).toBeInTheDocument();
    });

    it('renders an analysis with its gloss and its usage counts inside and outside the book', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος', gloss: { en: 'word' } },
        ],
        tokenAnalysisLinks: [
          link('ta-1', 'GEN 1:1:0'),
          link('ta-1', 'GEN 1:2:4'),
          link('ta-1', 'EXO 3:14:8'),
        ],
      };
      await renderPanel({ analysis, currentBook: 'GEN' });

      const row = within(rowFor('ta-1'));
      expect(row.getByTestId('catalog-row-surface')).toHaveTextContent('λόγος');
      expect(row.getByTestId('catalog-row-gloss')).toHaveTextContent('word');
      expect(row.getByTestId('catalog-row-usage-count')).toHaveTextContent('3');
      expect(row.getByTestId('catalog-row-usage-count-in-book')).toHaveTextContent('2');
    });

    it('leads with the most-used analysis', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'rare', surfaceText: 'ἀρχῇ' },
          { ...FIXTURE_STAMPS, id: 'common', surfaceText: 'λόγος' },
        ],
        tokenAnalysisLinks: [
          link('rare', 'GEN 1:1:0'),
          link('common', 'GEN 1:2:0'),
          link('common', 'GEN 1:3:0'),
        ],
      };
      await renderPanel({ analysis });

      expect(screen.getAllByTestId('catalog-row').map((row) => row.dataset.analysisId)).toEqual([
        'common',
        'rare',
      ]);
    });

    it('lists the rows under an analysis language Intl cannot parse', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
        tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0')],
      };

      // Analysis languages are free text from the project modals, so a hand-typed tag reaches the
      // sort's collator unchecked. Throwing here would take the whole view down with it.
      await renderPanel({ analysis, analysisLanguage: 'en_US' });

      expect(within(rowFor('ta-1')).getByTestId('catalog-row-surface')).toHaveTextContent('λόγος');
    });

    it('names the book the per-book count is taken against rather than showing its code', async () => {
      mockKeyAsValueLocalizedStrings({
        '%interlinearizer_analysisCatalog_usageCountInBook%': 'Uses in {book}',
      });
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
        tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0')],
      };
      await renderPanel({ analysis, currentBook: 'GEN' });

      expect(screen.getByTestId('catalog-sort-column-usageCountInBook')).toHaveAccessibleName(
        'Uses in Genesis',
      );
    });

    it('marks an analysis with no gloss in the active language rather than leaving the cell blank', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        // A gloss in another language is still no gloss here: the row displays the active one.
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος', gloss: { fr: 'parole' } },
        ],
        tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0')],
      };
      await renderPanel({ analysis, analysisLanguage: 'en' });

      // The mocked hook yields raw keys, standing in for PAPI's async localization window.
      expect(within(rowFor('ta-1')).getByTestId('catalog-row-gloss')).toHaveTextContent('—');
    });

    it('marks an analysis with no gloss using the localized placeholder once it resolves', async () => {
      mockKeyAsValueLocalizedStrings({
        '%interlinearizer_analysisCatalog_noGloss%': '(no gloss)',
      });
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος', gloss: { fr: 'parole' } },
        ],
        tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0')],
      };
      await renderPanel({ analysis, analysisLanguage: 'en' });

      expect(within(rowFor('ta-1')).getByTestId('catalog-row-gloss')).toHaveTextContent(
        '(no gloss)',
      );
    });

    it('offers the surface form and gloss in full, both being truncated to one line', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος', gloss: { en: 'word' } },
        ],
        tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0')],
      };
      await renderPanel({ analysis });

      // The tooltip stub projects its content onto the trigger, hover having no jsdom equivalent.
      const row = within(rowFor('ta-1'));
      expect(row.getByTestId('catalog-row-surface')).toHaveAttribute('title', 'λόγος');
      expect(row.getByTestId('catalog-row-gloss')).toHaveAttribute('title', 'word');
    });
  });

  describe('searching', () => {
    /** Two analyses sharing no letter, so any query separates them. */
    const TWO_WORDS: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'logos', surfaceText: 'λόγος', gloss: { en: 'word' } },
        { ...FIXTURE_STAMPS, id: 'arche', surfaceText: 'ἀρχῇ', gloss: { en: 'beginning' } },
      ],
      tokenAnalysisLinks: [link('logos', 'GEN 1:1:0'), link('arche', 'GEN 1:2:0')],
    };

    it('narrows the list to the analyses a query matches', async () => {
      await renderPanel({ analysis: TWO_WORDS });

      await userEvent.type(searchBox(), 'begin');

      expect(listedAnalysisIds()).toEqual(['arche']);
    });

    it('forgets the query when the panel is closed and reopened', async () => {
      await renderReopenablePanel({ analysis: TWO_WORDS });
      await userEvent.type(searchBox(), 'begin');

      await userEvent.click(screen.getByTestId('analysis-catalog-close'));
      await userEvent.click(screen.getByTestId('reopen-catalog'));

      // A query that outlived the panel would reopen it onto a part of the list with nothing on
      // screen saying which part, so the state is deliberately tied to the mount.
      expect(searchBox()).toHaveValue('');
      expect(listedAnalysisIds()).toEqual(['arche', 'logos']);
    });

    it('says the query matched nothing rather than that the draft holds nothing', async () => {
      await renderPanel({ analysis: TWO_WORDS });

      await userEvent.type(searchBox(), 'ζζζ');

      const panel = screen.getByTestId('analysis-catalog-panel');
      expect(panel).toHaveTextContent('%interlinearizer_analysisCatalog_noMatches%');
      expect(panel).not.toHaveTextContent('%interlinearizer_analysisCatalog_empty%');
    });

    describe('by its owner', () => {
      /** Two analyses of one form, and one of another. */
      const TWO_FORMS: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'word-a', surfaceText: 'λόγος' },
          { ...FIXTURE_STAMPS, id: 'word-b', surfaceText: 'λόγος' },
          { ...FIXTURE_STAMPS, id: 'was', surfaceText: 'ἦν' },
        ],
        tokenAnalysisLinks: [link('was', 'GEN 1:2:0', 'stale')],
      };

      it('keeps only the rows the text it is handed matches', async () => {
        const ref = createRef<AnalysisCatalogPanelHandle>();
        await renderPanel({ ref, analysis: TWO_FORMS });

        act(() => ref.current?.searchFor('λόγος'));
        await settle();

        expect(searchBox()).toHaveValue('λόγος');
        expect(listedAnalysisIds().sort()).toEqual(['word-a', 'word-b']);
      });

      it('clears the filters that would hide those rows', async () => {
        const ref = createRef<AnalysisCatalogPanelHandle>();
        await renderPanel({ ref, analysis: TWO_FORMS });
        act(() => ref.current?.filterTo({ stale: true }));
        await settle();

        act(() => ref.current?.searchFor('λόγος'));
        await settle();

        expect(listedAnalysisIds().sort()).toEqual(['word-a', 'word-b']);
      });

      it('shows the detail of the analysis it is handed', async () => {
        const ref = createRef<AnalysisCatalogPanelHandle>();
        await renderPanel({ ref, analysis: TWO_FORMS });

        act(() => ref.current?.searchFor('λόγος', 'word-b'));
        await settle();

        expect(detailFor('word-b')).toBeInTheDocument();
      });

      describe('naming no analysis', () => {
        /** Two analyses of one form, `word-a` ranked first by its usage. */
        const RANKED: TextAnalysis = {
          ...emptyAnalysis(),
          tokenAnalyses: [
            { ...FIXTURE_STAMPS, id: 'word-a', surfaceText: 'λόγος' },
            { ...FIXTURE_STAMPS, id: 'word-b', surfaceText: 'λόγος' },
          ],
          tokenAnalysisLinks: [
            link('word-a', 'GEN 1:1:0'),
            link('word-a', 'GEN 1:2:0'),
            link('word-b', 'GEN 1:3:0'),
          ],
        };

        it('shows the first row of a new query, though the pick still matches it', async () => {
          const ref = createRef<AnalysisCatalogPanelHandle>();
          await renderPanel({ ref, analysis: RANKED });
          act(() => ref.current?.searchFor('λόγ', 'word-b'));
          await settle();

          act(() => ref.current?.searchFor('λόγος'));
          await settle();

          expect(detailFor('word-a')).toBeInTheDocument();
        });

        it('shows the first row when the query is the one already listed', async () => {
          const ref = createRef<AnalysisCatalogPanelHandle>();
          await renderPanel({ ref, analysis: RANKED });
          act(() => ref.current?.searchFor('λόγος', 'word-b'));
          await settle();

          act(() => ref.current?.searchFor('λόγος'));
          await settle();

          expect(detailFor('word-a')).toBeInTheDocument();
        });

        it('leaves the pick to the reader once they type over its query', async () => {
          const ref = createRef<AnalysisCatalogPanelHandle>();
          await renderPanel({ ref, analysis: RANKED });
          act(() => ref.current?.searchFor('λόγ', 'word-b'));
          await settle();

          // Typed in the same act, so the query changes before the owner's rows arrive.
          act(() => {
            ref.current?.searchFor('λόγος');
            fireEvent.change(searchBox(), { target: { value: 'λό' } });
          });
          await settle();
          await userEvent.type(searchBox(), 'γος');
          await settle();

          expect(detailFor('word-b')).toBeInTheDocument();
        });
      });
    });
  });

  describe('sorting', () => {
    /**
     * Three analyses whose usage, form and gloss orders all differ. The gloss order is the usage
     * order reversed, so only a form sort cannot pass as a reversal.
     */
    const THREE: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'once', surfaceText: 'γῆ', gloss: { en: 'apple' } },
        { ...FIXTURE_STAMPS, id: 'thrice', surfaceText: 'λόγος', gloss: { en: 'cherry' } },
        { ...FIXTURE_STAMPS, id: 'twice', surfaceText: 'ἀρχῇ', gloss: { en: 'banana' } },
      ],
      tokenAnalysisLinks: [
        link('once', 'GEN 1:1:0'),
        link('twice', 'GEN 1:2:0'),
        link('twice', 'GEN 1:3:0'),
        link('thrice', 'GEN 1:4:0'),
        link('thrice', 'GEN 1:5:0'),
        link('thrice', 'GEN 1:6:0'),
      ],
    };

    it('reorders the rows when a different sort is chosen', async () => {
      await renderPanel({ analysis: THREE });
      expect(listedAnalysisIds()).toEqual(['thrice', 'twice', 'once']);

      await userEvent.click(screen.getByTestId('catalog-sort-gloss'));

      expect(listedAnalysisIds()).toEqual(['once', 'twice', 'thrice']);
    });

    it('reorders the rows when a column header is clicked', async () => {
      await renderPanel({ analysis: THREE });

      await userEvent.click(screen.getByTestId('catalog-sort-column-surfaceText'));

      expect(listedAnalysisIds()).toEqual(['twice', 'once', 'thrice']);
    });

    it('says the catalog could not be loaded when a re-sort fails, keeping the rows', async () => {
      await renderPanel({ analysis: THREE });
      const before = listedAnalysisIds();
      failingOnce('interlinearizer.getCatalogRows');

      await userEvent.click(screen.getByTestId('catalog-sort-column-gloss'));
      await settle();

      expect(listedAnalysisIds()).toEqual(before);
      expect(screen.getByRole('alert')).toHaveTextContent(
        '%interlinearizer_analysisCatalog_loadFailed%',
      );
    });

    it('applies a failed re-sort once it is tried again', async () => {
      await renderPanel({ analysis: THREE });
      failingOnce('interlinearizer.getCatalogRows');
      await userEvent.click(screen.getByTestId('catalog-sort-column-surfaceText'));
      await settle();

      await userEvent.click(
        screen.getByRole('button', { name: '%interlinearizer_analysisCatalog_retry%' }),
      );
      await settle();

      expect(listedAnalysisIds()).toEqual(['twice', 'once', 'thrice']);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it("shows a clicked column header's sort as chosen in the menu", async () => {
      await renderPanel({ analysis: THREE });

      await userEvent.click(screen.getByTestId('catalog-sort-column-gloss'));

      expect(screen.getByTestId('catalog-sort-gloss')).toHaveAttribute('aria-selected', 'true');
    });

    it("reverses the rows when the sorted column's header is clicked", async () => {
      await renderPanel({ analysis: THREE });

      await userEvent.click(screen.getByTestId('catalog-sort-column-usageCount'));

      expect(listedAnalysisIds()).toEqual(['once', 'twice', 'thrice']);
      expect(
        screen.getByRole('columnheader', {
          name: '%interlinearizer_analysisCatalog_column_total%',
        }),
      ).toHaveAttribute('aria-sort', 'ascending');
    });

    it('drops the reversal when a sort is chosen from the menu', async () => {
      await renderPanel({ analysis: THREE });
      await userEvent.click(screen.getByTestId('catalog-sort-column-usageCount'));

      await userEvent.click(screen.getByTestId('catalog-sort-surfaceText'));

      // Reversed, the forms would run λόγος, γῆ, ἀρχῇ.
      expect(listedAnalysisIds()).toEqual(['twice', 'once', 'thrice']);
    });

    it('drops the reversal when the reversed sort is chosen again from the menu', async () => {
      await renderPanel({ analysis: THREE });
      await userEvent.click(screen.getByTestId('catalog-sort-column-usageCount'));
      expect(listedAnalysisIds()).toEqual(['once', 'twice', 'thrice']);

      await userEvent.click(screen.getByTestId('catalog-sort-usageCount'));

      expect(listedAnalysisIds()).toEqual(['thrice', 'twice', 'once']);
    });

    it('selects no option in the menu while the listing is reversed', async () => {
      await renderPanel({ analysis: THREE });

      await userEvent.click(screen.getByTestId('catalog-sort-column-usageCount'));

      expect(
        within(screen.getByRole('listbox')).queryAllByRole('option', { selected: true }),
      ).toHaveLength(0);
    });

    it('names the book the per-book sort is taken against rather than showing its code', async () => {
      mockKeyAsValueLocalizedStrings({
        '%interlinearizer_analysisCatalog_sort_usageCountInBook%': 'Most used in {book}',
      });
      // The panel is given a book code, so an option reading "Most used in GEN" is the failure the
      // resolved name is asserted against.
      await renderPanel({ analysis: THREE, currentBook: 'GEN' });

      expect(screen.getByTestId('catalog-sort-usageCountInBook')).toHaveTextContent(
        'Most used in Genesis',
      );
    });

    describe('alongside the unused-only filter', () => {
      // Built by hand because no write path produces an unused analysis.
      const WITH_UNUSED: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'used', surfaceText: 'λόγος' },
          { ...FIXTURE_STAMPS, id: 'unused', surfaceText: 'ἦν' },
        ],
        tokenAnalysisLinks: [link('used', 'GEN 1:1:0')],
      };

      const USAGE_SORT_KEYS = ['usageCount', 'usageCountInBook', 'firstUsage'];

      async function keepOnlyUnused() {
        await openFilters();
        await userEvent.click(
          screen.getByRole('checkbox', {
            name: '%interlinearizer_analysisCatalog_filter_zeroUsages%',
          }),
        );
      }

      it.each(USAGE_SORT_KEYS)(
        'offers the %s sort while the unused-only filter is off',
        async (sortKey) => {
          await renderPanel({ analysis: WITH_UNUSED });

          expect(screen.getByTestId(`catalog-sort-${sortKey}`)).toBeEnabled();
        },
      );

      it.each(USAGE_SORT_KEYS)(
        'disables the %s sort while the unused-only filter is on',
        async (sortKey) => {
          await renderPanel({ analysis: WITH_UNUSED });

          await keepOnlyUnused();

          expect(screen.getByTestId(`catalog-sort-${sortKey}`)).toBeDisabled();
        },
      );

      it('disables the usage count column header while the unused-only filter is on', async () => {
        await renderPanel({ analysis: WITH_UNUSED });

        await keepOnlyUnused();

        expect(screen.getByTestId('catalog-sort-column-usageCount')).toBeDisabled();
      });

      it.each(['surfaceText', 'gloss'])(
        'offers the %s sort while the unused-only filter is on',
        async (sortKey) => {
          await renderPanel({ analysis: WITH_UNUSED });

          await keepOnlyUnused();

          expect(screen.getByTestId(`catalog-sort-${sortKey}`)).toBeEnabled();
        },
      );

      it.each(USAGE_SORT_KEYS)(
        'falls back to the form sort when the filter turns on under the %s sort',
        async (sortKey) => {
          await renderPanel({ analysis: WITH_UNUSED });
          await userEvent.click(screen.getByTestId(`catalog-sort-${sortKey}`));

          await keepOnlyUnused();

          expect(screen.getByTestId('catalog-sort-surfaceText')).toHaveAttribute(
            'aria-selected',
            'true',
          );
        },
      );
    });
  });

  describe('filtering', () => {
    /** One analysis used only in GEN and one used only in EXO, so a book choice separates them. */
    const PER_BOOK: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'in-gen', surfaceText: 'γῆ' },
        { ...FIXTURE_STAMPS, id: 'in-exo', surfaceText: 'λόγος' },
      ],
      tokenAnalysisLinks: [link('in-gen', 'GEN 1:1:0'), link('in-exo', 'EXO 3:14:0')],
    };

    it('narrows the list to the analyses used in a chosen book', async () => {
      await renderPanel({ analysis: PER_BOOK });
      await openFilters();

      await userEvent.click(screen.getByRole('option', { name: 'EXO' }));

      expect(listedAnalysisIds()).toEqual(['in-exo']);
    });

    it('restores the full list when the last book choice is cleared', async () => {
      await renderPanel({ analysis: PER_BOOK });
      await openFilters();
      await userEvent.click(screen.getByRole('option', { name: 'EXO' }));
      await waitFor(() => expect(listedAnalysisIds()).toEqual(['in-exo']));

      await userEvent.click(screen.getByRole('option', { name: 'EXO' }));

      // An empty selection reads as no filter at all rather than as one nothing satisfies, so
      // deselecting the last choice is how a reader gets the whole draft back.
      await waitFor(() => expect(listedAnalysisIds()).toEqual(['in-gen', 'in-exo']));
    });

    it('releases a chosen book the draft has since stopped using', async () => {
      const analysis: TextAnalysis = {
        ...PER_BOOK,
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'in-gen', surfaceText: 'γῆ' },
          // Its gloss is the whole of its content, so clearing that empties the analysis and the
          // draft stops covering EXO at all.
          { ...FIXTURE_STAMPS, id: 'in-exo', surfaceText: 'λόγος', gloss: { en: 'word' } },
        ],
      };
      await renderPanelWithGlossEditing({ analysis });
      await openFilters();
      await userEvent.click(screen.getByRole('option', { name: 'EXO' }));

      act(() => editGloss('EXO 3:14:0', 'λόγος', ''));

      await settle();

      // The books facet is down to one choice and offers none of its own, so the selection it was
      // narrowing by is spent rather than left on screen to be cleared by hand.
      expect(screen.queryByRole('option', { name: 'EXO' })).not.toBeInTheDocument();
    });

    it('restores the list when a chosen book the draft stopped using is withdrawn', async () => {
      const analysis: TextAnalysis = {
        ...PER_BOOK,
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'in-gen', surfaceText: 'γῆ' },
          { ...FIXTURE_STAMPS, id: 'in-exo', surfaceText: 'λόγος', gloss: { en: 'word' } },
        ],
      };
      await renderPanelWithGlossEditing({ analysis });
      await openFilters();
      await userEvent.click(screen.getByRole('option', { name: 'EXO' }));

      act(() => editGloss('EXO 3:14:0', 'λόγος', ''));

      await settle();

      // Releasing the filter has to widen the list on its own, or the reader is left with an empty
      // list and no way back to the draft.
      expect(listedAnalysisIds()).toEqual(['in-gen']);
    });

    it('tells a recorded value apart from the choice named for carrying none', async () => {
      mockKeyAsValueLocalizedStrings({
        '%interlinearizer_analysisCatalog_filter_untagged%': '(none)',
        '%interlinearizer_analysisCatalog_filter_recordedValue%': '{value} (recorded value)',
      });
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          // A part of speech spelled exactly like the label the untagged choice carries.
          { ...FIXTURE_STAMPS, id: 'named', surfaceText: 'λόγος', pos: '(none)' },
          { ...FIXTURE_STAMPS, id: 'untagged', surfaceText: 'ἦν' },
        ],
        tokenAnalysisLinks: [link('named', 'GEN 1:1:0'), link('untagged', 'GEN 1:2:0')],
      };
      await renderPanel({ analysis });
      await openFilters();

      await userEvent.click(screen.getByRole('option', { name: '(none)' }));

      // Two choices sharing a label leave one of them unselectable, so a value that reads as the
      // untagged label has to be told apart from it.
      expect(listedAnalysisIds()).toEqual(['untagged']);
      expect(screen.getByRole('option', { name: '(none) (recorded value)' })).toBeInTheDocument();
    });

    it('tells a recorded value apart from another value already marked as recorded', async () => {
      mockKeyAsValueLocalizedStrings({
        '%interlinearizer_analysisCatalog_filter_untagged%': '(none)',
        '%interlinearizer_analysisCatalog_filter_recordedValue%': '{value} (recorded value)',
      });
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          // A part of speech spelled like the untagged label, beside one spelled like the marking
          // that tells it apart.
          { ...FIXTURE_STAMPS, id: 'plain', surfaceText: 'λόγος', pos: '(none)' },
          {
            ...FIXTURE_STAMPS,
            id: 'marked',
            surfaceText: 'ἦν',
            pos: '(none) (recorded value)',
          },
        ],
        tokenAnalysisLinks: [link('plain', 'GEN 1:1:0'), link('marked', 'GEN 1:2:0')],
      };
      await renderPanel({ analysis });
      await openFilters();

      // The value recorded verbatim keeps this spelling, so this is the option a single marking
      // would have collided with.
      await userEvent.click(screen.getByRole('option', { name: '(none) (recorded value)' }));

      expect(listedAnalysisIds()).toEqual(['marked']);
    });

    it('offers a value recorded with surrounding whitespace under a name that can be chosen', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          // A part of speech is free-form and reaches the draft as its source system recorded it,
          // so it can carry whitespace the control trims off the name it reports back — leaving a
          // choice the control cannot resolve unless it was offered under the trimmed spelling.
          { ...FIXTURE_STAMPS, id: 'padded', surfaceText: 'λόγος', pos: ' noun ' },
          { ...FIXTURE_STAMPS, id: 'verb', surfaceText: 'ἦν', pos: 'verb' },
        ],
        tokenAnalysisLinks: [link('padded', 'GEN 1:1:0'), link('verb', 'GEN 1:2:0')],
      };
      await renderPanel({ analysis });
      await openFilters();

      await userEvent.click(screen.getByRole('option', { name: 'noun' }));

      expect(listedAnalysisIds()).toEqual(['padded']);
    });

    it('offers a marking that pads what it wraps under a name that can be chosen', async () => {
      mockKeyAsValueLocalizedStrings({
        '%interlinearizer_analysisCatalog_filter_recordedValue%': '  {value} (recorded value)  ',
      });
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          // These agree once trimmed, so one has to be marked. Choices are offered in the order the
          // values sort in, where the leading space sorts first — leaving the padded value under
          // the plain name and this one under the marking.
          { ...FIXTURE_STAMPS, id: 'plain', surfaceText: 'λόγος', pos: 'noun' },
          { ...FIXTURE_STAMPS, id: 'padded', surfaceText: 'ἦν', pos: ' noun ' },
        ],
        tokenAnalysisLinks: [link('plain', 'GEN 1:1:0'), link('padded', 'GEN 1:2:0')],
      };
      await renderPanel({ analysis });
      await openFilters();

      await userEvent.click(screen.getByRole('option', { name: 'noun (recorded value)' }));

      expect(listedAnalysisIds()).toEqual(['plain']);
    });

    it('tells a value recorded as whitespace apart from one recorded as empty', async () => {
      mockKeyAsValueLocalizedStrings({
        '%interlinearizer_analysisCatalog_filter_empty%': '(empty)',
        '%interlinearizer_analysisCatalog_filter_recordedValue%': '{value} (recorded value)',
      });
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'blank', surfaceText: 'λόγος', pos: '' },
          // Nothing is left of this once trimmed, so it has no name of its own to be offered under.
          { ...FIXTURE_STAMPS, id: 'spaces', surfaceText: 'ἦν', pos: '   ' },
        ],
        tokenAnalysisLinks: [link('blank', 'GEN 1:1:0'), link('spaces', 'GEN 1:2:0')],
      };
      await renderPanel({ analysis });
      await openFilters();

      await userEvent.click(screen.getByRole('option', { name: '(empty) (recorded value)' }));

      expect(listedAnalysisIds()).toEqual(['spaces']);
    });

    it('numbers a value rather than spinning when the marking cannot tell it apart', async () => {
      // A localization that drops `{value}` leaves the marking spelling whatever name it was given,
      // so repeating it can never clear a collision. Numbering does not go through the marking, so
      // it tells the two apart whatever the translation says — and the panel renders, where a
      // render that never returns takes the whole WebView down with it.
      mockKeyAsValueLocalizedStrings({
        '%interlinearizer_analysisCatalog_filter_untagged%': '(none)',
        '%interlinearizer_analysisCatalog_filter_recordedValue%': '{value}',
      });
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'named', surfaceText: 'λόγος', pos: '(none)' },
          { ...FIXTURE_STAMPS, id: 'untagged', surfaceText: 'ἦν' },
        ],
        tokenAnalysisLinks: [link('named', 'GEN 1:1:0'), link('untagged', 'GEN 1:2:0')],
      };
      await renderPanel({ analysis });
      await openFilters();

      await userEvent.click(screen.getByRole('option', { name: '(none) (2)' }));

      expect(listedAnalysisIds()).toEqual(['named']);
    });

    it('counts past a numbered name another value already holds', async () => {
      // A marking spelling a constant collides with itself, so more than one value falls through
      // to numbering and they have to count past each other rather than each start over.
      mockKeyAsValueLocalizedStrings({
        '%interlinearizer_analysisCatalog_filter_empty%': '(empty)',
        '%interlinearizer_analysisCatalog_filter_recordedValue%': 'recorded',
      });
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'blank', surfaceText: 'λόγος', pos: '' },
          { ...FIXTURE_STAMPS, id: 'one-space', surfaceText: 'ἦν', pos: ' ' },
          { ...FIXTURE_STAMPS, id: 'two-spaces', surfaceText: 'λίθος', pos: '  ' },
          { ...FIXTURE_STAMPS, id: 'three-spaces', surfaceText: 'ἀρχή', pos: '   ' },
        ],
        tokenAnalysisLinks: [
          link('blank', 'GEN 1:1:0'),
          link('one-space', 'GEN 1:2:0'),
          link('two-spaces', 'GEN 1:3:0'),
          link('three-spaces', 'GEN 1:4:0'),
        ],
      };
      await renderPanel({ analysis });
      await openFilters();

      await userEvent.click(screen.getByRole('option', { name: '(empty) (3)' }));

      expect(listedAnalysisIds()).toEqual(['three-spaces']);
    });

    it('names the language the gloss filter asks about, in the interface language', async () => {
      mockInterfaceLanguage(['es']);
      mockKeyAsValueLocalizedStrings({
        '%interlinearizer_analysisCatalog_filter_gloss_lacks%': 'Missing gloss in {language}',
      });
      await renderPanel({ analysis: PER_BOOK, analysisLanguage: 'fr' });

      await openFilters();

      // A reader who never chose the tag has no reason to recognize it, and a name taken from the
      // host's own locale would read in one language beside a label resolved in another — the
      // platform's interface language being a setting the host locale does not follow.
      expect(screen.getByTestId('catalog-filter-gloss-lacks')).toHaveTextContent(
        'Missing gloss in francés',
      );
    });

    it('narrows the list to the analyses carrying a chosen part of speech', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'noun', surfaceText: 'λόγος', pos: 'noun' },
          { ...FIXTURE_STAMPS, id: 'verb', surfaceText: 'ἦν', pos: 'verb' },
        ],
        tokenAnalysisLinks: [link('noun', 'GEN 1:1:0'), link('verb', 'GEN 1:2:0')],
      };
      await renderPanel({ analysis });
      await openFilters();

      await userEvent.click(screen.getByRole('option', { name: 'verb' }));

      expect(listedAnalysisIds()).toEqual(['verb']);
    });

    it('narrows the list to the analyses carrying no part of speech at all', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'tagged', surfaceText: 'λόγος', pos: 'noun' },
          { ...FIXTURE_STAMPS, id: 'untagged', surfaceText: 'ἦν' },
        ],
        tokenAnalysisLinks: [link('tagged', 'GEN 1:1:0'), link('untagged', 'GEN 1:2:0')],
      };
      await renderPanel({ analysis });
      await openFilters();

      // Carrying no value is a choice of its own, which is what lets a reader ask which analyses
      // still need the field rather than only which already carry a given value.
      await userEvent.click(
        screen.getByRole('option', {
          name: '%interlinearizer_analysisCatalog_filter_untagged%',
        }),
      );

      expect(listedAnalysisIds()).toEqual(['untagged']);
    });

    it('narrows the list to the analyses carrying a chosen confidence', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'sure', surfaceText: 'λόγος', confidence: 'high' },
          { ...FIXTURE_STAMPS, id: 'unsure', surfaceText: 'ἦν', confidence: 'guess' },
        ],
        tokenAnalysisLinks: [link('sure', 'GEN 1:1:0'), link('unsure', 'GEN 1:2:0')],
      };
      await renderPanel({ analysis });
      await openFilters();

      // Confidence is a closed vocabulary, so unlike a part of speech it is offered under a
      // localized name rather than under the value the record stores.
      await userEvent.click(
        screen.getByRole('option', {
          name: '%interlinearizer_analysisCatalog_confidence_guess%',
        }),
      );

      expect(listedAnalysisIds()).toEqual(['unsure']);
    });

    it('narrows the list to the analyses carrying a chosen value of a named feature', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          {
            ...FIXTURE_STAMPS,
            id: 'nom',
            surfaceText: 'λόγος',
            features: { case: 'nominative' },
          },
          { ...FIXTURE_STAMPS, id: 'gen', surfaceText: 'λόγου', features: { case: 'genitive' } },
        ],
        tokenAnalysisLinks: [link('nom', 'GEN 1:1:0'), link('gen', 'GEN 1:2:0')],
      };
      await renderPanel({ analysis });
      await openFilters();

      // A feature's name and values are both free text out of the data, so each named feature
      // raises its own control, under its own name.
      await userEvent.click(screen.getByRole('option', { name: 'genitive' }));

      expect(listedAnalysisIds()).toEqual(['gen']);
    });

    it('narrows the list to the analyses carrying a feature value that is the empty string', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'blank', surfaceText: 'λόγος', features: { case: '' } },
          { ...FIXTURE_STAMPS, id: 'gen', surfaceText: 'λόγου', features: { case: 'genitive' } },
        ],
        tokenAnalysisLinks: [link('blank', 'GEN 1:1:0'), link('gen', 'GEN 1:2:0')],
      };
      await renderPanel({ analysis });
      await openFilters();

      // Feature values are free text, so one may be the empty string, which the control can
      // neither label nor carry as itself.
      const feature = within(screen.getByTestId('catalog-filter-feature-case'));
      await userEvent.click(
        feature.getByRole('option', {
          name: '%interlinearizer_analysisCatalog_filter_empty%',
        }),
      );

      expect(listedAnalysisIds()).toEqual(['blank']);
    });

    // The platform combo box resolves a click by matching the label back to its entry, so a real
    // value reading exactly as the untagged placeholder would otherwise take that choice's clicks.
    /** Two analyses in two books, so the books facet is offered and one edit can collapse it. */
    const TWO_BOOKS: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'in-gen', surfaceText: 'λόγος', gloss: { en: 'word' } },
        { ...FIXTURE_STAMPS, id: 'in-exo', surfaceText: 'ἦν', gloss: { en: 'was' } },
      ],
      tokenAnalysisLinks: [link('in-gen', 'GEN 1:1:0'), link('in-exo', 'EXO 1:1:0')],
    };

    /** Renders {@link TWO_BOOKS} with the books trigger's strings and opens the filters. */
    async function openBooksFilter(): Promise<ReturnType<typeof within>> {
      mockKeyAsValueLocalizedStrings({
        '%interlinearizer_analysisCatalog_filter_selection%': '{label}: {values}',
        '%interlinearizer_analysisCatalog_filter_books%': 'Books',
        '%interlinearizer_analysisCatalog_filter_allBooks%': 'All',
      });
      await renderPanelWithGlossEditing({ analysis: TWO_BOOKS, analysisLanguage: 'en' });
      await openFilters();
      return within(screen.getByTestId('catalog-filter-books'));
    }

    it('names the chosen books on the books trigger', async () => {
      const books = await openBooksFilter();

      await userEvent.click(books.getByRole('option', { name: 'EXO' }));

      expect(books.getByRole('combobox')).toHaveTextContent('Books: EXO');
    });

    it('says all on the books trigger once every book is chosen', async () => {
      const books = await openBooksFilter();

      await userEvent.click(books.getByRole('option', { name: 'EXO' }));
      await userEvent.click(books.getByRole('option', { name: 'GEN' }));

      expect(books.getByRole('combobox')).toHaveTextContent('Books: All');
    });

    // An edit beside the panel can remove the last row carrying a chosen value, which takes that
    // facet's control off screen. Holding the choice would narrow the list to nothing with no
    // control left to widen it back by.
    it('releases a book filter once an edit leaves that facet with nothing to offer', async () => {
      await renderPanelWithGlossEditing({ analysis: TWO_BOOKS, analysisLanguage: 'en' });
      await openFilters();
      const books = within(screen.getByTestId('catalog-filter-books'));
      await userEvent.click(books.getByRole('option', { name: 'EXO' }));
      expect(listedAnalysisIds()).toEqual(['in-exo']);

      // Clearing its only gloss empties the payload, which drops the analysis and its link.
      act(() => editGloss('EXO 1:1:0', 'ἦν', ''));
      await settle();

      expect(listedAnalysisIds()).toEqual(['in-gen']);
    });

    // A withdrawn choice is spent, not merely unused: held, it would come back with its facet and
    // narrow the listing by a filter the reader had already watched release.
    it('leaves a released book filter released once the edge that withdrew it is undone', async () => {
      await renderPanelWithGlossEditing({ analysis: TWO_BOOKS, analysisLanguage: 'en' });
      await openFilters();
      const books = within(screen.getByTestId('catalog-filter-books'));
      await userEvent.click(books.getByRole('option', { name: 'EXO' }));
      act(() => editGloss('EXO 1:1:0', 'ἦν', ''));
      await settle();
      expect(listedAnalysisIds()).toEqual(['in-gen']);

      // Glossing it again analyzes the token afresh — a new payload under a new id, so the restored
      // row is matched on count rather than named — and raises the books facet that offers EXO.
      act(() => editGloss('EXO 1:1:0', 'ἦν', 'was'));
      await settle();

      expect(listedAnalysisIds()).toHaveLength(2);
      expect(listedAnalysisIds()).toContain('in-gen');
    });

    it('stops counting a filter the facets have withdrawn as active', async () => {
      await renderPanelWithGlossEditing({ analysis: TWO_BOOKS, analysisLanguage: 'en' });
      await openFilters();
      const books = within(screen.getByTestId('catalog-filter-books'));
      await userEvent.click(books.getByRole('option', { name: 'EXO' }));

      act(() => editGloss('EXO 1:1:0', 'ἦν', ''));

      await settle();

      expect(screen.getByTestId('catalog-filters-button')).toHaveTextContent(
        '%interlinearizer_analysisCatalog_filters%',
      );
    });

    it('tells the untagged choice apart from a value that reads the same', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          {
            ...FIXTURE_STAMPS,
            id: 'named',
            surfaceText: 'λόγος',
            pos: '%interlinearizer_analysisCatalog_filter_untagged%',
          },
          { ...FIXTURE_STAMPS, id: 'untagged', surfaceText: 'ἦν' },
        ],
        tokenAnalysisLinks: [link('named', 'GEN 1:1:0'), link('untagged', 'GEN 1:2:0')],
      };
      await renderPanel({ analysis });
      await openFilters();

      // The untagged choice keeps the plain label and the value reading the same is marked as a
      // recorded value, so an exact match on the label reaches the choice rather than the value.
      const pos = within(screen.getByTestId('catalog-filter-pos'));
      await userEvent.click(
        pos.getByRole('option', { name: '%interlinearizer_analysisCatalog_filter_untagged%' }),
      );

      expect(listedAnalysisIds()).toEqual(['untagged']);
    });

    it('offers no book choice for a draft confined to one book', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'γῆ' },
          { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'λόγος' },
        ],
        tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0'), link('ta-2', 'GEN 1:2:0')],
      };
      await renderPanel({ analysis });

      await openFilters();

      // One book is the state every row is already in, so choosing it would narrow nothing.
      expect(
        within(screen.getByTestId('catalog-filters-panel')).queryByTestId('catalog-filter-books'),
      ).not.toBeInTheDocument();
    });

    it('offers no choices for the fields nothing has recorded', async () => {
      await renderPanel({ analysis: PER_BOOK });

      await openFilters();

      // No write path records a part of speech, a confidence, or a feature yet, so every row is
      // untagged for each of them and the facets are rightly absent rather than offering "(none)"
      // alone — the tested-for outcome, not a gap in the controls.
      const panel = within(screen.getByTestId('catalog-filters-panel'));
      expect(panel.queryByTestId('catalog-filter-pos')).not.toBeInTheDocument();
      expect(panel.queryByTestId('catalog-filter-confidence')).not.toBeInTheDocument();
      expect(panel.queryAllByTestId(/^catalog-filter-feature-/)).toHaveLength(0);
    });

    /** One analysis glossed in English and one only in French, so the gloss filter separates them. */
    const PER_GLOSS: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'glossed', surfaceText: 'λόγος', gloss: { en: 'word' } },
        // A gloss in another language is no gloss here: the filter reads the active one.
        { ...FIXTURE_STAMPS, id: 'elsewhere', surfaceText: 'ἦν', gloss: { fr: 'était' } },
      ],
      tokenAnalysisLinks: [link('glossed', 'GEN 1:1:0'), link('elsewhere', 'GEN 1:2:0')],
    };

    it('narrows the list to the analyses with no gloss in the active language', async () => {
      await renderPanel({ analysis: PER_GLOSS, analysisLanguage: 'en' });
      await openFilters();

      await userEvent.click(screen.getByTestId('catalog-filter-gloss-lacks'));

      await waitFor(() => expect(listedAnalysisIds()).toEqual(['elsewhere']));
    });

    it('narrows the list to the analyses with a gloss in the active language', async () => {
      await renderPanel({ analysis: PER_GLOSS, analysisLanguage: 'en' });
      await openFilters();

      await userEvent.click(screen.getByTestId('catalog-filter-gloss-has'));

      expect(listedAnalysisIds()).toEqual(['glossed']);
    });

    it('lifts the gloss filter when its either choice is picked', async () => {
      await renderPanel({ analysis: PER_GLOSS, analysisLanguage: 'en' });
      await openFilters();
      await userEvent.click(screen.getByTestId('catalog-filter-gloss-has'));
      await waitFor(() => expect(listedAnalysisIds()).toEqual(['glossed']));

      await userEvent.click(screen.getByTestId('catalog-filter-gloss-any'));

      await waitFor(() => expect(listedAnalysisIds()).toEqual(['elsewhere', 'glossed']));
    });

    /** One analysis broken into morphemes and one not, so the breakdown filter separates them. */
    const PER_BREAKDOWN: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        {
          ...FIXTURE_STAMPS,
          id: 'analyzed',
          surfaceText: 'λόγος',
          morphemes: [{ ...FIXTURE_STAMPS, id: 'm-1', form: 'λογ', writingSystem: 'el' }],
        },
        { ...FIXTURE_STAMPS, id: 'whole', surfaceText: 'ἦν' },
      ],
      tokenAnalysisLinks: [link('analyzed', 'GEN 1:1:0'), link('whole', 'GEN 1:2:0')],
    };

    it('narrows the list to the analyses carrying a morpheme breakdown', async () => {
      await renderPanel({ analysis: PER_BREAKDOWN });
      await openFilters();

      await userEvent.click(screen.getByTestId('catalog-filter-morphemes-has'));

      expect(listedAnalysisIds()).toEqual(['analyzed']);
    });

    it('narrows the list to the analyses carrying no morpheme breakdown', async () => {
      await renderPanel({ analysis: PER_BREAKDOWN });
      await openFilters();

      await userEvent.click(screen.getByTestId('catalog-filter-morphemes-lacks'));

      expect(listedAnalysisIds()).toEqual(['whole']);
    });

    it('restores the full list when the breakdown filter is set back to either', async () => {
      await renderPanel({ analysis: PER_BREAKDOWN });
      await openFilters();
      await userEvent.click(screen.getByTestId('catalog-filter-morphemes-has'));
      await waitFor(() => expect(listedAnalysisIds()).toEqual(['analyzed']));

      await userEvent.click(screen.getByTestId('catalog-filter-morphemes-any'));

      // Ordered by form under the source language's collation, eta before lambda.
      await waitFor(() => expect(listedAnalysisIds()).toEqual(['whole', 'analyzed']));
    });

    it('offers no breakdown filter to a project that does not break words into morphemes', async () => {
      await renderPanel({ analysis: PER_BREAKDOWN, showMorphology: false });

      await openFilters();

      expect(screen.queryByTestId('catalog-filter-morphemes')).not.toBeInTheDocument();
    });

    it('keeps the breakdown filter while it narrows the list, morphology off', async () => {
      // Turning the setting off behind a filter already set would otherwise leave the list narrowed
      // with no control on screen to clear it by.
      const { rerender } = await renderPanel({ analysis: PER_BREAKDOWN });
      await openFilters();
      await userEvent.click(screen.getByTestId('catalog-filter-morphemes-has'));

      rerender(
        <PanelProviders overrides={{ analysis: PER_BREAKDOWN }}>
          <CatalogPanel
            currentBook="GEN"
            liveSurfaceText={undriftedText}
            onClose={() => {}}
            onShowConcordance={() => {}}
            {...UNRESIZED_SPLIT}
            showMorphology={false}
            sourceLanguageTag="el"
          />
        </PanelProviders>,
      );
      await settle();

      expect(screen.getByTestId('catalog-filter-morphemes')).toBeInTheDocument();
      expect(listedAnalysisIds()).toEqual(['analyzed']);
    });

    it('keeps only the analyses nothing uses', async () => {
      // Built by hand because no write path produces an unused analysis: detaching the last link
      // drops the payload with it.
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'used', surfaceText: 'λόγος' },
          { ...FIXTURE_STAMPS, id: 'unused', surfaceText: 'ἦν' },
        ],
        tokenAnalysisLinks: [link('used', 'GEN 1:1:0')],
      };
      await renderPanel({ analysis });
      await openFilters();

      await userEvent.click(
        screen.getByRole('checkbox', {
          name: '%interlinearizer_analysisCatalog_filter_zeroUsages%',
        }),
      );

      expect(listedAnalysisIds()).toEqual(['unused']);
    });

    it('says how many filters are narrowing the list', async () => {
      // The count is the only thing on screen saying the list is narrowed once the popover is
      // closed again, so it is resolved for real rather than as its own key.
      mockKeyAsValueLocalizedStrings({
        '%interlinearizer_analysisCatalog_filtersActive%': 'Filters ({count})',
      });
      await renderPanel({ analysis: PER_BOOK });
      await openFilters();

      await userEvent.click(screen.getByRole('option', { name: 'EXO' }));
      await userEvent.click(screen.getByTestId('catalog-filter-gloss-lacks'));

      expect(screen.getByTestId('catalog-filters-button')).toHaveTextContent('Filters (2)');
    });

    it('names the filter control alone while nothing is narrowing the list', async () => {
      await renderPanel({ analysis: PER_BOOK });

      await openFilters();

      expect(screen.getByTestId('catalog-filters-button')).toHaveTextContent(
        '%interlinearizer_analysisCatalog_filters%',
      );
    });
  });

  describe('windowing the list', () => {
    /** Far more analyses than a panel could ever show at once. */
    const MANY: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: Array.from({ length: 100 }, (_unused, index) => ({
        ...FIXTURE_STAMPS,
        id: `ta-${index}`,
        surfaceText: `word${index}`,
      })),
      tokenAnalysisLinks: Array.from({ length: 100 }, (_unused, index) =>
        link(`ta-${index}`, `GEN 1:${index + 1}:0`),
      ),
    };

    /** The scrolling list, reached through the sentinel it holds as its last child. */
    function rowList(): HTMLElement {
      const list = screen.getByTestId('catalog-rows-sentinel').parentElement;
      if (!list) throw new Error('the row sentinel is outside a list');
      return list;
    }

    /** How many rows the panel last asked the host for. */
    function lastCatalogRowsCount(): unknown {
      const args = jest
        .mocked(papi.commands.sendCommand)
        .mock.calls.findLast(([command]) => command === 'interlinearizer.getCatalogRows')?.[1];
      const request = typeof args === 'object' && args ? Reflect.get(args, 'request') : undefined;
      return typeof request === 'object' && request ? Reflect.get(request, 'count') : undefined;
    }

    /** Reports the end of the list as having come into view, then waits for the rows it brings. */
    async function reachListEnd(): Promise<void> {
      act(() => {
        global.triggerIntersection(screen.getByTestId('catalog-rows-sentinel'), true);
      });
      await settle();
    }

    it('mounts only part of a long list', async () => {
      await renderPanel({ analysis: MANY });

      // A draft accumulates analyses without bound, so the whole listing is never in the document at
      // once.
      const mounted = screen.getAllByTestId('catalog-row').length;
      expect(mounted).toBeGreaterThan(0);
      expect(mounted).toBeLessThan(100);
    });

    it('extends the window when the end of the list comes into view', async () => {
      await renderPanel({ analysis: MANY });
      const before = screen.getAllByTestId('catalog-row').length;

      await reachListEnd();

      expect(screen.getAllByTestId('catalog-row').length).toBeGreaterThan(before);
    });

    it('grows the window no further than one page past the rows that have arrived', async () => {
      await renderPanel({ analysis: MANY });

      // Each report extends the window before the host has answered any request.
      Array.from({ length: 3 }).forEach(() =>
        act(() => {
          global.triggerIntersection(screen.getByTestId('catalog-rows-sentinel'), true);
        }),
      );
      const count = lastCatalogRowsCount();
      await settle();

      expect(count).toBe(80);
    });

    it('fetches a failed page again when the end of the list comes back into view', async () => {
      await renderPanel({ analysis: MANY });
      failingOnce('interlinearizer.getCatalogRows');
      await reachListEnd();
      expect(listedAnalysisIds()).toHaveLength(40);

      await reachListEnd();

      expect(listedAnalysisIds()).toHaveLength(80);
    });

    /** Renders the panel over {@link MANY} with the host failing its first catalog page. */
    async function renderPanelFailingFirstPage() {
      await prepare(MANY);
      failingOnce('interlinearizer.getCatalogRows');
      render(
        <PanelProviders overrides={{}}>
          <CatalogPanel
            currentBook="GEN"
            liveSurfaceText={undriftedText}
            onClose={() => {}}
            onShowConcordance={() => {}}
            {...UNRESIZED_SPLIT}
            showMorphology
            sourceLanguageTag="el"
          />
        </PanelProviders>,
      );
      await settle();
    }

    /**
     * Renders the panel over {@link MANY} with the host holding back its catalog pages until the
     * returned call releases them.
     */
    async function renderPanelHoldingFirstPage(): Promise<() => void> {
      await prepare(MANY);
      const release = holding('interlinearizer.getCatalogRows');
      render(
        <PanelProviders overrides={{}}>
          <CatalogPanel
            currentBook="GEN"
            liveSurfaceText={undriftedText}
            onClose={() => {}}
            onShowConcordance={() => {}}
            {...UNRESIZED_SPLIT}
            showMorphology
            sourceLanguageTag="el"
          />
        </PanelProviders>,
      );
      await settle();
      return release;
    }

    it('says the catalog is loading while its first page is fetched', async () => {
      await renderPanelHoldingFirstPage();

      expect(screen.getByTestId('analysis-catalog-loading')).toHaveTextContent(
        '%interlinearizer_analysisCatalog_loading%',
      );
    });

    it('drops the loading notice once the first page arrives', async () => {
      const release = await renderPanelHoldingFirstPage();

      release();
      await settle();

      expect(listedAnalysisIds()).toHaveLength(40);
      expect(screen.queryByTestId('analysis-catalog-loading')).not.toBeInTheDocument();
    });

    it('drops the loading notice when the first page fails', async () => {
      await renderPanelFailingFirstPage();

      expect(screen.queryByTestId('analysis-catalog-loading')).not.toBeInTheDocument();
    });

    it('says the catalog could not be loaded when its first page fails', async () => {
      await renderPanelFailingFirstPage();

      expect(screen.getByRole('alert')).toHaveTextContent(
        '%interlinearizer_analysisCatalog_loadFailed%',
      );
    });

    it('lists the rows once a failed first page is tried again', async () => {
      await renderPanelFailingFirstPage();

      await userEvent.click(screen.getByText('%interlinearizer_analysisCatalog_retry%'));
      await settle();

      expect(listedAnalysisIds()).toHaveLength(40);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('starts the window over when the query changes', async () => {
      await renderPanel({ analysis: MANY });
      await reachListEnd();
      const grown = screen.getAllByTestId('catalog-row').length;

      // Matches every row, so the listing is the same length as before — only the window resets.
      await userEvent.type(searchBox(), 'word');

      expect(screen.getAllByTestId('catalog-row').length).toBeLessThan(grown);
    });

    it('asks the host for no more than the reset window once the query changes', async () => {
      await renderPanel({ analysis: MANY });
      const firstCount = lastCatalogRowsCount();
      await reachListEnd();

      await userEvent.type(searchBox(), 'word');
      await settle();

      expect(lastCatalogRowsCount()).toBe(firstCount);
    });

    it('returns the list to its top when the query changes', async () => {
      await renderPanel({ analysis: MANY });
      const list = rowList();
      list.scrollTop = 500;

      // Matches every row, so the listing is the same length as before — only the window resets.
      await userEvent.type(searchBox(), 'word');

      // The list is the same element throughout, so it holds the offset it was left at until it is
      // put back, landing a reader who narrowed a deeply scrolled list part way down a new one.
      expect(list.scrollTop).toBe(0);
    });

    it('leaves the scroll where it is when the analysis changes under an unchanged query', async () => {
      await renderPanelWithGlossEditing({ analysis: MANY });
      const list = rowList();
      list.scrollTop = 500;

      act(() => editGloss('GEN 1:1:0', 'word0', 'beginning'));

      await settle();

      expect(list.scrollTop).toBe(500);
    });

    it('starts the window over when the book changes', async () => {
      const { rerender } = await renderPanel({ analysis: MANY, currentBook: 'GEN' });
      await reachListEnd();
      const grown = screen.getAllByTestId('catalog-row').length;

      rerender(
        <PanelProviders overrides={{ analysis: MANY, currentBook: 'MAT' }}>
          <CatalogPanel
            currentBook="MAT"
            liveSurfaceText={undriftedText}
            onClose={() => {}}
            onShowConcordance={() => {}}
            {...UNRESIZED_SPLIT}
            showMorphology
            sourceLanguageTag="el"
          />
        </PanelProviders>,
      );
      await settle();

      expect(screen.getAllByTestId('catalog-row').length).toBeLessThan(grown);
    });

    it('returns the list to its top when the book changes', async () => {
      // The per-book count each row is ranked and labeled by is taken against the book on screen,
      // so moving to another one is a new listing however the reader left the query.
      const { rerender } = await renderPanel({ analysis: MANY, currentBook: 'GEN' });
      const list = rowList();
      list.scrollTop = 500;

      rerender(
        <PanelProviders overrides={{ analysis: MANY, currentBook: 'MAT' }}>
          <CatalogPanel
            currentBook="MAT"
            liveSurfaceText={undriftedText}
            onClose={() => {}}
            onShowConcordance={() => {}}
            {...UNRESIZED_SPLIT}
            showMorphology
            sourceLanguageTag="el"
          />
        </PanelProviders>,
      );
      await settle();

      expect(list.scrollTop).toBe(0);
    });

    /** The panel over {@link MANY}, read in `analysisLanguage`. */
    function panelIn(analysisLanguage: string) {
      return (
        <PanelProviders overrides={{ analysis: MANY, analysisLanguage }}>
          <CatalogPanel
            currentBook="GEN"
            liveSurfaceText={undriftedText}
            onClose={() => {}}
            onShowConcordance={() => {}}
            {...UNRESIZED_SPLIT}
            showMorphology
            sourceLanguageTag="el"
          />
        </PanelProviders>
      );
    }

    it('leaves the scroll where it is when the analysis language changes under a usage sort', async () => {
      const { rerender } = await renderOver(MANY, panelIn('en'));
      const list = rowList();
      list.scrollTop = 500;

      rerender(panelIn('fr'));
      await settle();

      expect(list.scrollTop).toBe(500);
    });

    it('returns the list to its top when the analysis language changes under a gloss sort', async () => {
      const { rerender } = await renderOver(MANY, panelIn('en'));
      await userEvent.click(screen.getByTestId('catalog-sort-gloss'));
      const list = rowList();
      list.scrollTop = 500;

      rerender(panelIn('fr'));
      await settle();

      expect(list.scrollTop).toBe(0);
    });

    it('returns the list to its top when the analysis language changes under the gloss filter', async () => {
      const { rerender } = await renderOver(MANY, panelIn('en'));
      await openFilters();
      await userEvent.click(screen.getByTestId('catalog-filter-gloss-lacks'));
      const list = rowList();
      list.scrollTop = 500;

      rerender(panelIn('fr'));
      await settle();

      expect(list.scrollTop).toBe(0);
    });

    it('keeps the window where it is when the analysis changes under an unchanged query', async () => {
      // A gloss approved in the view beside an open catalog rebuilds every row without narrowing
      // anything, and collapsing a deeply scrolled list back to its first chunk on that would throw
      // the reader to the end of it.
      await renderPanelWithGlossEditing({ analysis: MANY });
      await reachListEnd();
      const grown = screen.getAllByTestId('catalog-row').length;

      act(() => editGloss('GEN 1:1:0', 'word0', 'beginning'));

      await settle();

      expect(screen.getAllByTestId('catalog-row').length).toBe(grown);
    });
  });

  describe('row detail', () => {
    /** An analysis with a two-morpheme breakdown, used across the detail tests. */
    const ANALYZED: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        {
          ...FIXTURE_STAMPS,
          id: 'ta-1',
          surfaceText: 'λόγος',
          gloss: { en: 'word' },
          morphemes: [
            {
              ...FIXTURE_STAMPS,
              id: 'm-1',
              form: 'λογ',
              gloss: { en: 'word' },
              writingSystem: 'el',
            },
            {
              ...FIXTURE_STAMPS,
              id: 'm-2',
              form: 'ος',
              gloss: { en: 'NOM.SG' },
              writingSystem: 'el',
            },
          ],
        },
      ],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0')],
    };

    /** Two analyses of different forms, each used once. */
    const TWO_ROWS: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος', gloss: { en: 'word' } },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'ἀρχή', gloss: { en: 'beginning' } },
      ],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0'), link('ta-2', 'GEN 1:2:0')],
    };

    it('shows the detail of the row picked last', async () => {
      await renderPanel({ analysis: TWO_ROWS });
      await userEvent.click(within(rowFor('ta-2')).getByTestId('catalog-row-surface'));

      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      expect(screen.getAllByTestId('catalog-row-detail')).toHaveLength(1);
      expect(detailFor('ta-1')).toBeInTheDocument();
      expect(rowFor('ta-2')).toHaveAttribute('data-selected', 'false');
      expect(rowFor('ta-1')).toHaveAttribute('data-selected', 'true');
    });

    it("shows the first row's detail until a row is picked", async () => {
      await renderPanel({ analysis: TWO_ROWS });

      // A tie in usages falls to the form, so ἀρχή lists first.
      expect(detailFor('ta-2')).toBeInTheDocument();
      expect(rowFor('ta-2')).toHaveAttribute('data-selected', 'true');
    });

    it('keeps the detail showing when its row is picked again', async () => {
      await renderPanel({ analysis: TWO_ROWS });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      expect(detailFor('ta-1')).toBeInTheDocument();
    });

    it('shows the first remaining row while a search leaves the picked one out', async () => {
      await renderPanel({ analysis: TWO_ROWS });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      await userEvent.type(searchBox(), 'ἀρχ');

      expect(detailFor('ta-2')).toBeInTheDocument();
    });

    /**
     * `ta-0` lists first by form and last by gloss, and `ta-99` lists first by gloss. Last by gloss
     * is past the rows that the panel first fetches.
     */
    const RERANKED: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: manyAnalyses('ta', (index) => 99 - index),
    };

    it("keeps the first row's detail through a re-sort that re-ranks the listing, when the reader picked none", async () => {
      await renderPanel({ analysis: RERANKED });

      await userEvent.click(screen.getByTestId('catalog-sort-gloss'));
      await settle();

      expect(listedAnalysisIds()[0]).toBe('ta-99');
      expect(detailFor('ta-0')).toBeInTheDocument();
    });

    it('keeps the picked row in the detail, highlighting no other row, while a re-sort looks for it', async () => {
      await renderPanel({ analysis: RERANKED });
      await userEvent.click(within(rowFor('ta-0')).getByTestId('catalog-row-surface'));
      holding('interlinearizer.locateCatalogRows');

      await userEvent.click(screen.getByTestId('catalog-sort-gloss'));
      await settle();

      expect(listedAnalysisIds()).not.toContain('ta-0');
      expect(detailFor('ta-0')).toBeInTheDocument();
      expect(rowFor('ta-99')).toHaveAttribute('data-selected', 'false');
    });

    it("keeps the picked row in the detail, saying it couldn't be loaded, when a re-sort's lookup fails", async () => {
      await renderPanel({ analysis: RERANKED });
      await userEvent.click(within(rowFor('ta-0')).getByTestId('catalog-row-surface'));
      failing('interlinearizer.locateCatalogRows');

      await userEvent.click(screen.getByTestId('catalog-sort-gloss'));
      await settle();

      expect(detailFor('ta-0')).toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent(
        '%interlinearizer_analysisCatalog_pickLoadFailed%',
      );
    });

    it("drops the notice that the picked row couldn't be loaded once its retry finds the row", async () => {
      await renderPanel({ analysis: RERANKED });
      await userEvent.click(within(rowFor('ta-0')).getByTestId('catalog-row-surface'));
      const serve = jest.mocked(papi.commands.sendCommand).getMockImplementation();
      failing('interlinearizer.locateCatalogRows');
      await userEvent.click(screen.getByTestId('catalog-sort-gloss'));
      await settle();
      jest
        .mocked(papi.commands.sendCommand)
        .mockImplementation(async (...call) => serve?.(...call));

      await userEvent.click(
        screen.getByRole('button', { name: '%interlinearizer_analysisCatalog_retry%' }),
      );
      await settle();

      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('keeps the picked row in the detail, rather than the first row, once a re-sort finds it past the rows fetched', async () => {
      await renderPanel({ analysis: RERANKED });
      await userEvent.click(within(rowFor('ta-0')).getByTestId('catalog-row-surface'));

      await userEvent.click(screen.getByTestId('catalog-sort-gloss'));
      await settle();

      expect(listedAnalysisIds()).not.toContain('ta-0');
      expect(detailFor('ta-0')).toBeInTheDocument();
    });

    it('shows the morpheme breakdown in the detail', async () => {
      await renderPanel({ analysis: ANALYZED });

      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      // Each morpheme's gloss is an editable field, so it reads off the input rather than the text.
      const morphemes = within(detailFor('ta-1')).getAllByTestId('catalog-row-morpheme');
      expect(morphemes.map((m) => m.textContent)).toEqual(['λογ', 'ος']);
      expect(
        within(detailFor('ta-1'))
          .getAllByTestId('catalog-row-morpheme-gloss-input')
          .map((i) => i.getAttribute('value')),
      ).toEqual(['word', 'NOM.SG']);
    });

    it('shows a morpheme with no gloss in the active language as its form alone', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          {
            ...FIXTURE_STAMPS,
            id: 'ta-1',
            surfaceText: 'λόγος',
            // A breakdown is routinely entered before its glosses are, so a form without one is an
            // ordinary state rather than a broken record.
            morphemes: [{ ...FIXTURE_STAMPS, id: 'm-1', form: 'λογ', writingSystem: 'el' }],
          },
        ],
        tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0')],
      };
      await renderPanel({ analysis });

      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      expect(within(detailFor('ta-1')).getByTestId('catalog-row-morpheme')).toHaveTextContent(
        'λογ',
      );
    });

    it('shows the usage locations in the detail', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
        tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0'), link('ta-1', 'EXO 3:14:8')],
      };
      await renderPanel({ analysis });

      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      expect(
        within(detailFor('ta-1'))
          .getAllByTestId('catalog-usage')
          .map((usage) => usage.textContent),
      ).toEqual(['GEN 1:1', 'EXO 3:14']);
    });

    it('says so when nothing uses the analysis', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
      };
      await renderPanel({ analysis });

      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      expect(within(detailFor('ta-1')).queryAllByTestId('catalog-usage')).toHaveLength(0);
      expect(detailFor('ta-1')).toHaveTextContent('%interlinearizer_analysisCatalog_noUsages%');
    });

    it('fetches no more places for a row its page carries whole', async () => {
      await renderPanel({ analysis: ANALYZED });

      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      expect(timesPlacesSent()).toBe(0);
    });

    describe('with more usages than a page carries', () => {
      /**
       * One analysis used more times than its page carries, behind one used more still. The first
       * row's detail shows, and fetches its places, from the start, so the analysis under test
       * fetches only once a test picks it.
       */
      const MANY_USAGES: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'ta-0', surfaceText: 'ἀρχή' },
          { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' },
        ],
        tokenAnalysisLinks: [
          ...Array.from({ length: 25 }, (_unused, index) => link('ta-0', `GEN 2:${index + 1}:0`)),
          ...Array.from({ length: 20 }, (_unused, index) => link('ta-1', `GEN 1:${index + 1}:0`)),
        ],
      };

      it('lists the usages the page carries while the rest are fetched', async () => {
        await renderPanel({ analysis: MANY_USAGES });
        const release = holdPlaces();

        await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

        expect(within(detailFor('ta-1')).getAllByTestId('catalog-usage')).toHaveLength(
          CATALOG_FIRST_PLACES,
        );
        release();
        await settle();
      });

      it('says the rest are on their way while they are fetched', async () => {
        await renderPanel({ analysis: MANY_USAGES });
        const release = holdPlaces();

        await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

        expect(within(detailFor('ta-1')).getByTestId('catalog-places-loading')).toHaveTextContent(
          '%interlinearizer_analysisCatalog_placesLoading%',
        );
        release();
        await settle();
      });

      it('lists every usage once the rest arrive', async () => {
        await renderPanel({ analysis: MANY_USAGES });

        await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));
        await settle();

        expect(within(detailFor('ta-1')).getAllByTestId('catalog-usage')).toHaveLength(20);
      });

      it('drops the loading notice once the rest arrive', async () => {
        await renderPanel({ analysis: MANY_USAGES });
        const release = holdPlaces();
        await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

        release();
        await settle();

        expect(
          within(detailFor('ta-1')).queryByTestId('catalog-places-loading'),
        ).not.toBeInTheDocument();
      });

      it('says when the rest could not be fetched', async () => {
        await renderPanel({ analysis: MANY_USAGES });
        failingOnce('interlinearizer.getCatalogPlaces');

        await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));
        await settle();

        expect(within(detailFor('ta-1')).getByTestId('catalog-places-failed')).toHaveTextContent(
          '%interlinearizer_analysisCatalog_placesLoadFailed%',
        );
      });

      it('lists the rest once a failed fetch of them is tried again', async () => {
        await renderPanel({ analysis: MANY_USAGES });
        failingOnce('interlinearizer.getCatalogPlaces');
        await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));
        await settle();

        await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-places-retry'));
        await settle();

        expect(within(detailFor('ta-1')).getAllByTestId('catalog-usage')).toHaveLength(20);
      });
    });

    describe('with more stale places than a page carries', () => {
      /**
       * One analysis stale at more places than its page carries, behind one in use, whose detail
       * shows from the start, so the analysis under test fetches only once a test picks it.
       */
      const MANY_STALE: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'ta-0', surfaceText: 'ἀρχή' },
          { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' },
        ],
        tokenAnalysisLinks: [
          link('ta-0', 'GEN 2:1:0'),
          ...Array.from({ length: 20 }, (_unused, index) =>
            link('ta-1', `GEN 1:${index + 1}:0`, 'stale'),
          ),
        ],
      };

      it('lists the stale places the page carries while the rest are fetched', async () => {
        await renderPanel({ analysis: MANY_STALE });
        const release = holdPlaces();

        await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

        expect(within(detailFor('ta-1')).getAllByTestId('catalog-stale-location')).toHaveLength(
          CATALOG_FIRST_PLACES,
        );
        release();
        await settle();
      });

      it('lists every stale place once the rest arrive', async () => {
        await renderPanel({ analysis: MANY_STALE });

        await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));
        await settle();

        expect(within(detailFor('ta-1')).getAllByTestId('catalog-stale-location')).toHaveLength(20);
      });
    });
  });

  describe('jumping to a usage', () => {
    /** One analysis used once in the book on screen and once in a book that is not. */
    const TWO_BOOKS: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0'), link('ta-1', 'EXO 3:14:8')],
    };

    /** Picks the row and clicks the usage naming `tokenRef`. */
    async function clickUsage(tokenRef: string): Promise<void> {
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));
      const usage = within(detailFor('ta-1'))
        .getAllByTestId('catalog-usage')
        .find((candidate) => candidate.dataset.tokenRef === tokenRef);
      if (!usage) throw new Error(`no usage for "${tokenRef}"`);
      await userEvent.click(usage);
    }

    it('navigates to the verse the usage names', async () => {
      const setScrRef = jest.fn();
      await renderPanel({ analysis: TWO_BOOKS, setScrRef });

      await clickUsage('GEN 1:1:0');

      expect(setScrRef).toHaveBeenCalledWith(
        expect.objectContaining({ book: 'GEN', chapterNum: 1, verseNum: 1 }),
      );
    });

    it('asks for the clicked token to be focused, not merely its verse', async () => {
      await renderPanel({ analysis: TWO_BOOKS });

      await clickUsage('GEN 1:1:0');

      // The ref carries the character offset, so a verse holding the same form twice still focuses
      // the occurrence that was clicked.
      expect(claimedFocusRequest).toBe('GEN 1:1:0');
    });

    it('navigates to another book when the usage is outside the one on screen', async () => {
      const setScrRef = jest.fn();
      await renderPanel({ analysis: TWO_BOOKS, setScrRef });

      await clickUsage('EXO 3:14:8');

      expect(setScrRef).toHaveBeenCalledWith(
        expect.objectContaining({ book: 'EXO', chapterNum: 3, verseNum: 14 }),
      );
    });

    it('holds the focus request for another book until that book is on screen', async () => {
      const { rerender } = await renderPanel({ analysis: TWO_BOOKS, mountedBook: 'GEN' });

      await clickUsage('EXO 3:14:8');

      // The view showing GEN must not claim a request naming EXO: the book it names has not
      // mounted yet, and claiming would drop the request before it could be honored.
      expect(claimedFocusRequest).toBeUndefined();

      // The host echoes the jump's reference, then EXO's USJ arrives and its view mounts. The panel
      // itself is left out to stand for the moment before it has re-rendered against the new book.
      rerender(
        <PanelProviders
          overrides={{
            analysis: TWO_BOOKS,
            mountedBook: 'EXO',
            scrRef: { book: 'EXO', chapterNum: 3, verseNum: 14 },
          }}
        >
          {undefined}
        </PanelProviders>,
      );

      expect(claimedFocusRequest).toBe('EXO 3:14:8');
    });

    it('abandons the focus request when the reader navigates past the book it names', async () => {
      const { rerender } = await renderPanel({ analysis: TWO_BOOKS, mountedBook: 'GEN' });

      await clickUsage('EXO 3:14:8');

      // EXO's load never arrives; the reader navigates somewhere else entirely in the meantime.
      // The probe stands in for a view of that third book, which claims nothing here. The request
      // is held in a ref inside the navigation provider, so these steps rerender through the same
      // root the mount used: a remounted provider holds no request, and the assertion below would
      // hold however the pending one had been treated.
      rerender(
        <PanelProviders
          overrides={{
            analysis: TWO_BOOKS,
            mountedBook: 'LEV',
            scrRef: { book: 'LEV', chapterNum: 1, verseNum: 1 },
          }}
        >
          {undefined}
        </PanelProviders>,
      );

      // EXO finally mounts, long after the reader moved on.
      rerender(
        <PanelProviders
          overrides={{
            analysis: TWO_BOOKS,
            mountedBook: 'EXO',
            scrRef: { book: 'EXO', chapterNum: 3, verseNum: 14 },
          }}
        >
          {undefined}
        </PanelProviders>,
      );

      // Honoring it now would yank focus on a visit the reader made for their own reasons, long
      // after the click that asked for it.
      expect(claimedFocusRequest).toBeUndefined();
    });

    it('leaves the panel open and the clicked row selected', async () => {
      await renderPanel({ analysis: TWO_BOOKS });

      await clickUsage('EXO 3:14:8');

      expect(screen.getByTestId('analysis-catalog-panel')).toBeInTheDocument();
      expect(rowFor('ta-1')).toHaveAttribute('data-selected', 'true');
    });

    it('keeps the jumped-from row selected through a search that still matches it', async () => {
      await renderPanel({ analysis: TWO_BOOKS });
      await clickUsage('GEN 1:1:0');

      await userEvent.type(searchBox(), 'λογ');

      // The mark is what tells a reader where the view they are looking at came from, so narrowing
      // the list around that very row must not be what erases it.
      expect(rowFor('ta-1')).toHaveAttribute('data-selected', 'true');
    });

    it('leaves an untouched row unselected', async () => {
      const analysis: TextAnalysis = {
        ...TWO_BOOKS,
        tokenAnalyses: [
          ...TWO_BOOKS.tokenAnalyses,
          { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'ἀρχῇ' },
        ],
      };
      await renderPanel({ analysis });

      await clickUsage('GEN 1:1:0');

      expect(rowFor('ta-2')).toHaveAttribute('data-selected', 'false');
    });

    it('keeps the picked detail open when a jump to a usage re-ranks the listing', async () => {
      // Under the per-book sort, EXO ranks ta-2 first.
      const analysis: TextAnalysis = {
        ...TWO_BOOKS,
        tokenAnalyses: [
          ...TWO_BOOKS.tokenAnalyses,
          { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'ἀρχῇ' },
        ],
        tokenAnalysisLinks: [
          ...TWO_BOOKS.tokenAnalysisLinks,
          link('ta-2', 'EXO 1:1:0'),
          link('ta-2', 'EXO 1:2:0'),
        ],
      };
      const { rerender } = await renderPanel({ analysis, currentBook: 'GEN' });
      await userEvent.click(screen.getByTestId('catalog-sort-usageCountInBook'));

      await clickUsage('EXO 3:14:8');
      rerender(panelInBook('EXO'));
      await settle();

      expect(listedAnalysisIds()).toEqual(['ta-2', 'ta-1']);
      expect(detailFor('ta-1')).toBeInTheDocument();
    });
  });

  describe('stale places', () => {
    /** One analysis applied at one place and stale at another. */
    const PARTLY_STALE: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0'), link('ta-1', 'GEN 1:2:7', 'stale')],
    };

    /** One analysis applied nowhere, having gone stale at its only place. */
    const ONLY_STALE: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:2:7', 'stale')],
    };

    /** Picks the analysis's row. */
    async function pickRow(): Promise<void> {
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));
    }

    /** The one stale place the detail lists. */
    function stalePlace(): HTMLElement {
      return within(detailFor('ta-1')).getByTestId('catalog-stale-location');
    }

    it('counts the places an analysis went stale at', async () => {
      await renderPanel({ analysis: PARTLY_STALE });

      expect(within(rowFor('ta-1')).getByTestId('catalog-row-stale-count')).toHaveTextContent('1');
    });

    it('shows no stale count for an analysis with none', async () => {
      await renderPanel({
        analysis: { ...PARTLY_STALE, tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0')] },
      });

      expect(
        within(rowFor('ta-1')).queryByTestId('catalog-row-stale-count'),
      ).not.toBeInTheDocument();
    });

    it('lists a stale place by its verse, apart from the usages', async () => {
      await renderPanel({ analysis: PARTLY_STALE });

      await pickRow();

      expect(stalePlace()).toHaveAttribute('data-token-ref', 'GEN 1:2:7');
      expect(within(stalePlace()).getByTestId('catalog-stale-location-jump')).toHaveTextContent(
        'GEN 1:2',
      );
      expect(
        within(detailFor('ta-1'))
          .getAllByTestId('catalog-usage')
          .map((usage) => usage.dataset.tokenRef),
      ).toEqual(['GEN 1:1:0']);
    });

    it('does not call an analysis used nowhere when it went stale somewhere', async () => {
      await renderPanel({ analysis: ONLY_STALE });

      await pickRow();

      expect(detailFor('ta-1')).not.toHaveTextContent('%interlinearizer_analysisCatalog_noUsages%');
    });

    it("navigates to a stale place's verse", async () => {
      const setScrRef = jest.fn();
      await renderPanel({ analysis: ONLY_STALE, setScrRef });
      await pickRow();

      await userEvent.click(within(stalePlace()).getByTestId('catalog-stale-location-jump'));

      expect(setScrRef).toHaveBeenCalledWith(
        expect.objectContaining({ book: 'GEN', chapterNum: 1, verseNum: 2 }),
      );
    });

    // The place's offset may belong to a different word since the text changed.
    it('asks to focus no token when jumping to a stale place', async () => {
      await renderPanel({ analysis: ONLY_STALE });
      await pickRow();

      await userEvent.click(within(stalePlace()).getByTestId('catalog-stale-location-jump'));

      expect(claimedFocusRequest).toBeUndefined();
    });

    it('withdraws a focus request a jump into the same unloaded book left pending', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
        tokenAnalysisLinks: [link('ta-1', 'EXO 1:1:0'), link('ta-1', 'EXO 2:3:0', 'stale')],
      };
      const { rerender } = await renderPanel({ analysis, mountedBook: 'GEN' });
      await pickRow();
      await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-usage'));

      await userEvent.click(within(stalePlace()).getByTestId('catalog-stale-location-jump'));
      // EXO's view mounts only after both jumps, so it is the first to claim a request.
      rerender(
        <PanelProviders
          overrides={{
            analysis,
            mountedBook: 'EXO',
            scrRef: { book: 'EXO', chapterNum: 2, verseNum: 3 },
          }}
        >
          {undefined}
        </PanelProviders>,
      );

      expect(claimedFocusRequest).toBeUndefined();
    });

    it('keeps the picked detail open when a jump to a stale place re-ranks the listing', async () => {
      // Under the per-book sort, EXO ranks ta-2 first.
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' },
          { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'ἀρχῇ' },
        ],
        tokenAnalysisLinks: [
          link('ta-1', 'GEN 1:1:0'),
          link('ta-1', 'EXO 2:3:0', 'stale'),
          link('ta-2', 'EXO 1:1:0'),
        ],
      };
      const { rerender } = await renderPanel({ analysis, currentBook: 'GEN' });
      await userEvent.click(screen.getByTestId('catalog-sort-usageCountInBook'));
      await pickRow();

      await userEvent.click(within(stalePlace()).getByTestId('catalog-stale-location-jump'));
      rerender(panelInBook('EXO'));
      await settle();

      expect(listedAnalysisIds()).toEqual(['ta-2', 'ta-1']);
      expect(detailFor('ta-1')).toBeInTheDocument();
    });

    it('drops a discarded stale place from what is saved', async () => {
      await renderPanel({ analysis: PARTLY_STALE });
      await pickRow();

      await userEvent.click(within(stalePlace()).getByTestId('catalog-stale-location-discard'));

      await settle();
      const saved = await savedAnalysis();
      expect(saved?.tokenAnalysisLinks).toEqual([link('ta-1', 'GEN 1:1:0')]);
    });

    it('moves the analysis onto the focused word', async () => {
      await renderPanel({
        analysis: ONLY_STALE,
        focusedTokenRef: 'GEN 1:2:0',
        liveSurfaceText: () => 'λόγος',
      });
      await pickRow();

      await userEvent.click(within(stalePlace()).getByTestId('catalog-stale-location-apply'));

      await settle();
      const saved = await savedAnalysis();
      expect(
        saved?.tokenAnalysisLinks.map((l: TokenAnalysisLink) => [l.token.tokenRef, l.status]),
      ).toEqual([['GEN 1:2:0', 'approved']]);
    });

    it('keeps only the analyses with a stale place when filtering for them', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'live', surfaceText: 'λόγος' },
          { ...FIXTURE_STAMPS, id: 'stale', surfaceText: 'ἦν' },
        ],
        tokenAnalysisLinks: [link('live', 'GEN 1:1:0'), link('stale', 'GEN 1:2:0', 'stale')],
      };
      await renderPanel({ analysis });
      await openFilters();

      await userEvent.click(
        screen.getByRole('checkbox', { name: '%interlinearizer_analysisCatalog_filter_stale%' }),
      );

      expect(listedAnalysisIds()).toEqual(['stale']);
    });

    describe('narrowed by its owner', () => {
      /** An analysis applied at its place, and another stale at its. */
      const LIVE_AND_STALE: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'live', surfaceText: 'λόγος' },
          { ...FIXTURE_STAMPS, id: 'stale', surfaceText: 'ἦν' },
        ],
        tokenAnalysisLinks: [link('live', 'GEN 1:1:0'), link('stale', 'GEN 1:2:0', 'stale')],
      };

      it('keeps only the rows the filters it is handed keep', async () => {
        const ref = createRef<AnalysisCatalogPanelHandle>();
        await renderPanel({ ref, analysis: LIVE_AND_STALE });

        act(() => ref.current?.filterTo({ stale: true }));
        await settle();

        expect(listedAnalysisIds()).toEqual(['stale']);
      });

      it('replaces the filters the reader had set', async () => {
        const ref = createRef<AnalysisCatalogPanelHandle>();
        const analysis: TextAnalysis = {
          ...LIVE_AND_STALE,
          tokenAnalyses: [
            { ...FIXTURE_STAMPS, id: 'live', surfaceText: 'λόγος' },
            { ...FIXTURE_STAMPS, id: 'stale', surfaceText: 'ἦν', gloss: { en: 'was' } },
          ],
        };
        await renderPanel({ ref, analysis, analysisLanguage: 'en' });
        await openFilters();
        await userEvent.click(screen.getByTestId('catalog-filter-gloss-lacks'));

        act(() => ref.current?.filterTo({ stale: true }));
        await settle();

        expect(listedAnalysisIds()).toEqual(['stale']);
      });

      it('clears a search that would hide those rows', async () => {
        const ref = createRef<AnalysisCatalogPanelHandle>();
        await renderPanel({ ref, analysis: LIVE_AND_STALE });
        await userEvent.type(searchBox(), 'λόγος');

        act(() => ref.current?.filterTo({ stale: true }));
        await settle();

        expect(searchBox()).toHaveValue('');
      });
    });

    it('asks for the text to be read when filtering for them', async () => {
      await renderPanel({ analysis: ONLY_STALE });
      await openFilters();

      await userEvent.click(
        screen.getByRole('checkbox', { name: '%interlinearizer_analysisCatalog_filter_stale%' }),
      );

      expect(papi.commands.sendCommand).toHaveBeenCalledWith(
        'interlinearizer.getTextReadStatus',
        expect.anything(),
      );
    });

    it('names the stale filter plainly', async () => {
      await renderPanel({ analysis: ONLY_STALE });
      await openFilters();

      expect(
        screen.getByRole('checkbox', { name: '%interlinearizer_analysisCatalog_filter_stale%' }),
      ).toBeInTheDocument();
    });

    describe('over an unsaved breakdown', () => {
      /** Types a re-segmentation into the detail's breakdown without saving it. */
      async function typeUnsavedBreakdown(analysisId = 'ta-1'): Promise<void> {
        await openBreakdown(detailFor(analysisId));
        const input = within(detailFor(analysisId)).getByTestId('morpheme-breakdown-input');
        await userEvent.clear(input);
        await userEvent.type(input, 'λογ ος');
      }

      it('asks before discarding the last place of the analysis it is keyed to', async () => {
        await renderPanel({ analysis: ONLY_STALE });
        await pickRow();
        await typeUnsavedBreakdown();

        await userEvent.click(within(stalePlace()).getByTestId('catalog-stale-location-discard'));

        expect(screen.getByTestId('catalog-close-prompt')).toHaveTextContent(
          '%interlinearizer_analysisCatalog_discardForStalePrompt%',
        );
        expect(listedAnalysisIds()).toEqual(['ta-1']);
      });

      it('keeps the draft and the place when the discard is declined', async () => {
        await renderPanel({ analysis: ONLY_STALE });
        await pickRow();
        await typeUnsavedBreakdown();
        await userEvent.click(within(stalePlace()).getByTestId('catalog-stale-location-discard'));

        await userEvent.click(screen.getByTestId('catalog-close-cancel'));

        expect(within(detailFor('ta-1')).getByTestId('morpheme-breakdown-input')).toHaveValue(
          'λογ ος',
        );
        expect(stalePlace()).toBeInTheDocument();
      });

      it('discards the place once the draft is given up', async () => {
        await renderPanel({ analysis: ONLY_STALE });
        await pickRow();
        await typeUnsavedBreakdown();
        await userEvent.click(within(stalePlace()).getByTestId('catalog-stale-location-discard'));

        await userEvent.click(screen.getByTestId('catalog-close-discard'));

        await settle();
        const saved = await savedAnalysis();
        expect(saved?.tokenAnalyses).toEqual([]);
        expect(screen.queryByTestId('catalog-stranded-draft-notice')).not.toBeInTheDocument();
      });

      it('discards without asking when the analysis stays applied elsewhere', async () => {
        await renderPanel({ analysis: PARTLY_STALE });
        await pickRow();
        await typeUnsavedBreakdown();

        await userEvent.click(within(stalePlace()).getByTestId('catalog-stale-location-discard'));

        expect(screen.queryByTestId('catalog-close-title')).not.toBeInTheDocument();
        expect(within(detailFor('ta-1')).getByTestId('morpheme-breakdown-input')).toHaveValue(
          'λογ ος',
        );
      });

      it('asks before a reapply copies the analysis under another spelling', async () => {
        await renderPanel({
          analysis: ONLY_STALE,
          focusedTokenRef: 'GEN 1:2:0',
          liveSurfaceText: () => 'λόγου',
        });
        await pickRow();
        await typeUnsavedBreakdown();

        await userEvent.click(within(stalePlace()).getByTestId('catalog-stale-location-apply'));

        expect(screen.getByTestId('catalog-close-title')).toBeInTheDocument();
        expect(listedAnalysisIds()).toEqual(['ta-1']);
      });

      it('asks before a reapply displaces an analysis holding a draft', async () => {
        const analysis: TextAnalysis = {
          ...ONLY_STALE,
          tokenAnalyses: [
            ...ONLY_STALE.tokenAnalyses,
            { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'λόγος', gloss: { en: 'word' } },
          ],
          tokenAnalysisLinks: [
            ...ONLY_STALE.tokenAnalysisLinks,
            link('ta-2', 'GEN 1:2:0', 'approved', 'λόγος'),
          ],
        };
        await renderPanel({
          analysis,
          focusedTokenRef: 'GEN 1:2:0',
          liveSurfaceText: () => 'λόγος',
        });
        await userEvent.click(within(rowFor('ta-2')).getByTestId('catalog-row-surface'));
        await typeUnsavedBreakdown('ta-2');
        await pickRow();

        await userEvent.click(within(stalePlace()).getByTestId('catalog-stale-location-apply'));

        expect(screen.getByTestId('catalog-close-title')).toBeInTheDocument();
      });

      it('drops an untouched editor with its analysis without reporting it stranded', async () => {
        await renderPanel({ analysis: ONLY_STALE });
        await pickRow();
        await openBreakdown(detailFor('ta-1'));

        await userEvent.click(within(stalePlace()).getByTestId('catalog-stale-location-discard'));

        expect(screen.queryByTestId('catalog-close-title')).not.toBeInTheDocument();
        expect(screen.getByTestId('analysis-catalog-empty')).toBeInTheDocument();
        expect(screen.queryByTestId('catalog-stranded-draft-notice')).not.toBeInTheDocument();
      });
    });
  });

  it('dismisses the panel from the close control', async () => {
    const onClose = jest.fn();
    await renderPanel({ onClose });

    await userEvent.click(screen.getByTestId('analysis-catalog-close'));

    expect(onClose).toHaveBeenCalled();
  });

  describe('forms not in the text', () => {
    /** One analysis whose form the text still holds, and one whose form it no longer does. */
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'kept', surfaceText: 'λόγος' },
        { ...FIXTURE_STAMPS, id: 'gone', surfaceText: 'ἦν' },
      ],
      tokenAnalysisLinks: [
        link('kept', 'GEN 1:1:0', 'approved', 'λόγος'),
        link('gone', 'GEN 1:2:0', 'stale', 'ἦν'),
      ],
    };

    /** The filter keeping only analyses whose form the text no longer holds. */
    function notInTextFilter(): HTMLElement {
      return screen.getByRole('checkbox', {
        name: '%interlinearizer_analysisCatalog_filter_notInText%',
      });
    }

    /** A text holding only the form of the analysis `kept`. */
    const keptOnly = () => readText([normalizeSurfaceForm('λόγος')]);

    it('asks for the text to be read when filtering for them', async () => {
      await renderPanel({ analysis });
      await openFilters();

      await userEvent.click(notInTextFilter());

      expect(papi.commands.sendCommand).toHaveBeenCalledWith(
        'interlinearizer.getTextReadStatus',
        expect.anything(),
      );
    });

    it('asks for the text to be read when narrowed to them from outside', async () => {
      const ref = createRef<AnalysisCatalogPanelHandle>();
      await renderPanel({ ref, analysis });

      act(() => ref.current?.filterTo({ notInText: true }));
      await settle();

      expect(papi.commands.sendCommand).toHaveBeenCalledWith(
        'interlinearizer.getTextReadStatus',
        expect.anything(),
      );
    });

    it('keeps only the analyses whose form the text lacks once it is read', async () => {
      await renderPanel({ analysis, text: keptOnly() });
      await openFilters();

      await userEvent.click(notInTextFilter());
      await settle();

      expect(listedAnalysisIds()).toEqual(['gone']);
    });

    it('shows how far reading the text has got while filtering for them', async () => {
      await renderPanel({ analysis });
      await openFilters();

      await userEvent.click(notInTextFilter());
      await settle();

      expect(screen.getByTestId('text-reading-status')).toBeInTheDocument();
      expect(screen.queryByTestId('catalog-row')).not.toBeInTheDocument();
    });

    it('says so when the text could not be read at all', async () => {
      await renderPanel({
        analysis,
        text: {
          status: () => {
            throw new Error('offline');
          },
          isFormInText: () => undefined,
        },
      });
      await openFilters();

      await userEvent.click(notInTextFilter());
      await settle();

      expect(screen.getByTestId('text-reading-status')).toHaveAttribute('data-status', 'error');
    });

    it('says so when a book could not be read', async () => {
      await renderPanel({
        analysis,
        text: {
          status: () => ({ booksAttempted: 1, bookCount: 1, failedBookIds: ['GEN'] }),
          isFormInText: () => undefined,
        },
      });
      await openFilters();

      await userEvent.click(notInTextFilter());
      await settle();

      expect(screen.getByTestId('text-reading-status')).toHaveAttribute('data-partial', 'true');
      expect(screen.queryByTestId('catalog-row')).not.toBeInTheDocument();
    });

    it('marks an analysis whose form the text lacks once it is read', async () => {
      await renderPanel({ analysis, text: keptOnly() });

      expect(within(rowFor('gone')).getByTestId('catalog-row-not-in-text')).toBeInTheDocument();
    });

    it('does not mark an analysis whose form the text holds', async () => {
      await renderPanel({ analysis, text: keptOnly() });

      expect(
        within(rowFor('kept')).queryByTestId('catalog-row-not-in-text'),
      ).not.toBeInTheDocument();
    });

    it('marks no analysis while the text is unread', async () => {
      await renderPanel({ analysis });

      expect(screen.queryByTestId('catalog-row-not-in-text')).not.toBeInTheDocument();
    });
  });

  describe('editing a row', () => {
    /** One analysis, shared by two tokens, so an edit here is visibly an edit to both. */
    const SHARED: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος', gloss: { en: 'word' } },
      ],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0'), link('ta-1', 'GEN 1:3:4')],
    };

    /** Picks the row and returns its detail, where the edit controls live. */
    async function pickRow(analysisId: string): Promise<HTMLElement> {
      await userEvent.click(within(rowFor(analysisId)).getByTestId('catalog-row-surface'));
      return detailFor(analysisId);
    }

    it('names how many uses an edit here rewrites', async () => {
      await renderPanel({ analysis: SHARED });

      await pickRow('ta-1');

      expect(within(detailFor('ta-1')).getByTestId('catalog-row-applies-to-all')).toHaveTextContent(
        '%interlinearizer_analysisCatalog_appliesToAll%',
      );
    });

    it('omits the note for a lone use, which an edit reaches no further than', async () => {
      const analysis: TextAnalysis = {
        ...SHARED,
        tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0')],
      };
      await renderPanel({ analysis });

      await pickRow('ta-1');

      expect(
        within(detailFor('ta-1')).queryByTestId('catalog-row-applies-to-all'),
      ).not.toBeInTheDocument();
    });

    it('omits the note for an analysis nothing uses', async () => {
      const analysis: TextAnalysis = { ...SHARED, tokenAnalysisLinks: [] };
      await renderPanel({ analysis });

      await pickRow('ta-1');

      expect(
        within(detailFor('ta-1')).queryByTestId('catalog-row-applies-to-all'),
      ).not.toBeInTheDocument();
    });

    it('marks the gloss input as holding nothing uncommitted', async () => {
      await renderPanel({ analysis: SHARED });

      const row = await pickRow('ta-1');

      expect(within(row).getByTestId('catalog-row-gloss-input')).toHaveAttribute(
        'data-draft-field',
        'committed',
      );
    });

    it('marks the gloss input as holding uncommitted text once typed into', async () => {
      await renderPanel({ analysis: SHARED });

      const row = await pickRow('ta-1');
      const input = within(row).getByTestId('catalog-row-gloss-input');
      await userEvent.type(input, 's');

      expect(input).toHaveAttribute('data-draft-field', 'pending');
    });

    it('rewrites the gloss for every token linked to the analysis', async () => {
      await renderPanel({ analysis: SHARED });

      const row = await pickRow('ta-1');
      const input = within(row).getByTestId('catalog-row-gloss-input');
      await userEvent.clear(input);
      await userEvent.type(input, 'message');
      await userEvent.tab();

      // One payload holding both links, so the single write reached both tokens without forking.
      await settle();
      const saved = await savedAnalysis();
      expect(saved.tokenAnalyses).toHaveLength(1);
      expect(saved.tokenAnalyses[0].gloss).toEqual({ en: 'message' });
      expect(saved.tokenAnalysisLinks.map((l) => l.analysisId)).toEqual(['ta-1', 'ta-1']);
    });

    it('rewrites the morpheme breakdown for every token linked to the analysis', async () => {
      await renderPanel({ analysis: SHARED });

      const row = await pickRow('ta-1');
      await openBreakdown(row);
      const input = within(detailFor('ta-1')).getByTestId('morpheme-breakdown-input');
      await userEvent.clear(input);
      await userEvent.type(input, 'λογ ος');
      await userEvent.click(within(detailFor('ta-1')).getByTestId('morpheme-breakdown-save'));

      await settle();
      const saved = await savedAnalysis();
      expect(saved.tokenAnalyses).toHaveLength(1);
      expect(saved.tokenAnalyses[0].morphemes?.map((m) => m.form)).toEqual(['λογ', 'ος']);
      expect(saved.tokenAnalysisLinks.map((l) => l.analysisId)).toEqual(['ta-1', 'ta-1']);
    });

    describe('with a breakdown split from a different spelling', () => {
      const STALE_BREAKDOWN: TextAnalysis = {
        ...SHARED,
        tokenAnalyses: [
          {
            ...SHARED.tokenAnalyses[0],
            morphemes: [
              { id: 'm-1', form: 'λογγ', writingSystem: 'el' },
              { id: 'm-2', form: 'ος', writingSystem: 'el' },
            ],
            morphemesStale: true,
          },
        ],
      };

      it('shows the breakdown in stale styling', async () => {
        await renderPanel({ analysis: STALE_BREAKDOWN });

        const row = await pickRow('ta-1');

        within(row)
          .getAllByTestId('catalog-row-morpheme')
          .forEach((cell) => expect(cell).toHaveClass('tw:gloss-stale'));
      });

      it('shows the breakdown of a read-only analysis in stale styling', async () => {
        await renderPanel({ analysis: STALE_BREAKDOWN, readOnly: true });

        const row = await pickRow('ta-1');

        within(row)
          .getAllByTestId('catalog-row-morpheme')
          .forEach((cell) => expect(cell).toHaveClass('tw:gloss-stale'));
      });

      it('keeps the breakdown for every token when it is saved unedited', async () => {
        await renderPanel({ analysis: STALE_BREAKDOWN });

        const row = await pickRow('ta-1');
        await openBreakdown(row);
        await userEvent.click(within(detailFor('ta-1')).getByTestId('morpheme-breakdown-save'));

        await settle();
        const saved = await savedAnalysis();
        expect(saved.tokenAnalyses[0]).not.toHaveProperty('morphemesStale');
        expect(saved.tokenAnalyses[0].morphemes?.map((m) => m.form)).toEqual(['λογγ', 'ος']);
      });

      it('keeps the breakdown through the session, naming its analysis', async () => {
        await renderPanel({ analysis: STALE_BREAKDOWN });

        const row = await pickRow('ta-1');
        await openBreakdown(row);
        await userEvent.click(within(detailFor('ta-1')).getByTestId('morpheme-breakdown-save'));
        await settle();

        expect(papi.commands.sendCommand).toHaveBeenCalledWith(
          'interlinearizer.confirmAnalysisMorphemes',
          expect.objectContaining({ analysisId: 'ta-1' }),
        );
      });
    });

    it('leaves the breakdown alone when the editor is canceled', async () => {
      await renderPanel({ analysis: SHARED });

      const row = await pickRow('ta-1');
      await openBreakdown(row);
      await userEvent.type(
        within(detailFor('ta-1')).getByTestId('morpheme-breakdown-input'),
        'λογ ος',
      );
      await userEvent.click(within(detailFor('ta-1')).getByTestId('morpheme-breakdown-cancel'));

      await settle();
      expect(editsSaved()).toBe(0);
    });

    /** A record with a breakdown whose morphemes carry no glosses of their own. */
    const SEGMENTED_NO_GLOSSES: TextAnalysis = {
      ...SHARED,
      tokenAnalyses: [
        {
          ...SHARED.tokenAnalyses[0],
          morphemes: [{ ...FIXTURE_STAMPS, id: 'm-1', form: 'λογ', writingSystem: 'el' }],
        },
      ],
    };

    /** A record whose morphemes carry glosses, so clearing its breakdown destroys them. */
    const GLOSSED_MORPHEMES: TextAnalysis = {
      ...SHARED,
      tokenAnalyses: [
        {
          ...SHARED.tokenAnalyses[0],
          morphemes: [
            {
              ...FIXTURE_STAMPS,
              id: 'm-1',
              form: 'λογ',
              writingSystem: 'el',
              gloss: { en: 'word' },
            },
            { ...FIXTURE_STAMPS, id: 'm-2', form: 'ος', writingSystem: 'el' },
          ],
        },
      ],
    };

    /** Opens the breakdown editor on `ta-1` and asks it for the unsegmented state. */
    async function clearBreakdown(): Promise<void> {
      const row = await pickRow('ta-1');
      await openBreakdown(row);
      await userEvent.click(within(detailFor('ta-1')).getByTestId('morpheme-breakdown-reset'));
    }

    it('confirms before clearing a breakdown whose morphemes carry glosses', async () => {
      await renderPanel({ analysis: GLOSSED_MORPHEMES });

      await clearBreakdown();

      expect(within(detailFor('ta-1')).getByTestId('catalog-row-editor')).toHaveTextContent(
        '%interlinearizer_analysisCatalog_confirmResetPrompt%',
      );
      await settle();
      expect(editsSaved()).toBe(0);
    });

    it('clears the breakdown once the reset is confirmed', async () => {
      await renderPanel({ analysis: GLOSSED_MORPHEMES });

      await clearBreakdown();
      await userEvent.click(within(detailFor('ta-1')).getByTestId('morpheme-reset-confirm-action'));

      await settle();
      const saved = await savedAnalysis();
      expect(saved.tokenAnalyses[0].morphemes).toBeUndefined();
    });

    it('abandons the reset on Escape, keeping the breakdown', async () => {
      await renderPanel({ analysis: GLOSSED_MORPHEMES });

      await clearBreakdown();
      await userEvent.type(
        within(detailFor('ta-1')).getByTestId('morpheme-breakdown-confirm-cancel'),
        '{Escape}',
      );

      // A confirmation exists because the loss is destructive, so nothing writes until it is
      // taken, whichever way the panel is left.
      expect(within(detailFor('ta-1')).getByTestId('catalog-row-editor')).not.toHaveTextContent(
        '%interlinearizer_analysisCatalog_confirmResetPrompt%',
      );
      await settle();
      expect(editsSaved()).toBe(0);
    });

    it('keeps the breakdown when the reset is declined', async () => {
      await renderPanel({ analysis: GLOSSED_MORPHEMES });

      await clearBreakdown();
      await userEvent.click(
        within(detailFor('ta-1')).getByTestId('morpheme-breakdown-confirm-cancel'),
      );

      await settle();
      expect(editsSaved()).toBe(0);
      expect(within(detailFor('ta-1')).getByTestId('morpheme-breakdown-input')).toBeInTheDocument();
    });

    it('clears a breakdown carrying no morpheme glosses without asking', async () => {
      await renderPanel({ analysis: SEGMENTED_NO_GLOSSES });

      await clearBreakdown();

      await settle();
      const saved = await savedAnalysis();
      expect(saved.tokenAnalyses[0].morphemes).toBeUndefined();
    });

    /** Opens the breakdown editor on `ta-1` and re-splits it to `forms`, then saves. */
    async function resplitBreakdown(forms: string): Promise<void> {
      const row = await pickRow('ta-1');
      await openBreakdown(row);
      const input = within(detailFor('ta-1')).getByTestId('morpheme-breakdown-input');
      await userEvent.clear(input);
      await userEvent.type(input, forms);
      await userEvent.click(within(detailFor('ta-1')).getByTestId('morpheme-breakdown-save'));
    }

    it('confirms before a re-split that strands a glossed morpheme', async () => {
      await renderPanel({ analysis: GLOSSED_MORPHEMES });

      await resplitBreakdown('λογος');

      expect(within(detailFor('ta-1')).getByTestId('morpheme-split-confirm')).toHaveTextContent(
        '%interlinearizer_analysisCatalog_confirmResplitPrompt%',
      );
      await settle();
      expect(editsSaved()).toBe(0);
    });

    it('re-splits once the loss is confirmed', async () => {
      await renderPanel({ analysis: GLOSSED_MORPHEMES });

      await resplitBreakdown('λογος');
      await userEvent.click(within(detailFor('ta-1')).getByTestId('morpheme-split-confirm-action'));

      await settle();
      const saved = await savedAnalysis();
      expect(saved.tokenAnalyses[0].morphemes?.map((m) => m.form)).toEqual(['λογος']);
    });

    it('keeps the breakdown when the re-split is declined', async () => {
      await renderPanel({ analysis: GLOSSED_MORPHEMES });

      await resplitBreakdown('λογος');
      await userEvent.click(
        within(detailFor('ta-1')).getByTestId('morpheme-breakdown-confirm-cancel'),
      );

      await settle();
      expect(editsSaved()).toBe(0);
      expect(within(detailFor('ta-1')).getByTestId('morpheme-breakdown-input')).toHaveValue(
        'λογος',
      );
    });

    it('re-splits without asking when every glossed morpheme survives', async () => {
      // Only the unglossed "ος" is dropped, and bare segmentation is cheap to retype.
      await renderPanel({ analysis: GLOSSED_MORPHEMES });

      await resplitBreakdown('λογ');

      await settle();
      const saved = await savedAnalysis();
      expect(saved.tokenAnalyses[0].morphemes?.map((m) => m.form)).toEqual(['λογ']);
    });

    /**
     * {@link SHARED} beside an analysis of another form. Picking the other analysis unmounts
     * `ta-1`'s detail.
     */
    const SHARED_AND_ANOTHER: TextAnalysis = {
      ...SHARED,
      tokenAnalyses: [
        ...SHARED.tokenAnalyses,
        { ...FIXTURE_STAMPS, id: 'ta-other', surfaceText: 'ἀρχή' },
      ],
      tokenAnalysisLinks: [...SHARED.tokenAnalysisLinks, link('ta-other', 'GEN 2:1:0')],
    };

    it('keeps a breakdown draft across picking another row', async () => {
      await renderPanel({ analysis: SHARED_AND_ANOTHER });

      const row = await pickRow('ta-1');
      await openBreakdown(row);
      const input = within(detailFor('ta-1')).getByTestId('morpheme-breakdown-input');
      await userEvent.clear(input);
      await userEvent.type(input, 'λογ ος');

      await userEvent.click(within(rowFor('ta-other')).getByTestId('catalog-row-surface'));
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      expect(within(detailFor('ta-1')).getByTestId('morpheme-breakdown-input')).toHaveValue(
        'λογ ος',
      );
    });

    it('keeps a breakdown draft across a search that stops listing the row', async () => {
      await renderPanel({ analysis: SHARED });

      const row = await pickRow('ta-1');
      await openBreakdown(row);
      const input = within(detailFor('ta-1')).getByTestId('morpheme-breakdown-input');
      await userEvent.clear(input);
      await userEvent.type(input, 'λογ ος');

      await userEvent.type(searchBox(), 'zzz');
      expect(screen.queryAllByTestId('catalog-row')).toHaveLength(0);
      await userEvent.clear(searchBox());

      // The row stays picked while the search hides it, so its detail returns with it.
      expect(within(detailFor('ta-1')).getByTestId('morpheme-breakdown-input')).toHaveValue(
        'λογ ος',
      );
    });

    it('reports a held breakdown draft while its row is unmounted', async () => {
      const onPendingEditsChange = jest.fn();
      await renderPanel({ analysis: SHARED_AND_ANOTHER, onPendingEditsChange });

      const row = await pickRow('ta-1');
      await openBreakdown(row);
      await userEvent.type(
        within(detailFor('ta-1')).getByTestId('morpheme-breakdown-input'),
        '-ος',
      );
      await userEvent.click(within(rowFor('ta-other')).getByTestId('catalog-row-surface'));

      expect(onPendingEditsChange).toHaveBeenLastCalledWith(true);
    });

    describe('closing over an unsaved breakdown', () => {
      /** Opens the breakdown editor on `ta-1` and types a re-segmentation without saving it. */
      async function typeUnsavedBreakdown() {
        const row = await pickRow('ta-1');
        await openBreakdown(row);
        const input = within(detailFor('ta-1')).getByTestId('morpheme-breakdown-input');
        await userEvent.clear(input);
        await userEvent.type(input, 'λογ ος');
      }

      it('asks before closing over a breakdown draft', async () => {
        const onClose = jest.fn();
        await renderPanel({ analysis: SHARED, onClose });
        await typeUnsavedBreakdown();

        await userEvent.click(screen.getByTestId('analysis-catalog-close'));

        expect(screen.getByTestId('catalog-close-title')).toBeInTheDocument();
        expect(onClose).not.toHaveBeenCalled();
      });

      it('asks before closing over a hidden draft whose row could not be fetched', async () => {
        const onClose = jest.fn();
        await renderPanel({ analysis: SHARED, onClose });
        const serve = jest.mocked(papi.commands.sendCommand).getMockImplementation();
        jest.mocked(papi.commands.sendCommand).mockImplementation(async (...call) => {
          if (call[0] === 'interlinearizer.getCatalogRowsByIds') throw new Error('offline');
          return serve?.(...call);
        });
        await typeUnsavedBreakdown();
        await userEvent.type(searchBox(), 'zzz');
        await settle();

        await userEvent.click(screen.getByTestId('analysis-catalog-close'));

        expect(screen.getByTestId('catalog-close-title')).toBeInTheDocument();
        expect(onClose).not.toHaveBeenCalled();
      });

      it('switches to the concordance over a breakdown draft without asking', async () => {
        const onShowConcordance = jest.fn();
        await renderPanel({ analysis: SHARED, onShowConcordance });
        await typeUnsavedBreakdown();

        await userEvent.click(screen.getByTestId('side-panel-tab-concordance'));

        expect(screen.queryByTestId('catalog-close-prompt')).not.toBeInTheDocument();
        expect(onShowConcordance).toHaveBeenCalled();
      });

      it('keeps the draft in hand when the close is declined', async () => {
        const onClose = jest.fn();
        await renderPanel({ analysis: SHARED, onClose });
        await typeUnsavedBreakdown();
        await userEvent.click(screen.getByTestId('analysis-catalog-close'));

        await userEvent.click(screen.getByTestId('catalog-close-cancel'));

        expect(onClose).not.toHaveBeenCalled();
        expect(within(detailFor('ta-1')).getByTestId('morpheme-breakdown-input')).toHaveValue(
          'λογ ος',
        );
      });

      it('closes without asking once the breakdown is saved', async () => {
        const onClose = jest.fn();
        await renderPanel({ analysis: SHARED, onClose });
        await typeUnsavedBreakdown();
        await userEvent.click(within(detailFor('ta-1')).getByTestId('morpheme-breakdown-save'));

        await userEvent.click(screen.getByTestId('analysis-catalog-close'));

        expect(onClose).toHaveBeenCalled();
        expect(screen.queryByTestId('catalog-close-title')).not.toBeInTheDocument();
      });

      it('switches to the concordance without asking when no breakdown is unsaved', async () => {
        const onShowConcordance = jest.fn();
        await renderPanel({ analysis: SHARED, onShowConcordance });

        await userEvent.click(screen.getByTestId('side-panel-tab-concordance'));

        expect(onShowConcordance).toHaveBeenCalled();
        expect(screen.queryByTestId('catalog-close-title')).not.toBeInTheDocument();
      });

      it('closes without asking when the draft only re-states the current breakdown', async () => {
        const onClose = jest.fn();
        await renderPanel({ analysis: SHARED, onClose });
        // The editor pre-fills the whole word, which is not typed work.
        const row = await pickRow('ta-1');
        await openBreakdown(row);

        await userEvent.click(screen.getByTestId('analysis-catalog-close'));

        expect(onClose).toHaveBeenCalled();
      });

      // An import can record the unsegmented state as one morpheme repeating the whole word.
      it('closes without asking over an untouched breakdown of one morpheme spanning the word', async () => {
        const onClose = jest.fn();
        await renderPanel({
          analysis: {
            ...SHARED,
            tokenAnalyses: [
              {
                ...FIXTURE_STAMPS,
                id: 'ta-1',
                surfaceText: 'λόγος',
                gloss: { en: 'word' },
                morphemes: [{ id: 'm-1', form: 'λόγος', writingSystem: 'grc' }],
              },
            ],
          },
          onClose,
        });
        const row = await pickRow('ta-1');
        await openBreakdown(row);

        await userEvent.click(screen.getByTestId('analysis-catalog-close'));

        expect(onClose).toHaveBeenCalled();
      });

      it('withdraws the question when the draft is canceled beneath it', async () => {
        const onClose = jest.fn();
        await renderPanel({ analysis: SHARED, onClose });
        await typeUnsavedBreakdown();
        await userEvent.click(screen.getByTestId('analysis-catalog-close'));

        await userEvent.click(within(detailFor('ta-1')).getByTestId('morpheme-breakdown-cancel'));

        expect(screen.queryByTestId('catalog-close-title')).not.toBeInTheDocument();
        expect(onClose).not.toHaveBeenCalled();
      });
    });

    describe('over a breakdown an edit beside the panel stranded', () => {
      /**
       * An analysis one token approves, carrying nothing but a gloss. Blanking that gloss from the
       * view empties the record, which removes it — the shape that strands a draft. A record two
       * tokens share forks instead, leaving the row standing.
       */
      const SOLE_USE: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος', gloss: { en: 'word' } },
        ],
        tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0')],
      };

      /**
       * Opens the breakdown editor on `ta-1` and types a re-segmentation without saving it, in a
       * panel rendered beside a probe standing in for the interlinear view.
       */
      async function typeStrandableBreakdown(overrides: PanelOptions = {}) {
        const rendered = await renderPanelWithGlossEditing({ analysis: SOLE_USE, ...overrides });
        const row = await pickRow('ta-1');
        await openBreakdown(row);
        const input = within(detailFor('ta-1')).getByTestId('morpheme-breakdown-input');
        await userEvent.clear(input);
        await userEvent.type(input, 'λογ ος');
        return rendered;
      }

      it('reports the loss when an edit beside the panel removes the row', async () => {
        mockKeyAsValueLocalizedStrings({
          '%interlinearizer_analysisCatalog_draftStranded%': 'An edit removed {form}.',
        });
        await typeStrandableBreakdown();

        act(() => editGloss('GEN 1:1:0', 'λόγος', ''));

        await settle();

        // The form is all that is left to recognize the lost draft by, its record being gone.
        expect(screen.getByTestId('catalog-stranded-draft-notice')).toHaveTextContent(
          'An edit removed λόγος.',
        );
      });

      it('dismisses the report on request', async () => {
        await typeStrandableBreakdown();
        act(() => editGloss('GEN 1:1:0', 'λόγος', ''));
        await settle();

        await userEvent.click(screen.getByTestId('catalog-stranded-draft-notice-dismiss'));

        expect(screen.queryByTestId('catalog-stranded-draft-notice')).not.toBeInTheDocument();
      });

      // Left in hand the draft would hold the unsaved mark on over work that can never be saved.
      it('stops reporting uncommitted text once the draft is stranded', async () => {
        const onPendingEditsChange = jest.fn();
        await typeStrandableBreakdown({ onPendingEditsChange });
        expect(onPendingEditsChange).toHaveBeenLastCalledWith(true);

        act(() => editGloss('GEN 1:1:0', 'λόγος', ''));

        await settle();

        expect(onPendingEditsChange).toHaveBeenLastCalledWith(false);
      });

      it('leaves a draft alone while its row is still listed', async () => {
        await typeStrandableBreakdown();

        act(() => editGloss('GEN 2:1:0', 'ἦν', 'was'));

        await settle();

        expect(screen.queryByTestId('catalog-stranded-draft-notice')).not.toBeInTheDocument();
        expect(within(detailFor('ta-1')).getByTestId('morpheme-breakdown-input')).toHaveValue(
          'λογ ος',
        );
      });

      it('does not report a draft the panel deleted the row for itself', async () => {
        await typeStrandableBreakdown();
        await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-delete'));

        await userEvent.click(screen.getByTestId('catalog-delete-confirm'));

        expect(screen.queryByTestId('catalog-stranded-draft-notice')).not.toBeInTheDocument();
      });
    });

    it('commits a gloss edit on Enter', async () => {
      await renderPanel({ analysis: SHARED });

      const row = await pickRow('ta-1');
      const input = within(row).getByTestId('catalog-row-gloss-input');
      await userEvent.clear(input);
      await userEvent.type(input, 'message{Enter}');

      await settle();
      const saved = await savedAnalysis();
      expect(saved.tokenAnalyses[0].gloss).toEqual({ en: 'message' });
    });

    it('reverts a gloss edit on Escape', async () => {
      await renderPanel({ analysis: SHARED });

      const row = await pickRow('ta-1');
      const input = within(row).getByTestId('catalog-row-gloss-input');
      await userEvent.clear(input);
      await userEvent.type(input, 'message{Escape}');

      // Reverted to the committed text, so the blur that follows has nothing left to write.
      expect(input).toHaveAttribute('value', 'word');
      await userEvent.tab();
      await settle();
      expect(editsSaved()).toBe(0);
    });

    it('commits a breakdown edit on Enter', async () => {
      await renderPanel({ analysis: SHARED });

      const row = await pickRow('ta-1');
      await openBreakdown(row);
      const input = within(detailFor('ta-1')).getByTestId('morpheme-breakdown-input');
      await userEvent.clear(input);
      await userEvent.type(input, 'λογ ος{Enter}');

      await settle();
      const saved = await savedAnalysis();
      expect(saved.tokenAnalyses[0].morphemes?.map((m) => m.form)).toEqual(['λογ', 'ος']);
    });

    it('abandons a breakdown edit on Escape', async () => {
      await renderPanel({ analysis: SHARED });

      const row = await pickRow('ta-1');
      await openBreakdown(row);
      await userEvent.type(
        within(detailFor('ta-1')).getByTestId('morpheme-breakdown-input'),
        'λογ ος{Escape}',
      );

      await settle();
      expect(editsSaved()).toBe(0);
      expect(
        within(detailFor('ta-1')).queryByTestId('morpheme-breakdown-input'),
      ).not.toBeInTheDocument();
    });

    it('writes nothing when the editor is emptied, which reads as no breakdown at all', async () => {
      const analysis: TextAnalysis = {
        ...SHARED,
        tokenAnalyses: [
          {
            ...SHARED.tokenAnalyses[0],
            morphemes: [{ ...FIXTURE_STAMPS, id: 'm-1', form: 'λογ', writingSystem: 'el' }],
          },
        ],
      };
      await renderPanel({ analysis });

      const row = await pickRow('ta-1');
      await openBreakdown(row);
      await userEvent.clear(within(detailFor('ta-1')).getByTestId('morpheme-breakdown-input'));
      await userEvent.click(within(detailFor('ta-1')).getByTestId('morpheme-breakdown-save'));

      // An empty field is one with nothing typed in it yet, not a request for the unsegmented
      // state — which has its own control, so the save refuses rather than guessing between them.
      await settle();
      expect(editsSaved()).toBe(0);
      expect(within(detailFor('ta-1')).getByTestId('morpheme-empty-hint')).toBeInTheDocument();
    });

    it('keeps a whole-word draft as a one-morpheme breakdown', async () => {
      const analysis: TextAnalysis = {
        ...SHARED,
        tokenAnalyses: [
          {
            ...SHARED.tokenAnalyses[0],
            morphemes: [
              { ...FIXTURE_STAMPS, id: 'm-1', form: 'λογ', writingSystem: 'el' },
              { ...FIXTURE_STAMPS, id: 'm-2', form: 'ος', writingSystem: 'el' },
            ],
          },
        ],
      };
      await renderPanel({ analysis });

      const row = await pickRow('ta-1');
      await openBreakdown(row);
      const input = within(detailFor('ta-1')).getByTestId('morpheme-breakdown-input');
      await userEvent.clear(input);
      // Not a request for the unsegmented state, which has its own control.
      await userEvent.type(input, 'λόγος');
      await userEvent.click(within(detailFor('ta-1')).getByTestId('morpheme-breakdown-save'));

      await settle();
      const saved = await savedAnalysis();
      expect(saved.tokenAnalyses[0].morphemes?.map((m) => m.form)).toEqual(['λόγος']);
    });

    it('rewrites a morpheme gloss for every token linked to the analysis', async () => {
      const analysis: TextAnalysis = {
        ...SHARED,
        tokenAnalyses: [
          {
            ...SHARED.tokenAnalyses[0],
            morphemes: [{ ...FIXTURE_STAMPS, id: 'm-1', form: 'λογ', writingSystem: 'el' }],
          },
        ],
      };
      await renderPanel({ analysis });

      const row = await pickRow('ta-1');
      await userEvent.type(
        within(row).getByTestId('catalog-row-morpheme-gloss-input'),
        'word-stem',
      );
      await userEvent.tab();

      await settle();
      const saved = await savedAnalysis();
      expect(saved.tokenAnalyses[0].morphemes?.[0].gloss).toEqual({ en: 'word-stem' });
    });

    describe('reporting uncommitted text', () => {
      /** One analysis with a breakdown, so the breakdown editor opens onto committed forms. */
      const SEGMENTED: TextAnalysis = {
        ...SHARED,
        tokenAnalyses: [
          {
            ...SHARED.tokenAnalyses[0],
            morphemes: [{ ...FIXTURE_STAMPS, id: 'm-1', form: 'λογ', writingSystem: 'el' }],
          },
        ],
      };

      it('reports a gloss held uncommitted, so the unsaved indicator lights while typing', async () => {
        const onPendingEditsChange = jest.fn();
        await renderPanel({ analysis: SHARED, onPendingEditsChange });

        const row = await pickRow('ta-1');
        await userEvent.type(within(row).getByTestId('catalog-row-gloss-input'), '!');

        expect(onPendingEditsChange).toHaveBeenLastCalledWith(true);
      });

      it('stops reporting a gloss once it commits on blur', async () => {
        const onPendingEditsChange = jest.fn();
        await renderPanel({ analysis: SHARED, onPendingEditsChange });

        const row = await pickRow('ta-1');
        await userEvent.type(within(row).getByTestId('catalog-row-gloss-input'), '!');
        await userEvent.tab();

        expect(onPendingEditsChange).toHaveBeenLastCalledWith(false);
      });

      it('sends a focused gloss before closing on a request that blurs nothing', async () => {
        const onClose = jest.fn();
        await renderPanel({ analysis: SHARED, onClose });
        const row = await pickRow('ta-1');
        await userEvent.type(within(row).getByTestId('catalog-row-gloss-input'), '!');

        fireEvent.click(screen.getByTestId('analysis-catalog-close'));

        await settle();
        const saved = await savedAnalysis();
        expect(saved.tokenAnalyses[0].gloss).toEqual({ en: 'word!' });
        expect(onClose).toHaveBeenCalled();
      });

      it('sends a focused gloss before switching to the concordance from outside', async () => {
        const onShowConcordance = jest.fn();
        const ref = createRef<AnalysisCatalogPanelHandle>();
        await renderPanel({ ref, analysis: SHARED, onShowConcordance });
        const row = await pickRow('ta-1');
        await userEvent.type(within(row).getByTestId('catalog-row-gloss-input'), '!');

        act(() => ref.current?.requestShowConcordance());

        await settle();
        const saved = await savedAnalysis();
        expect(saved.tokenAnalyses[0].gloss).toEqual({ en: 'word!' });
        expect(onShowConcordance).toHaveBeenCalled();
      });

      it('leaves a field outside the panel focused when switching to the concordance', async () => {
        const outside = document.createElement('input');
        document.body.append(outside);
        const ref = createRef<AnalysisCatalogPanelHandle>();
        await renderPanel({ ref, analysis: SHARED });
        outside.focus();

        act(() => ref.current?.requestShowConcordance());

        expect(outside).toHaveFocus();
        outside.remove();
      });

      it('reports a breakdown held uncommitted', async () => {
        const onPendingEditsChange = jest.fn();
        await renderPanel({ analysis: SEGMENTED, onPendingEditsChange });

        const row = await pickRow('ta-1');
        await openBreakdown(row);
        await userEvent.type(
          within(detailFor('ta-1')).getByTestId('morpheme-breakdown-input'),
          '-ος',
        );

        expect(onPendingEditsChange).toHaveBeenLastCalledWith(true);
      });

      it('stops reporting a breakdown once it is canceled', async () => {
        const onPendingEditsChange = jest.fn();
        await renderPanel({ analysis: SEGMENTED, onPendingEditsChange });

        const row = await pickRow('ta-1');
        await openBreakdown(row);
        await userEvent.type(
          within(detailFor('ta-1')).getByTestId('morpheme-breakdown-input'),
          '-ος',
        );
        await userEvent.click(within(detailFor('ta-1')).getByTestId('morpheme-breakdown-cancel'));

        expect(onPendingEditsChange).toHaveBeenLastCalledWith(false);
      });

      // The editor pre-fills the whole word on an unsegmented row, which is not typed work.
      it('reports nothing for a breakdown draft the reader has not touched', async () => {
        const onPendingEditsChange = jest.fn();
        await renderPanel({ analysis: SHARED, onPendingEditsChange });

        const row = await pickRow('ta-1');
        await openBreakdown(row);

        expect(onPendingEditsChange).not.toHaveBeenCalled();
      });
    });
  });

  describe('on a read-only analysis', () => {
    /** An analysis with a breakdown and a homograph peer, so every control has something to act on. */
    const READ_ONLY: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        {
          ...FIXTURE_STAMPS,
          id: 'ta-1',
          surfaceText: 'λόγος',
          gloss: { en: 'word' },
          morphemes: [
            {
              ...FIXTURE_STAMPS,
              id: 'm-1',
              form: 'λογ',
              gloss: { en: 'speak' },
              writingSystem: 'el',
            },
            { ...FIXTURE_STAMPS, id: 'm-2', form: 'ος', gloss: { en: 'NOM' }, writingSystem: 'el' },
          ],
        },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'λόγος', gloss: { en: 'speech' } },
      ],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0'), link('ta-2', 'GEN 1:2:0')],
    };

    /** Picks `ta-1` and returns its detail, where the edit controls would be. */
    async function pickReadOnlyRow(): Promise<HTMLElement> {
      await renderPanel({ analysis: READ_ONLY, readOnly: true });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));
      return detailFor('ta-1');
    }

    // An import is not the extension's record to rewrite: the storage layer rejects the write, and
    // the store has no save path, so an edit made here would vanish on the next remount.
    it('renders the gloss as text rather than as an input', async () => {
      const row = await pickReadOnlyRow();

      expect(within(row).getByTestId('readonly-catalog-gloss')).toHaveTextContent('word');
      expect(within(row).queryByTestId('catalog-row-gloss-input')).not.toBeInTheDocument();
    });

    it('renders the morpheme glosses as text rather than as inputs', async () => {
      const row = await pickReadOnlyRow();

      expect(
        within(row)
          .getAllByTestId('readonly-catalog-morpheme-gloss')
          .map((el) => el.textContent),
      ).toEqual(['speak', 'NOM']);
      expect(within(row).queryByTestId('catalog-row-morpheme-gloss-input')).not.toBeInTheDocument();
    });

    it('shows the breakdown without the control that would re-segment it', async () => {
      const row = await pickReadOnlyRow();

      expect(
        within(row)
          .getAllByTestId('catalog-row-morpheme')
          .map((el) => el.textContent),
      ).toEqual(['λογ', 'ος']);
      expect(within(row).queryByTestId('catalog-row-breakdown-open')).not.toBeInTheDocument();
    });

    it('withholds the merge and delete controls', async () => {
      const row = await pickReadOnlyRow();

      expect(within(row).queryByTestId('catalog-row-merge')).not.toBeInTheDocument();
      expect(within(row).queryByTestId('catalog-row-delete')).not.toBeInTheDocument();
    });

    // The box's heading names a split the reader cannot make from a read-only row.
    it('drops the breakdown box where the analysis segments nothing', async () => {
      const unsegmented: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
        tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0')],
      };
      await renderPanel({ analysis: unsegmented, readOnly: true });

      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      expect(
        within(detailFor('ta-1')).queryByTestId('catalog-row-morpheme'),
      ).not.toBeInTheDocument();
    });

    it('still shows the gloss of an analysis that segments nothing', async () => {
      const unsegmented: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος', gloss: { en: 'word' } },
        ],
        tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0')],
      };
      await renderPanel({ analysis: unsegmented, analysisLanguage: 'en', readOnly: true });

      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      expect(within(detailFor('ta-1')).getByTestId('readonly-catalog-gloss')).toHaveTextContent(
        'word',
      );
    });

    it('names an unglossed morpheme as unglossed rather than leaving it blank', async () => {
      const unglossed: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          {
            ...FIXTURE_STAMPS,
            id: 'ta-1',
            surfaceText: 'λόγος',
            morphemes: [{ ...FIXTURE_STAMPS, id: 'm-1', form: 'λογ', writingSystem: 'el' }],
          },
        ],
        tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0')],
      };
      await renderPanel({ analysis: unglossed, readOnly: true });

      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      expect(
        within(detailFor('ta-1')).getByTestId('readonly-catalog-morpheme-gloss'),
      ).toHaveTextContent('%interlinearizer_analysisCatalog_morphemeNoGloss%');
    });

    describe('linked to a lexicon', () => {
      /** An analysis glossed only through its sense. */
      const LINKED: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          {
            ...FIXTURE_STAMPS,
            id: 'ta-1',
            surfaceText: 'λόγος',
            glossSenseRef: testSenseRef('s-word'),
          },
        ],
        tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0')],
      };

      it("shows the sense's gloss where the analysis stores none", async () => {
        await renderPanel({
          analysis: LINKED,
          readOnly: true,
          senses: { 's-word': { gloss: { en: 'word' } } },
        });

        await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

        await waitFor(() =>
          expect(within(detailFor('ta-1')).getByTestId('readonly-catalog-gloss')).toHaveTextContent(
            'word',
          ),
        );
      });
    });

    // Reading the catalog is the whole point of opening it on an import, so only the writes go.
    it('still lists the analyses and their usages', async () => {
      const row = await pickReadOnlyRow();

      expect(listedAnalysisIds().toSorted()).toEqual(['ta-1', 'ta-2']);
      expect(within(row).getByTestId('catalog-usage')).toHaveAttribute(
        'data-token-ref',
        'GEN 1:1:0',
      );
    });
  });

  describe('lexicon links', () => {
    const SENSES = {
      's-word': { gloss: { en: 'word' } },
      's-stem': { gloss: { en: 'speak' } },
      's-new': { gloss: { en: 'reason' } },
    };

    /** A search hit for the sense `senseId` of the entry `entryId`. */
    function candidate(senseId: string, entryId = 'e-word'): SenseCandidate {
      return {
        gloss: { en: senseId },
        entryRef: { authority: TEST_LEXICON_AUTHORITY, entryId },
        senseRef: testSenseRef(senseId),
      };
    }

    const search = async () => [candidate('s-new')];

    /** An analysis of one word, with whatever a case sets beyond its form. */
    function wordAnalysis(
      overrides: Partial<TextAnalysis['tokenAnalyses'][number]> = {},
    ): TextAnalysis['tokenAnalyses'][number] {
      return { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος', ...overrides };
    }

    /** A one-word draft holding `analysis`. */
    function draftOf(...analyses: TextAnalysis['tokenAnalyses']): TextAnalysis {
      return {
        ...emptyAnalysis(),
        tokenAnalyses: analyses,
        tokenAnalysisLinks: analyses.map((a, i) =>
          link(a.id, `GEN 1:1:${i}`, 'approved', a.surfaceText),
        ),
      };
    }

    /** The stem of `λόγος`, as a morpheme carrying `overrides`. */
    function stem(overrides: Partial<MorphemeAnalysis> = {}): MorphemeAnalysis {
      return { ...FIXTURE_STAMPS, id: 'm-1', form: 'λογ', writingSystem: 'el', ...overrides };
    }

    /** Opens the control in `scope` and chooses the action named `key`. */
    async function chooseAction(scope: HTMLElement, key: string): Promise<void> {
      await userEvent.click(await within(scope).findByTestId('catalog-sense-control'));
      await userEvent.click(screen.getByText(`%interlinearizer_analysisCatalog_${key}%`));
    }

    /** Links the unlinked control in `scope` to the one sense its search finds. */
    async function linkFrom(scope: HTMLElement): Promise<void> {
      await userEvent.click(await within(scope).findByTestId('catalog-sense-control'));
      await userEvent.click(await screen.findByTestId('catalog-sense-candidate'));
      await settle();
    }

    /** Picks `ta-1` and returns its detail. */
    async function pickRow(): Promise<HTMLElement> {
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));
      return detailFor('ta-1');
    }

    it("offers the control in the picked row's detail rather than in its row", async () => {
      await renderPanel({
        analysis: draftOf(
          wordAnalysis({ gloss: { en: 'word' }, glossSenseRef: testSenseRef('s-word') }),
        ),
        senses: SENSES,
      });

      const detail = await pickRow();

      expect(await within(detail).findByTestId('catalog-sense-control')).toBeInTheDocument();
      expect(within(rowFor('ta-1')).queryByTestId('catalog-sense-control')).not.toBeInTheDocument();
    });

    it("offers the senses' glosses as placeholders for the gloss inputs, leaving them empty", async () => {
      await renderPanel({
        analysis: draftOf(
          wordAnalysis({
            glossSenseRef: testSenseRef('s-word'),
            morphemes: [stem({ senseRef: testSenseRef('s-stem') })],
          }),
        ),
        senses: SENSES,
      });

      const detail = await pickRow();

      const wordInput = within(detail).getByTestId('catalog-row-gloss-input');
      const stemInput = within(detail).getByTestId('catalog-row-morpheme-gloss-input');
      await waitFor(() => expect(wordInput).toHaveAttribute('placeholder', 'word'));
      await waitFor(() => expect(stemInput).toHaveAttribute('placeholder', 'speak'));
      expect(wordInput).toHaveValue('');
      expect(stemInput).toHaveValue('');
    });

    it('shows the sense gloss in the header where nothing is typed', async () => {
      await renderPanel({
        analysis: draftOf(wordAnalysis({ glossSenseRef: testSenseRef('s-word') })),
        senses: SENSES,
      });

      await waitFor(() =>
        expect(within(rowFor('ta-1')).getByTestId('catalog-row-gloss')).toHaveTextContent('word'),
      );
    });

    it('links a word to a sense found by searching its form', async () => {
      await renderPanel({ analysis: draftOf(wordAnalysis()), senses: SENSES, search });

      await linkFrom(await pickRow());

      expect((await savedAnalysis()).tokenAnalyses[0].glossSenseRef).toEqual(testSenseRef('s-new'));
    });

    it('links a morpheme, with its entry, to a sense found by searching its form', async () => {
      await renderPanel({
        analysis: draftOf(wordAnalysis({ morphemes: [stem()] })),
        senses: SENSES,
        search,
      });
      const detail = await pickRow();
      // The word's control sits beside its gloss, ahead of the morpheme's in the breakdown.
      const [, morphemeControl] = await within(detail).findAllByTestId('catalog-sense-control');

      await userEvent.click(morphemeControl);
      await userEvent.click(await screen.findByTestId('catalog-sense-candidate'));
      await settle();

      const [morpheme] = (await savedAnalysis()).tokenAnalyses[0].morphemes ?? [];
      expect(morpheme.senseRef).toEqual(testSenseRef('s-new'));
      expect(morpheme.entryRef).toEqual(candidate('s-new').entryRef);
    });

    it('changes the sense a word links to', async () => {
      await renderPanel({
        analysis: draftOf(wordAnalysis({ glossSenseRef: testSenseRef('s-word') })),
        senses: SENSES,
        listEntrySenses: async () => [candidate('s-word'), candidate('s-new')],
      });

      await chooseAction(await pickRow(), 'senseChangeAction');
      const [, other] = await screen.findAllByTestId('catalog-sense-candidate');
      await userEvent.click(other);
      await settle();

      expect((await savedAnalysis()).tokenAnalyses[0].glossSenseRef).toEqual(testSenseRef('s-new'));
    });

    it('links a word to another entry without folding it into a row that matches it unlinked', async () => {
      await renderPanel({
        analysis: draftOf(
          wordAnalysis({ gloss: { en: 'word' }, glossSenseRef: testSenseRef('s-word') }),
          wordAnalysis({ id: 'ta-2', gloss: { en: 'word' } }),
        ),
        senses: SENSES,
        search: async () => [candidate('s-other', 'e-other')],
      });

      await chooseAction(await pickRow(), 'senseOtherEntryAction');
      await userEvent.click(await screen.findByTestId('catalog-sense-candidate'));
      await settle();

      const saved = await savedAnalysis();
      expect(saved.tokenAnalyses.map((ta) => [ta.id, ta.glossSenseRef])).toEqual([
        ['ta-1', testSenseRef('s-other')],
        ['ta-2', undefined],
      ]);
      expect(saved.tokenAnalysisLinks.map((l) => [l.analysisId, l.token.tokenRef])).toEqual([
        ['ta-1', 'GEN 1:1:0'],
        ['ta-2', 'GEN 1:1:1'],
      ]);
    });

    it("adopts the sense's gloss as the gloss of a word with none typed, keeping the link", async () => {
      await renderPanel({
        analysis: draftOf(wordAnalysis({ glossSenseRef: testSenseRef('s-word') })),
        senses: SENSES,
      });

      await chooseAction(await pickRow(), 'senseAdoptGloss');
      await settle();

      const [saved] = (await savedAnalysis()).tokenAnalyses;
      expect(saved.gloss).toEqual({ en: 'word' });
      expect(saved.glossSenseRef).toEqual(testSenseRef('s-word'));
    });

    it('adopts the sense gloss over a typed gloss that differs', async () => {
      await renderPanel({
        analysis: draftOf(
          wordAnalysis({ gloss: { en: 'utterance' }, glossSenseRef: testSenseRef('s-word') }),
        ),
        senses: SENSES,
      });

      await chooseAction(await pickRow(), 'senseAdoptGloss');
      await settle();

      expect((await savedAnalysis()).tokenAnalyses[0].gloss).toEqual({ en: 'word' });
    });

    it("adopts a morpheme's sense gloss as its gloss", async () => {
      await renderPanel({
        analysis: draftOf(
          wordAnalysis({ morphemes: [stem({ senseRef: testSenseRef('s-stem') })] }),
        ),
        senses: SENSES,
      });
      const detail = await pickRow();

      await chooseAction(detail, 'senseAdoptGloss');
      await settle();

      const [morpheme] = (await savedAnalysis()).tokenAnalyses[0].morphemes ?? [];
      expect(morpheme.gloss).toEqual({ en: 'speak' });
      expect(morpheme.senseRef).toEqual(testSenseRef('s-stem'));
    });

    it("keeps the sense's gloss when the word is unlinked and the reader chooses to", async () => {
      await renderPanel({
        analysis: draftOf(
          wordAnalysis({
            gloss: { en: 'word' },
            glossSenseRef: testSenseRef('s-word'),
            morphemes: [stem()],
          }),
        ),
        senses: SENSES,
      });

      await chooseAction(await pickRow(), 'senseUnlink');
      await settle();

      const [saved] = (await savedAnalysis()).tokenAnalyses;
      expect(saved.glossSenseRef).toBeUndefined();
      expect(saved.gloss).toEqual({ en: 'word' });
    });

    it('asks before unlinking a word glossed only by its sense, and keeps the gloss on request', async () => {
      await renderPanel({
        analysis: draftOf(
          wordAnalysis({ glossSenseRef: testSenseRef('s-word'), morphemes: [stem()] }),
        ),
        senses: SENSES,
      });

      await chooseAction(await pickRow(), 'senseUnlink');
      await userEvent.click(screen.getByText('%interlinearizer_analysisCatalog_senseKeepGloss%'));
      await settle();

      const [saved] = (await savedAnalysis()).tokenAnalyses;
      expect(saved.glossSenseRef).toBeUndefined();
      expect(saved.gloss).toEqual({ en: 'word' });
    });

    it('unlinks a word glossed only by its sense and drops the gloss on request', async () => {
      await renderPanel({
        analysis: draftOf(
          wordAnalysis({ glossSenseRef: testSenseRef('s-word'), morphemes: [stem()] }),
        ),
        senses: SENSES,
      });

      await chooseAction(await pickRow(), 'senseUnlink');
      await userEvent.click(screen.getByText('%interlinearizer_analysisCatalog_senseRemoveGloss%'));
      await settle();

      const [saved] = (await savedAnalysis()).tokenAnalyses;
      expect(saved.glossSenseRef).toBeUndefined();
      expect(saved.gloss).toBeUndefined();
    });

    it('removes a row that held nothing but its link when it is unlinked', async () => {
      await renderPanel({
        analysis: draftOf(wordAnalysis({ glossSenseRef: testSenseRef('s-word') })),
        senses: SENSES,
      });

      await chooseAction(await pickRow(), 'senseUnlink');
      await userEvent.click(screen.getByText('%interlinearizer_analysisCatalog_senseRemoveGloss%'));
      await settle();

      expect((await savedAnalysis()).tokenAnalyses).toEqual([]);
      expect(screen.queryByTestId('catalog-row')).not.toBeInTheDocument();
    });

    it("unlinks a morpheme, keeping its sense's gloss on request", async () => {
      await renderPanel({
        analysis: draftOf(
          wordAnalysis({ morphemes: [stem({ senseRef: testSenseRef('s-stem') })] }),
        ),
        senses: SENSES,
      });
      const detail = await pickRow();

      await chooseAction(detail, 'senseUnlink');
      await userEvent.click(screen.getByText('%interlinearizer_analysisCatalog_senseKeepGloss%'));
      await settle();

      const [morpheme] = (await savedAnalysis()).tokenAnalyses[0].morphemes ?? [];
      expect(morpheme.senseRef).toBeUndefined();
      expect(morpheme.gloss).toEqual({ en: 'speak' });
    });

    describe('when the edit makes the row identical to another', () => {
      /** Two words that differ only in whether each links to `s-word` as its stem sense. */
      function twins(linked: string) {
        const withLink = { gloss: { en: 'word' }, glossSenseRef: testSenseRef('s-word') };
        const without = { gloss: { en: 'word' } };
        return draftOf(
          wordAnalysis(linked === 'first' ? withLink : without),
          wordAnalysis({ id: 'ta-2', ...(linked === 'first' ? without : withLink) }),
        );
      }

      it('folds a row into its twin on linking, and says so', async () => {
        await renderPanel({
          analysis: twins('second'),
          senses: SENSES,
          search: async () => [candidate('s-word')],
        });

        await linkFrom(await pickRow());

        expect(listedAnalysisIds()).toHaveLength(1);
        expect(screen.getByTestId('catalog-merge-notice')).toHaveTextContent(
          '%interlinearizer_analysisCatalog_merged%',
        );
      });

      it('folds a row into its twin on unlinking, and says so', async () => {
        await renderPanel({ analysis: twins('first'), senses: SENSES });

        await chooseAction(await pickRow(), 'senseUnlink');
        await settle();

        expect(listedAnalysisIds()).toHaveLength(1);
        expect(screen.getByTestId('catalog-merge-notice')).toHaveTextContent(
          '%interlinearizer_analysisCatalog_merged%',
        );
      });
    });
  });

  describe('merging on edit', () => {
    /** Two homographs whose glosses differ, so editing one into the other's collapses them. */
    const TWO_HOMOGRAPHS: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'ἀρχῇ', gloss: { en: 'start' } },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'ἀρχῇ', gloss: { en: 'beginning' } },
      ],
      tokenAnalysisLinks: [
        link('ta-1', 'GEN 1:1:0'),
        link('ta-2', 'GEN 1:3:4'),
        link('ta-2', 'GEN 2:7:2'),
      ],
    };

    /** Edits `ta-1`'s gloss to match `ta-2`'s, which collapses the two onto `ta-2`. */
    async function editIntoEquality(): Promise<void> {
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));
      const input = within(detailFor('ta-1')).getByTestId('catalog-row-gloss-input');
      await userEvent.clear(input);
      await userEvent.type(input, 'beginning');
      await userEvent.tab();
    }

    it('drops the edited row and moves its usages onto the surviving one', async () => {
      await renderPanel({ analysis: TWO_HOMOGRAPHS });

      await editIntoEquality();

      expect(listedAnalysisIds()).toEqual(['ta-2']);
      expect(within(rowFor('ta-2')).getByTestId('catalog-row-usage-count')).toHaveTextContent('3');
    });

    it('moves the detail onto the surviving row', async () => {
      // A row used more than either homograph lists first, so a detail left to fall back to the
      // first row would show it rather than the survivor.
      await renderPanel({
        analysis: {
          ...TWO_HOMOGRAPHS,
          tokenAnalyses: [
            ...TWO_HOMOGRAPHS.tokenAnalyses,
            { ...FIXTURE_STAMPS, id: 'ta-lead', surfaceText: 'λόγος' },
          ],
          tokenAnalysisLinks: [
            ...TWO_HOMOGRAPHS.tokenAnalysisLinks,
            ...[1, 2, 3, 4].map((verse) => link('ta-lead', `GEN 3:${verse}:0`)),
          ],
        },
      });

      await editIntoEquality();

      expect(detailFor('ta-2')).toBeInTheDocument();
    });

    it('leaves the detail on a row the reader picks while the edit is in flight', async () => {
      await renderPanel({
        analysis: {
          ...TWO_HOMOGRAPHS,
          tokenAnalyses: [
            ...TWO_HOMOGRAPHS.tokenAnalyses,
            { ...FIXTURE_STAMPS, id: 'ta-other', surfaceText: 'λόγος' },
          ],
        },
      });
      const release = holding('interlinearizer.writeAnalysisGloss');
      await editIntoEquality();

      await userEvent.click(within(rowFor('ta-other')).getByTestId('catalog-row-surface'));
      release();
      await settle();

      expect(screen.getByTestId('catalog-merge-notice')).toBeInTheDocument();
      expect(detailFor('ta-other')).toBeInTheDocument();
    });

    it('announces where the edited row went', async () => {
      await renderPanel({ analysis: TWO_HOMOGRAPHS });

      await editIntoEquality();

      // The notice names the surviving gloss and its new count, so a row vanishing while another's
      // count jumps reads as the convergence it is rather than as lost work.
      expect(screen.getByTestId('catalog-merge-notice')).toHaveTextContent(
        '%interlinearizer_analysisCatalog_merged%',
      );
    });

    it('names the survivor by its form when it carries no gloss', async () => {
      const morphemes = [{ ...FIXTURE_STAMPS, id: 'm-1', form: 'ἀρχ', writingSystem: 'el' }];
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          // A breakdown apiece, so clearing ta-1's gloss leaves a record with content rather than
          // an empty one — and one identical to ta-2, which collapses the two onto a survivor
          // there is no gloss to name.
          {
            ...FIXTURE_STAMPS,
            id: 'ta-1',
            surfaceText: 'ἀρχῇ',
            gloss: { en: 'start' },
            morphemes,
          },
          { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'ἀρχῇ', morphemes },
        ],
        tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0'), link('ta-2', 'GEN 1:3:4')],
      };
      await renderPanel({ analysis });

      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));
      await userEvent.clear(within(detailFor('ta-1')).getByTestId('catalog-row-gloss-input'));
      await userEvent.tab();

      expect(screen.getByTestId('catalog-merge-notice')).toHaveTextContent(
        '%interlinearizer_analysisCatalog_mergedNoGloss%',
      );
    });

    it('names the survivor by its form when the edited row ranks past the rows fetched', async () => {
      mockKeyAsValueLocalizedStrings({
        '%interlinearizer_analysisCatalog_mergedNoGloss%': 'Merged into {form}',
      });
      const morphemes = [{ ...FIXTURE_STAMPS, id: 'm-1', form: 'ἀρχ', writingSystem: 'el' }];
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'ἀρχῇ', gloss: { en: 'start' }, morphemes },
          { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'ἀρχῇ', morphemes },
          // Glosses that sort ahead of ta-1's, enough to push it past the rows first fetched.
          ...manyAnalyses('filler', (index) => index),
        ],
        tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0'), link('ta-2', 'GEN 1:3:4')],
      };
      await renderPanel({ analysis });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));
      await userEvent.click(screen.getByTestId('catalog-sort-gloss'));
      await settle();
      expect(listedAnalysisIds()).not.toContain('ta-1');

      await userEvent.clear(within(detailFor('ta-1')).getByTestId('catalog-row-gloss-input'));
      await userEvent.tab();

      expect(screen.getByTestId('catalog-merge-notice')).toHaveTextContent('Merged into ἀρχῇ');
    });

    it('leaves no notice when an edit empties the record away', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        // Gloss and nothing else, so clearing it leaves an empty record, which is removed outright
        // rather than collapsed onto anything — there is no survivor to send the reader to.
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος', gloss: { en: 'word' } },
        ],
        tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0')],
      };
      await renderPanel({ analysis });

      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));
      await userEvent.clear(within(detailFor('ta-1')).getByTestId('catalog-row-gloss-input'));
      await userEvent.tab();

      expect(screen.queryByTestId('catalog-merge-notice')).not.toBeInTheDocument();
      expect(screen.queryAllByTestId('catalog-row')).toHaveLength(0);
    });

    it('leaves no notice when the emptied record’s token keeps an unrelated candidate', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        // A token may carry several links at once, only the approved one being unique. Clearing the
        // approved record's gloss empties it away, leaving the candidate behind untouched — which
        // is not a collapse onto it, however much the surviving link looks like one.
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος', gloss: { en: 'word' } },
          { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'λόγος', gloss: { en: 'reason' } },
        ],
        tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0'), link('ta-2', 'GEN 1:1:0', 'candidate')],
      };
      await renderPanel({ analysis });

      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));
      await userEvent.clear(within(detailFor('ta-1')).getByTestId('catalog-row-gloss-input'));
      await userEvent.tab();

      expect(screen.queryByTestId('catalog-merge-notice')).not.toBeInTheDocument();
    });

    it('announces where an unused row went', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        // ta-1 is unlinked, as an imported wordform inventory arrives. No usage count moves when it
        // collapses, so the notice is all the reader gets.
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'ἀρχῇ', gloss: { en: 'start' } },
          { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'ἀρχῇ', gloss: { en: 'beginning' } },
        ],
        tokenAnalysisLinks: [link('ta-2', 'GEN 1:3:4'), link('ta-2', 'GEN 2:7:2')],
      };
      await renderPanel({ analysis });

      await editIntoEquality();

      expect(listedAnalysisIds()).toEqual(['ta-2']);
      expect(screen.getByTestId('catalog-merge-notice')).toHaveTextContent(
        '%interlinearizer_analysisCatalog_merged%',
      );
    });

    it('leaves no notice when an edit collapses nothing', async () => {
      await renderPanel({ analysis: TWO_HOMOGRAPHS });

      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));
      const input = within(detailFor('ta-1')).getByTestId('catalog-row-gloss-input');
      await userEvent.clear(input);
      await userEvent.type(input, 'origin');
      await userEvent.tab();

      expect(screen.queryByTestId('catalog-merge-notice')).not.toBeInTheDocument();
    });

    // The earlier notice would name a row that is no longer there, over a count the merge moved.
    it('takes the notice down when a merge takes the survivor it named away', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'ἀρχῇ', gloss: { en: 'start' } },
          { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'ἀρχῇ', gloss: { en: 'beginning' } },
          { ...FIXTURE_STAMPS, id: 'ta-3', surfaceText: 'ἀρχῇ', gloss: { en: 'origin' } },
        ],
        tokenAnalysisLinks: [
          link('ta-1', 'GEN 1:1:0'),
          link('ta-2', 'GEN 1:3:4'),
          link('ta-3', 'GEN 2:7:2'),
        ],
      };
      await renderPanel({ analysis });
      await editIntoEquality();
      expect(screen.getByTestId('catalog-merge-notice')).toBeInTheDocument();

      await userEvent.click(within(rowFor('ta-3')).getByTestId('catalog-row-surface'));
      await userEvent.click(within(detailFor('ta-3')).getByTestId('catalog-row-merge'));
      await userEvent.click(mergeCheckFor('ta-2'));
      await userEvent.click(screen.getByTestId('catalog-merge-confirm'));

      expect(listedAnalysisIds()).toEqual(['ta-3']);
      expect(screen.queryByTestId('catalog-merge-notice')).not.toBeInTheDocument();
    });

    it('dismisses the notice from its own control', async () => {
      await renderPanel({ analysis: TWO_HOMOGRAPHS });
      await editIntoEquality();

      await userEvent.click(screen.getByTestId('catalog-merge-notice-dismiss'));

      expect(screen.queryByTestId('catalog-merge-notice')).not.toBeInTheDocument();
    });

    it('takes the notice down once a row is revealed', async () => {
      const ref = createRef<AnalysisCatalogPanelHandle>();
      await renderPanel({ ref, analysis: TWO_HOMOGRAPHS });
      await editIntoEquality();

      act(() => ref.current?.revealRow('ta-2'));
      await settle();

      expect(screen.queryByTestId('catalog-merge-notice')).not.toBeInTheDocument();
    });

    // Neither homograph is linked, so the survivor inherits no usages to carry it up the listing
    // and stays wherever its gloss sorts it — here past the end of the window's first chunk.
    it('mounts a survivor the window would otherwise leave off', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'ta-src', surfaceText: 'ἀρχῇ', gloss: { en: 'aaa' } },
          ...manyAnalyses('filler', (index) => index),
          { ...FIXTURE_STAMPS, id: 'ta-dst', surfaceText: 'ἀρχῇ', gloss: { en: 'zzz' } },
        ],
        tokenAnalysisLinks: [],
      };
      await renderPanel({ analysis });

      await userEvent.click(screen.getByTestId('catalog-sort-gloss'));
      expect(listedAnalysisIds()).not.toContain('ta-dst');

      await userEvent.click(within(rowFor('ta-src')).getByTestId('catalog-row-surface'));
      const input = within(detailFor('ta-src')).getByTestId('catalog-row-gloss-input');
      await userEvent.clear(input);
      await userEvent.type(input, 'zzz');
      await userEvent.tab();
      await settle();

      expect(screen.getByTestId('catalog-merge-notice')).toBeInTheDocument();
      expect(listedAnalysisIds()).toContain('ta-dst');
    });

    // The notice outlives the listing it was raised against, so a search narrowing the survivor
    // away leaves it naming a row that is nowhere to be mounted.
    it('holds the notice when a search excludes the survivor', async () => {
      await renderPanel({ analysis: TWO_HOMOGRAPHS });
      await editIntoEquality();

      await userEvent.type(searchBox(), 'zzz');

      expect(screen.queryAllByTestId('catalog-row')).toHaveLength(0);
      expect(screen.getByTestId('catalog-merge-notice')).toBeInTheDocument();
    });
  });

  describe('merging into another row', () => {
    const TWO_HOMOGRAPHS: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'ἀρχῇ', gloss: { en: 'start' } },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'ἀρχῇ', gloss: { en: 'beginning' } },
      ],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0'), link('ta-2', 'GEN 1:3:4')],
    };

    it('offers the merge control to a row with pool peers', async () => {
      await renderPanel({ analysis: TWO_HOMOGRAPHS });

      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      expect(within(detailFor('ta-1')).getByTestId('catalog-row-merge')).toBeInTheDocument();
    });

    it('withholds the merge control from a row with no pool peers', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' }],
        tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0')],
      };
      await renderPanel({ analysis });

      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      expect(within(detailFor('ta-1')).queryByTestId('catalog-row-merge')).not.toBeInTheDocument();
    });

    it('moves every usage onto the chosen target', async () => {
      await renderPanel({ analysis: TWO_HOMOGRAPHS });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-merge'));
      await userEvent.click(mergeCheckFor('ta-2'));
      await userEvent.click(screen.getByTestId('catalog-merge-confirm'));

      expect(listedAnalysisIds()).toEqual(['ta-1']);
      expect(within(rowFor('ta-1')).getByTestId('catalog-row-usage-count')).toHaveTextContent('2');
    });

    it('keeps the survivor stale when the merge settles on its stale breakdown', async () => {
      const analysis: TextAnalysis = {
        ...TWO_HOMOGRAPHS,
        tokenAnalyses: [
          {
            ...TWO_HOMOGRAPHS.tokenAnalyses[0],
            morphemes: [
              { id: 'm-1', form: 'ἀρχχ', writingSystem: 'el' },
              { id: 'm-2', form: 'ῇ', writingSystem: 'el' },
            ],
            morphemesStale: true,
          },
          TWO_HOMOGRAPHS.tokenAnalyses[1],
        ],
      };
      await renderPanel({ analysis });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-merge'));
      await userEvent.click(mergeCheckFor('ta-2'));
      await userEvent.click(screen.getByTestId('catalog-merge-confirm'));

      await settle();
      const saved = await savedAnalysis();
      expect(saved.tokenAnalyses).toEqual([expect.objectContaining({ morphemesStale: true })]);
    });

    it('names the surface form both sides share', async () => {
      await renderPanel({ analysis: TWO_HOMOGRAPHS });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-merge'));

      expect(screen.getByTestId('catalog-merge-form')).toHaveTextContent('ἀρχῇ');
      expect(screen.getByTestId('catalog-merge-form-label')).toHaveTextContent(
        '%interlinearizer_analysisCatalog_mergeForm%',
      );
    });

    // The stub renders tooltip content as the trigger's `title`, clipping being unmeasurable here.

    it('starts the row the panel was opened from as the surviving analysis', async () => {
      await renderPanel({ analysis: TWO_HOMOGRAPHS, analysisLanguage: 'en' });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-merge'));

      expect(mergeCandidateIds()[0]).toBe('ta-1');
      expect(mergeCheckFor('ta-1')).toBeDisabled();
    });

    it('leaves every other analysis out so the merge is not defaulted into', async () => {
      await renderPanel({ analysis: TWO_HOMOGRAPHS, analysisLanguage: 'en' });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-merge'));

      expect(mergeCheckFor('ta-2')).not.toBeChecked();
      expect(screen.getByTestId('catalog-merge-confirm')).toBeDisabled();
    });

    it('lists every homograph, the opened row included', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          ...TWO_HOMOGRAPHS.tokenAnalyses,
          { ...FIXTURE_STAMPS, id: 'ta-3', surfaceText: 'ἀρχῇ', gloss: { en: 'origin' } },
        ],
        tokenAnalysisLinks: [...TWO_HOMOGRAPHS.tokenAnalysisLinks, link('ta-3', 'GEN 1:5:2')],
      };
      await renderPanel({ analysis });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-merge'));

      expect(mergeCandidateIds()).toEqual(['ta-1', 'ta-2', 'ta-3']);
    });

    it('makes a promoted analysis the one the rest are merged into', async () => {
      await renderPanel({ analysis: TWO_HOMOGRAPHS });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));
      await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-merge'));

      await userEvent.click(mergePromoteFor('ta-2'));

      expect(mergeCandidateIds()[0]).toBe('ta-2');
      // The analysis it displaced was going to survive, so it stays in the merge.
      expect(mergeCheckFor('ta-1')).toBeChecked();
    });

    it('refuses to merge while nothing but the survivor is selected', async () => {
      await renderPanel({ analysis: TWO_HOMOGRAPHS });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-merge'));

      expect(screen.getByTestId('catalog-merge-confirm')).toBeDisabled();
    });

    it('offers the merge once another analysis is selected', async () => {
      await renderPanel({ analysis: TWO_HOMOGRAPHS });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));
      await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-merge'));

      await userEvent.click(mergeCheckFor('ta-2'));

      expect(screen.getByTestId('catalog-merge-confirm')).toBeEnabled();
    });

    it('merges into the analysis the panel was pointed at, not the row it was opened from', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          ...TWO_HOMOGRAPHS.tokenAnalyses,
          { ...FIXTURE_STAMPS, id: 'ta-3', surfaceText: 'ἀρχῇ', gloss: { en: 'origin' } },
          // Used more than the merged row, so it lists first and a detail left to fall back to the
          // first row would show it rather than the survivor.
          { ...FIXTURE_STAMPS, id: 'ta-lead', surfaceText: 'λόγος' },
        ],
        tokenAnalysisLinks: [
          ...TWO_HOMOGRAPHS.tokenAnalysisLinks,
          link('ta-3', 'GEN 1:5:2'),
          ...[1, 2, 3, 4].map((verse) => link('ta-lead', `GEN 3:${verse}:0`)),
        ],
      };
      await renderPanel({ analysis });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));
      await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-merge'));

      // Opened from ta-1, but redirected: promoting ta-3 leaves ta-1 in the merge it was heading.
      await userEvent.click(mergePromoteFor('ta-3'));
      await userEvent.click(mergeCheckFor('ta-2'));
      await userEvent.click(screen.getByTestId('catalog-merge-confirm'));

      expect(listedAnalysisIds()).toEqual(['ta-lead', 'ta-3']);
      expect(within(rowFor('ta-3')).getByTestId('catalog-row-usage-count')).toHaveTextContent('3');
      expect(detailFor('ta-3')).toBeInTheDocument();
    });

    it('shows the opened row its morpheme breakdown beside its gloss', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          {
            ...FIXTURE_STAMPS,
            id: 'ta-1',
            surfaceText: 'ἀρχῇ',
            gloss: { en: 'start' },
            morphemes: [
              {
                ...FIXTURE_STAMPS,
                id: 'm-1',
                form: 'ἀρχ',
                gloss: { en: 'begin' },
                writingSystem: 'el',
              },
              {
                ...FIXTURE_STAMPS,
                id: 'm-2',
                form: 'ῇ',
                gloss: { en: 'DAT' },
                writingSystem: 'el',
              },
            ],
          },
          { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'ἀρχῇ', gloss: { en: 'beginning' } },
        ],
        tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0'), link('ta-2', 'GEN 1:3:4')],
      };
      await renderPanel({ analysis, analysisLanguage: 'en' });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-merge'));

      const breakdown = within(mergeCandidateFor('ta-1')).getByTestId('catalog-merge-breakdown');
      expect(breakdown).toHaveTextContent('ἀρχ');
      expect(breakdown).toHaveTextContent('DAT');
    });

    it('shows each candidate its morpheme breakdown beside its gloss', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'ἀρχῇ', gloss: { en: 'start' } },
          {
            ...FIXTURE_STAMPS,
            id: 'ta-2',
            surfaceText: 'ἀρχῇ',
            gloss: { en: 'beginning' },
            morphemes: [
              {
                ...FIXTURE_STAMPS,
                id: 'm-1',
                form: 'ἀρχ',
                gloss: { en: 'begin' },
                writingSystem: 'el',
              },
              {
                ...FIXTURE_STAMPS,
                id: 'm-2',
                form: 'ῇ',
                gloss: { en: 'DAT' },
                writingSystem: 'el',
              },
            ],
          },
        ],
        tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0'), link('ta-2', 'GEN 1:3:4')],
      };
      await renderPanel({ analysis, analysisLanguage: 'en' });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-merge'));

      const breakdown = within(mergeCandidateFor('ta-2')).getByTestId('catalog-merge-breakdown');
      expect(breakdown).toHaveTextContent('ἀρχ');
      expect(breakdown).toHaveTextContent('DAT');
    });

    it('says so outright on a target that carries no breakdown', async () => {
      await renderPanel({ analysis: TWO_HOMOGRAPHS, analysisLanguage: 'en' });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-merge'));

      // Blank where a breakdown would be reads as a rendering fault rather than as an analysis
      // that segments nothing, which is what the reader is choosing between.
      expect(
        within(mergeCandidateFor('ta-2')).getByTestId('catalog-merge-morpheme-none'),
      ).toHaveTextContent('%interlinearizer_analysisCatalog_noBreakdown%');
    });

    it('leaves both analyses alone when the picker is canceled', async () => {
      await renderPanel({ analysis: TWO_HOMOGRAPHS });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-merge'));
      await userEvent.click(screen.getByTestId('catalog-merge-cancel'));

      // Both still listed; the order is the default most-used-first, which the two tie on.
      expect(listedAnalysisIds()).toHaveLength(2);
      expect(listedAnalysisIds()).toContain('ta-1');
      expect(listedAnalysisIds()).toContain('ta-2');
    });

    it('labels a candidate that carries no gloss rather than leaving it nameless', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'ἀρχῇ', gloss: { en: 'start' } },
          {
            ...FIXTURE_STAMPS,
            id: 'ta-2',
            surfaceText: 'ἀρχῇ',
            morphemes: [{ ...FIXTURE_STAMPS, id: 'm-1', form: 'ἀρχ', writingSystem: 'el' }],
          },
        ],
        tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:0'), link('ta-2', 'GEN 1:3:4')],
      };
      await renderPanel({ analysis });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-merge'));

      // The stub leaves every key unresolved, which stands in for the lookup not having landed —
      // so the candidate falls back to the em dash rather than being offered as a blank choice.
      expect(
        within(mergeCandidateFor('ta-2')).getByTestId('catalog-merge-gloss'),
      ).toHaveTextContent('—');
    });

    it('refuses to merge until a target is chosen', async () => {
      await renderPanel({ analysis: TWO_HOMOGRAPHS });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-merge'));

      expect(screen.getByTestId('catalog-merge-confirm')).toBeDisabled();
    });

    // The merge is allowed to converge; the panel warns first, and the announcement then names the
    // record the collapse actually left standing rather than the one the merge was aimed at.
    it('reports the analysis a converging merge left standing', async () => {
      mockKeyAsValueLocalizedStrings({
        '%interlinearizer_analysisCatalog_merged%': '{gloss}, {count} uses',
      });
      const announceUndoable = jest.fn();
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'ἀρχῇ', gloss: { en: 'start' } },
          { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'ἀρχῇ', gloss: { en: 'beginning' } },
          { ...FIXTURE_STAMPS, id: 'ta-3', surfaceText: 'ἀρχῇ', gloss: { en: 'origin' } },
        ],
        tokenAnalysisLinks: [
          link('ta-1', 'GEN 1:1:0'),
          link('ta-2', 'GEN 1:3:4'),
          link('ta-3', 'GEN 2:7:2'),
        ],
      };
      await renderPanel({ announceUndoable, analysis, analysisLanguage: 'en' });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));
      await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-merge'));
      await userEvent.click(mergeCheckFor('ta-2'));

      // Edited to say what ta-3 says, which the merge leaves out — so the survivor collapses onto it.
      const gloss = screen.getByTestId('catalog-merge-content-gloss');
      await userEvent.clear(gloss);
      await userEvent.type(gloss, 'origin');
      expect(screen.getByTestId('catalog-merge-collapse-warning')).toBeInTheDocument();
      await userEvent.click(screen.getByTestId('catalog-merge-confirm'));

      expect(listedAnalysisIds()).toEqual(['ta-3']);
      expect(within(rowFor('ta-3')).getByTestId('catalog-row-usage-count')).toHaveTextContent('3');
      expect(announceUndoable).toHaveBeenCalledWith('origin, 3 uses');
    });

    it('offers to undo a merge, naming the analysis it left standing', async () => {
      mockKeyAsValueLocalizedStrings({
        '%interlinearizer_analysisCatalog_merged%': '{gloss}, {count} uses',
      });
      const announceUndoable = jest.fn();
      await renderPanel({ announceUndoable, analysis: TWO_HOMOGRAPHS });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));
      await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-merge'));
      await userEvent.click(mergeCheckFor('ta-2'));

      await userEvent.click(screen.getByTestId('catalog-merge-confirm'));

      expect(announceUndoable).toHaveBeenCalledWith('start, 2 uses');
      expect(screen.queryByTestId('catalog-merge-notice')).not.toBeInTheDocument();
    });

    it('counts a token approved to two merged analyses once', async () => {
      mockKeyAsValueLocalizedStrings({
        '%interlinearizer_analysisCatalog_merged%': '{gloss}, {count} uses',
      });
      const announceUndoable = jest.fn();
      await renderPanel({
        announceUndoable,
        analysis: {
          ...TWO_HOMOGRAPHS,
          tokenAnalysisLinks: [...TWO_HOMOGRAPHS.tokenAnalysisLinks, link('ta-2', 'GEN 1:1:0')],
        },
      });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));
      await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-merge'));
      await userEvent.click(mergeCheckFor('ta-2'));

      await userEvent.click(screen.getByTestId('catalog-merge-confirm'));

      expect(announceUndoable).toHaveBeenCalledWith('start, 2 uses');
    });

    it('offers to undo a merge settled on nothing, which takes every record away', async () => {
      mockKeyAsValueLocalizedStrings({
        '%interlinearizer_analysisCatalog_mergedEmpty%': '{form} emptied, {count} uses',
      });
      const announceUndoable = jest.fn();
      await renderPanel({ announceUndoable, analysis: TWO_HOMOGRAPHS });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));
      await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-merge'));
      await userEvent.click(mergeCheckFor('ta-2'));

      await userEvent.clear(screen.getByTestId('catalog-merge-content-gloss'));
      await userEvent.click(screen.getByTestId('catalog-merge-confirm'));

      expect(screen.getByTestId('analysis-catalog-empty')).toBeInTheDocument();
      expect(announceUndoable).toHaveBeenCalledWith('ἀρχῇ emptied, 2 uses');
      expect(screen.queryByTestId('catalog-merge-notice')).not.toBeInTheDocument();
    });

    describe('over an unsaved breakdown', () => {
      /** Picks `ta-1` and types a re-segmentation into it without saving. */
      async function typeUnsavedBreakdown(analysisId = 'ta-1') {
        await userEvent.click(within(rowFor(analysisId)).getByTestId('catalog-row-surface'));
        await openBreakdown(detailFor(analysisId));
        const input = within(detailFor(analysisId)).getByTestId('morpheme-breakdown-input');
        await userEvent.clear(input);
        await userEvent.type(input, 'ἀρχ ῇ');
      }

      it('asks before merging away the analysis a breakdown draft is keyed to', async () => {
        await renderPanel({ analysis: TWO_HOMOGRAPHS });
        await typeUnsavedBreakdown();

        await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-merge'));

        expect(screen.getByTestId('catalog-close-title')).toBeInTheDocument();
        expect(screen.queryByTestId('catalog-merge-confirm')).not.toBeInTheDocument();
      });

      it('keeps the draft and both analyses when the discard is declined', async () => {
        await renderPanel({ analysis: TWO_HOMOGRAPHS });
        await typeUnsavedBreakdown();
        await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-merge'));

        await userEvent.click(screen.getByTestId('catalog-close-cancel'));

        expect(listedAnalysisIds()).toHaveLength(2);
        expect(within(detailFor('ta-1')).getByTestId('morpheme-breakdown-input')).toHaveValue(
          'ἀρχ ῇ',
        );
      });

      it('opens the merge picker once the draft is given up', async () => {
        await renderPanel({ analysis: TWO_HOMOGRAPHS });
        await typeUnsavedBreakdown();
        await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-merge'));

        await userEvent.click(screen.getByTestId('catalog-close-discard'));

        expect(screen.getByTestId('catalog-merge-confirm')).toBeInTheDocument();
        expect(listedAnalysisIds()).toHaveLength(2);
      });

      // The opening ask covers only the row the picker was opened from.
      it('asks before a confirmed merge spends an analysis a draft is keyed to', async () => {
        const analysis: TextAnalysis = {
          ...emptyAnalysis(),
          tokenAnalyses: [
            ...TWO_HOMOGRAPHS.tokenAnalyses,
            { ...FIXTURE_STAMPS, id: 'ta-3', surfaceText: 'ἀρχῇ', gloss: { en: 'origin' } },
          ],
          tokenAnalysisLinks: [...TWO_HOMOGRAPHS.tokenAnalysisLinks, link('ta-3', 'GEN 1:5:2')],
        };
        await renderPanel({ analysis });
        await typeUnsavedBreakdown();

        // Opened from ta-2, which carries no draft, then made to fold in ta-1, which does.
        await userEvent.click(within(rowFor('ta-2')).getByTestId('catalog-row-surface'));
        await userEvent.click(within(detailFor('ta-2')).getByTestId('catalog-row-merge'));
        await userEvent.click(mergeCheckFor('ta-1'));
        await userEvent.click(screen.getByTestId('catalog-merge-confirm'));

        expect(screen.getByTestId('catalog-close-title')).toBeInTheDocument();
        expect(listedAnalysisIds()).toHaveLength(3);
      });

      it('merges the analysis whose draft was given up', async () => {
        const analysis: TextAnalysis = {
          ...emptyAnalysis(),
          tokenAnalyses: [
            ...TWO_HOMOGRAPHS.tokenAnalyses,
            { ...FIXTURE_STAMPS, id: 'ta-3', surfaceText: 'ἀρχῇ', gloss: { en: 'origin' } },
          ],
          tokenAnalysisLinks: [...TWO_HOMOGRAPHS.tokenAnalysisLinks, link('ta-3', 'GEN 1:5:2')],
        };
        await renderPanel({ analysis });
        await typeUnsavedBreakdown();
        await userEvent.click(within(rowFor('ta-2')).getByTestId('catalog-row-surface'));
        await userEvent.click(within(detailFor('ta-2')).getByTestId('catalog-row-merge'));
        await userEvent.click(mergeCheckFor('ta-1'));
        await userEvent.click(screen.getByTestId('catalog-merge-confirm'));

        await userEvent.click(screen.getByTestId('catalog-close-discard'));

        expect(listedAnalysisIds()).not.toContain('ta-1');
        expect(within(rowFor('ta-2')).getByTestId('catalog-row-usage-count')).toHaveTextContent(
          '2',
        );
      });

      /** Three records of the one form, so a merge can be opened from a row carrying no draft. */
      const THREE_HOMOGRAPHS: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          ...TWO_HOMOGRAPHS.tokenAnalyses,
          { ...FIXTURE_STAMPS, id: 'ta-3', surfaceText: 'ἀρχῇ', gloss: { en: 'origin' } },
        ],
        tokenAnalysisLinks: [...TWO_HOMOGRAPHS.tokenAnalysisLinks, link('ta-3', 'GEN 1:5:2')],
      };

      /** Opens the picker on the undrafted `ta-3` and folds both drafted records into it. */
      async function confirmMergeOfBothDrafts() {
        await typeUnsavedBreakdown('ta-1');
        await typeUnsavedBreakdown('ta-2');
        await userEvent.click(within(rowFor('ta-3')).getByTestId('catalog-row-surface'));
        await userEvent.click(within(detailFor('ta-3')).getByTestId('catalog-row-merge'));
        await userEvent.click(mergeCheckFor('ta-1'));
        await userEvent.click(mergeCheckFor('ta-2'));
        await userEvent.click(screen.getByTestId('catalog-merge-confirm'));
      }

      // One agreement is a decision about the draft it named, not about every other draft the same
      // merge would spend.
      it('asks once per draft when a merge would spend more than one', async () => {
        await renderPanel({ analysis: THREE_HOMOGRAPHS });
        await confirmMergeOfBothDrafts();

        await userEvent.click(screen.getByTestId('catalog-close-discard'));

        expect(screen.getByTestId('catalog-close-title')).toBeInTheDocument();
        expect(listedAnalysisIds()).toHaveLength(3);
      });

      it('merges once every draft it would spend has been given up', async () => {
        await renderPanel({ analysis: THREE_HOMOGRAPHS });
        await confirmMergeOfBothDrafts();

        await userEvent.click(screen.getByTestId('catalog-close-discard'));
        await userEvent.click(screen.getByTestId('catalog-close-discard'));

        expect(listedAnalysisIds()).toEqual(['ta-3']);
      });

      it('returns to the panel with the same analyses selected when the ask is declined', async () => {
        const analysis: TextAnalysis = {
          ...emptyAnalysis(),
          tokenAnalyses: [
            ...TWO_HOMOGRAPHS.tokenAnalyses,
            { ...FIXTURE_STAMPS, id: 'ta-3', surfaceText: 'ἀρχῇ', gloss: { en: 'origin' } },
          ],
          tokenAnalysisLinks: [...TWO_HOMOGRAPHS.tokenAnalysisLinks, link('ta-3', 'GEN 1:5:2')],
        };
        await renderPanel({ analysis });
        await typeUnsavedBreakdown();
        await userEvent.click(within(rowFor('ta-2')).getByTestId('catalog-row-surface'));
        await userEvent.click(within(detailFor('ta-2')).getByTestId('catalog-row-merge'));
        await userEvent.click(mergeCheckFor('ta-1'));
        await userEvent.click(screen.getByTestId('catalog-merge-confirm'));

        await userEvent.click(screen.getByTestId('catalog-close-cancel'));

        expect(mergeCheckFor('ta-1')).toBeChecked();
        expect(listedAnalysisIds()).toHaveLength(3);
      });

      it('stops warning about a draft whose analysis the merge took with it', async () => {
        const onClose = jest.fn();
        await renderPanel({ analysis: TWO_HOMOGRAPHS, onClose });
        await typeUnsavedBreakdown();
        await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-merge'));
        await userEvent.click(screen.getByTestId('catalog-close-discard'));
        await userEvent.click(mergeCheckFor('ta-2'));
        await userEvent.click(screen.getByTestId('catalog-merge-confirm'));

        await userEvent.click(screen.getByTestId('analysis-catalog-close'));

        expect(onClose).toHaveBeenCalled();
      });
    });

    // The store refuses a merge into a record that is gone, so a picker left confirmable would
    // close on a merge that never happened, reporting nothing.
    it('withholds confirmation once an edit removes the only analysis selected', async () => {
      const analysis: TextAnalysis = {
        ...emptyAnalysis(),
        tokenAnalyses: [
          ...TWO_HOMOGRAPHS.tokenAnalyses,
          { ...FIXTURE_STAMPS, id: 'ta-3', surfaceText: 'ἀρχῇ', gloss: { en: 'origin' } },
        ],
        tokenAnalysisLinks: [...TWO_HOMOGRAPHS.tokenAnalysisLinks, link('ta-3', 'GEN 1:5:2')],
      };
      await renderPanelWithGlossEditing({ analysis, analysisLanguage: 'en' });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));
      await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-merge'));
      await userEvent.click(mergeCheckFor('ta-2'));

      // Emptying its gloss removes the record, taking it out of the panel's candidates.
      act(() => editGloss('GEN 1:3:4', 'word', ''));
      await settle();

      expect(screen.getByTestId('catalog-merge-confirm')).toBeDisabled();
    });

    // A record left alone in its form has no homograph to merge with, so nothing to choose.
    it('closes the picker once an edit leaves the opened row its form alone', async () => {
      await renderPanelWithGlossEditing({ analysis: TWO_HOMOGRAPHS, analysisLanguage: 'en' });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));
      await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-merge'));

      act(() => editGloss('GEN 1:3:4', 'word', ''));

      await settle();

      expect(screen.queryByTestId('catalog-merge-title')).not.toBeInTheDocument();
      expect(listedAnalysisIds()).toEqual(['ta-1']);
    });
  });

  describe('revealing a row', () => {
    /**
     * Unlinked analyses whose glosses sort in index order, so that filler-99 ranks past the first
     * page.
     */
    const FILLERS: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: manyAnalyses('filler', (index) => index),
      tokenAnalysisLinks: [],
    };

    it('mounts a row asked for that the window would otherwise leave off', async () => {
      const ref = createRef<AnalysisCatalogPanelHandle>();
      await renderPanel({
        ref,
        analysis: FILLERS,
      });
      await userEvent.click(screen.getByTestId('catalog-sort-gloss'));
      expect(listedAnalysisIds()).not.toContain('filler-99');

      act(() => ref.current?.revealRow('filler-99'));
      await settle();

      expect(listedAnalysisIds()).toContain('filler-99');
    });

    it('shows the detail of a row asked for', async () => {
      const ref = createRef<AnalysisCatalogPanelHandle>();
      await renderPanel({
        ref,
        analysis: {
          ...emptyAnalysis(),
          tokenAnalyses: [
            { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' },
            { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'ἀρχῇ' },
          ],
        },
      });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      act(() => ref.current?.revealRow('ta-2'));
      await settle();

      expect(detailFor('ta-2')).toBeInTheDocument();
    });

    it('shows the detail of a row asked for past the fetched page', async () => {
      const ref = createRef<AnalysisCatalogPanelHandle>();
      await renderPanel({
        ref,
        analysis: FILLERS,
      });
      await userEvent.click(screen.getByTestId('catalog-sort-gloss'));

      act(() => ref.current?.revealRow('filler-99'));
      await settle();

      expect(detailFor('filler-99')).toBeInTheDocument();
    });

    it('keeps the pick when the listing does not hold the row asked for', async () => {
      const ref = createRef<AnalysisCatalogPanelHandle>();
      await renderPanel({
        ref,
        analysis: {
          ...emptyAnalysis(),
          tokenAnalyses: [
            { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λόγος' },
            // Lists ahead of ta-1, so a dropped pick moves the detail off ta-1.
            { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'λίθος' },
            { ...FIXTURE_STAMPS, id: 'ta-3', surfaceText: 'ἀρχῇ' },
          ],
        },
      });
      await userEvent.type(searchBox(), 'λ');
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      act(() => ref.current?.revealRow('ta-3'));
      await settle();

      expect(detailFor('ta-1')).toBeInTheDocument();
    });

    it('scrolls to a row asked for once the host sends it', async () => {
      const scrollIntoView = jest.fn();
      // jsdom implements no scrollIntoView.
      Element.prototype.scrollIntoView = scrollIntoView;
      try {
        const ref = createRef<AnalysisCatalogPanelHandle>();
        await renderPanel({
          ref,
          analysis: FILLERS,
        });
        await userEvent.click(screen.getByTestId('catalog-sort-gloss'));

        act(() => ref.current?.revealRow('filler-99'));
        await settle();

        expect(scrollIntoView.mock.contexts).toContain(rowFor('filler-99'));
      } finally {
        Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
      }
    });

    it('scrolls to a row asked for that has arrived but is not mounted', async () => {
      const scrollIntoView = jest.fn();
      // jsdom implements no scrollIntoView.
      Element.prototype.scrollIntoView = scrollIntoView;
      try {
        const user = userEvent.setup();
        const ref = createRef<AnalysisCatalogPanelHandle>();
        await renderPanel({
          ref,
          analysis: FILLERS,
        });
        await user.click(screen.getByTestId('catalog-sort-gloss'));
        // Revealing filler-60 fetches rows beyond it that the window does not mount.
        act(() => ref.current?.revealRow('filler-60'));
        await settle();
        expect(listedAnalysisIds()).not.toContain('filler-70');

        act(() => ref.current?.revealRow('filler-70'));
        await settle();

        expect(scrollIntoView.mock.contexts).toContain(rowFor('filler-70'));
      } finally {
        Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
      }
    });

    it('stops holding a revealed row mounted once the listing changes', async () => {
      const ref = createRef<AnalysisCatalogPanelHandle>();
      await renderPanel({
        ref,
        analysis: FILLERS,
      });
      await userEvent.click(screen.getByTestId('catalog-sort-gloss'));
      act(() => ref.current?.revealRow('filler-99'));
      await settle();

      // Matches every row, so filler-99 stays in the listing, past the end of its first chunk.
      await userEvent.type(searchBox(), 'word');

      expect(listedAnalysisIds()).not.toContain('filler-99');
    });

    it('mounts a row asked for with a new search, though the previous listing held it', async () => {
      const ref = createRef<AnalysisCatalogPanelHandle>();
      await renderPanel({
        ref,
        analysis: FILLERS,
      });
      await userEvent.click(screen.getByTestId('catalog-sort-gloss'));
      act(() => ref.current?.revealRow('filler-99'));
      await settle();

      // Matches every row, so filler-99 stays in the listing, past the end of its first chunk.
      act(() => ref.current?.searchFor('word', 'filler-99'));
      await settle();

      expect(listedAnalysisIds()).toContain('filler-99');
    });

    it("shows the detail of a search's first row when the search names no analysis, though an earlier row asked for arrives later", async () => {
      const ref = createRef<AnalysisCatalogPanelHandle>();
      await renderPanel({
        ref,
        analysis: FILLERS,
      });
      await userEvent.click(screen.getByTestId('catalog-sort-gloss'));
      const release = holding('interlinearizer.locateCatalogRows');
      act(() => ref.current?.searchFor('word', 'filler-99'));
      await settle();
      act(() => ref.current?.searchFor('word'));
      await settle();

      release();
      await settle();

      expect(detailFor('filler-0')).toBeInTheDocument();
    });
  });

  describe('deleting a row', () => {
    const announceUndoable = jest.fn();
    /** A text reading "ἀρχῇ" at GEN 1:1:0, GEN 1:3:4 and GEN 2:7:2, and "λίθος" at GEN 1:1:5. */
    const DELETION_TEXT = makeVerseBook([
      { sid: 'GEN 1:1', text: 'ἀρχῇ λίθος' },
      { sid: 'GEN 1:3', text: 'καὶ ἀρχῇ' },
      { sid: 'GEN 2:7', text: 'ἡ ἀρχῇ' },
    ]);
    /** One analysis nothing else shares a form with, so deleting it leaves its token blank. */
    const LONE: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λίθος', gloss: { en: 'stone' } },
      ],
      tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:5')],
    };
    /**
     * {@link LONE} beside an unused analysis whose form lists ahead of any other, so a detail left
     * to fall back after a deletion shows it.
     */
    const LONE_BESIDE_ANOTHER: TextAnalysis = {
      ...LONE,
      tokenAnalyses: [
        ...LONE.tokenAnalyses,
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'ἀρχῇ' },
      ],
    };

    /** Renders the panel over {@link DELETION_TEXT}, announcing through {@link announceUndoable}. */
    const renderDeleting = (overrides: PanelOptions) =>
      renderPanel({ announceUndoable, book: DELETION_TEXT, ...overrides });

    /** Picks the row and deletes it. */
    async function deleteRow(analysisId: string): Promise<void> {
      await userEvent.click(within(rowFor(analysisId)).getByTestId('catalog-row-surface'));
      await userEvent.click(within(detailFor(analysisId)).getByTestId('catalog-row-delete'));
      await userEvent.click(screen.getByTestId('catalog-delete-confirm'));
    }

    it('asks before deleting, naming the analysis', async () => {
      mockKeyAsValueLocalizedStrings({
        '%interlinearizer_analysisCatalog_deleteConfirmPrompt%': 'Delete {form}?',
      });
      await renderPanel({
        analysis: {
          ...emptyAnalysis(),
          tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λίθος' }],
        },
      });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-delete'));

      expect(screen.getByTestId('catalog-delete-confirm-prompt')).toHaveTextContent(
        'Delete λίθος?',
      );
      expect(listedAnalysisIds()).toEqual(['ta-1']);
    });

    it('moves the detail off the deleted row before the listing drops it', async () => {
      await renderDeleting({ analysis: LONE_BESIDE_ANOTHER });
      holding('interlinearizer.getCatalogRows');

      await deleteRow('ta-1');
      await settle();

      expect(listedAnalysisIds()).toContain('ta-1');
      expect(detailFor('ta-2')).toBeInTheDocument();
    });

    it('asks the host nothing about the deleted row once the listing drops it', async () => {
      await renderDeleting({ analysis: LONE_BESIDE_ANOTHER });
      const release = holding('interlinearizer.getCatalogRows');
      await deleteRow('ta-1');
      await settle();

      release();
      await settle();

      expect(listedAnalysisIds()).not.toContain('ta-1');
      expect(papi.commands.sendCommand).not.toHaveBeenCalledWith(
        'interlinearizer.locateCatalogRows',
        expect.objectContaining({ analysisIds: ['ta-1'] }),
      );
    });

    it('leaves the detail on a row the reader picks while the deletion is in flight', async () => {
      await renderDeleting({
        analysis: {
          ...LONE_BESIDE_ANOTHER,
          tokenAnalyses: [
            ...LONE_BESIDE_ANOTHER.tokenAnalyses,
            { ...FIXTURE_STAMPS, id: 'ta-3', surfaceText: 'λόγος' },
          ],
        },
      });
      const release = holding('interlinearizer.deleteAnalyses');
      await deleteRow('ta-1');

      await userEvent.click(within(rowFor('ta-3')).getByTestId('catalog-row-surface'));
      release();
      await settle();

      expect(detailFor('ta-3')).toBeInTheDocument();
    });

    it('deletes nothing when the confirmation is canceled', async () => {
      await renderPanel({
        analysis: {
          ...emptyAnalysis(),
          tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'λίθος' }],
        },
      });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));
      await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-delete'));

      await userEvent.click(screen.getByTestId('catalog-delete-confirm-cancel'));

      expect(screen.queryByTestId('catalog-delete-confirm-title')).not.toBeInTheDocument();
      expect(listedAnalysisIds()).toEqual(['ta-1']);
    });

    /** Serves `preview` in place of the host's answer to `previewDeletion`. */
    function previewServedBy(preview: () => ReturnType<typeof papi.commands.sendCommand>): void {
      const serve = jest.mocked(papi.commands.sendCommand).getMockImplementation();
      jest.mocked(papi.commands.sendCommand).mockImplementation(async (...call) => {
        if (call[0] === 'interlinearizer.previewDeletion') return preview();
        return serve?.(...call);
      });
    }

    /** Picks the row and asks to delete it, leaving the confirmation open. */
    async function openDeleteConfirmation(analysisId: string): Promise<void> {
      await userEvent.click(within(rowFor(analysisId)).getByTestId('catalog-row-surface'));
      await userEvent.click(within(detailFor(analysisId)).getByTestId('catalog-row-delete'));
    }

    it('withholds Delete until the host states what the deletion would do', async () => {
      await renderDeleting({ analysis: LONE });
      previewServedBy(() => new Promise(() => {}));

      await openDeleteConfirmation('ta-1');

      expect(screen.getByTestId('catalog-delete-confirm')).toBeDisabled();
      expect(screen.getByTestId('catalog-delete-confirm-outcome')).toHaveTextContent(
        '%interlinearizer_analysisCatalog_deleteConfirmLoading%',
      );
    });

    it('offers Delete and a retry when the host cannot state what the deletion would do', async () => {
      await renderDeleting({ analysis: LONE });
      previewServedBy(() => Promise.reject(new Error('offline')));

      await openDeleteConfirmation('ta-1');

      expect(await screen.findByTestId('catalog-delete-confirm-retry')).toBeInTheDocument();
      expect(screen.getByTestId('catalog-delete-confirm-outcome')).toHaveTextContent(
        '%interlinearizer_analysisCatalog_deleteConfirmFailed%',
      );
      expect(screen.getByTestId('catalog-delete-confirm')).toBeEnabled();
    });

    it('deletes without announcing when the host cannot state what the deletion did', async () => {
      await renderDeleting({ analysis: LONE });
      previewServedBy(() => Promise.reject(new Error('offline')));
      await openDeleteConfirmation('ta-1');
      await screen.findByTestId('catalog-delete-confirm-retry');

      await userEvent.click(screen.getByTestId('catalog-delete-confirm'));

      await waitFor(() => expect(screen.queryByTestId('catalog-row')).not.toBeInTheDocument());
      expect(announceUndoable).not.toHaveBeenCalled();
    });

    it('states what the deletion would do once a retry succeeds', async () => {
      await renderDeleting({ analysis: LONE });
      const serve = jest.mocked(papi.commands.sendCommand).getMockImplementation();
      previewServedBy(() => Promise.reject(new Error('offline')));
      await openDeleteConfirmation('ta-1');
      const retry = await screen.findByTestId('catalog-delete-confirm-retry');
      jest
        .mocked(papi.commands.sendCommand)
        .mockImplementation(async (...call) => serve?.(...call));

      await userEvent.click(retry);

      await waitFor(() =>
        expect(screen.getByTestId('catalog-delete-confirm-outcome')).toHaveTextContent(
          '%interlinearizer_analysisCatalog_deleteConfirmBlank%',
        ),
      );
      expect(screen.queryByTestId('catalog-delete-confirm-retry')).not.toBeInTheDocument();
    });

    it('withholds Delete for an analysis already deleted', async () => {
      await renderDeleting({ analysis: LONE });
      previewServedBy(async () => 'null');

      await openDeleteConfirmation('ta-1');

      await waitFor(() =>
        expect(screen.getByTestId('catalog-delete-confirm-outcome')).toHaveTextContent(
          '%interlinearizer_analysisCatalog_deleteConfirmMissing%',
        ),
      );
      expect(screen.getByTestId('catalog-delete-confirm')).toBeDisabled();
    });

    it('states that the uses are left blank when no homograph survives', async () => {
      await renderDeleting({ analysis: LONE });

      await deleteRow('ta-1');

      expect(announceUndoable).toHaveBeenCalledWith(
        expect.stringContaining('%interlinearizer_analysisCatalog_deleteBlank%'),
      );
    });

    /** Two homographs, the first used twice, so deleting it falls back to the second. */
    const TWO_HOMOGRAPHS: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'ἀρχῇ', gloss: { en: 'start' } },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'ἀρχῇ', gloss: { en: 'beginning' } },
      ],
      tokenAnalysisLinks: [
        link('ta-1', 'GEN 1:1:0'),
        link('ta-1', 'GEN 1:3:4'),
        link('ta-2', 'GEN 2:7:2'),
      ],
    };

    it('states the fallback the uses take when a homograph survives', async () => {
      await renderDeleting({ analysis: TWO_HOMOGRAPHS });

      await deleteRow('ta-1');

      // The two outcomes must be told apart: this copy is all the reader learns of what the delete
      // did, and promising a fallback that does not exist is worse than saying nothing.
      expect(announceUndoable).toHaveBeenCalledWith(
        expect.stringContaining('%interlinearizer_analysisCatalog_deleteFallback%'),
      );
    });

    it('states in the confirmation what the deletion would do', async () => {
      mockKeyAsValueLocalizedStrings({
        '%interlinearizer_analysisCatalog_deleteConfirmFallback%': '{count} uses go to {gloss}.',
      });
      await renderDeleting({ analysis: TWO_HOMOGRAPHS });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));

      await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-delete'));

      expect(await screen.findByTestId('catalog-delete-confirm-outcome')).toHaveTextContent(
        '2 uses go to beginning.',
      );
    });

    it('describes rather than names the fallback when a use has drifted off its analyzed form', async () => {
      await renderDeleting({
        analysis: TWO_HOMOGRAPHS,
        // Analyzed as "ἀρχῇ", but the text at GEN 1:3:4 now reads otherwise.
        book: makeVerseBook([
          { sid: 'GEN 1:1', text: 'ἀρχῇ λίθος' },
          { sid: 'GEN 1:3', text: 'καὶ ἀρχή' },
          { sid: 'GEN 2:7', text: 'ἡ ἀρχῇ' },
        ]),
      });

      await deleteRow('ta-1');

      expect(announceUndoable).toHaveBeenCalledWith(
        expect.stringContaining('%interlinearizer_analysisCatalog_deleteFallbackUncertain%'),
      );
    });

    it('states that nothing else changes when the analysis is used nowhere', async () => {
      await renderDeleting({ analysis: { ...LONE, tokenAnalysisLinks: [] } });

      await deleteRow('ta-1');

      expect(announceUndoable).toHaveBeenCalledWith(
        expect.stringContaining('%interlinearizer_analysisCatalog_deleteBlankNone%'),
      );
    });

    it('says nothing about unapplied assignments when there are none', async () => {
      await renderDeleting({ analysis: { ...LONE, tokenAnalysisLinks: [] } });

      await deleteRow('ta-1');

      expect(announceUndoable).toHaveBeenCalledWith(
        expect.not.stringContaining('%interlinearizer_analysisCatalog_deleteUnapplied%'),
      );
    });

    // The token is offered the record, so deleting it can change what the token shows.
    it('warns that unapplied assignments are deleted when no token uses the analysis', async () => {
      await renderDeleting({
        analysis: { ...LONE, tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:5', 'candidate')] },
      });

      await deleteRow('ta-1');

      expect(announceUndoable).toHaveBeenCalledWith(
        expect.stringContaining('%interlinearizer_analysisCatalog_deleteBlankNoneUnapplied%'),
      );
    });

    it('warns that unapplied assignments are deleted along with the uses', async () => {
      await renderDeleting({
        analysis: {
          ...LONE,
          tokenAnalysisLinks: [link('ta-1', 'GEN 1:1:5'), link('ta-1', 'GEN 1:3:4', 'candidate')],
        },
      });

      await deleteRow('ta-1');

      expect(announceUndoable).toHaveBeenCalledWith(
        expect.stringContaining('%interlinearizer_analysisCatalog_deleteUnapplied%'),
      );
    });

    /** Two homographs, the first used twice, so deleting it falls back to the second. */
    const UNGLOSSED_FALLBACK: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'ἀρχῇ', gloss: { en: 'start' } },
        // A breakdown but no gloss: analyzed enough to win the fallback, with no word to quote.
        {
          ...FIXTURE_STAMPS,
          id: 'ta-2',
          surfaceText: 'ἀρχῇ',
          morphemes: [{ ...FIXTURE_STAMPS, id: 'm-1', form: 'ἀρχ', writingSystem: 'el' }],
        },
      ],
      tokenAnalysisLinks: [
        link('ta-1', 'GEN 1:1:0'),
        link('ta-1', 'GEN 1:3:4'),
        link('ta-2', 'GEN 2:7:2'),
      ],
    };

    it('describes a fallback that carries no gloss rather than naming it', async () => {
      await renderDeleting({ analysis: UNGLOSSED_FALLBACK });

      await deleteRow('ta-1');

      expect(announceUndoable).toHaveBeenCalledWith(
        expect.stringContaining('%interlinearizer_analysisCatalog_deleteFallbackNoGloss%'),
      );
    });

    it('removes the analysis and its links at once', async () => {
      await renderPanel({ announceUndoable, analysis: LONE });

      await deleteRow('ta-1');

      await settle();
      const saved = await savedAnalysis();
      expect(saved.tokenAnalyses).toEqual([]);
      expect(saved.tokenAnalysisLinks).toEqual([]);
    });

    describe('over an unsaved breakdown', () => {
      /** Picks the row and types a re-segmentation into it without saving. */
      async function typeUnsavedBreakdown(analysisId: string) {
        await userEvent.click(within(rowFor(analysisId)).getByTestId('catalog-row-surface'));
        await openBreakdown(detailFor(analysisId));
        const input = within(detailFor(analysisId)).getByTestId('morpheme-breakdown-input');
        await userEvent.clear(input);
        await userEvent.type(input, 'λογ ος');
      }

      // The delete confirmation already agreed to lose the analysis, its draft included.
      it('deletes without asking again about the draft', async () => {
        await renderPanel({ announceUndoable, analysis: LONE });
        await typeUnsavedBreakdown('ta-1');
        await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-delete'));

        await userEvent.click(screen.getByTestId('catalog-delete-confirm'));

        expect(screen.queryByTestId('catalog-close-title')).not.toBeInTheDocument();
        expect(screen.queryAllByTestId('catalog-row')).toHaveLength(0);
      });

      it('keeps the draft and the analysis when the deletion is canceled', async () => {
        await renderPanel({ announceUndoable, analysis: LONE });
        await typeUnsavedBreakdown('ta-1');
        await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-delete'));

        await userEvent.click(screen.getByTestId('catalog-delete-confirm-cancel'));

        await settle();
        expect(editsSaved()).toBe(0);
        expect(within(detailFor('ta-1')).getByTestId('morpheme-breakdown-input')).toHaveValue(
          'λογ ος',
        );
      });

      it('deletes without asking about a draft that re-states the current breakdown', async () => {
        await renderPanel({ announceUndoable, analysis: LONE });
        await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));
        await openBreakdown(detailFor('ta-1'));

        await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-delete'));
        await userEvent.click(screen.getByTestId('catalog-delete-confirm'));

        expect(screen.queryAllByTestId('catalog-row')).toHaveLength(0);
        expect(screen.queryByTestId('catalog-close-title')).not.toBeInTheDocument();
      });

      it('stops warning about a draft whose analysis the deletion took with it', async () => {
        const onClose = jest.fn();
        await renderPanel({ announceUndoable, analysis: LONE, onClose });
        await typeUnsavedBreakdown('ta-1');
        await userEvent.click(within(detailFor('ta-1')).getByTestId('catalog-row-delete'));
        await userEvent.click(screen.getByTestId('catalog-delete-confirm'));

        await userEvent.click(screen.getByTestId('analysis-catalog-close'));

        expect(onClose).toHaveBeenCalled();
      });
    });
  });

  describe('acting on a selection', () => {
    /** Three analyses of three forms, each used once. */
    const THREE_FORMS: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'ἀρχῇ', gloss: { en: 'beginning' } },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'λόγος', gloss: { en: 'word' } },
        { ...FIXTURE_STAMPS, id: 'ta-3', surfaceText: 'λίθος', gloss: { en: 'stone' } },
      ],
      tokenAnalysisLinks: [
        link('ta-1', 'GEN 1:1:0'),
        link('ta-2', 'GEN 1:1:2', 'approved', 'λόγος'),
        link('ta-3', 'GEN 1:1:4', 'approved', 'λίθος'),
      ],
    };

    /** Checks the row for each of `analysisIds`, then waits for the selection's summary. */
    async function select(...analysisIds: string[]): Promise<void> {
      // Chained: each click re-renders the list the next row is found in.
      await analysisIds.reduce(
        (clicked, analysisId) =>
          clicked.then(() =>
            userEvent.click(within(rowFor(analysisId)).getByTestId('catalog-row-check')),
          ),
        Promise.resolve(),
      );
      // The summary decides which actions the selection bar offers.
      await settle();
    }

    it('states how many rows are checked and how many uses they have', async () => {
      mockKeyAsValueLocalizedStrings({
        '%interlinearizer_analysisCatalog_checkedSummary%': '{count} checked, {usageCount} uses',
      });
      await renderPanel({
        analysis: {
          ...THREE_FORMS,
          tokenAnalysisLinks: [...THREE_FORMS.tokenAnalysisLinks, link('ta-1', 'GEN 1:2:0')],
        },
      });

      await select('ta-1', 'ta-3');

      expect(screen.getByTestId('catalog-selection-summary')).toHaveTextContent(
        '2 checked, 3 uses',
      );
    });

    it('counts a token approved to two checked analyses once', async () => {
      mockKeyAsValueLocalizedStrings({
        '%interlinearizer_analysisCatalog_checkedSummary%': '{count} checked, {usageCount} uses',
      });
      await renderPanel({
        analysis: {
          ...THREE_FORMS,
          tokenAnalysisLinks: [...THREE_FORMS.tokenAnalysisLinks, link('ta-3', 'GEN 1:1:0')],
        },
      });

      await select('ta-1', 'ta-3');

      expect(screen.getByTestId('catalog-selection-summary')).toHaveTextContent(
        '2 checked, 2 uses',
      );
    });

    it('checks every listed row at once, including rows not yet scrolled to', async () => {
      mockKeyAsValueLocalizedStrings({
        '%interlinearizer_analysisCatalog_checkedSummary%': '{count} checked',
      });
      // More rows than the list first mounts, so some are listed without being in the document.
      await renderPanel({
        analysis: {
          ...emptyAnalysis(),
          tokenAnalyses: Array.from({ length: 60 }, (_unused, index) => ({
            ...FIXTURE_STAMPS,
            id: `ta-${index}`,
            surfaceText: `word${index}`,
          })),
        },
      });

      await userEvent.click(screen.getByTestId('catalog-check-all'));

      expect(screen.getByTestId('catalog-selection-summary')).toHaveTextContent('60 checked');
    });

    it('offers nothing to check on a read-only analysis', async () => {
      await renderPanel({ analysis: THREE_FORMS, readOnly: true });

      expect(screen.queryByTestId('catalog-row-check')).not.toBeInTheDocument();
      expect(screen.queryByTestId('catalog-check-all')).not.toBeInTheDocument();
    });

    /** {@link THREE_FORMS} with a breakdown apiece, so clearing a gloss leaves each record standing. */
    const THREE_BROKEN_DOWN: TextAnalysis = {
      ...THREE_FORMS,
      tokenAnalyses: THREE_FORMS.tokenAnalyses.map((ta) => ({
        ...ta,
        morphemes: [
          { ...FIXTURE_STAMPS, id: `${ta.id}-m`, form: ta.surfaceText, writingSystem: 'el' },
        ],
      })),
    };

    it('clears the gloss on every checked row, leaving the rest', async () => {
      await renderPanel({ analysis: THREE_BROKEN_DOWN });

      await select('ta-1', 'ta-3');
      await userEvent.click(screen.getByTestId('catalog-selection-clear-gloss'));

      expect(within(rowFor('ta-1')).getByTestId('catalog-row-gloss')).not.toHaveTextContent(
        'beginning',
      );
      expect(within(rowFor('ta-2')).getByTestId('catalog-row-gloss')).toHaveTextContent('word');
      expect(within(rowFor('ta-3')).getByTestId('catalog-row-gloss')).not.toHaveTextContent(
        'stone',
      );
    });

    it("clears the checked rows' glosses in one edit", async () => {
      await renderPanel({ analysis: THREE_BROKEN_DOWN });

      await select('ta-1', 'ta-3');
      await userEvent.click(screen.getByTestId('catalog-selection-clear-gloss'));
      await settle();

      expect(clearedGlossIds()).toEqual([['ta-1', 'ta-3']]);
    });

    it('clears only the checked rows that have a gloss', async () => {
      await renderPanel({
        analysis: {
          ...THREE_BROKEN_DOWN,
          tokenAnalyses: THREE_BROKEN_DOWN.tokenAnalyses.map((ta) =>
            ta.id === 'ta-3' ? { ...ta, gloss: undefined } : ta,
          ),
        },
      });

      await select('ta-1', 'ta-3');
      await userEvent.click(screen.getByTestId('catalog-selection-clear-gloss'));
      await settle();

      expect(clearedGlossIds()).toEqual([['ta-1']]);
    });

    it('withholds Clear gloss while no checked row has a gloss', async () => {
      await renderPanel({
        analysis: {
          ...THREE_BROKEN_DOWN,
          tokenAnalyses: THREE_BROKEN_DOWN.tokenAnalyses.map((ta) => ({ ...ta, gloss: undefined })),
        },
      });

      await select('ta-1', 'ta-3');

      expect(screen.queryByTestId('catalog-selection-clear-gloss')).not.toBeInTheDocument();
    });

    /** Three analyses of one form, `ta-2` the most used, beside one of another form. */
    const HOMOGRAPHS_AND_ONE_OTHER: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'ἀρχῇ', gloss: { en: 'start' } },
        { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'ἀρχῇ', gloss: { en: 'beginning' } },
        { ...FIXTURE_STAMPS, id: 'ta-3', surfaceText: 'ἀρχῇ', gloss: { en: 'origin' } },
        { ...FIXTURE_STAMPS, id: 'ta-4', surfaceText: 'λόγος', gloss: { en: 'word' } },
      ],
      tokenAnalysisLinks: [
        link('ta-1', 'GEN 1:1:0'),
        link('ta-2', 'GEN 1:3:4'),
        link('ta-2', 'GEN 1:5:0'),
        link('ta-3', 'GEN 1:6:0'),
        link('ta-4', 'GEN 1:1:2', 'approved', 'λόγος'),
      ],
    };

    it('opens the merge on the checked rows, the most used of them surviving', async () => {
      await renderPanel({ analysis: HOMOGRAPHS_AND_ONE_OTHER });

      await select('ta-1', 'ta-2');
      await userEvent.click(screen.getByTestId('catalog-selection-merge'));

      expect(mergeCandidateIds()[0]).toBe('ta-2');
      expect(mergeCheckFor('ta-1')).toBeChecked();
      expect(mergeCheckFor('ta-3')).not.toBeChecked();
    });

    it('offers no merge of checked rows that span forms', async () => {
      await renderPanel({ analysis: HOMOGRAPHS_AND_ONE_OTHER });

      await select('ta-1', 'ta-2', 'ta-4');

      expect(screen.queryByTestId('catalog-selection-merge')).not.toBeInTheDocument();
    });

    it('offers no merge of a single checked row', async () => {
      await renderPanel({ analysis: HOMOGRAPHS_AND_ONE_OTHER });

      await select('ta-1');

      expect(screen.queryByTestId('catalog-selection-merge')).not.toBeInTheDocument();
    });

    /** Two analyses of one form, `ta-1` differing from `ta-2` only by its gloss, beside `extra`. */
    function oneFoldingRecord(...extra: TextAnalysis['tokenAnalyses']): TextAnalysis {
      const morpheme = (id: string) => ({
        ...FIXTURE_STAMPS,
        id,
        form: 'ἀρχῇ',
        writingSystem: 'el',
      });
      return {
        ...emptyAnalysis(),
        tokenAnalyses: [
          {
            ...FIXTURE_STAMPS,
            id: 'ta-1',
            surfaceText: 'ἀρχῇ',
            gloss: { en: 'beginning' },
            morphemes: [morpheme('ta-1-m')],
          },
          { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'ἀρχῇ', morphemes: [morpheme('ta-2-m')] },
          ...extra,
        ],
        tokenAnalysisLinks: [
          link('ta-1', 'GEN 1:1:0'),
          link('ta-2', 'GEN 1:3:4'),
          ...extra.map((ta) => link(ta.id, 'GEN 1:1:2', 'approved', ta.surfaceText)),
        ],
      };
    }

    /** Picks the row and types a re-segmentation into it without saving. */
    async function typeUnsavedBreakdown(analysisId: string) {
      await userEvent.click(within(rowFor(analysisId)).getByTestId('catalog-row-surface'));
      await openBreakdown(detailFor(analysisId));
      const input = within(detailFor(analysisId)).getByTestId('morpheme-breakdown-input');
      await userEvent.clear(input);
      await userEvent.type(input, 'λογ ος');
    }

    describe('deleting over an unsaved breakdown', () => {
      it('asks before deleting checked rows when one holds an unsaved breakdown', async () => {
        await renderPanel({ analysis: THREE_FORMS });
        await typeUnsavedBreakdown('ta-3');
        await select('ta-1', 'ta-3');

        await userEvent.click(screen.getByTestId('catalog-selection-delete'));

        expect(screen.getByTestId('catalog-close-title')).toBeInTheDocument();
        expect(listedAnalysisIds()).toHaveLength(3);
      });

      it('deletes the checked rows once the draft is given up', async () => {
        await renderPanel({ analysis: THREE_FORMS });
        await typeUnsavedBreakdown('ta-3');
        await select('ta-1', 'ta-3');
        await userEvent.click(screen.getByTestId('catalog-selection-delete'));

        await userEvent.click(screen.getByTestId('catalog-close-discard'));

        expect(listedAnalysisIds()).toEqual(['ta-2']);
      });

      it('reports no draft stranded by deleting the row it re-stated the breakdown of', async () => {
        await renderPanel({ analysis: THREE_FORMS });
        await userEvent.click(within(rowFor('ta-3')).getByTestId('catalog-row-surface'));
        await openBreakdown(detailFor('ta-3'));
        await select('ta-1', 'ta-3');

        await userEvent.click(screen.getByTestId('catalog-selection-delete'));

        expect(listedAnalysisIds()).toEqual(['ta-2']);
        expect(screen.queryByTestId('catalog-close-title')).not.toBeInTheDocument();
        expect(screen.queryByTestId('catalog-stranded-draft-notice')).not.toBeInTheDocument();
      });
    });

    describe('clearing glosses over an unsaved breakdown', () => {
      it('asks before clearing a gloss that leaves a drafted row with nothing', async () => {
        await renderPanel({ analysis: THREE_FORMS });
        await typeUnsavedBreakdown('ta-3');
        await select('ta-1', 'ta-3');

        await userEvent.click(screen.getByTestId('catalog-selection-clear-gloss'));

        expect(screen.getByTestId('catalog-close-prompt')).toHaveTextContent(
          '%interlinearizer_analysisCatalog_discardForClearGlossPrompt%',
        );
        expect(listedAnalysisIds()).toHaveLength(3);
      });

      it('clears the glosses once the draft is given up', async () => {
        await renderPanel({ analysis: THREE_FORMS });
        await typeUnsavedBreakdown('ta-3');
        await select('ta-1', 'ta-3');
        await userEvent.click(screen.getByTestId('catalog-selection-clear-gloss'));

        await userEvent.click(screen.getByTestId('catalog-close-discard'));

        expect(listedAnalysisIds()).toEqual(['ta-2']);
        expect(screen.queryByTestId('catalog-stranded-draft-notice')).not.toBeInTheDocument();
      });

      it('asks before clearing a gloss that folds a drafted row into an identical one', async () => {
        await renderPanel({ analysis: oneFoldingRecord() });
        await typeUnsavedBreakdown('ta-1');
        await select('ta-1');

        await userEvent.click(screen.getByTestId('catalog-selection-clear-gloss'));

        expect(screen.getByTestId('catalog-close-prompt')).toHaveTextContent(
          '%interlinearizer_analysisCatalog_discardForClearGlossPrompt%',
        );
      });

      it('asks about a draft an edit made while asking puts in the way of the clear', async () => {
        const base = oneFoldingRecord({
          ...FIXTURE_STAMPS,
          id: 'ta-3',
          surfaceText: 'ἀρχῇ',
          gloss: { en: 'start' },
        });
        await renderPanelWithGlossEditing({
          analysis: {
            ...base,
            tokenAnalyses: base.tokenAnalyses.map((ta) =>
              ta.id === 'ta-2' ? { ...ta, gloss: { en: 'origin' } } : ta,
            ),
          },
        });
        await typeUnsavedBreakdown('ta-1');
        await typeUnsavedBreakdown('ta-3');
        await select('ta-1', 'ta-3');
        await userEvent.click(screen.getByTestId('catalog-selection-clear-gloss'));
        // Leaves `ta-2` what clearing `ta-1` would make it, so the clear now folds `ta-1` away.
        act(() => editGloss('GEN 1:3:4', 'ἀρχῇ', ''));
        await settle();

        await userEvent.click(screen.getByTestId('catalog-close-discard'));

        expect(screen.getByTestId('catalog-close-prompt')).toHaveTextContent(
          '%interlinearizer_analysisCatalog_discardForClearGlossPrompt%',
        );
        expect(screen.queryByTestId('catalog-stranded-draft-notice')).not.toBeInTheDocument();
      });

      it('keeps a draft without asking when its row survives the clear', async () => {
        await renderPanel({ analysis: THREE_BROKEN_DOWN });
        await typeUnsavedBreakdown('ta-3');
        await select('ta-1', 'ta-3');

        await userEvent.click(screen.getByTestId('catalog-selection-clear-gloss'));

        expect(screen.queryByTestId('catalog-close-title')).not.toBeInTheDocument();
        expect(within(detailFor('ta-3')).getByTestId('morpheme-breakdown-input')).toHaveValue(
          'λογ ος',
        );
      });

      it('reports no draft stranded by clearing the row it re-stated the breakdown of', async () => {
        await renderPanel({ analysis: THREE_FORMS });
        await userEvent.click(within(rowFor('ta-3')).getByTestId('catalog-row-surface'));
        await openBreakdown(detailFor('ta-3'));
        await select('ta-1', 'ta-3');

        await userEvent.click(screen.getByTestId('catalog-selection-clear-gloss'));

        expect(listedAnalysisIds()).toEqual(['ta-2']);
        expect(screen.queryByTestId('catalog-close-title')).not.toBeInTheDocument();
        expect(screen.queryByTestId('catalog-stranded-draft-notice')).not.toBeInTheDocument();
      });
    });

    it('takes down a merge notice when deleting the checked rows', async () => {
      await renderPanel({ analysis: HOMOGRAPHS_AND_ONE_OTHER });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));
      const input = within(detailFor('ta-1')).getByTestId('catalog-row-gloss-input');
      await userEvent.clear(input);
      await userEvent.type(input, 'beginning');
      await userEvent.tab();
      await select('ta-2');

      await userEvent.click(screen.getByTestId('catalog-selection-delete'));

      expect(screen.queryByTestId('catalog-merge-notice')).not.toBeInTheDocument();
    });

    it("takes down a merge notice when clearing the checked rows' glosses", async () => {
      await renderPanel({ analysis: HOMOGRAPHS_AND_ONE_OTHER });
      await userEvent.click(within(rowFor('ta-1')).getByTestId('catalog-row-surface'));
      const input = within(detailFor('ta-1')).getByTestId('catalog-row-gloss-input');
      await userEvent.clear(input);
      await userEvent.type(input, 'beginning');
      await userEvent.tab();
      await select('ta-4');

      await userEvent.click(screen.getByTestId('catalog-selection-clear-gloss'));

      expect(screen.queryByTestId('catalog-merge-notice')).not.toBeInTheDocument();
    });

    it('announces the analyses a gloss clear deleted, having left them with nothing', async () => {
      mockKeyAsValueLocalizedStrings({
        '%interlinearizer_analysisCatalog_clearedGlossDeleted%':
          '{count} cleared, {deletedCount} deleted, {usageCount} uses',
      });
      const announceUndoable = jest.fn();
      await renderPanel({
        announceUndoable,
        analysis: {
          ...THREE_BROKEN_DOWN,
          // Gloss alone, so clearing it leaves the record with nothing.
          tokenAnalyses: THREE_BROKEN_DOWN.tokenAnalyses.map((ta) =>
            ta.id === 'ta-1' ? { ...ta, morphemes: undefined } : ta,
          ),
          tokenAnalysisLinks: [...THREE_FORMS.tokenAnalysisLinks, link('ta-1', 'GEN 1:2:0')],
        },
      });

      await select('ta-1', 'ta-3');
      await userEvent.click(screen.getByTestId('catalog-selection-clear-gloss'));

      expect(announceUndoable).toHaveBeenCalledWith('2 cleared, 1 deleted, 2 uses');
    });

    it('announces the analyses a gloss clear merged into an identical one', async () => {
      mockKeyAsValueLocalizedStrings({
        '%interlinearizer_analysisCatalog_clearedGlossMerged%':
          '{count} cleared, {mergedCount} merged',
      });
      const announceUndoable = jest.fn();
      await renderPanel({ announceUndoable, analysis: oneFoldingRecord() });

      await select('ta-1');
      await userEvent.click(screen.getByTestId('catalog-selection-clear-gloss'));

      expect(announceUndoable).toHaveBeenCalledWith('1 cleared, 1 merged');
    });

    it('announces both the deleted and the merged analyses of one gloss clear', async () => {
      mockKeyAsValueLocalizedStrings({
        '%interlinearizer_analysisCatalog_clearedGlossDeletedAndMerged%':
          '{count} cleared, {deletedCount} deleted, {usageCount} uses, {mergedCount} merged',
      });
      const announceUndoable = jest.fn();
      await renderPanel({
        announceUndoable,
        analysis: oneFoldingRecord({
          ...FIXTURE_STAMPS,
          id: 'ta-3',
          surfaceText: 'λόγος',
          gloss: { en: 'word' },
        }),
      });

      await select('ta-1', 'ta-3');
      await userEvent.click(screen.getByTestId('catalog-selection-clear-gloss'));

      expect(announceUndoable).toHaveBeenCalledWith('2 cleared, 1 deleted, 1 uses, 1 merged');
    });

    it('announces nothing for a gloss clear that removed no analysis', async () => {
      const announceUndoable = jest.fn();
      await renderPanel({ announceUndoable, analysis: THREE_BROKEN_DOWN });

      await select('ta-1', 'ta-3');
      await userEvent.click(screen.getByTestId('catalog-selection-clear-gloss'));

      expect(announceUndoable).not.toHaveBeenCalled();
    });

    it('lets go of a checked row a search stops listing, for good', async () => {
      await renderPanel({ analysis: THREE_FORMS });
      await select('ta-1', 'ta-3');

      await userEvent.type(searchBox(), 'λίθος');
      await userEvent.clear(searchBox());

      expect(within(rowFor('ta-1')).getByTestId('catalog-row-check')).not.toBeChecked();
      expect(within(rowFor('ta-3')).getByTestId('catalog-row-check')).toBeChecked();
    });

    it('deletes every selected row, leaving the rest', async () => {
      await renderPanel({ analysis: THREE_FORMS });

      await select('ta-1', 'ta-3');
      await userEvent.click(screen.getByTestId('catalog-selection-delete'));

      expect(listedAnalysisIds()).toEqual(['ta-2']);
    });

    it('deletes the checked rows in one edit', async () => {
      await renderPanel({ analysis: THREE_FORMS });

      await select('ta-1', 'ta-3');
      await userEvent.click(screen.getByTestId('catalog-selection-delete'));
      await settle();

      expect(papi.commands.sendCommand).toHaveBeenCalledWith(
        'interlinearizer.deleteAnalyses',
        expect.objectContaining({ analysisIds: ['ta-1', 'ta-3'] }),
      );
    });

    it('announces the deletion of the checked rows', async () => {
      const announceUndoable = jest.fn();
      await renderPanel({ announceUndoable, analysis: THREE_FORMS });

      await select('ta-1', 'ta-3');
      await userEvent.click(screen.getByTestId('catalog-selection-delete'));

      expect(announceUndoable).toHaveBeenCalledWith(
        '%interlinearizer_analysisCatalog_deletedChecked%',
      );
    });

    it('deletes the checked rows unannounced when their uses could not be counted', async () => {
      const announceUndoable = jest.fn();
      await renderPanel({ announceUndoable, analysis: THREE_FORMS });
      const serve = jest.mocked(papi.commands.sendCommand).getMockImplementation();
      jest.mocked(papi.commands.sendCommand).mockImplementation(async (...call) => {
        if (call[0] === 'interlinearizer.countUsages') throw new Error('offline');
        return serve?.(...call);
      });

      await select('ta-1', 'ta-3');
      await userEvent.click(screen.getByTestId('catalog-selection-delete'));
      await settle();

      expect(listedAnalysisIds()).toEqual(['ta-2']);
      expect(announceUndoable).not.toHaveBeenCalled();
    });
  });
});
