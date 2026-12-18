import type {
  UseWebViewScrollGroupScrRefHook,
  UseWebViewStateHook,
  WebViewProps,
} from '@papi/core';
import papi, { logger } from '@papi/frontend';
import {
  useData,
  useEvaluatedMenu,
  useLocalizedStrings,
  useProjectSetting,
  useSetting,
} from '@papi/frontend/react';
import {
  Button,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  ScrollGroupSelector,
  Spinner,
  TabToolbar,
  UNDO_REDO_BUTTONS_STRING_KEYS,
  UndoRedoButtons,
  useEvent,
} from 'platform-bible-react';
import type { SelectMenuItemHandler } from 'platform-bible-react';
import { Lock, Pencil, X } from 'lucide-react';
import { Canon } from '@sillsdev/scripture';
import {
  formatProjectTitle,
  formatReplacementString,
  getProjectDisplayName,
  isPlatformError,
} from 'platform-bible-utils';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from 'react';
import type { ReactNode } from 'react';
import type { Pt9InterlinearProjectManifest } from 'platform-scripture';
import type { SenseRef } from 'interlinearizer';
import useLatestRef from '../hooks/useLatestRef';
import useUndoRedoKeys from '../hooks/useUndoRedoKeys';
import useReviewJumpKeys from '../hooks/useReviewJumpKeys';
import useSessionProject from '../hooks/useSessionProject';
import { whenSettled } from '../utils/settles';
import type { AnalysisLanguagesChange } from '../types/analysis-languages-change';
import type { EditStep } from '../types/edit-step';
import { formatTemplate } from '../utils/format-template';
import useSkippedVerseWarning, {
  DUPLICATE_VERSES,
  INVALID_VERSES,
} from '../hooks/useSkippedVerseWarning';
import useLexiconLanguageMismatch from '../hooks/useLexiconLanguageMismatch';
import useLexiconRegistry from '../hooks/useLexiconRegistry';
import LexiconLanguageNotice, {
  LEXICON_LANGUAGE_NOTICE_STRING_KEYS,
} from './LexiconLanguageNotice';
import { LexiconSensesProvider } from './LexiconSenses';
import { createSenseCache } from '../utils/sense-cache';
import { multiStringTextByLanguage } from '../utils/multi-string';
import useLostBoundaryDismissal from '../hooks/useLostBoundaryDismissal';
import useOptimisticBooleanSetting from '../hooks/useOptimisticBooleanSetting';
import useProjectBookIds from '../hooks/useProjectBookIds';
import useStaleAnalysisDismissal from '../hooks/useStaleAnalysisDismissal';
import useWritingSystem from '../hooks/useWritingSystem';
import useProjectTextDirection from '../hooks/useProjectTextDirection';
import type { ReviewTarget } from '../types/segment-pages';
import { heldSurfaceText } from '../utils/page-indexes';
import { perfMark, perfTrack } from '../utils/perf-marks';
import { isInterlinearProjectSummary } from '../types/type-guards';
import { isPt9ImportReport, isPt9UnreadableFileList } from '../converters/pt9';
import { toProjectSummary } from '../types/interlinear-project-summary';
import useSubmitGuard from '../hooks/useSubmitGuard';
import useSyncWriteLock from '../hooks/useSyncWriteLock';
import { NO_OP_SEGMENTATION_DISPATCH, type SegmentationDispatch } from './SegmentationStore';
import type { InterlinearProjectSummary } from '../types/interlinear-project-summary';
import Interlinearizer from './Interlinearizer';
import { SessionAnalysisProvider } from './AnalysisStore';
import StaleAnalysesReporter, { type StaleAnalysesReport } from './StaleAnalysesReporter';
import AnalysisCatalogPanel, {
  ANALYSIS_CATALOG_PANEL_STRING_KEYS,
  type AnalysisCatalogPanelHandle,
} from './AnalysisCatalogPanel';
import BookNotInProjectView from './BookNotInProjectView';
import ConcordancePanel, {
  CONCORDANCE_PANEL_STRING_KEYS,
  type ConcordancePanelHandle,
} from './ConcordancePanel';
import type { SidePanelView } from './SidePanelTabs';
import { DEFAULT_LIST_SHARE, type GroupHandleRef, type PanelLayout } from './SidePanelSplit';
import type { OpenWordIn, WordToFind } from './WordContextMenu';
import AnalysisLanguageSelect from './controls/AnalysisLanguageSelect';
import type { PhraseMode } from '../types/phrase-mode';
import ProjectModals, { type ModalState } from './modals/ProjectModals';
import { CopyToEditableModal } from './modals/CopyToEditableModal';
import {
  Pt9ImportModal,
  type LeftOutFiles,
  type Pt9ImportModalPhase,
} from './modals/Pt9ImportModal';
import { Pt9CheckingModal, Pt9ConvertPromptModal } from './modals/Pt9ConvertPromptModal';
import { Pt9ReadOnlyIntroModal } from './modals/Pt9ReadOnlyIntroModal';
import { usePt9ImportProbe } from '../hooks/usePt9ImportAvailability';
import { DiscardChangesModal, type DiscardScope } from './modals/DiscardChangesModal';
import ScriptureNavControls from './controls/ScriptureNavControls';
import {
  InterlinearNavProvider,
  landedSegmentId,
  useInterlinearNav,
  type FadePhase,
} from './InterlinearNavContext';
import { RECENTER_FADE_TRANSITION_STYLE } from './recenter-fade';
import { TextDirectionProvider } from './TextDirectionContext';
import {
  firstVerseNumber,
  segmentContainsVerse,
  toSerializedVerseRef,
  verseOfId,
} from '../utils/verse-ref';
import type { CatalogFilters } from '../utils/analysis-query';
import { nextSegmentAmong } from '../utils/stale-free-translations';
import { resolvedOrEmpty } from '../utils/localized-strings';
import usePanelResizeKeys from '../hooks/usePanelResizeKeys';
import useInterlinearizerWebViewState from '../hooks/useInterlinearizerWebViewState';
import { isPt9TooLargeError } from '../utils/pt9-import-error';
import { readPt9Manifest } from '../utils/pt9-manifest';
import { failureNotice } from '../types/model-version';

/** Host-injected callback to update this WebView's definition (used to toggle the tab title). */
type UpdateWebViewDefinition = WebViewProps['updateWebViewDefinition'];

/**
 * WebView menu holding only the platform defaults. Used both as the `useData` default while the
 * provider's menu is loading and as the fallback when it returns an error.
 */
const DEFAULT_WEB_VIEW_MENU = {
  topMenu: undefined,
  includeDefaults: true,
  contextMenu: undefined,
};

/** Props for {@link BookFadeWrapper}. */
type BookFadeWrapperProps = Readonly<{
  /** How far through a cross-book fade the view is. */
  fadePhase: FadePhase;
  /** The interlinear view, or the placeholder standing in for it. */
  children: ReactNode;
}>;

/**
 * The cross-book curtain: the column holding whatever the view is showing of the book, dimmed while
 * a jump to another book is in flight.
 *
 * @returns An element carrying `data-testid="book-fade-wrapper"`.
 */
function BookFadeWrapper({ fadePhase, children }: BookFadeWrapperProps) {
  return (
    <div
      data-testid="book-fade-wrapper"
      className="tw:flex tw:flex-col tw:flex-1 tw:min-w-0 tw:min-h-0 tw:transition-opacity"
      // The fade-out must hide content instantly (zero-duration), not transition to 0: the old book
      // is swapped for the Loading… placeholder in the same commit the curtain drops, so a gradual
      // descent would only let a fast-loading new book ghost in at partial opacity, then dim and
      // rise again. The rise (`in` → `idle`) keeps the shared recenter timing.
      style={{
        opacity: fadePhase === 'out' ? 0 : 1,
        ...RECENTER_FADE_TRANSITION_STYLE,
        ...(fadePhase === 'out' ? { transitionDuration: '0ms' } : undefined),
      }}
    >
      {children}
    </div>
  );
}

/** Opacity the view holds while a view-option change is rendering, leaving the text legible. */
const PENDING_VIEW_OPACITY = 0.45;

/**
 * How long the pending dim takes to appear and clear, in milliseconds. Much shorter than the
 * recenter fade: a dim marking a wait the reader is already feeling cannot itself ramp slowly.
 */
const PENDING_DIM_MS = 120;

/** Props for {@link PendingViewWrapper}. */
type PendingViewWrapperProps = Readonly<{
  /** Whether a view-option change is still rendering. */
  isPending: boolean;
  /** The interlinear view. */
  children: ReactNode;
}>;

/**
 * Dims the view while a view-option change renders, so a toggle that takes a moment to apply reads
 * as work in progress rather than as a click that missed.
 *
 * @returns An element carrying `data-testid="pending-view-wrapper"`.
 */
function PendingViewWrapper({ isPending, children }: PendingViewWrapperProps) {
  return (
    <div
      data-testid="pending-view-wrapper"
      className="tw:flex tw:flex-col tw:flex-1 tw:min-w-0 tw:min-h-0 tw:transition-opacity"
      style={{
        opacity: isPending ? PENDING_VIEW_OPACITY : 1,
        transitionDuration: `${PENDING_DIM_MS}ms`,
      }}
    >
      {children}
    </div>
  );
}

function dismissUndoNotification(id: string | number): void {
  papi.notifications
    .dismiss(id)
    .catch((e) => logger.error('Interlinearizer: failed to dismiss an undo notification', e));
}

/**
 * How long an announcement waits for a book's name in the interface language before naming it in
 * English.
 */
export const BOOK_NAME_TIMEOUT_MS = 2_000;

/**
 * The book's name in the interface language, or its English name where the platform has none or
 * gives none within {@link BOOK_NAME_TIMEOUT_MS}.
 */
async function getBookName(book: string): Promise<string> {
  const key: `%${string}%` = `%LocalizedId.${book}%`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve(key), BOOK_NAME_TIMEOUT_MS);
  });
  try {
    const resolved = await Promise.race([
      papi.localization.getLocalizedString({ localizeKey: key }),
      timeout,
    ]);
    return resolved !== key ? resolved : Canon.bookIdToEnglishName(book);
  } finally {
    clearTimeout(timer);
  }
}

/** Scroll groups that {@link ScrollGroupSelector} offers; `undefined` means unlinked. */
const AVAILABLE_SCROLL_GROUPS = [undefined, 0, 1, 2, 3, 4];

/**
 * Names of the context keys that the View menu's Options items read, each published under the
 * WebView's id.
 */
const VIEW_OPTION_CONTEXT_KEYS = [
  'viewOptionsLoaded',
  'continuousScroll',
  'showMorphology',
  'showFreeTranslation',
] as const;

/** Glyph appended to the tab title while the draft has unsaved changes. */
const UNSAVED_TAB_MARKER = ' ●';

/** Identifies the interlinear view within the side-panel group, in a {@link PanelLayout} and the DOM. */
const VIEW_PANEL_ID = 'interlinearView';

/** Identifies the side panel within its group, in a {@link PanelLayout} and the DOM. */
const SIDE_PANEL_ID = 'sidePanel';

/** Holds one side-panel list, keeping an inactive one mounted with its scroll position intact. */
function SidePanelSlot({
  isActive,
  view,
  children,
}: Readonly<{ isActive: boolean; view: SidePanelView; children: ReactNode }>) {
  return (
    <div
      // Hidden by visibility, not display, because a list under `display: none` loses its scroll.
      className={
        isActive
          ? 'tw:flex tw:min-h-0 tw:flex-1 tw:flex-col'
          : 'tw:invisible tw:absolute tw:inset-0 tw:flex tw:flex-col'
      }
      data-testid={`side-panel-slot-${view}`}
      inert={!isActive}
    >
      {children}
    </div>
  );
}

/**
 * How much of the container the interlinear view keeps whatever the side panel is resized to. The
 * panel sits beside the text rather than over it, so a container too narrow for both narrows the
 * side panel rather than pushing the text off the screen.
 */
const MIN_VIEW_WIDTH = '240px';

/** Narrowest the side panel may be resized to, below which its rows' counts stop fitting. */
const MIN_SIDE_PANEL_WIDTH = '220px';

/** Widest the side panel may be resized to, past which no gloss needs the room. */
const MAX_SIDE_PANEL_WIDTH = '800px';

/**
 * How the side-panel group is laid out before the user has ever resized it: enough of the container
 * for a gloss to be read beside the text without crowding it.
 */
const DEFAULT_SIDE_PANEL_LAYOUT: PanelLayout = { [VIEW_PANEL_ID]: 75, [SIDE_PANEL_ID]: 25 };

/** How long a notification offering to undo an edit stays up. */
export const UNDO_NOTIFICATION_DURATION_MS = 30_000;

/**
 * Localized string keys the loader and its side panel show. The side panel's keys are among them so
 * that switching between its lists never waits on a lookup. Hoisted to module scope so the
 * reference passed to `useLocalizedStrings` is stable across renders; a fresh array literal each
 * render makes the PAPI hook re-fetch and re-set state every render.
 */
const STRING_KEYS = [
  ...UNDO_REDO_BUTTONS_STRING_KEYS,
  '%interlinearizer_undone_catalogEdit%',
  '%interlinearizer_redone_catalogEdit%',
  '%interlinearizer_undone_catalogLinkSense%',
  '%interlinearizer_redone_catalogLinkSense%',
  '%interlinearizer_undone_catalogUnlinkSense%',
  '%interlinearizer_redone_catalogUnlinkSense%',
  '%interlinearizer_undone_catalogAdoptGloss%',
  '%interlinearizer_redone_catalogAdoptGloss%',
  '%interlinearizer_undone_catalogMerge%',
  '%interlinearizer_redone_catalogMerge%',
  '%interlinearizer_undone_catalogDelete%',
  '%interlinearizer_redone_catalogDelete%',
  '%interlinearizer_undone_catalogDeleteUnused%',
  '%interlinearizer_redone_catalogDeleteUnused%',
  '%interlinearizer_undone_catalogDeleteChecked%',
  '%interlinearizer_redone_catalogDeleteChecked%',
  '%interlinearizer_undone_catalogClearGlossChecked%',
  '%interlinearizer_redone_catalogClearGlossChecked%',
  '%interlinearizer_undone_discardBook%',
  '%interlinearizer_redone_discardBook%',
  '%interlinearizer_undone_discardAll%',
  '%interlinearizer_redone_discardAll%',
  '%interlinearizer_undone_changeAnalysisLanguages%',
  '%interlinearizer_redone_changeAnalysisLanguages%',
  '%interlinearizer_undone_retagGlosses%',
  '%interlinearizer_redone_retagGlosses%',
  '%interlinearizer_undone_deleteLanguageText%',
  '%interlinearizer_redone_deleteLanguageText%',
  '%interlinearizer_error_load_book_heading%',
  '%interlinearizer_error_open_heading%',
  '%interlinearizer_loading%',
  '%interlinearizer_loading_storeMove%',
  '%interlinearizer_error_storeMoveStalled%',
  '%interlinearizer_error_projectUnavailable%',
  '%interlinearizer_error_newer_model_version%',
  '%interlinearizer_sidePanel_resize%',
  '%interlinearizer_readonly_chip%',
  '%interlinearizer_banner_pt9Import%',
  '%interlinearizer_banner_sync%',
  '%interlinearizer_banner_copy%',
  '%interlinearizer_banner_syncLocked%',
  '%interlinearizer_segmentation_lostBoundaries%',
  '%interlinearizer_segmentation_lostBoundaries_one%',
  '%interlinearizer_segmentation_lostBoundaries_dismiss%',
  '%interlinearizer_staleNotice_glossesAndFreeTranslations%',
  '%interlinearizer_staleNotice_glosses%',
  '%interlinearizer_staleNotice_freeTranslations%',
  '%interlinearizer_staleNotice_phrases%',
  '%interlinearizer_staleNotice_reviewGlosses%',
  '%interlinearizer_staleNotice_nextFreeTranslation%',
  '%interlinearizer_staleNotice_dismiss%',
  '%interlinearizer_status_saving%',
  '%interlinearizer_tabTitle%',
  ...ANALYSIS_CATALOG_PANEL_STRING_KEYS,
  ...CONCORDANCE_PANEL_STRING_KEYS,
  ...LEXICON_LANGUAGE_NOTICE_STRING_KEYS,
] as const satisfies `%${string}%`[];

/** Shared so a draft yet to load keeps one language list identity across renders. */
const NO_LANGUAGES: readonly string[] = [];

/** The full-width strip every banner above the view area shares. */
const BANNER_STRIP_CLASS =
  'tw:flex tw:items-center tw:gap-2 tw:border-b tw:border-border tw:bg-muted/40 tw:px-3 tw:py-1.5';

/**
 * How long the first-open data probe may stay unanswered before the checking dialog shows. A fast
 * answer - which every project without Paratext 9 data gives - never shows one.
 */
const PT9_CHECKING_DELAY_MS = 400;

/** Key the draft's display-language choice is stored under; project ids never take this form. */
const DRAFT_LANGUAGE_KEY = 'draft';

/** The phrase mode a read-only view is always in, shared so its identity stays stable. */
const VIEW_PHRASE_MODE: PhraseMode = { kind: 'view' };

/** The provenance an import project carries; the open-import path requires it present. */
type Pt9ImportProvenance = NonNullable<InterlinearProjectSummary['pt9Import']>;

/**
 * The probe's path-to-hash map, in the shape a stored import records. Every file counts, including
 * one too large to retrieve: a change to it is still a change to the source, and an import that
 * ignored it would keep reporting itself current while the source had moved on.
 */
function manifestFileHashes(manifest: Pt9InterlinearProjectManifest): Record<string, string> {
  return Object.fromEntries(
    Object.entries(manifest.files).map(([path, info]) => [path, info.hash]),
  );
}

/** The summary an import reply carries, or `undefined` when it carries none or a malformed one. */
function parseImportedSummary(reply: unknown): InterlinearProjectSummary | undefined {
  const summary =
    /* v8 ignore next -- the host's import reply is always an object, carrying a summary on import */
    reply && typeof reply === 'object' && 'summary' in reply ? reply.summary : undefined;
  /* v8 ignore next -- the host only sends well-formed summaries */
  return isInterlinearProjectSummary(summary) ? toProjectSummary(summary) : undefined;
}

/** The files that an import reply names as left out; a missing or malformed list reads as `[]`. */
function parseLeftOutFiles(reply: unknown): LeftOutFiles {
  /* v8 ignore next -- the host's import reply is always an object */
  if (!reply || typeof reply !== 'object') return { filesTooLarge: [], filesNeverLoaded: [] };
  const tooLarge = 'filesTooLargeToRead' in reply ? reply.filesTooLargeToRead : undefined;
  const neverLoaded = 'filesPt9NeverLoads' in reply ? reply.filesPt9NeverLoads : undefined;
  return {
    filesTooLarge: isPt9UnreadableFileList(tooLarge) ? tooLarge : [],
    filesNeverLoaded:
      Array.isArray(neverLoaded) && neverLoaded.every((path) => typeof path === 'string')
        ? neverLoaded
        : [],
  };
}

/** Whether two path-to-hash maps are identical: the same keys, with the same hash under each. */
function fileHashesEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  const aKeys = Object.keys(a);
  return aKeys.length === Object.keys(b).length && aKeys.every((key) => a[key] === b[key]);
}

/** The segment pages shown while the session opens. */
const OPENING_PAGES = { pages: undefined, isLoading: true, error: undefined };

/**
 * Root component for the Interlinearizer WebView. Mounts the {@link InterlinearNavProvider} so the
 * loader and the whole {@link Interlinearizer} subtree read and write navigation through one source
 * of truth; the loading and rendering happen inside that provider.
 */
export default function InterlinearizerLoader({
  projectId,
  webViewId,
  useWebViewScrollGroupScrRef,
  useWebViewState,
  updateWebViewDefinition,
}: Readonly<{
  /** PAPI project ID passed from the host. */
  projectId: string;
  webViewId: string;
  /** Host-injected hook exposing the shared scroll-group scripture reference and its setter. */
  useWebViewScrollGroupScrRef: UseWebViewScrollGroupScrRefHook;
  /** Host-injected hook for reading and writing typed WebView-scoped state. */
  useWebViewState: UseWebViewStateHook;
  /** Used to toggle the tab's unsaved-changes title marker. */
  updateWebViewDefinition: UpdateWebViewDefinition;
}>) {
  return (
    <InterlinearNavProvider useWebViewScrollGroupScrRef={useWebViewScrollGroupScrRef}>
      <InterlinearizerLoaderInner
        projectId={projectId}
        webViewId={webViewId}
        useWebViewState={useWebViewState}
        updateWebViewDefinition={updateWebViewDefinition}
      />
    </InterlinearNavProvider>
  );
}

/**
 * Loads the open book's outline and segment pages from the session on the draft or the Paratext 9
 * import being viewed, along with settings. Renders error and loading states, or delegates to
 * {@link Interlinearizer} when data is ready. Reads the scripture reference and scroll-group linkage
 * from {@link useInterlinearNav} rather than calling the host hook directly.
 *
 * Owns the modal state for project creation, selection, and metadata, and routes top-menu commands
 * to the matching modal. Persists the active interlinear project in the WebView's state.
 */
function InterlinearizerLoaderInner({
  projectId,
  webViewId,
  useWebViewState,
  updateWebViewDefinition,
}: Readonly<{
  /** PAPI project ID passed from the host. */
  projectId: string;
  webViewId: string;
  /** Host-injected hook for reading and writing typed WebView-scoped state. */
  useWebViewState: UseWebViewStateHook;
  /** Used to toggle the tab's unsaved-changes title marker. */
  updateWebViewDefinition: UpdateWebViewDefinition;
}>) {
  const {
    scrRef,
    navigate,
    scrollGroupId,
    setScrollGroupId,
    fadePhase,
    cancelFade,
    requestFocusToken,
    cancelFocusRequest,
    requestRecenter,
    publishedFocus,
    jumpLandings,
  } = useInterlinearNav();
  const [localizedStrings, stringsLoading] = useLocalizedStrings(STRING_KEYS);

  /**
   * The current book's name key, asked for separately from {@link STRING_KEYS} so that changing book
   * re-resolves this alone rather than every string the loader shows.
   */
  const bookNameKeys = useMemo(
    () => [`%LocalizedId.${scrRef.book}%`] as const satisfies `%${string}%`[],
    [scrRef.book],
  );
  const [localizedBookName] = useLocalizedStrings(bookNameKeys);

  /** The current book's name in the interface language where the platform has one, else in English. */
  const currentBookName = useMemo(() => {
    const [bookKey] = bookNameKeys;
    const resolved = localizedBookName[bookKey];
    // An unresolved key comes back as itself.
    return resolved && resolved !== bookKey ? resolved : Canon.bookIdToEnglishName(scrRef.book);
  }, [localizedBookName, bookNameKeys, scrRef.book]);

  const [interfaceLanguages] = useSetting('platform.interfaceLanguage', ['und']);
  /* v8 ignore next 3 -- useSetting never returns PlatformError for this key in practice */
  const platformLanguage = isPlatformError(interfaceLanguages)
    ? 'und'
    : interfaceLanguages[0] || 'und';
  /* v8 ignore next -- useSetting never returns PlatformError for this key in practice */
  const interfaceLocales = isPlatformError(interfaceLanguages) ? undefined : interfaceLanguages;

  /**
   * Persisted snapshot of the active interlinear project, which survives tab restores. A new tab on
   * the same source opens on the same project. The project modals write the same `'activeProject'`
   * key as projects are opened, created, or edited. Read here to gate the project-specific menu
   * items and to route Save to the active project (Save As when none); written here to fold the
   * refreshed `updatedAt` from a successful save back into the snapshot.
   */
  const [activeProject, setActiveProject, resetActiveProject] = useInterlinearizerWebViewState(
    useWebViewState,
    'activeProject',
    undefined,
  );

  /**
   * First-open flag written by the open command when this source has convertible Paratext 9
   * interlinear data and no interlinearizer state stored yet. Cleared when the user answers the
   * offer either way, so a tab restore never re-asks a question that was already answered.
   */
  const [offerPt9Import, setOfferPt9Import] = useInterlinearizerWebViewState(
    useWebViewState,
    'offerPt9Import',
    false,
  );

  // What the convertible-data probe knows; the offer waits for `available`. The flag alone only
  // says the source has no interlinearizer state yet, which is true of every brand-new project.
  const offerProbe = usePt9ImportProbe(projectId, offerPt9Import);

  /**
   * Whether the probe is still unanswered {@link PT9_CHECKING_DELAY_MS} after it started, so the
   * fast answer every ordinary project gets never flashes a dialog. The checking dialog also waits
   * for the source's short name.
   */
  const [showPt9Checking, setShowPt9Checking] = useState(false);
  useEffect(() => {
    if (!offerPt9Import || offerProbe !== 'pending') {
      setShowPt9Checking(false);
      return undefined;
    }
    const timer = setTimeout(() => setShowPt9Checking(true), PT9_CHECKING_DELAY_MS);
    return () => clearTimeout(timer);
  }, [offerPt9Import, offerProbe]);

  useLayoutEffect(() => perfMark('book-change', { book: scrRef.book }), [scrRef.book]);

  const writingSystem = useWritingSystem(projectId);
  const textDirection = useProjectTextDirection(projectId);
  const { bookIds: projectBookIds, isLoading: isProjectBookIdsLoading } =
    useProjectBookIds(projectId);
  const isBookMissing = !!projectBookIds && !projectBookIds.includes(scrRef.book);

  /**
   * The source project the platform could not find, once its lookup has failed.
   *
   * Core's project data and setting hooks only log a failed lookup. They go on reporting themselves
   * loading, so the view needs its own lookup to stop waiting. The lookup retries during platform
   * startup. A false "unavailable" is therefore unlikely, though a very slow start can still cause
   * one.
   */
  const [unavailableProjectId, setUnavailableProjectId] = useState<string>();
  useEffect(() => {
    let isCurrent = true;
    (async () => {
      try {
        await papi.projectLookup.getMetadataForProject(projectId);
      } catch (e) {
        logger.warn(`Interlinearizer: source project ${projectId} is not available`, e);
        /* v8 ignore next -- a tab keeps its project, so only an unmount makes the lookup stale */
        if (isCurrent) setUnavailableProjectId(projectId);
      }
    })();
    return () => {
      isCurrent = false;
    };
  }, [projectId]);
  // On a draft, edits land in the session's draft, which Save or Save As copies into a project. On
  // the C# store, edits land in the active project itself.
  const {
    isDraftLoading,
    isDraftNewer,
    openError,
    moveProgress,
    moveStalled,
    draft,
    draftVersion,
    dirty,
    onCSharpStore,
    projectsOpenOnCSharpStore,
    loadFromProject,
    newDraft,
    getDraftSnapshot,
    isSaving,
    commitDraft,
    discardBook,
    discardAll,
    changeAnalysisLanguages,
    countLanguageText,
    detachFromProject,
    canUndo,
    canRedo,
    undo,
    redo,
    getHistoryRevision,
    subscribeToHistoryRevisions,
    session,
  } = useSessionProject(projectId, {
    saveTargetId: activeProject?.pt9Import ? undefined : activeProject?.id,
    importProjectId: activeProject?.pt9Import ? activeProject.id : undefined,
    importVersion: activeProject?.pt9Import ? activeProject.updatedAt : undefined,
    bookId: isBookMissing ? undefined : scrRef.book,
    scrRef,
    onProjectMissing: resetActiveProject,
  });

  /**
   * Whether the active project is a Paratext 9 import, which renders read-only: the view is fed
   * from the stored analysis rather than the draft, and every editing affordance stays away.
   */
  const isImportView = activeProject?.pt9Import !== undefined;

  /** Whether Send/Receive blocks edits on the source. The draft renders read-only meanwhile. */
  const isSyncLocked = useSyncWriteLock(projectId);

  /** Whether the view refuses edits: an import is the view, or Send/Receive blocks edits. */
  const editsBlocked = isImportView || isSyncLocked;

  /** Analysis languages of whichever analysis is the view: the import's or the draft's. */
  const viewLanguages =
    (isImportView ? activeProject?.analysisLanguages : draft?.analysisLanguages) ?? [];

  /**
   * The analysis language picked per viewed analysis, keyed by import id or
   * {@link DRAFT_LANGUAGE_KEY}.
   */
  const [chosenLanguages, setChosenLanguages] = useWebViewState<Record<string, string>>(
    'analysisLanguageChoices',
    {},
  );
  const languageKey = isImportView && activeProject ? activeProject.id : DRAFT_LANGUAGE_KEY;
  const chosenLanguage = chosenLanguages[languageKey];

  /**
   * BCP 47 tag glosses are read and written in: the chosen language while the view still lists it,
   * else the first listed, else the platform UI language for a brand-new source.
   */
  const analysisLanguage =
    chosenLanguage !== undefined && viewLanguages.includes(chosenLanguage)
      ? chosenLanguage
      : (viewLanguages[0] ?? platformLanguage);

  const setSessionLanguage = session?.setAnalysisLanguage;
  useEffect(() => setSessionLanguage?.(analysisLanguage), [setSessionLanguage, analysisLanguage]);

  const handleAnalysisLanguageChange = useCallback(
    (tag: string) => setChosenLanguages({ ...chosenLanguages, [languageKey]: tag }),
    [chosenLanguages, languageKey, setChosenLanguages],
  );

  /**
   * Gives the draft new analysis languages, moving or deleting any text the change names. After a
   * move, the draft is shown in the language the text moved to; otherwise in the one the change
   * asks to show, if any.
   */
  const changeDraftAnalysisLanguages = useCallback(
    async (change: AnalysisLanguagesChange) => {
      const outcome = await changeAnalysisLanguages(change);
      const shown = change.retag?.to ?? change.show?.to;
      if (shown !== undefined)
        setChosenLanguages({ ...chosenLanguages, [DRAFT_LANGUAGE_KEY]: shown });
      return outcome;
    },
    [changeAnalysisLanguages, chosenLanguages, setChosenLanguages],
  );

  /** Whether the session that holds the import on screen has yet to open. */
  const isImportLoading = isImportView && !session;

  // Whether any gloss input currently holds uncommitted text. Gloss writes are deferred to blur, so
  // the persisted `dirty` flag does not flip until then; tracking in-progress edits here lets the
  // unsaved indicator light up the moment the user starts typing.
  const [pendingEdits, setPendingEdits] = useState(false);

  // Reflect the draft's unsaved-changes state in the tab title, since PAPI has no native dirty
  // indicator. The marker shows for both committed changes (`dirty`) and in-progress typing
  // (`pendingEdits`). A session on the C# store saves each edit as it is made, so its tab
  // shows no marker.
  const hasUnsavedChanges = !onCSharpStore && (dirty || pendingEdits);

  const [sourceShortNameSetting, , , isSourceShortNameLoading] = useProjectSetting(
    projectId,
    'platform.name',
    '',
  );
  const sourceShortName = getProjectDisplayName(projectId, sourceShortNameSetting);
  const tabTitleFormat = resolvedOrEmpty(localizedStrings['%interlinearizer_tabTitle%']);
  // Undefined until both inputs resolve, leaving the provider's title in place meanwhile.
  const tabTitle =
    isSourceShortNameLoading || !tabTitleFormat
      ? undefined
      : formatProjectTitle(tabTitleFormat, projectId, sourceShortNameSetting);

  useEffect(() => {
    if (tabTitle === undefined) return;
    updateWebViewDefinition({
      title: hasUnsavedChanges ? `${tabTitle}${UNSAVED_TAB_MARKER}` : tabTitle,
    });
  }, [hasUnsavedChanges, tabTitle, updateWebViewDefinition]);

  const {
    isLoading: isContinuousScrollLoading,
    onChange: handleContinuousScrollChange,
    value: continuousScroll,
  } = useOptimisticBooleanSetting(projectId, 'interlinearizer.continuousScroll', false);

  const {
    isLoading: isShowMorphologyLoading,
    onChange: handleShowMorphologyChange,
    value: showMorphology,
  } = useOptimisticBooleanSetting(projectId, 'interlinearizer.showMorphology', true);

  const hasFreeTranslations = session?.hasFreeTranslations ?? false;

  const {
    isLoading: isShowFreeTranslationLoading,
    onChange: handleShowFreeTranslationChange,
    value: showFreeTranslation,
  } = useOptimisticBooleanSetting(
    projectId,
    'interlinearizer.showFreeTranslation',
    hasFreeTranslations,
  );

  const lexiconRegistry = useLexiconRegistry(projectId);
  const { openChooser: openLexiconChooser } = lexiconRegistry;
  const lexiconSenses = useMemo(
    () => createSenseCache(lexiconRegistry.resolveSense),
    [lexiconRegistry],
  );

  const draftLanguages = draft?.analysisLanguages ?? NO_LANGUAGES;
  const {
    lexiconLanguages,
    unsharedLanguages: unsharedLexiconLanguages,
    onDismiss: handleDismissLexiconLanguages,
  } = useLexiconLanguageMismatch(lexiconRegistry, draftLanguages, useWebViewState);

  /**
   * Adds the lexicon's analysis languages to the draft as one undoable step, and shows the draft in
   * the lexicon's first, so lexicon glosses match the language the view glosses in. A failure is
   * logged, and the reader is told.
   */
  const addLexiconLanguages = useCallback(async () => {
    try {
      await changeDraftAnalysisLanguages({
        analysisLanguages: [...draftLanguages, ...unsharedLexiconLanguages],
        show: { from: analysisLanguage, to: unsharedLexiconLanguages[0] },
      });
    } catch (e) {
      logger.error("Interlinearizer: failed to add the lexicon's analysis languages", e);
      await papi.notifications
        .send({ message: '%interlinearizer_error_changeAnalysisLanguages%', severity: 'error' })
        .catch(() => {});
    }
  }, [analysisLanguage, changeDraftAnalysisLanguages, draftLanguages, unsharedLexiconLanguages]);

  // The view's own copy of the morpheme-box setting, applied in a transition so the switch — which
  // reads the setting directly — paints without waiting on the chip re-render it triggers.
  const [viewShowMorphology, setViewShowMorphology] = useState(showMorphology);
  const [isMorphologyPending, startMorphologyTransition] = useTransition();
  useEffect(() => {
    if (viewShowMorphology === showMorphology) return;
    startMorphologyTransition(() => setViewShowMorphology(showMorphology));
  }, [showMorphology, viewShowMorphology]);

  // Bundle the display toggles into one stable object. Memoizing on the primitive values keeps the
  // reference identical across the loader's frequent re-renders, so the `memo()` wrapping
  // `SegmentView` can shallow-compare it away when no toggle actually changed.
  const viewOptions = useMemo(
    () => ({ showMorphology: viewShowMorphology, showFreeTranslation }),
    [viewShowMorphology, showFreeTranslation],
  );

  const { pages, isLoading: isPagesLoading, error: pagesError } = session?.pages ?? OPENING_PAGES;
  const client = session?.client;

  useSkippedVerseWarning(projectId, pages?.bookRef, pages?.duplicateVerseIds, DUPLICATE_VERSES);
  useSkippedVerseWarning(projectId, pages?.bookRef, pages?.invalidVerseIds, INVALID_VERSES);

  /**
   * The source project once it has supplied a book or its book list, either of which proves that
   * the project exists.
   */
  const [confirmedProjectId, setConfirmedProjectId] = useState<string>();
  useEffect(() => {
    if (pages || projectBookIds) setConfirmedProjectId(projectId);
  }, [pages, projectBookIds, projectId]);
  // That proof outranks the lookup, whatever made the lookup fail. A later book that fails to load
  // does not undo it.
  const isProjectUnavailable =
    unavailableProjectId === projectId &&
    !pages &&
    !projectBookIds &&
    confirmedProjectId !== projectId;

  /** Reads the loaded book's current text for a ref, `undefined` for one whose page has not loaded. */
  const liveSurfaceText = useCallback(
    (tokenRef: string) => pages && heldSurfaceText(pages, tokenRef),
    [pages],
  );

  const { undismissedLostBoundaries, onDismiss: handleDismissLostBoundaries } =
    useLostBoundaryDismissal({ pages, draftVersion, isImportView, useWebViewState });

  /** The loaded book's stale analyses, as the draft's store last reported them. */
  const [staleReport, setStaleReport] = useState<StaleAnalysesReport>();

  const {
    glossCount: staleGlossCount,
    phraseCount: stalePhraseCount,
    freeTranslationCount: staleFreeTranslationCount,
    freeTranslationSegmentIds: staleFreeTranslationSegmentIds,
    onDismiss: handleDismissStaleAnalyses,
  } = useStaleAnalysisDismissal({ report: staleReport, draftVersion, useWebViewState });

  /** The book's merged-away verse starts, by the word token that keys each one's boundary slot. */
  const formerBoundaries = useMemo<ReadonlyMap<string, string>>(
    () => new Map(Object.entries(pages?.boundaries.formerBoundaries ?? {})),
    [pages],
  );

  /** The book's verse starts that no merge can remove. */
  const unmergeableStarts = useMemo(
    () => pages && new Set(pages.boundaries.unmergeableStarts),
    [pages],
  );

  /**
   * Boundary-editing operations exposed through the segmentation context: the session's own, inert
   * while an import is the view, Send/Receive blocks edits, or the session has yet to open.
   */
  const segmentationDispatch = useMemo<SegmentationDispatch>(
    // An import is read-only, so a boundary edit reached from it has nowhere legitimate to land: the
    // controls are absent there, and this keeps any that slips through from reaching the draft.
    () => (editsBlocked || !session ? NO_OP_SEGMENTATION_DISPATCH : session.boundaries),
    [editsBlocked, session],
  );

  // The active reference handed to the interlinearizer. The host emits `verseNum: 0` both for a
  // chapter's verse-0 superscription (which has its own segment) and for a plain whole-chapter
  // selection (which does not). Verse 0 is kept when the loaded book has a verse-0 segment or opening
  // heading for that chapter. Otherwise it falls forward to the chapter's earliest verse start. A
  // reference contained in any segment's verse range passes through unchanged. Any other reference
  // that no segment contains (the host's next-verse over-shooting the chapter's end) resolves to the
  // nearest preceding verse start in the same chapter. Both fall-backs leave the reference unchanged
  // when the chapter has no verse starts.
  const activeScrRef = useMemo(() => {
    if (!pages) return scrRef;
    const { outline } = pages;
    if (outline.some((segment) => segmentContainsVerse(segment, scrRef))) return scrRef;
    const isVerseZero = scrRef.verseNum === 0;
    // Search the verse starts themselves rather than each segment's `startRef`: a cross-chapter
    // segment (e.g. one starting at 4:20 but covering through 5:3) has `startRef.chapter === 4`, so
    // filtering by `startRef` would miss it when resolving an over-shoot within chapter 5. Each verse
    // start carries its own chapter, so `vs.chapter` finds the nearest preceding verse regardless of
    // where the segment's boundary falls.
    let resolvedVerse: number | undefined;
    outline.forEach((segment) => {
      if (segment.startRef.book !== scrRef.book) return;
      segment.verseStarts.forEach((vs) => {
        if (vs.chapter !== scrRef.chapterNum) return;
        const verse = firstVerseNumber(vs.number);
        if (verse === undefined || (!isVerseZero && verse > scrRef.verseNum)) return;
        if (
          resolvedVerse === undefined ||
          (isVerseZero ? verse < resolvedVerse : verse > resolvedVerse)
        )
          resolvedVerse = verse;
      });
    });
    return resolvedVerse !== undefined ? { ...scrRef, verseNum: resolvedVerse } : scrRef;
  }, [scrRef, pages]);

  const loadError = pagesError;
  const hasError =
    isProjectUnavailable ||
    isBookMissing ||
    !!loadError ||
    isDraftNewer ||
    !!openError ||
    moveStalled;
  const isSettingLoading =
    isContinuousScrollLoading || isShowMorphologyLoading || isShowFreeTranslationLoading;
  // True during a cross-book swap: the live `scrRef` already names the new book but the held pages are
  // still the previous book's (the new outline hasn't arrived yet). Treating this window as loading
  // swaps the old view for the Loading… curtain immediately, so nothing of either book shows until
  // the new one has mounted and fades in.
  const isCrossBookSwap = !!pages && scrRef.book !== pages.bookRef;
  const showLoading = isDraftLoading || isSettingLoading || isCrossBookSwap || isPagesLoading;
  const isLoaded = !hasError && !showLoading && !!pages;
  // An import's free-translation default waits on its analysis, so the view options do too.
  const viewOptionsLoaded = isLoaded && !isImportLoading;

  // The Options submenu ticks each option from these keys. It shows only once the options have
  // loaded.
  useEffect(() => {
    const keys: Record<(typeof VIEW_OPTION_CONTEXT_KEYS)[number], boolean> = {
      viewOptionsLoaded,
      continuousScroll,
      showMorphology,
      showFreeTranslation,
    };
    Object.entries(keys).forEach(([name, value]) =>
      papi.contextKeys.set(`interlinearizer.webView.${webViewId}.${name}`, value),
    );
  }, [webViewId, viewOptionsLoaded, continuousScroll, showMorphology, showFreeTranslation]);
  useEffect(
    () => () => {
      VIEW_OPTION_CONTEXT_KEYS.forEach((name) =>
        papi.contextKeys.remove(`interlinearizer.webView.${webViewId}.${name}`),
      );
    },
    [webViewId],
  );

  // Abort any in-flight cross-book fade when the new book fails to load, so the error is revealed
  // rather than left hidden behind a curtain that will never receive a settle.
  useEffect(() => {
    if (hasError) cancelFade();
  }, [hasError, cancelFade]);

  /**
   * Which list the side panel is showing, if it is open at all. Tab-scoped rather than a project
   * setting, since it is how the tab is laid out, not something the project holds.
   */
  const [sidePanel, setSidePanel] = useWebViewState<SidePanelView | 'closed'>(
    'sidePanel',
    'closed',
  );

  /**
   * How the interlinear view and the side panel beside it divide the room between them, tab-scoped
   * for the same reason the side panel's open state is.
   */
  const [sidePanelLayout, setSidePanelLayout] = useWebViewState<PanelLayout>(
    'sidePanelLayout',
    DEFAULT_SIDE_PANEL_LAYOUT,
  );

  /** The percentage of the analysis catalog's height that its list holds above a row's detail. */
  const [catalogSplitShare, setCatalogSplitShare] = useWebViewState<number>(
    'catalogSplitShare',
    DEFAULT_LIST_SHARE,
  );

  /** The percentage of the concordance's height that its list holds above a form's detail. */
  const [concordanceSplitShare, setConcordanceSplitShare] = useWebViewState<number>(
    'concordanceSplitShare',
    DEFAULT_LIST_SHARE,
  );

  const [modal, setModal] = useState<ModalState>('none');

  /**
   * The modal on screen, for an async handler that must not act on a dialog the user has left.
   * Assigned during render rather than from an effect so a promise resolving in the same tick as
   * the dismissal still sees the move.
   */
  const modalRef = useLatestRef(modal);

  /** Whether the discard-changes dialog (book / whole-draft scope picker) is open. */
  const [discardChangesModalOpen, setDiscardChangesModalOpen] = useState(false);

  const [phraseMode, setPhraseMode] = useState<PhraseMode>(VIEW_PHRASE_MODE);

  // Reset phraseMode whenever the draft is replaced wholesale (New / Open / Discard), and whenever
  // the view crosses between the draft and an import, so stale edit/confirm-unlink state is never
  // passed to the newly mounted Interlinearizer. An import opens without touching the draft or its
  // version, and a mode carried into that read-only view renders its edit-target affordances.
  // Crossing into the import is all this covers; the render below pins the import view's mode
  // outright, since a mode set from inside that view has no crossing to reset it.
  useEffect(() => {
    setPhraseMode(VIEW_PHRASE_MODE);
  }, [draftVersion, isImportView]);

  /**
   * The mounted catalog's handle. A menu switch away from the catalog sends a focused gloss through
   * it, as the catalog's own tab does. An undo or redo of a catalog edit uses it to take the reader
   * to its row, and a stale-gloss review uses it to narrow the listing.
   */
  // eslint-disable-next-line no-null/no-null -- React clears an object ref to null on unmount
  const catalogPanelRef = useRef<AnalysisCatalogPanelHandle>(null);
  // eslint-disable-next-line no-null/no-null -- React clears an object ref to null on unmount
  const concordancePanelRef = useRef<ConcordancePanelHandle>(null);
  const announcementsRef = useRef(Promise.resolve());

  /**
   * Runs an undo or redo, unless the view is not showing the draft, Send/Receive blocks edits, or a
   * dialog or editor open over it describes the draft as it stood when it opened. A dialog that
   * shows the draft as it is now allows the move.
   *
   * @returns Whether the move ran.
   */
  const moveThroughHistory = useCallback(
    (move: () => void) => {
      if (
        editsBlocked ||
        isDraftLoading ||
        document.querySelector(
          '[data-slot="dialog-content"]:not([data-allows-undo]), [data-blocks-undo]',
        )
      )
        return false;
      move();
      return true;
    },
    [editsBlocked, isDraftLoading],
  );

  const sidePanelRef = useLatestRef(sidePanel);
  /**
   * Shows the reader a step just undone or redone. A step made at one place takes them there and
   * focuses its token; any other step is announced. A catalog step also scrolls the catalog, when
   * it is the side panel's view, to the row that the move leaves. A phrase being edited or unlinked
   * that the move removed is let go.
   */
  const afterHistoryMove = useCallback(
    (step: EditStep | undefined, direction: 'undone' | 'redone') => {
      const links = client?.heldAnalysis().phraseAnalysisLinks;
      setPhraseMode((mode) =>
        mode.kind === 'view' || links?.some((link) => link.id === mode.phraseId)
          ? mode
          : VIEW_PHRASE_MODE,
      );
      if (step?.location) {
        requestFocusToken(step.location, 'history');
        navigate(verseOfId(step.location));
      } else if (step?.summary) {
        const { kind, ...replacers } = step.summary;
        const { summary } = step;
        let shown: string | undefined;
        if (summary.kind === 'retagGlosses')
          shown = direction === 'undone' ? summary.from : summary.to;
        else if (summary.kind === 'changeAnalysisLanguages')
          shown = direction === 'undone' ? summary.shownFrom : summary.shownTo;
        if (shown !== undefined)
          setChosenLanguages({ ...chosenLanguages, [DRAFT_LANGUAGE_KEY]: shown });
        if ('analysisId' in replacers) {
          const row = direction === 'undone' ? replacers.analysisId : replacers.survivingAnalysisId;
          if (row && sidePanelRef.current === 'catalog') catalogPanelRef.current?.revealRow(row);
        }
        const template = localizedStrings[`%interlinearizer_${direction}_${kind}%`];
        const announce = async () => {
          const named =
            'book' in replacers
              ? { ...replacers, book: await getBookName(replacers.book) }
              : replacers;
          await papi.notifications.send({
            message: formatTemplate(template, named),
            severity: 'info',
            webViewId,
          });
        };
        // Chained so moves made in quick succession are announced in the order they were made.
        announcementsRef.current = announcementsRef.current
          .then(announce)
          .catch((e) => logger.error('Interlinearizer: failed to announce an undo', e));
      }
    },
    [
      chosenLanguages,
      client,
      localizedStrings,
      navigate,
      requestFocusToken,
      setChosenLanguages,
      sidePanelRef,
      webViewId,
    ],
  );
  const handleUndo = useCallback(
    () => moveThroughHistory(() => whenSettled(undo(), (step) => afterHistoryMove(step, 'undone'))),
    [moveThroughHistory, afterHistoryMove, undo],
  );
  const handleRedo = useCallback(
    () => moveThroughHistory(() => whenSettled(redo(), (step) => afterHistoryMove(step, 'redone'))),
    [moveThroughHistory, afterHistoryMove, redo],
  );
  useUndoRedoKeys({ undo: handleUndo, redo: handleRedo });

  // The notification offering to undo the latest step, held only while that step is the latest.
  const undoToastRef = useRef<
    { id: string | number; revision: number; message: string } | undefined
  >(undefined);
  const isMountedRef = useRef(true);

  const takeDownUndoToast = useCallback(() => {
    const toast = undoToastRef.current;
    if (!toast) return;
    undoToastRef.current = undefined;
    dismissUndoNotification(toast.id);
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    const unsubscribe = subscribeToHistoryRevisions(() => {
      if (undoToastRef.current?.revision !== getHistoryRevision()) takeDownUndoToast();
    });
    return () => {
      isMountedRef.current = false;
      unsubscribe();
      takeDownUndoToast();
    };
  }, [getHistoryRevision, subscribeToHistoryRevisions, takeDownUndoToast]);

  /** Tells the reader what the step just made did, offering to undo it until another step is made. */
  const announceUndoable = useCallback(
    (message: string) => {
      const revision = getHistoryRevision();
      const offer = async () => {
        const id = await papi.notifications.send({
          message,
          severity: 'info',
          clickCommand: 'interlinearizer.undoFromNotification',
          clickCommandLabel: '%interlinearizer_undo%',
          duration: UNDO_NOTIFICATION_DURATION_MS,
          webViewId,
        });
        // A step made, or the view closed, while the notification was on its way supersedes it.
        if (!isMountedRef.current || getHistoryRevision() !== revision) {
          dismissUndoNotification(id);
          return;
        }
        undoToastRef.current = { id, revision, message };
      };
      offer().catch((e) => logger.error('Interlinearizer: failed to offer an undo', e));
    },
    [getHistoryRevision, webViewId],
  );

  const undoFromNotificationEvent = useMemo(
    () => papi.network.getNetworkEvent('interlinearizer.onUndoFromNotification'),
    [],
  );
  useEvent(
    undoFromNotificationEvent,
    useCallback(
      ({ notificationId }: { notificationId: string | number }) => {
        const toast = undoToastRef.current;
        if (toast?.id !== notificationId) return;
        // The platform closes a notification whose button was clicked, so one that could not undo
        // is offered again.
        undoToastRef.current = undefined;
        if (!handleUndo()) announceUndoable(toast.message);
      },
      [announceUndoable, handleUndo],
    ),
  );

  /** What the Paratext 9 import modal shows while `modal` is `'importPt9'`. */
  const [pt9Phase, setPt9Phase] = useState<Pt9ImportModalPhase>({ kind: 'running' });

  /**
   * Which run the import modal belongs to: a first import from the select modal (report offers
   * Close and Open, closing returning to the select modal), the accepted first-open offer (report
   * offers Open alone, dismissal included), a manual sync (report offers Close), or the automatic
   * sync on open (running state only; the view opens itself when the run settles).
   */
  const [pt9Mode, setPt9Mode] = useState<'import' | 'offer' | 'sync' | 'autoSync'>('import');

  /** The import project id the report's Open button targets; set when a first import succeeds. */
  const [pt9ImportedId, setPt9ImportedId] = useState<string | undefined>(undefined);

  /** Whether the copy-to-editable dialog is open. */
  const [copyModalOpen, setCopyModalOpen] = useState(false);

  /** Whether the read-only explanation shown on first opening a fresh import is open. */
  const [readOnlyIntroOpen, setReadOnlyIntroOpen] = useState(false);

  /** Guards the copy round-trip against double-submit. */
  const copyGuard = useSubmitGuard();

  /**
   * A project handed to {@link ProjectModals} to open through the normal draft-open flow (unsaved
   * -work confirmation included); bumped ids perform one open each. Used for a fresh editable
   * copy.
   */
  const [openRequest, setOpenRequest] = useState<
    { project: InterlinearProjectSummary; requestId: number } | undefined
  >(undefined);
  const openRequestIdRef = useRef(0);

  /** Fetches a project's summary by id, or `undefined` when it is unlisted or malformed. */
  const fetchSummary = useCallback(
    async (id: string): Promise<InterlinearProjectSummary | undefined> => {
      const json = await papi.commands.sendCommand('interlinearizer.getProjectSummary', id);
      const parsed: unknown = json ? JSON.parse(json) : undefined;
      return isInterlinearProjectSummary(parsed) ? toProjectSummary(parsed) : undefined;
    },
    [],
  );

  /**
   * Runs the import command behind the import modal for the button-driven runs: a first import from
   * the select modal, a Yes on the first-open offer, or a manual sync from the view banner. Success
   * shows the report (a sync also refreshes the open view first). A kept import names the files
   * that the run left out. With none to name, the modal closes, because the backend's warning says
   * why. A first import that converted nothing and any failure both show the in-modal error. The
   * backend has already sent the error notification for both.
   */
  const runPt9Import = useCallback(
    async (mode: 'import' | 'offer' | 'sync') => {
      setPt9Mode(mode);
      setPt9Phase({ kind: 'running' });
      setModal('importPt9');
      try {
        const json = await papi.commands.sendCommand('interlinearizer.importPt9Project', projectId);
        const parsed: unknown = JSON.parse(json);
        const outcome =
          parsed && typeof parsed === 'object' && 'outcome' in parsed ? parsed.outcome : undefined;
        const importedId =
          parsed && typeof parsed === 'object' && 'projectId' in parsed
            ? parsed.projectId
            : undefined;
        const report =
          parsed && typeof parsed === 'object' && 'report' in parsed ? parsed.report : undefined;
        if (outcome === 'imported' && typeof importedId === 'string' && isPt9ImportReport(report)) {
          if (mode === 'sync') {
            const summary = parseImportedSummary(parsed);
            if (summary) setActiveProject(summary);
          }
          setPt9ImportedId(importedId);
          setPt9Phase({ kind: 'report', report });
        } else if (outcome === 'staleKept' || outcome === 'notConverted') {
          const leftOut = parseLeftOutFiles(parsed);
          if (outcome === 'notConverted') setPt9Phase({ kind: 'notConverted', ...leftOut });
          else if (leftOut.filesTooLarge.length > 0 || leftOut.filesNeverLoaded.length > 0)
            setPt9Phase({ kind: 'staleKept', ...leftOut });
          else setModal('none');
        } else {
          setPt9Phase({ kind: 'error' });
        }
      } catch (e) {
        logger.error('Interlinearizer: Paratext 9 import failed', e);
        if (isPt9TooLargeError(e)) setPt9Phase({ kind: 'error', reason: 'tooLarge' });
        else setPt9Phase({ kind: 'error' });
      }
    },
    [projectId, setActiveProject],
  );

  /**
   * Opens a Paratext 9 import from the select modal: probes the manifest and, when the source files
   * changed since the last import, syncs first behind the import modal's running state - closing
   * straight into the view, with no report step on the open path. Every failure - a manifest read
   * that never answers included - opens the stored (stale) import with one warning instead of
   * blocking access to it.
   */
  const openImportedProject = useCallback(
    async (project: InterlinearProjectSummary & { pt9Import: Pt9ImportProvenance }) => {
      try {
        const manifest = await readPt9Manifest(projectId);
        if (fileHashesEqual(manifestFileHashes(manifest), project.pt9Import.fileHashes)) {
          setActiveProject(project);
          setModal('none');
          return;
        }
        setPt9Mode('autoSync');
        setPt9Phase({ kind: 'running' });
        setModal('importPt9');
        const json = await papi.commands.sendCommand('interlinearizer.importPt9Project', projectId);
        const parsed: unknown = JSON.parse(json);
        const outcome =
          parsed && typeof parsed === 'object' && 'outcome' in parsed ? parsed.outcome : undefined;
        const summary = outcome === 'imported' ? parseImportedSummary(parsed) : undefined;
        setActiveProject(summary ?? project);
        setModal('none');
      } catch (e) {
        logger.error('Interlinearizer: Paratext 9 sync on open failed', e);
        await papi.notifications
          .send({ message: '%interlinearizer_warning_pt9Sync_failed%', severity: 'warning' })
          .catch(() => {});
        setActiveProject(project);
        setModal('none');
      }
    },
    [projectId, setActiveProject],
  );

  /**
   * Opens the freshly imported project from the report into the read-only view, explaining what
   * read-only means and how to get an editable copy. A fetch that fails leaves the report standing,
   * so the Open can be taken again once whatever broke is fixed. The report stays dismissable while
   * that fetch is in flight, and one settling after the user has left it neither switches the
   * project nor reports into whatever they moved on to.
   */
  const handlePt9Open = useCallback(async () => {
    /* v8 ignore next -- Open only renders on a report, which always sets the imported id first */
    if (!pt9ImportedId) return;
    let summary: InterlinearProjectSummary | undefined;
    let failure: unknown;
    try {
      summary = await fetchSummary(pt9ImportedId);
    } catch (e) {
      failure = e;
      logger.error('Interlinearizer: failed to load the imported project for opening', e);
    }
    if (modalRef.current !== 'importPt9') return;
    if (summary) {
      setActiveProject(summary);
      setModal('none');
      setReadOnlyIntroOpen(true);
    } else {
      await papi.notifications
        .send({
          message: failureNotice(failure, '%interlinearizer_error_load_projects_failed%'),
          severity: 'error',
        })
        .catch(() => {});
    }
  }, [pt9ImportedId, fetchSummary, setActiveProject, modalRef]);

  /**
   * Dismisses the import modal: a first import returns to the select modal it came from; every
   * other run (the first-open offer included) returns to the view behind it.
   */
  const handlePt9Close = useCallback(() => {
    setModal(pt9Mode === 'import' ? 'select' : 'none');
  }, [pt9Mode]);

  /** Accepts the first-open offer: the conversion runs and becomes the only project created. */
  const handlePt9OfferYes = useCallback(() => {
    setOfferPt9Import(false);
    runPt9Import('offer');
  }, [setOfferPt9Import, runPt9Import]);

  /**
   * Declines the first-open offer (dismissing the dialog means No): stores the empty draft so the
   * offer never repeats for this source, then continues into the draft as an open does.
   */
  const handlePt9OfferNo = useCallback(() => {
    setOfferPt9Import(false);
    const snapshot = getDraftSnapshot();
    /* v8 ignore next -- the offer only renders once the draft has loaded */
    if (!snapshot) return;
    newDraft({ analysisLanguages: snapshot.analysisLanguages }).catch((e) =>
      logger.error('Interlinearizer: failed to store the draft declining the offer', e),
    );
  }, [setOfferPt9Import, getDraftSnapshot, newDraft]);

  /**
   * Creates the editable copy and asks {@link ProjectModals} to open it through the normal
   * draft-open flow, so the existing unsaved-work protection applies unchanged. The command sends
   * its own error notification; here we only log.
   */
  const handleCopySubmit = useCallback(
    async (name: string, description?: string) => {
      await copyGuard.runGuarded(async () => {
        /* v8 ignore next -- the copy dialog only renders in the import view, which has a project */
        if (!activeProject) return;
        try {
          const json = await papi.commands.sendCommand(
            'interlinearizer.createEditableCopy',
            activeProject.id,
            name,
            description,
          );
          const parsed: unknown = JSON.parse(json);
          if (!isInterlinearProjectSummary(parsed)) {
            await papi.notifications
              .send({
                message: '%interlinearizer_error_createEditableCopy_failed%',
                severity: 'error',
              })
              .catch(() => {});
            return;
          }
          setCopyModalOpen(false);
          openRequestIdRef.current += 1;
          setOpenRequest({
            project: toProjectSummary(parsed),
            requestId: openRequestIdRef.current,
          });
        } catch (e) {
          logger.error('Interlinearizer: failed to copy the imported project', e);
        }
      });
    },
    [activeProject, copyGuard],
  );

  /**
   * Saves the current draft to the active project, analysis languages included. When no project is
   * active, it opens Save As instead, because there is nothing to save to yet. Errors are logged;
   * the backend surfaces the notification.
   */
  const handleSave = useCallback(async () => {
    if (!activeProject) {
      setModal('saveAs');
      return;
    }
    try {
      await commitDraft(async (_snapshot, sessionId) => {
        const config = { targetProjectId: activeProject.targetProjectId };
        const args = [sessionId, projectId, activeProject.id, config] as const;
        const savedJson = await perfTrack(
          'save',
          papi.commands.sendCommand('interlinearizer.saveDraftToProject', ...args),
          // The bytes the Save sends over the bus.
          { bytes: JSON.stringify(args).length },
        );
        // `undefined` means the project no longer exists, so nothing was persisted.
        if (!savedJson) {
          await papi.notifications
            .send({ message: '%interlinearizer_error_save_project_missing%', severity: 'error' })
            .catch(() => {});
          return false;
        }
        // The cached active project takes the saved languages and the response's refreshed
        // `updatedAt`, so it stays current without a reload. A payload of unexpected shape leaves
        // the cached values as they were.
        const parsed: unknown = JSON.parse(savedJson);
        if (isInterlinearProjectSummary(parsed)) {
          const { analysisLanguages, updatedAt } = parsed;
          setActiveProject({ ...activeProject, analysisLanguages, updatedAt });
        }
        return true;
      });
    } catch (e) {
      logger.error('Interlinearizer: failed to save draft to project', e);
    }
  }, [activeProject, commitDraft, projectId, setActiveProject, setModal]);

  /** Guards a confirmed discard until it ends, disabling the discard dialog meanwhile. */
  const { isSubmitting: isDiscarding, runGuarded: runDiscardGuarded } = useSubmitGuard();

  /**
   * Resets the chosen scope to the active project's stored content, or empties it when no project
   * is active. When the discard fails, it notifies the user and leaves the draft untouched. Either
   * way, the dialog closes once the discard ends.
   */
  const handleDiscardChangesConfirm = useCallback(
    (scope: DiscardScope) =>
      runDiscardGuarded(async () => {
        try {
          const bookCode = pages?.bookRef;
          if (scope === 'book') {
            /* v8 ignore next -- defensive: the dialog disables the book scope unless a book is loaded */
            if (bookCode) await discardBook(bookCode);
          }
          // Match 'all' explicitly rather than via an else, so a future scope can't fall through to
          // the whole-draft discard.
          if (scope === 'all') await discardAll();
        } catch (e) {
          logger.error('Interlinearizer: failed to discard changes', e);
          await papi.notifications
            .send({
              message: '%interlinearizer_error_discardChanges_unexpected%',
              severity: 'error',
            })
            .catch(() => {});
        } finally {
          setDiscardChangesModalOpen(false);
        }
      }),
    [pages, discardBook, discardAll, runDiscardGuarded],
  );

  /** Dismisses the discard dialog, leaving the draft untouched. */
  const handleDiscardChangesCancel = useCallback(() => setDiscardChangesModalOpen(false), []);

  /**
   * The lists shown since the side panel last opened, in the order first shown. Each stays mounted
   * while another is on screen, so a switch back finds its search, filters, sort, scroll and pick
   * as they were. Closing the panel lets them all go.
   */
  const [keptPanels, setKeptPanels] = useState<readonly SidePanelView[]>([]);
  if (sidePanel === 'closed' ? keptPanels.length > 0 : !keptPanels.includes(sidePanel))
    setKeptPanels(sidePanel === 'closed' ? [] : [...keptPanels, sidePanel]);

  const handleSidePanelClose = useCallback(() => setSidePanel('closed'), [setSidePanel]);
  // A catalog kept mounted behind the concordance asks about its unsaved edits before the panel closes.
  const handleConcordanceClose = useCallback(() => {
    if (catalogPanelRef.current) catalogPanelRef.current.requestClose();
    else handleSidePanelClose();
  }, [handleSidePanelClose]);
  const handleShowCatalog = useCallback(() => setSidePanel('catalog'), [setSidePanel]);
  const handleShowConcordance = useCallback(() => setSidePanel('concordance'), [setSidePanel]);

  /** Filters the catalog is to narrow its listing to, held until it is open to take them. */
  const [pendingCatalogFilters, setPendingCatalogFilters] = useState<CatalogFilters>();
  // Laid out rather than passive, so a catalog opening to take the filters never paints its full
  // listing first; rerun as the side panel changes, the catalog mounting with it.
  useLayoutEffect(() => {
    if (!pendingCatalogFilters || !catalogPanelRef.current) return;
    catalogPanelRef.current.filterTo(pendingCatalogFilters);
    setPendingCatalogFilters(undefined);
  }, [pendingCatalogFilters, sidePanel]);

  /** The word a side panel is to show the entry for, held until that panel is open to take it. */
  const [pendingWord, setPendingWord] = useState<
    Readonly<{ view: SidePanelView; word: WordToFind }> | undefined
  >();
  // Laid out rather than passive, so a panel opening to take the word never paints before its
  // search; rerun as the side panel changes, the panel mounting with it.
  useLayoutEffect(() => {
    if (!pendingWord) return;
    const { view, word } = pendingWord;
    if (view === 'catalog') {
      /* v8 ignore next -- the panel mounts in the commit that opens it */
      if (!catalogPanelRef.current) return;
      catalogPanelRef.current.searchFor(word.surfaceText, word.analysisId);
    } else {
      /* v8 ignore next -- the panel mounts in the commit that opens it */
      if (!concordancePanelRef.current) return;
      concordancePanelRef.current.searchFor(word.surfaceText);
    }
    setPendingWord(undefined);
  }, [pendingWord, sidePanel]);

  const handleOpenWordIn = useCallback<OpenWordIn>(
    (view, word) => {
      // A catalog switching away sends its focused gloss field's draft first.
      if (view === 'concordance' && catalogPanelRef.current)
        catalogPanelRef.current.requestShowConcordance();
      else setSidePanel(view);
      setPendingWord({ view, word });
    },
    [setSidePanel],
  );

  /** Opens the catalog on the analyses stale in the loaded book. */
  const handleReviewStaleGlosses = useCallback(() => {
    /* v8 ignore next -- the notice shows only once a book has loaded */
    if (!pages) return;
    setSidePanel('catalog');
    setPendingCatalogFilters({ stale: true, books: [pages.bookRef] });
  }, [pages, setSidePanel]);

  /**
   * Takes the reader to the next segment showing a stale free translation the notice reports,
   * wrapping around, and turns the free translation line on to show it.
   */
  const handleNextStaleFreeTranslation = useCallback(() => {
    /* v8 ignore next -- the notice shows only once a book has loaded */
    if (!pages) return;
    const focus = publishedFocus.get();
    const target = nextSegmentAmong(
      pages.outline,
      staleFreeTranslationSegmentIds,
      focus,
      activeScrRef,
      landedSegmentId(jumpLandings.get(), activeScrRef, focus),
    );
    /* v8 ignore next -- the notice offers this only while a segment of the book shows one */
    if (!target) return;
    jumpLandings.record(target);
    if (!showFreeTranslation) handleShowFreeTranslationChange(true);
    if (target.wordTokenCount > 0) requestFocusToken(target.id);
    else cancelFocusRequest();
    const targetRef = toSerializedVerseRef(target.startRef);
    // Navigating to the active verse moves nothing, so the list is asked to frame the target.
    requestRecenter(targetRef, target.id);
    navigate(targetRef);
  }, [
    pages,
    staleFreeTranslationSegmentIds,
    publishedFocus,
    jumpLandings,
    activeScrRef,
    showFreeTranslation,
    handleShowFreeTranslationChange,
    requestFocusToken,
    cancelFocusRequest,
    requestRecenter,
    navigate,
  ]);

  const scrRefBookRef = useLatestRef(scrRef.book);
  const activeScrRefRef = useLatestRef(activeScrRef);
  const sessionIdRef = useLatestRef(session?.sessionId);

  /**
   * Takes the reader to the nearest segment to review, searching after or before their place in the
   * book, and focuses the word that needs review when the segment names one. It stops at the book's
   * ends rather than wrapping around, announcing that nothing is left that way, so that the reader
   * can tell when a book is done. Landing on a segment that needs review only for a stale free
   * translation turns the free translation line on.
   */
  const jumpToSegmentToReview = useCallback(
    async (direction: 'next' | 'previous') => {
      if (!pages || !session) return;
      const senseRefsJson = await papi.commands.sendCommand(
        'interlinearizer.listSenseRefsToReview',
        { sessionId: session.sessionId, bookId: pages.bookRef },
      );
      // A book with no text lists nothing, and the find that follows answers nothing for it too.
      /* v8 ignore next */
      const senseRefs: SenseRef[] = senseRefsJson ? JSON.parse(senseRefsJson) : [];
      const senses = await Promise.all(senseRefs.map(lexiconSenses.resolve));
      const glossedSenseRefs = senseRefs.filter(
        (_, index) => multiStringTextByLanguage(senses[index]?.gloss, analysisLanguage) !== '',
      );
      const place = activeScrRefRef.current;
      const focus = publishedFocus.get();
      const json = await papi.commands.sendCommand('interlinearizer.findSegmentToReview', {
        sessionId: session.sessionId,
        bookId: pages.bookRef,
        glossedSenseRefs,
        direction,
        scrRef: place,
        focusedTokenRef: focus,
        landedSegmentId: landedSegmentId(jumpLandings.get(), place, focus),
      });
      // A jump into a book that the reader has since left would drag them back into it.
      // A lookup that the view's former session answered names a segment of another analysis.
      if (scrRefBookRef.current !== pages.bookRef || sessionIdRef.current !== session.sessionId)
        return;
      if (json === undefined) {
        papi.notifications
          .send({
            message:
              direction === 'next'
                ? '%interlinearizer_info_noNextSegmentToReview%'
                : '%interlinearizer_info_noPreviousSegmentToReview%',
            severity: 'info',
            webViewId,
          })
          .catch((e) =>
            logger.error('Interlinearizer: failed to announce that nothing is left to review', e),
          );
        return;
      }
      const {
        segment: target,
        tokenRef,
        staleFreeTranslationOnly,
      }: ReviewTarget = JSON.parse(json);
      jumpLandings.record(target);
      if (staleFreeTranslationOnly && !showFreeTranslation) handleShowFreeTranslationChange(true);
      if (tokenRef !== undefined) requestFocusToken(tokenRef);
      else if (target.wordTokenCount > 0) requestFocusToken(target.id);
      else cancelFocusRequest();
      const targetRef = toSerializedVerseRef(target.startRef);
      // Navigating to the active verse moves nothing, so the list is asked to frame the target.
      requestRecenter(targetRef, target.id);
      navigate(targetRef);
    },
    [
      pages,
      session,
      scrRefBookRef,
      sessionIdRef,
      publishedFocus,
      jumpLandings,
      activeScrRefRef,
      webViewId,
      showFreeTranslation,
      handleShowFreeTranslationChange,
      requestFocusToken,
      cancelFocusRequest,
      requestRecenter,
      navigate,
      lexiconSenses,
      analysisLanguage,
    ],
  );
  /** Whether a jump to a segment to review is underway; a press meanwhile is dropped. */
  const reviewJumpPendingRef = useRef(false);
  const handleReviewJump = useCallback(
    async (direction: 'next' | 'previous') => {
      // A jump while a dialog is open would move the view where the reader cannot see it.
      if (reviewJumpPendingRef.current || document.querySelector('[data-slot="dialog-content"]'))
        return;
      reviewJumpPendingRef.current = true;
      try {
        await jumpToSegmentToReview(direction);
      } catch (e) {
        logger.error(`Interlinearizer: failed to jump to the ${direction} segment to review`, e);
        await papi.notifications
          .send({ message: '%interlinearizer_error_segmentsToReview%', severity: 'error' })
          .catch(() => {});
      } finally {
        reviewJumpPendingRef.current = false;
      }
    },
    [jumpToSegmentToReview],
  );
  useReviewJumpKeys({
    next: () => handleReviewJump('next'),
    previous: () => handleReviewJump('previous'),
  });

  /**
   * Records a layout the group reports, keeping the stored one naming both panels. A group reports
   * a layout over the panels mounted at the time, so a closed side panel is reported absent rather
   * than at the width it was left at, and storing that would lose the width for the reopening.
   */
  const handleSidePanelLayoutChanged = useCallback(
    (layout: PanelLayout) => {
      if (VIEW_PANEL_ID in layout && SIDE_PANEL_ID in layout) setSidePanelLayout(layout);
    },
    [setSidePanelLayout],
  );

  /**
   * Moves the side-panel group's panels, the group reading its `defaultLayout` only as it mounts
   * and so staying where it is for any later layout written to state alone.
   */
  // eslint-disable-next-line no-null/no-null
  const sidePanelGroupRef: GroupHandleRef = useRef(null);

  /**
   * Moves the side panel to a percentage of the group a key press asked it be given, the view
   * taking the rest. Storing the new width is left to the group's own report of what it settled on:
   * a percentage the pixel limits do not allow is clamped on the way in, and storing the percentage
   * asked for instead would record a width the side panel never took.
   */
  const handleSidePanelPercentageChange = useCallback((percentage: number) => {
    sidePanelGroupRef.current?.setLayout({
      [VIEW_PANEL_ID]: 100 - percentage,
      [SIDE_PANEL_ID]: percentage,
    });
  }, []);

  /** Whether the group knows of the side panel, and so will accept a layout naming it. */
  const [sidePanelRegistered, setSidePanelRegistered] = useState(false);

  /** Tracks the side panel joining the group and leaving it again. */
  const handleSidePanelRef = useCallback((handle: unknown) => {
    setSidePanelRegistered(!!handle);
  }, []);

  /**
   * Restores the width the side panel was last left at as it opens. The group outlives the panel
   * and honors `defaultLayout` only while every panel it names is mounted, so the layout held for a
   * closed side panel is not one the group will have applied by itself.
   *
   * Waits on the side panel having registered rather than on the open flag alone: a group validates
   * a layout against the panels it currently knows of and throws outright on one naming any other,
   * and it learns of a newly mounted panel while committing, after an effect watching the flag
   * runs. Restoring as the flag turns therefore reaches the group while it still knows only of the
   * view, taking the WebView down.
   */
  const sidePanelLayoutRef = useLatestRef(sidePanelLayout);
  useEffect(() => {
    if (sidePanel !== 'closed' && sidePanelRegistered)
      sidePanelGroupRef.current?.setLayout(sidePanelLayoutRef.current);
  }, [sidePanel, sidePanelRegistered, sidePanelLayoutRef]);

  const sidePanelResizeRef = usePanelResizeKeys(
    /* v8 ignore next -- every stored layout names the side panel, the default included */
    sidePanelLayout[SIDE_PANEL_ID] ?? DEFAULT_SIDE_PANEL_LAYOUT[SIDE_PANEL_ID],
    handleSidePanelPercentageChange,
  );

  /**
   * Opens the lexicon chooser, and says so when it does not open. The chosen lexicon arrives
   * through the registry's own link watch, so only whether the chooser opened is awaited here.
   */
  const handleOpenLexiconChooser = useCallback(async () => {
    /* v8 ignore next -- the item is filtered out of the menu unless there is a chooser to open */
    if (!openLexiconChooser) return;
    if (await openLexiconChooser()) return;
    await papi.notifications
      .send({ message: '%interlinearizer_error_openLexiconChooser_failed%', severity: 'error' })
      .catch(() => {});
  }, [openLexiconChooser]);

  /** Routes top-menu commands to the appropriate action. */
  const menuCommandHandler = useCallback<SelectMenuItemHandler>(
    (item) => {
      // While Send/Receive blocks edits, Discard does nothing; the banner says why.
      if (editsBlocked && item.command === 'interlinearizer.openDiscardChangesModal') return;
      // A save copies the draft as it stood when it began, so nothing may replace or save the draft
      // until it ends. The toolbar shows the save running; the notification says why the command
      // did nothing.
      const heldWhileSaving =
        isSaving &&
        (item.command === 'interlinearizer.openSelectProjectModal' ||
          item.command === 'interlinearizer.openNewProjectModal' ||
          item.command === 'interlinearizer.save' ||
          item.command === 'interlinearizer.openSaveAsModal' ||
          item.command === 'interlinearizer.openDiscardChangesModal' ||
          item.command === 'interlinearizer.openDeleteProjectModal');
      if (heldWhileSaving) {
        papi.notifications
          .send({ message: '%interlinearizer_info_save_in_progress%', severity: 'info' })
          .catch(() => {});
        return;
      }
      if (item.command === 'interlinearizer.openSelectProjectModal') {
        setModal('select');
      } else if (item.command === 'interlinearizer.openNewProjectModal') {
        setModal('create');
      } else if (item.command === 'interlinearizer.openCopyToEditableModal') {
        if (isImportView) setCopyModalOpen(true);
      } else if (item.command === 'interlinearizer.openProjectInfoModal') {
        if (activeProject) {
          setModal('metadata');
        }
      } else if (item.command === 'interlinearizer.openDeleteProjectModal') {
        if (activeProject) setModal('delete');
      } else if (item.command === 'interlinearizer.save') {
        handleSave();
      } else if (item.command === 'interlinearizer.openSaveAsModal') {
        setModal('saveAs');
      } else if (item.command === 'interlinearizer.openDiscardChangesModal') {
        setDiscardChangesModalOpen(true);
      } else if (item.command === 'interlinearizer.openAnalysisCatalog') {
        setSidePanel('catalog');
      } else if (item.command === 'interlinearizer.openConcordance') {
        if (catalogPanelRef.current) catalogPanelRef.current.requestShowConcordance();
        else setSidePanel('concordance');
      } else if (item.command === 'interlinearizer.toggleContinuousScroll') {
        handleContinuousScrollChange(!continuousScroll);
      } else if (item.command === 'interlinearizer.toggleShowMorphology') {
        handleShowMorphologyChange(!showMorphology);
      } else if (item.command === 'interlinearizer.toggleShowFreeTranslation') {
        handleShowFreeTranslationChange(!showFreeTranslation);
      } else if (item.command === 'interlinearizer.nextSegmentToReview') {
        handleReviewJump('next');
      } else if (item.command === 'interlinearizer.previousSegmentToReview') {
        handleReviewJump('previous');
      } else if (item.command === 'interlinearizer.openLexiconChooser') {
        handleOpenLexiconChooser();
      } else if (item.command === 'interlinearizer.undo') {
        handleUndo();
      } else if (item.command === 'interlinearizer.redo') {
        handleRedo();
      }
    },
    [
      activeProject,
      handleSave,
      handleOpenLexiconChooser,
      handleUndo,
      handleRedo,
      handleReviewJump,
      isImportView,
      isSaving,
      editsBlocked,
      setSidePanel,
      continuousScroll,
      handleContinuousScrollChange,
      showMorphology,
      handleShowMorphologyChange,
      showFreeTranslation,
      handleShowFreeTranslationChange,
    ],
  );

  /** Fetches the raw top-menu data for this WebView from the platform's menu data provider. */
  const [webViewMenuPossiblyError] = useData(papi.menuData.dataProviderName).WebViewMenu(
    'interlinearizer.mainWebView',
    DEFAULT_WEB_VIEW_MENU,
  );

  /**
   * The fetched top menu, without the items whose command cannot act right now.
   *
   * Filtered out rather than shown inert: a menu item's label is a localization key, so an item
   * cannot say why it would do nothing, and the platform's items cannot be disabled per state.
   */
  const filteredTopMenu = useMemo(() => {
    /* v8 ignore next 3 -- PlatformError from useData is not reachable through the mock */
    const menu =
      webViewMenuPossiblyError && !isPlatformError(webViewMenuPossiblyError)
        ? webViewMenuPossiblyError
        : DEFAULT_WEB_VIEW_MENU;
    const inertCommands = new Set<string>();
    if (!activeProject) {
      inertCommands.add('interlinearizer.openProjectInfoModal');
      inertCommands.add('interlinearizer.openDeleteProjectModal');
    }
    // A read-only import has no draft to save, discard, undo, or redo.
    if (isImportView) {
      inertCommands.add('interlinearizer.save');
      inertCommands.add('interlinearizer.openSaveAsModal');
      inertCommands.add('interlinearizer.openDiscardChangesModal');
      inertCommands.add('interlinearizer.undo');
      inertCommands.add('interlinearizer.redo');
    } else {
      inertCommands.add('interlinearizer.openCopyToEditableModal');
    }
    if (!openLexiconChooser) inertCommands.add('interlinearizer.openLexiconChooser');
    // The C# store keeps no draft, so there is nothing to save or discard. The host refuses to
    // delete the project that a session edits there.
    if (onCSharpStore) {
      inertCommands.add('interlinearizer.save');
      inertCommands.add('interlinearizer.openDiscardChangesModal');
      inertCommands.add('interlinearizer.openDeleteProjectModal');
    }
    if (!menu.topMenu || inertCommands.size === 0) return menu.topMenu;
    const { items } = menu.topMenu;
    /* v8 ignore next */ if (!Array.isArray(items)) return menu.topMenu;
    return {
      ...menu.topMenu,
      items: items.filter((item) => !('command' in item) || !inertCommands.has(item.command)),
    };
  }, [webViewMenuPossiblyError, activeProject, isImportView, openLexiconChooser, onCSharpStore]);
  const menuTemplateVars = useMemo(() => ({ webViewId }), [webViewId]);
  const projectMenuData = useEvaluatedMenu(filteredTopMenu, menuTemplateVars);

  const draftNewerAlert = isDraftNewer && !stringsLoading && (
    <p className="tw:text-sm tw:text-destructive" data-testid="draft-newer" role="alert">
      {localizedStrings['%interlinearizer_error_newer_model_version%']}
    </p>
  );

  const loadingOrErrorPanel = isBookMissing ? (
    <>
      {draftNewerAlert && <div className="tw:p-4 tw:pb-0">{draftNewerAlert}</div>}
      {/* Keyed so moving between two missing books re-announces the status message. */}
      <BookNotInProjectView key={scrRef.book} projectId={projectId} webViewId={webViewId} />
    </>
  ) : (
    <div className="tw:flex tw:flex-col tw:gap-4 tw:p-4">
      {isProjectUnavailable && !stringsLoading && (
        <p
          className="tw:text-sm tw:text-destructive"
          data-testid="project-unavailable"
          role="alert"
        >
          {localizedStrings['%interlinearizer_error_projectUnavailable%']}
        </p>
      )}

      {draftNewerAlert}

      {moveStalled && !stringsLoading && (
        <div className="tw:flex tw:flex-col tw:gap-2" role="alert">
          <h2 className="tw:error-heading">
            {localizedStrings['%interlinearizer_error_open_heading%']}
          </h2>
          <p className="tw:text-sm">
            {localizedStrings['%interlinearizer_error_storeMoveStalled%']}
          </p>
        </div>
      )}

      {openError && (
        <div className="tw:flex tw:flex-col tw:gap-2">
          {/* The error text is not localized, so it shows without waiting for the strings. */}
          {!stringsLoading && (
            <h2 className="tw:error-heading">
              {localizedStrings['%interlinearizer_error_open_heading%']}
            </h2>
          )}
          <pre className="tw:error-pre">{openError}</pre>
        </div>
      )}

      {loadError && (
        <div className="tw:flex tw:flex-col tw:gap-2">
          {/* The error text is not localized, so it shows here and below without waiting. */}
          {!stringsLoading && (
            <h2 className="tw:error-heading">
              {localizedStrings['%interlinearizer_error_load_book_heading%']}
            </h2>
          )}
          <pre className="tw:error-pre">{loadError}</pre>
        </div>
      )}

      {!hasError && showLoading && (
        <p className="tw:text-sm tw:text-muted-foreground" data-testid="loading-indicator">
          {/* This panel is the first paint of the view, before localization has resolved. */}
          {moveProgress
            ? formatReplacementString(
                resolvedOrEmpty(localizedStrings['%interlinearizer_loading_storeMove%']),
                { moved: moveProgress.moved, total: moveProgress.total },
              )
            : resolvedOrEmpty(localizedStrings['%interlinearizer_loading%'])}
        </p>
      )}
    </div>
  );

  const bookArea =
    hasError || showLoading || !pages ? (
      loadingOrErrorPanel
    ) : (
      <PendingViewWrapper isPending={isMorphologyPending}>
        <TextDirectionProvider value={textDirection}>
          <Interlinearizer
            key={pages.bookRef}
            pages={pages}
            continuousScroll={continuousScroll}
            scrRef={activeScrRef}
            phraseMode={editsBlocked ? VIEW_PHRASE_MODE : phraseMode}
            setPhraseMode={setPhraseMode}
            viewOptions={viewOptions}
            segmentationDispatch={segmentationDispatch}
            formerBoundaries={formerBoundaries}
            unmergeableStarts={unmergeableStarts}
            onOpenWordIn={handleOpenWordIn}
          />
        </TextDirectionProvider>
      </PendingViewWrapper>
    );

  /*
   * The group stays mounted whether or not the side panel is open, only the side panel itself
   * coming and going, so that the view keeps one place in the tree. A view that changed place
   * here would remount, losing what the reader was in the middle of: where the segment list was
   * scrolled to, a gloss typed but not yet committed, an open breakdown editor.
   *
   * Each panel takes its remembered width as its default size, because a group that mounts with no
   * width, as in a hidden tab, lays itself out from those once it gains one.
   */
  const panelGroup = (
    <ResizablePanelGroup
      className="tw:flex tw:flex-1 tw:min-h-0"
      defaultLayout={sidePanelLayout}
      groupRef={sidePanelGroupRef}
      onLayoutChanged={handleSidePanelLayoutChanged}
      orientation="horizontal"
    >
      {/* The panel renders a block box, so the height chain reaches the scroll container only if
          it is made a flex column here. */}
      <ResizablePanel
        className="tw:flex tw:min-h-0 tw:flex-col"
        defaultSize={`${sidePanelLayout[VIEW_PANEL_ID]}%`}
        id={VIEW_PANEL_ID}
        minSize={MIN_VIEW_WIDTH}
      >
        <BookFadeWrapper fadePhase={fadePhase}>{bookArea}</BookFadeWrapper>
      </ResizablePanel>
      {sidePanel !== 'closed' && (
        <>
          <ResizableHandle
            aria-label={localizedStrings['%interlinearizer_sidePanel_resize%']}
            data-testid="side-panel-resize"
            elementRef={sidePanelResizeRef}
          />
          <ResizablePanel
            className="tw:relative tw:flex tw:min-h-0 tw:flex-col"
            defaultSize={`${sidePanelLayout[SIDE_PANEL_ID]}%`}
            id={SIDE_PANEL_ID}
            maxSize={MAX_SIDE_PANEL_WIDTH}
            minSize={MIN_SIDE_PANEL_WIDTH}
            panelRef={handleSidePanelRef}
          >
            {/* Each list counts against the live reference, not the loaded book: during a
                cross-book jump the view is mid-load, and counting against the book being left
                would relabel every row for the duration. */}
            {keptPanels.includes('catalog') && (
              <SidePanelSlot isActive={sidePanel === 'catalog'} view="catalog">
                <AnalysisCatalogPanel
                  ref={catalogPanelRef}
                  announceUndoable={announceUndoable}
                  currentBook={scrRef.book}
                  currentBookName={currentBookName}
                  liveSurfaceText={liveSurfaceText}
                  localizedStrings={localizedStrings}
                  onClose={handleSidePanelClose}
                  onShowConcordance={handleShowConcordance}
                  onSplitShareChange={setCatalogSplitShare}
                  showMorphology={showMorphology}
                  sourceLanguageTag={writingSystem}
                  splitShare={catalogSplitShare}
                />
              </SidePanelSlot>
            )}
            {keptPanels.includes('concordance') && (
              <SidePanelSlot isActive={sidePanel === 'concordance'} view="concordance">
                <ConcordancePanel
                  ref={concordancePanelRef}
                  currentRef={activeScrRef}
                  outline={pages?.outline}
                  localizedStrings={localizedStrings}
                  onClose={handleConcordanceClose}
                  onShowCatalog={handleShowCatalog}
                  onSplitShareChange={setConcordanceSplitShare}
                  sourceLanguageTag={writingSystem}
                  splitShare={concordanceSplitShare}
                />
              </SidePanelSlot>
            )}
          </ResizablePanel>
        </>
      )}
    </ResizablePanelGroup>
  );

  // What fills the view area: the session's provider, or the loading/error panel while the
  // session opens. The provider sits above the cross-book fade curtain (which lives inside the view
  // panel), so the side panel can read it without being dimmed by it.
  // The session holds the draft or the import. Its client holds the loaded book's pages. While the
  // next book's pages load, the client holds the previous book's, so that the side panel stays
  // mounted.
  const viewArea =
    session?.client === undefined ? (
      <BookFadeWrapper fadePhase={fadePhase}>{loadingOrErrorPanel}</BookFadeWrapper>
    ) : (
      <SessionAnalysisProvider
        client={session.client}
        sessionId={session.sessionId}
        analysisLanguage={analysisLanguage}
        onPendingEditsChange={setPendingEdits}
        readOnly={session.readOnly || editsBlocked}
      >
        {pages && isLoaded && (
          <StaleAnalysesReporter bookRef={pages.bookRef} onReport={setStaleReport} />
        )}
        {panelGroup}
      </SessionAnalysisProvider>
    );

  let staleNoticeMessage = '';
  if (staleGlossCount > 0 && staleFreeTranslationCount > 0)
    staleNoticeMessage = formatReplacementString(
      localizedStrings['%interlinearizer_staleNotice_glossesAndFreeTranslations%'],
      { glossCount: staleGlossCount, freeTranslationCount: staleFreeTranslationCount },
    );
  else if (staleGlossCount > 0)
    staleNoticeMessage = formatReplacementString(
      localizedStrings['%interlinearizer_staleNotice_glosses%'],
      { count: staleGlossCount },
    );
  else if (staleFreeTranslationCount > 0)
    staleNoticeMessage = formatReplacementString(
      localizedStrings['%interlinearizer_staleNotice_freeTranslations%'],
      { count: staleFreeTranslationCount },
    );
  if (stalePhraseCount > 0)
    staleNoticeMessage = [
      staleNoticeMessage,
      formatReplacementString(localizedStrings['%interlinearizer_staleNotice_phrases%'], {
        count: stalePhraseCount,
      }),
    ]
      .filter(Boolean)
      .join(' ');

  return (
    <div className="tw:flex tw:flex-col tw:h-full">
      <TabToolbar
        className="tw:z-10"
        projectMenuData={projectMenuData}
        startAreaChildren={
          <div className="tw:flex tw:items-center tw:gap-1">
            {!isProjectBookIdsLoading && (
              <ScriptureNavControls
                activeBookIds={projectBookIds}
                scrRef={scrRef}
                handleSubmit={navigate}
              />
            )}
            {isLoaded && !isImportLoading && !isImportView && (
              <UndoRedoButtons
                className="tw:h-8"
                onUndoClick={handleUndo}
                onRedoClick={handleRedo}
                canUndo={canUndo && !editsBlocked}
                canRedo={canRedo && !editsBlocked}
                localizedStrings={localizedStrings}
              />
            )}
          </div>
        }
        endAreaChildren={
          // One child, because the toolbar lays its end area out in reverse.
          <div className="tw:mt-1 tw:mr-1 tw:flex tw:items-center tw:gap-1">
            {isLoaded && isSaving && (
              <span
                className="tw:flex tw:items-center tw:gap-1 tw:px-1 tw:text-sm tw:text-muted-foreground"
                data-testid="saving-indicator"
                role="status"
              >
                <Spinner className="tw:size-4" />
                {localizedStrings['%interlinearizer_status_saving%']}
              </span>
            )}
            {viewOptionsLoaded && (
              <AnalysisLanguageSelect
                languages={viewLanguages}
                value={analysisLanguage}
                onValueChange={handleAnalysisLanguageChange}
                locales={interfaceLocales}
              />
            )}
            <ScrollGroupSelector
              availableScrollGroupIds={AVAILABLE_SCROLL_GROUPS}
              onChangeScrollGroupId={setScrollGroupId}
              scrollGroupId={scrollGroupId}
            />
          </div>
        }
        onSelectProjectMenuItem={menuCommandHandler}
        /* v8 ignore next 3 -- stub required by TabToolbar API, no behavior to test */
        onSelectViewInfoMenuItem={() => {
          logger.warn('Interlinearizer: unexpected onSelectViewInfoMenuItem call');
        }}
      />

      {/* The strip waits on localization whole: its labels are localized too, so an unresolved
          render would leave them blank. */}
      {isImportView && activeProject?.pt9Import && !stringsLoading && (
        <div className={BANNER_STRIP_CLASS} data-testid="pt9-import-banner">
          <span className="tw:flex tw:items-center tw:gap-1 tw:text-sm tw:font-semibold">
            <Lock className="tw:size-3.5" aria-hidden="true" />
            {localizedStrings['%interlinearizer_readonly_chip%']}
          </span>
          <span className="tw:text-sm tw:text-muted-foreground">
            {formatReplacementString(localizedStrings['%interlinearizer_banner_pt9Import%'], {
              date: new Date(activeProject.pt9Import.importedAt).toLocaleString(),
            })}
          </span>
          <span className="tw:ml-auto tw:flex tw:gap-2">
            <Button
              data-testid="pt9-sync-button"
              size="sm"
              variant="secondary"
              onClick={() => runPt9Import('sync')}
            >
              {localizedStrings['%interlinearizer_banner_sync%']}
            </Button>
            <Button data-testid="pt9-copy-button" size="sm" onClick={() => setCopyModalOpen(true)}>
              <Pencil className="tw:size-3.5" aria-hidden="true" />
              {localizedStrings['%interlinearizer_banner_copy%']}
            </Button>
          </span>
        </div>
      )}

      {isSyncLocked && !isImportView && !stringsLoading && (
        <div className={BANNER_STRIP_CLASS} data-testid="sync-locked-banner" role="status">
          <span className="tw:text-sm tw:text-muted-foreground">
            {localizedStrings['%interlinearizer_banner_syncLocked%']}
          </span>
        </div>
      )}

      {isLoaded && undismissedLostBoundaries.length > 0 && !stringsLoading && (
        <div className={BANNER_STRIP_CLASS} data-testid="lost-boundaries-banner">
          <span className="tw:text-sm tw:text-muted-foreground">
            {undismissedLostBoundaries.length === 1
              ? localizedStrings['%interlinearizer_segmentation_lostBoundaries_one%']
              : formatReplacementString(
                  localizedStrings['%interlinearizer_segmentation_lostBoundaries%'],
                  { count: undismissedLostBoundaries.length },
                )}
          </span>
          <Button
            aria-label={localizedStrings['%interlinearizer_segmentation_lostBoundaries_dismiss%']}
            className="tw:ml-auto"
            data-testid="lost-boundaries-dismiss"
            onClick={handleDismissLostBoundaries}
            size="icon"
            variant="ghost"
          >
            <X className="tw:size-4" />
          </Button>
        </div>
      )}

      {isLoaded &&
        (staleGlossCount > 0 || stalePhraseCount > 0 || staleFreeTranslationCount > 0) &&
        !stringsLoading && (
          <div className={BANNER_STRIP_CLASS} data-testid="stale-analyses-banner">
            <span className="tw:text-sm tw:text-muted-foreground">{staleNoticeMessage}</span>
            <span className="tw:ml-auto tw:flex tw:gap-2">
              {staleGlossCount > 0 && (
                <Button
                  data-testid="stale-review-glosses"
                  size="sm"
                  variant="secondary"
                  onClick={handleReviewStaleGlosses}
                >
                  {localizedStrings['%interlinearizer_staleNotice_reviewGlosses%']}
                </Button>
              )}
              {staleFreeTranslationCount > 0 && (
                <Button
                  data-testid="stale-next-free-translation"
                  size="sm"
                  variant="secondary"
                  onClick={handleNextStaleFreeTranslation}
                >
                  {localizedStrings['%interlinearizer_staleNotice_nextFreeTranslation%']}
                </Button>
              )}
            </span>
            <Button
              aria-label={localizedStrings['%interlinearizer_staleNotice_dismiss%']}
              data-testid="stale-analyses-dismiss"
              onClick={handleDismissStaleAnalyses}
              size="icon"
              variant="ghost"
            >
              <X className="tw:size-4" />
            </Button>
          </div>
        )}

      {isLoaded && !editsBlocked && unsharedLexiconLanguages.length > 0 && !stringsLoading && (
        <LexiconLanguageNotice
          className={BANNER_STRIP_CLASS}
          languages={unsharedLexiconLanguages}
          locales={interfaceLocales}
          localizedStrings={localizedStrings}
          onAdd={addLexiconLanguages}
          onDismiss={handleDismissLexiconLanguages}
        />
      )}

      <div className="tw:flex tw:flex-1 tw:min-h-0">
        <LexiconSensesProvider registry={lexiconRegistry} senses={lexiconSenses}>
          {viewArea}
        </LexiconSensesProvider>
      </div>

      <ProjectModals
        activeProject={activeProject}
        announceUndoable={announceUndoable}
        changeDraftAnalysisLanguages={changeDraftAnalysisLanguages}
        countDraftLanguageText={countLanguageText}
        subscribeToDraftEdits={subscribeToHistoryRevisions}
        defaultAnalysisLanguage={platformLanguage}
        hasUnsavedWork={hasUnsavedChanges}
        isDraftLoading={isDraftLoading}
        isSyncLocked={isSyncLocked}
        lexiconLanguages={lexiconLanguages}
        locales={interfaceLocales}
        draftViewLanguage={isImportView ? undefined : analysisLanguage}
        getDraftSnapshot={getDraftSnapshot}
        detachFromProject={detachFromProject}
        commitDraft={commitDraft}
        loadFromProject={loadFromProject}
        newDraft={newDraft}
        onCSharpStore={onCSharpStore}
        projectsOpenOnCSharpStore={projectsOpenOnCSharpStore}
        modal={modal}
        onImportPt9={() => runPt9Import('import')}
        onOpenImport={openImportedProject}
        openRequest={openRequest}
        projectId={projectId}
        setModal={setModal}
        sourceShortName={sourceShortName}
        useWebViewState={useWebViewState}
      />

      {showPt9Checking && offerProbe === 'pending' && !isSourceShortNameLoading && (
        <Pt9CheckingModal sourceShortName={sourceShortName} />
      )}

      {offerPt9Import &&
        offerProbe === 'available' &&
        !isDraftLoading &&
        !isSourceShortNameLoading &&
        modal === 'none' && (
          <Pt9ConvertPromptModal
            sourceShortName={sourceShortName}
            onYes={handlePt9OfferYes}
            onNo={handlePt9OfferNo}
          />
        )}

      {modal === 'importPt9' && (
        <Pt9ImportModal
          phase={pt9Phase}
          mode={pt9Mode === 'autoSync' ? 'sync' : pt9Mode}
          sourceShortName={sourceShortName}
          onOpen={handlePt9Open}
          onClose={handlePt9Close}
        />
      )}

      {readOnlyIntroOpen && (
        <Pt9ReadOnlyIntroModal
          onCopy={() => {
            setReadOnlyIntroOpen(false);
            setCopyModalOpen(true);
          }}
          onViewReadOnly={() => setReadOnlyIntroOpen(false)}
        />
      )}

      {copyModalOpen && (
        <CopyToEditableModal
          sourceProjectId={projectId}
          sourceShortName={sourceShortName}
          isSubmitting={copyGuard.isSubmitting}
          onSubmit={handleCopySubmit}
          onClose={() => setCopyModalOpen(false)}
        />
      )}

      {discardChangesModalOpen && (
        <DiscardChangesModal
          hasActiveBook={!!pages}
          isSubmitting={isDiscarding}
          onConfirm={handleDiscardChangesConfirm}
          onCancel={handleDiscardChangesCancel}
        />
      )}
    </div>
  );
}
