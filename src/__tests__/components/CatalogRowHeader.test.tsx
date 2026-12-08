/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SenseCandidate, SenseQuery } from 'interlinearizer/lexicon';
import { TooltipProvider } from 'platform-bible-react';
import type { ComponentProps } from 'react';
import CatalogRowHeader, {
  CATALOG_DETAIL_ID,
  ROW_HEADER_STRING_KEYS,
} from '../../components/CatalogRowHeader';
import {
  EmptyAnalysisProvider,
  TEST_LEXICON_AUTHORITY,
  testSenseRef,
  withLexicon,
} from './test-helpers';

/**
 * Each key resolving to itself, except those that fill in placeholders, such as the check box's
 * label, which names the row's form and gloss.
 */
const STRINGS = {
  ...Object.fromEntries(ROW_HEADER_STRING_KEYS.map((k) => [k, k])),
  '%interlinearizer_analysisCatalog_check%': 'Select {form}: {gloss}',
  '%interlinearizer_analysisCatalog_senseDiffers%': 'Lexicon says {gloss}',
};

/** The lexicon every header is rendered under. */
const SENSES = { 's-word': { gloss: { en: 'word' } } };

/** The row a header shows. */
type HeaderRow = ComponentProps<typeof CatalogRowHeader>['row'];

/** A row of one analysis, carrying only what a case sets beyond its form and gloss. */
function row(overrides: Partial<HeaderRow> = {}): HeaderRow {
  return {
    analysisId: 'ta-1',
    surfaceText: 'λόγος',
    gloss: 'word',
    usageCount: 0,
    usageCountInBook: 0,
    staleCount: 0,
    ...overrides,
  };
}

/** A search hit for the sense `senseId`. */
function candidate(senseId: string): SenseCandidate {
  return {
    gloss: { en: senseId },
    entryRef: { authority: TEST_LEXICON_AUTHORITY, entryId: `e-${senseId}` },
    senseRef: testSenseRef(senseId),
  };
}

/**
 * The header, unpicked and checkable, with every callback stubbed unless a test says otherwise. The
 * lexicon can search when `search` is given; `readOnly` makes the analysis read-only.
 */
function renderHeader(
  overrides: Partial<ComponentProps<typeof CatalogRowHeader>> = {},
  lexicon: Readonly<{
    readOnly?: boolean;
    search?: (query: SenseQuery) => Promise<SenseCandidate[]>;
  }> = {},
) {
  const props = {
    row: row(),
    analysisLanguage: 'en',
    usageCountInBookLabel: 'uses in Genesis',
    isSelected: false,
    onSelect: jest.fn(),
    isNotInText: false,
    isChecked: false,
    onCheckedChange: jest.fn(),
    onLinkSense: jest.fn(),
    onUnlinkSense: jest.fn(),
    onAdoptSenseGloss: jest.fn(),
    localizedStrings: STRINGS,
    ...overrides,
  };
  const { ui, resolveSense } = withLexicon(
    <EmptyAnalysisProvider analysisLanguage="en" readOnly={lexicon.readOnly}>
      <TooltipProvider>
        <CatalogRowHeader {...props} />
      </TooltipProvider>
    </EmptyAnalysisProvider>,
    SENSES,
    lexicon.search,
  );
  render(ui);
  return { ...props, resolveSense };
}

describe('CatalogRowHeader', () => {
  it('names the analysis by its surface form and gloss', () => {
    renderHeader();

    expect(screen.getByTestId('catalog-row-surface')).toHaveTextContent('λόγος');
    expect(screen.getByTestId('catalog-row-gloss')).toHaveTextContent('word');
  });

  it('offers the surface form and gloss in full, both being truncated to one line', () => {
    renderHeader();

    expect(screen.getByTestId('catalog-row-surface')).toHaveAttribute('title', 'λόγος');
    expect(screen.getByTestId('catalog-row-gloss')).toHaveAttribute('title', 'word');
  });

  it('marks a missing gloss with the localized placeholder', () => {
    renderHeader({
      row: row({ gloss: '' }),
      localizedStrings: { ...STRINGS, '%interlinearizer_analysisCatalog_noGloss%': '(none)' },
    });

    expect(screen.getByTestId('catalog-row-gloss')).toHaveTextContent('(none)');
  });

  it('marks a missing gloss with a dash until the placeholder resolves', () => {
    renderHeader({ row: row({ gloss: '' }) });

    expect(screen.getByTestId('catalog-row-gloss')).toHaveTextContent('—');
  });

  it('leaves a gloss unmarked when its analysis links to no lexicon sense', () => {
    const { resolveSense } = renderHeader({}, { readOnly: true });

    expect(screen.queryByTestId('catalog-sense-link')).not.toBeInTheDocument();
    expect(resolveSense).not.toHaveBeenCalled();
  });

  it('marks a gloss whose analysis links to a sense glossed the same', async () => {
    const { resolveSense } = renderHeader(
      { row: row({ glossSenseRef: testSenseRef('s-word') }) },
      { readOnly: true },
    );

    await waitFor(() => expect(resolveSense).toHaveBeenCalled());
    // An agreeing sense marks the row just as a pending one does, so wait out the lookup itself.
    await act(async () => {
      await resolveSense.mock.results[0].value;
    });
    const mark = screen.getByTestId('catalog-sense-link');
    expect(mark).toHaveAttribute('data-differs', 'false');
    expect(mark).toHaveTextContent('%interlinearizer_analysisCatalog_senseLinked%');
  });

  it("shows the linked sense's gloss where the analysis stores none, marked as from the lexicon", async () => {
    renderHeader(
      { row: row({ gloss: '', glossSenseRef: testSenseRef('s-word') }) },
      { readOnly: true },
    );

    await waitFor(() => expect(screen.getByTestId('catalog-row-gloss')).toHaveTextContent('word'));
    expect(screen.getByTestId('catalog-sense-link')).toHaveTextContent(
      '%interlinearizer_analysisCatalog_senseGloss%',
    );
  });

  it("marks a typed gloss that differs from its linked sense's, naming the sense's", async () => {
    renderHeader(
      { row: row({ gloss: 'utterance', glossSenseRef: testSenseRef('s-word') }) },
      { readOnly: true },
    );

    await waitFor(() => expect(screen.getByTestId('book-alert-icon')).toBeInTheDocument());
    expect(screen.getByTestId('catalog-row-gloss')).toHaveTextContent('utterance');
    expect(screen.getByTestId('catalog-sense-link')).toHaveTextContent('Lexicon says word');
  });

  it('marks a link the lexicon cannot resolve as a link and nothing more', async () => {
    const { resolveSense } = renderHeader(
      { row: row({ gloss: '', glossSenseRef: testSenseRef('gone') }) },
      { readOnly: true },
    );

    await waitFor(() => expect(resolveSense).toHaveBeenCalled());
    await act(async () => {
      await resolveSense.mock.results[0].value;
    });
    expect(screen.getByTestId('catalog-row-gloss')).toHaveTextContent('—');
    expect(screen.getByTestId('catalog-sense-link')).toHaveTextContent(
      '%interlinearizer_analysisCatalog_senseLinked%',
    );
  });

  describe('the lexicon link control', () => {
    const search = async () => [candidate('s-other')];

    it('sits beside the surface form, outside the row button', async () => {
      renderHeader({ row: row({ glossSenseRef: testSenseRef('s-word') }) });

      const control = await screen.findByTestId('catalog-sense-control');
      const button = screen.getByTestId('catalog-row-button');
      expect(button).not.toContainElement(control);
      expect(control.parentElement).toBe(button.parentElement);
    });

    it('does not pick the row when clicked', async () => {
      const { onSelect } = renderHeader({}, { search });

      await userEvent.click(screen.getByTestId('catalog-sense-control'));

      expect(onSelect).not.toHaveBeenCalled();
    });

    it('is offered to link an unlinked analysis the lexicon can search for', () => {
      renderHeader({}, { search });

      expect(screen.getByTestId('catalog-sense-control')).toHaveAccessibleName(
        '%interlinearizer_analysisCatalog_senseAddLink%',
      );
    });

    it('is absent from an unlinked analysis the lexicon cannot search for', () => {
      renderHeader();

      expect(screen.queryByTestId('catalog-sense-control')).not.toBeInTheDocument();
      expect(screen.queryByTestId('catalog-sense-link')).not.toBeInTheDocument();
    });

    it('is only a mark on a read-only analysis', () => {
      renderHeader({}, { readOnly: true, search });

      expect(screen.queryByTestId('catalog-sense-control')).not.toBeInTheDocument();
    });

    it('links the analysis to the sense picked from a search', async () => {
      const { onLinkSense } = renderHeader({}, { search });

      await userEvent.click(screen.getByTestId('catalog-sense-control'));
      await userEvent.click(await screen.findByTestId('catalog-sense-candidate'));

      expect(onLinkSense).toHaveBeenCalledWith(candidate('s-other'));
    });

    it('adopts the sense gloss, and unlinks, through the linked analysis', async () => {
      const { onAdoptSenseGloss, onUnlinkSense } = renderHeader({
        row: row({ gloss: 'utterance', glossSenseRef: testSenseRef('s-word') }),
      });

      await userEvent.click(await screen.findByTestId('catalog-sense-control'));
      await userEvent.click(screen.getByText('%interlinearizer_analysisCatalog_senseAdoptGloss%'));
      await userEvent.click(screen.getByTestId('catalog-sense-control'));
      await userEvent.click(screen.getByText('%interlinearizer_analysisCatalog_senseUnlink%'));

      expect(onAdoptSenseGloss).toHaveBeenCalledWith('word');
      expect(onUnlinkSense).toHaveBeenCalledWith();
    });
  });

  it('spells out what each usage count means for assistive tech', () => {
    renderHeader({ row: row({ usageCount: 5, usageCountInBook: 2 }) });

    expect(screen.getByTestId('catalog-row-usage-count')).toHaveTextContent(
      '5 %interlinearizer_analysisCatalog_usageCount%',
    );
    expect(screen.getByTestId('catalog-row-usage-count-in-book')).toHaveTextContent(
      '2 uses in Genesis',
    );
  });

  it('names each count on hover', () => {
    renderHeader({
      row: row({ staleCount: 1 }),
      localizedStrings: {
        ...STRINGS,
        '%interlinearizer_analysisCatalog_usageCount%': 'uses',
        '%interlinearizer_analysisCatalog_staleCount%': 'stale',
      },
    });

    expect(screen.getByTestId('catalog-row-usage-count')).toHaveAttribute('title', 'uses');
    expect(screen.getByTestId('catalog-row-usage-count-in-book')).toHaveAttribute(
      'title',
      'uses in Genesis',
    );
    expect(screen.getByTestId('catalog-row-stale-count')).toHaveAttribute('title', 'stale');
  });

  it('counts the places the analysis went stale at', () => {
    renderHeader({ row: row({ staleCount: 2 }) });

    expect(screen.getByTestId('catalog-row-stale-count')).toHaveTextContent('2');
  });

  it('shows no stale count for an analysis with none', () => {
    renderHeader();

    expect(screen.queryByTestId('catalog-row-stale-count')).not.toBeInTheDocument();
  });

  it('marks an analysis whose form the text lacks', () => {
    renderHeader({ isNotInText: true });

    expect(screen.getByTestId('catalog-row-not-in-text')).toHaveTextContent(
      '%interlinearizer_analysisCatalog_notInText%',
    );
  });

  it('leaves unmarked an analysis whose form the text holds', () => {
    renderHeader();

    expect(screen.queryByTestId('catalog-row-not-in-text')).not.toBeInTheDocument();
  });

  it('leaves the row button unlabeled so that its own content names it', () => {
    renderHeader();

    expect(screen.getByTestId('catalog-row-button')).not.toHaveAttribute('aria-label');
  });

  it('leaves a row that is not picked unmarked', () => {
    renderHeader();

    expect(screen.getByTestId('catalog-row-button')).not.toHaveAttribute('aria-current');
  });

  it('marks the picked row as current', () => {
    renderHeader({ isSelected: true });

    expect(screen.getByTestId('catalog-row-button')).toHaveAttribute('aria-current', 'true');
  });

  it('names the detail pane as what the row controls', () => {
    renderHeader();

    expect(screen.getByTestId('catalog-row-button')).toHaveAttribute(
      'aria-controls',
      CATALOG_DETAIL_ID,
    );
  });

  it('asks for the row to be picked', async () => {
    const { onSelect } = renderHeader();

    await userEvent.click(screen.getByTestId('catalog-row-button'));

    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('labels the check box with the form and gloss it selects', () => {
    renderHeader();

    expect(screen.getByTestId('catalog-row-check')).toHaveAccessibleName('Select λόγος: word');
  });

  it('labels the check box of an analysis with no gloss by the placeholder', () => {
    renderHeader({
      row: row({ gloss: '' }),
      localizedStrings: { ...STRINGS, '%interlinearizer_analysisCatalog_noGloss%': '(none)' },
    });

    expect(screen.getByTestId('catalog-row-check')).toHaveAccessibleName('Select λόγος: (none)');
  });

  it('shows the row as checked', () => {
    renderHeader({ isChecked: true });

    expect(screen.getByTestId('catalog-row-check')).toBeChecked();
  });

  it('asks for the row to be checked by its analysis', async () => {
    const { onCheckedChange } = renderHeader();

    await userEvent.click(screen.getByTestId('catalog-row-check'));

    expect(onCheckedChange).toHaveBeenCalledWith('ta-1', true);
  });

  it('offers no check box without a way to report it', () => {
    renderHeader({ onCheckedChange: undefined });

    expect(screen.queryByTestId('catalog-row-check')).not.toBeInTheDocument();
  });
});
