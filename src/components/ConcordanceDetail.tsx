import { Button, RetryableErrorView } from 'platform-bible-react';
import { formatReplacementString, formatScrRef, type LanguageStrings } from 'platform-bible-utils';
import { useMemo, useState } from 'react';
import { useConcordanceOccurrences } from '../cache/concordanceHooks';
import useRowWindow from '../hooks/useRowWindow';
import type { ConcordanceRowSummary } from '../services/sessionConcordanceHandlers';
import {
  contextLine,
  type ConcordanceAnalysisTally,
  type ConcordanceOccurrence,
} from '../utils/concordance';
import {
  CONCORDANCE_DETAIL_ID,
  CONCORDANCE_STATUS_STRING_KEYS,
  ConcordanceStatusIcon,
} from './ConcordanceRowView';
import { useDisplayedGloss } from './LexiconSenses';

/** Localized string keys the detail renders. */
export const CONCORDANCE_DETAIL_STRING_KEYS = [
  '%interlinearizer_concordance_noGloss%',
  '%interlinearizer_concordance_unanalyzed%',
  '%interlinearizer_concordance_detailCounts%',
  '%interlinearizer_concordance_occurrencesLoadFailed%',
  '%interlinearizer_concordance_retry%',
  ...CONCORDANCE_STATUS_STRING_KEYS,
] as const satisfies `%${string}%`[];

/**
 * How many more occurrences each fetch asks the host for. Every fetch starts from the first
 * occurrence, so large steps keep a long scroll from fetching again each time the window grows.
 */
const OCCURRENCE_FETCH_STEP = 200;

/** How far past the occurrences that have arrived the window may grow while it waits for more. */
const FETCH_AHEAD_COUNT = 40;

const CONCORDANCE_DETAIL_TITLE_ID = 'concordance-row-detail-title';

/** Props for {@link ConcordanceDetail}. */
type ConcordanceDetailProps = Readonly<{
  /** The form whose occurrences are listed. */
  row: ConcordanceRowSummary;
  /** Jumps the interlinear view to one of the form's occurrences. */
  onOccurrenceSelect: (occurrence: ConcordanceOccurrence) => void;
  /** Resolved localizations covering at least {@link CONCORDANCE_DETAIL_STRING_KEYS}. */
  localizedStrings: LanguageStrings;
  /** BCP 47 tag the glosses are read in. */
  analysisLanguage: string;
  /** BCP 47 tag of the source text, so the form and its context render as that language. */
  sourceLanguageTag: string;
  /** What the current book is called, for the header's count of occurrences in it. */
  currentBookName: string;
}>;

/** Renders an occurrence's location the way scripture references are written, e.g. `GEN 1:1`. */
function occurrenceLabel(occurrence: ConcordanceOccurrence): string {
  return formatScrRef({
    book: occurrence.book,
    chapterNum: occurrence.chapter,
    verseNum: occurrence.verse,
  });
}

/**
 * The gloss shown for an analysis that occurrences of a form are approved to. Shows `noGloss` when
 * the analysis has none to show.
 */
function TallyGloss({
  tally,
  analysisLanguage,
  noGloss,
}: Readonly<{ tally: ConcordanceAnalysisTally; analysisLanguage: string; noGloss: string }>) {
  const { text } = useDisplayedGloss(tally.gloss, tally.glossSenseRef, analysisLanguage);
  return text || noGloss;
}

/** Props for {@link ContextLineView}. */
type ContextLineViewProps = Readonly<{
  occurrence: ConcordanceOccurrence;
  sourceLanguageTag: string;
}>;

/**
 * An occurrence within its verse, clipped at both ends so a narrow panel still shows the form and
 * the words nearest it.
 */
function ContextLineView({ occurrence, sourceLanguageTag }: ContextLineViewProps) {
  const line = contextLine(occurrence);
  // Whitespace is preserved to keep the gaps beside the form, so line breaks are flattened to spaces
  // first.
  const flatten = (text: string) => text.replace(/\s+/g, ' ');
  return (
    <span
      className="tw:flex tw:flex-1 tw:min-w-0 tw:whitespace-pre"
      data-testid="concordance-context"
      dir="auto"
      lang={sourceLanguageTag}
    >
      {/* Packed against the form, so what overflows is the far end of the leading text. */}
      <span className="tw:flex tw:flex-1 tw:min-w-0 tw:justify-end tw:overflow-hidden">
        <span>{`${line.clippedBefore ? '…' : ''}${flatten(line.before)}`}</span>
      </span>
      <mark className="tw:shrink-0 tw:bg-transparent tw:font-semibold tw:text-foreground">
        {line.form}
      </mark>
      <span className="tw:flex-1 tw:min-w-0 tw:overflow-hidden tw:text-ellipsis tw:text-start">
        {`${flatten(line.after)}${line.clippedAfter ? '…' : ''}`}
      </span>
    </span>
  );
}

/**
 * The detail of the form picked in the concordance: which analyses its occurrences carry, above
 * every occurrence listed in its verse. Its occurrences load as the list scrolls, because the
 * commonest words occur tens of thousands of times.
 *
 * Must be remounted for each form it shows.
 */
export default function ConcordanceDetail({
  row,
  onOccurrenceSelect,
  localizedStrings,
  analysisLanguage,
  sourceLanguageTag,
  currentBookName,
}: ConcordanceDetailProps) {
  const [fetchCount, setFetchCount] = useState(OCCURRENCE_FETCH_STEP);
  const { detail, retry } = useConcordanceOccurrences(row.form, fetchCount);
  const occurrences = useMemo(() => detail?.occurrences ?? [], [detail]);
  const tallies = useMemo(() => detail?.tallies ?? [], [detail]);
  const tallyByAnalysisId = useMemo(
    () => new Map(tallies.map((t) => [t.analysisId, t])),
    [tallies],
  );

  // Capped a little past the occurrences that have arrived. Otherwise a sentinel left in reach during
  // a fetch would grow the window, and the count fetched, to every occurrence.
  const slotCount = Math.min(detail?.total ?? 0, occurrences.length + FETCH_AHEAD_COUNT);
  const slots = useMemo(
    () => Array.from({ length: slotCount }, (_unused, index) => index),
    [slotCount],
  );
  // Reaching the end after a failed fetch fetches again.
  const { windowRows, scrollRef, sentinelRef } = useRowWindow(slots, undefined, undefined, retry);
  if (windowRows.length > fetchCount) setFetchCount(fetchCount + OCCURRENCE_FETCH_STEP);
  const visibleOccurrences = occurrences.slice(0, windowRows.length);

  const noGloss = localizedStrings['%interlinearizer_concordance_noGloss%'];
  const unanalyzedLabel = localizedStrings['%interlinearizer_concordance_unanalyzed%'];
  const unanalyzedCount = row.occurrenceCount - row.analyzedCount;

  return (
    <div
      aria-labelledby={CONCORDANCE_DETAIL_TITLE_ID}
      className="tw:flex tw:flex-col tw:flex-1 tw:min-h-0"
      data-testid="concordance-detail"
      id={CONCORDANCE_DETAIL_ID}
      role="region"
    >
      <div className="tw:border-b tw:border-border tw:bg-muted/30 tw:px-3 tw:py-2">
        <div className="tw:flex tw:items-baseline tw:gap-2">
          <ConcordanceStatusIcon localizedStrings={localizedStrings} status={row.status} />
          <h2
            className="tw:min-w-0 tw:truncate tw:text-base tw:font-semibold"
            data-testid="concordance-detail-form"
            id={CONCORDANCE_DETAIL_TITLE_ID}
            dir="auto"
            lang={sourceLanguageTag}
          >
            {row.displayText}
          </h2>
          <span
            className="tw:ms-auto tw:shrink-0 tw:text-xs tw:tabular-nums tw:text-muted-foreground"
            data-testid="concordance-detail-counts"
          >
            {formatReplacementString(
              localizedStrings['%interlinearizer_concordance_detailCounts%'],
              {
                inBook: row.occurrenceCountInBook,
                book: currentBookName,
                total: row.occurrenceCount,
              },
            )}
          </span>
        </div>
      </div>

      {/* The tallies scroll with the occurrences, because a form with many analyses can wrap its
          tallies onto enough lines to fill a pane at its minimum size. */}
      <div className="tw:flex-1 tw:min-h-0 tw:overflow-y-auto" ref={scrollRef}>
        <p className="tw:flex tw:flex-wrap tw:gap-x-3 tw:border-b tw:border-border tw:px-3 tw:py-1 tw:text-xs">
          {tallies.map((tally) => (
            <span data-testid="concordance-tally" key={tally.analysisId}>
              <TallyGloss analysisLanguage={analysisLanguage} noGloss={noGloss} tally={tally} />{' '}
              <span className="tw:tabular-nums tw:text-muted-foreground">{tally.count}</span>
            </span>
          ))}
          {unanalyzedCount > 0 && (
            <span className="tw:italic" data-testid="concordance-tally-unanalyzed">
              {unanalyzedLabel}{' '}
              <span className="tw:tabular-nums tw:text-muted-foreground">{unanalyzedCount}</span>
            </span>
          )}
        </p>

        <ul className="tw:flex tw:flex-col tw:px-2 tw:py-1">
          {visibleOccurrences.map((occurrence) => {
            const { analysisId } = occurrence;
            const tally = analysisId === undefined ? undefined : tallyByAnalysisId.get(analysisId);
            return (
              <li key={occurrence.tokenRef}>
                <Button
                  className="tw:flex tw:h-auto tw:w-full tw:items-baseline tw:justify-start tw:gap-2 tw:px-1 tw:py-0.5 tw:text-xs tw:font-normal"
                  data-testid="concordance-occurrence"
                  data-token-ref={occurrence.tokenRef}
                  onClick={() => onOccurrenceSelect(occurrence)}
                  variant="ghost"
                >
                  <span className="tw:shrink-0 tw:text-muted-foreground">
                    {occurrenceLabel(occurrence)}
                  </span>
                  <ContextLineView occurrence={occurrence} sourceLanguageTag={sourceLanguageTag} />
                  <span
                    // End padding keeps an italic label's overhanging last letter clear of the clip.
                    className={`tw:shrink-0 tw:max-w-[40%] tw:truncate tw:pe-1 ${
                      tally === undefined ? 'tw:italic tw:text-muted-foreground' : ''
                    }`}
                    data-testid="concordance-occurrence-gloss"
                  >
                    {tally === undefined ? (
                      unanalyzedLabel
                    ) : (
                      <TallyGloss
                        analysisLanguage={analysisLanguage}
                        noGloss={noGloss}
                        tally={tally}
                      />
                    )}
                  </span>
                </Button>
              </li>
            );
          })}
          {/* A list item rather than a bare div, because a `ul` may hold nothing else. */}
          <li aria-hidden data-testid="concordance-occurrences-sentinel" ref={sentinelRef} />
        </ul>

        {/* After the occurrences, because a later page can fail under those already shown. */}
        {retry && (
          <RetryableErrorView
            className="tw:px-3 tw:py-2"
            message={localizedStrings['%interlinearizer_concordance_occurrencesLoadFailed%']}
            onRetry={retry}
            retryLabel={localizedStrings['%interlinearizer_concordance_retry%']}
          />
        )}
      </div>
    </div>
  );
}
