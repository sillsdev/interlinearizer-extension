/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import OrphanedFreeTranslationCard from '../../components/OrphanedFreeTranslationCard';
import type { StaleFreeTranslation } from '../../utils/stale-free-translations';
import { withTooltipProvider } from './test-helpers';

const mockDiscard = jest.fn();

jest.mock('../../components/AnalysisStore', () => ({
  __esModule: true,
  useStaleFreeTranslationDispatch: () => ({ keep: jest.fn(), discard: mockDiscard }),
}));

const STRINGS = {
  '%interlinearizer_freeTranslationInput_orphaned%': 'Gone: {verse}',
  '%interlinearizer_freeTranslationInput_staleDiscard%': 'Discard',
  '%interlinearizer_freeTranslationInput_staleNoText%': '(none)',
};

/** Renders the card for a translation of a piece of GEN 1:5 split off mid-verse, reading `text`. */
function renderCard(text = 'Au début') {
  const translation: StaleFreeTranslation = {
    linkId: 'link-sa-1',
    analysisId: 'sa-1',
    segmentId: 'GEN 1:5:12',
    text,
  };
  return render(
    withTooltipProvider(
      <OrphanedFreeTranslationCard translation={translation} localizedStrings={STRINGS} />,
    ),
  );
}

describe('OrphanedFreeTranslationCard', () => {
  it('names the verse the translation was written for', () => {
    renderCard();

    expect(screen.getByText('Gone: 1:5')).toBeInTheDocument();
  });

  it("shows the translation's text", () => {
    renderCard();

    expect(screen.getByTestId('orphaned-free-translation')).toHaveTextContent('Au début');
  });

  it("flows the translation by its own script, not the source text's direction", () => {
    renderCard();

    expect(screen.getByText('Au début')).toHaveAttribute('dir', 'auto');
  });

  it("offers the translation's full text in a tooltip", () => {
    const longText =
      'And he looked, and behold a well in the field, and, lo, there were three flocks of sheep lying by it';
    renderCard(longText);

    expect(screen.getByText(longText)).toHaveAttribute('title', longText);
  });

  it('shows the placeholder for a translation with no text in the language', () => {
    renderCard('');

    expect(screen.getByTestId('orphaned-free-translation')).toHaveTextContent('(none)');
  });

  it('discards the translation', async () => {
    renderCard();

    await userEvent.click(screen.getByTestId('orphaned-free-translation-discard'));

    expect(mockDiscard).toHaveBeenCalledWith('sa-1');
  });

  it('offers nothing to do with the translation but discard it', () => {
    renderCard();

    expect(screen.getAllByRole('button')).toHaveLength(1);
  });
});
