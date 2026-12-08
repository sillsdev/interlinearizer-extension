import { useMemo, useState } from 'react';
import useRowWindow from './useRowWindow';

/** How far past the rows that have arrived the window may grow while it waits for more. */
export const FETCH_AHEAD_COUNT = 40;

/** Options for {@link useFetchedRowWindow}. */
type FetchedRowWindowOptions = Readonly<{
  /** How many rows the listing holds in all. */
  total: number;
  /** How many of the listing's leading rows have arrived. */
  arrived: number;
  /** How many leading rows are asked for. */
  fetchCount: number;
  /** Sets {@link FetchedRowWindowOptions.fetchCount}, during render. */
  setFetchCount: (count: number) => void;
  /** How many more rows the window asks for, at least, each time it outgrows `fetchCount`. */
  step: number;
  /** What `fetchCount` returns to once the listing changes. */
  initialFetchCount: number;
  /**
   * Everything that decides which listing is shown. A new value, compared by reference, starts the
   * window and `fetchCount` over.
   */
  listing?: unknown;
  /** The index of a row the window must mount, however far down the listing it falls. */
  mustMount?: number;
  /** Fetches again after a failed fetch; called when the end comes within reach. */
  retry?: () => void;
}>;

/** What {@link useFetchedRowWindow} hands back. */
export type FetchedRowWindow = Readonly<{
  /** How many of the listing's leading rows to mount. */
  windowCount: number;
  /** Ref callback for the scrolling list element. */
  scrollRef: (el: HTMLElement | null) => void;
  /** Ref callback for the sentinel placed after the last mounted row. */
  sentinelRef: (el: HTMLElement | null) => void;
}>;

/**
 * Mounts a growing leading run of a listing that arrives from the host a page at a time. Raises
 * `fetchCount` whenever the window outgrows it.
 *
 * The window grows at most {@link FETCH_AHEAD_COUNT} past the rows that have arrived, except to
 * reach `mustMount`. Otherwise a sentinel left in reach during a fetch would grow the window, and
 * the count asked for, to the whole listing. A failed fetch leaves the window at that cap, so
 * reaching the end there calls `retry`.
 */
export default function useFetchedRowWindow({
  total,
  arrived,
  fetchCount,
  setFetchCount,
  step,
  initialFetchCount,
  listing,
  mustMount,
  retry,
}: FetchedRowWindowOptions): FetchedRowWindow {
  /** The listing that `fetchCount` grew against, so a new one can be recognized as new. */
  const [fetchedListing, setFetchedListing] = useState(listing);

  const slotCount = Math.min(total, Math.max(arrived + FETCH_AHEAD_COUNT, (mustMount ?? -1) + 1));
  const slots = useMemo(
    () => Array.from({ length: slotCount }, (_unused, index) => index),
    [slotCount],
  );
  const { windowRows, scrollRef, sentinelRef } = useRowWindow(slots, listing, mustMount, retry);

  // Reset with the window, so a new listing is not fetched at the size an earlier one scrolled to.
  if (listing !== fetchedListing) {
    setFetchedListing(listing);
    setFetchCount(initialFetchCount);
  } else if (windowRows.length > fetchCount)
    setFetchCount(Math.max(fetchCount + step, windowRows.length));

  return { windowCount: windowRows.length, scrollRef, sentinelRef };
}
