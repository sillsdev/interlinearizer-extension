import { logger } from '@papi/frontend';
import type { SenseRef } from 'interlinearizer';
import type { ResolvedSense } from 'interlinearizer/lexicon';
import { senseRefKey } from './sense-ref-key';

/**
 * The senses resolved through one set of connected lexicons. A sense is asked for only when
 * requested or resolved, never in bulk. It is asked for again only after a look-up for it rejects.
 *
 * The answers hold only for the lexicons the cache was created over, so a change of lexicon calls
 * for a fresh cache.
 */
export type SenseCache = {
  /**
   * Reads what is known of `ref` without asking for it.
   *
   * @returns The sense, or `undefined` while it is being asked for, when nothing has asked for it,
   *   after its look-up rejected, or when the lexicon has no such sense.
   */
  peek: (ref: SenseRef) => ResolvedSense | undefined;

  /**
   * Whether the lexicon has answered for `ref`, with a sense or with none.
   *
   * @returns `false` while the look-up is pending, when nothing has asked for `ref`, and after a
   *   look-up that rejected.
   */
  hasAnswer: (ref: SenseRef) => boolean;

  /**
   * Asks the lexicon for `ref` unless `ref` has been asked for already. A look-up that rejects
   * leaves nothing behind, so the next request for `ref` asks again. A look-up that answers
   * `undefined` is kept as a miss.
   */
  request: (ref: SenseRef) => void;

  /**
   * Reads `ref`, asking the lexicon for it unless it has answered already. Shares a look-up already
   * under way.
   *
   * @returns The sense, or `undefined` when the lexicon has no such sense or the look-up rejected.
   */
  resolve: (ref: SenseRef) => Promise<ResolvedSense | undefined>;

  /**
   * Calls `listener` each time the lexicon answers for a sense, whether it has the sense or not.
   *
   * @returns Stops the calls.
   */
  subscribe: (listener: () => void) => () => void;
};

/** Creates an empty cache over `resolveSense`. */
export function createSenseCache(
  resolveSense: (ref: SenseRef) => Promise<ResolvedSense | undefined>,
): SenseCache {
  const senses = new Map<string, ResolvedSense | undefined>();
  const pending = new Map<string, Promise<void>>();
  const listeners = new Set<() => void>();

  /** Asks the lexicon for `ref` unless it has answered or is being asked already. */
  const load = (ref: SenseRef): Promise<void> => {
    const key = senseRefKey(ref);
    if (senses.has(key)) return Promise.resolve();
    const asking = pending.get(key);
    if (asking) return asking;
    const asked = (async () => {
      try {
        const sense = await resolveSense(ref);
        senses.set(key, sense);
        listeners.forEach((listener) => listener());
      } catch (e) {
        logger.debug('Interlinearizer: a lexicon sense could not be resolved', e);
      } finally {
        pending.delete(key);
      }
    })();
    pending.set(key, asked);
    return asked;
  };

  return {
    peek: (ref) => senses.get(senseRefKey(ref)),

    hasAnswer: (ref) => senses.has(senseRefKey(ref)),

    request: (ref) => {
      load(ref);
    },

    resolve: async (ref) => {
      await load(ref);
      return senses.get(senseRefKey(ref));
    },

    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
