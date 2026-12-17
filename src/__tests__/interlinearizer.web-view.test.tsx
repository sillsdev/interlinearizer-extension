/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import type { WebViewProps } from '@papi/core';
import { render, screen } from '@testing-library/react';
import { mockKeyAsValueLocalizedStrings } from './components/test-helpers';
import { defaultScrRef, type ScrollGroupTuple } from './test-helpers';

jest.mock('../components/DuplicateTabNotice', () => ({
  __esModule: true,
  default: ({ webViewId }: { webViewId: string }) => (
    <div data-testid="duplicate-tab-notice">Duplicate {webViewId}</div>
  ),
}));

jest.mock('../components/InterlinearizerLoader', () => ({
  __esModule: true,
  default: ({ projectId }: { projectId: string }) => (
    <div data-testid="interlinearizer-loader">Loader for {projectId}</div>
  ),
}));

// PAPI WebView contract: the module assigns the component to globalThis.webViewComponent instead of exporting it.
require('../interlinearizer.web-view');

const InterlinearizerWebView = globalThis.webViewComponent;
if (!InterlinearizerWebView) throw new Error('webViewComponent not loaded');

/**
 * A `useWebViewState` that serves the values in `state`, and the caller's default for every other
 * key.
 */
function stateHook(state: Record<string, unknown>) {
  function useState<T>(key: string, defaultValue: T): [T, (v: T) => void, () => void];
  function useState(key: string, defaultValue: unknown): [unknown, () => void, () => void] {
    return [key in state ? state[key] : defaultValue, () => {}, () => {}];
  }
  return useState;
}

/** Builds a minimal WebViewProps for tests. */
function makeProps(projectId?: string, state: Record<string, unknown> = {}): WebViewProps {
  return {
    id: 'test-id',
    webViewType: 'interlinearizer.mainWebView',
    projectId,
    useWebViewState: stateHook(state),
    useWebViewScrollGroupScrRef: (): ScrollGroupTuple => [
      defaultScrRef,
      () => {},
      undefined,
      () => {},
      undefined,
    ],
    updateWebViewDefinition: () => true,
  };
}

describe('InterlinearizerWebView', () => {
  it('shows a prompt to open from a project when no projectId is provided', () => {
    mockKeyAsValueLocalizedStrings();
    render(<InterlinearizerWebView {...makeProps()} />);

    expect(screen.getByText('%interlinearizer_webView_noProject%')).toBeInTheDocument();
  });

  it('shows the duplicate-tab notice, given its own WebView id, instead of the loader when duplicateOf is set', () => {
    render(<InterlinearizerWebView {...makeProps('test-project-id', { duplicateOf: 'tab-a' })} />);

    expect(screen.getByTestId('duplicate-tab-notice')).toHaveTextContent('Duplicate test-id');
    expect(screen.queryByTestId('interlinearizer-loader')).not.toBeInTheDocument();
  });

  it('renders InterlinearizerLoader when a projectId is provided', () => {
    render(<InterlinearizerWebView {...makeProps('test-project-id')} />);

    expect(screen.getByTestId('interlinearizer-loader')).toHaveTextContent(
      'Loader for test-project-id',
    );
  });
});
