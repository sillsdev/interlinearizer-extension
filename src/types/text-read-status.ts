/** How far reading a source project's whole text has got. */
export type TextReadStatus = Readonly<{
  /** How many of the text's books have been read at least once, those that failed included. */
  booksAttempted: number;
  /** How many books the text holds. */
  bookCount: number;
  /** The books whose latest read failed, in canonical order. */
  failedBookIds: readonly string[];
}>;

/** Whether every book of the text has been read, none failing. */
export function isTextReadWhole(status: TextReadStatus): boolean {
  return status.booksAttempted === status.bookCount && status.failedBookIds.length === 0;
}
