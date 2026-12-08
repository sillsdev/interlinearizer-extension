/// <reference types="jest" />

import papi from '@papi/frontend';
import { act, renderHook, waitFor } from '@testing-library/react';
import useCatalogPick from '../../hooks/useCatalogPick';
import type { CatalogPageRow } from '../../services/catalogPages';
import { settle } from '../components/analysis-provider';
import { failing, holding, wrapperOver } from '../cache/hook-sessions';

const REQUEST = {
  currentBook: 'GEN',
  search: '',
  sort: 'surfaceText' as const,
  filters: {},
  sourceLanguageTag: 'en',
};

/** A row the host has sent for the analysis `analysisId`. */
function pageRow(analysisId: string): CatalogPageRow {
  return {
    analysisId,
    surfaceText: analysisId,
    form: analysisId,
    gloss: '',
    morphemes: [],
    usageCount: 0,
    usageCountInBook: 0,
    staleCount: 0,
    books: new Set(),
    firstUsages: [],
    firstStaleLocations: [],
    hasHomograph: false,
    isNotInText: false,
  };
}

const A = pageRow('ta-a');
const B = pageRow('ta-b');

/**
 * Renders the hook over a session whose draft holds `ta-journey` alone, with `rows` as the rows
 * sent.
 */
async function renderPick(rows: readonly CatalogPageRow[] | undefined) {
  const wrapper = await wrapperOver();
  return renderHook(
    (props: { rows: readonly CatalogPageRow[] | undefined }) => useCatalogPick(REQUEST, props.rows),
    { wrapper, initialProps: { rows } },
  );
}

/** Whether the host has been asked where the analysis `analysisId` sits. */
function wasLocated(analysisId: string): boolean {
  return jest
    .mocked(papi.commands.sendCommand)
    .mock.calls.some(
      ([command, args]) =>
        command === 'interlinearizer.locateCatalogRows' &&
        JSON.stringify(Reflect.get(Object(args), 'analysisIds')) === JSON.stringify([analysisId]),
    );
}

describe('useCatalogPick', () => {
  it('shows nothing while no rows have been sent', async () => {
    const { result } = await renderPick(undefined);

    expect(result.current.selectedRow).toBeUndefined();
  });

  it('shows the first row while none is picked', async () => {
    const { result } = await renderPick([A, B]);

    expect(result.current.selectedRow).toBe(A);
  });

  it('keeps the first row it showed through a re-rank', async () => {
    const { result, rerender } = await renderPick([A, B]);

    rerender({ rows: [B, A] });

    expect(result.current.selectedRow).toBe(A);
  });

  it('shows the row picked', async () => {
    const { result } = await renderPick([A, B]);

    act(() => result.current.pick('ta-b'));

    expect(result.current.selectedRow).toBe(B);
  });

  it('picks over the analysis it replaces', async () => {
    const { result } = await renderPick([A, B]);

    act(() => result.current.pick('ta-b', 'ta-a'));

    expect(result.current.selectedRow).toBe(B);
  });

  it('leaves a pick other than the one it would replace', async () => {
    const { result } = await renderPick([A, B]);

    act(() => result.current.pick('ta-b', 'ta-x'));

    expect(result.current.selectedRow).toBe(A);
  });

  it('moves off an unpicked row that is still sent', async () => {
    const { result } = await renderPick([A, B]);

    act(() => result.current.unpick('ta-a'));

    expect(result.current.selectedRow).toBe(B);
  });

  it('asks the host nothing about an unpicked row that is still sent', async () => {
    const { result } = await renderPick([A, B]);

    act(() => result.current.unpick('ta-a'));
    await settle();

    expect(wasLocated('ta-a')).toBe(false);
  });

  it('leaves the pick when another row is unpicked', async () => {
    const { result } = await renderPick([A, B]);

    act(() => result.current.unpick('ta-b'));

    expect(result.current.selectedRow).toBe(A);
  });

  it('shows an unpicked row again once the rows sent have dropped it and brought it back', async () => {
    const { result, rerender } = await renderPick([A]);
    act(() => result.current.unpick('ta-a'));
    expect(result.current.selectedRow).toBeUndefined();

    rerender({ rows: [] });
    rerender({ rows: [A] });

    expect(result.current.selectedRow).toBe(A);
  });

  it('looks up a picked row that ranks past the rows sent', async () => {
    const { result } = await renderPick([A]);

    act(() => result.current.pick('ta-journey'));

    await waitFor(() => expect(result.current.selectedRow?.analysisId).toBe('ta-journey'));
  });

  it('holds the picked row while a re-rank looks it up', async () => {
    const { result, rerender } = await renderPick([A, B]);
    holding('interlinearizer.locateCatalogRows');

    rerender({ rows: [B] });
    await settle();

    expect(result.current.selectedRow).toBe(A);
  });

  it('falls back to the first row once the listing proves not to hold the pick', async () => {
    const { result, rerender } = await renderPick([A, B]);

    rerender({ rows: [B] });

    await waitFor(() => expect(result.current.selectedRow).toBe(B));
  });

  it('holds the picked row and offers a retry after its lookup fails', async () => {
    const { result, rerender } = await renderPick([A, B]);
    failing('interlinearizer.locateCatalogRows');

    rerender({ rows: [B] });

    await waitFor(() => expect(result.current.retry).toBeInstanceOf(Function));
    expect(result.current.selectedRow).toBe(A);
  });
});
