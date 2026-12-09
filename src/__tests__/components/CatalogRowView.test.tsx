/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TooltipProvider } from 'platform-bible-react';
import type { ComponentProps } from 'react';
import CatalogRowView, { ROW_STRING_KEYS } from '../../components/CatalogRowView';
import { EmptyAnalysisProvider, testSenseRef, withLexicon } from './test-helpers';

/**
 * Each key resolving to itself, except those that fill in placeholders, such as the check box's
 * label, which names the row's form and gloss.
 */
const STRINGS = {
  ...Object.fromEntries(ROW_STRING_KEYS.map((k) => [k, k])),
  '%interlinearizer_analysisCatalog_check%': 'Select {form}: {gloss}',
};

/** The lexicon every row is rendered under. */
const SENSES = { 's-word': { gloss: { en: 'word' } } };

/** The analysis a row lists. */
type ListedRow = ComponentProps<typeof CatalogRowView>['row'];

/** A row of one analysis, carrying only what a case sets beyond its form and gloss. */
function row(overrides: Partial<ListedRow> = {}): ListedRow {
  return {
    analysisId: 'ta-1',
    surfaceText: 'λόγος',
    gloss: 'word',
    usageCount: 0,
    usageCountInBook: 0,
    staleCount: 0,
    ...overrides,
  };
}

/** The row, unpicked and checkable, with every callback stubbed unless a test says otherwise. */
function renderRow(overrides: Partial<ComponentProps<typeof CatalogRowView>> = {}) {
  const props = {
    row: row(),
    analysisLanguage: 'en',
    isSelected: false,
    onSelect: jest.fn(),
    detailId: 'test-detail',
    isNotInText: false,
    isChecked: false,
    onCheckedChange: jest.fn(),
    localizedStrings: STRINGS,
    ...overrides,
  };
  const { ui, resolveSense } = withLexicon(
    <EmptyAnalysisProvider analysisLanguage="en">
      <TooltipProvider>
        <table>
          <tbody>
            <CatalogRowView {...props} />
          </tbody>
        </table>
      </TooltipProvider>
    </EmptyAnalysisProvider>,
    SENSES,
  );
  render(ui);
  return { ...props, resolveSense };
}

describe('CatalogRowView', () => {
  it('names the analysis by its surface form and gloss', () => {
    renderRow();

    expect(screen.getByTestId('catalog-row-surface')).toHaveTextContent('λόγος');
    expect(screen.getByTestId('catalog-row-gloss')).toHaveTextContent('word');
  });

  it('offers the surface form and gloss in full, both being truncated to one line', () => {
    renderRow();

    expect(screen.getByTestId('catalog-row-surface')).toHaveAttribute('title', 'λόγος');
    expect(screen.getByTestId('catalog-row-gloss')).toHaveAttribute('title', 'word');
  });

  it('marks a missing gloss with the localized placeholder', () => {
    renderRow({
      row: row({ gloss: '' }),
      localizedStrings: { ...STRINGS, '%interlinearizer_analysisCatalog_noGloss%': '(none)' },
    });

    expect(screen.getByTestId('catalog-row-gloss')).toHaveTextContent('(none)');
  });

  it('marks a missing gloss with a dash until the placeholder resolves', () => {
    renderRow({ row: row({ gloss: '' }) });

    expect(screen.getByTestId('catalog-row-gloss')).toHaveTextContent('—');
  });

  it("shows the linked sense's gloss where the analysis stores none", async () => {
    renderRow({ row: row({ gloss: '', glossSenseRef: testSenseRef('s-word') }) });

    await waitFor(() => expect(screen.getByTestId('catalog-row-gloss')).toHaveTextContent('word'));
  });

  it('marks a missing gloss with a dash where the lexicon cannot resolve its link', async () => {
    const { resolveSense } = renderRow({
      row: row({ gloss: '', glossSenseRef: testSenseRef('gone') }),
    });

    await waitFor(() => expect(resolveSense).toHaveBeenCalled());
    await act(async () => {
      await resolveSense.mock.results[0].value;
    });
    expect(screen.getByTestId('catalog-row-gloss')).toHaveTextContent('—');
  });

  it('shows the counts of uses in the current book and in the whole draft', () => {
    renderRow({ row: row({ usageCount: 5, usageCountInBook: 2 }) });

    expect(screen.getByTestId('catalog-row-usage-count-in-book')).toHaveTextContent('2');
    expect(screen.getByTestId('catalog-row-usage-count')).toHaveTextContent('5');
  });

  it('names the stale count on hover', () => {
    renderRow({
      row: row({ staleCount: 1 }),
      localizedStrings: {
        ...STRINGS,
        '%interlinearizer_analysisCatalog_staleCount%': 'stale',
      },
    });

    expect(screen.getByTestId('catalog-row-stale-count')).toHaveAttribute('title', 'stale');
  });

  it('counts the places the analysis went stale at', () => {
    renderRow({ row: row({ staleCount: 2 }) });

    expect(screen.getByTestId('catalog-row-stale-count')).toHaveTextContent('2');
  });

  it('shows no stale count for an analysis with none', () => {
    renderRow();

    expect(screen.queryByTestId('catalog-row-stale-count')).not.toBeInTheDocument();
  });

  it('marks an analysis whose form the text lacks', () => {
    renderRow({ isNotInText: true });

    expect(screen.getByTestId('catalog-row-not-in-text')).toHaveTextContent(
      '%interlinearizer_analysisCatalog_notInText%',
    );
  });

  it('leaves unmarked an analysis whose form the text holds', () => {
    renderRow();

    expect(screen.queryByTestId('catalog-row-not-in-text')).not.toBeInTheDocument();
  });

  it('leaves a row that is not picked unmarked', () => {
    renderRow();

    expect(screen.getByTestId('catalog-row')).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByTestId('catalog-row')).not.toHaveAttribute('data-state');
  });

  it('marks the picked row as selected', () => {
    renderRow({ isSelected: true });

    expect(screen.getByTestId('catalog-row')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('catalog-row')).toHaveAttribute('data-state', 'selected');
  });

  it('names the detail pane as what the row controls', () => {
    renderRow();

    expect(screen.getByTestId('catalog-row')).toHaveAttribute('aria-controls', 'test-detail');
  });

  it('asks for its analysis to be picked when clicked', async () => {
    const { onSelect } = renderRow();

    await userEvent.click(screen.getByTestId('catalog-row-gloss'));

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith('ta-1');
  });

  it('asks for its analysis to be picked when focused', () => {
    const { onSelect } = renderRow();

    act(() => screen.getByTestId('catalog-row').focus());

    expect(onSelect).toHaveBeenCalledWith('ta-1');
  });

  it('leaves its analysis unpicked when its check box is clicked', async () => {
    const { onSelect } = renderRow();

    await userEvent.click(screen.getByTestId('catalog-row-check'));

    expect(onSelect).not.toHaveBeenCalled();
  });

  it('labels the check box with the form and gloss it selects', () => {
    renderRow();

    expect(screen.getByTestId('catalog-row-check')).toHaveAccessibleName('Select λόγος: word');
  });

  it('labels the check box of an analysis with no gloss by the placeholder', () => {
    renderRow({
      row: row({ gloss: '' }),
      localizedStrings: { ...STRINGS, '%interlinearizer_analysisCatalog_noGloss%': '(none)' },
    });

    expect(screen.getByTestId('catalog-row-check')).toHaveAccessibleName('Select λόγος: (none)');
  });

  it('shows the row as checked', () => {
    renderRow({ isChecked: true });

    expect(screen.getByTestId('catalog-row-check')).toBeChecked();
  });

  it('asks for the row to be checked by its analysis', async () => {
    const { onCheckedChange } = renderRow();

    await userEvent.click(screen.getByTestId('catalog-row-check'));

    expect(onCheckedChange).toHaveBeenCalledWith('ta-1', true);
  });

  it('offers no check box without a way to report it', () => {
    renderRow({ onCheckedChange: undefined });

    expect(screen.queryByTestId('catalog-row-check')).not.toBeInTheDocument();
  });
});
