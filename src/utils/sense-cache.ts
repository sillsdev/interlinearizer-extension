import { logger } from '@papi/frontend';
import type { SenseRef } from 'interlinearizer';
import type { ResolvedSense } from 'interlinearizer/lexicon';

/** Holds the place of a sense that has been asked for and not yet answered. */
const PENDING = Symbol('pending');

/**
 * The senses resolved through one set of connected lexicons. A sense is asked for only when
 * requested or refreshed, never in bulk.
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
   * Asks the lexicon again for every sense it has answered for, because the lexicon reports no edit
   * to one. Each keeps its answer until the new one arrives, and keeps it when the look-up rejects.
   * Listeners are called only for an answer that differs.
   */
  refresh: () => void;

  /**
   * Calls `listener` each time the lexicon answers for a sense, whether it has the sense or not,
   * and each time a refreshed answer differs.
   *
   * @returns Stops the calls.
   */
  subscribe: (listener: () => void) => () => void;
};

/** One key per sense, so refs equal in every field share an answer. */
function senseKey({ authority, projectId, senseId }: SenseRef): string {
  return JSON.stringify([authority, projectId, senseId]);
}

/** Creates an empty cache over `resolveSense`. */
export function createSenseCache(
  resolveSense: (ref: SenseRef) => Promise<ResolvedSense | undefined>,
): SenseCache {
  const senses = new Map<string, ResolvedSense | undefined | typeof PENDING>();
  const refs = new Map<string, SenseRef>();
  const listeners = new Set<() => void>();

  /**
   * Asks the lexicon for the sense under `key`, keeping the answer and calling the listeners only
   * when `isNews` accepts it.
   */
  async function lookUp(
    key: string,
    ref: SenseRef,
    isNews: (sense: ResolvedSense | undefined) => boolean,
    onReject: () => void,
  ): Promise<void> {
    try {
      const sense = await resolveSense(ref);
      if (!isNews(sense)) return;
      senses.set(key, sense);
      listeners.forEach((listener) => listener());
    } catch (e) {
      onReject();
      logger.debug('Interlinearizer: a lexicon sense could not be resolved', e);
    }
  }

  return {
    peek: (ref) => {
      const sense = senses.get(senseKey(ref));
      return sense === PENDING ? undefined : sense;
    },

    hasAnswer: (ref) => {
      const key = senseKey(ref);
      return senses.has(key) && senses.get(key) !== PENDING;
    },

    request: (ref) => {
      const key = senseKey(ref);
      if (senses.has(key)) return;
      senses.set(key, PENDING);
      refs.set(key, ref);
      lookUp(
        key,
        ref,
        () => true,
        () => senses.delete(key),
      );
    },

    refresh: () => {
      refs.forEach((ref, key) => {
        // A ref whose look-up rejected has no answer to refresh, so the next request asks again.
        if (!senses.has(key)) return;
        const before = senses.get(key);
        if (before === PENDING) return;
        lookUp(
          key,
          ref,
          (sense) => senses.get(key) === before && JSON.stringify(sense) !== JSON.stringify(before),
          () => {},
        );
      });
    },

    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
