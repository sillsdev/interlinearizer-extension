/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import type { PhraseAnalysisLink, SenseRef, Token } from 'interlinearizer';
import {
  createFocusStore,
  FocusStoreProvider,
  type FocusActions,
} from '../../components/FocusStore';
import { PhraseBox } from '../../components/PhraseBox';
import {
  PhraseStripProvider,
  type PhraseStripContextValue,
} from '../../components/PhraseStripContext';
import {
  FIXTURE_STAMPS,
  makePhraseStripContext,
  makePunctToken,
  makeWordToken,
  withSplitPhrase,
} from '../test-helpers';
import {
  EmptyAnalysisProvider,
  mockKeyAsValueLocalizedStrings,
  testSenseRef,
  withLexicon,
  withTooltipProvider,
} from './test-helpers';

/** Stable mock fns for AnalysisStore hooks. */
const mockUseGloss = jest.fn<string, [string]>().mockReturnValue('');
const mockUseGlossDispatch = jest.fn().mockReturnValue(jest.fn());
const mockUsePhraseLinkForToken = jest.fn().mockReturnValue(undefined);
const mockUsePhraseDispatch = jest.fn().mockReturnValue(
  withSplitPhrase({
    createPhrase: jest.fn(),
    updatePhrase: jest.fn(),
    deletePhrase: jest.fn(),
  }),
);
const mockUsePhraseGloss = jest.fn<string, [string]>().mockReturnValue('');
const mockUsePhraseGlossDispatch = jest.fn().mockReturnValue(jest.fn());
const mockUsePhraseSenseRef = jest.fn<SenseRef | undefined, [string]>();

/** What the mocked useAnalysisReadOnly returns; module state, reset by the afterEach below. */
const mockAnalysisReadOnly = { value: false };

afterEach(() => {
  mockAnalysisReadOnly.value = false;
});

jest.mock('../../components/AnalysisStore', () => ({
  __esModule: true,
  useAnalysisReadOnly: () => mockAnalysisReadOnly.value,
  /** Pass-through SessionAnalysisProvider stub. */
  SessionAnalysisProvider({ children }: Readonly<{ children: import('react').ReactNode }>) {
    return children;
  },
  useGloss: (...args: Parameters<typeof mockUseGloss>) => mockUseGloss(...args),
  useGlossDispatch: () => mockUseGlossDispatch(),
  usePhraseLinkForToken: (...args: Parameters<typeof mockUsePhraseLinkForToken>) =>
    mockUsePhraseLinkForToken(...args),
  usePhraseDispatch: () => mockUsePhraseDispatch(),
  usePhraseGloss: (...args: Parameters<typeof mockUsePhraseGloss>) => mockUsePhraseGloss(...args),
  usePhraseGlossDispatch: () => mockUsePhraseGlossDispatch(),
  usePhraseSenseRef: (...args: Parameters<typeof mockUsePhraseSenseRef>) =>
    mockUsePhraseSenseRef(...args),
  useAnalysisLanguage: () => 'en',
  useReportGlossEditing: () => {},
}));

jest.mock('../../components/TokenChip', () => {
  /**
   * Minimal TokenChip stub that renders the token's surface text, a controlled gloss input, and an
   * optional remove button. Lets PhraseBox tests verify gloss-forwarding, focus callbacks, and
   * token-removal interactions without pulling in the real TokenChip implementation.
   */
  function MockTokenChip({
    onFocus,
    token,
    isSplitFree,
    onRemove,
    showMorphology,
  }: Readonly<{
    onFocus?: (tokenRef: string) => void;
    token: Token;
    isSplitFree?: boolean;
    onRemove?: () => void;
    showMorphology?: boolean;
  }>) {
    const gloss = mockUseGloss(token.ref);
    const dispatch = mockUseGlossDispatch();
    return (
      <span
        data-testid={`token-${token.ref}`}
        data-split-free={isSplitFree ? 'true' : 'false'}
        data-show-morphology={showMorphology ? 'true' : 'false'}
      >
        {token.surfaceText}
        {showMorphology && (
          <input
            aria-label={`Gloss for morpheme ${token.surfaceText}`}
            data-morpheme-gloss="true"
          />
        )}
        <input
          aria-label={`Gloss for ${token.surfaceText}`}
          onChange={(e) => dispatch(token.ref, token.surfaceText, e.target.value)}
          onFocus={() => onFocus?.(token.ref)}
          value={gloss}
        />
        {onRemove && (
          <button aria-label={`Remove ${token.surfaceText}`} onClick={onRemove} type="button">
            ×
          </button>
        )}
      </span>
    );
  }
  /** Minimal InertTokenChip stub rendering the token's surface text. */
  function MockInertTokenChip({ token }: Readonly<{ token: Token }>) {
    return <span data-testid={`inert-${token.ref}`}>{token.surfaceText}</span>;
  }
  return { __esModule: true, default: MockTokenChip, InertTokenChip: MockInertTokenChip };
});

jest.mock('../../components/modals/UnlinkPhraseConfirm', () => ({
  __esModule: true,
  /** Minimal UnlinkPhraseConfirm stub that renders confirm/cancel buttons. */
  default: ({
    setPhraseMode,
  }: Readonly<{ phraseId: string; setPhraseMode: (m: unknown) => void }>) => (
    <div data-testid="unlink-confirm">
      <button
        data-testid="unlink-confirm-yes"
        onClick={() => setPhraseMode({ kind: 'view' })}
        type="button"
      >
        Unlink
      </button>
      <button
        data-testid="unlink-confirm-cancel"
        onClick={() => setPhraseMode({ kind: 'view' })}
        type="button"
      >
        Cancel
      </button>
    </div>
  ),
}));

const TEST_TOKEN = makeWordToken('token-1', 'Hello');

const TEST_TOKEN_2 = makeWordToken('token-2', 'World', 6);

/** Punctuation token rendered between the two word tokens of a phrase. */
const TEST_PUNCT: Token = makePunctToken('punct-1', ',', 5);

/**
 * An approved phrase link fixture. Includes TEST_TOKEN so `usePhraseLinkForToken` returns this link
 * when mocked.
 */
const TEST_PHRASE_LINK: PhraseAnalysisLink = {
  ...FIXTURE_STAMPS,
  id: 'phrase-1',
  analysisId: 'phrase-1',
  status: 'approved',
  tokens: [
    { tokenRef: 'token-1', surfaceText: 'Hello' },
    { tokenRef: 'token-2', surfaceText: 'World' },
  ],
};

/** Props shape for a PhraseBox render. */
type PhraseBoxTestProps = {
  isFocused: boolean;
  groupKey: string;
  onFocusPhrase: (groupKey: string, tokenRef?: string) => void;
  tokens: (Token & { type: 'word' })[];
  phraseLink: undefined;
};

/**
 * Minimal required props for PhraseBox. Spread into render calls so tests only need to override
 * what they actually care about.
 */
function requiredProps(): PhraseBoxTestProps {
  return {
    isFocused: false,
    groupKey: 'test-group',
    onFocusPhrase: jest.fn(),
    tokens: [TEST_TOKEN],
    phraseLink: undefined,
  };
}

/** Focus write paths that do nothing, because `PhraseBox` only reads the focus. */
const INERT_FOCUS_ACTIONS: FocusActions = { focusToken: () => {}, selectSegment: () => {} };

/**
 * Renders a `PhraseBox` wrapped in the analysis store, focus, and strip-context providers.
 *
 * @param ui - The `PhraseBox` element to render.
 * @param context - Overrides for the strip-wide state that the box reads from the strip context.
 * @param focusedTokenRef - The token the focus store holds; none when omitted.
 */
function renderBox(
  ui: ReactElement,
  context?: Partial<PhraseStripContextValue>,
  focusedTokenRef?: string,
) {
  return render(
    <EmptyAnalysisProvider>
      <FocusStoreProvider store={createFocusStore(focusedTokenRef)} actions={INERT_FOCUS_ACTIONS}>
        <PhraseStripProvider value={makePhraseStripContext(context ?? {})}>
          {withTooltipProvider(ui)}
        </PhraseStripProvider>
      </FocusStoreProvider>
    </EmptyAnalysisProvider>,
  );
}

describe('PhraseBox', () => {
  beforeEach(() => {
    // Key-as-value localization so the gloss placeholder resolves.
    mockKeyAsValueLocalizedStrings();
    mockUseGloss.mockReturnValue('');
    mockUseGlossDispatch.mockReturnValue(jest.fn());
    mockUsePhraseGloss.mockReturnValue('');
    mockUsePhraseGlossDispatch.mockReturnValue(jest.fn());
    mockUsePhraseLinkForToken.mockReturnValue(undefined);
    mockUsePhraseDispatch.mockReturnValue(
      withSplitPhrase({
        createPhrase: jest.fn(),
        updatePhrase: jest.fn(),
        deletePhrase: jest.fn(),
      }),
    );
  });

  it('renders the box as a non-label div so clicks are not forwarded to the first labelable control', () => {
    renderBox(<PhraseBox {...requiredProps()} />);

    const phraseBox = document.querySelector('[data-phrase-box="true"]');
    expect(phraseBox?.tagName).toBe('DIV');
  });

  it('renders one TokenChip per token in the tokens array', () => {
    renderBox(<PhraseBox {...requiredProps()} tokens={[TEST_TOKEN, TEST_TOKEN_2]} />);

    expect(screen.getByTestId('token-token-1')).toBeInTheDocument();
    expect(screen.getByTestId('token-token-2')).toBeInTheDocument();
  });

  it('clicking the outer container focuses the first gloss input', async () => {
    renderBox(<PhraseBox {...requiredProps()} tokens={[TEST_TOKEN, TEST_TOKEN_2]} />);

    const phraseBox = document.querySelector('[data-phrase-box="true"]');
    await userEvent.click(phraseBox ?? document.body);

    expect(screen.getByRole('textbox', { name: 'Gloss for Hello' })).toHaveFocus();
  });

  it("clicking the outer container focuses and reports only the focused token's gloss input when it is in the box", async () => {
    const user = userEvent.setup();
    const onFocusPhrase = jest.fn();
    renderBox(
      <PhraseBox
        {...requiredProps()}
        onFocusPhrase={onFocusPhrase}
        tokens={[TEST_TOKEN, TEST_TOKEN_2]}
      />,
      undefined,
      TEST_TOKEN_2.ref,
    );

    const phraseBox = document.querySelector('[data-phrase-box="true"]');
    if (!(phraseBox instanceof HTMLElement)) throw new Error('Expected the phrase box');
    await user.click(phraseBox);

    expect(screen.getByRole('textbox', { name: 'Gloss for World' })).toHaveFocus();
    expect(onFocusPhrase).toHaveBeenCalledTimes(1);
    expect(onFocusPhrase).toHaveBeenCalledWith('test-group', TEST_TOKEN_2.ref);
  });

  it("Enter on the box container focuses the focused token's gloss input when it is in the box", async () => {
    const user = userEvent.setup();
    renderBox(
      <PhraseBox {...requiredProps()} tokens={[TEST_TOKEN, TEST_TOKEN_2]} />,
      undefined,
      TEST_TOKEN_2.ref,
    );

    const box = document.querySelector('[data-phrase-box="true"]');
    if (!(box instanceof HTMLElement)) throw new Error('Expected the phrase box');
    box.focus();
    await user.keyboard('{Enter}');

    expect(screen.getByRole('textbox', { name: 'Gloss for World' })).toHaveFocus();
  });

  it('forwards box-click focus with preventScroll so the list never realigns under the click', async () => {
    const focusSpy = jest.spyOn(HTMLElement.prototype, 'focus');
    renderBox(<PhraseBox {...requiredProps()} tokens={[TEST_TOKEN, TEST_TOKEN_2]} />);

    const phraseBox = document.querySelector('[data-phrase-box="true"]');
    await userEvent.click(phraseBox ?? document.body);

    // The box is already on screen; the browser's default scroll-focused-input-into-view would
    // realign the segment list, so the forwarded focus opts out of scrolling.
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
  });

  it('clicking a nested non-chip element inside the box also focuses the first gloss input', async () => {
    const onFocusPhrase = jest.fn();
    renderBox(
      <PhraseBox
        {...requiredProps()}
        onFocusPhrase={onFocusPhrase}
        tokens={[TEST_TOKEN, TEST_TOKEN_2]}
      />,
    );

    // The token-row wrapper span is a descendant of the box, not the container itself. A click on it
    // must still focus the phrase (forwarding to the first gloss input, which fires onFocusPhrase)
    // rather than falling through to the segment background.
    const tokenRow = document.querySelector('[data-phrase-box="true"] .tw\\:phrase-token-row');
    if (!tokenRow) throw new Error('Expected a nested token-row span inside the phrase box');
    await userEvent.click(tokenRow);

    expect(screen.getByRole('textbox', { name: 'Gloss for Hello' })).toHaveFocus();
    expect(onFocusPhrase).toHaveBeenCalledTimes(1);
    expect(onFocusPhrase).toHaveBeenCalledWith('test-group', 'token-1');
  });

  it('clicking the box with morphology shown focuses the token gloss input, not the preceding morpheme gloss input', async () => {
    const onFocusPhrase = jest.fn();
    renderBox(
      <PhraseBox
        {...requiredProps()}
        onFocusPhrase={onFocusPhrase}
        tokens={[TEST_TOKEN, TEST_TOKEN_2]}
      />,
      { showMorphology: true },
    );

    const phraseBox = document.querySelector('[data-phrase-box="true"]');
    await userEvent.click(phraseBox ?? document.body);

    // Morpheme gloss inputs precede the token gloss input in DOM order; the box-click handler skips
    // them, so only the token gloss input fires onFocus → onFocusPhrase.
    expect(screen.getByRole('textbox', { name: 'Gloss for Hello' })).toHaveFocus();
    expect(onFocusPhrase).toHaveBeenCalledTimes(1);
    expect(onFocusPhrase).toHaveBeenCalledWith('test-group', 'token-1');
  });

  it('Enter on the box container with morphology shown focuses the token gloss input, not the morpheme gloss input', async () => {
    renderBox(<PhraseBox {...requiredProps()} />, { showMorphology: true });

    const box = document.querySelector('[data-phrase-box="true"]');
    expect(box).not.toBeNull();
    if (box instanceof HTMLElement) box.focus();
    await userEvent.keyboard('{Enter}');

    expect(screen.getByRole('textbox', { name: 'Gloss for Hello' })).toHaveFocus();
    expect(screen.getByRole('textbox', { name: 'Gloss for morpheme Hello' })).not.toHaveFocus();
  });

  it('applies focused border and background when isFocused is true', () => {
    renderBox(<PhraseBox {...requiredProps()} isFocused />);

    const phraseBox = document.querySelector('[data-phrase-box="true"]');
    expect(phraseBox).toHaveAttribute('data-focus-state', 'focused');
    expect(phraseBox).toHaveClass('tw:phrase-focused');
  });

  it('applies default border and background when isFocused is false', () => {
    renderBox(<PhraseBox {...requiredProps()} isFocused={false} />);

    const phraseBox = document.querySelector('[data-phrase-box="true"]');
    expect(phraseBox).toHaveAttribute('data-focus-state', 'default');
    expect(phraseBox).toHaveClass('tw:phrase-dimmed');
  });

  it('applies the candidate outline when isCandidate is true', () => {
    renderBox(<PhraseBox {...requiredProps()} isCandidate />);

    const phraseBox = document.querySelector('[data-phrase-box="true"]');
    expect(phraseBox).toHaveClass('tw:phrase-candidate');
  });

  it('gives the candidate outline precedence over the focused style', () => {
    renderBox(<PhraseBox {...requiredProps()} isCandidate isFocused />);

    // While an operation preview is hovered, what it affects matters more than what is focused.
    const phraseBox = document.querySelector('[data-phrase-box="true"]');
    expect(phraseBox).toHaveClass('tw:phrase-candidate');
    expect(phraseBox).not.toHaveClass('tw:phrase-focused');
  });

  it('reddens only the chips whose refs are in splitFreeTokenRefs, leaving the box border neutral', () => {
    renderBox(
      <PhraseBox
        {...requiredProps()}
        tokens={[TEST_TOKEN, TEST_TOKEN_2]}
        splitFreeTokenRefs={new Set(['token-2'])}
      />,
    );

    // Only one token would become free, so the box border stays neutral and just that chip is flagged.
    const phraseBox = document.querySelector('[data-phrase-box="true"]');
    expect(phraseBox).not.toHaveClass('tw:phrase-destructive');
    expect(screen.getByTestId('token-token-1')).toHaveAttribute('data-split-free', 'false');
    expect(screen.getByTestId('token-token-2')).toHaveAttribute('data-split-free', 'true');
  });

  it('reddens both chips (not the box) for a multi-token box where every token would become free', () => {
    renderBox(
      <PhraseBox
        {...requiredProps()}
        tokens={[TEST_TOKEN, TEST_TOKEN_2]}
        splitFreeTokenRefs={new Set(['token-1', 'token-2'])}
      />,
    );

    // A 2-token phrase splits into two free tokens, each flagged on its own chip, never as a
    // whole-box border.
    const phraseBox = document.querySelector('[data-phrase-box="true"]');
    expect(phraseBox).not.toHaveClass('tw:phrase-destructive');
    expect(screen.getByTestId('token-token-1')).toHaveAttribute('data-split-free', 'true');
    expect(screen.getByTestId('token-token-2')).toHaveAttribute('data-split-free', 'true');
  });

  it('reddens the whole box (not the chip) for a lone single-token fragment that would become free', () => {
    renderBox(
      <PhraseBox
        {...requiredProps()}
        tokens={[TEST_TOKEN]}
        splitFreeTokenRefs={new Set(['token-1'])}
      />,
    );

    // A single-token fragment reddens at the box level; per-chip flagging is suppressed so the
    // border isn't drawn twice.
    const phraseBox = document.querySelector('[data-phrase-box="true"]');
    expect(phraseBox).toHaveClass('tw:phrase-destructive');
    expect(screen.getByTestId('token-token-1')).toHaveAttribute('data-split-free', 'false');
  });

  it('phrase box does not override cursor on gap areas', () => {
    renderBox(<PhraseBox {...requiredProps()} isFocused />);

    const phraseBox = document.querySelector('[data-phrase-box="true"]');
    expect(phraseBox).not.toHaveClass('tw:cursor-text');
  });

  it('renders tokens in the order they appear in the tokens array', () => {
    renderBox(<PhraseBox {...requiredProps()} tokens={[TEST_TOKEN, TEST_TOKEN_2]} />);

    const tokens = document.querySelectorAll('[data-testid^="token-"]');
    expect(tokens[0]).toHaveAttribute('data-testid', 'token-token-1');
    expect(tokens[1]).toHaveAttribute('data-testid', 'token-token-2');
  });

  it('passes the gloss for each token from the store', () => {
    mockUseGloss.mockImplementation((ref) => (ref === 'token-1' ? 'hello' : 'world'));
    renderBox(<PhraseBox {...requiredProps()} tokens={[TEST_TOKEN, TEST_TOKEN_2]} />);

    expect(screen.getByRole('textbox', { name: 'Gloss for Hello' })).toHaveValue('hello');
    expect(screen.getByRole('textbox', { name: 'Gloss for World' })).toHaveValue('world');
  });

  it('shows an empty string when the token id is absent from the store', () => {
    renderBox(<PhraseBox {...requiredProps()} />);

    expect(screen.getByRole('textbox', { name: 'Gloss for Hello' })).toHaveValue('');
  });

  it('updates the store when a gloss input changes', async () => {
    const spy = jest.fn();
    mockUseGlossDispatch.mockReturnValue(spy);
    renderBox(<PhraseBox {...requiredProps()} />);

    await userEvent.type(screen.getByRole('textbox', { name: 'Gloss for Hello' }), 'hi');

    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy).toHaveBeenNthCalledWith(1, 'token-1', 'Hello', 'h');
    expect(spy).toHaveBeenNthCalledWith(2, 'token-1', 'Hello', 'i');
  });

  it("calls onFocusPhrase with groupKey and the token's ref when a token's gloss input receives focus", async () => {
    const handleFocus = jest.fn();
    renderBox(
      <PhraseBox
        {...requiredProps()}
        groupKey="my-group"
        onFocusPhrase={handleFocus}
        tokens={[TEST_TOKEN, TEST_TOKEN_2]}
      />,
    );

    await userEvent.click(screen.getByRole('textbox', { name: 'Gloss for World' }));

    expect(handleFocus).toHaveBeenCalledTimes(1);
    expect(handleFocus).toHaveBeenCalledWith('my-group', 'token-2');
  });

  it('calls onFocusPhrase with groupKey alone when the phrase gloss input receives focus', async () => {
    const handleFocus = jest.fn();
    renderBox(
      <PhraseBox
        {...requiredProps()}
        groupKey="my-group"
        onFocusPhrase={handleFocus}
        phraseLink={TEST_PHRASE_LINK}
      />,
    );

    await userEvent.click(screen.getByTestId('phrase-gloss-input'));

    expect(handleFocus).toHaveBeenCalledTimes(1);
    expect(handleFocus).toHaveBeenCalledWith('my-group');
  });

  it('hides phrase gloss input when showGlossInput is false', () => {
    mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
    renderBox(
      <PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} showGlossInput={false} />,
    );

    expect(screen.queryByTestId('phrase-gloss-input')).not.toBeInTheDocument();
  });

  it('shows phrase gloss input when showGlossInput is true (default)', () => {
    mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
    renderBox(<PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} />);

    expect(screen.getByTestId('phrase-gloss-input')).toBeInTheDocument();
  });

  it("flows the phrase gloss by its own script, not the source text's direction", () => {
    mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
    renderBox(<PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} />);

    expect(screen.getByTestId('phrase-gloss-input')).toHaveAttribute('dir', 'auto');
  });

  it('shows edit and unlink buttons when phraseLink is set and mode is view', () => {
    mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
    renderBox(<PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} />);

    expect(screen.getByTestId('edit-phrase-btn')).toBeInTheDocument();
    expect(screen.getByTestId('unlink-phrase-btn')).toBeInTheDocument();
  });

  it('does not show edit/unlink buttons when phraseLink is undefined', () => {
    renderBox(<PhraseBox {...requiredProps()} phraseLink={undefined} />);

    expect(screen.queryByTestId('edit-phrase-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('unlink-phrase-btn')).not.toBeInTheDocument();
  });

  it('names the edit and unlink actions on hover', () => {
    // The tooltip text rides the Tooltip component; the mock projects it onto the trigger as `title`.
    mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
    renderBox(<PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} />, {
      phraseEditLabel: 'Edit phrase',
      phraseUnlinkLabel: 'Unlink phrase',
    });

    expect(screen.getByTestId('edit-phrase-btn')).toHaveAttribute('title', 'Edit phrase');
    expect(screen.getByTestId('unlink-phrase-btn')).toHaveAttribute('title', 'Unlink phrase');
  });

  it('clicking edit sets phraseMode to edit for this phrase', async () => {
    mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
    const setPhraseMode = jest.fn();
    renderBox(<PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} />, {
      setPhraseMode,
    });

    await userEvent.click(screen.getByTestId('edit-phrase-btn'));

    expect(setPhraseMode).toHaveBeenCalledWith({
      kind: 'edit',
      phraseId: 'phrase-1',
      originalTokens: TEST_PHRASE_LINK.tokens,
    });
  });

  it('clicking unlink sets phraseMode to confirm-unlink', async () => {
    mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
    const setPhraseMode = jest.fn();
    renderBox(<PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} />, {
      setPhraseMode,
    });

    await userEvent.click(screen.getByTestId('unlink-phrase-btn'));

    expect(setPhraseMode).toHaveBeenCalledWith({ kind: 'confirm-unlink', phraseId: 'phrase-1' });
  });

  it('renders punctuation between tokens in view mode', () => {
    renderBox(
      <PhraseBox
        {...requiredProps()}
        tokens={[TEST_TOKEN, TEST_TOKEN_2]}
        punctuationBetween={[[TEST_PUNCT]]}
      />,
    );

    expect(screen.getByText(',')).toBeInTheDocument();
  });

  it('renders punctuation between tokens in edit-target mode', () => {
    mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
    renderBox(
      <PhraseBox
        {...requiredProps()}
        phraseLink={TEST_PHRASE_LINK}
        tokens={[TEST_TOKEN, TEST_TOKEN_2]}
        punctuationBetween={[[TEST_PUNCT]]}
      />,
      {
        phraseMode: { kind: 'edit', phraseId: 'phrase-1', originalTokens: TEST_PHRASE_LINK.tokens },
      },
    );

    expect(screen.getByTestId('inert-punct-1')).toBeInTheDocument();
  });

  it('names the removal on hover over a chip of the phrase being edited', () => {
    mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
    renderBox(
      <PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} tokens={[TEST_TOKEN]} />,
      {
        phraseMode: { kind: 'edit', phraseId: 'phrase-1', originalTokens: TEST_PHRASE_LINK.tokens },
        removeTokenFromPhraseTemplate: 'Remove {token} from phrase',
      },
    );

    expect(screen.getByRole('button', { name: 'Remove Hello from phrase' })).toHaveAttribute(
      'title',
      'Remove Hello from phrase',
    );
  });

  it('names the addition on hover over a free token during edit mode', () => {
    renderBox(<PhraseBox {...requiredProps()} tokens={[TEST_TOKEN]} />, {
      // Edit mode is active for a different phrase, so this free box is one the edit can absorb.
      phraseMode: { kind: 'edit', phraseId: 'other-phrase', originalTokens: [] },
      addTokenToPhraseTemplate: 'Add {token} to phrase',
    });

    expect(document.querySelector('[data-phrase-box="true"]')).toHaveAttribute(
      'title',
      'Add Hello to phrase',
    );
  });

  it('marks an addable box with a dashed border during edit mode', () => {
    // The dimmed solid border says only "not part of this phrase", which an addable box also is, so
    // the dash is what distinguishes a box the edit can absorb.
    renderBox(<PhraseBox {...requiredProps()} tokens={[TEST_TOKEN]} />, {
      phraseMode: { kind: 'edit', phraseId: 'other-phrase', originalTokens: [] },
    });

    expect(document.querySelector('[data-phrase-box="true"]')?.className).toContain(
      'tw:border-dashed',
    );
  });

  it('leaves a box the edit cannot absorb without the addable dash', () => {
    mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
    renderBox(
      <PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} tokens={[TEST_TOKEN]} />,
      { phraseMode: { kind: 'edit', phraseId: 'other-phrase', originalTokens: [] } },
    );

    expect(document.querySelector('[data-phrase-box="true"]')?.className).not.toContain(
      'tw:border-dashed',
    );
  });

  it('names no addition on a box already belonging to a phrase', () => {
    // A dimmed box the click cannot absorb promises nothing, so it names nothing.
    mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
    renderBox(
      <PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} tokens={[TEST_TOKEN]} />,
      {
        phraseMode: { kind: 'edit', phraseId: 'other-phrase', originalTokens: [] },
        addTokenToPhraseTemplate: 'Add {token} to phrase',
      },
    );

    expect(document.querySelector('[data-phrase-box="true"]')).not.toHaveAttribute('title');
  });

  it('renders punctuation between tokens for a non-edit-target box during edit mode', () => {
    renderBox(
      <PhraseBox
        {...requiredProps()}
        tokens={[TEST_TOKEN, TEST_TOKEN_2]}
        punctuationBetween={[[TEST_PUNCT]]}
      />,
      // Edit mode is active for a different phrase, so this free box renders via the fallback path.
      { phraseMode: { kind: 'edit', phraseId: 'other-phrase', originalTokens: [] } },
    );

    expect(screen.getByTestId('inert-punct-1')).toBeInTheDocument();
  });

  it('forwards showMorphology to chips in a non-edit-target box during edit mode', () => {
    renderBox(
      <PhraseBox {...requiredProps()} tokens={[TEST_TOKEN, TEST_TOKEN_2]} />,
      // Edit mode is active for a different phrase, so this free box renders via the fallback
      // path; its chips must keep their morpheme rows rather than collapsing while editing.
      {
        phraseMode: { kind: 'edit', phraseId: 'other-phrase', originalTokens: [] },
        showMorphology: true,
      },
    );

    expect(screen.getByTestId('token-token-1')).toHaveAttribute('data-show-morphology', 'true');
    expect(screen.getByTestId('token-token-2')).toHaveAttribute('data-show-morphology', 'true');
  });

  it('renders punctuation between tokens in confirm-unlink mode', () => {
    mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
    renderBox(
      <PhraseBox
        {...requiredProps()}
        phraseLink={TEST_PHRASE_LINK}
        tokens={[TEST_TOKEN, TEST_TOKEN_2]}
        punctuationBetween={[[TEST_PUNCT]]}
      />,
      { phraseMode: { kind: 'confirm-unlink', phraseId: 'phrase-1' } },
    );

    expect(screen.getByText(',')).toBeInTheDocument();
  });

  it('omits data-last-token-ref for a free (non-phrase) box in confirm-unlink mode', () => {
    mockUsePhraseLinkForToken.mockReturnValue(undefined);
    renderBox(
      // A free box (no phraseLink) still renders dimmed during another phrase's confirm-unlink.
      <PhraseBox {...requiredProps()} tokens={[TEST_TOKEN, TEST_TOKEN_2]} />,
      { phraseMode: { kind: 'confirm-unlink', phraseId: 'other-phrase' } },
    );

    const box = document.querySelector('[data-phrase-box="true"]');
    expect(box).not.toHaveAttribute('data-last-token-ref');
  });

  it('renders phrase normally (not replaced) when phraseMode is confirm-unlink for this phrase', () => {
    mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
    renderBox(<PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} />, {
      phraseMode: { kind: 'confirm-unlink', phraseId: 'phrase-1' },
    });

    // UnlinkPhraseConfirm renders at toolbar level, not inside PhraseBox.
    expect(screen.queryByTestId('unlink-confirm')).not.toBeInTheDocument();
    expect(document.querySelector('[data-phrase-box="true"]')).toBeInTheDocument();
  });

  it('hides edit/unlink buttons in confirm-unlink mode', () => {
    mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
    renderBox(<PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} />, {
      phraseMode: { kind: 'confirm-unlink', phraseId: 'other-phrase' },
    });

    expect(screen.queryByTestId('edit-phrase-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('unlink-phrase-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('unlink-confirm')).not.toBeInTheDocument();
  });

  it('renders as selected when token is in edit target phrase', () => {
    mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
    renderBox(<PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} />, {
      phraseMode: {
        kind: 'edit',
        phraseId: 'phrase-1',
        originalTokens: TEST_PHRASE_LINK.tokens,
      },
    });

    const phraseBox = document.querySelector('[data-phrase-box="true"]');
    expect(phraseBox).toHaveClass('tw:border-ring');
  });

  it('calls updatePhrase when clicked in edit mode for the target phrase', async () => {
    const updatePhraseSpy = jest.fn();
    mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
    mockUsePhraseDispatch.mockReturnValue(
      withSplitPhrase({
        createPhrase: jest.fn(),
        updatePhrase: updatePhraseSpy,
        deletePhrase: jest.fn(),
      }),
    );
    renderBox(<PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} />, {
      phraseMode: {
        kind: 'edit',
        phraseId: 'phrase-1',
        originalTokens: TEST_PHRASE_LINK.tokens,
      },
    });

    await userEvent.click(document.querySelector('[role="button"]') ?? document.body);

    expect(updatePhraseSpy).toHaveBeenCalledWith(
      'phrase-1',
      TEST_PHRASE_LINK.tokens.filter((t) => t.tokenRef !== 'token-1'),
    );
  });

  it('does not remove the last remaining token of the edited phrase (would empty it)', async () => {
    // A single-token phrase: removing its only token would empty it, so the guard keeps the phrase
    // alive for the user to add more tokens before committing.
    const singleTokenLink: PhraseAnalysisLink = {
      ...FIXTURE_STAMPS,
      id: 'phrase-1',
      analysisId: 'phrase-1',
      status: 'approved',
      tokens: [{ tokenRef: 'token-1', surfaceText: 'Hello' }],
    };
    mockUsePhraseLinkForToken.mockReturnValue(singleTokenLink);
    const updatePhraseSpy = jest.fn();
    mockUsePhraseDispatch.mockReturnValue(
      withSplitPhrase({
        createPhrase: jest.fn(),
        updatePhrase: updatePhraseSpy,
        deletePhrase: jest.fn(),
      }),
    );
    renderBox(<PhraseBox {...requiredProps()} phraseLink={singleTokenLink} />, {
      phraseMode: {
        kind: 'edit',
        phraseId: 'phrase-1',
        originalTokens: singleTokenLink.tokens,
      },
    });

    await userEvent.click(document.querySelector('[role="button"]') ?? document.body);

    expect(updatePhraseSpy).not.toHaveBeenCalled();
  });

  it('does not call updatePhrase in edit mode when token is not in the target phrase', async () => {
    // token-1 belongs to TEST_PHRASE_LINK (phrase-1), but phraseMode targets a different phrase
    mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
    const updatePhraseSpy = jest.fn();
    mockUsePhraseDispatch.mockReturnValue(
      withSplitPhrase({
        createPhrase: jest.fn(),
        updatePhrase: updatePhraseSpy,
        deletePhrase: jest.fn(),
      }),
    );
    renderBox(<PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} />, {
      phraseMode: { kind: 'edit', phraseId: 'other-phrase', originalTokens: [] },
    });

    await userEvent.click(document.querySelector('[role="button"]') ?? document.body);

    expect(updatePhraseSpy).not.toHaveBeenCalled();
  });

  it('adds a token to an existing phrase in edit mode when token is not already in the phrase', async () => {
    // token-1 is free (not in any phrase); editPhraseTokens provides the current phrase token list
    const existingPhraseTokens: PhraseAnalysisLink['tokens'] = [
      { tokenRef: 'token-2', surfaceText: 'World' },
    ];
    mockUsePhraseLinkForToken.mockReturnValue(undefined);
    const updatePhraseSpy = jest.fn();
    mockUsePhraseDispatch.mockReturnValue(
      withSplitPhrase({
        createPhrase: jest.fn(),
        updatePhrase: updatePhraseSpy,
        deletePhrase: jest.fn(),
      }),
    );
    renderBox(<PhraseBox {...requiredProps()} phraseLink={undefined} />, {
      editPhraseTokens: existingPhraseTokens,
      phraseMode: { kind: 'edit', phraseId: 'phrase-2', originalTokens: existingPhraseTokens },
    });

    await userEvent.click(document.querySelector('[role="button"]') ?? document.body);

    expect(updatePhraseSpy).toHaveBeenCalledWith('phrase-2', [
      { tokenRef: 'token-2', surfaceText: 'World' },
      { tokenRef: 'token-1', surfaceText: 'Hello' },
    ]);
  });

  it('splits a discontiguous phrase at the last intra-box boundary in document order even when the stored token list is scrambled', async () => {
    // Phrase displayed as [A,C,D,E] (A discontiguous, [C,D,E] a contiguous run) but stored out of
    // document order. The buttons follow document order, so the last intra-box boundary is D|E.
    const phraseLink: PhraseAnalysisLink = {
      ...FIXTURE_STAMPS,
      id: 'phrase-x',
      analysisId: 'phrase-x',
      status: 'approved',
      tokens: [
        { tokenRef: 'A', surfaceText: 'A' },
        { tokenRef: 'E', surfaceText: 'E' },
        { tokenRef: 'D', surfaceText: 'D' },
        { tokenRef: 'C', surfaceText: 'C' },
      ],
    };
    const docOrder = new Map([
      ['A', 0],
      ['C', 1],
      ['D', 2],
      ['E', 3],
    ]);
    mockUsePhraseLinkForToken.mockReturnValue(phraseLink);
    const splitPhraseSpy = jest.fn();
    mockUsePhraseDispatch.mockReturnValue(
      withSplitPhrase({
        createPhrase: jest.fn(),
        updatePhrase: jest.fn(),
        deletePhrase: jest.fn(),
        splitPhrase: splitPhraseSpy,
      }),
    );
    renderBox(
      <PhraseBox
        {...requiredProps()}
        isHighlighted
        phraseLink={phraseLink}
        tokens={[makeWordToken('C'), makeWordToken('D'), makeWordToken('E')]}
      />,
      { tokenDocOrder: docOrder },
    );

    const unlinkBtns = screen.getAllByTestId('token-unlink-btn');
    // Click the last intra-box button (the D|E boundary in document order).
    await userEvent.click(unlinkBtns[unlinkBtns.length - 1]);

    expect(splitPhraseSpy).toHaveBeenCalledWith(phraseLink, 'D');
  });

  it('hovering an intra-phrase unlink button reports the would-be-free tokens to onHoverSplitFreeTokens', async () => {
    // Splitting a two-token phrase leaves both halves length-1, so both tokens would become free;
    // the icon forwards that preview up so the parent can redden the chips.
    const phraseLink: PhraseAnalysisLink = {
      ...FIXTURE_STAMPS,
      id: 'phrase-x',
      analysisId: 'phrase-x',
      status: 'approved',
      tokens: [
        { tokenRef: 'A', surfaceText: 'A' },
        { tokenRef: 'B', surfaceText: 'B' },
      ],
    };
    const docOrder = new Map([
      ['A', 0],
      ['B', 1],
    ]);
    mockUsePhraseLinkForToken.mockReturnValue(phraseLink);
    const onHoverSplitFreeTokens = jest.fn();
    renderBox(
      <PhraseBox
        {...requiredProps()}
        isHighlighted
        phraseLink={phraseLink}
        tokens={[makeWordToken('A'), makeWordToken('B')]}
      />,
      { tokenDocOrder: docOrder, onHoverSplitFreeTokens },
    );

    const unlinkBtn = screen.getByTestId('token-unlink-btn');
    await userEvent.hover(unlinkBtn);
    expect(onHoverSplitFreeTokens).toHaveBeenCalledWith(['A', 'B']);

    await userEvent.unhover(unlinkBtn);
    expect(onHoverSplitFreeTokens).toHaveBeenLastCalledWith(undefined);
  });

  it('clicking an inline unlink button does not pop out any other token (no label click-forwarding)', async () => {
    // The box is a plain <div> (not a <label> that would forward a descendant click to the first
    // token's remove-✕): clicking the unlink button between B and C splits there and never calls
    // deletePhrase nor drops an unrelated token via updatePhrase.
    const phraseLink: PhraseAnalysisLink = {
      ...FIXTURE_STAMPS,
      id: 'phrase-x',
      analysisId: 'phrase-x',
      status: 'approved',
      tokens: [
        { tokenRef: 'A', surfaceText: 'A' },
        { tokenRef: 'B', surfaceText: 'B' },
        { tokenRef: 'C', surfaceText: 'C' },
        { tokenRef: 'D', surfaceText: 'D' },
      ],
    };
    const docOrder = new Map([
      ['A', 0],
      ['B', 1],
      ['C', 2],
      ['D', 3],
    ]);
    mockUsePhraseLinkForToken.mockReturnValue(phraseLink);
    const updatePhraseSpy = jest.fn();
    const deletePhraseSpy = jest.fn();
    const splitPhraseSpy = jest.fn();
    mockUsePhraseDispatch.mockReturnValue(
      withSplitPhrase({
        createPhrase: jest.fn(),
        updatePhrase: updatePhraseSpy,
        deletePhrase: deletePhraseSpy,
        splitPhrase: splitPhraseSpy,
      }),
    );
    renderBox(
      <PhraseBox
        {...requiredProps()}
        isHighlighted
        phraseLink={phraseLink}
        tokens={[makeWordToken('A'), makeWordToken('B'), makeWordToken('C'), makeWordToken('D')]}
      />,
      { tokenDocOrder: docOrder },
    );

    // Click the B|C unlink button (second intra-box boundary), which splits after B.
    const unlinkBtns = screen.getAllByTestId('token-unlink-btn');
    await userEvent.click(unlinkBtns[1]);

    expect(deletePhraseSpy).not.toHaveBeenCalled();
    expect(updatePhraseSpy).not.toHaveBeenCalled();
    expect(splitPhraseSpy.mock.calls).toStrictEqual([[phraseLink, 'B']]);
  });

  it('inserts an added token in document order when tokenDocOrder places it before existing tokens', async () => {
    // token-1 (the rendered free token) sits before token-2 in the document, so adding it to a
    // phrase that already contains token-2 must produce [token-1, token-2], not [token-2, token-1].
    const existingPhraseTokens: PhraseAnalysisLink['tokens'] = [
      { tokenRef: 'token-2', surfaceText: 'World' },
    ];
    mockUsePhraseLinkForToken.mockReturnValue(undefined);
    const updatePhraseSpy = jest.fn();
    mockUsePhraseDispatch.mockReturnValue(
      withSplitPhrase({
        createPhrase: jest.fn(),
        updatePhrase: updatePhraseSpy,
        deletePhrase: jest.fn(),
      }),
    );
    renderBox(<PhraseBox {...requiredProps()} phraseLink={undefined} />, {
      editPhraseTokens: existingPhraseTokens,
      phraseMode: { kind: 'edit', phraseId: 'phrase-2', originalTokens: existingPhraseTokens },
      tokenDocOrder: new Map([
        ['token-1', 0],
        ['token-2', 1],
      ]),
    });

    await userEvent.click(document.querySelector('[role="button"]') ?? document.body);

    expect(updatePhraseSpy).toHaveBeenCalledWith('phrase-2', [
      { tokenRef: 'token-1', surfaceText: 'Hello' },
      { tokenRef: 'token-2', surfaceText: 'World' },
    ]);
  });

  it('does nothing in edit mode when token is free (no phrase link)', async () => {
    // token is not in any phrase — the store yields no phrase link for it
    // phraseMode targets some other phrase
    mockUsePhraseLinkForToken.mockReturnValue(undefined);
    const updatePhraseSpy = jest.fn();
    mockUsePhraseDispatch.mockReturnValue(
      withSplitPhrase({
        createPhrase: jest.fn(),
        updatePhrase: updatePhraseSpy,
        deletePhrase: jest.fn(),
      }),
    );
    renderBox(<PhraseBox {...requiredProps()} phraseLink={undefined} />, {
      phraseMode: { kind: 'edit', phraseId: 'phrase-1', originalTokens: [] },
    });

    await userEvent.click(document.querySelector('[role="button"]') ?? document.body);

    expect(updatePhraseSpy).not.toHaveBeenCalled();
  });

  it('calls Enter key on the box container to focus the first gloss input', async () => {
    renderBox(<PhraseBox {...requiredProps()} />);
    const box = document.querySelector('[data-phrase-box="true"]');
    expect(box).not.toBeNull();
    // Focused box + Enter → the keydown handler forwards focus to the first gloss input.
    if (box instanceof HTMLElement) box.focus();
    await userEvent.keyboard('{Enter}');

    expect(screen.getByRole('textbox', { name: 'Gloss for Hello' })).toHaveFocus();
  });

  it('pops out a middle token from a 3+ token phrase in view mode (updatePhrase)', async () => {
    // Remove the middle non-edge token (token-2) from a 4-token phrase.
    const fourTokenPhrase: PhraseAnalysisLink = {
      ...FIXTURE_STAMPS,
      id: 'phrase-big',
      analysisId: 'phrase-big',
      status: 'approved',
      tokens: [
        { tokenRef: 'token-1', surfaceText: 'Hello' },
        { tokenRef: 'token-2', surfaceText: 'World' },
        { tokenRef: 'token-3', surfaceText: 'foo' },
        { tokenRef: 'token-4', surfaceText: 'bar' },
      ],
    };
    mockUsePhraseLinkForToken.mockReturnValue(fourTokenPhrase);
    const updatePhraseSpy = jest.fn();
    mockUsePhraseDispatch.mockReturnValue(
      withSplitPhrase({
        createPhrase: jest.fn(),
        updatePhrase: updatePhraseSpy,
        deletePhrase: jest.fn(),
      }),
    );
    renderBox(
      <PhraseBox
        {...requiredProps()}
        isHighlighted
        phraseLink={fourTokenPhrase}
        tokens={[
          makeWordToken('token-1', 'Hello'),
          makeWordToken('token-2', 'World'),
          makeWordToken('token-3', 'foo'),
          makeWordToken('token-4', 'bar'),
        ]}
      />,
    );
    // token-2 is a middle token (not first, not last of the link) → its Remove button is rendered.
    const removeBtn = screen.getByRole('button', { name: 'Remove World' });
    await userEvent.click(removeBtn);
    expect(updatePhraseSpy).toHaveBeenCalledWith('phrase-big', [
      { tokenRef: 'token-1', surfaceText: 'Hello' },
      { tokenRef: 'token-3', surfaceText: 'foo' },
      { tokenRef: 'token-4', surfaceText: 'bar' },
    ]);
  });

  it('marks the phrase gloss input as holding nothing uncommitted', () => {
    mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
    renderBox(<PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} />);
    expect(screen.getByTestId('phrase-gloss-input')).toHaveAttribute(
      'data-draft-field',
      'committed',
    );
  });

  it('marks the phrase gloss input as holding uncommitted text once typed into', async () => {
    mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
    renderBox(<PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} />);
    const glossInput = screen.getByTestId('phrase-gloss-input');
    await userEvent.type(glossInput, 'hello');
    expect(glossInput).toHaveAttribute('data-draft-field', 'pending');
  });

  it('writes phrase gloss on blur when draft differs from committed', async () => {
    mockUsePhraseGloss.mockReturnValue('');
    const dispatchSpy = jest.fn();
    mockUsePhraseGlossDispatch.mockReturnValue(dispatchSpy);
    mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
    renderBox(<PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} />);
    const glossInput = screen.getByTestId('phrase-gloss-input');
    await userEvent.type(glossInput, 'hello');
    await userEvent.tab();
    expect(dispatchSpy).toHaveBeenCalledWith('phrase-1', 'hello');
  });

  describe('linked to a lexicon sense', () => {
    beforeEach(() => {
      mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
      mockUsePhraseSenseRef.mockReturnValue(testSenseRef('s-1'));
    });

    it('shows the sense gloss where the phrase stores none', async () => {
      const { ui } = withLexicon(<PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} />, {
        's-1': { gloss: { en: 'in the' } },
      });
      renderBox(ui);

      expect(await screen.findByDisplayValue('in the')).toBe(
        screen.getByTestId('phrase-gloss-input'),
      );
    });

    it('shows the stored gloss over the sense gloss, without asking the lexicon', () => {
      mockUsePhraseGloss.mockReturnValue('within');
      const { ui, resolveSense } = withLexicon(
        <PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} />,
        { 's-1': { gloss: { en: 'in the' } } },
      );
      renderBox(ui);

      expect(screen.getByTestId('phrase-gloss-input')).toHaveValue('within');
      expect(resolveSense).not.toHaveBeenCalled();
    });

    it('writes nothing on blur when the sense gloss is left as shown', async () => {
      const dispatchSpy = jest.fn();
      mockUsePhraseGlossDispatch.mockReturnValue(dispatchSpy);
      const { ui } = withLexicon(<PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} />, {
        's-1': { gloss: { en: 'in the' } },
      });
      renderBox(ui);
      await userEvent.click(await screen.findByDisplayValue('in the'));

      await userEvent.tab();

      expect(dispatchSpy).not.toHaveBeenCalled();
    });

    it('writes nothing when the sense gloss is emptied, and shows it again on blur', async () => {
      const dispatchSpy = jest.fn();
      mockUsePhraseGlossDispatch.mockReturnValue(dispatchSpy);
      const { ui } = withLexicon(<PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} />, {
        's-1': { gloss: { en: 'in the' } },
      });
      renderBox(ui);

      await userEvent.clear(await screen.findByDisplayValue('in the'));
      await userEvent.tab();

      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(screen.getByTestId('phrase-gloss-input')).toHaveValue('in the');
    });
  });

  it('ignores non-Enter/Space keys on the box container', async () => {
    renderBox(<PhraseBox {...requiredProps()} />);
    const box = document.querySelector('[data-phrase-box="true"]');
    if (box instanceof HTMLElement) box.focus();
    // ArrowRight is neither Enter nor Space and doesn't move focus by default, so the handler
    // returns early without focusing the first gloss input.
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('textbox', { name: 'Gloss for Hello' })).not.toHaveFocus();
  });

  it('renders disabled style for a token in the wrong segment during edit mode', () => {
    const existingPhraseTokens: PhraseAnalysisLink['tokens'] = [
      { tokenRef: 'token-2', surfaceText: 'World' },
    ];
    renderBox(<PhraseBox {...requiredProps()} phraseLink={undefined} />, {
      phraseMode: { kind: 'edit', phraseId: 'phrase-2', originalTokens: existingPhraseTokens },
      editPhraseSegmentId: 'seg-1',
      tokenSegmentMap: new Map([['token-1', 'seg-2']]),
    });
    // token-1 is in seg-2, but the edited phrase lives in seg-1, so the box renders disabled
    const btn = document.querySelector('[role="button"]');
    expect(btn).toHaveAttribute('aria-disabled', 'true');
  });

  it('pressing Enter on a token chip in edit-target mode removes it via handlePerTokenKeyDown', async () => {
    // In edit-target mode, each token chip wrapper has an onKeyDown that fires on Enter/Space.
    const updatePhraseSpy = jest.fn();
    mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
    mockUsePhraseDispatch.mockReturnValue(
      withSplitPhrase({
        createPhrase: jest.fn(),
        updatePhrase: updatePhraseSpy,
        deletePhrase: jest.fn(),
      }),
    );
    renderBox(<PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} />, {
      phraseMode: {
        kind: 'edit',
        phraseId: 'phrase-1',
        originalTokens: TEST_PHRASE_LINK.tokens,
      },
    });
    const tokenWrapper = screen.getAllByRole('button')[0];
    await userEvent.type(tokenWrapper, '{Enter}');
    expect(updatePhraseSpy).toHaveBeenCalled();
  });

  it('pressing Space on a token chip in edit-target mode also removes it', async () => {
    const updatePhraseSpy = jest.fn();
    mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
    mockUsePhraseDispatch.mockReturnValue(
      withSplitPhrase({
        createPhrase: jest.fn(),
        updatePhrase: updatePhraseSpy,
        deletePhrase: jest.fn(),
      }),
    );
    renderBox(<PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} />, {
      phraseMode: {
        kind: 'edit',
        phraseId: 'phrase-1',
        originalTokens: TEST_PHRASE_LINK.tokens,
      },
    });
    const tokenWrapper = screen.getAllByRole('button')[0];
    await userEvent.type(tokenWrapper, ' ');
    expect(updatePhraseSpy).toHaveBeenCalled();
  });

  it('pressing Space on the free-token box also adds it to the phrase', async () => {
    const existingPhraseTokens: PhraseAnalysisLink['tokens'] = [
      { tokenRef: 'token-2', surfaceText: 'World' },
    ];
    mockUsePhraseLinkForToken.mockReturnValue(undefined);
    const updatePhraseSpy = jest.fn();
    mockUsePhraseDispatch.mockReturnValue(
      withSplitPhrase({
        createPhrase: jest.fn(),
        updatePhrase: updatePhraseSpy,
        deletePhrase: jest.fn(),
      }),
    );
    renderBox(<PhraseBox {...requiredProps()} phraseLink={undefined} />, {
      editPhraseTokens: existingPhraseTokens,
      phraseMode: { kind: 'edit', phraseId: 'phrase-2', originalTokens: existingPhraseTokens },
    });
    const freeTokenBox = document.querySelector('[role="button"]');
    await userEvent.type(freeTokenBox ?? document.body, ' ');
    expect(updatePhraseSpy).toHaveBeenCalled();
  });

  it('pressing Enter on the free-token box in edit mode adds it to the phrase', async () => {
    const existingPhraseTokens: PhraseAnalysisLink['tokens'] = [
      { tokenRef: 'token-2', surfaceText: 'World' },
    ];
    mockUsePhraseLinkForToken.mockReturnValue(undefined);
    const updatePhraseSpy = jest.fn();
    mockUsePhraseDispatch.mockReturnValue(
      withSplitPhrase({
        createPhrase: jest.fn(),
        updatePhrase: updatePhraseSpy,
        deletePhrase: jest.fn(),
      }),
    );
    renderBox(<PhraseBox {...requiredProps()} phraseLink={undefined} />, {
      editPhraseTokens: existingPhraseTokens,
      phraseMode: { kind: 'edit', phraseId: 'phrase-2', originalTokens: existingPhraseTokens },
    });
    const freeTokenBox = document.querySelector('[role="button"]');
    expect(freeTokenBox).not.toBeNull();
    await userEvent.type(freeTokenBox ?? document.body, '{Enter}');
    expect(updatePhraseSpy).toHaveBeenCalled();
  });

  it('does not write phrase gloss on blur when draft equals committed', async () => {
    mockUsePhraseGloss.mockReturnValue('hello');
    const dispatchSpy = jest.fn();
    mockUsePhraseGlossDispatch.mockReturnValue(dispatchSpy);
    mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
    renderBox(<PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} />);
    await userEvent.click(screen.getByTestId('phrase-gloss-input'));
    await userEvent.tab();
    expect(dispatchSpy).not.toHaveBeenCalled();
  });
});

describe('PhraseBox read-only', () => {
  beforeEach(() => {
    mockKeyAsValueLocalizedStrings();
    mockUseGloss.mockReturnValue('');
    mockUseGlossDispatch.mockReturnValue(jest.fn());
    mockUsePhraseGloss.mockReturnValue('linked gloss');
    mockUsePhraseGlossDispatch.mockReturnValue(jest.fn());
    mockUsePhraseDispatch.mockReturnValue(
      withSplitPhrase({
        createPhrase: jest.fn(),
        updatePhrase: jest.fn(),
        deletePhrase: jest.fn(),
      }),
    );
  });

  it('renders the phrase gloss as plain text and hides the phrase controls', () => {
    mockAnalysisReadOnly.value = true;
    mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
    renderBox(<PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} showControls />);

    expect(screen.getByTestId('readonly-phrase-gloss')).toBeInTheDocument();
    expect(screen.queryByTestId('phrase-gloss-input')).not.toBeInTheDocument();
    expect(screen.queryByTestId('edit-phrase-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('unlink-phrase-btn')).not.toBeInTheDocument();
  });

  // jsdom does no layout, so this asserts the class that holds the line rather than its height.
  it('keeps a line of height for a phrase with no gloss', () => {
    mockAnalysisReadOnly.value = true;
    mockUsePhraseGloss.mockReturnValue('');
    mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
    renderBox(<PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} />);

    expect(screen.getByTestId('readonly-phrase-gloss')).toHaveClass('tw:min-h-lh');
  });

  it('holds the placeholder invisibly for a phrase with no gloss', () => {
    mockAnalysisReadOnly.value = true;
    mockUsePhraseGloss.mockReturnValue('');
    mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
    renderBox(<PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} />, {
      glossPlaceholder: 'gloss',
    });

    const gloss = screen.getByTestId('readonly-phrase-gloss');
    expect(gloss).toHaveTextContent('gloss');
    expect(within(gloss).getByText('gloss')).toHaveClass('tw:invisible');
  });

  it("flows a read-only phrase gloss by the gloss's own script, not the source text's direction", () => {
    mockAnalysisReadOnly.value = true;
    mockUsePhraseLinkForToken.mockReturnValue(TEST_PHRASE_LINK);
    renderBox(<PhraseBox {...requiredProps()} phraseLink={TEST_PHRASE_LINK} />);

    expect(screen.getByTestId('readonly-phrase-gloss')).toHaveAttribute('dir', 'auto');
  });
});
