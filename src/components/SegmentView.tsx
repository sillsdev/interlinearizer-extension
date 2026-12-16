import type { ScriptureRef, Segment, Token, VerseStart } from 'interlinearizer';
import type { LanguageStrings } from 'platform-bible-utils';
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { Dispatch, MouseEvent, SetStateAction } from 'react';
import { useArcPaths } from '../hooks/useArcPaths';
import { usePhraseHoverState } from '../hooks/usePhraseHoverState';
import {
  useArcSplitHandler,
  useCandidatePhraseIds,
  useEditPhraseTokens,
  useLinkLabelValue,
  usePhraseStripContextValue,
} from '../hooks/usePhraseStripSetup';
import type { PhraseMode } from '../types/phrase-mode';
import type { ViewOptions } from '../types/view-options';
import type { RenderUnit } from '../types/token-layout';
import { isWordToken } from '../types/type-guards';
import { buildRenderUnits, groupTokens, resolveFocusContext } from '../utils/token-layout';
import { resolvedOrEmpty, tooltipContentOrUndefined } from '../utils/localized-strings';
import { resolveSplitAnchor } from '../utils/split-anchor';
import { slotVerseLabel, verseStartToken } from '../utils/verse-superscripts';
import { firstVerseNumber } from '../utils/verse-ref';
import { runDirectionsOf } from '../utils/bidi-run';
import { AltHoverTooltip } from './AltHoverTooltip';
import type { FocusActions, SelectSegmentOptions } from './FocusStore';
import { useAnalysisReadOnly, usePhraseLinkByIdMap, usePhraseLinkMap } from './AnalysisStore';
import MemoizedArcOverlay from './ArcOverlay';
import { LinkLabelProvider, PhraseStripProvider } from './PhraseStripContext';
import { PhraseStrip, VerseSuperscript, type StripItem } from './PhraseStripParts';
import { useTextDirection, type TextDirection } from './TextDirectionContext';
import { useSegmentation } from './SegmentationStore';
import SegmentFreeTranslationInput from './SegmentFreeTranslationInput';
import type { StaleFreeTranslation } from '../utils/stale-free-translations';

/**
 * The two display modes for {@link SegmentView}.
 *
 * - `token-chip` — renders each token as an inline interactive chip. Used for the main interactive
 *   view.
 * - `baseline-text` — renders the segment's raw `baselineText` as a single monospace string. Used for
 *   fallback or debug display.
 */
export type SegmentDisplayMode = 'token-chip' | 'baseline-text';

/** Marks a first word passed to `onSelect` for its whole segment rather than for a click on it. */
const ANCHOR: SelectSegmentOptions = { anchor: true };

/** Localized string keys this view reads from its `localizedStrings` prop. */
export const SEGMENT_STRING_KEYS = [
  '%interlinearizer_glossInput_placeholder%',
  '%interlinearizer_linkButton_unlink%',
  '%interlinearizer_boundaryControl_merge%',
  '%interlinearizer_boundaryControl_mergeAltHint%',
  '%interlinearizer_boundaryControl_split%',
  '%interlinearizer_phraseBox_glossLabel%',
  '%interlinearizer_phraseBox_edit%',
  '%interlinearizer_phraseBox_unlink%',
  '%interlinearizer_phraseBox_splitHere%',
  '%interlinearizer_tokenChip_removeFromPhrase%',
  '%interlinearizer_tokenChip_addToPhrase%',
] as const satisfies `%${string}%`[];

/**
 * One piece of the baseline-text render: a verbatim text run, an inline verse superscript, or a
 * splittable gap. Concatenating every piece's `text` (superscripts contribute none) reproduces the
 * segment's `baselineText` byte-for-byte.
 */
type BaselinePiece =
  | {
      kind: 'text';
      /** Stable React key derived from this piece's char offset. */
      key: string;
      /** A verbatim slice of `baselineText`. */
      text: string;
      /** Ref of the word token that spans exactly this slice; `undefined` when no word token does. */
      wordRef: string | undefined;
    }
  | {
      kind: 'gap';
      /** Stable React key derived from this piece's char offset. */
      key: string;
      /** The verbatim slice of `baselineText` that ends at the split anchor. */
      text: string;
      /** The split anchor ref an Alt+click here dispatches. */
      splitRef: string;
      /** The direction of the bidi run that the gap renders in. */
      direction: TextDirection;
      /** Ref of the word token that spans exactly this slice; `undefined` when no word token does. */
      wordRef: string | undefined;
    }
  | {
      kind: 'superscript';
      /** Stable React key derived from this piece's char offset. */
      key: string;
      /** The verse label to render as a superscript at this position. */
      label: string;
    };

/**
 * Builds the ordered baseline-text render pieces for a segment. Partitions `baselineText` at every
 * token boundary, verse-start offset, and split-gap end so each slice can be rendered as its own
 * span; the partition is exhaustive, so concatenating the slices reproduces `baselineText` exactly
 * (no whitespace or punctuation is dropped). A verse superscript is emitted at each verse-start
 * offset, and the gap slice ending immediately before a split anchor is marked splittable.
 *
 * @param segment - The segment whose baseline text is being laid out.
 * @param verseStartLabelByOffset - Char offset → verse superscript label.
 * @param splitGapByOffset - Anchor char offset → split anchor ref; the gap slice ending at that
 *   offset becomes the splittable gap.
 * @param paragraphDirection - The direction of the text as a whole.
 */
function buildBaselinePieces(
  segment: Segment,
  verseStartLabelByOffset: ReadonlyMap<number, string>,
  splitGapByOffset: ReadonlyMap<number, string>,
  paragraphDirection: TextDirection,
): BaselinePiece[] {
  const { baselineText, tokens } = segment;
  // Every offset at which the text must be cut into its own span: string ends, token edges, verse
  // starts, and split-anchor starts. Sorted and de-duplicated so the walk visits each once.
  const cuts = new Set<number>([0, baselineText.length]);
  tokens.forEach((t) => {
    cuts.add(t.charStart);
    cuts.add(t.charEnd);
  });
  verseStartLabelByOffset.forEach((_label, offset) => cuts.add(offset));
  splitGapByOffset.forEach((_ref, offset) => cuts.add(offset));
  const sortedCuts = [...cuts].sort((a, b) => a - b);
  const runDirectionOf = runDirectionsOf(baselineText, paragraphDirection);
  const wordByStart = new Map(tokens.filter((t) => t.type === 'word').map((t) => [t.charStart, t]));

  const pieces: BaselinePiece[] = [];
  for (let i = 0; i < sortedCuts.length; i += 1) {
    const start = sortedCuts[i];
    const label = verseStartLabelByOffset.get(start);
    if (label !== undefined) pieces.push({ kind: 'superscript', key: `sup-${start}`, label });
    const end = sortedCuts[i + 1];
    if (end === undefined) break;
    const text = baselineText.slice(start, end);
    const splitRef = splitGapByOffset.get(end);
    const key = `piece-${start}`;
    const word = wordByStart.get(start);
    const wordRef = word?.charEnd === end ? word.ref : undefined;
    if (splitRef !== undefined) {
      const direction = runDirectionOf(start, end);
      pieces.push({ kind: 'gap', key, text, splitRef, direction, wordRef });
    } else {
      pieces.push({ kind: 'text', key, text, wordRef });
    }
  }
  return pieces;
}

/**
 * The word under a click on the baseline text rendered in `baselineTextEl`, or the last word before
 * it when the click lands between words. A click on a verse number gives that verse's first word. A
 * click ahead of every word gives the first word. Undefined when the click hits no baseline text or
 * the segment has no word.
 */
function wordTokenAtClick(
  event: MouseEvent,
  baselineTextEl: HTMLElement,
  segment: Segment,
): Token | undefined {
  const caret = document.caretPositionFromPoint(event.clientX, event.clientY);
  if (!caret || !baselineTextEl.contains(caret.offsetNode)) return undefined;
  const caretElement =
    caret.offsetNode instanceof Element ? caret.offsetNode : caret.offsetNode.parentElement;
  const inSuperscript = !!caretElement?.closest('sup');
  // Superscript labels are not part of `baselineText`, so their text is skipped in the count.
  const walker = document.createTreeWalker(baselineTextEl, NodeFilter.SHOW_TEXT, (node) =>
    node.parentElement?.closest('sup') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  );
  // A caret in a superscript or on an element matches no counted text node, so the count stops at
  // the first counted text after the caret.
  const caretPoint = document.createRange();
  caretPoint.setStart(caret.offsetNode, caret.offset);
  let charOffset = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node === caret.offsetNode) {
      charOffset += caret.offset;
      break;
    }
    if (caretPoint.comparePoint(node, 0) > 0) break;
    /* v8 ignore next -- a text node's content is never null */
    charOffset += node.textContent?.length ?? 0;
  }
  const words = segment.tokens.filter((t) => t.type === 'word');
  // The verse number sits ahead of any punctuation that opens its verse.
  const wordAfterVerseNumber = inSuperscript
    ? words.find((t) => t.charStart >= charOffset)
    : undefined;
  return wordAfterVerseNumber ?? words.findLast((t) => t.charStart <= charOffset) ?? words[0];
}

/** The verse that `token` lies in. A heading's tokens lie in the start verse of `segment`. */
function verseRefOfToken(segment: Segment, token: Token): ScriptureRef {
  const { book, chapter, verse } = segment.startRef;
  const verseStart = segment.verseStarts.findLast((vs) => vs.charStart <= token.charStart);
  if (!verseStart) return { book, chapter, verse };
  /* v8 ignore next -- every verse start the tokenizer emits names a verse number */
  const verseNum = firstVerseNumber(verseStart.number) ?? verse;
  return { book, chapter: verseStart.chapter, verse: verseNum };
}

/**
 * The segment card's own classes. Both states carry a real border so activating a segment only
 * recolors it — never adds or removes one, which would change the segment's height by 2px and shift
 * every segment below it.
 */
function segmentCardClassName(isActive: boolean): string {
  return isActive
    ? 'tw:w-full tw:rounded tw:border tw:border-border tw:bg-muted/50 tw:p-2'
    : 'tw:w-full tw:rounded tw:border tw:border-border/40 tw:p-2 tw:transition-colors tw:hover:bg-muted/30';
}

/**
 * The segment's verse starts after its first, which the gutter's range cannot place within the
 * card, each labeled from `verseStartLabels` (parallel by index) or, absent an entry, by its
 * verbatim number.
 */
function innerVerseStarts(
  segment: Segment,
  verseStartLabels: readonly string[] | undefined,
): { verseStart: VerseStart; label: string }[] {
  return segment.verseStarts.slice(1).map((verseStart, i) => ({
    verseStart,
    label: verseStartLabels?.[i + 1] ?? verseStart.number,
  }));
}

/** The segmentation state that decides which of a segment's gaps are splittable. */
type SplitGapContext = Readonly<{
  /** Whether the analysis is read-only, which has no splittable gap anywhere. */
  readOnly: boolean;
  /** Current phrase-interaction mode; only `view` offers splits. */
  phraseMode: PhraseMode;
  /** Token ref → the original removed default start a split there should restore. */
  formerBoundaries: ReadonlyMap<string, string>;
  /** Token refs whose word boundary falls mid-phrase, which may not be split. */
  straddledBoundaryRefs: ReadonlySet<string>;
}>;

/**
 * Split anchor by the char offset of the gap that precedes it, for baseline-text mode: for each
 * eligible word-word pair the split anchor's leading gap (the inter-token region just before the
 * anchor token) becomes a splittable gap. Eligibility follows the same rules the token-chip marker
 * uses.
 *
 * A split at a former boundary dispatches the original removed default start (which may be leading
 * punctuation) so the delta can normalize back to the default segmentation; otherwise the anchor
 * comes from the punctuation-travel rule.
 *
 * The gap is keyed by the offset of the token the split actually lands before (the dispatched ref's
 * own token), so the highlighted caret sits exactly where the boundary will fall — including a
 * former boundary whose leading-punctuation ref is a few characters left of the word anchor.
 */
function splitGapsByOffset(
  segment: Segment,
  { readOnly, phraseMode, formerBoundaries, straddledBoundaryRefs }: SplitGapContext,
): ReadonlyMap<number, string> {
  const map = new Map<number, string>();
  if (readOnly || phraseMode.kind !== 'view' || segment.heading) return map;
  const { tokens, baselineText } = segment;
  const tokenByRef = new Map(tokens.map((t) => [t.ref, t]));
  let prevWord: Token | undefined;
  let pendingPunct: Token[] = [];
  tokens.forEach((token) => {
    if (!isWordToken(token)) {
      pendingPunct.push(token);
      return;
    }
    if (prevWord !== undefined && !straddledBoundaryRefs.has(token.ref)) {
      const anchor = resolveSplitAnchor(prevWord, token, pendingPunct, baselineText);
      const splitRef = formerBoundaries.get(token.ref) ?? anchor;
      const splitToken = tokenByRef.get(splitRef);
      /* v8 ignore next -- the split ref always names a token in this segment */
      if (splitToken !== undefined) {
        map.set(splitToken.charStart, splitRef);
      }
    }
    prevWord = token;
    pendingPunct = [];
  });
  return map;
}

/**
 * The segment's left gutter cell: a fixed-width column showing the segment's verse-range label
 * (e.g. `5`, `2–3`, `29–2:1`), top-aligned so the number sits level with the first content row.
 * Purely presentational — clicks fall through to the card's own background-select — so it carries
 * no interactive role and is not a tab stop.
 *
 * @param props.label - The verse-range label to render, or `undefined` to render an empty gutter
 *   (reserving the column width so the content stays aligned across cards).
 */
function SegmentGutter({ label }: { label: string | undefined }) {
  return (
    <span
      className="tw:w-8 tw:shrink-0 tw:select-none tw:pt-0.5 tw:text-end tw:text-xs tw:font-semibold tw:leading-none tw:text-muted-foreground"
      data-testid="segment-gutter-label"
    >
      {/* Without the isolate, an RTL paragraph shows a merged `2–3` as `3–2`; the en dash splits
          its digits into separate runs. */}
      <bdi dir="ltr">{label}</bdi>
    </span>
  );
}

/**
 * Publishes the width of a space as rendered in `host`'s font, both as the `--gap-space` custom
 * property on `host` and as the return value, so the split-gap layers can size themselves to the
 * gap they sit over. CSS `ch` is not interchangeable with this: under a font fallback it can
 * disagree with the space actually drawn, leaving the caret visibly off center.
 *
 * @returns The width in whole pixels, or `0` until the first measurement lands.
 */
function useGapSpaceWidth(host: HTMLElement | undefined): number {
  const [spaceWidth, setSpaceWidth] = useState(0);
  useLayoutEffect(() => {
    if (!host) return undefined;
    const measure = () => {
      const probe = document.createElement('span');
      probe.textContent = ' ';
      probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre';
      host.appendChild(probe);
      const { width } = probe.getBoundingClientRect();
      probe.remove();
      // Rounded to whole pixels so the tint and the caret centered in it round together; against a
      // fractional width they round independently and the caret lands a device pixel to one side.
      const rounded = Math.round(width);
      host.style.setProperty('--gap-space', `${rounded}px`);
      setSpaceWidth(rounded);
    };
    measure();
    // A late webfont swap changes the advance under an already-measured baseline.
    /* v8 ignore next 2 -- jsdom implements no `document.fonts`, so the guard never takes both arms */
    document.fonts?.addEventListener('loadingdone', measure);
    return () => document.fonts?.removeEventListener('loadingdone', measure);
  }, [host]);
  return spaceWidth;
}

/** Props for {@link BaselineSplitGap}. */
type BaselineSplitGapProps = Readonly<{
  /** The verbatim slice that ends at the split anchor, which may be a whole word. */
  text: string;
  /** The split anchor ref an Alt+click here dispatches. */
  splitRef: string;
  /** Localized tooltip for the split affordance. */
  splitLabel: string;
  /** Dispatches the split; receives the click event (to gate on Alt) and the anchor ref. */
  onSplit: (event: MouseEvent, splitRef: string) => void;
  /** Width of a space as rendered in the baseline font, in whole pixels. */
  gapSpaceWidth: number;
  /** The direction of the bidi run that holds the gap; the gap's markers face that run's start edge. */
  direction: TextDirection;
  /** Ref of the word token that the gap's text is; `undefined` when the text is no word. */
  wordRef: string | undefined;
  /** Whether the gap's text is the focused word. */
  isFocusedWord: boolean;
}>;

/**
 * Renders one splittable baseline-text gap as its verbatim text, which while Alt is held gains a
 * tint and a slim, absolutely-positioned insertion caret (adding no width) marking where a split
 * lands. A whitespace gap stays clickable where the line wraps there, and wraps as its bare space
 * would.
 */
function BaselineSplitGap({
  text,
  splitRef,
  splitLabel,
  onSplit,
  gapSpaceWidth,
  direction,
  wordRef,
  isFocusedWord,
}: BaselineSplitGapProps) {
  const isBlank = text.trim() === '';
  // The caret sits half a space toward the start edge of the gap's run, which is leftward only in
  // an LTR run. The tooltip renders outside the segment list, so it cannot inherit a direction.
  const halfSpaceShiftPx = Math.round(gapSpaceWidth / 2) * (direction === 'rtl' ? 1 : -1);
  return (
    <>
      {/* Enclosed in the marker, the space would be an unbreakable box a wrap strands on its own line. */}
      {isBlank && text}
      <AltHoverTooltip
        content={tooltipContentOrUndefined(resolvedOrEmpty(splitLabel))}
        // A blank gap's trigger is the zero-width marker at the space's trailing edge, so without
        // this the tooltip centers half a space past the caret, toward the text's start edge. The
        // platform `Tooltip` centers its content, an alignment `alignOffset` does not apply to.
        /* v8 ignore next -- a text-bearing gap needs no shift; both arms are one literal each */
        contentStyle={isBlank ? { transform: `translateX(${halfSpaceShiftPx}px)` } : {}}
      >
        {(onMouseMove) => (
          // Keyboard split is out of scope, so this is a pointer-only affordance (matching the
          // segment container's own click handler); the a11y lint rules are disabled here.
          // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
          <span
            className={`tw:group/split tw:relative tw:alt-held:cursor-pointer ${
              isBlank ? '' : 'tw:rounded tw:alt-held:bg-accent/30 tw:alt-held:hover:bg-accent/60'
            }`}
            data-testid="baseline-split-gap"
            // `dir` points the logical insets and `translate-half-s` at the start edge of the gap's
            // run. In an LTR run inside RTL text, that edge is opposite the list's. `unicode-bidi:
            // normal` drops the isolate that `dir` brings, because an isolate would reorder a
            // text-bearing gap among its neighbors.
            dir={direction}
            style={{ unicodeBidi: 'normal' }}
            onClick={(event) => onSplit(event, splitRef)}
            onMouseMove={onMouseMove}
          >
            {!isBlank && (
              <span
                className={isFocusedWord ? 'tw:active-word-underline' : undefined}
                data-word-ref={wordRef}
              >
                {text}
              </span>
            )}
            {/* Both layers sit back over the space this zero-width box follows. The tint stops at
                the space so it never paints over a glyph; the target spills evenly past both edges,
                since a line break consumes the space and would leave nothing to click. Keep this
                box inline — as an `inline-block` its width breaks the line differently from the
                bare space and clips both layers out of hit-testing. */}
            {isBlank && (
              <>
                <span
                  aria-hidden="true"
                  className="tw:pointer-events-none tw:absolute tw:inset-y-0 tw:-inset-s-(--gap-space) tw:hidden tw:w-(--gap-space) tw:rounded tw:bg-accent/30 tw:group-hover/split:bg-accent/60 tw:alt-held:block"
                  data-testid="baseline-split-tint"
                />
                <span
                  aria-hidden="true"
                  className="tw:absolute tw:inset-y-0 tw:-inset-s-[calc(var(--gap-space)+3px)] tw:hidden tw:w-[calc(var(--gap-space)+6px)] tw:alt-held:block"
                  data-testid="baseline-split-target"
                />
              </>
            )}
            {/* A blank gap centers the caret in the preceding space, not in its own zero-width box. */}
            <span
              aria-hidden="true"
              className={`tw:pointer-events-none tw:absolute tw:inset-y-0 tw:hidden tw:w-px tw:bg-muted-foreground tw:opacity-40 tw:transition-all tw:group-hover/split:bg-foreground tw:group-hover/split:opacity-100 tw:alt-held:block ${
                isBlank
                  ? 'tw:-inset-s-[calc(var(--gap-space)/2)] tw:translate-half-s'
                  : 'tw:inset-e-0'
              }`}
              data-testid="baseline-split-caret"
            />
          </span>
        )}
      </AltHoverTooltip>
    </>
  );
}

/** Memoized {@link BaselineSplitGap}, so a segment re-render skips its unchanged gaps. */
const MemoizedBaselineSplitGap = memo(BaselineSplitGap);

/** Props for {@link SegmentView}. */
type SegmentViewProps = Readonly<{
  /** Controls whether tokens are rendered as chips or as raw baseline text. */
  displayMode: SegmentDisplayMode;
  /**
   * Height in pixels to hold while standing in for a segment whose chips have not been hydrated
   * yet, so the chips arriving shift nothing below. Omitted for a segment rendering in its own
   * right, which takes the height its content needs.
   */
  placeholderHeightPx?: number;
  /**
   * Segment id of the phrase being edited, or `undefined` outside edit mode; used to disable
   * cross-segment selection.
   */
  editPhraseSegmentId: string | undefined;
  /**
   * Token ref of the word token that should appear focused; `undefined` clears focus. In
   * `baseline-text` mode the word is underlined.
   */
  focusedTokenRef: string | undefined;
  /** Word token ref → the verbatim baseline text separating it from the previous word. */
  gapTextByWordRef: ReadonlyMap<string, string>;
  /**
   * The segment's verse-range label shown in its left gutter column (e.g. `5`, `2–3`, `29–2:1`),
   * computed by the list from the whole book's segmentation. Omitted when the list has no label for
   * this segment (the gutter renders empty).
   */
  gutterLabel?: string;
  /** Whether this segment corresponds to the currently active verse. */
  isActive: boolean;
  /**
   * Called when the segment or one of its word tokens is selected. In `baseline-text` mode the
   * whole segment is clickable. A click there passes the word clicked, the word before a click
   * between words, or else the segment's first word token. In `token-chip` mode only word tokens
   * trigger this, and `tokenRef` is the clicked token. `tokenRef` is omitted only when the segment
   * has no word token to anchor on. When the first word stands in for the whole segment, rather
   * than for a click on it, the call sets `anchor`.
   */
  onSelect: FocusActions['selectSegment'];
  /** The segment to render. */
  segment: Segment;
  /**
   * Label for each of the segment's `verseStarts`, parallel by index, shown as an inline
   * superscript for every start after the first — chapter-qualified (`chapter:number`) by the list
   * at a chapter transition and bare otherwise. Omitted (or a missing entry) falls back to the
   * verbatim `verseStarts[i].number`, since only the list has the cross-segment context to
   * qualify.
   */
  verseStartLabels?: readonly string[];
  /** Current phrase-interaction mode; controls token click behavior and disabled state. */
  phraseMode: PhraseMode;
  /** Setter for `phraseMode`; passed to phrase boxes so they can transition modes. */
  setPhraseMode: Dispatch<SetStateAction<PhraseMode>>;
  /**
   * The phraseId currently hovered anywhere in the interlinearizer. When set, phrase boxes matching
   * this id are highlighted even if the pointer is over a different segment.
   */
  hoveredPhraseId: string | undefined;
  /** Called when the pointer enters or leaves a phrase box; passes the phraseId or `undefined`. */
  onHoverPhrase: (phraseId: string | undefined) => void;
  /** Token ref → segment id lookup; passed through to `PhraseBox` for segment-scope edit. */
  tokenSegmentMap: ReadonlyMap<string, string>;
  /** Word token ref → flat book-level index; used to sort phrase tokens in document order. */
  tokenDocOrder: ReadonlyMap<string, number>;
  /** Each word token held, or spanned by a phrase, by ref; used to resolve focus context. */
  wordTokenByRef: ReadonlyMap<string, Token & { type: 'word' }>;
  /**
   * Resolved {@link SEGMENT_STRING_KEYS}. Supplied rather than subscribed to here, so no segment
   * re-renders or reflows the list under a scrolling reader as the strings arrive.
   */
  localizedStrings: LanguageStrings;
  /**
   * Bundled display toggles; `showFreeTranslation` gates the free-translation input, while the rest
   * pass through to {@link PhraseStripContextValue}.
   */
  viewOptions: ViewOptions;
  /** The stale free translations this segment shows, in document order; absent where it shows none. */
  staleFreeTranslations?: readonly StaleFreeTranslation[];
}>;

/**
 * Renders a segment as plain baseline text: its verbatim `baselineText` with inline verse
 * superscripts and, while Alt is held, splittable gaps.
 *
 * Also stands in for a segment whose chips are not hydrated, which is most of the mounted run — so
 * it holds none of the chip-mode hooks, and subscribes to no phrase state.
 */
function SegmentBaselineView({
  placeholderHeightPx,
  gutterLabel,
  isActive,
  onSelect,
  segment,
  verseStartLabels,
  phraseMode,
  viewOptions,
  localizedStrings,
  staleFreeTranslations,
  focusedTokenRef,
}: Pick<
  SegmentViewProps,
  | 'focusedTokenRef'
  | 'placeholderHeightPx'
  | 'gutterLabel'
  | 'isActive'
  | 'onSelect'
  | 'segment'
  | 'verseStartLabels'
  | 'phraseMode'
  | 'viewOptions'
  | 'localizedStrings'
  | 'staleFreeTranslations'
>) {
  const { showFreeTranslation } = viewOptions;
  const { book, chapter, verse } = segment.startRef;
  const ref: ScriptureRef = useMemo(() => ({ book, chapter, verse }), [book, chapter, verse]);

  const { dispatch, formerBoundaries, straddledBoundaryRefs } = useSegmentation();
  const readOnly = useAnalysisReadOnly();

  const sharedClassName = segmentCardClassName(isActive);

  /**
   * Splits the segment at the given anchor when the click carries the Alt modifier; a plain click
   * is left to fall through to the container, which selects the segment. Keeps the gesture Alt-only
   * so it never fights the plain-click select/focus behavior.
   */
  const handleBaselineGapClick = useCallback(
    (event: MouseEvent, splitRef: string) => {
      if (!event.altKey) return;
      event.stopPropagation();
      dispatch.split(splitRef);
    },
    [dispatch],
  );

  const verseStartLabelByOffset = useMemo(
    () =>
      new Map(
        innerVerseStarts(segment, verseStartLabels).map(({ verseStart, label }) => [
          verseStart.charStart,
          label,
        ]),
      ),
    [segment, verseStartLabels],
  );

  const splitGapByOffset = useMemo(
    () =>
      splitGapsByOffset(segment, {
        readOnly,
        phraseMode,
        formerBoundaries,
        straddledBoundaryRefs,
      }),
    [formerBoundaries, phraseMode, readOnly, segment, straddledBoundaryRefs],
  );

  const textDirection = useTextDirection();
  const baselinePieces = useMemo<BaselinePiece[]>(
    () => buildBaselinePieces(segment, verseStartLabelByOffset, splitGapByOffset, textDirection),
    [segment, verseStartLabelByOffset, splitGapByOffset, textDirection],
  );

  const [baselineTextEl, setBaselineTextEl] = useState<HTMLSpanElement | undefined>(undefined);
  const gapSpaceWidth = useGapSpaceWidth(baselineTextEl);

  const firstWordTokenRef = useMemo(
    () => segment.tokens.find((t) => t.type === 'word')?.ref,
    [segment.tokens],
  );

  const handleFreeTranslationFocus = useCallback(() => {
    if (firstWordTokenRef !== undefined) onSelect(ref, firstWordTokenRef, ANCHOR);
  }, [firstWordTokenRef, onSelect, ref]);

  /**
   * Selects this segment when its baseline-text body is clicked, focusing a word picked by where
   * the click lands. A click that hits no baseline text passes the first word token as an anchor.
   * An anchor keeps a focus that already lies in this segment. A clicked word selects the verse it
   * lies in. A word token is passed so the segment gains focus (and the active highlight) even when
   * it is verse 0 — a superscription that cannot be written back to the host as the active verse,
   * and so would otherwise never become active from a bare-ref select. Clicks inside the
   * free-translation input or its review buttons are ignored: the input already selects this
   * segment on focus, and reviewing a stale translation is no request to select its verse. The
   * click that ends a drag-selection is ignored too, so the selection survives.
   */
  const handleBaselineClick = useCallback(
    (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest('input, button')) return;
      if (document.getSelection()?.isCollapsed === false) return;
      const clickedWord = baselineTextEl && wordTokenAtClick(event, baselineTextEl, segment);
      if (clickedWord) onSelect(verseRefOfToken(segment, clickedWord), clickedWord.ref);
      else onSelect(ref, firstWordTokenRef, ANCHOR);
    },
    [baselineTextEl, firstWordTokenRef, onSelect, ref, segment],
  );

  // Baseline-text mode renders a clickable div, not a button, so the free-translation input can
  // sit inside the same box (an input may not be nested in a button). That input and its review
  // buttons handle their own focus and keys, so the container only needs a click handler; a
  // redundant key handler / role / tabIndex would add a non-functional tab stop, so the a11y
  // rules are disabled here.
  return (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
    <div
      aria-current={isActive ? 'true' : undefined}
      className={`${sharedClassName} tw:flex tw:flex-row tw:gap-2 tw:text-start`}
      data-segment-id={segment.id}
      data-testid="segment-container"
      onClick={handleBaselineClick}
      style={placeholderHeightPx === undefined ? undefined : { minHeight: placeholderHeightPx }}
    >
      <SegmentGutter label={gutterLabel} />
      <div className="tw:min-w-0 tw:flex-1" data-wrap-box>
        <span
          className="tw:block tw:font-mono tw:text-sm tw:text-foreground"
          ref={(el) => setBaselineTextEl(el ?? undefined)}
        >
          {baselinePieces.map((piece) => {
            if (piece.kind === 'superscript') {
              return <VerseSuperscript key={piece.key} label={piece.label} />;
            }
            // A splittable gap is plain text that becomes an Alt-clickable marker while Alt is
            // held. Unlike the token-chip / continuous strip's between-box slots, an icon dropped
            // into a monospace inter-word space would collide with the letters, so the marker is a
            // tint plus a slim vertical caret rather than a `Split` glyph.
            if (piece.kind === 'gap') {
              return (
                <MemoizedBaselineSplitGap
                  key={piece.key}
                  text={piece.text}
                  splitRef={piece.splitRef}
                  splitLabel={localizedStrings['%interlinearizer_boundaryControl_split%']}
                  onSplit={handleBaselineGapClick}
                  gapSpaceWidth={gapSpaceWidth}
                  direction={piece.direction}
                  wordRef={piece.wordRef}
                  isFocusedWord={piece.wordRef !== undefined && piece.wordRef === focusedTokenRef}
                />
              );
            }
            if (piece.wordRef === undefined)
              return <Fragment key={piece.key}>{piece.text}</Fragment>;
            return (
              <span
                key={piece.key}
                className={
                  piece.wordRef === focusedTokenRef ? 'tw:active-word-underline' : undefined
                }
                data-word-ref={piece.wordRef}
              >
                {piece.text}
              </span>
            );
          })}
        </span>
        {showFreeTranslation && (
          <SegmentFreeTranslationInput
            segmentId={segment.id}
            surfaceText={segment.baselineText}
            onFocus={handleFreeTranslationFocus}
            stale={staleFreeTranslations}
          />
        )}
      </div>
    </div>
  );
}

/**
 * Renders a single segment as either inline token chips or plain baseline text.
 *
 * The two modes are separate components because React instantiates every hook in a body whichever
 * branch returns, so a baseline segment sharing a body with the chip render would pay for the chip
 * hooks it never uses.
 */
export function SegmentView({ displayMode, ...rest }: SegmentViewProps) {
  const {
    placeholderHeightPx,
    gutterLabel,
    isActive,
    onSelect,
    segment,
    verseStartLabels,
    phraseMode,
    viewOptions,
    localizedStrings,
    staleFreeTranslations,
    focusedTokenRef,
  } = rest;
  if (displayMode === 'baseline-text') {
    return (
      <SegmentBaselineView
        placeholderHeightPx={placeholderHeightPx}
        gutterLabel={gutterLabel}
        isActive={isActive}
        onSelect={onSelect}
        segment={segment}
        verseStartLabels={verseStartLabels}
        phraseMode={phraseMode}
        viewOptions={viewOptions}
        localizedStrings={localizedStrings}
        staleFreeTranslations={staleFreeTranslations}
        focusedTokenRef={focusedTokenRef}
      />
    );
  }
  return <SegmentChipView {...rest} />;
}

/** Renders a segment as inline, interactive token chips with phrase boxes and arcs. */
function SegmentChipView({
  editPhraseSegmentId,
  focusedTokenRef,
  gapTextByWordRef,
  gutterLabel,
  isActive,
  onSelect,
  segment,
  verseStartLabels,
  phraseMode,
  setPhraseMode,
  hoveredPhraseId,
  onHoverPhrase,
  tokenSegmentMap,
  tokenDocOrder,
  wordTokenByRef,
  localizedStrings,
  viewOptions,
  staleFreeTranslations,
}: Omit<SegmentViewProps, 'displayMode'>) {
  const { showMorphology, showFreeTranslation } = viewOptions;
  const { book, chapter, verse } = segment.startRef;
  const ref: ScriptureRef = useMemo(() => ({ book, chapter, verse }), [book, chapter, verse]);

  const phraseLinkByRef = usePhraseLinkMap();
  const phraseLinkById = usePhraseLinkByIdMap();

  /** Bridges an {@link ArcOverlay} split-button click into the session's phrase split command. */
  const handleArcSplit = useArcSplitHandler();

  /**
   * Reports a gloss input's focus to the parent as a token and that token's verse: the token that
   * owns the input, else the group's first token. Stable across renders, so that memoized boxes
   * keep their bail-out.
   */
  const handleTokenClick = useCallback(
    (groupKey: string, tokenRef?: string) => {
      const targetRef = tokenRef ?? groupKey;
      const token = segment.tokens.find((t) => t.ref === targetRef);
      /* v8 ignore next -- every group key and chip ref names a token in this segment */
      onSelect(token ? verseRefOfToken(segment, token) : ref, targetRef);
    },
    [onSelect, ref, segment],
  );

  /** Groups of adjacent same-phrase tokens (or solo tokens) for rendering as `PhraseBox`es. */
  const tokenGroups = useMemo(
    () => groupTokens(segment.tokens, phraseLinkByRef),
    [segment.tokens, phraseLinkByRef],
  );

  const sharedClassName = segmentCardClassName(isActive);

  /**
   * `false` until just after the first paint, then `true`. Gates the link-slot fade transition: the
   * initial visibility state must snap into place before paint (fading in on mount would flash),
   * but every later flip of `isActive` should animate.
   */
  const [hasMounted, setHasMounted] = useState(false);
  useEffect(() => {
    setHasMounted(true);
  }, []);

  /**
   * Ref to the outer `tw:relative tw:overflow-visible` div that is both the SVG parent and the arc
   * measurement container. Using this element (rather than the inner token-row span) aligns the
   * coordinate origin with the SVG's `inset: 0` anchor, so arc y-positions are always correct.
   */
  // eslint-disable-next-line no-null/no-null
  const arcContainerRef = useRef<HTMLDivElement | null>(null);

  /**
   * Hover-preview state shared with ContinuousView: the hovered group key (controls float above
   * whichever fragment the pointer is over), link-candidate token refs, and would-become-free token
   * refs, plus their stable handlers.
   */
  const {
    hoveredGroupKey,
    setHoveredGroupKey,
    candidateTokenRefs,
    setCandidateTokenRefs,
    splitFreeTokenRefs,
    handleSplitHoverChange,
    handleHoverSplitFreeTokens,
    clearAll: clearHoverState,
  } = usePhraseHoverState();

  /** Clears both the hovered phrase id and all hover-preview state on mouse leave. */
  const clearAllHoverState = useCallback(() => {
    onHoverPhrase(undefined);
    clearHoverState();
  }, [onHoverPhrase, clearHoverState]);

  const candidatePhraseIds = useCandidatePhraseIds(candidateTokenRefs, phraseLinkByRef);

  /**
   * Resolved focus context — what's focused, what segment it's in, what phrase it belongs to. Built
   * once from `focusedTokenRef` so every highlight and slot decision reads the same resolution.
   */
  const focus = useMemo(
    () => resolveFocusContext(focusedTokenRef, wordTokenByRef, phraseLinkByRef, tokenSegmentMap),
    [focusedTokenRef, wordTokenByRef, phraseLinkByRef, tokenSegmentMap],
  );

  /** Render units (groups + slots) for this segment. */
  const renderUnits = useMemo(
    () => buildRenderUnits(segment.tokens, tokenGroups),
    [segment.tokens, tokenGroups],
  );

  /**
   * Per-slot `focusedSideIsPrev`, precomputed once by walking the render units in document order. A
   * slot's value is `true` once the focused group has been seen (focus is start-ward of the slot),
   * `false` before it (focus is end-ward), and `undefined` when nothing is focused. Keyed by render
   * unit so the render body can look it up instead of threading a cursor through the map.
   */
  const focusedSideIsPrevByUnit = useMemo(() => {
    const map = new Map<RenderUnit, boolean | undefined>();
    let focusedGroupSeen = false;
    renderUnits.forEach((unit) => {
      if (unit.kind === 'group') {
        if (unit.group.tokens.some((t) => t.ref === focusedTokenRef)) focusedGroupSeen = true;
      } else {
        map.set(unit, focusedTokenRef === undefined ? undefined : focusedGroupSeen);
      }
    });
    return map;
  }, [renderUnits, focusedTokenRef]);

  /**
   * Verse-start token ref → verse label for the verse starts partway through the card, so the slot
   * that begins each of those verses can carry its number.
   */
  const verseStartLabelByTokenRef = useMemo(() => {
    const map = new Map<string, string>();
    innerVerseStarts(segment, verseStartLabels).forEach(({ verseStart, label }) => {
      const startToken = verseStartToken(segment, verseStart);
      if (startToken) map.set(startToken.ref, label);
    });
    return map;
  }, [segment, verseStartLabels]);

  /**
   * Normalized strip items handed to the shared {@link PhraseStrip} body. Each slot carries the
   * verse label when a verse begins at it (its following group's first token, or one of its own gap
   * punctuation tokens, is a verse start); {@link PhraseSlot} renders that number below the link
   * icon. Both slot neighbors are in this segment by construction (one segment per render), so both
   * slot segment ids are `segment.id`.
   */
  const stripItems = useMemo<StripItem[]>(
    () =>
      renderUnits.map((unit) => {
        if (unit.kind === 'group') {
          return {
            kind: 'group',
            key: unit.group.tokens[0].ref,
            group: unit.group,
            isFocused: unit.group.tokens.some((t) => t.ref === focusedTokenRef),
          };
        }
        const { prevGroup, nextGroup } = unit.slot;
        const key = `slot-${prevGroup?.tokens[prevGroup.tokens.length - 1]?.ref ?? 'start'}-${nextGroup?.tokens[0]?.ref ?? 'end'}`;
        return {
          kind: 'slot',
          key,
          slot: unit.slot,
          prevSegmentId: segment.id,
          nextSegmentId: segment.id,
          focusedSideIsPrev: focusedSideIsPrevByUnit.get(unit),
          verseLabel: slotVerseLabel(unit.slot, verseStartLabelByTokenRef),
        };
      }),
    [renderUnits, segment.id, focusedSideIsPrevByUnit, focusedTokenRef, verseStartLabelByTokenRef],
  );

  const editPhraseTokens = useEditPhraseTokens(phraseMode);

  /**
   * Strip-wide context value for this segment's render. `onHoverPhrase` doubles as the
   * candidate-phrase hover callback. The active segment is this segment only while it is the active
   * verse; the link-slot transition is suppressed until just after first paint so the initial state
   * snaps in without a flash.
   */
  const linkLabel = useLinkLabelValue(
    focus.focusedPhraseLink,
    focus.focusedFreeToken,
    gapTextByWordRef,
    tokenDocOrder,
    wordTokenByRef,
  );

  const stripContext = usePhraseStripContextValue({
    phraseMode,
    setPhraseMode,
    editPhraseTokens,
    editPhraseSegmentId,
    tokenSegmentMap,
    tokenDocOrder,
    onHoverPhrase,
    onHoverCandidateTokens: setCandidateTokenRefs,
    onHoverSplitFreeTokens: handleHoverSplitFreeTokens,
    activeSegmentId: isActive ? segment.id : undefined,
    unlinkTokensLabel: localizedStrings['%interlinearizer_linkButton_unlink%'],
    boundaryMergeLabel: localizedStrings['%interlinearizer_boundaryControl_merge%'],
    boundaryMergeAltHint: localizedStrings['%interlinearizer_boundaryControl_mergeAltHint%'],
    boundarySplitLabel: localizedStrings['%interlinearizer_boundaryControl_split%'],
    phraseGlossLabel: localizedStrings['%interlinearizer_phraseBox_glossLabel%'],
    phraseEditLabel: localizedStrings['%interlinearizer_phraseBox_edit%'],
    phraseUnlinkLabel: localizedStrings['%interlinearizer_phraseBox_unlink%'],
    removeTokenFromPhraseTemplate: localizedStrings['%interlinearizer_tokenChip_removeFromPhrase%'],
    addTokenToPhraseTemplate: localizedStrings['%interlinearizer_tokenChip_addToPhrase%'],
    glossPlaceholder: resolvedOrEmpty(localizedStrings['%interlinearizer_glossInput_placeholder%']),
    skipLinkTransition: !hasMounted,
    showMorphology,
  });

  /** True when any committed phrase exists in this segment. */
  const hasRealPhraseInSegment = tokenGroups.some((g) => g.phraseLink !== undefined);

  /**
   * Ref of the first word token in this segment, used to focus its phrase when the background is
   * clicked.
   */
  const firstWordTokenRef = useMemo(
    () => segment.tokens.find((t) => t.type === 'word')?.ref,
    [segment.tokens],
  );

  /**
   * Brings this segment's first phrase into focus and updates the active verse when the click lands
   * on segment background or structural wrappers rather than a genuinely interactive element. The
   * token row and arc container fill most of the segment, so a strict `target === currentTarget`
   * check would only catch the thin padding ring; instead we ignore the click when it originated
   * inside an interactive element or anywhere inside a phrase box, each of which handles its own
   * selection. The `label` and `[data-phrase-box]` cases cover clicks on a token chip's surrounding
   * `<label>` or surface-text span: the browser forwards those to the chip's input (firing its own
   * phrase focus), so the background handler must not override that focus. The `[data-link-slot]`
   * case is the inter-phrase link slot, an empty clickable gap outside the active segment, where
   * its button is hidden in place; ignoring it keeps the click a no-op, matching the
   * buttons-visible behavior. Everything else — padding, arc gutters, empty wrap space — focuses
   * the first phrase.
   */
  const handleBackgroundClick = useCallback(
    (event: MouseEvent) => {
      if (firstWordTokenRef === undefined) return;
      if (
        event.target instanceof Element &&
        event.target.closest(
          'button, a, input, textarea, select, label, [contenteditable="true"], [data-phrase-box], [data-link-slot]',
        )
      ) {
        return;
      }
      onSelect(ref, firstWordTokenRef, ANCHOR);
    },
    [firstWordTokenRef, onSelect, ref],
  );

  /**
   * Makes this segment the active verse when the free-translation input gains focus, so editing a
   * segment's translation behaves like selecting it. A no-op when the segment has no word token to
   * anchor the selection on.
   */
  const handleFreeTranslationFocus = useCallback(() => {
    if (firstWordTokenRef !== undefined) onSelect(ref, firstWordTokenRef, ANCHOR);
  }, [firstWordTokenRef, onSelect, ref]);

  const {
    arcPaths,
    stripTopPadding: tokenRowTopPadding,
    stripRowGap,
    stripLeftPadding,
    stripRightPadding,
    // A segment with no phrase link has no arc to draw, and its padding is settled without
    // measuring, so it skips the pass and the resize observer that watches for re-wraps.
  } = useArcPaths(arcContainerRef, hasRealPhraseInSegment, hasRealPhraseInSegment, [
    tokenGroups,
    phraseMode,
    isActive,
  ]);

  // Token-chip mode renders a div, not a button: the word tokens (via PhraseBox gloss inputs) are
  // the interactive elements, and the background click below only focuses the first phrase, which
  // keyboard users reach through those token elements directly. A redundant key handler / role /
  // tabIndex would add a non-functional tab stop, so the a11y rules are disabled here.
  return (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
    <div
      aria-current={isActive ? 'true' : undefined}
      className={`${sharedClassName} tw:flex tw:flex-row tw:gap-2`}
      data-segment-id={segment.id}
      data-testid="segment-container"
      onClick={handleBackgroundClick}
    >
      <SegmentGutter label={gutterLabel} />
      {/* Tagged as the box rows wrap inside, which the height predictor measures. */}
      <div className="tw:min-w-0 tw:flex-1" data-wrap-box>
        <div className="tw:arc-container" ref={arcContainerRef}>
          <MemoizedArcOverlay
            arcPaths={arcPaths}
            phraseMode={phraseMode}
            hoveredPhraseId={hoveredPhraseId}
            focusedPhraseId={focus.focusedPhraseId}
            candidatePhraseIds={candidatePhraseIds}
            phraseLinkById={phraseLinkById}
            tokenDocOrder={tokenDocOrder}
            splitHereLabel={localizedStrings['%interlinearizer_phraseBox_splitHere%']}
            onArcSplit={handleArcSplit}
            onSplitHoverChange={handleSplitHoverChange}
            onHoverPhrase={onHoverPhrase}
          />
          <PhraseStripProvider value={stripContext}>
            <LinkLabelProvider value={linkLabel}>
              <span
                className="tw:token-row tw:pointer-events-none"
                style={{
                  paddingTop: `${tokenRowTopPadding}px`,
                  paddingLeft: `${stripLeftPadding}px`,
                  paddingRight: `${stripRightPadding}px`,
                  rowGap: `${stripRowGap}px`,
                }}
                onMouseLeave={clearAllHoverState}
              >
                <PhraseStrip
                  items={stripItems}
                  phraseMode={phraseMode}
                  focus={focus}
                  hoveredPhraseId={hoveredPhraseId}
                  hoveredGroupKey={hoveredGroupKey}
                  candidateTokenRefs={candidateTokenRefs}
                  splitFreeTokenRefs={splitFreeTokenRefs}
                  onHoverPhrase={onHoverPhrase}
                  setHoveredGroupKey={setHoveredGroupKey}
                  onFocusPhrase={handleTokenClick}
                />
              </span>
            </LinkLabelProvider>
          </PhraseStripProvider>
        </div>
        {showFreeTranslation && (
          <SegmentFreeTranslationInput
            segmentId={segment.id}
            surfaceText={segment.baselineText}
            onFocus={handleFreeTranslationFocus}
            stale={staleFreeTranslations}
          />
        )}
      </div>
    </div>
  );
}

/**
 * Reduces a focused token to what `segment` renders differently because of it, which for a focus
 * outside the segment is only the side that focus lies on.
 *
 * @returns The focused ref itself when the focus is inside `segment`, a marker naming the side it
 *   lies on when it is outside, or `undefined` when nothing is focused.
 */
function focusViewOf(
  segment: Segment,
  focusedTokenRef: string | undefined,
  tokenSegmentMap: ReadonlyMap<string, string>,
  tokenDocOrder: ReadonlyMap<string, number>,
): string | undefined {
  if (focusedTokenRef === undefined) return undefined;
  if (tokenSegmentMap.get(focusedTokenRef) === segment.id) return focusedTokenRef;
  // Every token in a segment shares the segment's side, so the first one stands in for all of them.
  const ownRef = segment.tokens.find(isWordToken)?.ref;
  const own = ownRef === undefined ? undefined : tokenDocOrder.get(ownRef);
  const focused = tokenDocOrder.get(focusedTokenRef);
  if (own === undefined || focused === undefined) return 'foreign';
  return focused < own ? 'foreign-before' : 'foreign-after';
}

/**
 * Props comparison for {@link MemoizedSegmentView}: a shallow compare except for `focusedTokenRef`,
 * which a segment not holding the focus sees only as the side the focus lies on, so focus moving
 * within some other segment leaves it equal.
 */
export function arePropsEqual(prev: SegmentViewProps, next: SegmentViewProps): boolean {
  if (
    focusViewOf(prev.segment, prev.focusedTokenRef, prev.tokenSegmentMap, prev.tokenDocOrder) !==
    focusViewOf(next.segment, next.focusedTokenRef, next.tokenSegmentMap, next.tokenDocOrder)
  ) {
    return false;
  }
  // Both sides carry the same keys — SegmentViewProps is closed — so iterating one side's is enough.
  return Object.keys(prev).every(
    (key) => key === 'focusedTokenRef' || Object.is(Reflect.get(prev, key), Reflect.get(next, key)),
  );
}

/** Memoized version of {@link SegmentView}; use in render-stable segment lists. */
const MemoizedSegmentView = memo(SegmentView, arePropsEqual);
export default MemoizedSegmentView;
