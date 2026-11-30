import { logger } from '@papi/frontend';
import { useCallback, useMemo, useRef, useState } from 'react';
import { fetchCatalogPositions, useSelectionSummary } from '../cache/catalogHooks';
import { usePageSession } from '../cache/pageHooks';
import type { SelectionSummary } from '../services/catalogPages';
import type { CatalogRowsRequest } from '../services/sessionCatalogHandlers';

/** The rows a bulk action applies to, with the controls that choose them. */
export type RowSelection = Readonly<{
  /** The checked rows, by analysis id. */
  checkedIds: ReadonlySet<string>;
  /**
   * What a bulk action over the checked rows reaches, leaving out any that the listing no longer
   * keeps. `undefined` while none is checked, until it arrives, and after a fetch of it fails.
   */
  summary: SelectionSummary | undefined;
  setChecked: (analysisId: string, checked: boolean) => void;
  /**
   * Checks every row the listing keeps, once the host lists them, or unchecks them all. A selection
   * edit made before the host lists the rows cancels checking them.
   */
  setAllChecked: (checked: boolean) => void;
}>;

/**
 * Tracks which rows of the catalog listing that `request` asks for the reader has checked for a
 * bulk action. A checked row the host reports the listing no longer keeps is unchecked for good, so
 * an action never reaches a row the reader cannot see and widening the listing again does not bring
 * it back checked.
 */
export default function useRowSelection(
  request: Omit<CatalogRowsRequest, 'offset' | 'count'>,
): RowSelection {
  const { sessionId } = usePageSession();

  /** The rows the reader checked, some of which the listing may have since dropped. */
  const [chosenIds, setChosenIds] = useState<readonly string[]>([]);

  /**
   * Counts the reader's selection edits, so that an edit made while Check All is pending cancels
   * it.
   */
  const editsRef = useRef(0);

  const summary = useSelectionSummary(request, chosenIds);
  if (summary && summary.analysisIds.length < chosenIds.length) {
    const kept = new Set(summary.analysisIds);
    setChosenIds(chosenIds.filter((id) => kept.has(id)));
  }

  const checkedIds = useMemo(() => new Set(chosenIds), [chosenIds]);

  const setChecked = useCallback((analysisId: string, checked: boolean) => {
    editsRef.current += 1;
    setChosenIds((ids) => {
      const rest = ids.filter((id) => id !== analysisId);
      return checked ? [...rest, analysisId] : rest;
    });
  }, []);

  const setAllChecked = useCallback(
    (checked: boolean) => {
      editsRef.current += 1;
      if (!checked) {
        setChosenIds([]);
        return;
      }
      const editsAsked = editsRef.current;
      (async () => {
        try {
          const all = await fetchCatalogPositions(sessionId, request);
          if (editsRef.current !== editsAsked) return;
          setChosenIds(all.map(([analysisId]) => analysisId));
        } catch (e) {
          logger.warn('Interlinearizer: could not list the catalog rows to check', e);
        }
      })();
    },
    [sessionId, request],
  );

  return useMemo(
    () => ({ checkedIds, summary, setChecked, setAllChecked }),
    [checkedIds, summary, setChecked, setAllChecked],
  );
}
