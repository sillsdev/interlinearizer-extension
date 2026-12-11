/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import papi from '@papi/frontend';
import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { TextAnalysis, TokenAnalysisLink } from 'interlinearizer';
import CatalogRowDetail, {
  PLACE_FETCH_STEP,
  ROW_DETAIL_STRING_KEYS,
} from '../../components/CatalogRowDetail';
import { createGlossRetry } from '../../components/CatalogRowEditor';
import { CATALOG_FIRST_PLACES, type CatalogPageRow } from '../../services/catalogPages';
import { emptyAnalysis } from '../../types/empty-factories';
import type { CatalogUsage } from '../../utils/analysis-query';
import { renderWithAnalysis, settle } from './analysis-provider';
import { FIXTURE_STAMPS, makeVerseBook } from '../test-helpers';
import { withTooltipProvider } from './test-helpers';

const localizedStrings = {
  ...Object.fromEntries(ROW_DETAIL_STRING_KEYS.map((k) => [k, k])),
  '%interlinearizer_analysisCatalog_detailCounts%': '{inBook} in {book} of {total}',
};

/** Builds an approved link from the token at `tokenRef` to the analysis `ta-1`. */
function link(tokenRef: string): TokenAnalysisLink {
  return {
    ...FIXTURE_STAMPS,
    id: `link-${tokenRef}`,
    analysisId: 'ta-1',
    status: 'approved',
    token: { tokenRef, surfaceText: 'word' },
  };
}

/** A place in Genesis 1, at the verse `verse`. */
function usage(verse: number): CatalogUsage {
  return { tokenRef: `GEN 1:${verse}:0`, book: 'GEN', chapter: 1, verse, charStart: 0 };
}

/** A draft holding `ta-1`, used at the first word of each verse in `verses`. */
function draftUsedAt(verses: readonly number[]): TextAnalysis {
  return {
    ...emptyAnalysis(),
    tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'word', gloss: { en: 'w' } }],
    tokenAnalysisLinks: verses.map((verse) => link(`GEN 1:${verse}:0`)),
  };
}

/** The page row for `ta-1`, carrying `firstUsages` of its `usageCount` usages. */
function pageRow(usageCount: number, firstUsages: readonly CatalogUsage[]): CatalogPageRow {
  return {
    analysisId: 'ta-1',
    surfaceText: 'word',
    form: 'word',
    gloss: 'w',
    morphemes: [],
    usageCount,
    usageCountInBook: usageCount,
    staleCount: 0,
    books: new Set(['GEN']),
    firstUsages,
    firstStaleLocations: [],
    hasHomograph: false,
    isNotInText: false,
  };
}

type DetailOptions = Partial<{
  row: CatalogPageRow;
  analysis: TextAnalysis;
  readOnly: boolean;
  onUsageSelect: (analysisId: string, usage: CatalogUsage) => void;
  onMergeRequest: (analysisId: string) => void;
  verseCount: number;
}>;

/** Renders the detail of `ta-1`, used once at GEN 1:1 unless told otherwise. */
async function renderDetail(options: DetailOptions = {}) {
  const book = makeVerseBook(
    Array.from({ length: options.verseCount ?? 3 }, (_unused, index) => ({
      sid: `GEN 1:${index + 1}`,
      text: 'word',
    })),
  );
  await renderWithAnalysis(
    withTooltipProvider(
      <CatalogRowDetail
        analysisLanguage="en"
        breakdownDraft={undefined}
        currentBook="GEN"
        currentBookName="Genesis"
        glossRetry={createGlossRetry(() => {})}
        liveSurfaceText={() => undefined}
        localizedStrings={localizedStrings}
        onAdoptMorphemeSenseGloss={jest.fn()}
        onAdoptSenseGloss={jest.fn()}
        onBreakdownDraftChange={jest.fn()}
        onDeleteRequest={jest.fn()}
        onGlossCommit={jest.fn()}
        onLinkMorphemeSense={jest.fn()}
        onLinkSense={jest.fn()}
        onMergeRequest={options.onMergeRequest}
        onMorphemeGlossCommit={jest.fn()}
        onMorphemesCommit={jest.fn()}
        onMorphemesConfirm={jest.fn()}
        onStaleDiscard={jest.fn()}
        onStaleReapply={jest.fn()}
        onStaleSelect={jest.fn()}
        onUnlinkMorphemeSense={jest.fn()}
        onUnlinkSense={jest.fn()}
        onUsageSelect={options.onUsageSelect ?? jest.fn()}
        row={options.row ?? pageRow(1, [usage(1)])}
        showMorphology
        sourceLanguageTag="grc"
      />,
    ),
    { analysis: options.analysis ?? draftUsedAt([1]), book, readOnly: options.readOnly },
  );
  await settle();
}

/** Renders the detail of `ta-1`, used at the first word of each of the first `count` verses. */
async function renderDetailUsedAtFirst(count: number) {
  const verses = Array.from({ length: count }, (_unused, index) => index + 1);
  await renderDetail({
    row: pageRow(
      count,
      verses.map((verse) => usage(verse)),
    ),
    analysis: draftUsedAt(verses),
    verseCount: count,
  });
}

describe('CatalogRowDetail', () => {
  it('is a region named by its form', async () => {
    await renderDetail();

    expect(screen.getByRole('region', { name: 'word' })).toBeInTheDocument();
  });

  it('mounts only the first usages of an analysis used in many places', async () => {
    await renderDetailUsedAtFirst(60);

    // The window mounts 40 rows at first.
    expect(screen.getAllByTestId('catalog-usage')).toHaveLength(40);
  });

  it('mounts more usages as the end of those mounted comes into view', async () => {
    await renderDetailUsedAtFirst(60);

    act(() => {
      global.triggerIntersection(screen.getByTestId('catalog-usages-sentinel'), true);
    });
    await settle();

    expect(screen.getAllByTestId('catalog-usage')).toHaveLength(60);
  });

  it('asks the host for no places while its page carries every one', async () => {
    await renderDetail();

    expect(papi.commands.sendCommand).not.toHaveBeenCalledWith(
      'interlinearizer.getCatalogPlaces',
      expect.anything(),
    );
  });

  it('asks the host for a step of usages past those its page carries', async () => {
    const verses = Array.from({ length: 300 }, (_unused, index) => index + 1);
    await renderDetail({
      row: pageRow(
        300,
        verses.slice(0, CATALOG_FIRST_PLACES).map((verse) => usage(verse)),
      ),
      analysis: draftUsedAt(verses),
      verseCount: 300,
    });

    expect(papi.commands.sendCommand).toHaveBeenCalledWith(
      'interlinearizer.getCatalogPlaces',
      expect.objectContaining({ usageCount: CATALOG_FIRST_PLACES + PLACE_FETCH_STEP }),
    );
  });

  it('names the analysis by its form', async () => {
    await renderDetail({ row: { ...pageRow(1, [usage(1)]), surfaceText: 'Word' } });

    expect(screen.getByTestId('catalog-row-detail-form')).toHaveTextContent('Word');
  });

  it('counts the usages in the current book beside those in the whole text', async () => {
    await renderDetail({
      row: { ...pageRow(3, [usage(1)]), usageCountInBook: 2 },
    });

    expect(screen.getByTestId('catalog-row-detail-counts')).toHaveTextContent('2 in Genesis of 3');
  });

  it('lists each usage by its verse', async () => {
    await renderDetail();

    expect(screen.getByTestId('catalog-usage')).toHaveTextContent('GEN 1:1');
  });

  it('reports the usage a reader picks', async () => {
    const onUsageSelect = jest.fn();
    await renderDetail({ onUsageSelect });

    await userEvent.click(screen.getByTestId('catalog-usage'));

    expect(onUsageSelect).toHaveBeenCalledWith('ta-1', usage(1));
  });

  it('says so when nothing uses the analysis', async () => {
    await renderDetail({ row: pageRow(0, []), analysis: draftUsedAt([]) });

    expect(screen.getByTestId('catalog-row-detail')).toHaveTextContent(
      '%interlinearizer_analysisCatalog_noUsages%',
    );
  });

  it('lists every usage, the ones its page left out among them', async () => {
    await renderDetail({ row: pageRow(3, [usage(1)]), analysis: draftUsedAt([1, 2, 3]) });

    expect(screen.getAllByTestId('catalog-usage').map((u) => u.textContent)).toEqual([
      'GEN 1:1',
      'GEN 1:2',
      'GEN 1:3',
    ]);
  });

  it('offers a merge when given a merge request', async () => {
    const onMergeRequest = jest.fn();
    await renderDetail({ onMergeRequest });

    await userEvent.click(screen.getByTestId('catalog-row-merge'));

    expect(onMergeRequest).toHaveBeenCalledWith('ta-1');
  });

  it('withholds only the merge when given no merge request', async () => {
    await renderDetail();

    expect(screen.queryByTestId('catalog-row-merge')).not.toBeInTheDocument();
    expect(screen.getByTestId('catalog-row-delete')).toBeInTheDocument();
  });

  it('offers no actions on a read-only analysis', async () => {
    await renderDetail({ readOnly: true, onMergeRequest: jest.fn() });

    expect(screen.queryByTestId('catalog-row-merge')).not.toBeInTheDocument();
    expect(screen.queryByTestId('catalog-row-delete')).not.toBeInTheDocument();
  });
});
