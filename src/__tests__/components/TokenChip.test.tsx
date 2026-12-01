/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AssignmentStatus, Token, TokenSnapshot } from 'interlinearizer';
import type { ResolvedSense } from 'interlinearizer/lexicon';
import { TooltipProvider } from 'platform-bible-react';
import * as AnalysisStore from '../../components/AnalysisStore';
import type * as AnalysisStoreMock from '../../components/__mocks__/AnalysisStore';
import { LexiconSensesProvider } from '../../components/LexiconSenses';
import { InertTokenChip, TokenChip } from '../../components/TokenChip';
import { emptyAnalysis } from '../../types/empty-factories';
import { STATUS_TEXT_COLOR_CLASS } from '../../types/status-colors';
import { createLexiconRegistry } from '../../utils/lexicon-resolvers';
import {
  nullLexiconResolver,
  FIXTURE_STAMPS,
  makePunctToken,
  makeWordToken,
} from '../test-helpers';
import { setMockAnalysisReadOnly } from '../analysis-store-read-only-mock';
import {
  mockKeyAsValueLocalizedStrings,
  TEST_LEXICON_AUTHORITY,
  testSenseRef,
  withLexicon,
} from './test-helpers';

jest.mock('../../components/AnalysisStore');

// The manual mock's provider, which seeds glosses for the mocked hooks to read.
const { MockAnalysisProvider } = jest.requireMock<typeof AnalysisStoreMock>(
  '../../components/AnalysisStore',
);

beforeEach(() => {
  mockKeyAsValueLocalizedStrings();
});
jest.mock('../../components/MorphemeEditor', () => ({
  /** Stub popover exposing a button that drives each of its callbacks. */
  MorphemeBreakdownPopover({
    onSave,
    onClose,
    onReset,
    onConfirm,
    needsResetConfirm,
    morphemes,
    locked,
  }: Readonly<{
    onSave: (v: string) => void;
    onClose: () => void;
    onReset?: () => void;
    onConfirm?: () => void;
    needsResetConfirm?: boolean;
    morphemes?: readonly { form: string }[];
    locked?: boolean;
  }>) {
    return (
      <div
        data-testid="morpheme-popover"
        data-locked={locked}
        data-needs-reset-confirm={needsResetConfirm}
        // Absent entirely when the chip withholds them, which is how a shared payload reads.
        data-resplit-morphemes={morphemes?.map((m) => m.form).join(' ')}
      >
        <button onClick={() => onSave('hel -lo')} type="button">
          mock-save
        </button>
        <button onClick={() => onSave('   ')} type="button">
          mock-save-empty
        </button>
        <button onClick={onClose} type="button">
          mock-close
        </button>
        {onReset && (
          <button onClick={onReset} type="button">
            mock-reset
          </button>
        )}
        {onConfirm && (
          <button onClick={onConfirm} type="button">
            mock-confirm
          </button>
        )}
      </div>
    );
  },
}));
jest.mock('../../components/MorphemeBox', () => ({
  /**
   * Stub box that surfaces its `onEditBreakdown` callback as a button so analyzed-path tests can
   * open the editor, and echoes the props tests assert on. The box's grid internals (forms, gloss
   * inputs, RTL order, hover, active look) are tested in MorphemeBox.test.
   */
  MorphemeBox({
    onEditBreakdown,
    onGlossFocus,
    disabled,
    popoverOpen,
    stale,
    unapproved,
    morphemes,
  }: Readonly<{
    onEditBreakdown: () => void;
    onGlossFocus: () => void;
    disabled: boolean;
    popoverOpen: boolean;
    stale?: boolean;
    unapproved?: boolean;
    morphemes: readonly { form: string }[];
  }>) {
    return (
      <div
        data-forms={morphemes.map((m) => m.form).join(' ')}
        data-morpheme-box-open={popoverOpen}
        data-stale={stale}
        data-testid="morpheme-box"
        data-unapproved={unapproved}
      >
        <button disabled={disabled} onClick={onEditBreakdown} type="button">
          mock-edit-breakdown
        </button>
        <input aria-label="mock-morpheme-gloss" onFocus={onGlossFocus} />
      </div>
    );
  },
}));

const WORD_TOKEN = makeWordToken('GEN 1:1:0', 'hello');

/**
 * Minimal required props for {@link TokenChip}. Spread into render calls so tests only need to
 * override what they actually care about.
 */
function requiredProps(): {
  token: Token & { type: 'word' };
  onFocus: () => void;
  removeLabelTemplate: string;
} {
  return {
    token: WORD_TOKEN,
    onFocus: jest.fn(),
    // Always supplied by the strip, so every render gets it; it surfaces only with onRemove.
    removeLabelTemplate: '%interlinearizer_tokenChip_removeFromPhrase%',
  };
}

const PUNCT_TOKEN = makePunctToken('GEN 1:1:p', '.', 5);

describe('InertTokenChip', () => {
  it('renders the surface text', () => {
    render(<InertTokenChip token={PUNCT_TOKEN} />);
    expect(screen.getByText('.')).toBeInTheDocument();
  });

  it('renders as an inline span', () => {
    render(<InertTokenChip token={PUNCT_TOKEN} />);
    expect(screen.getByText('.').tagName).toBe('SPAN');
  });
});

describe('TokenChip', () => {
  it('renders the surface text', () => {
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} />
      </MockAnalysisProvider>,
    );
    expect(screen.getByText('hello')).toBeInTheDocument();
  });

  it('applies a border class to the outer container', () => {
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} />
      </MockAnalysisProvider>,
    );
    const outer = screen.getByText('hello').closest('span')?.parentElement;
    expect(outer?.className).toContain('tw:border');
  });

  it('applies a destructive border when isSplitFree is true', () => {
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} isSplitFree />
      </MockAnalysisProvider>,
    );
    const label = screen.getByText('hello').closest('label');
    expect(label?.className).toContain('tw:border-destructive');
  });

  it('does not apply a destructive border when isSplitFree is false', () => {
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} isSplitFree={false} />
      </MockAnalysisProvider>,
    );
    const label = screen.getByText('hello').closest('label');
    expect(label?.className).not.toContain('tw:border-destructive');
    expect(label?.className).toContain('tw:border-border');
  });

  it('renders a gloss input', () => {
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} />
      </MockAnalysisProvider>,
    );
    expect(
      screen.getByRole('textbox', { name: '%interlinearizer_tokenChip_glossLabel%' }),
    ).toBeInTheDocument();
  });

  it("flows its gloss by the gloss's own script, not the source text's direction", () => {
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} />
      </MockAnalysisProvider>,
    );
    expect(
      screen.getByRole('textbox', { name: '%interlinearizer_tokenChip_glossLabel%' }),
    ).toHaveAttribute('dir', 'auto');
  });

  it('marks its gloss input as holding nothing uncommitted', () => {
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} />
      </MockAnalysisProvider>,
    );
    expect(
      screen.getByRole('textbox', { name: '%interlinearizer_tokenChip_glossLabel%' }),
    ).toHaveAttribute('data-draft-field', 'committed');
  });

  it('marks its gloss input as holding uncommitted text once typed into', async () => {
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} />
      </MockAnalysisProvider>,
    );
    const input = screen.getByRole('textbox', { name: '%interlinearizer_tokenChip_glossLabel%' });
    await userEvent.type(input, 'in');
    expect(input).toHaveAttribute('data-draft-field', 'pending');
  });

  it('shows the current gloss value from the store', () => {
    const initialAnalysis = {
      tokenAnalyses: [
        { ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'hello', gloss: { und: 'in' } },
      ],
      tokenAnalysisLinks: [
        {
          id: 'tl-1',
          ...FIXTURE_STAMPS,
          analysisId: 'ta-1',
          status: 'approved',
          token: { tokenRef: 'GEN 1:1:0', surfaceText: 'hello' },
        } satisfies {
          id: string;
          analysisId: string;
          createdAt: string;
          updatedAt: string;
          status: AssignmentStatus;
          token: TokenSnapshot;
        },
      ],
      segmentAnalyses: [],
      segmentAnalysisLinks: [],
      phraseAnalyses: [],
      phraseAnalysisLinks: [],
    };
    render(
      <MockAnalysisProvider initialAnalysis={initialAnalysis} analysisLanguage="und">
        <TokenChip {...requiredProps()} />
      </MockAnalysisProvider>,
    );
    expect(
      screen.getByRole('textbox', { name: '%interlinearizer_tokenChip_glossLabel%' }),
    ).toHaveValue('in');
  });

  it('shows an empty string in the input when no gloss has been set', () => {
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} />
      </MockAnalysisProvider>,
    );
    expect(
      screen.getByRole('textbox', { name: '%interlinearizer_tokenChip_glossLabel%' }),
    ).toHaveValue('');
  });

  it('calls the store onGlossChange spy once on blur with the final value', async () => {
    const spy = jest.fn();
    render(
      <MockAnalysisProvider analysisLanguage="und" onGlossChange={spy}>
        <TokenChip {...requiredProps()} />
      </MockAnalysisProvider>,
    );
    await userEvent.type(
      screen.getByRole('textbox', { name: '%interlinearizer_tokenChip_glossLabel%' }),
      'in',
    );
    expect(spy).not.toHaveBeenCalled();
    await userEvent.tab();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith('GEN 1:1:0', 'in');
  });

  it('does not call the store onGlossChange spy when blurring without typing', async () => {
    const spy = jest.fn();
    render(
      <MockAnalysisProvider analysisLanguage="und" onGlossChange={spy}>
        <TokenChip {...requiredProps()} />
      </MockAnalysisProvider>,
    );
    await userEvent.click(
      screen.getByRole('textbox', { name: '%interlinearizer_tokenChip_glossLabel%' }),
    );
    await userEvent.tab();
    expect(spy).not.toHaveBeenCalled();
  });

  it('calls onFocus when the input is focused', async () => {
    const handleFocus = jest.fn();
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} onFocus={handleFocus} />
      </MockAnalysisProvider>,
    );
    await userEvent.click(
      screen.getByRole('textbox', { name: '%interlinearizer_tokenChip_glossLabel%' }),
    );
    expect(handleFocus).toHaveBeenCalledTimes(1);
  });

  it('does not call onFocus when disabled', async () => {
    const handleFocus = jest.fn();
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} disabled onFocus={handleFocus} />
      </MockAnalysisProvider>,
    );
    await userEvent.click(
      screen.getByRole('textbox', { name: '%interlinearizer_tokenChip_glossLabel%' }),
    );
    expect(handleFocus).not.toHaveBeenCalled();
  });

  it('focuses the gloss input without native scrolling on a surface-text mouse-down', () => {
    const focusSpy = jest.spyOn(HTMLElement.prototype, 'focus');
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} />
      </MockAnalysisProvider>,
    );

    // Clicking the word hits the label, whose native activation would forward focus to the input
    // with the browser's default scroll-into-view — realigning the segment list under the click.
    // The mouse-down handler must preempt it: default prevented, focus forwarded with
    // preventScroll.
    const defaultAllowed = fireEvent.mouseDown(screen.getByText('hello'));

    expect(defaultAllowed).toBe(false);
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
    expect(
      screen.getByRole('textbox', { name: '%interlinearizer_tokenChip_glossLabel%' }),
    ).toHaveFocus();
  });

  it('leaves a mouse-down on the gloss input itself to the input handler', () => {
    const focusSpy = jest.spyOn(HTMLElement.prototype, 'focus');
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} />
      </MockAnalysisProvider>,
    );

    // The input's own handler focuses once with preventScroll; the label handler (which the event
    // bubbles to) must stand down rather than focus a second time.
    fireEvent.mouseDown(
      screen.getByRole('textbox', { name: '%interlinearizer_tokenChip_glossLabel%' }),
    );

    expect(focusSpy).toHaveBeenCalledTimes(1);
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
  });

  it('leaves the gloss input mouse-down default intact so the click can place the caret', () => {
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} />
      </MockAnalysisProvider>,
    );

    // jsdom has no caret, so this can only guard the cancellation, not the placement it protects.
    const defaultAllowed = fireEvent.mouseDown(
      screen.getByRole('textbox', { name: '%interlinearizer_tokenChip_glossLabel%' }),
    );

    expect(defaultAllowed).toBe(true);
  });

  it('does not intercept a surface-text mouse-down when disabled', () => {
    const focusSpy = jest.spyOn(HTMLElement.prototype, 'focus');
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} disabled />
      </MockAnalysisProvider>,
    );

    const defaultAllowed = fireEvent.mouseDown(screen.getByText('hello'));

    expect(defaultAllowed).toBe(true);
    expect(focusSpy).not.toHaveBeenCalled();
  });

  it('renders remove button when onRemove is provided', () => {
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TooltipProvider>
          <TokenChip {...requiredProps()} onRemove={jest.fn()} />
        </TooltipProvider>
      </MockAnalysisProvider>,
    );
    expect(
      screen.getByRole('button', { name: '%interlinearizer_tokenChip_removeFromPhrase%' }),
    ).toBeInTheDocument();
  });

  it('names the removal on hover over the remove button', () => {
    // The tooltip text rides the Tooltip component; the mock projects it onto the trigger as
    // `title`. The template quotes the token so the word reads as distinct from the surrounding
    // wording.
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TooltipProvider>
          <TokenChip
            {...requiredProps()}
            removeLabelTemplate='Remove "{token}" from phrase'
            onRemove={jest.fn()}
          />
        </TooltipProvider>
      </MockAnalysisProvider>,
    );
    expect(screen.getByRole('button', { name: 'Remove "hello" from phrase' })).toHaveAttribute(
      'title',
      'Remove "hello" from phrase',
    );
  });

  it('does not render remove button when onRemove is not provided', () => {
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} />
      </MockAnalysisProvider>,
    );
    expect(
      screen.queryByRole('button', { name: '%interlinearizer_tokenChip_removeFromPhrase%' }),
    ).not.toBeInTheDocument();
  });

  it('calls onRemove when the remove button is clicked', async () => {
    const onRemove = jest.fn();
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TooltipProvider>
          <TokenChip {...requiredProps()} onRemove={onRemove} />
        </TooltipProvider>
      </MockAnalysisProvider>,
    );
    await userEvent.click(
      screen.getByRole('button', { name: '%interlinearizer_tokenChip_removeFromPhrase%' }),
    );
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it('applies destructive border on the remove button when hovered', async () => {
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TooltipProvider>
          <TokenChip {...requiredProps()} onRemove={jest.fn()} />
        </TooltipProvider>
      </MockAnalysisProvider>,
    );
    const removeBtn = screen.getByRole('button', {
      name: '%interlinearizer_tokenChip_removeFromPhrase%',
    });
    await userEvent.hover(removeBtn);
    expect(removeBtn.className).toContain('tw:border-destructive');
  });

  it('removes destructive border when pointer leaves the remove button', async () => {
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TooltipProvider>
          <TokenChip {...requiredProps()} onRemove={jest.fn()} />
        </TooltipProvider>
      </MockAnalysisProvider>,
    );
    const removeBtn = screen.getByRole('button', {
      name: '%interlinearizer_tokenChip_removeFromPhrase%',
    });
    await userEvent.hover(removeBtn);
    await userEvent.unhover(removeBtn);
    expect(removeBtn.className).not.toContain('tw:border-destructive');
  });

  it('clears remove-hover state when onRemove changes from a function to undefined', async () => {
    const onRemove = jest.fn();
    const { rerender } = render(
      <MockAnalysisProvider analysisLanguage="und">
        <TooltipProvider>
          <TokenChip {...requiredProps()} onRemove={onRemove} />
        </TooltipProvider>
      </MockAnalysisProvider>,
    );
    await userEvent.hover(
      screen.getByRole('button', { name: '%interlinearizer_tokenChip_removeFromPhrase%' }),
    );
    rerender(
      <MockAnalysisProvider analysisLanguage="und">
        <TooltipProvider>
          <TokenChip {...requiredProps()} onRemove={undefined} />
        </TooltipProvider>
      </MockAnalysisProvider>,
    );
    const label = screen.getByText('hello').closest('label');
    expect(label?.className).not.toContain('tw:border-destructive');
  });

  describe('morphology UI', () => {
    it('does not render morpheme row when showMorphology is false', () => {
      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology={false} />
        </MockAnalysisProvider>,
      );
      expect(
        screen.queryByRole('button', { name: '%interlinearizer_tokenChip_defineMorphemes%' }),
      ).not.toBeInTheDocument();
    });

    it('renders a "define" button when showMorphology is true and no morphemes exist', () => {
      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );
      expect(
        screen.getByRole('button', { name: '%interlinearizer_tokenChip_defineMorphemes%' }),
      ).toBeInTheDocument();
    });

    // jsdom does no layout, so these assert the structure that gives an unanalyzed slot an analyzed
    // one's height rather than the height itself.
    it('gives the unanalyzed morphology slot the shared box metrics', () => {
      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );
      const spacer = screen.getByTestId('morphology-slot-spacer');
      expect(spacer.parentElement).toHaveClass('tw:morphology-slot');
    });

    it('reserves a second row in the unanalyzed morphology slot', () => {
      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );
      expect(screen.getByTestId('morphology-slot-spacer')).toBeInTheDocument();
    });

    it('hides the reserved second row from assistive tech', () => {
      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );
      expect(screen.getByTestId('morphology-slot-spacer')).toHaveAttribute('aria-hidden', 'true');
    });

    it('shows surface text on the define button for unanalyzed tokens', () => {
      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );
      const btn = screen.getByRole('button', {
        name: '%interlinearizer_tokenChip_defineMorphemes%',
      });
      expect(btn).toHaveTextContent('hello');
    });

    it('opens the popover when the define button is clicked', async () => {
      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );
      expect(screen.queryByTestId('morpheme-popover')).not.toBeInTheDocument();
      await userEvent.click(
        screen.getByRole('button', { name: '%interlinearizer_tokenChip_defineMorphemes%' }),
      );
      expect(screen.getByTestId('morpheme-popover')).toBeInTheDocument();
    });

    it('does not open the popover when disabled', async () => {
      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology disabled />
        </MockAnalysisProvider>,
      );
      await userEvent.click(
        screen.getByRole('button', { name: '%interlinearizer_tokenChip_defineMorphemes%' }),
      );
      expect(screen.queryByTestId('morpheme-popover')).not.toBeInTheDocument();
    });

    it('reports the token as focused when the define button opens the popover', async () => {
      // The trigger is a button, so neither it nor the label's mouse-down handler moves focus into
      // the chip; without an explicit report the editor would open over a token the view still
      // treats as unfocused.
      const handleFocus = jest.fn();
      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology onFocus={handleFocus} />
        </MockAnalysisProvider>,
      );
      await userEvent.click(
        screen.getByRole('button', { name: '%interlinearizer_tokenChip_defineMorphemes%' }),
      );
      expect(handleFocus).toHaveBeenCalledTimes(1);
    });

    it('does not report focus from the define button when disabled', async () => {
      const handleFocus = jest.fn();
      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology disabled onFocus={handleFocus} />
        </MockAnalysisProvider>,
      );
      await userEvent.click(
        screen.getByRole('button', { name: '%interlinearizer_tokenChip_defineMorphemes%' }),
      );
      expect(handleFocus).not.toHaveBeenCalled();
    });

    it('renders the morpheme box instead of the define button when morphemes exist', () => {
      jest.spyOn(AnalysisStore, 'useMorphemes').mockReturnValue([
        { id: 'm-1', form: 'hel', writingSystem: 'und' },
        { id: 'm-2', form: '-lo', writingSystem: 'und' },
      ]);
      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );
      expect(screen.getByTestId('morpheme-box')).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: '%interlinearizer_tokenChip_defineMorphemes%' }),
      ).not.toBeInTheDocument();
    });

    it('marks the morpheme box active while the popover is open', async () => {
      jest
        .spyOn(AnalysisStore, 'useMorphemes')
        .mockReturnValue([{ id: 'm-1', form: 'hel', writingSystem: 'und' }]);
      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );
      expect(screen.getByTestId('morpheme-box')).toHaveAttribute('data-morpheme-box-open', 'false');
      await userEvent.click(screen.getByRole('button', { name: 'mock-edit-breakdown' }));
      expect(screen.getByTestId('morpheme-box')).toHaveAttribute('data-morpheme-box-open', 'true');
    });

    it('opens the popover when the box requests breakdown editing on an analyzed token', async () => {
      jest
        .spyOn(AnalysisStore, 'useMorphemes')
        .mockReturnValue([{ id: 'm-1', form: 'hel', writingSystem: 'und' }]);
      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );
      await userEvent.click(screen.getByRole('button', { name: 'mock-edit-breakdown' }));
      expect(screen.getByTestId('morpheme-popover')).toBeInTheDocument();
    });

    it('reports the token as focused when the box opens the editor on an analyzed token', async () => {
      jest
        .spyOn(AnalysisStore, 'useMorphemes')
        .mockReturnValue([{ id: 'm-1', form: 'hel', writingSystem: 'und' }]);
      const handleFocus = jest.fn();
      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology onFocus={handleFocus} />
        </MockAnalysisProvider>,
      );
      await userEvent.click(screen.getByRole('button', { name: 'mock-edit-breakdown' }));
      expect(handleFocus).toHaveBeenCalledTimes(1);
    });

    it('reports the token as focused when a morpheme gloss input is focused', async () => {
      // The morpheme glosses are gloss fields of this same token, so focusing one must move the
      // view's focus exactly as focusing the chip's own gloss input does.
      jest
        .spyOn(AnalysisStore, 'useMorphemes')
        .mockReturnValue([{ id: 'm-1', form: 'hel', writingSystem: 'und' }]);
      const handleFocus = jest.fn();
      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology onFocus={handleFocus} />
        </MockAnalysisProvider>,
      );
      await userEvent.click(screen.getByRole('textbox', { name: 'mock-morpheme-gloss' }));
      expect(handleFocus).toHaveBeenCalledTimes(1);
    });

    it('dispatches morpheme breakdown when saving from the popover', async () => {
      const mockDispatch = jest.fn();
      jest.spyOn(AnalysisStore, 'useMorphemeBreakdownDispatch').mockReturnValue(mockDispatch);

      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );
      await userEvent.click(
        screen.getByRole('button', { name: '%interlinearizer_tokenChip_defineMorphemes%' }),
      );
      await userEvent.click(screen.getByRole('button', { name: 'mock-save' }));
      expect(mockDispatch).toHaveBeenCalledWith('GEN 1:1:0', 'hello', ['hel', '-lo'], 'en');
    });

    it('does not dispatch when the popover saves only whitespace', async () => {
      const mockDispatch = jest.fn();
      jest.spyOn(AnalysisStore, 'useMorphemeBreakdownDispatch').mockReturnValue(mockDispatch);

      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );
      await userEvent.click(
        screen.getByRole('button', { name: '%interlinearizer_tokenChip_defineMorphemes%' }),
      );
      await userEvent.click(screen.getByRole('button', { name: 'mock-save-empty' }));
      expect(mockDispatch).not.toHaveBeenCalled();
    });

    it('dispatches morpheme deletion when the popover reset is clicked', async () => {
      const mockDispatch = jest.fn();
      jest
        .spyOn(AnalysisStore, 'useMorphemes')
        .mockReturnValue([{ id: 'm-1', form: 'hel', writingSystem: 'und' }]);
      jest.spyOn(AnalysisStore, 'useMorphemeDeleteDispatch').mockReturnValue(mockDispatch);

      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );
      await userEvent.click(screen.getByRole('button', { name: 'mock-edit-breakdown' }));
      await userEvent.click(screen.getByRole('button', { name: 'mock-reset' }));
      expect(mockDispatch).toHaveBeenCalledWith('GEN 1:1:0');
    });

    it('passes no onReset to the popover when the token has no breakdown', async () => {
      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );
      await userEvent.click(
        screen.getByRole('button', { name: '%interlinearizer_tokenChip_defineMorphemes%' }),
      );
      expect(screen.getByTestId('morpheme-popover')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'mock-reset' })).not.toBeInTheDocument();
    });

    it('waits to open the editor until the session says what an edit would do', async () => {
      jest.spyOn(AnalysisStore, 'useBreakdownPreview').mockReturnValue(undefined);

      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );
      await userEvent.click(
        screen.getByRole('button', { name: '%interlinearizer_tokenChip_defineMorphemes%' }),
      );
      expect(screen.queryByTestId('morpheme-popover')).not.toBeInTheDocument();
      expect(AnalysisStore.useBreakdownPreview).toHaveBeenLastCalledWith(expect.any(String), true);
    });

    it('tells the popover to confirm when a reset would lose glosses', async () => {
      jest
        .spyOn(AnalysisStore, 'useBreakdownPreview')
        .mockImplementation((_tokenRef, isOpen) =>
          isOpen ? { solelyOwned: false, resetLosesAnnotation: true } : undefined,
        );

      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );
      await userEvent.click(
        screen.getByRole('button', { name: '%interlinearizer_tokenChip_defineMorphemes%' }),
      );
      expect(screen.getByTestId('morpheme-popover')).toHaveAttribute(
        'data-needs-reset-confirm',
        'true',
      );
    });

    it('tells the popover not to confirm when a reset would lose nothing', async () => {
      jest
        .spyOn(AnalysisStore, 'useBreakdownPreview')
        .mockImplementation((_tokenRef, isOpen) =>
          isOpen ? { solelyOwned: false, resetLosesAnnotation: false } : undefined,
        );

      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );
      await userEvent.click(
        screen.getByRole('button', { name: '%interlinearizer_tokenChip_defineMorphemes%' }),
      );
      expect(screen.getByTestId('morpheme-popover')).toHaveAttribute(
        'data-needs-reset-confirm',
        'false',
      );
    });

    it('hands the popover the morphemes to weigh a re-split against when this token owns them', async () => {
      jest
        .spyOn(AnalysisStore, 'useBreakdownPreview')
        .mockImplementation((_tokenRef, isOpen) =>
          isOpen ? { solelyOwned: true, resetLosesAnnotation: false } : undefined,
        );
      jest
        .spyOn(AnalysisStore, 'useMorphemes')
        .mockReturnValue([{ id: 'm-1', form: 'hel', writingSystem: 'und' }]);

      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );
      await userEvent.click(screen.getByRole('button', { name: 'mock-edit-breakdown' }));
      expect(screen.getByTestId('morpheme-popover')).toHaveAttribute(
        'data-resplit-morphemes',
        'hel',
      );
    });

    it('withholds the morphemes when the payload is shared, so a re-split loses nothing', async () => {
      // The write forks a shared payload rather than re-segmenting it, so the co-linked tokens keep
      // whatever this one drops and there is nothing for the popover to confirm.
      jest
        .spyOn(AnalysisStore, 'useBreakdownPreview')
        .mockImplementation((_tokenRef, isOpen) =>
          isOpen ? { solelyOwned: false, resetLosesAnnotation: false } : undefined,
        );
      jest
        .spyOn(AnalysisStore, 'useMorphemes')
        .mockReturnValue([{ id: 'm-1', form: 'hel', writingSystem: 'und' }]);

      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );
      await userEvent.click(screen.getByRole('button', { name: 'mock-edit-breakdown' }));
      expect(screen.getByTestId('morpheme-popover')).not.toHaveAttribute('data-resplit-morphemes');
    });

    it('shows a stale breakdown as stale', () => {
      jest.spyOn(AnalysisStore, 'useStaleMorphemesAnalysisId').mockReturnValue('ta-1');
      jest
        .spyOn(AnalysisStore, 'useMorphemes')
        .mockReturnValue([{ id: 'm-1', form: 'hel', writingSystem: 'und' }]);

      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );

      expect(screen.getByTestId('morpheme-box')).toHaveAttribute('data-stale', 'true');
    });

    it('keeps a stale breakdown on the analysis it belongs to', async () => {
      const confirm = jest.fn();
      jest.spyOn(AnalysisStore, 'useStaleMorphemesAnalysisId').mockReturnValue('ta-1');
      jest.spyOn(AnalysisStore, 'useConfirmMorphemesDispatch').mockReturnValue(confirm);
      jest
        .spyOn(AnalysisStore, 'useMorphemes')
        .mockReturnValue([{ id: 'm-1', form: 'hel', writingSystem: 'und' }]);

      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );
      await userEvent.click(screen.getByRole('button', { name: 'mock-edit-breakdown' }));
      await userEvent.click(screen.getByRole('button', { name: 'mock-confirm' }));

      expect(confirm).toHaveBeenCalledWith('ta-1', 'GEN 1:1:0');
    });

    it('offers no keeping for a breakdown that is not stale', async () => {
      jest
        .spyOn(AnalysisStore, 'useMorphemes')
        .mockReturnValue([{ id: 'm-1', form: 'hel', writingSystem: 'und' }]);

      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );
      await userEvent.click(screen.getByRole('button', { name: 'mock-edit-breakdown' }));

      expect(screen.queryByRole('button', { name: 'mock-confirm' })).not.toBeInTheDocument();
    });

    it('focuses the main gloss input on a surface-text mouse-down when the box precedes it', () => {
      jest
        .spyOn(AnalysisStore, 'useMorphemes')
        .mockReturnValue([{ id: 'm-1', form: 'hel', writingSystem: 'und' }]);
      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );

      // The morpheme box (with its gloss inputs) sits before the main gloss input inside the label;
      // the label handler must route focus to the main gloss input by id, not the first input found.
      fireEvent.mouseDown(screen.getByText('hello'));

      expect(
        screen.getByRole('textbox', { name: '%interlinearizer_tokenChip_glossLabel%' }),
      ).toHaveFocus();
    });

    it('leaves a mouse-down on the morpheme button to the button itself', () => {
      const focusSpy = jest.spyOn(HTMLElement.prototype, 'focus');
      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );

      // The button opens the popover via its own click handler; the label handler must not focus
      // an input as a side effect of the same mouse-down.
      const defaultAllowed = fireEvent.mouseDown(
        screen.getByRole('button', { name: '%interlinearizer_tokenChip_defineMorphemes%' }),
      );

      expect(defaultAllowed).toBe(true);
      expect(focusSpy).not.toHaveBeenCalled();
    });

    it('does not reopen the popover when showMorphology is toggled off and back on', async () => {
      const { rerender } = render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );
      await userEvent.click(
        screen.getByRole('button', { name: '%interlinearizer_tokenChip_defineMorphemes%' }),
      );
      expect(screen.getByTestId('morpheme-popover')).toBeInTheDocument();
      // Toggling morphology off unmounts the popover tree; the open state must not survive and
      // resurrect the popover when morphology comes back.
      rerender(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology={false} />
        </MockAnalysisProvider>,
      );
      rerender(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );
      expect(screen.queryByTestId('morpheme-popover')).not.toBeInTheDocument();
    });

    it('closes the popover when the chip becomes disabled', async () => {
      const { rerender } = render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );
      await userEvent.click(
        screen.getByRole('button', { name: '%interlinearizer_tokenChip_defineMorphemes%' }),
      );
      expect(screen.getByTestId('morpheme-popover')).toBeInTheDocument();
      // The popover content renders on `popoverOpen` alone, not gated on `disabled`; a chip whose
      // popover is open while it transitions to disabled would otherwise stay editable.
      rerender(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology disabled />
        </MockAnalysisProvider>,
      );
      expect(screen.queryByTestId('morpheme-popover')).not.toBeInTheDocument();
    });

    it('closes the popover via onClose', async () => {
      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );
      await userEvent.click(
        screen.getByRole('button', { name: '%interlinearizer_tokenChip_defineMorphemes%' }),
      );
      expect(screen.getByTestId('morpheme-popover')).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'mock-close' }));
      expect(screen.queryByTestId('morpheme-popover')).not.toBeInTheDocument();
    });
  });
});

describe('TokenChip linked to a lexicon sense', () => {
  const SENSES = { 's-1': { gloss: { und: 'greet' } } };

  beforeEach(() => {
    setMockAnalysisReadOnly(false);
    jest.spyOn(AnalysisStore, 'useGlossSenseRef').mockReturnValue(testSenseRef('s-1'));
  });

  it('fills the gloss field from the sense where the token stores no gloss', async () => {
    const { ui } = withLexicon(
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} />
      </MockAnalysisProvider>,
      SENSES,
    );
    render(ui);

    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('greet'));
  });

  it('keeps text typed before the sense arrives', async () => {
    let arrive: (sense: ResolvedSense) => void = () => {};
    const registry = createLexiconRegistry([
      {
        ...nullLexiconResolver,
        authorities: [TEST_LEXICON_AUTHORITY],
        resolveSense: () =>
          new Promise<ResolvedSense>((resolve) => {
            arrive = resolve;
          }),
      },
    ]);
    render(
      <LexiconSensesProvider registry={registry}>
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} />
        </MockAnalysisProvider>
      </LexiconSensesProvider>,
    );
    await userEvent.type(screen.getByRole('textbox'), 'river');

    await act(async () => arrive({ gloss: { und: 'greet' } }));

    expect(screen.getByRole('textbox')).toHaveValue('river');
  });

  it('writes nothing on blur when the sense gloss is left as shown', async () => {
    const onGlossChange = jest.fn();
    const { ui } = withLexicon(
      <MockAnalysisProvider analysisLanguage="und" onGlossChange={onGlossChange}>
        <TokenChip {...requiredProps()} />
      </MockAnalysisProvider>,
      SENSES,
    );
    render(ui);
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('greet'));

    await userEvent.click(screen.getByRole('textbox'));
    await userEvent.tab();

    expect(onGlossChange).not.toHaveBeenCalled();
  });

  it('writes nothing when the sense gloss is emptied, and shows it again on blur', async () => {
    const onGlossChange = jest.fn();
    const { ui } = withLexicon(
      <MockAnalysisProvider analysisLanguage="und" onGlossChange={onGlossChange}>
        <TokenChip {...requiredProps()} />
      </MockAnalysisProvider>,
      SENSES,
    );
    render(ui);
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('greet'));

    await userEvent.clear(screen.getByRole('textbox'));
    await userEvent.tab();

    expect(onGlossChange).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox')).toHaveValue('greet');
  });

  it("shows an unapproved record's sense gloss where the record stores none", async () => {
    setMockAnalysisReadOnly(true);
    jest.spyOn(AnalysisStore, 'useUnapprovedTokenAnalysis').mockReturnValue({
      ...FIXTURE_STAMPS,
      id: 'ta-2',
      surfaceText: 'hello',
      glossSenseRef: testSenseRef('s-1'),
    });
    const { ui } = withLexicon(
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} />
      </MockAnalysisProvider>,
      SENSES,
    );
    render(ui);

    await waitFor(() => expect(screen.getByTestId('readonly-gloss')).toHaveTextContent('greet'));
  });
});

describe('TokenChip read-only', () => {
  beforeEach(() => {
    setMockAnalysisReadOnly(false);
  });

  const APPROVED_ANALYSIS = {
    ...emptyAnalysis(),
    tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'hello', gloss: { und: 'in' } }],
    tokenAnalysisLinks: [
      {
        id: 'tl-1',
        ...FIXTURE_STAMPS,
        analysisId: 'ta-1',
        status: 'approved',
        token: { tokenRef: 'GEN 1:1:0', surfaceText: 'hello' },
      } satisfies {
        id: string;
        analysisId: string;
        createdAt: string;
        updatedAt: string;
        status: AssignmentStatus;
        token: TokenSnapshot;
      },
    ],
  };

  it('renders the committed gloss as plain text instead of an input', () => {
    setMockAnalysisReadOnly(true);
    render(
      <MockAnalysisProvider initialAnalysis={APPROVED_ANALYSIS} analysisLanguage="und">
        <TokenChip {...requiredProps()} />
      </MockAnalysisProvider>,
    );

    expect(screen.getByTestId('readonly-gloss')).toHaveTextContent('in');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  // jsdom does no layout, so this asserts the class that holds the line rather than its height.
  it('keeps a line of height for a token with no gloss', () => {
    setMockAnalysisReadOnly(true);
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} />
      </MockAnalysisProvider>,
    );

    expect(screen.getByTestId('readonly-gloss')).toHaveClass('tw:min-h-lh');
  });

  it("flows a read-only gloss by the gloss's own script, not the source text's direction", () => {
    setMockAnalysisReadOnly(true);
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} />
      </MockAnalysisProvider>,
    );

    expect(screen.getByTestId('readonly-gloss')).toHaveAttribute('dir', 'auto');
  });

  it('renders an approved gloss in the approved color', () => {
    setMockAnalysisReadOnly(true);
    render(
      <MockAnalysisProvider initialAnalysis={APPROVED_ANALYSIS} analysisLanguage="und">
        <TokenChip {...requiredProps()} />
      </MockAnalysisProvider>,
    );

    expect(screen.getByTestId('readonly-gloss')).toHaveClass(STATUS_TEXT_COLOR_CLASS.approved);
  });

  describe('with an unapproved record', () => {
    const UNAPPROVED = {
      ...FIXTURE_STAMPS,
      id: 'ta-2',
      surfaceText: 'hello',
      gloss: { und: 'greeting' },
      morphemes: [
        { id: 'm-1', form: 'hel', writingSystem: 'und' },
        { id: 'm-2', form: 'lo', writingSystem: 'und' },
      ],
    };

    beforeEach(() => {
      setMockAnalysisReadOnly(true);
      jest.spyOn(AnalysisStore, 'useUnapprovedTokenAnalysis').mockReturnValue(UNAPPROVED);
    });

    it("renders the record's gloss", () => {
      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} />
        </MockAnalysisProvider>,
      );

      expect(screen.getByTestId('readonly-gloss')).toHaveTextContent('greeting');
    });

    it('renders the gloss in the suggested color', () => {
      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} />
        </MockAnalysisProvider>,
      );

      expect(screen.getByTestId('readonly-gloss')).toHaveClass(STATUS_TEXT_COLOR_CLASS.suggested);
    });

    it('renders nothing for a record with no gloss in the analysis language', () => {
      render(
        <MockAnalysisProvider analysisLanguage="fr">
          <TokenChip {...requiredProps()} />
        </MockAnalysisProvider>,
      );

      expect(screen.getByTestId('readonly-gloss')).toBeEmptyDOMElement();
    });

    it("shows the record's breakdown", () => {
      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );

      expect(screen.getByTestId('morpheme-box')).toHaveAttribute('data-forms', 'hel lo');
    });

    it('marks the breakdown unapproved', () => {
      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );

      expect(screen.getByTestId('morpheme-box')).toHaveAttribute('data-unapproved', 'true');
    });

    it('keeps the unanalyzed slot for a record with no breakdown', () => {
      jest
        .spyOn(AnalysisStore, 'useUnapprovedTokenAnalysis')
        .mockReturnValue({ ...UNAPPROVED, morphemes: undefined });
      render(
        <MockAnalysisProvider analysisLanguage="und">
          <TokenChip {...requiredProps()} showMorphology />
        </MockAnalysisProvider>,
      );

      expect(screen.getByTestId('readonly-morphology-slot-spacer')).toBeInTheDocument();
    });
  });

  it('hides the morphology editing affordances for an unanalyzed token', () => {
    setMockAnalysisReadOnly(true);
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} showMorphology />
      </MockAnalysisProvider>,
    );

    expect(screen.queryByTestId('morpheme-box')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '%interlinearizer_tokenChip_defineMorphemes%' }),
    ).not.toBeInTheDocument();
  });

  // jsdom does no layout, so the two slot-structure tests below assert the markup that keeps an
  // unanalyzed token's gloss on its analyzed neighbors' line rather than the height itself.
  it('keeps a slot of the shared box metrics for an unanalyzed token', () => {
    setMockAnalysisReadOnly(true);
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} showMorphology />
      </MockAnalysisProvider>,
    );

    expect(screen.getByTestId('readonly-morphology-slot-spacer').parentElement).toHaveClass(
      'tw:morphology-slot',
    );
  });

  it('hides the unanalyzed token slot from assistive tech', () => {
    setMockAnalysisReadOnly(true);
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} showMorphology />
      </MockAnalysisProvider>,
    );

    expect(screen.getByTestId('readonly-morphology-slot-spacer').parentElement).toHaveAttribute(
      'aria-hidden',
      'true',
    );
  });

  it('omits the unanalyzed token slot when showMorphology is off', () => {
    setMockAnalysisReadOnly(true);
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} showMorphology={false} />
      </MockAnalysisProvider>,
    );

    expect(screen.queryByTestId('readonly-morphology-slot-spacer')).not.toBeInTheDocument();
  });

  it('keeps an open editor for an unanalyzed token, locked, when the view turns read-only', async () => {
    // Fresh props on each render, so the memoized chip re-renders and reads the read-only mock.
    const tree = () => (
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} showMorphology />
      </MockAnalysisProvider>
    );
    const { rerender } = render(tree());
    await userEvent.click(
      screen.getByRole('button', { name: '%interlinearizer_tokenChip_defineMorphemes%' }),
    );
    const editor = screen.getByTestId('morpheme-popover');

    setMockAnalysisReadOnly(true);
    rerender(tree());

    expect(screen.getByTestId('morpheme-popover')).toBe(editor);
    expect(editor).toHaveAttribute('data-locked', 'true');
  });

  it('locks an open editor for an existing breakdown when the view turns read-only', async () => {
    jest
      .spyOn(AnalysisStore, 'useMorphemes')
      .mockReturnValue([{ id: 'm-1', form: 'hel', writingSystem: 'und' }]);
    const tree = () => (
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} showMorphology />
      </MockAnalysisProvider>
    );
    const { rerender } = render(tree());
    await userEvent.click(screen.getByRole('button', { name: 'mock-edit-breakdown' }));
    const editor = screen.getByTestId('morpheme-popover');

    setMockAnalysisReadOnly(true);
    rerender(tree());

    expect(screen.getByTestId('morpheme-popover')).toBe(editor);
    expect(editor).toHaveAttribute('data-locked', 'true');
  });

  it('closes a locked editor when new text replaces the word under its ref', async () => {
    const tree = (surfaceText: string) => (
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip
          {...requiredProps()}
          token={makeWordToken('GEN 1:1:0', surfaceText)}
          showMorphology
        />
      </MockAnalysisProvider>
    );
    const { rerender } = render(tree('hello'));
    await userEvent.click(
      screen.getByRole('button', { name: '%interlinearizer_tokenChip_defineMorphemes%' }),
    );
    setMockAnalysisReadOnly(true);
    rerender(tree('hello'));

    rerender(tree('jello'));

    expect(screen.queryByTestId('morpheme-popover')).not.toBeInTheDocument();
  });

  it('keeps a locked editor open while the word under its ref is unchanged', async () => {
    const tree = () => (
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip
          {...requiredProps()}
          token={makeWordToken('GEN 1:1:0', 'hello')}
          showMorphology
        />
      </MockAnalysisProvider>
    );
    const { rerender } = render(tree());
    await userEvent.click(
      screen.getByRole('button', { name: '%interlinearizer_tokenChip_defineMorphemes%' }),
    );
    const editor = screen.getByTestId('morpheme-popover');
    setMockAnalysisReadOnly(true);
    rerender(tree());

    // A fresh token object with the same word, as a refreshed page delivers.
    rerender(tree());

    expect(screen.getByTestId('morpheme-popover')).toBe(editor);
  });

  it('shows the inert slot again once a locked editor closes', async () => {
    const tree = () => (
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} showMorphology />
      </MockAnalysisProvider>
    );
    const { rerender } = render(tree());
    await userEvent.click(
      screen.getByRole('button', { name: '%interlinearizer_tokenChip_defineMorphemes%' }),
    );
    setMockAnalysisReadOnly(true);
    rerender(tree());

    await userEvent.click(screen.getByRole('button', { name: 'mock-close' }));

    expect(screen.getByTestId('readonly-morphology-slot-spacer')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '%interlinearizer_tokenChip_defineMorphemes%' }),
    ).not.toBeInTheDocument();
  });

  it('omits the unanalyzed token slot when the token has morphemes', () => {
    setMockAnalysisReadOnly(true);
    jest
      .spyOn(AnalysisStore, 'useMorphemes')
      .mockReturnValue([{ id: 'm-1', form: 'hel', writingSystem: 'und' }]);
    render(
      <MockAnalysisProvider analysisLanguage="und">
        <TokenChip {...requiredProps()} showMorphology />
      </MockAnalysisProvider>,
    );

    expect(screen.queryByTestId('readonly-morphology-slot-spacer')).not.toBeInTheDocument();
  });
});
