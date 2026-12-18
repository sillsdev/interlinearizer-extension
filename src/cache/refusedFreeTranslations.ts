import { useEffect, useSyncExternalStore } from 'react';

/** A free translation that the session refused because a boundary edit removed its segment. */
export type RefusedFreeTranslation = Readonly<{
  /** Id of the session that refused it, the only session that may take it back. */
  sessionId: string;
  /** `Token.ref` of the removed segment's first token, which a segment of the new text holds. */
  tokenRef: string;
  /** `Segment.id` of the removed segment. */
  segmentId: string;
  /** BCP 47 tag of the analysis language it was written in. */
  language: string;
  text: string;
  /** The text that the removed segment's input started from, which `text` edited. */
  replaced: string;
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
 * Hands `take`, in the order of refusal, each held free translation that session `sessionId`
 * refused in `language` and whose token lies in `tokens`. Those translations are then no longer
 * held. The check runs again whenever the held translations or any argument changes.
 */
export function useTakeRefusedFreeTranslations(
  tokens: readonly Readonly<{ ref: string }>[],
  sessionId: string,
  language: string,
  take: (translation: RefusedFreeTranslation) => void,
): void {
  const held = useSyncExternalStore(subscribe, () => refused);
  useEffect(() => {
    const refs = new Set(tokens.map(({ ref }) => ref));
    const taken = held.filter(
      (entry) =>
        entry.sessionId === sessionId && entry.language === language && refs.has(entry.tokenRef),
    );
    if (taken.length === 0) return;
    setRefused(refused.filter((entry) => !taken.includes(entry)));
    taken.forEach((translation) => take(translation));
  }, [held, tokens, sessionId, language, take]);
}

/** Lets go of every held free translation. */
export function resetRefusedFreeTranslationsForTesting(): void {
  refused = [];
}
