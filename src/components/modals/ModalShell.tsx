import {
  Dialog,
  DialogContent,
  DialogTitle,
  isRunningInWebView,
  PopoverPortalContainerProvider,
  shouldSuppressFocusReturn,
} from 'platform-bible-react';
import { useState, type ReactNode } from 'react';

/**
 * Shared chrome for the project modals: the platform dialog surface, its accessibility wiring, and
 * the title heading.
 *
 * The platform dialog supplies a focus trap and scroll lock, so a modal genuinely blocks the view
 * behind it rather than merely covering it.
 *
 * A popover opened inside a modal portals into the dialog rather than to `document.body`, where the
 * focus trap would pull focus straight back out of it and the dismiss layer would read a click in
 * it as a click outside the modal.
 *
 * @param props.titleTestId - Test id tagged onto the title heading, which is how a modal is
 *   identified from outside. The heading's `id` belongs to the platform dialog, which generates it
 *   and points its own `aria-labelledby` there.
 * @param props.title - Localized title text rendered in the heading.
 * @param props.width - Tailwind width utility for the dialog (e.g. `'tw:w-96'`, `'tw:w-lg'`).
 * @param props.onClose - Called when the user dismisses the modal, by pressing Escape or by
 *   clicking outside it; a caller with an inline confirmation of its own may instead back out of
 *   that first. Omit to make the modal undismissable, which callers do while a submission is in
 *   flight so neither route can abandon work the user has already committed to. An outside click is
 *   withheld while a popover is open inside the modal.
 * @param props.children - Modal body content rendered below the title. Omitted while a modal is
 *   still resolving its localized content, so the blocking overlay can show before the body
 *   exists.
 * @param props.titleAdornment - Rendered inline after the title text, for a control that qualifies
 *   the whole modal rather than any one field in it.
 * @param props.returnFocusTo - Element to focus once the modal closes, for a modal opened from
 *   something that is gone by the time it mounts, such as a menu item. Defaults to whatever held
 *   focus when the modal opened. Neither is focused when focus has left this view by the time the
 *   modal closes.
 * @param props.allowsUndo - Whether undo and redo may run while this modal is open, because it
 *   shows the draft as it is now rather than as it was when the modal opened.
 */
export function ModalShell({
  titleTestId,
  title,
  titleAdornment,
  width,
  onClose,
  returnFocusTo,
  allowsUndo = false,
  children,
}: Readonly<{
  titleTestId: string;
  title: string;
  titleAdornment?: ReactNode;
  width: string;
  onClose?: () => void;
  returnFocusTo?: HTMLElement;
  allowsUndo?: boolean;
  children?: ReactNode;
}>) {
  // eslint-disable-next-line no-null/no-null -- the platform's container prop takes null until the dialog mounts
  const [dialogEl, setDialogEl] = useState<HTMLDivElement | null>(null);
  // Read before the dialog takes focus; the platform refocuses only a trigger, and there is none.
  const [focusedOnOpen] = useState(() => document.activeElement);

  return (
    <Dialog
      open
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose?.();
      }}
    >
      <DialogContent
        // The dialog is labeled by its own title, which the platform wires up itself; it has no
        // separate description element, and passing `undefined` explicitly suppresses the
        // platform's missing-description warning.
        aria-describedby={undefined}
        // `gap-0` opts out of the platform's row rhythm because each modal body already spaces its
        // own sections; `sm:max-w-none` clears the platform's default cap so `width` decides.
        className={`tw:gap-0 tw:sm:max-w-none ${width}`}
        // A busy modal withholds `onClose`, and blocking the click then keeps a stray one outside
        // from discarding work already in flight — its Cancel control is disabled for the same
        // reason. An idle modal has nothing to abandon, so the click dismisses it as Escape does,
        // except while a popover is open inside it — that press belongs to the popover.
        onInteractOutside={(event) => {
          if (!onClose || dialogEl?.querySelector('[data-slot="popover-content"]'))
            event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          // Focus that has left this view stays where the user put it.
          if (shouldSuppressFocusReturn(document, isRunningInWebView())) return;
          const target = returnFocusTo ?? focusedOnOpen;
          if (target instanceof HTMLElement) target.focus();
        }}
        ref={setDialogEl}
        showCloseButton={false}
        data-allows-undo={allowsUndo || undefined}
      >
        <PopoverPortalContainerProvider container={dialogEl}>
          <DialogTitle
            className="tw:mb-4 tw:flex tw:items-center tw:gap-1.5"
            data-testid={titleTestId}
          >
            {title}
            {titleAdornment}
          </DialogTitle>
          {children}
        </PopoverPortalContainerProvider>
      </DialogContent>
    </Dialog>
  );
}
