import type { ReactNode } from 'react';

/** Props for {@link SidePanelDetailHeading}. */
type SidePanelDetailHeadingProps = Readonly<{
  /** The form the detail is about. */
  title: string;
  /** The heading's DOM id, which the detail region is labeled by. */
  titleId: string;
  /** BCP 47 tag of the source text, so the form renders as that language. */
  sourceLanguageTag: string;
  /** The counts shown at the end of the heading, already localized. */
  counts: string;
  /** Prefixes the title's and the counts' test ids. */
  testIdPrefix: string;
  /** Shown before the title. */
  icon?: ReactNode;
}>;

/** The heading of a side panel's detail pane: the form, then how often it occurs. */
export default function SidePanelDetailHeading({
  title,
  titleId,
  sourceLanguageTag,
  counts,
  testIdPrefix,
  icon,
}: SidePanelDetailHeadingProps) {
  return (
    <div className="tw:flex tw:items-baseline tw:gap-2 tw:border-b tw:border-border tw:bg-muted/30 tw:px-3 tw:py-2">
      {icon}
      <h2
        className="tw:min-w-0 tw:truncate tw:text-base tw:font-semibold"
        data-testid={`${testIdPrefix}-form`}
        dir="auto"
        id={titleId}
        lang={sourceLanguageTag}
      >
        {title}
      </h2>
      <span
        className="tw:ms-auto tw:shrink-0 tw:text-xs tw:tabular-nums tw:text-muted-foreground"
        data-testid={`${testIdPrefix}-counts`}
      >
        {counts}
      </span>
    </div>
  );
}
