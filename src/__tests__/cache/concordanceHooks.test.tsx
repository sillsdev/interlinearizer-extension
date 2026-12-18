/// <reference types="jest" />

import papi, { logger } from '@papi/frontend';
import type { SessionAnalysisChange } from 'interlinearizer';
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  mayAlterConcordance,
  useConcordanceOccurrences,
  useConcordanceRowOf,
  useConcordanceSections,
  useConcordanceView,
  useRetryTextRead,
  useTextReadStatus,
} from '../../cache/concordanceHooks';
import { settle } from '../components/analysis-provider';
import type {
  ConcordanceFilters,
  ConcordanceOrder,
  ConcordanceScope,
} from '../../utils/concordance';
import { BOOK, ref } from './session-source';
import { readText, relayChange, unreadText } from './fake-host';
import {
  changeNaming,
  failing,
  sessionIdOf,
  setLanguage,
  timesSent,
  wrapperOver,
} from './hook-sessions';

/** A change naming the concordance and `forms`, with any field of `fields` in place of its own. */
function changeTo(
  forms: string[],
  fields: Partial<SessionAnalysisChange> = {},
): SessionAnalysisChange {
  return { ...changeNaming('s', ['getConcordance']), forms, ...fields };
}

/** Relays {@link changeTo}'s change to the session that `command` was sent to. */
function relayTo(command: string, ...change: Parameters<typeof changeTo>): void {
  relayChange({ ...changeTo(...change), sessionId: sessionIdOf(command) });
}

describe('mayAlterConcordance', () => {
  const shown = new Set(['and']);

  it('holds for a change naming a shown form', () => {
    expect(mayAlterConcordance(changeTo(['and', 'light']), shown)).toBe(true);
  });

  it('fails for a change naming only forms not shown', () => {
    expect(mayAlterConcordance(changeTo(['light']), shown)).toBe(false);
  });

  it('holds for a change naming no forms', () => {
    expect(mayAlterConcordance(changeTo([]), shown)).toBe(true);
  });

  it('holds for a change naming a book whole', () => {
    expect(mayAlterConcordance(changeTo(['light'], { books: [{ bookId: 'GEN' }] }), shown)).toBe(
      true,
    );
  });

  it('fails for a change naming only ranges of a book', () => {
    const change = changeTo(['light'], {
      books: [{ bookId: 'GEN', ranges: [{ start: 0, end: 1 }] }],
    });

    expect(mayAlterConcordance(change, shown)).toBe(false);
  });

  it("holds for a change naming the text's read status", () => {
    const change = changeTo(['light'], { queries: ['getConcordance', 'getTextReadStatus'] });

    expect(mayAlterConcordance(change, shown)).toBe(true);
  });
});

/** Filters that narrow nothing. */
const NO_FILTERS: ConcordanceFilters = {};

/** The whole text, which no reference narrows. */
const WHOLE_TEXT: ConcordanceScope = { kind: 'text' };

/** The most frequent forms of the whole text first. */
const MOST_FREQUENT: ConcordanceOrder = { sort: 'occurrenceCount', scope: WHOLE_TEXT };

describe('useConcordanceView', () => {
  it('serves the first rows of the concordance within the scope', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));

    const { result } = renderHook(
      () => useConcordanceView(MOST_FREQUENT, undefined, NO_FILTERS, 1),
      {
        wrapper,
      },
    );

    await waitFor(() =>
      expect(result.current).toStrictEqual({
        total: 13,
        formCount: 13,
        bookCount: 1,
        rows: [
          {
            form: 'and',
            displayText: 'And',
            occurrenceCount: 3,
            occurrenceCountInScope: 3,
            analyzedCount: 0,
            status: 'unanalyzed',
          },
        ],
        retry: undefined,
        scope: WHOLE_TEXT,
      }),
    );
  });

  it('serves the rows in the order asked for', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));

    const { result } = renderHook(
      () =>
        useConcordanceView(
          { sort: 'form', reversed: true, scope: WHOLE_TEXT },
          undefined,
          NO_FILTERS,
          1,
        ),
      { wrapper },
    );

    await waitFor(() => expect(result.current?.rows.map((row) => row.form)).toEqual(['went']));
  });

  it('serves null while the text is still being read', async () => {
    const wrapper = await wrapperOver(unreadText());

    const { result } = renderHook(
      () => useConcordanceView(MOST_FREQUENT, undefined, NO_FILTERS, 1),
      {
        wrapper,
      },
    );
    await settle();

    expect(result.current).toBeNull();
  });

  it('serves the rows once a change reports the text read', async () => {
    let text = unreadText();
    const wrapper = await wrapperOver({
      status: () => text.status(),
      isFormInText: (form) => text.isFormInText(form),
      concordanceBooks: () => text.concordanceBooks?.(),
    });
    const { result } = renderHook(
      () => useConcordanceView(MOST_FREQUENT, undefined, NO_FILTERS, 1),
      {
        wrapper,
      },
    );
    await settle();

    text = readText([], [BOOK]);
    relayChange(changeNaming(sessionIdOf('interlinearizer.getConcordance'), ['getTextReadStatus']));
    await settle();

    expect(result.current?.total).toBe(13);
  });

  it('fetches again when a change names a form on the page', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));
    renderHook(() => useConcordanceView(MOST_FREQUENT, undefined, NO_FILTERS, 1), {
      wrapper,
    });
    await settle();
    const before = timesSent('interlinearizer.getConcordance');

    relayTo('interlinearizer.getConcordance', ['and']);
    await settle();

    expect(timesSent('interlinearizer.getConcordance')).toBe(before + 1);
  });

  it('skips a change that names only forms off the page', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));
    renderHook(() => useConcordanceView(MOST_FREQUENT, undefined, NO_FILTERS, 1), {
      wrapper,
    });
    await settle();
    const before = timesSent('interlinearizer.getConcordance');

    relayTo('interlinearizer.getConcordance', ['journey']);
    await settle();

    expect(timesSent('interlinearizer.getConcordance')).toBe(before);
  });

  it('serves only the rows that the filters keep', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));

    const { result } = renderHook(
      () => useConcordanceView(MOST_FREQUENT, undefined, { minOccurrences: 3 }, 40),
      { wrapper },
    );

    await waitFor(() => expect(result.current?.rows.map((row) => row.form)).toEqual(['and']));
    expect(result.current?.total).toBe(1);
    expect(result.current?.formCount).toBe(13);
  });

  it('fetches again under a status filter when a change names only forms off the page', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));
    renderHook(() => useConcordanceView(MOST_FREQUENT, undefined, { statuses: ['analyzed'] }, 1), {
      wrapper,
    });
    await settle();
    const before = timesSent('interlinearizer.getConcordance');

    relayTo('interlinearizer.getConcordance', ['jacob']);
    await settle();

    expect(timesSent('interlinearizer.getConcordance')).toBe(before + 1);
  });

  it('serves only the rows that the search matches', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));

    const { result } = renderHook(
      () => useConcordanceView(MOST_FREQUENT, { text: 'we', field: 'surfaceForm' }, NO_FILTERS, 40),
      { wrapper },
    );

    await waitFor(() =>
      expect(result.current?.rows.map((row) => row.form)).toEqual(['well', 'went']),
    );
    expect(result.current?.total).toBe(2);
  });

  it('fetches again under a gloss search when a change names only forms off the page', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));
    renderHook(
      () => useConcordanceView(MOST_FREQUENT, { text: 'j', field: 'gloss' }, NO_FILTERS, 1),
      { wrapper },
    );
    await settle();
    const before = timesSent('interlinearizer.getConcordance');

    relayTo('interlinearizer.getConcordance', ['journey']);
    await settle();

    expect(timesSent('interlinearizer.getConcordance')).toBe(before + 1);
  });

  it('fetches again when a change to the session names the concordance but no forms', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));
    renderHook(() => useConcordanceView(MOST_FREQUENT, undefined, NO_FILTERS, 1), {
      wrapper,
    });
    await settle();
    const before = timesSent('interlinearizer.getConcordance');

    relayChange(changeNaming(sessionIdOf('interlinearizer.getConcordance'), ['getConcordance']));
    await settle();

    expect(timesSent('interlinearizer.getConcordance')).toBe(before + 1);
  });

  it('keeps the last rows when a fetch fails', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));
    const { result } = renderHook(
      () => useConcordanceView(MOST_FREQUENT, undefined, NO_FILTERS, 1),
      {
        wrapper,
      },
    );
    await settle();
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    jest.mocked(papi.commands.sendCommand).mockRejectedValueOnce(new Error('offline'));

    relayChange(changeNaming(sessionIdOf('interlinearizer.getConcordance'), ['getConcordance']));
    await settle();

    expect(result.current?.total).toBe(13);
    expect(warn).toHaveBeenCalledWith(
      'Interlinearizer: could not fetch the concordance',
      expect.any(Error),
    );
  });

  it('offers a retry after a failed fetch that fetches the page again', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));
    const { result } = renderHook(
      () => useConcordanceView(MOST_FREQUENT, undefined, NO_FILTERS, 1),
      {
        wrapper,
      },
    );
    await settle();
    jest.spyOn(logger, 'warn').mockImplementation(() => {});
    jest.mocked(papi.commands.sendCommand).mockRejectedValueOnce(new Error('offline'));
    relayChange(changeNaming(sessionIdOf('interlinearizer.getConcordance'), ['getConcordance']));
    await settle();
    const before = timesSent('interlinearizer.getConcordance');

    act(() => result.current?.retry?.());
    await settle();

    expect(timesSent('interlinearizer.getConcordance')).toBe(before + 1);
    expect(result.current?.retry).toBeUndefined();
  });
});

describe('useConcordanceOccurrences', () => {
  it("serves the first occurrences of a form, glossed in the session's language, with no retry", async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));

    const { result } = renderHook(() => useConcordanceOccurrences('journey', WHOLE_TEXT, 1), {
      wrapper,
    });

    await waitFor(() =>
      expect(result.current).toStrictEqual({
        detail: {
          total: 1,
          tallies: [{ analysisId: 'ta-journey', gloss: 'trip', count: 1 }],
          occurrences: [
            {
              tokenRef: ref('journey'),
              book: 'GEN',
              chapter: 29,
              verse: 1,
              section: 0,
              segment: 'GEN 29:1',
              position: 5,
              surfaceText: 'journey',
              contextText: 'Then Jacob went on his journey',
              charStart: 23,
              charEnd: 30,
              analysisId: 'ta-journey',
            },
          ],
        },
        retry: undefined,
      }),
    );
  });

  it('fetches again when retried after a failure', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));
    jest.mocked(papi.commands.sendCommand).mockRejectedValueOnce(new Error('offline'));
    const { result } = renderHook(() => useConcordanceOccurrences('journey', WHOLE_TEXT, 1), {
      wrapper,
    });
    await waitFor(() => expect(result.current.retry).toBeDefined());

    act(() => result.current.retry?.());

    await waitFor(() => expect(result.current.detail?.total).toBe(1));
    expect(result.current.retry).toBeUndefined();
  });

  it('fetches nothing while no form is given', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));

    const { result } = renderHook(() => useConcordanceOccurrences(undefined, WHOLE_TEXT, 1), {
      wrapper,
    });
    await settle();

    expect(result.current.detail).toBeUndefined();
    expect(timesSent('interlinearizer.getConcordance')).toBe(0);
  });

  it('glosses the tallies in the language that the session switches to', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));
    const { result } = renderHook(() => useConcordanceOccurrences('journey', WHOLE_TEXT, 1), {
      wrapper,
    });
    await waitFor(() => expect(result.current.detail?.tallies[0].gloss).toBe('trip'));

    await setLanguage('interlinearizer.getConcordance', 'fr');

    await waitFor(() => expect(result.current.detail?.tallies[0].gloss).toBe(''));
  });

  it('fetches again when a change names the form', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));
    renderHook(() => useConcordanceOccurrences('journey', WHOLE_TEXT, 1), { wrapper });
    await settle();
    const before = timesSent('interlinearizer.getConcordance');

    relayTo('interlinearizer.getConcordance', ['journey']);
    await settle();

    expect(timesSent('interlinearizer.getConcordance')).toBe(before + 1);
  });

  it('skips a change that names only other forms', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));
    renderHook(() => useConcordanceOccurrences('journey', WHOLE_TEXT, 1), { wrapper });
    await settle();
    const before = timesSent('interlinearizer.getConcordance');

    relayTo('interlinearizer.getConcordance', ['and']);
    await settle();

    expect(timesSent('interlinearizer.getConcordance')).toBe(before);
  });

  it('keeps the last occurrences, offering a retry, when a fetch fails', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));
    const { result } = renderHook(() => useConcordanceOccurrences('journey', WHOLE_TEXT, 1), {
      wrapper,
    });
    await settle();
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    jest.mocked(papi.commands.sendCommand).mockRejectedValueOnce(new Error('offline'));

    relayChange(changeNaming(sessionIdOf('interlinearizer.getConcordance'), ['getConcordance']));
    await settle();

    expect(result.current.detail?.total).toBe(1);
    expect(result.current.retry).toBeInstanceOf(Function);
    expect(warn).toHaveBeenCalledWith(
      "Interlinearizer: could not fetch a form's occurrences",
      expect.any(Error),
    );
  });
});

describe('useConcordanceRowOf', () => {
  it("serves a form's row, counted within the scope and placed in the order it names", async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));

    const { result } = renderHook(
      () =>
        useConcordanceRowOf(
          'jacob',
          { sort: 'form', scope: { kind: 'segment', book: 'GEN', segment: 'GEN 29:4' } },
          undefined,
          {},
          true,
        ),
      { wrapper },
    );

    await waitFor(() =>
      expect(result.current).toStrictEqual({
        row: {
          form: 'jacob',
          displayText: 'Jacob',
          occurrenceCount: 2,
          occurrenceCountInScope: 1,
          analyzedCount: 0,
          status: 'unanalyzed',
        },
        isAbsent: false,
        index: 1,
        retry: undefined,
      }),
    );
  });

  it('reports a form that the text lacks as absent', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));

    const { result } = renderHook(
      () => useConcordanceRowOf('light', MOST_FREQUENT, undefined, {}, false),
      {
        wrapper,
      },
    );

    await waitFor(() =>
      expect(result.current).toStrictEqual({
        row: undefined,
        isAbsent: true,
        index: undefined,
        retry: undefined,
      }),
    );
  });

  it('reports a form that the search rejects as absent', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));

    const { result } = renderHook(
      () =>
        useConcordanceRowOf(
          'jacob',
          MOST_FREQUENT,
          { text: 'well', field: 'surfaceForm' },
          NO_FILTERS,
          false,
        ),
      { wrapper },
    );

    await waitFor(() =>
      expect(result.current).toStrictEqual({
        row: undefined,
        isAbsent: true,
        index: undefined,
        retry: undefined,
      }),
    );
  });

  it('reports a form that the filters reject as absent', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));

    const { result } = renderHook(
      () =>
        useConcordanceRowOf(
          'jacob',
          { sort: 'occurrenceCount', scope: { kind: 'segment', book: 'GEN', segment: 'GEN 29:4' } },
          undefined,
          { minOccurrences: 2 },
          true,
        ),
      { wrapper },
    );

    await waitFor(() =>
      expect(result.current).toStrictEqual({
        row: undefined,
        isAbsent: true,
        index: undefined,
        retry: undefined,
      }),
    );
  });

  it('reports no form as absent while the text is still being read', async () => {
    const wrapper = await wrapperOver(unreadText());

    const { result } = renderHook(
      () => useConcordanceRowOf('light', MOST_FREQUENT, undefined, {}, false),
      {
        wrapper,
      },
    );
    await settle();

    expect(timesSent('interlinearizer.getConcordance')).toBe(1);
    expect(result.current).toStrictEqual({
      row: undefined,
      isAbsent: false,
      index: undefined,
      retry: undefined,
    });
  });

  it('reports a failed fetch as not absent, with a retry', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));
    jest.mocked(papi.commands.sendCommand).mockRejectedValueOnce(new Error('offline'));

    const { result } = renderHook(
      () => useConcordanceRowOf('jacob', MOST_FREQUENT, undefined, {}, false),
      {
        wrapper,
      },
    );

    await waitFor(() =>
      expect(result.current).toStrictEqual({
        row: undefined,
        isAbsent: false,
        index: undefined,
        retry: expect.any(Function),
      }),
    );
  });

  it('fetches the row again when retried after a failure', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));
    jest.mocked(papi.commands.sendCommand).mockRejectedValueOnce(new Error('offline'));
    const { result } = renderHook(
      () => useConcordanceRowOf('jacob', MOST_FREQUENT, undefined, {}, false),
      {
        wrapper,
      },
    );
    await waitFor(() => expect(result.current.retry).toBeDefined());

    act(() => result.current.retry?.());

    await waitFor(() => expect(result.current.row?.form).toBe('jacob'));
    expect(result.current.retry).toBeUndefined();
  });

  it('fetches nothing while no form is given', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));

    renderHook(() => useConcordanceRowOf(undefined, MOST_FREQUENT, undefined, {}, false), {
      wrapper,
    });
    await settle();

    expect(timesSent('interlinearizer.getConcordance')).toBe(0);
  });

  it('fetches again when a change names the form', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));
    renderHook(() => useConcordanceRowOf('jacob', MOST_FREQUENT, undefined, {}, false), {
      wrapper,
    });
    await settle();
    const before = timesSent('interlinearizer.getConcordance');

    relayTo('interlinearizer.getConcordance', ['jacob']);
    await settle();

    expect(timesSent('interlinearizer.getConcordance')).toBe(before + 1);
  });

  it('skips a change that names only other forms', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));
    renderHook(() => useConcordanceRowOf('jacob', MOST_FREQUENT, undefined, {}, true), {
      wrapper,
    });
    await settle();
    const before = timesSent('interlinearizer.getConcordance');

    relayTo('interlinearizer.getConcordance', ['and']);
    await settle();

    expect(timesSent('interlinearizer.getConcordance')).toBe(before);
  });

  it('serves no place unless asked for one', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));

    const { result } = renderHook(
      () => useConcordanceRowOf('jacob', MOST_FREQUENT, undefined, {}, false),
      { wrapper },
    );

    await waitFor(() => expect(result.current.row?.form).toBe('jacob'));
    expect(result.current.index).toBeUndefined();
  });

  it('fetches again when the order changes while the place is asked for', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));
    const { rerender } = renderHook(
      ({ reversed }) =>
        useConcordanceRowOf('jacob', { ...MOST_FREQUENT, reversed }, undefined, {}, true),
      { wrapper, initialProps: { reversed: false } },
    );
    await settle();
    const before = timesSent('interlinearizer.getConcordance');

    rerender({ reversed: true });
    await settle();

    expect(timesSent('interlinearizer.getConcordance')).toBe(before + 1);
  });

  it('fetches nothing again when the order changes while no place is asked for', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));
    const { rerender } = renderHook(
      ({ reversed }) =>
        useConcordanceRowOf('jacob', { ...MOST_FREQUENT, reversed }, undefined, {}, false),
      { wrapper, initialProps: { reversed: false } },
    );
    await settle();
    const before = timesSent('interlinearizer.getConcordance');

    rerender({ reversed: true });
    await settle();

    expect(timesSent('interlinearizer.getConcordance')).toBe(before);
  });

  it('fetches again under a status filter when a change names only other forms, while the place is asked for', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));
    renderHook(
      () =>
        useConcordanceRowOf('jacob', MOST_FREQUENT, undefined, { statuses: ['unanalyzed'] }, true),
      { wrapper },
    );
    await settle();
    const before = timesSent('interlinearizer.getConcordance');

    relayTo('interlinearizer.getConcordance', ['and']);
    await settle();

    expect(timesSent('interlinearizer.getConcordance')).toBe(before + 1);
  });

  it('fetches again under a gloss search when a change names only other forms, while the place is asked for', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));
    renderHook(
      () => useConcordanceRowOf('jacob', MOST_FREQUENT, { text: 'j', field: 'gloss' }, {}, true),
      { wrapper },
    );
    await settle();
    const before = timesSent('interlinearizer.getConcordance');

    relayTo('interlinearizer.getConcordance', ['and']);
    await settle();

    expect(timesSent('interlinearizer.getConcordance')).toBe(before + 1);
  });

  it('skips a change that names only other forms under a status filter while no place is asked for', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));
    renderHook(
      () =>
        useConcordanceRowOf('jacob', MOST_FREQUENT, undefined, { statuses: ['unanalyzed'] }, false),
      { wrapper },
    );
    await settle();
    const before = timesSent('interlinearizer.getConcordance');

    relayTo('interlinearizer.getConcordance', ['and']);
    await settle();

    expect(timesSent('interlinearizer.getConcordance')).toBe(before);
  });
});

describe('useConcordanceSections', () => {
  it("serves the book's sections", async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));

    const { result } = renderHook(() => useConcordanceSections('GEN'), { wrapper });

    await waitFor(() =>
      expect(result.current).toStrictEqual([
        { start: { chapter: 29, verse: 1 }, end: { chapter: 29, verse: 4 } },
      ]),
    );
  });

  it('serves null while the text is still being read', async () => {
    const wrapper = await wrapperOver(unreadText());

    const { result } = renderHook(() => useConcordanceSections('GEN'), { wrapper });
    await settle();

    expect(result.current).toBeNull();
  });

  it('fetches again when a change names a book whole', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));
    renderHook(() => useConcordanceSections('GEN'), { wrapper });
    await settle();
    const before = timesSent('interlinearizer.getConcordance');

    relayTo('interlinearizer.getConcordance', ['light'], { books: [{ bookId: 'GEN' }] });
    await settle();

    expect(timesSent('interlinearizer.getConcordance')).toBe(before + 1);
  });

  it("fetches again when a change names the text's read status", async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));
    renderHook(() => useConcordanceSections('GEN'), { wrapper });
    await settle();
    const before = timesSent('interlinearizer.getConcordance');

    relayChange(changeNaming(sessionIdOf('interlinearizer.getConcordance'), ['getTextReadStatus']));
    await settle();

    expect(timesSent('interlinearizer.getConcordance')).toBe(before + 1);
  });

  it('skips a change that names only ranges of a book', async () => {
    const wrapper = await wrapperOver(readText([], [BOOK]));
    renderHook(() => useConcordanceSections('GEN'), { wrapper });
    await settle();
    const before = timesSent('interlinearizer.getConcordance');

    relayTo('interlinearizer.getConcordance', ['and'], {
      books: [{ bookId: 'GEN', ranges: [{ start: 0, end: 1 }] }],
    });
    await settle();

    expect(timesSent('interlinearizer.getConcordance')).toBe(before);
  });
});

describe('useTextReadStatus', () => {
  it('asks nothing until the text is wanted', async () => {
    const wrapper = await wrapperOver();

    const { result } = renderHook(() => useTextReadStatus(false), { wrapper });
    await settle();

    expect(result.current).toBeUndefined();
    expect(timesSent('interlinearizer.getTextReadStatus')).toBe(0);
  });

  it('reports how far the read has got once the text is wanted', async () => {
    const wrapper = await wrapperOver();

    const { result } = renderHook(() => useTextReadStatus(true), { wrapper });

    await waitFor(() =>
      expect(result.current).toStrictEqual({ booksAttempted: 1, bookCount: 1, failedBookIds: [] }),
    );
  });

  it('asks again when a change to the session names the read status', async () => {
    const wrapper = await wrapperOver();
    renderHook(() => useTextReadStatus(true), { wrapper });
    await settle();

    relayChange(
      changeNaming(sessionIdOf('interlinearizer.getTextReadStatus'), ['getTextReadStatus']),
    );
    await settle();

    expect(timesSent('interlinearizer.getTextReadStatus')).toBe(2);
  });

  it('reports an error when the read could not start', async () => {
    const wrapper = await wrapperOver();
    failing('interlinearizer.getTextReadStatus');

    const { result } = renderHook(() => useTextReadStatus(true), { wrapper });

    await waitFor(() => expect(result.current).toBe('error'));
  });
});

describe('useRetryTextRead', () => {
  it("asks the session to read its text's failed books again", async () => {
    const retry = jest.fn();
    const wrapper = await wrapperOver({ ...readText([]), retry });
    const { result } = renderHook(() => useRetryTextRead(), { wrapper });

    result.current();
    await settle();

    expect(retry).toHaveBeenCalled();
  });

  it('logs a retry that the session refuses', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const wrapper = await wrapperOver();
    failing('interlinearizer.retryTextRead');
    const { result } = renderHook(() => useRetryTextRead(), { wrapper });

    result.current();
    await settle();

    expect(warn).toHaveBeenCalledWith(
      "Interlinearizer: could not read the session's text again",
      expect.any(Error),
    );
  });
});
