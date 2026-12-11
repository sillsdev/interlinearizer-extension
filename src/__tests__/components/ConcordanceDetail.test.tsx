/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Book, TokenAnalysis, TokenAnalysisLink } from 'interlinearizer';
import type { ResolvedSense } from 'interlinearizer/lexicon';
import { Collator } from 'platform-bible-utils';
import ConcordanceDetail, {
  CONCORDANCE_DETAIL_STRING_KEYS,
  OCCURRENCE_FETCH_STEP,
} from '../../components/ConcordanceDetail';
import { FETCH_AHEAD_COUNT } from '../../hooks/useFetchedRowWindow';
import { EXTEND_CHUNK, INITIAL_ROW_COUNT } from '../../hooks/useRowWindow';
import { emptyAnalysis } from '../../types/empty-factories';
import {
  ConcordanceEntryList,
  deriveConcordanceRows,
  indexBook,
  segmentWords,
  type ConcordanceOccurrence,
  type ConcordanceScope,
  type ListScope,
} from '../../utils/concordance';
import { readText } from '../cache/fake-host';
import { failingOnce } from '../cache/hook-sessions';
import { prepareAnalysis, settle } from './analysis-provider';
import { FIXTURE_STAMPS, makeTokenLink, makeVerseBook } from '../test-helpers';
import { testSenseRef, withLexicon, withTooltipProvider } from './test-helpers';

const localizedStrings = Object.fromEntries(CONCORDANCE_DETAIL_STRING_KEYS.map((k) => [k, k]));

/** Builds an approved link from `tokenRef` to the analysis, on an occurrence of "light". */
function link(analysisId: string, tokenRef: string): TokenAnalysisLink {
  return makeTokenLink(analysisId, tokenRef, { surfaceText: 'light' });
}

/** Builds a token analysis glossed in English, or unglossed when no gloss is given. */
function analysis(id: string, gloss?: string): TokenAnalysis {
  return { ...FIXTURE_STAMPS, id, surfaceText: 'light', gloss: gloss ? { en: gloss } : undefined };
}

type DetailOptions = Partial<{
  verses: { sid: string; text: string }[];
  links: TokenAnalysisLink[];
  analyses: TokenAnalysis[];
  /** The part of the text the detail lists; the whole text by default. */
  scope: ConcordanceScope;
  scopeLabel: string;
  onOccurrenceSelect: (occurrence: ConcordanceOccurrence) => void;
  localizedStrings: Record<string, string>;
  /** Senses in the connected lexicon, by sense id. */
  senses: Record<string, ResolvedSense>;
  /** Has the host fail the first fetch of the occurrences. */
  failFirstFetch: boolean;
}>;

/** `scope` as the entry list reads it, with a segment scope's segment found in `book`. */
function listScopeIn(book: Book, scope: ConcordanceScope): ListScope {
  if (scope.kind !== 'segment') return scope;
  const words = segmentWords(book, scope.segment);
  if (!words) throw new Error(`the text has no segment ${scope.segment}`);
  return { kind: 'segment', book: scope.book, ...words };
}

/**
 * Renders the detail of the form "light" in the given text, its occurrences served by a fake host
 * over a draft holding `analyses` and `links`. Waits for the first fetch of them to settle.
 */
async function renderDetail(options: DetailOptions = {}) {
  const book = makeVerseBook(options.verses ?? [{ sid: 'GEN 1:3', text: 'Let there be light' }]);
  const scope = options.scope ?? { kind: 'text' };
  const scoped = new ConcordanceEntryList([indexBook(book)], new Collator('en')).findInScope(
    'light',
    listScopeIn(book, scope),
  );
  if (!scoped) throw new Error('the scope has no "light" to list');
  const analyses = options.analyses ?? [];
  const links = options.links ?? [];
  const stored = new Set(analyses.map(({ id }) => id));
  const approved = {
    light: Object.fromEntries(
      links
        .filter(({ analysisId }) => stored.has(analysisId))
        .map(({ token, analysisId }) => [token.tokenRef, analysisId]),
    ),
  };
  const [{ entry, occurrenceCountInScope, analyzedCount, status }] = deriveConcordanceRows(
    [scoped],
    approved,
  );
  const row = {
    form: entry.form,
    displayText: entry.displayText,
    occurrenceCount: entry.occurrences.length,
    occurrenceCountInScope,
    analyzedCount,
    status,
  };
  const Provider = await prepareAnalysis(
    { ...emptyAnalysis(), tokenAnalyses: analyses, tokenAnalysisLinks: links },
    book,
    readText([], [book]),
  );
  if (options.failFirstFetch) failingOnce('interlinearizer.getConcordance');
  const rendered = render(
    withLexicon(
      withTooltipProvider(
        <ConcordanceDetail
          analysisLanguage="en"
          localizedStrings={options.localizedStrings ?? localizedStrings}
          onOccurrenceSelect={options.onOccurrenceSelect ?? (() => {})}
          row={row}
          scope={scope}
          scopeLabel={options.scopeLabel ?? 'GEN'}
          sourceLanguageTag="hbo"
        />,
      ),
      options.senses,
    ).ui,
    { wrapper: ({ children }) => <Provider>{children}</Provider> },
  );
  await settle();
  return rendered;
}

/** "light" once in each of three verses. */
const LIGHT_VERSES = [
  { sid: 'GEN 1:3', text: 'light' },
  { sid: 'GEN 1:4', text: 'light' },
  { sid: 'GEN 1:5', text: 'light' },
];

describe('ConcordanceDetail', () => {
  it('is a region named by its form', async () => {
    await renderDetail({ verses: [{ sid: 'GEN 1:1', text: 'Light light' }] });

    expect(screen.getByRole('region', { name: 'Light' })).toBeInTheDocument();
  });

  it('shows the form by its display spelling, in the source language', async () => {
    await renderDetail({ verses: [{ sid: 'GEN 1:1', text: 'Light light' }] });

    const form = screen.getByTestId('concordance-detail-form');
    expect(form).toHaveTextContent('Light');
    expect(form).toHaveAttribute('lang', 'hbo');
  });

  /** The scope of the segment GEN 1:4, which holds one of {@link LIGHT_VERSES}' occurrences. */
  const SEGMENT_1_4: ConcordanceScope = { kind: 'segment', book: 'GEN', segment: 'GEN 1:4' };

  it('counts the occurrences within the scope beside those in the whole text', async () => {
    await renderDetail({
      verses: LIGHT_VERSES,
      scope: SEGMENT_1_4,
      scopeLabel: 'GEN 1:4',
      localizedStrings: {
        ...localizedStrings,
        '%interlinearizer_concordance_detailCounts%': '{inScope} in {scope} of {total}',
      },
    });

    expect(screen.getByTestId('concordance-detail-counts')).toHaveTextContent('1 in GEN 1:4 of 3');
  });

  it('counts the occurrences in the whole text alone over the whole text', async () => {
    await renderDetail({
      verses: LIGHT_VERSES,
      localizedStrings: {
        ...localizedStrings,
        '%interlinearizer_concordance_detailCountsText%': '{total} in all',
      },
    });

    expect(screen.getByTestId('concordance-detail-counts')).toHaveTextContent('3 in all');
  });

  it('lists only the occurrences within the scope', async () => {
    await renderDetail({ verses: LIGHT_VERSES, scope: SEGMENT_1_4 });

    expect(screen.getAllByTestId('concordance-occurrence').map((o) => o.dataset.tokenRef)).toEqual([
      'GEN 1:4:0',
    ]);
  });

  it('marks how much of the form is analyzed', async () => {
    await renderDetail({ links: [link('a1', 'GEN 1:3:13')], analyses: [analysis('a1', 'light')] });

    expect(screen.getByTestId('concordance-status')).toHaveAttribute('data-status', 'analyzed');
  });

  it('lists each analysis with how many occurrences it covers, most used first', async () => {
    await renderDetail({
      verses: LIGHT_VERSES,
      links: [link('lamp', 'GEN 1:3:0'), link('light', 'GEN 1:4:0'), link('light', 'GEN 1:5:0')],
      analyses: [analysis('lamp', 'lamp'), analysis('light', 'light')],
    });

    expect(screen.getAllByTestId('concordance-tally').map((t) => t.textContent)).toEqual([
      'light 2',
      'lamp 1',
    ]);
  });

  it('lists an analysis with no gloss as unglossed', async () => {
    await renderDetail({ links: [link('a1', 'GEN 1:3:13')], analyses: [analysis('a1')] });

    expect(screen.getByTestId('concordance-tally')).toHaveTextContent(
      '%interlinearizer_concordance_noGloss%',
    );
  });

  it('counts the occurrences no analysis covers', async () => {
    await renderDetail({
      verses: LIGHT_VERSES,
      links: [link('a1', 'GEN 1:3:0')],
      analyses: [analysis('a1', 'light')],
    });

    expect(screen.getByTestId('concordance-tally-unanalyzed')).toHaveTextContent(
      '%interlinearizer_concordance_unanalyzed% 2',
    );
  });

  it('omits the unanalyzed count when every occurrence is analyzed', async () => {
    await renderDetail({ links: [link('a1', 'GEN 1:3:13')], analyses: [analysis('a1', 'light')] });

    expect(screen.queryByTestId('concordance-tally-unanalyzed')).not.toBeInTheDocument();
  });

  it('lists each occurrence by reference within its verse, the form marked', async () => {
    await renderDetail();

    const occurrence = screen.getByTestId('concordance-occurrence');
    expect(occurrence).toHaveTextContent('GEN 1:3');
    const context = within(occurrence).getByTestId('concordance-context');
    expect(context).toHaveAttribute('lang', 'hbo');
    expect(context).toHaveTextContent('Let there be light');
    expect(within(context).getByRole('mark')).toHaveTextContent('light');
  });

  it('marks where a long verse was cut short', async () => {
    const filler = 'and the evening and the morning were the first day of all';
    await renderDetail({ verses: [{ sid: 'GEN 1:5', text: `${filler} light light ${filler}` }] });

    const [first] = screen.getAllByTestId('concordance-context');
    expect(first).toHaveTextContent(/^…/);
    expect(first).toHaveTextContent(/…$/);
  });

  it('reads a line break in the verse as a space', async () => {
    await renderDetail({ verses: [{ sid: 'GEN 1:3', text: 'there\nwas light' }] });

    expect(screen.getByTestId('concordance-context')).toHaveTextContent('there was light');
  });

  it('shows the gloss an analyzed occurrence carries', async () => {
    await renderDetail({ links: [link('a1', 'GEN 1:3:13')], analyses: [analysis('a1', 'light')] });

    expect(screen.getByTestId('concordance-occurrence-gloss')).toHaveTextContent('light');
  });

  it('shows an analyzed occurrence with no gloss as unglossed', async () => {
    await renderDetail({ links: [link('a1', 'GEN 1:3:13')], analyses: [analysis('a1')] });

    expect(screen.getByTestId('concordance-occurrence-gloss')).toHaveTextContent(
      '%interlinearizer_concordance_noGloss%',
    );
  });

  it("shows the lexicon sense's gloss for an analysis that stores none", async () => {
    await renderDetail({
      links: [link('a1', 'GEN 1:3:13')],
      analyses: [{ ...analysis('a1'), glossSenseRef: testSenseRef('s-light') }],
      senses: { 's-light': { gloss: { en: 'brightness' } } },
    });

    await waitFor(() =>
      expect(screen.getByTestId('concordance-tally')).toHaveTextContent('brightness'),
    );
    expect(screen.getByTestId('concordance-occurrence-gloss')).toHaveTextContent('brightness');
  });

  it('marks an unanalyzed occurrence', async () => {
    await renderDetail();

    expect(screen.getByTestId('concordance-occurrence-gloss')).toHaveTextContent(
      '%interlinearizer_concordance_unanalyzed%',
    );
  });

  it('reports the occurrence a reader picks', async () => {
    const onOccurrenceSelect = jest.fn();
    await renderDetail({ onOccurrenceSelect });
    await userEvent.click(screen.getByTestId('concordance-occurrence'));

    expect(onOccurrenceSelect).toHaveBeenCalledWith(
      expect.objectContaining({ tokenRef: 'GEN 1:3:13' }),
    );
  });

  it("says when the occurrences couldn't be loaded", async () => {
    await renderDetail({ failFirstFetch: true });

    expect(screen.getByRole('alert')).toHaveTextContent(
      '%interlinearizer_concordance_occurrencesLoadFailed%',
    );
    expect(screen.queryByTestId('concordance-occurrence')).not.toBeInTheDocument();
  });

  it('fetches the occurrences again from its retry control', async () => {
    await renderDetail({ failFirstFetch: true });

    await userEvent.click(
      screen.getByRole('button', { name: '%interlinearizer_concordance_retry%' }),
    );
    await settle();

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByTestId('concordance-occurrence')).toBeInTheDocument();
  });

  describe('with many occurrences', () => {
    /** "light" once in each of `count` verses. */
    function manyVerses(count: number) {
      return Array.from({ length: count }, (_unused, index) => ({
        sid: `GEN ${Math.floor(index / 100) + 1}:${(index % 100) + 1}`,
        text: 'light',
      }));
    }

    /** Brings the end of the mounted occurrences into view. */
    function reachEnd(): void {
      act(() => {
        global.triggerIntersection(screen.getByTestId('concordance-occurrences-sentinel'), true);
      });
    }

    /** Grows the window past the occurrences that the first fetch asked for. */
    async function reachPastFirstFetch(): Promise<void> {
      // The first window counts as one chunk, so this many reaches pass the step by one chunk.
      for (let reached = 0; reached <= OCCURRENCE_FETCH_STEP / EXTEND_CHUNK; reached += 1)
        reachEnd();
      await settle();
    }

    it('mounts only the first occurrences', async () => {
      await renderDetail({ verses: manyVerses(300) });

      expect(screen.getAllByTestId('concordance-occurrence')).toHaveLength(INITIAL_ROW_COUNT);
    });

    it('mounts more as the end of what is mounted comes into view', async () => {
      await renderDetail({ verses: manyVerses(300) });
      const before = screen.getAllByTestId('concordance-occurrence').length;

      reachEnd();
      await settle();

      expect(screen.getAllByTestId('concordance-occurrence').length).toBeGreaterThan(before);
    });

    it('fetches more once the window grows past the occurrences that have arrived', async () => {
      await renderDetail({ verses: manyVerses(300) });
      await reachPastFirstFetch();

      reachEnd();
      reachEnd();
      await settle();

      // Without a second fetch, the window stops FETCH_AHEAD_COUNT past the first fetch's occurrences.
      expect(screen.getAllByTestId('concordance-occurrence').length).toBeGreaterThan(
        OCCURRENCE_FETCH_STEP + FETCH_AHEAD_COUNT,
      );
    });

    it("says when more occurrences couldn't be loaded, keeping those shown", async () => {
      await renderDetail({ verses: manyVerses(300) });
      failingOnce('interlinearizer.getConcordance');

      await reachPastFirstFetch();

      expect(screen.getByRole('alert')).toHaveTextContent(
        '%interlinearizer_concordance_occurrencesLoadFailed%',
      );
      expect(screen.getAllByTestId('concordance-occurrence')).toHaveLength(OCCURRENCE_FETCH_STEP);
    });

    it('fetches again on reaching the end after a fetch of more fails', async () => {
      await renderDetail({ verses: manyVerses(300) });
      failingOnce('interlinearizer.getConcordance');
      await reachPastFirstFetch();
      expect(screen.getAllByTestId('concordance-occurrence')).toHaveLength(OCCURRENCE_FETCH_STEP);

      reachEnd();
      await settle();

      expect(screen.getAllByTestId('concordance-occurrence').length).toBeGreaterThan(
        OCCURRENCE_FETCH_STEP,
      );
    });
  });
});
