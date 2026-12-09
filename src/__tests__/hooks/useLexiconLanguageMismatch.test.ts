/// <reference types="jest" />

import { logger } from '@papi/frontend';
import { act, renderHook, waitFor } from '@testing-library/react';
import useLexiconLanguageMismatch from '../../hooks/useLexiconLanguageMismatch';
import { createLexiconRegistry, type LexiconRegistry } from '../../utils/lexicon-resolvers';
import { makeWebViewState, nullLexiconResolver } from '../test-helpers';

/** A registry over one lexicon whose analysis languages are read through `listAnalysisLanguages`. */
function registryOver(listAnalysisLanguages: () => Promise<string[] | undefined>): LexiconRegistry {
  return createLexiconRegistry([{ ...nullLexiconResolver, listAnalysisLanguages }]);
}

/** A registry over one lexicon glossing in `languages`. */
function registryGlossingIn(languages: string[]): LexiconRegistry {
  return registryOver(async () => languages);
}

/** Renders the hook over `registry` and `projectLanguages`, either of which a rerender can change. */
function renderMismatch(registry: LexiconRegistry, projectLanguages: readonly string[]) {
  const useWebViewState = makeWebViewState();
  return renderHook(
    (props: { registry: LexiconRegistry; projectLanguages: readonly string[] }) =>
      useLexiconLanguageMismatch(props.registry, props.projectLanguages, useWebViewState),
    { initialProps: { registry, projectLanguages } },
  );
}

describe('useLexiconLanguageMismatch', () => {
  it("reports the lexicon's languages when the project has none of them", async () => {
    const { result } = renderMismatch(registryGlossingIn(['fr', 'es']), ['en']);

    await waitFor(() => expect(result.current.unsharedLanguages).toEqual(['fr', 'es']));
  });

  it('reports nothing when the project shares one of the languages', async () => {
    const listAnalysisLanguages = jest.fn(async () => ['fr', 'en']);
    const { result } = renderMismatch(registryOver(listAnalysisLanguages), ['en']);

    await waitFor(() => expect(listAnalysisLanguages).toHaveBeenCalled());
    await act(async () => {});
    expect(result.current.unsharedLanguages).toEqual([]);
  });

  it("gives the lexicon's languages whether or not the project shares them, and after a dismissal", async () => {
    const { result } = renderMismatch(registryGlossingIn(['fr', 'en']), ['en']);

    await waitFor(() => expect(result.current.lexiconLanguages).toEqual(['fr', 'en']));
    act(() => result.current.onDismiss());
    expect(result.current.lexiconLanguages).toEqual(['fr', 'en']);
  });

  it('treats a regional variant as a different language', async () => {
    const { result } = renderMismatch(registryGlossingIn(['en-US']), ['en']);

    await waitFor(() => expect(result.current.unsharedLanguages).toEqual(['en-US']));
  });

  it('reports nothing while the project languages are unknown', async () => {
    const listAnalysisLanguages = jest.fn(async () => ['fr']);
    const { result } = renderMismatch(registryOver(listAnalysisLanguages), []);

    await waitFor(() => expect(listAnalysisLanguages).toHaveBeenCalled());
    await act(async () => {});
    expect(result.current.unsharedLanguages).toEqual([]);
  });

  it('reports nothing for a lexicon that glosses in no language', async () => {
    const listAnalysisLanguages = jest.fn(async () => []);
    const { result } = renderMismatch(registryOver(listAnalysisLanguages), ['en']);

    await waitFor(() => expect(listAnalysisLanguages).toHaveBeenCalled());
    await act(async () => {});
    expect(result.current.unsharedLanguages).toEqual([]);
  });

  it('reports nothing when no lexicon is connected', async () => {
    const listAnalysisLanguages = jest.fn(async () => undefined);
    const { result } = renderMismatch(registryOver(listAnalysisLanguages), ['en']);

    await waitFor(() => expect(listAnalysisLanguages).toHaveBeenCalled());
    await act(async () => {});
    expect(result.current.unsharedLanguages).toEqual([]);
  });

  it('logs a lexicon whose languages cannot be read, and reports nothing', async () => {
    const { result } = renderMismatch(
      registryOver(async () => {
        throw new Error('lost');
      }),
      ['en'],
    );

    await waitFor(() => expect(logger.warn).toHaveBeenCalled());
    expect(result.current.unsharedLanguages).toEqual([]);
  });

  it("never pairs a newly connected lexicon with the previous one's languages", async () => {
    const { result, rerender } = renderMismatch(registryGlossingIn(['fr']), ['en']);
    await waitFor(() => expect(result.current.unsharedLanguages).toEqual(['fr']));

    rerender({ registry: registryOver(() => new Promise(() => {})), projectLanguages: ['en'] });

    expect(result.current.unsharedLanguages).toEqual([]);
  });

  it("reads the newly connected lexicon's languages", async () => {
    const { result, rerender } = renderMismatch(registryGlossingIn(['fr']), ['en']);
    await waitFor(() => expect(result.current.unsharedLanguages).toEqual(['fr']));

    rerender({ registry: registryGlossingIn(['es']), projectLanguages: ['en'] });

    await waitFor(() => expect(result.current.unsharedLanguages).toEqual(['es']));
  });

  it('drops the languages of a lexicon replaced before they arrive', async () => {
    let answerFirst: (languages: string[]) => void = () => {};
    const first = registryOver(
      () =>
        new Promise((resolve) => {
          answerFirst = resolve;
        }),
    );
    const second = registryOver(() => new Promise(() => {}));
    const { result, rerender } = renderMismatch(first, ['en']);

    rerender({ registry: second, projectLanguages: ['en'] });
    await act(async () => answerFirst(['fr']));
    rerender({ registry: first, projectLanguages: ['en'] });

    expect(result.current.unsharedLanguages).toEqual([]);
  });

  it('withdraws the report once the project takes on one of the languages', async () => {
    const registry = registryGlossingIn(['fr']);
    const { result, rerender } = renderMismatch(registry, ['en']);
    await waitFor(() => expect(result.current.unsharedLanguages).toEqual(['fr']));

    rerender({ registry, projectLanguages: ['en', 'fr'] });

    expect(result.current.unsharedLanguages).toEqual([]);
  });

  describe('dismissal', () => {
    it('withdraws the report once dismissed', async () => {
      const { result } = renderMismatch(registryGlossingIn(['fr']), ['en']);
      await waitFor(() => expect(result.current.unsharedLanguages).toEqual(['fr']));

      act(() => result.current.onDismiss());

      expect(result.current.unsharedLanguages).toEqual([]);
    });

    it("reports again when the project's languages change and still share none", async () => {
      const registry = registryGlossingIn(['fr']);
      const { result, rerender } = renderMismatch(registry, ['en']);
      await waitFor(() => expect(result.current.unsharedLanguages).toEqual(['fr']));
      act(() => result.current.onDismiss());

      rerender({ registry, projectLanguages: ['en', 'de'] });

      expect(result.current.unsharedLanguages).toEqual(['fr']);
    });

    it("reports again when the lexicon's languages change and still share none", async () => {
      const { result, rerender } = renderMismatch(registryGlossingIn(['fr']), ['en']);
      await waitFor(() => expect(result.current.unsharedLanguages).toEqual(['fr']));
      act(() => result.current.onDismiss());

      rerender({ registry: registryGlossingIn(['fr', 'es']), projectLanguages: ['en'] });

      await waitFor(() => expect(result.current.unsharedLanguages).toEqual(['fr', 'es']));
    });
  });
});
