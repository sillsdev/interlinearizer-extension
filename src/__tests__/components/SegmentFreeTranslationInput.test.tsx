/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetRefusedFreeTranslationsForTesting } from '../../cache/refusedFreeTranslations';
import SegmentFreeTranslationInput from '../../components/SegmentFreeTranslationInput';
import type { StaleFreeTranslation } from '../../utils/stale-free-translations';
import { mockKeyAsValueLocalizedStrings } from './test-helpers';

const mockDispatch = jest.fn();
const mockKeep = jest.fn();
const mockDiscard = jest.fn();
const mockReadOnlyState = { value: false };
const mockCommittedState = { value: '' };
const mockHasApprovedState = { value: false };
const mockLanguageState = { value: 'fr' };
const mockSessionState = { value: 's1' };

jest.mock('../../components/AnalysisStore', () => ({
  __esModule: true,
  useSegmentFreeTranslation: () => mockCommittedState.value,
  useSegmentHasApprovedTranslation: () => mockHasApprovedState.value,
  useSegmentFreeTranslationDispatch: () => mockDispatch,
  useStaleFreeTranslationDispatch: () => ({ keep: mockKeep, discard: mockDiscard }),
  useReportGlossEditing: () => {},
  useAnalysisReadOnly: () => mockReadOnlyState.value,
  useAnalysisLanguage: () => mockLanguageState.value,
  useAnalysisSessionId: () => mockSessionState.value,
}));

/** Builds a stale translation of GEN 1:1 reading `text`. */
function stale(analysisId: string, text = 'Au début'): StaleFreeTranslation {
  return { linkId: `link-${analysisId}`, analysisId, segmentId: 'GEN 1:1', text };
}

/** Two stale translations, which the input lists rather than adopting either. */
const TWO_STALE = [stale('sa-1', 'Au début'), stale('sa-2', 'Tout au début')];

describe('SegmentFreeTranslationInput', () => {
  beforeEach(() => {
    mockKeyAsValueLocalizedStrings();
    mockCommittedState.value = '';
    mockLanguageState.value = 'fr';
    mockSessionState.value = 's1';
    resetRefusedFreeTranslationsForTesting();
  });

  afterEach(() => {
    mockReadOnlyState.value = false;
    mockHasApprovedState.value = false;
  });

  describe('when a boundary edit removed the segment', () => {
    /** Calls the callback that the last dispatch handed for a removed segment. */
    function refuseLastWrite() {
      const onRemovedSegment: unknown = mockDispatch.mock.lastCall?.[4];
      if (typeof onRemovedSegment !== 'function') throw new Error('no callback was handed');
      act(() => onRemovedSegment());
    }

    const VERSE_2_TOKENS = [{ ref: 'GEN 1:2:0' }];
    const MERGED_TOKENS = [{ ref: 'GEN 1:1:0' }, { ref: 'GEN 1:2:0' }];

    /** Verse 2's input, before a merge removes it or once an undo restores it. */
    const verse2Input = (
      <SegmentFreeTranslationInput
        segmentId="GEN 1:2"
        surfaceText="And the earth"
        tokens={VERSE_2_TOKENS}
      />
    );

    /** Renders verse 2's input, commits `typed` there, and unmounts it as a merge would. */
    async function writeInRemovedVerse2(typed: string) {
      const user = userEvent.setup();
      const { unmount } = render(verse2Input);
      const input = screen.getByTestId('segment-free-translation-input');
      await user.clear(input);
      await user.type(input, typed);
      await user.tab();
      unmount();
    }

    /** The merged segment's input, showing `staleTranslations`. */
    function mergedInput(staleTranslations: readonly StaleFreeTranslation[] = []) {
      return (
        <SegmentFreeTranslationInput
          segmentId="GEN 1:1"
          surfaceText="In the beginning And the earth"
          stale={staleTranslations}
          tokens={MERGED_TOKENS}
        />
      );
    }

    it('appends the refused translation, as an uncommitted edit, to the segment that now holds it', async () => {
      await writeInRemovedVerse2('Et la terre');
      mockCommittedState.value = 'Au commencement';
      render(mergedInput());

      refuseLastWrite();

      const input = screen.getByTestId('segment-free-translation-input');
      expect(input).toHaveValue('Au commencement Et la terre');
      expect(input).toHaveAttribute('data-draft-field', 'pending');
    });

    it('fills an empty input that now holds the segment with the refused translation alone', async () => {
      await writeInRemovedVerse2('Et la terre');
      render(mergedInput());

      refuseLastWrite();

      expect(screen.getByTestId('segment-free-translation-input')).toHaveValue('Et la terre');
    });

    it('replaces the adopted stale translation of the removed segment that the refused one edited', async () => {
      await writeInRemovedVerse2('Et le sol');
      render(mergedInput([{ ...stale('sa-2', 'Et la terre'), segmentId: 'GEN 1:2' }]));

      refuseLastWrite();

      expect(screen.getByTestId('segment-free-translation-input')).toHaveValue('Et le sol');
    });

    it('appends the refused translation to an adopted stale translation of another segment', async () => {
      await writeInRemovedVerse2('Et la terre');
      render(mergedInput([stale('sa-1', 'Au début')]));

      refuseLastWrite();

      expect(screen.getByTestId('segment-free-translation-input')).toHaveValue(
        'Au début Et la terre',
      );
    });

    it('keeps the refused translation when the starting text changes', async () => {
      await writeInRemovedVerse2('Et la terre');
      mockCommittedState.value = 'Au commencement';
      const { rerender } = render(mergedInput());
      refuseLastWrite();

      mockCommittedState.value = 'Au début';
      rerender(mergedInput());

      expect(screen.getByTestId('segment-free-translation-input')).toHaveValue(
        'Au début Et la terre',
      );
    });

    it('holds the refused translation back while another language shows', async () => {
      await writeInRemovedVerse2('Et la terre');
      const { rerender } = render(mergedInput());
      refuseLastWrite();

      mockLanguageState.value = 'en';
      rerender(mergedInput());

      expect(screen.getByTestId('segment-free-translation-input')).toHaveValue('');
    });

    it('restores the refused translation when its language shows again', async () => {
      await writeInRemovedVerse2('Et la terre');
      const { rerender } = render(mergedInput());
      refuseLastWrite();
      mockLanguageState.value = 'en';
      rerender(mergedInput());

      mockLanguageState.value = 'fr';
      rerender(mergedInput());

      expect(screen.getByTestId('segment-free-translation-input')).toHaveValue('Et la terre');
    });

    it('takes no translation that another session refused', async () => {
      await writeInRemovedVerse2('Et la terre');
      refuseLastWrite();
      mockSessionState.value = 's2';

      render(mergedInput());

      expect(screen.getByTestId('segment-free-translation-input')).toHaveValue('');
    });

    describe('once an undo restores the segment', () => {
      it('replaces the translation that the refused one edited, while it shows unchanged', async () => {
        mockCommittedState.value = 'Et la terre';
        await writeInRemovedVerse2('Et le sol');
        refuseLastWrite();

        render(verse2Input);

        expect(screen.getByTestId('segment-free-translation-input')).toHaveValue('Et le sol');
      });

      it('appends the refused translation to a translation other than the one it edited', async () => {
        mockCommittedState.value = 'Et la terre';
        await writeInRemovedVerse2('Et le sol');
        refuseLastWrite();
        mockCommittedState.value = 'Et la terre ferme';

        render(verse2Input);

        expect(screen.getByTestId('segment-free-translation-input')).toHaveValue(
          'Et la terre ferme Et le sol',
        );
      });
    });

    it('lets the starting text replace a refused translation once the user edits it', async () => {
      const user = userEvent.setup();
      await writeInRemovedVerse2('Et la terre');
      const { rerender } = render(mergedInput());
      refuseLastWrite();
      await user.type(screen.getByTestId('segment-free-translation-input'), '!');

      mockCommittedState.value = 'Au début';
      rerender(mergedInput());

      expect(screen.getByTestId('segment-free-translation-input')).toHaveValue('Au début');
    });

    it('drops a refused blank translation', async () => {
      const user = userEvent.setup();
      mockCommittedState.value = 'Et la terre';
      const { unmount } = render(
        <SegmentFreeTranslationInput
          segmentId="GEN 1:2"
          surfaceText="And the earth"
          tokens={VERSE_2_TOKENS}
        />,
      );
      await user.clear(screen.getByTestId('segment-free-translation-input'));
      await user.tab();
      unmount();
      mockCommittedState.value = 'Au commencement';
      render(mergedInput());

      refuseLastWrite();

      expect(screen.getByTestId('segment-free-translation-input')).toHaveValue('Au commencement');
    });
  });

  it('commits the typed translation on blur', async () => {
    render(<SegmentFreeTranslationInput segmentId="GEN 1:1" surfaceText="In the beginning" />);

    const input = screen.getByTestId('segment-free-translation-input');
    await userEvent.type(input, 'Au commencement');
    await userEvent.tab();

    expect(mockDispatch).toHaveBeenCalledWith(
      'GEN 1:1',
      'In the beginning',
      'Au commencement',
      undefined,
      expect.any(Function),
    );
  });

  it('marks the input as holding nothing uncommitted', () => {
    render(<SegmentFreeTranslationInput segmentId="GEN 1:1" surfaceText="In the beginning" />);

    expect(screen.getByTestId('segment-free-translation-input')).toHaveAttribute(
      'data-draft-field',
      'committed',
    );
  });

  it("flows the translation by its own script, not the source text's direction", () => {
    render(<SegmentFreeTranslationInput segmentId="GEN 1:1" surfaceText="In the beginning" />);

    expect(screen.getByTestId('segment-free-translation-input')).toHaveAttribute('dir', 'auto');
  });

  it('marks the input as holding uncommitted text once typed into', async () => {
    render(<SegmentFreeTranslationInput segmentId="GEN 1:1" surfaceText="In the beginning" />);

    const input = screen.getByTestId('segment-free-translation-input');
    await userEvent.type(input, 'Au');

    expect(input).toHaveAttribute('data-draft-field', 'pending');
  });

  it('renders the stored translation as plain text when read-only', () => {
    mockReadOnlyState.value = true;
    mockCommittedState.value = 'Au commencement';

    render(<SegmentFreeTranslationInput segmentId="GEN 1:1" surfaceText="In the beginning" />);

    expect(screen.getByTestId('readonly-free-translation')).toHaveTextContent('Au commencement');
    expect(screen.queryByTestId('segment-free-translation-input')).not.toBeInTheDocument();
  });

  it("flows a read-only translation by its own script, not the source text's direction", () => {
    mockReadOnlyState.value = true;
    mockCommittedState.value = 'Au début';

    render(<SegmentFreeTranslationInput segmentId="GEN 1:1" surfaceText="In the beginning" />);

    expect(screen.getByTestId('readonly-free-translation')).toHaveAttribute('dir', 'auto');
  });

  it('renders nothing when read-only with no stored translation', () => {
    mockReadOnlyState.value = true;

    const { container } = render(
      <SegmentFreeTranslationInput segmentId="GEN 1:1" surfaceText="In the beginning" />,
    );

    expect(container).toBeEmptyDOMElement();
  });

  // A keyed remount stands in for the hydration swap, which unmounts this input and mounts a fresh
  // one because the segment around it changes component.
  it('refocuses the replacement input when a focused one is remounted', async () => {
    const { rerender } = render(
      <SegmentFreeTranslationInput key="a" segmentId="GEN 1:1" surfaceText="In the beginning" />,
    );
    await userEvent.click(screen.getByTestId('segment-free-translation-input'));

    rerender(
      <SegmentFreeTranslationInput key="b" segmentId="GEN 1:1" surfaceText="In the beginning" />,
    );

    expect(screen.getByTestId('segment-free-translation-input')).toHaveFocus();
  });

  // The await between unmount and remount is the point: it lets the arming frame lapse, as a
  // segment scrolled out of the mounted window and back does.
  it('leaves focus alone when the segment remounts after the arming frame', async () => {
    render(<button type="button">elsewhere</button>);
    const { unmount } = render(
      <SegmentFreeTranslationInput segmentId="GEN 1:3" surfaceText="In the beginning" />,
    );
    await userEvent.click(screen.getByTestId('segment-free-translation-input'));

    unmount();
    await userEvent.click(screen.getByRole('button', { name: 'elsewhere' }));
    render(<SegmentFreeTranslationInput segmentId="GEN 1:3" surfaceText="In the beginning" />);

    expect(screen.getByRole('button', { name: 'elsewhere' })).toHaveFocus();
    expect(screen.getByTestId('segment-free-translation-input')).not.toHaveFocus();
  });

  it('leaves focus alone when the remounted input was not focused', async () => {
    render(<button type="button">elsewhere</button>);
    const { rerender } = render(
      <SegmentFreeTranslationInput key="a" segmentId="GEN 1:2" surfaceText="In the beginning" />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'elsewhere' }));

    rerender(
      <SegmentFreeTranslationInput key="b" segmentId="GEN 1:2" surfaceText="In the beginning" />,
    );

    expect(screen.getByTestId('segment-free-translation-input')).not.toHaveFocus();
  });

  describe('on Enter', () => {
    /** Renders the free-translation inputs of GEN 1:1 and GEN 1:2. */
    function renderTwo() {
      render(
        <>
          <SegmentFreeTranslationInput segmentId="GEN 1:1" surfaceText="In the beginning" />
          <SegmentFreeTranslationInput segmentId="GEN 1:2" surfaceText="The earth was empty" />
        </>,
      );
      return screen.getAllByTestId('segment-free-translation-input');
    }

    it("moves to the next segment's free translation", async () => {
      const user = userEvent.setup();
      const [first, second] = renderTwo();

      await user.type(first, '{Enter}');

      expect(second).toHaveFocus();
    });

    it('stays on the last free translation', async () => {
      const user = userEvent.setup();
      const [, second] = renderTwo();

      await user.type(second, '{Enter}');

      expect(second).toHaveFocus();
    });

    it('stays put with Shift held', async () => {
      const user = userEvent.setup();
      const [first] = renderTwo();

      await user.type(first, '{Shift>}{Enter}{/Shift}');

      expect(first).toHaveFocus();
    });

    it('stays put while an input method is composing', async () => {
      const user = userEvent.setup();
      const [first] = renderTwo();
      await user.click(first);

      // user-event can't simulate an input method's composition.
      fireEvent.keyDown(first, { key: 'Enter', isComposing: true });

      expect(first).toHaveFocus();
    });
  });

  describe('with a stale translation', () => {
    it('offers no review for a segment showing no stale translation', () => {
      render(<SegmentFreeTranslationInput segmentId="GEN 1:1" surfaceText="In the beginning" />);

      expect(screen.queryByTestId('stale-free-translations')).not.toBeInTheDocument();
    });

    it('starts the input from a lone stale translation standing in for an approved one', () => {
      render(
        <SegmentFreeTranslationInput
          segmentId="GEN 1:1"
          stale={[stale('sa-1')]}
          surfaceText="In the beginning"
        />,
      );

      const input = screen.getByTestId('segment-free-translation-input');
      expect(input).toHaveValue('Au début');
      expect(input).toHaveClass('tw:gloss-stale');
    });

    it('drops the stale marking from text the reader has edited', async () => {
      render(
        <SegmentFreeTranslationInput
          segmentId="GEN 1:1"
          stale={[stale('sa-1')]}
          surfaceText="In the beginning"
        />,
      );
      const input = screen.getByTestId('segment-free-translation-input');

      await userEvent.type(input, '!');

      expect(input).not.toHaveClass('tw:gloss-stale');
    });

    it('adopts the stale translation an edit was typed over', async () => {
      render(
        <SegmentFreeTranslationInput
          segmentId="GEN 1:1"
          stale={[stale('sa-1')]}
          surfaceText="In the beginning"
        />,
      );

      await userEvent.type(screen.getByTestId('segment-free-translation-input'), '!');
      await userEvent.tab();

      expect(mockDispatch).toHaveBeenCalledWith(
        'GEN 1:1',
        'In the beginning',
        'Au début!',
        'sa-1',
        expect.any(Function),
      );
    });

    it('commits nothing when the stale text is left as it was', async () => {
      render(
        <SegmentFreeTranslationInput
          segmentId="GEN 1:1"
          stale={[stale('sa-1')]}
          surfaceText="In the beginning"
        />,
      );

      await userEvent.click(screen.getByTestId('segment-free-translation-input'));
      await userEvent.tab();

      expect(mockDispatch).not.toHaveBeenCalled();
    });

    it('keeps a stale translation for the text the segment now reads', async () => {
      render(
        <SegmentFreeTranslationInput
          segmentId="GEN 1:1"
          stale={[stale('sa-1')]}
          surfaceText="In the beginning"
        />,
      );

      await userEvent.click(screen.getByTestId('stale-free-translation-keep'));

      expect(mockKeep).toHaveBeenCalledWith('sa-1', 'GEN 1:1', 'In the beginning');
    });

    it('keeps an edited stale translation as edited', async () => {
      render(
        <SegmentFreeTranslationInput
          segmentId="GEN 1:1"
          stale={[stale('sa-1')]}
          surfaceText="In the beginning"
        />,
      );

      await userEvent.type(screen.getByTestId('segment-free-translation-input'), '!');
      await userEvent.click(screen.getByTestId('stale-free-translation-keep'));

      expect(mockDispatch).toHaveBeenCalledWith(
        'GEN 1:1',
        'In the beginning',
        'Au début!',
        'sa-1',
        expect.any(Function),
      );
      expect(mockKeep).not.toHaveBeenCalled();
    });

    it('blocks keeping a listed stale translation while a translation is typed beside it', async () => {
      render(
        <SegmentFreeTranslationInput
          segmentId="GEN 1:1"
          stale={TWO_STALE}
          surfaceText="In the beginning"
        />,
      );

      await userEvent.type(screen.getByTestId('segment-free-translation-input'), 'Au commencement');

      screen
        .getAllByTestId('stale-free-translation-keep')
        .forEach((keep) => expect(keep).toBeDisabled());
      expect(screen.getByTestId('stale-keep-blocked')).toHaveTextContent(
        '%interlinearizer_freeTranslationInput_staleKeepBlocked%',
      );
    });

    it('explains no blocked Keep while nothing is typed beside listed stale translations', () => {
      render(
        <SegmentFreeTranslationInput
          segmentId="GEN 1:1"
          stale={TWO_STALE}
          surfaceText="In the beginning"
        />,
      );

      expect(screen.queryByTestId('stale-keep-blocked')).not.toBeInTheDocument();
    });

    it('explains no blocked Keep while editing a translation the segment has approved', async () => {
      mockHasApprovedState.value = true;
      mockCommittedState.value = 'Au commencement';
      render(
        <SegmentFreeTranslationInput
          segmentId="GEN 1:1"
          stale={TWO_STALE}
          surfaceText="In the beginning"
        />,
      );

      await userEvent.type(screen.getByTestId('segment-free-translation-input'), '!');

      expect(screen.queryByTestId('stale-keep-blocked')).not.toBeInTheDocument();
    });

    it('keeps the listed stale translation chosen as it stands when only blanks are typed beside it', async () => {
      render(
        <SegmentFreeTranslationInput
          segmentId="GEN 1:1"
          stale={TWO_STALE}
          surfaceText="In the beginning"
        />,
      );

      await userEvent.type(screen.getByTestId('segment-free-translation-input'), ' ');
      await userEvent.click(screen.getAllByTestId('stale-free-translation-keep')[1]);

      expect(mockKeep).toHaveBeenCalledWith('sa-2', 'GEN 1:1', 'In the beginning');
      expect(mockDispatch).not.toHaveBeenCalled();
    });

    it('keeps a stale translation as it stands when its text is cleared', async () => {
      render(
        <SegmentFreeTranslationInput
          segmentId="GEN 1:1"
          stale={[stale('sa-1')]}
          surfaceText="In the beginning"
        />,
      );

      await userEvent.clear(screen.getByTestId('segment-free-translation-input'));
      await userEvent.click(screen.getByTestId('stale-free-translation-keep'));

      expect(mockKeep).toHaveBeenCalledWith('sa-1', 'GEN 1:1', 'In the beginning');
      expect(mockDispatch).not.toHaveBeenCalled();
    });

    it('commits nothing on a later blur after keeping a stale translation whose text was cleared', async () => {
      const { rerender } = render(
        <SegmentFreeTranslationInput
          segmentId="GEN 1:1"
          stale={[stale('sa-1')]}
          surfaceText="In the beginning"
        />,
      );
      await userEvent.clear(screen.getByTestId('segment-free-translation-input'));
      await userEvent.click(screen.getByTestId('stale-free-translation-keep'));

      mockHasApprovedState.value = true;
      mockCommittedState.value = 'Au début';
      rerender(<SegmentFreeTranslationInput segmentId="GEN 1:1" surfaceText="In the beginning" />);
      await userEvent.tab();

      expect(screen.getByTestId('segment-free-translation-input')).toHaveValue('Au début');
      expect(mockDispatch).not.toHaveBeenCalled();
    });

    // A commit on press approves the edit and unmounts Keep before the release.
    it('commits nothing while Keep is only pressed', async () => {
      render(
        <SegmentFreeTranslationInput
          segmentId="GEN 1:1"
          stale={[stale('sa-1')]}
          surfaceText="In the beginning"
        />,
      );
      const input = screen.getByTestId('segment-free-translation-input');
      await userEvent.type(input, '!');

      await userEvent.pointer({
        keys: '[MouseLeft>]',
        target: screen.getByTestId('stale-free-translation-keep'),
      });

      expect(input).toHaveFocus();
      expect(mockDispatch).not.toHaveBeenCalled();
    });

    it('discards a stale translation', async () => {
      render(
        <SegmentFreeTranslationInput
          segmentId="GEN 1:1"
          stale={[stale('sa-1')]}
          surfaceText="In the beginning"
        />,
      );

      await userEvent.click(screen.getByTestId('stale-free-translation-discard'));

      expect(mockDiscard).toHaveBeenCalledWith('sa-1');
    });

    it('discards an edited stale translation without approving the edit', async () => {
      render(
        <SegmentFreeTranslationInput
          segmentId="GEN 1:1"
          stale={[stale('sa-1')]}
          surfaceText="In the beginning"
        />,
      );

      await userEvent.type(screen.getByTestId('segment-free-translation-input'), '!');
      await userEvent.click(screen.getByTestId('stale-free-translation-discard'));

      expect(mockDispatch).not.toHaveBeenCalled();
      expect(mockDiscard).toHaveBeenCalledWith('sa-1');
    });

    it('commits a translation typed beside listed stale translations before discarding one', async () => {
      render(
        <SegmentFreeTranslationInput
          segmentId="GEN 1:1"
          stale={TWO_STALE}
          surfaceText="In the beginning"
        />,
      );

      await userEvent.type(screen.getByTestId('segment-free-translation-input'), 'Au commencement');
      await userEvent.click(screen.getAllByTestId('stale-free-translation-discard')[0]);

      expect(mockDispatch).toHaveBeenCalledWith(
        'GEN 1:1',
        'In the beginning',
        'Au commencement',
        undefined,
        expect.any(Function),
      );
      expect(mockDiscard).toHaveBeenCalledWith('sa-1');
    });

    // A commit on press re-renders the review rows before the release, moving Discard from under
    // the pointer.
    it('commits nothing while Discard beside listed stale translations is only pressed', async () => {
      render(
        <SegmentFreeTranslationInput
          segmentId="GEN 1:1"
          stale={TWO_STALE}
          surfaceText="In the beginning"
        />,
      );
      const input = screen.getByTestId('segment-free-translation-input');
      await userEvent.type(input, 'Au commencement');

      await userEvent.pointer({
        keys: '[MouseLeft>]',
        target: screen.getAllByTestId('stale-free-translation-discard')[0],
      });

      expect(input).toHaveFocus();
      expect(mockDispatch).not.toHaveBeenCalled();
    });

    it('lists each of several stale translations, starting the input empty', () => {
      render(
        <SegmentFreeTranslationInput
          segmentId="GEN 1:1"
          stale={TWO_STALE}
          surfaceText="In the beginning"
        />,
      );

      const rows = screen.getAllByTestId('stale-free-translation');
      expect(rows).toHaveLength(2);
      expect(rows[0]).toHaveTextContent('Au début');
      expect(rows[1]).toHaveTextContent('Tout au début');
      expect(screen.getByTestId('segment-free-translation-input')).toHaveValue('');
    });

    it("flows a stale translation by its own script, not the source text's direction", () => {
      render(
        <SegmentFreeTranslationInput
          segmentId="GEN 1:1"
          stale={TWO_STALE}
          surfaceText="In the beginning"
        />,
      );

      expect(screen.getByText('Au début')).toHaveAttribute('dir', 'auto');
    });

    it('lists a lone stale translation holding nothing in the active language', () => {
      render(
        <SegmentFreeTranslationInput
          segmentId="GEN 1:1"
          stale={[stale('sa-1', '')]}
          surfaceText="In the beginning"
        />,
      );

      expect(screen.getByTestId('stale-free-translation')).toHaveTextContent(
        '%interlinearizer_freeTranslationInput_staleNoText%',
      );
      expect(screen.getByTestId('segment-free-translation-input')).toHaveValue('');
    });

    it('offers only discarding while the segment holds an approved translation', () => {
      mockHasApprovedState.value = true;
      mockCommittedState.value = 'Au commencement';

      render(
        <SegmentFreeTranslationInput
          segmentId="GEN 1:1"
          stale={[stale('sa-1')]}
          surfaceText="In the beginning"
        />,
      );

      expect(screen.getByTestId('segment-free-translation-input')).toHaveValue('Au commencement');
      expect(screen.queryByTestId('stale-free-translation-keep')).not.toBeInTheDocument();
      expect(screen.getByTestId('stale-free-translation-discard')).toBeInTheDocument();
    });
  });
});
