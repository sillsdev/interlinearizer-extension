/// <reference types="jest" />

import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';
import useFetchedRowWindow, { FETCH_AHEAD_COUNT } from '../../hooks/useFetchedRowWindow';
import { EXTEND_CHUNK, INITIAL_ROW_COUNT } from '../../hooks/useRowWindow';

type HarnessOptions = Readonly<{
  total: number;
  arrived: number;
  step: number;
  initialFetchCount: number;
  listing?: unknown;
  mustMount?: number;
  retry?: () => void;
}>;

/** The hook over a fetch count held in state, as a caller holds it. */
function useHarness(options: HarnessOptions) {
  const [fetchCount, setFetchCount] = useState(options.initialFetchCount);
  return { fetchCount, ...useFetchedRowWindow({ ...options, fetchCount, setFetchCount }) };
}

/** Renders the hook with its scroll root and end sentinel attached. */
function renderWindow(options: HarnessOptions) {
  const root = document.createElement('div');
  const sentinel = document.createElement('div');
  root.append(sentinel);
  document.body.append(root);
  const rendered = renderHook((props: HarnessOptions) => useHarness(props), {
    initialProps: options,
  });
  act(() => {
    rendered.result.current.scrollRef(root);
    rendered.result.current.sentinelRef(sentinel);
  });
  /** Brings the end of the window into view. */
  const reachEnd = () =>
    act(() => {
      global.triggerIntersection(sentinel, true);
    });
  return { ...rendered, reachEnd };
}

beforeEach(() => {
  global.ioInstances = [];
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('useFetchedRowWindow', () => {
  it('grows no further than a fetch-ahead past the rows that have arrived', () => {
    const { result, reachEnd } = renderWindow({
      total: 1000,
      arrived: INITIAL_ROW_COUNT,
      step: 1000,
      initialFetchCount: 1000,
    });

    reachEnd();
    reachEnd();
    reachEnd();

    expect(result.current.windowCount).toBe(INITIAL_ROW_COUNT + FETCH_AHEAD_COUNT);
  });

  it('asks for a step more once the window outgrows the count asked for', () => {
    const { result } = renderWindow({
      total: 1000,
      arrived: INITIAL_ROW_COUNT,
      step: 100,
      initialFetchCount: 10,
    });

    expect(result.current.fetchCount).toBe(10 + 100);
  });

  it('asks for the whole window when that is more than a step', () => {
    const { result } = renderWindow({
      total: 1000,
      arrived: INITIAL_ROW_COUNT,
      step: 1,
      initialFetchCount: 10,
    });

    expect(result.current.fetchCount).toBe(INITIAL_ROW_COUNT);
  });

  it('asks only for the first window again once the listing changes', () => {
    const options = { total: 1000, arrived: 1000, step: 1, initialFetchCount: 10, listing: 'a' };
    const { result, rerender, reachEnd } = renderWindow(options);
    reachEnd();
    expect(result.current.fetchCount).toBe(INITIAL_ROW_COUNT + EXTEND_CHUNK);

    rerender({ ...options, listing: 'b' });

    expect(result.current.fetchCount).toBe(INITIAL_ROW_COUNT);
  });

  it('mounts a row it must, however far past the rows arrived', () => {
    const { result } = renderWindow({
      total: 1000,
      arrived: 0,
      step: 1,
      initialFetchCount: 10,
      mustMount: 150,
    });

    expect(result.current.windowCount).toBe(150 + 1);
  });

  it('retries on reaching the end of the window while it waits for rows', () => {
    const retry = jest.fn();
    const { reachEnd } = renderWindow({
      total: 1000,
      arrived: 0,
      step: 1000,
      initialFetchCount: 1000,
      retry,
    });

    reachEnd();

    expect(retry).toHaveBeenCalledTimes(1);
  });
});
