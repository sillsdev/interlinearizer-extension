/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import type { SerializedVerseRef } from '@sillsdev/scripture';
import papi, { logger } from '@papi/frontend';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Book, TextAnalysis } from 'interlinearizer';
import { createRef, useEffect, useState, type ReactNode, type Ref } from 'react';
import { useGlossDispatch } from '../../components/AnalysisStore';
import ConcordancePanel, {
  CONCORDANCE_PANEL_STRING_KEYS,
  INITIAL_FETCH_COUNT,
  type ConcordancePanelHandle,
} from '../../components/ConcordancePanel';
import { InterlinearNavProvider, useInterlinearNav } from '../../components/InterlinearNavContext';
import { DEFAULT_LIST_SHARE } from '../../components/SidePanelSplit';
import { resegmentBook } from '../../parsers/papi/resegmentBook';
import { emptyAnalysis } from '../../types/empty-factories';
import type { OutlineSegment } from '../../types/segment-pages';
import type { TextReadStatus } from '../../types/text-read-status';
import { indexBook, type ConcordanceScopeKind } from '../../utils/concordance';
import { relayChange, type FakeText } from '../cache/fake-host';
import { changeNaming, failingOnce, sessionIdOf } from '../cache/hook-sessions';
import { renderWithAnalysis, settle } from './analysis-provider';
import {
  defaultScrRef,
  FIXTURE_STAMPS,
  makeScrollGroupHook,
  makeTokenLink,
  makeVerseBook,
  outlineOf,
  tokenRefOf,
  type ScrollGroupTuple,
} from '../test-helpers';

// What the reading status shows is its own concern; these cover only when the panel shows it.
jest.mock('../../components/TextReadingStatus');

/** The token the last focus request named, as claimed by {@link ViewFocusProbe}. */
let claimedFocusRequest: string | undefined;

/**
 * Stands in for the view's focus: claims a GEN or EXO focus request that the panel raises, and
 * publishes its token. A navigation that carries no request withdraws the published focus.
 */
function ViewFocusProbe() {
  const { consumeFocusRequest, focusRequestCount, publishedFocus, scrRef } = useInterlinearNav();
  useEffect(() => {
    const claimed = (consumeFocusRequest('GEN') ?? consumeFocusRequest('EXO'))?.ref;
    if (claimed !== undefined) claimedFocusRequest = claimed;
    publishedFocus.publish(claimed);
  }, [consumeFocusRequest, focusRequestCount, publishedFocus, scrRef]);
  return undefined;
}

/** Edits a token's gloss in the store the panel reads, standing in for the view beside it. */
let editGloss: (tokenRef: string, surfaceText: string, value: string) => void = () => {};

/** Publishes {@link editGloss}. */
function GlossEditProbe() {
  editGloss = useGlossDispatch();
  return undefined;
}

let navigateTo: (ref: SerializedVerseRef) => void = () => {};

/** Publishes {@link navigateTo}. */
function NavigateProbe() {
  navigateTo = useInterlinearNav().navigate;
  return undefined;
}

let focusToken: (tokenRef: string) => void = () => {};

/** Publishes {@link focusToken}, which stands in for a click on a word in the view. */
function FocusProbe() {
  const { publishedFocus } = useInterlinearNav();
  focusToken = (tokenRef) => publishedFocus.publish(tokenRef);
  return undefined;
}

/** Genesis, the book the view has open. */
const GENESIS = makeVerseBook([{ sid: 'GEN 1:3', text: 'Let there be light' }]);

/** Exodus, where "light" occurs again. */
const EXODUS = makeVerseBook([{ sid: 'EXO 10:23', text: 'had light' }]);

/**
 * The source text as the host reads it whole: read, with `books` in its concordance, Genesis and
 * Exodus by default.
 */
function textOf({
  books = [GENESIS, EXODUS],
  status = { booksAttempted: 2, bookCount: 2, failedBookIds: [] },
}: Partial<{ books: Book[]; status: TextReadStatus }> = {}): FakeText {
  return {
    status: () => status,
    isFormInText: () => undefined,
    concordanceBooks: () => books.map(indexBook),
  };
}

/** A text the host is still reading. */
const UNREAD: FakeText = {
  status: () => ({ booksAttempted: 1, bookCount: 2, failedBookIds: [] }),
  isFormInText: () => undefined,
};

/**
 * The panel's strings as their own keys, except templates for the count within the scope and for
 * the occurrence bounds, and any `overrides`.
 */
function panelStrings(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    ...Object.fromEntries(CONCORDANCE_PANEL_STRING_KEYS.map((k) => [k, k])),
    '%interlinearizer_concordance_occurrenceCountInScope%': 'in {scope}',
    '%interlinearizer_concordance_filter_occurrences%': '{min} to {max}',
    ...overrides,
  };
}

const PANEL_STRINGS = panelStrings();

type PanelOptions = Partial<{
  ref: Ref<ConcordancePanelHandle>;
  /** The source text the host reads, {@link textOf}'s default by default. */
  text: FakeText;
  /**
   * The session's segmented book, which its pages and segment scopes follow; {@link GENESIS} by
   * default.
   */
  book: Book;
  analysis: TextAnalysis;
  /**
   * The scope kind to pick once the panel has its rows. When absent, the panel keeps the book scope
   * that it opens with.
   */
  scope: ConcordanceScopeKind;
  /** The outline of the book in view; absent by default, as before it loads. */
  outline: readonly OutlineSegment[];
  /** The reference in view; GEN 1:3 by default. */
  currentRef: Readonly<{ book: string; chapterNum: number; verseNum: number }>;
  localizedStrings: Record<string, string>;
  onClose: () => void;
  onShowCatalog: () => void;
  setScrRef: (ref: SerializedVerseRef) => void;
  /** Rendered inside the providers beside the panel, e.g. a probe writing to the store. */
  beside: ReactNode;
  /**
   * The reference that the view starts at, for a panel that reads the reference in view from its
   * own navigation. `currentRef` and `setScrRef` are then unused.
   */
  navigatesFrom: SerializedVerseRef;
}>;

/** A scroll group whose reference starts at `start` and follows each navigation. */
function followingScrollGroup(start: SerializedVerseRef) {
  return function useFollowingScrollGroup(): ScrollGroupTuple {
    const [ref, setRef] = useState(start);
    return [ref, setRef, undefined, () => {}, undefined];
  };
}

/** The panel, reading the reference in view from the navigation around it. */
function NavigatedPanel(props: Omit<Parameters<typeof ConcordancePanel>[0], 'currentRef'>) {
  const { scrRef } = useInterlinearNav();
  return <ConcordancePanel {...props} currentRef={scrRef} />;
}

/** The panel inside a real navigation provider, for {@link renderPanel} to seed an analysis under. */
function panelTree(options: PanelOptions = {}) {
  const props = {
    ref: options.ref,
    localizedStrings: options.localizedStrings ?? PANEL_STRINGS,
    onClose: options.onClose ?? (() => {}),
    onShowCatalog: options.onShowCatalog ?? (() => {}),
    onSplitShareChange: () => {},
    outline: options.outline,
    sourceLanguageTag: 'en',
    splitShare: DEFAULT_LIST_SHARE,
  };
  return (
    <InterlinearNavProvider
      useWebViewScrollGroupScrRef={
        options.navigatesFrom
          ? followingScrollGroup(options.navigatesFrom)
          : makeScrollGroupHook(defaultScrRef, options.setScrRef)
      }
    >
      <>
        <ViewFocusProbe />
        {options.beside}
        {options.navigatesFrom ? (
          <NavigatedPanel {...props} />
        ) : (
          <ConcordancePanel
            {...props}
            currentRef={options.currentRef ?? { book: 'GEN', chapterNum: 1, verseNum: 3 }}
          />
        )}
      </>
    </InterlinearNavProvider>
  );
}

/** A book whose heading after GEN 1:3 opens a section of GEN 1:4–5. */
const HEADED_BOOK = makeVerseBook([
  { sid: 'GEN 1:3', text: 'Let there be light' },
  { heading: 's1', verseId: 'GEN 1:3', text: 'Days' },
  { sid: 'GEN 1:4', text: 'it was good' },
  { sid: 'GEN 1:5', text: 'day' },
]);

/** A book whose bridged verses GEN 1:3–4 a heading divides, opening a section within the bridge. */
const BRIDGED_BOOK = makeVerseBook([
  { sid: 'GEN 1:3-4', text: 'light ' },
  { heading: 's1', verseId: 'GEN 1:3', charIndex: 6, text: 'Days' },
  { sid: 'GEN 1:3-4', text: 'good', charOffset: 6 },
]);

/** GEN 1:3 and 1:4, one segment per verse, as the whole-text read indexes them. */
const TWO_VERSES = makeVerseBook([
  { sid: 'GEN 1:3', text: 'Let there be light' },
  { sid: 'GEN 1:4', text: 'it was good' },
]);

/**
 * Renders the panel over `options.analysis`, an empty analysis by default, once it has the host's
 * answers.
 */
async function renderPanel(options: PanelOptions = {}) {
  const rendered = await renderWithAnalysis(panelTree(options), {
    analysis: options.analysis ?? emptyAnalysis(),
    book: options.book ?? GENESIS,
    text: options.text ?? textOf(),
  });
  await rendered.settle();
  if (options.scope) {
    await userEvent.click(screen.getByTestId(`concordance-scope-${options.scope}`));
    await rendered.settle();
  }
  return rendered;
}

/** The row listing `form`. */
function rowFor(form: string): HTMLElement {
  const row = screen.getAllByTestId('concordance-row').find((r) => r.dataset.form === form);
  if (!row) throw new Error(`no row for "${form}"`);
  return row;
}

/** The forms the list shows, in order. */
function listedForms(): (string | undefined)[] {
  return screen.getAllByTestId('concordance-row').map((r) => r.dataset.form);
}

beforeEach(() => {
  claimedFocusRequest = undefined;
});

/**
 * Makes the host fail every concordance request that carries the key `field`, and no other request,
 * because a one-off failure could land on another fetch instead.
 */
function failingConcordanceRequests(field: string): void {
  const serve = jest.mocked(papi.commands.sendCommand).getMockImplementation();
  jest.mocked(papi.commands.sendCommand).mockImplementation(async (...call) => {
    const [command, args] = call;
    if (
      command === 'interlinearizer.getConcordance' &&
      typeof args === 'object' &&
      args &&
      'request' in args &&
      typeof args.request === 'object' &&
      args.request &&
      field in args.request
    )
      throw new Error('offline');
    return serve?.(...call);
  });
}

describe('ConcordancePanel', () => {
  it('shows how far reading the books has got while the index is built', async () => {
    await renderPanel({ text: UNREAD });

    expect(screen.getByTestId('text-reading-status')).toBeInTheDocument();
    expect(screen.queryByTestId('concordance-row')).not.toBeInTheDocument();
  });

  it('says so when the books could not be listed', async () => {
    jest.spyOn(logger, 'warn').mockImplementation(() => {});
    await renderPanel({
      text: {
        ...UNREAD,
        status: () => {
          throw new Error('offline');
        },
      },
    });

    expect(screen.getByTestId('text-reading-status')).toBeInTheDocument();
    expect(screen.queryByTestId('concordance-row')).not.toBeInTheDocument();
    expect(screen.queryByTestId('concordance-empty')).not.toBeInTheDocument();
  });

  it('says so when the text has no words', async () => {
    await renderPanel({ text: textOf({ books: [] }) });

    expect(screen.getByTestId('concordance-empty')).toHaveTextContent(
      '%interlinearizer_concordance_empty%',
    );
  });

  /** The panel's strings with templates for the reading summary. */
  const SUMMARY_STRINGS = panelStrings({
    '%interlinearizer_concordance_booksRead%': 'Read {count}',
    '%interlinearizer_concordance_unreadBooks%': 'Unread: {books}',
  });

  it('says how many books were read once every book is read', async () => {
    await renderPanel({ localizedStrings: SUMMARY_STRINGS });

    expect(screen.getByTestId('concordance-books-read')).toHaveTextContent('Read 2');
    expect(screen.queryByTestId('concordance-unread-books')).not.toBeInTheDocument();
  });

  it('leaves a book with no text out of the books read', async () => {
    await renderPanel({ text: textOf({ books: [GENESIS] }), localizedStrings: SUMMARY_STRINGS });

    expect(screen.getByTestId('concordance-books-read')).toHaveTextContent('Read 1');
  });

  it('shows no reading summary while the text is still being read', async () => {
    await renderPanel({ text: UNREAD });

    expect(screen.queryByTestId('concordance-read-summary')).not.toBeInTheDocument();
  });

  it('names the books that failed to read beside what was read', async () => {
    await renderPanel({
      text: textOf({
        books: [GENESIS],
        status: { booksAttempted: 3, bookCount: 3, failedBookIds: ['EXO', 'LEV'] },
      }),
      localizedStrings: SUMMARY_STRINGS,
    });

    expect(screen.getByTestId('concordance-books-read')).toHaveTextContent('Read 1');
    expect(screen.getByTestId('concordance-unread-books')).toHaveTextContent('Unread: EXO, LEV');
    expect(screen.getAllByTestId('concordance-row')).not.toHaveLength(0);
  });

  it('reads the failed books again from its retry control', async () => {
    const retry = jest.fn();
    await renderPanel({
      text: {
        ...textOf({
          books: [GENESIS],
          status: { booksAttempted: 2, bookCount: 2, failedBookIds: ['EXO'] },
        }),
        retry,
      },
    });

    await userEvent.click(screen.getByTestId('concordance-retry'));

    expect(retry).toHaveBeenCalled();
  });

  it('offers no retry once every book has been read', async () => {
    await renderPanel();

    expect(screen.queryByTestId('concordance-retry')).not.toBeInTheDocument();
  });

  it('says the text could not be read, not that it has no words, when every book failed', async () => {
    await renderPanel({
      text: textOf({
        books: [],
        status: { booksAttempted: 1, bookCount: 1, failedBookIds: ['GEN'] },
      }),
    });

    expect(screen.getByTestId('text-reading-status')).toBeInTheDocument();
    expect(screen.queryByTestId('concordance-empty')).not.toBeInTheDocument();
  });

  it("lists the current book's forms, most frequent in the whole text first", async () => {
    await renderPanel();

    expect(listedForms()).toEqual(['light', 'be', 'let', 'there']);
  });

  it('lists every form of the text over the whole text', async () => {
    await renderPanel({ scope: 'text' });

    expect(listedForms()).toEqual(['light', 'be', 'had', 'let', 'there']);
  });

  describe('the segment scope', () => {
    /** GEN 1:3 to 1:5, one segment per verse, as the whole-text read indexes them. */
    const THREE_VERSES = makeVerseBook([
      { sid: 'GEN 1:3', text: 'Let there be light' },
      { sid: 'GEN 1:4', text: 'it was good' },
      { sid: 'GEN 1:5', text: 'day' },
    ]);

    /** {@link THREE_VERSES} with GEN 1:3 and 1:4 sharing one segment. */
    function mergedBook() {
      return resegmentBook(THREE_VERSES, {
        removedVerseStarts: [tokenRefOf(THREE_VERSES, 'it')],
        addedStarts: [],
      });
    }

    const SEGMENT_STRINGS = panelStrings({
      '%interlinearizer_concordance_scope_segment%': 'Segment {scope}',
    });

    it("lists only the forms of the verse's own segment before the outline arrives", async () => {
      await renderPanel({
        text: textOf({ books: [TWO_VERSES] }),
        book: TWO_VERSES,
        currentRef: { book: 'GEN', chapterNum: 1, verseNum: 4 },
        scope: 'segment',
      });

      expect(listedForms()).toEqual(['good', 'it', 'was']);
    });

    it('names the segment by the verse in view before the outline arrives', async () => {
      await renderPanel({
        text: textOf({ books: [TWO_VERSES] }),
        currentRef: { book: 'GEN', chapterNum: 1, verseNum: 4 },
        localizedStrings: SEGMENT_STRINGS,
      });

      expect(screen.getByTestId('concordance-scope-segment')).toHaveTextContent('Segment GEN 1:4');
    });

    it('lists the forms of the outline segment holding the verse in view', async () => {
      const book = mergedBook();
      await renderPanel({
        text: textOf({ books: [THREE_VERSES] }),
        book,
        outline: outlineOf(book.segments),
        currentRef: { book: 'GEN', chapterNum: 1, verseNum: 4 },
        scope: 'segment',
      });

      expect(listedForms()).toEqual(['be', 'good', 'it', 'let', 'light', 'there', 'was']);
    });

    it('names the outline segment holding the verse in view by its verses', async () => {
      const book = mergedBook();
      await renderPanel({
        text: textOf({ books: [book] }),
        outline: outlineOf(book.segments),
        currentRef: { book: 'GEN', chapterNum: 1, verseNum: 4 },
        localizedStrings: SEGMENT_STRINGS,
      });

      expect(screen.getByTestId('concordance-scope-segment')).toHaveTextContent(
        'Segment GEN 1:3–4',
      );
    });
  });

  it('names the section and chapter scopes by the reference in view', async () => {
    await renderPanel({
      localizedStrings: panelStrings({
        '%interlinearizer_concordance_scope_section%': 'Section {scope}',
        '%interlinearizer_concordance_scope_chapter%': 'Chapter {scope}',
      }),
    });

    expect(screen.getByTestId('concordance-scope-section')).toHaveTextContent('Section GEN 1:3');
    expect(screen.getByTestId('concordance-scope-chapter')).toHaveTextContent('Chapter GEN 1');
  });

  it('names the section in view by its verses under the book scope', async () => {
    await renderPanel({
      text: textOf({ books: [HEADED_BOOK] }),
      currentRef: { book: 'GEN', chapterNum: 1, verseNum: 5 },
      localizedStrings: panelStrings({
        '%interlinearizer_concordance_scope_section%': 'Section {scope}',
      }),
    });

    expect(
      await screen.findByText('Section GEN 1:4–5', {
        selector: '[data-testid="concordance-scope-section"]',
      }),
    ).toBeInTheDocument();
  });

  it('lists the forms of the section in view, its heading included', async () => {
    await renderPanel({
      text: textOf({ books: [HEADED_BOOK] }),
      currentRef: { book: 'GEN', chapterNum: 1, verseNum: 5 },
      scope: 'section',
    });

    expect(listedForms()).toEqual(['day', 'days', 'good', 'it', 'was']);
  });

  it('shows one count column over the whole text, sorted by it', async () => {
    await renderPanel({ scope: 'text' });

    expect(
      screen.queryByRole('columnheader', { name: '%interlinearizer_concordance_column_total%' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('columnheader', { name: '%interlinearizer_concordance_column_count%' }),
    ).toHaveAttribute('aria-sort', 'descending');
  });

  it('shows the list as sorted by its total, most frequent first', async () => {
    await renderPanel();

    expect(
      screen.getByRole('columnheader', { name: '%interlinearizer_concordance_column_total%' }),
    ).toHaveAttribute('aria-sort', 'descending');
  });

  it('sorts by form, ascending, when the form header is clicked', async () => {
    await renderPanel({ scope: 'text' });

    await userEvent.click(screen.getByTestId('concordance-sort-column-form'));
    await settle();

    expect(listedForms()).toEqual(['be', 'had', 'let', 'light', 'there']);
    expect(
      screen.getByRole('columnheader', { name: '%interlinearizer_concordance_column_word%' }),
    ).toHaveAttribute('aria-sort', 'ascending');
  });

  it('says the concordance could not be loaded when a re-sort fails, keeping the rows', async () => {
    await renderPanel();
    const before = listedForms();
    failingOnce('interlinearizer.getConcordance');

    await userEvent.click(screen.getByTestId('concordance-sort-column-form'));
    await settle();

    expect(listedForms()).toEqual(before);
    expect(screen.getByRole('alert')).toHaveTextContent('%interlinearizer_concordance_loadFailed%');
  });

  it('shows no rows of the old scope when a change of scope fails', async () => {
    await renderPanel();
    failingConcordanceRequests('sort');

    await userEvent.click(screen.getByTestId('concordance-scope-segment'));
    await settle();

    expect(screen.queryAllByTestId('concordance-row')).toEqual([]);
    expect(screen.getByRole('alert')).toHaveTextContent('%interlinearizer_concordance_loadFailed%');
  });

  it('applies a failed re-sort once it is tried again', async () => {
    await renderPanel({ scope: 'text' });
    failingOnce('interlinearizer.getConcordance');
    await userEvent.click(screen.getByTestId('concordance-sort-column-form'));
    await settle();

    await userEvent.click(
      screen.getByRole('button', { name: '%interlinearizer_concordance_retry%' }),
    );
    await settle();

    expect(listedForms()).toEqual(['be', 'had', 'let', 'light', 'there']);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it("reverses the order when the sorted column's header is clicked again", async () => {
    await renderPanel({ scope: 'text' });

    await userEvent.click(screen.getByTestId('concordance-sort-column-form'));
    await settle();
    await userEvent.click(screen.getByTestId('concordance-sort-column-form'));
    await settle();

    expect(listedForms()).toEqual(['there', 'light', 'let', 'had', 'be']);
    expect(
      screen.getByRole('columnheader', { name: '%interlinearizer_concordance_column_word%' }),
    ).toHaveAttribute('aria-sort', 'descending');
  });

  it('reverses the count over the whole text when its header is clicked', async () => {
    await renderPanel({ scope: 'text' });

    await userEvent.click(screen.getByTestId('concordance-sort-column-occurrenceCount'));
    await settle();

    expect(listedForms()).toEqual(['be', 'had', 'let', 'there', 'light']);
  });

  it('sorts by the counts within the scope, most frequent first', async () => {
    await renderPanel();

    await userEvent.click(screen.getByTestId('concordance-sort-column-occurrenceCountInScope'));
    await settle();

    expect(listedForms()).toEqual(['be', 'let', 'light', 'there']);
  });

  it('sorts by first occurrence from the sort control', async () => {
    await renderPanel();

    await userEvent.click(screen.getByTestId('concordance-sort-firstOccurrence'));
    await settle();

    expect(listedForms()).toEqual(['let', 'there', 'be', 'light']);
  });

  it('sorts by the total once the scope widens to the whole text from a sort within it', async () => {
    await renderPanel();
    await userEvent.click(screen.getByTestId('concordance-sort-column-occurrenceCountInScope'));
    await settle();

    await userEvent.click(screen.getByTestId('concordance-scope-text'));
    await settle();

    expect(listedForms()).toEqual(['light', 'be', 'had', 'let', 'there']);
  });

  it('sorts in the direction a newly picked column sets, after reversing another', async () => {
    await renderPanel();

    await userEvent.click(screen.getByTestId('concordance-sort-column-occurrenceCount'));
    await settle();
    await userEvent.click(screen.getByTestId('concordance-sort-column-form'));
    await settle();

    expect(
      screen.getByRole('columnheader', { name: '%interlinearizer_concordance_column_word%' }),
    ).toHaveAttribute('aria-sort', 'ascending');
  });

  it('counts each form within the scope, naming the scope', async () => {
    await renderPanel();

    expect(within(rowFor('light')).getByTestId('concordance-row-count-in-scope')).toHaveTextContent(
      '1',
    );
    expect(
      screen.getByTestId('concordance-sort-column-occurrenceCountInScope'),
    ).toHaveAccessibleName('in GEN');
  });

  /** An analysis approving the occurrence of "light" in Genesis, though not the one in Exodus. */
  const LIGHT_IN_GENESIS: TextAnalysis = {
    ...emptyAnalysis(),
    tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'a1', surfaceText: 'light' }],
    tokenAnalysisLinks: [makeTokenLink('a1', 'GEN 1:3:13', { surfaceText: 'light' })],
  };

  it('reads a form as analyzed where its occurrences within the scope carry approvals', async () => {
    await renderPanel({ analysis: LIGHT_IN_GENESIS });

    expect(within(rowFor('light')).getByTestId('concordance-status')).toHaveAttribute(
      'data-status',
      'analyzed',
    );
  });

  it('reads a form as partly analyzed where only some of its occurrences carry approvals', async () => {
    await renderPanel({ analysis: LIGHT_IN_GENESIS, scope: 'text' });

    expect(within(rowFor('light')).getByTestId('concordance-status')).toHaveAttribute(
      'data-status',
      'partlyAnalyzed',
    );
  });

  it('follows a gloss approved beside the panel', async () => {
    await renderPanel({ beside: <GlossEditProbe />, scope: 'text' });

    act(() => editGloss('EXO 10:23:4', 'light', 'light'));
    await settle();

    expect(within(rowFor('light')).getByTestId('concordance-status')).toHaveAttribute(
      'data-status',
      'partlyAnalyzed',
    );
  });

  describe('jumping to an occurrence', () => {
    async function clickOccurrence(form: string, tokenRef: string): Promise<void> {
      await userEvent.click(within(rowFor(form)).getByTestId('concordance-row-form'));
      await settle();
      const occurrence = within(screen.getByTestId('concordance-detail'))
        .getAllByTestId('concordance-occurrence')
        .find((o) => o.dataset.tokenRef === tokenRef);
      if (!occurrence) throw new Error(`no occurrence "${tokenRef}"`);
      await userEvent.click(occurrence);
    }

    it('navigates to the verse the occurrence sits in', async () => {
      const setScrRef = jest.fn();
      await renderPanel({ setScrRef, scope: 'text' });

      await clickOccurrence('light', 'EXO 10:23:4');

      expect(setScrRef).toHaveBeenCalledWith(
        expect.objectContaining({ book: 'EXO', chapterNum: 10, verseNum: 23 }),
      );
    });

    it('asks for the occurrence itself to be focused', async () => {
      await renderPanel({ scope: 'text' });

      await clickOccurrence('light', 'EXO 10:23:4');

      expect(claimedFocusRequest).toBe('EXO 10:23:4');
    });

    it("keeps the section that a heading's word opens while the view stays on the verse before it", async () => {
      await renderPanel({
        text: textOf({ books: [HEADED_BOOK] }),
        book: HEADED_BOOK,
        outline: outlineOf(HEADED_BOOK.segments),
        navigatesFrom: { book: 'GEN', chapterNum: 1, verseNum: 5 },
        scope: 'section',
      });

      await clickOccurrence('days', tokenRefOf(HEADED_BOOK, 'Days'));
      await settle();

      expect(listedForms()).toEqual(['day', 'days', 'good', 'it', 'was']);
    });

    it("takes the verse's own section again on a return to the verse that a jump to a heading went to", async () => {
      await renderPanel({
        beside: <NavigateProbe />,
        text: textOf({ books: [HEADED_BOOK] }),
        book: HEADED_BOOK,
        outline: outlineOf(HEADED_BOOK.segments),
        navigatesFrom: { book: 'GEN', chapterNum: 1, verseNum: 5 },
        scope: 'section',
      });
      await clickOccurrence('days', tokenRefOf(HEADED_BOOK, 'Days'));
      await settle();

      act(() => navigateTo({ book: 'GEN', chapterNum: 1, verseNum: 4 }));
      await settle();
      act(() => navigateTo({ book: 'GEN', chapterNum: 1, verseNum: 3 }));
      await settle();

      expect(listedForms()).toEqual(['be', 'let', 'light', 'there']);
    });

    it.each<ConcordanceScopeKind>(['section', 'segment'])(
      "takes the verse's own %s once the reader moves from a jumped-to heading word to the verse's words",
      async (scope) => {
        await renderPanel({
          beside: <FocusProbe />,
          text: textOf({ books: [HEADED_BOOK] }),
          book: HEADED_BOOK,
          outline: outlineOf(HEADED_BOOK.segments),
          navigatesFrom: { book: 'GEN', chapterNum: 1, verseNum: 5 },
          scope: 'book',
        });
        await clickOccurrence('days', tokenRefOf(HEADED_BOOK, 'Days'));
        await settle();

        act(() => focusToken(tokenRefOf(HEADED_BOOK, 'light')));
        await settle();
        await userEvent.click(screen.getByTestId(`concordance-scope-${scope}`));
        await settle();

        expect(listedForms()).toEqual(['be', 'let', 'light', 'there']);
      },
    );

    it("takes the section of the verse in view after a jump to a heading's word before the outline arrives", async () => {
      await renderPanel({
        text: textOf({ books: [HEADED_BOOK] }),
        book: HEADED_BOOK,
        navigatesFrom: { book: 'GEN', chapterNum: 1, verseNum: 5 },
        scope: 'section',
      });

      await clickOccurrence('days', tokenRefOf(HEADED_BOOK, 'Days'));
      await settle();

      expect(listedForms()).toEqual(['be', 'let', 'light', 'there']);
    });

    it('takes the section that a jump goes into past a heading within a bridge', async () => {
      await renderPanel({
        text: textOf({ books: [BRIDGED_BOOK] }),
        book: BRIDGED_BOOK,
        outline: outlineOf(BRIDGED_BOOK.segments),
        navigatesFrom: { book: 'GEN', chapterNum: 1, verseNum: 4 },
        scope: 'book',
      });

      await clickOccurrence('good', tokenRefOf(BRIDGED_BOOK, 'good'));
      await settle();
      await userEvent.click(screen.getByTestId('concordance-scope-section'));
      await settle();

      expect(listedForms()).toEqual(['days', 'good']);
    });

    it('keeps the segment that the jumped-to occurrence sits in', async () => {
      await renderPanel({
        text: textOf({ books: [HEADED_BOOK] }),
        book: HEADED_BOOK,
        outline: outlineOf(HEADED_BOOK.segments),
        navigatesFrom: { book: 'GEN', chapterNum: 1, verseNum: 5 },
        scope: 'book',
      });

      await clickOccurrence('days', tokenRefOf(HEADED_BOOK, 'Days'));
      await settle();
      await userEvent.click(screen.getByTestId('concordance-scope-segment'));
      await settle();

      expect(listedForms()).toEqual(['days']);
    });

    /**
     * Renders the panel over {@link TWO_VERSES} as the session segments them in `book`, jumps to the
     * occurrence of `form`, then picks the segment scope.
     */
    async function jumpThenScopeSegment(book: Book, form: string): Promise<void> {
      await renderPanel({
        text: textOf({ books: [TWO_VERSES] }),
        book,
        outline: outlineOf(book.segments),
        navigatesFrom: { book: 'GEN', chapterNum: 1, verseNum: 3 },
        scope: 'book',
        localizedStrings: panelStrings({
          '%interlinearizer_concordance_scope_segment%': 'Segment {scope}',
        }),
      });
      await clickOccurrence(form, tokenRefOf(TWO_VERSES, form));
      await settle();
      await userEvent.click(screen.getByTestId('concordance-scope-segment'));
      await settle();
    }

    it('keeps the merged segment that holds the jumped-to occurrence', async () => {
      await jumpThenScopeSegment(
        resegmentBook(TWO_VERSES, {
          removedVerseStarts: [tokenRefOf(TWO_VERSES, 'it')],
          addedStarts: [],
        }),
        'good',
      );

      expect(listedForms()).toEqual(['be', 'good', 'it', 'let', 'light', 'there', 'was']);
      expect(screen.getByTestId('concordance-scope-segment')).toHaveTextContent(
        'Segment GEN 1:3–4',
      );
    });

    it('keeps the later piece of a split verse that holds the jumped-to occurrence', async () => {
      await jumpThenScopeSegment(
        resegmentBook(TWO_VERSES, {
          removedVerseStarts: [],
          addedStarts: [{ tokenRef: tokenRefOf(TWO_VERSES, 'be'), surfaceText: 'be' }],
        }),
        'light',
      );

      expect(listedForms()).toEqual(['be', 'light']);
    });

    it("takes the verse's first segment again on a return to the verse that a jump to a heading went to", async () => {
      await renderPanel({
        beside: <NavigateProbe />,
        text: textOf({ books: [HEADED_BOOK] }),
        book: HEADED_BOOK,
        outline: outlineOf(HEADED_BOOK.segments),
        navigatesFrom: { book: 'GEN', chapterNum: 1, verseNum: 5 },
        scope: 'book',
      });
      await clickOccurrence('days', tokenRefOf(HEADED_BOOK, 'Days'));
      await settle();
      await userEvent.click(screen.getByTestId('concordance-scope-segment'));
      await settle();

      act(() => navigateTo({ book: 'GEN', chapterNum: 1, verseNum: 4 }));
      await settle();
      act(() => navigateTo({ book: 'GEN', chapterNum: 1, verseNum: 3 }));
      await settle();

      expect(listedForms()).toEqual(['be', 'let', 'light', 'there']);
    });

    it('keeps the row the jump came from picked', async () => {
      await renderPanel({ scope: 'text' });

      await clickOccurrence('had', 'EXO 10:23:0');
      await settle();

      expect(rowFor('had')).toHaveAttribute('data-selected', 'true');
      expect(screen.getByTestId('concordance-detail-form')).toHaveTextContent('had');
    });
  });

  it('shows the detail of the form picked last', async () => {
    await renderPanel({ scope: 'text' });
    await userEvent.click(within(rowFor('had')).getByTestId('concordance-row-form'));

    await userEvent.click(within(rowFor('light')).getByTestId('concordance-row-form'));
    await settle();

    expect(screen.getByTestId('concordance-detail-form')).toHaveTextContent('light');
    expect(rowFor('had')).toHaveAttribute('data-selected', 'false');
  });

  it('shows the detail of the first form until one is picked', async () => {
    await renderPanel();

    expect(rowFor('light')).toHaveAttribute('data-selected', 'true');
    expect(screen.getByTestId('concordance-detail-form')).toHaveTextContent('light');
  });

  it('shows the first form once the picked one leaves the text', async () => {
    let books = [GENESIS, EXODUS];
    await renderPanel({
      text: { ...textOf(), concordanceBooks: () => books.map(indexBook) },
      scope: 'text',
    });
    await userEvent.click(within(rowFor('had')).getByTestId('concordance-row-form'));

    books = [GENESIS];
    act(() =>
      relayChange(changeNaming(sessionIdOf('interlinearizer.getConcordance'), ['getConcordance'])),
    );
    await settle();

    expect(listedForms()).not.toContain('had');
    expect(rowFor('be')).toHaveAttribute('data-selected', 'true');
    expect(screen.getByTestId('concordance-detail-form')).toHaveTextContent('be');
  });

  it('keeps the detail showing when its form is picked again', async () => {
    await renderPanel();
    await userEvent.click(within(rowFor('be')).getByTestId('concordance-row-form'));

    await userEvent.click(within(rowFor('be')).getByTestId('concordance-row-form'));
    await settle();

    expect(screen.getByTestId('concordance-detail-form')).toHaveTextContent('be');
  });

  describe('filtering', () => {
    /** Opens the filters and applies `pick` within them, then waits for the rows. */
    async function filterBy(pick: (panel: HTMLElement) => Promise<void>) {
      await userEvent.click(screen.getByTestId('concordance-filters-button'));
      await pick(screen.getByTestId('concordance-filters-panel'));
      await settle();
    }

    it('says no word matches when no form is in the statuses picked', async () => {
      await renderPanel();

      await filterBy((panel) =>
        userEvent.click(within(panel).getByTestId('concordance-filter-status-partlyAnalyzed')),
      );

      expect(screen.getByTestId('concordance-filtered-empty')).toHaveTextContent(
        '%interlinearizer_concordance_filteredEmpty%',
      );
    });

    it('lists only the forms that occur at least as often as typed', async () => {
      await renderPanel({ scope: 'text' });

      await filterBy((panel) =>
        userEvent.type(within(panel).getByTestId('concordance-filter-min'), '2'),
      );

      expect(listedForms()).toEqual(['light']);
    });

    it('shows the first form that the filters keep once they hide the picked one', async () => {
      await renderPanel({ scope: 'text' });
      await userEvent.click(within(rowFor('had')).getByTestId('concordance-row-form'));

      await filterBy((panel) =>
        userEvent.type(within(panel).getByTestId('concordance-filter-min'), '2'),
      );

      expect(screen.getByTestId('concordance-detail-form')).toHaveTextContent('light');
    });

    it('offers a retry when the picked form cannot be looked up under new filters', async () => {
      await renderPanel({ scope: 'text' });
      await userEvent.click(within(rowFor('had')).getByTestId('concordance-row-form'));
      failingConcordanceRequests('rowOf');

      await filterBy((panel) =>
        userEvent.type(within(panel).getByTestId('concordance-filter-min'), '2'),
      );

      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('%interlinearizer_concordance_pickLoadFailed%');
      expect(
        within(alert).getByRole('button', { name: '%interlinearizer_concordance_retry%' }),
      ).toBeInTheDocument();
    });

    it('shows the picked form again once the filters keep it', async () => {
      await renderPanel({ scope: 'text' });
      await userEvent.click(within(rowFor('had')).getByTestId('concordance-row-form'));
      await filterBy((panel) =>
        userEvent.type(within(panel).getByTestId('concordance-filter-min'), '2'),
      );

      await userEvent.clear(screen.getByTestId('concordance-filter-min'));
      await settle();

      expect(screen.getByTestId('concordance-detail-form')).toHaveTextContent('had');
    });
  });

  describe('searching', () => {
    /** Types `text` into the search box, then waits for the rows. */
    async function search(text: string) {
      await userEvent.type(
        screen.getByPlaceholderText('%interlinearizer_concordance_searchPlaceholder_surfaceForm%'),
        text,
      );
      await settle();
    }

    it('lists only the forms whose spelling the search matches', async () => {
      await renderPanel({ scope: 'text' });

      await search('LIG');

      expect(listedForms()).toEqual(['light']);
    });

    it('says no word matches the search when none does', async () => {
      await renderPanel({ scope: 'text' });

      await search('zz');

      expect(screen.getByTestId('concordance-filtered-empty')).toHaveTextContent(
        '%interlinearizer_concordance_searchEmpty%',
      );
    });

    it("says the filters' empty message, not the search's, for a query that folds to nothing", async () => {
      await renderPanel({ scope: 'text' });
      await userEvent.click(screen.getByTestId('concordance-filters-button'));
      await userEvent.type(screen.getByTestId('concordance-filter-min'), '99');

      await search('\u0301');

      expect(screen.getByTestId('concordance-filtered-empty')).toHaveTextContent(
        '%interlinearizer_concordance_filteredEmpty%',
      );
    });
  });

  describe('searched by its owner', () => {
    /** A verse where a form is outnumbered by a longer form that contains its spelling. */
    const THERE_THE = makeVerseBook([{ sid: 'GEN 1:3', text: 'there there the' }]);

    /** Renders the panel over {@link THERE_THE}, returning its handle. */
    async function renderSearchable() {
      const ref = createRef<ConcordancePanelHandle>();
      await renderPanel({ ref, book: THERE_THE, text: textOf({ books: [THERE_THE] }) });
      return ref;
    }

    it('lists the forms whose spelling the surface text matches', async () => {
      const ref = await renderSearchable();

      act(() => ref.current?.searchFor('the'));
      await settle();

      expect(
        screen.getByPlaceholderText('%interlinearizer_concordance_searchPlaceholder_surfaceForm%'),
      ).toHaveValue('the');
      expect(listedForms()).toEqual(['there', 'the']);
    });

    it("picks the surface text's folded form below the list, not the top row", async () => {
      const ref = await renderSearchable();

      act(() => ref.current?.searchFor('The'));
      await settle();

      expect(screen.getByTestId('concordance-detail-form')).toHaveTextContent(/^the$/);
    });

    it('searches spellings after the reader searched glosses', async () => {
      const ref = await renderSearchable();
      await userEvent.click(screen.getByTestId('concordance-search-field-gloss'));

      act(() => ref.current?.searchFor('the'));
      await settle();

      expect(listedForms()).toEqual(['there', 'the']);
    });

    describe('revealing the row', () => {
      const scrollIntoView = jest.fn();

      beforeEach(() => {
        // jsdom implements no scrollIntoView.
        Element.prototype.scrollIntoView = scrollIntoView;
      });

      afterEach(() => {
        Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
      });

      it("scrolls to the form's row where it ranks past the rows first mounted", async () => {
        // Each longer form occurs twice, so the searched form, which occurs once, ranks last.
        const outranked = makeVerseBook([
          {
            sid: 'GEN 1:1',
            text: Array.from(
              { length: INITIAL_FETCH_COUNT },
              (_unused, index) => `xw${index} xw${index}`,
            )
              .concat('xw')
              .join(' '),
          },
        ]);
        const ref = createRef<ConcordancePanelHandle>();
        await renderPanel({
          ref,
          book: outranked,
          scope: 'text',
          text: textOf({ books: [outranked] }),
        });

        act(() => ref.current?.searchFor('xw'));
        await settle();

        expect(scrollIntoView.mock.contexts).toContain(rowFor('xw'));
      });

      it('leaves the list where it is once the reader picks another form first', async () => {
        const ref = createRef<ConcordancePanelHandle>();
        await renderPanel({ ref, book: THERE_THE, text: textOf({ books: [THERE_THE] }) });

        act(() => ref.current?.searchFor('the'));
        // Focused at once, so that the pick lands before the reveal's lookup answers.
        act(() => rowFor('there').focus());
        await settle();

        expect(scrollIntoView).not.toHaveBeenCalled();
      });
    });

    it('clears the filters that would hide the form', async () => {
      const ref = await renderSearchable();
      await userEvent.click(screen.getByTestId('concordance-filters-button'));
      await userEvent.type(screen.getByTestId('concordance-filter-min'), '2');
      await settle();

      act(() => ref.current?.searchFor('the'));
      await settle();

      expect(listedForms()).toEqual(['there', 'the']);
    });
  });

  it('closes from its own close control', async () => {
    const onClose = jest.fn();
    await renderPanel({ onClose });

    await userEvent.click(screen.getByTestId('concordance-close'));

    expect(onClose).toHaveBeenCalled();
  });

  it('switches to the analysis catalog from its tab', async () => {
    const onShowCatalog = jest.fn();
    await renderPanel({ onShowCatalog });

    await userEvent.click(screen.getByTestId('side-panel-tab-catalog'));

    expect(onShowCatalog).toHaveBeenCalled();
  });

  describe('with a long list', () => {
    const MANY = makeVerseBook([
      {
        sid: 'GEN 1:1',
        text: Array.from({ length: 100 }, (_unused, index) => `w${index}`).join(' '),
      },
    ]);

    it('mounts only part of it', async () => {
      await renderPanel({ text: textOf({ books: [MANY] }) });

      const mounted = screen.getAllByTestId('concordance-row').length;
      expect(mounted).toBeGreaterThan(0);
      expect(mounted).toBeLessThan(100);
    });

    it('mounts more as the end of what is mounted comes into view', async () => {
      await renderPanel({ text: textOf({ books: [MANY] }) });
      const before = screen.getAllByTestId('concordance-row').length;

      act(() => {
        global.triggerIntersection(screen.getByTestId('concordance-rows-sentinel'), true);
      });
      await settle();

      expect(screen.getAllByTestId('concordance-row').length).toBeGreaterThan(before);
    });

    it('grows no further than a chunk past the rows that have arrived', async () => {
      await renderPanel({ text: textOf({ books: [MANY] }) });
      const before = screen.getAllByTestId('concordance-row').length;

      act(() => {
        global.triggerIntersection(screen.getByTestId('concordance-rows-sentinel'), true);
      });
      act(() => {
        global.triggerIntersection(screen.getByTestId('concordance-rows-sentinel'), true);
      });
      await settle();

      expect(screen.getAllByTestId('concordance-row')).toHaveLength(before * 2);
    });

    it('keeps a form picked past the first page when the view moves to another book', async () => {
      const options = { text: textOf({ books: [MANY] }), scope: 'text' as const };
      const { rerender } = await renderPanel(options);
      act(() => {
        global.triggerIntersection(screen.getByTestId('concordance-rows-sentinel'), true);
      });
      await settle();
      const rows = screen.getAllByTestId('concordance-row');
      // Then the last row mounted came from a later page.
      expect(rows.length).toBeGreaterThan(INITIAL_FETCH_COUNT);
      const picked = rows[rows.length - 1].dataset.form ?? '';
      await userEvent.click(within(rowFor(picked)).getByTestId('concordance-row-form'));

      rerender(panelTree({ ...options, currentRef: { book: 'EXO', chapterNum: 1, verseNum: 1 } }));
      await settle();

      expect(rowFor(picked)).toHaveAttribute('data-selected', 'true');
      expect(screen.getByTestId('concordance-detail-form')).toHaveTextContent(picked);
    });

    it('picks a form again once the scope comes back to it', async () => {
      const exodus = makeVerseBook([{ sid: 'EXO 1:1', text: 'names' }]);
      const options = { text: textOf({ books: [MANY, exodus] }) };
      const { rerender } = await renderPanel(options);
      await userEvent.click(within(rowFor('w1')).getByTestId('concordance-row-form'));
      await settle();
      rerender(panelTree({ ...options, currentRef: { book: 'EXO', chapterNum: 1, verseNum: 1 } }));
      await settle();
      expect(screen.getByTestId('concordance-detail-form')).toHaveTextContent('names');

      rerender(panelTree(options));
      await settle();

      expect(screen.getByTestId('concordance-detail-form')).toHaveTextContent('w1');
    });

    it('fetches a failed page again when the end of the list comes back into view', async () => {
      await renderPanel({ text: textOf({ books: [MANY] }) });
      const before = screen.getAllByTestId('concordance-row').length;
      failingOnce('interlinearizer.getConcordance');
      jest.spyOn(logger, 'warn').mockImplementation(() => {});
      act(() => {
        global.triggerIntersection(screen.getByTestId('concordance-rows-sentinel'), true);
      });
      await settle();
      expect(screen.getAllByTestId('concordance-row')).toHaveLength(before);

      act(() => {
        global.triggerIntersection(screen.getByTestId('concordance-rows-sentinel'), true);
      });
      await settle();

      expect(screen.getAllByTestId('concordance-row').length).toBeGreaterThan(before);
    });
  });
});
