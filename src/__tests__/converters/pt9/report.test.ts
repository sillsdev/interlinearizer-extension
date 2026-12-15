/// <reference types="jest" />

import { isPt9ImportReport } from '../../../converters/pt9';

/** A minimal report with one language and one book, valid unless a test breaks a piece of it. */
function makeReport() {
  return {
    languages: [
      {
        rawLanguage: 'en',
        tag: 'en',
        tagIsFallback: false,
        books: [
          {
            bookId: 'MAT',
            bookFound: true,
            versesTotal: 1,
            versesHashed: 1,
            versesNotFound: 0,
            clustersTotal: 2,
            clustersConverted: 2,
            phrasesConverted: 0,
            clusterDrops: {
              verseNotFound: 0,
              formMismatch: 0,
              lemmaOrOther: 0,
              duplicateCluster: 0,
              unparseableLexemeId: 0,
              blankMorphemeForm: 0,
            },
            drops: [{ verseRef: 'MAT 1:1', reason: 'formMismatch', lexemeIds: ['Word:hello'] }],
            ambiguousAnchors: 0,
            punctuationEntriesIgnored: 0,
          },
        ],
      },
    ],
    merge: {
      mergedTokenRecords: 0,
      parseConflicts: 0,
      approvedDemotedToCandidate: 0,
      sameTagCollisions: [],
      identicalPayloadsMerged: 0,
      identicalPhrasePayloadsMerged: 0,
      duplicateLinksDropped: 0,
      duplicatePhraseLinksDropped: 0,
    },
    senses: {
      specificResolved: 0,
      defaultSingleResolved: 0,
      unresolvedGlossText: 0,
      entryRefsResolved: 0,
      entryRefsUnresolved: 0,
      senseRefsResolved: 0,
      senseRefsUnresolved: 0,
    },
    barePayloads: {
      added: 0,
      skippedExistingIdentical: 0,
      droppedUnparseable: 0,
      droppedEmpty: 0,
      droppedBlankForm: 0,
    },
    filesPt9NeverLoads: [],
    filesTooLargeToRead: [],
    setupTexts: [],
  };
}

describe('isPt9ImportReport', () => {
  it('accepts a conversion report', () => {
    expect(isPt9ImportReport(makeReport())).toBe(true);
  });

  it('rejects a non-object and a missing aggregate section', () => {
    expect(isPt9ImportReport(undefined)).toBe(false);
    expect(isPt9ImportReport({ ...makeReport(), merge: undefined })).toBe(false);
  });

  it('rejects a report whose unreadable-file list is not one', () => {
    const report = makeReport();
    expect(isPt9ImportReport({ ...report, filesTooLargeToRead: undefined })).toBe(false);
    expect(isPt9ImportReport({ ...report, filesTooLargeToRead: [{ path: 'a.xml' }] })).toBe(false);
    expect(
      isPt9ImportReport({ ...report, filesTooLargeToRead: [{ path: 'a.xml', sizeBytes: 1 }] }),
    ).toBe(false);
    expect(
      isPt9ImportReport({
        ...report,
        filesTooLargeToRead: [{ path: 'a.xml', sizeBytes: 1, maxResponseBytes: 2 }],
      }),
    ).toBe(true);
  });

  it('rejects a report whose never-loaded file list is missing', () => {
    expect(isPt9ImportReport({ ...makeReport(), filesPt9NeverLoads: undefined })).toBe(false);
  });

  it('rejects a never-loaded file list holding a non-path', () => {
    expect(isPt9ImportReport({ ...makeReport(), filesPt9NeverLoads: [1] })).toBe(false);
  });

  it('rejects a report whose setup-text list is missing', () => {
    expect(isPt9ImportReport({ ...makeReport(), setupTexts: undefined })).toBe(false);
  });

  it('rejects a language without a tag', () => {
    const report = makeReport();
    expect(isPt9ImportReport({ ...report, languages: [{ books: [] }] })).toBe(false);
  });

  it('rejects a book with a non-number count', () => {
    const broken = makeReport();
    const book: Record<string, unknown> = { ...broken.languages[0].books[0] };
    book.clustersTotal = 'two';
    expect(
      isPt9ImportReport({ ...broken, languages: [{ ...broken.languages[0], books: [book] }] }),
    ).toBe(false);
  });

  it('rejects a book with a non-number drop count', () => {
    const report = makeReport();
    const book: Record<string, unknown> = {
      ...report.languages[0].books[0],
      clusterDrops: { verseNotFound: 'many' },
    };
    expect(
      isPt9ImportReport({ ...report, languages: [{ ...report.languages[0], books: [book] }] }),
    ).toBe(false);
  });

  it('rejects a book without a drop list', () => {
    const report = makeReport();
    const book: Record<string, unknown> = { ...report.languages[0].books[0], drops: undefined };
    expect(
      isPt9ImportReport({ ...report, languages: [{ ...report.languages[0], books: [book] }] }),
    ).toBe(false);
  });

  it('rejects a drop whose lexeme ids are not strings', () => {
    const report = makeReport();
    const book: Record<string, unknown> = {
      ...report.languages[0].books[0],
      drops: [{ verseRef: 'MAT 1:1', reason: 'formMismatch', lexemeIds: [3] }],
    };
    expect(
      isPt9ImportReport({ ...report, languages: [{ ...report.languages[0], books: [book] }] }),
    ).toBe(false);
  });
  it('rejects a drop whose reason is not a drop reason', () => {
    const report = makeReport();
    const book: Record<string, unknown> = {
      ...report.languages[0].books[0],
      drops: [{ verseRef: 'MAT 1:1', reason: 'formMismtach', lexemeIds: ['Word:hello'] }],
    };
    expect(
      isPt9ImportReport({ ...report, languages: [{ ...report.languages[0], books: [book] }] }),
    ).toBe(false);
  });
});
