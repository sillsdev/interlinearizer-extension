import { Checkbox, Input, Label } from 'platform-bible-react';
import { formatReplacementStringToArray, type LanguageStrings } from 'platform-bible-utils';
import { useId, useState } from 'react';
import FilterPopover from './FilterPopover';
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
  '%interlinearizer_concordance_filter_occurrences%',
  '%interlinearizer_concordance_filter_anyOccurrences%',
  ...Object.values(STATUS_LABEL_KEYS),
] as const satisfies `%${string}%`[];

/**
 * A field for one occurrence bound, which applies each count typed into it. Clearing the field
 * lifts the bound. Text that is not a count leaves the bound as it was.
 */
function BoundField({
  bound,
  label,
  onChange,
  placeholder,
  testId,
}: Readonly<{
  bound: number | undefined;
  /** Names the field for assistive technology; the field shows no label of its own. */
  label: string;
  onChange: (bound: number | undefined) => void;
  placeholder: string;
  testId: string;
}>) {
  const [text, setText] = useState(bound === undefined ? '' : String(bound));
  return (
    <Input
      aria-label={label}
      className="tw:h-8 tw:w-16"
      data-testid={testId}
      min={0}
      onChange={(e) => {
        const typed = e.target.value;
        setText(typed);
        // A partial entry such as `-` reads as empty, but leaves the bound as it was.
        if (e.target.validity.badInput) return;
        if (typed.trim() === '') onChange(undefined);
        else if (Number.isInteger(Number(typed)) && Number(typed) >= 0) onChange(Number(typed));
      }}
      placeholder={placeholder}
      type="number"
      value={text}
    />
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

/** The concordance's filters. */
export default function ConcordanceFilterPopover({
  filters,
  onFiltersChange,
  localizedStrings,
}: ConcordanceFilterPopoverProps) {
  const filtersLabel = localizedStrings['%interlinearizer_concordance_filters%'];
  const statusGroupId = useId();

  const activeCount = [
    Boolean(filters.statuses?.length),
    filters.minOccurrences !== undefined || filters.maxOccurrences !== undefined,
  ].filter(Boolean).length;

  const statuses = filters.statuses ?? [];
  const anyCount = localizedStrings['%interlinearizer_concordance_filter_anyOccurrences%'];

  return (
    <FilterPopover
      activeCount={activeCount}
      activeLabel={localizedStrings['%interlinearizer_concordance_filtersActive%']}
      label={filtersLabel}
      testIdPrefix="concordance-filters"
    >
      <div aria-labelledby={statusGroupId} className="tw:flex tw:flex-col tw:gap-2" role="group">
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

      <div
        className="tw:flex tw:items-center tw:gap-2 tw:text-sm"
        data-testid="concordance-filter-occurrences"
      >
        {formatReplacementStringToArray(
          localizedStrings['%interlinearizer_concordance_filter_occurrences%'],
          {
            min: (
              <BoundField
                key="min"
                bound={filters.minOccurrences}
                label={localizedStrings['%interlinearizer_concordance_filter_minOccurrences%']}
                onChange={(minOccurrences) => onFiltersChange({ ...filters, minOccurrences })}
                placeholder={anyCount}
                testId="concordance-filter-min"
              />
            ),
            max: (
              <BoundField
                key="max"
                bound={filters.maxOccurrences}
                label={localizedStrings['%interlinearizer_concordance_filter_maxOccurrences%']}
                onChange={(maxOccurrences) => onFiltersChange({ ...filters, maxOccurrences })}
                placeholder={anyCount}
                testId="concordance-filter-max"
              />
            ),
          },
        )}
      </div>
    </FilterPopover>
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
