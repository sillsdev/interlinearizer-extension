import type { MorphemeAnalysis, Token } from 'interlinearizer';
import { BookOpen } from 'lucide-react';
import { PopoverAnchor, Tooltip, TooltipContent, TooltipTrigger } from 'platform-bible-react';
import {
  cloneElement,
  isValidElement,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
  useState,
} from 'react';
import {
  useAnalysisReadOnly,
  useMorphemeGlossDispatch,
  useReportGlossEditing,
} from './AnalysisStore';
import useGlossDraft from '../hooks/useGlossDraft';
import { useDisplayedGloss } from './LexiconSenses';
import { TOKEN_CHIP_LABEL_KEYS, type TokenChipLabels } from './PhraseStripContext';
import { STATUS_TEXT_COLOR_CLASS } from '../types/status-colors';
import { formatTemplate } from '../utils/format-template';
import { resolvedOrEmpty, tooltipContentOrUndefined } from '../utils/localized-strings';

/** The narrowest a morpheme column goes, below which its form and gloss stop being legible. */
const MIN_MORPHEME_COLUMN = '4ch';

/**
 * Width of the row-label column, in a labeled box and in a field aligned with one. The floor fits
 * the English labels. A longer localized label widens only its own grid, breaking the alignment.
 */
const ROW_LABEL_TRACK = 'minmax(8rem, max-content)';

/** Styling for a row label, in a labeled box and on a field aligned with one. */
export const ROW_LABEL_CLASS = 'tw:whitespace-nowrap tw:pe-1 tw:text-xs tw:text-muted-foreground';

/**
 * Inline _display_ of an analyzed token's morpheme breakdown. The popover where forms are actually
 * entered lives separately.
 *
 * The breakdown renders as a boxed grid: each grid column is one morpheme, with its form on the top
 * row directly above its gloss on the second row, so a morpheme and its gloss always share a
 * column. Where a morpheme stores no gloss of its own, the box's own gloss cell shows the gloss of
 * the morpheme's lexicon sense instead. A third row, in the same column, holds the morpheme's
 * lexicon link: the caller's control where it supplies one, otherwise a mark on a gloss that comes
 * from the lexicon. The box appears only for tokens that have a breakdown; an unanalyzed token's
 * "define breakdown" affordance lives in {@link TokenChip} instead.
 *
 * The whole forms row is a single accessible "edit breakdown" control rather than one labeled
 * button per morpheme: every form cell opens the same whole-breakdown editor, so per-cell labels
 * would be redundant for assistive tech. Hovering anywhere in the box tints the whole forms row
 * (the action is breakdown-wide, not per-morpheme), tracked with local hover state. While the
 * editor popover is open the box takes an accent ring so it reads as the one being edited.
 *
 * Renders the {@link PopoverAnchor} the editor popover is positioned from; the caller owns the
 * `Popover` root and the popover content.
 */
function MorphemeBoxInner({
  token,
  surfaceText,
  morphemes,
  stale = false,
  unapproved = false,
  analysisLanguage,
  disabled,
  popoverOpen,
  onEditBreakdown,
  onGlossFocus,
  renderGloss,
  renderSenseLink,
  rowLabels,
  readOnly,
  morphemeTestId,
  glossTestId,
  noGlossLabel,
  noBreakdownLabel,
  markLexiconGlosses = true,
  labels = TOKEN_CHIP_LABEL_KEYS,
}: Readonly<{
  /**
   * The analyzed word token whose breakdown is shown, and whose ref each gloss commits against.
   * Omitted where the breakdown belongs to an analysis rather than to one token, which supplies
   * `surfaceText` and its own `renderGloss` instead.
   */
  token?: Token & { type: 'word' };
  /** The word the breakdown splits, naming it in the edit control. Defaults to the token's. */
  surfaceText?: string;
  /** The ordered morpheme breakdown; one grid column per entry. */
  morphemes: readonly MorphemeAnalysis[];
  /** Whether the forms were split from a different spelling, which renders them in stale styling. */
  stale?: boolean;
  /**
   * Whether the breakdown is a record that no one has approved, which renders its glosses as
   * suggested.
   */
  unapproved?: boolean;
  /** BCP 47 tag for reading and writing each morpheme gloss. */
  analysisLanguage: string;
  /** When true, the box is non-interactive and form-cell clicks do not open the editor. */
  disabled: boolean;
  /** When true, the editor popover is open; the box renders its active look. */
  popoverOpen: boolean;
  /**
   * Called when a form cell is clicked (while enabled) to open the whole-breakdown editor. A
   * read-only box renders no such control, so it needs none.
   */
  onEditBreakdown?: () => void;
  /**
   * Called when any morpheme gloss input receives focus, so the chip can report the token as
   * focused; these fields are gloss fields of the same token as the chip's own gloss input, so
   * focusing one must move the view's focus just as focusing that input does.
   */
  onGlossFocus?: () => void;
  /**
   * Renders the gloss cell for one morpheme. Omitted, each gloss is a token-keyed input committing
   * through the analysis store; supplying one commits against the analysis instead.
   */
  renderGloss?: (morpheme: MorphemeAnalysis, index: number) => ReactNode;
  /**
   * Renders the cell under one morpheme's gloss, where the caller owns the morpheme's lexicon link.
   * Omitted, that row carries the box's own mark for a gloss that comes from the lexicon, unless
   * `renderGloss` is supplied.
   */
  renderSenseLink?: (morpheme: MorphemeAnalysis, index: number) => ReactNode;
  /** Names the rows. Omitted, none is labeled. `senseLinks` labels the row `renderSenseLink` fills. */
  rowLabels?: Readonly<{ forms: string; glosses: string; senseLinks?: string }>;
  /** Whether the breakdown is shown without the affordances that edit it. */
  readOnly: boolean;
  /** `data-testid` marking each morpheme's form cell. */
  morphemeTestId?: string;
  /** `data-testid` marking each column's gloss cell. */
  glossTestId?: string;
  /**
   * Stands in for a morpheme carrying no gloss, where the breakdown is read-only. An editable one
   * shows a field there, which reads as waiting to be filled rather than as a gap.
   */
  noGlossLabel?: string;
  /** Shown where the analysis segments nothing. Omitted, nothing renders in that case. */
  noBreakdownLabel?: string;
  /** Whether a gloss that comes from a lexicon sense is marked as such. Defaults to `true`. */
  markLexiconGlosses?: boolean;
  /**
   * Accessible labels for this box and its gloss inputs, resolved once per strip. Defaults to the
   * unresolved keys, which is what they show until the strip's lookup lands.
   */
  labels?: TokenChipLabels;
}>) {
  // Hovering anywhere in the box tints the whole forms row: clicking any cell opens the same
  // whole-breakdown editor, so the affordance is breakdown-wide, not per-morpheme. Tracking hover
  // on the container (rather than per cell) avoids a one-frame un-tint as the pointer crosses the
  // gap between adjacent form cells.
  const [isFormsHovered, setIsFormsHovered] = useState(false);
  const inert = disabled || readOnly;

  /* v8 ignore next -- a token or a surface text is always supplied */
  const word = surfaceText ?? token?.surfaceText ?? '';
  const editLabel = formatTemplate(stale ? labels.editStaleMorphemes : labels.editMorphemes, {
    token: word,
  });
  const formColor = stale ? 'tw:gloss-stale' : 'tw:text-muted-foreground';

  const formTestId = morphemeTestId ?? (readOnly ? 'readonly-morpheme-form' : 'morpheme-form');
  const cellGlossTestId = glossTestId ?? (readOnly ? 'readonly-morpheme-gloss' : 'morpheme-gloss');

  if (morphemes.length === 0)
    return noBreakdownLabel ? (
      <span
        className="tw:text-sm tw:italic tw:text-muted-foreground"
        data-testid={`${formTestId}-none`}
      >
        {noBreakdownLabel}
      </span>
    ) : undefined;

  // Labels are the grid's first column, each sharing a row track with the cells it names so the two
  // line up by construction. The token strip passes none and gets the bare box.
  const labelTrack = rowLabels ? `${ROW_LABEL_TRACK} ` : '';
  const firstCell = rowLabels ? 2 : 1;

  /** One morpheme's form cell, which read-only renders as static text. */
  const formCell = (m: MorphemeAnalysis, i: number) => {
    const placement = { gridColumn: firstCell + i, gridRow: 1 };
    if (readOnly)
      return (
        <span
          className={`tw:flex tw:items-center tw:justify-center tw:truncate tw:whitespace-nowrap tw:px-0.5 tw:font-mono tw:text-xs ${formColor}`}
          data-testid={formTestId}
          key={m.id}
          style={placement}
        >
          {m.form}
        </span>
      );

    const formClassName = `tw:flex tw:items-center tw:justify-center tw:whitespace-nowrap tw:rounded tw:px-0.5 tw:font-mono tw:text-xs ${formColor} tw:transition-colors${inert ? '' : ' tw:cursor-pointer'}${isFormsHovered && !inert ? ' tw:bg-accent' : ''}`;
    // preventDefault stops the ancestor label from forwarding the click to the gloss input, where
    // the focus would dismiss the editor this same click opens.
    const handleClick = (e: MouseEvent) => {
      e.preventDefault();
      if (!inert) onEditBreakdown?.();
    };

    // The first cell is the single accessible "edit breakdown" control (a real button); the rest
    // share its click and hover behavior but carry no button semantics, so assistive tech sees one
    // control for the whole breakdown.
    if (i === 0)
      return (
        <button
          aria-label={editLabel}
          className={formClassName}
          data-testid={formTestId}
          key={m.id}
          style={placement}
          tabIndex={-1}
          type="button"
          onClick={handleClick}
        >
          {m.form}
        </button>
      );

    return (
      <span
        aria-hidden="true"
        className={formClassName}
        data-testid={formTestId}
        key={m.id}
        onClick={handleClick}
        // A span, unlike the first cell's button, is subject to two mouse-down focus moves that
        // would land outside the just-opened editor and dismiss it: the browser's label-to-control
        // forwarding, and the ancestor label's own handler.
        onMouseDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        style={placement}
      >
        {m.form}
      </span>
    );
  };

  /** One morpheme's lexicon link cell: the caller's element, placed directly in the grid. */
  const senseLinkCell = (m: MorphemeAnalysis, i: number) => {
    const cell = renderSenseLink?.(m, i);
    /* v8 ignore next -- every caller returns an element; the guard satisfies cloneElement's type */
    if (!isValidElement<{ style?: CSSProperties }>(cell)) return cell;
    const placement = { gridColumn: firstCell + i, gridRow: 3 };
    return cloneElement(cell, { key: m.id, style: { ...cell.props.style, ...placement } });
  };

  /**
   * One morpheme's gloss cell: the caller's own where it owns the commit path, otherwise the
   * token-keyed input that writes through the analysis store, or static text when read-only.
   */
  const glossCell = (m: MorphemeAnalysis, i: number) => {
    const placement = { gridColumn: firstCell + i, gridRow: 2 };
    if (renderGloss) {
      const cell = renderGloss(m, i);
      /* v8 ignore next -- every caller returns an element; the guard satisfies cloneElement's type */
      if (!isValidElement<{ style?: CSSProperties }>(cell)) return cell;
      // Placed on the caller's own element rather than a wrapper: a wrapper between a cell and the
      // grid takes the click first, reintroducing the label forwarding the form cells cancel.
      return cloneElement(cell, { key: m.id, style: { ...cell.props.style, ...placement } });
    }

    if (readOnly)
      return (
        <ReadOnlyMorphemeGloss
          analysisLanguage={analysisLanguage}
          key={m.id}
          morpheme={m}
          noGlossLabel={noGlossLabel}
          placement={placement}
          testId={cellGlossTestId}
          unapproved={unapproved}
        />
      );

    return (
      <MorphemeGlossInput
        analysisLanguage={analysisLanguage}
        column={firstCell + i}
        disabled={disabled}
        glossLabelTemplate={labels.morphemeGloss}
        key={m.id}
        morpheme={m}
        /* v8 ignore next 2 -- both are supplied wherever this input renders */
        onFocus={onGlossFocus ?? (() => {})}
        tokenRef={token?.ref ?? ''}
      />
    );
  };

  return (
    <PopoverAnchor asChild>
      <div
        className={`tw:morphology-slot tw:border-border tw:bg-background${popoverOpen ? ' tw:ring-1 tw:ring-ring' : ''}`}
        onMouseEnter={readOnly ? undefined : () => setIsFormsHovered(true)}
        onMouseLeave={readOnly ? undefined : () => setIsFormsHovered(false)}
        style={{
          // The label column will not shrink, so without a floor the morpheme columns absorb the
          // whole of a narrow container's shortfall.
          gridTemplateColumns: `${labelTrack}repeat(${morphemes.length}, minmax(${MIN_MORPHEME_COLUMN}, auto))`,
        }}
      >
        {rowLabels && (
          <>
            <span
              className={ROW_LABEL_CLASS}
              data-testid={`${formTestId}-row-label`}
              style={{ gridColumn: 1, gridRow: 1 }}
            >
              {rowLabels.forms}
            </span>
            <span
              className={ROW_LABEL_CLASS}
              data-testid={`${cellGlossTestId}-row-label`}
              style={{ gridColumn: 1, gridRow: 2 }}
            >
              {rowLabels.glosses}
            </span>
            {rowLabels.senseLinks !== undefined && (
              <span
                className={ROW_LABEL_CLASS}
                data-testid={`${cellGlossTestId}-sense-links-row-label`}
                style={{ gridColumn: 1, gridRow: 3 }}
              >
                {rowLabels.senseLinks}
              </span>
            )}
          </>
        )}
        {morphemes.map(formCell)}
        {morphemes.map(glossCell)}
        {renderSenseLink && morphemes.map(senseLinkCell)}
        {/* A caller that renders its own glosses decides what they show. This box cannot tell
            whether such a gloss came from the lexicon, so it marks none. A caller that renders the link
            cells owns that row. */}
        {!renderGloss &&
          !renderSenseLink &&
          markLexiconGlosses &&
          morphemes.map((m, i) => (
            <LexiconGlossMark
              analysisLanguage={analysisLanguage}
              column={firstCell + i}
              key={m.id}
              label={labels.lexiconGloss}
              morpheme={m}
            />
          ))}
      </div>
    </PopoverAnchor>
  );
}

/**
 * A labeled field that lines up with a labeled {@link MorphemeBox}: its label column matches the
 * box's, and its content starts where the box's morpheme cells do.
 */
export function BoxAlignedField({
  label,
  children,
}: Readonly<{
  /** The field's label, styled with {@link ROW_LABEL_CLASS}. */
  label: ReactNode;
  children: ReactNode;
}>) {
  return (
    <div
      className="tw:grid tw:items-center tw:gap-x-0.5 tw:border tw:border-transparent tw:px-0.5"
      style={{ gridTemplateColumns: `${ROW_LABEL_TRACK} minmax(0, 1fr)` }}
    >
      {label}
      {children}
    </div>
  );
}

/** A morpheme's gloss as static text, shown in its grid cell. */
function ReadOnlyMorphemeGloss({
  morpheme,
  analysisLanguage,
  unapproved,
  noGlossLabel,
  testId,
  placement,
}: Readonly<{
  morpheme: MorphemeAnalysis;
  /** BCP 47 tag of the gloss shown. */
  analysisLanguage: string;
  /**
   * Whether the gloss belongs to a record no one has approved. An unapproved gloss renders as
   * suggested.
   */
  unapproved: boolean;
  /** Stands in for a morpheme with no gloss to show. */
  noGlossLabel?: string;
  testId: string;
  /** Grid row and column the cell occupies. */
  placement: CSSProperties;
}>) {
  const { text: gloss } = useDisplayedGloss(
    morpheme.gloss?.[analysisLanguage] ?? '',
    morpheme.senseRef,
    analysisLanguage,
  );
  let glossStyle = 'tw:italic tw:text-muted-foreground';
  if (gloss)
    glossStyle = unapproved
      ? `tw:italic ${STATUS_TEXT_COLOR_CLASS.suggested}`
      : STATUS_TEXT_COLOR_CLASS.approved;
  return (
    <span
      className={`tw:min-h-lh tw:truncate tw:px-1 tw:text-center tw:text-xs ${glossStyle}`}
      data-testid={testId}
      dir="auto"
      style={{ ...placement, minWidth: '2ch' }}
    >
      {gloss || noGlossLabel || ''}
    </span>
  );
}

/**
 * Marks a morpheme gloss that comes from the morpheme's lexicon sense. The mark sits in the grid
 * row below the gloss. Renders nothing for a gloss the morpheme stores itself, or for a morpheme
 * with no gloss to show.
 */
function LexiconGlossMark({
  morpheme,
  analysisLanguage,
  column,
  label,
}: Readonly<{
  morpheme: MorphemeAnalysis;
  /** BCP 47 tag of the gloss the box shows. */
  analysisLanguage: string;
  /** 1-based grid column the mark occupies (shared with the morpheme's form and gloss). */
  column: number;
  /** Accessible name and tooltip text for the mark. */
  label: string;
}>) {
  const { fromLexicon } = useDisplayedGloss(
    morpheme.gloss?.[analysisLanguage] ?? '',
    morpheme.senseRef,
    analysisLanguage,
  );
  if (!fromLexicon) return undefined;
  const tooltip = tooltipContentOrUndefined(resolvedOrEmpty(label));
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          aria-label={label}
          className="tw:flex tw:justify-center tw:text-muted-foreground"
          data-testid="morpheme-lexicon-mark"
          role="img"
          style={{ gridColumn: column, gridRow: 3 }}
        >
          <BookOpen aria-hidden="true" className="tw:size-3" />
        </span>
      </TooltipTrigger>
      {tooltip !== undefined && <TooltipContent>{tooltip}</TooltipContent>}
    </Tooltip>
  );
}

/** Props {@link MorphemeBox} takes, with the read-only state it may instead read from the store. */
type MorphemeBoxProps = Omit<Parameters<typeof MorphemeBoxInner>[0], 'readOnly'> &
  Readonly<{ readOnly?: boolean }>;

/** The box with its read-only state taken from the analysis store. */
function StoreMorphemeBox(props: Omit<MorphemeBoxProps, 'readOnly'>) {
  return <MorphemeBoxInner {...props} readOnly={useAnalysisReadOnly()} />;
}

/**
 * The breakdown box. Reads its read-only state from the analysis store unless the caller says, so
 * it renders outside that store too.
 */
export function MorphemeBox({ readOnly, ...props }: MorphemeBoxProps) {
  if (readOnly === undefined) return <StoreMorphemeBox {...props} />;
  return <MorphemeBoxInner {...props} readOnly={readOnly} />;
}

/**
 * Renders a single morpheme's gloss as an editable input filling its grid column, directly under
 * the morpheme's form. The input shows the stored gloss. Where none is stored, it shows the gloss
 * of the morpheme's lexicon sense.
 *
 * Blurring the input writes the edited gloss to the store. Emptying a gloss that only the lexicon
 * supplies writes nothing.
 *
 * The input carries a `data-morpheme-gloss` attribute so container-level "focus the first gloss
 * input" handlers can exclude morpheme glosses, which precede the token gloss input in DOM order.
 */
export function MorphemeGlossInput({
  morpheme,
  tokenRef,
  analysisLanguage,
  disabled,
  column,
  onFocus,
  glossLabelTemplate = TOKEN_CHIP_LABEL_KEYS.morphemeGloss,
}: Readonly<{
  morpheme: MorphemeAnalysis;
  /** The token ref gloss writes are dispatched against. */
  tokenRef: string;
  /** BCP 47 tag for reading and writing the gloss. */
  analysisLanguage: string;
  disabled: boolean;
  /** 1-based grid column the input occupies (shared with the morpheme's form). */
  column: number;
  /** Called when the input receives focus, so the containing chip can report its token as focused. */
  onFocus: () => void;
  /**
   * Accessible label for this input, with `{form}` still to be substituted for the morpheme's form.
   * Resolved once per strip. Defaults to the unresolved key, which is what the input shows until
   * the strip's lookup lands.
   */
  glossLabelTemplate?: string;
}>) {
  const stored = morpheme.gloss?.[analysisLanguage] ?? '';
  const { text: committed } = useDisplayedGloss(stored, morpheme.senseRef, analysisLanguage);
  const dispatchMorphemeGloss = useMorphemeGlossDispatch();
  const [draft, setDraft, draftWrites] = useGlossDraft(stored, committed);

  /** Writes the draft gloss when it has anything to write, and otherwise puts the shown gloss back. */
  const commitDraft = () => {
    if (!disabled && draftWrites) dispatchMorphemeGloss(tokenRef, morpheme.id, draft);
    else setDraft(committed);
  };

  // Surface uncommitted typing to the unsaved indicator before the gloss commits on blur, and flush
  // the draft if the input unmounts mid-edit.
  useReportGlossEditing(!disabled && draftWrites, commitDraft);

  return (
    <input
      aria-label={formatTemplate(glossLabelTemplate, { form: morpheme.form })}
      data-draft-field={draft === committed ? 'committed' : 'pending'}
      className="tw:gloss-input tw:text-xs"
      data-morpheme-gloss="true"
      dir="auto"
      disabled={disabled}
      placeholder="—"
      // `field-sizing: content` sizes the input to its current value and grows it as the user types,
      // so the `auto` grid track tracks the rendered gloss with no slack — matching the token gloss
      // input in TokenChip. `min-width` keeps a small floor so an empty field stays clickable.
      style={{ gridColumn: column, gridRow: 2, fieldSizing: 'content', minWidth: '2ch' }}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onFocus={onFocus}
      onBlur={commitDraft}
      type="text"
    />
  );
}
