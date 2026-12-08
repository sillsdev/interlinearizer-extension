import { Circle, CircleCheck, CircleDashed } from 'lucide-react';
import {
  Button,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useTruncationTooltip,
} from 'platform-bible-react';
import type { LanguageStrings } from 'platform-bible-utils';
import { memo } from 'react';
import type { ConcordanceRowSummary } from '../services/sessionConcordanceHandlers';
import type { ConcordanceStatus } from '../utils/concordance';
import LocalizedTooltip from './LocalizedTooltip';

/** The id of the detail pane, which each row of the list names as what it controls. */
export const CONCORDANCE_DETAIL_ID = 'concordance-row-detail';

/** Localized string keys {@link ConcordanceStatusIcon} renders. */
export const CONCORDANCE_STATUS_STRING_KEYS = [
  '%interlinearizer_concordance_status_analyzed%',
  '%interlinearizer_concordance_status_partlyAnalyzed%',
  '%interlinearizer_concordance_status_unanalyzed%',
] as const satisfies `%${string}%`[];

/**
 * Localized string keys a row renders, resolved above the list and handed down so the list asks
 * once rather than once per form.
 */
export const CONCORDANCE_ROW_STRING_KEYS = [
  '%interlinearizer_concordance_occurrenceCount%',
  ...CONCORDANCE_STATUS_STRING_KEYS,
] as const satisfies `%${string}%`[];

/** The label naming each status, for readers who cannot tell the icons apart. */
const STATUS_LABEL_KEYS = {
  analyzed: '%interlinearizer_concordance_status_analyzed%',
  partlyAnalyzed: '%interlinearizer_concordance_status_partlyAnalyzed%',
  unanalyzed: '%interlinearizer_concordance_status_unanalyzed%',
} as const satisfies Record<ConcordanceStatus, (typeof CONCORDANCE_STATUS_STRING_KEYS)[number]>;

/** Tells the statuses apart by shape. */
const STATUS_ICONS = {
  analyzed: CircleCheck,
  partlyAnalyzed: CircleDashed,
  unanalyzed: Circle,
} as const satisfies Record<ConcordanceStatus, unknown>;

/**
 * How much of a form is analyzed, as an icon whose shape tells the statuses apart, named for screen
 * readers and in a tooltip.
 */
export function ConcordanceStatusIcon({
  status,
  localizedStrings,
}: Readonly<{ status: ConcordanceStatus; localizedStrings: LanguageStrings }>) {
  const statusLabel = localizedStrings[STATUS_LABEL_KEYS[status]];
  const StatusIcon = STATUS_ICONS[status];
  return (
    <LocalizedTooltip label={statusLabel}>
      <span
        className="tw:shrink-0 tw:self-center tw:text-muted-foreground"
        data-status={status}
        data-testid="concordance-status"
      >
        <StatusIcon aria-hidden className="tw:size-3" />
        <span className="tw:sr-only">{statusLabel}</span>
      </span>
    </LocalizedTooltip>
  );
}

/** Props for {@link ConcordanceRowView}. */
type ConcordanceRowViewProps = Readonly<{
  row: ConcordanceRowSummary;
  /** Finished label for `row.occurrenceCountInBook`, naming the book that count was taken in. */
  occurrenceCountInBookLabel: string;
  /** Whether this form's detail is showing below the list. */
  isSelected: boolean;
  /** Shows this form's detail below the list. */
  onSelect: (form: string) => void;
  /** Resolved localizations covering at least {@link CONCORDANCE_ROW_STRING_KEYS}. */
  localizedStrings: LanguageStrings;
  /** BCP 47 tag of the source text, so the form renders as that language. */
  sourceLanguageTag: string;
}>;

/**
 * One form in the concordance: how often it occurs, in the whole text and in the current book, and
 * how much of that is analyzed. Picking it shows its occurrences below the list.
 */
function ConcordanceRowView({
  row,
  occurrenceCountInBookLabel,
  isSelected,
  onSelect,
  localizedStrings,
  sourceLanguageTag,
}: ConcordanceRowViewProps) {
  const occurrenceCountLabel = localizedStrings['%interlinearizer_concordance_occurrenceCount%'];

  const formTooltip = useTruncationTooltip<HTMLSpanElement>();

  return (
    <li
      className={`tw:flex tw:flex-col tw:border-b tw:border-border ${
        isSelected ? 'tw:bg-accent/50' : ''
      }`}
      data-form={row.form}
      data-selected={String(isSelected)}
      data-testid="concordance-row"
    >
      {/*
        Carries no `aria-label`: a name on a button overrides its content, so one here would
        announce every row alike and suppress the form each lists.
      */}
      <Button
        aria-controls={CONCORDANCE_DETAIL_ID}
        aria-current={isSelected || undefined}
        className="tw:flex tw:h-auto tw:w-full tw:items-baseline tw:justify-start tw:gap-2 tw:rounded-none tw:px-3 tw:py-2 tw:text-start tw:font-normal"
        data-testid="concordance-row-button"
        onClick={() => onSelect(row.form)}
        type="button"
        variant="ghost"
      >
        <ConcordanceStatusIcon localizedStrings={localizedStrings} status={row.status} />
        <Tooltip open={formTooltip.open}>
          <TooltipTrigger asChild>
            <span
              ref={formTooltip.ref}
              className="tw:flex-1 tw:min-w-0 tw:truncate tw:font-medium"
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
        <LocalizedTooltip label={occurrenceCountLabel}>
          <span className="tw:text-xs tw:tabular-nums" data-testid="concordance-row-count">
            {row.occurrenceCount}
            <span className="tw:sr-only">{` ${occurrenceCountLabel}`}</span>
          </span>
        </LocalizedTooltip>
        <LocalizedTooltip label={occurrenceCountInBookLabel}>
          <span
            className="tw:text-xs tw:tabular-nums tw:text-muted-foreground"
            data-testid="concordance-row-count-in-book"
          >
            {row.occurrenceCountInBook}
            <span className="tw:sr-only">{` ${occurrenceCountInBookLabel}`}</span>
          </span>
        </LocalizedTooltip>
      </Button>
    </li>
  );
}

/** Memoized version of {@link ConcordanceRowView}; use in render-stable row lists. */
const MemoizedConcordanceRowView = memo(ConcordanceRowView);
export default MemoizedConcordanceRowView;
