/// <reference types="jest" />

import { logger } from '@papi/frontend';
import type { TextAnalysis } from 'interlinearizer';
import { act, renderHook } from '@testing-library/react';
import { useMemo } from 'react';
import useRowSelection from '../../hooks/useRowSelection';
import { emptyAnalysis } from '../../types/empty-factories';
import { settle } from '../components/analysis-provider';
import { readText } from '../cache/fake-host';
import { failing, holding, timesSent, wrapperOver } from '../cache/hook-sessions';
import { FIXTURE_STAMPS } from '../test-helpers';

/** Three unused analyses, of the words "a", "b" and "c", which a surface sort lists in that order. */
const ABC: TextAnalysis = {
  ...emptyAnalysis(),
  tokenAnalyses: ['c', 'a', 'b'].map((surfaceText) => ({
    ...FIXTURE_STAMPS,
    id: `ta-${surfaceText}`,
    surfaceText,
  })),
};

/** Renders the hook over a listing searched for `initial`, rerendering it as a step searches. */
async function renderSelection(initial = '') {
  const wrapper = await wrapperOver(readText([]), ABC);
  const { result, rerender } = renderHook(
    ({ search }: Readonly<{ search: string }>) =>
      useRowSelection(
        useMemo(
          () => ({
            currentBook: 'GEN',
            search,
            sort: 'surfaceText' as const,
            filters: {},
            sourceLanguageTag: 'en',
          }),
          [search],
        ),
      ),
    { wrapper, initialProps: { search: initial } },
  );
  return {
    result,
    search: async (search: string) => {
      rerender({ search });
      await settle();
    },
  };
}

describe('useRowSelection', () => {
  it('starts with nothing checked', async () => {
    const { result } = await renderSelection();

    expect([...result.current.checkedIds]).toEqual([]);
  });

  it('checks a row', async () => {
    const { result } = await renderSelection();

    act(() => result.current.setChecked('ta-b', true));

    expect([...result.current.checkedIds]).toEqual(['ta-b']);
    await settle();
  });

  it('takes an unchecked row back out of the checked rows', async () => {
    const { result } = await renderSelection();
    act(() => result.current.setChecked('ta-a', true));
    act(() => result.current.setChecked('ta-b', true));

    act(() => result.current.setChecked('ta-a', false));

    expect([...result.current.checkedIds]).toEqual(['ta-b']);
    await settle();
  });

  it('has no summary while nothing is checked', async () => {
    const { result } = await renderSelection();

    expect(result.current.summary).toBeUndefined();
  });

  it('summarizes the checked rows in listing order', async () => {
    const { result } = await renderSelection();
    act(() => result.current.setChecked('ta-c', true));
    act(() => result.current.setChecked('ta-a', true));

    await settle();

    expect(result.current.summary?.analysisIds).toEqual(['ta-a', 'ta-c']);
  });

  it('asks the host only for the summary when a row is checked', async () => {
    const { result } = await renderSelection();

    act(() => result.current.setChecked('ta-b', true));
    await settle();

    expect(timesSent('interlinearizer.getSelectionSummary')).toBe(1);
    expect(timesSent('interlinearizer.locateCatalogRows')).toBe(0);
  });

  it('checks every row the listing keeps at once', async () => {
    const { result } = await renderSelection();

    act(() => result.current.setAllChecked(true));
    await settle();

    expect([...result.current.checkedIds]).toEqual(['ta-a', 'ta-b', 'ta-c']);
  });

  it('checks none of the rows the listing does not keep', async () => {
    const { result } = await renderSelection('b');

    act(() => result.current.setAllChecked(true));
    await settle();

    expect([...result.current.checkedIds]).toEqual(['ta-b']);
  });

  it('keeps the other checked rows when the reader unchecks one while checking every row is pending', async () => {
    const { result } = await renderSelection();
    act(() => result.current.setChecked('ta-a', true));
    act(() => result.current.setChecked('ta-b', true));
    await settle();
    const release = holding('interlinearizer.locateCatalogRows');
    act(() => result.current.setAllChecked(true));

    act(() => result.current.setChecked('ta-a', false));
    release();
    await settle();

    expect([...result.current.checkedIds]).toEqual(['ta-b']);
  });

  it('checks nothing when the reader unchecks every row while checking every row is pending', async () => {
    const { result } = await renderSelection();
    const release = holding('interlinearizer.locateCatalogRows');
    act(() => result.current.setAllChecked(true));

    act(() => result.current.setAllChecked(false));
    release();
    await settle();

    expect([...result.current.checkedIds]).toEqual([]);
  });

  it('logs, checking nothing, when the host cannot list the rows to check', async () => {
    const { result } = await renderSelection();
    failing('interlinearizer.locateCatalogRows');

    act(() => result.current.setAllChecked(true));
    await settle();

    expect([...result.current.checkedIds]).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(
      'Interlinearizer: could not list the catalog rows to check',
      expect.any(Error),
    );
  });

  it('unchecks every row at once', async () => {
    const { result } = await renderSelection();
    act(() => result.current.setAllChecked(true));
    await settle();

    act(() => result.current.setAllChecked(false));

    expect([...result.current.checkedIds]).toEqual([]);
  });

  it('lets go of a checked row the listing stops keeping', async () => {
    const { result, search } = await renderSelection();
    act(() => result.current.setAllChecked(true));
    await settle();

    await search('b');

    expect([...result.current.checkedIds]).toEqual(['ta-b']);
  });

  it('leaves a let-go row unchecked once the listing keeps it again', async () => {
    const { result, search } = await renderSelection();
    act(() => result.current.setAllChecked(true));
    await settle();
    await search('b');

    await search('');

    expect([...result.current.checkedIds]).toEqual(['ta-b']);
  });

  it('keeps the same checked set while the listing still keeps every checked row', async () => {
    const { result, search } = await renderSelection('a');
    act(() => result.current.setChecked('ta-a', true));
    await settle();
    const before = result.current.checkedIds;

    await search('');

    expect(result.current.checkedIds).toBe(before);
  });
});
