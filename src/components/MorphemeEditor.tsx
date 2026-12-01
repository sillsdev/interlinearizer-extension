import { useLocalizedStrings } from '@papi/frontend/react';
import type { MorphemeAnalysis } from 'interlinearizer';
import { Button, Input, Label, PopoverContent } from 'platform-bible-react';
import { formatReplacementString, type LanguageStrings } from 'platform-bible-utils';
import { useId, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent } from 'react';
import { morphemeFormsLostByResplit } from '../utils/analysis-selectors';

const POPOVER_STRING_KEYS = [
  '%interlinearizer_morphemeEditor_splitLabel%',
  '%interlinearizer_morphemeEditor_reset%',
  '%interlinearizer_morphemeEditor_cancel%',
  '%interlinearizer_morphemeEditor_done%',
  '%interlinearizer_morphemeEditor_emptyHint%',
  '%interlinearizer_morphemeEditor_confirmResetPrompt%',
  '%interlinearizer_morphemeEditor_confirmResetAction%',
  '%interlinearizer_morphemeEditor_confirmResplitPrompt%',
  '%interlinearizer_morphemeEditor_confirmResplitAction%',
  '%interlinearizer_morphemeEditor_staleHint%',
] as const satisfies `%${string}%`[];

/** The wording the panel renders, so an edit carrying different consequences can say so. */
export type MorphemeEditorLabels = Readonly<{
  splitLabel: string;
  reset: string;
  cancel: string;
  done: string;
  emptyHint: string;
  confirmResetPrompt: string;
  confirmResetAction: string;
  /** Takes a `{forms}` replacement naming the annotated forms the save would strand. */
  confirmResplitPrompt: string;
  confirmResplitAction: string;
  /** Tells the reader the forms were split from a different spelling, and how to keep them. */
  staleHint: string;
}>;

/** The panel's own wording, for a caller that overrides none of it. */
function defaultLabels(strings: LanguageStrings): MorphemeEditorLabels {
  return {
    splitLabel: strings['%interlinearizer_morphemeEditor_splitLabel%'],
    reset: strings['%interlinearizer_morphemeEditor_reset%'],
    cancel: strings['%interlinearizer_morphemeEditor_cancel%'],
    done: strings['%interlinearizer_morphemeEditor_done%'],
    emptyHint: strings['%interlinearizer_morphemeEditor_emptyHint%'],
    confirmResetPrompt: strings['%interlinearizer_morphemeEditor_confirmResetPrompt%'],
    confirmResetAction: strings['%interlinearizer_morphemeEditor_confirmResetAction%'],
    confirmResplitPrompt: strings['%interlinearizer_morphemeEditor_confirmResplitPrompt%'],
    confirmResplitAction: strings['%interlinearizer_morphemeEditor_confirmResplitAction%'],
    staleHint: strings['%interlinearizer_morphemeEditor_staleHint%'],
  };
}

/**
 * Inline popover for defining or re-splitting a token's morpheme breakdown. This is the _editor_
 * only; the inline display of a breakdown lives separately.
 *
 * The user types space-separated morpheme forms (e.g. "un- believe -able") and commits with Enter,
 * Done, or by clicking outside the popover (matching the commit-on-blur behavior of gloss inputs).
 * Cancel and Escape dismiss without saving.
 *
 * Committing resolves to one of three outcomes:
 *
 * - **Empty** — nothing to interpret, so Done is disabled (with a hint explaining the expected
 *   format) and the Enter / outside-click paths do nothing.
 * - **Unedited over an existing breakdown** — the commit dismisses rather than rewriting identical
 *   data, keeping a stale breakdown as it stands. Done stays enabled regardless: it means "I'm
 *   finished here", and a primary button that is dead on every open would be unwelcoming, since the
 *   panel always opens pre-filled.
 * - **Anything else** — saves as given. With no existing breakdown, this includes an unedited commit:
 *   accepting the pre-fill as-is is new information, whether that pre-fill was a suggested
 *   segmentation or (with no suggestion) the bare surface text. A lone morpheme is likewise a
 *   legitimate analysis, not a request to remove one, whether it equals the surface text (glossing
 *   the word once as a word and once as a morpheme, say, or linking it to a different dictionary
 *   entry) or differs from it (normalizing an inflected surface to its underlying form); morphemes
 *   carry no offsets and need not reconstruct the surface text.
 *
 * Clicking Reset swaps the panel into a confirmation when `needsResetConfirm` says the reset would
 * destroy annotation this token solely owns. A re-split that strands an annotated form confirms on
 * the same terms, naming the forms it is about to drop, since losing some of a breakdown's
 * annotation costs as much to restore as losing all of it. The confirmation replaces the panel's
 * own content rather than opening a second surface: the panel is portaled to `document.body`, so it
 * floats over the token chip and cannot reflow it, and nesting a modal inside this already-modal
 * popover would stack two focus traps.
 *
 * Renders the content of a `platform-bible-react` `Popover`; the caller owns the `Popover` root and
 * the `PopoverAnchor` the panel is positioned from, and must render this component only while the
 * popover is open so the draft state re-initializes from `initialValue` on every open. The popover
 * is modal, so interactions outside the panel are blocked while it is open.
 *
 * The draft is held here unless the caller passes `draft` and `onDraftChange`, which hand it up
 * instead — for a caller that outlives this panel and must keep an unsaved re-segmentation across
 * its own unmounting, since the draft commits on neither blur nor unmount.
 */
export function MorphemeBreakdownPopover({
  initialValue,
  draft: controlledDraft,
  onDraftChange,
  onSave,
  onClose,
  onReset,
  onConfirm,
  needsResetConfirm = false,
  morphemes = [],
  glossInputId,
  labels,
  locked = false,
}: Readonly<{
  /**
   * Pre-filled text for the input (current morpheme forms joined by spaces, or the full surface
   * text when no breakdown exists yet). Ignored while the draft is controlled, the caller having
   * seeded its own.
   */
  initialValue: string;
  /** The draft text, when the caller holds it. Omit to let the editor hold its own. */
  draft?: string;
  /** Records an edit to a controlled draft. Required with `draft`, ignored without it. */
  onDraftChange?: (draft: string) => void;
  /** Called with the raw input string when the user commits. */
  onSave: (value: string) => void;
  /** Called to dismiss the popover. */
  onClose: () => void;
  /**
   * When provided, a Reset button is shown that calls this to remove the token's existing morpheme
   * breakdown, then dismisses the popover. Callers should omit it when the token has no breakdown
   * to reset; its presence is also how the popover knows a breakdown already exists when deciding
   * whether an unedited commit should dismiss or save.
   */
  onReset?: () => void;
  /**
   * Keeps a stale breakdown as it stands, called on an unedited commit. Supply it only while the
   * breakdown is stale, which the panel then says.
   */
  onConfirm?: () => void;
  /**
   * Whether a reset would irreversibly discard morpheme glosses or lexicon references no other
   * token still holds, in which case the Reset button confirms first. Ignored when `onReset` is
   * absent, since there is then no breakdown to lose.
   */
  needsResetConfirm?: boolean;
  /**
   * The token's current morphemes, which a re-split is weighed against to find the annotated forms
   * it would strand. Pass them only when this token solely owns its payload; a shared payload is
   * forked rather than re-segmented in place, so nothing it drops is lost project-wide and the
   * default empty list correctly reports no loss.
   */
  morphemes?: readonly MorphemeAnalysis[];
  /**
   * Id of the token's gloss input; used to locate the chip on close so focus lands on its first
   * morpheme gloss field (falling back to the gloss input itself), rather than on the non-tabbable
   * morpheme trigger. Omit where the panel opens from no such chip, leaving focus restoration to
   * the popover's own default.
   */
  glossInputId?: string;
  /**
   * Overrides for the panel's wording, for a caller whose edit means something other than
   * re-splitting the one token in hand. Defaults to the panel's own.
   */
  labels?: MorphemeEditorLabels;
  /**
   * Whether writes are blocked for now. The draft stays editable but nothing commits. An outside
   * click then leaves an edited draft open rather than dropping it.
   */
  locked?: boolean;
}>) {
  const [defaultStrings] = useLocalizedStrings(POPOVER_STRING_KEYS);
  const inputId = useId();
  const [uncontrolledDraft, setUncontrolledDraft] = useState(initialValue);
  const draft = controlledDraft ?? uncontrolledDraft;
  const setDraft = (value: string) => {
    if (onDraftChange) onDraftChange(value);
    else setUncontrolledDraft(value);
  };
  const localizedStrings = labels ?? defaultLabels(defaultStrings);
  /** Which loss the reader is being asked to confirm, or `undefined` while the editor is showing. */
  const [confirming, setConfirming] = useState<'reset' | 'resplit' | undefined>(undefined);
  // Whether the panel is closing because the user pressed the pointer outside it, so the close
  // handling can leave focus where that press put it instead of pulling it back to this chip.
  const dismissedByOutsidePointerRef = useRef(false);

  // The popover's own open auto-focus is left in place: it focuses and selects the panel's first
  // tabbable element (this input — the label above it is not tabbable) with `preventScroll`, which
  // is exactly what this panel wants on open. Focusing the input from a mount effect here instead
  // would silently do nothing: the panel is portaled, and Radix's portal renders no children until
  // its own layout effect has run, so on the commit this component mounts there is no input yet.

  /** Collapses leading/trailing and repeated internal whitespace to a single space. */
  const normalize = (s: string) => s.trim().replace(/\s+/g, ' ');

  // Whether the draft matches the pre-filled value. Whitespace is normalized because the save path
  // splits on /\s+/, so differing spacing yields identical forms; comparing normalized text avoids
  // a no-op persistence round-trip.
  const isUnedited = normalize(draft) === normalize(initialValue);

  // An empty draft has no interpretation at all, so it blocks the commit outright rather than
  // resolving to a save or a dismissal.
  const normalized = normalize(draft);
  const forms = normalized === '' ? [] : normalized.split(' ');
  const isEmpty = forms.length === 0;

  /**
   * Removes the breakdown and closes, or swaps the panel into the confirmation first when the reset
   * would discard annotation no other token holds.
   */
  const requestReset = () => {
    if (needsResetConfirm) {
      setConfirming('reset');
      return;
    }
    onReset?.();
    onClose();
  };

  // The annotated forms this draft would strand. Empty for a shared payload, whose morphemes are
  // withheld, because the write forks it rather than re-segmenting what the others read.
  const lostForms = morphemeFormsLostByResplit(morphemes, forms);

  const writeResplit = () => {
    onSave(draft.trim());
    onClose();
  };

  /**
   * Resolves the current draft. An empty draft, or any draft while `locked`, does nothing. An
   * unedited draft over an existing breakdown dismisses without rewriting it. Anything else saves,
   * including an unedited pre-fill when there is no existing breakdown to leave unchanged. A save
   * that would strand an annotated form asks for confirmation first.
   */
  const handleSave = () => {
    if (isEmpty || locked) return;
    if (onReset && isUnedited) {
      onConfirm?.();
      onClose();
      return;
    }
    if (lostForms.length > 0) {
      setConfirming('resplit');
      return;
    }
    writeResplit();
  };

  /** Handles Enter to commit. Escape is handled by the popover itself (`onEscapeKeyDown`). */
  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleSave();
    }
  };

  /**
   * Commits the draft when the user presses the pointer outside the popover, except when the text
   * was not edited — then the interaction acts like Cancel, because an accidental outside click is
   * not a deliberate commit. An empty draft is likewise dismissed without writing: the commit path
   * refuses to interpret it and would otherwise leave the panel open, but an outside click on a
   * modal popover must always dismiss. While `locked`, an edited draft stays open instead, because
   * it cannot commit and dismissing would drop it. While either confirmation is showing, an outside
   * click dismisses it without writing: a confirmation exists precisely because the loss is
   * destructive, so it must not be answered by a stray click.
   *
   * Wired to `onPointerDownOutside` rather than the broader `onInteractOutside`, which also fires
   * when focus merely moves outside the panel. A modal popover is not supposed to dismiss on that
   * (Radix's modal content cancels its own focus-outside dismissal), but `onInteractOutside` runs
   * regardless of that cancellation — so listening to it would let any stray focus move commit the
   * user's draft and close the panel.
   */
  const handlePointerDownOutside = () => {
    const dismisses = confirming || isUnedited || isEmpty;
    if (locked && !dismisses) return;
    dismissedByOutsidePointerRef.current = true;
    if (dismisses) {
      onClose();
      return;
    }
    handleSave();
  };

  /**
   * Stops mouse events inside the panel from reaching ancestor handlers. The panel is portaled to
   * document.body, but React synthetic events still bubble through the React tree (portal boundary
   * included) to the token chip's label mouse-down handler and its phrase-selection click handlers
   * — which would steal focus to the gloss input behind the popover. The events' default actions
   * are left alone so interactions inside the panel (e.g. the panel's own label focusing its input)
   * keep their native behavior.
   */
  const stopMouseEvents = (e: MouseEvent) => {
    e.stopPropagation();
  };

  /**
   * Overrides Radix's default close-focus behavior to land focus on the chip's first morpheme gloss
   * field. The morpheme gloss inputs sit before the token gloss input inside the same label, so the
   * lookup is scoped to that label — the panel is portaled to `document.body`, so a document-wide
   * query could match another token's field. Falls back to the token gloss input when no morpheme
   * field exists (dismissed with no breakdown, or deleted).
   *
   * A dismissal by pointer press outside the panel is exempt: that press has already put focus
   * where the user aimed it (typically another token), so pulling focus back to this chip would
   * yank it out of whatever they just clicked. The default is still prevented, so Radix does not
   * restore focus to the pre-open element either — the click's own focus stands.
   *
   * With no gloss input named there is no chip to land in, so the popover's own focus restoration
   * is left alone.
   */
  const handleCloseAutoFocus = (e: Event) => {
    if (glossInputId === undefined) return;
    e.preventDefault();
    if (dismissedByOutsidePointerRef.current) return;
    const glossInput = document.getElementById(glossInputId);
    const firstMorphemeGloss = glossInput
      ?.closest('label')
      ?.querySelector<HTMLInputElement>('input[data-morpheme-gloss]');
    // `preventScroll` keeps the React-controlled scroll the sole scroller.
    (firstMorphemeGloss ?? glossInput)?.focus({ preventScroll: true });
  };

  return (
    <PopoverContent
      align="start"
      className="tw:w-auto tw:min-w-48 tw:gap-1.5 tw:p-2"
      // The editor holds the breakdown it opened with, which an undo under it would make stale.
      data-blocks-undo
      onClick={stopMouseEvents}
      onCloseAutoFocus={handleCloseAutoFocus}
      onEscapeKeyDown={onClose}
      onPointerDownOutside={handlePointerDownOutside}
      onMouseDown={stopMouseEvents}
    >
      {confirming ? (
        <>
          {/* Capped so the prompt wraps: the popover sizes to its content, and an unbounded
              sentence widens it past the panel. */}
          <p
            className="tw:max-w-72 tw:text-xs tw:text-muted-foreground"
            data-testid={
              confirming === 'reset' ? 'morpheme-reset-confirm' : 'morpheme-split-confirm'
            }
          >
            {confirming === 'reset'
              ? localizedStrings.confirmResetPrompt
              : formatReplacementString(localizedStrings.confirmResplitPrompt, {
                  forms: lostForms.join(', '),
                })}
          </p>
          <div className="tw:flex tw:justify-end tw:gap-1.5">
            <Button
              data-testid="morpheme-breakdown-confirm-cancel"
              onClick={() => setConfirming(undefined)}
              size="sm"
              type="button"
              variant="outline"
            >
              {localizedStrings.cancel}
            </Button>
            <Button
              className="tw:text-destructive"
              data-testid={
                confirming === 'reset'
                  ? 'morpheme-reset-confirm-action'
                  : 'morpheme-split-confirm-action'
              }
              disabled={locked}
              onClick={
                confirming === 'reset'
                  ? () => {
                      onReset?.();
                      onClose();
                    }
                  : writeResplit
              }
              size="sm"
              type="button"
              variant="outline"
            >
              {confirming === 'reset'
                ? localizedStrings.confirmResetAction
                : localizedStrings.confirmResplitAction}
            </Button>
          </div>
        </>
      ) : (
        <>
          <Label className="tw:text-xs tw:text-muted-foreground" htmlFor={inputId}>
            {localizedStrings.splitLabel}
          </Label>
          <Input
            className="tw:w-full tw:font-mono"
            data-testid="morpheme-breakdown-input"
            id={inputId}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            type="text"
          />
          {onConfirm && isUnedited && (
            <p className="tw:text-xs tw:gloss-stale" data-testid="morpheme-stale-hint">
              {localizedStrings.staleHint}
            </p>
          )}
          {isEmpty && (
            <p className="tw:text-xs tw:text-muted-foreground" data-testid="morpheme-empty-hint">
              {localizedStrings.emptyHint}
            </p>
          )}
          <div className="tw:flex tw:justify-end tw:gap-1.5">
            {onReset && (
              <Button
                className="tw:me-auto tw:text-destructive"
                data-testid="morpheme-breakdown-reset"
                disabled={locked}
                onClick={requestReset}
                size="sm"
                type="button"
                variant="outline"
              >
                {localizedStrings.reset}
              </Button>
            )}
            <Button
              data-testid="morpheme-breakdown-cancel"
              onClick={onClose}
              size="sm"
              type="button"
              variant="outline"
            >
              {localizedStrings.cancel}
            </Button>
            <Button
              data-testid="morpheme-breakdown-save"
              disabled={isEmpty || locked}
              onClick={handleSave}
              size="sm"
              type="button"
            >
              {localizedStrings.done}
            </Button>
          </div>
        </>
      )}
    </PopoverContent>
  );
}
