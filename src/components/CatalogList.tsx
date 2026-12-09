import { Table, TableBody, TableHead, TableHeader, TableRow } from 'platform-bible-react';
import { formatReplacementString, type LanguageStrings } from 'platform-bible-utils';
import type { ReactNode } from 'react';
import SortableColumnHeader, { columnSortDirection } from './SortableColumnHeader';
import type { CatalogSort } from '../utils/analysis-query';

/** Localized string keys {@link CatalogList} renders. */
export const CATALOG_LIST_STRING_KEYS = [
  '%interlinearizer_analysisCatalog_table%',
  '%interlinearizer_analysisCatalog_column_check%',
  '%interlinearizer_analysisCatalog_column_form%',
  '%interlinearizer_analysisCatalog_column_gloss%',
  '%interlinearizer_analysisCatalog_column_inBook%',
  '%interlinearizer_analysisCatalog_column_total%',
] as const satisfies `%${string}%`[];

/** Props for {@link CatalogList}. */
type CatalogListProps = Readonly<{
  /** Receives the element the rows scroll in. */
  scrollRef: (el: HTMLElement | null) => void;
  /** Receives the element whose coming into view means the reader reached the last mounted row. */
  sentinelRef: (el: HTMLElement | null) => void;
  /** Whether the rows carry check boxes, so the table gives them a column. */
  hasChecks: boolean;
  /** The key the rows are sorted by. */
  sort: CatalogSort;
  /** Whether the rows are in reverse of the order that `sort` sets. */
  reversed: boolean;
  /** Sorts the rows by the key given, or reverses them when they are already sorted by it. */
  onSort: (sort: CatalogSort) => void;
  /** Whether the rows cannot be sorted by their usages at present. */
  usageSortsDisabled: boolean;
  /** What the current book is called, for the column header of each row's uses in it. */
  currentBookName: string;
  /** Finished label for the column of each row's uses in the current book. */
  usageCountInBookLabel: string;
  /** Resolved localizations covering at least {@link CATALOG_LIST_STRING_KEYS}. */
  localizedStrings: LanguageStrings;
  /** The mounted rows. */
  children: ReactNode;
}>;

/**
 * Lists the catalog's rows as a table on the columns {@link CatalogRowView} fills, under a header
 * row that stays in view and sorts the rows by the column picked.
 */
export default function CatalogList({
  scrollRef,
  sentinelRef,
  hasChecks,
  sort,
  reversed,
  onSort,
  usageSortsDisabled,
  currentBookName,
  usageCountInBookLabel,
  localizedStrings,
  children,
}: CatalogListProps) {
  return (
    <div className="tw:flex-1 tw:min-h-0 tw:overflow-auto tw:scroll-pt-8" ref={scrollRef}>
      <Table
        aria-label={localizedStrings['%interlinearizer_analysisCatalog_table%']}
        className="tw:min-w-[26rem] tw:table-fixed"
        stickyHeader
      >
        <TableHeader stickyHeader>
          <TableRow className="tw:hover:bg-transparent">
            {hasChecks && (
              <TableHead className="tw:h-8 tw:w-8 tw:px-0">
                <span className="tw:sr-only">
                  {localizedStrings['%interlinearizer_analysisCatalog_column_check%']}
                </span>
              </TableHead>
            )}
            <SortableColumnHeader
              className={hasChecks ? '' : 'tw:ps-2'}
              data-testid="catalog-sort-column-surfaceText"
              direction={columnSortDirection('surfaceText', sort, 'ascending', reversed)}
              onSort={() => onSort('surfaceText')}
            >
              {localizedStrings['%interlinearizer_analysisCatalog_column_form%']}
            </SortableColumnHeader>
            <SortableColumnHeader
              data-testid="catalog-sort-column-gloss"
              direction={columnSortDirection('gloss', sort, 'ascending', reversed)}
              onSort={() => onSort('gloss')}
            >
              {localizedStrings['%interlinearizer_analysisCatalog_column_gloss%']}
            </SortableColumnHeader>
            <SortableColumnHeader
              className="tw:w-28"
              data-testid="catalog-sort-column-usageCountInBook"
              direction={columnSortDirection('usageCountInBook', sort, 'descending', reversed)}
              disabled={usageSortsDisabled}
              label={usageCountInBookLabel}
              numeric
              onSort={() => onSort('usageCountInBook')}
            >
              {formatReplacementString(
                localizedStrings['%interlinearizer_analysisCatalog_column_inBook%'],
                { book: currentBookName },
              )}
            </SortableColumnHeader>
            <SortableColumnHeader
              className="tw:w-24"
              data-testid="catalog-sort-column-usageCount"
              direction={columnSortDirection('usageCount', sort, 'descending', reversed)}
              disabled={usageSortsDisabled}
              numeric
              onSort={() => onSort('usageCount')}
            >
              {localizedStrings['%interlinearizer_analysisCatalog_column_total%']}
            </SortableColumnHeader>
          </TableRow>
        </TableHeader>
        <TableBody>{children}</TableBody>
      </Table>
      {/*
        Sits after the last mounted row, so reaching it means the reader has scrolled to the end of
        what is mounted rather than to the end of the listing.
      */}
      <div aria-hidden data-testid="catalog-rows-sentinel" ref={sentinelRef} />
    </div>
  );
}
