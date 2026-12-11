import { ListFilter } from 'lucide-react';
import {
  Button,
  Checkbox,
  Input,
  Label,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from 'platform-bible-react';
import { formatReplacementString, type LanguageStrings } from 'platform-bible-utils';
import { useId, useState } from 'react';
import {
  CONCORDANCE_STATUSES,
  type ConcordanceFilters,
  type ConcordanceStatus,
} from '../utils/concordance';

/** What each status is called where the filter offers it. */
const STATUS_LABEL_KEYS = {
  unanalyzed: '%interlinearizer_concordance_status_unanalyzed%',
  partlyAnalyzed: '%interlinearizer_concordance_status_partlyAnalyzed%',
  analyzed: '%interlinearizer_concordance_status_analyzed%',
} as const satisfies Record<ConcordanceStatus, `%${string}%`>;

/** Localized string keys the filter controls render. */
export const CONCORDANCE_FILTER_STRING_KEYS = [
  '%interlinearizer_concordance_filters%',
  '%interlinearizer_concordance_filtersActive%',
  '%interlinearizer_concordance_filter_status%',
  '%interlinearizer_concordance_filter_minOccurrences%',
  '%interlinearizer_concordance_filter_maxOccurrences%',
  ...Object.values(STATUS_LABEL_KEYS),
] as const satisfies `%${string}%`[];

/**
 * A field for one occurrence bound, which applies each count typed into it. Clearing it lifts the
 * bound; text that is no count leaves the bound as it was.
 */
function BoundField({
  bound,
  label,
  onChange,
  testId,
}: Readonly<{
  bound: number | undefined;
  label: string;
  onChange: (bound: number | undefined) => void;
  testId: string;
}>) {
  const inputId = useId();
  const [text, setText] = useState(bound === undefined ? '' : String(bound));
  return (
    <div className="tw:flex tw:items-center tw:justify-between tw:gap-4">
      <Label className="tw:text-sm" htmlFor={inputId}>
        {label}
      </Label>
      <Input
        className="tw:h-8 tw:w-20"
        data-testid={testId}
        id={inputId}
        min={0}
        onChange={(e) => {
          const typed = e.target.value;
          setText(typed);
          // A partial entry such as `-` reads as empty, but leaves the bound as it was.
          if (e.target.validity.badInput) return;
          if (typed.trim() === '') onChange(undefined);
          else if (Number.isInteger(Number(typed)) && Number(typed) >= 0) onChange(Number(typed));
        }}
        type="number"
        value={text}
      />
    </div>
  );
}

/** Props for {@link ConcordanceFilterPopover}. */
type ConcordanceFilterPopoverProps = Readonly<{
  /** The filters currently narrowing the listing. */
  filters: ConcordanceFilters;
  /** Records a new set of filters. */
  onFiltersChange: (filters: ConcordanceFilters) => void;
  /** Resolved localizations covering at least {@link CONCORDANCE_FILTER_STRING_KEYS}. */
  localizedStrings: LanguageStrings;
}>;

/**
 * The concordance's filters, behind one control as the catalog's are. The button names how many are
 * active, so that a narrowed list does not pass for a short text.
 */
export default function ConcordanceFilterPopover({
  filters,
  onFiltersChange,
  localizedStrings,
}: ConcordanceFilterPopoverProps) {
  const [isOpen, setIsOpen] = useState(false);
  const filtersLabel = localizedStrings['%interlinearizer_concordance_filters%'];
  const statusGroupId = useId();

  const activeCount = [
    Boolean(filters.statuses?.length),
    filters.minOccurrences !== undefined || filters.maxOccurrences !== undefined,
  ].filter(Boolean).length;

  const statuses = filters.statuses ?? [];

  return (
    <Popover onOpenChange={setIsOpen} open={isOpen}>
      <PopoverTrigger asChild>
        <Button
          className="tw:shrink-0"
          data-testid="concordance-filters-button"
          size="sm"
          variant="ghost"
        >
          <ListFilter className="tw:size-4" />
          {activeCount === 0
            ? filtersLabel
            : formatReplacementString(
                localizedStrings['%interlinearizer_concordance_filtersActive%'],
                { count: activeCount },
              )}
        </Button>
      </PopoverTrigger>

      {/* Mounted only while open, so the bound fields start from the filters each time. */}
      {isOpen && (
        <PopoverContent
          align="end"
          aria-label={filtersLabel}
          className="tw:flex tw:w-auto tw:min-w-56 tw:flex-col tw:gap-3"
          data-testid="concordance-filters-panel"
        >
          <div
            aria-labelledby={statusGroupId}
            className="tw:flex tw:flex-col tw:gap-2"
            role="group"
          >
            <span className="tw:text-sm tw:font-medium" id={statusGroupId}>
              {localizedStrings['%interlinearizer_concordance_filter_status%']}
            </span>
            {CONCORDANCE_STATUSES.map((status) => (
              <StatusChoice
                key={status}
                isChecked={statuses.includes(status)}
                label={localizedStrings[STATUS_LABEL_KEYS[status]]}
                onChange={(isChecked) =>
                  onFiltersChange({
                    ...filters,
                    statuses: isChecked
                      ? CONCORDANCE_STATUSES.filter((s) => s === status || statuses.includes(s))
                      : statuses.filter((s) => s !== status),
                  })
                }
                testId={`concordance-filter-status-${status}`}
              />
            ))}
          </div>

          <BoundField
            bound={filters.minOccurrences}
            label={localizedStrings['%interlinearizer_concordance_filter_minOccurrences%']}
            onChange={(minOccurrences) => onFiltersChange({ ...filters, minOccurrences })}
            testId="concordance-filter-min"
          />
          <BoundField
            bound={filters.maxOccurrences}
            label={localizedStrings['%interlinearizer_concordance_filter_maxOccurrences%']}
            onChange={(maxOccurrences) => onFiltersChange({ ...filters, maxOccurrences })}
            testId="concordance-filter-max"
          />
        </PopoverContent>
      )}
    </Popover>
  );
}

/** One status the filter can keep, as a labeled checkbox. */
function StatusChoice({
  isChecked,
  label,
  onChange,
  testId,
}: Readonly<{
  isChecked: boolean;
  label: string;
  onChange: (isChecked: boolean) => void;
  testId: string;
}>) {
  const checkboxId = useId();
  return (
    <div className="tw:flex tw:items-center tw:gap-2">
      <Checkbox
        checked={isChecked}
        data-testid={testId}
        id={checkboxId}
        onCheckedChange={(checked) => onChange(checked === true)}
      />
      <Label className="tw:cursor-pointer tw:text-sm" htmlFor={checkboxId}>
        {label}
      </Label>
    </div>
  );
}
