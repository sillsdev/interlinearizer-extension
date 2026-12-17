/// <reference types="jest" />

import { StoreOffError } from '../../types/store-off-error';

describe('StoreOffError', () => {
  it('is an Error named after its class, carrying its message', () => {
    const error = new StoreOffError('off');

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('StoreOffError');
    expect(error.message).toBe('off');
  });
});
