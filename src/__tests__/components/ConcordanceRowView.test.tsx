/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Collator } from 'platform-bible-utils';
import ConcordanceRowView, {
  CONCORDANCE_ROW_STRING_KEYS,
} from '../../components/ConcordanceRowView';
import { buildConcordanceEntries, deriveConcordanceRows, indexBook } from '../../utils/concordance';
import { makeVerseBook } from '../test-helpers';
import { withTooltipProvider } from './test-helpers';

const localizedStrings = Object.fromEntries(CONCORDANCE_ROW_STRING_KEYS.map((k) => [k, k]));

type RowOptions = Partial<{
  verses: { sid: string; text: string }[];
  /** The analysis each approved occurrence of "light" is approved to, by token ref. */
  approved: Record<string, string>;
  currentBook: string;
  isSelected: boolean;
  onSelect: (form: string) => void;
  localizedStrings: Record<string, string>;
}>;

/** Renders the row for the form "light" in the given text, its status taken from `approved`. */
function renderRow(options: RowOptions = {}) {
  const book = makeVerseBook(options.verses ?? [{ sid: 'GEN 1:3', text: 'Let there be light' }]);
  const entries = buildConcordanceEntries([indexBook(book)], new Collator('en'));
  const derived = deriveConcordanceRows(
    entries,
    { light: options.approved ?? {} },
    options.currentBook ?? 'GEN',
  ).find((r) => r.entry.form === 'light');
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
      <table>
        <tbody>
          <ConcordanceRowView
            detailId="test-detail"
            isSelected={options.isSelected ?? false}
            localizedStrings={options.localizedStrings ?? localizedStrings}
            onSelect={options.onSelect ?? (() => {})}
            row={row}
            sourceLanguageTag="hbo"
          />
        </tbody>
      </table>,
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
    renderRow({ verses: LIGHT_VERSES, currentBook: 'EXO' });

    expect(screen.getByTestId('concordance-row-count')).toHaveTextContent('3');
    expect(screen.getByTestId('concordance-row-count-in-book')).toHaveTextContent('0');
  });

  it('marks the form with its status', () => {
    renderRow({ approved: { 'GEN 1:3:13': 'a1' } });

    expect(screen.getByTestId('concordance-status')).toHaveAttribute('data-status', 'analyzed');
  });

  it('names the detail pane as what the row controls', () => {
    renderRow();

    expect(screen.getByTestId('concordance-row')).toHaveAttribute('aria-controls', 'test-detail');
  });

  it('marks the picked row as selected', () => {
    renderRow({ isSelected: true });

    expect(screen.getByTestId('concordance-row')).toHaveAttribute('data-selected', 'true');
    expect(screen.getByTestId('concordance-row')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByTestId('concordance-row')).toHaveAttribute('data-state', 'selected');
  });

  it('leaves a row that is not picked unmarked', () => {
    renderRow();

    expect(screen.getByTestId('concordance-row')).toHaveAttribute('data-selected', 'false');
    expect(screen.getByTestId('concordance-row')).not.toHaveAttribute('aria-current');
    expect(screen.getByTestId('concordance-row')).not.toHaveAttribute('data-state');
  });

  it('reports its form when picked', async () => {
    const onSelect = jest.fn();
    renderRow({ onSelect });

    await userEvent.click(screen.getByTestId('concordance-row-form'));

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith('light');
  });

  it('reports its form when focused', () => {
    const onSelect = jest.fn();
    renderRow({ onSelect });

    act(() => screen.getByTestId('concordance-row').focus());

    expect(onSelect).toHaveBeenCalledWith('light');
  });
});
