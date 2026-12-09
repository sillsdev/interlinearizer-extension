/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import SortableColumnHeader, {
  columnSortDirection,
  type SortDirection,
} from '../../components/SortableColumnHeader';

type HeaderOptions = Partial<{
  direction: SortDirection;
  label: string;
  onSort: () => void;
  disabled: boolean;
}>;

function renderHeader(options: HeaderOptions = {}) {
  render(
    <table>
      <thead>
        <tr>
          <SortableColumnHeader
            data-testid="header"
            direction={options.direction}
            disabled={options.disabled}
            label={options.label}
            onSort={options.onSort ?? (() => {})}
          >
            Form
          </SortableColumnHeader>
        </tr>
      </thead>
    </table>,
  );
}

describe('columnSortDirection', () => {
  it('gives a column the list is sorted by its own direction', () => {
    expect(columnSortDirection('form', 'form', 'ascending', false)).toBe('ascending');
  });

  it.each([
    ['descending', 'ascending'],
    ['ascending', 'descending'],
  ] as const)(
    'gives a column sorting %s that the list is sorted by in reverse the direction %s',
    (unreversed, expected) => {
      expect(columnSortDirection('form', 'form', unreversed, true)).toBe(expected);
    },
  );

  it('gives a column the list is not sorted by no direction', () => {
    expect(columnSortDirection('form', 'count', 'ascending', true)).toBeUndefined();
  });
});

describe('SortableColumnHeader', () => {
  it('shows its direction to assistive tech', () => {
    renderHeader({ direction: 'descending' });

    expect(screen.getByRole('columnheader')).toHaveAttribute('aria-sort', 'descending');
  });

  it('shows a column the list is not sorted by as unsorted', () => {
    renderHeader();

    expect(screen.getByRole('columnheader')).toHaveAttribute('aria-sort', 'none');
  });

  it('marks an ascending sort with an upward arrow', () => {
    renderHeader({ direction: 'ascending' });

    expect(screen.getByTestId('arrow-up-icon')).toBeInTheDocument();
  });

  it('marks a descending sort with a downward arrow', () => {
    renderHeader({ direction: 'descending' });

    expect(screen.getByTestId('arrow-down-icon')).toBeInTheDocument();
  });

  it('marks a column the list is not sorted by as one it can be sorted by', () => {
    renderHeader();

    expect(screen.getByTestId('arrow-up-down-icon')).toBeInTheDocument();
  });

  it('is named by its visible name', () => {
    renderHeader();

    expect(screen.getByTestId('header')).toHaveAccessibleName('Form');
  });

  it('is named by its label where it has one', () => {
    renderHeader({ label: 'Surface form' });

    expect(screen.getByTestId('header')).toHaveAccessibleName('Surface form');
  });

  it('sorts when clicked', async () => {
    const onSort = jest.fn();
    renderHeader({ onSort });

    await userEvent.click(screen.getByTestId('header'));

    expect(onSort).toHaveBeenCalledTimes(1);
  });

  it('disables its button while the list cannot be sorted by it', () => {
    renderHeader({ disabled: true });

    expect(screen.getByTestId('header')).toBeDisabled();
  });
});
