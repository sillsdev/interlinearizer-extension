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

  describe('resolve', () => {
    it('reads a sense once the lexicon answers, and holds it', async () => {
      const cache = createSenseCache(async () => WATER);

      expect(await cache.resolve(ref('s-1'))).toBe(WATER);
      expect(cache.peek(ref('s-1'))).toBe(WATER);
    });

    it('shares a look-up already under way', async () => {
      const resolveSense = jest.fn(async () => WATER);
      const cache = createSenseCache(resolveSense);

      cache.request(ref('s-1'));
      const sense = await cache.resolve(ref('s-1'));

      expect(sense).toBe(WATER);
      expect(resolveSense).toHaveBeenCalledTimes(1);
    });

    it('reads an answered sense without asking again', async () => {
      const resolveSense = jest.fn(async () => WATER);
      const cache = createSenseCache(resolveSense);
      await cache.resolve(ref('s-1'));

      expect(await cache.resolve(ref('s-1'))).toBe(WATER);
      expect(resolveSense).toHaveBeenCalledTimes(1);
    });

    it('reads nothing after a look-up that rejected', async () => {
      const cache = createSenseCache(async () => {
        throw new Error('unreachable');
      });

      expect(await cache.resolve(ref('s-1'))).toBeUndefined();
    });
  });

  describe('refresh', () => {
    const RIVER: ResolvedSense = { gloss: { en: 'river' } };
    const STREAM: ResolvedSense = { gloss: { en: 'stream' } };

    /** A look-up answer that a test gives itself. */
    function deferred() {
      let resolve: (sense: ResolvedSense | undefined) => void = () => {};
      const promise = new Promise<ResolvedSense | undefined>((_resolve) => {
        resolve = _resolve;
      });
      return { promise, resolve };
    }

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
      const reply = deferred();
      const { cache } = await holdingWater(jest.fn(() => reply.promise));

      cache.refresh([ref('s-1')]);
      await flush();
      const whilePending = cache.peek(ref('s-1'));
      reply.resolve(RIVER);
      await flush();

      expect(whilePending).toBe(WATER);
      expect(cache.peek(ref('s-1'))).toBe(RIVER);
    });

    it('holds a sense that now reads differently, and tells its watchers', async () => {
      const { cache, listener } = await holdingWater(jest.fn(async () => RIVER));

      cache.refresh([ref('s-1')]);
      await flush();

      expect(cache.peek(ref('s-1'))).toBe(RIVER);
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('tells no watcher of a sense that reads as before', async () => {
      const { cache, listener } = await holdingWater(
        jest.fn(async () => ({ gloss: { ...WATER.gloss } })),
      );

      cache.refresh([ref('s-1')]);
      await flush();

      expect(listener).not.toHaveBeenCalled();
    });

    it('keeps a sense whose look-up rejects', async () => {
      const { cache } = await holdingWater(jest.fn(async () => Promise.reject(new Error('lost'))));

      cache.refresh([ref('s-1')]);
      await flush();

      expect(cache.peek(ref('s-1'))).toBe(WATER);
    });

    it('asks again for a sense still pending, keeping the later answer', async () => {
      const first = deferred();
      const resolveSense = jest
        .fn<Promise<ResolvedSense | undefined>, [SenseRef]>()
        .mockImplementationOnce(() => first.promise)
        .mockResolvedValueOnce(RIVER);
      const cache = createSenseCache(resolveSense);
      cache.request(ref('s-1'));

      cache.refresh([ref('s-1')]);
      await flush();
      first.resolve(WATER);
      await flush();

      expect(resolveSense).toHaveBeenCalledTimes(2);
      expect(cache.peek(ref('s-1'))).toBe(RIVER);
    });

    it('asks nothing for a sense never asked for', () => {
      const resolveSense = jest.fn(async () => WATER);
      const cache = createSenseCache(resolveSense);

      cache.refresh([ref('s-1')]);

      expect(resolveSense).not.toHaveBeenCalled();
    });

    it('asks nothing for an answered sense left out of the refresh', async () => {
      const resolveSense = jest.fn<Promise<ResolvedSense | undefined>, [SenseRef]>();
      const { cache } = await holdingWater(resolveSense);
      resolveSense.mockClear();

      cache.refresh([ref('s-2')]);

      expect(resolveSense).not.toHaveBeenCalled();
    });

    it('asks once for a sense named twice', async () => {
      const resolveSense = jest.fn<Promise<ResolvedSense | undefined>, [SenseRef]>();
      const { cache } = await holdingWater(resolveSense);
      resolveSense.mockClear();

      cache.refresh([ref('s-1'), ref('s-1')]);

      expect(resolveSense).toHaveBeenCalledTimes(1);
    });

    it('asks nothing again for a sense whose look-up rejected', async () => {
      const resolveSense = jest.fn(async () => Promise.reject(new Error('lost')));
      const cache = createSenseCache(resolveSense);
      cache.request(ref('s-1'));
      await flush();
      resolveSense.mockClear();

      cache.refresh([ref('s-1')]);

      expect(resolveSense).not.toHaveBeenCalled();
    });

    it.each([
      ['reads differently', RIVER],
      ['reads as before', WATER],
    ])(
      "ignores an answer that arrives after a later refresh's answer that %s",
      async (_case, laterAnswer) => {
        const earlier = deferred();
        const resolveSense = jest.fn<Promise<ResolvedSense | undefined>, [SenseRef]>();
        const { cache } = await holdingWater(resolveSense);
        resolveSense
          .mockImplementationOnce(() => earlier.promise)
          .mockResolvedValueOnce(laterAnswer);
        cache.refresh([ref('s-1')]);
        cache.refresh([ref('s-1')]);
        await flush();

        earlier.resolve(STREAM);
        await flush();

        expect(cache.peek(ref('s-1'))).toBe(laterAnswer);
      },
    );

    it("holds each refresh's answer in turn when they arrive in order", async () => {
      const earlier = deferred();
      const later = deferred();
      const resolveSense = jest.fn<Promise<ResolvedSense | undefined>, [SenseRef]>();
      const { cache } = await holdingWater(resolveSense);
      resolveSense
        .mockImplementationOnce(() => earlier.promise)
        .mockImplementationOnce(() => later.promise);
      cache.refresh([ref('s-1')]);
      cache.refresh([ref('s-1')]);

      earlier.resolve(STREAM);
      await flush();
      expect(cache.peek(ref('s-1'))).toBe(STREAM);
      later.resolve(RIVER);
      await flush();

      expect(cache.peek(ref('s-1'))).toBe(RIVER);
    });
  });
});
