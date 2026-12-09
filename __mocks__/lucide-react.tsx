/**
 * @file Jest mock for lucide-react. Each stub renders a bare SVG carrying a `data-testid` so tests
 *   can locate the icon.
 */

import type { ReactElement } from 'react';

/**
 * Stub for the LocateFixed icon.
 */
export function LocateFixed(props: Readonly<{ className?: string }>): ReactElement {
  return <svg data-testid="locate-fixed-icon" {...props} />;
}

/**
 * Stub for the Lock icon.
 */
export function Lock(props: Readonly<{ className?: string }>): ReactElement {
  return <svg data-testid="lock-icon" {...props} />;
}

/**
 * Stub for the Pencil icon.
 */
export function Pencil(props: Readonly<{ className?: string }>): ReactElement {
  return <svg data-testid="pencil-icon" {...props} />;
}

/**
 * Stub for the BookOpen icon.
 */
export function BookOpen(props: Readonly<{ className?: string }>): ReactElement {
  return <svg data-testid="book-open-icon" {...props} />;
}

/**
 * Stub for the BookAlert icon.
 */
export function BookAlert(props: Readonly<{ className?: string }>): ReactElement {
  return <svg data-testid="book-alert-icon" {...props} />;
}

/**
 * Stub for the Star icon.
 */
export function Star(props: Readonly<{ className?: string }>): ReactElement {
  return <svg data-testid="star-icon" {...props} />;
}

/**
 * Stub for the ArrowUpToLine icon.
 */
export function ArrowUpToLine(props: Readonly<{ className?: string }>): ReactElement {
  return <svg data-testid="arrow-up-to-line-icon" {...props} />;
}

/**
 * Stub for the GripVertical icon.
 */
export function GripVertical(props: Readonly<{ className?: string }>): ReactElement {
  return <svg data-testid="grip-vertical-icon" {...props} />;
}

/**
 * Stub for the SearchX icon.
 */
export function SearchX(props: Readonly<{ className?: string }>): ReactElement {
  return <svg data-testid="search-x-icon" {...props} />;
}

/**
 * Stub for the Info icon.
 */
export function Info(props: Readonly<{ size?: number; className?: string }>): ReactElement {
  return <svg data-testid="info-icon" {...props} />;
}

/**
 * Stub for the EllipsisVertical (kebab menu) icon.
 */
export function EllipsisVertical(props: Readonly<{ className?: string }>): ReactElement {
  return <svg data-testid="ellipsis-vertical-icon" {...props} />;
}

/**
 * Stub for the Trash2 icon.
 */
export function Trash2(props: Readonly<{ size?: number; className?: string }>): ReactElement {
  return <svg data-testid="trash2-icon" {...props} />;
}

/**
 * Stub for the X icon.
 */
export function X(props: Readonly<{ size?: number; className?: string }>): ReactElement {
  return <svg data-testid="x-icon" {...props} />;
}

/**
 * Stub for the Link2 (link) icon.
 */
export function Link2(props: Readonly<{ size?: number; className?: string }>): ReactElement {
  return <svg data-testid="link2-icon" {...props} />;
}

/**
 * Stub for the Link2Off (unlink) icon.
 */
export function Link2Off(props: Readonly<{ size?: number; className?: string }>): ReactElement {
  return <svg data-testid="link2off-icon" {...props} />;
}

/**
 * Stub for the Unlink2 icon: a broken-chain glyph whose chain sits at the same vertical position as
 * {@link Link2}, so buttons carrying either one line up.
 */
export function Unlink2(props: Readonly<{ size?: number; className?: string }>): ReactElement {
  return <svg data-testid="unlink2-icon" {...props} />;
}

/**
 * Stub for the Plus icon.
 */
export function Plus(props: Readonly<{ size?: number; className?: string }>): ReactElement {
  return <svg data-testid="plus-icon" {...props} />;
}

/**
 * Stub for the Merge icon: a single Y-join glyph, deliberately a different shape from the split
 * marker's arrows-apart glyph.
 */
export function Merge(props: Readonly<{ className?: string }>): ReactElement {
  return <svg data-testid="merge-icon" {...props} />;
}

/** Stub for the ArrowRight icon. */
export function ArrowRight(props: Readonly<{ className?: string }>): ReactElement {
  return <svg data-testid="arrow-right-icon" {...props} />;
}

/**
 * Stub for the Split icon: one stroke diverging into two, the mirror of the {@link Merge} glyph's
 * join.
 */
export function Split(props: Readonly<{ size?: number; className?: string }>): ReactElement {
  return <svg data-testid="split-icon" {...props} />;
}

/**
 * Stub for the ChevronDown icon, marking an analysis-language chip that opens a menu.
 */
export function ChevronDown(props: Readonly<{ className?: string }>): ReactElement {
  return <svg data-testid="chevron-down-icon" {...props} />;
}

/**
 * Stub for the ListFilter icon, marking the catalog's filter control.
 */
export function ListFilter(props: Readonly<{ className?: string }>): ReactElement {
  return <svg data-testid="list-filter-icon" {...props} />;
}

/**
 * Stub for the ArrowUpDown icon, marking a sort control.
 */
export function ArrowUpDown(props: Readonly<{ className?: string }>): ReactElement {
  return <svg data-testid="arrow-up-down-icon" {...props} />;
}

/**
 * Stub for the Circle icon, marking an unanalyzed concordance row.
 */
export function Circle(props: Readonly<{ className?: string }>): ReactElement {
  return <svg data-testid="circle-icon" {...props} />;
}

/**
 * Stub for the CircleCheck icon, marking an analyzed concordance row.
 */
export function CircleCheck(props: Readonly<{ className?: string }>): ReactElement {
  return <svg data-testid="circle-check-icon" {...props} />;
}

/**
 * Stub for the CircleDashed icon, marking a partly analyzed concordance row.
 */
export function CircleDashed(props: Readonly<{ className?: string }>): ReactElement {
  return <svg data-testid="circle-dashed-icon" {...props} />;
}

/**
 * Stub for the RefreshCw icon, marking the concordance's refresh control.
 */
export function RefreshCw(props: Readonly<{ className?: string }>): ReactElement {
  return <svg data-testid="refresh-cw-icon" {...props} />;
}

/**
 * Stub for the TriangleAlert icon, marking a catalog row's stale count.
 */
export function TriangleAlert(props: Readonly<{ className?: string }>): ReactElement {
  return <svg data-testid="triangle-alert-icon" {...props} />;
}

/**
 * Stub for the TextSearch icon.
 */
export function TextSearch(props: Readonly<{ className?: string }>): ReactElement {
  return <svg data-testid="text-search-icon" {...props} />;
}

/**
 * Stub for the ArrowUp icon, marking a column the list is sorted by in ascending order.
 */
export function ArrowUp(props: Readonly<{ className?: string }>): ReactElement {
  return <svg data-testid="arrow-up-icon" {...props} />;
}

/**
 * Stub for the ArrowDown icon, marking a column the list is sorted by in descending order.
 */
export function ArrowDown(props: Readonly<{ className?: string }>): ReactElement {
  return <svg data-testid="arrow-down-icon" {...props} />;
}
