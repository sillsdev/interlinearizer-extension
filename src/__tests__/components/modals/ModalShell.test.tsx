/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Popover, PopoverContent } from 'platform-bible-react';
import { useState } from 'react';
import { ModalShell } from '../../../components/modals/ModalShell';

// Popovers carry the dialog role too, so the modal surface is reached by the slot that is its own.
const DIALOG_SELECTOR = '[data-slot="dialog-content"]';

const defaultProps = {
  titleTestId: 'test-modal-title',
  title: 'Test modal',
  width: 'tw:w-96',
};

describe('ModalShell', () => {
  it('names the dialog with the title heading', () => {
    render(
      <ModalShell {...defaultProps}>
        <p>Body</p>
      </ModalShell>,
    );

    // The platform dialog generates the heading's id and aims its own `aria-labelledby` at it, so
    // the shell must leave both alone; overriding the id makes the dialog report a missing title.
    const heading = screen.getByRole('heading', { name: 'Test modal' });
    expect(heading.id).toBeTruthy();
    expect(document.querySelector(DIALOG_SELECTOR)).toHaveAttribute('aria-labelledby', heading.id);
  });

  it('tags the title with the test id end-to-end tests locate the modal by', () => {
    render(<ModalShell {...defaultProps} />);

    expect(screen.getByTestId('test-modal-title')).toHaveTextContent('Test modal');
  });

  it('renders the body below the title', () => {
    render(
      <ModalShell {...defaultProps}>
        <p>Body</p>
      </ModalShell>,
    );

    expect(screen.getByText('Body')).toBeInTheDocument();
  });

  it('marks the dialog as allowing undo when asked', () => {
    render(<ModalShell {...defaultProps} allowsUndo />);

    expect(document.querySelector(DIALOG_SELECTOR)).toHaveAttribute('data-allows-undo', 'true');
  });

  it('leaves the dialog unmarked for undo by default', () => {
    render(<ModalShell {...defaultProps} />);

    expect(document.querySelector(DIALOG_SELECTOR)).not.toHaveAttribute('data-allows-undo');
  });

  it('renders without a body while the modal is still resolving its content', () => {
    render(<ModalShell {...defaultProps} />);

    expect(screen.getByRole('heading', { name: 'Test modal' })).toBeInTheDocument();
  });

  it('returns focus on close to the element that held it when the modal opened', async () => {
    function Host() {
      const [isOpen, setIsOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setIsOpen(true)}>
            Open
          </button>
          {isOpen && (
            <ModalShell {...defaultProps} onClose={() => setIsOpen(false)}>
              <input aria-label="Field" />
            </ModalShell>
          )}
        </>
      );
    }
    render(<Host />);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    await userEvent.click(screen.getByRole('textbox', { name: 'Field' }));

    await userEvent.keyboard('{Escape}');

    expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus();
  });

  it('returns focus on close to the given element instead, when one is given', async () => {
    function Host() {
      const [isOpen, setIsOpen] = useState(false);
      const [returnTarget, setReturnTarget] = useState<HTMLButtonElement>();
      return (
        <>
          <button
            type="button"
            ref={(button) => setReturnTarget(button ?? undefined)}
            aria-label="Return target"
          />
          <button type="button" onClick={() => setIsOpen(true)}>
            Open
          </button>
          {isOpen && (
            <ModalShell
              {...defaultProps}
              onClose={() => setIsOpen(false)}
              returnFocusTo={returnTarget}
            />
          )}
        </>
      );
    }
    render(<Host />);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));

    await userEvent.keyboard('{Escape}');

    expect(screen.getByRole('button', { name: 'Return target' })).toHaveFocus();
  });

  it('leaves focus in another frame when the modal closes while that frame holds it', async () => {
    function Host() {
      const [isOpen, setIsOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setIsOpen(true)}>
            Open
          </button>
          <iframe title="Other view" />
          {isOpen && <ModalShell {...defaultProps} onClose={() => setIsOpen(false)} />}
        </>
      );
    }
    const user = userEvent.setup();
    render(<Host />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    screen.getByTitle('Other view').focus();

    // user-event would type into the frame's own document, which this dialog never hears.
    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByRole('heading', { name: 'Test modal' })).not.toBeInTheDocument();
    expect(screen.getByTitle('Other view')).toHaveFocus();
  });

  it('calls onClose when the user presses Escape', async () => {
    const onClose = jest.fn();
    render(<ModalShell {...defaultProps} onClose={onClose} />);

    await userEvent.keyboard('{Escape}');

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ignores Escape when no onClose is supplied, so a busy modal cannot be abandoned', async () => {
    render(<ModalShell {...defaultProps} />);

    await userEvent.keyboard('{Escape}');

    expect(document.querySelector(DIALOG_SELECTOR)).toBeInTheDocument();
  });

  it('calls onClose when the user clicks outside the modal', async () => {
    const onClose = jest.fn();
    render(<ModalShell {...defaultProps} onClose={onClose} />);

    await userEvent.click(screen.getByTestId('dialog-outside'));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ignores an outside click when no onClose is supplied, so a busy modal cannot be abandoned', async () => {
    render(<ModalShell {...defaultProps} />);

    await userEvent.click(screen.getByTestId('dialog-outside'));

    expect(document.querySelector(DIALOG_SELECTOR)).toBeInTheDocument();
  });

  // Dismissing both at once discards the work the popover was opened over.
  it('ignores an outside click while a popover is open inside the modal', async () => {
    const onClose = jest.fn();
    render(
      <ModalShell {...defaultProps} onClose={onClose}>
        <Popover open>
          <PopoverContent>Panel</PopoverContent>
        </Popover>
      </ModalShell>,
    );

    await userEvent.click(screen.getByTestId('dialog-outside'));

    expect(onClose).not.toHaveBeenCalled();
  });

  it('dismisses only the topmost modal on Escape when one overlays another', async () => {
    const onCloseUnder = jest.fn();
    const onCloseOver = jest.fn();
    render(
      <>
        <ModalShell {...defaultProps} onClose={onCloseUnder} />
        <ModalShell
          {...defaultProps}
          titleTestId="overlay-modal-title"
          title="Overlay"
          onClose={onCloseOver}
        />
      </>,
    );

    await userEvent.keyboard('{Escape}');

    expect(onCloseOver).toHaveBeenCalledTimes(1);
    expect(onCloseUnder).not.toHaveBeenCalled();
  });
});
