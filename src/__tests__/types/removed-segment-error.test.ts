/// <reference types="jest" />

import { isRemovedSegmentError, RemovedSegmentError } from '../../types/removed-segment-error';

describe('RemovedSegmentError', () => {
  it('names the segment that the text no longer has', () => {
    const error = new RemovedSegmentError('GEN 29:2');

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('RemovedSegmentError');
    expect(error.message).toBe('Interlinearizer: the text no longer has segment GEN 29:2');
  });
});

describe('isRemovedSegmentError', () => {
  it('recognizes the error as thrown', () => {
    expect(isRemovedSegmentError(new RemovedSegmentError('GEN 29:2'))).toBe(true);
  });

  it('recognizes a plain error that carries its message', () => {
    expect(isRemovedSegmentError(new Error(new RemovedSegmentError('GEN 29:2').message))).toBe(
      true,
    );
  });

  it('recognizes its bare message', () => {
    expect(isRemovedSegmentError(new RemovedSegmentError('GEN 29:2').message)).toBe(true);
  });

  it('does not recognize another error', () => {
    expect(isRemovedSegmentError(new Error('read-only'))).toBe(false);
  });
});
