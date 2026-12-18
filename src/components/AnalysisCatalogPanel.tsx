import { logger } from '@papi/frontend';
import { useSetting } from '@papi/frontend/react';
import type { SenseCandidate } from 'interlinearizer/lexicon';
import { X } from 'lucide-react';
import {
  Button,
  EmptyState,
  RetryableErrorView,
  Spinner,
  TooltipProvider,
} from 'platform-bible-react';
import {
  formatReplacementString,
  isPlatformError,
  type LanguageStrings,
} from 'platform-bible-utils';
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from 'react';
import {
  useAnalysisLanguage,
  useAnalysisReadOnly,
  useAnalysisRowDispatch,
  useConfirmMorphemesDispatch,
  useGlossClearReclaims,
  useReportGlossEditing,
  useStaleLocationDispatch,
  useStaleLocationReclaims,
} from './AnalysisStore';
import type { AnalysisEditOutcome } from '../utils/edit-outcome';
import type { AnalysisDeletionOutcome } from '../utils/analysis-selectors';
import { breakdownDraftForms, createGlossRetry } from './CatalogRowEditor';
import CatalogCloseModal, { CLOSE_STRING_KEYS } from './CatalogCloseModal';
import CatalogMergeModal, { MERGE_STRING_KEYS } from './CatalogMergeModal';
import type { MergedContentDraft } from '../utils/merge-content';
import CatalogMergeNotice, {
  CatalogStrandedDraftNotice,
  MERGE_NOTICE_STRING_KEYS,
  mergeNoticeMessage,
  type MergeNotice,
  type StrandedDraftNotice,
} from './CatalogMergeNotice';
import CatalogQueryControls, { QUERY_CONTROL_STRING_KEYS } from './CatalogQueryControls';
import CatalogList, { CATALOG_LIST_STRING_KEYS } from './CatalogList';
import CatalogRowDetail, { ROW_DETAIL_STRING_KEYS } from './CatalogRowDetail';
import CatalogRowView, { ROW_STRING_KEYS } from './CatalogRowView';
import CatalogSelectionBar, { SELECTION_BAR_STRING_KEYS } from './CatalogSelectionBar';
import SidePanelSplit, { sidePanelDetailId } from './SidePanelSplit';
import SidePanelTabs, { SIDE_PANEL_TAB_STRING_KEYS } from './SidePanelTabs';
import TextReadingStatus, { TEXT_READING_STRING_KEYS } from './TextReadingStatus';
import { useInterlinearNav } from './InterlinearNavContext';
import useDraftDiscardGate from '../hooks/useDraftDiscardGate';
import useRowSelection from '../hooks/useRowSelection';
import useCatalogPick from '../hooks/useCatalogPick';
import useFetchedRowWindow from '../hooks/useFetchedRowWindow';
import { whenSettled, type Settles } from '../utils/settles';
import {
  useCatalogPositions,
  useCatalogReads,
  useCatalogRowsByIds,
  useCatalogView,
  useHomographRows,
} from '../cache/catalogHooks';
import { useTextReadStatus } from '../cache/concordanceHooks';
import { isTextReadWhole } from '../types/text-read-status';
import {
  DELETION_ANNOUNCEMENT_STRING_KEYS,
  deletionAnnouncement,
} from '../utils/deletion-announcement';
import {
  reconcileFilters,
  USAGE_SORTS,
  type CatalogFilters,
  type CatalogFacets,
  type CatalogRow,
  type CatalogSort,
  type CatalogUsage,
} from '../utils/analysis-query';
import { languageNameForTag } from '../utils/language-tags';
import { perfMark, perfMeasure } from '../utils/perf-marks';

/** How many rows the panel first asks the host for, enough to fill the window it first mounts. */
const INITIAL_FETCH_COUNT = 40;

/** Prefixes the ids of the split between the list and the detail. */
const SPLIT_ID_PREFIX = 'analysis-catalog';

/** The DOM id of the detail pane, which each row controls. */
const DETAIL_ID = sidePanelDetailId(SPLIT_ID_PREFIX);

/** Tells no one about an edit, having no history to undo it from. */
const ANNOUNCE_NOTHING = () => {};

/**
 * `read`, for an edit to use once the edit settles, resolving `undefined` if the read fails.
 *
 * Logs the failure as soon as it lands, because an edit that fails never awaits its read.
 */
function readForEdit<T>(read: Promise<T>): Promise<T | undefined> {
  return read.catch((e) => {
    logger.warn('Interlinearizer: could not read the uses an edit reached', e);
    return undefined;
  });
}

/** Calls `then` with the count once it arrives, unless it could not be had. */
async function afterCounting(counted: Promise<number | undefined>, then: (count: number) => void) {
  const count = await counted;
  if (count !== undefined) then(count);
}

/** Calls `then` with the deletion outcome once it arrives, unless it could not be had. */
async function afterPreviewing(
  previewed: Promise<AnalysisDeletionOutcome | undefined>,
  then: (outcome: AnalysisDeletionOutcome) => void,
) {
  const outcome = await previewed;
  if (outcome) then(outcome);
}

/** How many tokens the rows `analysisIds` names are used at, a token carrying several counting once. */
function distinctUsageCount(rows: readonly CatalogRow[], analysisIds: ReadonlySet<string>): number {
  return new Set(
    rows
      .filter((r) => analysisIds.has(r.analysisId))
      .flatMap((r) => r.usages.map((u) => u.tokenRef)),
  ).size;
}

/**
 * The announcement for a gloss clear that deleted or merged at least one record, phrased for
 * whichever it did.
 */
function clearedGlossKey(deletedCount: number, mergedCount: number) {
  if (mergedCount === 0) return '%interlinearizer_analysisCatalog_clearedGlossDeleted%';
  if (deletedCount === 0) return '%interlinearizer_analysisCatalog_clearedGlossMerged%';
  return '%interlinearizer_analysisCatalog_clearedGlossDeletedAndMerged%';
}

/**
 * Localized string keys the panel needs, the rows' among them so the list resolves once rather than
 * once per analysis.
 */
export const ANALYSIS_CATALOG_PANEL_STRING_KEYS = [
  '%interlinearizer_analysisCatalog_clearedGlossDeleted%',
  '%interlinearizer_analysisCatalog_clearedGlossDeletedAndMerged%',
  '%interlinearizer_analysisCatalog_clearedGlossMerged%',
  '%interlinearizer_analysisCatalog_close%',
  '%interlinearizer_analysisCatalog_detailResize%',
  '%interlinearizer_analysisCatalog_deletedChecked%',
  '%interlinearizer_analysisCatalog_empty%',
  '%interlinearizer_analysisCatalog_loadFailed%',
  '%interlinearizer_analysisCatalog_loading%',
  '%interlinearizer_analysisCatalog_mergedEmpty%',
  '%interlinearizer_analysisCatalog_usageCountInBook%',
  '%interlinearizer_analysisCatalog_noMatches%',
  '%interlinearizer_analysisCatalog_pickLoadFailed%',
  '%interlinearizer_analysisCatalog_retry%',
  ...TEXT_READING_STRING_KEYS,
  ...QUERY_CONTROL_STRING_KEYS,
  ...ROW_STRING_KEYS,
  ...CATALOG_LIST_STRING_KEYS,
  ...ROW_DETAIL_STRING_KEYS,
  ...SELECTION_BAR_STRING_KEYS,
  ...MERGE_NOTICE_STRING_KEYS,
  ...MERGE_STRING_KEYS,
  ...DELETION_ANNOUNCEMENT_STRING_KEYS,
  ...CLOSE_STRING_KEYS,
  ...SIDE_PANEL_TAB_STRING_KEYS,
] as const satisfies `%${string}%`[];

/**
 * Blurs the focused element when it sits within `panel`. Blurring sends a focused gloss field's
 * draft at once; a field outside the panel keeps its focus and its unsent text.
 */
function blurFocusedField(panel: HTMLElement | undefined): void {
  const focused = document.activeElement;
  if (focused instanceof HTMLElement && panel?.contains(focused)) focused.blur();
}

/** A breakdown a row is holding, with the form it was typed against. */
type BreakdownDraft = Readonly<{
  /** The breakdown as a line of space-separated forms. */
  text: string;
  /** The analysis's surface form when the draft was opened, which names it once the record is gone. */
  surfaceText: string;
}>;

/** What {@link AnalysisCatalogPanel} lets its owner do through a ref. */
export type AnalysisCatalogPanelHandle = Readonly<{
  /**
   * Sends the focused gloss field's draft, then switches to the concordance. The panel stays
   * mounted behind it, so no edit is lost.
   */
  requestShowConcordance: () => void;
  /**
   * Closes the panel once the gloss commits in flight settle, asking first when unsaved catalog
   * edits would be lost.
   */
  requestClose: () => void;
  /**
   * Scrolls to the row for `analysisId` and shows its detail, when the listing holds that row.
   * Otherwise the detail shown stays as it is.
   */
  revealRow: (analysisId: string) => void;
  /** Narrows the listing to exactly `filters`, clearing the search so nothing else hides a row. */
  filterTo: (filters: CatalogFilters) => void;
  /**
   * Searches for `text`, clearing the filters so nothing else hides a row. When `analysisId` is
   * given and the listing holds its row, also scrolls to that row and shows its detail. Without
   * `analysisId`, shows the first row's detail once the rows arrive.
   */
  searchFor: (text: string, analysisId?: string) => void;
}>;

/** A merge picker being opened. */
type MergeRequest = Readonly<{
  /** The row the picker opens on, which names the form whose analyses it lists. */
  analysisId: string;
  /** The rows the picker starts out folding into that one. */
  mergedIds: readonly string[];
}>;

/** Props for {@link AnalysisCatalogPanel}. */
type AnalysisCatalogPanelProps = Readonly<{
  /** Receives the panel's handle, for requests made from outside the panel. */
  ref?: Ref<AnalysisCatalogPanelHandle>;
  /** Dismisses the panel. */
  onClose: () => void;
  /** Switches the side panel to the concordance. */
  onShowConcordance: () => void;
  /** Tells the reader what an edit just did, offering to undo it; silent when omitted. */
  announceUndoable?: (message: string) => void;
  /** Book code each row's per-book usage count is taken against. */
  currentBook: string;
  /** Reads the loaded book's current text for a token ref, `undefined` for one in any other book. */
  liveSurfaceText: (tokenRef: string) => string | undefined;
  /** Whether this project breaks words into morphemes, which the breakdown filter is offered for. */
  showMorphology: boolean;
  /** BCP 47 tag of the source text, so surface forms collate by their own language. */
  sourceLanguageTag: string;
  /** The percentage of the panel's split that the list takes whenever a detail appears below it. */
  splitShare: number;
  /**
   * Receives the list's percentage of the panel's split whenever the split changes while a detail
   * shows.
   */
  onSplitShareChange: (splitShare: number) => void;
  /** Resolved localizations covering at least {@link ANALYSIS_CATALOG_PANEL_STRING_KEYS}. */
  localizedStrings: LanguageStrings;
  /** What the current book is called wherever the panel names it in prose. */
  currentBookName: string;
}>;

/**
 * The analysis catalog: every analysis the draft records, listed with the usage data the catalog
 * lists it by, and editable in place.
 *
 * Every write from here is keyed by the analysis rather than by a token, so it changes what a
 * record says for every token linked to it — one correction fixes a mis-split word across all its
 * occurrences. That is the opposite of an edit made in the interlinear view, which forks a shared
 * payload to keep itself local to one token.
 *
 * Sits beside the interlinear view rather than over it, so a jump to a usage can move the view
 * while the list the jump came from stays on screen.
 */
export default function AnalysisCatalogPanel({
  ref,
  onClose,
  onShowConcordance,
  announceUndoable = ANNOUNCE_NOTHING,
  currentBook,
  liveSurfaceText,
  showMorphology,
  sourceLanguageTag,
  splitShare,
  onSplitShareChange,
  localizedStrings,
  currentBookName,
}: AnalysisCatalogPanelProps) {
  useLayoutEffect(() => perfMark('catalog-start'), []);
  const analysisLanguage = useAnalysisLanguage();

  /**
   * What the reader has typed into the search box. Ephemeral rather than persisted: the panel is
   * mounted only while it is open, so closing it clears the query — a filter that outlived a reload
   * would leave rows missing with nothing on screen saying why.
   */
  const [search, setSearch] = useState('');

  /** How the listing is ordered. Most-used first, the question the catalog is opened to answer. */
  const [sort, setSort] = useState<CatalogSort>('usageCount');

  /** Whether the listing is in reverse of the order that `sort` sets. */
  const [reversed, setReversed] = useState(false);

  /** Orders the listing by `next`, in the direction that key sets. */
  const handleSortChange = useCallback((next: CatalogSort) => {
    setSort(next);
    setReversed(false);
  }, []);

  /**
   * Orders the listing by a column's key, or reverses the listing when it is already ordered by
   * that key.
   */
  const handleColumnSort = useCallback(
    (column: CatalogSort) => {
      if (column === sort) setReversed((wasReversed) => !wasReversed);
      else handleSortChange(column);
    },
    [sort, handleSortChange],
  );

  /**
   * Which rows the listing keeps, as the reader last chose them. A choice here can be withdrawn by
   * an edit made beside the panel, so it is the reconciled set below that narrows the listing until
   * the withdrawal is committed back over these.
   */
  const [chosenFilters, setFilters] = useState<CatalogFilters>({});

  /** Whether a filter has asked for the whole text. Asking how far the read has got starts it. */
  const [isTextWanted, setTextWanted] = useState(false);

  // Covers every way filters get set, not just the controls.
  useEffect(() => {
    if (chosenFilters.notInText || chosenFilters.stale) setTextWanted(true);
  }, [chosenFilters.notInText, chosenFilters.stale]);

  const readStatus = useTextReadStatus(isTextWanted);

  /** How many rows the host is asked for: at least as many as the window has mounted. */
  const [fetchCount, setFetchCount] = useState(INITIAL_FETCH_COUNT);

  /**
   * The filter choices the latest page offered, or `undefined` until a page arrives. Until then the
   * reader's filters stand as chosen.
   */
  const [facets, setFacets] = useState<CatalogFacets | undefined>(undefined);

  /**
   * The filters actually narrowing the listing: the reader's choices less any the facets have since
   * withdrawn. An edit beside the panel can remove the last row carrying a chosen value, which
   * takes that facet's control off screen; keeping the choice would narrow the list to nothing with
   * no control left to widen it back by. The facets are taken against every row the draft holds
   * rather than the rows a filter left standing, so each page names the same ones whatever it
   * asks.
   */
  const filters = useMemo(
    () => (facets ? reconcileFilters(chosenFilters, facets) : chosenFilters),
    [chosenFilters, facets],
  );

  // Commits a withdrawal back over the choices, so a dropped value cannot return with its facet and
  // narrow the listing by a filter the reader watched release. Settles after one withdrawal, the
  // reconciled filters being the chosen set itself once every choice survives.
  if (filters !== chosenFilters) setFilters(filters);

  // A usage sort would tie every row that the unused-only filter keeps, because none is used.
  if (filters.zeroUsages && USAGE_SORTS.has(sort)) handleSortChange('surfaceText');

  const request = useMemo(
    () => ({ currentBook, search, sort, reversed, filters, sourceLanguageTag }),
    [currentBook, search, sort, reversed, filters, sourceLanguageTag],
  );

  const { view, currentView, retry } = useCatalogView(request, fetchCount);
  const hasRows = Boolean(view);
  // Times the wait from opening the panel to its first rows.
  useLayoutEffect(() => {
    if (hasRows) perfMeasure('catalog-rows', 'catalog-start');
  }, [hasRows]);
  if (view && view.facets !== facets) setFacets(view.facets);
  const keptCount = view?.keptCount ?? 0;
  const rowCount = view?.rowCount ?? 0;

  /** Whether every book of the text has been read, none failing. */
  const isTextRead =
    readStatus !== undefined && readStatus !== 'error' && isTextReadWhole(readStatus);

  /** Whether the not-in-text filter is on before the whole text has been read. */
  const isAwaitingText = filters.notInText && !isTextRead;

  /**
   * Label of the column of each row's per-book usage count. Names the book rather than giving its
   * code, because this label reads as prose where the usage links below it read as references.
   */
  const usageCountInBookLabel = useMemo(
    () =>
      formatReplacementString(
        localizedStrings['%interlinearizer_analysisCatalog_usageCountInBook%'],
        { book: currentBookName },
      ),
    [localizedStrings, currentBookName],
  );

  const [interfaceLanguages] = useSetting('platform.interfaceLanguage', ['und']);

  /**
   * What the analysis language is called, for the gloss filter to name it in prose. The filter asks
   * about a language rather than a code; a reader who never chose the tag has no reason to
   * recognize it.
   *
   * Named in the interface's own languages rather than the host's, which the platform's interface
   * language does not follow — a name resolved against the host would read in one language beside a
   * label resolved in another.
   */
  const analysisLanguageName = useMemo(() => {
    /* v8 ignore next -- useSetting never returns PlatformError for this key in practice */
    const locales = isPlatformError(interfaceLanguages) ? undefined : interfaceLanguages;
    return languageNameForTag(analysisLanguage, locales);
  }, [analysisLanguage, interfaceLanguages]);

  /**
   * The analysis language where it decides the listing's rows or their order, and `undefined`
   * elsewhere. Elsewhere its collation can reorder only homographs that tie on the sort key. Those
   * stay adjacent, so the scroll position holds even when they trade places.
   */
  const listingGlossLanguage = sort === 'gloss' || filters.gloss ? analysisLanguage : undefined;

  /**
   * Everything that decides which listing is on screen. The book counts alongside the query because
   * each row's per-book usage is taken against it: moving to another book reorders a listing sorted
   * by that count, and relabels that column in every other.
   */
  const listing = useMemo(
    () => ({
      search,
      sort,
      reversed,
      filters,
      sourceLanguageTag,
      listingGlossLanguage,
      currentBook,
    }),
    [search, sort, reversed, filters, sourceLanguageTag, listingGlossLanguage, currentBook],
  );

  /**
   * What the last edit's collapse left standing, or `undefined` when no edit has collapsed one.
   * Kept until dismissed or superseded: the reader may be looking anywhere in the list when an edit
   * commits, and a row that vanishes unexplained reads as data loss.
   */
  const [mergeNotice, setMergeNotice] = useState<MergeNotice | undefined>(undefined);

  /** The row to bring into view once, not again each time it remounts. */
  const [rowToReveal, setRowToReveal] = useState<
    | Readonly<{
        analysisId: string;
        /**
         * Makes the row the pick once the window mounts it, leaving the pick alone when the listing
         * does not hold the row.
         */
        picks?: boolean;
      }>
    | undefined
  >(undefined);

  /** The rows the host has sent, by id. */
  const sentRows = useMemo(() => new Map(view?.rows.map((row) => [row.analysisId, row])), [view]);

  const { selectedRow, pick, unpick, retry: retryPick } = useCatalogPick(request, view?.rows);

  /**
   * Raises a merge notice and reveals the row it names. Shows that row's detail unless a row other
   * than `editedId` is picked.
   */
  const showMergeNotice = useCallback(
    (notice: MergeNotice, editedId: string) => {
      setMergeNotice(notice);
      setRowToReveal({ analysisId: notice.survivingAnalysisId });
      pick(notice.survivingAnalysisId, editedId);
    },
    [pick],
  );

  /**
   * Where the row to reveal sits in the listing, once found. That row can sit anywhere, so the
   * mounted window may not hold it.
   */
  const revealPositions = useCatalogPositions(request, rowToReveal && [rowToReveal.analysisId]);
  const revealedRowIndex = rowToReveal && revealPositions.value?.get(rowToReveal.analysisId);

  /**
   * How many of the listing's leading rows are mounted. A draft accumulates analyses without bound,
   * so the list grows as it is scrolled rather than rendering whole. The window reaches a revealed
   * row however far down the listing it ranks.
   */
  const { windowCount, scrollRef, sentinelRef } = useFetchedRowWindow({
    total: keptCount,
    arrived: sentRows.size,
    fetchCount,
    setFetchCount,
    step: INITIAL_FETCH_COUNT,
    initialFetchCount: INITIAL_FETCH_COUNT,
    listing,
    mustMount: revealedRowIndex,
    retry,
  });

  // The reveal request holds until the window mounts its row from a page that answers the current
  // listing and count. A page kept from an earlier listing is about to be replaced. For a fetched
  // row past the window, the request waits until the row's position extends the window. A row that
  // the listing does not hold drops the request.
  useEffect(() => {
    if (!rowToReveal) return;
    const index = currentView?.rows.findIndex((row) => row.analysisId === rowToReveal.analysisId);
    if (index !== undefined && index >= 0 && index < windowCount) {
      if (rowToReveal.picks) pick(rowToReveal.analysisId);
      setRowToReveal(undefined);
    } else if (revealPositions.value && revealedRowIndex === undefined) setRowToReveal(undefined);
  }, [rowToReveal, currentView, windowCount, revealPositions, revealedRowIndex, pick]);

  const { navigate, requestFocusToken, cancelFocusRequest } = useInterlinearNav();

  /**
   * Moves the interlinear view to a usage: the verse it sits in, then the token itself.
   *
   * The focus request is raised before the navigation so that it is already pending when the
   * reference moves. A request is abandoned only once the reference names a book other than the one
   * the request does, so a cross-book jump leaves it outstanding until that book's view mounts and
   * claims it.
   *
   * The navigation is external — the default — because a usage may name any verse in the draft, so
   * the view has to recenter on it rather than track it in place.
   *
   * The jump also picks the analysis, so its detail stays open even when the jump re-ranks the
   * listing.
   */
  const handleUsageSelect = useCallback(
    (analysisId: string, usage: CatalogUsage) => {
      pick(analysisId);
      requestFocusToken(usage.tokenRef);
      navigate({ book: usage.book, chapterNum: usage.chapter, verseNum: usage.verse });
    },
    [navigate, pick, requestFocusToken],
  );

  /**
   * Moves the interlinear view to the verse of a place where an analysis went stale, and picks that
   * analysis. It focuses no token, because the place's offset may belong to a different word by
   * now, and it withdraws any request that an earlier jump left pending.
   */
  const handleStaleSelect = useCallback(
    (analysisId: string, location: CatalogUsage) => {
      pick(analysisId);
      cancelFocusRequest();
      navigate({ book: location.book, chapterNum: location.chapter, verseNum: location.verse });
    },
    [cancelFocusRequest, navigate, pick],
  );

  const rowDispatch = useAnalysisRowDispatch();
  const confirmMorphemes = useConfirmMorphemesDispatch();
  const readOnly = useAnalysisReadOnly();

  const { checkedIds, summary: selection, setChecked, setAllChecked } = useRowSelection(request);

  /** How many uses the checked rows have between them, which is what a bulk action reaches. */
  const checkedUsageCount = selection?.usageCount ?? 0;

  /** The checked rows carrying a gloss in the analysis language, which a gloss clear reaches. */
  const glossedCheckedIds = useMemo(() => selection?.glossedIds ?? [], [selection]);

  const reads = useCatalogReads(currentBook);

  /** Announces the message an edit's use count completes, once that count arrives. */
  const announceCounted = useCallback(
    (counted: Promise<number | undefined>, message: (usageCount: number) => string) =>
      afterCounting(counted, (usageCount) => announceUndoable(message(usageCount))),
    [announceUndoable],
  );

  /**
   * The merge picker that is open, or `undefined` when none is.
   *
   * Held as ids rather than as rows, so a listing that turns over beneath an open modal cannot
   * leave it holding a stale copy of what it is about to act on.
   */
  const [mergeRequest, setMergeRequest] = useState<MergeRequest | undefined>(undefined);

  /**
   * The breakdown draft each analysis is holding, keyed by analysis id, for the analyses holding
   * one. Kept here rather than in the detail because the detail unmounts when another row is picked
   * or a query stops listing its row. The breakdown commits on neither blur nor unmount, so a draft
   * left in the detail would be lost, taking a re-segmentation that the reader typed but had not
   * saved.
   *
   * Each entry carries the form it was typed against, so a draft outliving its record can still be
   * reported by the word the reader was working on.
   */
  const [breakdownDrafts, setBreakdownDrafts] = useState<ReadonlyMap<string, BreakdownDraft>>(
    new Map(),
  );

  /** Whether {@link glossRetry} holds a gloss draft that the panel's closing would discard. */
  const [holdsUnsavedGloss, setHoldsUnsavedGloss] = useState(false);

  /**
   * The gloss drafts no field is showing, and the fields showing a draft whose commit failed. Kept
   * here rather than in the detail because the detail's fields unmount when another row is picked,
   * when the row is no longer listed, or when the analysis language changes. Kept drafts go with
   * the panel when it closes; closing asks first for that reason.
   */
  const [glossRetry] = useState(() => createGlossRetry(setHoldsUnsavedGloss));

  const handleBreakdownDraftChange = useCallback(
    (analysisId: string, draft: string | undefined, surfaceText: string) => {
      setBreakdownDrafts((drafts) => {
        const next = new Map(drafts);
        if (draft === undefined) next.delete(analysisId);
        else next.set(analysisId, { text: draft, surfaceText });
        return next;
      });
    },
    [],
  );

  /** Drops a row's breakdown draft, for the paths that end one without the row reporting it. */
  const discardBreakdownDraft = useCallback((analysisId: string) => {
    setBreakdownDrafts((drafts) => {
      if (!drafts.has(analysisId)) return drafts;
      const next = new Map(drafts);
      next.delete(analysisId);
      return next;
    });
  }, []);

  /**
   * The analyses a draft is held against, a breakdown or a kept gloss, whose rows may sit anywhere
   * in the listing or outside it. Read from the gloss drafts at each render, which every change to
   * the catalog brings.
   */
  const keptGlossIds = glossRetry.keptAnalysisIds();
  const trackedIdsKey = JSON.stringify([...new Set([...breakdownDrafts.keys(), ...keptGlossIds])]);
  const trackedIds: readonly string[] = useMemo(() => JSON.parse(trackedIdsKey), [trackedIdsKey]);

  /** The rows of {@link trackedIds}. An analysis that is no longer stored has none. */
  const trackedRows = useCatalogRowsByIds(trackedIds, currentBook);

  // A draft that no field can show again would otherwise hold the unsaved mark on for good.
  useEffect(() => {
    if (trackedRows) glossRetry.prune([...trackedRows.values()], new Set(trackedIds));
  }, [trackedRows, trackedIds, glossRetry]);

  /**
   * The row for `analysisId`, from those the host has sent or the one shown below the list, or
   * `undefined` when there is none.
   */
  const rowOf = useCallback(
    (analysisId: string): Pick<CatalogRow, 'morphemes' | 'surfaceText'> | undefined =>
      trackedRows?.get(analysisId) ??
      sentRows.get(analysisId) ??
      (selectedRow?.analysisId === analysisId ? selectedRow : undefined),
    [trackedRows, sentRows, selectedRow],
  );

  /**
   * Whether one row is holding a breakdown the reader has changed but not saved. Measured against
   * what the editor pre-filled, so a draft left untouched is not unsaved work. A draft whose row
   * the panel holds no copy of counts as unsaved.
   */
  const rowHasUnsavedBreakdown = useCallback(
    (analysisId: string) => {
      const draft = breakdownDrafts.get(analysisId);
      if (draft === undefined) return false;
      const row = rowOf(analysisId);
      if (row === undefined) return true;
      const prefilled = row.morphemes.map((m) => m.form).join(' ') || row.surfaceText;
      return breakdownDraftForms(draft.text).join(' ') !== breakdownDraftForms(prefilled).join(' ');
    },
    [rowOf, breakdownDrafts],
  );

  /** Whether any row is holding a breakdown the reader has changed but not saved. */
  const hasUnsavedBreakdown = useMemo(
    () => [...breakdownDrafts.keys()].some(rowHasUnsavedBreakdown),
    [breakdownDrafts, rowHasUnsavedBreakdown],
  );

  /** Whether the panel holds a breakdown draft or a gloss that is not saved. */
  const hasUnsavedEdits = hasUnsavedBreakdown || holdsUnsavedGloss;

  // No flush on unmount: a breakdown draft is saved or discarded explicitly, and an unsent gloss
  // waits for its field to mount again, so neither is sent on the way out.
  useReportGlossEditing(hasUnsavedEdits, () => {});

  /**
   * The draft an edit made outside the panel stranded, or `undefined` when none has been. Kept
   * until dismissed or superseded, as the merge notice is: the reader may be looking anywhere when
   * the row they were typing into goes.
   */
  const [strandedDraft, setStrandedDraft] = useState<StrandedDraftNotice | undefined>(undefined);

  /**
   * Reports and clears any draft whose analysis is no longer in the listing.
   *
   * An edit in the view beside the panel can drop the very record a draft is keyed to, taking the
   * row out from under the reader mid-edit. Left in hand the draft would strand under an id that
   * can never return, counting as no unsaved work: the tab's unsaved mark would clear and closing
   * would stop asking.
   */
  useEffect(() => {
    if (!trackedRows) return;
    const stranded = [...breakdownDrafts].find(
      ([analysisId]) => trackedIds.includes(analysisId) && !trackedRows.has(analysisId),
    );
    if (!stranded) return;
    const [analysisId, draft] = stranded;
    setStrandedDraft({ surfaceText: draft.surfaceText });
    discardBreakdownDraft(analysisId);
  }, [breakdownDrafts, trackedRows, trackedIds, discardBreakdownDraft]);

  /** Whether the reader is being asked to confirm closing the panel over unsaved edits. */
  const [confirmingClose, setConfirmingClose] = useState(false);
  const panelRef = useRef<HTMLDivElement | undefined>(undefined);

  /**
   * Closes the panel, or asks first when a breakdown draft or an unsent gloss would go with it.
   *
   * Neither commits on the way out, so closing the panel would drop typed text that the reader
   * never asked to discard.
   *
   * Waits first for the gloss commits in flight, the focused field's included, whatever triggered
   * the request. A commit that fails leaves its draft for the ask to cover.
   */
  const handleCloseRequest = useCallback(() => {
    blurFocusedField(panelRef.current);
    glossRetry.afterCommits(() => {
      if (hasUnsavedBreakdown || glossRetry.isHolding()) setConfirmingClose(true);
      else onClose();
    });
  }, [glossRetry, hasUnsavedBreakdown, onClose]);

  /**
   * Switches the side panel to the concordance, sending the focused gloss field's draft first so
   * that no typing lands in a field that is out of sight.
   */
  const handleSwitchRequest = useCallback(() => {
    blurFocusedField(panelRef.current);
    onShowConcordance();
  }, [onShowConcordance]);

  // A merge notice describes the latest edit, which a reveal moves the reader away from.
  const revealRow = useCallback((analysisId: string) => {
    setMergeNotice(undefined);
    setRowToReveal({ analysisId, picks: true });
  }, []);

  const filterTo = useCallback((narrowedTo: CatalogFilters) => {
    setSearch('');
    setFilters(narrowedTo);
  }, []);

  /**
   * The search that an owner set without naming an analysis. Its first row becomes the pick once
   * its rows arrive, unless the search changes first; otherwise a pick that the new query still
   * matches would stay.
   */
  const [firstPickFor, setFirstPickFor] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (firstPickFor === undefined) return;
    if (firstPickFor !== search) setFirstPickFor(undefined);
    else if (currentView) {
      const [first] = currentView.rows;
      if (first) pick(first.analysisId);
      setFirstPickFor(undefined);
    }
  }, [firstPickFor, search, currentView, pick]);

  const searchFor = useCallback(
    (text: string, analysisId?: string) => {
      setSearch(text);
      setFilters({});
      setFirstPickFor(analysisId === undefined ? text : undefined);
      if (analysisId === undefined) setRowToReveal(undefined);
      else revealRow(analysisId);
    },
    [revealRow],
  );

  useImperativeHandle(
    ref,
    () => ({
      requestShowConcordance: handleSwitchRequest,
      requestClose: handleCloseRequest,
      revealRow,
      filterTo,
      searchFor,
    }),
    [handleSwitchRequest, handleCloseRequest, revealRow, filterTo, searchFor],
  );

  /**
   * Runs a row edit, then hands its result to `then` once it settles.
   *
   * @returns The edit's result, which rejects when the edit fails.
   */
  const runRowEdit = useCallback(
    <T,>(edit: () => Settles<T>, then: (settled: T) => void): Settles<T> => {
      const result = edit();
      whenSettled(result, then);
      return result;
    },
    [],
  );

  /**
   * Records what an edit did, so a collapse is reported rather than left to look like a vanished
   * row. An edit that merges nothing clears the notice, so the notice never names an older edit.
   */
  const reportEditOutcome = useCallback(
    (outcome: AnalysisEditOutcome, analysisId: string, surfaceText: string) => {
      if (outcome.kind === 'merged')
        showMergeNotice(
          {
            survivingAnalysisId: outcome.survivingAnalysisId,
            survivingGloss: outcome.survivingGloss,
            surfaceText,
            usageCount: outcome.survivingUsageCount,
          },
          analysisId,
        );
      else setMergeNotice(undefined);
    },
    [showMergeNotice],
  );

  /**
   * The surface form of the row an edit came from, for a merge notice to name the survivor by when
   * it carries no gloss. The two share a form — a collapse only ever happens between homographs —
   * so the edited row's own is the survivor's too.
   */
  const surfaceTextOf = useCallback(
    (analysisId: string) =>
      /* v8 ignore next -- the id came from a listed row or the shown detail, so it always resolves */
      rowOf(analysisId)?.surfaceText ?? '',
    [rowOf],
  );

  const handleGlossCommit = useCallback(
    (analysisId: string, value: string) => {
      const form = surfaceTextOf(analysisId);
      return runRowEdit(
        () => rowDispatch.writeGloss(analysisId, value),
        (outcome) => reportEditOutcome(outcome, analysisId, form),
      );
    },
    [reportEditOutcome, rowDispatch, runRowEdit, surfaceTextOf],
  );

  const handleMorphemesCommit = useCallback(
    (analysisId: string, forms: readonly string[]) => {
      const form = surfaceTextOf(analysisId);
      runRowEdit(
        () => rowDispatch.writeMorphemes(analysisId, forms, sourceLanguageTag),
        (outcome) => reportEditOutcome(outcome, analysisId, form),
      );
    },
    [reportEditOutcome, rowDispatch, runRowEdit, sourceLanguageTag, surfaceTextOf],
  );

  const handleMorphemeGlossCommit = useCallback(
    (analysisId: string, morphemeId: string, value: string) => {
      const form = surfaceTextOf(analysisId);
      return runRowEdit(
        () => rowDispatch.writeMorphemeGloss(analysisId, morphemeId, value),
        (outcome) => reportEditOutcome(outcome, analysisId, form),
      );
    },
    [reportEditOutcome, rowDispatch, runRowEdit, surfaceTextOf],
  );

  /**
   * Runs a sense-link edit on the row `analysisId`, reporting a collapse into an identical row as
   * any other row edit does.
   */
  const runSenseEdit = useCallback(
    (analysisId: string, edit: () => Settles<AnalysisEditOutcome>) => {
      const form = surfaceTextOf(analysisId);
      runRowEdit(edit, (outcome) => reportEditOutcome(outcome, analysisId, form));
    },
    [reportEditOutcome, runRowEdit, surfaceTextOf],
  );

  const handleLinkSense = useCallback(
    (analysisId: string, candidate: SenseCandidate) =>
      runSenseEdit(analysisId, () => rowDispatch.linkSense(analysisId, candidate.senseRef)),
    [rowDispatch, runSenseEdit],
  );

  const handleUnlinkSense = useCallback(
    (analysisId: string, keepGloss?: string) =>
      runSenseEdit(analysisId, () => rowDispatch.unlinkSense(analysisId, keepGloss)),
    [rowDispatch, runSenseEdit],
  );

  const handleAdoptSenseGloss = useCallback(
    (analysisId: string, senseGloss: string) =>
      runSenseEdit(analysisId, () => rowDispatch.adoptSenseGloss(analysisId, senseGloss)),
    [rowDispatch, runSenseEdit],
  );

  const handleLinkMorphemeSense = useCallback(
    (analysisId: string, morphemeId: string, candidate: SenseCandidate) =>
      runSenseEdit(analysisId, () =>
        rowDispatch.linkMorphemeSense(
          analysisId,
          morphemeId,
          candidate.entryRef,
          candidate.senseRef,
        ),
      ),
    [rowDispatch, runSenseEdit],
  );

  const handleUnlinkMorphemeSense = useCallback(
    (analysisId: string, morphemeId: string, keepGloss?: string) =>
      runSenseEdit(analysisId, () =>
        rowDispatch.unlinkMorphemeSense(analysisId, morphemeId, keepGloss),
      ),
    [rowDispatch, runSenseEdit],
  );

  const handleAdoptMorphemeSenseGloss = useCallback(
    (analysisId: string, morphemeId: string, senseGloss: string) =>
      runSenseEdit(analysisId, () =>
        rowDispatch.adoptMorphemeSenseGloss(analysisId, morphemeId, senseGloss),
      ),
    [rowDispatch, runSenseEdit],
  );

  const handleMorphemesConfirm = useCallback(
    (analysisId: string) => confirmMorphemes(analysisId),
    [confirmMorphemes],
  );

  /**
   * Holds back an edit until the reader agrees to lose each breakdown they typed against a row it
   * would drop, a dropped record taking its draft with it.
   */
  const discardGate = useDraftDiscardGate<'delete' | 'clearGloss' | 'merge' | 'stale'>(
    rowHasUnsavedBreakdown,
    discardBreakdownDraft,
  );
  const requestDiscard = discardGate.request;

  /**
   * Asks about the unsaved breakdowns on the records that `readDroppedIds` names, then runs `run`
   * with them. Any untouched draft goes with its record rather than being reported stranded.
   */
  const requestDropping = useCallback(
    (
      action: 'clearGloss' | 'stale',
      readDroppedIds: () => Settles<readonly string[]>,
      run: (droppedIds: readonly string[]) => void,
    ) =>
      requestDiscard(action, readDroppedIds, (droppedIds) => {
        droppedIds.forEach(discardBreakdownDraft);
        run(droppedIds);
      }),
    [discardBreakdownDraft, requestDiscard],
  );

  /** Deletes the analysis `analysisId` names, announcing what the deletion did. */
  const deleteAnalysis = useCallback(
    (analysisId: string) => {
      // Previewed before the record goes, because the deletion takes its uses with it.
      const previewed = readForEdit(reads.previewDeletion(analysisId));
      const form = surfaceTextOf(analysisId);
      // Cleared before the record goes, so this removal is not reported back to the reader who
      // asked for it.
      discardBreakdownDraft(analysisId);
      runRowEdit(
        () => rowDispatch.deleteAnalyses([analysisId]),
        () => {
          // A deleted row cannot be the one a merge notice points at, and leaving the notice up
          // would send the reader to a row that is no longer there.
          setMergeNotice(undefined);
          unpick(analysisId);
          afterPreviewing(previewed, (outcome) =>
            announceUndoable(deletionAnnouncement(form, outcome, localizedStrings)),
          );
        },
      );
    },
    [
      announceUndoable,
      discardBreakdownDraft,
      localizedStrings,
      reads,
      rowDispatch,
      runRowEdit,
      surfaceTextOf,
      unpick,
    ],
  );

  /** Deletes the analyses `analysisIds` names as one step, announcing how many uses they had. */
  const deleteChecked = useCallback(
    (analysisIds: readonly string[]) => {
      const count = analysisIds.length;
      // Counted before the records go, which takes their uses with them.
      const counted = readForEdit(reads.countUsages(analysisIds));
      // Cleared before the records go, so their removal is not reported back as stranding them.
      analysisIds.forEach(discardBreakdownDraft);
      runRowEdit(
        () => rowDispatch.deleteAnalyses(analysisIds),
        () => {
          setMergeNotice(undefined);
          announceCounted(counted, (usageCount) =>
            formatReplacementString(
              localizedStrings['%interlinearizer_analysisCatalog_deletedChecked%'],
              { count, usageCount },
            ),
          );
        },
      );
    },
    [announceCounted, discardBreakdownDraft, localizedStrings, reads, rowDispatch, runRowEdit],
  );

  const handleDeleteChecked = useCallback(() => {
    /* v8 ignore next -- the bar disables Delete until the summary arrives */
    const analysisIds = selection?.analysisIds ?? [];
    requestDiscard(
      'delete',
      () => analysisIds,
      () => deleteChecked(analysisIds),
    );
  }, [selection, deleteChecked, requestDiscard]);

  /**
   * Clears the glosses on `analysisIds` as one step, announcing how many of the records it removes,
   * `reclaimedIds`, it deleted for having nothing else and how many it merged into an identical
   * analysis. A clear that removes nothing goes unannounced, the cleared glosses showing in the
   * rows.
   */
  const clearGlossChecked = useCallback(
    (analysisIds: readonly string[], reclaimedIds: readonly string[]) => {
      const count = analysisIds.length;
      setMergeNotice(undefined);
      // Read before the clear, which deletes some of these records and their uses with them.
      const reclaimedRows = readForEdit(reads.rowsByIds(reclaimedIds));
      runRowEdit(
        () => rowDispatch.clearGlosses(analysisIds),
        (deletedIds) => {
          const deletedCount = deletedIds.length;
          const mergedCount = reclaimedIds.filter((id) => !deletedIds.includes(id)).length;
          if (deletedCount === 0 && mergedCount === 0) return;
          announceCounted(
            reclaimedRows.then(
              (reclaimed) => reclaimed && distinctUsageCount(reclaimed, new Set(deletedIds)),
            ),
            (usageCount) =>
              formatReplacementString(
                localizedStrings[clearedGlossKey(deletedCount, mergedCount)],
                { count, deletedCount, mergedCount, usageCount },
              ),
          );
        },
      );
    },
    [announceCounted, localizedStrings, reads, rowDispatch, runRowEdit],
  );

  const readGlossClearReclaims = useGlossClearReclaims();

  const handleClearGlossChecked = useMemo(() => {
    if (glossedCheckedIds.length === 0) return undefined;
    return () =>
      requestDropping(
        'clearGloss',
        () => readGlossClearReclaims(glossedCheckedIds),
        (reclaimedIds) => clearGlossChecked(glossedCheckedIds, reclaimedIds),
      );
  }, [glossedCheckedIds, clearGlossChecked, readGlossClearReclaims, requestDropping]);

  const handleMergeRequest = useCallback(
    (analysisId: string, mergedIds: readonly string[] = []) =>
      requestDiscard(
        'merge',
        () => [analysisId],
        () => setMergeRequest({ analysisId, mergedIds }),
      ),
    [requestDiscard],
  );

  /**
   * Tells the reader where a merge left its tokens, offering to undo it, and shows that row and its
   * detail.
   */
  const announceMerge = useCallback(
    (notice: MergeNotice) => {
      setMergeNotice(undefined);
      setRowToReveal({ analysisId: notice.survivingAnalysisId });
      pick(notice.survivingAnalysisId);
      announceUndoable(mergeNoticeMessage(notice, localizedStrings));
    },
    [announceUndoable, localizedStrings, pick],
  );

  const commitMerge = useCallback(
    (
      survivorAnalysisId: string,
      mergedAnalysisIds: readonly string[],
      content: MergedContentDraft,
      surfaceText: string,
    ) => {
      // Every record the merge drops takes any draft typed against it, and so does a survivor a
      // converging merge folds into another record.
      [survivorAnalysisId, ...mergedAnalysisIds].forEach(discardBreakdownDraft);

      setMergeRequest(undefined);
      // Counted before the merge, which can remove every record it names.
      const counted = readForEdit(reads.countUsages([survivorAnalysisId, ...mergedAnalysisIds]));

      runRowEdit(
        () =>
          rowDispatch.mergeAll(survivorAnalysisId, mergedAnalysisIds, {
            gloss: content.gloss,
            glossFromAnalysisId: content.glossFromAnalysisId,
            morphemes: content.morphemes,
            morphemesStale: content.morphemesStale,
            pos: content.pos,
            features: content.features,
            confidence: content.confidence,
          }),
        // Reported against the record that the merge left standing, not the one it was aimed at.
        // The reader was warned that content matching an unmerged homograph moves the survivor.
        (outcome) => {
          if (outcome.kind === 'merged')
            announceMerge({
              survivingAnalysisId: outcome.survivingAnalysisId,
              survivingGloss: outcome.survivingGloss,
              surfaceText,
              usageCount: outcome.survivingUsageCount,
            });
          else if (outcome.kind === 'removed') {
            setMergeNotice(undefined);
            announceCounted(counted, (usageCount) =>
              formatReplacementString(
                localizedStrings['%interlinearizer_analysisCatalog_mergedEmpty%'],
                { form: surfaceText, count: usageCount },
              ),
            );
          } else
            afterCounting(counted, (usageCount) =>
              announceMerge({
                survivingAnalysisId: survivorAnalysisId,
                survivingGloss: content.gloss,
                surfaceText,
                usageCount,
              }),
            );
        },
      );
    },
    [
      announceCounted,
      announceMerge,
      discardBreakdownDraft,
      localizedStrings,
      reads,
      rowDispatch,
      runRowEdit,
    ],
  );

  /**
   * Commits the merge the panel settled, which names its own survivor and content, once any draft
   * on a record it would drop has been asked about.
   */
  const handleMergeConfirm = useCallback(
    (
      survivorAnalysisId: string,
      mergedAnalysisIds: readonly string[],
      content: MergedContentDraft,
      surfaceText: string,
    ) =>
      requestDiscard(
        'merge',
        () => [survivorAnalysisId, ...mergedAnalysisIds],
        () => commitMerge(survivorAnalysisId, mergedAnalysisIds, content, surfaceText),
      ),
    [commitMerge, requestDiscard],
  );

  const staleDispatch = useStaleLocationDispatch();
  const readStaleReclaims = useStaleLocationReclaims();

  const handleStaleDiscard = useCallback(
    (analysisId: string, location: CatalogUsage) =>
      requestDropping(
        'stale',
        () => readStaleReclaims.discard(analysisId, location.tokenRef),
        () => staleDispatch.discard(analysisId, location.tokenRef),
      ),
    [readStaleReclaims, requestDropping, staleDispatch],
  );

  const handleStaleReapply = useCallback(
    (analysisId: string, location: CatalogUsage, tokenRef: string, surfaceText: string) =>
      requestDropping(
        'stale',
        () => readStaleReclaims.reapply(analysisId, location.tokenRef, tokenRef, surfaceText),
        () => staleDispatch.reapply(analysisId, location.tokenRef, tokenRef, surfaceText),
      ),
    [readStaleReclaims, requestDropping, staleDispatch],
  );

  /** Every record of the form the open picker was opened on, most used first. */
  const homographRows = useHomographRows(mergeRequest?.analysisId, currentBook);

  /**
   * The analyses the open picker is choosing a merge's two ends between — every record of the form
   * the picker was opened on — or `undefined` once that form is down to a single record, which is
   * how a picker an edit beside the panel left with nothing to choose closes rather than
   * lingering.
   */
  const openMerge = useMemo(() => {
    const openedFrom = homographRows?.find((r) => r.analysisId === mergeRequest?.analysisId);
    if (!homographRows || !openedFrom) return undefined;
    return homographRows.length > 1
      ? { openedFrom, candidates: homographRows, mergedIds: mergeRequest?.mergedIds }
      : undefined;
  }, [homographRows, mergeRequest]);

  /**
   * Opens a merge of the checked rows into the most used of them, or `undefined` unless at least
   * two are checked and all of them are homographs. A merge only reassigns tokens within one form.
   */
  const mergeChecked = useMemo(() => {
    const merge = selection?.merge;
    if (!merge) return undefined;
    return () => handleMergeRequest(merge.survivorId, merge.mergedIds);
  }, [selection, handleMergeRequest]);

  return (
    // The panel sits beside the interlinear view rather than within it, so the row tooltips have no
    // enclosing provider to inherit, and a Tooltip without one throws. The delay is irrelevant here:
    // these tooltips open on truncation rather than on hover time.
    <TooltipProvider delayDuration={0}>
      <div
        ref={(el) => {
          panelRef.current = el ?? undefined;
        }}
        className="tw:flex tw:flex-col tw:flex-1 tw:min-w-0 tw:min-h-0 tw:border-s tw:border-border tw:bg-background"
        data-testid="analysis-catalog-panel"
      >
        <div className="tw:flex tw:items-center tw:justify-between tw:gap-2 tw:px-3 tw:py-2 tw:border-b tw:border-border">
          <SidePanelTabs
            active="catalog"
            localizedStrings={localizedStrings}
            onSelect={handleSwitchRequest}
          />
          <Button
            aria-label={localizedStrings['%interlinearizer_analysisCatalog_close%']}
            data-testid="analysis-catalog-close"
            onClick={handleCloseRequest}
            size="icon"
            variant="ghost"
          >
            <X className="tw:size-4" />
          </Button>
        </div>

        {/*
          Withheld from a draft that has recorded nothing, where every control would narrow an empty
          listing. Judged against the draft rather than against the rows a query left standing,
          which keeps the controls on screen for the query that matched nothing — they are the only
          way to widen it back.
        */}
        {rowCount > 0 && facets && (
          <CatalogQueryControls
            analysisLanguageName={analysisLanguageName}
            currentBookName={currentBookName}
            facets={facets}
            filters={filters}
            localizedStrings={localizedStrings}
            onFiltersChange={setFilters}
            onSearchChange={setSearch}
            onSortChange={handleSortChange}
            reversed={reversed}
            search={search}
            showMorphology={showMorphology}
            sort={sort}
          />
        )}

        {mergeNotice && (
          <CatalogMergeNotice
            localizedStrings={localizedStrings}
            notice={mergeNotice}
            onDismiss={() => setMergeNotice(undefined)}
          />
        )}

        {!readOnly && keptCount > 0 && (
          <CatalogSelectionBar
            actionsDisabled={!selection}
            allChecked={checkedIds.size === keptCount}
            count={checkedIds.size}
            localizedStrings={localizedStrings}
            onCheckAll={setAllChecked}
            onClearGloss={handleClearGlossChecked}
            onMerge={mergeChecked}
            onDelete={handleDeleteChecked}
            usageCount={checkedUsageCount}
          />
        )}

        {strandedDraft && (
          <CatalogStrandedDraftNotice
            localizedStrings={localizedStrings}
            notice={strandedDraft}
            onDismiss={() => setStrandedDraft(undefined)}
          />
        )}

        {isAwaitingText && (
          <TextReadingStatus
            idPrefix="analysis-catalog-text"
            localizedStrings={localizedStrings}
            status={readStatus}
          />
        )}

        {!view && !retry && !isAwaitingText && (
          <p
            className="tw:flex tw:items-center tw:gap-2 tw:px-3 tw:py-2 tw:text-sm tw:text-muted-foreground"
            data-testid="analysis-catalog-loading"
            role="status"
          >
            <Spinner className="tw:size-4" />
            {localizedStrings['%interlinearizer_analysisCatalog_loading%']}
          </p>
        )}

        {retry && !isAwaitingText && (
          <RetryableErrorView
            className="tw:px-3 tw:py-2"
            message={localizedStrings['%interlinearizer_analysisCatalog_loadFailed%']}
            onRetry={retry}
            retryLabel={localizedStrings['%interlinearizer_analysisCatalog_retry%']}
          />
        )}

        {view &&
          !isAwaitingText &&
          (keptCount === 0 ? (
            // Two ways to have nothing to list, and they call for different answers: a draft that has
            // recorded nothing yet, and a query that kept none of what it did. Telling a reader the
            // draft is empty when they have merely mistyped would send them looking for lost work.
            <EmptyState
              className="tw:px-3 tw:py-2"
              id="analysis-catalog-empty"
              message={
                rowCount === 0
                  ? localizedStrings['%interlinearizer_analysisCatalog_empty%']
                  : localizedStrings['%interlinearizer_analysisCatalog_noMatches%']
              }
            />
          ) : (
            <SidePanelSplit
              detail={
                selectedRow && (
                  <>
                    {retryPick && (
                      <RetryableErrorView
                        className="tw:px-3 tw:py-2"
                        message={
                          localizedStrings['%interlinearizer_analysisCatalog_pickLoadFailed%']
                        }
                        onRetry={retryPick}
                        retryLabel={localizedStrings['%interlinearizer_analysisCatalog_retry%']}
                      />
                    )}
                    <CatalogRowDetail
                      key={selectedRow.analysisId}
                      analysisLanguage={analysisLanguage}
                      breakdownDraft={breakdownDrafts.get(selectedRow.analysisId)?.text}
                      currentBook={currentBook}
                      currentBookName={currentBookName}
                      glossRetry={glossRetry}
                      liveSurfaceText={liveSurfaceText}
                      localizedStrings={localizedStrings}
                      onAdoptMorphemeSenseGloss={handleAdoptMorphemeSenseGloss}
                      onAdoptSenseGloss={handleAdoptSenseGloss}
                      onLinkSense={handleLinkSense}
                      onUnlinkSense={handleUnlinkSense}
                      onBreakdownDraftChange={handleBreakdownDraftChange}
                      // No discard prompt follows: the delete confirmation already covers the
                      // analysis's unsaved breakdown.
                      onDeleteRequest={deleteAnalysis}
                      onGlossCommit={handleGlossCommit}
                      onLinkMorphemeSense={handleLinkMorphemeSense}
                      onMergeRequest={selectedRow.hasHomograph ? handleMergeRequest : undefined}
                      onMorphemeGlossCommit={handleMorphemeGlossCommit}
                      onMorphemesCommit={handleMorphemesCommit}
                      onMorphemesConfirm={handleMorphemesConfirm}
                      onStaleDiscard={handleStaleDiscard}
                      onStaleReapply={handleStaleReapply}
                      onStaleSelect={handleStaleSelect}
                      onUnlinkMorphemeSense={handleUnlinkMorphemeSense}
                      onUsageSelect={handleUsageSelect}
                      row={selectedRow}
                      showMorphology={showMorphology}
                      sourceLanguageTag={sourceLanguageTag}
                    />
                  </>
                )
              }
              idPrefix={SPLIT_ID_PREFIX}
              listShare={splitShare}
              onListShareChange={onSplitShareChange}
              list={
                <CatalogList
                  hasChecks={!readOnly}
                  currentBookName={currentBookName}
                  localizedStrings={localizedStrings}
                  onSort={handleColumnSort}
                  reversed={reversed}
                  scrollRef={scrollRef}
                  sentinelRef={sentinelRef}
                  sort={sort}
                  usageCountInBookLabel={usageCountInBookLabel}
                  usageSortsDisabled={Boolean(filters.zeroUsages)}
                >
                  {view?.rows.slice(0, windowCount).map((row) => (
                    <CatalogRowView
                      key={row.analysisId}
                      analysisLanguage={analysisLanguage}
                      detailId={DETAIL_ID}
                      isChecked={checkedIds.has(row.analysisId)}
                      isNotInText={row.isNotInText}
                      isSelected={row.analysisId === selectedRow?.analysisId}
                      localizedStrings={localizedStrings}
                      onCheckedChange={readOnly ? undefined : setChecked}
                      onSelect={pick}
                      revealRequest={
                        row.analysisId === rowToReveal?.analysisId ? rowToReveal : undefined
                      }
                      row={row}
                    />
                  ))}
                </CatalogList>
              }
              resizeLabel={localizedStrings['%interlinearizer_analysisCatalog_detailResize%']}
            />
          ))}

        {/*
          Both modals are mounted against what they still have to act on rather than against the id
          alone, so a listing that turns over beneath one — an edit made in the view beside the
          panel — closes it instead of leaving it acting on a record that is no longer there. The
          merge panel stays mounted behind the draft ask it raises, holding the arrangement and the
          edits the reader made so that declining the ask returns to them.
        */}
        {openMerge && (
          <CatalogMergeModal
            analysisLanguage={analysisLanguage}
            showMorphology={showMorphology}
            candidates={openMerge.candidates}
            initialSurvivorId={openMerge.openedFrom.analysisId}
            localizedStrings={localizedStrings}
            initialMergedIds={openMerge.mergedIds}
            onCancel={() => setMergeRequest(undefined)}
            onConfirm={handleMergeConfirm}
            sourceLanguageTag={sourceLanguageTag}
            surfaceText={openMerge.openedFrom.surfaceText}
          />
        )}

        {/*
          Both asks are mounted on the draft still standing as well as on the ask itself, so saving
          or canceling it from the row beneath takes the question away rather than leaving the
          reader answering about work that is no longer unsaved.
        */}
        {confirmingClose && hasUnsavedEdits && (
          <CatalogCloseModal
            localizedStrings={localizedStrings}
            onCancel={() => setConfirmingClose(false)}
            onConfirm={onClose}
          />
        )}

        {discardGate.asking && rowHasUnsavedBreakdown(discardGate.asking.analysisId) && (
          <CatalogCloseModal
            action={discardGate.asking.action}
            localizedStrings={localizedStrings}
            onCancel={discardGate.cancel}
            onConfirm={discardGate.confirm}
          />
        )}
      </div>
    </TooltipProvider>
  );
}
