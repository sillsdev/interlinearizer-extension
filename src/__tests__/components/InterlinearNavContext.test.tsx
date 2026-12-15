/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import type { SerializedVerseRef } from '@sillsdev/scripture';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import {
  INTERNAL_NAV_TTL_MS,
  InterlinearNavProvider,
  landedSegmentId,
  useInterlinearNav,
  usePublishedFocus,
  useReaderSegmentIndex,
} from '../../components/InterlinearNavContext';
import { RECENTER_FADE_MS } from '../../components/recenter-fade';
import {
  makeScrollGroupHook,
  makeVerseBook,
  outlineOf,
  tokenRefOf,
  type ScrollGroupTuple,
} from '../test-helpers';

/** Renders {@link useInterlinearNav} inside a provider wired to the given scroll-group hook. */
function renderNav(hook: () => ScrollGroupTuple) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <InterlinearNavProvider useWebViewScrollGroupScrRef={hook}>{children}</InterlinearNavProvider>
  );
  return renderHook(() => useInterlinearNav(), { wrapper });
}

/**
 * Renders the nav hook with a scroll-group stub whose reference can be restaged between rerenders,
 * so a cross-book navigation can be simulated. A fresh object identity is required on each change
 * so the provider adopts it as a new `scrRef`.
 */
function renderNavMutable(initial: SerializedVerseRef) {
  let current = initial;
  const hook = (): ScrollGroupTuple => [current, () => {}, undefined, () => {}, undefined];
  const wrapper = ({ children }: { children: ReactNode }) => (
    <InterlinearNavProvider useWebViewScrollGroupScrRef={hook}>{children}</InterlinearNavProvider>
  );
  const result = renderHook(() => useInterlinearNav(), { wrapper });
  return {
    ...result,
    setRef: (next: SerializedVerseRef) => {
      current = next;
    },
  };
}

describe('InterlinearNavContext', () => {
  it('exposes the host reference and scroll-group plumbing verbatim', () => {
    const setScrRef = jest.fn();
    const setScrollGroupId = jest.fn();
    const ref: SerializedVerseRef = { book: 'GEN', chapterNum: 3, verseNum: 4 };
    const { result } = renderNav(makeScrollGroupHook(ref, setScrRef, 2, setScrollGroupId));

    expect(result.current.scrRef).toEqual(ref);
    expect(result.current.scrollGroupId).toBe(2);

    act(() => result.current.navigate({ book: 'MAT', chapterNum: 1, verseNum: 1 }));
    expect(setScrRef).toHaveBeenCalledWith({ book: 'MAT', chapterNum: 1, verseNum: 1 });

    act(() => result.current.setScrollGroupId(3));
    expect(setScrollGroupId).toHaveBeenCalledWith(3);
  });

  it('passes a verse-level reference through to scrRef unchanged', () => {
    const ref: SerializedVerseRef = { book: 'GEN', chapterNum: 3, verseNum: 4 };
    const { result } = renderNav(makeScrollGroupHook(ref));

    expect(result.current.scrRef).toEqual(ref);
  });

  it('passes a chapter-level (verse 0) reference through to scrRef unchanged', () => {
    // Verse 0 is a real verse (a Psalm superscription), so it passes through unmapped here. The
    // loader resolves it to verse 1 only when the loaded book has no verse-0 segment.
    const ref: SerializedVerseRef = { book: 'GEN', chapterNum: 3, verseNum: 0 };
    const { result } = renderNav(makeScrollGroupHook(ref));

    expect(result.current.scrRef).toEqual(ref);
  });

  it('passes a same-chapter verse-0 reference through to scrRef (host < from verse 1)', () => {
    // Verse 0 is a real, focusable verse (a chapter superscription), so a verse-0 reference for the
    // chapter already shown passes through verbatim rather than being held on the current verse. This
    // is the host's `<` (previous-verse) from verse 1: it must land on the superscription, which the
    // loader resolves from verse 0 (or back to verse 1 when the chapter has no verse-0 segment).
    const { result, setRef, rerender } = renderNavMutable({
      book: 'GEN',
      chapterNum: 3,
      verseNum: 1,
    });
    expect(result.current.scrRef).toEqual({ book: 'GEN', chapterNum: 3, verseNum: 1 });

    act(() => setRef({ book: 'GEN', chapterNum: 3, verseNum: 0 }));
    rerender();

    expect(result.current.scrRef).toEqual({ book: 'GEN', chapterNum: 3, verseNum: 0 });
  });

  it('passes a verse-0 reference for a different chapter through as a real chapter jump', () => {
    // A verse-0 reference for a chapter other than the one shown is a genuine chapter navigation, not
    // an echo, so it is honored as verse 0 (the loader maps it to verse 1 if that chapter has no
    // verse-0 segment).
    const { result, setRef, rerender } = renderNavMutable({
      book: 'GEN',
      chapterNum: 3,
      verseNum: 7,
    });

    act(() => setRef({ book: 'GEN', chapterNum: 4, verseNum: 0 }));
    rerender();

    expect(result.current.scrRef).toEqual({ book: 'GEN', chapterNum: 4, verseNum: 0 });
  });

  describe('duplicate host deliveries', () => {
    it('keeps scrRef identity when the host re-sends a value-equal reference', () => {
      // The scripture picker fires each external navigation twice in quick succession, the second
      // delivery being a fresh object with identical content. The provider must hand back the
      // previously adopted object so the duplicate is invisible to consumers (no context-value
      // change, no re-render churn mid-recenter).
      const { result, setRef, rerender } = renderNavMutable({
        book: 'GEN',
        chapterNum: 3,
        verseNum: 7,
      });
      const before = result.current.scrRef;

      act(() => setRef({ book: 'GEN', chapterNum: 3, verseNum: 7 }));
      rerender();

      expect(result.current.scrRef).toBe(before);
    });

    it('treats a verse-0 chapter jump and its verse-1 form as two distinct deliveries', () => {
      // A chapter jump can arrive as a verse-0 reference followed by an explicit verse-1 reference.
      // Verse 0 and verse 1 are now distinct verses (verse 0 is the superscription), so the second
      // delivery is a genuine move to verse 1 rather than a deduped duplicate.
      const { result, setRef, rerender } = renderNavMutable({
        book: 'GEN',
        chapterNum: 3,
        verseNum: 7,
      });

      act(() => setRef({ book: 'GEN', chapterNum: 4, verseNum: 0 }));
      rerender();
      expect(result.current.scrRef).toEqual({ book: 'GEN', chapterNum: 4, verseNum: 0 });

      act(() => setRef({ book: 'GEN', chapterNum: 4, verseNum: 1 }));
      rerender();

      expect(result.current.scrRef).toEqual({ book: 'GEN', chapterNum: 4, verseNum: 1 });
    });

    it('reuses the previous reference when a duplicate differs only in the verse segment string', () => {
      // The host fills the optional `verse` field inconsistently across its duplicate deliveries.
      // Nothing in the extension consumes it, so a delivery naming the same book/chapter/verse
      // must dedupe regardless.
      const initial: SerializedVerseRef = { book: 'GEN', chapterNum: 3, verseNum: 7, verse: '7' };
      const { result, setRef, rerender } = renderNavMutable(initial);

      act(() => setRef({ book: 'GEN', chapterNum: 3, verseNum: 7, verse: '7a' }));
      rerender();

      expect(result.current.scrRef).toBe(initial);
    });

    it('reuses the previous reference when a duplicate differs only in versification', () => {
      // Same rationale as the `verse` field: `versificationStr` arrives inconsistently on the
      // duplicate deliveries and is never consumed, so it must not defeat the dedup.
      const initial: SerializedVerseRef = {
        book: 'GEN',
        chapterNum: 3,
        verseNum: 7,
        versificationStr: 'English',
      };
      const { result, setRef, rerender } = renderNavMutable(initial);

      act(() =>
        setRef({ book: 'GEN', chapterNum: 3, verseNum: 7, versificationStr: 'Septuagint' }),
      );
      rerender();

      expect(result.current.scrRef).toBe(initial);
    });
  });

  it('throws when used outside a provider', () => {
    expect(() => renderHook(() => useInterlinearNav())).toThrow(
      'useInterlinearNav must be used within an InterlinearNavProvider',
    );
  });

  describe('navigation origin classification', () => {
    it('marks an internal navigation as consumable exactly once', () => {
      const { result } = renderNav(
        makeScrollGroupHook({ book: 'GEN', chapterNum: 1, verseNum: 1 }),
      );
      const target: SerializedVerseRef = { book: 'MAT', chapterNum: 5, verseNum: 3 };

      act(() => result.current.navigate(target, 'internal'));
      // First consume matches and clears; a second consume of the same verse is now external.
      expect(result.current.consumeInternalNav(target)).toBe(true);
      expect(result.current.consumeInternalNav(target)).toBe(false);
    });

    it('does not mark an external (default) navigation as internal', () => {
      const { result } = renderNav(
        makeScrollGroupHook({ book: 'GEN', chapterNum: 1, verseNum: 1 }),
      );
      const target: SerializedVerseRef = { book: 'MAT', chapterNum: 5, verseNum: 3 };

      act(() => result.current.navigate(target));
      expect(result.current.consumeInternalNav(target)).toBe(false);
    });

    it('returns false when consuming a verse that was never marked internal', () => {
      const { result } = renderNav(
        makeScrollGroupHook({ book: 'GEN', chapterNum: 1, verseNum: 1 }),
      );
      expect(result.current.consumeInternalNav({ book: 'LUK', chapterNum: 2, verseNum: 1 })).toBe(
        false,
      );
    });

    it('keeps distinct internal marks for rapid successive internal navigations', () => {
      const { result } = renderNav(
        makeScrollGroupHook({ book: 'GEN', chapterNum: 1, verseNum: 1 }),
      );
      const a: SerializedVerseRef = { book: 'GEN', chapterNum: 1, verseNum: 5 };
      const b: SerializedVerseRef = { book: 'GEN', chapterNum: 1, verseNum: 9 };

      // Two internal navigations before either is consumed: both stay pending (set, not single slot).
      act(() => {
        result.current.navigate(a, 'internal');
        result.current.navigate(b, 'internal');
      });
      expect(result.current.consumeInternalNav(a)).toBe(true);
      expect(result.current.consumeInternalNav(b)).toBe(true);
    });

    it('expires a stranded internal mark after the TTL so a later external navigation fades', () => {
      // When React batches two rapid internal clicks (verse A then B in one frame), the host
      // echoes only the final value: B's marker is consumed but A's is stranded. Once the TTL has
      // passed, a later external navigation to A must classify as external (consume returns
      // false), not be misread as internal by the stale marker.
      jest.useFakeTimers();
      try {
        const { result } = renderNav(
          makeScrollGroupHook({ book: 'GEN', chapterNum: 1, verseNum: 1 }),
        );
        const a: SerializedVerseRef = { book: 'GEN', chapterNum: 1, verseNum: 5 };
        const b: SerializedVerseRef = { book: 'GEN', chapterNum: 1, verseNum: 10 };

        act(() => {
          result.current.navigate(a, 'internal');
          result.current.navigate(b, 'internal');
        });
        // The host coalesces the batched navigations and echoes only the final value.
        expect(result.current.consumeInternalNav(b)).toBe(true);

        jest.advanceTimersByTime(INTERNAL_NAV_TTL_MS + 1);
        expect(result.current.consumeInternalNav(a)).toBe(false);
      } finally {
        jest.useRealTimers();
      }
    });

    it('keys a verse-0 internal mark to verse 0, distinct from verse 1', () => {
      // Verse 0 (a superscription) is its own verse, so a verse-0 internal navigation is consumable
      // only by a verse-0 reference — not by verse 1 of the same chapter.
      const { result } = renderNav(
        makeScrollGroupHook({ book: 'GEN', chapterNum: 1, verseNum: 1 }),
      );

      act(() => result.current.navigate({ book: 'GEN', chapterNum: 3, verseNum: 0 }, 'internal'));
      expect(result.current.consumeInternalNav({ book: 'GEN', chapterNum: 3, verseNum: 1 })).toBe(
        false,
      );

      act(() => result.current.navigate({ book: 'GEN', chapterNum: 3, verseNum: 0 }, 'internal'));
      expect(result.current.consumeInternalNav({ book: 'GEN', chapterNum: 3, verseNum: 0 })).toBe(
        true,
      );
    });
  });

  describe('cross-book fade clock', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('starts idle and does not fade on the initial load', () => {
      const { result } = renderNav(
        makeScrollGroupHook({ book: 'GEN', chapterNum: 1, verseNum: 1 }),
      );
      expect(result.current.fadePhase).toBe('idle');
    });

    it('fades out on a book change, then in on reportSettled, then back to idle', () => {
      const { result, rerender, setRef } = renderNavMutable({
        book: 'GEN',
        chapterNum: 1,
        verseNum: 1,
      });
      expect(result.current.fadePhase).toBe('idle');

      // Cross-book navigation: the clock fades out and holds.
      act(() => setRef({ book: 'MAT', chapterNum: 5, verseNum: 3 }));
      rerender();
      expect(result.current.fadePhase).toBe('out');

      // The view reports it has laid out the new book: fade back in.
      act(() => result.current.reportSettled());
      expect(result.current.fadePhase).toBe('in');

      // After the fade-in duration the clock returns to idle.
      act(() => jest.advanceTimersByTime(RECENTER_FADE_MS));
      expect(result.current.fadePhase).toBe('idle');
    });

    it('does not fade for a same-book reference change', () => {
      const { result, rerender, setRef } = renderNavMutable({
        book: 'GEN',
        chapterNum: 1,
        verseNum: 1,
      });

      act(() => setRef({ book: 'GEN', chapterNum: 5, verseNum: 10 }));
      rerender();
      expect(result.current.fadePhase).toBe('idle');
    });

    it('ignores reportSettled when no cross-book fade is awaiting it', () => {
      const { result } = renderNav(
        makeScrollGroupHook({ book: 'GEN', chapterNum: 1, verseNum: 1 }),
      );

      act(() => result.current.reportSettled());
      expect(result.current.fadePhase).toBe('idle');
    });

    it('reveals immediately via cancelFade, aborting an in-flight fade-out', () => {
      const { result, rerender, setRef } = renderNavMutable({
        book: 'GEN',
        chapterNum: 1,
        verseNum: 1,
      });

      act(() => setRef({ book: 'MAT', chapterNum: 5, verseNum: 3 }));
      rerender();
      expect(result.current.fadePhase).toBe('out');

      act(() => result.current.cancelFade());
      expect(result.current.fadePhase).toBe('idle');

      // The fade was adopted as displayed, so a subsequent settle is a no-op (nothing awaiting).
      act(() => result.current.reportSettled());
      expect(result.current.fadePhase).toBe('idle');
    });

    it('cancelFade clears a pending fade-in timer so it cannot fire after reveal', () => {
      const { result, rerender, setRef } = renderNavMutable({
        book: 'GEN',
        chapterNum: 1,
        verseNum: 1,
      });

      act(() => setRef({ book: 'MAT', chapterNum: 5, verseNum: 3 }));
      rerender();
      act(() => result.current.reportSettled());
      expect(result.current.fadePhase).toBe('in');

      // Abort mid-fade-in: the pending in→idle timer is cleared and we settle to idle now.
      act(() => result.current.cancelFade());
      expect(result.current.fadePhase).toBe('idle');
      // Advancing past the original timer must not re-fire a stale transition.
      act(() => jest.advanceTimersByTime(RECENTER_FADE_MS));
      expect(result.current.fadePhase).toBe('idle');
    });

    it('supersedes a pending fade-in timer when a second book change settles before idle', () => {
      const { result, rerender, setRef } = renderNavMutable({
        book: 'GEN',
        chapterNum: 1,
        verseNum: 1,
      });

      // First cross-book settle leaves an in→idle timer pending.
      act(() => setRef({ book: 'MAT', chapterNum: 5, verseNum: 3 }));
      rerender();
      act(() => result.current.reportSettled());
      expect(result.current.fadePhase).toBe('in');

      // A second cross-book change + settle before the first timer fires must clear the prior timer
      // and start a fresh fade-in rather than letting the stale timer flip to idle early.
      act(() => setRef({ book: 'LUK', chapterNum: 2, verseNum: 1 }));
      rerender();
      expect(result.current.fadePhase).toBe('out');
      act(() => result.current.reportSettled());
      expect(result.current.fadePhase).toBe('in');
      act(() => jest.advanceTimersByTime(RECENTER_FADE_MS));
      expect(result.current.fadePhase).toBe('idle');
    });

    it('clears the stale fade-in timer when a second book change begins before idle', () => {
      const { result, rerender, setRef } = renderNavMutable({
        book: 'GEN',
        chapterNum: 1,
        verseNum: 1,
      });

      // First cross-book settle starts an in→idle timer (Timer A).
      act(() => setRef({ book: 'MAT', chapterNum: 5, verseNum: 3 }));
      rerender();
      act(() => result.current.reportSettled());
      expect(result.current.fadePhase).toBe('in');

      // Advance partway through the timer, then trigger a second book change. The render-time
      // guard must clear Timer A so it cannot fire during the second fade-out.
      act(() => jest.advanceTimersByTime(100));
      act(() => setRef({ book: 'LUK', chapterNum: 2, verseNum: 1 }));
      rerender();
      expect(result.current.fadePhase).toBe('out');

      // Advance past the point where Timer A would have fired — fadePhase must stay 'out'.
      act(() => jest.advanceTimersByTime(RECENTER_FADE_MS));
      expect(result.current.fadePhase).toBe('out');

      // The second settle starts a fresh timer and proceeds normally.
      act(() => result.current.reportSettled());
      expect(result.current.fadePhase).toBe('in');
      act(() => jest.advanceTimersByTime(RECENTER_FADE_MS));
      expect(result.current.fadePhase).toBe('idle');
    });

    it('re-engages the curtain when an external navigation lands during the fade-in', () => {
      // The host resolves one picker selection as two navigations: the book change first, the
      // precise target a beat later — routinely landing while the reveal is still animating.
      // Re-engaging the curtain folds both into one cycle instead of fading the just-revealed
      // content a second time (the "double fade").
      const { result, rerender, setRef } = renderNavMutable({
        book: 'GEN',
        chapterNum: 1,
        verseNum: 1,
      });

      act(() => setRef({ book: 'ZEP', chapterNum: 1, verseNum: 1 }));
      rerender();
      act(() => result.current.reportSettled());
      expect(result.current.fadePhase).toBe('in');

      // The precise target arrives mid-reveal: the curtain drops back to 'out'.
      act(() => setRef({ book: 'ZEP', chapterNum: 3, verseNum: 1 }));
      rerender();
      expect(result.current.fadePhase).toBe('out');

      // The stale in→idle timer was cleared: advancing past it must not flip the phase.
      act(() => jest.advanceTimersByTime(RECENTER_FADE_MS));
      expect(result.current.fadePhase).toBe('out');

      // The re-anchored view settles: the curtain lifts once and the cycle completes.
      act(() => result.current.reportSettled());
      expect(result.current.fadePhase).toBe('in');
      act(() => jest.advanceTimersByTime(RECENTER_FADE_MS));
      expect(result.current.fadePhase).toBe('idle');
    });

    it('does not re-engage the curtain for an internal navigation echoed back during the fade-in', () => {
      // A click made while the reveal is animating targets content already on screen; dropping the
      // curtain over it would hide the user's own selection.
      const { result, rerender, setRef } = renderNavMutable({
        book: 'GEN',
        chapterNum: 1,
        verseNum: 1,
      });

      act(() => setRef({ book: 'ZEP', chapterNum: 1, verseNum: 1 }));
      rerender();
      act(() => result.current.reportSettled());
      expect(result.current.fadePhase).toBe('in');

      act(() => result.current.navigate({ book: 'ZEP', chapterNum: 1, verseNum: 4 }, 'internal'));
      act(() => setRef({ book: 'ZEP', chapterNum: 1, verseNum: 4 }));
      rerender();

      expect(result.current.fadePhase).toBe('in');
    });

    it('re-engages the curtain when an expired stranded internal mark names the mid-reveal target', () => {
      // A stranded internal marker (its echo never arrived) must stop exempting the verse once the
      // TTL passes: a later external navigation to that verse landing mid-reveal still re-engages
      // the curtain. Markers stamp at navigate time and RECENTER_FADE_MS is far shorter than the
      // TTL, so the clock is advanced past the TTL *before* the reveal begins —
      // advancing during the 'in' phase would fire the fade-in timer to 'idle' first.
      const { result, rerender, setRef } = renderNavMutable({
        book: 'GEN',
        chapterNum: 1,
        verseNum: 1,
      });

      // Strand a marker for the eventual target: an internal navigation whose echo never arrives.
      act(() => result.current.navigate({ book: 'ZEP', chapterNum: 3, verseNum: 1 }, 'internal'));
      // Let the marker expire while the clock is still idle.
      act(() => jest.advanceTimersByTime(INTERNAL_NAV_TTL_MS + 1));

      // Cross-book navigation, then settle: the curtain is mid-reveal ('in').
      act(() => setRef({ book: 'ZEP', chapterNum: 1, verseNum: 1 }));
      rerender();
      act(() => result.current.reportSettled());
      expect(result.current.fadePhase).toBe('in');

      // An external navigation to the stranded verse lands mid-reveal. The expired marker must not
      // exempt it: the curtain re-engages.
      act(() => setRef({ book: 'ZEP', chapterNum: 3, verseNum: 1 }));
      rerender();
      expect(result.current.fadePhase).toBe('out');
    });

    it('re-engages the curtain for a verse-0 navigation arriving during the fade-in', () => {
      // Verse 0 is an ordinary verse (a chapter superscription), so a verse-0 reference naming a
      // different verse than the one shown is a real mid-reveal navigation — e.g. the host's `<` from
      // verse 1 landing on the superscription. It re-engages the curtain like any other external move
      // arriving while the new book is still fading in, rather than fading the fresh content twice.
      const { result, rerender, setRef } = renderNavMutable({
        book: 'GEN',
        chapterNum: 1,
        verseNum: 1,
      });

      act(() => setRef({ book: 'ZEP', chapterNum: 3, verseNum: 5 }));
      rerender();
      act(() => result.current.reportSettled());
      expect(result.current.fadePhase).toBe('in');

      act(() => setRef({ book: 'ZEP', chapterNum: 3, verseNum: 0 }));
      rerender();

      expect(result.current.fadePhase).toBe('out');
    });

    it('clears the pending fade-in timer on unmount', () => {
      const { result, rerender, setRef, unmount } = renderNavMutable({
        book: 'GEN',
        chapterNum: 1,
        verseNum: 1,
      });

      act(() => setRef({ book: 'MAT', chapterNum: 5, verseNum: 3 }));
      rerender();
      act(() => result.current.reportSettled());
      // Unmounting with the in→idle timer pending must not throw when the timer would have fired.
      unmount();
      expect(() => jest.advanceTimersByTime(RECENTER_FADE_MS)).not.toThrow();
    });
  });

  describe('published focus', () => {
    /** Renders the nav surface alongside a subscription to the published focus. */
    function renderPublishedFocus() {
      const wrapper = ({ children }: { children: ReactNode }) => (
        <InterlinearNavProvider
          useWebViewScrollGroupScrRef={makeScrollGroupHook({
            book: 'GEN',
            chapterNum: 1,
            verseNum: 1,
          })}
        >
          {children}
        </InterlinearNavProvider>
      );
      return renderHook(() => ({ nav: useInterlinearNav(), focused: usePublishedFocus() }), {
        wrapper,
      });
    }

    it('reports no focused word until a view publishes one', () => {
      const { result } = renderPublishedFocus();

      expect(result.current.focused).toBeUndefined();
    });

    it('hands a published focus to its subscribers', () => {
      const { result } = renderPublishedFocus();

      act(() => result.current.nav.publishedFocus.publish('GEN 1:1:0'));

      expect(result.current.focused).toBe('GEN 1:1:0');
    });

    it('wakes no subscriber when the same word is published again', () => {
      const { result } = renderPublishedFocus();
      const onChange = jest.fn();
      result.current.nav.publishedFocus.subscribe(onChange);

      act(() => result.current.nav.publishedFocus.publish('GEN 1:1:0'));
      act(() => result.current.nav.publishedFocus.publish('GEN 1:1:0'));

      expect(onChange).toHaveBeenCalledTimes(1);
    });
  });

  const PLACE: SerializedVerseRef = { book: 'GEN', chapterNum: 1, verseNum: 2 };
  const BOOK = makeVerseBook([
    { sid: 'GEN 1:1', text: 'In the beginning' },
    { sid: 'GEN 1:2', text: 'And the earth ' },
    { heading: 's1', verseId: 'GEN 1:2', text: 'The Earth', charIndex: 14 },
    { sid: 'GEN 1:2', text: 'was without form', charOffset: 14 },
  ]);
  const OUTLINE = outlineOf(BOOK.segments);
  const [, firstOfVerse, heading, secondOfVerse] = OUTLINE;

  describe('jump landings', () => {
    const wordlessHeading = { ...heading, wordTokenCount: 0 };

    it('names the landed segment while the reader stays at its verse', () => {
      const { result } = renderNavMutable(PLACE);

      act(() => result.current.jumpLandings.record(secondOfVerse));

      expect(landedSegmentId(result.current.jumpLandings.get(), PLACE, undefined)).toBe(
        secondOfVerse.id,
      );
    });

    it('names no landed segment once the reader is at another verse', () => {
      const { result } = renderNavMutable(PLACE);

      act(() => result.current.jumpLandings.record(secondOfVerse));

      expect(
        landedSegmentId(result.current.jumpLandings.get(), { ...PLACE, verseNum: 1 }, undefined),
      ).toBeUndefined();
    });

    it('names no landed segment that holds words once any word is focused, even the one focused before the jump', () => {
      const { result } = renderNavMutable(PLACE);
      const before = tokenRefOf(BOOK, 'earth');
      act(() => result.current.publishedFocus.publish(before));

      act(() => result.current.jumpLandings.record(secondOfVerse));

      expect(landedSegmentId(result.current.jumpLandings.get(), PLACE, before)).toBeUndefined();
    });

    it('names a landed segment that holds no words while the focus it left stays', () => {
      const { result } = renderNavMutable(PLACE);
      const left = tokenRefOf(BOOK, 'earth');
      act(() => result.current.publishedFocus.publish(left));

      act(() => result.current.jumpLandings.record(wordlessHeading));

      expect(landedSegmentId(result.current.jumpLandings.get(), PLACE, left)).toBe(heading.id);
    });

    it('names no landed segment that holds no words once the reader focuses another word', () => {
      const { result } = renderNavMutable(PLACE);
      act(() => result.current.publishedFocus.publish(tokenRefOf(BOOK, 'earth')));

      act(() => result.current.jumpLandings.record(wordlessHeading));

      expect(
        landedSegmentId(result.current.jumpLandings.get(), PLACE, tokenRefOf(BOOK, 'without')),
      ).toBeUndefined();
    });

    it('forgets the landing once the reader leaves its verse, and has none on returning', () => {
      const { result, rerender, setRef } = renderNavMutable(PLACE);
      act(() => result.current.jumpLandings.record(secondOfVerse));

      setRef({ ...PLACE, verseNum: 3 });
      rerender();
      setRef({ ...PLACE });
      rerender();

      expect(result.current.jumpLandings.get()).toBeUndefined();
    });

    it('tells subscribers when it drops the landing', () => {
      const { result, rerender, setRef } = renderNavMutable(PLACE);
      act(() => result.current.jumpLandings.record(secondOfVerse));
      const onChange = jest.fn();
      result.current.jumpLandings.subscribe(onChange);

      setRef({ ...PLACE, verseNum: 3 });
      rerender();

      expect(onChange).toHaveBeenCalledTimes(1);
    });

    it('keeps a landing in another verse until the reader has arrived there and left', () => {
      const { result, rerender, setRef } = renderNavMutable({ ...PLACE, verseNum: 1 });
      act(() => result.current.jumpLandings.record(secondOfVerse));

      setRef({ ...PLACE, verseNum: 3 });
      rerender();
      const onTheWay = result.current.jumpLandings.get();
      setRef({ ...PLACE });
      rerender();
      const arrived = result.current.jumpLandings.get();
      setRef({ ...PLACE, verseNum: 1 });
      rerender();

      expect(onTheWay?.segment.id).toBe(secondOfVerse.id);
      expect(arrived?.segment.id).toBe(secondOfVerse.id);
      expect(result.current.jumpLandings.get()).toBeUndefined();
    });
  });

  describe('reader segment index', () => {
    /** Renders the nav surface alongside the reader's segment index in `outline` at {@link PLACE}. */
    function renderReaderIndex(outline: typeof OUTLINE | undefined) {
      const wrapper = ({ children }: { children: ReactNode }) => (
        <InterlinearNavProvider useWebViewScrollGroupScrRef={makeScrollGroupHook(PLACE)}>
          {children}
        </InterlinearNavProvider>
      );
      return renderHook(
        () => ({ nav: useInterlinearNav(), index: useReaderSegmentIndex(outline, PLACE) }),
        { wrapper },
      );
    }

    it("places the reader at the verse's first segment before any focus or landing", () => {
      const { result } = renderReaderIndex(OUTLINE);

      expect(result.current.index).toBe(OUTLINE.indexOf(firstOfVerse));
    });

    it('places the reader at the segment holding the published focus', () => {
      const { result } = renderReaderIndex(OUTLINE);

      act(() => result.current.nav.publishedFocus.publish(tokenRefOf(BOOK, 'without')));

      expect(result.current.index).toBe(OUTLINE.indexOf(secondOfVerse));
    });

    it('places the reader at the segment the last jump landed on', () => {
      const { result } = renderReaderIndex(OUTLINE);

      act(() => result.current.nav.jumpLandings.record(heading));

      expect(result.current.index).toBe(OUTLINE.indexOf(heading));
    });

    it('places the reader nowhere without an outline', () => {
      const { result } = renderReaderIndex(undefined);

      expect(result.current.index).toBe(-1);
    });
  });

  describe('cross-book focus requests', () => {
    it('hands a requested token to the book it belongs to, as a plain request', () => {
      // The request must outlive the book load it triggers: the view that will focus the token
      // does not exist when the request is made.
      const { result } = renderNav(
        makeScrollGroupHook({ book: 'GEN', chapterNum: 1, verseNum: 1 }),
      );

      act(() => result.current.requestFocusToken('LUK 2:4:0'));

      expect(result.current.consumeFocusRequest('LUK')).toEqual({
        ref: 'LUK 2:4:0',
        origin: 'request',
      });
    });

    it('hands over the origin that the request was made with', () => {
      const { result } = renderNav(
        makeScrollGroupHook({ book: 'GEN', chapterNum: 1, verseNum: 1 }),
      );

      act(() => result.current.requestFocusToken('LUK 2:4:0', 'history'));

      expect(result.current.consumeFocusRequest('LUK')?.origin).toBe('history');
    });

    it('hands the request over only once', () => {
      // The book subtree remounts for reasons other than this request (a draft reload, a
      // segmentation edit); one that survived consumption would drag focus back on the next.
      const { result } = renderNav(
        makeScrollGroupHook({ book: 'LUK', chapterNum: 2, verseNum: 4 }),
      );

      act(() => result.current.requestFocusToken('LUK 2:4:0'));
      result.current.consumeFocusRequest('LUK');

      expect(result.current.consumeFocusRequest('LUK')).toBeUndefined();
    });

    it('signals a request that re-asks for the token just claimed', () => {
      // A consumer wakes on the count alone, so a request batched with the claim of an identical
      // one has to move it — mirroring the pending ref into state, the two writes would cancel out.
      const { result } = renderNav(
        makeScrollGroupHook({ book: 'LUK', chapterNum: 2, verseNum: 4 }),
      );

      act(() => result.current.requestFocusToken('LUK 2:4:0'));
      const claimedAt = result.current.focusRequestCount;
      act(() => {
        result.current.consumeFocusRequest('LUK');
        result.current.requestFocusToken('LUK 2:4:0');
      });

      expect(result.current.focusRequestCount).not.toBe(claimedAt);
      expect(result.current.consumeFocusRequest('LUK')?.ref).toBe('LUK 2:4:0');
    });

    it('hands out nothing once a request is withdrawn', () => {
      const { result } = renderNav(
        makeScrollGroupHook({ book: 'GEN', chapterNum: 1, verseNum: 1 }),
      );

      act(() => result.current.requestFocusToken('LUK 2:4:0'));
      act(() => result.current.cancelFocusRequest());

      expect(result.current.consumeFocusRequest('LUK')).toBeUndefined();
    });

    it('leaves a request pending until its own book asks for it', () => {
      // The loaded book asks on every mount, so the one being replaced asks first; answering it
      // would focus the wrong book and discard the request.
      const { result } = renderNav(
        makeScrollGroupHook({ book: 'GEN', chapterNum: 1, verseNum: 1 }),
      );

      act(() => result.current.requestFocusToken('LUK 2:4:0'));

      expect(result.current.consumeFocusRequest('GEN')).toBeUndefined();
      expect(result.current.consumeFocusRequest('LUK')?.ref).toBe('LUK 2:4:0');
    });

    it('holds a request while navigation is still headed for its book', () => {
      // Arriving at the requested book must not disturb the request — the view that claims it has
      // yet to mount.
      const { result, setRef, rerender } = renderNavMutable({
        book: 'GEN',
        chapterNum: 1,
        verseNum: 1,
      });

      act(() => result.current.requestFocusToken('LUK 2:4:0'));
      act(() => setRef({ book: 'LUK', chapterNum: 2, verseNum: 4 }));
      rerender();

      expect(result.current.consumeFocusRequest('LUK')?.ref).toBe('LUK 2:4:0');
    });

    it('abandons a request once navigation lands on a different book', () => {
      // The requested book may never mount — its load errors out, or the navigation that would
      // have brought it up is superseded. Held indefinitely, the request would yank focus on
      // whatever much later visit to that book came next.
      const { result, setRef, rerender } = renderNavMutable({
        book: 'GEN',
        chapterNum: 1,
        verseNum: 1,
      });

      act(() => result.current.requestFocusToken('LUK 2:4:0'));
      act(() => setRef({ book: 'MAT', chapterNum: 5, verseNum: 3 }));
      rerender();

      expect(result.current.consumeFocusRequest('LUK')).toBeUndefined();
    });

    it('shows a pending request to its book without claiming it', () => {
      const { result } = renderNav(
        makeScrollGroupHook({ book: 'LUK', chapterNum: 2, verseNum: 4 }),
      );

      act(() => result.current.requestFocusToken('LUK 2:4:0'));

      expect(result.current.peekFocusRequest('LUK')?.ref).toBe('LUK 2:4:0');
      expect(result.current.consumeFocusRequest('LUK')?.ref).toBe('LUK 2:4:0');
    });

    it('shows no request to a book it does not name', () => {
      const { result } = renderNav(
        makeScrollGroupHook({ book: 'GEN', chapterNum: 1, verseNum: 1 }),
      );

      act(() => result.current.requestFocusToken('LUK 2:4:0'));

      expect(result.current.peekFocusRequest('GEN')).toBeUndefined();
    });
  });
});
