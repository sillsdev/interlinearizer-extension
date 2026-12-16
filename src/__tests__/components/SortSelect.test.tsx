/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import SortSelect from '../../components/SortSelect';

type Key = 'count' | 'form';

/** Renders the menu over both keys, returning the user and an `onSortChange` that records picks. */
function renderSelect(
  options: Partial<{ sort: Key; reversed: boolean; isDisabled: (key: Key) => boolean }> = {},
) {
  const user = userEvent.setup();
  const onSortChange = jest.fn();
  render(
    <SortSelect<Key>
      ariaLabel="Sort"
      isDisabled={options.isDisabled}
      keys={['count', 'form']}
      labelOf={(key) => `By ${key}`}
      onSortChange={onSortChange}
      reversed={options.reversed ?? false}
      sort={options.sort ?? 'count'}
      testId="list-sort"
    />,
  );
  return { user, onSortChange };
}

describe('SortSelect', () => {
  it('names a key by its label', () => {
    renderSelect();

    expect(screen.getByTestId('list-sort-form')).toHaveTextContent('By form');
  });

  it('reports the key picked', async () => {
    const { user, onSortChange } = renderSelect();

    await user.click(screen.getByTestId('list-sort-form'));

    expect(onSortChange).toHaveBeenCalledWith('form');
  });

  it('reports the current key picked again while the list is reversed', async () => {
    const { user, onSortChange } = renderSelect({ sort: 'form', reversed: true });

    await user.click(screen.getByTestId('list-sort-form'));

    expect(onSortChange).toHaveBeenCalledWith('form');
  });

  it('refuses a key it disables', () => {
    renderSelect({ isDisabled: (key) => key === 'form' });

    expect(screen.getByTestId('list-sort-form')).toBeDisabled();
    expect(screen.getByTestId('list-sort-count')).toBeEnabled();
  });
});
