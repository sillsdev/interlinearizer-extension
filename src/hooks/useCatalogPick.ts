import { useCallback, useMemo, useRef, useState } from 'react';
import { useCatalogRowOf } from '../cache/catalogHooks';
import type { CatalogPageRow } from '../services/catalogPages';
import type { CatalogRowsRequest } from '../services/sessionCatalogHandlers';

/** What {@link useCatalogPick} hands back. */
export type CatalogPick = Readonly<{
  /** The row whose detail shows below the list, or `undefined` while the listing holds none. */
  selectedRow: CatalogPageRow | undefined;
  /**
   * Picks the analysis that `analysisId` names. Given `replacing`, picks it only when nothing is
   * picked or the pick is the analysis that `replacing` names.
   */
  pick: (analysisId: string, replacing?: string) => void;
  /**
   * Drops the pick if it is the analysis that `analysisId` names. Until the rows sent leave that
   * analysis out, the detail does not fall back to its row.
   */
  unpick: (analysisId: string) => void;
  /** Looks the picked row up again after the latest lookup failed, or `undefined` while none has. */
  retry: (() => void) | undefined;
}>;

/**
 * Which row of the catalog's listing shows its detail below the list: the picked row, or else the
 * first row, which then becomes the pick. So an edit or sync that re-ranks the listing leaves the
 * detail where it is.
 *
 * A re-sort, or a move to another book, can rank the picked row past the rows sent in `rows`. The
 * row is then looked up wherever it ranks, and the detail stays on it until the listing proves not
 * to hold it.
 */
export default function useCatalogPick(
  request: Omit<CatalogRowsRequest, 'offset' | 'count'>,
  rows: readonly CatalogPageRow[] | undefined,
): CatalogPick {
  const [pickedId, setPickedId] = useState<string | undefined>(undefined);

  /** The analysis just unpicked, which the detail must not fall back to while it is still sent. */
  const [droppedId, setDroppedId] = useState<string | undefined>(undefined);

  const sentRows = useMemo(() => new Map(rows?.map((row) => [row.analysisId, row])), [rows]);
  if (droppedId !== undefined && !sentRows.has(droppedId)) setDroppedId(undefined);

  const unsentPick = useCatalogRowOf(
    request,
    pickedId !== undefined && !sentRows.has(pickedId) ? pickedId : undefined,
  );

  // A ref rather than state, so that each refetch's new row objects cost no extra render.
  const shownRowRef = useRef<CatalogPageRow | undefined>(undefined);
  const shownRow = shownRowRef.current;
  const selectedRow =
    (pickedId === undefined
      ? undefined
      : (sentRows.get(pickedId) ??
        unsentPick.row ??
        (!unsentPick.isAbsent && shownRow?.analysisId === pickedId ? shownRow : undefined))) ??
    rows?.find((row) => row.analysisId !== droppedId);
  shownRowRef.current = selectedRow;
  if (
    selectedRow &&
    (pickedId === undefined || unsentPick.isAbsent) &&
    selectedRow.analysisId !== pickedId
  )
    setPickedId(selectedRow.analysisId);

  const pick = useCallback((analysisId: string, replacing?: string) => {
    setPickedId((picked) =>
      replacing === undefined || picked === undefined || picked === replacing ? analysisId : picked,
    );
  }, []);

  const unpick = useCallback((analysisId: string) => {
    setDroppedId(analysisId);
    setPickedId((picked) => (picked === analysisId ? undefined : picked));
  }, []);

  return useMemo(
    () => ({ selectedRow, pick, unpick, retry: unsentPick.retry }),
    [selectedRow, pick, unpick, unsentPick.retry],
  );
}
