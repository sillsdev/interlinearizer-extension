/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import { useLocalizedStrings } from '@papi/frontend/react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import LexiconLanguagesPopover from '../../../components/controls/LexiconLanguagesPopover';
import type { AnalysisLanguagesChange } from '../../../types/analysis-languages-change';

const LOCALIZED: Record<string, string> = {
  '%interlinearizer_lexiconLanguages_button%': 'Lexicon analysis languages',
  '%interlinearizer_lexiconLanguages_button_warning%':
    "Lexicon doesn't gloss in the primary language",
  '%interlinearizer_lexiconLanguages_heading%': 'The linked lexicon glosses in:',
  '%interlinearizer_lexiconLanguages_primaryMissing%':
    "The primary language, {language}, isn't one of these, so lexicon glosses don't show in it.",
  '%interlinearizer_lexiconLanguages_isPrimary%': 'Primary',
  '%interlinearizer_lexiconLanguages_addLanguage%': 'Add {language}',
  '%interlinearizer_lexiconLanguages_makePrimaryLanguage%': 'Make {language} primary',
  '%interlinearizer_lexiconLanguages_addAll%': 'Add all',
  '%interlinearizer_languageChips_add%': 'Add',
  '%interlinearizer_languageChips_makePrimary%': 'Make primary',
};

const WARNING = "Lexicon doesn't gloss in the primary language";

/**
 * Renders the popover for `languages` against a lexicon glossing in `lexiconLanguages`, and opens
 * it.
 *
 * @returns The change handler, or `undefined` when `editable` is false.
 */
async function openPopover(
  lexiconLanguages: string[],
  languages: string[],
  {
    editable = true,
    disabled = false,
    viewLanguage,
  }: { editable?: boolean; disabled?: boolean; viewLanguage?: string } = {},
) {
  const onChange = editable
    ? jest.fn<Promise<void>, [AnalysisLanguagesChange]>(async () => {})
    : undefined;
  render(
    <LexiconLanguagesPopover
      lexiconLanguages={lexiconLanguages}
      languages={languages}
      locales={['en']}
      viewLanguage={viewLanguage}
      onChange={onChange}
      disabled={disabled}
    />,
  );
  await userEvent.click(screen.getByTestId('lexicon-languages-button'));
  return onChange;
}

describe('LexiconLanguagesPopover', () => {
  beforeEach(() => {
    jest.mocked(useLocalizedStrings).mockReturnValue([LOCALIZED, false]);
  });

  it("is a plain lexicon icon while the primary is one of the lexicon's languages", () => {
    render(<LexiconLanguagesPopover lexiconLanguages={['en', 'fr']} languages={['en']} />);

    expect(screen.getByRole('button', { name: 'Lexicon analysis languages' })).toBeInTheDocument();
    expect(screen.queryByTestId('lexicon-languages-panel')).toBeNull();
  });

  it("warns while the primary isn't one of the lexicon's languages, even if another is", () => {
    render(<LexiconLanguagesPopover lexiconLanguages={['fr']} languages={['en', 'fr']} />);

    expect(screen.getByRole('button', { name: WARNING })).toBeInTheDocument();
  });

  it("lists the lexicon's languages by name and tag, and says why the primary warns", async () => {
    await openPopover(['fr', 'es'], ['en']);

    const panel = screen.getByTestId('lexicon-languages-panel');
    expect(within(panel).getByTestId('lexicon-language-fr')).toHaveTextContent('French fr');
    expect(within(panel).getByTestId('lexicon-language-es')).toHaveTextContent('Spanish es');
    expect(within(panel).getByTestId('lexicon-primary-missing')).toHaveTextContent(
      "The primary language, English, isn't one of these",
    );
  });

  it('marks the primary and offers nothing for it', async () => {
    await openPopover(['en', 'fr'], ['en', 'fr']);

    const primary = screen.getByTestId('lexicon-language-en');
    expect(primary).toHaveTextContent('Primary');
    expect(within(primary).queryByRole('button')).toBeNull();
    expect(screen.queryByTestId('lexicon-primary-missing')).toBeNull();
  });

  it('adds a missing language after the others', async () => {
    const onChange = await openPopover(['fr'], ['en']);

    await userEvent.click(screen.getByRole('button', { name: 'Add French' }));

    expect(onChange).toHaveBeenCalledWith({ analysisLanguages: ['en', 'fr'] });
  });

  it('makes a missing language primary by adding it first', async () => {
    const onChange = await openPopover(['fr'], ['en', 'de']);

    await userEvent.click(screen.getByRole('button', { name: 'Make French primary' }));

    expect(onChange).toHaveBeenCalledWith({ analysisLanguages: ['fr', 'en', 'de'] });
  });

  it('moves a listed language to the front without offering to add it again', async () => {
    const onChange = await openPopover(['fr'], ['en', 'de', 'fr']);

    expect(screen.queryByRole('button', { name: 'Add French' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Make French primary' }));

    expect(onChange).toHaveBeenCalledWith({ analysisLanguages: ['fr', 'en', 'de'] });
  });

  it('shows the new primary in the view, so undoing shows the earlier language again', async () => {
    const onChange = await openPopover(['fr'], ['en', 'de'], { viewLanguage: 'de' });

    await userEvent.click(screen.getByRole('button', { name: 'Make French primary' }));

    expect(onChange).toHaveBeenCalledWith({
      analysisLanguages: ['fr', 'en', 'de'],
      show: { from: 'de', to: 'fr' },
    });
  });

  it("adds a language without changing the view's language", async () => {
    const onChange = await openPopover(['fr', 'en', 'es'], ['en'], { viewLanguage: 'en' });

    await userEvent.click(screen.getByRole('button', { name: 'Add French' }));
    await userEvent.click(screen.getByRole('button', { name: 'Add all' }));

    expect(onChange).toHaveBeenNthCalledWith(1, { analysisLanguages: ['en', 'fr'] });
    expect(onChange).toHaveBeenNthCalledWith(2, { analysisLanguages: ['en', 'fr', 'es'] });
  });

  it('adds every missing language at once, in the lexicon order', async () => {
    const onChange = await openPopover(['fr', 'en', 'es'], ['en']);

    await userEvent.click(screen.getByRole('button', { name: 'Add all' }));

    expect(onChange).toHaveBeenCalledWith({ analysisLanguages: ['en', 'fr', 'es'] });
  });

  it('offers Add all only when more than one language is missing', async () => {
    await openPopover(['fr', 'en'], ['en']);

    expect(screen.queryByRole('button', { name: 'Add all' })).toBeNull();
  });

  it("lists the languages without actions when the project's languages can't change", async () => {
    await openPopover(['fr', 'es'], ['en'], { editable: false });

    const panel = screen.getByTestId('lexicon-languages-panel');
    expect(within(panel).getByTestId('lexicon-language-fr')).toBeInTheDocument();
    expect(within(panel).queryAllByRole('button')).toEqual([]);
  });

  it('disables the actions, though not the list, while they are unavailable', async () => {
    await openPopover(['fr', 'es'], ['en'], { disabled: true });

    expect(screen.getByRole('button', { name: 'Add French' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Make Spanish primary' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Add all' })).toBeDisabled();
  });
});
