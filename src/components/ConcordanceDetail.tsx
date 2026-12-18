import { Button, RetryableErrorView } from 'platform-bible-react';
import { formatReplacementString, type LanguageStrings } from 'platform-bible-utils';
import { useMemo, useState } from 'react';
import { useConcordanceOccurrences } from '../cache/concordanceHooks';
import useFetchedRowWindow from '../hooks/useFetchedRowWindow';
import type { ConcordanceRowSummary } from '../services/sessionConcordanceHandlers';
import {
  contextLine,
  type ConcordanceAnalysisTally,
  type ConcordanceOccurrence,
  type ConcordanceScope,
} from '../utils/concordance';
import { formatVerseRef } from '../utils/verse-ref';
import ConcordanceStatusIcon, { CONCORDANCE_STATUS_STRING_KEYS } from './ConcordanceStatusIcon';
import { useDisplayedGloss } from './LexiconSenses';
import SidePanelDetailHeading from './SidePanelDetailHeading';

/** Localized string keys the detail renders. */
export const CONCORDANCE_DETAIL_STRING_KEYS = [
  '%interlinearizer_concordance_noGloss%',
  '%interlinearizer_concordance_unanalyzed%',
  '%interlinearizer_concordance_detailCounts%',
  '%interlinearizer_concordance_detailCountsText%',
  '%interlinearizer_concordance_occurrencesLoadFailed%',
  '%interlinearizer_concordance_retry%',
  ...CONCORDANCE_STATUS_STRING_KEYS,
] as const satisfies `%${string}%`[];

/**
 * How many more occurrences each fetch asks the host for. Every fetch starts from the first
 * occurrence, so large steps keep a long scroll from fetching again each time the window grows.
 */
export const OCCURRENCE_FETCH_STEP = 200;

const CONCORDANCE_DETAIL_TITLE_ID = 'concordance-row-detail-title';

/** Props for {@link ConcordanceDetail}. */
type ConcordanceDetailProps = Readonly<{
  /** The form whose occurrences are listed. */
  row: ConcordanceRowSummary;
  /** The part of the text whose occurrences are listed. */
  scope: ConcordanceScope;
  /** What the scope is called in the header's count of occurrences within it. */
  scopeLabel: string;
  /** Jumps the interlinear view to one of the form's occurrences. */
  onOccurrenceSelect: (occurrence: ConcordanceOccurrence) => void;
  /** Resolved localizations covering at least {@link CONCORDANCE_DETAIL_STRING_KEYS}. */
  localizedStrings: LanguageStrings;
  /** BCP 47 tag the glosses are read in. */
  analysisLanguage: string;
  /** BCP 47 tag of the source text, so the form and its context render as that language. */
  sourceLanguageTag: string;
}>;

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
    // Spans the list's before, form and after tracks, so the form gets a column of its own. The
    // subgrid's own gap is zero because whitespace sets the gaps beside the form.
    <span
      className="tw:col-span-3 tw:grid tw:grid-cols-subgrid tw:gap-x-0 tw:whitespace-pre"
      data-testid="concordance-context"
      dir="auto"
      lang={sourceLanguageTag}
    >
      {/* Packed against the form, so what overflows is the far end of the leading text. */}
      <span className="tw:flex tw:justify-end tw:overflow-hidden">
        <span>{`${line.clippedBefore ? '…' : ''}${flatten(line.before)}`}</span>
      </span>
      <mark className="tw:bg-transparent tw:font-semibold tw:text-foreground">{line.form}</mark>
      <span className="tw:overflow-hidden tw:text-ellipsis tw:text-start">
        {`${flatten(line.after)}${line.clippedAfter ? '…' : ''}`}
      </span>
    </span>
  );
}

/**
 * The detail of the form picked in the concordance: which analyses its occurrences within the scope
 * carry, above a list of those occurrences, each shown in its verse. Its occurrences load as the
 * list scrolls, because the commonest words occur tens of thousands of times.
 *
 * Must be remounted for each form and scope it shows.
 */
export default function ConcordanceDetail({
  row,
  onOccurrenceSelect,
  localizedStrings,
  analysisLanguage,
  sourceLanguageTag,
  scope,
  scopeLabel,
}: ConcordanceDetailProps) {
  const [fetchCount, setFetchCount] = useState(OCCURRENCE_FETCH_STEP);
  const { detail, retry } = useConcordanceOccurrences(row.form, scope, fetchCount);
  const occurrences = useMemo(() => detail?.occurrences ?? [], [detail]);
  const tallies = useMemo(() => detail?.tallies ?? [], [detail]);
  const tallyByAnalysisId = useMemo(
    () => new Map(tallies.map((t) => [t.analysisId, t])),
    [tallies],
  );

  const { windowCount, scrollRef, sentinelRef } = useFetchedRowWindow({
    total: detail?.total ?? 0,
    arrived: occurrences.length,
    fetchCount,
    setFetchCount,
    initialFetchCount: OCCURRENCE_FETCH_STEP,
    step: OCCURRENCE_FETCH_STEP,
    retry,
  });
  const visibleOccurrences = occurrences.slice(0, windowCount);

  const noGloss = localizedStrings['%interlinearizer_concordance_noGloss%'];
  const unanalyzedLabel = localizedStrings['%interlinearizer_concordance_unanalyzed%'];
  const unanalyzedCount = row.occurrenceCountInScope - row.analyzedCount;

  return (
    <div
      aria-labelledby={CONCORDANCE_DETAIL_TITLE_ID}
      className="tw:flex tw:flex-col tw:flex-1 tw:min-h-0"
      data-testid="concordance-detail"
      role="region"
    >
      <SidePanelDetailHeading
        counts={
          scope.kind === 'text'
            ? formatReplacementString(
                localizedStrings['%interlinearizer_concordance_detailCountsText%'],
                { total: row.occurrenceCount },
              )
            : formatReplacementString(
                localizedStrings['%interlinearizer_concordance_detailCounts%'],
                {
                  inScope: row.occurrenceCountInScope,
                  scope: scopeLabel,
                  total: row.occurrenceCount,
                },
              )
        }
        icon={<ConcordanceStatusIcon localizedStrings={localizedStrings} status={row.status} />}
        sourceLanguageTag={sourceLanguageTag}
        testIdPrefix="concordance-detail"
        title={row.displayText}
        titleId={CONCORDANCE_DETAIL_TITLE_ID}
      />

      {/* The tallies stay in view as the occurrences scroll, because they summarize the whole list.
          Their height is capped, because a form with many analyses can wrap its tallies onto enough
          lines to fill a pane at its minimum size. */}
      <p className="tw:flex tw:max-h-[calc(3.5rem+1px)] tw:shrink-0 tw:flex-wrap tw:gap-x-3 tw:overflow-y-auto tw:border-b tw:border-border tw:px-3 tw:py-1 tw:text-xs">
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

      <div className="tw:flex-1 tw:min-h-0 tw:overflow-y-auto" ref={scrollRef}>
        {/* Rows are subgrids of one grid, so every row's form sits in one column however wide its
            verse ref and gloss are. The form's column never narrows below its form; the gloss column
            gives way first. A row too wide for the panel is clipped at the panel's edge. */}
        <ul className="tw:grid tw:grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)_fit-content(40%)] tw:gap-x-2 tw:overflow-x-hidden tw:px-2 tw:py-1">
          {visibleOccurrences.map((occurrence) => {
            const { analysisId } = occurrence;
            const tally = analysisId === undefined ? undefined : tallyByAnalysisId.get(analysisId);
            return (
              <li
                className="tw:col-span-full tw:grid tw:grid-cols-subgrid"
                key={occurrence.tokenRef}
              >
                <Button
                  className="tw:col-span-full tw:grid tw:h-auto tw:grid-cols-subgrid tw:items-baseline tw:gap-x-2 tw:text-start tw:px-1 tw:py-0.5 tw:text-xs tw:font-normal"
                  data-testid="concordance-occurrence"
                  data-token-ref={occurrence.tokenRef}
                  onClick={() => onOccurrenceSelect(occurrence)}
                  variant="ghost"
                >
                  <span className="tw:whitespace-nowrap tw:text-muted-foreground">
                    {formatVerseRef(occurrence)}
                  </span>
                  <ContextLineView occurrence={occurrence} sourceLanguageTag={sourceLanguageTag} />
                  <span
                    // End padding keeps an italic label's overhanging last letter clear of the clip.
                    className={`tw:truncate tw:pe-1 ${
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
          <li
            aria-hidden
            className="tw:col-span-full"
            data-testid="concordance-occurrences-sentinel"
            ref={sentinelRef}
          />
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
