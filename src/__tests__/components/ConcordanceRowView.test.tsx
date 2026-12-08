/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { TokenAnalysis, TokenAnalysisLink } from 'interlinearizer';
import { Collator } from 'platform-bible-utils';
import ConcordanceRowView, {
  CONCORDANCE_DETAIL_ID,
  CONCORDANCE_ROW_STRING_KEYS,
} from '../../components/ConcordanceRowView';
import { buildConcordanceEntries, deriveConcordanceRows, indexBook } from '../../utils/concordance';
import { FIXTURE_STAMPS, makeVerseBook } from '../test-helpers';
import { withTooltipProvider } from './test-helpers';

const localizedStrings = Object.fromEntries(CONCORDANCE_ROW_STRING_KEYS.map((k) => [k, k]));

/** Builds an approved link from `tokenRef` to the analysis. */
function link(analysisId: string, tokenRef: string): TokenAnalysisLink {
  return {
    id: `${tokenRef}:${analysisId}`,
    ...FIXTURE_STAMPS,
    analysisId,
    status: 'approved',
    token: { tokenRef, surfaceText: 'light' },
  };
}

/** Builds a token analysis glossed in English, or unglossed when no gloss is given. */
function analysis(id: string, gloss?: string): TokenAnalysis {
  return { ...FIXTURE_STAMPS, id, surfaceText: 'light', gloss: gloss ? { en: gloss } : undefined };
}

type RowOptions = Partial<{
  verses: { sid: string; text: string }[];
  links: TokenAnalysisLink[];
  analyses: TokenAnalysis[];
  currentBook: string;
  isSelected: boolean;
  onSelect: (form: string) => void;
  localizedStrings: Record<string, string>;
}>;

/**
 * Renders the row for the form "light" in the given text, its status taken from the approved
 * `links` to stored `analyses`.
 */
function renderRow(options: RowOptions = {}) {
  const book = makeVerseBook(options.verses ?? [{ sid: 'GEN 1:3', text: 'Let there be light' }]);
  const entries = buildConcordanceEntries([indexBook(book)], new Collator('en'));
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
  const derived = deriveConcordanceRows(entries, approved, options.currentBook ?? 'GEN').find(
    (r) => r.entry.form === 'light',
  );
  if (!derived) throw new Error('the text has no "light" to list');
  const { entry, occurrenceCountInBook, analyzedCount, status } = derived;
  const row = {
    form: entry.form,
    displayText: entry.displayText,
    occurrenceCount: entry.occurrences.length,
    occurrenceCountInBook,
    analyzedCount,
    status,
  };
  return render(
    withTooltipProvider(
      <ul>
        <ConcordanceRowView
          isSelected={options.isSelected ?? false}
          localizedStrings={options.localizedStrings ?? localizedStrings}
          occurrenceCountInBookLabel="in Genesis"
          onSelect={options.onSelect ?? (() => {})}
          row={row}
          sourceLanguageTag="hbo"
        />
      </ul>,
    ),
  );
}

/** "light" once in each of three verses. */
const LIGHT_VERSES = [
  { sid: 'GEN 1:3', text: 'light' },
  { sid: 'GEN 1:4', text: 'light' },
  { sid: 'GEN 1:5', text: 'light' },
];

describe('ConcordanceRowView', () => {
  it('shows the form by its display spelling, in the source language', () => {
    renderRow({ verses: [{ sid: 'GEN 1:1', text: 'Light light' }] });

    const form = screen.getByTestId('concordance-row-form');
    expect(form).toHaveTextContent('Light');
    expect(form).toHaveAttribute('lang', 'hbo');
  });

  it('shows how often the form occurs in the whole text and in the current book', () => {
    renderRow({ verses: LIGHT_VERSES });

    expect(screen.getByTestId('concordance-row-count')).toHaveTextContent('3');
    expect(screen.getByTestId('concordance-row-count-in-book')).toHaveTextContent('3');
  });

  it('spells out what each count means for assistive tech', () => {
    renderRow({ verses: LIGHT_VERSES });

    expect(screen.getByTestId('concordance-row-count')).toHaveTextContent(
      '%interlinearizer_concordance_occurrenceCount%',
    );
    expect(screen.getByTestId('concordance-row-count-in-book')).toHaveTextContent('in Genesis');
  });

  it('names the status and each count on hover', () => {
    renderRow({
      verses: LIGHT_VERSES,
      localizedStrings: {
        ...localizedStrings,
        '%interlinearizer_concordance_occurrenceCount%': 'occurrences',
        '%interlinearizer_concordance_status_unanalyzed%': 'Unanalyzed',
      },
    });

    expect(screen.getByTestId('concordance-status')).toHaveAttribute('title', 'Unanalyzed');
    expect(screen.getByTestId('concordance-row-count')).toHaveAttribute('title', 'occurrences');
    expect(screen.getByTestId('concordance-row-count-in-book')).toHaveAttribute(
      'title',
      'in Genesis',
    );
  });

  it.each([
    ['analyzed', ['GEN 1:3:0', 'GEN 1:4:0', 'GEN 1:5:0'], 'circle-check-icon'],
    ['partlyAnalyzed', ['GEN 1:3:0'], 'circle-dashed-icon'],
    ['unanalyzed', [], 'circle-icon'],
  ])('marks a %s form with its own icon and label', async (status, refs, icon) => {
    renderRow({
      verses: LIGHT_VERSES,
      links: refs.map((ref) => link('a1', ref)),
      analyses: [analysis('a1')],
    });

    const marker = screen.getByTestId('concordance-status');
    expect(marker).toHaveAttribute('data-status', status);
    expect(within(marker).getByTestId(icon)).toBeInTheDocument();
    expect(marker).toHaveTextContent(`%interlinearizer_concordance_status_${status}%`);
  });

  it('names the detail pane as what the row controls', () => {
    renderRow();

    expect(screen.getByTestId('concordance-row-button')).toHaveAttribute(
      'aria-controls',
      CONCORDANCE_DETAIL_ID,
    );
  });

  it('marks the picked row', () => {
    renderRow({ isSelected: true });

    expect(screen.getByTestId('concordance-row')).toHaveAttribute('data-selected', 'true');
    expect(screen.getByTestId('concordance-row-button')).toHaveAttribute('aria-current', 'true');
  });

  it('leaves a row that is not picked unmarked', () => {
    renderRow();

    expect(screen.getByTestId('concordance-row')).toHaveAttribute('data-selected', 'false');
    expect(screen.getByTestId('concordance-row-button')).not.toHaveAttribute('aria-current');
  });

  it('reports its form when picked', async () => {
    const onSelect = jest.fn();
    renderRow({ onSelect });

    await userEvent.click(screen.getByTestId('concordance-row-button'));

    expect(onSelect).toHaveBeenCalledWith('light');
  });
});
