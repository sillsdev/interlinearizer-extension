/// <reference types="jest" />

import type { SenseRef } from 'interlinearizer';
import { senseRefKey } from '../../utils/sense-ref-key';

const REF: SenseRef = { authority: 'fw-lite', projectId: 'lex', senseId: 's-1' };

describe('senseRefKey', () => {
  it('keys refs equal in every field alike', () => {
    expect(senseRefKey(REF)).toBe(
      senseRefKey({ senseId: 's-1', projectId: 'lex', authority: 'fw-lite' }),
    );
  });

  it.each<[string, SenseRef]>([
    ['authority', { ...REF, authority: 'other' }],
    ['lexicon project', { ...REF, projectId: undefined }],
    ['sense id', { ...REF, senseId: 's-2' }],
  ])('keys refs differing only in %s apart', (_, other) => {
    expect(senseRefKey(other)).not.toBe(senseRefKey(REF));
  });
});
