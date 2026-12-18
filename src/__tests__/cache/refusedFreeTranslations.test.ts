/// <reference types="jest" />

import { act, renderHook } from '@testing-library/react';
import {
  keepRefusedFreeTranslation,
  resetRefusedFreeTranslationsForTesting,
  useTakeRefusedFreeTranslations,
} from '../../cache/refusedFreeTranslations';

const VERSE_1 = [{ ref: 'GEN 29:1:0' }, { ref: 'GEN 29:1:5' }];
const MERGED = [...VERSE_1, { ref: 'GEN 29:2:0' }];

beforeEach(() => resetRefusedFreeTranslationsForTesting());

describe('useTakeRefusedFreeTranslations', () => {
  it('takes a translation refused before it mounted whose token its segment holds', () => {
    keepRefusedFreeTranslation('GEN 29:2:0', 'and he saw a well');
    const take = jest.fn();

    renderHook(() => useTakeRefusedFreeTranslations(MERGED, take));

    expect(take.mock.calls).toStrictEqual([['and he saw a well']]);
  });

  it('takes a translation refused after it mounted', () => {
    const take = jest.fn();
    renderHook(() => useTakeRefusedFreeTranslations(MERGED, take));

    act(() => keepRefusedFreeTranslation('GEN 29:2:0', 'and he saw a well'));

    expect(take.mock.calls).toStrictEqual([['and he saw a well']]);
  });

  it('takes several in the order they were refused', () => {
    keepRefusedFreeTranslation('GEN 29:2:0', 'first');
    keepRefusedFreeTranslation('GEN 29:1:5', 'second');
    const take = jest.fn();

    renderHook(() => useTakeRefusedFreeTranslations(MERGED, take));

    expect(take.mock.calls).toStrictEqual([['first'], ['second']]);
  });

  it('leaves a translation whose token its segment lacks for the segment that holds it', () => {
    keepRefusedFreeTranslation('GEN 29:2:0', 'and he saw a well');
    const elsewhere = jest.fn();
    const holder = jest.fn();

    renderHook(() => useTakeRefusedFreeTranslations(VERSE_1, elsewhere));
    renderHook(() => useTakeRefusedFreeTranslations(MERGED, holder));

    expect(elsewhere).not.toHaveBeenCalled();
    expect(holder).toHaveBeenCalledWith('and he saw a well');
  });

  it('hands a translation to one segment only', () => {
    keepRefusedFreeTranslation('GEN 29:2:0', 'and he saw a well');
    const first = jest.fn();
    const second = jest.fn();

    renderHook(() => useTakeRefusedFreeTranslations(MERGED, first));
    renderHook(() => useTakeRefusedFreeTranslations(MERGED, second));

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
  });
});
