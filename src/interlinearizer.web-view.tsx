import type { WebViewProps } from '@papi/core';
import { useLocalizedStrings } from '@papi/frontend/react';
import DuplicateTabNotice from './components/DuplicateTabNotice';
import InterlinearizerLoader from './components/InterlinearizerLoader';

const STRING_KEYS = ['%interlinearizer_webView_noProject%'] as const satisfies `%${string}%`[];

/** Tells the user to open the WebView from a project. */
function NoProjectNotice() {
  const [localizedStrings] = useLocalizedStrings(STRING_KEYS);
  return (
    <p className="tw:text-sm tw:text-muted-foreground">
      {localizedStrings['%interlinearizer_webView_noProject%']}
    </p>
  );
}

/**
 * Root WebView component for the Interlinearizer.
 *
 * @param props.id - Identifies this WebView to the platform dialogs it opens.
 * @param props.projectId - `undefined` when the WebView is opened outside a project context.
 * @param props.useWebViewScrollGroupScrRef - Exposes the shared scroll-group scripture reference
 *   and its setter.
 * @param props.useWebViewState - Reads and writes values persisted in the WebView's saved state,
 *   which survives tab restores.
 * @param props.updateWebViewDefinition - Forwarded so the loader can toggle the tab's
 *   unsaved-changes title marker.
 */
globalThis.webViewComponent = function InterlinearizerWebView({
  id,
  projectId,
  useWebViewScrollGroupScrRef,
  useWebViewState,
  updateWebViewDefinition,
}: WebViewProps) {
  const [duplicateOf] = useWebViewState<string | undefined>('duplicateOf', undefined);
  if (projectId && duplicateOf !== undefined) return <DuplicateTabNotice webViewId={id} />;
  return (
    <div className="tw:flex tw:flex-col tw:h-full">
      {projectId ? (
        <InterlinearizerLoader
          projectId={projectId}
          webViewId={id}
          useWebViewScrollGroupScrRef={useWebViewScrollGroupScrRef}
          useWebViewState={useWebViewState}
          updateWebViewDefinition={updateWebViewDefinition}
        />
      ) : (
        <NoProjectNotice />
      )}
    </div>
  );
};
