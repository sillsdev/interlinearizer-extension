/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Collator } from 'platform-bible-utils';
import ConcordanceRowView, {
  CONCORDANCE_ROW_STRING_KEYS,
} from '../../components/ConcordanceRowView';
import {
  ConcordanceEntryList,
  deriveConcordanceRows,
  indexBook,
  type ListScope,
} from '../../utils/concordance';
import { makeVerseBook } from '../test-helpers';
import { withTooltipProvider } from './test-helpers';

const localizedStrings = Object.fromEntries(CONCORDANCE_ROW_STRING_KEYS.map((k) => [k, k]));

type RowOptions = Partial<{
  verses: { sid: string; text: string }[];
  /** The analysis each approved occurrence of "light" is approved to, by token ref. */
  approved: Record<string, string>;
  /** The part of the text that the row is counted within; the whole text by default. */
  scope: ListScope;
  showsTotal: boolean;
  isSelected: boolean;
  onSelect: (form: string) => void;
  localizedStrings: Record<string, string>;
}>;

/** Renders the row for the form "light" in the given text, its status taken from `approved`. */
function renderRow(options: RowOptions = {}) {
  const book = makeVerseBook(options.verses ?? [{ sid: 'GEN 1:3', text: 'Let there be light' }]);
  const scoped = new ConcordanceEntryList([indexBook(book)], new Collator('en')).findInScope(
    'light',
    options.scope ?? { kind: 'text' },
  );
  if (!scoped) throw new Error('the scope has no "light" to list');
  const [{ entry, occurrenceCountInScope, analyzedCount, status }] = deriveConcordanceRows(
    [scoped],
    { light: options.approved ?? {} },
  );
  const row = {
    form: entry.form,
    displayText: entry.displayText,
    occurrenceCount: entry.occurrences.length,
    occurrenceCountInScope,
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
            showsTotal={options.showsTotal ?? true}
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

  it('shows how often the form occurs in the whole text and within the scope', () => {
    renderRow({
      verses: LIGHT_VERSES,
      // The word of GEN 1:4.
      scope: { kind: 'segment', book: 'GEN', start: 1, end: 2 },
    });

    expect(screen.getByTestId('concordance-row-count')).toHaveTextContent('3');
    expect(screen.getByTestId('concordance-row-count-in-scope')).toHaveTextContent('1');
  });

  it("leaves out the whole text's count when showsTotal is off", () => {
    renderRow({ showsTotal: false });

    expect(screen.queryByTestId('concordance-row-count')).not.toBeInTheDocument();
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
