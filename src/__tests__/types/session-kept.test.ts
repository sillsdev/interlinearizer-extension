/// <reference types="jest" />

import { isSessionKept, sessionKept } from '../../types/session-kept';

describe('sessionKept', () => {
  it("keeps an Error's message", () => {
    expect(sessionKept(new Error('refused')).message).toContain('refused');
  });

  it('keeps a thrown string as the message', () => {
    expect(sessionKept('refused').message).toContain('refused');
  });
});

describe('isSessionKept', () => {
  it.each([
    ['as thrown', sessionKept(new Error('refused'))],
    [
      'once it has crossed PAPI as a plain object',
      { message: sessionKept(new Error('refused')).message },
    ],
  ])('recognizes a wrapped failure %s', (_, failure) => {
    expect(isSessionKept(failure)).toBe(true);
  });

  it('recognizes a wrapped failure that arrives as its bare message', () => {
    expect(isSessionKept(sessionKept(new Error('refused')).message)).toBe(true);
  });

  it('rejects a failure that was not wrapped', () => {
    expect(isSessionKept(new Error('refused'))).toBe(false);
  });

  it('rejects a failure that carries no message', () => {
    expect(isSessionKept(undefined)).toBe(false);
  });
});
