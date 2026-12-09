/// <reference types="jest" />

import { logger } from '@papi/frontend';
import type { SenseRef } from 'interlinearizer';
import type { ResolvedSense } from 'interlinearizer/lexicon';
import { createSenseCache } from '../../utils/sense-cache';

const WATER: ResolvedSense = { gloss: { en: 'water' } };

function ref(senseId: string, projectId?: string): SenseRef {
  return { authority: 'fw-lite', projectId, senseId };
}

/** Lets pending look-ups settle. */
async function flush() {
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

describe('createSenseCache', () => {
  it('knows nothing of a sense no one has asked for', () => {
    const resolveSense = jest.fn(async () => WATER);
    const cache = createSenseCache(resolveSense);

    expect(cache.peek(ref('s-1'))).toBeUndefined();
    expect(resolveSense).not.toHaveBeenCalled();
  });

  it('holds a sense once the lexicon answers, and tells its watchers', async () => {
    const cache = createSenseCache(async () => WATER);
    const listener = jest.fn();
    cache.subscribe(listener);

    cache.request(ref('s-1'));
    expect(cache.peek(ref('s-1'))).toBeUndefined();
    await flush();

    expect(cache.peek(ref('s-1'))).toBe(WATER);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('asks the lexicon once for refs equal in every field', async () => {
    const resolveSense = jest.fn(async () => WATER);
    const cache = createSenseCache(resolveSense);

    cache.request(ref('s-1', 'lex'));
    cache.request(ref('s-1', 'lex'));
    await flush();
    cache.request(ref('s-1', 'lex'));

    expect(resolveSense).toHaveBeenCalledTimes(1);
  });

  it('asks separately for the same sense id in another lexicon project', async () => {
    const resolveSense = jest.fn(async ({ projectId }: SenseRef) =>
      projectId === 'lex' ? WATER : undefined,
    );
    const cache = createSenseCache(resolveSense);

    cache.request(ref('s-1', 'lex'));
    cache.request(ref('s-1'));
    await flush();

    expect(resolveSense).toHaveBeenCalledTimes(2);
    expect(cache.peek(ref('s-1', 'lex'))).toBe(WATER);
    expect(cache.peek(ref('s-1'))).toBeUndefined();
  });

  it('keeps a miss and tells its watchers, without asking again', async () => {
    const resolveSense = jest.fn(async () => undefined);
    const cache = createSenseCache(resolveSense);
    const listener = jest.fn();
    cache.subscribe(listener);

    cache.request(ref('s-1'));
    await flush();
    cache.request(ref('s-1'));

    expect(listener).toHaveBeenCalledTimes(1);
    expect(resolveSense).toHaveBeenCalledTimes(1);
  });

  describe('hasAnswer', () => {
    it('is false for a sense no one has asked for', () => {
      const cache = createSenseCache(async () => WATER);

      expect(cache.hasAnswer(ref('s-1'))).toBe(false);
    });

    it('is false while the look-up is pending', async () => {
      const cache = createSenseCache(async () => WATER);

      cache.request(ref('s-1'));
      expect(cache.hasAnswer(ref('s-1'))).toBe(false);
      await flush();
    });

    it('is true once the lexicon answers with a sense', async () => {
      const cache = createSenseCache(async () => WATER);

      cache.request(ref('s-1'));
      await flush();

      expect(cache.hasAnswer(ref('s-1'))).toBe(true);
    });

    it('is true once the lexicon answers with no sense', async () => {
      const cache = createSenseCache(async () => undefined);

      cache.request(ref('s-1'));
      await flush();

      expect(cache.hasAnswer(ref('s-1'))).toBe(true);
    });

    it('is false after a look-up that rejected', async () => {
      const cache = createSenseCache(async () => {
        throw new Error('unreachable');
      });

      cache.request(ref('s-1'));
      await flush();

      expect(cache.hasAnswer(ref('s-1'))).toBe(false);
    });
  });

  it('asks again after a lookup that could not get an answer', async () => {
    const resolveSense = jest
      .fn<Promise<ResolvedSense | undefined>, [SenseRef]>()
      .mockRejectedValueOnce(new Error('unreachable'))
      .mockResolvedValueOnce(WATER);
    const cache = createSenseCache(resolveSense);

    cache.request(ref('s-1'));
    await flush();
    expect(cache.peek(ref('s-1'))).toBeUndefined();
    expect(jest.mocked(logger).debug).toHaveBeenCalled();

    cache.request(ref('s-1'));
    await flush();

    expect(cache.peek(ref('s-1'))).toBe(WATER);
  });

  it('stops telling a watcher once it unsubscribes', async () => {
    const cache = createSenseCache(async () => WATER);
    const listener = jest.fn();
    const unsubscribe = cache.subscribe(listener);

    unsubscribe();
    cache.request(ref('s-1'));
    await flush();

    expect(listener).not.toHaveBeenCalled();
  });
});

describe('createSenseCache refresh', () => {
  const RIVER: ResolvedSense = { gloss: { en: 'river' } };

  /** A cache holding WATER for s-1, with a listener subscribed after that first answer. */
  async function holdingWater(resolveSense: jest.Mock<Promise<ResolvedSense | undefined>>) {
    resolveSense.mockResolvedValueOnce(WATER);
    const cache = createSenseCache(resolveSense);
    cache.request(ref('s-1'));
    await flush();
    const listener = jest.fn();
    cache.subscribe(listener);
    return { cache, listener };
  }

  it('keeps the old answer until the refreshed one arrives', async () => {
    const { cache } = await holdingWater(jest.fn(async () => RIVER));

    cache.refresh();

    expect(cache.peek(ref('s-1'))).toBe(WATER);
  });

  it('holds a sense that now reads differently, and tells its watchers', async () => {
    const { cache, listener } = await holdingWater(jest.fn(async () => RIVER));

    cache.refresh();
    await flush();

    expect(cache.peek(ref('s-1'))).toBe(RIVER);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('tells no watcher of a sense that reads as before', async () => {
    const { cache, listener } = await holdingWater(jest.fn(async () => structuredClone(WATER)));

    cache.refresh();
    await flush();

    expect(listener).not.toHaveBeenCalled();
  });

  it('keeps a sense whose look-up rejects', async () => {
    const { cache } = await holdingWater(jest.fn(async () => Promise.reject(new Error('lost'))));

    cache.refresh();
    await flush();

    expect(cache.peek(ref('s-1'))).toBe(WATER);
  });

  it('asks nothing again for a sense still pending', async () => {
    const resolveSense = jest.fn(async () => new Promise<undefined>(() => {}));
    const cache = createSenseCache(resolveSense);
    cache.request(ref('pending'));
    resolveSense.mockClear();

    cache.refresh();

    expect(resolveSense).not.toHaveBeenCalled();
  });

  it('asks nothing again for a sense whose look-up rejected', async () => {
    const resolveSense = jest.fn(async () => Promise.reject(new Error('lost')));
    const cache = createSenseCache(resolveSense);
    cache.request(ref('failed'));
    await flush();
    resolveSense.mockClear();

    cache.refresh();

    expect(resolveSense).not.toHaveBeenCalled();
  });

  // The refreshed answer for s-1 arrives after a newer answer has replaced the one refreshed.
  it('drops a refreshed answer once the sense has changed since the refresh began', async () => {
    let answerRefresh: (sense: ResolvedSense) => void = () => {};
    const resolveSense = jest.fn<Promise<ResolvedSense | undefined>, [SenseRef]>();
    const { cache } = await holdingWater(resolveSense);
    resolveSense
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answerRefresh = resolve;
          }),
      )
      .mockResolvedValueOnce(RIVER);
    cache.refresh();
    cache.refresh();
    await flush();

    answerRefresh({ gloss: { en: 'stale' } });
    await flush();

    expect(cache.peek(ref('s-1'))).toBe(RIVER);
  });
});
