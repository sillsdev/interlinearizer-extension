import { useEffect, useSyncExternalStore } from 'react';

/** A free translation that the session refused because a boundary edit removed its segment. */
type RefusedFreeTranslation = Readonly<{
  /** `Token.ref` of the removed segment's first token, which a segment of the new text holds. */
  tokenRef: string;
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

/**
 * Holds `text`, refused for a removed segment that began at `tokenRef`, until the segment that now
 * holds that token takes the text.
 */
export function keepRefusedFreeTranslation(tokenRef: string, text: string): void {
  setRefused([...refused, { tokenRef, text }]);
}

/**
 * Hands `take` the text of each held free translation whose token lies in `tokens`, in the order of
 * refusal. Those translations are then no longer held. The check runs again whenever the held
 * translations or `tokens` change.
 */
export function useTakeRefusedFreeTranslations(
  tokens: readonly Readonly<{ ref: string }>[],
  take: (text: string) => void,
): void {
  const held = useSyncExternalStore(subscribe, () => refused);
  useEffect(() => {
    const refs = new Set(tokens.map(({ ref }) => ref));
    const taken = held.filter(({ tokenRef }) => refs.has(tokenRef));
    if (taken.length === 0) return;
    setRefused(refused.filter((entry) => !taken.includes(entry)));
    taken.forEach(({ text }) => take(text));
  }, [held, tokens, take]);
}

/** Lets go of every held free translation. */
export function resetRefusedFreeTranslationsForTesting(): void {
  refused = [];
}
