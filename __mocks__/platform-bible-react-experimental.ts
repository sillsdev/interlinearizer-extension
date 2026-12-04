/**
 * @file Jest mock for platform-bible-react/experimental. The real package ships ESM which Jest
 * cannot parse without extra transform configuration. This stub provides the subset used by the
 * extension.
 */

/** Text and layout direction. */
export type Direction = 'rtl' | 'ltr';

/**
 * Layout direction the interface runs in, read from the document rather than from localStorage as
 * the real function does, so a test sets it the way it would for any other RTL assertion.
 */
export function readDirection(): Direction {
  return document.documentElement.dir === 'rtl' ? 'rtl' : 'ltr';
}

/**
 * Book selection summary: the all-books text once every available book is chosen, otherwise the
 * chosen ids as given. The real function also orders, localizes, and collapses long selections.
 */
export function summarizeSelectedBooks(
  selectedBookIds: string[],
  availableBookIds: string[],
  allBooksText: string,
): string | undefined {
  if (selectedBookIds.length === 0) return undefined;
  const isAll =
    availableBookIds.length > 0 &&
    availableBookIds.length === selectedBookIds.length &&
    availableBookIds.every((bookId) => selectedBookIds.includes(bookId));
  return isAll ? allBooksText : selectedBookIds.join(', ');
}
