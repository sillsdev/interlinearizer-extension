import type { SenseCandidate } from 'interlinearizer/lexicon';
import { Button } from 'platform-bible-react';
import { formatReplacementString, formatScrRef, type LanguageStrings } from 'platform-bible-utils';
import { useCallback } from 'react';
import useRowWindow from '../hooks/useRowWindow';
import CatalogRowEditor, {
  CatalogRowActions,
  type GlossRetry,
  ROW_EDITOR_STRING_KEYS,
} from './CatalogRowEditor';
import { CATALOG_DETAIL_ID } from './CatalogRowHeader';
import CatalogStaleLocations, { STALE_LOCATION_STRING_KEYS } from './CatalogStaleLocations';
import { useCatalogPlaces, type CatalogPlacesState } from '../cache/catalogHooks';
import type { CatalogPageRow } from '../services/catalogPages';
import type { CatalogUsage } from '../utils/analysis-query';
import type { Settles } from '../utils/settles';

/** Localized string keys the detail renders. */
export const ROW_DETAIL_STRING_KEYS = [
  '%interlinearizer_analysisCatalog_noUsages%',
  '%interlinearizer_analysisCatalog_placesLoading%',
  '%interlinearizer_analysisCatalog_placesLoadFailed%',
  '%interlinearizer_analysisCatalog_retry%',
  '%interlinearizer_analysisCatalog_detailCounts%',
  ...ROW_EDITOR_STRING_KEYS,
  ...STALE_LOCATION_STRING_KEYS,
] as const satisfies `%${string}%`[];

/** Props for {@link CatalogRowDetail}. */
type CatalogRowDetailProps = Readonly<{
  /** The analysis whose detail this is. */
  row: CatalogPageRow;
  /** Book code of the open book, whose headings order the row's places in it. */
  currentBook: string;
  /** What the open book is called, for the header's count of usages in it. */
  currentBookName: string;
  /** Jumps the interlinear view to one of this analysis's usages. */
  onUsageSelect: (analysisId: string, usage: CatalogUsage) => void;
  /** Moves the interlinear view to the verse of a place this analysis went stale at. */
  onStaleSelect: (analysisId: string, location: CatalogUsage) => void;
  /** Gives up a place this analysis went stale at. */
  onStaleDiscard: (analysisId: string, location: CatalogUsage) => void;
  /** Moves this analysis from a place it went stale at onto the token at `tokenRef`. */
  onStaleReapply: (
    analysisId: string,
    location: CatalogUsage,
    tokenRef: string,
    surfaceText: string,
  ) => void;
  /** Reads the loaded book's current text for a token ref, `undefined` for one in any other book. */
  liveSurfaceText: (tokenRef: string) => string | undefined;
  /** Resolved localizations covering at least {@link ROW_DETAIL_STRING_KEYS}. */
  localizedStrings: LanguageStrings;
  /** BCP 47 tag the row's glosses are read under. */
  analysisLanguage: string;
  /** When false, the row's breakdown is not shown, as the view option hides it on the strip. */
  showMorphology: boolean;
  /**
   * Writes this row's gloss for every token linked to it. A result that rejects leaves the edit
   * unsent, for the field to send again.
   */
  onGlossCommit: (analysisId: string, value: string) => Settles<unknown>;
  /** Replaces this row's morpheme breakdown for every token linked to it. */
  onMorphemesCommit: (analysisId: string, forms: readonly string[]) => void;
  /** Keeps this row's stale breakdown as it stands, for every token linked to it. */
  onMorphemesConfirm: (analysisId: string) => void;
  /**
   * Writes one of this row's morpheme glosses for every token linked to it. A result that rejects
   * leaves the edit unsent, for the field to send again.
   */
  onMorphemeGlossCommit: (
    analysisId: string,
    morphemeId: string,
    value: string,
  ) => Settles<unknown>;
  /** Links one of this row's morphemes to the picked lexicon sense, replacing any link. */
  onLinkMorphemeSense: (analysisId: string, morphemeId: string, candidate: SenseCandidate) => void;
  /** Drops a morpheme's sense link; `keepGloss` is the sense gloss to keep as its typed gloss. */
  onUnlinkMorphemeSense: (analysisId: string, morphemeId: string, keepGloss?: string) => void;
  /** Writes the sense a morpheme links to as its typed gloss. */
  onAdoptMorphemeSenseGloss: (analysisId: string, morphemeId: string, senseGloss: string) => void;
  /**
   * Opens the merge picker for this row. Absent when the analysis shares its form with no other
   * record; the merge control is then withheld.
   */
  onMergeRequest?: (analysisId: string) => void;
  /** Deletes this row's analysis. Called only after the reader confirms the deletion. */
  onDeleteRequest: (analysisId: string) => void;
  /** This row's breakdown draft, or `undefined` while its breakdown editor is closed. */
  breakdownDraft: string | undefined;
  /**
   * Records this row's breakdown draft, `undefined` closing its breakdown editor. Reports the
   * analysis's surface form alongside it, which names the draft once its record is gone.
   */
  onBreakdownDraftChange: (
    analysisId: string,
    draft: string | undefined,
    surfaceText: string,
  ) => void;
  /** Keeps the gloss drafts no field is showing, and tracks the fields showing a failed one. */
  glossRetry: GlossRetry;
}>;

const CATALOG_DETAIL_TITLE_ID = 'analysis-catalog-row-detail-title';

/**
 * Says that the rest of a row's places are on their way, or offers to ask for them again after a
 * failed fetch. Renders nothing otherwise.
 */
function PlacesNotice({
  places,
  localizedStrings,
}: Readonly<{ places: CatalogPlacesState | undefined; localizedStrings: LanguageStrings }>) {
  if (places?.status === 'loading')
    return (
      <p className="tw:text-xs tw:text-muted-foreground" data-testid="catalog-places-loading">
        {localizedStrings['%interlinearizer_analysisCatalog_placesLoading%']}
      </p>
    );
  if (places?.status !== 'failed') return undefined;
  return (
    <p
      className="tw:flex tw:items-center tw:gap-1 tw:text-xs tw:text-muted-foreground"
      data-testid="catalog-places-failed"
    >
      {localizedStrings['%interlinearizer_analysisCatalog_placesLoadFailed%']}
      <Button
        data-testid="catalog-places-retry"
        onClick={places.retry}
        size="sm"
        type="button"
        variant="link"
      >
        {localizedStrings['%interlinearizer_analysisCatalog_retry%']}
      </Button>
    </p>
  );
}

/** Renders a place's verse the way scripture references are written, e.g. `GEN 1:1`. */
function usageLabel(usage: CatalogUsage): string {
  return formatScrRef({
    book: usage.book,
    chapterNum: usage.chapter,
    verseNum: usage.verse,
  });
}

/**
 * The detail of the analysis picked in the catalog: the controls for editing it, every place it is
 * applied and every place it went stale at, and a footer of the actions that remove it.
 *
 * Lists every place, including those beyond the first few that the listing carries, in a pane that
 * scrolls.
 */
export default function CatalogRowDetail({
  row,
  currentBook,
  currentBookName,
  onUsageSelect,
  onStaleSelect,
  onStaleDiscard,
  onStaleReapply,
  liveSurfaceText,
  localizedStrings,
  analysisLanguage,
  showMorphology,
  onGlossCommit,
  onMorphemesCommit,
  onMorphemesConfirm,
  onMorphemeGlossCommit,
  onLinkMorphemeSense,
  onUnlinkMorphemeSense,
  onAdoptMorphemeSenseGloss,
  onMergeRequest,
  onDeleteRequest,
  breakdownDraft,
  onBreakdownDraftChange,
  glossRetry,
}: CatalogRowDetailProps) {
  const hasMorePlaces =
    row.usageCount > row.firstUsages.length || row.staleCount > row.firstStaleLocations.length;
  const places = useCatalogPlaces(hasMorePlaces ? row.analysisId : undefined, currentBook);
  const allPlaces = places?.status === 'ready' ? places.places : undefined;
  const usages = allPlaces?.usages ?? row.firstUsages;
  const staleLocations = allPlaces?.staleLocations ?? row.firstStaleLocations;
  // The commonest analyses have thousands of usages, so the usages mount as the detail scrolls.
  const { windowRows: visibleUsages, scrollRef, sentinelRef } = useRowWindow(usages);

  // The children are handed callbacks already carrying this analysis's id, so none needs the id
  // itself to report an edit.
  const { analysisId } = row;
  const handleGlossCommit = useCallback(
    (value: string) => onGlossCommit(analysisId, value),
    [analysisId, onGlossCommit],
  );
  const handleMorphemesCommit = useCallback(
    (forms: readonly string[]) => onMorphemesCommit(analysisId, forms),
    [analysisId, onMorphemesCommit],
  );
  const handleMorphemesConfirm = useCallback(
    () => onMorphemesConfirm(analysisId),
    [analysisId, onMorphemesConfirm],
  );
  const handleMorphemeGlossCommit = useCallback(
    (morphemeId: string, value: string) => onMorphemeGlossCommit(analysisId, morphemeId, value),
    [analysisId, onMorphemeGlossCommit],
  );
  const handleLinkMorphemeSense = useCallback(
    (morphemeId: string, candidate: SenseCandidate) =>
      onLinkMorphemeSense(analysisId, morphemeId, candidate),
    [analysisId, onLinkMorphemeSense],
  );
  const handleUnlinkMorphemeSense = useCallback(
    (morphemeId: string, keepGloss?: string) =>
      onUnlinkMorphemeSense(analysisId, morphemeId, keepGloss),
    [analysisId, onUnlinkMorphemeSense],
  );
  const handleAdoptMorphemeSenseGloss = useCallback(
    (morphemeId: string, senseGloss: string) =>
      onAdoptMorphemeSenseGloss(analysisId, morphemeId, senseGloss),
    [analysisId, onAdoptMorphemeSenseGloss],
  );
  const handleMergeRequest = useCallback(
    () => onMergeRequest?.(analysisId),
    [analysisId, onMergeRequest],
  );
  const handleDeleteRequest = useCallback(
    () => onDeleteRequest(analysisId),
    [analysisId, onDeleteRequest],
  );
  const handleStaleSelect = useCallback(
    (location: CatalogUsage) => onStaleSelect(analysisId, location),
    [analysisId, onStaleSelect],
  );
  const handleStaleDiscard = useCallback(
    (location: CatalogUsage) => onStaleDiscard(analysisId, location),
    [analysisId, onStaleDiscard],
  );
  const handleStaleReapply = useCallback(
    (location: CatalogUsage, tokenRef: string, targetSurfaceText: string) =>
      onStaleReapply(analysisId, location, tokenRef, targetSurfaceText),
    [analysisId, onStaleReapply],
  );
  const { surfaceText } = row;
  const handleBreakdownDraftChange = useCallback(
    (draft: string | undefined) => onBreakdownDraftChange(analysisId, draft, surfaceText),
    [analysisId, onBreakdownDraftChange, surfaceText],
  );

  return (
    <div
      aria-labelledby={CATALOG_DETAIL_TITLE_ID}
      className="tw:flex tw:flex-col tw:flex-1 tw:min-h-0"
      data-analysis-id={row.analysisId}
      data-testid="catalog-row-detail"
      id={CATALOG_DETAIL_ID}
      role="region"
    >
      <div className="tw:flex tw:items-baseline tw:gap-2 tw:border-b tw:border-border tw:bg-muted/30 tw:px-3 tw:py-2">
        <h2
          className="tw:min-w-0 tw:truncate tw:text-base tw:font-semibold"
          data-testid="catalog-row-detail-form"
          id={CATALOG_DETAIL_TITLE_ID}
        >
          {row.surfaceText}
        </h2>
        <span
          className="tw:ms-auto tw:shrink-0 tw:text-xs tw:tabular-nums tw:text-muted-foreground"
          data-testid="catalog-row-detail-counts"
        >
          {formatReplacementString(
            localizedStrings['%interlinearizer_analysisCatalog_detailCounts%'],
            { inBook: row.usageCountInBook, book: currentBookName, total: row.usageCount },
          )}
        </span>
      </div>
      <div
        className="tw:flex tw:flex-col tw:gap-2 tw:flex-1 tw:min-h-0 tw:overflow-y-auto tw:px-3 tw:py-2"
        ref={scrollRef}
      >
        <CatalogRowEditor
          analysisId={row.analysisId}
          analysisLanguage={analysisLanguage}
          breakdownDraft={breakdownDraft}
          glossRetry={glossRetry}
          gloss={row.gloss}
          glossSenseRef={row.glossSenseRef}
          localizedStrings={localizedStrings}
          morphemes={row.morphemes}
          morphemesStale={row.morphemesStale}
          showMorphology={showMorphology}
          onAdoptMorphemeSenseGloss={handleAdoptMorphemeSenseGloss}
          onBreakdownDraftChange={handleBreakdownDraftChange}
          onGlossCommit={handleGlossCommit}
          onLinkMorphemeSense={handleLinkMorphemeSense}
          onMorphemeGlossCommit={handleMorphemeGlossCommit}
          onMorphemesCommit={handleMorphemesCommit}
          onMorphemesConfirm={handleMorphemesConfirm}
          onUnlinkMorphemeSense={handleUnlinkMorphemeSense}
          surfaceText={row.surfaceText}
          usageCount={row.usageCount}
        />

        {row.usageCount === 0 && row.staleCount === 0 && (
          <p className="tw:text-xs tw:text-muted-foreground">
            {localizedStrings['%interlinearizer_analysisCatalog_noUsages%']}
          </p>
        )}
        {row.usageCount > 0 && (
          <div className="tw:flex tw:flex-wrap tw:gap-1">
            {visibleUsages.map((usage) => (
              <Button
                className="tw:h-auto tw:px-1 tw:py-0 tw:text-xs"
                data-testid="catalog-usage"
                data-token-ref={usage.tokenRef}
                key={usage.tokenRef}
                onClick={() => onUsageSelect(row.analysisId, usage)}
                size="sm"
                variant="link"
              >
                {usageLabel(usage)}
              </Button>
            ))}
            <span aria-hidden data-testid="catalog-usages-sentinel" ref={sentinelRef} />
          </div>
        )}

        <PlacesNotice localizedStrings={localizedStrings} places={places} />

        {row.staleCount > 0 && (
          <CatalogStaleLocations
            labelFor={usageLabel}
            liveSurfaceText={liveSurfaceText}
            localizedStrings={localizedStrings}
            locations={staleLocations}
            onDiscard={handleStaleDiscard}
            onReapply={handleStaleReapply}
            onSelect={handleStaleSelect}
          />
        )}
      </div>

      {/* A footer outside the scroll, so the actions stay in reach however many places are listed. */}
      <div className="tw:border-t tw:border-border tw:px-3 tw:py-2 tw:empty:hidden">
        <CatalogRowActions
          analysisId={row.analysisId}
          localizedStrings={localizedStrings}
          onDeleteRequest={handleDeleteRequest}
          onMergeRequest={onMergeRequest ? handleMergeRequest : undefined}
          surfaceText={row.surfaceText}
        />
      </div>
    </div>
  );
}
