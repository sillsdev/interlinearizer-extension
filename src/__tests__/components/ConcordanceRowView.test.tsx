/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import { render, screen } from '@testing-library/react';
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
      <ul>
        <ConcordanceRowView
          detailId="test-detail"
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
    renderRow({ verses: LIGHT_VERSES, currentBook: 'EXO' });

    expect(screen.getByTestId('concordance-row-count')).toHaveTextContent('3');
    expect(screen.getByTestId('concordance-row-count-in-book')).toHaveTextContent('0');
  });

  it('spells out what each count means for assistive tech', () => {
    renderRow({ verses: LIGHT_VERSES });

    expect(screen.getByTestId('concordance-row-count')).toHaveTextContent(
      '%interlinearizer_concordance_occurrenceCount%',
    );
    expect(screen.getByTestId('concordance-row-count-in-book')).toHaveTextContent('in Genesis');
  });

  it('names each count on hover', () => {
    renderRow({
      verses: LIGHT_VERSES,
      localizedStrings: {
        ...localizedStrings,
        '%interlinearizer_concordance_occurrenceCount%': 'occurrences',
      },
    });

    expect(screen.getByTestId('concordance-row-count')).toHaveAttribute('title', 'occurrences');
    expect(screen.getByTestId('concordance-row-count-in-book')).toHaveAttribute(
      'title',
      'in Genesis',
    );
  });

  it('marks the form with its status', () => {
    renderRow({ approved: { 'GEN 1:3:13': 'a1' } });

    expect(screen.getByTestId('concordance-status')).toHaveAttribute('data-status', 'analyzed');
  });

  it('names the detail pane as what the row controls', () => {
    renderRow();

    expect(screen.getByTestId('concordance-row-button')).toHaveAttribute(
      'aria-controls',
      'test-detail',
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
