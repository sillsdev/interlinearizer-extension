import { isTextReadWhole } from '../../types/text-read-status';

describe('isTextReadWhole', () => {
  it('is true once every book is read and none failed', () => {
    expect(isTextReadWhole({ booksAttempted: 2, bookCount: 2, failedBookIds: [] })).toBe(true);
  });

  it('is false while books are left to read', () => {
    expect(isTextReadWhole({ booksAttempted: 1, bookCount: 2, failedBookIds: [] })).toBe(false);
  });

  it('is false while a book has failed', () => {
    expect(isTextReadWhole({ booksAttempted: 2, bookCount: 2, failedBookIds: ['EXO'] })).toBe(
      false,
    );
  });
});
