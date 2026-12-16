import { useLocalizedStrings } from '@papi/frontend/react';
import type { Token } from 'interlinearizer';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from 'platform-bible-react';
import { useState, type MouseEvent, type ReactElement } from 'react';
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
  const analysisId = useApprovedAnalysisId(tokenRef);
  const token = tokenRef === undefined ? undefined : wordTokenByRef.get(tokenRef);

  const handleContextMenuCapture = (event: MouseEvent) => {
    const { target } = event;
    /* v8 ignore next -- a right-click always lands on an element */
    if (!(target instanceof Element)) return;
    const ref = target.closest(`[${WORD_REF_ATTRIBUTE}]`)?.getAttribute(WORD_REF_ATTRIBUTE);
    if (ref && wordTokenByRef.has(ref)) setTokenRef(ref);
    // Stopped while capturing, the event never reaches the trigger, which would open the menu.
    else event.stopPropagation();
  };

  const openIn = (view: SidePanelView) => {
    /* v8 ignore next -- the menu opens only over a word the view renders */
    if (!token) return;
    onOpenWordIn(view, { surfaceText: token.surfaceText, analysisId });
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild onContextMenuCapture={handleContextMenuCapture}>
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
