import { useEffect } from 'react';
import useLatestRef from './useLatestRef';

/** What {@link useAttentionJumpKeys} binds the shortcuts to. */
type AttentionJumpKeysOptions = Readonly<{
  next: () => void;
  previous: () => void;
}>;

/**
 * Binds Alt+Page Down and Alt+Page Up, anywhere in the WebView, to the jumps to the next and
 * previous segment needing attention. Paratext 9 gives the same keys to its jumps between
 * unfinished verses. The keys work in a text field too, which has no use of its own for them.
 */
export default function useAttentionJumpKeys(options: AttentionJumpKeysOptions): void {
  const optionsRef = useLatestRef(options);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== 'PageDown' && event.key !== 'PageUp') return;
      event.preventDefault();
      // A held key would send a jump per repeat, racing past segments the reader never sees.
      if (event.repeat) return;
      if (event.key === 'PageDown') optionsRef.current.next();
      else optionsRef.current.previous();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [optionsRef]);
}
