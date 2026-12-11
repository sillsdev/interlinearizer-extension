import { ArrowUpDown } from 'lucide-react';
import {
  SearchBar,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from 'platform-bible-react';
import { formatReplacementString, type LanguageStrings } from 'platform-bible-utils';
import CatalogFilterPopover, { FILTER_STRING_KEYS } from './CatalogFilterPopover';
import {
  USAGE_SORTS,
  type CatalogFacets,
  type CatalogFilters,
  type CatalogSort,
} from '../utils/analysis-query';

/** The label each sort key is offered under, in this object's declaration order. */
const SORT_LABEL_KEYS = {
  usageCount: '%interlinearizer_analysisCatalog_sort_usageCount%',
  usageCountInBook: '%interlinearizer_analysisCatalog_sort_usageCountInBook%',
  firstUsage: '%interlinearizer_analysisCatalog_sort_firstUsage%',
  surfaceText: '%interlinearizer_analysisCatalog_sort_surfaceText%',
  gloss: '%interlinearizer_analysisCatalog_sort_gloss%',
} as const satisfies Record<CatalogSort, `%${string}%`>;

function isSortKey(value: string): value is CatalogSort {
  return value in SORT_LABEL_KEYS;
}

/** Localized string keys the query controls render. */
export const QUERY_CONTROL_STRING_KEYS = [
  '%interlinearizer_analysisCatalog_searchPlaceholder%',
  '%interlinearizer_analysisCatalog_sort%',
  ...Object.values(SORT_LABEL_KEYS),
  ...FILTER_STRING_KEYS,
] as const satisfies `%${string}%`[];

/** Props for {@link CatalogQueryControls}. */
type CatalogQueryControlsProps = Readonly<{
  /** The query the search box holds, verbatim. */
  search: string;
  /** Records a new search query. */
  onSearchChange: (search: string) => void;
  /** The sort key the listing is ordered by. */
  sort: CatalogSort;
  /** Whether the listing is in reverse of the order that `sort` sets. */
  reversed: boolean;
  /**
   * Records a sort key picked from the menu, the current one included while the listing is
   * reversed.
   */
  onSortChange: (sort: CatalogSort) => void;
  /** The choices worth offering as filters. */
  facets: CatalogFacets;
  /** The filters currently narrowing the listing. */
  filters: CatalogFilters;
  /** Records a new set of filters. */
  onFiltersChange: (filters: CatalogFilters) => void;
  /** Whether this project breaks words into morphemes, which the breakdown filter is offered for. */
  showMorphology: boolean;
  /** What the language the gloss filter asks about is called. */
  analysisLanguageName: string;
  /** What the current book is called, as prose, for the per-book sort to be named after. */
  currentBookName: string;
  /** Resolved localizations covering at least {@link QUERY_CONTROL_STRING_KEYS}. */
  localizedStrings: LanguageStrings;
}>;

/**
 * The controls that vary the catalog's listing: a search box across the full width, and beneath it
 * the sort and filter controls.
 *
 * The placeholder promises forms and glosses because that is all the query matches, and matches as
 * a single substring — so it must not imply a syntax that would let a multi-word query span two of
 * the fields it is matched against.
 */
export default function CatalogQueryControls({
  search,
  onSearchChange,
  sort,
  reversed,
  onSortChange,
  facets,
  filters,
  onFiltersChange,
  showMorphology,
  analysisLanguageName,
  currentBookName,
  localizedStrings,
}: CatalogQueryControlsProps) {
  const sortKeys = Object.keys(SORT_LABEL_KEYS).filter(isSortKey);
  const sortLabel = (sortKey: CatalogSort) =>
    formatReplacementString(localizedStrings[SORT_LABEL_KEYS[sortKey]], { book: currentBookName });

  return (
    <div className="tw:flex tw:flex-col tw:gap-2 tw:border-b tw:border-border tw:px-3 tw:py-2">
      <SearchBar
        isFullWidth
        onSearch={onSearchChange}
        placeholder={localizedStrings['%interlinearizer_analysisCatalog_searchPlaceholder%']}
        value={search}
      />

      <div className="tw:flex tw:items-center tw:gap-2">
        <Select
          onValueChange={(value) => {
            /* v8 ignore next -- the select only ever reports back one of the keys it was given */
            if (isSortKey(value)) onSortChange(value);
          }}
          // Selects no option while reversed, so that picking the current key still reports a change.
          value={reversed ? '' : sort}
        >
          <SelectTrigger
            aria-label={localizedStrings['%interlinearizer_analysisCatalog_sort%']}
            className="tw:min-w-0 tw:flex-1"
            data-testid="catalog-sort"
            size="sm"
          >
            <ArrowUpDown className="tw:size-4 tw:shrink-0 tw:opacity-60" />
            <SelectValue placeholder={sortLabel(sort)} />
          </SelectTrigger>
          <SelectContent>
            {sortKeys.map((sortKey) => (
              <SelectItem
                data-testid={`catalog-sort-${sortKey}`}
                disabled={filters.zeroUsages && USAGE_SORTS.has(sortKey)}
                key={sortKey}
                value={sortKey}
              >
                {sortLabel(sortKey)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <CatalogFilterPopover
          analysisLanguageName={analysisLanguageName}
          facets={facets}
          filters={filters}
          localizedStrings={localizedStrings}
          onFiltersChange={onFiltersChange}
          showMorphology={showMorphology}
        />
      </div>
    </div>
  );
}
