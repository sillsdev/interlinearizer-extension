/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { logger } from '@papi/frontend';
import { useLocalizedStrings } from '@papi/frontend/react';
import {
  COPY_FEEDBACK_MS,
  MAX_SHOWN_DROPS,
  Pt9ImportModal,
} from '../../../components/modals/Pt9ImportModal';
import type { Pt9ClusterDrop, Pt9ImportReport } from '../../../converters/pt9';

const LOCALIZED: Record<string, string> = {
  '%interlinearizer_pt9ImportModal_title%': 'Import from Paratext 9: {projectName}',
  '%interlinearizer_pt9ImportModal_syncTitle%': 'Sync from Paratext 9',
  '%interlinearizer_pt9ImportModal_importing%': 'Importing {projectName}…',
  '%interlinearizer_pt9ImportModal_syncing%': 'Syncing…',
  '%interlinearizer_pt9ImportModal_failed%': 'The import failed.',
  '%interlinearizer_pt9ImportModal_tooLarge%': 'The interlinear data is too large.',
  '%interlinearizer_pt9ImportModal_languages_label%': 'Languages',
  '%interlinearizer_pt9ImportModal_books_label%': 'Books',
  '%interlinearizer_pt9ImportModal_imported_label%': 'Imported',
  '%interlinearizer_pt9ImportModal_importedCounts%': '{converted} of {total} clusters',
  '%interlinearizer_pt9ImportModal_phraseCounts%': '{phrases} phrases',
  '%interlinearizer_pt9ImportModal_notImported_label%': 'Not imported',
  '%interlinearizer_pt9ImportModal_notImportedCount%': '{count} clusters:',
  '%interlinearizer_pt9ImportModal_reason_verseNotFound%': 'verse not found',
  '%interlinearizer_pt9ImportModal_reason_formMismatch%': 'did not match the text',
  '%interlinearizer_pt9ImportModal_reason_parseFormMismatch%': "parses that don't spell their word",
  '%interlinearizer_pt9ImportModal_showDrops%': 'Show what was not imported',
  '%interlinearizer_pt9ImportModal_moreDrops%': '{count} more not shown',
  '%interlinearizer_pt9ImportModal_copyDrops%': 'Copy all',
  '%interlinearizer_pt9ImportModal_dropsCopied%': 'Copied',
  '%interlinearizer_pt9ImportModal_copyFailed%': "Couldn't copy",
  '%interlinearizer_pt9ImportModal_dropLine%': '{verseRef} ({language}) {lexemeIds} — {reason}',
  '%interlinearizer_pt9ImportModal_reason_lemmaOrOther%': 'unused legacy data',
  '%interlinearizer_pt9ImportModal_reason_duplicateCluster%': 'duplicate data',
  '%interlinearizer_pt9ImportModal_reason_unparseableLexemeId%': 'unreadable data',
  '%interlinearizer_pt9ImportModal_reason_blankMorphemeForm%': 'blank morpheme form',
  '%interlinearizer_pt9ImportModal_missingBooks%': 'Books with no text: {books}',
  '%interlinearizer_pt9ImportModal_modelText_label%': 'Model text',
  '%interlinearizer_pt9ImportModal_outputText_label%': 'Output text',
  '%interlinearizer_pt9ImportModal_setupText%': '{text} ({language})',
  '%interlinearizer_pt9ImportModal_missingTexts%': 'Texts not on this machine: {texts}',
  '%interlinearizer_pt9ImportModal_filesTooLarge%':
    'Larger than the {limit} one read can carry, so left out: {files}',
  '%interlinearizer_pt9ImportModal_filesNeverLoaded%':
    'Left out because Paratext 9 never loads them from where they are: {files}',
  '%interlinearizer_pt9ImportModal_staleKept%':
    'Nothing could be read, so the earlier import was kept.',
  '%interlinearizer_pt9ImportModal_open%': 'Open',
  '%interlinearizer_pt9ImportModal_close%': 'Close',
};

/** Builds a two-language report exercising totals, drops, phrases, and a missing book. */
function makeReport(): Pt9ImportReport {
  const emptyDrops = {
    verseNotFound: 0,
    formMismatch: 0,
    parseFormMismatch: 0,
    frontMatter: 0,
    lemmaOrOther: 0,
    duplicateCluster: 0,
    unparseableLexemeId: 0,
    blankMorphemeForm: 0,
  };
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
            versesTotal: 10,
            versesHashed: 5,
            versesNotFound: 0,
            clustersTotal: 20,
            clustersConverted: 15,
            phrasesConverted: 2,
            clusterDrops: { ...emptyDrops, formMismatch: 4, verseNotFound: 1, duplicateCluster: 1 },
            drops: [],
            ambiguousAnchors: 0,
            punctuationEntriesIgnored: 0,
          },
        ],
      },
      {
        rawLanguage: 'fr',
        tag: 'fr',
        tagIsFallback: false,
        books: [
          {
            bookId: 'MRK',
            bookFound: false,
            versesTotal: 3,
            versesHashed: 0,
            versesNotFound: 3,
            clustersTotal: 5,
            clustersConverted: 0,
            phrasesConverted: 0,
            clusterDrops: { ...emptyDrops, verseNotFound: 5 },
            drops: [],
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

describe('Pt9ImportModal', () => {
  beforeEach(() => {
    jest.mocked(useLocalizedStrings).mockReturnValue([LOCALIZED, false]);
  });

  it('titles the import progress with the source short name, with no dismiss affordances', () => {
    render(
      <Pt9ImportModal
        phase={{ kind: 'running' }}
        mode="import"
        sourceShortName="SRC"
        onClose={jest.fn()}
      />,
    );

    expect(screen.getByTestId('pt9-import-modal-title')).toHaveTextContent('Importing SRC…');
    expect(screen.queryByTestId('pt9-import-running')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('titles the report with the source short name', () => {
    render(
      <Pt9ImportModal
        phase={{ kind: 'report', report: makeReport() }}
        mode="import"
        sourceShortName="SRC"
        onOpen={jest.fn()}
        onClose={jest.fn()}
      />,
    );

    expect(screen.getByTestId('pt9-import-modal-title')).toHaveTextContent(
      'Import from Paratext 9: SRC',
    );
  });

  it('shows the sync progress line and title in sync mode', () => {
    render(
      <Pt9ImportModal
        phase={{ kind: 'running' }}
        mode="sync"
        sourceShortName="SRC"
        onClose={jest.fn()}
      />,
    );

    expect(screen.getByTestId('pt9-import-modal-title')).toHaveTextContent('Sync from Paratext 9');
    expect(screen.getByTestId('pt9-import-running')).toHaveTextContent('Syncing…');
  });

  it('shows the failure line with Close on error', async () => {
    const onClose = jest.fn();
    render(
      <Pt9ImportModal
        phase={{ kind: 'error' }}
        mode="import"
        sourceShortName="SRC"
        onClose={onClose}
      />,
    );

    expect(screen.getByTestId('pt9-import-error')).toHaveTextContent('The import failed.');
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('shows the too-large message when the failure reason is tooLarge', () => {
    render(
      <Pt9ImportModal
        phase={{ kind: 'error', reason: 'tooLarge' }}
        mode="import"
        sourceShortName="SRC"
        onClose={jest.fn()}
      />,
    );

    expect(screen.getByTestId('pt9-import-error')).toHaveTextContent(
      'The interlinear data is too large.',
    );
  });

  it('summarizes languages, books, and counts on the report', () => {
    render(
      <Pt9ImportModal
        phase={{ kind: 'report', report: makeReport() }}
        mode="import"
        sourceShortName="SRC"
        onOpen={jest.fn()}
        onClose={jest.fn()}
      />,
    );

    const report = screen.getByTestId('pt9-import-report');
    expect(report).toHaveTextContent('Languages: en, fr');
    expect(report).toHaveTextContent('Books: MAT, MRK');
    expect(report).toHaveTextContent('15 of 25 clusters, 2 phrases');
    expect(report).toHaveTextContent('11 clusters:');
    expect(
      within(report)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['6 verse not found', '4 did not match the text', '1 duplicate data']);
    expect(report).toHaveTextContent('Books with no text: MRK');
  });

  it('lists books, and books with no text, in canonical order whatever order the files came in', () => {
    const report = makeReport();
    const [matthew] = report.languages[0].books;
    const [mark] = report.languages[1].books;
    report.languages[0].books = [
      { ...matthew, bookId: 'REV', bookFound: false },
      { ...matthew, bookId: '1JN', bookFound: false },
      matthew,
    ];
    report.languages[1].books = [{ ...mark, bookId: 'GEN' }, mark];
    render(
      <Pt9ImportModal
        phase={{ kind: 'report', report }}
        mode="import"
        sourceShortName="SRC"
        onOpen={jest.fn()}
        onClose={jest.fn()}
      />,
    );

    const rendered = screen.getByTestId('pt9-import-report');
    expect(rendered).toHaveTextContent('Books: GEN, MAT, MRK, 1JN, REV');
    expect(rendered).toHaveTextContent('Books with no text: GEN, MRK, 1JN, REV');
  });

  it('groups the digits of large counts', () => {
    const report = makeReport();
    report.languages.splice(1, 1);
    Object.assign(report.languages[0].books[0], {
      clustersTotal: 624531,
      clustersConverted: 530155,
      phrasesConverted: 51256,
      clusterDrops: { ...report.languages[0].books[0].clusterDrops, formMismatch: 29525 },
    });
    render(
      <Pt9ImportModal
        phase={{ kind: 'report', report }}
        mode="import"
        sourceShortName="SRC"
        onOpen={jest.fn()}
        onClose={jest.fn()}
      />,
    );

    const rendered = screen.getByTestId('pt9-import-report');
    expect(rendered).toHaveTextContent('530,155 of 624,531 clusters, 51,256 phrases');
    expect(rendered).toHaveTextContent('29,527 clusters:');
    expect(rendered).toHaveTextContent('29,525 did not match the text');
  });

  it('lists each drop, collapsed, with its verse, language, lexeme ids and reason', async () => {
    const report = makeReport();
    report.languages[0].books[0].drops = [
      { verseRef: 'MAT 1:2', reason: 'formMismatch', lexemeIds: ['Word:ghost'] },
      { verseRef: 'MAT 1:3', reason: 'parseFormMismatch', lexemeIds: ['Stem:run', 'Suffix:ing'] },
    ];
    report.languages[1].books[0].drops = [
      { verseRef: 'MRK 1:1', reason: 'verseNotFound', lexemeIds: ['Word:bonjour'] },
    ];
    render(
      <Pt9ImportModal
        phase={{ kind: 'report', report }}
        mode="import"
        sourceShortName="SRC"
        onOpen={jest.fn()}
        onClose={jest.fn()}
      />,
    );

    const drops = screen.getByTestId('pt9-import-drops');
    expect(drops).not.toHaveAttribute('open');
    expect(screen.queryByTestId('pt9-import-drop-lines')).not.toBeInTheDocument();

    await userEvent.click(within(drops).getByText('Show what was not imported'));

    expect(await screen.findByTestId('pt9-import-drop-lines')).toHaveTextContent(
      [
        'MAT 1:2 (en) Word:ghost — did not match the text',
        "MAT 1:3 (en) Stem:run Suffix:ing — parses that don't spell their word",
        'MRK 1:1 (fr) Word:bonjour — verse not found',
      ].join('\n'),
      { normalizeWhitespace: false },
    );
  });

  it('lists and copies drops in canonical order, then by language', async () => {
    const user = userEvent.setup();
    const report = makeReport();
    const [en, fr] = report.languages;
    report.languages = [fr, en];
    fr.books[0].drops = [
      { verseRef: 'MAT 10:1', reason: 'formMismatch', lexemeIds: ['Word:a'] },
      { verseRef: 'MAT 2:5', reason: 'formMismatch', lexemeIds: ['Word:b'] },
    ];
    en.books[0].drops = [
      { verseRef: 'MAT 2:10', reason: 'formMismatch', lexemeIds: ['Word:c'] },
      { verseRef: 'MAT 2:5', reason: 'formMismatch', lexemeIds: ['Word:d'] },
      { verseRef: 'GEN 3:1', reason: 'formMismatch', lexemeIds: ['Word:e'] },
    ];
    const expected = [
      'GEN 3:1 (en) Word:e — did not match the text',
      'MAT 2:5 (en) Word:d — did not match the text',
      'MAT 2:5 (fr) Word:b — did not match the text',
      'MAT 2:10 (en) Word:c — did not match the text',
      'MAT 10:1 (fr) Word:a — did not match the text',
    ].join('\n');
    render(
      <Pt9ImportModal
        phase={{ kind: 'report', report }}
        mode="import"
        sourceShortName="SRC"
        onOpen={jest.fn()}
        onClose={jest.fn()}
      />,
    );
    await user.click(screen.getByText('Show what was not imported'));

    expect(await screen.findByTestId('pt9-import-drop-lines')).toHaveTextContent(expected, {
      normalizeWhitespace: false,
    });

    await user.click(screen.getByRole('button', { name: 'Copy all' }));

    expect(await navigator.clipboard.readText()).toBe(expected);
  });

  it('lists a drop whose verse has no ASCII number after every numbered verse', async () => {
    const report = makeReport();
    report.languages[0].books[0].drops = [
      { verseRef: 'MAT 1:10', reason: 'verseNotFound', lexemeIds: ['Word:a'] },
      { verseRef: 'MAT 1:२', reason: 'verseNotFound', lexemeIds: ['Word:b'] },
      { verseRef: 'MAT 1:2', reason: 'verseNotFound', lexemeIds: ['Word:c'] },
    ];
    render(
      <Pt9ImportModal
        phase={{ kind: 'report', report }}
        mode="import"
        sourceShortName="SRC"
        onOpen={jest.fn()}
        onClose={jest.fn()}
      />,
    );
    await userEvent.click(screen.getByText('Show what was not imported'));

    expect(await screen.findByTestId('pt9-import-drop-lines')).toHaveTextContent(
      [
        'MAT 1:2 (en) Word:c — verse not found',
        'MAT 1:10 (en) Word:a — verse not found',
        'MAT 1:२ (en) Word:b — verse not found',
      ].join('\n'),
      { normalizeWhitespace: false },
    );
  });

  it('shows only the first lines of a long list and copies every line', async () => {
    const user = userEvent.setup();
    const report = makeReport();
    const total = MAX_SHOWN_DROPS + 2;
    report.languages[0].books[0].drops = Array.from({ length: total }, (_, i): Pt9ClusterDrop => ({
      verseRef: `MAT 1:${i + 1}`,
      reason: 'formMismatch',
      lexemeIds: ['Word:ghost'],
    }));
    render(
      <Pt9ImportModal
        phase={{ kind: 'report', report }}
        mode="import"
        sourceShortName="SRC"
        onOpen={jest.fn()}
        onClose={jest.fn()}
      />,
    );
    await user.click(screen.getByText('Show what was not imported'));

    const shown = (await screen.findByTestId('pt9-import-drop-lines')).textContent?.split('\n');
    expect(shown).toHaveLength(MAX_SHOWN_DROPS);
    expect(screen.getByTestId('pt9-import-drops')).toHaveTextContent('2 more not shown');

    await user.click(screen.getByRole('button', { name: 'Copy all' }));

    const copied = (await navigator.clipboard.readText()).split('\n');
    expect(copied).toHaveLength(total);
    expect(copied[total - 1]).toBe(`MAT 1:${total} (en) Word:ghost — did not match the text`);
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('logs a failed copy and says so on the button', async () => {
    const user = userEvent.setup();
    jest.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
    const report = makeReport();
    report.languages[0].books[0].drops = [
      { verseRef: 'MAT 1:2', reason: 'formMismatch', lexemeIds: ['Word:ghost'] },
    ];
    render(
      <Pt9ImportModal
        phase={{ kind: 'report', report }}
        mode="import"
        sourceShortName="SRC"
        onOpen={jest.fn()}
        onClose={jest.fn()}
      />,
    );
    await user.click(screen.getByText('Show what was not imported'));

    await user.click(await screen.findByRole('button', { name: 'Copy all' }));

    await waitFor(() => expect(logger.error).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: "Couldn't copy" })).toBeInTheDocument();
  });

  it('offers to copy again once the feedback has passed', async () => {
    jest.useFakeTimers();
    try {
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      const report = makeReport();
      report.languages[0].books[0].drops = [
        { verseRef: 'MAT 1:2', reason: 'formMismatch', lexemeIds: ['Word:ghost'] },
      ];
      render(
        <Pt9ImportModal
          phase={{ kind: 'report', report }}
          mode="import"
          sourceShortName="SRC"
          onOpen={jest.fn()}
          onClose={jest.fn()}
        />,
      );
      await user.click(screen.getByText('Show what was not imported'));
      await user.click(await screen.findByRole('button', { name: 'Copy all' }));
      await screen.findByRole('button', { name: 'Copied' });

      act(() => jest.advanceTimersByTime(COPY_FEEDBACK_MS));

      expect(screen.getByRole('button', { name: 'Copy all' })).toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it('offers to copy again when the list is reopened', async () => {
    const user = userEvent.setup();
    const report = makeReport();
    report.languages[0].books[0].drops = [
      { verseRef: 'MAT 1:2', reason: 'formMismatch', lexemeIds: ['Word:ghost'] },
    ];
    render(
      <Pt9ImportModal
        phase={{ kind: 'report', report }}
        mode="import"
        sourceShortName="SRC"
        onOpen={jest.fn()}
        onClose={jest.fn()}
      />,
    );
    const summary = screen.getByText('Show what was not imported');
    await user.click(summary);
    await user.click(await screen.findByRole('button', { name: 'Copy all' }));
    await screen.findByRole('button', { name: 'Copied' });

    await user.click(summary);
    await waitFor(() =>
      expect(screen.queryByTestId('pt9-import-drop-lines')).not.toBeInTheDocument(),
    );
    await user.click(summary);

    expect(await screen.findByRole('button', { name: 'Copy all' })).toBeInTheDocument();
  });

  it('notes no hidden lines when every drop is shown', async () => {
    const report = makeReport();
    report.languages[0].books[0].drops = [
      { verseRef: 'MAT 1:2', reason: 'formMismatch', lexemeIds: ['Word:ghost'] },
    ];
    render(
      <Pt9ImportModal
        phase={{ kind: 'report', report }}
        mode="import"
        sourceShortName="SRC"
        onOpen={jest.fn()}
        onClose={jest.fn()}
      />,
    );
    await userEvent.click(screen.getByText('Show what was not imported'));

    await screen.findByTestId('pt9-import-drop-lines');
    expect(screen.getByTestId('pt9-import-drops')).not.toHaveTextContent('not shown');
  });

  it('drops the lines again when the list is collapsed', async () => {
    const report = makeReport();
    report.languages[0].books[0].drops = [
      { verseRef: 'MAT 1:2', reason: 'formMismatch', lexemeIds: ['Word:ghost'] },
    ];
    render(
      <Pt9ImportModal
        phase={{ kind: 'report', report }}
        mode="import"
        sourceShortName="SRC"
        onOpen={jest.fn()}
        onClose={jest.fn()}
      />,
    );
    const summary = screen.getByText('Show what was not imported');
    await userEvent.click(summary);
    await screen.findByTestId('pt9-import-drop-lines');

    await userEvent.click(summary);

    await waitFor(() =>
      expect(screen.queryByTestId('pt9-import-drop-lines')).not.toBeInTheDocument(),
    );
  });

  it('omits the drop list when nothing dropped', () => {
    render(
      <Pt9ImportModal
        phase={{ kind: 'report', report: makeReport() }}
        mode="import"
        sourceShortName="SRC"
        onOpen={jest.fn()}
        onClose={jest.fn()}
      />,
    );

    expect(screen.queryByTestId('pt9-import-drops')).not.toBeInTheDocument();
  });

  it('omits the not-imported and missing-book rows when the import was clean', () => {
    const report = makeReport();
    report.languages.splice(1, 1);
    report.languages[0].books[0].clusterDrops = {
      verseNotFound: 0,
      formMismatch: 0,
      parseFormMismatch: 0,
      frontMatter: 0,
      lemmaOrOther: 0,
      duplicateCluster: 0,
      unparseableLexemeId: 0,
      blankMorphemeForm: 0,
    };
    report.languages[0].books[0].phrasesConverted = 0;
    render(
      <Pt9ImportModal
        phase={{ kind: 'report', report }}
        mode="import"
        sourceShortName="SRC"
        onOpen={jest.fn()}
        onClose={jest.fn()}
      />,
    );

    const rendered = screen.getByTestId('pt9-import-report');
    expect(rendered).not.toHaveTextContent('Not imported');
    expect(rendered).not.toHaveTextContent('Books with no text');
    expect(rendered).not.toHaveTextContent('phrases');
  });

  it('names the files it could not retrieve in canonical order, pairing a book with its gloss language', () => {
    const report = makeReport();
    report.filesTooLargeToRead = [
      {
        path: 'Interlinear_en/mystery.xml',
        sizeBytes: 90_000_000,
        maxResponseBytes: 83_886_080,
      },
      {
        path: 'Interlinear_/Interlinear__1TH.xml',
        bookId: '1TH',
        sizeBytes: 90_000_000,
        maxResponseBytes: 83_886_080,
      },
      {
        path: 'Interlinear_en/Interlinear_en_PSA.xml',
        bookId: 'PSA',
        glossLanguage: 'en',
        sizeBytes: 90_000_000,
        maxResponseBytes: 83_886_080,
      },
    ];
    render(
      <Pt9ImportModal
        phase={{ kind: 'report', report }}
        mode="import"
        sourceShortName="SRC"
        onOpen={jest.fn()}
        onClose={jest.fn()}
      />,
    );

    // A book id alone is not unique across gloss languages, so the language is named with it. A
    // file whose root declares a book but no language is named by the book alone. A file declaring
    // neither is named by its path and listed last.
    expect(screen.getByTestId('pt9-files-too-large')).toHaveTextContent(
      'Larger than the 80 MiB one read can carry, so left out: PSA (en) 85.8 MiB, 1TH 85.8 MiB, Interlinear_en/mystery.xml 85.8 MiB',
    );
  });

  it('names the oversized files when no conversion ran and the stored import was kept', () => {
    render(
      <Pt9ImportModal
        phase={{
          kind: 'staleKept',
          filesNeverLoaded: [],
          filesTooLarge: [
            {
              path: 'Interlinear_en/Interlinear_en_PSA.xml',
              bookId: 'PSA',
              glossLanguage: 'en',
              sizeBytes: 90_000_000,
              maxResponseBytes: 83_886_080,
            },
          ],
        }}
        mode="sync"
        sourceShortName="SRC"
        onOpen={jest.fn()}
        onClose={jest.fn()}
      />,
    );

    expect(screen.getByTestId('pt9-import-stale-kept')).toHaveTextContent(
      'Nothing could be read, so the earlier import was kept.',
    );
    expect(screen.getByTestId('pt9-files-too-large')).toHaveTextContent(
      'Larger than the 80 MiB one read can carry, so left out: PSA (en) 85.8 MiB',
    );
  });

  it('names the never-loaded files when the stored import was kept', () => {
    render(
      <Pt9ImportModal
        phase={{
          kind: 'staleKept',
          filesTooLarge: [],
          filesNeverLoaded: ['Interlinear_en/Interlinear_en_opy.xml'],
        }}
        mode="sync"
        sourceShortName="SRC"
        onOpen={jest.fn()}
        onClose={jest.fn()}
      />,
    );

    expect(screen.getByTestId('pt9-files-never-loaded')).toHaveTextContent(
      'Left out because Paratext 9 never loads them from where they are: Interlinear_en/Interlinear_en_opy.xml',
    );
    expect(screen.queryByTestId('pt9-files-too-large')).not.toBeInTheDocument();
  });

  it('names the left-out files when a first import converted nothing', () => {
    render(
      <Pt9ImportModal
        phase={{
          kind: 'notConverted',
          filesTooLarge: [],
          filesNeverLoaded: ['Interlinear_en/Interlinear_en_opy.xml'],
        }}
        mode="import"
        sourceShortName="SRC"
        onOpen={jest.fn()}
        onClose={jest.fn()}
      />,
    );

    expect(screen.getByTestId('pt9-import-error')).toHaveTextContent('The import failed.');
    expect(screen.getByTestId('pt9-files-never-loaded')).toHaveTextContent(
      'Interlinear_en/Interlinear_en_opy.xml',
    );
  });

  it("names each setup's model and output texts with its gloss language", () => {
    const report = makeReport();
    report.setupTexts = [
      {
        languageId: 'en',
        modelText: { name: 'MDL', projectId: 'A1', isResource: false },
        outputText: { name: 'OUT', projectId: 'B2' },
      },
      { languageId: 'fr', modelText: { name: 'RES', projectId: 'C3', isResource: false } },
    ];
    render(
      <Pt9ImportModal
        phase={{ kind: 'report', report }}
        mode="import"
        sourceShortName="SRC"
        onOpen={jest.fn()}
        onClose={jest.fn()}
      />,
    );

    const shown = screen.getByTestId('pt9-import-report');
    expect(shown).toHaveTextContent('Model text: MDL (en), RES (fr)');
    expect(shown).toHaveTextContent('Output text: OUT (en)');
  });

  it('omits the missing-text note when every text has a PT10 project', () => {
    const report = makeReport();
    report.setupTexts = [
      { languageId: 'en', modelText: { name: 'MDL', projectId: 'A1', isResource: false } },
    ];
    render(
      <Pt9ImportModal
        phase={{ kind: 'report', report }}
        mode="import"
        sourceShortName="SRC"
        onOpen={jest.fn()}
        onClose={jest.fn()}
      />,
    );

    expect(screen.queryByTestId('pt9-missing-texts')).not.toBeInTheDocument();
  });

  it('names a text whose setup has no gloss language by the text alone', () => {
    const report = makeReport();
    report.setupTexts = [{ modelText: { name: 'MDL', projectId: 'A1', isResource: false } }];
    render(
      <Pt9ImportModal
        phase={{ kind: 'report', report }}
        mode="import"
        sourceShortName="SRC"
        onOpen={jest.fn()}
        onClose={jest.fn()}
      />,
    );

    expect(screen.getByText('MDL')).toBeInTheDocument();
  });

  it('notes each text with no PT10 project once, however many setups name it', () => {
    const report = makeReport();
    report.setupTexts = [
      {
        languageId: 'en',
        modelText: { name: 'MDL', isResource: false },
        outputText: { name: 'OUT', projectId: 'B2' },
      },
      {
        languageId: 'fr',
        modelText: { name: 'MDL', isResource: false },
        outputText: { name: 'GONE' },
      },
    ];
    render(
      <Pt9ImportModal
        phase={{ kind: 'report', report }}
        mode="import"
        sourceShortName="SRC"
        onOpen={jest.fn()}
        onClose={jest.fn()}
      />,
    );

    expect(screen.getByTestId('pt9-missing-texts')).toHaveTextContent(
      'Texts not on this machine: MDL, GONE',
    );
  });

  it('omits the model and output rows when no setup names a text', () => {
    const report = makeReport();
    report.setupTexts = [{ languageId: 'en' }];
    render(
      <Pt9ImportModal
        phase={{ kind: 'report', report }}
        mode="import"
        sourceShortName="SRC"
        onOpen={jest.fn()}
        onClose={jest.fn()}
      />,
    );

    const shown = screen.getByTestId('pt9-import-report');
    expect(shown).not.toHaveTextContent('Model text');
    expect(shown).not.toHaveTextContent('Output text');
  });

  it('names the files Paratext 9 never loads', () => {
    const report = makeReport();
    report.filesPt9NeverLoads = ['Interlinear_en/Interlinear_en_opy.xml', 'Interlinear_en_GEN.xml'];
    render(
      <Pt9ImportModal
        phase={{ kind: 'report', report }}
        mode="import"
        sourceShortName="SRC"
        onOpen={jest.fn()}
        onClose={jest.fn()}
      />,
    );

    expect(screen.getByTestId('pt9-files-never-loaded')).toHaveTextContent(
      'Left out because Paratext 9 never loads them from where they are: Interlinear_en/Interlinear_en_opy.xml, Interlinear_en_GEN.xml',
    );
  });

  it('omits the never-loaded row when Paratext 9 loads every file', () => {
    render(
      <Pt9ImportModal
        phase={{ kind: 'report', report: makeReport() }}
        mode="import"
        sourceShortName="SRC"
        onOpen={jest.fn()}
        onClose={jest.fn()}
      />,
    );

    expect(screen.queryByTestId('pt9-files-never-loaded')).not.toBeInTheDocument();
  });

  it('omits the too-large row when every file was retrieved', () => {
    render(
      <Pt9ImportModal
        phase={{ kind: 'report', report: makeReport() }}
        mode="import"
        sourceShortName="SRC"
        onOpen={jest.fn()}
        onClose={jest.fn()}
      />,
    );

    expect(screen.queryByTestId('pt9-files-too-large')).not.toBeInTheDocument();
  });

  it('offers Open as well as Close on an import report and fires onOpen', async () => {
    const onOpen = jest.fn();
    render(
      <Pt9ImportModal
        phase={{ kind: 'report', report: makeReport() }}
        mode="import"
        sourceShortName="SRC"
        onOpen={onOpen}
        onClose={jest.fn()}
      />,
    );

    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(onOpen).toHaveBeenCalled();
  });

  it('offers a single Open on an offer-run report and fires it', async () => {
    const onOpen = jest.fn();
    render(
      <Pt9ImportModal
        phase={{ kind: 'report', report: makeReport() }}
        mode="offer"
        sourceShortName="SRC"
        onOpen={onOpen}
        onClose={jest.fn()}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(onOpen).toHaveBeenCalled();
  });

  it('offers only Close on a sync report', () => {
    render(
      <Pt9ImportModal
        phase={{ kind: 'report', report: makeReport() }}
        mode="sync"
        sourceShortName="SRC"
        onClose={jest.fn()}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Open' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });
});
