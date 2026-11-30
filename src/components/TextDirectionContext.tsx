import { createContext, useContext, type ReactNode } from 'react';

/** Which way a run of text flows. */
export type TextDirection = 'ltr' | 'rtl';

/**
 * Carries the direction of the source text, which can differ from the interface's. A missing
 * provider yields `'ltr'`, so a component can be unit-tested without wiring one.
 */
const TextDirectionContext = createContext<TextDirection>('ltr');

/** Props for {@link TextDirectionProvider}. */
type TextDirectionProviderProps = Readonly<{
  /** The source text's direction. */
  value: TextDirection;
  /** The views that render the source text. */
  children: ReactNode;
}>;

/** Provides the source text's direction to every view rendered beneath it. */
export function TextDirectionProvider({ value, children }: TextDirectionProviderProps) {
  return <TextDirectionContext.Provider value={value}>{children}</TextDirectionContext.Provider>;
}

/** Reads the source text's direction, or `'ltr'` outside a {@link TextDirectionProvider}. */
export function useTextDirection(): TextDirection {
  return useContext(TextDirectionContext);
}
