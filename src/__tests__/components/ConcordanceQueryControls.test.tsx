/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ConcordanceQueryControls, {
  CONCORDANCE_QUERY_STRING_KEYS,
} from '../../components/ConcordanceQueryControls';
import type { ConcordanceScopeKind, ConcordanceSearchField } from '../../utils/concordance';

const STRINGS: Record<string, string> = {
  ...Object.fromEntries(CONCORDANCE_QUERY_STRING_KEYS.map((key) => [key, key])),
  '%interlinearizer_concordance_sort_occurrenceCountInScope%': 'Most used in {scope}',
  '%interlinearizer_concordance_scope_segment%': 'Current segment ({scope})',
};

/** What each scope covers around MAT 2:2. */
const REFERENCES = {
  segment: 'MAT 2:2',
  section: 'MAT 2:1–12',
  chapter: 'MAT 2',
  book: 'MAT',
};

/** Renders the controls, returning the user and the callbacks that record each change. */
function renderControls(
  options: Partial<{ scopeKind: ConcordanceScopeKind; searchField: ConcordanceSearchField }> = {},
) {
  const user = userEvent.setup();
  const onSortChange = jest.fn();
  const onScopeKindChange = jest.fn();
  const onSearchChange = jest.fn();
  const onSearchFieldChange = jest.fn();
  render(
    <ConcordanceQueryControls
      filters={{}}
      localizedStrings={STRINGS}
      onFiltersChange={() => {}}
      onScopeKindChange={onScopeKindChange}
      onSearchChange={onSearchChange}
      onSearchFieldChange={onSearchFieldChange}
      onSortChange={onSortChange}
      reversed={false}
      scopeKind={options.scopeKind ?? 'book'}
      scopeReferences={REFERENCES}
      search=""
      searchField={options.searchField ?? 'surfaceForm'}
      sort="occurrenceCount"
    />,
  );
  return { user, onSortChange, onScopeKindChange, onSearchChange, onSearchFieldChange };
}

describe('ConcordanceQueryControls', () => {
  it('names the sort within the scope after the reference the scope covers', () => {
    renderControls({ scopeKind: 'chapter' });

    expect(screen.getByTestId('concordance-sort-occurrenceCountInScope')).toHaveTextContent(
      'Most used in MAT 2',
    );
  });

  it('offers no sort within the scope over the whole text', () => {
    renderControls({ scopeKind: 'text' });

    expect(screen.queryByTestId('concordance-sort-occurrenceCountInScope')).not.toBeInTheDocument();
  });

  it('reports the sort picked', async () => {
    const { user, onSortChange } = renderControls();

    await user.click(screen.getByTestId('concordance-sort-firstOccurrence'));

    expect(onSortChange).toHaveBeenCalledWith('firstOccurrence');
  });

  it('reports the scope picked', async () => {
    const { user, onScopeKindChange } = renderControls();

    await user.click(screen.getByTestId('concordance-scope-segment'));

    expect(onScopeKindChange).toHaveBeenCalledWith('segment');
  });

  it('names a scope by the reference it covers', () => {
    renderControls();

    expect(screen.getByTestId('concordance-scope-segment')).toHaveTextContent(
      'Current segment (MAT 2:2)',
    );
  });

  it('names the whole text without a reference', () => {
    renderControls();

    expect(screen.getByTestId('concordance-scope-text')).toHaveTextContent(
      '%interlinearizer_concordance_scope_text%',
    );
  });

  it('reports the search typed', async () => {
    const { user, onSearchChange } = renderControls();

    await user.type(screen.getByRole('textbox'), 'w');

    expect(onSearchChange).toHaveBeenCalledWith('w');
  });

  it('reports the search field picked', async () => {
    const { user, onSearchFieldChange } = renderControls();

    await user.click(screen.getByTestId('concordance-search-field-gloss'));

    expect(onSearchFieldChange).toHaveBeenCalledWith('gloss');
  });

  it('prompts for words while searching surface forms', () => {
    renderControls();

    expect(screen.getByRole('textbox')).toHaveAttribute(
      'placeholder',
      '%interlinearizer_concordance_searchPlaceholder_surfaceForm%',
    );
  });

  it('prompts for glosses while searching glosses', () => {
    renderControls({ searchField: 'gloss' });

    expect(screen.getByRole('textbox')).toHaveAttribute(
      'placeholder',
      '%interlinearizer_concordance_searchPlaceholder_gloss%',
    );
  });
});
