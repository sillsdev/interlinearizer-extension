import type { UseWebViewScrollGroupScrRefHook } from '@papi/core';
import type { SerializedVerseRef } from '@sillsdev/scripture';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ReactNode } from 'react';
import type { OutlineSegment } from '../types/segment-pages';
import { bookOfRef } from '../utils/analysis-book';
import { readerIndexIn } from '../utils/page-indexes';
import { isSameVerse } from '../utils/verse-ref';
import { RECENTER_FADE_MS } from './recenter-fade';

/**
 * The cross-book fade clock. A book change unmounts {@link Interlinearizer} (the loader swaps to a
 * `Loading…` placeholder while the new book's USJ is fetched), so the segment list's and strip's
 * own recenter fade — which lives inside that subtree — cannot span the gap. This clock lives in
 * the provider, above the unmount, so it can drive a loader-level curtain across the whole load.
 *
 * - `idle` — no cross-book transition in flight; the curtain is fully visible (opacity 1).
 * - `out` — a book change was detected (or a follow-up external navigation landed while the reveal
 *   was still animating; see below); the curtain is fading to opacity 0 and is held there through
 *   the load and the new book's first-mount settle.
 * - `in` — the new book reported settled ({@link InterlinearNav.reportSettled}); the curtain is fading
 *   back to opacity 1, after which it returns to `idle`. An external navigation arriving in this
 *   phase re-engages the curtain (back to `out`) rather than letting the views fade the
 *   just-revealed content a second time — the host resolves one picker selection as two
 *   navigations, so the precise target routinely lands mid-reveal.
 */
export type FadePhase = 'idle' | 'out' | 'in';

/**
 * Where a navigation originated, classified _at the call site_ rather than reverse-engineered after
 * the fact:
 *
 * - `internal` — the user acted within the views (a segment/token click in the list, or strip arrow
 *   nav). The target is already on screen, so the segment window must _not_ fade/rebuild for it.
 * - `external` — the reference changed from outside the views (Paratext verse selector, scroll
 *   group). The target may be anywhere, so the window fades and recenters.
 *
 * Defaults to `external` when omitted: an unclassified `navigate` is treated as the conservative
 * fading case, so a missing annotation can never silently suppress a needed recenter.
 */
export type NavOrigin = 'internal' | 'external';

/** Who asked for a focus request: `history` for undo and redo, `request` for anything else. */
export type FocusRequestOrigin = 'request' | 'history';

/** A pending focus request. */
export type FocusRequest = Readonly<{
  /** Book-prefixed token ref or segment id, e.g. `"LUK 2:4:0"` or `"LUK 2:4"`. */
  ref: string;
  origin: FocusRequestOrigin;
}>;

/** A request that the segment list recenter for a jump. */
export type RecenterRequest = Readonly<{
  /** Verse jumped to. */
  ref: SerializedVerseRef;
  /** Segment the recenter frames. */
  segmentId: string;
}>;

/**
 * Compares the verse coordinate of two serialized references: book, chapter, and verse number. Used
 * to detect the host's duplicate deliveries — the scripture picker fires each external navigation
 * twice in quick succession, as fresh objects naming the same verse. The optional `verse` segment
 * string and `versificationStr` are deliberately excluded: the host fills them inconsistently
 * across the duplicate deliveries, and nothing in this extension consumes either field.
 */
function areScrRefsEqual(a: SerializedVerseRef, b: SerializedVerseRef): boolean {
  return a.book === b.book && a.chapterNum === b.chapterNum && a.verseNum === b.verseNum;
}

/**
 * Builds a stable string key identifying the verse a reference names. Used to match an internal
 * navigation against the reference the host later delivers, so the segment window can tell an
 * internally-originated change apart from an external one. Verse 0 is keyed verbatim (as its own
 * verse) so a deliberate navigation to a chapter's verse-0 superscription is distinct from verse
 * 1.
 */
export function verseKey(ref: SerializedVerseRef): string {
  return `${ref.book}:${ref.chapterNum}:${ref.verseNum}`;
}

/**
 * How long an unconsumed internal-navigation marker stays valid, in milliseconds. The host's echo
 * normally consumes a marker within milliseconds, but when React batches rapid clicks (verse A then
 * B in one frame) the host echoes only the final value, stranding A's marker. Without expiry, a
 * much-later external navigation to A would consume the stale marker and skip its recenter fade. 3s
 * is far beyond any echo round-trip yet well before the user could plausibly navigate back.
 */
export const INTERNAL_NAV_TTL_MS = 3000;

/**
 * The single freshness definition for an internal-navigation marker, so no reader can drift on what
 * counts as expired. The boundary is consistent with eviction: a marker is fresh iff its age is at
 * most {@link INTERNAL_NAV_TTL_MS}.
 *
 * @param stampedAt - The marker's `Date.now()` stamp, or `undefined` when no marker exists.
 */
function isInternalNavMarkerFresh(stampedAt: number | undefined): boolean {
  return stampedAt !== undefined && Date.now() - stampedAt <= INTERNAL_NAV_TTL_MS;
}

/**
 * The word the reader focused in the book view on screen, published for the surfaces beside the
 * view, which do not sit inside the view's own focus provider. Stable for the provider's lifetime.
 */
export interface PublishedFocus {
  /** The word token's ref, `undefined` while no view is mounted or the view placed the focus itself. */
  get: () => string | undefined;
  /**
   * Registers `onChange` for every publication that changes the token.
   *
   * @returns The unsubscribe function.
   */
  subscribe: (onChange: () => void) => () => void;
  /** Reports the word the reader focused, `undefined` when there is none or as the view unmounts. */
  publish: (tokenRef: string | undefined) => void;
}

/** Builds a {@link PublishedFocus} with nothing yet published. */
function createPublishedFocus(): PublishedFocus {
  let focused: string | undefined;
  const listeners = new Set<() => void>();
  return {
    get: () => focused,
    subscribe: (onChange) => {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
    publish: (tokenRef) => {
      if (tokenRef === focused) return;
      focused = tokenRef;
      listeners.forEach((listener) => listener());
    },
  };
}

/** Where a jump to a segment landed. */
export type JumpLanding = Readonly<{
  segment: Pick<OutlineSegment, 'id' | 'startRef'>;
  /**
   * The published focus that the jump left in place, when the segment holds no words. `undefined`
   * otherwise, because the jump moved focus into the segment.
   */
  focus: string | undefined;
}>;

/**
 * Where the last jump to a segment landed, whichever surface made the jump. While the reader stays
 * on that segment, the next jump starts from it. Once the reader reaches the landing's verse and
 * then leaves it, the landing is dropped, so that returning starts from the verse again. Stable for
 * the provider's lifetime.
 */
export interface JumpLandings {
  /** The last landing; `undefined` before any jump lands and once the landing is dropped. */
  get: () => JumpLanding | undefined;
  /**
   * Registers `onChange` for every landing recorded or dropped.
   *
   * @returns The unsubscribe function.
   */
  subscribe: (onChange: () => void) => () => void;
  /**
   * Records a jump that lands on `segment`. When `segment` holds no words, the focus published at
   * the call counts as the one the jump left in place.
   */
  record: (segment: Pick<OutlineSegment, 'id' | 'startRef' | 'wordTokenCount'>) => void;
}

/** The provider's side of a {@link JumpLandings}. */
type JumpLandingsStore = JumpLandings & {
  /** Tells the store the reader's verse, on mount and after every navigation. */
  followPlace: (place: SerializedVerseRef) => void;
};

/** Builds a {@link JumpLandings} with no landing yet, over the published `focus`. */
function createJumpLandings(focus: PublishedFocus): JumpLandingsStore {
  let last: JumpLanding | undefined;
  let place: SerializedVerseRef | undefined;
  // A jump records its landing before it navigates, so a landing outside the reader's verse is
  // still on its way there until the reader arrives.
  let arrived = false;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  return {
    get: () => last,
    subscribe: (onChange) => {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
    record: ({ id, startRef, wordTokenCount }) => {
      last = { segment: { id, startRef }, focus: wordTokenCount > 0 ? undefined : focus.get() };
      arrived = place !== undefined && isSameVerse(startRef, place);
      notify();
    },
    followPlace: (newPlace) => {
      place = newPlace;
      if (!last) return;
      if (isSameVerse(last.segment.startRef, newPlace)) arrived = true;
      else if (arrived) {
        last = undefined;
        notify();
      }
    },
  };
}

/**
 * Resolves the segment that `landing` names, for as long as the reader stays on it. The reader
 * stays while `place`, the reader's verse, is the segment's verse and the published `focus` is
 * either none or the one the jump left.
 *
 * @returns The segment's id while the reader stays; `undefined` before any landing or once the
 *   reader moves on.
 */
export function landedSegmentId(
  landing: JumpLanding | undefined,
  place: SerializedVerseRef,
  focus: string | undefined,
): string | undefined {
  // No focus still counts as staying: a reseed on landing in another verse withdraws the published
  // focus without the reader moving.
  const stayedPut =
    landing !== undefined &&
    isSameVerse(landing.segment.startRef, place) &&
    (focus === undefined || focus === landing.focus);
  return stayedPut ? landing.segment.id : undefined;
}

/**
 * The single navigation surface for the Interlinearizer WebView. Owns the scripture reference, the
 * scroll-group linkage, the cross-book fade clock, and the internal/external classification of each
 * navigation. Hoisting them here lets every consumer read and mutate navigation through one source
 * of truth.
 */
export interface InterlinearNav {
  /**
   * The reference from the host scroll-group hook, value-verbatim: the reference every
   * navigation-driven behavior keys off. Identity-stable across the host's duplicate deliveries:
   * when the host re-sends a value-equal reference (the scripture picker fires each navigation
   * twice), the previously adopted object is handed back so consumers see no change. Verse 0 is
   * treated as an ordinary verse: a `verseNum: 0` reference passes through verbatim, so the host's
   * `<` (previous-verse) from verse 1 lands on the chapter's superscription. When it names a
   * chapter with a verse-0 superscription segment, that segment becomes the active verse. Which
   * verses actually have segments is unknown here (the book is not loaded at this layer), so the
   * loader resolves a reference with no matching segment before rendering: verse 0 falls back to
   * the chapter's first numbered verse, any other unmatched verse to the nearest preceding segment
   * start in its chapter.
   */
  scrRef: SerializedVerseRef;
  /**
   * Sets the scripture reference, writing through to the host scroll-group ref, and records the
   * navigation's {@link NavOrigin}. An `internal` origin marks the target verse so the segment
   * window skips its recenter fade (the target is already on screen); `external` (the default)
   * leaves it to fade.
   *
   * @param newScrRef - The reference to navigate to.
   * @param origin - Where the navigation came from; defaults to `external`.
   */
  navigate: (newScrRef: SerializedVerseRef, origin?: NavOrigin) => void;
  /**
   * Consumes a pending internal-navigation marker for `ref`: returns `true` (and clears the marker)
   * when the most recent {@link navigate} to this verse was `internal`, else `false`. The segment
   * window calls this when an anchor change arrives to decide whether to fade. Consuming clears the
   * marker so a later _external_ navigation to the same verse still fades. Markers older than
   * {@link INTERNAL_NAV_TTL_MS} are ignored (and discarded): a marker stranded by React batching
   * rapid clicks — where the host echoes only the last of several internal navigations — must not
   * misclassify a later external navigation to the un-echoed verse.
   */
  consumeInternalNav: (ref: SerializedVerseRef) => boolean;
  /** The currently active scroll-group ID (`undefined` = unlinked). */
  scrollGroupId: number | undefined;
  /** Changes the active scroll group. */
  setScrollGroupId: (scrollGroupId: number | undefined) => void;
  /**
   * Current phase of the cross-book fade clock. Drives the loader-level curtain opacity so a book
   * change fades out, holds through the load and first-mount settle, then fades back in. See
   * {@link FadePhase}.
   */
  fadePhase: FadePhase;
  /**
   * Reports that the view has finished settling on the current book (active verse snapped into
   * place, layout stabilized). Lifts the cross-book curtain: transitions the clock from `out` to
   * `in`. No-op unless a cross-book fade is awaiting settle, so an unrelated settle (e.g. a
   * same-book recenter, or a remount that wasn't a book change) can't lift a curtain that isn't
   * down — or start one that never began.
   */
  reportSettled: () => void;
  /**
   * Aborts an in-flight cross-book fade and reveals the content without waiting for a settle (the
   * reveal still animates through the wrapper's opacity transition). Called by the loader when the
   * new book fails to load, so the error is shown rather than left hidden behind a curtain that
   * will never receive a settle.
   */
  cancelFade: () => void;
  /**
   * Asks for a token to be focused once its book is on screen, or for a segment's first word token.
   * The request outlives the book load it may trigger, so it may name a book that has no view
   * mounted for it.
   *
   * The wait is bounded by navigation rather than by a clock: the request is abandoned once
   * navigation lands on a book other than the one it names. A load that never arrives therefore
   * strands nothing — a book that errors out holds the request only while the user is still looking
   * at that book's error.
   *
   * A request moves focus and nothing else, so the caller must navigate to the token's verse
   * itself: unpaired, the focus lands outside the verse on screen, and the request is dropped only
   * once navigation happens to leave the book it names. The slot holds one request — a second
   * replaces an unclaimed first.
   *
   * @param ref - Book-prefixed token ref or segment id, e.g. `"LUK 2:4:0"` or `"LUK 2:4"`.
   * @param origin - Who asks for the focus; `request` when omitted.
   */
  requestFocusToken: (ref: string, origin?: FocusRequestOrigin) => void;
  /** Withdraws any pending focus request, for a navigation that asks to focus no token. */
  cancelFocusRequest: () => void;
  /**
   * How many focus requests have been made. A request naming a token in the verse already on screen
   * changes nothing else about navigation, so this is the only signal by which a consumer can
   * notice one; it carries no request, which {@link InterlinearNav.consumeFocusRequest} alone hands
   * out.
   */
  focusRequestCount: number;
  /**
   * Asks the segment list to recenter on segment `segmentId` for a jump to `ref`, which it does
   * only where navigating there leaves its anchor in place, so the caller navigates as well.
   */
  requestRecenter: (ref: SerializedVerseRef, segmentId: string) => void;
  /** The latest recenter request, `undefined` until one is made; a fresh object for each. */
  recenterRequest: RecenterRequest | undefined;
  /**
   * Claims a pending focus request for the book now on screen, clearing it so a later remount of
   * that book cannot re-focus a token the user has since navigated away from. A request naming a
   * different book stays pending — the book it names has not mounted yet, and the book being
   * replaced asks before the requested one arrives.
   *
   * @param bookCode - 3-letter book code, e.g. `"LUK"`.
   * @returns The request, or `undefined` when no request names this book.
   */
  consumeFocusRequest: (bookCode: string) => FocusRequest | undefined;
  /**
   * Reads the pending focus request for a book without claiming it, so a view mounting that book
   * can start on the requested token rather than moving there after its first render.
   *
   * @param bookCode - 3-letter book code, e.g. `"LUK"`.
   * @returns The request, or `undefined` when no request names this book.
   */
  peekFocusRequest: (bookCode: string) => FocusRequest | undefined;
  /**
   * The word the reader focused in the book view, which a surface beside the view reads through
   * {@link usePublishedFocus}.
   */
  publishedFocus: PublishedFocus;
  /**
   * The last jump to a segment, from which a surface reads the reader's place through
   * {@link landedSegmentId} or {@link useReaderSegmentIndex}.
   */
  jumpLandings: JumpLandings;
}

/**
 * React context carrying the {@link InterlinearNav} surface. Undefined outside a provider so
 * {@link useInterlinearNav} can throw a clear error rather than handing back a silently-empty
 * object.
 */
const InterlinearNavContext = createContext<InterlinearNav | undefined>(undefined);

/**
 * Provides the {@link InterlinearNav} surface to the subtree. Calls the host scroll-group hook
 * internally so the PAPI ref remains the ultimate owner of the shared reference — the context
 * writes through it rather than shadowing it, keeping other scroll-group consumers in sync.
 *
 * @param props.useWebViewScrollGroupScrRef - The PAPI hook exposing the shared scroll-group
 *   reference and its setter; injected by the host (not imported) so it can be stubbed in tests.
 * @param props.children - The subtree that consumes navigation through {@link useInterlinearNav}.
 */
export function InterlinearNavProvider({
  useWebViewScrollGroupScrRef,
  children,
}: Readonly<{
  useWebViewScrollGroupScrRef: UseWebViewScrollGroupScrRefHook;
  children: ReactNode;
}>) {
  const [hostScrRef, setScrRef, scrollGroupId, setScrollGroupId] = useWebViewScrollGroupScrRef();

  /**
   * The last host delivery adopted as `scrRef`, serving two readers each render: the
   * duplicate-delivery guard below hands back the same object when the host re-sends an identical
   * reference, and the render-phase mid-reveal guard compares the incoming reference against the
   * verse last shown.
   */
  const prevScrRefRef = useRef<SerializedVerseRef>(hostScrRef);

  /**
   * The {@link scrRef} adopted on the previous render, captured before the write below overwrites
   * it, so the mid-reveal navigation guard further down can compare the incoming reference against
   * the verse last shown.
   */
  const prevScrRef = prevScrRefRef.current;

  // The host delivers each scripture-picker navigation twice in quick succession: two back-to-back
  // signals carrying the same reference as distinct objects. Passing the second through verbatim
  // would change `scrRef`'s identity — and with it the context value — for a navigation that
  // already happened, re-rendering every nav consumer mid-recenter for nothing. Reuse the
  // previously adopted object when the delivery is value-equal, so a duplicate is invisible
  // downstream. Verse 0 is not special-cased: every reference passes through verbatim, so the
  // host's `<` (previous-verse) from verse 1 lands on the chapter's superscription, and the loader
  // resolves a reference with no matching segment (verse 0, or an unclamped host verse bump past
  // the chapter's end) before rendering.
  const scrRef = areScrRefsEqual(hostScrRef, prevScrRef) ? prevScrRef : hostScrRef;
  prevScrRefRef.current = scrRef;

  /**
   * Verse keys of internal navigations still awaiting their host round-trip, each mapped to its
   * `Date.now()` stamp. `navigate(ref, 'internal')` records `verseKey(ref)`; `consumeInternalNav`
   * removes it on match. Keyed (not a single value) so that rapid successive clicks both stay
   * pending and neither host delivery is misread as external. The stamp gives each marker a TTL
   * ({@link INTERNAL_NAV_TTL_MS} — see its doc for why stranded markers must expire), honored by
   * both readers: `consumeInternalNav` (which also evicts expired markers) and the render-phase
   * mid-reveal guard (a pure read — no eviction during render).
   */
  const pendingInternalNavRef = useRef<Map<string, number>>(new Map());

  const navigate = useCallback(
    (newScrRef: SerializedVerseRef, origin: NavOrigin = 'external') => {
      // Invariant: a marker write is ALWAYS paired with the `setScrRef` below. The marker readers
      // that run during render — the render-phase mid-reveal guard, which lists only `[scrRef]`
      // in the reactive path that reaches it — rely on every marker write also pushing a new ref
      // through the host, so the render that reads the marker is the one that sees it fresh. Never
      // set a marker here without the accompanying `setScrRef`, or a reader could see a stale marker.
      if (origin === 'internal') pendingInternalNavRef.current.set(verseKey(newScrRef), Date.now());
      setScrRef(newScrRef);
    },
    [setScrRef],
  );

  const consumeInternalNav = useCallback((ref: SerializedVerseRef) => {
    const pending = pendingInternalNavRef.current;
    // Evict expired markers before matching, so a marker stranded by a batched rapid-click (its
    // echo never arrived) cannot be consumed by a later external navigation to the same verse.
    // Eviction also bounds the map's size; freshness is the shared `isInternalNavMarkerFresh`
    // definition so this reader and the mid-reveal guard cannot drift.
    pending.forEach((stampedAt, pendingKey) => {
      if (!isInternalNavMarkerFresh(stampedAt)) pending.delete(pendingKey);
    });
    const key = verseKey(ref);
    if (!pending.has(key)) return false;
    pending.delete(key);
    return true;
  }, []);

  // A ref, so a claim reads the request as of now rather than as of the render that created the
  // callback — otherwise two claims in one commit both see it and it is handed out twice. Written
  // only from the callbacks below, never during render, so a render React discards cannot resurrect
  // an already-claimed request.
  const pendingFocusTokenRef = useRef<FocusRequest | undefined>(undefined);

  // The ref alone cannot wake a consumer, hence state alongside it — a forward-only count rather
  // than the request value mirrored, so a claim and a fresh request for the same token landing in
  // one batch still reach the consumer. Mirrored, those two writes cancel out, React bails on the
  // render, and the request sits unclaimable in the ref.
  const [focusRequestCount, setFocusRequestCount] = useState(0);

  const requestFocusToken = useCallback((ref: string, origin: FocusRequestOrigin = 'request') => {
    pendingFocusTokenRef.current = { ref, origin };
    setFocusRequestCount((count) => count + 1);
  }, []);

  const cancelFocusRequest = useCallback(() => {
    pendingFocusTokenRef.current = undefined;
  }, []);

  const [recenterRequest, setRecenterRequest] = useState<RecenterRequest>();
  const requestRecenter = useCallback(
    (ref: SerializedVerseRef, segmentId: string) => setRecenterRequest({ ref, segmentId }),
    [],
  );

  const consumeFocusRequest = useCallback((bookCode: string) => {
    const pending = pendingFocusTokenRef.current;
    if (pending === undefined || bookOfRef(pending.ref) !== bookCode) return undefined;
    pendingFocusTokenRef.current = undefined;
    return pending;
  }, []);

  const peekFocusRequest = useCallback((bookCode: string) => {
    const pending = pendingFocusTokenRef.current;
    return pending !== undefined && bookOfRef(pending.ref) === bookCode ? pending : undefined;
  }, []);

  // Abandon a request whose book the user has navigated past, so one left unclaimed by a load that
  // never arrives cannot yank focus on some much later visit to that book. Navigating away is the
  // signal rather than a wall clock because a book load has no bounded duration. Depends on the
  // book alone — a run keyed on the request too would fire between a caller's `requestFocusToken`
  // and its `navigate`, while the reference still names the old book.
  useEffect(() => {
    const pending = pendingFocusTokenRef.current;
    if (pending === undefined || bookOfRef(pending.ref) === scrRef.book) return;
    pendingFocusTokenRef.current = undefined;
  }, [scrRef.book]);

  const [publishedFocus] = useState(createPublishedFocus);
  const [jumpLandings] = useState(() => createJumpLandings(publishedFocus));
  useEffect(() => jumpLandings.followPlace(scrRef), [jumpLandings, scrRef]);

  const [fadePhase, setFadePhase] = useState<FadePhase>('idle');

  /**
   * Book code the curtain currently shows fully faded-in. A book change is detected by comparing
   * `scrRef.book` against this; `reportSettled` advances it to the new book once the view has laid
   * out. Seeded to the book at mount so the initial load shows no fade.
   */
  const displayedBookRef = useRef<string>(scrRef.book);

  /**
   * `true` between detecting a book change and the view reporting settled. Gates `reportSettled` so
   * only a settle that actually closes an in-flight cross-book fade lifts the curtain.
   */
  const awaitingSettleRef = useRef(false);

  /** Handle of the in-flight fade-in→idle timer, or `undefined` when none is pending. */
  const fadeInTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  /**
   * Verse key of the adopted ref, computed once for the cross-book / mid-reveal render guards
   * below.
   */
  const scrRefKey = verseKey(scrRef);

  // Detect a cross-book navigation *during render* and start the fade-out synchronously, so that the
  // curtain drops in the same commit as the book ref changes. An effect-driven fade-out would let
  // the mounted views render one frame against the new book's ref before the curtain covers them.
  // Setting state during render is the guarded React pattern: `awaitingSettleRef` flips true, so
  // this fires once per book change. `setFadePhase` is batched into this commit.
  if (scrRef.book !== displayedBookRef.current && !awaitingSettleRef.current) {
    if (fadeInTimeoutRef.current !== undefined) {
      clearTimeout(fadeInTimeoutRef.current);
      fadeInTimeoutRef.current = undefined;
    }
    awaitingSettleRef.current = true;
    setFadePhase('out');
  } else if (
    fadePhase === 'in' &&
    scrRefKey !== verseKey(prevScrRef) &&
    !isInternalNavMarkerFresh(pendingInternalNavRef.current.get(scrRefKey))
  ) {
    // A follow-up external navigation landing mid-fade-in: the host resolves one picker selection
    // as two navigations (book change, then precise target), so the second routinely arrives while
    // the reveal is still animating and would fade the fresh content a second time. Instead,
    // re-engage the curtain (the CSS transition carries opacity smoothly down from wherever the
    // rise reached) and lift once when the views settle on the new verse. Internal echoes (a click
    // made during the reveal) are exempt — their target is already on screen — but the exemption
    // honors the marker TTL, so a stranded marker cannot suppress the re-engage. Pure read, no
    // eviction: this runs during render; `consumeInternalNav` handles eviction.
    /* v8 ignore next -- defensive: reportSettled always arms the fade-in timer alongside 'in' */
    if (fadeInTimeoutRef.current !== undefined) clearTimeout(fadeInTimeoutRef.current);
    fadeInTimeoutRef.current = undefined;
    awaitingSettleRef.current = true;
    setFadePhase('out');
  }

  const reportSettled = useCallback(() => {
    if (!awaitingSettleRef.current) return;
    awaitingSettleRef.current = false;
    displayedBookRef.current = scrRef.book;
    setFadePhase('in');
    /* v8 ignore next -- defensive: render-time book-change guard always clears any stale timer first */
    if (fadeInTimeoutRef.current !== undefined) clearTimeout(fadeInTimeoutRef.current);
    fadeInTimeoutRef.current = setTimeout(() => {
      fadeInTimeoutRef.current = undefined;
      setFadePhase('idle');
    }, RECENTER_FADE_MS);
  }, [scrRef.book]);

  const cancelFade = useCallback(() => {
    if (fadeInTimeoutRef.current !== undefined) {
      clearTimeout(fadeInTimeoutRef.current);
      fadeInTimeoutRef.current = undefined;
    }
    awaitingSettleRef.current = false;
    displayedBookRef.current = scrRef.book;
    setFadePhase('idle');
  }, [scrRef.book]);

  // Clear any pending fade-in timer on unmount so a deferred state update doesn't run on a torn-down
  // tree.
  useEffect(
    () => () => {
      if (fadeInTimeoutRef.current !== undefined) clearTimeout(fadeInTimeoutRef.current);
    },
    [],
  );

  const value = useMemo<InterlinearNav>(
    () => ({
      scrRef,
      navigate,
      consumeInternalNav,
      scrollGroupId,
      setScrollGroupId,
      fadePhase,
      reportSettled,
      cancelFade,
      requestFocusToken,
      cancelFocusRequest,
      focusRequestCount,
      requestRecenter,
      recenterRequest,
      consumeFocusRequest,
      peekFocusRequest,
      publishedFocus,
      jumpLandings,
    }),
    [
      scrRef,
      navigate,
      consumeInternalNav,
      scrollGroupId,
      setScrollGroupId,
      fadePhase,
      reportSettled,
      cancelFade,
      requestFocusToken,
      cancelFocusRequest,
      focusRequestCount,
      requestRecenter,
      recenterRequest,
      consumeFocusRequest,
      peekFocusRequest,
      publishedFocus,
      jumpLandings,
    ],
  );

  return <InterlinearNavContext.Provider value={value}>{children}</InterlinearNavContext.Provider>;
}

/**
 * Reads the {@link InterlinearNav} surface from the nearest {@link InterlinearNavProvider}.
 *
 * @throws {Error} When called outside an {@link InterlinearNavProvider}.
 */
export function useInterlinearNav(): InterlinearNav {
  const nav = useContext(InterlinearNavContext);
  if (!nav) {
    throw new Error('useInterlinearNav must be used within an InterlinearNavProvider');
  }
  return nav;
}

/**
 * Subscribes to the word the reader focused in the book view from outside the view, re-rendering
 * the caller whenever it changes.
 *
 * @returns The word token's ref, `undefined` while no view is mounted or the view placed the focus
 *   itself.
 * @throws {Error} When called outside an {@link InterlinearNavProvider}.
 */
export function usePublishedFocus(): string | undefined {
  const { publishedFocus } = useInterlinearNav();
  return useSyncExternalStore(publishedFocus.subscribe, publishedFocus.get);
}

/**
 * The outline index of the reader's segment, for surfaces outside the book view. Re-renders the
 * caller whenever the focus or the last landing changes.
 *
 * The reader's segment is the one that the last jump landed on, while the reader stays there.
 * Failing that, it is the segment holding the published focus, then the first segment holding
 * `place`'s verse.
 *
 * @param outline - The outline of the book in view; absent until it loads.
 * @param place - The verse the reader is at.
 * @returns -1 while `outline` is absent or holds none of those segments.
 * @throws {Error} When called outside an {@link InterlinearNavProvider}.
 */
export function useReaderSegmentIndex(
  outline: readonly OutlineSegment[] | undefined,
  place: SerializedVerseRef,
): number {
  const { jumpLandings } = useInterlinearNav();
  const focus = usePublishedFocus();
  const landing = useSyncExternalStore(jumpLandings.subscribe, jumpLandings.get);
  return useMemo(
    () =>
      outline ? readerIndexIn(outline, focus, place, landedSegmentId(landing, place, focus)) : -1,
    [outline, focus, place, landing],
  );
}
