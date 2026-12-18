/// <reference types="jest" />

import { act, renderHook } from '@testing-library/react';
import {
  keepRefusedFreeTranslation,
  resetRefusedFreeTranslationsForTesting,
  useTakeRefusedFreeTranslations,
} from '../../cache/refusedFreeTranslations';

const VERSE_1 = [{ ref: 'GEN 29:1:0' }, { ref: 'GEN 29:1:5' }];
const MERGED = [...VERSE_1, { ref: 'GEN 29:2:0' }];

/**
 * A translation that session `s1` refused for the segment that began at `tokenRef`, in French
 * unless `language` names another.
 */
function refusal(tokenRef: string, text: string, language = 'fr') {
  const segmentId = tokenRef.slice(0, tokenRef.lastIndexOf(':'));
  return { sessionId: 's1', tokenRef, segmentId, language, text, replaced: '' };
}

beforeEach(() => resetRefusedFreeTranslationsForTesting());

describe('useTakeRefusedFreeTranslations', () => {
  it('takes a translation refused before it mounted whose token its segment holds', () => {
    keepRefusedFreeTranslation(refusal('GEN 29:2:0', 'and he saw a well'));
    const take = jest.fn();

    renderHook(() => useTakeRefusedFreeTranslations(MERGED, 's1', 'fr', take));

    expect(take.mock.calls).toStrictEqual([[refusal('GEN 29:2:0', 'and he saw a well')]]);
  });

  it('takes a translation refused after it mounted', () => {
    const take = jest.fn();
    renderHook(() => useTakeRefusedFreeTranslations(MERGED, 's1', 'fr', take));

    act(() => keepRefusedFreeTranslation(refusal('GEN 29:2:0', 'and he saw a well')));

    expect(take.mock.calls).toStrictEqual([[refusal('GEN 29:2:0', 'and he saw a well')]]);
  });

  it('takes several in the order they were refused', () => {
    keepRefusedFreeTranslation(refusal('GEN 29:2:0', 'first'));
    keepRefusedFreeTranslation(refusal('GEN 29:1:5', 'second'));
    const take = jest.fn();

    renderHook(() => useTakeRefusedFreeTranslations(MERGED, 's1', 'fr', take));

    expect(take.mock.calls).toStrictEqual([
      [refusal('GEN 29:2:0', 'first')],
      [refusal('GEN 29:1:5', 'second')],
    ]);
  });

  it('leaves a translation whose token its segment lacks for the segment that holds it', () => {
    keepRefusedFreeTranslation(refusal('GEN 29:2:0', 'and he saw a well'));
    const elsewhere = jest.fn();
    const holder = jest.fn();

    renderHook(() => useTakeRefusedFreeTranslations(VERSE_1, 's1', 'fr', elsewhere));
    renderHook(() => useTakeRefusedFreeTranslations(MERGED, 's1', 'fr', holder));

    expect(elsewhere).not.toHaveBeenCalled();
    expect(holder).toHaveBeenCalledWith(refusal('GEN 29:2:0', 'and he saw a well'));
  });

  it('hands a translation to one segment only', () => {
    keepRefusedFreeTranslation(refusal('GEN 29:2:0', 'and he saw a well'));
    const first = jest.fn();
    const second = jest.fn();

    renderHook(() => useTakeRefusedFreeTranslations(MERGED, 's1', 'fr', first));
    renderHook(() => useTakeRefusedFreeTranslations(MERGED, 's1', 'fr', second));

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
  });

  it('leaves a translation refused in another language for an input showing that language', () => {
    keepRefusedFreeTranslation(refusal('GEN 29:2:0', 'and he saw a well', 'en'));
    const french = jest.fn();
    const english = jest.fn();

    renderHook(() => useTakeRefusedFreeTranslations(MERGED, 's1', 'fr', french));
    renderHook(() => useTakeRefusedFreeTranslations(MERGED, 's1', 'en', english));

    expect(french).not.toHaveBeenCalled();
    expect(english).toHaveBeenCalledTimes(1);
  });

  it('leaves a translation refused in another session for an input of that session', () => {
    keepRefusedFreeTranslation(refusal('GEN 29:2:0', 'and he saw a well'));
    const otherSession = jest.fn();
    const refusingSession = jest.fn();

    renderHook(() => useTakeRefusedFreeTranslations(MERGED, 's2', 'fr', otherSession));
    renderHook(() => useTakeRefusedFreeTranslations(MERGED, 's1', 'fr', refusingSession));

    expect(otherSession).not.toHaveBeenCalled();
    expect(refusingSession).toHaveBeenCalledTimes(1);
  });
});
