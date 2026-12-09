import { logger } from '@papi/frontend';
import type { SenseRef } from 'interlinearizer';
import type { ResolvedSense } from 'interlinearizer/lexicon';
import { senseRefKey } from './sense-ref-key';

/**
 * The senses resolved through one set of connected lexicons. A sense is asked for only when
 * requested, resolved or refreshed, never in bulk. It is asked for again after a look-up for it
 * rejects, and when refreshed.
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
   * Asks the lexicon again for every sense it has answered for, because the lexicon reports no edit
   * to one. Each keeps its answer until the new one arrives, and keeps it when the look-up rejects.
   * An answer is ignored once the answer to a later look-up is kept. Listeners are called only for
   * an answer that differs.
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

/** Creates an empty cache over `resolveSense`. */
export function createSenseCache(
  resolveSense: (ref: SenseRef) => Promise<ResolvedSense | undefined>,
): SenseCache {
  const senses = new Map<string, ResolvedSense | undefined>();
  const refs = new Map<string, SenseRef>();
  const pending = new Map<string, Promise<void>>();
  /** The number of the look-up whose answer is kept, by key; numbers grow with each look-up. */
  const answeredTurns = new Map<string, number>();
  let turns = 0;
  const listeners = new Set<() => void>();

  /**
   * Keeps `sense`, the answer to the look-up numbered `turn`, under `key` unless a later look-up's
   * answer is kept. Calls the listeners when the kept answer changes.
   */
  const keep = (key: string, sense: ResolvedSense | undefined, turn: number): void => {
    if ((answeredTurns.get(key) ?? 0) > turn) return;
    answeredTurns.set(key, turn);
    if (senses.has(key) && JSON.stringify(sense) === JSON.stringify(senses.get(key))) return;
    senses.set(key, sense);
    listeners.forEach((listener) => listener());
  };

  /** Asks the lexicon for `ref` unless it has answered or is being asked already. */
  const load = (ref: SenseRef): Promise<void> => {
    const key = senseRefKey(ref);
    if (senses.has(key)) return Promise.resolve();
    const asking = pending.get(key);
    if (asking) return asking;
    refs.set(key, ref);
    turns += 1;
    const turn = turns;
    const asked = (async () => {
      try {
        keep(key, await resolveSense(ref), turn);
      } catch (e) {
        refs.delete(key);
        logger.debug('Interlinearizer: a lexicon sense could not be resolved', e);
      } finally {
        pending.delete(key);
      }
    })();
    pending.set(key, asked);
    return asked;
  };

  /** Asks the lexicon again for the answered sense under `key`. */
  const reload = async (key: string, ref: SenseRef): Promise<void> => {
    turns += 1;
    const turn = turns;
    try {
      keep(key, await resolveSense(ref), turn);
    } catch (e) {
      logger.debug('Interlinearizer: a lexicon sense could not be resolved', e);
    }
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

    refresh: () => {
      refs.forEach((ref, key) => {
        // A ref still pending has no answer to refresh.
        if (senses.has(key)) reload(key, ref);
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
