/// <reference types="jest" />

import papi, { logger } from '@papi/frontend';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useMemo } from 'react';
import {
  fetchCatalogPositions,
  useCatalogPlaces,
  useCatalogPositions,
  useCatalogRowOf,
  useCatalogRowsByIds,
  useCatalogView,
  useDeletionPreview,
  useHomographRows,
  useSelectionSummary,
} from '../../cache/catalogHooks';
import { CATALOG_FIRST_PLACES } from '../../services/catalogPages';
import { settle } from '../components/analysis-provider';
import { relayChange } from './fake-host';
import {
  changeNaming,
  failing,
  failingOnce,
  holding,
  sessionIdOf,
  setLanguage,
  timesSent,
  wrapperOver,
} from './hook-sessions';

const REQUEST = {
  currentBook: 'GEN',
  search: '',
  sort: 'surfaceText' as const,
  filters: {},
  sourceLanguageTag: 'en',
};

describe('useCatalogView', () => {
  it("serves a page of the session's catalog, each row's books as a set", async () => {
    const wrapper = await wrapperOver();

    const { result } = renderHook(() => useCatalogView(REQUEST, 10), { wrapper });
    await settle();

    expect(result.current.view?.rows.map((row) => [row.analysisId, row.books])).toStrictEqual([
      ['ta-journey', new Set(['GEN'])],
    ]);
  });

  it('fetches again when a change to the session names the catalog', async () => {
    const wrapper = await wrapperOver();
    renderHook(() => useCatalogView(REQUEST, 10), { wrapper });
    await settle();
    const before = timesSent('interlinearizer.getCatalogRows');

    relayChange(changeNaming(sessionIdOf('interlinearizer.getCatalogRows'), ['getCatalogRows']));
    await settle();

    expect(timesSent('interlinearizer.getCatalogRows')).toBe(before + 1);
  });

  it('fetches nothing for a change naming another query', async () => {
    const wrapper = await wrapperOver();
    renderHook(() => useCatalogView(REQUEST, 10), { wrapper });
    await settle();
    const before = timesSent('interlinearizer.getCatalogRows');

    relayChange(changeNaming(sessionIdOf('interlinearizer.getCatalogRows'), ['getConcordance']));
    await settle();

    expect(timesSent('interlinearizer.getCatalogRows')).toBe(before);
  });

  it("fetches nothing for a change to another session's catalog", async () => {
    const wrapper = await wrapperOver();
    renderHook(() => useCatalogView(REQUEST, 10), { wrapper });
    await settle();
    const before = timesSent('interlinearizer.getCatalogRows');

    relayChange(changeNaming('another-session', ['getCatalogRows']));
    await settle();

    expect(timesSent('interlinearizer.getCatalogRows')).toBe(before);
  });

  it('keeps the page of the latest request, not one it superseded', async () => {
    const wrapper = await wrapperOver();
    const { result, rerender } = renderHook(
      ({ search }: Readonly<{ search: string }>) =>
        useCatalogView(
          useMemo(() => ({ ...REQUEST, search }), [search]),
          10,
        ),
      { wrapper, initialProps: { search: '' } },
    );

    rerender({ search: 'nothing matches this' });
    await settle();

    expect(result.current.view?.keptCount).toBe(0);
  });

  it('keeps the last page on screen while the next request is fetched', async () => {
    const wrapper = await wrapperOver();
    const { result, rerender } = renderHook(
      ({ search }: Readonly<{ search: string }>) =>
        useCatalogView(
          useMemo(() => ({ ...REQUEST, search }), [search]),
          10,
        ),
      { wrapper, initialProps: { search: '' } },
    );
    await settle();

    rerender({ search: 'nothing matches this' });
    const shown = result.current.view?.rows.map((row) => row.analysisId);
    await settle();

    expect(shown).toStrictEqual(['ta-journey']);
  });

  describe('the current view', () => {
    /** Renders the hook over `REQUEST` with its search a prop, its first page arrived. */
    async function renderSearchable() {
      const wrapper = await wrapperOver();
      const rendered = renderHook(
        ({ search }: Readonly<{ search: string }>) =>
          useCatalogView(
            useMemo(() => ({ ...REQUEST, search }), [search]),
            10,
          ),
        { wrapper, initialProps: { search: '' } },
      );
      await settle();
      return rendered;
    }

    it('is the page once it answers the request', async () => {
      const wrapper = await wrapperOver();

      const { result } = renderHook(() => useCatalogView(REQUEST, 10), { wrapper });
      await settle();

      expect(result.current.currentView?.rows.map((row) => row.analysisId)).toStrictEqual([
        'ta-journey',
      ]);
      expect(result.current.currentView).toBe(result.current.view);
    });

    it('is undefined while the last page stays for the next request', async () => {
      const { result, rerender } = await renderSearchable();

      rerender({ search: 'nothing matches this' });
      const { view, currentView } = result.current;
      await settle();

      expect(view?.rows.map((row) => row.analysisId)).toStrictEqual(['ta-journey']);
      expect(currentView).toBeUndefined();
    });

    it('is undefined while the last page stays after a failed fetch', async () => {
      const { result, rerender } = await renderSearchable();
      failing('interlinearizer.getCatalogRows');

      rerender({ search: 'nothing matches this' });
      await settle();

      expect(result.current.view?.rows.map((row) => row.analysisId)).toStrictEqual(['ta-journey']);
      expect(result.current.currentView).toBeUndefined();
    });
  });

  it('logs a page that could not be fetched', async () => {
    const wrapper = await wrapperOver();
    failing('interlinearizer.getCatalogRows');

    renderHook(() => useCatalogView(REQUEST, 10), { wrapper });
    await settle();

    expect(logger.warn).toHaveBeenCalledWith(
      'Interlinearizer: could not fetch the catalog',
      expect.any(Error),
    );
  });

  it('offers a retry when the first page could not be fetched', async () => {
    const wrapper = await wrapperOver();
    failing('interlinearizer.getCatalogRows');

    const { result } = renderHook(() => useCatalogView(REQUEST, 10), { wrapper });
    await settle();

    expect(result.current.view).toBeUndefined();
    expect(result.current.retry).toBeInstanceOf(Function);
  });

  it('keeps the same retry while a retry of the page fails', async () => {
    const wrapper = await wrapperOver();
    failing('interlinearizer.getCatalogRows');
    const retries: unknown[] = [];
    const { result } = renderHook(
      () => {
        const fetched = useCatalogView(REQUEST, 10);
        retries.push(fetched.retry);
        return fetched;
      },
      { wrapper },
    );
    await settle();
    const { retry } = result.current;
    const failedAt = retries.length;

    await act(async () => retry?.());
    await settle();

    expect(timesSent('interlinearizer.getCatalogRows')).toBe(2);
    expect(retries.slice(failedAt).every((each) => each === retry)).toBe(true);
  });

  it('keeps the last page when fetching it again fails', async () => {
    const wrapper = await wrapperOver();
    const { result } = renderHook(() => useCatalogView(REQUEST, 10), { wrapper });
    await waitFor(() => expect(result.current.view?.keptCount).toBe(1));
    failing('interlinearizer.getCatalogRows');

    relayChange(changeNaming(sessionIdOf('interlinearizer.getCatalogRows'), ['getCatalogRows']));
    await settle();

    expect(result.current.view?.rows.map((row) => row.analysisId)).toStrictEqual(['ta-journey']);
  });
});

describe('useCatalogPositions', () => {
  it('places each named row the listing keeps, by id', async () => {
    const wrapper = await wrapperOver();

    const { result } = renderHook(() => useCatalogPositions(REQUEST, ['ta-journey', 'ta-x']), {
      wrapper,
    });
    await settle();

    expect(result.current).toStrictEqual({
      value: new Map([['ta-journey', 0]]),
      retry: undefined,
    });
  });

  it('fetches nothing while no ids are named', async () => {
    const wrapper = await wrapperOver();

    const { result } = renderHook(() => useCatalogPositions(REQUEST, undefined), { wrapper });
    await settle();

    expect(result.current.value).toBeUndefined();
    expect(timesSent('interlinearizer.locateCatalogRows')).toBe(0);
  });

  it('offers a retry after a failed fetch, which fetches again and drops it once that succeeds', async () => {
    const wrapper = await wrapperOver();
    failingOnce('interlinearizer.locateCatalogRows');
    const { result } = renderHook(() => useCatalogPositions(REQUEST, ['ta-journey']), {
      wrapper,
    });
    await waitFor(() => expect(result.current.retry).toBeInstanceOf(Function));

    act(() => result.current.retry?.());

    await waitFor(() => expect(result.current.value).toStrictEqual(new Map([['ta-journey', 0]])));
    expect(result.current.retry).toBeUndefined();
  });

  it('fetches again when a change to the session names the catalog', async () => {
    const wrapper = await wrapperOver();
    renderHook(() => useCatalogPositions(REQUEST, ['ta-journey']), { wrapper });
    await settle();
    const before = timesSent('interlinearizer.locateCatalogRows');

    relayChange(changeNaming(sessionIdOf('interlinearizer.locateCatalogRows'), ['getCatalogRows']));
    await settle();

    expect(timesSent('interlinearizer.locateCatalogRows')).toBe(before + 1);
  });
});

describe('useCatalogRowOf', () => {
  it('serves the row of the analysis, its books gathered into a set', async () => {
    const wrapper = await wrapperOver();

    const { result } = renderHook(() => useCatalogRowOf(REQUEST, 'ta-journey'), { wrapper });
    await settle();

    expect(result.current.row?.analysisId).toBe('ta-journey');
    expect(result.current.row?.books).toStrictEqual(new Set(['GEN']));
  });

  it('reports an analysis the listing does not hold as absent', async () => {
    const wrapper = await wrapperOver();

    const { result } = renderHook(() => useCatalogRowOf(REQUEST, 'ta-x'), { wrapper });
    await settle();

    expect(result.current.row).toBeUndefined();
    expect(result.current.isAbsent).toBe(true);
  });

  it('reports the analysis as absent when the listing has shrunk past where it sat', async () => {
    const wrapper = await wrapperOver();
    const serve = jest.mocked(papi.commands.sendCommand).getMockImplementation();
    jest.mocked(papi.commands.sendCommand).mockImplementation(async (...call) => {
      const reply = await serve?.(...call);
      return call[0] === 'interlinearizer.getCatalogRows' && typeof reply === 'string'
        ? JSON.stringify({ ...JSON.parse(reply), rows: [] })
        : reply;
    });

    const { result } = renderHook(() => useCatalogRowOf(REQUEST, 'ta-journey'), { wrapper });
    await settle();

    expect(result.current.row).toBeUndefined();
    expect(result.current.isAbsent).toBe(true);
  });

  it('reports nothing yet while the position is fetched', async () => {
    const wrapper = await wrapperOver();
    holding('interlinearizer.locateCatalogRows');

    const { result } = renderHook(() => useCatalogRowOf(REQUEST, 'ta-journey'), { wrapper });
    await settle();

    expect(result.current).toStrictEqual({ row: undefined, isAbsent: false, retry: undefined });
  });

  it.each(['interlinearizer.locateCatalogRows', 'interlinearizer.getCatalogRows'])(
    'offers a retry, without reporting the analysis absent, when %s fails',
    async (command) => {
      const wrapper = await wrapperOver();
      failing(command);

      const { result } = renderHook(() => useCatalogRowOf(REQUEST, 'ta-journey'), { wrapper });
      await settle();

      expect(result.current).toStrictEqual({
        row: undefined,
        isAbsent: false,
        retry: expect.any(Function),
      });
    },
  );

  it.each(['interlinearizer.locateCatalogRows', 'interlinearizer.getCatalogRows'])(
    'sends %s again from the retry after it fails',
    async (command) => {
      const wrapper = await wrapperOver();
      failing(command);
      const { result } = renderHook(() => useCatalogRowOf(REQUEST, 'ta-journey'), { wrapper });
      await settle();

      await act(async () => result.current.retry?.());
      await settle();

      expect(timesSent(command)).toBe(2);
    },
  );

  it('fetches nothing while no analysis is named', async () => {
    const wrapper = await wrapperOver();

    const { result } = renderHook(() => useCatalogRowOf(REQUEST, undefined), { wrapper });
    await settle();

    expect(result.current).toStrictEqual({ row: undefined, isAbsent: false, retry: undefined });
    expect(timesSent('interlinearizer.locateCatalogRows')).toBe(0);
    expect(timesSent('interlinearizer.getCatalogRows')).toBe(0);
  });
});

describe('fetchCatalogPositions', () => {
  it('places every row the listing keeps when no ids are named', async () => {
    const wrapper = await wrapperOver();
    renderHook(() => useCatalogView(REQUEST, 10), { wrapper });
    await settle();

    await expect(
      fetchCatalogPositions(sessionIdOf('interlinearizer.getCatalogRows'), REQUEST),
    ).resolves.toStrictEqual([['ta-journey', 0]]);
  });
});

describe('useSelectionSummary', () => {
  it('asks nothing while none is selected', async () => {
    const wrapper = await wrapperOver();

    const { result } = renderHook(() => useSelectionSummary(REQUEST, []), { wrapper });
    await settle();

    expect(result.current).toBeUndefined();
    expect(timesSent('interlinearizer.getSelectionSummary')).toBe(0);
  });

  it('summarizes the selected analyses', async () => {
    const wrapper = await wrapperOver();

    const { result } = renderHook(() => useSelectionSummary(REQUEST, ['ta-journey']), {
      wrapper,
    });

    await waitFor(() =>
      expect(result.current).toStrictEqual({
        analysisIds: ['ta-journey'],
        usageCount: 1,
        glossedIds: ['ta-journey'],
      }),
    );
  });

  it('leaves out the selected analyses the listing does not keep', async () => {
    const wrapper = await wrapperOver();

    const { result } = renderHook(
      () => useSelectionSummary({ ...REQUEST, search: 'elsewhere' }, ['ta-journey']),
      { wrapper },
    );

    await waitFor(() =>
      expect(result.current).toStrictEqual({ analysisIds: [], usageCount: 0, glossedIds: [] }),
    );
  });

  it('drops the last summary when fetching it again fails', async () => {
    const wrapper = await wrapperOver();
    const { result } = renderHook(() => useSelectionSummary(REQUEST, ['ta-journey']), {
      wrapper,
    });
    await waitFor(() => expect(result.current).toBeDefined());
    failing('interlinearizer.getSelectionSummary');

    relayChange(
      changeNaming(sessionIdOf('interlinearizer.getSelectionSummary'), ['getCatalogRows']),
    );
    await settle();

    expect(result.current).toBeUndefined();
  });

  it('logs a summary that could not be fetched', async () => {
    const wrapper = await wrapperOver();
    failing('interlinearizer.getSelectionSummary');

    renderHook(() => useSelectionSummary(REQUEST, ['ta-journey']), { wrapper });
    await settle();

    expect(logger.warn).toHaveBeenCalledWith(
      'Interlinearizer: could not fetch the selection summary',
      expect.any(Error),
    );
  });
});

describe('useDeletionPreview', () => {
  it('is loading until the host answers', async () => {
    const wrapper = await wrapperOver();

    const { result } = renderHook(() => useDeletionPreview('ta-journey'), { wrapper });

    expect(result.current).toStrictEqual({ status: 'loading' });
    await settle();
  });

  it('states what deleting the analysis would do', async () => {
    const wrapper = await wrapperOver();

    const { result } = renderHook(() => useDeletionPreview('ta-journey'), { wrapper });

    await waitFor(() =>
      expect(result.current).toStrictEqual({
        status: 'ready',
        outcome: { kind: 'blank', usageCount: 1, unappliedCount: 0 },
      }),
    );
  });

  it('reports an analysis no longer stored as missing', async () => {
    const wrapper = await wrapperOver();

    const { result } = renderHook(() => useDeletionPreview('ta-gone'), { wrapper });

    await waitFor(() => expect(result.current).toStrictEqual({ status: 'missing' }));
  });

  it('reports a preview the host could not give', async () => {
    const wrapper = await wrapperOver();
    failing('interlinearizer.previewDeletion');

    const { result } = renderHook(() => useDeletionPreview('ta-journey'), { wrapper });

    await waitFor(() => expect(result.current.status).toBe('failed'));
    expect(logger.warn).toHaveBeenCalledWith(
      'Interlinearizer: could not fetch the deletion preview',
      expect.any(Error),
    );
  });

  it('asks again when retried', async () => {
    const wrapper = await wrapperOver();
    const serve = jest.mocked(papi.commands.sendCommand).getMockImplementation();
    failing('interlinearizer.previewDeletion');
    const { result } = renderHook(() => useDeletionPreview('ta-journey'), { wrapper });
    await waitFor(() => expect(result.current.status).toBe('failed'));
    jest.mocked(papi.commands.sendCommand).mockImplementation(async (...call) => serve?.(...call));

    const { current } = result;
    await act(async () => {
      if (current.status === 'failed') current.retry();
    });

    await waitFor(() => expect(result.current.status).toBe('ready'));
  });

  it('shows a retried preview as loading until the host answers', async () => {
    const wrapper = await wrapperOver();
    failing('interlinearizer.previewDeletion');
    const { result } = renderHook(() => useDeletionPreview('ta-journey'), { wrapper });
    await waitFor(() => expect(result.current.status).toBe('failed'));

    const release = holding('interlinearizer.previewDeletion');
    const { current } = result;
    await act(async () => {
      if (current.status === 'failed') current.retry();
    });

    expect(result.current.status).toBe('loading');
    release();
    await waitFor(() => expect(result.current.status).toBe('failed'));
  });

  it('fetches again when a change to the session names the catalog', async () => {
    const wrapper = await wrapperOver();
    renderHook(() => useDeletionPreview('ta-journey'), { wrapper });
    await settle();

    relayChange(changeNaming(sessionIdOf('interlinearizer.previewDeletion'), ['getCatalogRows']));
    await settle();

    expect(timesSent('interlinearizer.previewDeletion')).toBe(2);
  });
});

describe('useCatalogPlaces', () => {
  /** A count of usages past those a catalog page carries. */
  const MORE_PLACES = CATALOG_FIRST_PLACES + 200;

  it('asks nothing without an analysis', async () => {
    const wrapper = await wrapperOver();

    const { result } = renderHook(() => useCatalogPlaces(undefined, 'GEN', CATALOG_FIRST_PLACES), {
      wrapper,
    });
    await settle();

    expect(result.current).toBeUndefined();
    expect(timesSent('interlinearizer.getCatalogPlaces')).toBe(0);
  });

  it('is loading until the host answers', async () => {
    const wrapper = await wrapperOver();

    const { result } = renderHook(
      () => useCatalogPlaces('ta-journey', 'GEN', CATALOG_FIRST_PLACES),
      { wrapper },
    );

    expect(result.current).toStrictEqual({ status: 'loading' });
    await settle();
  });

  it('lists the places of the analysis', async () => {
    const wrapper = await wrapperOver();

    const { result } = renderHook(
      () => useCatalogPlaces('ta-journey', 'GEN', CATALOG_FIRST_PLACES),
      { wrapper },
    );

    await waitFor(() => expect(result.current?.status).toBe('ready'));
    const { current } = result;
    expect(current?.status === 'ready' && current.places).toStrictEqual({
      usages: [expect.objectContaining({ book: 'GEN', chapter: 29, verse: 1 })],
      staleLocations: [],
    });
  });

  it('reports an analysis no longer stored as missing', async () => {
    const wrapper = await wrapperOver();

    const { result } = renderHook(() => useCatalogPlaces('ta-gone', 'GEN', CATALOG_FIRST_PLACES), {
      wrapper,
    });

    await waitFor(() => expect(result.current).toStrictEqual({ status: 'missing' }));
  });

  it('reports places the host could not give', async () => {
    const wrapper = await wrapperOver();
    failing('interlinearizer.getCatalogPlaces');

    const { result } = renderHook(
      () => useCatalogPlaces('ta-journey', 'GEN', CATALOG_FIRST_PLACES),
      { wrapper },
    );

    await waitFor(() => expect(result.current?.status).toBe('failed'));
    expect(logger.warn).toHaveBeenCalledWith(
      'Interlinearizer: could not fetch catalog places',
      expect.any(Error),
    );
  });

  it('shows retried places as loading until the host answers', async () => {
    const wrapper = await wrapperOver();
    failing('interlinearizer.getCatalogPlaces');
    const { result } = renderHook(
      () => useCatalogPlaces('ta-journey', 'GEN', CATALOG_FIRST_PLACES),
      { wrapper },
    );
    await waitFor(() => expect(result.current?.status).toBe('failed'));

    const release = holding('interlinearizer.getCatalogPlaces');
    const { current } = result;
    await act(async () => {
      if (current?.status === 'failed') current.retry();
    });

    expect(result.current?.status).toBe('loading');
    release();
    await waitFor(() => expect(result.current?.status).toBe('failed'));
  });

  it('fetches again when a change to the session names the catalog', async () => {
    const wrapper = await wrapperOver();
    renderHook(() => useCatalogPlaces('ta-journey', 'GEN', CATALOG_FIRST_PLACES), { wrapper });
    await settle();

    relayChange(changeNaming(sessionIdOf('interlinearizer.getCatalogPlaces'), ['getCatalogRows']));
    await settle();

    expect(timesSent('interlinearizer.getCatalogPlaces')).toBe(2);
  });

  it('asks the host for as many usages as it is given', async () => {
    const wrapper = await wrapperOver();

    renderHook(() => useCatalogPlaces('ta-journey', 'GEN', MORE_PLACES), { wrapper });
    await settle();

    expect(papi.commands.sendCommand).toHaveBeenCalledWith(
      'interlinearizer.getCatalogPlaces',
      expect.objectContaining({ analysisId: 'ta-journey', usageCount: MORE_PLACES }),
    );
  });

  it('keeps the places while more are fetched', async () => {
    const wrapper = await wrapperOver();
    const { result, rerender } = renderHook(
      ({ count }) => useCatalogPlaces('ta-journey', 'GEN', count),
      { wrapper, initialProps: { count: CATALOG_FIRST_PLACES } },
    );
    await waitFor(() => expect(result.current?.status).toBe('ready'));
    const shown = result.current;

    const release = holding('interlinearizer.getCatalogPlaces');
    rerender({ count: MORE_PLACES });

    expect(result.current).toStrictEqual(shown);
    release();
    await settle();
  });

  it('keeps no places when fetching more fails after the analysis went missing', async () => {
    const wrapper = await wrapperOver();
    const { result, rerender } = renderHook(
      ({ count }) => useCatalogPlaces('ta-gone', 'GEN', count),
      { wrapper, initialProps: { count: CATALOG_FIRST_PLACES } },
    );
    await waitFor(() => expect(result.current?.status).toBe('missing'));

    failing('interlinearizer.getCatalogPlaces');
    rerender({ count: MORE_PLACES });

    await waitFor(() => expect(result.current?.status).toBe('failed'));
    const { current } = result;
    expect(current?.status === 'failed' && current.places).toBeUndefined();
  });

  it('keeps the places when fetching more fails', async () => {
    const wrapper = await wrapperOver();
    const { result, rerender } = renderHook(
      ({ count }) => useCatalogPlaces('ta-journey', 'GEN', count),
      { wrapper, initialProps: { count: CATALOG_FIRST_PLACES } },
    );
    await waitFor(() => expect(result.current?.status).toBe('ready'));
    const shown = result.current?.status === 'ready' ? result.current.places : undefined;

    failing('interlinearizer.getCatalogPlaces');
    rerender({ count: MORE_PLACES });

    await waitFor(() => expect(result.current?.status).toBe('failed'));
    const { current } = result;
    expect(current?.status === 'failed' && current.places).toBe(shown);
  });
});

describe('a change of analysis language', () => {
  it('fetches the catalog page again in the new language', async () => {
    const wrapper = await wrapperOver();
    const { result } = renderHook(() => useCatalogView(REQUEST, 10), { wrapper });
    await waitFor(() => expect(result.current.view?.rows[0]?.gloss).toBe('trip'));

    await setLanguage('interlinearizer.getCatalogRows', 'fr');

    await waitFor(() => expect(result.current.view?.rows[0]?.gloss).toBe(''));
  });

  it('summarizes the selection again in the new language', async () => {
    const wrapper = await wrapperOver();
    const { result } = renderHook(() => useSelectionSummary(REQUEST, ['ta-journey']), {
      wrapper,
    });
    await waitFor(() => expect(result.current?.glossedIds).toStrictEqual(['ta-journey']));

    await setLanguage('interlinearizer.getSelectionSummary', 'fr');

    await waitFor(() => expect(result.current?.glossedIds).toStrictEqual([]));
  });

  it("drops the old language's summary when fetching it in the new language fails", async () => {
    const wrapper = await wrapperOver();
    const { result } = renderHook(() => useSelectionSummary(REQUEST, ['ta-journey']), {
      wrapper,
    });
    await waitFor(() => expect(result.current?.glossedIds).toStrictEqual(['ta-journey']));
    failing('interlinearizer.getSelectionSummary');

    await act(() => setLanguage('interlinearizer.getSelectionSummary', 'fr'));
    await settle();

    expect(result.current).toBeUndefined();
  });

  it('fetches the rows by id again in the new language', async () => {
    const wrapper = await wrapperOver();
    const { result } = renderHook(() => useCatalogRowsByIds(['ta-journey'], 'GEN'), { wrapper });
    await waitFor(() => expect(result.current?.get('ta-journey')?.gloss).toBe('trip'));

    await setLanguage('interlinearizer.getCatalogRowsByIds', 'fr');

    await waitFor(() => expect(result.current?.get('ta-journey')?.gloss).toBe(''));
  });

  it('fetches the homographs again in the new language', async () => {
    const wrapper = await wrapperOver();
    const { result } = renderHook(() => useHomographRows('ta-journey', 'GEN'), { wrapper });
    await waitFor(() => expect(result.current?.[0]?.gloss).toBe('trip'));

    await setLanguage('interlinearizer.getHomographRows', 'fr');

    await waitFor(() => expect(result.current?.[0]?.gloss).toBe(''));
  });

  it('previews the deletion again', async () => {
    const wrapper = await wrapperOver();
    const { result } = renderHook(() => useDeletionPreview('ta-journey'), { wrapper });
    await waitFor(() => expect(result.current.status).toBe('ready'));

    await setLanguage('interlinearizer.previewDeletion', 'fr');

    await waitFor(() => expect(timesSent('interlinearizer.previewDeletion')).toBe(2));
  });
});
