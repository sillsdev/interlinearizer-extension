import { SearchX, TriangleAlert } from 'lucide-react';
import {
  Checkbox,
  TableCell,
  TableRow,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useTruncationTooltip,
} from 'platform-bible-react';
import { formatReplacementString, type LanguageStrings } from 'platform-bible-utils';
import { memo, useCallback, type SyntheticEvent } from 'react';
import type { CatalogPageRow } from '../services/catalogPages';
import { resolvedOrEmpty } from '../utils/localized-strings';
import { useDisplayedGloss } from './LexiconSenses';
import LocalizedTooltip from './LocalizedTooltip';

/**
 * Localized string keys a row renders. Every row asks for the same strings, and subscribing per row
 * would be a subscription per analysis in the draft, so they are resolved above the list and handed
 * down.
 */
export const ROW_STRING_KEYS = [
  '%interlinearizer_analysisCatalog_check%',
  '%interlinearizer_analysisCatalog_noGloss%',
  '%interlinearizer_analysisCatalog_staleCount%',
  '%interlinearizer_analysisCatalog_notInText%',
] as const satisfies `%${string}%`[];

/** Props for {@link CatalogRowView}. */
type CatalogRowViewProps = Readonly<{
  /** The analysis this row lists. */
  row: Pick<
    CatalogPageRow,
    | 'analysisId'
    | 'surfaceText'
    | 'gloss'
    | 'glossSenseRef'
    | 'usageCount'
    | 'usageCountInBook'
    | 'staleCount'
  >;
  /** Whether this row's detail is showing below the list. */
  isSelected: boolean;
  /** Shows this row's detail below the list. */
  onSelect: (analysisId: string) => void;
  /** DOM id of the pane that shows the picked row's detail. */
  detailId: string;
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
  /** BCP 47 tag that `row.gloss` and a linked sense's gloss are read in. */
  analysisLanguage: string;
  /** Asks for the row to be scrolled into view, each new value asking again. */
  revealRequest?: object;
}>;

/**
 * One analysis in the catalog, as a row of {@link CatalogList}'s table. It shows the analysis's
 * check box, surface form, gloss and usage counts, and marks a form that went stale or that the
 * text lacks. Where the analysis stores no gloss, the linked sense's gloss is shown in its place.
 * Focusing the row, by a click or from the keyboard, picks it and shows the analysis's controls and
 * places below the list.
 */
function CatalogRowView({
  row,
  isSelected,
  onSelect,
  detailId,
  isChecked,
  onCheckedChange,
  isNotInText,
  localizedStrings,
  analysisLanguage,
  revealRequest,
}: CatalogRowViewProps) {
  const { analysisId } = row;
  // Focus that moves onto the check box also reaches the row's handler, and must not pick the row.
  const handleFocus = useCallback(
    (event: SyntheticEvent<HTMLTableRowElement>) => {
      if (event.target === event.currentTarget) onSelect(analysisId);
    },
    [analysisId, onSelect],
  );

  /**
   * Scrolls the row into view each time `revealRequest` takes a new value, so a re-render that
   * leaves it unchanged never drags a reader back.
   */
  const revealRef = useCallback(
    (el: HTMLTableRowElement | null) => {
      /* v8 ignore next -- jsdom implements no layout, so scrollIntoView is absent on the element */
      if (revealRequest) el?.scrollIntoView?.({ block: 'nearest' });
    },
    [revealRequest],
  );

  const staleCountLabel = localizedStrings['%interlinearizer_analysisCatalog_staleCount%'];
  const notInTextLabel = localizedStrings['%interlinearizer_analysisCatalog_notInText%'];

  const { text: displayedGloss } = useDisplayedGloss(
    row.gloss,
    row.glossSenseRef,
    analysisLanguage,
  );
  // This is visible cell text, so blanking an unresolved key would empty the gloss column. The em
  // dash reads as "no gloss" in any language and stands in until the lookup lands.
  const glossLabel =
    displayedGloss ||
    resolvedOrEmpty(localizedStrings['%interlinearizer_analysisCatalog_noGloss%']) ||
    '—';

  // One tooltip each rather than one for the row: either column may be the clipped one, and a
  // tooltip is worth opening only over the text that is actually cut off.
  const surfaceTooltip = useTruncationTooltip<HTMLSpanElement>();
  const glossTooltip = useTruncationTooltip<HTMLSpanElement>();

  return (
    <TableRow
      ref={revealRef}
      aria-controls={detailId}
      aria-current={isSelected || undefined}
      className="tw:cursor-pointer"
      data-analysis-id={row.analysisId}
      data-selected={String(isSelected)}
      data-state={isSelected ? 'selected' : undefined}
      data-testid="catalog-row"
      onSelect={handleFocus}
      setFocusAlsoRunsSelect
    >
      {onCheckedChange && (
        <TableCell className="tw:w-8 tw:py-1.5 tw:ps-3 tw:pe-0">
          <Checkbox
            aria-label={formatReplacementString(
              localizedStrings['%interlinearizer_analysisCatalog_check%'],
              { form: row.surfaceText, gloss: glossLabel },
            )}
            checked={isChecked}
            // Narrowed because the platform's hit area reaches past this cell, which would make a
            // click on the form a check.
            className="tw:after:-inset-x-1"
            data-testid="catalog-row-check"
            onCheckedChange={(checked: boolean) => onCheckedChange(row.analysisId, checked)}
          />
        </TableCell>
      )}
      <TableCell
        className={`tw:py-1.5 tw:font-medium ${onCheckedChange ? 'tw:ps-2.5' : 'tw:ps-3.5'}`}
      >
        <span className="tw:flex tw:min-w-0 tw:items-center tw:gap-1.5">
          <Tooltip open={surfaceTooltip.open}>
            <TooltipTrigger asChild>
              <span
                ref={surfaceTooltip.ref}
                className="tw:min-w-0 tw:truncate"
                data-testid="catalog-row-surface"
                onPointerEnter={surfaceTooltip.onPointerEnter}
                onPointerLeave={surfaceTooltip.onPointerLeave}
              >
                {row.surfaceText}
              </span>
            </TooltipTrigger>
            <TooltipContent>{row.surfaceText}</TooltipContent>
          </Tooltip>
          {row.staleCount > 0 && (
            <LocalizedTooltip label={staleCountLabel}>
              <span
                className="tw:flex tw:shrink-0 tw:items-center tw:gap-0.5 tw:text-xs tw:font-normal tw:tabular-nums tw:gloss-stale"
                data-testid="catalog-row-stale-count"
              >
                <TriangleAlert className="tw:size-3" />
                {row.staleCount}
                <span className="tw:sr-only">{` ${staleCountLabel}`}</span>
              </span>
            </LocalizedTooltip>
          )}
          {isNotInText && (
            <LocalizedTooltip label={notInTextLabel}>
              <span
                className="tw:flex tw:shrink-0 tw:items-center tw:text-xs tw:gloss-stale"
                data-testid="catalog-row-not-in-text"
              >
                <SearchX className="tw:size-3" />
                <span className="tw:sr-only">{` ${notInTextLabel}`}</span>
              </span>
            </LocalizedTooltip>
          )}
        </span>
      </TableCell>
      <TableCell className="tw:py-1.5 tw:ps-2.5">
        <Tooltip open={glossTooltip.open}>
          <TooltipTrigger asChild>
            <span
              ref={glossTooltip.ref}
              className="tw:block tw:min-w-0 tw:truncate tw:text-muted-foreground"
              data-testid="catalog-row-gloss"
              onPointerEnter={glossTooltip.onPointerEnter}
              onPointerLeave={glossTooltip.onPointerLeave}
            >
              {glossLabel}
            </span>
          </TooltipTrigger>
          <TooltipContent>{glossLabel}</TooltipContent>
        </Tooltip>
      </TableCell>
      <TableCell
        className="tw:py-1.5 tw:pe-3 tw:text-end tw:tabular-nums"
        data-testid="catalog-row-usage-count-in-book"
      >
        {row.usageCountInBook}
      </TableCell>
      <TableCell
        className="tw:py-1.5 tw:pe-3 tw:text-end tw:tabular-nums tw:text-muted-foreground"
        data-testid="catalog-row-usage-count"
      >
        {row.usageCount}
      </TableCell>
    </TableRow>
  );
}

/** Memoized version of {@link CatalogRowView}; use in render-stable row lists. */
const MemoizedCatalogRowView = memo(CatalogRowView);
export default MemoizedCatalogRowView;
