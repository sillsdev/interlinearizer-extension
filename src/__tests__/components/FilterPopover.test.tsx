/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import FilterPopover from '../../components/FilterPopover';

/**
 * Renders the popover with `activeCount` filters active and a field inside it, returning the user
 * that drives it.
 */
function renderPopover(activeCount: number) {
  const user = userEvent.setup();
  render(
    <FilterPopover
      activeCount={activeCount}
      activeLabel="Filters ({count})"
      label="Filters"
      testIdPrefix="list-filters"
    >
      <span data-testid="list-filter-field" />
    </FilterPopover>,
  );
  return user;
}

describe('FilterPopover', () => {
  it('names no count while no filter is active', () => {
    renderPopover(0);

    expect(screen.getByTestId('list-filters-button')).toHaveTextContent(/^Filters$/);
  });

  it('names how many filters are active', () => {
    renderPopover(2);

    expect(screen.getByTestId('list-filters-button')).toHaveTextContent('Filters (2)');
  });

  it('mounts the fields only once opened', async () => {
    const user = renderPopover(0);
    expect(screen.queryByTestId('list-filter-field')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('list-filters-button'));

    expect(screen.getByTestId('list-filters-panel')).toContainElement(
      screen.getByTestId('list-filter-field'),
    );
  });
});
