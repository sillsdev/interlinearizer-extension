import { Circle, CircleCheck, CircleDashed } from 'lucide-react';
import type { LanguageStrings } from 'platform-bible-utils';
import type { ConcordanceStatus } from '../utils/concordance';
import LocalizedTooltip from './LocalizedTooltip';

/** Localized string keys {@link ConcordanceStatusIcon} renders. */
export const CONCORDANCE_STATUS_STRING_KEYS = [
  '%interlinearizer_concordance_status_analyzed%',
  '%interlinearizer_concordance_status_partlyAnalyzed%',
  '%interlinearizer_concordance_status_unanalyzed%',
] as const satisfies `%${string}%`[];

/** The label naming each status, for readers who cannot tell the icons apart. */
const STATUS_LABEL_KEYS = {
  analyzed: '%interlinearizer_concordance_status_analyzed%',
  partlyAnalyzed: '%interlinearizer_concordance_status_partlyAnalyzed%',
  unanalyzed: '%interlinearizer_concordance_status_unanalyzed%',
} as const satisfies Record<ConcordanceStatus, (typeof CONCORDANCE_STATUS_STRING_KEYS)[number]>;

/** Tells the statuses apart by shape. */
const STATUS_ICONS = {
  analyzed: CircleCheck,
  partlyAnalyzed: CircleDashed,
  unanalyzed: Circle,
} as const satisfies Record<ConcordanceStatus, unknown>;

/**
 * How much of a form is analyzed, as an icon whose shape tells the statuses apart, named for screen
 * readers and in a tooltip.
 */
export default function ConcordanceStatusIcon({
  status,
  localizedStrings,
}: Readonly<{ status: ConcordanceStatus; localizedStrings: LanguageStrings }>) {
  const statusLabel = localizedStrings[STATUS_LABEL_KEYS[status]];
  const StatusIcon = STATUS_ICONS[status];
  return (
    <LocalizedTooltip label={statusLabel}>
      <span
        className="tw:shrink-0 tw:self-center tw:text-muted-foreground"
        data-status={status}
        data-testid="concordance-status"
      >
        <StatusIcon aria-hidden className="tw:size-3" />
        <span className="tw:sr-only">{statusLabel}</span>
      </span>
    </LocalizedTooltip>
  );
}
