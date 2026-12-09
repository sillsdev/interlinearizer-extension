/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CatalogList, { CATALOG_LIST_STRING_KEYS } from '../../components/CatalogList';
import type { CatalogSort } from '../../utils/analysis-query';

const localizedStrings = Object.fromEntries(CATALOG_LIST_STRING_KEYS.map((k) => [k, k]));

/** The name each sortable column's header goes by. */
const COLUMN_NAMES = {
  surfaceText: '%interlinearizer_analysisCatalog_column_form%',
  gloss: '%interlinearizer_analysisCatalog_column_gloss%',
  usageCountInBook: '%interlinearizer_analysisCatalog_column_inBook%',
  usageCount: '%interlinearizer_analysisCatalog_column_total%',
} as const;

/** The header of the column sorting by `sort`. */
function headerOf(sort: keyof typeof COLUMN_NAMES): HTMLElement {
  return screen.getByRole('columnheader', { name: COLUMN_NAMES[sort] });
}

type ListOptions = Partial<{
  hasChecks: boolean;
  sort: CatalogSort;
  reversed: boolean;
  onSort: (sort: CatalogSort) => void;
  usageSortsDisabled: boolean;
}>;

/** The list holding `rows`, with both refs recorded. */
function renderList(rows: readonly string[], options: ListOptions = {}) {
  const scrollRef = jest.fn();
  const sentinelRef = jest.fn();
  render(
    <CatalogList
      currentBookName="Genesis"
      hasChecks={options.hasChecks ?? true}
      localizedStrings={localizedStrings}
      onSort={options.onSort ?? (() => {})}
      reversed={options.reversed ?? false}
      scrollRef={scrollRef}
      sentinelRef={sentinelRef}
      sort={options.sort ?? 'usageCount'}
      usageCountInBookLabel="Uses in Genesis"
      usageSortsDisabled={options.usageSortsDisabled ?? false}
    >
      {rows.map((id) => (
        <tr key={id} data-testid="row">
          <td>{id}</td>
        </tr>
      ))}
    </CatalogList>,
  );
  return { scrollRef, sentinelRef };
}

describe('CatalogList', () => {
  it('lists the rows it is given, in order, after the header row', () => {
    renderList(['a', 'b']);

    const [header, ...rows] = screen.getAllByRole('row');
    expect(header).toContainElement(screen.getByTestId('catalog-sort-column-surfaceText'));
    expect(rows.map((el) => el.textContent)).toEqual(['a', 'b']);
  });

  it('names the table', () => {
    renderList(['a']);

    expect(screen.getByRole('table')).toHaveAccessibleName(
      '%interlinearizer_analysisCatalog_table%',
    );
  });

  it('names the columns', () => {
    renderList(['a']);

    expect(screen.getAllByRole('columnheader').map((el) => el.textContent)).toEqual([
      '%interlinearizer_analysisCatalog_column_check%',
      '%interlinearizer_analysisCatalog_column_form%',
      '%interlinearizer_analysisCatalog_column_gloss%',
      '%interlinearizer_analysisCatalog_column_inBook%',
      '%interlinearizer_analysisCatalog_column_total%',
    ]);
  });

  it('gives no column to check boxes where the rows carry none', () => {
    renderList(['a'], { hasChecks: false });

    expect(
      screen.queryByRole('columnheader', {
        name: '%interlinearizer_analysisCatalog_column_check%',
      }),
    ).not.toBeInTheDocument();
  });

  it('names the per-book column in full', () => {
    renderList(['a']);

    expect(screen.getByTestId('catalog-sort-column-usageCountInBook')).toHaveAccessibleName(
      'Uses in Genesis',
    );
  });

  it.each([
    ['surfaceText', 'ascending'],
    ['gloss', 'ascending'],
    ['usageCountInBook', 'descending'],
    ['usageCount', 'descending'],
  ] as const)('shows a listing sorted by %s as %s', (sort, direction) => {
    renderList(['a'], { sort });

    expect(headerOf(sort)).toHaveAttribute('aria-sort', direction);
  });

  it('shows a reversed listing in the other direction', () => {
    renderList(['a'], { sort: 'usageCount', reversed: true });

    expect(headerOf('usageCount')).toHaveAttribute('aria-sort', 'ascending');
  });

  it('shows the columns the listing is not sorted by as unsorted', () => {
    renderList(['a'], { sort: 'usageCount' });

    expect(headerOf('surfaceText')).toHaveAttribute('aria-sort', 'none');
    expect(headerOf('gloss')).toHaveAttribute('aria-sort', 'none');
    expect(headerOf('usageCountInBook')).toHaveAttribute('aria-sort', 'none');
  });

  it.each(['surfaceText', 'gloss', 'usageCountInBook', 'usageCount'] as const)(
    'reports the %s key when its header is clicked',
    async (sort) => {
      const onSort = jest.fn();
      renderList(['a'], { onSort });

      await userEvent.click(screen.getByTestId(`catalog-sort-column-${sort}`));

      expect(onSort).toHaveBeenCalledTimes(1);
      expect(onSort).toHaveBeenCalledWith(sort);
    },
  );

  it('disables the usage columns while usage sorts are disabled', () => {
    renderList(['a'], { sort: 'surfaceText', usageSortsDisabled: true });

    expect(screen.getByTestId('catalog-sort-column-usageCount')).toBeDisabled();
    expect(screen.getByTestId('catalog-sort-column-usageCountInBook')).toBeDisabled();
  });

  it('leaves the text columns enabled while usage sorts are disabled', () => {
    renderList(['a'], { sort: 'surfaceText', usageSortsDisabled: true });

    expect(screen.getByTestId('catalog-sort-column-surfaceText')).toBeEnabled();
    expect(screen.getByTestId('catalog-sort-column-gloss')).toBeEnabled();
  });

  it('places the sentinel after the table', () => {
    renderList(['a', 'b']);

    expect(screen.getByRole('table').nextElementSibling).toBe(
      screen.getByTestId('catalog-rows-sentinel'),
    );
  });

  it('hides the sentinel from assistive tech', () => {
    renderList(['a']);

    expect(screen.getByTestId('catalog-rows-sentinel')).toHaveAttribute('aria-hidden', 'true');
  });

  it('hands over the element the rows scroll in', () => {
    const { scrollRef } = renderList(['a']);

    expect(scrollRef).toHaveBeenCalledWith(screen.getByRole('table').parentElement);
  });

  it('hands over the sentinel', () => {
    const { sentinelRef } = renderList(['a']);

    expect(sentinelRef).toHaveBeenCalledWith(screen.getByTestId('catalog-rows-sentinel'));
  });
});
