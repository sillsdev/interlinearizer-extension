/// <reference types="jest" />

import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as AnalysisStore from '../../components/AnalysisStore';
import WordContextMenu from '../../components/WordContextMenu';
import { makeWordToken } from '../test-helpers';
import { mockKeyAsValueLocalizedStrings } from './test-helpers';

jest.mock('../../components/AnalysisStore');

const BEGINNING = makeWordToken('GEN 1:1:0', 'beginning');

const WORD_TOKEN_BY_REF = new Map([[BEGINNING.ref, BEGINNING]]);

const onOpenWordIn = jest.fn();

beforeEach(() => {
  mockKeyAsValueLocalizedStrings();
});

/**
 * Renders the menu over a word chip, a stretch of view that is no word, and a word that the view
 * does not render.
 */
function renderMenu() {
  render(
    <WordContextMenu wordTokenByRef={WORD_TOKEN_BY_REF} onOpenWordIn={onOpenWordIn}>
      <div>
        <span data-word-ref={BEGINNING.ref}>
          <span>beginning</span>
        </span>
        <span>gap</span>
        <span data-word-ref="GEN 1:1:9">unloaded</span>
      </div>
    </WordContextMenu>,
  );
}

/** How long the trigger waits before a held pen opens the menu, as the stubbed trigger does. */
const LONG_PRESS_MS = 700;

/** Holds a pen on the element showing `text` until the trigger's long press opens the menu. */
function longPress(text: string) {
  jest.useFakeTimers();
  try {
    fireEvent.pointerDown(screen.getByText(text), { pointerType: 'pen' });
    act(() => {
      jest.advanceTimersByTime(LONG_PRESS_MS);
    });
    fireEvent.pointerUp(screen.getByText(text), { pointerType: 'pen' });
  } finally {
    jest.useRealTimers();
  }
}

/** Right-clicks the element showing `text`. */
async function rightClick(text: string) {
  await userEvent.pointer({ keys: '[MouseRight]', target: screen.getByText(text) });
}

describe('WordContextMenu', () => {
  // The return value of fireEvent, which user-event does not expose, says whether the default ran.
  it('leaves the default menu to a right-click off any word', () => {
    renderMenu();

    const defaultRan = fireEvent.contextMenu(screen.getByText('gap'));

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(defaultRan).toBe(true);
  });

  it('leaves the default menu to a right-click on a word the view does not render', async () => {
    renderMenu();

    await rightClick('unloaded');

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it.each([
    ['%interlinearizer_wordMenu_openInCatalog%', 'catalog'],
    ['%interlinearizer_wordMenu_openInConcordance%', 'concordance'],
  ])('%s opens the %s on the word and its approved analysis', async (label, view) => {
    jest
      .spyOn(AnalysisStore, 'useApprovedAnalysisId')
      .mockImplementation((tokenRef) => (tokenRef === BEGINNING.ref ? 'ta-beginning' : undefined));
    renderMenu();
    await rightClick('beginning');

    await userEvent.click(screen.getByRole('menuitem', { name: label }));

    expect(onOpenWordIn).toHaveBeenCalledWith(view, {
      surfaceText: 'beginning',
      analysisId: 'ta-beginning',
    });
  });

  it('hands over a word with no approved analysis without an analysis id', async () => {
    renderMenu();
    await rightClick('beginning');

    await userEvent.click(
      screen.getByRole('menuitem', { name: '%interlinearizer_wordMenu_openInCatalog%' }),
    );

    expect(onOpenWordIn).toHaveBeenCalledWith('catalog', {
      surfaceText: 'beginning',
      analysisId: undefined,
    });
  });

  it('keeps the view text selectable', () => {
    renderMenu();

    expect(screen.getByText('gap').parentElement).toHaveClass('tw:select-auto');
  });

  it('opens the menu on a word held with a pen', async () => {
    renderMenu();
    longPress('beginning');

    await userEvent.click(
      screen.getByRole('menuitem', { name: '%interlinearizer_wordMenu_openInCatalog%' }),
    );

    expect(onOpenWordIn).toHaveBeenCalledWith('catalog', {
      surfaceText: 'beginning',
      analysisId: undefined,
    });
  });

  it('opens no menu on a pen held off any word, even after a right-click on a word', async () => {
    renderMenu();
    await rightClick('beginning');
    await userEvent.click(
      screen.getByRole('menuitem', { name: '%interlinearizer_wordMenu_openInCatalog%' }),
    );

    longPress('gap');

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('opens the menu on a right-click after a pen lifts off a gap', async () => {
    renderMenu();
    longPress('gap');

    await rightClick('beginning');

    expect(screen.getByRole('menu')).toBeInTheDocument();
  });
});
