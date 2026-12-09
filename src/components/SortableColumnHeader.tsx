import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { Button, TableHead } from 'platform-bible-react';
import type { ReactNode } from 'react';

/** The direction a list is sorted in by one of its columns. */
export type SortDirection = 'ascending' | 'descending';

/**
 * The sort direction that `column`'s header shows.
 *
 * @param column - The column whose header shows the direction.
 * @param sortedColumn - The column the list is sorted by.
 * @param unreversed - The direction `column` sorts in until it is reversed.
 * @param reversed - Whether the list is in reverse of the direction its column sets.
 * @returns `unreversed`, or its opposite when `reversed`; `undefined` when the list is sorted by
 *   another column.
 */
export function columnSortDirection<Column>(
  column: Column,
  sortedColumn: Column,
  unreversed: SortDirection,
  reversed: boolean,
): SortDirection | undefined {
  if (column !== sortedColumn) return undefined;
  if (!reversed) return unreversed;
  return unreversed === 'ascending' ? 'descending' : 'ascending';
}

/** Props for {@link SortableColumnHeader}. */
type SortableColumnHeaderProps = Readonly<{
  /** The column's visible name. */
  children: ReactNode;
  /**
   * Accessible name for the column, where its visible name alone is too terse; it must contain the
   * visible name.
   */
  label?: string;
  /** The direction the list is sorted in by this column, or `undefined` while another sorts it. */
  direction: SortDirection | undefined;
  /** Sorts the list by this column, or reverses the list when it is already sorted by this column. */
  onSort: () => void;
  /** Whether the list cannot be sorted by this column at present. */
  disabled?: boolean;
  /** Whether the column holds counts; its header then aligns to the column's end, as the counts do. */
  numeric?: boolean;
  className?: string;
  'data-testid'?: string;
}>;

/** A table's column header that sorts the table by its column and shows which way it does. */
export default function SortableColumnHeader({
  children,
  label,
  direction,
  onSort,
  disabled,
  numeric,
  className,
  'data-testid': testId,
}: SortableColumnHeaderProps) {
  let Arrow = ArrowUpDown;
  if (direction === 'ascending') Arrow = ArrowUp;
  else if (direction === 'descending') Arrow = ArrowDown;
  return (
    <TableHead aria-sort={direction ?? 'none'} className={`tw:h-8 tw:px-1 ${className ?? ''}`}>
      <Button
        aria-label={label}
        className={`tw:h-7 tw:gap-1 tw:px-1.5 tw:text-xs tw:font-medium ${numeric ? 'tw:ms-auto tw:flex' : ''}`}
        data-testid={testId}
        disabled={disabled}
        onClick={onSort}
        size="sm"
        type="button"
        variant="ghost"
      >
        {children}
        <Arrow
          aria-hidden
          className={`tw:size-3 ${direction ? 'tw:opacity-100' : 'tw:opacity-40'}`}
        />
      </Button>
    </TableHead>
  );
}
