/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import SidePanelDetailHeading from '../../components/SidePanelDetailHeading';

/** Renders the heading of a detail titled `light`, with an icon when one is given. */
function renderHeading(icon?: ReactNode) {
  render(
    <SidePanelDetailHeading
      counts="2 in Genesis · 5 total"
      icon={icon}
      sourceLanguageTag="hbo"
      testIdPrefix="test-detail"
      title="light"
      titleId="test-detail-title"
    />,
  );
}

describe('SidePanelDetailHeading', () => {
  it('titles the detail with the form, in the source language', () => {
    renderHeading();

    const title = screen.getByRole('heading', { name: 'light' });
    expect(title).toHaveAttribute('id', 'test-detail-title');
    expect(title).toHaveAttribute('lang', 'hbo');
  });

  it('shows the counts it is given', () => {
    renderHeading();

    expect(screen.getByTestId('test-detail-counts')).toHaveTextContent('2 in Genesis · 5 total');
  });

  it('shows the icon before the title', () => {
    renderHeading(<span data-testid="icon" />);

    expect(
      screen
        .getByTestId('icon')
        .compareDocumentPosition(screen.getByRole('heading', { name: 'light' })),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });
});
