import { useLocalizedStrings } from '@papi/frontend/react';
import type { Token } from 'interlinearizer';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from 'platform-bible-react';
import { useState, type MouseEvent, type PointerEvent, type ReactElement } from 'react';
import { useApprovedAnalysisId } from './AnalysisStore';
import type { SidePanelView } from './SidePanelTabs';

/**
 * The attribute that names the word token that an element renders; the menu opens only over such an
 * element.
 */
const WORD_REF_ATTRIBUTE = 'data-word-ref';

const STRING_KEYS = [
  '%interlinearizer_wordMenu_openInCatalog%',
  '%interlinearizer_wordMenu_openInConcordance%',
] as const satisfies `%${string}%`[];

/** A word that the side panel is asked to find the other uses of. */
export type WordToFind = Readonly<{
  surfaceText: string;
  /** The word's approved analysis, which the catalog shows; absent when the word has none. */
  analysisId?: string;
}>;

/** Opens the side panel on `view`, showing the entry for `word`. */
export type OpenWordIn = (view: SidePanelView, word: WordToFind) => void;

/** Props for {@link WordContextMenu}. */
type WordContextMenuProps = Readonly<{
  /** The words the view renders, by token ref. */
  wordTokenByRef: ReadonlyMap<string, Token>;
  onOpenWordIn: OpenWordIn;
  /** The view, as one element that the menu's trigger takes over. */
  children: ReactElement;
}>;

/**
 * Offers to find a right-clicked word's other uses in the analysis catalog or the concordance. A
 * right-click off any word that the view renders keeps the default behavior.
 */
export default function WordContextMenu({
  wordTokenByRef,
  onOpenWordIn,
  children,
}: WordContextMenuProps) {
  const [localizedStrings] = useLocalizedStrings(STRING_KEYS);
  const [tokenRef, setTokenRef] = useState<string>();
  const [pressedOffWord, setPressedOffWord] = useState(false);
  const analysisId = useApprovedAnalysisId(tokenRef);
  const token = tokenRef === undefined ? undefined : wordTokenByRef.get(tokenRef);

  /** The ref of the word that the view renders at `target`, if any. */
  const wordRefAt = (target: EventTarget): string | undefined => {
    /* v8 ignore next -- a press or a right-click always lands on an element */
    if (!(target instanceof Element)) return undefined;
    const ref = target.closest(`[${WORD_REF_ATTRIBUTE}]`)?.getAttribute(WORD_REF_ATTRIBUTE);
    return ref && wordTokenByRef.has(ref) ? ref : undefined;
  };

  const handleContextMenuCapture = (event: MouseEvent) => {
    const ref = wordRefAt(event.target);
    if (ref) setTokenRef(ref);
    // Stopped while capturing, the event never reaches the trigger, which would open the menu.
    else event.stopPropagation();
  };

  // A touch or pen long-press opens the menu with no context-menu event first, so the press itself
  // picks the word. A press off any word disables the trigger until the press ends.
  const handlePointerDown = (event: PointerEvent) => {
    if (event.pointerType === 'mouse') return;
    const ref = wordRefAt(event.target);
    if (ref) setTokenRef(ref);
    setPressedOffWord(!ref);
  };

  const endPress = () => setPressedOffWord(false);

  const openIn = (view: SidePanelView) => {
    /* v8 ignore next -- the menu opens only over a word the view renders */
    if (!token) return;
    onOpenWordIn(view, { surfaceText: token.surfaceText, analysisId });
  };

  return (
    <ContextMenu>
      {/* Undoes the trigger's own class, which makes the view's text unselectable. */}
      <ContextMenuTrigger
        asChild
        className="tw:select-auto"
        disabled={pressedOffWord}
        onContextMenuCapture={handleContextMenuCapture}
        onPointerDown={handlePointerDown}
        onPointerUp={endPress}
        onPointerCancel={endPress}
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={() => openIn('catalog')}>
          {localizedStrings['%interlinearizer_wordMenu_openInCatalog%']}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => openIn('concordance')}>
          {localizedStrings['%interlinearizer_wordMenu_openInConcordance%']}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
