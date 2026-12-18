import {
  SearchBar,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from 'platform-bible-react';
import { formatReplacementString, type LanguageStrings } from 'platform-bible-utils';
import {
  CONCORDANCE_SCOPE_KINDS,
  CONCORDANCE_SEARCH_FIELDS,
  CONCORDANCE_SORTS,
  type ConcordanceFilters,
  type ConcordanceScopeKind,
  type ConcordanceSearchField,
  type ConcordanceSort,
} from '../utils/concordance';
import ConcordanceFilterPopover, {
  CONCORDANCE_FILTER_STRING_KEYS,
} from './ConcordanceFilterPopover';
import SortSelect from './SortSelect';

/** What each sort is called in the sort control. */
const SORT_LABEL_KEYS = {
  occurrenceCount: '%interlinearizer_concordance_sort_occurrenceCount%',
  occurrenceCountInScope: '%interlinearizer_concordance_sort_occurrenceCountInScope%',
  firstOccurrence: '%interlinearizer_concordance_sort_firstOccurrence%',
  form: '%interlinearizer_concordance_sort_form%',
} as const satisfies Record<ConcordanceSort, `%${string}%`>;

/** What each scope is called in the scope control. */
const SCOPE_LABEL_KEYS = {
  segment: '%interlinearizer_concordance_scope_segment%',
  section: '%interlinearizer_concordance_scope_section%',
  chapter: '%interlinearizer_concordance_scope_chapter%',
  book: '%interlinearizer_concordance_scope_book%',
  text: '%interlinearizer_concordance_scope_text%',
} as const satisfies Record<ConcordanceScopeKind, `%${string}%`>;

/**
 * The label of each search field in the field control, and the search box's placeholder while that
 * field is chosen.
 */
const SEARCH_FIELD_KEYS = {
  surfaceForm: {
    label: '%interlinearizer_concordance_searchField_surfaceForm%',
    placeholder: '%interlinearizer_concordance_searchPlaceholder_surfaceForm%',
  },
  gloss: {
    label: '%interlinearizer_concordance_searchField_gloss%',
    placeholder: '%interlinearizer_concordance_searchPlaceholder_gloss%',
  },
} as const satisfies Record<
  ConcordanceSearchField,
  Readonly<{ label: `%${string}%`; placeholder: `%${string}%` }>
>;

/** Localized string keys the controls render. */
export const CONCORDANCE_QUERY_STRING_KEYS = [
  '%interlinearizer_concordance_searchField%',
  ...Object.values(SEARCH_FIELD_KEYS).flatMap(({ label, placeholder }) => [label, placeholder]),
  '%interlinearizer_concordance_sort%',
  '%interlinearizer_concordance_scope%',
  ...Object.values(SORT_LABEL_KEYS),
  ...Object.values(SCOPE_LABEL_KEYS),
  ...CONCORDANCE_FILTER_STRING_KEYS,
] as const satisfies `%${string}%`[];

/** Props for {@link OptionSelect}. */
type OptionSelectProps<K extends string> = Readonly<{
  /** The options offered, in the order the menu lists them. */
  options: readonly K[];
  value: K;
  onChange: (value: K) => void;
  /** What an option is called in the menu and on the trigger. */
  labelOf: (option: K) => string;
  /** Names the control for assistive technology. */
  ariaLabel: string;
  /** The trigger's test id, and the prefix of each item's. */
  testId: string;
}>;

/** A menu of one setting's options. */
function OptionSelect<K extends string>({
  options,
  value,
  onChange,
  labelOf,
  ariaLabel,
  testId,
}: OptionSelectProps<K>) {
  return (
    <Select
      onValueChange={(picked) => {
        const option = options.find((o) => o === picked);
        /* v8 ignore next -- the select only ever reports back one of the options it was given */
        if (option !== undefined) onChange(option);
      }}
      value={value}
    >
      <SelectTrigger aria-label={ariaLabel} className="tw:shrink-0" data-testid={testId} size="sm">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem data-testid={`${testId}-${option}`} key={option} value={option}>
            {labelOf(option)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Props for {@link ConcordanceQueryControls}. */
type ConcordanceQueryControlsProps = Readonly<{
  /** The query the search box holds, verbatim. */
  search: string;
  onSearchChange: (search: string) => void;
  /** What the query is matched against. */
  searchField: ConcordanceSearchField;
  onSearchFieldChange: (field: ConcordanceSearchField) => void;
  sort: ConcordanceSort;
  /** Whether the rows are in reverse of the order that `sort` sets. */
  reversed: boolean;
  /** Orders the rows by a key, in that key's own direction. */
  onSortChange: (sort: ConcordanceSort) => void;
  scopeKind: ConcordanceScopeKind;
  onScopeKindChange: (kind: ConcordanceScopeKind) => void;
  /** The reference each scope but the whole text covers around the reference in view. */
  scopeReferences: Readonly<Record<Exclude<ConcordanceScopeKind, 'text'>, string>>;
  filters: ConcordanceFilters;
  onFiltersChange: (filters: ConcordanceFilters) => void;
  /** Resolved localizations covering at least {@link CONCORDANCE_QUERY_STRING_KEYS}. */
  localizedStrings: LanguageStrings;
}>;

/**
 * The controls that vary the concordance's listing. The search box and its field picker sit above
 * the sort, the part of the text that the listing covers, and the filters. The sort matches the
 * column headers. It adds the order of first occurrence, which has no column.
 */
export default function ConcordanceQueryControls({
  search,
  onSearchChange,
  searchField,
  onSearchFieldChange,
  sort,
  reversed,
  onSortChange,
  scopeKind,
  onScopeKindChange,
  scopeReferences,
  filters,
  onFiltersChange,
  localizedStrings,
}: ConcordanceQueryControlsProps) {
  const isWholeText = scopeKind === 'text';
  // Over the whole text, the scope's count is the total, so its sort would repeat the total's.
  const sorts = CONCORDANCE_SORTS.filter(
    (key) => !(isWholeText && key === 'occurrenceCountInScope'),
  );
  const sortLabel = (key: ConcordanceSort) =>
    formatReplacementString(localizedStrings[SORT_LABEL_KEYS[key]], {
      scope: isWholeText ? '' : scopeReferences[scopeKind],
    });
  const scopeLabel = (kind: ConcordanceScopeKind) =>
    kind === 'text'
      ? localizedStrings[SCOPE_LABEL_KEYS.text]
      : formatReplacementString(localizedStrings[SCOPE_LABEL_KEYS[kind]], {
          scope: scopeReferences[kind],
        });

  return (
    <div className="tw:flex tw:flex-col tw:gap-2 tw:border-b tw:border-border tw:px-3 tw:py-2">
      <div className="tw:flex tw:items-center tw:gap-2">
        <div className="tw:min-w-0 tw:flex-1">
          <SearchBar
            isFullWidth
            onSearch={onSearchChange}
            placeholder={localizedStrings[SEARCH_FIELD_KEYS[searchField].placeholder]}
            value={search}
          />
        </div>

        <OptionSelect
          ariaLabel={localizedStrings['%interlinearizer_concordance_searchField%']}
          labelOf={(field) => localizedStrings[SEARCH_FIELD_KEYS[field].label]}
          onChange={onSearchFieldChange}
          options={CONCORDANCE_SEARCH_FIELDS}
          testId="concordance-search-field"
          value={searchField}
        />
      </div>

      <div className="tw:flex tw:items-center tw:gap-2">
        <SortSelect
          ariaLabel={localizedStrings['%interlinearizer_concordance_sort%']}
          keys={sorts}
          labelOf={sortLabel}
          onSortChange={onSortChange}
          reversed={reversed}
          sort={sort}
          testId="concordance-sort"
        />

        <OptionSelect
          ariaLabel={localizedStrings['%interlinearizer_concordance_scope%']}
          labelOf={scopeLabel}
          onChange={onScopeKindChange}
          options={CONCORDANCE_SCOPE_KINDS}
          testId="concordance-scope"
          value={scopeKind}
        />

        <ConcordanceFilterPopover
          filters={filters}
          localizedStrings={localizedStrings}
          onFiltersChange={onFiltersChange}
        />
      </div>
    </div>
  );
}
