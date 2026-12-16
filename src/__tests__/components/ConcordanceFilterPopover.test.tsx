/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ConcordanceFilterPopover, {
  CONCORDANCE_FILTER_STRING_KEYS,
} from '../../components/ConcordanceFilterPopover';
import type { ConcordanceFilters } from '../../utils/concordance';

const STRINGS: Record<string, string> = {
  ...Object.fromEntries(CONCORDANCE_FILTER_STRING_KEYS.map((key) => [key, key])),
  '%interlinearizer_concordance_filtersActive%': 'Filters ({count})',
  '%interlinearizer_concordance_filter_occurrences%': 'Occurs {min} to {max} times',
};

/**
 * Renders the popover over `filters` and opens it, returning the user that opened it and an
 * `onFiltersChange` that records each change.
 */
async function renderOpen(filters: ConcordanceFilters = {}) {
  const user = userEvent.setup();
  const onFiltersChange = jest.fn();
  render(
    <ConcordanceFilterPopover
      filters={filters}
      localizedStrings={STRINGS}
      onFiltersChange={onFiltersChange}
    />,
  );
  await user.click(screen.getByTestId('concordance-filters-button'));
  return { user, onFiltersChange };
}

describe('ConcordanceFilterPopover', () => {
  it('names no count while nothing narrows', async () => {
    await renderOpen({ statuses: [] });

    expect(screen.getByTestId('concordance-filters-button')).toHaveTextContent(
      '%interlinearizer_concordance_filters%',
    );
  });

  it('counts the occurrence bounds as one filter', async () => {
    await renderOpen({ statuses: ['analyzed'], minOccurrences: 2, maxOccurrences: 5 });

    expect(screen.getByTestId('concordance-filters-button')).toHaveTextContent('Filters (2)');
  });

  it('keeps the statuses picked in their own order', async () => {
    const { user, onFiltersChange } = await renderOpen({ statuses: ['analyzed'] });

    await user.click(screen.getByTestId('concordance-filter-status-unanalyzed'));

    expect(onFiltersChange).toHaveBeenCalledWith({ statuses: ['unanalyzed', 'analyzed'] });
  });

  it('drops a status that is unchecked', async () => {
    const { user, onFiltersChange } = await renderOpen({ statuses: ['analyzed', 'unanalyzed'] });

    await user.click(screen.getByTestId('concordance-filter-status-analyzed'));

    expect(onFiltersChange).toHaveBeenCalledWith({ statuses: ['unanalyzed'] });
  });

  it('sets the occurrence bounds into the sentence the localization gives', async () => {
    await renderOpen();

    const row = screen.getByTestId('concordance-filter-occurrences');
    expect(
      Array.from(row.childNodes, (node) =>
        node instanceof HTMLElement ? node.dataset.testid : node.textContent,
      ),
    ).toEqual(['Occurs ', 'concordance-filter-min', ' to ', 'concordance-filter-max', ' times']);
  });

  it('names each bound field for screen readers', async () => {
    await renderOpen();

    expect(screen.getByTestId('concordance-filter-min')).toHaveAccessibleName(
      '%interlinearizer_concordance_filter_minOccurrences%',
    );
    expect(screen.getByTestId('concordance-filter-max')).toHaveAccessibleName(
      '%interlinearizer_concordance_filter_maxOccurrences%',
    );
  });

  it('shows each unset bound as any count', async () => {
    await renderOpen();

    expect(screen.getByTestId('concordance-filter-min')).toHaveAttribute(
      'placeholder',
      '%interlinearizer_concordance_filter_anyOccurrences%',
    );
    expect(screen.getByTestId('concordance-filter-max')).toHaveAttribute(
      'placeholder',
      '%interlinearizer_concordance_filter_anyOccurrences%',
    );
  });

  it('applies a count typed as a bound', async () => {
    const { user, onFiltersChange } = await renderOpen();

    await user.type(screen.getByTestId('concordance-filter-max'), '1');

    expect(onFiltersChange).toHaveBeenLastCalledWith({ maxOccurrences: 1 });
  });

  it('lifts a bound whose field is cleared', async () => {
    const { user, onFiltersChange } = await renderOpen({ minOccurrences: 3 });

    await user.clear(screen.getByTestId('concordance-filter-min'));

    expect(onFiltersChange).toHaveBeenLastCalledWith({ minOccurrences: undefined });
  });

  it('leaves the bound as it was while a partial entry such as "-" reads as empty', async () => {
    const { onFiltersChange } = await renderOpen({ minOccurrences: 3 });
    const field = screen.getByTestId('concordance-filter-min');
    // Chromium flags a partly typed number as bad input; jsdom never does.
    Object.defineProperty(field, 'validity', { value: { badInput: true } });

    fireEvent.change(field, { target: { value: '' } });

    expect(onFiltersChange).not.toHaveBeenCalled();
  });

  it('leaves the bound as it was for text that is no count', async () => {
    const { user, onFiltersChange } = await renderOpen({ minOccurrences: 3 });

    await user.type(screen.getByTestId('concordance-filter-min'), '.5');

    expect(onFiltersChange).not.toHaveBeenCalled();
  });
});
