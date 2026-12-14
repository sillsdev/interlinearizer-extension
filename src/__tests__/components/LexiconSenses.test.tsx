/// <reference types="jest" />

import { logger } from '@papi/frontend';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { SenseRef } from 'interlinearizer';
import type { ResolvedSense, SenseQuery } from 'interlinearizer/lexicon';
import type { ReactNode } from 'react';
import {
  LexiconSensesProvider,
  useDisplayedGloss,
  useEntrySenses,
  useLexiconSearch,
  useLinkedGloss,
} from '../../components/LexiconSenses';
import { createLexiconRegistry } from '../../utils/lexicon-resolvers';
import { createSenseCache } from '../../utils/sense-cache';
import { nullLexiconResolver } from '../test-helpers';
import { stubLexiconRegistry, TEST_LEXICON_AUTHORITY, testSenseRef } from './test-helpers';

const SENSES = {
  's-1': { gloss: { en: 'water', fr: 'eau' } },
  's-padded': { gloss: { en: ' water ' } },
};

/** Renders {@link useDisplayedGloss} inside a lexicon holding {@link SENSES}. */
function renderDisplayedGloss(gloss: string, senseRef: SenseRef | undefined, language = 'en') {
  const { registry, resolveSense } = stubLexiconRegistry(SENSES);
  const wrapper = ({ children }: Readonly<{ children: ReactNode }>) => (
    <LexiconSensesProvider registry={registry}>{children}</LexiconSensesProvider>
  );
  const rendered = renderHook(() => useDisplayedGloss(gloss, senseRef, language), { wrapper });
  return { ...rendered, resolveSense };
}

describe('useDisplayedGloss', () => {
  it('shows the stored gloss without asking the lexicon', () => {
    const { result, resolveSense } = renderDisplayedGloss('stored', testSenseRef('s-1'));

    expect(result.current).toEqual({ text: 'stored', fromLexicon: false });
    expect(resolveSense).not.toHaveBeenCalled();
  });

  it("shows the linked sense's gloss where none is stored", async () => {
    const { result } = renderDisplayedGloss('', testSenseRef('s-1'));

    await waitFor(() => expect(result.current).toEqual({ text: 'water', fromLexicon: true }));
  });

  it("shows the sense's gloss in the language asked for", async () => {
    const { result } = renderDisplayedGloss('', testSenseRef('s-1'), 'fr');

    await waitFor(() => expect(result.current.text).toBe('eau'));
  });

  it('shows nothing where the sense has no gloss in the language asked for', async () => {
    const { result, resolveSense } = renderDisplayedGloss('', testSenseRef('s-1'), 'de');

    await waitFor(() => expect(resolveSense).toHaveBeenCalled());
    expect(result.current).toEqual({ text: '', fromLexicon: false });
  });

  it('shows nothing for a link the lexicon has no sense for', async () => {
    const { result, resolveSense } = renderDisplayedGloss('', testSenseRef('gone'));

    await waitFor(() => expect(resolveSense).toHaveBeenCalled());
    expect(result.current).toEqual({ text: '', fromLexicon: false });
  });

  it('shows nothing for a foreign link, which never reaches the lexicon', async () => {
    const { result, resolveSense } = renderDisplayedGloss('', {
      authority: 'elsewhere',
      senseId: 's-1',
    });

    await waitFor(() => expect(result.current.text).toBe(''));
    expect(resolveSense).not.toHaveBeenCalled();
  });

  it('shows nothing for an analysis with neither a gloss nor a link', () => {
    const { result } = renderDisplayedGloss('', undefined);

    expect(result.current).toEqual({ text: '', fromLexicon: false });
  });

  it('shows nothing outside any lexicon', async () => {
    const { result } = renderHook(() => useDisplayedGloss('', testSenseRef('s-1'), 'en'));

    await waitFor(() => expect(result.current).toEqual({ text: '', fromLexicon: false }));
  });

  it('asks again once a different lexicon is connected', async () => {
    const first = stubLexiconRegistry({ 's-1': { gloss: { en: 'water' } } });
    const second = stubLexiconRegistry({ 's-1': { gloss: { en: 'rain' } } });
    let { registry } = first;
    const wrapper = ({ children }: Readonly<{ children: ReactNode }>) => (
      <LexiconSensesProvider registry={registry}>{children}</LexiconSensesProvider>
    );
    const { result, rerender } = renderHook(
      () => useDisplayedGloss('', testSenseRef('s-1'), 'en'),
      { wrapper },
    );
    await waitFor(() => expect(result.current.text).toBe('water'));

    registry = second.registry;
    rerender();

    await waitFor(() => expect(result.current.text).toBe('rain'));
    expect(first.resolveSense).toHaveBeenCalledTimes(1);
  });

  it('shows the answer that a cache passed to the provider already holds, without asking again', async () => {
    const { registry, resolveSense } = stubLexiconRegistry({ 's-1': { gloss: { en: 'water' } } });
    const cache = createSenseCache(registry.resolveSense);
    await cache.resolve(testSenseRef('s-1'));
    const wrapper = ({ children }: Readonly<{ children: ReactNode }>) => (
      <LexiconSensesProvider registry={registry} senses={cache}>
        {children}
      </LexiconSensesProvider>
    );

    const { result } = renderHook(() => useDisplayedGloss('', testSenseRef('s-1'), 'en'), {
      wrapper,
    });

    expect(result.current).toEqual({ text: 'water', fromLexicon: true });
    expect(resolveSense).toHaveBeenCalledTimes(1);
  });
});

/** Renders {@link useLinkedGloss} inside a lexicon holding {@link SENSES}. */
function renderLinkedGloss(gloss: string, senseRef: SenseRef | undefined, language = 'en') {
  const { registry, resolveSense } = stubLexiconRegistry(SENSES);
  const wrapper = ({ children }: Readonly<{ children: ReactNode }>) => (
    <LexiconSensesProvider registry={registry}>{children}</LexiconSensesProvider>
  );
  const rendered = renderHook(() => useLinkedGloss(gloss, senseRef, language), { wrapper });
  return { ...rendered, resolveSense };
}

describe('useLinkedGloss', () => {
  it('asks for the sense even where a gloss is stored', async () => {
    const { result } = renderLinkedGloss('water', testSenseRef('s-1'));

    await waitFor(() => expect(result.current.senseGloss).toBe('water'));
    expect(result.current).toMatchObject({ text: 'water', fromLexicon: false, differs: false });
  });

  it("reports a stored gloss that differs from the sense's", async () => {
    const { result } = renderLinkedGloss('liquid', testSenseRef('s-1'));

    await waitFor(() => expect(result.current.differs).toBe(true));
    expect(result.current).toMatchObject({ text: 'liquid', senseGloss: 'water' });
  });

  it('ignores whitespace around the stored gloss when comparing them', async () => {
    const { result } = renderLinkedGloss(' water ', testSenseRef('s-1'));

    await waitFor(() => expect(result.current.senseGloss).toBe('water'));
    expect(result.current.differs).toBe(false);
  });

  it("ignores whitespace around the sense's gloss when comparing them", async () => {
    const { result } = renderLinkedGloss('water', testSenseRef('s-padded'));

    await waitFor(() => expect(result.current.senseGloss).toBe(' water '));
    expect(result.current.differs).toBe(false);
  });

  it("shows the sense's gloss where none is stored, with nothing to differ from", async () => {
    const { result } = renderLinkedGloss('', testSenseRef('s-1'));

    await waitFor(() => expect(result.current.fromLexicon).toBe(true));
    expect(result.current).toMatchObject({ text: 'water', differs: false });
  });

  it('reports no difference where the sense has no gloss in the language asked for', async () => {
    const { result, resolveSense } = renderLinkedGloss('Wasser', testSenseRef('s-1'), 'de');

    await waitFor(() => expect(resolveSense).toHaveBeenCalled());
    // The sense resolves to no gloss here, just as a pending one shows none, so wait out the lookup.
    await act(async () => {
      await resolveSense.mock.results[0].value;
    });
    expect(result.current).toMatchObject({ senseGloss: '', differs: false });
  });

  it('asks for nothing without a link', () => {
    const { result, resolveSense } = renderLinkedGloss('water', undefined);

    expect(result.current).toEqual({
      text: 'water',
      fromLexicon: false,
      senseGloss: '',
      differs: false,
      lexiconAnswered: false,
      senseFound: false,
    });
    expect(resolveSense).not.toHaveBeenCalled();
  });

  it('reports the lexicon as answered once it has the sense', async () => {
    const { result } = renderLinkedGloss('', testSenseRef('s-1'));

    expect(result.current.lexiconAnswered).toBe(false);
    await waitFor(() => expect(result.current.lexiconAnswered).toBe(true));
  });

  it('reports the lexicon as answered when it has no such sense', async () => {
    const { result } = renderLinkedGloss('', testSenseRef('gone'));

    await waitFor(() => expect(result.current.lexiconAnswered).toBe(true));
  });

  it('reports the sense found once the lexicon has it', async () => {
    const { result } = renderLinkedGloss('', testSenseRef('s-1'));

    expect(result.current.senseFound).toBe(false);
    await waitFor(() => expect(result.current.senseFound).toBe(true));
  });

  it('reports no sense found when the lexicon has no such sense', async () => {
    const { result } = renderLinkedGloss('', testSenseRef('gone'));

    await waitFor(() => expect(result.current.lexiconAnswered).toBe(true));
    expect(result.current.senseFound).toBe(false);
  });

  it('reports no answer for a foreign link', async () => {
    const { result, resolveSense } = renderLinkedGloss('', {
      authority: 'elsewhere',
      senseId: 's-1',
    });

    await waitFor(() => expect(result.current.text).toBe(''));
    expect(result.current.lexiconAnswered).toBe(false);
    expect(resolveSense).not.toHaveBeenCalled();
  });

  it('reports no answer when the look-up fails', async () => {
    const resolveSense = jest.fn().mockRejectedValue(new Error('unreachable'));
    const registry = createLexiconRegistry([
      { ...nullLexiconResolver, authorities: [TEST_LEXICON_AUTHORITY], resolveSense },
    ]);
    const wrapper = ({ children }: Readonly<{ children: ReactNode }>) => (
      <LexiconSensesProvider registry={registry}>{children}</LexiconSensesProvider>
    );
    const { result } = renderHook(() => useLinkedGloss('', testSenseRef('s-1'), 'en'), {
      wrapper,
    });

    await waitFor(() => expect(resolveSense).toHaveBeenCalled());
    await act(async () => {
      await resolveSense.mock.results[0].value.catch(() => {});
    });
    expect(result.current.lexiconAnswered).toBe(false);
  });

  it('reports no answer outside any lexicon', async () => {
    const { result } = renderHook(() => useLinkedGloss('', testSenseRef('s-1'), 'en'));

    expect(result.current.lexiconAnswered).toBe(false);
  });
});

describe('useLexiconSearch', () => {
  const CANDIDATE = {
    gloss: { en: 'water' },
    entryRef: { authority: TEST_LEXICON_AUTHORITY, entryId: 'e-1' },
    senseRef: testSenseRef('s-1'),
  };

  /** A wrapper connecting the lexicons `resolvers`. */
  function connecting(...resolvers: Parameters<typeof createLexiconRegistry>[0]) {
    const registry = createLexiconRegistry(resolvers);
    return function Wrapper({ children }: Readonly<{ children: ReactNode }>) {
      return <LexiconSensesProvider registry={registry}>{children}</LexiconSensesProvider>;
    };
  }

  it('is unavailable outside any lexicon', () => {
    const { result } = renderHook(() => useLexiconSearch());

    expect(result.current).toBeUndefined();
  });

  it('is unavailable when no connected lexicon can search', () => {
    const { result } = renderHook(() => useLexiconSearch(), {
      wrapper: connecting(nullLexiconResolver),
    });

    expect(result.current).toBeUndefined();
  });

  it('searches through the first lexicon that can', async () => {
    const searchSenses = jest.fn(async () => [CANDIDATE]);
    const { result } = renderHook(() => useLexiconSearch(), {
      wrapper: connecting(nullLexiconResolver, {
        ...nullLexiconResolver,
        capabilities: { ...nullLexiconResolver.capabilities, search: true },
        searchSenses,
      }),
    });
    const query: SenseQuery = { text: 'wat', field: 'gloss', exact: true, writingSystem: 'en' };

    await expect(result.current?.(query)).resolves.toEqual([CANDIDATE]);
    expect(searchSenses).toHaveBeenCalledWith(query);
  });

  it('keeps one function across renders while the lexicons stay the same', () => {
    const { result, rerender } = renderHook(() => useLexiconSearch(), {
      wrapper: connecting({
        ...nullLexiconResolver,
        capabilities: { ...nullLexiconResolver.capabilities, search: true },
      }),
    });
    const first = result.current;

    rerender();

    expect(result.current).toBe(first);
  });
});

describe('useEntrySenses', () => {
  it('lists no senses outside any lexicon', async () => {
    const { result } = renderHook(() => useEntrySenses());

    await expect(result.current(testSenseRef('s-1'))).resolves.toBeUndefined();
  });

  it('lists the senses through the lexicon that minted the ref', async () => {
    const senses = [
      {
        gloss: { en: 'water' },
        entryRef: { authority: TEST_LEXICON_AUTHORITY, entryId: 'e-1' },
        senseRef: testSenseRef('s-1'),
      },
    ];
    const listEntrySenses = jest.fn(async () => senses);
    const registry = createLexiconRegistry([
      { ...nullLexiconResolver, authorities: [TEST_LEXICON_AUTHORITY], listEntrySenses },
    ]);
    const { result } = renderHook(() => useEntrySenses(), {
      wrapper: ({ children }: Readonly<{ children: ReactNode }>) => (
        <LexiconSensesProvider registry={registry}>{children}</LexiconSensesProvider>
      ),
    });

    await expect(result.current(testSenseRef('s-1'))).resolves.toBe(senses);
    expect(listEntrySenses).toHaveBeenCalledWith(testSenseRef('s-1'));
  });
});

describe('LexiconSensesProvider on a reported edit', () => {
  /**
   * Shows s-1's gloss under a provider whose lexicon reports edits through `reportEdit`, once the
   * gloss has arrived.
   */
  async function renderShowingSense() {
    const senses: Record<string, ResolvedSense> = { 's-1': { gloss: { en: 'water' } } };
    const editListeners = new Set<(refs: SenseRef[]) => void>();
    const unsubscribe = jest.fn(async () => true);
    const resolveSense = jest.fn(async ({ senseId }: SenseRef) => senses[senseId]);
    const registry = createLexiconRegistry([
      {
        ...nullLexiconResolver,
        authorities: [TEST_LEXICON_AUTHORITY],
        resolveSense,
        subscribeToEdits: async (callback) => {
          editListeners.add(callback);
          return async () => {
            editListeners.delete(callback);
            return unsubscribe();
          };
        },
      },
    ]);
    const wrapper = ({ children }: Readonly<{ children: ReactNode }>) => (
      <LexiconSensesProvider registry={registry}>{children}</LexiconSensesProvider>
    );
    const rendered = renderHook(() => useDisplayedGloss('', testSenseRef('s-1'), 'en'), {
      wrapper,
    });
    await waitFor(() => expect(rendered.result.current.text).toBe('water'));
    const reportEdit = (refs: SenseRef[]) => editListeners.forEach((listener) => listener(refs));
    return { ...rendered, senses, reportEdit, editListeners, unsubscribe, resolveSense };
  }

  it('shows a sense the lexicon reports edited', async () => {
    const { result, senses, reportEdit } = await renderShowingSense();
    senses['s-1'] = { gloss: { en: 'river' } };

    await act(async () => {
      reportEdit([testSenseRef('s-1')]);
    });

    await waitFor(() => expect(result.current.text).toBe('river'));
  });

  it('keeps showing a sense the lexicon does not report edited', async () => {
    const { result, senses, reportEdit } = await renderShowingSense();
    senses['s-1'] = { gloss: { en: 'river' } };

    await act(async () => {
      reportEdit([testSenseRef('s-2')]);
    });

    expect(result.current.text).toBe('water');
  });

  it('closes its watch once unmounted', async () => {
    const { unmount, editListeners, unsubscribe } = await renderShowingSense();

    unmount();

    await waitFor(() => expect(unsubscribe).toHaveBeenCalled());
    expect(editListeners.size).toBe(0);
  });

  it('asks nothing for an edit reported while its watch closes', async () => {
    const { unmount, reportEdit, resolveSense } = await renderShowingSense();
    resolveSense.mockClear();

    unmount();
    reportEdit([testSenseRef('s-1')]);

    expect(resolveSense).not.toHaveBeenCalled();
  });

  it('logs a watch that fails to close', async () => {
    const { unmount, unsubscribe } = await renderShowingSense();
    unsubscribe.mockRejectedValueOnce(new Error('gone'));

    unmount();

    await waitFor(() =>
      expect(logger.debug).toHaveBeenCalledWith(
        'Interlinearizer: a lexicon watch did not close',
        expect.any(Error),
      ),
    );
  });
});
