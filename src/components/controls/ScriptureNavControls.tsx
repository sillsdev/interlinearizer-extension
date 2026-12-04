import { useLocalizedStrings, useRecentScriptureRefs } from '@papi/frontend/react';
import {
  BOOK_CHAPTER_CONTROL_STRING_KEYS,
  BookChapterControl,
  BookChapterControlProps,
} from 'platform-bible-react';
import { useMemo } from 'react';

/**
 * Localized string keys for {@link BookChapterControl}, hoisted to module scope so the array
 * reference passed to `useLocalizedStrings` is stable across renders (a fresh array each render
 * would make the hook re-fetch every render).
 */
const STRING_KEYS = [...BOOK_CHAPTER_CONTROL_STRING_KEYS];

type ScriptureNavControlsProps = Pick<BookChapterControlProps, 'scrRef' | 'handleSubmit'> & {
  /** Books the picker offers; the whole canon when `undefined`. */
  activeBookIds?: string[];
};

/**
 * Renders a {@link BookChapterControl} for jumping to a reference, supplying the control's localized
 * strings and recent references.
 */
export default function ScriptureNavControls({
  scrRef,
  handleSubmit,
  activeBookIds,
}: ScriptureNavControlsProps) {
  const [localizedStrings] = useLocalizedStrings(STRING_KEYS);
  const { recentScriptureRefs: recentRefs, addRecentScriptureRef: onAddRecentRef } =
    useRecentScriptureRefs();
  const getActiveBookIds = useMemo(
    () => (activeBookIds ? () => activeBookIds : undefined),
    [activeBookIds],
  );

  return (
    <BookChapterControl
      getActiveBookIds={getActiveBookIds}
      handleSubmit={handleSubmit}
      localizedStrings={localizedStrings}
      onAddRecentSearch={onAddRecentRef}
      recentSearches={recentRefs}
      scrRef={scrRef}
    />
  );
}
