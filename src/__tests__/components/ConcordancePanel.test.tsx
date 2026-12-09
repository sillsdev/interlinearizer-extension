/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import type { SerializedVerseRef } from '@sillsdev/scripture';
import { logger } from '@papi/frontend';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Book, TextAnalysis } from 'interlinearizer';
import { useEffect, type ReactNode } from 'react';
import { useGlossDispatch } from '../../components/AnalysisStore';
import ConcordancePanel, { CONCORDANCE_PANEL_STRING_KEYS } from '../../components/ConcordancePanel';
import { InterlinearNavProvider, useInterlinearNav } from '../../components/InterlinearNavContext';
import { emptyAnalysis } from '../../types/empty-factories';
import type { TextReadStatus } from '../../types/text-read-status';
import { indexBook } from '../../utils/concordance';
import { relayChange, type FakeText } from '../cache/fake-host';
import { changeNaming, failingOnce, sessionIdOf } from '../cache/hook-sessions';
import { renderWithAnalysis, settle } from './analysis-provider';
import {
  defaultScrRef,
  FIXTURE_STAMPS,
  makeScrollGroupHook,
  makeTokenLink,
  makeVerseBook,
} from '../test-helpers';

// What the reading status shows is its own concern; these cover only when the panel shows it.
jest.mock('../../components/TextReadingStatus');

/** The token the last focus request named, as claimed by {@link FocusRequestProbe}. */
let claimedFocusRequest: string | undefined;

/** Claims any focus request the panel raised for `bookCode`, standing in for the view. */
function FocusRequestProbe({ bookCode }: Readonly<{ bookCode: string }>) {
  const { consumeFocusRequest, focusRequestCount } = useInterlinearNav();
  useEffect(() => {
    claimedFocusRequest = consumeFocusRequest(bookCode);
  }, [bookCode, consumeFocusRequest, focusRequestCount]);
  return undefined;
}

/** Edits a token's gloss in the store the panel reads, standing in for the view beside it. */
let editGloss: (tokenRef: string, surfaceText: string, value: string) => void = () => {};

/** Publishes {@link editGloss}. */
function GlossEditProbe() {
  editGloss = useGlossDispatch();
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
 * The panel's strings as their own keys, except a `{book}` template for the per-book count and any
 * `overrides`.
 */
function panelStrings(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    ...Object.fromEntries(CONCORDANCE_PANEL_STRING_KEYS.map((k) => [k, k])),
    '%interlinearizer_concordance_occurrenceCountInBook%': 'in {book}',
    ...overrides,
  };
}

const PANEL_STRINGS = panelStrings();

type PanelOptions = Partial<{
  /** The source text the host reads, {@link textOf}'s default by default. */
  text: FakeText;
  analysis: TextAnalysis;
  currentBook: string;
  currentBookName: string;
  localizedStrings: Record<string, string>;
  onClose: () => void;
  onShowCatalog: () => void;
  setScrRef: (ref: SerializedVerseRef) => void;
  /** Rendered inside the providers beside the panel, e.g. a probe writing to the store. */
  beside: ReactNode;
}>;

/** The panel inside a real navigation provider, for {@link renderPanel} to seed an analysis under. */
function panelTree(options: PanelOptions = {}) {
  return (
    <InterlinearNavProvider
      useWebViewScrollGroupScrRef={makeScrollGroupHook(defaultScrRef, options.setScrRef)}
    >
      <>
        <FocusRequestProbe bookCode="EXO" />
        {options.beside}
        <ConcordancePanel
          currentBook={options.currentBook ?? 'GEN'}
          currentBookName={options.currentBookName ?? 'Genesis'}
          localizedStrings={options.localizedStrings ?? PANEL_STRINGS}
          onClose={options.onClose ?? (() => {})}
          onShowCatalog={options.onShowCatalog ?? (() => {})}
          sourceLanguageTag="en"
        />
      </>
    </InterlinearNavProvider>
  );
}

/**
 * Renders the panel over `options.analysis`, an empty analysis by default, once it has the host's
 * answers.
 */
async function renderPanel(options: PanelOptions = {}) {
  const rendered = await renderWithAnalysis(panelTree(options), {
    analysis: options.analysis ?? emptyAnalysis(),
    book: GENESIS,
    text: options.text ?? textOf(),
  });
  await rendered.settle();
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

  it('lists every form of the text, most frequent first', async () => {
    await renderPanel();

    expect(screen.getAllByTestId('concordance-row').map((r) => r.dataset.form)).toEqual([
      'light',
      'be',
      'had',
      'let',
      'there',
    ]);
  });

  it('shows the list as sorted by its total, most frequent first', async () => {
    await renderPanel();

    expect(
      screen.getByRole('columnheader', { name: '%interlinearizer_concordance_column_total%' }),
    ).toHaveAttribute('aria-sort', 'descending');
  });

  it('sorts by form, ascending, when the form header is clicked', async () => {
    await renderPanel();

    await userEvent.click(screen.getByTestId('concordance-sort-column-form'));
    await settle();

    expect(screen.getAllByTestId('concordance-row').map((r) => r.dataset.form)).toEqual([
      'be',
      'had',
      'let',
      'light',
      'there',
    ]);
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

  it('applies a failed re-sort once it is tried again', async () => {
    await renderPanel();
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
    await renderPanel();

    await userEvent.click(screen.getByTestId('concordance-sort-column-form'));
    await settle();
    await userEvent.click(screen.getByTestId('concordance-sort-column-form'));
    await settle();

    expect(screen.getAllByTestId('concordance-row').map((r) => r.dataset.form)).toEqual([
      'there',
      'light',
      'let',
      'had',
      'be',
    ]);
    expect(
      screen.getByRole('columnheader', { name: '%interlinearizer_concordance_column_word%' }),
    ).toHaveAttribute('aria-sort', 'descending');
  });

  it("sorts by the current book's counts, most frequent first", async () => {
    await renderPanel({ currentBook: 'EXO', currentBookName: 'Exodus' });

    await userEvent.click(screen.getByTestId('concordance-sort-column-occurrenceCountInBook'));
    await settle();

    expect(screen.getAllByTestId('concordance-row').map((r) => r.dataset.form)).toEqual([
      'had',
      'light',
      'be',
      'let',
      'there',
    ]);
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

  it('counts each form in the current book, naming the book', async () => {
    await renderPanel({ currentBook: 'EXO', currentBookName: 'Exodus' });

    expect(within(rowFor('let')).getByTestId('concordance-row-count-in-book')).toHaveTextContent(
      '0',
    );
    expect(
      screen.getByTestId('concordance-sort-column-occurrenceCountInBook'),
    ).toHaveAccessibleName('in Exodus');
  });

  it('reads a form as analyzed where its occurrences carry approved analyses', async () => {
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'a1', surfaceText: 'light' }],
      tokenAnalysisLinks: [makeTokenLink('a1', 'GEN 1:3:13', { surfaceText: 'light' })],
    };
    await renderPanel({ analysis });

    expect(within(rowFor('light')).getByTestId('concordance-status')).toHaveAttribute(
      'data-status',
      'partlyAnalyzed',
    );
  });

  it('follows a gloss approved beside the panel', async () => {
    await renderPanel({ beside: <GlossEditProbe /> });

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
      await renderPanel({ setScrRef });

      await clickOccurrence('light', 'EXO 10:23:4');

      expect(setScrRef).toHaveBeenCalledWith(
        expect.objectContaining({ book: 'EXO', chapterNum: 10, verseNum: 23 }),
      );
    });

    it('asks for the occurrence itself to be focused', async () => {
      await renderPanel();

      await clickOccurrence('light', 'EXO 10:23:4');

      expect(claimedFocusRequest).toBe('EXO 10:23:4');
    });

    it('keeps the row the jump came from picked', async () => {
      await renderPanel();

      await clickOccurrence('had', 'EXO 10:23:0');
      await settle();

      expect(rowFor('had')).toHaveAttribute('data-selected', 'true');
      expect(screen.getByTestId('concordance-detail-form')).toHaveTextContent('had');
    });
  });

  it('shows the detail of the form picked last', async () => {
    await renderPanel();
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
    await renderPanel({ text: { ...textOf(), concordanceBooks: () => books.map(indexBook) } });
    await userEvent.click(within(rowFor('had')).getByTestId('concordance-row-form'));

    books = [GENESIS];
    act(() =>
      relayChange(changeNaming(sessionIdOf('interlinearizer.getConcordance'), ['getConcordance'])),
    );
    await settle();

    expect(screen.getAllByTestId('concordance-row').map((row) => row.dataset.form)).not.toContain(
      'had',
    );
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
      const options = { text: textOf({ books: [MANY] }) };
      const { rerender } = await renderPanel(options);
      for (let grown = 0; grown < 3; grown += 1) {
        act(() => {
          global.triggerIntersection(screen.getByTestId('concordance-rows-sentinel'), true);
        });
        // eslint-disable-next-line no-await-in-loop
        await settle();
      }
      const rows = screen.getAllByTestId('concordance-row');
      // The size of the panel's first fetch, so the last row mounted came from a later page.
      expect(rows.length).toBeGreaterThan(40);
      const picked = rows[rows.length - 1].dataset.form ?? '';
      await userEvent.click(within(rowFor(picked)).getByTestId('concordance-row-form'));

      rerender(panelTree({ ...options, currentBook: 'EXO', currentBookName: 'Exodus' }));
      await settle();

      expect(rowFor(picked)).toHaveAttribute('data-selected', 'true');
      expect(screen.getByTestId('concordance-detail-form')).toHaveTextContent(picked);
    });

    it('keeps a picked form that the per-book sort ranks past the rows fetched in another book', async () => {
      // More than the panel's first fetch, so that every Genesis form ranks past it in Exodus.
      const exodusWords = Array.from({ length: 50 }, (_unused, index) => `x${index}`);
      const manyInExodus = makeVerseBook([{ sid: 'EXO 1:1', text: exodusWords.join(' ') }]);
      const options = {
        text: textOf({ books: [MANY, manyInExodus] }),
        localizedStrings: panelStrings({
          '%interlinearizer_concordance_detailCounts%': '{inBook} in {book}',
        }),
      };
      const { rerender } = await renderPanel(options);
      await userEvent.click(screen.getByTestId('concordance-sort-column-occurrenceCountInBook'));
      await settle();
      const picked = 'w1';
      await userEvent.click(within(rowFor(picked)).getByTestId('concordance-row-form'));
      await settle();

      rerender(panelTree({ ...options, currentBook: 'EXO', currentBookName: 'Exodus' }));
      await settle();

      expect(listedForms()).not.toContain(picked);
      expect(screen.getByTestId('concordance-detail-form')).toHaveTextContent(picked);
      expect(screen.getByTestId('concordance-detail-counts')).toHaveTextContent('0 in Exodus');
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
