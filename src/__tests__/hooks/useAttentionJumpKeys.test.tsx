/// <reference types="jest" />

import { fireEvent, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import useAttentionJumpKeys from '../../hooks/useAttentionJumpKeys';

/** Binds the hook to fresh next and previous spies. */
function renderKeys() {
  const user = userEvent.setup();
  const next = jest.fn();
  const previous = jest.fn();
  const view = renderHook(() => useAttentionJumpKeys({ next, previous }));
  return { user, next, previous, ...view };
}

describe('useAttentionJumpKeys', () => {
  it('jumps to the next segment on Alt+Page Down', async () => {
    const { user, next, previous } = renderKeys();

    await user.keyboard('{Alt>}{PageDown}{/Alt}');

    expect(next).toHaveBeenCalledTimes(1);
    expect(previous).not.toHaveBeenCalled();
  });

  it('jumps to the previous segment on Alt+Page Up', async () => {
    const { user, next, previous } = renderKeys();

    await user.keyboard('{Alt>}{PageUp}{/Alt}');

    expect(previous).toHaveBeenCalledTimes(1);
    expect(next).not.toHaveBeenCalled();
  });

  // fireEvent, because only its return value says whether the default was prevented.
  it('keeps Alt+Page Down from scrolling the page', () => {
    renderKeys();

    const unprevented = fireEvent.keyDown(document.body, { key: 'PageDown', altKey: true });

    expect(unprevented).toBe(false);
  });

  it('ignores a held key repeating', () => {
    const { next } = renderKeys();

    fireEvent.keyDown(document.body, { key: 'PageDown', altKey: true, repeat: true });

    expect(next).not.toHaveBeenCalled();
  });

  it('keeps a held key repeating from scrolling the page', () => {
    renderKeys();

    const unprevented = fireEvent.keyDown(document.body, {
      key: 'PageDown',
      altKey: true,
      repeat: true,
    });

    expect(unprevented).toBe(false);
  });

  it('leaves Page Down without Alt to scroll the page', () => {
    const { next } = renderKeys();

    const unprevented = fireEvent.keyDown(document.body, { key: 'PageDown' });

    expect(next).not.toHaveBeenCalled();
    expect(unprevented).toBe(true);
  });

  it('jumps from a text field too', async () => {
    const { user, next } = renderKeys();
    render(<input aria-label="gloss" />);
    await user.click(screen.getByRole('textbox'));

    await user.keyboard('{Alt>}{PageDown}{/Alt}');

    expect(next).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['Ctrl', 'Control'],
    ['Meta', 'Meta'],
    ['Shift', 'Shift'],
  ])('leaves Alt+%s+Page Down alone', async (_name, modifier) => {
    const { user, next } = renderKeys();

    await user.keyboard(`{Alt>}{${modifier}>}{PageDown}{/${modifier}}{/Alt}`);

    expect(next).not.toHaveBeenCalled();
  });

  it('leaves other Alt keys alone', async () => {
    const { user, next, previous } = renderKeys();

    await user.keyboard('{Alt>}{End}{/Alt}');

    expect(next).not.toHaveBeenCalled();
    expect(previous).not.toHaveBeenCalled();
  });

  it('calls the callbacks of the latest render', async () => {
    const user = userEvent.setup();
    const first = jest.fn();
    const latest = jest.fn();
    const { rerender } = renderHook(
      ({ next }) => useAttentionJumpKeys({ next, previous: jest.fn() }),
      { initialProps: { next: first } },
    );
    rerender({ next: latest });

    await user.keyboard('{Alt>}{PageDown}{/Alt}');

    expect(latest).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });

  it('stops listening once unmounted', async () => {
    const { user, next, unmount } = renderKeys();
    unmount();

    await user.keyboard('{Alt>}{PageDown}{/Alt}');

    expect(next).not.toHaveBeenCalled();
  });
});
