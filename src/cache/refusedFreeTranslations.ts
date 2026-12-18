import { useEffect, useSyncExternalStore } from 'react';

/** A free translation that the session refused because a boundary edit removed its segment. */
export type RefusedFreeTranslation = Readonly<{
  /** `Token.ref` of the removed segment's first token, which a segment of the new text holds. */
  tokenRef: string;
  /** `Segment.id` of the removed segment. */
  segmentId: string;
  /** BCP 47 tag of the analysis language it was written in. */
  language: string;
  text: string;
}>;

let refused: readonly RefusedFreeTranslation[] = [];
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setRefused(next: readonly RefusedFreeTranslation[]): void {
  refused = next;
  listeners.forEach((listener) => listener());
}

/** Holds `translation` until the input of a segment containing its token takes it. */
export function keepRefusedFreeTranslation(translation: RefusedFreeTranslation): void {
  setRefused([...refused, translation]);
}

/**
 * Hands `take` each held free translation in `language` whose token lies in `tokens`, in the order
 * of refusal. Those translations are then no longer held. The check runs again whenever the held
 * translations, `tokens` or `language` change.
 */
export function useTakeRefusedFreeTranslations(
  tokens: readonly Readonly<{ ref: string }>[],
  language: string,
  take: (translation: RefusedFreeTranslation) => void,
): void {
  const held = useSyncExternalStore(subscribe, () => refused);
  useEffect(() => {
    const refs = new Set(tokens.map(({ ref }) => ref));
    const taken = held.filter((entry) => entry.language === language && refs.has(entry.tokenRef));
    if (taken.length === 0) return;
    setRefused(refused.filter((entry) => !taken.includes(entry)));
    taken.forEach((translation) => take(translation));
  }, [held, tokens, language, take]);
}

/** Lets go of every held free translation. */
export function resetRefusedFreeTranslationsForTesting(): void {
  refused = [];
}
