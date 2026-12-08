/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import { render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import SidePanelSplit from '../../components/SidePanelSplit';

/** A list that counts its mounts, so a test can tell whether picking a row remounted it. */
function CountingList({ onMount }: Readonly<{ onMount: () => void }>) {
  useEffect(onMount, [onMount]);
  return <ul data-testid="list" />;
}

describe('SidePanelSplit', () => {
  it('shows the list alone while no row is picked', () => {
    render(
      <SidePanelSplit
        detail={undefined}
        idPrefix="test"
        list={<ul data-testid="list" />}
        resizeLabel="Resize"
      />,
    );

    expect(screen.getByTestId('list')).toBeInTheDocument();
    expect(screen.queryByTestId('test-detail-resize')).not.toBeInTheDocument();
  });

  it('shows the detail with a handle that is named for what it resizes', () => {
    render(
      <SidePanelSplit
        detail={<div data-testid="detail" />}
        idPrefix="test"
        list={<ul />}
        resizeLabel="Resize"
      />,
    );

    expect(screen.getByTestId('detail')).toBeInTheDocument();
    expect(screen.getByTestId('test-detail-resize')).toHaveAttribute('aria-label', 'Resize');
  });

  it('keeps the list mounted when a row is picked', () => {
    const onMount = jest.fn();
    const list = <CountingList onMount={onMount} />;
    const { rerender } = render(
      <SidePanelSplit detail={undefined} idPrefix="test" list={list} resizeLabel="Resize" />,
    );

    rerender(
      <SidePanelSplit
        detail={<div data-testid="detail" />}
        idPrefix="test"
        list={list}
        resizeLabel="Resize"
      />,
    );

    expect(onMount).toHaveBeenCalledTimes(1);
  });
});
