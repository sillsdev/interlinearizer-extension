/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, type ReactNode } from 'react';
import SidePanelSplit, { DEFAULT_LIST_SHARE } from '../../components/SidePanelSplit';

/** A list that counts its mounts, so a test can tell whether picking a row remounted it. */
function CountingList({ onMount }: Readonly<{ onMount: () => void }>) {
  useEffect(onMount, [onMount]);
  return <ul data-testid="list" />;
}

/** How far the stub handle moves the split per arrow key, as a percentage of it. */
const HANDLE_STEP = 5;

/** A split over a plain list that holds `listShare`, with resizes reported to `onChange`. */
function split(
  detail: ReactNode,
  {
    listShare = DEFAULT_LIST_SHARE,
    onChange = () => {},
  }: { listShare?: number; onChange?: (share: number) => void } = {},
) {
  return (
    <SidePanelSplit
      detail={detail}
      idPrefix="test"
      list={<ul data-testid="list" />}
      listShare={listShare}
      onListShareChange={onChange}
      resizeLabel="Resize"
    />
  );
}

/** The share of the split that the list's panel holds, as the stub group publishes it. */
function listLayout(): string | null | undefined {
  return document.querySelector('[data-panel-id="test-list"]')?.getAttribute('data-panel-layout');
}

describe('SidePanelSplit', () => {
  it('shows the list alone while no row is picked', () => {
    render(split(undefined));

    expect(screen.getByTestId('list')).toBeInTheDocument();
    expect(screen.queryByTestId('test-detail-resize')).not.toBeInTheDocument();
  });

  it('shows the detail with a handle that is named for what it resizes', () => {
    render(split(<div data-testid="detail" />));

    expect(screen.getByTestId('detail')).toBeInTheDocument();
    expect(screen.getByTestId('test-detail-resize')).toHaveAttribute('aria-label', 'Resize');
  });

  it('keeps the list mounted when a row is picked', () => {
    const onMount = jest.fn();
    const list = <CountingList onMount={onMount} />;
    const props = {
      idPrefix: 'test',
      list,
      listShare: DEFAULT_LIST_SHARE,
      onListShareChange: () => {},
    };
    const { rerender } = render(
      <SidePanelSplit {...props} detail={undefined} resizeLabel="Resize" />,
    );

    rerender(<SidePanelSplit {...props} detail={<div />} resizeLabel="Resize" />);

    expect(onMount).toHaveBeenCalledTimes(1);
  });

  it('gives the list its share when mounting with a detail', () => {
    render(split(<div />, { listShare: 30 }));

    expect(listLayout()).toBe('30');
  });

  it('gives the list its share when a detail arrives after mounting', () => {
    const { rerender } = render(split(undefined, { listShare: 30 }));

    rerender(split(<div />, { listShare: 30 }));

    expect(listLayout()).toBe('30');
  });

  it('gives each pane its share as the size it falls back on', () => {
    // The real group lays out a group mounted with no height, such as one in a hidden tab, from
    // each panel's default size once it gains a height, ignoring the layout it was given.
    render(split(<div />, { listShare: 30 }));

    expect(document.querySelector('[data-panel-id="test-list"]')).toHaveAttribute(
      'data-default-size',
      '30%',
    );
    expect(document.querySelector('[data-panel-id="test-detail"]')).toHaveAttribute(
      'data-default-size',
      '70%',
    );
  });

  it("reports the list's share when the reader resizes the split", async () => {
    const user = userEvent.setup();
    const onChange = jest.fn();
    render(split(<div />, { listShare: 40, onChange }));

    screen.getByTestId('test-detail-resize').focus();
    await user.keyboard('{ArrowRight}');

    expect(onChange).toHaveBeenLastCalledWith(40 - HANDLE_STEP);
  });

  it('reports nothing while the list fills the split alone', () => {
    const onChange = jest.fn();
    render(split(undefined, { onChange }));

    expect(onChange).not.toHaveBeenCalled();
  });
});
