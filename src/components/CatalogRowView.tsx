import type { SenseCandidate } from 'interlinearizer/lexicon';
import type { LanguageStrings } from 'platform-bible-utils';
import { memo, useCallback } from 'react';
import CatalogRowHeader, { ROW_HEADER_STRING_KEYS } from './CatalogRowHeader';
import type { CatalogPageRow } from '../services/catalogPages';

/**
 * Localized string keys a row renders. Every row asks for the same strings, and subscribing per row
 * would be a subscription per analysis in the draft, so they are resolved above the list and handed
 * down.
 */
export const ROW_STRING_KEYS = [...ROW_HEADER_STRING_KEYS] as const satisfies `%${string}%`[];

/** Props for {@link CatalogRowView}. */
type CatalogRowViewProps = Readonly<{
  /** The analysis this row lists. */
  row: CatalogPageRow;
  /** Finished label for `row.usageCountInBook`, naming the book that count was taken against. */
  usageCountInBookLabel: string;
  /** Whether this row's detail is showing below the list. */
  isSelected: boolean;
  /** Shows this row's detail below the list. */
  onSelect: (analysisId: string) => void;
  /** Whether this row is among those a bulk action applies to. */
  isChecked: boolean;
  /**
   * Adds this row to, or takes it out of, the rows a bulk action applies to. Absent for a read-only
   * analysis, which no bulk action applies to.
   */
  onCheckedChange?: (analysisId: string, checked: boolean) => void;
  /** Whether the source text, as last read, holds this analysis's form nowhere. */
  isNotInText: boolean;
  /** Resolved localizations covering at least {@link ROW_STRING_KEYS}, shared by the whole list. */
  localizedStrings: LanguageStrings;
  /** BCP 47 tag the row's glosses are read under. */
  analysisLanguage: string;
  /** Links this row's analysis to the picked lexicon sense, replacing any link. */
  onLinkSense: (analysisId: string, candidate: SenseCandidate) => void;
  /** Drops this row's sense link; `keepGloss` is the sense gloss to keep as its typed gloss. */
  onUnlinkSense: (analysisId: string, keepGloss?: string) => void;
  /** Writes the sense this row links to as its typed gloss. */
  onAdoptSenseGloss: (analysisId: string, senseGloss: string) => void;
  /** Asks for the row to be scrolled into view, each new value asking again. */
  revealRequest?: object;
}>;

/**
 * One analysis in the catalog: its surface form and gloss, and how much of the draft it accounts
 * for — the whole draft's usage count beside the current book's. Picking it shows the controls for
 * editing the analysis, and the places it is applied, below the list.
 */
function CatalogRowView({
  row,
  usageCountInBookLabel,
  isSelected,
  onSelect,
  isChecked,
  onCheckedChange,
  isNotInText,
  localizedStrings,
  analysisLanguage,
  onLinkSense,
  onUnlinkSense,
  onAdoptSenseGloss,
  revealRequest,
}: CatalogRowViewProps) {
  // The header is handed callbacks already carrying this row's id, so it never needs the id itself
  // to report an edit.
  const { analysisId } = row;
  const handleSelect = useCallback(() => onSelect(analysisId), [analysisId, onSelect]);
  const handleLinkSense = useCallback(
    (candidate: SenseCandidate) => onLinkSense(analysisId, candidate),
    [analysisId, onLinkSense],
  );
  const handleUnlinkSense = useCallback(
    (keepGloss?: string) => onUnlinkSense(analysisId, keepGloss),
    [analysisId, onUnlinkSense],
  );
  const handleAdoptSenseGloss = useCallback(
    (senseGloss: string) => onAdoptSenseGloss(analysisId, senseGloss),
    [analysisId, onAdoptSenseGloss],
  );

  /**
   * Scrolls the row into view each time `revealRequest` takes a new value, so a re-render that
   * leaves it unchanged never drags a reader back.
   */
  const revealRef = useCallback(
    (el: HTMLLIElement | null) => {
      /* v8 ignore next -- jsdom implements no layout, so scrollIntoView is absent on the element */
      if (revealRequest) el?.scrollIntoView?.({ block: 'nearest' });
    },
    [revealRequest],
  );

  return (
    <li
      ref={revealRef}
      className={`tw:col-span-full tw:grid tw:grid-cols-subgrid tw:border-b tw:border-border ${
        isSelected ? 'tw:bg-accent/50' : ''
      }`}
      data-analysis-id={row.analysisId}
      data-selected={String(isSelected)}
      data-testid="catalog-row"
    >
      <CatalogRowHeader
        analysisLanguage={analysisLanguage}
        isChecked={isChecked}
        isSelected={isSelected}
        isNotInText={isNotInText}
        localizedStrings={localizedStrings}
        onAdoptSenseGloss={handleAdoptSenseGloss}
        onCheckedChange={onCheckedChange}
        onLinkSense={handleLinkSense}
        onSelect={handleSelect}
        onUnlinkSense={handleUnlinkSense}
        row={row}
        usageCountInBookLabel={usageCountInBookLabel}
      />
    </li>
  );
}

/** Memoized version of {@link CatalogRowView}; use in render-stable row lists. */
const MemoizedCatalogRowView = memo(CatalogRowView);
export default MemoizedCatalogRowView;
