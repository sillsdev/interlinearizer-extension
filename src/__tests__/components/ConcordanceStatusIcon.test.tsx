/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import { render, screen, within } from '@testing-library/react';
import ConcordanceStatusIcon, {
  CONCORDANCE_STATUS_STRING_KEYS,
} from '../../components/ConcordanceStatusIcon';
import { withTooltipProvider } from './test-helpers';

const localizedStrings = Object.fromEntries(CONCORDANCE_STATUS_STRING_KEYS.map((k) => [k, k]));

describe('ConcordanceStatusIcon', () => {
  it.each([
    ['analyzed', 'circle-check-icon'],
    ['partlyAnalyzed', 'circle-dashed-icon'],
    ['unanalyzed', 'circle-icon'],
  ] as const)('marks a %s form with its own icon and label', (status, icon) => {
    render(
      withTooltipProvider(
        <ConcordanceStatusIcon localizedStrings={localizedStrings} status={status} />,
      ),
    );

    const marker = screen.getByTestId('concordance-status');
    expect(marker).toHaveAttribute('data-status', status);
    expect(within(marker).getByTestId(icon)).toBeInTheDocument();
    expect(marker).toHaveTextContent(`%interlinearizer_concordance_status_${status}%`);
  });

  it('names the status on hover', () => {
    render(
      withTooltipProvider(
        <ConcordanceStatusIcon
          localizedStrings={{
            ...localizedStrings,
            '%interlinearizer_concordance_status_unanalyzed%': 'Unanalyzed',
          }}
          status="unanalyzed"
        />,
      ),
    );

    expect(screen.getByTestId('concordance-status')).toHaveAttribute('title', 'Unanalyzed');
  });
});
