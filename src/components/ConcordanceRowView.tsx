import {
  TableCell,
  TableRow,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useTruncationTooltip,
} from 'platform-bible-react';
import type { LanguageStrings } from 'platform-bible-utils';
import { memo, useCallback } from 'react';
import type { ConcordanceRowSummary } from '../services/sessionConcordanceHandlers';
import ConcordanceStatusIcon, { CONCORDANCE_STATUS_STRING_KEYS } from './ConcordanceStatusIcon';

/**
 * Localized string keys a row renders, resolved above the list and handed down so the list asks
 * once rather than once per form.
 */
export const CONCORDANCE_ROW_STRING_KEYS = [
  ...CONCORDANCE_STATUS_STRING_KEYS,
] as const satisfies `%${string}%`[];

/** Props for {@link ConcordanceRowView}. */
type ConcordanceRowViewProps = Readonly<{
  row: ConcordanceRowSummary;
  /** Whether this form's detail is showing below the list. */
  isSelected: boolean;
  /** Shows this form's detail below the list. */
  onSelect: (form: string) => void;
  /** Resolved localizations covering at least {@link CONCORDANCE_ROW_STRING_KEYS}. */
  localizedStrings: LanguageStrings;
  /** BCP 47 tag of the source text, so the form renders as that language. */
  sourceLanguageTag: string;
  /** DOM id of the pane that shows the picked form's detail. */
  detailId: string;
  /** Whether the row shows the whole text's count beside the scope's count. */
  showsTotal: boolean;
  /** Asks for the row to be scrolled into view, each new value asking again. */
  revealRequest?: object;
}>;

/**
 * One form in the concordance, as a row of its table: how much of it is analyzed, and how often it
 * occurs, within the scope and in the whole text. Focusing the row, by a click or from the
 * keyboard, picks it, showing its occurrences below the list.
 */
function ConcordanceRowView({
  row,
  isSelected,
  onSelect,
  localizedStrings,
  sourceLanguageTag,
  detailId,
  showsTotal,
  revealRequest,
}: ConcordanceRowViewProps) {
  const formTooltip = useTruncationTooltip<HTMLSpanElement>();
  const { form } = row;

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

  return (
    <TableRow
      ref={revealRef}
      aria-controls={detailId}
      aria-current={isSelected || undefined}
      className="tw:cursor-pointer"
      data-form={row.form}
      data-selected={String(isSelected)}
      data-state={isSelected ? 'selected' : undefined}
      data-testid="concordance-row"
      onSelect={() => onSelect(form)}
      setFocusAlsoRunsSelect
    >
      <TableCell className="tw:w-8 tw:py-1.5 tw:ps-3 tw:pe-0">
        <ConcordanceStatusIcon localizedStrings={localizedStrings} status={row.status} />
      </TableCell>
      <TableCell className="tw:py-1.5 tw:ps-2.5 tw:font-medium">
        <Tooltip open={formTooltip.open}>
          <TooltipTrigger asChild>
            <span
              ref={formTooltip.ref}
              className="tw:block tw:min-w-0 tw:truncate"
              data-testid="concordance-row-form"
              dir="auto"
              lang={sourceLanguageTag}
              onPointerEnter={formTooltip.onPointerEnter}
              onPointerLeave={formTooltip.onPointerLeave}
            >
              {row.displayText}
            </span>
          </TooltipTrigger>
          <TooltipContent>{row.displayText}</TooltipContent>
        </Tooltip>
      </TableCell>
      <TableCell
        className="tw:py-1.5 tw:pe-3 tw:text-end tw:tabular-nums"
        data-testid="concordance-row-count-in-scope"
      >
        {row.occurrenceCountInScope}
      </TableCell>
      {showsTotal && (
        <TableCell
          className="tw:py-1.5 tw:pe-3 tw:text-end tw:tabular-nums tw:text-muted-foreground"
          data-testid="concordance-row-count"
        >
          {row.occurrenceCount}
        </TableCell>
      )}
    </TableRow>
  );
}

/** Memoized version of {@link ConcordanceRowView}; use in render-stable row lists. */
const MemoizedConcordanceRowView = memo(ConcordanceRowView);
export default MemoizedConcordanceRowView;
