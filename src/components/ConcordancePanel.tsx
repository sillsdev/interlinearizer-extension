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
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react';
import { useAnalysisLanguage } from './AnalysisStore';
import ConcordanceDetail, { CONCORDANCE_DETAIL_STRING_KEYS } from './ConcordanceDetail';
import ConcordanceQueryControls, {
  CONCORDANCE_QUERY_STRING_KEYS,
} from './ConcordanceQueryControls';
import ConcordanceRowView, { CONCORDANCE_ROW_STRING_KEYS } from './ConcordanceRowView';
import { useInterlinearNav, useReaderSegmentIndex } from './InterlinearNavContext';
import SortableColumnHeader, { columnSortDirection } from './SortableColumnHeader';
import SidePanelSplit, { sidePanelDetailId } from './SidePanelSplit';
import SidePanelTabs, { SIDE_PANEL_TAB_STRING_KEYS } from './SidePanelTabs';
import TextReadingStatus, { TEXT_READING_STRING_KEYS } from './TextReadingStatus';
import {
  useConcordanceRowOf,
  useConcordanceSections,
  useConcordanceView,
  useRetryTextRead,
  useTextReadStatus,
} from '../cache/concordanceHooks';
import useFetchedRowWindow from '../hooks/useFetchedRowWindow';
import type { ConcordanceRowSummary } from '../services/sessionConcordanceHandlers';
import {
  scopeAround,
  scopeReference,
  sectionAt,
  sectionNumbers,
  type ConcordanceFilters,
  type ConcordanceOccurrence,
  type ConcordanceScope,
  type ConcordanceScopeKind,
  type ConcordanceSearch,
  type ConcordanceSearchField,
  type ConcordanceSort,
} from '../utils/concordance';
import { normalizeSurfaceForm } from '../utils/analysis-identity';
import { runVerses } from '../utils/page-failures';
import { perfMark, perfMeasure } from '../utils/perf-marks';
import { foldSearchQuery } from '../utils/search-fold';
import type { OutlineSegment } from '../types/segment-pages';

/**
 * Localized string keys the panel needs, the rows' among them so the list resolves once rather than
 * once per form.
 */
export const CONCORDANCE_PANEL_STRING_KEYS = [
  '%interlinearizer_concordance_close%',
  '%interlinearizer_concordance_empty%',
  '%interlinearizer_concordance_filteredEmpty%',
  '%interlinearizer_concordance_searchEmpty%',
  '%interlinearizer_concordance_loadFailed%',
  '%interlinearizer_concordance_pickLoadFailed%',
  '%interlinearizer_concordance_booksRead%',
  '%interlinearizer_concordance_unreadBooks%',
  '%interlinearizer_concordance_retry%',
  '%interlinearizer_concordance_occurrenceCountInScope%',
  '%interlinearizer_concordance_detailResize%',
  '%interlinearizer_concordance_table%',
  '%interlinearizer_concordance_column_status%',
  '%interlinearizer_concordance_column_word%',
  '%interlinearizer_concordance_column_inScope%',
  '%interlinearizer_concordance_column_count%',
  '%interlinearizer_concordance_column_total%',
  ...SIDE_PANEL_TAB_STRING_KEYS,
  ...CONCORDANCE_ROW_STRING_KEYS,
  ...CONCORDANCE_DETAIL_STRING_KEYS,
  ...CONCORDANCE_QUERY_STRING_KEYS,
  ...TEXT_READING_STRING_KEYS,
] as const satisfies `%${string}%`[];

/** How many rows are asked of the host before the list has been scrolled. */
export const INITIAL_FETCH_COUNT = 40;

/** Prefixes the ids of the split between the list and the detail. */
const SPLIT_ID_PREFIX = 'concordance';

/** The DOM id of the detail pane, which each row controls. */
const DETAIL_ID = sidePanelDetailId(SPLIT_ID_PREFIX);

/** What {@link ConcordancePanel} lets its owner do through a ref. */
export type ConcordancePanelHandle = Readonly<{
  /**
   * Searches the forms for `surfaceText`, clearing the filters so nothing else hides its form, and
   * picks that form.
   */
  searchFor: (surfaceText: string) => void;
}>;

/** Props for {@link ConcordancePanel}. */
type ConcordancePanelProps = Readonly<{
  /** Receives the panel's handle, for requests made from outside the panel. */
  ref?: Ref<ConcordancePanelHandle>;
  /** The reference in view, which every scope but the whole text is taken around. */
  currentRef: Readonly<{ book: string; chapterNum: number; verseNum: number }>;
  /**
   * The outline of the book in view, which the segment and section scopes are found in; absent
   * until loaded.
   */
  outline: readonly OutlineSegment[] | undefined;
  /** BCP 47 tag of the source text, so forms render as their own language. */
  sourceLanguageTag: string;
  /** Dismisses the side panel. */
  onClose: () => void;
  /** Switches the side panel to the analysis catalog. */
  onShowCatalog: () => void;
  /** The percentage of the panel's split that the list takes whenever a detail appears below it. */
  splitShare: number;
  /**
   * Receives the list's percentage of the panel's split whenever the split changes while a detail
   * shows.
   */
  onSplitShareChange: (splitShare: number) => void;
  /** Resolved localizations covering at least {@link CONCORDANCE_PANEL_STRING_KEYS}. */
  localizedStrings: LanguageStrings;
}>;

type SectionScope = Extract<ConcordanceScope, Readonly<{ kind: 'section' }>>;

/**
 * The concordance: every word form within a part of the source text around the reference in view,
 * with how often it occurs and how much of it is analyzed there. Below the list sit the picked
 * form's occurrences in that part, or the first form's until one is picked, each in its verse.
 *
 * Sits beside the interlinear view rather than over it, so a jump to an occurrence can move the
 * view while the list the jump came from stays on screen.
 */
export default function ConcordancePanel({
  ref,
  currentRef,
  outline,
  sourceLanguageTag,
  onClose,
  onShowCatalog,
  splitShare,
  onSplitShareChange,
  localizedStrings,
}: ConcordancePanelProps) {
  useLayoutEffect(() => perfMark('concordance-start'), []);
  const readStatus = useTextReadStatus(true);
  const analysisLanguage = useAnalysisLanguage();

  /** How the rows are ordered. Most frequent first by default. */
  const [chosenSort, setSort] = useState<ConcordanceSort>('occurrenceCount');

  /** Whether the rows are in reverse of the order that `sort` sets. */
  const [reversed, setReversed] = useState(false);

  /** How much of the text the rows cover. The current book by default. */
  const [scopeKind, setScopeKind] = useState<ConcordanceScopeKind>('book');
  const isWholeText = scopeKind === 'text';

  // Over the whole text, the scope's count is the total, so its sort is the total's.
  const sort =
    isWholeText && chosenSort === 'occurrenceCountInScope' ? 'occurrenceCount' : chosenSort;

  /** Orders the rows by a key, in that key's own direction. */
  const handleSortChange = useCallback((key: ConcordanceSort) => {
    setSort(key);
    setReversed(false);
  }, []);

  /**
   * Orders the rows by a column's key, or reverses the rows when they are already ordered by that
   * key.
   */
  const handleColumnSort = useCallback(
    (column: ConcordanceSort) => {
      if (column === sort) setReversed((wasReversed) => !wasReversed);
      else handleSortChange(column);
    },
    [sort, handleSortChange],
  );

  /** What narrows the rows. Held only while the panel is mounted, as the sort is. */
  const [filters, setFilters] = useState<ConcordanceFilters>({});

  /** The query the search box holds, verbatim. Held only while the panel is mounted. */
  const [searchText, setSearchText] = useState('');

  /** What the query is matched against. */
  const [searchField, setSearchField] = useState<ConcordanceSearchField>('surfaceForm');

  const search = useMemo(
    (): ConcordanceSearch | undefined =>
      foldSearchQuery(searchText) ? { text: searchText, field: searchField } : undefined,
    [searchText, searchField],
  );

  const { book, chapterNum, verseNum } = currentRef;

  const segmentIndex = useReaderSegmentIndex(outline, currentRef);
  const outlineSections = useMemo(() => outline && sectionNumbers(outline), [outline]);
  // Without the reader's outline segment, the host takes the first segment of the verse in view,
  // and the section holding that verse.
  const segmentId = outline?.[segmentIndex]?.id ?? `${book} ${chapterNum}:${verseNum}`;
  const readerSection = outlineSections?.[segmentIndex];
  const sectionScope = useMemo(
    (): SectionScope => ({
      kind: 'section',
      book,
      chapter: chapterNum,
      verse: verseNum,
      ...(readerSection !== undefined && { section: readerSection }),
    }),
    [book, chapterNum, verseNum, readerSection],
  );
  const scope = useMemo((): ConcordanceScope => {
    if (scopeKind === 'section') return sectionScope;
    if (scopeKind === 'segment') return { kind: 'segment', book, segment: segmentId };
    return scopeAround(scopeKind, book, chapterNum, verseNum);
  }, [scopeKind, sectionScope, segmentId, book, chapterNum, verseNum]);
  const order = useMemo(() => ({ sort, reversed, scope }), [sort, reversed, scope]);

  // Asked for as many rows as the window mounts, so the window can grow past what has arrived.
  const [fetchCount, setFetchCount] = useState(INITIAL_FETCH_COUNT);
  const view = useConcordanceView(order, search, filters, fetchCount);
  const hasRows = Boolean(view);
  // Times the wait from opening the panel to its first page, including any wait for the whole-text
  // read.
  useLayoutEffect(() => {
    if (hasRows) perfMeasure('concordance-entries', 'concordance-start');
  }, [hasRows]);
  const total = view?.total ?? 0;

  const sections = useConcordanceSections(book);
  /**
   * The range of a section scope's section; `undefined` until the host has sent the sections, and
   * for a section that the book's sections lack.
   */
  const sectionOf = useCallback(
    (of: SectionScope) =>
      sections?.length ? sections[of.section ?? sectionAt(sections, of)] : undefined,
    [sections],
  );
  const section = sectionOf(sectionScope);

  /**
   * Names the part of the text that `of` covers. A section scope names the section, so that a move
   * between two verses of one section keeps the rows, the scroll and the pick.
   */
  const keyOfScope = useCallback(
    (of: ConcordanceScope) =>
      of.kind === 'section'
        ? `section ${of.book} ${JSON.stringify(sectionOf(of))}`
        : JSON.stringify(of),
    [sectionOf],
  );
  const scopeKey = keyOfScope(scope);

  /** The form the reader picked to show below the list, or `undefined` before any pick. */
  const [selectedForm, setSelectedForm] = useState<string | undefined>(undefined);

  /** The picked form's row, to bring into view once rather than each time it remounts. */
  const [rowToReveal, setRowToReveal] = useState<Readonly<{ form: string }> | undefined>(undefined);

  const sentPick =
    selectedForm === undefined ? undefined : view?.rows.find((row) => row.form === selectedForm);

  /**
   * The lookup of the picked form's row while the rows fetched lack it, as they can after a re-sort
   * or a move of the scope, and while the row waits to be revealed.
   */
  const pickLookup = useConcordanceRowOf(
    sentPick && !rowToReveal ? undefined : selectedForm,
    order,
    search,
    filters,
    rowToReveal?.form === selectedForm,
  );
  const revealedRowIndex =
    rowToReveal && rowToReveal.form === selectedForm ? pickLookup.index : undefined;

  /** What the row window starts over on. */
  const listing = useMemo(
    () => ({ sort, reversed, scopeKey, search, filters }),
    [sort, reversed, scopeKey, search, filters],
  );
  const { windowCount, scrollRef, sentinelRef } = useFetchedRowWindow({
    total,
    arrived: view?.rows.length ?? 0,
    fetchCount,
    setFetchCount,
    initialFetchCount: INITIAL_FETCH_COUNT,
    step: INITIAL_FETCH_COUNT,
    listing,
    mustMount: revealedRowIndex,
    retry: view?.retry,
  });
  const windowRows = useMemo(() => view?.rows.slice(0, windowCount) ?? [], [view, windowCount]);

  // The reveal request holds until the window mounts the row where the lookup placed it in the
  // current listing, which a later scope or search may have changed. A pick of another form drops
  // the request.
  useEffect(() => {
    if (!rowToReveal) return;
    if (
      rowToReveal.form !== selectedForm ||
      (revealedRowIndex !== undefined && windowRows[revealedRowIndex]?.form === rowToReveal.form)
    )
      setRowToReveal(undefined);
  }, [rowToReveal, selectedForm, revealedRowIndex, windowRows]);

  /**
   * The reference each scope covers around the one in view. A section is named by its verse until
   * the host has said which verses the section spans. A segment is named by its verse until the
   * outline holds it.
   */
  const scopeReferences = useMemo(() => {
    const verseReference = `${book} ${chapterNum}:${verseNum}`;
    const around = (kind: Exclude<ConcordanceScopeKind, 'segment' | 'text'>) =>
      scopeReference(scopeAround(kind, book, chapterNum, verseNum), section) ?? verseReference;
    return {
      segment:
        outline && segmentIndex !== -1
          ? `${book} ${runVerses(outline, { start: segmentIndex, end: segmentIndex + 1 })}`
          : verseReference,
      section: around('section'),
      chapter: around('chapter'),
      book: around('book'),
    };
  }, [book, chapterNum, verseNum, section, outline, segmentIndex]);
  const scopeLabel = isWholeText ? '' : scopeReferences[scopeKind];

  /** Label of the column of each row's count within the scope. */
  const occurrenceCountInScopeLabel = useMemo(
    () =>
      formatReplacementString(
        localizedStrings['%interlinearizer_concordance_occurrenceCountInScope%'],
        { scope: scopeLabel },
      ),
    [scopeLabel, localizedStrings],
  );

  const { navigate, requestFocusToken } = useInterlinearNav();

  useImperativeHandle(
    ref,
    () => ({
      searchFor: (surfaceText: string) => {
        const form = normalizeSurfaceForm(surfaceText);
        setSearchText(surfaceText);
        setSearchField('surfaceForm');
        setFilters({});
        setSelectedForm(form);
        setRowToReveal({ form });
      },
    }),
    [],
  );

  // A ref rather than state, so that each refetch's new row objects cost no extra render.
  const shownRowRef = useRef<ConcordanceRowSummary | undefined>(undefined);
  const shownRow = shownRowRef.current;

  /**
   * The row whose occurrences show below the list: the one picked, wherever it ranks, or the first
   * row while none is picked, or while the picked one falls outside the scope or the filters. While
   * the picked row is looked up, and once its lookup fails, the picked row shown before stays. The
   * first row never becomes the pick, so a picked form that an edit to the text removes is picked
   * again if it returns.
   */
  const selectedRow =
    sentPick ??
    pickLookup.row ??
    (!pickLookup.isAbsent && shownRow && shownRow.form === selectedForm ? shownRow : undefined) ??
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
  const formCount = view?.formCount ?? 0;
  // The failed books may hold words, so an empty text then means the read failed.
  if (!view || (formCount === 0 && failedBookIds.length > 0)) {
    body = (
      <TextReadingStatus
        idPrefix="concordance"
        localizedStrings={localizedStrings}
        status={readStatus}
      />
    );
  } else if (view.retry && keyOfScope(view.scope) !== scopeKey) {
    // Rows kept from another scope would read as this scope's counts, so only the retry shows.
    body = undefined;
  } else if (formCount === 0) {
    body = (
      <EmptyState
        className="tw:px-3 tw:py-2"
        id="concordance-empty"
        message={localizedStrings['%interlinearizer_concordance_empty%']}
      />
    );
  } else if (total === 0) {
    body = (
      <EmptyState
        className="tw:px-3 tw:py-2"
        id="concordance-filtered-empty"
        message={
          localizedStrings[
            search
              ? '%interlinearizer_concordance_searchEmpty%'
              : '%interlinearizer_concordance_filteredEmpty%'
          ]
        }
      />
    );
  } else {
    body = (
      <SidePanelSplit
        detail={
          selectedRow && (
            <>
              {pickLookup.retry && (
                <RetryableErrorView
                  className="tw:px-3 tw:py-2"
                  message={localizedStrings['%interlinearizer_concordance_pickLoadFailed%']}
                  onRetry={pickLookup.retry}
                  retryLabel={localizedStrings['%interlinearizer_concordance_retry%']}
                />
              )}
              <ConcordanceDetail
                key={`${selectedRow.form} ${scopeKey}`}
                analysisLanguage={analysisLanguage}
                localizedStrings={localizedStrings}
                onOccurrenceSelect={handleOccurrenceSelect}
                row={selectedRow}
                scope={scope}
                scopeLabel={scopeLabel}
                sourceLanguageTag={sourceLanguageTag}
              />
            </>
          )
        }
        idPrefix={SPLIT_ID_PREFIX}
        listShare={splitShare}
        onListShareChange={onSplitShareChange}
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
                  {!isWholeText && (
                    <SortableColumnHeader
                      className="tw:w-28"
                      data-testid="concordance-sort-column-occurrenceCountInScope"
                      direction={columnSortDirection(
                        'occurrenceCountInScope',
                        sort,
                        'descending',
                        reversed,
                      )}
                      label={occurrenceCountInScopeLabel}
                      numeric
                      onSort={() => handleColumnSort('occurrenceCountInScope')}
                    >
                      {formatReplacementString(
                        localizedStrings['%interlinearizer_concordance_column_inScope%'],
                        { scope: scopeLabel },
                      )}
                    </SortableColumnHeader>
                  )}
                  <SortableColumnHeader
                    className="tw:w-24"
                    data-testid="concordance-sort-column-occurrenceCount"
                    direction={columnSortDirection('occurrenceCount', sort, 'descending', reversed)}
                    numeric
                    onSort={() => handleColumnSort('occurrenceCount')}
                  >
                    {
                      localizedStrings[
                        isWholeText
                          ? '%interlinearizer_concordance_column_count%'
                          : '%interlinearizer_concordance_column_total%'
                      ]
                    }
                  </SortableColumnHeader>
                </TableRow>
              </TableHeader>
              <TableBody>
                {windowRows.map((row, index) => (
                  <ConcordanceRowView
                    key={row.form}
                    isSelected={row.form === selectedRow?.form}
                    localizedStrings={localizedStrings}
                    onSelect={setSelectedForm}
                    detailId={DETAIL_ID}
                    revealRequest={
                      index === revealedRowIndex && row.form === rowToReveal?.form
                        ? rowToReveal
                        : undefined
                    }
                    row={row}
                    showsTotal={!isWholeText}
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
        <ConcordanceQueryControls
          filters={filters}
          localizedStrings={localizedStrings}
          onFiltersChange={setFilters}
          onScopeKindChange={setScopeKind}
          onSearchChange={setSearchText}
          onSearchFieldChange={setSearchField}
          onSortChange={handleSortChange}
          reversed={reversed}
          scopeKind={scopeKind}
          scopeReferences={scopeReferences}
          search={searchText}
          searchField={searchField}
          sort={sort}
        />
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
