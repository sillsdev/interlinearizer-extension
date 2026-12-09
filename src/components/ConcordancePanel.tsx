import { X } from 'lucide-react';
import {
  Button,
  EmptyState,
  RetryableErrorView,
  Table,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
  TooltipProvider,
} from 'platform-bible-react';
import { formatReplacementString, type LanguageStrings } from 'platform-bible-utils';
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAnalysisLanguage } from './AnalysisStore';
import ConcordanceDetail, { CONCORDANCE_DETAIL_STRING_KEYS } from './ConcordanceDetail';
import ConcordanceRowView, { CONCORDANCE_ROW_STRING_KEYS } from './ConcordanceRowView';
import { useInterlinearNav } from './InterlinearNavContext';
import SortableColumnHeader, { columnSortDirection } from './SortableColumnHeader';
import SidePanelSplit, { sidePanelDetailId } from './SidePanelSplit';
import SidePanelTabs, { SIDE_PANEL_TAB_STRING_KEYS } from './SidePanelTabs';
import TextReadingStatus, { TEXT_READING_STRING_KEYS } from './TextReadingStatus';
import {
  useConcordanceRowOf,
  useConcordanceView,
  useRetryTextRead,
  useTextReadStatus,
} from '../cache/concordanceHooks';
import useFetchedRowWindow from '../hooks/useFetchedRowWindow';
import type { ConcordanceRowSummary } from '../services/sessionConcordanceHandlers';
import type { ConcordanceOccurrence, ConcordanceSort } from '../utils/concordance';
import { perfMark, perfMeasure } from '../utils/perf-marks';

/**
 * Localized string keys the panel needs, the rows' among them so the list resolves once rather than
 * once per form.
 */
export const CONCORDANCE_PANEL_STRING_KEYS = [
  '%interlinearizer_concordance_close%',
  '%interlinearizer_concordance_empty%',
  '%interlinearizer_concordance_loadFailed%',
  '%interlinearizer_concordance_booksRead%',
  '%interlinearizer_concordance_unreadBooks%',
  '%interlinearizer_concordance_retry%',
  '%interlinearizer_concordance_occurrenceCountInBook%',
  '%interlinearizer_concordance_detailResize%',
  '%interlinearizer_concordance_table%',
  '%interlinearizer_concordance_column_status%',
  '%interlinearizer_concordance_column_word%',
  '%interlinearizer_concordance_column_inBook%',
  '%interlinearizer_concordance_column_total%',
  ...SIDE_PANEL_TAB_STRING_KEYS,
  ...CONCORDANCE_ROW_STRING_KEYS,
  ...CONCORDANCE_DETAIL_STRING_KEYS,
  ...TEXT_READING_STRING_KEYS,
] as const satisfies `%${string}%`[];

/** How many rows are asked of the host before the list has been scrolled. */
const INITIAL_FETCH_COUNT = 40;

/** Prefixes the ids of the split between the list and the detail. */
const SPLIT_ID_PREFIX = 'concordance';

/** The DOM id of the detail pane, which each row controls. */
const DETAIL_ID = sidePanelDetailId(SPLIT_ID_PREFIX);

/** Props for {@link ConcordancePanel}. */
type ConcordancePanelProps = Readonly<{
  /** Book code each row's per-book occurrence count is taken in. */
  currentBook: string;
  /** BCP 47 tag of the source text, so forms render as their own language. */
  sourceLanguageTag: string;
  /** Dismisses the side panel. */
  onClose: () => void;
  /** Switches the side panel to the analysis catalog. */
  onShowCatalog: () => void;
  /** Resolved localizations covering at least {@link CONCORDANCE_PANEL_STRING_KEYS}. */
  localizedStrings: LanguageStrings;
  /** What the current book is called where the rows name it in prose. */
  currentBookName: string;
}>;

/**
 * The concordance: every word form of the source text, with how often it occurs and how much of it
 * is analyzed. Below the list sit the occurrences of the picked form, or of the first form until
 * one is picked, each in its verse.
 *
 * Sits beside the interlinear view rather than over it, so a jump to an occurrence can move the
 * view while the list the jump came from stays on screen.
 */
export default function ConcordancePanel({
  currentBook,
  sourceLanguageTag,
  onClose,
  onShowCatalog,
  localizedStrings,
  currentBookName,
}: ConcordancePanelProps) {
  useLayoutEffect(() => perfMark('concordance-start'), []);
  const readStatus = useTextReadStatus(true);
  const analysisLanguage = useAnalysisLanguage();

  /** How the rows are ordered. Most frequent first by default. */
  const [sort, setSort] = useState<ConcordanceSort>('occurrenceCount');

  /** Whether the rows are in reverse of the order that `sort` sets. */
  const [reversed, setReversed] = useState(false);

  /**
   * Orders the rows by a column's key, or reverses the rows when they are already ordered by that
   * key.
   */
  const handleColumnSort = useCallback(
    (column: ConcordanceSort) => {
      if (column === sort) setReversed((wasReversed) => !wasReversed);
      else {
        setSort(column);
        setReversed(false);
      }
    },
    [sort],
  );

  const order = useMemo(() => ({ sort, reversed, currentBook }), [sort, reversed, currentBook]);

  const orderBook = sort === 'occurrenceCountInBook' ? currentBook : undefined;
  /**
   * What the row window starts over on. The book counts only under the per-book sort, so that
   * moving to another book under any other sort keeps the rows, the scroll and the pick.
   */
  const listing = useMemo(() => ({ sort, reversed, orderBook }), [sort, reversed, orderBook]);

  // Asked for as many rows as the window mounts, so the window can grow past what has arrived.
  const [fetchCount, setFetchCount] = useState(INITIAL_FETCH_COUNT);
  const view = useConcordanceView(order, fetchCount);
  const hasRows = Boolean(view);
  // Times the wait from opening the panel to its first page, including any wait for the whole-text
  // read.
  useLayoutEffect(() => {
    if (hasRows) perfMeasure('concordance-entries', 'concordance-start');
  }, [hasRows]);
  const total = view?.total ?? 0;
  const { windowCount, scrollRef, sentinelRef } = useFetchedRowWindow({
    total,
    arrived: view?.rows.length ?? 0,
    fetchCount,
    setFetchCount,
    initialFetchCount: INITIAL_FETCH_COUNT,
    step: INITIAL_FETCH_COUNT,
    listing,
    retry: view?.retry,
  });
  const windowRows = useMemo(() => view?.rows.slice(0, windowCount) ?? [], [view, windowCount]);

  /** Label of the column of each row's per-book occurrence count. */
  const occurrenceCountInBookLabel = useMemo(
    () =>
      formatReplacementString(
        localizedStrings['%interlinearizer_concordance_occurrenceCountInBook%'],
        { book: currentBookName },
      ),
    [currentBookName, localizedStrings],
  );

  const { navigate, requestFocusToken } = useInterlinearNav();

  /** The form the reader picked to show below the list, or `undefined` before any pick. */
  const [selectedForm, setSelectedForm] = useState<string | undefined>(undefined);

  const sentPick =
    selectedForm === undefined ? undefined : view?.rows.find((row) => row.form === selectedForm);

  /**
   * The lookup of the picked form's row while the rows fetched lack it, because a move to another
   * book under the per-book sort can rank the row past them.
   */
  const unsentPick = useConcordanceRowOf(sentPick ? undefined : selectedForm, currentBook);

  // A ref rather than state, so that each refetch's new row objects cost no extra render.
  const shownRowRef = useRef<ConcordanceRowSummary | undefined>(undefined);
  const shownRow = shownRowRef.current;

  /**
   * The row whose occurrences show below the list: the one picked, wherever it ranks, or the first
   * row while none is picked or the text no longer holds the picked one. While the picked row is
   * looked up, the picked row shown before stays. The first row never becomes the pick, so a picked
   * form that an edit to the text removes is picked again if it returns.
   */
  const selectedRow =
    sentPick ??
    unsentPick.row ??
    (!unsentPick.isAbsent && shownRow && shownRow.form === selectedForm ? shownRow : undefined) ??
    view?.rows[0];
  shownRowRef.current = selectedRow;

  /**
   * Moves the interlinear view to an occurrence: the verse it sits in, then the token itself. The
   * focus request goes first, so it is already waiting when a jump into another book lands there.
   */
  const handleOccurrenceSelect = useCallback(
    (occurrence: ConcordanceOccurrence) => {
      requestFocusToken(occurrence.tokenRef);
      navigate({
        book: occurrence.book,
        chapterNum: occurrence.chapter,
        verseNum: occurrence.verse,
      });
    },
    [navigate, requestFocusToken],
  );

  const retryTextRead = useRetryTextRead();

  const failedBookIds =
    readStatus === undefined || readStatus === 'error' ? [] : readStatus.failedBookIds;

  let body: ReactNode;
  // The failed books may hold words, so an empty list then means the read failed.
  if (!view || (total === 0 && failedBookIds.length > 0)) {
    body = (
      <TextReadingStatus
        idPrefix="concordance"
        localizedStrings={localizedStrings}
        status={readStatus}
      />
    );
  } else if (total === 0) {
    body = (
      <EmptyState
        className="tw:px-3 tw:py-2"
        id="concordance-empty"
        message={localizedStrings['%interlinearizer_concordance_empty%']}
      />
    );
  } else {
    body = (
      <SidePanelSplit
        detail={
          selectedRow && (
            <ConcordanceDetail
              key={selectedRow.form}
              analysisLanguage={analysisLanguage}
              currentBookName={currentBookName}
              localizedStrings={localizedStrings}
              onOccurrenceSelect={handleOccurrenceSelect}
              row={selectedRow}
              sourceLanguageTag={sourceLanguageTag}
            />
          )
        }
        idPrefix={SPLIT_ID_PREFIX}
        list={
          <div className="tw:flex-1 tw:min-h-0 tw:overflow-auto" ref={scrollRef}>
            <Table
              aria-label={localizedStrings['%interlinearizer_concordance_table%']}
              className="tw:min-w-[22rem] tw:table-fixed"
              stickyHeader
            >
              <TableHeader stickyHeader>
                <TableRow className="tw:hover:bg-transparent">
                  <TableHead className="tw:h-8 tw:w-8 tw:px-0">
                    <span className="tw:sr-only">
                      {localizedStrings['%interlinearizer_concordance_column_status%']}
                    </span>
                  </TableHead>
                  <SortableColumnHeader
                    data-testid="concordance-sort-column-form"
                    direction={columnSortDirection('form', sort, 'ascending', reversed)}
                    onSort={() => handleColumnSort('form')}
                  >
                    {localizedStrings['%interlinearizer_concordance_column_word%']}
                  </SortableColumnHeader>
                  <SortableColumnHeader
                    className="tw:w-28"
                    data-testid="concordance-sort-column-occurrenceCountInBook"
                    direction={columnSortDirection(
                      'occurrenceCountInBook',
                      sort,
                      'descending',
                      reversed,
                    )}
                    label={occurrenceCountInBookLabel}
                    numeric
                    onSort={() => handleColumnSort('occurrenceCountInBook')}
                  >
                    {formatReplacementString(
                      localizedStrings['%interlinearizer_concordance_column_inBook%'],
                      { book: currentBookName },
                    )}
                  </SortableColumnHeader>
                  <SortableColumnHeader
                    className="tw:w-24"
                    data-testid="concordance-sort-column-occurrenceCount"
                    direction={columnSortDirection('occurrenceCount', sort, 'descending', reversed)}
                    numeric
                    onSort={() => handleColumnSort('occurrenceCount')}
                  >
                    {localizedStrings['%interlinearizer_concordance_column_total%']}
                  </SortableColumnHeader>
                </TableRow>
              </TableHeader>
              <TableBody>
                {windowRows.map((row) => (
                  <ConcordanceRowView
                    key={row.form}
                    isSelected={row.form === selectedRow?.form}
                    localizedStrings={localizedStrings}
                    onSelect={setSelectedForm}
                    detailId={DETAIL_ID}
                    row={row}
                    sourceLanguageTag={sourceLanguageTag}
                  />
                ))}
              </TableBody>
            </Table>
            <div aria-hidden data-testid="concordance-rows-sentinel" ref={sentinelRef} />
          </div>
        }
        resizeLabel={localizedStrings['%interlinearizer_concordance_detailResize%']}
      />
    );
  }

  return (
    // The panel sits beside the interlinear view rather than within it, so its tooltips have no
    // enclosing provider to inherit, and a Tooltip without one throws.
    <TooltipProvider delayDuration={0}>
      <div
        className="tw:flex tw:flex-col tw:flex-1 tw:min-w-0 tw:min-h-0 tw:border-s tw:border-border tw:bg-background"
        data-testid="concordance-panel"
      >
        <div className="tw:flex tw:items-center tw:justify-between tw:gap-2 tw:px-3 tw:py-2 tw:border-b tw:border-border">
          <SidePanelTabs
            active="concordance"
            localizedStrings={localizedStrings}
            onSelect={onShowCatalog}
          />
          <div className="tw:flex tw:items-center">
            <Button
              aria-label={localizedStrings['%interlinearizer_concordance_close%']}
              data-testid="concordance-close"
              onClick={onClose}
              size="icon"
              variant="ghost"
            >
              <X className="tw:size-4" />
            </Button>
          </div>
        </div>
        {view && (
          <div
            className={`tw:border-b tw:border-border tw:px-3 tw:py-2 tw:text-xs ${failedBookIds.length > 0 ? 'tw:bg-accent/50' : 'tw:text-muted-foreground'}`}
            data-testid="concordance-read-summary"
            role="status"
          >
            <p data-testid="concordance-books-read">
              {formatReplacementString(
                localizedStrings['%interlinearizer_concordance_booksRead%'],
                { count: view.bookCount },
              )}
            </p>
            {failedBookIds.length > 0 && (
              <p className="tw:flex tw:items-center tw:gap-2">
                <span data-testid="concordance-unread-books">
                  {formatReplacementString(
                    localizedStrings['%interlinearizer_concordance_unreadBooks%'],
                    { books: failedBookIds.join(', ') },
                  )}
                </span>
                <Button
                  className="tw:h-auto tw:p-0 tw:text-xs"
                  data-testid="concordance-retry"
                  onClick={retryTextRead}
                  size="sm"
                  variant="link"
                >
                  {localizedStrings['%interlinearizer_concordance_retry%']}
                </Button>
              </p>
            )}
          </div>
        )}
        {view?.retry && (
          <RetryableErrorView
            className="tw:px-3 tw:py-2"
            message={localizedStrings['%interlinearizer_concordance_loadFailed%']}
            onRetry={view.retry}
            retryLabel={localizedStrings['%interlinearizer_concordance_retry%']}
          />
        )}
        {body}
      </div>
    </TooltipProvider>
  );
}
