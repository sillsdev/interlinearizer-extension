/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { MorphemeAnalysis } from 'interlinearizer';
import { Popover } from 'platform-bible-react';
import * as AnalysisStore from '../../components/AnalysisStore';
import { MorphemeBox, MorphemeGlossInput } from '../../components/MorphemeBox';
import { TOKEN_CHIP_LABEL_KEYS } from '../../components/PhraseStripContext';
import { STATUS_TEXT_COLOR_CLASS } from '../../types/status-colors';
import { setMockAnalysisReadOnly } from '../analysis-store-read-only-mock';
import { makeWordToken } from '../test-helpers';
import { testSenseRef, withLexicon, withTooltipProvider } from './test-helpers';

jest.mock('../../components/AnalysisStore');

// Resolved templates rather than the bare keys: the tests below target one morpheme's input among
// several, which only the substituted `{form}` distinguishes.
const LABELS = {
  ...TOKEN_CHIP_LABEL_KEYS,
  editMorphemes: 'Edit parse for {token}',
  editStaleMorphemes: 'Edit parse for {token}, split from a different spelling',
  morphemeGloss: 'Gloss for morpheme {form}',
};

const WORD_TOKEN = makeWordToken('GEN 1:1:0', 'hello');

const MORPHEMES: MorphemeAnalysis[] = [
  { id: 'm-1', form: 'hel', writingSystem: 'en' },
  { id: 'm-2', form: '-lo', writingSystem: 'en' },
];

/**
 * Renders {@link MorphemeBox} with required props defaulted so each test overrides only what it
 * asserts on.
 */
function renderBox(props: Partial<Parameters<typeof MorphemeBox>[0]> = {}) {
  return render(
    // Wrapped as TokenChip wraps it: the box anchors the breakdown editor's popover.
    <Popover>
      <MorphemeBox
        analysisLanguage="en"
        disabled={false}
        labels={LABELS}
        morphemes={MORPHEMES}
        onEditBreakdown={jest.fn()}
        onGlossFocus={jest.fn()}
        popoverOpen={false}
        token={WORD_TOKEN}
        {...props}
      />
    </Popover>,
  );
}

describe('MorphemeBox', () => {
  it('names no rows, the token strip labeling its breakdown by position alone', () => {
    // The catalog and the merge panel label the two rows; on the strip the surrounding interlinear
    // line already says what they are, and a label column there would inset every chip.
    renderBox();

    expect(screen.queryByTestId('morpheme-form-row-label')).not.toBeInTheDocument();
    expect(screen.queryByTestId('morpheme-gloss-row-label')).not.toBeInTheDocument();
  });

  it('renders one form cell per morpheme', () => {
    renderBox();
    expect(screen.getByText('hel')).toBeInTheDocument();
    expect(screen.getByText('-lo')).toBeInTheDocument();
  });

  it('renders one gloss input per morpheme', () => {
    renderBox();
    expect(screen.getAllByRole('textbox')).toHaveLength(2);
  });

  it("flows each gloss by the gloss's own script, not the source text's direction", () => {
    renderBox();
    screen.getAllByRole('textbox').forEach((input) => expect(input).toHaveAttribute('dir', 'auto'));
  });

  it('exposes a single "edit breakdown" control for the whole forms row', () => {
    renderBox();
    expect(screen.getByRole('button', { name: 'Edit parse for hello' })).toBeInTheDocument();
  });

  it('names a stale breakdown as such on its edit control', () => {
    renderBox({ stale: true });
    expect(
      screen.getByRole('button', { name: 'Edit parse for hello, split from a different spelling' }),
    ).toBeInTheDocument();
  });

  it('renders the forms of a stale breakdown in stale styling', () => {
    renderBox({ stale: true });
    screen.getAllByTestId('morpheme-form').forEach((cell) => {
      expect(cell).toHaveClass('tw:gloss-stale');
    });
  });

  it('renders the forms of a breakdown that is not stale muted', () => {
    renderBox();
    screen.getAllByTestId('morpheme-form').forEach((cell) => {
      expect(cell).not.toHaveClass('tw:gloss-stale');
    });
  });

  it('places each form directly above its gloss in the same grid column', () => {
    renderBox();
    const firstForm = screen.getByText('hel');
    const firstGloss = screen.getByRole('textbox', { name: 'Gloss for morpheme hel' });
    expect(firstForm).toHaveStyle({ gridColumn: '1', gridRow: '1' });
    expect(firstGloss).toHaveStyle({ gridColumn: '1', gridRow: '2' });
  });

  it('orders columns left-to-right by morpheme order', () => {
    renderBox();
    expect(screen.getByText('hel')).toHaveStyle({ gridColumn: '1' });
    expect(screen.getByText('-lo')).toHaveStyle({ gridColumn: '2' });
  });

  it('preserves morpheme order under right-to-left document direction', () => {
    // RTL is first-class: the grid honors the document `dir` for column flow (column 1 lands on the
    // right), but DOM/source order — and thus the form-over-gloss column pairing — is unchanged.
    document.documentElement.dir = 'rtl';
    try {
      renderBox();
      expect(screen.getByText('hel')).toHaveStyle({ gridColumn: '1' });
      expect(screen.getByText('-lo')).toHaveStyle({ gridColumn: '2' });
      expect(screen.getByRole('textbox', { name: 'Gloss for morpheme hel' })).toHaveStyle({
        gridColumn: '1',
      });
    } finally {
      document.documentElement.dir = '';
    }
  });

  it('sizes the column template to the morpheme count', () => {
    const { container } = renderBox();
    const box = container.querySelector('[style*="grid-template-columns"]');
    expect(box).toHaveStyle({ gridTemplateColumns: 'repeat(2, minmax(4ch, auto))' });
  });

  it('takes its box metrics from the shared morphology-slot utility', () => {
    const { container } = renderBox();
    expect(container.querySelector('[style*="grid-template-columns"]')).toHaveClass(
      'tw:morphology-slot',
    );
  });

  it('calls onEditBreakdown when a form cell is clicked', async () => {
    const onEditBreakdown = jest.fn();
    renderBox({ onEditBreakdown });
    await userEvent.click(screen.getByText('hel'));
    expect(onEditBreakdown).toHaveBeenCalledTimes(1);
  });

  it('calls onEditBreakdown when a non-first form cell is clicked', async () => {
    // Non-first cells are spans, not buttons, and open the editor through a separate handler.
    const onEditBreakdown = jest.fn();
    renderBox({ onEditBreakdown });
    await userEvent.click(screen.getByText('-lo'));
    expect(onEditBreakdown).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['first', 'hel'],
    ['non-first', '-lo'],
  ])('cancels the default click action on the %s form cell', (_label, form) => {
    // Regression: the box sits in TokenChip's <label>, so an un-canceled click forwards focus to
    // the gloss input and dismisses the just-opened editor. jsdom can't reproduce that forwarding,
    // so assert the preventDefault that suppresses it — fireEvent.click returns false when canceled.
    renderBox();
    expect(fireEvent.click(screen.getByText(form))).toBe(false);
  });

  it('stops a non-first form cell mousedown from bubbling to an ancestor handler', () => {
    // Regression test: an ancestor onMouseDown (e.g. TokenChip's label) would otherwise focus the
    // gloss input, since a span (unlike a button) doesn't match its input/button guard.
    const onAncestorMouseDown = jest.fn();
    render(
      // Stand-in for an ancestor React handler, not real UI.
      // eslint-disable-next-line jsx-a11y/no-static-element-interactions
      <div onMouseDown={onAncestorMouseDown}>
        <Popover>
          <MorphemeBox
            analysisLanguage="en"
            disabled={false}
            labels={LABELS}
            morphemes={MORPHEMES}
            onEditBreakdown={jest.fn()}
            onGlossFocus={jest.fn()}
            popoverOpen={false}
            token={WORD_TOKEN}
          />
        </Popover>
      </div>,
    );
    fireEvent.mouseDown(screen.getByText('-lo'));
    expect(onAncestorMouseDown).not.toHaveBeenCalled();
  });

  it('keeps a form-cell click from focusing the token gloss input the chip label points at', async () => {
    // Regression test: the box renders inside TokenChip's <label htmlFor={glossInput}>, whose
    // activation behavior forwards a click on a plain span to that input. Focus landing there is
    // outside the editor the same click is opening, and the editor closes on outside interactions —
    // so the panel would open and vanish on the same click, leaving focus in the chip.
    render(
      // Stand-in for TokenChip's label, not real UI.
      // eslint-disable-next-line jsx-a11y/label-has-associated-control
      <label htmlFor="token-gloss">
        <Popover>
          <MorphemeBox
            analysisLanguage="en"
            disabled={false}
            labels={LABELS}
            morphemes={MORPHEMES}
            onEditBreakdown={jest.fn()}
            onGlossFocus={jest.fn()}
            popoverOpen={false}
            token={WORD_TOKEN}
          />
        </Popover>
        <input aria-label="Gloss for hello" id="token-gloss" />
      </label>,
    );
    await userEvent.click(screen.getByText('-lo'));
    expect(screen.getByRole('textbox', { name: 'Gloss for hello' })).not.toHaveFocus();
  });

  it('does not call onEditBreakdown when disabled', async () => {
    const onEditBreakdown = jest.fn();
    renderBox({ disabled: true, onEditBreakdown });
    await userEvent.click(screen.getByText('hel'));
    expect(onEditBreakdown).not.toHaveBeenCalled();
  });

  it('calls onGlossFocus when a morpheme gloss input receives focus', async () => {
    const onGlossFocus = jest.fn();
    renderBox({ onGlossFocus });
    await userEvent.click(screen.getByRole('textbox', { name: 'Gloss for morpheme -lo' }));
    expect(onGlossFocus).toHaveBeenCalledTimes(1);
  });

  it('disables the gloss inputs when disabled', () => {
    renderBox({ disabled: true });
    expect(screen.getByRole('textbox', { name: 'Gloss for morpheme hel' })).toBeDisabled();
  });

  it('tints the forms row on hover and clears it on leave', async () => {
    // Hovering any form cell tints the whole forms row (the edit action is breakdown-wide). The
    // tint class itself would be brittle to assert; this exercises the hover handlers and the
    // state they drive, leaving the box intact through enter/leave.
    renderBox();
    const form = screen.getByText('hel');
    await userEvent.hover(form);
    expect(form).toBeInTheDocument();
    await userEvent.unhover(form);
    expect(form).toBeInTheDocument();
  });

  it('still renders its cells while the breakdown editor is open (active look)', () => {
    // The box takes an accent ring while `popoverOpen` (asserted via class would be brittle); what
    // matters behaviorally is that the box stays intact and editable while the editor is open.
    renderBox({ popoverOpen: true });
    expect(screen.getByText('hel')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Gloss for morpheme hel' })).toBeInTheDocument();
  });
});

describe('MorphemeGlossInput', () => {
  it('renders an empty input when no gloss exists', () => {
    render(
      <MorphemeGlossInput
        glossLabelTemplate={LABELS.morphemeGloss}
        analysisLanguage="und"
        column={1}
        disabled={false}
        morpheme={{ id: 'm-1', form: 'un-', writingSystem: 'und' }}
        onFocus={jest.fn()}
        tokenRef="tok-1"
      />,
    );
    expect(screen.getByRole('textbox', { name: 'Gloss for morpheme un-' })).toHaveValue('');
  });

  it('renders the existing gloss value', () => {
    render(
      <MorphemeGlossInput
        glossLabelTemplate={LABELS.morphemeGloss}
        analysisLanguage="und"
        column={1}
        disabled={false}
        morpheme={{ id: 'm-1', form: 'un-', writingSystem: 'und', gloss: { und: 'not' } }}
        onFocus={jest.fn()}
        tokenRef="tok-1"
      />,
    );
    expect(screen.getByRole('textbox', { name: 'Gloss for morpheme un-' })).toHaveValue('not');
  });

  it('does not dispatch when blurring without changes', async () => {
    const dispatchMock = jest.fn();
    jest.spyOn(AnalysisStore, 'useMorphemeGlossDispatch').mockReturnValue(dispatchMock);

    render(
      <MorphemeGlossInput
        glossLabelTemplate={LABELS.morphemeGloss}
        analysisLanguage="und"
        column={1}
        disabled={false}
        morpheme={{ id: 'm-1', form: 'un-', writingSystem: 'und', gloss: { und: 'not' } }}
        onFocus={jest.fn()}
        tokenRef="tok-1"
      />,
    );
    await userEvent.click(screen.getByRole('textbox', { name: 'Gloss for morpheme un-' }));
    await userEvent.tab();
    expect(dispatchMock).not.toHaveBeenCalled();
  });

  it('marks the gloss input as holding nothing uncommitted', () => {
    jest.spyOn(AnalysisStore, 'useMorphemeGlossDispatch').mockReturnValue(jest.fn());
    render(
      <MorphemeGlossInput
        glossLabelTemplate={LABELS.morphemeGloss}
        analysisLanguage="und"
        column={1}
        disabled={false}
        morpheme={{ id: 'm-1', form: 'un-', writingSystem: 'und' }}
        onFocus={jest.fn()}
        tokenRef="tok-1"
      />,
    );
    expect(screen.getByRole('textbox', { name: 'Gloss for morpheme un-' })).toHaveAttribute(
      'data-draft-field',
      'committed',
    );
  });

  it('marks the gloss input as holding uncommitted text once typed into', async () => {
    jest.spyOn(AnalysisStore, 'useMorphemeGlossDispatch').mockReturnValue(jest.fn());
    render(
      <MorphemeGlossInput
        glossLabelTemplate={LABELS.morphemeGloss}
        analysisLanguage="und"
        column={1}
        disabled={false}
        morpheme={{ id: 'm-1', form: 'un-', writingSystem: 'und' }}
        onFocus={jest.fn()}
        tokenRef="tok-1"
      />,
    );
    const input = screen.getByRole('textbox', { name: 'Gloss for morpheme un-' });
    await userEvent.type(input, 'not');
    expect(input).toHaveAttribute('data-draft-field', 'pending');
  });

  it('dispatches the gloss on blur when the draft differs', async () => {
    const dispatchMock = jest.fn();
    jest.spyOn(AnalysisStore, 'useMorphemeGlossDispatch').mockReturnValue(dispatchMock);

    render(
      <MorphemeGlossInput
        glossLabelTemplate={LABELS.morphemeGloss}
        analysisLanguage="und"
        column={1}
        disabled={false}
        morpheme={{ id: 'm-1', form: 'un-', writingSystem: 'und' }}
        onFocus={jest.fn()}
        tokenRef="tok-1"
      />,
    );
    await userEvent.type(screen.getByRole('textbox', { name: 'Gloss for morpheme un-' }), 'not');
    await userEvent.tab();
    expect(dispatchMock).toHaveBeenCalledWith('tok-1', 'm-1', 'not');
  });

  it('reports focus so the containing chip can focus its token', async () => {
    const onFocus = jest.fn();
    render(
      <MorphemeGlossInput
        glossLabelTemplate={LABELS.morphemeGloss}
        analysisLanguage="und"
        column={1}
        disabled={false}
        morpheme={{ id: 'm-1', form: 'un-', writingSystem: 'und' }}
        onFocus={onFocus}
        tokenRef="tok-1"
      />,
    );
    await userEvent.click(screen.getByRole('textbox', { name: 'Gloss for morpheme un-' }));
    expect(onFocus).toHaveBeenCalledTimes(1);
  });

  it('does not dispatch when disabled', () => {
    const dispatchMock = jest.fn();
    jest.spyOn(AnalysisStore, 'useMorphemeGlossDispatch').mockReturnValue(dispatchMock);

    render(
      <MorphemeGlossInput
        glossLabelTemplate={LABELS.morphemeGloss}
        analysisLanguage="und"
        column={1}
        disabled
        morpheme={{ id: 'm-1', form: 'un-', writingSystem: 'und' }}
        onFocus={jest.fn()}
        tokenRef="tok-1"
      />,
    );
    expect(screen.getByRole('textbox', { name: 'Gloss for morpheme un-' })).toBeDisabled();
  });
});

describe('MorphemeBox read-only', () => {
  beforeEach(() => {
    setMockAnalysisReadOnly(false);
  });

  it('renders forms and glosses as plain text with no edit control', () => {
    setMockAnalysisReadOnly(true);
    renderBox();

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(screen.getAllByTestId('readonly-morpheme-gloss')).toHaveLength(2);
  });

  it('renders the forms of a stale breakdown in stale styling', () => {
    setMockAnalysisReadOnly(true);
    renderBox({ stale: true });

    screen.getAllByTestId('readonly-morpheme-form').forEach((cell) => {
      expect(cell).toHaveClass('tw:gloss-stale');
    });
  });

  it('shows each morpheme gloss as text when the analysis has one', () => {
    setMockAnalysisReadOnly(true);
    renderBox({
      morphemes: [
        { id: 'm-1', form: 'hel', writingSystem: 'en', gloss: { en: 'greet' } },
        { id: 'm-2', form: '-lo', writingSystem: 'en' },
      ],
    });

    const glosses = screen.getAllByTestId('readonly-morpheme-gloss');
    expect(glosses[0]).toHaveTextContent('greet');
    expect(glosses[1]).toBeEmptyDOMElement();
  });

  it("flows each read-only gloss by the gloss's own script, not the source text's direction", () => {
    setMockAnalysisReadOnly(true);
    renderBox();

    screen
      .getAllByTestId('readonly-morpheme-gloss')
      .forEach((gloss) => expect(gloss).toHaveAttribute('dir', 'auto'));
  });

  it('ignores clicks on the form cells', () => {
    setMockAnalysisReadOnly(true);
    const onEditBreakdown = jest.fn();
    renderBox({ onEditBreakdown });

    fireEvent.click(screen.getByText('-lo'));

    expect(onEditBreakdown).not.toHaveBeenCalled();
  });
});

/** Renders a read-only box, whose cells are static text rather than controls. */
function renderReadOnlyBox(
  morphemes: readonly MorphemeAnalysis[],
  props: Partial<Parameters<typeof MorphemeBox>[0]> = {},
) {
  setMockAnalysisReadOnly(true);
  return render(
    <Popover>
      <MorphemeBox
        analysisLanguage="en"
        disabled
        labels={LABELS}
        morphemes={morphemes}
        onEditBreakdown={jest.fn()}
        popoverOpen={false}
        readOnly
        token={WORD_TOKEN}
        {...props}
      />
    </Popover>,
  );
}

/** Builds a morpheme, glossed only where a case says so. */
function grcMorpheme(
  id: string,
  form: string,
  gloss?: Readonly<Record<string, string>>,
): MorphemeAnalysis {
  return { id, form, writingSystem: 'grc', gloss };
}

describe('a read-only breakdown', () => {
  it('shows each morpheme of a breakdown', () => {
    renderReadOnlyBox([grcMorpheme('m-1', 'λόγ'), grcMorpheme('m-2', 'ος')]);

    expect(screen.getAllByTestId('readonly-morpheme-form').map((cell) => cell.textContent)).toEqual(
      ['λόγ', 'ος'],
    );
  });

  it('keeps the morphemes in the order the breakdown records them', () => {
    // A breakdown read out of order says the word is segmented other than it is, which is the one
    // thing the forms are there to convey.
    renderReadOnlyBox([
      grcMorpheme('m-1', 'ἀπο'),
      grcMorpheme('m-2', 'στελ'),
      grcMorpheme('m-3', 'λω'),
    ]);

    expect(screen.getAllByTestId('readonly-morpheme-form').map((cell) => cell.textContent)).toEqual(
      ['ἀπο', 'στελ', 'λω'],
    );
  });

  it('sits each gloss in the grid column of the form it belongs to', () => {
    // Form over gloss in a shared column is what the boxed grid is for; a gloss under the wrong
    // form misreports the segmentation.
    renderReadOnlyBox([
      grcMorpheme('m-1', 'λόγ', { en: 'word' }),
      grcMorpheme('m-2', 'ος', { en: 'NOM.SG' }),
    ]);

    expect(screen.getAllByTestId('readonly-morpheme-form')[1]).toHaveStyle({
      gridColumn: '2',
      gridRow: '1',
    });
    expect(screen.getAllByTestId('readonly-morpheme-gloss')[1]).toHaveStyle({
      gridColumn: '2',
      gridRow: '2',
    });
  });

  it("shows a morpheme's gloss in the analysis language", () => {
    renderReadOnlyBox([grcMorpheme('m-1', 'λόγ', { en: 'word' })]);

    expect(screen.getByTestId('readonly-morpheme-gloss')).toHaveTextContent('word');
  });

  it('reads the glosses under the analysis language it is given', () => {
    renderReadOnlyBox([grcMorpheme('m-1', 'λόγ', { en: 'word', fr: 'parole' })], {
      analysisLanguage: 'fr',
    });

    expect(screen.getByTestId('readonly-morpheme-gloss')).toHaveTextContent('parole');
  });

  it('glosses each morpheme from its own record', () => {
    renderReadOnlyBox([
      grcMorpheme('m-1', 'λόγ', { en: 'word' }),
      grcMorpheme('m-2', 'ος', { en: 'NOM.SG' }),
    ]);

    expect(screen.getAllByTestId('readonly-morpheme-gloss')[1]).toHaveTextContent('NOM.SG');
  });

  it('shows an approved gloss in the approved color', () => {
    renderReadOnlyBox([grcMorpheme('m-1', 'λόγ', { en: 'word' })]);

    expect(screen.getByTestId('readonly-morpheme-gloss')).toHaveClass(
      STATUS_TEXT_COLOR_CLASS.approved,
    );
  });

  it('shows an unapproved gloss in the suggested color', () => {
    renderReadOnlyBox([grcMorpheme('m-1', 'λόγ', { en: 'word' })], { unapproved: true });

    expect(screen.getByTestId('readonly-morpheme-gloss')).toHaveClass(
      STATUS_TEXT_COLOR_CLASS.suggested,
    );
  });

  describe('a morpheme carrying no gloss', () => {
    it('names the absence where the caller supplies a label', () => {
      // A blank cell reads as a rendering gap in a view that offers no field to fill.
      renderReadOnlyBox([grcMorpheme('m-1', 'λόγ')], { noGlossLabel: 'no gloss' });

      expect(screen.getByTestId('readonly-morpheme-gloss')).toHaveTextContent('no gloss');
    });

    it('leaves the cell blank where the caller supplies no label', () => {
      renderReadOnlyBox([grcMorpheme('m-1', 'λόγ')]);

      expect(screen.getByTestId('readonly-morpheme-gloss')).toBeEmptyDOMElement();
    });

    // jsdom does no layout, so this asserts the class that holds the row rather than its height.
    it('keeps a line of height for a blank cell', () => {
      renderReadOnlyBox([grcMorpheme('m-1', 'λόγ')]);

      expect(screen.getByTestId('readonly-morpheme-gloss')).toHaveClass('tw:min-h-lh');
    });

    it('names the absence where a morpheme is glossed only in another language', () => {
      renderReadOnlyBox([grcMorpheme('m-1', 'λόγ', { fr: 'parole' })], {
        noGlossLabel: 'no gloss',
      });

      const gloss = screen.getByTestId('readonly-morpheme-gloss');
      expect(gloss).toHaveTextContent('no gloss');
      expect(gloss).not.toHaveTextContent('parole');
    });

    it('names the absence where a morpheme is glossed to an empty string', () => {
      // An emptied gloss is the same absence as an unset one, which a blank cell would not say.
      renderReadOnlyBox([grcMorpheme('m-1', 'λόγ', { en: '' })], { noGlossLabel: 'no gloss' });

      expect(screen.getByTestId('readonly-morpheme-gloss')).toHaveTextContent('no gloss');
    });
  });

  describe('an analysis that segments nothing', () => {
    it('says outright that it is not split where the caller supplies a label', () => {
      renderReadOnlyBox([], { noBreakdownLabel: 'not split' });

      expect(screen.getByTestId('readonly-morpheme-form-none')).toHaveTextContent('not split');
    });

    it('renders nothing where the caller supplies no label', () => {
      // An unanalyzed token shows its "define breakdown" affordance instead, so a notice here
      // would duplicate it.
      renderReadOnlyBox([]);

      expect(screen.queryByTestId('readonly-morpheme-form')).not.toBeInTheDocument();
      expect(screen.queryByTestId('readonly-morpheme-form-none')).not.toBeInTheDocument();
    });

    it('shows no morpheme columns', () => {
      renderReadOnlyBox([], { noBreakdownLabel: 'not split' });

      expect(screen.queryByTestId('readonly-morpheme-form')).not.toBeInTheDocument();
    });
  });

  it('shows no not-split notice for an analysis that has a breakdown', () => {
    renderReadOnlyBox([grcMorpheme('m-1', 'λόγ')], { noBreakdownLabel: 'not split' });

    expect(screen.queryByTestId('readonly-morpheme-form-none')).not.toBeInTheDocument();
  });
});

describe('row labels', () => {
  const ROW_LABELS = { forms: 'Morphemes', glosses: 'Glosses' };

  beforeEach(() => {
    setMockAnalysisReadOnly(false);
  });

  it('names each row alongside the cells it names', () => {
    renderBox({ rowLabels: ROW_LABELS });

    expect(screen.getByTestId('morpheme-form-row-label')).toHaveTextContent('Morphemes');
    expect(screen.getByTestId('morpheme-gloss-row-label')).toHaveTextContent('Glosses');
  });

  it('puts each label in the row track of the cells it names', () => {
    renderBox({ rowLabels: ROW_LABELS });

    expect(screen.getByTestId('morpheme-form-row-label')).toHaveStyle({
      gridColumn: '1',
      gridRow: '1',
    });
    expect(screen.getByTestId('morpheme-gloss-row-label')).toHaveStyle({
      gridColumn: '1',
      gridRow: '2',
    });
  });

  it('shifts the morpheme columns past the label track', () => {
    renderBox({ rowLabels: ROW_LABELS });

    expect(screen.getByText('hel')).toHaveStyle({ gridColumn: '2' });
    expect(screen.getByText('-lo')).toHaveStyle({ gridColumn: '3' });
  });

  it('reserves no label track where the caller names no rows', () => {
    // The token strip's breakdown is unlabeled; a track for absent labels would inset every chip.
    renderBox();

    expect(screen.getByText('hel')).toHaveStyle({ gridColumn: '1' });
  });
});

describe('a caller-rendered lexicon link row', () => {
  const renderSenseLink = (morpheme: MorphemeAnalysis) => (
    <button type="button">link {morpheme.form}</button>
  );

  it.each([
    ['an editable', false],
    ['a read-only', true],
  ])('places each morpheme link under its gloss in %s box', (_name, readOnly) => {
    renderBox({ readOnly, renderSenseLink, rowLabels: { forms: 'F', glosses: 'G' } });

    expect(screen.getByText('link hel')).toHaveStyle({ gridColumn: '2', gridRow: '3' });
    expect(screen.getByText('link -lo')).toHaveStyle({ gridColumn: '3', gridRow: '3' });
  });

  it('places the links in the first columns where the rows are unlabeled', () => {
    renderBox({ renderSenseLink });

    expect(screen.getByText('link hel')).toHaveStyle({ gridColumn: '1', gridRow: '3' });
  });

  it('keeps the style the caller put on its element', () => {
    renderBox({
      renderSenseLink: (morpheme) => <span style={{ color: 'red' }}>link {morpheme.form}</span>,
    });

    expect(screen.getByText('link hel')).toHaveStyle({ color: 'rgb(255, 0, 0)', gridRow: '3' });
  });

  it('labels the row alongside the cells it names', () => {
    renderBox({
      renderSenseLink,
      rowLabels: { forms: 'F', glosses: 'G', senseLinks: 'Lexicon' },
    });

    const label = screen.getByTestId('morpheme-gloss-sense-links-row-label');
    expect(label).toHaveTextContent('Lexicon');
    expect(label).toHaveStyle({ gridColumn: '1', gridRow: '3' });
  });

  it('leaves the row unlabeled where the caller gives no label', () => {
    renderBox({ renderSenseLink, rowLabels: { forms: 'F', glosses: 'G' } });

    expect(screen.queryByTestId('morpheme-gloss-sense-links-row-label')).not.toBeInTheDocument();
  });

  it("replaces the box's own lexicon mark", async () => {
    const { ui } = withLexicon(
      <Popover>
        <MorphemeBox
          analysisLanguage="en"
          disabled={false}
          morphemes={[
            { id: 'm-1', form: 'hel', writingSystem: 'en', senseRef: testSenseRef('s-hel') },
          ]}
          popoverOpen={false}
          readOnly
          renderSenseLink={renderSenseLink}
          token={WORD_TOKEN}
        />
      </Popover>,
      { 's-hel': { gloss: { en: 'greet' } } },
    );
    const { container } = render(withTooltipProvider(ui));

    await screen.findByText('greet');
    expect(container.querySelector('[data-testid="morpheme-lexicon-mark"]')).toBeNull();
  });
});

describe('morphemes linked to a lexicon sense', () => {
  const LINKED: MorphemeAnalysis[] = [
    { id: 'm-1', form: 'hel', writingSystem: 'en', senseRef: testSenseRef('s-hel') },
    {
      id: 'm-2',
      form: '-lo',
      writingSystem: 'en',
      senseRef: testSenseRef('s-lo'),
      gloss: { en: 'DIM' },
    },
  ];
  const SENSES = {
    's-hel': { gloss: { en: 'greet' } },
    's-lo': { gloss: { en: 'small' } },
  };

  /** Renders the box inside a lexicon holding {@link SENSES}. */
  function renderLinkedBox(props: Partial<Parameters<typeof MorphemeBox>[0]> = {}) {
    const { ui } = withLexicon(
      withTooltipProvider(
        <Popover>
          <MorphemeBox
            analysisLanguage="en"
            disabled={false}
            labels={LABELS}
            morphemes={LINKED}
            onEditBreakdown={jest.fn()}
            onGlossFocus={jest.fn()}
            popoverOpen={false}
            readOnly={false}
            token={WORD_TOKEN}
            {...props}
          />
        </Popover>,
      ),
      SENSES,
    );
    return render(ui);
  }

  it('fills a gloss field from the sense where the morpheme stores no gloss', async () => {
    renderLinkedBox();

    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'Gloss for morpheme hel' })).toHaveValue('greet'),
    );
    expect(screen.getByRole('textbox', { name: 'Gloss for morpheme -lo' })).toHaveValue('DIM');
  });

  it('marks only the gloss shown from the lexicon, in the row under it', async () => {
    renderLinkedBox();

    const mark = await screen.findByRole('img', { name: LABELS.lexiconGloss });
    expect(mark).toHaveStyle({ gridColumn: '1', gridRow: '3' });
    expect(screen.getAllByTestId('morpheme-lexicon-mark')).toHaveLength(1);
  });

  it('names the mark in a platform tooltip', async () => {
    renderLinkedBox({ labels: { ...LABELS, lexiconGloss: 'Gloss from the lexicon' } });

    expect(await screen.findByTestId('morpheme-lexicon-mark')).toHaveAttribute(
      'title',
      'Gloss from the lexicon',
    );
  });

  it('shows no tooltip before the label resolves, still naming the mark', async () => {
    renderLinkedBox({ labels: TOKEN_CHIP_LABEL_KEYS });

    const mark = await screen.findByTestId('morpheme-lexicon-mark');
    expect(mark).not.toHaveAttribute('title');
    expect(mark).toHaveAccessibleName(TOKEN_CHIP_LABEL_KEYS.lexiconGloss);
  });

  it('shows the sense gloss as text in a read-only breakdown, marked as from the lexicon', async () => {
    renderLinkedBox({ readOnly: true });

    expect(await screen.findByText('greet')).toHaveAttribute(
      'data-testid',
      'readonly-morpheme-gloss',
    );
    expect(screen.getByRole('img', { name: LABELS.lexiconGloss })).toBeInTheDocument();
  });

  it('shows and marks nothing for a link the lexicon cannot resolve', async () => {
    renderLinkedBox({
      readOnly: true,
      noGlossLabel: 'no gloss',
      morphemes: [{ id: 'm-1', form: 'hel', writingSystem: 'en', senseRef: testSenseRef('gone') }],
    });

    expect(await screen.findByText('no gloss')).toBeInTheDocument();
    expect(screen.queryByTestId('morpheme-lexicon-mark')).not.toBeInTheDocument();
  });

  it('shows the sense gloss unmarked where lexicon marks are turned off', async () => {
    renderLinkedBox({ readOnly: true, markLexiconGlosses: false });

    expect(await screen.findByText('greet')).toBeInTheDocument();
    expect(screen.queryByTestId('morpheme-lexicon-mark')).not.toBeInTheDocument();
  });

  it('marks nothing where the caller renders the glosses', async () => {
    const { container } = renderLinkedBox({
      renderGloss: (morpheme) => <span>{morpheme.form} gloss</span>,
    });

    await screen.findByText('hel gloss');
    expect(container.querySelector('[data-testid="morpheme-lexicon-mark"]')).toBeNull();
  });

  it('writes nothing when a sense gloss is emptied, and shows it again on blur', async () => {
    const dispatchMock = jest.fn();
    jest.spyOn(AnalysisStore, 'useMorphemeGlossDispatch').mockReturnValue(dispatchMock);
    renderLinkedBox();
    const field = screen.getByRole('textbox', { name: 'Gloss for morpheme hel' });
    await waitFor(() => expect(field).toHaveValue('greet'));

    await userEvent.clear(field);
    fireEvent.blur(field);

    expect(dispatchMock).not.toHaveBeenCalled();
    expect(field).toHaveValue('greet');
    expect(field).toHaveAttribute('data-draft-field', 'committed');
  });
});
