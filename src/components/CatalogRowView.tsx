import type { SenseCandidate } from 'interlinearizer/lexicon';
import { SearchX, TriangleAlert } from 'lucide-react';
import {
  Button,
  Checkbox,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useTruncationTooltip,
} from 'platform-bible-react';
import { formatReplacementString, type LanguageStrings } from 'platform-bible-utils';
import { memo, useCallback } from 'react';
import type { CatalogPageRow } from '../services/catalogPages';
import { resolvedOrEmpty } from '../utils/localized-strings';
import { useAnalysisReadOnly } from './AnalysisStore';
import CatalogSenseControl, { SENSE_CONTROL_STRING_KEYS } from './CatalogSenseControl';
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
  '%interlinearizer_analysisCatalog_usageCount%',
  '%interlinearizer_analysisCatalog_staleCount%',
  '%interlinearizer_analysisCatalog_notInText%',
  ...SENSE_CONTROL_STRING_KEYS,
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
  /** Finished label for `row.usageCountInBook`, naming the book that count was taken against. */
  usageCountInBookLabel: string;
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
 * One analysis in the catalog: its check box, and the button naming the analysis by its surface
 * form, gloss, and usage counts — the whole draft's beside the current book's. Beside the surface
 * form sits the control for the analysis's lexicon sense link. Where the analysis stores no gloss,
 * the linked sense's gloss is shown in its place. Picking the row shows the controls for editing
 * the analysis, and the places it is applied, below the list.
 */
function CatalogRowView({
  row,
  usageCountInBookLabel,
  isSelected,
  onSelect,
  detailId,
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
  // The sense control is handed callbacks already carrying this row's id, so it never needs the id
  // itself.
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

  const readOnly = useAnalysisReadOnly();
  const usageCountLabel = localizedStrings['%interlinearizer_analysisCatalog_usageCount%'];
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
    <li
      ref={revealRef}
      className={`tw:col-span-full tw:grid tw:grid-cols-subgrid tw:border-b tw:border-border ${
        isSelected ? 'tw:bg-accent/50' : ''
      }`}
      data-analysis-id={row.analysisId}
      data-selected={String(isSelected)}
      data-testid="catalog-row"
    >
      {/* Highlighted here rather than on the button, so the highlight takes in the checkbox too. */}
      <div
        className={`tw:col-span-full tw:grid tw:grid-cols-subgrid tw:items-center tw:ps-3 tw:pe-3 tw:hover:bg-muted tw:dark:hover:bg-muted/50 ${
          isSelected ? 'tw:bg-muted' : ''
        }`}
      >
        {onCheckedChange && (
          <Checkbox
            aria-label={formatReplacementString(
              localizedStrings['%interlinearizer_analysisCatalog_check%'],
              { form: row.surfaceText, gloss: glossLabel },
            )}
            checked={isChecked}
            // Narrows the box's default hit area, which otherwise reaches past its end margin onto the
            // surface form.
            className="tw:col-start-1 tw:row-start-1 tw:me-2 tw:after:-inset-x-1"
            data-testid="catalog-row-check"
            onCheckedChange={(checked: boolean) => onCheckedChange(row.analysisId, checked)}
          />
        )}
        {/*
          A sibling of the button rather than a child: a button may not hold a button, and a click
          here must not pick the row. It sits in the column that the button's grid leaves empty
          after the surface form, stacked above the button.
        */}
        <CatalogSenseControl
          analysisLanguage={analysisLanguage}
          className="tw:col-start-3 tw:row-start-1 tw:relative tw:z-10 tw:self-center"
          form={row.surfaceText}
          gloss={row.gloss}
          localizedStrings={localizedStrings}
          onAdopt={handleAdoptSenseGloss}
          onLink={handleLinkSense}
          onUnlink={handleUnlinkSense}
          readOnly={readOnly}
          senseRef={row.glossSenseRef}
        />
        {/*
          Carries no `aria-label`: a name on a button overrides its content, so one here would
          announce every row alike and suppress the analysis each lists.
        */}
        <Button
          aria-controls={detailId}
          aria-current={isSelected || undefined}
          // Overrides the platform button's own box: this is a row of the list, not a control
          // sitting in one.
          className="tw:col-[2/-1] tw:row-start-1 tw:grid tw:grid-cols-subgrid tw:h-auto tw:items-baseline tw:gap-0 tw:rounded-none tw:px-0 tw:py-2 tw:text-start tw:font-normal tw:hover:bg-transparent tw:dark:hover:bg-transparent"
          data-testid="catalog-row-button"
          onClick={handleSelect}
          type="button"
          variant="ghost"
        >
          <Tooltip open={surfaceTooltip.open}>
            <TooltipTrigger asChild>
              <span
                ref={surfaceTooltip.ref}
                className="tw:min-w-0 tw:truncate tw:font-medium"
                data-testid="catalog-row-surface"
                onPointerEnter={surfaceTooltip.onPointerEnter}
                onPointerLeave={surfaceTooltip.onPointerLeave}
              >
                {row.surfaceText}
              </span>
            </TooltipTrigger>
            <TooltipContent>{row.surfaceText}</TooltipContent>
          </Tooltip>
          {/* Starts after the column that the sense control occupies. */}
          <span className="tw:col-start-3 tw:ms-2 tw:flex tw:min-w-0 tw:items-baseline tw:gap-1">
            <Tooltip open={glossTooltip.open}>
              <TooltipTrigger asChild>
                <span
                  ref={glossTooltip.ref}
                  className="tw:min-w-0 tw:truncate tw:text-sm tw:text-muted-foreground"
                  data-testid="catalog-row-gloss"
                  onPointerEnter={glossTooltip.onPointerEnter}
                  onPointerLeave={glossTooltip.onPointerLeave}
                >
                  {glossLabel}
                </span>
              </TooltipTrigger>
              <TooltipContent>{glossLabel}</TooltipContent>
            </Tooltip>
          </span>
          <LocalizedTooltip label={usageCountLabel}>
            <span
              className="tw:ms-2 tw:text-end tw:text-xs tw:tabular-nums"
              data-testid="catalog-row-usage-count"
            >
              {row.usageCount}
              <span className="tw:sr-only">{` ${usageCountLabel}`}</span>
            </span>
          </LocalizedTooltip>
          <LocalizedTooltip label={usageCountInBookLabel}>
            <span
              className="tw:ms-2 tw:text-end tw:text-xs tw:tabular-nums tw:text-muted-foreground"
              data-testid="catalog-row-usage-count-in-book"
            >
              {row.usageCountInBook}
              <span className="tw:sr-only">{` ${usageCountInBookLabel}`}</span>
            </span>
          </LocalizedTooltip>
          {row.staleCount > 0 && (
            <LocalizedTooltip label={staleCountLabel}>
              <span
                className="tw:ms-2 tw:flex tw:items-center tw:justify-end tw:gap-0.5 tw:text-xs tw:tabular-nums tw:gloss-stale"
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
              {/* Placed in the last column, because the stale count before it may be absent. */}
              <span
                className="tw:col-[-2/-1] tw:ms-2 tw:flex tw:items-center tw:text-xs tw:gloss-stale"
                data-testid="catalog-row-not-in-text"
              >
                <SearchX className="tw:size-3" />
                <span className="tw:sr-only">{` ${notInTextLabel}`}</span>
              </span>
            </LocalizedTooltip>
          )}
        </Button>
      </div>
    </li>
  );
}

/** Memoized version of {@link CatalogRowView}; use in render-stable row lists. */
const MemoizedCatalogRowView = memo(CatalogRowView);
export default MemoizedCatalogRowView;
