/// <reference types="jest" />

import type { OpenWebViewOptions, SavedWebViewDefinition, WebViewDefinition } from '@papi/core';
import papiBackendMock from '@papi/backend';
import { activate, deactivate } from '@main';
import type { InterlinearizerOpenOptions } from '@main';
import type {
  DraftProject,
  PhraseAnalysisLink,
  ProjectConfig,
  RemovalPreviewRequest,
  SegmentationDelta,
  TextAnalysis,
  TokenSnapshot,
} from 'interlinearizer';
import type { CommandHandlers } from 'papi-shared-types';
import { AnalysisSessions } from '../services/analysisSessions';
import { ApprovalRuleError } from '../services/commands/approvalRule';
import * as bookService from '../services/bookService';
import { sendRepositoryCommand } from '../services/csharpHost';
import { REPOSITORY_COMMAND_PREFIX } from '../services/csharpRepository';
import { DraftRepository } from '../services/draftRepository';
import * as hostPerf from '../services/hostPerf';
import * as projectStorage from '../services/projectStorage';
import * as pt9ImportService from '../services/pt9ImportService';
import {
  type IndexDifference,
  type KeyValueStorage,
  type RepositoryCapabilities,
  UnreadableBooksError,
} from '../types/analysis-repository';
import { emptyAnalysis, emptyDraft } from '../types/empty-factories';
import { CURRENT_MODEL_VERSION } from '../types/model-version';
import type { CommandReply } from '../types/command-reply';
import { toProjectSummary } from '../types/interlinear-project-summary';
import { StoreOffError } from '../types/store-off-error';
import { isSessionKept } from '../types/session-kept';
import {
  createTestActivationContext,
  FIXTURE_STAMPS,
  GEN_1_1_BOOK,
  makeSegmentLink,
  makeStubProject,
  makeTokenLink,
  makeVerseBook,
  memoryStorage,
  seedRepository,
  silentLogger,
} from './test-helpers';

jest.mock('../services/bookService');
jest.mock('../services/csharpHost');
jest.mock('../services/hostPerf');
jest.mock('../services/projectStorage');
jest.mock('../services/pt9ImportService');

/** Shape of the Jest-mocked @papi/backend default export used in these tests. */
interface PapiBackendTestMock {
  __mockRegisterWebViewProvider: jest.Mock;
  __mockRegisterCommand: jest.Mock;
  __mockOpenWebView: jest.Mock;
  __mockSelectProject: jest.Mock;
  __mockGetOpenWebViewDefinition: jest.Mock;
  __mockOnDidOpenWebView: jest.Mock;
  __mockOnDidUpdateWebView: jest.Mock;
  __mockOnDidCloseWebView: jest.Mock;
  __mockRegisterValidator: jest.Mock;
  __mockReadUserData: jest.Mock;
  __mockWriteUserData: jest.Mock;
  __mockNotificationsSend: jest.Mock;
  __mockGetLocalizedString: jest.Mock;
  __mockGetLocalizedProjectTitle: jest.Mock;
  __mockCreateNetworkEventEmitterAsync: jest.Mock;
  __mockGetNetworkEvent: jest.Mock;
  __mockSendCommand: jest.Mock;
  __mockSettingsGet: jest.Mock;
  __mockReloadWebView: jest.Mock;
  __mockLogger: { debug: jest.Mock; error: jest.Mock; info: jest.Mock; warn: jest.Mock };
}

/**
 * Type guard for the mocked @papi/backend default export. Allows destructuring mocks without type
 * assertions.
 */
function isPapiBackendTestMock(m: unknown): m is PapiBackendTestMock {
  return (
    !!m &&
    typeof m === 'object' &&
    '__mockRegisterWebViewProvider' in m &&
    '__mockRegisterCommand' in m &&
    '__mockOpenWebView' in m &&
    '__mockSelectProject' in m &&
    '__mockGetOpenWebViewDefinition' in m &&
    '__mockOnDidOpenWebView' in m &&
    '__mockOnDidUpdateWebView' in m &&
    '__mockOnDidCloseWebView' in m &&
    '__mockRegisterValidator' in m &&
    '__mockReadUserData' in m &&
    '__mockWriteUserData' in m &&
    '__mockNotificationsSend' in m &&
    '__mockGetLocalizedString' in m &&
    '__mockGetLocalizedProjectTitle' in m &&
    '__mockCreateNetworkEventEmitterAsync' in m &&
    '__mockGetNetworkEvent' in m &&
    '__mockSendCommand' in m &&
    '__mockSettingsGet' in m &&
    '__mockReloadWebView' in m &&
    '__mockLogger' in m
  );
}

if (!isPapiBackendTestMock(papiBackendMock)) throw new Error('Expected mocked @papi/backend');
const {
  __mockRegisterWebViewProvider,
  __mockRegisterCommand,
  __mockOpenWebView,
  __mockSelectProject,
  __mockGetOpenWebViewDefinition,
  __mockOnDidOpenWebView,
  __mockOnDidUpdateWebView,
  __mockOnDidCloseWebView,
  __mockRegisterValidator,
  __mockNotificationsSend,
  __mockGetLocalizedString,
  __mockGetLocalizedProjectTitle,
  __mockCreateNetworkEventEmitterAsync,
  __mockGetNetworkEvent,
  __mockSendCommand,
  __mockSettingsGet,
  __mockReloadWebView,
  __mockLogger,
} = papiBackendMock;

function isCallable(f: unknown): f is (...args: unknown[]) => unknown {
  return typeof f === 'function';
}

type WebViewProvider = {
  getWebView(
    savedWebViewDefinition: SavedWebViewDefinition,
    openWebViewOptions: OpenWebViewOptions | undefined,
    webViewNonce?: string,
  ): Promise<WebViewDefinition | undefined>;
};

function isWebViewProvider(x: unknown): x is WebViewProvider {
  return !!x && typeof x === 'object' && 'getWebView' in x && typeof x.getWebView === 'function';
}

/** Retrieves the provider registered with the platform and asserts it exists. */
function getRegisteredProvider(): WebViewProvider {
  const raw = jest.mocked(__mockRegisterWebViewProvider).mock.calls[0]?.[1];
  if (!isWebViewProvider(raw)) throw new Error('Expected registered provider');
  return raw;
}

/**
 * Finds the handler registered for `commandName` in the most recent `activate()` call, or
 * `undefined` when that call registered none under that name.
 */
function findRegisteredHandler(commandName: string): ((...args: unknown[]) => unknown) | undefined {
  const call = jest.mocked(__mockRegisterCommand).mock.calls.find((c) => c[0] === commandName);
  const rawHandler: unknown = call?.[1];
  return isCallable(rawHandler) ? rawHandler : undefined;
}

/**
 * Activates the extension with a fresh test context and returns the handler registered for
 * `commandName`, cast to `T`.
 *
 * @throws If the handler was not registered during `activate()`.
 */
async function activateAndGetHandler<T>(commandName: string): Promise<T> {
  const context = createTestActivationContext();
  await activate(context);
  const rawHandler = findRegisteredHandler(commandName);
  if (!rawHandler) throw new Error(`Handler not found for ${commandName}`);
  // eslint-disable-next-line no-type-assertion/no-type-assertion
  return rawHandler as unknown as T;
}

/** The message of the error that refuses a draft stamped past this build's model version. */
const NEWER_DRAFT_REFUSAL =
  'Interlinearizer: draft has model version 2, which is newer than this build supports (1)';

/** The summary of a Paratext 9 import over `src-project`. */
const IMPORTED_SUMMARY = toProjectSummary({
  ...makeStubProject('import-id'),
  pt9Import: { fileHashes: {}, importedAt: '2026-02-01T00:00:00.000Z' },
});

/** Activates the extension and returns the `interlinearizer.openForWebView` handler. */
const getOpenForWebViewHandler = () =>
  activateAndGetHandler<(webViewId?: string) => Promise<string | undefined>>(
    'interlinearizer.openForWebView',
  );

/** Activates the extension and returns the `interlinearizer.createProject` handler. */
const getCreateProjectHandler = () =>
  activateAndGetHandler<
    (sourceProjectId: string, analysisLanguages: string[]) => Promise<string | undefined>
  >('interlinearizer.createProject');

/** Activates the extension and returns the `interlinearizer.deleteProject` handler. */
const getDeleteProjectHandler = () =>
  activateAndGetHandler<(id: string) => Promise<void>>('interlinearizer.deleteProject');

/** Activates the extension and returns the `interlinearizer.getProjectsForSource` handler. */
const getProjectsForSourceHandler = () =>
  activateAndGetHandler<(sourceProjectId: string) => Promise<string>>(
    'interlinearizer.getProjectsForSource',
  );

/** Activates the extension and returns the `interlinearizer.updateProjectMetadata` handler. */
const getUpdateProjectMetadataHandler = () =>
  activateAndGetHandler<
    (
      id: string,
      name: string | undefined,
      description: string | undefined,
    ) => Promise<string | undefined>
  >('interlinearizer.updateProjectMetadata');

/** Activates the extension and returns the `interlinearizer.importPt9Project` handler. */
const getImportPt9ProjectHandler = () =>
  activateAndGetHandler<(sourceProjectId: string) => Promise<string>>(
    'interlinearizer.importPt9Project',
  );

/** Activates the extension and returns the `interlinearizer.createEditableCopy` handler. */
const getCreateEditableCopyHandler = () =>
  activateAndGetHandler<(id: string, name: string, description?: string) => Promise<string>>(
    'interlinearizer.createEditableCopy',
  );

/**
 * Activates the extension, opens a session on the empty draft of `src-project`, and returns the
 * handler registered for `commandName`, cast to `T`, with the session's id.
 */
async function activateInSession<T>(commandName: string): Promise<[T, string]> {
  const { storage } = memoryStorage();
  jest
    .mocked(projectStorage.openDraftRepository)
    .mockReturnValue(new DraftRepository(storage, 'src-project', silentLogger()));
  __mockSettingsGet.mockResolvedValue(['en']);
  const handler = await activateAndGetHandler<T>(commandName);
  const openSession = findRegisteredHandler('interlinearizer.openSession');
  const { sessionId } = JSON.parse(String(await openSession?.({ sourceProjectId: 'src-project' })));
  return [handler, sessionId];
}

/**
 * Activates the extension and returns the `interlinearizer.saveDraftToProject` handler, bound to a
 * session on the draft of `src-project`.
 */
async function getSaveDraftToProjectHandler() {
  const [handler, sessionId] = await activateInSession<
    CommandHandlers['interlinearizer.saveDraftToProject']
  >('interlinearizer.saveDraftToProject');
  return (sourceProjectId: string, id: string, config?: ProjectConfig) =>
    handler(sessionId, sourceProjectId, id, config);
}

/**
 * Activates the extension and returns the `interlinearizer.saveDraftAsProject` handler, bound to a
 * session on the draft of `src-project`.
 */
async function getSaveDraftAsProjectHandler() {
  const [handler, sessionId] = await activateInSession<
    CommandHandlers['interlinearizer.saveDraftAsProject']
  >('interlinearizer.saveDraftAsProject');
  return (
    sourceProjectId: string,
    analysisLanguages: string[],
    targetProjectId?: string,
    name?: string,
    description?: string,
  ) => handler(sessionId, sourceProjectId, analysisLanguages, targetProjectId, name, description);
}

/**
 * Retrieves the callback passed to onDidOpenWebView during the most recent activate() call.
 *
 * @throws If no callback was registered (i.e. activate was not called first).
 */
function getOpenWebViewCallback(): (event: { webView: SavedWebViewDefinition }) => void {
  const cb: unknown = __mockOnDidOpenWebView.mock.calls[0]?.[0];
  if (!isCallable(cb)) throw new Error('onDidOpenWebView callback not found');
  return (event) => cb(event);
}

/**
 * Retrieves the callback passed to onDidUpdateWebView during the most recent activate() call.
 *
 * @throws If no callback was registered (i.e. activate was not called first).
 */
function getUpdateWebViewCallback(): (event: { webView: SavedWebViewDefinition }) => void {
  const cb: unknown = __mockOnDidUpdateWebView.mock.calls[0]?.[0];
  if (!isCallable(cb)) throw new Error('onDidUpdateWebView callback not found');
  return (event) => cb(event);
}

/**
 * Retrieves the callback passed to onDidCloseWebView during the most recent activate() call.
 *
 * @throws If no callback was registered (i.e. activate was not called first).
 */
function getCloseWebViewCallback(): (event: { webView: SavedWebViewDefinition }) => void {
  const cb: unknown = __mockOnDidCloseWebView.mock.calls[0]?.[0];
  if (!isCallable(cb)) throw new Error('onDidCloseWebView callback not found');
  return (event) => cb(event);
}

describe('main', () => {
  const mainWebViewType = 'interlinearizer.mainWebView';

  afterEach(() => deactivate());

  beforeEach(() => {
    __mockRegisterWebViewProvider.mockResolvedValue({ dispose: jest.fn() });
    __mockRegisterCommand.mockResolvedValue({ dispose: jest.fn() });
    __mockRegisterValidator.mockResolvedValue({ dispose: jest.fn() });
    __mockOpenWebView.mockResolvedValue('mock-webview-id');
    __mockSelectProject.mockResolvedValue(undefined);
    __mockGetOpenWebViewDefinition.mockResolvedValue(undefined);
    __mockOnDidOpenWebView.mockReturnValue(jest.fn());
    __mockOnDidUpdateWebView.mockReturnValue(jest.fn());
    __mockOnDidCloseWebView.mockReturnValue(jest.fn());
    __mockNotificationsSend.mockResolvedValue('mock-notification-id');
    __mockCreateNetworkEventEmitterAsync.mockResolvedValue({ emit: jest.fn(), dispose: jest.fn() });
    __mockGetNetworkEvent.mockReturnValue(() => jest.fn());
    jest.mocked(projectStorage.sweepPendingCleanup).mockResolvedValue(0);
    jest.mocked(projectStorage.getRememberedActiveProject).mockResolvedValue(undefined);
    jest.mocked(projectStorage.rememberActiveProject).mockResolvedValue();
    jest.mocked(projectStorage.getCSharpStore).mockResolvedValue(false);
    jest.mocked(projectStorage.setCSharpStore).mockResolvedValue();
  });

  describe('activate', () => {
    it('tells the WebView which notification was clicked to undo', async () => {
      const emitter = { emit: jest.fn(), dispose: jest.fn() };
      __mockCreateNetworkEventEmitterAsync.mockResolvedValue(emitter);
      const handler = await activateAndGetHandler<(notificationId: string) => Promise<void>>(
        'interlinearizer.undoFromNotification',
      );

      await handler('notification-1');

      expect(emitter.emit).toHaveBeenCalledWith({ notificationId: 'notification-1' });
    });

    /** Lets every pending promise callback run. */
    function nextTick() {
      return new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    }

    describe('interlinearizer.onAnalysisChanged', () => {
      /** Gives each event its own emitter, as the platform does. */
      function emittersByEvent() {
        const emitters = new Map<string, { emit: jest.Mock; dispose: jest.Mock }>();
        __mockCreateNetworkEventEmitterAsync.mockImplementation(async (eventType: string) => {
          const emitter = { emit: jest.fn(), dispose: jest.fn() };
          emitters.set(eventType, emitter);
          return emitter;
        });
        return emitters;
      }

      it("reports an edit to a watched book to the source's session", async () => {
        const reportScriptureEdit = jest
          .spyOn(AnalysisSessions.prototype, 'reportScriptureEdit')
          .mockResolvedValue();
        await activate(createTestActivationContext());
        const [listener] = jest.mocked(bookService.onBookTextChanged).mock.calls[0];

        listener('src-project', 'GEN');
        await nextTick();

        expect(reportScriptureEdit).toHaveBeenCalledWith('src-project', 'GEN');
      });

      it("logs a report to the source's session that fails", async () => {
        jest
          .spyOn(AnalysisSessions.prototype, 'reportScriptureEdit')
          .mockRejectedValue(new Error('closed'));
        await activate(createTestActivationContext());
        const [listener] = jest.mocked(bookService.onBookTextChanged).mock.calls[0];

        listener('src-project', 'GEN');
        await nextTick();

        expect(__mockLogger.warn).toHaveBeenCalledWith(
          'Interlinearizer: could not report the edit to GEN of project src-project',
          expect.any(Error),
        );
      });

      it('creates the emitter before registering any command', async () => {
        const order: string[] = [];
        __mockCreateNetworkEventEmitterAsync.mockImplementation(async (eventType: string) => {
          order.push(eventType);
          return { emit: jest.fn(), dispose: jest.fn() };
        });
        __mockRegisterCommand.mockImplementation(async (commandName: string) => {
          order.push(commandName);
          return { dispose: jest.fn() };
        });

        await activate(createTestActivationContext());

        expect(order[0]).toBe('interlinearizer.onAnalysisChanged');
      });

      it('closes the sessions and lets go of every book before disposing the emitter', async () => {
        const order: string[] = [];
        __mockCreateNetworkEventEmitterAsync.mockImplementation(async (eventType: string) => ({
          emit: jest.fn(),
          dispose: jest.fn(async () => {
            if (eventType === 'interlinearizer.onAnalysisChanged') order.push('dispose');
            return true;
          }),
        }));
        jest.spyOn(AnalysisSessions.prototype, 'closeAll').mockImplementation(async () => {
          order.push('closeAll');
        });
        jest.mocked(bookService.closeAllProjects).mockImplementation(async () => {
          order.push('closeAllProjects');
        });
        const context = createTestActivationContext();
        await activate(context);

        await context.registrations.runAllUnsubscribers();

        expect(order).toEqual(['closeAll', 'closeAllProjects', 'dispose']);
      });

      it('lets go of every book and disposes the emitter when closing the sessions fails', async () => {
        const emitters = emittersByEvent();
        jest
          .spyOn(AnalysisSessions.prototype, 'closeAll')
          .mockRejectedValue(new Error('close failed'));
        const context = createTestActivationContext();
        await activate(context);

        await context.registrations.runAllUnsubscribers();

        expect(bookService.closeAllProjects).toHaveBeenCalled();
        expect(emitters.get('interlinearizer.onAnalysisChanged')?.dispose).toHaveBeenCalled();
      });

      it('disposes the emitter when letting go of the books fails', async () => {
        const emitters = emittersByEvent();
        jest.spyOn(AnalysisSessions.prototype, 'closeAll').mockResolvedValue();
        jest.mocked(bookService.closeAllProjects).mockRejectedValue(new Error('release failed'));
        const context = createTestActivationContext();
        await activate(context);

        await context.registrations.runAllUnsubscribers();

        expect(emitters.get('interlinearizer.onAnalysisChanged')?.dispose).toHaveBeenCalled();
      });

      it('disposes the emitter and stops listening on deactivation', async () => {
        const emitters = emittersByEvent();
        const unsubscribers = [
          jest.fn(() => true),
          jest.fn(() => true),
          jest.fn(() => true),
          jest.fn(() => true),
        ];
        jest.mocked(bookService.onBookTextChanged).mockReturnValue(unsubscribers[0]);
        jest.mocked(bookService.onBookRead).mockReturnValue(unsubscribers[1]);
        jest.mocked(bookService.onTextRead).mockReturnValue(unsubscribers[2]);
        jest.mocked(bookService.onTextReadProgress).mockReturnValue(unsubscribers[3]);
        const context = createTestActivationContext();
        await activate(context);

        await context.registrations.runAllUnsubscribers();

        expect(emitters.get('interlinearizer.onAnalysisChanged')?.dispose).toHaveBeenCalled();
        unsubscribers.forEach((unsubscribe) => expect(unsubscribe).toHaveBeenCalled());
      });
    });

    describe('Send/Receive write lock', () => {
      /** Captures the handler that activation subscribes to the write lock's event. */
      function captureLockHandler(): { current?: (snapshot: unknown) => void } {
        const captured: { current?: (snapshot: unknown) => void } = {};
        __mockGetNetworkEvent.mockImplementation((eventType: string) => {
          if (eventType !== 'paratextBibleSendReceive.onSyncWriteLockChanged')
            return () => jest.fn();
          return (handler: (snapshot: unknown) => void) => {
            captured.current = handler;
            return jest.fn();
          };
        });
        return captured;
      }

      /**
       * Activates the extension and opens a session on `src-project`, returning a call that undoes
       * in it.
       */
      async function undoInSession(): Promise<() => Promise<string | undefined>> {
        const [undoEdit, sessionId] = await activateInSession<
          CommandHandlers['interlinearizer.undoEdit']
        >('interlinearizer.undoEdit');
        return () => undoEdit({ sessionId });
      }

      const REFUSAL = 'read-only while Send/Receive runs';

      it('refuses an undo in a source that the event names', async () => {
        const handler = captureLockHandler();
        const undo = await undoInSession();

        handler.current?.({ isBlocking: true, projectIds: ['SRC-PROJECT'] });

        await expect(undo()).rejects.toThrow(REFUSAL);
      });

      it('starts from the snapshot that the platform reports', async () => {
        __mockSendCommand.mockResolvedValue({ isBlocking: true, projectIds: ['src-project'] });
        const undo = await undoInSession();
        await new Promise(process.nextTick);

        await expect(undo()).rejects.toThrow(REFUSAL);
        expect(__mockSendCommand).toHaveBeenCalledWith(
          'paratextBibleSendReceive.getAutoSyncBlocking',
        );
      });
    });

    describe('re-anchoring', () => {
      const book = GEN_1_1_BOOK;

      it("re-anchors each book read to the source's session", async () => {
        const reanchorBook = jest
          .spyOn(AnalysisSessions.prototype, 'reanchorBook')
          .mockResolvedValue(undefined);
        await activate(createTestActivationContext());
        const [listener] = jest.mocked(bookService.onBookRead).mock.calls[0];

        listener('src-project', book, true);

        expect(reanchorBook).toHaveBeenCalledWith('src-project', book, true);
      });

      it('logs a re-anchor that fails', async () => {
        jest
          .spyOn(AnalysisSessions.prototype, 'reanchorBook')
          .mockRejectedValue(new Error('disk full'));
        await activate(createTestActivationContext());
        const [listener] = jest.mocked(bookService.onBookRead).mock.calls[0];

        listener('src-project', book, false);
        await nextTick();

        expect(__mockLogger.warn).toHaveBeenCalledWith(
          'Interlinearizer: could not re-anchor GEN of project src-project',
          expect.any(Error),
        );
      });

      it("re-anchors the books the text lacks to the source's session", async () => {
        const reanchorMissingBooks = jest
          .spyOn(AnalysisSessions.prototype, 'reanchorMissingBooks')
          .mockResolvedValue(undefined);
        await activate(createTestActivationContext());
        const [listener] = jest.mocked(bookService.onTextRead).mock.calls[0];

        listener('src-project', ['GEN']);

        expect(reanchorMissingBooks).toHaveBeenCalledWith('src-project', ['GEN']);
      });

      it('logs a re-anchor of the books the text lacks that fails', async () => {
        jest
          .spyOn(AnalysisSessions.prototype, 'reanchorMissingBooks')
          .mockRejectedValue(new Error('disk full'));
        await activate(createTestActivationContext());
        const [listener] = jest.mocked(bookService.onTextRead).mock.calls[0];

        listener('src-project', ['GEN']);
        await nextTick();

        expect(__mockLogger.warn).toHaveBeenCalledWith(
          'Interlinearizer: could not re-anchor the books project src-project lacks',
          expect.any(Error),
        );
      });
    });

    describe('whole-text read progress', () => {
      it("reports the read's progress through the source's session", async () => {
        const reportTextReadProgress = jest
          .spyOn(AnalysisSessions.prototype, 'reportTextReadProgress')
          .mockResolvedValue(undefined);
        await activate(createTestActivationContext());
        const [listener] = jest.mocked(bookService.onTextReadProgress).mock.calls[0];

        listener('src-project', true);

        expect(reportTextReadProgress).toHaveBeenCalledWith('src-project', true);
      });

      it('logs a progress report that fails', async () => {
        jest
          .spyOn(AnalysisSessions.prototype, 'reportTextReadProgress')
          .mockRejectedValue(new Error('closing'));
        await activate(createTestActivationContext());
        const [listener] = jest.mocked(bookService.onTextReadProgress).mock.calls[0];

        listener('src-project', false);
        await nextTick();

        expect(__mockLogger.warn).toHaveBeenCalledWith(
          'Interlinearizer: could not report how far the text of project src-project is read',
          expect.any(Error),
        );
      });
    });

    it('registers the WebView provider with a callable getWebView handler', async () => {
      const context = createTestActivationContext();
      await activate(context);

      const raw: unknown = jest.mocked(__mockRegisterWebViewProvider).mock.calls[0]?.[1];
      expect(isWebViewProvider(raw)).toBe(true);
    });

    it('runs the pending-cleanup sweep with the execution token', async () => {
      const context = createTestActivationContext();

      await activate(context);

      expect(jest.mocked(projectStorage.sweepPendingCleanup)).toHaveBeenCalledWith(
        context.executionToken,
      );
    });

    it('logs but does not fail activation when the pending-cleanup sweep rejects', async () => {
      jest
        .mocked(projectStorage.sweepPendingCleanup)
        .mockRejectedValue(new Error('sweep exploded'));
      const context = createTestActivationContext();

      await expect(activate(context)).resolves.toBeUndefined();

      // The rejection resolves on a later microtask than activate()'s synchronous body, so let the
      // fire-and-forget catch handler run before asserting it logged.
      await Promise.resolve();
      expect(__mockLogger.error).toHaveBeenCalledWith(
        expect.stringContaining('pending-cleanup sweep failed'),
        expect.any(Error),
      );
    });

    it('registers the interlinearizer.openForWebView command with a callable handler', async () => {
      const context = createTestActivationContext();
      await activate(context);

      const handler = findRegisteredHandler('interlinearizer.openForWebView');
      expect(handler).toBeDefined();
      expect(typeof handler).toBe('function');
    });

    it('registers all expected commands and subscriptions', async () => {
      const context = createTestActivationContext();

      await activate(context);

      const registeredCommands = jest.mocked(__mockRegisterCommand).mock.calls.map((c) => c[0]);
      expect(registeredCommands).toEqual(
        expect.arrayContaining([
          'interlinearizer.openForWebView',
          'interlinearizer.createProject',
          'interlinearizer.saveDraftToProject',
          'interlinearizer.saveDraftAsProject',
          'interlinearizer.getProjectsForSource',
          'interlinearizer.getBookOutline',
          'interlinearizer.getStaleSummary',
          'interlinearizer.getSegments',
          'interlinearizer.getTextReadStatus',
          'interlinearizer.retryTextRead',
          'interlinearizer.getCatalogRows',
          'interlinearizer.countUsages',
          'interlinearizer.getSelectionSummary',
          'interlinearizer.getCatalogRowsByIds',
          'interlinearizer.getHomographRows',
          'interlinearizer.getConcordance',
          'interlinearizer.openSession',
          'interlinearizer.closeSession',
          'interlinearizer.setAnalysisLanguage',
          'interlinearizer.setSaveTarget',
          'interlinearizer.detachFromProject',
          'interlinearizer.undoEdit',
          'interlinearizer.redoEdit',
          'interlinearizer.checkIndexes',
          'interlinearizer.getDraftEnvelope',
          'interlinearizer.writeGloss',
          'interlinearizer.approveAnalysisForToken',
          'interlinearizer.writeMorphemes',
          'interlinearizer.deleteMorphemes',
          'interlinearizer.writeMorphemeGloss',
          'interlinearizer.discardStaleAnalysis',
          'interlinearizer.reapplyStaleAnalysis',
          'interlinearizer.keepStaleFreeTranslation',
          'interlinearizer.discardStaleFreeTranslation',
          'interlinearizer.createPhrase',
          'interlinearizer.updatePhrase',
          'interlinearizer.deletePhrase',
          'interlinearizer.mergePhrases',
          'interlinearizer.writePhraseGloss',
          'interlinearizer.approvePhrase',
          'interlinearizer.splitPhrase',
          'interlinearizer.writeSegmentFreeTranslation',
          'interlinearizer.mergeSegments',
          'interlinearizer.splitSegment',
          'interlinearizer.moveBoundary',
          'interlinearizer.openSelectProjectModal',
          'interlinearizer.openNewProjectModal',
          'interlinearizer.openCopyToEditableModal',
          'interlinearizer.openProjectInfoModal',
          'interlinearizer.openDeleteProjectModal',
          'interlinearizer.openAnalysisCatalog',
          'interlinearizer.openConcordance',
          'interlinearizer.undo',
          'interlinearizer.redo',
          'interlinearizer.undoFromNotification',
          'interlinearizer.updateProjectMetadata',
          'interlinearizer.changeAnalysisLanguages',
          'interlinearizer.countLanguageText',
          'interlinearizer.deleteProject',
        ]),
      );
      expect(__mockRegisterWebViewProvider).toHaveBeenCalledWith(
        'interlinearizer.mainWebView',
        expect.any(Object),
      );
    });

    it('adds every created registration to the activation context for disposal', async () => {
      const context = createTestActivationContext();

      await activate(context);

      // Every registration must reach the context for disposal: WebView provider, each command,
      // validator, and network event, and the two lifecycle subscriptions. Deriving the count from
      // mock calls stays resilient as commands are added or removed.
      const expectedRegistrationCount =
        __mockRegisterWebViewProvider.mock.calls.length +
        __mockRegisterCommand.mock.calls.length +
        __mockRegisterValidator.mock.calls.length +
        __mockCreateNetworkEventEmitterAsync.mock.calls.length +
        __mockGetNetworkEvent.mock.calls.length +
        __mockOnDidOpenWebView.mock.calls.length +
        __mockOnDidUpdateWebView.mock.calls.length +
        __mockOnDidCloseWebView.mock.calls.length;
      expect(context.registrations.unsubscribers.size).toBe(expectedRegistrationCount);
    });

    it('disposes the commands registered before a registration that fails', async () => {
      const unsubscribers: jest.Mock[] = [];
      __mockRegisterCommand.mockImplementation(async (commandName: string) => {
        if (commandName === 'interlinearizer.writeGloss') throw new Error('registration failed');
        const unsubscriber = jest.fn(async () => true);
        unsubscribers.push(unsubscriber);
        return unsubscriber;
      });
      const context = createTestActivationContext();

      await expect(activate(context)).rejects.toThrow('registration failed');
      await context.registrations.runAllUnsubscribers();

      expect(unsubscribers.length).toBeGreaterThan(0);
      unsubscribers.forEach((unsubscribe) => expect(unsubscribe).toHaveBeenCalled());
    });

    it('logs activation start and finish', async () => {
      const context = createTestActivationContext();

      await activate(context);

      expect(__mockLogger.debug).toHaveBeenCalledWith('Interlinearizer extension is activating!');
      expect(__mockLogger.debug).toHaveBeenCalledWith(
        'Interlinearizer extension finished activating!',
      );
    });
  });

  describe('mainWebViewProvider.getWebView', () => {
    const myProjectOptions: InterlinearizerOpenOptions = { projectId: 'my-project' };

    beforeEach(() => {
      __mockGetLocalizedProjectTitle.mockResolvedValue('Interlinearizer: WEB');
    });

    it('returns WebView definition when webViewType matches', async () => {
      const context = createTestActivationContext();

      await activate(context);

      const provider = getRegisteredProvider();
      const savedWebView: SavedWebViewDefinition = {
        id: 'test-webview-id',
        webViewType: mainWebViewType,
      };

      const result = await provider.getWebView(savedWebView, {});

      expect(result).toMatchObject({
        ...savedWebView,
        title: 'Interlinearizer',
        content: expect.any(Function),
        styles: '',
      });
    });

    it('propagates projectId from options into the WebView definition', async () => {
      const context = createTestActivationContext();
      await activate(context);

      const provider = getRegisteredProvider();
      const savedWebView: SavedWebViewDefinition = {
        id: 'test-webview-id',
        webViewType: mainWebViewType,
      };

      const options: InterlinearizerOpenOptions = { projectId: 'my-project' };
      const result = await provider.getWebView(savedWebView, options);

      expect(result).toMatchObject({ projectId: 'my-project' });
    });

    it('carries the convert offer flag into the WebView state on an explicit open', async () => {
      const context = createTestActivationContext();
      await activate(context);

      const provider = getRegisteredProvider();
      const savedWebView: SavedWebViewDefinition = {
        id: 'test-webview-id',
        webViewType: mainWebViewType,
      };

      const options: InterlinearizerOpenOptions = { offerPt9Import: true };
      const result = await provider.getWebView(savedWebView, options);

      expect(result?.state).toEqual({ offerPt9Import: true });
    });

    it('carries the remembered active project into the WebView state on an explicit open', async () => {
      const context = createTestActivationContext();
      await activate(context);
      const activeProject = toProjectSummary(makeStubProject('interlinear-1'));

      const provider = getRegisteredProvider();
      const savedWebView: SavedWebViewDefinition = {
        id: 'test-webview-id',
        webViewType: mainWebViewType,
      };

      const options: InterlinearizerOpenOptions = { offerPt9Import: false, activeProject };
      const result = await provider.getWebView(savedWebView, options);

      expect(result?.state).toEqual({ offerPt9Import: false, activeProject });
    });

    it('keeps the stored WebView state on a tab restore', async () => {
      const context = createTestActivationContext();
      await activate(context);
      const activeProject = toProjectSummary(makeStubProject('interlinear-1'));

      const provider = getRegisteredProvider();
      const savedWebView: SavedWebViewDefinition = {
        id: 'test-webview-id',
        webViewType: mainWebViewType,
        state: { activeProject },
      };

      const result = await provider.getWebView(savedWebView, undefined);

      expect(result?.state).toEqual({ activeProject });
    });

    it('falls back to savedWebView.projectId when options has no projectId', async () => {
      const context = createTestActivationContext();
      await activate(context);

      const provider = getRegisteredProvider();
      const savedWebView: SavedWebViewDefinition = {
        id: 'test-webview-id',
        webViewType: mainWebViewType,
        projectId: 'saved-project',
      };

      const result = await provider.getWebView(savedWebView, {});

      expect(result).toMatchObject({ projectId: 'saved-project' });
    });

    it('marks a tab restored onto a project another tab holds as a duplicate of it', async () => {
      await activate(createTestActivationContext());
      getUpdateWebViewCallback()({
        webView: { id: 'tab-a', webViewType: mainWebViewType, projectId: 'my-project' },
      });

      const result = await getRegisteredProvider().getWebView(
        { id: 'tab-b', webViewType: mainWebViewType, projectId: 'my-project' },
        {},
      );

      expect(result?.state).toEqual({ duplicateOf: 'tab-a' });
    });

    it('titles a duplicate without offering its saved title', async () => {
      await activate(createTestActivationContext());
      getUpdateWebViewCallback()({
        webView: { id: 'tab-a', webViewType: mainWebViewType, projectId: 'my-project' },
      });

      await getRegisteredProvider().getWebView(
        {
          id: 'tab-b',
          webViewType: mainWebViewType,
          projectId: 'my-project',
          title: 'Interlinearizer: saved',
        },
        {},
      );

      expect(__mockGetLocalizedProjectTitle).toHaveBeenCalledWith({
        localizeKey: '%interlinearizer_tabTitle%',
        projectId: 'my-project',
      });
    });

    it('lets a duplicate take the project once the tab holding it closes', async () => {
      await activate(createTestActivationContext());
      const provider = getRegisteredProvider();
      await provider.getWebView({ id: 'tab-a', webViewType: mainWebViewType }, myProjectOptions);
      getCloseWebViewCallback()({
        webView: { id: 'tab-a', webViewType: mainWebViewType, projectId: 'my-project' },
      });

      const result = await provider.getWebView(
        {
          id: 'tab-b',
          webViewType: mainWebViewType,
          projectId: 'my-project',
          state: { duplicateOf: 'tab-a' },
        },
        {},
      );

      expect(result?.state).toEqual({});
    });

    describe('when the tab holding a project closes', () => {
      /** Serves `tab-a` the project, then `tab-b` as its duplicate. */
      async function serveDuplicate() {
        await activate(createTestActivationContext());
        const provider = getRegisteredProvider();
        await provider.getWebView({ id: 'tab-a', webViewType: mainWebViewType }, myProjectOptions);
        await provider.getWebView({ id: 'tab-b', webViewType: mainWebViewType }, myProjectOptions);
      }

      /** Reports that tab `id` on the project has closed. */
      function close(id: string) {
        getCloseWebViewCallback()({
          webView: { id, webViewType: mainWebViewType, projectId: 'my-project' },
        });
      }

      it('serves a duplicate afresh, so that it takes the project over', async () => {
        __mockReloadWebView.mockResolvedValue('tab-b');
        await serveDuplicate();

        close('tab-a');

        expect(__mockReloadWebView).toHaveBeenCalledWith(mainWebViewType, 'tab-b', {
          bringToFront: false,
        });
      });

      it('serves no duplicate that closed first', async () => {
        await serveDuplicate();
        close('tab-b');

        close('tab-a');

        expect(__mockReloadWebView).not.toHaveBeenCalled();
      });

      it('logs a duplicate that cannot be served afresh', async () => {
        __mockReloadWebView.mockRejectedValue(new Error('gone'));
        await serveDuplicate();

        close('tab-a');
        await new Promise((resolve) => {
          setTimeout(resolve, 0);
        });

        expect(__mockLogger.warn).toHaveBeenCalledWith(
          'Interlinearizer: could not hand my-project to another tab',
          expect.any(Error),
        );
      });

      it('retries serving a duplicate whose reload failed once the next holder closes', async () => {
        __mockReloadWebView.mockRejectedValueOnce(new Error('gone')).mockResolvedValue('tab-b');
        await serveDuplicate();
        close('tab-a');
        await getRegisteredProvider().getWebView(
          { id: 'tab-c', webViewType: mainWebViewType },
          myProjectOptions,
        );

        close('tab-c');

        expect(__mockReloadWebView).toHaveBeenCalledTimes(2);
        expect(__mockReloadWebView).toHaveBeenLastCalledWith(mainWebViewType, 'tab-b', {
          bringToFront: false,
        });
      });
    });

    it("titles the WebView from the project's localized title, offering its saved title as a fallback", async () => {
      await activate(createTestActivationContext());

      const savedWebView: SavedWebViewDefinition = {
        id: 'test-webview-id',
        webViewType: mainWebViewType,
        title: 'Interlinearizer: saved',
      };

      const result = await getRegisteredProvider().getWebView(savedWebView, myProjectOptions);

      expect(__mockGetLocalizedProjectTitle).toHaveBeenCalledWith({
        localizeKey: '%interlinearizer_tabTitle%',
        projectId: 'my-project',
        savedWebView,
      });
      expect(result?.title).toBe('Interlinearizer: WEB');
    });

    it('throws when webViewType does not match', async () => {
      const context = createTestActivationContext();

      await activate(context);

      const provider = getRegisteredProvider();
      const savedWebView: SavedWebViewDefinition = {
        id: 'other-id',
        webViewType: 'other.webView',
      };

      await expect(provider.getWebView(savedWebView, {})).rejects.toThrow(
        `${mainWebViewType} provider received request to provide a ${savedWebView.webViewType} WebView`,
      );
    });

    it('falls back to savedWebView.projectId when options is undefined', async () => {
      const context = createTestActivationContext();
      await activate(context);

      const provider = getRegisteredProvider();
      const savedWebView: SavedWebViewDefinition = {
        id: 'test-webview-id',
        webViewType: mainWebViewType,
        projectId: 'saved-project',
      };

      const result = await provider.getWebView(savedWebView, undefined);

      expect(result).toMatchObject({ projectId: 'saved-project' });
    });
  });

  describe('interlinearizer.openForWebView command', () => {
    it('looks up the projectId from the given WebView and opens the Interlinearizer', async () => {
      __mockGetOpenWebViewDefinition.mockResolvedValue({
        id: 'some-webview',
        webViewType: 'someExtension.view',
        projectId: 'project-from-webview',
      });
      const openForWebView = await getOpenForWebViewHandler();

      await openForWebView('some-webview');

      expect(__mockGetOpenWebViewDefinition).toHaveBeenCalledWith('some-webview');
      expect(__mockSelectProject).not.toHaveBeenCalled();
      expect(__mockOpenWebView).toHaveBeenCalledWith(
        mainWebViewType,
        expect.anything(),
        expect.objectContaining({ projectId: 'project-from-webview' }),
      );
    });

    it('opens the Interlinearizer right after the given WebView, in its tab group', async () => {
      __mockGetOpenWebViewDefinition.mockResolvedValue({
        id: 'editor-webview',
        webViewType: 'platformScriptureEditor.react',
        projectId: 'project-from-webview',
      });
      const openForWebView = await getOpenForWebViewHandler();

      await openForWebView('editor-webview');

      expect(__mockOpenWebView).toHaveBeenCalledWith(
        mainWebViewType,
        { type: 'panel', direction: 'after-tab', targetTabId: 'editor-webview' },
        expect.anything(),
      );
    });

    it('passes the convert offer computed for a fresh tab into the open options', async () => {
      __mockGetOpenWebViewDefinition.mockResolvedValue({
        id: 'some-webview',
        webViewType: 'someExtension.view',
        projectId: 'project-from-webview',
      });
      jest.mocked(pt9ImportService.hasNoInterlinearizerState).mockResolvedValue(true);
      const openForWebView = await getOpenForWebViewHandler();

      await openForWebView('some-webview');

      expect(jest.mocked(pt9ImportService.hasNoInterlinearizerState)).toHaveBeenCalledWith(
        expect.anything(),
        'project-from-webview',
      );
      expect(__mockOpenWebView).toHaveBeenCalledWith(
        mainWebViewType,
        expect.anything(),
        expect.objectContaining({ offerPt9Import: true }),
      );
    });

    it('opens a new tab on the project its source last had active', async () => {
      __mockGetOpenWebViewDefinition.mockResolvedValue({
        id: 'some-webview',
        webViewType: 'someExtension.view',
        projectId: 'project-from-webview',
      });
      const activeProject = toProjectSummary(makeStubProject('interlinear-1'));
      jest.mocked(projectStorage.getRememberedActiveProject).mockResolvedValue(activeProject);
      const openForWebView = await getOpenForWebViewHandler();

      await openForWebView('some-webview');

      expect(jest.mocked(projectStorage.getRememberedActiveProject)).toHaveBeenCalledWith(
        expect.anything(),
        'project-from-webview',
      );
      expect(__mockOpenWebView).toHaveBeenCalledWith(
        mainWebViewType,
        expect.anything(),
        expect.objectContaining({ activeProject }),
      );
    });

    it('opens a new tab on no project when the remembered one cannot be read', async () => {
      __mockGetOpenWebViewDefinition.mockResolvedValue({
        id: 'some-webview',
        webViewType: 'someExtension.view',
        projectId: 'project-from-webview',
      });
      jest
        .mocked(projectStorage.getRememberedActiveProject)
        .mockRejectedValue(new Error('disk full'));
      const openForWebView = await getOpenForWebViewHandler();

      await openForWebView('some-webview');

      expect(__mockLogger.error).toHaveBeenCalledWith(
        'Interlinearizer: failed to read the remembered active project',
        expect.any(Error),
      );
      expect(__mockOpenWebView).toHaveBeenCalledWith(
        mainWebViewType,
        expect.anything(),
        expect.objectContaining({ activeProject: undefined }),
      );
    });

    it('forgets the remembered project when a tab opens without it after a failed read', async () => {
      __mockGetOpenWebViewDefinition.mockResolvedValue({
        id: 'some-webview',
        webViewType: 'someExtension.view',
        projectId: 'project-from-webview',
      });
      jest
        .mocked(projectStorage.getRememberedActiveProject)
        .mockRejectedValue(new Error('disk full'));
      const openForWebView = await getOpenForWebViewHandler();
      await openForWebView('some-webview');

      getOpenWebViewCallback()({
        webView: { id: 'new-tab', webViewType: mainWebViewType, projectId: 'project-from-webview' },
      });

      expect(jest.mocked(projectStorage.rememberActiveProject)).toHaveBeenCalledWith(
        expect.anything(),
        'project-from-webview',
        undefined,
      );
    });

    it('shows a project picker when the WebView has no projectId', async () => {
      __mockGetOpenWebViewDefinition.mockResolvedValue({
        id: 'some-webview',
        webViewType: 'someExtension.view',
      });
      __mockSelectProject.mockResolvedValue('picker-project');
      const openForWebView = await getOpenForWebViewHandler();

      await openForWebView('some-webview');

      expect(__mockSelectProject).toHaveBeenCalledTimes(1);
      expect(__mockOpenWebView).toHaveBeenCalledWith(
        mainWebViewType,
        expect.anything(),
        expect.objectContaining({ projectId: 'picker-project' }),
      );
    });

    it('shows a project picker when the WebView definition is not found', async () => {
      __mockGetOpenWebViewDefinition.mockResolvedValue(undefined);
      __mockSelectProject.mockResolvedValue('picker-project');
      const openForWebView = await getOpenForWebViewHandler();

      await openForWebView('nonexistent-webview');

      expect(__mockSelectProject).toHaveBeenCalledTimes(1);
    });

    it('shows a project picker when no webViewId is provided', async () => {
      __mockSelectProject.mockResolvedValue('picker-project');
      const openForWebView = await getOpenForWebViewHandler();

      await openForWebView();

      expect(__mockGetOpenWebViewDefinition).not.toHaveBeenCalled();
      expect(__mockSelectProject).toHaveBeenCalledTimes(1);
      expect(__mockSelectProject).toHaveBeenCalledWith(
        expect.objectContaining({ includeProjectInterfaces: '^platformScripture\\.USJ_Book$' }),
      );
      expect(__mockOpenWebView).toHaveBeenCalledWith(
        mainWebViewType,
        undefined,
        expect.objectContaining({ projectId: 'picker-project' }),
      );
    });

    it('returns undefined when the user cancels the project picker', async () => {
      __mockGetOpenWebViewDefinition.mockResolvedValue(undefined);
      __mockSelectProject.mockResolvedValue(undefined);
      const openForWebView = await getOpenForWebViewHandler();

      const result = await openForWebView('some-webview');

      expect(result).toBeUndefined();
      expect(__mockOpenWebView).not.toHaveBeenCalled();
    });

    it('returns the WebView ID when the Interlinearizer opens successfully', async () => {
      __mockGetOpenWebViewDefinition.mockResolvedValue({
        id: 'src-webview',
        webViewType: 'someExtension.view',
        projectId: 'my-project',
      });
      __mockOpenWebView.mockResolvedValue('interlinearizer-webview-id');
      const openForWebView = await getOpenForWebViewHandler();

      const result = await openForWebView('src-webview');

      expect(result).toBe('interlinearizer-webview-id');
    });

    it('propagates errors thrown by selectProject', async () => {
      __mockGetOpenWebViewDefinition.mockResolvedValue(undefined);
      __mockSelectProject.mockRejectedValue(new Error('picker failed'));
      const openForWebView = await getOpenForWebViewHandler();

      await expect(openForWebView('some-webview')).rejects.toThrow('picker failed');
    });
  });

  describe('interlinearizer.createProject command', () => {
    const mockCreateProject = jest.mocked(projectStorage.createProject);
    const stubProject = makeStubProject('new-project-id');

    it('registers the interlinearizer.createProject command', async () => {
      const context = createTestActivationContext();

      await activate(context);

      expect(__mockRegisterCommand).toHaveBeenCalledWith(
        'interlinearizer.createProject',
        expect.any(Function),
        expect.any(Object),
        undefined,
      );
    });

    it("delegates to projectStorage.createProject and returns the project's summary", async () => {
      mockCreateProject.mockResolvedValue(stubProject);
      const handler = await getCreateProjectHandler();

      const result = await handler('src-project', ['en']);

      expect(mockCreateProject).toHaveBeenCalledWith(
        expect.anything(),
        'src-project',
        ['en'],
        undefined,
        undefined,
        undefined,
      );
      expect(JSON.parse(result ?? '')).toStrictEqual(toProjectSummary(stubProject));
    });

    it('does not show a project picker dialog', async () => {
      mockCreateProject.mockResolvedValue(stubProject);
      const handler = await getCreateProjectHandler();

      await handler('src-project', ['en']);

      expect(__mockSelectProject).not.toHaveBeenCalled();
    });

    it('logs the error, sends an error notification, and rethrows when storage fails', async () => {
      mockCreateProject.mockRejectedValue(new Error('disk full'));
      const handler = await getCreateProjectHandler();

      await expect(handler('src-project', ['en'])).rejects.toThrow('disk full');
      expect(__mockLogger.error).toHaveBeenCalledWith(
        'Interlinearizer: failed to create project',
        expect.any(Error),
      );
      expect(__mockNotificationsSend).toHaveBeenCalledWith(
        expect.objectContaining({ severity: 'error' }),
      );
    });
  });

  describe('WebView lifecycle event subscriptions', () => {
    it('subscribes to onDidOpenWebView, onDidUpdateWebView, and onDidCloseWebView during activation', async () => {
      const context = createTestActivationContext();

      await activate(context);

      expect(__mockOnDidOpenWebView).toHaveBeenCalledTimes(1);
      expect(__mockOnDidUpdateWebView).toHaveBeenCalledTimes(1);
      expect(__mockOnDidCloseWebView).toHaveBeenCalledTimes(1);
    });

    it('subscribes to WebView events before registering the WebView provider', async () => {
      const context = createTestActivationContext();

      await activate(context);

      const [providerOrder] = __mockRegisterWebViewProvider.mock.invocationCallOrder;
      expect(__mockOnDidUpdateWebView.mock.invocationCallOrder[0]).toBeLessThan(providerOrder);
      expect(__mockOnDidCloseWebView.mock.invocationCallOrder[0]).toBeLessThan(providerOrder);
    });

    it('leaves the WebView event subscriptions for disposal when provider registration fails', async () => {
      __mockRegisterWebViewProvider.mockRejectedValue(new Error('provider taken'));
      const unsubscribers = [jest.fn(), jest.fn(), jest.fn()];
      __mockOnDidOpenWebView.mockReturnValue(unsubscribers[0]);
      __mockOnDidUpdateWebView.mockReturnValue(unsubscribers[1]);
      __mockOnDidCloseWebView.mockReturnValue(unsubscribers[2]);
      const context = createTestActivationContext();

      await expect(activate(context)).rejects.toThrow('provider taken');
      await context.registrations.runAllUnsubscribers();

      unsubscribers.forEach((unsubscriber) => expect(unsubscriber).toHaveBeenCalled());
    });

    describe('onDidUpdateWebView callback', () => {
      it('adds a restored webView to the project map so opens reuse its tab', async () => {
        __mockSelectProject.mockResolvedValue('my-project');
        const context = createTestActivationContext();
        await activate(context);

        getUpdateWebViewCallback()({
          webView: { id: 'restored-tab', webViewType: mainWebViewType, projectId: 'my-project' },
        });

        await findRegisteredHandler('interlinearizer.openForWebView')?.();
        expect(__mockOpenWebView).toHaveBeenCalledWith(
          mainWebViewType,
          undefined,
          expect.objectContaining({ existingId: 'restored-tab', projectId: 'my-project' }),
        );
      });

      it('leaves the remembered active project alone when a duplicate reports an update', async () => {
        const activeProject = toProjectSummary(makeStubProject('interlinear-1'));
        await activate(createTestActivationContext());
        getUpdateWebViewCallback()({
          webView: {
            id: 'tab-a',
            webViewType: mainWebViewType,
            projectId: 'my-project',
            state: { activeProject },
          },
        });

        getUpdateWebViewCallback()({
          webView: {
            id: 'tab-b',
            webViewType: mainWebViewType,
            projectId: 'my-project',
            state: {},
          },
        });

        expect(jest.mocked(projectStorage.rememberActiveProject)).toHaveBeenCalledTimes(1);
        expect(jest.mocked(projectStorage.rememberActiveProject)).toHaveBeenCalledWith(
          expect.anything(),
          'my-project',
          'interlinear-1',
        );
      });

      it("lets go of a restored project's book when its WebView closes", async () => {
        const context = createTestActivationContext();
        await activate(context);

        getUpdateWebViewCallback()({
          webView: { id: 'restored-tab', webViewType: mainWebViewType, projectId: 'my-project' },
        });
        getCloseWebViewCallback()({
          webView: { id: 'restored-tab', webViewType: mainWebViewType, projectId: 'my-project' },
        });

        expect(bookService.closeProject).toHaveBeenCalledWith('my-project');
      });
    });

    describe('onDidOpenWebView callback', () => {
      it('adds the webView to the project map so subsequent opens reuse the existing tab', async () => {
        __mockSelectProject.mockResolvedValue('my-project');
        const context = createTestActivationContext();
        await activate(context);

        getOpenWebViewCallback()({
          webView: { id: 'tab-from-event', webViewType: mainWebViewType, projectId: 'my-project' },
        });

        await findRegisteredHandler('interlinearizer.openForWebView')?.();
        expect(__mockOpenWebView).toHaveBeenCalledWith(
          mainWebViewType,
          undefined,
          expect.objectContaining({ existingId: 'tab-from-event', projectId: 'my-project' }),
        );
      });

      it('does not compute the convert offer when reusing an existing tab', async () => {
        __mockSelectProject.mockResolvedValue('my-project');
        const context = createTestActivationContext();
        await activate(context);
        getOpenWebViewCallback()({
          webView: { id: 'tab-from-event', webViewType: mainWebViewType, projectId: 'my-project' },
        });

        await findRegisteredHandler('interlinearizer.openForWebView')?.();

        expect(jest.mocked(pt9ImportService.hasNoInterlinearizerState)).not.toHaveBeenCalled();
        expect(jest.mocked(projectStorage.getRememberedActiveProject)).not.toHaveBeenCalled();
        expect(__mockOpenWebView).toHaveBeenCalledWith(
          mainWebViewType,
          undefined,
          expect.not.objectContaining({ offerPt9Import: expect.anything() }),
        );
      });

      it('ignores webViews with a non-matching webViewType', async () => {
        __mockSelectProject.mockResolvedValue('my-project');
        const context = createTestActivationContext();
        await activate(context);

        getOpenWebViewCallback()({
          webView: { id: 'other-tab', webViewType: 'other.webView', projectId: 'my-project' },
        });

        await findRegisteredHandler('interlinearizer.openForWebView')?.();
        expect(__mockOpenWebView).toHaveBeenCalledWith(
          mainWebViewType,
          undefined,
          expect.not.objectContaining({ existingId: expect.any(String) }),
        );
      });

      it('ignores webViews with no projectId', async () => {
        __mockSelectProject.mockResolvedValue('my-project');
        const context = createTestActivationContext();
        await activate(context);

        getOpenWebViewCallback()({
          webView: { id: 'no-project-tab', webViewType: mainWebViewType },
        });

        await findRegisteredHandler('interlinearizer.openForWebView')?.();
        expect(__mockOpenWebView).toHaveBeenCalledWith(
          mainWebViewType,
          undefined,
          expect.not.objectContaining({ existingId: expect.any(String) }),
        );
      });
    });

    describe('remembering the active project', () => {
      const activeProject = toProjectSummary(makeStubProject('interlinear-1'));

      /** Reports an update of the source's WebView whose state holds `state`. */
      function reportUpdate(state?: Record<string, unknown>): void {
        getUpdateWebViewCallback()({
          webView: { id: 'tab', webViewType: mainWebViewType, projectId: 'my-project', state },
        });
      }

      it("remembers the project a WebView's state has active", async () => {
        await activate(createTestActivationContext());

        reportUpdate({ activeProject });

        expect(jest.mocked(projectStorage.rememberActiveProject)).toHaveBeenCalledWith(
          expect.anything(),
          'my-project',
          'interlinear-1',
        );
      });

      it("forgets the project remembered once a WebView's state has none active", async () => {
        await activate(createTestActivationContext());
        reportUpdate({ activeProject });

        reportUpdate({});

        expect(jest.mocked(projectStorage.rememberActiveProject)).toHaveBeenLastCalledWith(
          expect.anything(),
          'my-project',
          undefined,
        );
      });

      it('writes nothing when an update leaves the active project as it was', async () => {
        await activate(createTestActivationContext());
        reportUpdate({ activeProject });

        reportUpdate({ activeProject, sidePanel: 'catalog' });

        expect(jest.mocked(projectStorage.rememberActiveProject)).toHaveBeenCalledTimes(1);
      });

      it('writes the active project again after a write of it fails', async () => {
        jest
          .mocked(projectStorage.rememberActiveProject)
          .mockRejectedValueOnce(new Error('disk full'));
        await activate(createTestActivationContext());
        reportUpdate({ activeProject });
        await new Promise(process.nextTick);

        reportUpdate({ activeProject });

        expect(__mockLogger.error).toHaveBeenCalledWith(
          'Interlinearizer: failed to remember the active project',
          expect.any(Error),
        );
        expect(jest.mocked(projectStorage.rememberActiveProject)).toHaveBeenCalledTimes(2);
      });

      it('writes the active project again when the tab closes after a write of it fails', async () => {
        jest
          .mocked(projectStorage.rememberActiveProject)
          .mockRejectedValueOnce(new Error('disk full'));
        await activate(createTestActivationContext());
        reportUpdate({ activeProject });
        await new Promise(process.nextTick);

        getCloseWebViewCallback()({
          webView: {
            id: 'tab',
            webViewType: mainWebViewType,
            projectId: 'my-project',
            state: { activeProject },
          },
        });

        expect(jest.mocked(projectStorage.rememberActiveProject)).toHaveBeenCalledTimes(2);
      });

      it('writes nothing when a tab reports the project it was opened on', async () => {
        __mockSelectProject.mockResolvedValue('my-project');
        jest.mocked(projectStorage.getRememberedActiveProject).mockResolvedValue(activeProject);
        await activate(createTestActivationContext());
        await findRegisteredHandler('interlinearizer.openForWebView')?.();

        reportUpdate({ activeProject });

        expect(jest.mocked(projectStorage.rememberActiveProject)).not.toHaveBeenCalled();
      });
    });

    describe('onDidCloseWebView callback', () => {
      it('removes the project map entry so the next open creates a new tab', async () => {
        __mockSelectProject.mockResolvedValue('my-project');
        const context = createTestActivationContext();
        await activate(context);

        getOpenWebViewCallback()({
          webView: { id: 'my-tab', webViewType: mainWebViewType, projectId: 'my-project' },
        });
        getCloseWebViewCallback()({
          webView: { id: 'my-tab', webViewType: mainWebViewType, projectId: 'my-project' },
        });

        await findRegisteredHandler('interlinearizer.openForWebView')?.();
        expect(__mockOpenWebView).toHaveBeenCalledWith(
          mainWebViewType,
          undefined,
          expect.not.objectContaining({ existingId: expect.any(String) }),
        );
      });

      it("lets go of the project's book when its WebView closes", async () => {
        const context = createTestActivationContext();
        await activate(context);

        getOpenWebViewCallback()({
          webView: { id: 'my-tab', webViewType: mainWebViewType, projectId: 'my-project' },
        });
        getCloseWebViewCallback()({
          webView: { id: 'my-tab', webViewType: mainWebViewType, projectId: 'my-project' },
        });

        expect(bookService.closeProject).toHaveBeenCalledWith('my-project');
      });

      it("keeps the project's book when a different webView closes", async () => {
        const context = createTestActivationContext();
        await activate(context);

        getOpenWebViewCallback()({
          webView: { id: 'my-tab', webViewType: mainWebViewType, projectId: 'my-project' },
        });
        getCloseWebViewCallback()({
          webView: { id: 'other-tab', webViewType: mainWebViewType, projectId: 'my-project' },
        });

        expect(bookService.closeProject).not.toHaveBeenCalled();
      });

      it('does not remove the project map entry when a different webView closes', async () => {
        __mockSelectProject.mockResolvedValue('my-project');
        const context = createTestActivationContext();
        await activate(context);

        getOpenWebViewCallback()({
          webView: { id: 'my-tab', webViewType: mainWebViewType, projectId: 'my-project' },
        });
        getCloseWebViewCallback()({
          webView: { id: 'other-tab', webViewType: mainWebViewType, projectId: 'my-project' },
        });

        await findRegisteredHandler('interlinearizer.openForWebView')?.();
        expect(__mockOpenWebView).toHaveBeenCalledWith(
          mainWebViewType,
          undefined,
          expect.objectContaining({ existingId: 'my-tab' }),
        );
      });

      it('ignores close events for webViews with a non-matching webViewType', async () => {
        __mockSelectProject.mockResolvedValue('my-project');
        const context = createTestActivationContext();
        await activate(context);

        getOpenWebViewCallback()({
          webView: { id: 'my-tab', webViewType: mainWebViewType, projectId: 'my-project' },
        });
        getCloseWebViewCallback()({
          webView: { id: 'my-tab', webViewType: 'other.webView', projectId: 'my-project' },
        });

        await findRegisteredHandler('interlinearizer.openForWebView')?.();
        expect(__mockOpenWebView).toHaveBeenCalledWith(
          mainWebViewType,
          undefined,
          expect.objectContaining({ existingId: 'my-tab' }),
        );
      });

      it('ignores close events for webViews with no projectId', async () => {
        __mockSelectProject.mockResolvedValue('my-project');
        const context = createTestActivationContext();
        await activate(context);

        getOpenWebViewCallback()({
          webView: { id: 'my-tab', webViewType: mainWebViewType, projectId: 'my-project' },
        });
        getCloseWebViewCallback()({ webView: { id: 'my-tab', webViewType: mainWebViewType } });

        await findRegisteredHandler('interlinearizer.openForWebView')?.();
        expect(__mockOpenWebView).toHaveBeenCalledWith(
          mainWebViewType,
          undefined,
          expect.objectContaining({ existingId: 'my-tab' }),
        );
      });
    });
  });

  describe('interlinearizer.deleteProject command', () => {
    const mockDeleteProject = jest.mocked(projectStorage.deleteProject);

    it('registers the interlinearizer.deleteProject command', async () => {
      const context = createTestActivationContext();

      await activate(context);

      expect(__mockRegisterCommand).toHaveBeenCalledWith(
        'interlinearizer.deleteProject',
        expect.any(Function),
        expect.any(Object),
        undefined,
      );
    });

    it('delegates to projectStorage.deleteProject with the given ID', async () => {
      mockDeleteProject.mockResolvedValue(undefined);
      const handler = await getDeleteProjectHandler();

      await handler('to-delete-id');

      expect(mockDeleteProject).toHaveBeenCalledWith(expect.anything(), 'to-delete-id');
    });

    it("deletes the C# host's copy too while projects do not open there", async () => {
      jest
        .mocked(projectStorage.getProjectSummary)
        .mockResolvedValue(toProjectSummary(makeStubProject('to-delete-id')));
      jest.mocked(sendRepositoryCommand).mockResolvedValue(undefined);
      const handler = await getDeleteProjectHandler();

      await handler('to-delete-id');

      expect(sendRepositoryCommand).toHaveBeenCalledWith(
        `${REPOSITORY_COMMAND_PREFIX}deleteProject`,
        { sourceProjectId: 'src-project', projectId: 'to-delete-id' },
      );
    });

    it("deletes the project and warns when the C# host's delete fails while projects do not open there", async () => {
      jest
        .mocked(projectStorage.getProjectSummary)
        .mockResolvedValue(toProjectSummary(makeStubProject('to-delete-id')));
      jest.mocked(sendRepositoryCommand).mockRejectedValue(new Error('no host'));
      const handler = await getDeleteProjectHandler();

      await handler('to-delete-id');

      expect(mockDeleteProject).toHaveBeenCalledWith(expect.anything(), 'to-delete-id');
      expect(__mockLogger.warn).toHaveBeenCalledWith(
        'Interlinearizer: could not delete to-delete-id on the C# store',
        expect.any(Error),
      );
    });

    it('deletes the project without waiting for the C# host while projects do not open there', async () => {
      jest
        .mocked(projectStorage.getProjectSummary)
        .mockResolvedValue(toProjectSummary(makeStubProject('to-delete-id')));
      jest.mocked(sendRepositoryCommand).mockReturnValue(new Promise(() => {}));
      const handler = await getDeleteProjectHandler();

      await handler('to-delete-id');

      expect(mockDeleteProject).toHaveBeenCalledWith(expect.anything(), 'to-delete-id');
    });

    it('logs the error, sends an error notification, and rethrows when storage throws', async () => {
      mockDeleteProject.mockRejectedValue(new Error('disk full'));
      const handler = await getDeleteProjectHandler();

      await expect(handler('to-delete-id')).rejects.toThrow('disk full');

      expect(__mockLogger.error).toHaveBeenCalledWith(
        'Interlinearizer: failed to delete project',
        expect.any(Error),
      );
      expect(__mockNotificationsSend).toHaveBeenCalledWith(
        expect.objectContaining({ severity: 'error' }),
      );
    });
  });

  describe('interlinearizer.getProjectsForSource command', () => {
    const mockGetSummaries = jest.mocked(projectStorage.getProjectSummariesForSource);
    const summary = toProjectSummary(makeStubProject('proj-id'));

    it('registers the interlinearizer.getProjectsForSource command', async () => {
      const context = createTestActivationContext();

      await activate(context);

      expect(__mockRegisterCommand).toHaveBeenCalledWith(
        'interlinearizer.getProjectsForSource',
        expect.any(Function),
        expect.any(Object),
        undefined,
      );
    });

    it("returns the stored summaries of the source's projects", async () => {
      mockGetSummaries.mockResolvedValue([summary]);
      const handler = await getProjectsForSourceHandler();

      const result = await handler('src-project');

      expect(mockGetSummaries).toHaveBeenCalledWith(expect.anything(), 'src-project');
      expect(JSON.parse(result)).toEqual([summary]);
    });

    it('throws and logs an error when storage throws', async () => {
      mockGetSummaries.mockRejectedValue(new Error('disk full'));
      const handler = await getProjectsForSourceHandler();

      await expect(handler('src-project')).rejects.toThrow('disk full');
      expect(__mockLogger.error).toHaveBeenCalledWith(
        'Interlinearizer: failed to list projects for source',
        expect.any(Error),
      );
    });
  });

  describe('interlinearizer.updateProjectMetadata command', () => {
    const mockUpdateProjectMetadata = jest.mocked(projectStorage.updateProjectMetadata);
    const stubProject = makeStubProject('proj-id');

    it('registers the interlinearizer.updateProjectMetadata command', async () => {
      const context = createTestActivationContext();

      await activate(context);

      expect(__mockRegisterCommand).toHaveBeenCalledWith(
        'interlinearizer.updateProjectMetadata',
        expect.any(Function),
        expect.any(Object),
        undefined,
      );
    });

    it('passes name and description to projectStorage.updateProjectMetadata', async () => {
      mockUpdateProjectMetadata.mockResolvedValue({ ...stubProject, name: 'My Name' });
      const handler = await getUpdateProjectMetadataHandler();

      await handler('proj-id', 'My Name', 'My Desc');

      expect(mockUpdateProjectMetadata).toHaveBeenCalledWith(
        expect.anything(),
        'proj-id',
        'My Name',
        'My Desc',
        undefined,
      );
    });

    it("returns the updated project's summary", async () => {
      const updated = { ...stubProject, name: 'My Name' };
      mockUpdateProjectMetadata.mockResolvedValue(updated);
      const handler = await getUpdateProjectMetadataHandler();

      const result = await handler('proj-id', 'My Name', undefined);

      expect(JSON.parse(result ?? '')).toStrictEqual(toProjectSummary(updated));
    });

    it('updates a project while Send/Receive blocks edits on another source', async () => {
      jest
        .mocked(projectStorage.getProjectSummary)
        .mockResolvedValue(toProjectSummary(stubProject));
      mockUpdateProjectMetadata.mockResolvedValue(stubProject);
      __mockSendCommand.mockResolvedValue({ isBlocking: true, projectIds: ['OTHER-PROJECT'] });
      const handler = await getUpdateProjectMetadataHandler();
      await new Promise(process.nextTick);

      await expect(handler('proj-id', 'My Name', undefined)).resolves.toBe(
        JSON.stringify(toProjectSummary(stubProject)),
      );
    });

    it('refuses a metadata edit while Send/Receive blocks edits on its source', async () => {
      jest
        .mocked(projectStorage.getProjectSummary)
        .mockResolvedValue(toProjectSummary(stubProject));
      __mockSendCommand.mockResolvedValue({ isBlocking: true, projectIds: ['SRC-PROJECT'] });
      const handler = await getUpdateProjectMetadataHandler();
      await new Promise(process.nextTick);

      await expect(handler('proj-id', 'My Name', undefined)).rejects.toThrow(
        'read-only while Send/Receive runs',
      );
      expect(mockUpdateProjectMetadata).not.toHaveBeenCalled();
    });

    it('returns undefined when the project does not exist', async () => {
      mockUpdateProjectMetadata.mockResolvedValue(undefined);
      const handler = await getUpdateProjectMetadataHandler();

      const result = await handler('missing', undefined, undefined);

      expect(result).toBeUndefined();
    });

    it('logs the error, sends an error notification, and rethrows when storage throws', async () => {
      mockUpdateProjectMetadata.mockRejectedValue(new Error('disk full'));
      const handler = await getUpdateProjectMetadataHandler();

      await expect(handler('proj-id', 'My Name', 'My Desc')).rejects.toThrow('disk full');
      expect(__mockLogger.error).toHaveBeenCalledWith(
        'Interlinearizer: failed to update project metadata',
        expect.any(Error),
      );
      expect(__mockNotificationsSend).toHaveBeenCalledWith(
        expect.objectContaining({ severity: 'error' }),
      );
    });
  });

  describe('interlinearizer.saveDraftToProject command', () => {
    const mockSaveDraftToProject = jest.mocked(projectStorage.saveDraftToProject);

    it('registers the interlinearizer.saveDraftToProject command', async () => {
      const context = createTestActivationContext();

      await activate(context);

      expect(__mockRegisterCommand).toHaveBeenCalledWith(
        'interlinearizer.saveDraftToProject',
        expect.any(Function),
        expect.any(Object),
        undefined,
      );
    });

    it("returns the saved project's summary, without its analysis, as JSON", async () => {
      const saved = {
        ...makeStubProject('proj-id'),
        updatedAt: '2026-06-15T09:00:00Z',
        segmentation: { removedVerseStarts: ['GEN 1:2:0'], addedStarts: [] },
      };
      mockSaveDraftToProject.mockResolvedValue(saved);
      const handler = await getSaveDraftToProjectHandler();

      const result = await handler('src-project', 'proj-id');

      // No analysis languages passed, so no config reaches storage: Save leaves it unchanged.
      expect(mockSaveDraftToProject).toHaveBeenCalledWith(
        expect.anything(),
        'src-project',
        'proj-id',
        undefined,
      );
      expect(result).toBe(JSON.stringify(toProjectSummary(saved)));
      expect(__mockNotificationsSend).not.toHaveBeenCalled();
    });

    it('tells the user which books stopped the copy and how to recover, and rethrows', async () => {
      const refusal = new UnreadableBooksError('unreadable', ['JHN', 'no book']);
      mockSaveDraftToProject.mockRejectedValue(refusal);
      __mockGetLocalizedString.mockImplementation(
        async ({ localizeKey }: { localizeKey: string }) =>
          localizeKey === '%interlinearizer_unreadable_unlinkedAnalyses%'
            ? 'analyses not linked to any book'
            : 'Not saved: {books}',
      );
      const handler = await getSaveDraftToProjectHandler();

      await expect(handler('src-project', 'proj-id')).rejects.toBe(refusal);

      expect(__mockGetLocalizedString).toHaveBeenCalledWith({
        localizeKey: '%interlinearizer_error_save_unreadableBooks%',
      });
      // Analyses linked to no book are named in words, not by their storage name.
      expect(__mockNotificationsSend).toHaveBeenCalledTimes(1);
      expect(__mockNotificationsSend).toHaveBeenCalledWith({
        message: 'Not saved: JHN, analyses not linked to any book',
        severity: 'error',
      });
    });

    it('logs a refusal notice that cannot be sent, and still rethrows', async () => {
      const refusal = new UnreadableBooksError('unreadable', ['JHN']);
      mockSaveDraftToProject.mockRejectedValue(refusal);
      __mockGetLocalizedString.mockRejectedValue(new Error('localization unavailable'));
      const handler = await getSaveDraftToProjectHandler();

      await expect(handler('src-project', 'proj-id')).rejects.toBe(refusal);
      expect(__mockLogger.warn).toHaveBeenCalledWith(
        'Interlinearizer: could not report the unreadable books of a draft',
        expect.any(Error),
      );
    });

    it('forwards the config to set', async () => {
      mockSaveDraftToProject.mockResolvedValue(makeStubProject('proj-id'));
      const handler = await getSaveDraftToProjectHandler();

      await handler('src-project', 'proj-id', {
        analysisLanguages: ['fr'],
        targetProjectId: 'tgt',
      });

      expect(mockSaveDraftToProject).toHaveBeenCalledWith(
        expect.anything(),
        'src-project',
        'proj-id',
        {
          analysisLanguages: ['fr'],
          targetProjectId: 'tgt',
        },
      );
    });

    it('returns undefined when the project is gone', async () => {
      mockSaveDraftToProject.mockResolvedValue(undefined);
      const handler = await getSaveDraftToProjectHandler();

      await expect(handler('src-project', 'proj-id')).resolves.toBeUndefined();
    });

    it('logs the error, sends an error notification, and rethrows when storage throws', async () => {
      mockSaveDraftToProject.mockRejectedValue(new Error('disk full'));
      const handler = await getSaveDraftToProjectHandler();

      await expect(handler('src-project', 'proj-id')).rejects.toThrow('disk full');
      expect(__mockLogger.error).toHaveBeenCalledWith(
        'Interlinearizer: failed to save the draft to a project',
        expect.any(Error),
      );
      expect(__mockNotificationsSend).toHaveBeenCalledWith({
        message: '%interlinearizer_error_save_analysis_failed%',
        severity: 'error',
      });
    });

    it('tells the user to use Save As, and rethrows, when the project is on the C# store', async () => {
      const refusal = new projectStorage.StoreProjectSaveError('on the store');
      mockSaveDraftToProject.mockRejectedValue(refusal);
      const handler = await getSaveDraftToProjectHandler();

      await expect(handler('src-project', 'proj-id')).rejects.toBe(refusal);
      expect(__mockNotificationsSend).toHaveBeenCalledWith({
        message: '%interlinearizer_error_save_storeProject%',
        severity: 'error',
      });
    });
  });

  describe('interlinearizer.saveDraftAsProject command', () => {
    const mockSaveDraftAsNewProject = jest.mocked(projectStorage.saveDraftAsNewProject);

    it('registers the interlinearizer.saveDraftAsProject command', async () => {
      const context = createTestActivationContext();

      await activate(context);

      expect(__mockRegisterCommand).toHaveBeenCalledWith(
        'interlinearizer.saveDraftAsProject',
        expect.any(Function),
        expect.any(Object),
        undefined,
      );
    });

    it("forwards the new project's config and returns its summary, without its analysis, as JSON", async () => {
      const created = { ...makeStubProject('new-id'), name: 'Name', targetProjectId: 'tgt' };
      mockSaveDraftAsNewProject.mockResolvedValue({ project: created, omittedBooks: [] });
      const handler = await getSaveDraftAsProjectHandler();

      const result = await handler('src-project', ['fr'], 'tgt', 'Name', 'Desc');

      expect(mockSaveDraftAsNewProject).toHaveBeenCalledWith(
        expect.anything(),
        'src-project',
        ['fr'],
        'tgt',
        'Name',
        'Desc',
      );
      expect(result).toBe(JSON.stringify({ project: toProjectSummary(created), omittedBooks: [] }));
    });

    it('returns the books the new project left out', async () => {
      mockSaveDraftAsNewProject.mockResolvedValue({
        project: makeStubProject('new-id'),
        omittedBooks: ['JHN'],
      });
      const handler = await getSaveDraftAsProjectHandler();

      const result = await handler('src-project', ['en']);

      expect(JSON.parse(result)).toHaveProperty('omittedBooks', ['JHN']);
    });

    it('warns which books of the draft could not be read and were left out', async () => {
      mockSaveDraftAsNewProject.mockResolvedValue({
        project: makeStubProject('new-id'),
        omittedBooks: ['JHN'],
      });
      __mockGetLocalizedString.mockImplementation(
        async ({ localizeKey }: { localizeKey: string }) =>
          localizeKey === '%interlinearizer_unreadable_unlinkedAnalyses%'
            ? 'analyses not linked to any book'
            : 'Left out: {books}',
      );
      const handler = await getSaveDraftAsProjectHandler();

      await handler('src-project', ['en']);

      expect(__mockGetLocalizedString).toHaveBeenCalledWith({
        localizeKey: '%interlinearizer_warning_saveAs_unreadableBooksOmitted%',
      });
      expect(__mockNotificationsSend).toHaveBeenCalledWith({
        message: 'Left out: JHN',
        severity: 'warning',
      });
    });

    it('logs the error, sends an error notification, and rethrows when storage throws', async () => {
      mockSaveDraftAsNewProject.mockRejectedValue(new Error('disk full'));
      const handler = await getSaveDraftAsProjectHandler();

      await expect(handler('src-project', ['en'])).rejects.toThrow('disk full');
      expect(__mockLogger.error).toHaveBeenCalledWith(
        'Interlinearizer: failed to save the draft as a new project',
        expect.any(Error),
      );
      // The project was never created, so the notification says so rather than naming a save.
      expect(__mockNotificationsSend).toHaveBeenCalledWith({
        message: '%interlinearizer_error_create_project_failed%',
        severity: 'error',
      });
    });
    it('tells the user to update when a stored record is newer than this build', async () => {
      mockSaveDraftAsNewProject.mockRejectedValue(new Error(NEWER_DRAFT_REFUSAL));
      const handler = await getSaveDraftAsProjectHandler();

      await expect(handler('src-project', ['en'])).rejects.toThrow(NEWER_DRAFT_REFUSAL);
      expect(__mockNotificationsSend).toHaveBeenCalledTimes(1);
      expect(__mockNotificationsSend).toHaveBeenCalledWith({
        message: '%interlinearizer_error_newer_model_version%',
        severity: 'error',
      });
    });
  });

  describe('interlinearizer.setPerfMarks command', () => {
    it("turns the host's timing entries on or off as asked", async () => {
      const handler = await activateAndGetHandler<(enabled: boolean) => Promise<void>>(
        'interlinearizer.setPerfMarks',
      );

      await handler(true);

      expect(hostPerf.setHostPerfMarks).toHaveBeenCalledWith(true);
    });
  });

  describe('interlinearizer.setSkipSessionReads command', () => {
    it('turns skipping session reads on or off as asked', async () => {
      const handler = await activateAndGetHandler<(skip: boolean) => Promise<void>>(
        'interlinearizer.setSkipSessionReads',
      );

      await handler(true);

      expect(hostPerf.setSessionReadsSkipped).toHaveBeenCalledWith(true);
    });
  });

  describe('interlinearizer.readPerf command', () => {
    const mockReadHostPerf = jest.mocked(hostPerf.readHostPerf);

    it("returns the host's reading as JSON", async () => {
      const reading = { entries: [{ name: 'getDraft', duration: 12, detail: undefined }], pid: 42 };
      mockReadHostPerf.mockReturnValue(reading);
      const handler = await activateAndGetHandler<() => Promise<string | undefined>>(
        'interlinearizer.readPerf',
      );

      await expect(handler()).resolves.toBe(JSON.stringify(reading));
    });

    it("returns nothing while the host's timing entries are off", async () => {
      mockReadHostPerf.mockReturnValue(undefined);
      const handler = await activateAndGetHandler<() => Promise<string | undefined>>(
        'interlinearizer.readPerf',
      );

      await expect(handler()).resolves.toBeUndefined();
    });
  });

  describe('interlinearizer.startDraftOver command', () => {
    const mockStartDraftOver = jest.mocked(projectStorage.startDraftOver);

    /** Activates the extension and returns the `interlinearizer.startDraftOver` handler. */
    const getStartDraftOverHandler = () =>
      activateAndGetHandler<CommandHandlers['interlinearizer.startDraftOver']>(
        'interlinearizer.startDraftOver',
      );

    it("starts the draft over as a copy of a stored project's content", async () => {
      const segmentation = { removedVerseStarts: ['GEN 1:2:0'], addedStarts: [] };
      jest.mocked(projectStorage.getProject).mockResolvedValue({
        ...makeStubProject('proj-id'),
        analysisLanguages: ['de'],
        targetProjectId: 'tgt',
        segmentation,
      });
      mockStartDraftOver.mockResolvedValue();
      const handler = await getStartDraftOverHandler();

      await handler({ sourceProjectId: 'src-project', from: { interlinearProjectId: 'proj-id' } });

      expect(mockStartDraftOver).toHaveBeenCalledWith(expect.anything(), 'src-project', {
        sourceProjectId: 'src-project',
        modelVersion: CURRENT_MODEL_VERSION,
        dirty: false,
        analysisLanguages: ['de'],
        targetProjectId: 'tgt',
        segmentation,
        analysis: emptyAnalysis(),
      });
    });

    it("starts the draft over empty, with a New dialog's configuration", async () => {
      mockStartDraftOver.mockResolvedValue();
      const handler = await getStartDraftOverHandler();

      await handler({
        sourceProjectId: 'src-project',
        from: { analysisLanguages: ['fr'], suggestedDescription: 'D' },
      });

      expect(mockStartDraftOver).toHaveBeenCalledWith(expect.anything(), 'src-project', {
        sourceProjectId: 'src-project',
        modelVersion: CURRENT_MODEL_VERSION,
        dirty: false,
        analysisLanguages: ['fr'],
        suggestedDescription: 'D',
        analysis: emptyAnalysis(),
      });
    });

    it('logs, notifies, and rethrows it as leaving the session open, for a project that is not stored, writing nothing', async () => {
      jest.mocked(projectStorage.getProject).mockResolvedValue(undefined);
      const handler = await getStartDraftOverHandler();

      const failure = await handler({
        sourceProjectId: 'src-project',
        from: { interlinearProjectId: 'gone' },
      }).catch((e: unknown) => e);

      expect(failure).toMatchObject({
        message: expect.stringContaining('interlinear project gone is not stored'),
      });
      expect(isSessionKept(failure)).toBe(true);
      expect(__mockLogger.error).toHaveBeenCalledWith(
        'Interlinearizer: failed to save draft',
        expect.any(Error),
      );
      expect(__mockNotificationsSend).toHaveBeenCalledWith(
        expect.objectContaining({ severity: 'error' }),
      );
      expect(mockStartDraftOver).not.toHaveBeenCalled();
    });

    it('tells the user the storage is off, and rethrows it as leaving the session open, for a project that the C# store holds, writing nothing', async () => {
      jest.mocked(projectStorage.isStoreProject).mockResolvedValue(true);
      const handler = await getStartDraftOverHandler();

      const failure = await handler({
        sourceProjectId: 'src-project',
        from: { interlinearProjectId: 'proj-id' },
      }).catch((e: unknown) => e);

      expect(isSessionKept(failure)).toBe(true);
      expect(__mockNotificationsSend).toHaveBeenCalledWith({
        message: '%interlinearizer_error_open_storeOff%',
        severity: 'error',
      });
      expect(mockStartDraftOver).not.toHaveBeenCalled();
    });

    it('rejects a configuration that makes no valid draft, writing nothing', async () => {
      const handler = await getStartDraftOverHandler();

      await expect(
        handler({
          sourceProjectId: 'src-project',
          from: JSON.parse('{ "analysisLanguages": "fr" }'),
        }),
      ).rejects.toThrow('does not conform to DraftProject');
      expect(mockStartDraftOver).not.toHaveBeenCalled();
    });

    it('rejects a failed write without marking the session as left open', async () => {
      const diskFull = new Error('disk full');
      mockStartDraftOver.mockRejectedValue(diskFull);
      const handler = await getStartDraftOverHandler();

      const failure = await handler({
        sourceProjectId: 'src-project',
        from: { analysisLanguages: ['fr'] },
      }).catch((e: unknown) => e);

      expect(failure).toBe(diskFull);
    });
  });

  describe('interlinearizer.getProjectSummary command', () => {
    const mockGetProjectSummary = jest.mocked(projectStorage.getProjectSummary);

    /** Activates the extension and returns the `interlinearizer.getProjectSummary` handler. */
    const getProjectSummaryHandler = () =>
      activateAndGetHandler<CommandHandlers['interlinearizer.getProjectSummary']>(
        'interlinearizer.getProjectSummary',
      );

    it('returns the JSON-stringified summary of a listed project', async () => {
      const summary = toProjectSummary(makeStubProject('proj-id'));
      mockGetProjectSummary.mockResolvedValue(summary);
      const handler = await getProjectSummaryHandler();

      await expect(handler('proj-id')).resolves.toBe(JSON.stringify(summary));
      expect(mockGetProjectSummary).toHaveBeenCalledWith(expect.anything(), 'proj-id');
    });

    it('returns undefined for a project that is not listed', async () => {
      mockGetProjectSummary.mockResolvedValue(undefined);
      const handler = await getProjectSummaryHandler();

      await expect(handler('missing-id')).resolves.toBeUndefined();
    });

    it('logs the error and rethrows when the summaries cannot be read', async () => {
      mockGetProjectSummary.mockRejectedValue(new Error('disk full'));
      const handler = await getProjectSummaryHandler();

      await expect(handler('proj-id')).rejects.toThrow('disk full');
      expect(__mockLogger.error).toHaveBeenCalledWith(
        'Interlinearizer: failed to get the project summary',
        expect.any(Error),
      );
    });
  });

  describe('session commands', () => {
    /** A draft repository in memory whose indexes always report one difference. */
    class StubRepository extends DraftRepository {
      override readonly capabilities: RepositoryCapabilities;

      constructor(storage: KeyValueStorage, sourceProjectId: string, readOnly: boolean) {
        super(storage, sourceProjectId, silentLogger());
        this.capabilities = { readOnly };
      }

      override async checkIndexes(): Promise<IndexDifference[]> {
        return [{ index: 'tokenAnalyses', key: 'ta-1', missing: ['ta-1'], extra: [] }];
      }
    }

    /** A repository holding `draft`, as storage would open one. */
    async function stubRepository(draft: DraftProject, readOnly = false): Promise<StubRepository> {
      const { storage } = memoryStorage();
      await seedRepository(
        new DraftRepository(storage, draft.sourceProjectId, silentLogger()),
        draft,
      );
      return new StubRepository(storage, draft.sourceProjectId, readOnly);
    }

    /** "cats" on GEN 29:1:0, approved with a breakdown and nothing else. */
    const CATS_BREAKDOWN: Partial<TextAnalysis> = {
      tokenAnalyses: [
        {
          id: 'ta-cats',
          ...FIXTURE_STAMPS,
          surfaceText: 'cats',
          morphemes: [
            { id: 'm-cat', form: 'cat', writingSystem: 'en' },
            { id: 'm-s', form: '-s', writingSystem: 'en' },
          ],
        },
      ],
      tokenAnalysisLinks: [
        {
          id: 'tl-cats',
          analysisId: 'ta-cats',
          ...FIXTURE_STAMPS,
          status: 'approved',
          token: { tokenRef: 'GEN 29:1:0', surfaceText: 'cats' },
        },
      ],
    };

    /**
     * Gives sessions a draft of `src-project` to open. The draft holds `analysis` and
     * `segmentation`, with English as its analysis language.
     *
     * @returns The repository that sessions open the draft through.
     */
    async function seedDraft(
      analysis: Partial<TextAnalysis>,
      segmentation?: SegmentationDelta,
    ): Promise<DraftRepository> {
      const repository = await stubRepository({
        ...emptyDraft('src-project'),
        analysisLanguages: ['en'],
        analysis: { ...emptyAnalysis(), ...analysis },
        ...(segmentation && { segmentation }),
      });
      jest.mocked(projectStorage.openDraftRepository).mockReturnValue(repository);
      return repository;
    }

    /** Activates the extension and returns the session commands' handlers. */
    async function activateSessionCommands() {
      const context = createTestActivationContext();
      await activate(context);
      const handler = <T>(commandName: string): T => {
        const raw = findRegisteredHandler(commandName);
        if (!raw) throw new Error(`Handler not found for ${commandName}`);
        // eslint-disable-next-line no-type-assertion/no-type-assertion
        return raw as unknown as T;
      };
      return {
        context,
        openSession: handler<CommandHandlers['interlinearizer.openSession']>(
          'interlinearizer.openSession',
        ),
        closeSession: handler<CommandHandlers['interlinearizer.closeSession']>(
          'interlinearizer.closeSession',
        ),
        setAnalysisLanguage: handler<CommandHandlers['interlinearizer.setAnalysisLanguage']>(
          'interlinearizer.setAnalysisLanguage',
        ),
        setSaveTarget: handler<CommandHandlers['interlinearizer.setSaveTarget']>(
          'interlinearizer.setSaveTarget',
        ),
        setCSharpStore: handler<CommandHandlers['interlinearizer.setCSharpStore']>(
          'interlinearizer.setCSharpStore',
        ),
        projectsOpenOnCSharpStore: handler<
          CommandHandlers['interlinearizer.projectsOpenOnCSharpStore']
        >('interlinearizer.projectsOpenOnCSharpStore'),
        updateProjectMetadata: handler<CommandHandlers['interlinearizer.updateProjectMetadata']>(
          'interlinearizer.updateProjectMetadata',
        ),
        getProjectsForSource: handler<CommandHandlers['interlinearizer.getProjectsForSource']>(
          'interlinearizer.getProjectsForSource',
        ),
        changeAnalysisLanguages: handler<
          CommandHandlers['interlinearizer.changeAnalysisLanguages']
        >('interlinearizer.changeAnalysisLanguages'),
        deleteProject: handler<CommandHandlers['interlinearizer.deleteProject']>(
          'interlinearizer.deleteProject',
        ),
        detachFromProject: handler<CommandHandlers['interlinearizer.detachFromProject']>(
          'interlinearizer.detachFromProject',
        ),
        undoEdit: handler<CommandHandlers['interlinearizer.undoEdit']>('interlinearizer.undoEdit'),
        redoEdit: handler<CommandHandlers['interlinearizer.redoEdit']>('interlinearizer.redoEdit'),
        checkIndexes: handler<CommandHandlers['interlinearizer.checkIndexes']>(
          'interlinearizer.checkIndexes',
        ),
        getDraftEnvelope: handler<CommandHandlers['interlinearizer.getDraftEnvelope']>(
          'interlinearizer.getDraftEnvelope',
        ),
        saveDraftToProject: handler<CommandHandlers['interlinearizer.saveDraftToProject']>(
          'interlinearizer.saveDraftToProject',
        ),
        saveDraftAsProject: handler<CommandHandlers['interlinearizer.saveDraftAsProject']>(
          'interlinearizer.saveDraftAsProject',
        ),
        writeGloss: handler<CommandHandlers['interlinearizer.writeGloss']>(
          'interlinearizer.writeGloss',
        ),
        approveAnalysisForToken: handler<
          CommandHandlers['interlinearizer.approveAnalysisForToken']
        >('interlinearizer.approveAnalysisForToken'),
        writeMorphemes: handler<CommandHandlers['interlinearizer.writeMorphemes']>(
          'interlinearizer.writeMorphemes',
        ),
        deleteMorphemes: handler<CommandHandlers['interlinearizer.deleteMorphemes']>(
          'interlinearizer.deleteMorphemes',
        ),
        writeMorphemeGloss: handler<CommandHandlers['interlinearizer.writeMorphemeGloss']>(
          'interlinearizer.writeMorphemeGloss',
        ),
        discardStaleAnalysis: handler<CommandHandlers['interlinearizer.discardStaleAnalysis']>(
          'interlinearizer.discardStaleAnalysis',
        ),
        reapplyStaleAnalysis: handler<CommandHandlers['interlinearizer.reapplyStaleAnalysis']>(
          'interlinearizer.reapplyStaleAnalysis',
        ),
        keepStaleFreeTranslation: handler<
          CommandHandlers['interlinearizer.keepStaleFreeTranslation']
        >('interlinearizer.keepStaleFreeTranslation'),
        discardStaleFreeTranslation: handler<
          CommandHandlers['interlinearizer.discardStaleFreeTranslation']
        >('interlinearizer.discardStaleFreeTranslation'),
        createPhrase: handler<CommandHandlers['interlinearizer.createPhrase']>(
          'interlinearizer.createPhrase',
        ),
        updatePhrase: handler<CommandHandlers['interlinearizer.updatePhrase']>(
          'interlinearizer.updatePhrase',
        ),
        deletePhrase: handler<CommandHandlers['interlinearizer.deletePhrase']>(
          'interlinearizer.deletePhrase',
        ),
        mergePhrases: handler<CommandHandlers['interlinearizer.mergePhrases']>(
          'interlinearizer.mergePhrases',
        ),
        writePhraseGloss: handler<CommandHandlers['interlinearizer.writePhraseGloss']>(
          'interlinearizer.writePhraseGloss',
        ),
        approvePhrase: handler<CommandHandlers['interlinearizer.approvePhrase']>(
          'interlinearizer.approvePhrase',
        ),
        splitPhrase: handler<CommandHandlers['interlinearizer.splitPhrase']>(
          'interlinearizer.splitPhrase',
        ),
        writeSegmentFreeTranslation: handler<
          CommandHandlers['interlinearizer.writeSegmentFreeTranslation']
        >('interlinearizer.writeSegmentFreeTranslation'),
        mergeSegments: handler<CommandHandlers['interlinearizer.mergeSegments']>(
          'interlinearizer.mergeSegments',
        ),
        splitSegment: handler<CommandHandlers['interlinearizer.splitSegment']>(
          'interlinearizer.splitSegment',
        ),
        moveBoundary: handler<CommandHandlers['interlinearizer.moveBoundary']>(
          'interlinearizer.moveBoundary',
        ),
        writeAnalysisGloss: handler<CommandHandlers['interlinearizer.writeAnalysisGloss']>(
          'interlinearizer.writeAnalysisGloss',
        ),
        clearAnalysisGlosses: handler<CommandHandlers['interlinearizer.clearAnalysisGlosses']>(
          'interlinearizer.clearAnalysisGlosses',
        ),
        writeAnalysisMorphemes: handler<CommandHandlers['interlinearizer.writeAnalysisMorphemes']>(
          'interlinearizer.writeAnalysisMorphemes',
        ),
        confirmAnalysisMorphemes: handler<
          CommandHandlers['interlinearizer.confirmAnalysisMorphemes']
        >('interlinearizer.confirmAnalysisMorphemes'),
        writeAnalysisMorphemeGloss: handler<
          CommandHandlers['interlinearizer.writeAnalysisMorphemeGloss']
        >('interlinearizer.writeAnalysisMorphemeGloss'),
        linkAnalysisSense: handler<CommandHandlers['interlinearizer.linkAnalysisSense']>(
          'interlinearizer.linkAnalysisSense',
        ),
        unlinkAnalysisSense: handler<CommandHandlers['interlinearizer.unlinkAnalysisSense']>(
          'interlinearizer.unlinkAnalysisSense',
        ),
        linkAnalysisMorphemeSense: handler<
          CommandHandlers['interlinearizer.linkAnalysisMorphemeSense']
        >('interlinearizer.linkAnalysisMorphemeSense'),
        unlinkAnalysisMorphemeSense: handler<
          CommandHandlers['interlinearizer.unlinkAnalysisMorphemeSense']
        >('interlinearizer.unlinkAnalysisMorphemeSense'),
        adoptAnalysisSenseGloss: handler<
          CommandHandlers['interlinearizer.adoptAnalysisSenseGloss']
        >('interlinearizer.adoptAnalysisSenseGloss'),
        adoptAnalysisMorphemeSenseGloss: handler<
          CommandHandlers['interlinearizer.adoptAnalysisMorphemeSenseGloss']
        >('interlinearizer.adoptAnalysisMorphemeSenseGloss'),
        deleteAnalyses: handler<CommandHandlers['interlinearizer.deleteAnalyses']>(
          'interlinearizer.deleteAnalyses',
        ),
        mergeAnalysesInto: handler<CommandHandlers['interlinearizer.mergeAnalysesInto']>(
          'interlinearizer.mergeAnalysesInto',
        ),
        discardBook: handler<CommandHandlers['interlinearizer.discardBook']>(
          'interlinearizer.discardBook',
        ),
        discardAll: handler<CommandHandlers['interlinearizer.discardAll']>(
          'interlinearizer.discardAll',
        ),
        previewRemovals: handler<CommandHandlers['interlinearizer.previewRemovals']>(
          'interlinearizer.previewRemovals',
        ),
        getTextReadStatus: handler<(address: string | { sessionId: string }) => Promise<string>>(
          'interlinearizer.getTextReadStatus',
        ),
        retryTextRead: handler<CommandHandlers['interlinearizer.retryTextRead']>(
          'interlinearizer.retryTextRead',
        ),
        sessionIdFor: handler<(sourceProjectId: string) => Promise<string | undefined>>(
          'interlinearizer.sessionIdFor',
        ),
      };
    }

    /** The changes a command's JSON reply names. */
    const changesOf = (json: string) => JSON.parse(json).changes;

    const staleToken = {
      tokenAnalyses: [
        { id: 'ta-then', ...FIXTURE_STAMPS, surfaceText: 'Then', gloss: { en: 'next' } },
      ],
      tokenAnalysisLinks: [
        {
          id: 'tl-stale',
          analysisId: 'ta-then',
          ...FIXTURE_STAMPS,
          status: 'stale' as const,
          token: { tokenRef: 'GEN 29:1:0', surfaceText: 'Then' },
        },
      ],
    };

    const staleTranslation = {
      segmentAnalyses: [
        { id: 'sa-1', ...FIXTURE_STAMPS, surfaceText: 'Then Jacob went', freeTranslation: {} },
      ],
      segmentAnalysisLinks: [
        {
          id: 'sl-stale',
          analysisId: 'sa-1',
          ...FIXTURE_STAMPS,
          status: 'stale' as const,
          segmentId: 'GEN 29:1-2',
        },
      ],
    };

    /** Two verses of Genesis, standing in for the source project's text. */
    const VERSE_BOOK = makeVerseBook([
      { sid: 'GEN 29:1', text: 'Then Jacob went on his journey' },
      { sid: 'GEN 29:2', text: 'And he looked' },
    ]);

    beforeEach(async () => {
      await seedDraft({});
      __mockSettingsGet.mockResolvedValue(['en']);
      jest.mocked(bookService.getVerseBook).mockResolvedValue(VERSE_BOOK);
      jest.mocked(bookService.getOpenVerseBook).mockResolvedValue(VERSE_BOOK);
      jest.mocked(bookService.getSegmentedBook).mockResolvedValue(VERSE_BOOK);
    });

    it("opens a session on the source project's draft", async () => {
      const { openSession } = await activateSessionCommands();

      const opened = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      expect(opened).toStrictEqual({
        sessionId: expect.any(String),
        readOnly: false,
        hasFreeTranslations: false,
        projectMissing: false,
        unreadableBooks: [],
        onCSharpStore: false,
        projectsOpenOnCSharpStore: false,
      });
      expect(projectStorage.openDraftRepository).toHaveBeenCalledWith(
        expect.anything(),
        'src-project',
      );
    });

    it('warns which books of the draft could not be read when it opens a session', async () => {
      const repository = await seedDraft({});
      const read = repository.getDraftState.bind(repository);
      jest
        .spyOn(repository, 'getDraftState')
        .mockImplementation(async () => ({ ...(await read()), unreadableBooks: ['JHN'] }));
      __mockGetLocalizedString.mockResolvedValue('Opened without: {books}');
      const { openSession } = await activateSessionCommands();

      await openSession({ sourceProjectId: 'src-project' });

      expect(__mockGetLocalizedString).toHaveBeenCalledWith({
        localizeKey: '%interlinearizer_warning_loadDraft_unreadableBooks%',
      });
      expect(__mockNotificationsSend).toHaveBeenCalledWith({
        message: 'Opened without: JHN',
        severity: 'warning',
      });
    });

    /** Lists `proj-1` for `src-project`, empty on the C# host. */
    function mockEmptyHostProject(): void {
      jest
        .mocked(projectStorage.getProjectSummariesForSource)
        .mockResolvedValue([toProjectSummary(makeStubProject('proj-1'))]);
      const replies: Record<string, unknown> = {
        listProjects: [{ id: 'proj-1' }],
        getState: { empty: true, hasFreeTranslations: false },
        getScope: { analysisLanguages: ['en'] },
      };
      jest
        .mocked(sendRepositoryCommand)
        .mockImplementation(
          async (command) => replies[command.slice(REPOSITORY_COMMAND_PREFIX.length)],
        );
    }

    it('opens a session on the interlinear project on the C# store once that is turned on', async () => {
      mockEmptyHostProject();
      const { openSession, setCSharpStore } = await activateSessionCommands();

      await setCSharpStore(true);
      await openSession({ sourceProjectId: 'src-project', interlinearProjectId: 'proj-1' });

      expect(sendRepositoryCommand).toHaveBeenCalledWith(`${REPOSITORY_COMMAND_PREFIX}getState`, {
        sourceProjectId: 'src-project',
        projectId: 'proj-1',
      });
      expect(projectStorage.openDraftRepository).not.toHaveBeenCalled();
    });

    it('answers that projects open on the C# store once that is turned on, with no session open', async () => {
      const { projectsOpenOnCSharpStore, setCSharpStore } = await activateSessionCommands();

      await setCSharpStore(true);

      await expect(projectsOpenOnCSharpStore()).resolves.toBe(true);
    });

    it('answers that projects open on drafts until the C# store is turned on', async () => {
      const { projectsOpenOnCSharpStore } = await activateSessionCommands();

      await expect(projectsOpenOnCSharpStore()).resolves.toBe(false);
    });

    it('stores the choice when the C# store is turned on', async () => {
      const { context, setCSharpStore } = await activateSessionCommands();

      await setCSharpStore(true);

      expect(projectStorage.setCSharpStore).toHaveBeenCalledWith(context.executionToken, true);
    });

    it('opens on the C# store after activation when the stored choice has it on', async () => {
      mockEmptyHostProject();
      jest.mocked(projectStorage.getCSharpStore).mockResolvedValue(true);
      const { openSession } = await activateSessionCommands();

      await openSession({ sourceProjectId: 'src-project', interlinearProjectId: 'proj-1' });

      expect(sendRepositoryCommand).toHaveBeenCalledWith(`${REPOSITORY_COMMAND_PREFIX}getState`, {
        sourceProjectId: 'src-project',
        projectId: 'proj-1',
      });
      expect(projectStorage.openDraftRepository).not.toHaveBeenCalled();
    });

    it('creates the project in storage when a session on the C# store opens on none', async () => {
      mockEmptyHostProject();
      jest.mocked(projectStorage.getCSharpStore).mockResolvedValue(true);
      jest.mocked(projectStorage.createProject).mockResolvedValue(makeStubProject('proj-1'));
      __mockSettingsGet.mockResolvedValue(['fr']);
      const { context, openSession } = await activateSessionCommands();

      const opened = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      expect(projectStorage.createProject).toHaveBeenCalledWith(
        context.executionToken,
        'src-project',
        ['fr'],
      );
      expect(opened.createdProject).toStrictEqual(toProjectSummary(makeStubProject('proj-1')));
    });

    it('leaves the C# store off, logging why, when reading the stored choice fails', async () => {
      jest.mocked(projectStorage.getCSharpStore).mockRejectedValue(new Error('disk'));
      const { projectsOpenOnCSharpStore } = await activateSessionCommands();

      await expect(projectsOpenOnCSharpStore()).resolves.toBe(false);
      expect(__mockLogger.error).toHaveBeenCalledWith(
        'Interlinearizer: could not read whether the C# store is on; it stays off',
        expect.any(Error),
      );
    });

    it('registers the interlinearizer.openSession command with no caller timeout', async () => {
      await activate(createTestActivationContext());

      expect(__mockRegisterCommand).toHaveBeenCalledWith(
        'interlinearizer.openSession',
        expect.any(Function),
        expect.any(Object),
        { timeoutMilliseconds: 0 },
      );
    });

    describe('a session on the C# store', () => {
      /** Opens a session on `proj-1` on the C# store, returning its id and the session commands. */
      async function openOnCSharpStore() {
        jest
          .mocked(projectStorage.getProjectSummariesForSource)
          .mockResolvedValue([toProjectSummary(makeStubProject('proj-1'))]);
        const replies: Record<string, unknown> = {
          listProjects: [{ id: 'proj-1' }],
          getState: { empty: true, hasFreeTranslations: false },
          getScope: { analysisLanguages: ['en'] },
          exportAll: { scope: { analysisLanguages: ['en'] }, analysis: emptyAnalysis() },
          apply: { intent: 'copyProject' },
        };
        jest
          .mocked(sendRepositoryCommand)
          .mockImplementation(
            async (command) => replies[command.slice(REPOSITORY_COMMAND_PREFIX.length)],
          );
        const commands = await activateSessionCommands();
        await commands.setCSharpStore(true);
        const { sessionId } = JSON.parse(
          await commands.openSession({
            sourceProjectId: 'src-project',
            interlinearProjectId: 'proj-1',
          }),
        );
        return { ...commands, sessionId };
      }

      describe('listing projects', () => {
        /** The stored summary of project `id`, which lists no analysis count or books. */
        const uncounted = (id: string) => toProjectSummary(makeStubProject(id));
        /** The stored summary of project `id` once its saved copy holds no analysis. */
        const emptied = (id: string) => ({ ...uncounted(id), books: [], analysisCount: 0 });

        it('lists a project whose saved copy holds no analysis without a count or books', async () => {
          const { getProjectsForSource } = await openOnCSharpStore();
          jest
            .mocked(projectStorage.getProjectSummariesForSource)
            .mockResolvedValue([emptied('proj-2')]);

          const [listed] = JSON.parse(await getProjectsForSource('src-project'));

          expect(listed).toStrictEqual(uncounted('proj-2'));
        });

        it('lists the project that a session edits without a count or books after the store is turned off', async () => {
          const { getProjectsForSource, setCSharpStore } = await openOnCSharpStore();
          await setCSharpStore(false);
          jest
            .mocked(projectStorage.getProjectSummariesForSource)
            .mockResolvedValue([emptied('proj-1')]);

          const [listed] = JSON.parse(await getProjectsForSource('src-project'));

          expect(listed).toStrictEqual(uncounted('proj-1'));
        });

        it('keeps the count of another empty project once the store is turned off', async () => {
          const { getProjectsForSource, setCSharpStore } = await openOnCSharpStore();
          await setCSharpStore(false);
          const other = emptied('proj-2');
          jest.mocked(projectStorage.getProjectSummariesForSource).mockResolvedValue([other]);

          expect(JSON.parse(await getProjectsForSource('src-project'))).toStrictEqual([other]);
        });

        it('keeps the count and books of a saved project that still holds analysis', async () => {
          const { getProjectsForSource } = await openOnCSharpStore();
          const unmoved = { ...uncounted('proj-2'), books: ['GEN'], analysisCount: 3 };
          jest.mocked(projectStorage.getProjectSummariesForSource).mockResolvedValue([unmoved]);

          expect(JSON.parse(await getProjectsForSource('src-project'))).toStrictEqual([unmoved]);
        });

        it('keeps the count of a Paratext 9 import', async () => {
          const { getProjectsForSource } = await openOnCSharpStore();
          const pt9Import = {
            ...emptied('proj-2'),
            pt9Import: { fileHashes: {}, importedAt: '2026-02-01T00:00:00.000Z' },
          };
          jest.mocked(projectStorage.getProjectSummariesForSource).mockResolvedValue([pt9Import]);

          expect(JSON.parse(await getProjectsForSource('src-project'))).toStrictEqual([pt9Import]);
        });
      });

      /** The arguments of each repository command sent as `method`, in order. */
      function sentAs(method: string): unknown[] {
        return jest
          .mocked(sendRepositoryCommand)
          .mock.calls.filter(([command]) => command === `${REPOSITORY_COMMAND_PREFIX}${method}`)
          .map(([, args]) => args);
      }

      it('saves a copy of its project as a new project on the store', async () => {
        const { sessionId, saveDraftAsProject } = await openOnCSharpStore();
        const created = makeStubProject('proj-2');
        jest.mocked(projectStorage.createProject).mockResolvedValue(created);
        const emptied = { ...created, updatedAt: '2026-03-01T00:00:00.000Z' };
        jest.mocked(projectStorage.updateAnalysis).mockResolvedValue(emptied);

        const saved = JSON.parse(
          await saveDraftAsProject(sessionId, 'src-project', ['en'], undefined, 'Copy'),
        );

        expect(saved).toStrictEqual({ project: toProjectSummary(emptied), omittedBooks: [] });
        expect(projectStorage.createProject).toHaveBeenCalledWith(
          expect.anything(),
          'src-project',
          ['en'],
          undefined,
          'Copy',
          undefined,
        );
        expect(sentAs('createProject')).toContainEqual(
          expect.objectContaining({ projectId: 'proj-2' }),
        );
        expect(sentAs('apply')).toContainEqual(expect.objectContaining({ projectId: 'proj-2' }));
        expect(projectStorage.saveDraftAsNewProject).not.toHaveBeenCalled();
      });

      it('deletes the new project from the host and storage when the copy into it fails', async () => {
        const { sessionId, saveDraftAsProject } = await openOnCSharpStore();
        jest.mocked(projectStorage.createProject).mockResolvedValue(makeStubProject('proj-2'));
        const reply = jest.mocked(sendRepositoryCommand).getMockImplementation();
        jest.mocked(sendRepositoryCommand).mockImplementation(async (command, args) => {
          if (command === `${REPOSITORY_COMMAND_PREFIX}apply`) throw new Error('the host is gone');
          return reply?.(command, args);
        });

        await expect(
          saveDraftAsProject(sessionId, 'src-project', ['en'], undefined, 'Copy'),
        ).rejects.toThrow('the host is gone');
        expect(sentAs('deleteProject')).toStrictEqual([
          { sourceProjectId: 'src-project', projectId: 'proj-2' },
        ]);
        expect(projectStorage.deleteProject).toHaveBeenCalledWith(expect.anything(), 'proj-2');
      });

      it("keeps the new project in storage when the host's delete of it fails too", async () => {
        const { sessionId, saveDraftAsProject } = await openOnCSharpStore();
        jest.mocked(projectStorage.createProject).mockResolvedValue(makeStubProject('proj-2'));
        jest.mocked(sendRepositoryCommand).mockRejectedValue(new Error('the host is gone'));

        await expect(
          saveDraftAsProject(sessionId, 'src-project', ['en'], undefined, 'Copy'),
        ).rejects.toThrow('the host is gone');
        expect(sentAs('deleteProject')).toStrictEqual([
          { sourceProjectId: 'src-project', projectId: 'proj-2' },
        ]);
        expect(projectStorage.deleteProject).not.toHaveBeenCalled();
      });

      it('fails the save when the new project is deleted during the copy', async () => {
        const { sessionId, saveDraftAsProject } = await openOnCSharpStore();
        jest.mocked(projectStorage.createProject).mockResolvedValue(makeStubProject('proj-2'));
        jest.mocked(projectStorage.updateAnalysis).mockResolvedValue(undefined);

        await expect(
          saveDraftAsProject(sessionId, 'src-project', ['en'], undefined, 'Copy'),
        ).rejects.toThrow('proj-2 was deleted while the copy was saved');
      });

      it('saves a copy of its project over another project, emptying that saved project', async () => {
        const { sessionId, saveDraftToProject } = await openOnCSharpStore();
        const target = makeStubProject('proj-2');
        jest.mocked(projectStorage.getProjectSummary).mockResolvedValue(toProjectSummary(target));
        jest.mocked(projectStorage.updateAnalysis).mockResolvedValue(target);

        const saved = await saveDraftToProject(sessionId, 'src-project', 'proj-2');

        expect(saved && JSON.parse(saved)).toStrictEqual(toProjectSummary(target));
        expect(sentAs('apply')).toContainEqual(expect.objectContaining({ projectId: 'proj-2' }));
        expect(projectStorage.updateAnalysis).toHaveBeenCalledWith(
          expect.anything(),
          'proj-2',
          emptyAnalysis(),
          // eslint-disable-next-line no-null/no-null -- null clears the saved boundaries
          null,
          { analysisLanguages: ['en'] },
        );
        expect(projectStorage.saveDraftToProject).not.toHaveBeenCalled();
      });

      it('answers nothing when the project to save over is not saved', async () => {
        const { sessionId, saveDraftToProject } = await openOnCSharpStore();
        jest.mocked(projectStorage.getProjectSummary).mockResolvedValue(undefined);

        await expect(saveDraftToProject(sessionId, 'src-project', 'proj-2')).resolves.toBe(
          undefined,
        );
        expect(sentAs('apply')).toStrictEqual([]);
      });

      it('refuses to save over its own project', async () => {
        const { sessionId, saveDraftToProject } = await openOnCSharpStore();
        jest
          .mocked(projectStorage.getProjectSummary)
          .mockResolvedValue(toProjectSummary(makeStubProject('proj-1')));

        await expect(saveDraftToProject(sessionId, 'src-project', 'proj-1')).rejects.toThrow(
          'cannot save proj-1 over itself',
        );
        expect(sentAs('apply')).toStrictEqual([]);
      });

      it('refuses to save over a Paratext 9 import', async () => {
        const { sessionId, saveDraftToProject } = await openOnCSharpStore();
        jest.mocked(projectStorage.getProjectSummary).mockResolvedValue(IMPORTED_SUMMARY);

        await expect(saveDraftToProject(sessionId, 'src-project', 'import-id')).rejects.toThrow(
          'cannot save over the Paratext 9 import import-id',
        );
        expect(sentAs('apply')).toStrictEqual([]);
      });

      it('moves the analysis of a saved project to the store, emptying the saved project', async () => {
        const saved = makeStubProject('proj-1');
        saved.analysis.segmentAnalysisLinks.push(makeSegmentLink('seg-analysis', 'GEN 1:1'));
        jest.mocked(projectStorage.getProject).mockResolvedValue(saved);

        await openOnCSharpStore();

        expect(sentAs('apply')).toStrictEqual([
          expect.objectContaining({
            projectId: 'proj-1',
            changes: expect.objectContaining({ intent: 'moveSavedProject' }),
          }),
          expect.objectContaining({
            projectId: 'proj-1',
            changes: expect.objectContaining({
              intent: 'moveSavedProject',
              segmentAnalysisLinks: expect.objectContaining({
                creates: [expect.objectContaining({ segmentId: 'GEN 1:1' })],
              }),
            }),
          }),
        ]);
        expect(projectStorage.updateAnalysis).toHaveBeenCalledWith(
          expect.anything(),
          'proj-1',
          emptyAnalysis(),
          // eslint-disable-next-line no-null/no-null -- null clears the saved boundaries
          null,
          undefined,
        );
      });

      it('reports how far the move has got as it moves the saved analysis', async () => {
        const moveEmitter = { emit: jest.fn(), dispose: jest.fn() };
        __mockCreateNetworkEventEmitterAsync.mockImplementation(async (eventType: string) =>
          eventType === 'interlinearizer.onStoreMoveProgress'
            ? moveEmitter
            : { emit: jest.fn(), dispose: jest.fn() },
        );
        const saved = makeStubProject('proj-1');
        saved.analysis.segmentAnalysisLinks.push(makeSegmentLink('seg-analysis', 'GEN 1:1'));
        jest.mocked(projectStorage.getProject).mockResolvedValue(saved);

        await openOnCSharpStore();

        const progress = {
          sourceProjectId: 'src-project',
          interlinearProjectId: 'proj-1',
          total: 1,
        };
        expect(moveEmitter.emit.mock.calls).toStrictEqual([
          [{ ...progress, moved: 0 }],
          [{ ...progress, moved: 1 }],
        ]);
      });

      it('refuses to discard a book', async () => {
        const { sessionId, discardBook } = await openOnCSharpStore();

        await expect(discardBook({ sessionId, bookCode: 'GEN' })).rejects.toThrow(
          'keeps no draft to discard',
        );
      });

      it('refuses to discard every change', async () => {
        const { sessionId, discardAll } = await openOnCSharpStore();

        await expect(discardAll({ sessionId })).rejects.toThrow('keeps no draft to discard');
      });

      it('closes its source on the host once it closes', async () => {
        const { sessionId, closeSession } = await openOnCSharpStore();

        await closeSession({ sessionId });

        expect(sentAs('closeSource')).toStrictEqual([{ sourceProjectId: 'src-project' }]);
      });

      it('refuses to delete the project that it edits', async () => {
        const { deleteProject } = await openOnCSharpStore();

        await expect(deleteProject('proj-1')).rejects.toThrow(
          'cannot delete proj-1 while a session edits it on the C# store',
        );
        expect(projectStorage.deleteProject).not.toHaveBeenCalled();
      });

      it('deletes the project on the host and in storage once the session closes', async () => {
        const { sessionId, closeSession, deleteProject } = await openOnCSharpStore();
        await closeSession({ sessionId });
        jest
          .mocked(projectStorage.getProjectSummary)
          .mockResolvedValue(toProjectSummary(makeStubProject('proj-1')));

        await deleteProject('proj-1');

        expect(sentAs('deleteProject')).toStrictEqual([
          { sourceProjectId: 'src-project', projectId: 'proj-1' },
        ]);
        expect(projectStorage.deleteProject).toHaveBeenCalledWith(expect.anything(), 'proj-1');
      });

      it('keeps the project in storage when the host fails to delete it', async () => {
        const { sessionId, closeSession, deleteProject } = await openOnCSharpStore();
        await closeSession({ sessionId });
        jest
          .mocked(projectStorage.getProjectSummary)
          .mockResolvedValue(toProjectSummary(makeStubProject('proj-1')));
        jest.mocked(sendRepositoryCommand).mockRejectedValue(new Error('the host is gone'));

        await expect(deleteProject('proj-1')).rejects.toThrow('the host is gone');
        expect(projectStorage.deleteProject).not.toHaveBeenCalled();
      });

      it('leaves the host alone when deleting a Paratext 9 import', async () => {
        const { deleteProject } = await openOnCSharpStore();
        jest.mocked(projectStorage.getProjectSummary).mockResolvedValue(IMPORTED_SUMMARY);

        await deleteProject('import-id');

        expect(sentAs('deleteProject')).toStrictEqual([]);
        expect(projectStorage.deleteProject).toHaveBeenCalledWith(expect.anything(), 'import-id');
      });

      describe('while Send/Receive blocks the source', () => {
        const REFUSAL = 'read-only while Send/Receive runs';

        /** Opens the session as {@link openOnCSharpStore} does, with `src-project` blocked. */
        async function openBlocked() {
          __mockSendCommand.mockResolvedValue({ isBlocking: true, projectIds: ['SRC-PROJECT'] });
          const opened = await openOnCSharpStore();
          await new Promise(process.nextTick);
          return opened;
        }

        it('refuses Save As without creating the new project', async () => {
          const { sessionId, saveDraftAsProject } = await openBlocked();

          await expect(
            saveDraftAsProject(sessionId, 'src-project', ['en'], undefined, 'Copy'),
          ).rejects.toThrow(REFUSAL);
          expect(projectStorage.createProject).not.toHaveBeenCalled();
        });

        it('refuses saving over another project without copying', async () => {
          const { sessionId, saveDraftToProject } = await openBlocked();
          jest
            .mocked(projectStorage.getProjectSummary)
            .mockResolvedValue(toProjectSummary(makeStubProject('proj-2')));

          await expect(saveDraftToProject(sessionId, 'src-project', 'proj-2')).rejects.toThrow(
            REFUSAL,
          );
          expect(sentAs('apply')).toStrictEqual([]);
        });

        it('refuses deleting a project over the source', async () => {
          const { deleteProject } = await openBlocked();
          jest
            .mocked(projectStorage.getProjectSummary)
            .mockResolvedValue(toProjectSummary(makeStubProject('proj-2')));

          await expect(deleteProject('proj-2')).rejects.toThrow(REFUSAL);
          expect(sentAs('deleteProject')).toStrictEqual([]);
          expect(projectStorage.deleteProject).not.toHaveBeenCalled();
        });
      });

      /** Has the host answer each apply as one that leaves `analysisLanguages`. */
      function hostAppliesLanguages(analysisLanguages: string[]): void {
        const reply = jest.mocked(sendRepositoryCommand).getMockImplementation();
        jest.mocked(sendRepositoryCommand).mockImplementation(async (command, args) => {
          const method = command.slice(REPOSITORY_COMMAND_PREFIX.length);
          if (method === 'apply')
            return { intent: 'changeAnalysisLanguages', scope: { analysisLanguages } };
          if (method === 'findLinksByToken')
            return { tokenAnalysisLinks: [], phraseAnalysisLinks: [] };
          if (method === 'findLinksBySegment') return [];
          return reply?.(command, args);
        });
      }

      it("saves a change of the project's analysis languages to the saved project", async () => {
        const { sessionId, changeAnalysisLanguages } = await openOnCSharpStore();
        hostAppliesLanguages(['fr']);

        await changeAnalysisLanguages({ sessionId, analysisLanguages: ['fr'] });

        expect(projectStorage.updateAnalysisLanguages).toHaveBeenCalledWith(
          expect.anything(),
          'proj-1',
          ['fr'],
        );
      });

      it('logs a failed save of the analysis languages, keeping the change', async () => {
        const { sessionId, changeAnalysisLanguages } = await openOnCSharpStore();
        hostAppliesLanguages(['fr']);
        jest
          .mocked(projectStorage.updateAnalysisLanguages)
          .mockRejectedValue(new Error('disk full'));
        const warn = jest.spyOn(__mockLogger, 'warn').mockImplementation(() => {});

        const reply = await changeAnalysisLanguages({ sessionId, analysisLanguages: ['fr'] });

        expect(JSON.parse(reply)).toMatchObject({ changes: { intent: 'changeAnalysisLanguages' } });
        expect(warn).toHaveBeenCalledWith(
          'Interlinearizer: failed to save the analysis languages of proj-1',
          expect.any(Error),
        );
      });

      it("gives the host's project a metadata edit", async () => {
        const { updateProjectMetadata } = await openOnCSharpStore();
        jest
          .mocked(projectStorage.updateProjectMetadata)
          .mockResolvedValue({ ...makeStubProject('proj-1'), name: 'Renamed' });

        await updateProjectMetadata('proj-1', 'Renamed', undefined);

        expect(sentAs('updateProject')).toStrictEqual([
          { sourceProjectId: 'src-project', projectId: 'proj-1', name: 'Renamed' },
        ]);
      });

      it("gives the host's project a metadata edit after the store is turned off", async () => {
        const { updateProjectMetadata, setCSharpStore } = await openOnCSharpStore();
        await setCSharpStore(false);
        jest
          .mocked(projectStorage.updateProjectMetadata)
          .mockResolvedValue({ ...makeStubProject('proj-1'), name: 'Renamed' });

        await updateProjectMetadata('proj-1', 'Renamed', undefined);

        expect(sentAs('updateProject')).toStrictEqual([
          { sourceProjectId: 'src-project', projectId: 'proj-1', name: 'Renamed' },
        ]);
      });

      it("logs a failed metadata edit on the host, keeping the saved project's", async () => {
        const { updateProjectMetadata } = await openOnCSharpStore();
        const renamed = { ...makeStubProject('proj-1'), name: 'Renamed' };
        jest.mocked(projectStorage.updateProjectMetadata).mockResolvedValue(renamed);
        jest.mocked(sendRepositoryCommand).mockRejectedValue(new Error('the host is gone'));
        const warn = jest.spyOn(__mockLogger, 'warn').mockImplementation(() => {});

        await expect(updateProjectMetadata('proj-1', 'Renamed', undefined)).resolves.toBe(
          JSON.stringify(toProjectSummary(renamed)),
        );
        expect(warn).toHaveBeenCalledWith(
          'Interlinearizer: failed to update proj-1 on the C# store',
          expect.any(Error),
        );
      });
    });

    it("opens a Paratext 9 import's session read-only, found among the source's projects", async () => {
      jest
        .mocked(projectStorage.getProjectSummariesForSource)
        .mockResolvedValue([toProjectSummary(makeStubProject('other-id')), IMPORTED_SUMMARY]);
      jest
        .mocked(projectStorage.openPt9ImportRepository)
        .mockReturnValue(await stubRepository(emptyDraft('src-project'), true));
      const { openSession } = await activateSessionCommands();

      const opened = JSON.parse(
        await openSession({ sourceProjectId: 'src-project', importProjectId: 'import-id' }),
      );

      expect(opened.readOnly).toBe(true);
      expect(projectStorage.getProjectSummariesForSource).toHaveBeenCalledWith(
        expect.anything(),
        'src-project',
      );
      expect(projectStorage.openPt9ImportRepository).toHaveBeenCalledWith(
        expect.anything(),
        'import-id',
      );
    });

    it('reads the interface languages for a draft that lists no analysis language', async () => {
      jest
        .mocked(projectStorage.openDraftRepository)
        .mockReturnValue(await stubRepository(emptyDraft('src-project')));
      __mockSettingsGet.mockResolvedValue(['fr']);
      const { openSession } = await activateSessionCommands();

      await openSession({ sourceProjectId: 'src-project' });

      expect(__mockSettingsGet).toHaveBeenCalledWith('platform.interfaceLanguage');
    });

    it('logs the error, sends an error notification, and rethrows when the session cannot open', async () => {
      const failure = new Error('storage is down');
      jest.mocked(projectStorage.getProjectSummariesForSource).mockRejectedValue(failure);
      const { openSession } = await activateSessionCommands();

      await expect(
        openSession({ sourceProjectId: 'src-project', interlinearProjectId: 'proj-1' }),
      ).rejects.toThrow('storage is down');
      expect(__mockLogger.error).toHaveBeenCalledWith(
        'Interlinearizer: failed to open a session on project src-project',
        failure,
      );
      expect(__mockNotificationsSend).toHaveBeenCalledWith({
        message: '%interlinearizer_error_open_session_failed%',
        severity: 'error',
      });
    });

    it('tells the user the storage is off, and rethrows, when the C# store holds the project', async () => {
      jest
        .mocked(projectStorage.getProjectSummariesForSource)
        .mockResolvedValue([toProjectSummary(makeStubProject('proj-1'))]);
      jest.mocked(projectStorage.isStoreProject).mockResolvedValue(true);
      const { openSession } = await activateSessionCommands();

      await expect(
        openSession({ sourceProjectId: 'src-project', interlinearProjectId: 'proj-1' }),
      ).rejects.toThrow(StoreOffError);
      expect(__mockNotificationsSend).toHaveBeenCalledWith({
        message: '%interlinearizer_error_open_storeOff%',
        severity: 'error',
      });
    });

    it('logs and rethrows, but sends no notification, when the stored record is newer than this build', async () => {
      const failure = new Error(NEWER_DRAFT_REFUSAL);
      jest.mocked(projectStorage.getProjectSummariesForSource).mockRejectedValue(failure);
      const { openSession } = await activateSessionCommands();

      await expect(
        openSession({ sourceProjectId: 'src-project', interlinearProjectId: 'proj-1' }),
      ).rejects.toThrow(NEWER_DRAFT_REFUSAL);
      expect(__mockLogger.error).toHaveBeenCalledWith(
        'Interlinearizer: failed to open a session on project src-project',
        failure,
      );
      expect(__mockNotificationsSend).not.toHaveBeenCalled();
    });

    it("closes a session, releasing its draft's repository", async () => {
      const { openSession, closeSession } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      await closeSession({ sessionId });

      expect(projectStorage.releaseDraftRepository).toHaveBeenCalledWith('src-project');
    });

    it('logs and rethrows when closing a session fails', async () => {
      const { openSession, closeSession } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
      jest.spyOn(AnalysisSessions.prototype, 'close').mockRejectedValue(new Error('close failed'));

      await expect(closeSession({ sessionId })).rejects.toThrow('close failed');
      expect(__mockLogger.error).toHaveBeenCalledWith(
        `Interlinearizer: failed to close session ${sessionId}`,
        expect.any(Error),
      );
    });

    it('sets the analysis language of an open session', async () => {
      const { openSession, setAnalysisLanguage } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      await expect(
        setAnalysisLanguage({ sessionId, analysisLanguage: 'fr' }),
      ).resolves.toBeUndefined();
    });

    it('logs the error and rethrows when setting the language of a session that is not open', async () => {
      const { setAnalysisLanguage } = await activateSessionCommands();

      await expect(
        setAnalysisLanguage({ sessionId: 'not-a-session', analysisLanguage: 'fr' }),
      ).rejects.toThrow('no session not-a-session is open');
      expect(__mockLogger.error).toHaveBeenCalledWith(
        'Interlinearizer: failed to set the analysis language of session not-a-session',
        expect.any(Error),
      );
    });

    it('replies to an undo with what it applied, under the change id it was sent', async () => {
      const reverted: CommandReply = {
        changeId: 'change-1',
        changes: { intent: 'writeGloss', tokenAnalyses: { puts: [], deletes: ['ta-1'] } },
        poolBuckets: {},
        poolAnalyses: [],
        resegmentedBooks: [],
        staleTranslationBooks: [],
        staleGlossBooks: [],
        canUndo: false,
        canRedo: false,
      };
      jest.spyOn(AnalysisSessions.prototype, 'undo').mockResolvedValue(reverted);
      const { undoEdit } = await activateSessionCommands();

      await expect(undoEdit({ sessionId: 'session-id', changeId: 'change-1' })).resolves.toBe(
        JSON.stringify(reverted),
      );
      expect(AnalysisSessions.prototype.undo).toHaveBeenCalledWith('session-id', 'change-1');
    });

    it('names an undo sent with no change id afresh', async () => {
      jest.spyOn(AnalysisSessions.prototype, 'undo').mockResolvedValue(undefined);
      const { undoEdit } = await activateSessionCommands();

      await undoEdit({ sessionId: 'session-id' });

      expect(AnalysisSessions.prototype.undo).toHaveBeenCalledWith('session-id', undefined);
    });

    it('replies to an undo with nothing when there is no edit to undo', async () => {
      const { openSession, undoEdit } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      await expect(undoEdit({ sessionId })).resolves.toBeUndefined();
    });

    it('logs the error and rethrows when an undo fails', async () => {
      const { undoEdit } = await activateSessionCommands();

      await expect(undoEdit({ sessionId: 'not-a-session' })).rejects.toThrow(
        'no session not-a-session is open',
      );
      expect(__mockLogger.error).toHaveBeenCalledWith(
        'Interlinearizer: failed to undo an edit in session not-a-session',
        expect.any(Error),
      );
    });

    it('replies to a redo with what it applied, under the change id it was sent', async () => {
      const remade: CommandReply = {
        changeId: 'change-1',
        changes: { intent: 'writeGloss', tokenAnalyses: { puts: [], deletes: ['ta-1'] } },
        poolBuckets: {},
        poolAnalyses: [],
        resegmentedBooks: [],
        staleTranslationBooks: [],
        staleGlossBooks: [],
        canUndo: false,
        canRedo: false,
      };
      jest.spyOn(AnalysisSessions.prototype, 'redo').mockResolvedValue(remade);
      const { redoEdit } = await activateSessionCommands();

      await expect(redoEdit({ sessionId: 'session-id', changeId: 'change-1' })).resolves.toBe(
        JSON.stringify(remade),
      );
      expect(AnalysisSessions.prototype.redo).toHaveBeenCalledWith('session-id', 'change-1');
    });

    it('replies to a redo with nothing when there is no undone edit', async () => {
      const { openSession, redoEdit } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      await expect(redoEdit({ sessionId })).resolves.toBeUndefined();
    });

    it('logs the error and rethrows when a redo fails', async () => {
      const { redoEdit } = await activateSessionCommands();

      await expect(redoEdit({ sessionId: 'not-a-session' })).rejects.toThrow(
        'no session not-a-session is open',
      );
      expect(__mockLogger.error).toHaveBeenCalledWith(
        'Interlinearizer: failed to redo an edit in session not-a-session',
        expect.any(Error),
      );
    });

    it("replies with the differences the session's repository finds in its indexes", async () => {
      const { openSession, checkIndexes } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      await expect(checkIndexes({ sessionId })).resolves.toBe(
        JSON.stringify([{ index: 'tokenAnalyses', key: 'ta-1', missing: ['ta-1'], extra: [] }]),
      );
    });

    it("closes the source's session before starting its draft over", async () => {
      await seedDraft(CATS_BREAKDOWN);
      jest.mocked(projectStorage.startDraftOver).mockResolvedValue();
      const { openSession, getDraftEnvelope } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
      const startDraftOver = findRegisteredHandler('interlinearizer.startDraftOver');

      await startDraftOver?.({
        sourceProjectId: 'src-project',
        from: { analysisLanguages: ['fr'] },
      });

      await expect(getDraftEnvelope({ sessionId })).rejects.toThrow(
        `no session ${sessionId} is open`,
      );
    });

    it("lists the session's analysis language for a draft that lists none", async () => {
      jest
        .mocked(projectStorage.openDraftRepository)
        .mockReturnValue(await stubRepository(emptyDraft('src-project')));
      __mockSettingsGet.mockResolvedValue(['fr']);
      const { openSession, getDraftEnvelope } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      await expect(getDraftEnvelope({ sessionId }).then(JSON.parse)).resolves.toMatchObject({
        analysisLanguages: ['fr'],
      });
    });

    it("marks the draft saved in the session's history, so an undo back to the save is saved", async () => {
      const repository = await seedDraft({});
      jest.mocked(projectStorage.saveDraftToProject).mockResolvedValue(makeStubProject('proj-1'));
      const { openSession, writeGloss, undoEdit, saveDraftToProject } =
        await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
      await writeGloss({ sessionId, tokenRef: 'GEN 29:1:0', surfaceText: 'Then', value: 'puis' });

      await saveDraftToProject(sessionId, 'src-project', 'proj-1');
      await writeGloss({ sessionId, tokenRef: 'GEN 29:1:0', surfaceText: 'Then', value: 'alors' });
      await undoEdit({ sessionId });

      await expect(repository.exportAll()).resolves.toMatchObject({ draft: { dirty: false } });
    });

    it('warns and still replies with the saved project when the session cannot mark it saved', async () => {
      const repository = await seedDraft({});
      jest.spyOn(repository, 'markClean').mockRejectedValue(new Error('disk full'));
      jest.mocked(projectStorage.saveDraftToProject).mockResolvedValue(makeStubProject('proj-1'));
      const { openSession, saveDraftToProject } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      await expect(saveDraftToProject(sessionId, 'src-project', 'proj-1')).resolves.toBe(
        JSON.stringify(toProjectSummary(makeStubProject('proj-1'))),
      );
      expect(__mockLogger.warn).toHaveBeenCalledWith(
        `Interlinearizer: could not mark session ${sessionId}'s draft saved`,
        expect.any(Error),
      );
    });

    it("leaves the session's history unsaved when Save finds no project", async () => {
      const repository = await seedDraft({});
      jest.mocked(projectStorage.saveDraftToProject).mockResolvedValue(undefined);
      const { openSession, writeGloss, undoEdit, saveDraftToProject } =
        await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
      await writeGloss({ sessionId, tokenRef: 'GEN 29:1:0', surfaceText: 'Then', value: 'puis' });

      await saveDraftToProject(sessionId, 'src-project', 'proj-1');
      await writeGloss({ sessionId, tokenRef: 'GEN 29:1:0', surfaceText: 'Then', value: 'alors' });
      await undoEdit({ sessionId });

      await expect(repository.exportAll()).resolves.toMatchObject({ draft: { dirty: true } });
    });

    it("marks the draft saved in the session's history after Save As copies it whole", async () => {
      const repository = await seedDraft({});
      jest
        .mocked(projectStorage.saveDraftAsNewProject)
        .mockResolvedValue({ project: makeStubProject('proj-1'), omittedBooks: [] });
      const { openSession, writeGloss, undoEdit, saveDraftAsProject } =
        await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
      await writeGloss({ sessionId, tokenRef: 'GEN 29:1:0', surfaceText: 'Then', value: 'puis' });

      await saveDraftAsProject(sessionId, 'src-project', ['en'], undefined, 'Name');
      await writeGloss({ sessionId, tokenRef: 'GEN 29:1:0', surfaceText: 'Then', value: 'alors' });
      await undoEdit({ sessionId });

      await expect(repository.exportAll()).resolves.toMatchObject({ draft: { dirty: false } });
    });

    it("leaves the session's history unsaved when Save As leaves a book out", async () => {
      const repository = await seedDraft({});
      jest
        .mocked(projectStorage.saveDraftAsNewProject)
        .mockResolvedValue({ project: makeStubProject('proj-1'), omittedBooks: ['EXO'] });
      const { openSession, writeGloss, undoEdit, saveDraftAsProject } =
        await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
      await writeGloss({ sessionId, tokenRef: 'GEN 29:1:0', surfaceText: 'Then', value: 'puis' });

      await saveDraftAsProject(sessionId, 'src-project', ['en'], undefined, 'Name');
      await writeGloss({ sessionId, tokenRef: 'GEN 29:1:0', surfaceText: 'Then', value: 'alors' });
      await undoEdit({ sessionId });

      await expect(repository.exportAll()).resolves.toMatchObject({ draft: { dirty: true } });
    });

    it('logs the error and rethrows when the indexes cannot be checked', async () => {
      const { checkIndexes } = await activateSessionCommands();

      await expect(checkIndexes({ sessionId: 'not-a-session' })).rejects.toThrow(
        'no session not-a-session is open',
      );
      expect(__mockLogger.error).toHaveBeenCalledWith(
        'Interlinearizer: failed to check the indexes of session not-a-session',
        expect.any(Error),
      );
    });

    it("writes a token's gloss in the session's language, replying with the changes", async () => {
      const { openSession, setAnalysisLanguage, writeGloss } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
      await setAnalysisLanguage({ sessionId, analysisLanguage: 'fr' });

      const { changes } = JSON.parse(
        await writeGloss({ sessionId, tokenRef: 'GEN 29:1:0', surfaceText: 'Then', value: 'puis' }),
      );

      expect(changes).toMatchObject({
        intent: 'writeGloss',
        tokenAnalyses: { puts: [{ surfaceText: 'Then', gloss: { fr: 'puis' } }], deletes: [] },
        tokenAnalysisLinks: {
          puts: [{ status: 'approved', token: { tokenRef: 'GEN 29:1:0', surfaceText: 'Then' } }],
          deletes: [],
        },
      });
    });

    describe("a session's text", () => {
      it("reports how far the session source's text has been read", async () => {
        jest.mocked(bookService.getTextReadStatus).mockResolvedValue('{"booksAttempted":1}');
        const { openSession, getTextReadStatus } = await activateSessionCommands();
        const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

        await expect(getTextReadStatus({ sessionId })).resolves.toBe('{"booksAttempted":1}');
        expect(bookService.getTextReadStatus).toHaveBeenCalledWith('src-project');
      });

      it("reads again the session source's failed books", async () => {
        const { openSession, retryTextRead } = await activateSessionCommands();
        const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

        await retryTextRead({ sessionId });

        expect(bookService.retryFailedBooks).toHaveBeenCalledWith('src-project');
      });

      it('logs and rethrows when a retried read names no open session', async () => {
        const { retryTextRead } = await activateSessionCommands();

        await expect(retryTextRead({ sessionId: 'no-session' })).rejects.toThrow(
          'no session no-session is open',
        );
        expect(__mockLogger.error).toHaveBeenCalledWith(
          'Interlinearizer: failed to read the text of session no-session again',
          expect.any(Error),
        );
      });

      it("starts no read of the session source's text on open", async () => {
        const { openSession } = await activateSessionCommands();

        await openSession({ sourceProjectId: 'src-project' });

        expect(bookService.startTextRead).not.toHaveBeenCalled();
      });

      it("starts the session source's read when its status is first asked for", async () => {
        const { openSession, getTextReadStatus } = await activateSessionCommands();
        const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

        await getTextReadStatus({ sessionId });

        expect(bookService.startTextRead).toHaveBeenCalledWith('src-project');
      });

      it('names the session open on a source, for the performance harness', async () => {
        const { openSession, sessionIdFor } = await activateSessionCommands();
        const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

        await expect(sessionIdFor('src-project')).resolves.toBe(sessionId);
      });

      it('names no session for a source with none open', async () => {
        const { sessionIdFor } = await activateSessionCommands();

        await expect(sessionIdFor('src-project')).resolves.toBeUndefined();
      });

      it("ends the session source's read when the session closes", async () => {
        const { openSession, closeSession, getTextReadStatus } = await activateSessionCommands();
        const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
        await getTextReadStatus({ sessionId });

        await closeSession({ sessionId });

        expect(bookService.stopTextRead).toHaveBeenCalledWith('src-project');
      });

      describe('while session reads are skipped', () => {
        beforeEach(() => {
          jest.mocked(hostPerf.sessionReadsAreSkipped).mockReturnValue(true);
        });

        it("starts no read when a session's status is asked for", async () => {
          const { openSession, getTextReadStatus } = await activateSessionCommands();
          const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

          await getTextReadStatus({ sessionId });

          expect(bookService.startTextRead).not.toHaveBeenCalled();
        });

        it("reports a session's read as never finishing", async () => {
          const { openSession, getTextReadStatus } = await activateSessionCommands();
          const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

          await expect(getTextReadStatus({ sessionId })).resolves.toBe(
            JSON.stringify({ booksAttempted: 0, bookCount: 1, failedBookIds: [] }),
          );
          expect(bookService.getTextReadStatus).not.toHaveBeenCalled();
        });

        it('refuses a session that is not open', async () => {
          const { getTextReadStatus } = await activateSessionCommands();

          await expect(getTextReadStatus({ sessionId: 'no-session' })).rejects.toThrow(
            'no session no-session is open',
          );
        });
      });

      it('logs the session when its read cannot be reported', async () => {
        const { getTextReadStatus } = await activateSessionCommands();

        await expect(getTextReadStatus({ sessionId: 'no-session' })).rejects.toThrow(
          'no session no-session is open',
        );
        expect(__mockLogger.error).toHaveBeenCalledWith(
          'Interlinearizer: failed to read the text of session no-session',
          expect.any(Error),
        );
      });
    });

    it('edits under the change id sent, replying with the pool buckets the edit touched', async () => {
      const { openSession, writeGloss } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      const reply = JSON.parse(
        await writeGloss({
          sessionId,
          tokenRef: 'GEN 29:1:0',
          surfaceText: 'Then',
          value: 'next',
          changeId: 'change-1',
        }),
      );
      const again = JSON.parse(
        await writeGloss({
          sessionId,
          tokenRef: 'GEN 29:1:0',
          surfaceText: 'Then',
          value: 'next',
          changeId: 'change-1',
        }),
      );

      expect(reply.changeId).toBe('change-1');
      expect(reply.poolBuckets).toStrictEqual({
        then: [{ analysisId: reply.changes.tokenAnalyses.puts[0].id, frequency: 1 }],
      });
      expect(again).toStrictEqual(reply);
    });

    it('tells views what an edit touched, in the book the source keeps under its boundaries', async () => {
      const emitter = { emit: jest.fn(), dispose: jest.fn() };
      __mockCreateNetworkEventEmitterAsync.mockResolvedValue(emitter);
      const segmentation = { removedVerseStarts: ['GEN 29:2:0'], addedStarts: [] };
      await seedDraft({}, segmentation);
      jest.mocked(bookService.heldBook).mockReturnValue(VERSE_BOOK);
      const { openSession, writeGloss } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      const { changes } = JSON.parse(
        await writeGloss({
          sessionId,
          tokenRef: 'GEN 29:2:0',
          surfaceText: 'And',
          value: 'and',
          changeId: 'change-1',
        }),
      );

      expect(bookService.heldBook).toHaveBeenCalledWith('src-project', 'GEN', segmentation);
      expect(emitter.emit).toHaveBeenCalledWith({
        sessionId,
        changeId: 'change-1',
        books: [{ bookId: 'GEN', ranges: [{ start: 1, end: 2 }] }],
        analysisIds: [changes.tokenAnalyses.puts[0].id],
        forms: ['and'],
        queries: ['getCatalogRows', 'getConcordance'],
      });
    });

    it("names no boundaries for a book the session's draft sets none in", async () => {
      const { openSession, writeGloss } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      await writeGloss({ sessionId, tokenRef: 'GEN 29:1:0', surfaceText: 'Then', value: 'next' });

      expect(bookService.heldBook).toHaveBeenCalledWith('src-project', 'GEN', undefined);
    });

    describe('the steps undo hands back', () => {
      const tokenThen = {
        tokenAnalyses: [
          { id: 'ta-then', ...FIXTURE_STAMPS, surfaceText: 'Then', gloss: { en: 'next' } },
        ],
        tokenAnalysisLinks: [
          {
            id: 'tl-then',
            analysisId: 'ta-then',
            ...FIXTURE_STAMPS,
            status: 'approved' as const,
            token: { tokenRef: 'GEN 29:1:0', surfaceText: 'Then' },
          },
        ],
      };
      const thenJacob = [
        { tokenRef: 'GEN 29:1:0', surfaceText: 'Then' },
        { tokenRef: 'GEN 29:1:5', surfaceText: 'Jacob' },
      ];

      /** The step that undoing the latest edit of `sessionId` hands back. */
      async function undoneStep(
        undoEdit: CommandHandlers['interlinearizer.undoEdit'],
        sessionId: string,
      ) {
        return JSON.parse((await undoEdit({ sessionId })) ?? '{}').step;
      }

      it('places a token edit at its token', async () => {
        const { openSession, writeGloss, undoEdit } = await activateSessionCommands();
        const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
        await writeGloss({ sessionId, tokenRef: 'GEN 29:1:0', surfaceText: 'Then', value: 'next' });

        await expect(undoneStep(undoEdit, sessionId)).resolves.toStrictEqual({
          location: 'GEN 29:1:0',
        });
      });

      it("places a phrase edit at the phrase's first token", async () => {
        const { openSession, createPhrase, deletePhrase, undoEdit } =
          await activateSessionCommands();
        const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
        const { changes } = JSON.parse(await createPhrase({ sessionId, tokens: thenJacob }));
        await deletePhrase({ sessionId, phraseId: changes.phraseAnalysisLinks.puts[0].id });

        await expect(undoneStep(undoEdit, sessionId)).resolves.toStrictEqual({
          location: 'GEN 29:1:0',
        });
        await expect(undoneStep(undoEdit, sessionId)).resolves.toStrictEqual({
          location: 'GEN 29:1:0',
        });
      });

      it("places a reshaping that empties a phrase at the phrase's first token", async () => {
        const { openSession, createPhrase, updatePhrase, undoEdit } =
          await activateSessionCommands();
        const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
        const { changes } = JSON.parse(await createPhrase({ sessionId, tokens: thenJacob }));
        await updatePhrase({
          sessionId,
          phraseId: changes.phraseAnalysisLinks.puts[0].id,
          tokens: [],
        });

        await expect(undoneStep(undoEdit, sessionId)).resolves.toStrictEqual({
          location: 'GEN 29:1:0',
        });
      });

      it('places a free-translation edit at its segment', async () => {
        const { openSession, writeSegmentFreeTranslation, undoEdit } =
          await activateSessionCommands();
        const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
        await writeSegmentFreeTranslation({
          sessionId,
          segmentId: 'GEN 29:2',
          surfaceText: 'And he looked',
          value: 'x',
        });

        await expect(undoneStep(undoEdit, sessionId)).resolves.toStrictEqual({
          location: 'GEN 29:2',
        });
      });

      it('names a catalog edit by its row and the analysis it leaves holding it', async () => {
        await seedDraft(tokenThen);
        const { openSession, writeAnalysisGloss, undoEdit } = await activateSessionCommands();
        const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
        await writeAnalysisGloss({ sessionId, analysisId: 'ta-then', value: 'later' });

        await expect(undoneStep(undoEdit, sessionId)).resolves.toStrictEqual({
          summary: {
            kind: 'catalogEdit',
            form: 'Then',
            analysisId: 'ta-then',
            survivingAnalysisId: 'ta-then',
          },
        });
      });

      it('names the analysis that an unused row was folded into', async () => {
        await seedDraft({
          ...tokenThen,
          tokenAnalyses: [
            ...tokenThen.tokenAnalyses,
            { id: 'ta-spare', ...FIXTURE_STAMPS, surfaceText: 'Then', gloss: { en: 'on' } },
          ],
        });
        const { openSession, writeAnalysisGloss, undoEdit } = await activateSessionCommands();
        const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
        await writeAnalysisGloss({ sessionId, analysisId: 'ta-spare', value: 'next' });

        await expect(undoneStep(undoEdit, sessionId)).resolves.toStrictEqual({
          summary: {
            kind: 'catalogEdit',
            form: 'Then',
            analysisId: 'ta-spare',
            survivingAnalysisId: 'ta-then',
          },
        });
      });

      it('names a deletion by the form and uses of what it deleted', async () => {
        await seedDraft(tokenThen);
        const { openSession, deleteAnalyses, undoEdit } = await activateSessionCommands();
        const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
        await deleteAnalyses({ sessionId, analysisIds: ['ta-then'] });

        await expect(undoneStep(undoEdit, sessionId)).resolves.toStrictEqual({
          summary: { kind: 'catalogDelete', form: 'Then', analysisId: 'ta-then', count: 1 },
        });
      });

      it('names a gloss clear by how many analyses it cleared', async () => {
        await seedDraft(tokenThen);
        const { openSession, clearAnalysisGlosses, undoEdit } = await activateSessionCommands();
        const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
        await clearAnalysisGlosses({ sessionId, analysisIds: ['ta-then'] });

        await expect(undoneStep(undoEdit, sessionId)).resolves.toStrictEqual({
          summary: { kind: 'catalogClearGlossChecked', count: 1 },
        });
      });

      describe('keeping a stale breakdown', () => {
        const staleThen = {
          ...tokenThen,
          tokenAnalyses: tokenThen.tokenAnalyses.map((analysis) => ({
            ...analysis,
            morphemes: [{ id: 'm-then', form: 'Than', writingSystem: 'en' }],
            morphemesStale: true,
          })),
        };

        it('places the step at the token it was kept from', async () => {
          await seedDraft(staleThen);
          const { openSession, confirmAnalysisMorphemes, undoEdit } =
            await activateSessionCommands();
          const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
          await confirmAnalysisMorphemes({
            sessionId,
            analysisId: 'ta-then',
            tokenRef: 'GEN 29:1:0',
          });

          await expect(undoneStep(undoEdit, sessionId)).resolves.toStrictEqual({
            location: 'GEN 29:1:0',
          });
        });

        it('names the catalog row when kept from no token', async () => {
          await seedDraft(staleThen);
          const { openSession, confirmAnalysisMorphemes, undoEdit } =
            await activateSessionCommands();
          const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
          await confirmAnalysisMorphemes({ sessionId, analysisId: 'ta-then' });

          await expect(undoneStep(undoEdit, sessionId)).resolves.toStrictEqual({
            summary: {
              kind: 'catalogEdit',
              form: 'Then',
              analysisId: 'ta-then',
              survivingAnalysisId: 'ta-then',
            },
          });
        });
      });

      it('names a discard by what it discarded', async () => {
        await seedDraft(tokenThen);
        const { openSession, discardBook, undoEdit } = await activateSessionCommands();
        const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
        await discardBook({ sessionId, bookCode: 'GEN' });

        await expect(undoneStep(undoEdit, sessionId)).resolves.toStrictEqual({
          summary: { kind: 'discardBook', book: 'GEN' },
        });
      });

      it('names no step for a stale edit, as the view makes it at no place', async () => {
        await seedDraft(staleToken);
        const { openSession, discardStaleAnalysis, undoEdit } = await activateSessionCommands();
        const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
        await discardStaleAnalysis({ sessionId, analysisId: 'ta-then', tokenRef: 'GEN 29:1:0' });

        await expect(undoneStep(undoEdit, sessionId)).resolves.toBeUndefined();
      });
    });

    it('logs the error and rethrows when an edit fails', async () => {
      const { writeGloss } = await activateSessionCommands();

      await expect(
        writeGloss({
          sessionId: 'not-a-session',
          tokenRef: 'GEN 29:1:0',
          surfaceText: 'Then',
          value: 'next',
        }),
      ).rejects.toThrow('no session not-a-session is open');
      expect(__mockLogger.error).toHaveBeenCalledWith(
        'Interlinearizer: failed to writeGloss in session not-a-session',
        expect.any(Error),
      );
    });

    it('approves an analysis for a token, replying with the changes', async () => {
      await seedDraft({
        tokenAnalyses: [
          { id: 'ta-then', ...FIXTURE_STAMPS, surfaceText: 'Then', gloss: { en: 'next' } },
        ],
      });
      const { openSession, approveAnalysisForToken } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      const { changes } = JSON.parse(
        await approveAnalysisForToken({
          sessionId,
          tokenRef: 'GEN 29:1:0',
          surfaceText: 'Then',
          analysisId: 'ta-then',
        }),
      );

      expect(changes).toMatchObject({
        intent: 'approveAnalysisForToken',
        tokenAnalysisLinks: {
          puts: [
            {
              analysisId: 'ta-then',
              status: 'approved',
              token: { tokenRef: 'GEN 29:1:0', surfaceText: 'Then' },
            },
          ],
          deletes: [],
        },
      });
    });

    it("writes a token's morpheme breakdown, replying with the changes", async () => {
      const { openSession, writeMorphemes } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      const { changes } = JSON.parse(
        await writeMorphemes({
          sessionId,
          tokenRef: 'GEN 29:1:0',
          surfaceText: 'cats',
          forms: ['cat', '-s'],
          writingSystem: 'en',
        }),
      );

      expect(changes).toMatchObject({
        intent: 'writeMorphemes',
        tokenAnalyses: {
          puts: [
            {
              surfaceText: 'cats',
              morphemes: [
                { id: expect.any(String), form: 'cat', writingSystem: 'en' },
                { id: expect.any(String), form: '-s', writingSystem: 'en' },
              ],
            },
          ],
          deletes: [],
        },
        tokenAnalysisLinks: {
          puts: [{ status: 'approved', token: { tokenRef: 'GEN 29:1:0', surfaceText: 'cats' } }],
          deletes: [],
        },
      });
    });

    it("removes a token's morpheme breakdown, replying with the changes", async () => {
      await seedDraft(CATS_BREAKDOWN);
      const { openSession, deleteMorphemes } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      const { changes } = JSON.parse(await deleteMorphemes({ sessionId, tokenRef: 'GEN 29:1:0' }));

      expect(changes).toMatchObject({
        intent: 'deleteMorphemes',
        tokenAnalyses: { puts: [], deletes: ['ta-cats'] },
        tokenAnalysisLinks: { puts: [], deletes: ['tl-cats'] },
      });
    });

    it("glosses a morpheme in the session's language, replying with the changes", async () => {
      await seedDraft(CATS_BREAKDOWN);
      const { openSession, setAnalysisLanguage, writeMorphemeGloss } =
        await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
      await setAnalysisLanguage({ sessionId, analysisLanguage: 'fr' });

      const { changes } = JSON.parse(
        await writeMorphemeGloss({
          sessionId,
          tokenRef: 'GEN 29:1:0',
          morphemeId: 'm-cat',
          value: 'chat',
        }),
      );

      expect(changes).toMatchObject({
        intent: 'writeMorphemeGloss',
        tokenAnalyses: {
          puts: [
            { id: 'ta-cats', morphemes: [{ id: 'm-cat', gloss: { fr: 'chat' } }, { id: 'm-s' }] },
          ],
          deletes: [],
        },
      });
    });

    it('discards the place an analysis went stale at, replying with the changes', async () => {
      await seedDraft(staleToken);
      const { openSession, discardStaleAnalysis } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      await expect(
        discardStaleAnalysis({ sessionId, analysisId: 'ta-then', tokenRef: 'GEN 29:1:0' }).then(
          changesOf,
        ),
      ).resolves.toStrictEqual({
        intent: 'discardStaleAnalysis',
        tokenAnalyses: {
          puts: [],
          deletes: ['ta-then'],
          removed: [expect.objectContaining({ id: 'ta-then' })],
        },
        tokenAnalysisLinks: {
          puts: [],
          deletes: ['tl-stale'],
          removed: [expect.objectContaining({ id: 'tl-stale' })],
        },
      });
    });

    it('reapplies a stale analysis on a token, replying with the changes', async () => {
      await seedDraft(staleToken);
      const { openSession, reapplyStaleAnalysis } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      const { changes } = JSON.parse(
        await reapplyStaleAnalysis({
          sessionId,
          analysisId: 'ta-then',
          staleTokenRef: 'GEN 29:1:0',
          tokenRef: 'GEN 29:2:0',
          surfaceText: 'Then',
        }),
      );

      expect(changes).toMatchObject({
        intent: 'reapplyStaleAnalysis',
        tokenAnalysisLinks: {
          puts: [
            {
              analysisId: 'ta-then',
              status: 'approved',
              token: { tokenRef: 'GEN 29:2:0', surfaceText: 'Then' },
            },
          ],
          deletes: ['tl-stale'],
        },
      });
    });

    it('keeps a stale free translation for a segment, replying with the changes', async () => {
      await seedDraft(staleTranslation);
      const { openSession, keepStaleFreeTranslation } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      const { changes } = JSON.parse(
        await keepStaleFreeTranslation({
          sessionId,
          analysisId: 'sa-1',
          segmentId: 'GEN 29:1',
          surfaceText: 'Then Jacob set out',
        }),
      );

      expect(changes).toMatchObject({
        intent: 'keepStaleFreeTranslation',
        segmentAnalyses: { puts: [{ id: 'sa-1', surfaceText: 'Then Jacob set out' }], deletes: [] },
        segmentAnalysisLinks: {
          puts: [{ id: 'sl-stale', status: 'approved', segmentId: 'GEN 29:1' }],
          deletes: [],
        },
      });
    });

    it('discards a stale free translation, replying with the changes', async () => {
      await seedDraft(staleTranslation);
      const { openSession, discardStaleFreeTranslation } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      await expect(
        discardStaleFreeTranslation({ sessionId, analysisId: 'sa-1' }).then(changesOf),
      ).resolves.toStrictEqual({
        intent: 'discardStaleFreeTranslation',
        segmentAnalyses: {
          puts: [],
          deletes: ['sa-1'],
          removed: [expect.objectContaining({ id: 'sa-1' })],
        },
        segmentAnalysisLinks: {
          puts: [],
          deletes: ['sl-stale'],
          removed: [expect.objectContaining({ id: 'sl-stale' })],
        },
      });
    });

    const thenJacob: TokenSnapshot[] = [
      { tokenRef: 'GEN 29:1:0', surfaceText: 'Then' },
      { tokenRef: 'GEN 29:1:5', surfaceText: 'Jacob' },
    ];

    const wentOn: TokenSnapshot[] = [
      { tokenRef: 'GEN 29:1:11', surfaceText: 'went' },
      { tokenRef: 'GEN 29:1:16', surfaceText: 'on' },
    ];

    it('creates a phrase, replying with the changes', async () => {
      const { openSession, createPhrase } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      const { changes } = JSON.parse(await createPhrase({ sessionId, tokens: thenJacob }));

      expect(changes).toMatchObject({
        intent: 'createPhrase',
        phraseAnalyses: { puts: [{ surfaceText: 'Then Jacob' }], deletes: [] },
        phraseAnalysisLinks: { puts: [{ status: 'approved', tokens: thenJacob }], deletes: [] },
      });
      expect(bookService.getSegmentedBook).toHaveBeenCalledWith('src-project', 'GEN', undefined);
    });

    it("checks a phrase against the segments the draft's boundaries make", async () => {
      await seedDraft({}, { removedVerseStarts: ['GEN 29:2:0', 'EXO 1:2:0'], addedStarts: [] });
      const { openSession, createPhrase } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      await createPhrase({ sessionId, tokens: thenJacob });

      expect(bookService.getSegmentedBook).toHaveBeenCalledWith('src-project', 'GEN', {
        removedVerseStarts: ['GEN 29:2:0', 'EXO 1:2:0'],
        addedStarts: [],
      });
    });

    const journeyAnd: TokenSnapshot[] = [
      { tokenRef: 'GEN 29:1:23', surfaceText: 'journey' },
      { tokenRef: 'GEN 29:2:0', surfaceText: 'And' },
    ];

    const suggested = (tokens: TokenSnapshot[]): Partial<TextAnalysis> => ({
      phraseAnalyses: [{ id: 'pa-1', ...FIXTURE_STAMPS, surfaceText: 'journey And' }],
      phraseAnalysisLinks: [
        { id: 'pl-1', analysisId: 'pa-1', ...FIXTURE_STAMPS, status: 'suggested', tokens },
      ],
    });

    it.each([
      [
        'createPhrase',
        (c: SessionCommands, id: string) => c.createPhrase({ sessionId: id, tokens: journeyAnd }),
      ],
      [
        'updatePhrase',
        (c: SessionCommands, id: string) =>
          c.updatePhrase({ sessionId: id, phraseId: 'pl-1', tokens: journeyAnd }),
      ],
      [
        'mergePhrases',
        (c: SessionCommands, id: string) =>
          c.mergePhrases({ sessionId: id, targetPhraseId: 'pl-1', tokens: journeyAnd }),
      ],
      [
        'approvePhrase',
        (c: SessionCommands, id: string) => c.approvePhrase({ sessionId: id, phraseId: 'pl-1' }),
      ],
    ])('refuses %s over tokens in two segments, logging the error', async (intent, command) => {
      await seedDraft(suggested(journeyAnd));
      const commands = await activateSessionCommands();
      const { sessionId } = JSON.parse(
        await commands.openSession({ sourceProjectId: 'src-project' }),
      );

      await expect(command(commands, sessionId)).rejects.toThrow(
        "a phrase's tokens must lie within one segment of the text",
      );
      expect(__mockLogger.error).toHaveBeenCalledWith(
        `Interlinearizer: failed to ${intent} in session ${sessionId}`,
        expect.any(Error),
      );
    });

    it('refuses a phrase over a token the text lacks', async () => {
      const { openSession, createPhrase } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      await expect(
        createPhrase({
          sessionId,
          tokens: [thenJacob[0], { tokenRef: 'GEN 29:1:1', surfaceText: 'Jacob' }],
        }),
      ).rejects.toThrow("a phrase's tokens must lie within one segment of the text");
    });

    it('approves a suggested phrase within one segment, replying with the changes', async () => {
      await seedDraft(suggested(thenJacob));
      const { openSession, approvePhrase } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      await expect(
        approvePhrase({ sessionId, phraseId: 'pl-1' }).then(changesOf),
      ).resolves.toMatchObject({
        intent: 'approvePhrase',
        phraseAnalysisLinks: { puts: [{ id: 'pl-1', status: 'approved' }], deletes: [] },
      });
    });

    it('leaves an approved phrase approved without reading the text', async () => {
      await seedDraft({
        ...suggested(journeyAnd),
        phraseAnalysisLinks: [
          {
            id: 'pl-1',
            analysisId: 'pa-1',
            ...FIXTURE_STAMPS,
            status: 'approved',
            tokens: journeyAnd,
          },
        ],
      });
      const { openSession, approvePhrase } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      await expect(
        approvePhrase({ sessionId, phraseId: 'pl-1' }).then(changesOf),
      ).resolves.toStrictEqual({
        intent: 'approvePhrase',
      });
      expect(bookService.getSegmentedBook).not.toHaveBeenCalled();
    });

    it('removes a phrase given no tokens without reading the text', async () => {
      await seedDraft(suggested(journeyAnd));
      const { openSession, updatePhrase } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      await expect(
        updatePhrase({ sessionId, phraseId: 'pl-1', tokens: [] }).then(changesOf),
      ).resolves.toMatchObject({
        intent: 'updatePhrase',
        phraseAnalysisLinks: { puts: [], deletes: ['pl-1'] },
      });
      expect(bookService.getSegmentedBook).not.toHaveBeenCalled();
    });

    it("writes a phrase's gloss in the session's language, replying with the changes", async () => {
      await seedDraft({
        phraseAnalyses: [{ id: 'pa-1', ...FIXTURE_STAMPS, surfaceText: 'Then Jacob' }],
        phraseAnalysisLinks: [
          {
            id: 'pl-1',
            analysisId: 'pa-1',
            ...FIXTURE_STAMPS,
            status: 'approved',
            tokens: thenJacob,
          },
        ],
      });
      const { openSession, setAnalysisLanguage, writePhraseGloss } =
        await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
      await setAnalysisLanguage({ sessionId, analysisLanguage: 'fr' });

      const { changes } = JSON.parse(
        await writePhraseGloss({ sessionId, phraseId: 'pl-1', value: 'puis Jacob' }),
      );

      expect(changes).toMatchObject({
        intent: 'writePhraseGloss',
        phraseAnalyses: { puts: [{ id: 'pa-1', gloss: { fr: 'puis Jacob' } }], deletes: [] },
        phraseAnalysisLinks: { puts: [{ id: 'pl-1' }], deletes: [] },
      });
    });

    it('merges a token into a phrase when no absorbed phrase is named, replying with the changes', async () => {
      await seedDraft({
        phraseAnalyses: [{ id: 'pa-1', ...FIXTURE_STAMPS, surfaceText: 'Then Jacob' }],
        phraseAnalysisLinks: [
          {
            id: 'pl-1',
            analysisId: 'pa-1',
            ...FIXTURE_STAMPS,
            status: 'approved',
            tokens: thenJacob,
          },
        ],
      });
      const { openSession, mergePhrases } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
      const thenJacobWent = [...thenJacob, wentOn[0]];

      const { changes } = JSON.parse(
        await mergePhrases({ sessionId, targetPhraseId: 'pl-1', tokens: thenJacobWent }),
      );

      expect(changes).toMatchObject({
        intent: 'mergePhrases',
        phraseAnalyses: { puts: [{ id: 'pa-1', surfaceText: 'Then Jacob went' }], deletes: [] },
        phraseAnalysisLinks: { puts: [{ id: 'pl-1', tokens: thenJacobWent }], deletes: [] },
      });
    });

    it("splits a phrase in its book's document order, replying with the changes", async () => {
      const before: TokenSnapshot[] = [
        { tokenRef: 'GEN 29:1:0', surfaceText: 'Then' },
        { tokenRef: 'GEN 29:1:5', surfaceText: 'Jacob' },
      ];
      const after: TokenSnapshot[] = [
        { tokenRef: 'GEN 29:1:11', surfaceText: 'went' },
        { tokenRef: 'GEN 29:2:0', surfaceText: 'And' },
      ];
      await seedDraft({
        phraseAnalyses: [{ id: 'pa-1', ...FIXTURE_STAMPS, surfaceText: 'Then Jacob went And' }],
        phraseAnalysisLinks: [
          {
            id: 'pl-1',
            analysisId: 'pa-1',
            ...FIXTURE_STAMPS,
            status: 'approved',
            tokens: [...after, ...before],
          },
        ],
      });
      const { openSession, splitPhrase } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      const { changes } = JSON.parse(
        await splitPhrase({ sessionId, phraseId: 'pl-1', splitAfterTokenRef: 'GEN 29:1:5' }),
      );

      expect(changes).toMatchObject({
        intent: 'splitPhrase',
        phraseAnalysisLinks: {
          puts: [
            { id: 'pl-1', tokens: before },
            { status: 'approved', tokens: after },
          ],
          deletes: [],
        },
      });
    });

    type SessionCommands = Awaited<ReturnType<typeof activateSessionCommands>>;

    it.each([
      [
        'updatePhrase',
        'updatePhrase',
        (c: SessionCommands, id: string) =>
          c.updatePhrase({ sessionId: id, phraseId: 'pl-1', tokens: thenJacob }),
      ],
      [
        'deletePhrase',
        'deletePhrase',
        (c: SessionCommands, id: string) => c.deletePhrase({ sessionId: id, phraseId: 'pl-1' }),
      ],
      [
        'mergePhrases absorbing a phrase',
        'mergePhrases',
        (c: SessionCommands, id: string) =>
          c.mergePhrases({
            sessionId: id,
            targetPhraseId: 'pl-1',
            tokens: thenJacob,
            absorbedPhraseId: 'pl-2',
          }),
      ],
      [
        'mergePhrases absorbing a token in no phrase',
        'mergePhrases',
        (c: SessionCommands, id: string) =>
          c.mergePhrases({ sessionId: id, targetPhraseId: 'pl-1', tokens: thenJacob }),
      ],
      [
        'approvePhrase',
        'approvePhrase',
        (c: SessionCommands, id: string) => c.approvePhrase({ sessionId: id, phraseId: 'pl-1' }),
      ],
      [
        'writeSegmentFreeTranslation clearing nothing',
        'writeSegmentFreeTranslation',
        (c: SessionCommands, id: string) =>
          c.writeSegmentFreeTranslation({
            sessionId: id,
            segmentId: 'GEN 29:1',
            surfaceText: 'Then Jacob went',
            value: '',
            adoptStaleAnalysisId: 'sa-stale',
          }),
      ],
      [
        'writeSegmentFreeTranslation clearing nothing, adopting none',
        'writeSegmentFreeTranslation',
        (c: SessionCommands, id: string) =>
          c.writeSegmentFreeTranslation({
            sessionId: id,
            segmentId: 'GEN 29:1',
            surfaceText: 'Then Jacob went',
            value: '',
          }),
      ],
      [
        "mergeSegments on the book's first segment",
        'mergeSegments',
        (c: SessionCommands, id: string) =>
          c.mergeSegments({ sessionId: id, secondSegmentStartRef: 'GEN 29:1:0' }),
      ],
      [
        'splitSegment before a segment start',
        'splitSegment',
        (c: SessionCommands, id: string) =>
          c.splitSegment({ sessionId: id, tokenRef: 'GEN 29:2:0' }),
      ],
      [
        'moveBoundary onto the token it is at',
        'moveBoundary',
        (c: SessionCommands, id: string) =>
          c.moveBoundary({ sessionId: id, fromRef: 'GEN 29:2:0', toRef: 'GEN 29:2:0' }),
      ],
    ])(
      'runs %s as an edit of the session, replying with the changes',
      async (_name, intent, command) => {
        const commands = await activateSessionCommands();
        const { sessionId } = JSON.parse(
          await commands.openSession({ sourceProjectId: 'src-project' }),
        );

        await expect(command(commands, sessionId).then(changesOf)).resolves.toStrictEqual({
          intent,
        });
      },
    );

    it.each([
      [
        'createPhrase',
        (c: SessionCommands, id: string) => c.createPhrase({ sessionId: id, tokens: [] }),
      ],
      [
        'mergePhrases',
        (c: SessionCommands, id: string) =>
          c.mergePhrases({ sessionId: id, targetPhraseId: 'pl-1', tokens: [] }),
      ],
    ])('refuses %s over no tokens, logging the error', async (intent, command) => {
      const commands = await activateSessionCommands();
      const { sessionId } = JSON.parse(
        await commands.openSession({ sourceProjectId: 'src-project' }),
      );

      await expect(command(commands, sessionId)).rejects.toThrow(
        'a phrase needs at least one token',
      );
      expect(__mockLogger.error).toHaveBeenCalledWith(
        `Interlinearizer: failed to ${intent} in session ${sessionId}`,
        expect.any(Error),
      );
    });

    it.each([
      [
        'createPhrase',
        (c: SessionCommands, id: string) =>
          c.createPhrase({ sessionId: id, tokens: [thenJacob[1], wentOn[0]] }),
      ],
      [
        'updatePhrase',
        (c: SessionCommands, id: string) =>
          c.updatePhrase({ sessionId: id, phraseId: 'pl-2', tokens: [thenJacob[1], ...wentOn] }),
      ],
      [
        'mergePhrases',
        (c: SessionCommands, id: string) =>
          c.mergePhrases({
            sessionId: id,
            targetPhraseId: 'pl-2',
            tokens: [thenJacob[1], ...wentOn],
          }),
      ],
    ])('refuses %s over a token in another approved phrase', async (_intent, command) => {
      await seedDraft({
        phraseAnalyses: [
          { id: 'pa-1', ...FIXTURE_STAMPS, surfaceText: 'Then Jacob' },
          { id: 'pa-2', ...FIXTURE_STAMPS, surfaceText: 'went on' },
        ],
        phraseAnalysisLinks: [
          {
            id: 'pl-1',
            analysisId: 'pa-1',
            ...FIXTURE_STAMPS,
            status: 'approved',
            tokens: thenJacob,
          },
          {
            id: 'pl-2',
            analysisId: 'pa-2',
            ...FIXTURE_STAMPS,
            status: 'approved',
            tokens: wentOn,
          },
        ],
      });
      const commands = await activateSessionCommands();
      const { sessionId } = JSON.parse(
        await commands.openSession({ sourceProjectId: 'src-project' }),
      );

      await expect(command(commands, sessionId)).rejects.toThrow(ApprovalRuleError);
    });

    it("writes a segment's free translation in the session's language, replying with the changes", async () => {
      const { openSession, setAnalysisLanguage, writeSegmentFreeTranslation } =
        await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
      await setAnalysisLanguage({ sessionId, analysisLanguage: 'fr' });

      const { changes } = JSON.parse(
        await writeSegmentFreeTranslation({
          sessionId,
          segmentId: 'GEN 29:1',
          surfaceText: 'Then Jacob went',
          value: 'Au commencement',
        }),
      );

      expect(changes).toMatchObject({
        intent: 'writeSegmentFreeTranslation',
        segmentAnalyses: {
          puts: [{ surfaceText: 'Then Jacob went', freeTranslation: { fr: 'Au commencement' } }],
          deletes: [],
        },
        segmentAnalysisLinks: {
          puts: [{ status: 'approved', segmentId: 'GEN 29:1' }],
          deletes: [],
        },
      });
    });

    it.each([
      [
        'mergeSegments',
        (c: SessionCommands, id: string) =>
          c.mergeSegments({ sessionId: id, secondSegmentStartRef: 'GEN 29:2:0' }),
        { removedVerseStarts: ['GEN 29:2:0'], addedStarts: [] },
      ],
      [
        'splitSegment',
        (c: SessionCommands, id: string) =>
          c.splitSegment({ sessionId: id, tokenRef: 'GEN 29:1:5' }),
        { removedVerseStarts: [], addedStarts: [{ tokenRef: 'GEN 29:1:5', surfaceText: 'Jacob' }] },
      ],
      [
        'moveBoundary',
        (c: SessionCommands, id: string) =>
          c.moveBoundary({ sessionId: id, fromRef: 'GEN 29:2:0', toRef: 'GEN 29:2:4' }),
        {
          removedVerseStarts: ['GEN 29:2:0'],
          addedStarts: [{ tokenRef: 'GEN 29:2:4', surfaceText: 'he' }],
        },
      ],
    ])(
      "runs %s over the token's book of the session's project, replying with the boundaries",
      async (intent, command, segmentation) => {
        const commands = await activateSessionCommands();
        const { sessionId } = JSON.parse(
          await commands.openSession({ sourceProjectId: 'src-project' }),
        );

        const { changes } = JSON.parse(await command(commands, sessionId));

        expect(changes).toMatchObject({ intent, scope: { segmentation } });
        expect(bookService.getVerseBook).toHaveBeenCalledWith('src-project', 'GEN');
      },
    );

    it('splits a segment and the phrase its new boundary cuts as one edit', async () => {
      const phrase: PhraseAnalysisLink = {
        id: 'pl-1',
        analysisId: 'pa-1',
        ...FIXTURE_STAMPS,
        status: 'approved',
        tokens: [
          { tokenRef: 'GEN 29:1:0', surfaceText: 'Then' },
          { tokenRef: 'GEN 29:1:5', surfaceText: 'Jacob' },
          { tokenRef: 'GEN 29:1:11', surfaceText: 'went' },
        ],
      };
      await seedDraft({
        phraseAnalyses: [{ id: 'pa-1', ...FIXTURE_STAMPS, surfaceText: 'Then Jacob went' }],
        phraseAnalysisLinks: [phrase],
      });
      const { openSession, splitSegment } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      const { changes } = JSON.parse(await splitSegment({ sessionId, tokenRef: 'GEN 29:1:5' }));

      expect(changes).toMatchObject({
        intent: 'splitSegment',
        phraseAnalysisLinks: { puts: [{ id: 'pl-1', tokens: phrase.tokens.slice(1) }] },
        scope: { segmentation: { addedStarts: [{ tokenRef: 'GEN 29:1:5' }] } },
      });
    });

    it.each([
      [
        'mergeSegments',
        (c: SessionCommands, id: string) =>
          c.mergeSegments({ sessionId: id, secondSegmentStartRef: 'GEN 29:2:0' }),
        { removedVerseStarts: ['GEN 29:2:0'], addedStarts: [] },
      ],
      [
        'splitSegment',
        (c: SessionCommands, id: string) =>
          c.splitSegment({ sessionId: id, tokenRef: 'GEN 29:1:5' }),
        { removedVerseStarts: [], addedStarts: [{ tokenRef: 'GEN 29:1:5' }] },
      ],
      [
        'moveBoundary',
        (c: SessionCommands, id: string) =>
          c.moveBoundary({ sessionId: id, fromRef: 'GEN 29:2:0', toRef: 'GEN 29:2:4' }),
        { removedVerseStarts: ['GEN 29:2:0'], addedStarts: [{ tokenRef: 'GEN 29:2:4' }] },
      ],
    ])(
      "stales the free translation of a segment %s reshapes, in the boundary's edit",
      async (intent, command, segmentation) => {
        await seedDraft({
          segmentAnalyses: [
            {
              id: 'sa-1',
              ...FIXTURE_STAMPS,
              surfaceText: 'Then Jacob went',
              freeTranslation: { en: 'Jacob set out' },
            },
          ],
          segmentAnalysisLinks: [
            {
              id: 'sl-1',
              analysisId: 'sa-1',
              ...FIXTURE_STAMPS,
              status: 'approved',
              segmentId: 'GEN 29:1',
            },
          ],
        });
        const commands = await activateSessionCommands();
        const { sessionId } = JSON.parse(
          await commands.openSession({ sourceProjectId: 'src-project' }),
        );

        const { changes } = JSON.parse(await command(commands, sessionId));

        expect(changes).toMatchObject({
          intent,
          scope: { segmentation },
          segmentAnalysisLinks: { puts: [{ id: 'sl-1', status: 'stale' }] },
        });
      },
    );

    const glossedThen = {
      tokenAnalyses: [
        {
          id: 'ta-then',
          ...FIXTURE_STAMPS,
          surfaceText: 'Then',
          gloss: { en: 'next' },
          morphemes: [{ id: 'm-then', form: 'Then', writingSystem: 'qaa' }],
          morphemesStale: true,
        },
      ],
      tokenAnalysisLinks: [
        {
          id: 'tl-then',
          analysisId: 'ta-then',
          ...FIXTURE_STAMPS,
          status: 'approved' as const,
          token: { tokenRef: 'GEN 29:1:0', surfaceText: 'Then' },
        },
      ],
    };

    it("writes a token analysis's gloss in the session's language, replying with the changes", async () => {
      await seedDraft(glossedThen);
      const { openSession, setAnalysisLanguage, writeAnalysisGloss } =
        await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
      await setAnalysisLanguage({ sessionId, analysisLanguage: 'fr' });

      const { changes } = JSON.parse(
        await writeAnalysisGloss({ sessionId, analysisId: 'ta-then', value: 'puis' }),
      );

      expect(changes).toMatchObject({
        intent: 'writeAnalysisGloss',
        tokenAnalyses: {
          puts: [{ id: 'ta-then', gloss: { en: 'next', fr: 'puis' } }],
          deletes: [],
        },
      });
    });

    it("clears token analyses' glosses in the session's language, replying with the changes", async () => {
      await seedDraft(glossedThen);
      const { openSession, clearAnalysisGlosses } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      const { changes } = JSON.parse(
        await clearAnalysisGlosses({ sessionId, analysisIds: ['ta-then'] }),
      );

      expect(changes.intent).toBe('clearAnalysisGlosses');
      expect(changes.tokenAnalyses.puts).toStrictEqual([
        expect.not.objectContaining({ gloss: expect.anything() }),
      ]);
    });

    it('names in its reply the token analyses a gloss clear left empty', async () => {
      await seedDraft({
        tokenAnalyses: [
          { id: 'ta-then', ...FIXTURE_STAMPS, surfaceText: 'Then', gloss: { en: 'then' } },
        ],
        tokenAnalysisLinks: [
          makeTokenLink('ta-then', 'GEN 29:1:0', { surfaceText: 'Then', id: 'tl-then' }),
        ],
      });
      const { openSession, clearAnalysisGlosses } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      const reply = JSON.parse(await clearAnalysisGlosses({ sessionId, analysisIds: ['ta-then'] }));

      expect(reply.emptiedAnalysisIds).toStrictEqual(['ta-then']);
    });

    it("re-splits a token analysis's breakdown, minting a morpheme for a new form", async () => {
      await seedDraft(glossedThen);
      const { openSession, writeAnalysisMorphemes } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      const { changes } = JSON.parse(
        await writeAnalysisMorphemes({
          sessionId,
          analysisId: 'ta-then',
          forms: ['Then', 'n'],
          writingSystem: 'qaa',
        }),
      );

      expect(changes).toMatchObject({
        intent: 'writeAnalysisMorphemes',
        tokenAnalyses: {
          puts: [
            {
              id: 'ta-then',
              morphemes: [
                { id: 'm-then', form: 'Then' },
                { id: expect.any(String), form: 'n', writingSystem: 'qaa' },
              ],
            },
          ],
        },
      });
      expect(changes.tokenAnalyses.puts[0]).not.toHaveProperty('morphemesStale');
    });

    it("keeps a token analysis's stale breakdown, replying with the changes", async () => {
      await seedDraft(glossedThen);
      const { openSession, confirmAnalysisMorphemes } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      const { changes } = JSON.parse(
        await confirmAnalysisMorphemes({ sessionId, analysisId: 'ta-then' }),
      );

      expect(changes.intent).toBe('confirmAnalysisMorphemes');
      expect(changes.tokenAnalyses.puts).toStrictEqual([
        expect.not.objectContaining({ morphemesStale: true }),
      ]);
    });

    it("writes a morpheme's gloss in the session's language, replying with the changes", async () => {
      await seedDraft(glossedThen);
      const { openSession, setAnalysisLanguage, writeAnalysisMorphemeGloss } =
        await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
      await setAnalysisLanguage({ sessionId, analysisLanguage: 'fr' });

      const { changes } = JSON.parse(
        await writeAnalysisMorphemeGloss({
          sessionId,
          analysisId: 'ta-then',
          morphemeId: 'm-then',
          value: 'ensuite',
        }),
      );

      expect(changes).toMatchObject({
        intent: 'writeAnalysisMorphemeGloss',
        tokenAnalyses: { puts: [{ morphemes: [{ id: 'm-then', gloss: { fr: 'ensuite' } }] }] },
      });
    });

    describe('lexicon sense links', () => {
      const SENSE = { authority: 'x-test', senseId: 'sense-then' };
      const ENTRY = { authority: 'x-test', entryId: 'entry-then' };
      const linked = {
        tokenAnalyses: [
          {
            id: 'ta-then',
            ...FIXTURE_STAMPS,
            surfaceText: 'Then',
            gloss: { en: 'next' },
            glossSenseRef: SENSE,
            morphemes: [
              {
                id: 'm-then',
                form: 'Then',
                writingSystem: 'qaa',
                gloss: { fr: 'ensuite' },
                entryRef: ENTRY,
                senseRef: SENSE,
              },
            ],
          },
        ],
        tokenAnalysisLinks: glossedThen.tokenAnalysisLinks,
      };

      it('links an analysis to a sense, recording a link step', async () => {
        await seedDraft(glossedThen);
        const { openSession, linkAnalysisSense } = await activateSessionCommands();
        const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

        const { changes, step } = JSON.parse(
          await linkAnalysisSense({ sessionId, analysisId: 'ta-then', senseRef: SENSE }),
        );

        expect(changes).toMatchObject({
          intent: 'linkAnalysisSense',
          tokenAnalyses: { puts: [{ id: 'ta-then', gloss: { en: 'next' }, glossSenseRef: SENSE }] },
        });
        expect(step.summary).toStrictEqual({
          kind: 'catalogLinkSense',
          form: 'Then',
          analysisId: 'ta-then',
          survivingAnalysisId: 'ta-then',
        });
      });

      it("unlinks an analysis, keeping a gloss in the session's language", async () => {
        await seedDraft(linked);
        const { openSession, setAnalysisLanguage, unlinkAnalysisSense } =
          await activateSessionCommands();
        const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
        await setAnalysisLanguage({ sessionId, analysisLanguage: 'fr' });

        const { changes, step } = JSON.parse(
          await unlinkAnalysisSense({ sessionId, analysisId: 'ta-then', keepGloss: 'ensuite' }),
        );

        expect(changes.tokenAnalyses.puts).toStrictEqual([
          expect.objectContaining({ gloss: { en: 'next', fr: 'ensuite' } }),
        ]);
        expect(changes.tokenAnalyses.puts[0]).not.toHaveProperty('glossSenseRef');
        expect(step.summary.kind).toBe('catalogUnlinkSense');
      });

      it('links a morpheme to a sense, recording a link step', async () => {
        await seedDraft(glossedThen);
        const { openSession, linkAnalysisMorphemeSense } = await activateSessionCommands();
        const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

        const { changes, step } = JSON.parse(
          await linkAnalysisMorphemeSense({
            sessionId,
            analysisId: 'ta-then',
            morphemeId: 'm-then',
            entryRef: ENTRY,
            senseRef: SENSE,
          }),
        );

        expect(changes).toMatchObject({
          intent: 'linkAnalysisMorphemeSense',
          tokenAnalyses: {
            puts: [{ morphemes: [{ id: 'm-then', entryRef: ENTRY, senseRef: SENSE }] }],
          },
        });
        expect(step.summary.kind).toBe('catalogLinkSense');
      });

      it("unlinks a morpheme, keeping a gloss in the session's language", async () => {
        await seedDraft(linked);
        const { openSession, setAnalysisLanguage, unlinkAnalysisMorphemeSense } =
          await activateSessionCommands();
        const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
        await setAnalysisLanguage({ sessionId, analysisLanguage: 'en' });

        const { changes, step } = JSON.parse(
          await unlinkAnalysisMorphemeSense({
            sessionId,
            analysisId: 'ta-then',
            morphemeId: 'm-then',
            keepGloss: 'then',
          }),
        );

        expect(changes.tokenAnalyses.puts[0].morphemes).toStrictEqual([
          {
            id: 'm-then',
            form: 'Then',
            writingSystem: 'qaa',
            gloss: { fr: 'ensuite', en: 'then' },
          },
        ]);
        expect(step.summary.kind).toBe('catalogUnlinkSense');
      });

      it("adopts a sense's gloss on an analysis, keeping the link", async () => {
        await seedDraft(linked);
        const { openSession, adoptAnalysisSenseGloss } = await activateSessionCommands();
        const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

        const { changes, step } = JSON.parse(
          await adoptAnalysisSenseGloss({ sessionId, analysisId: 'ta-then', value: 'then' }),
        );

        expect(changes.tokenAnalyses.puts).toStrictEqual([
          expect.objectContaining({ gloss: { en: 'then' }, glossSenseRef: SENSE }),
        ]);
        expect(step.summary.kind).toBe('catalogAdoptGloss');
      });

      it("adopts a sense's gloss on a morpheme, keeping the links", async () => {
        await seedDraft(linked);
        const { openSession, adoptAnalysisMorphemeSenseGloss } = await activateSessionCommands();
        const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

        const { changes, step } = JSON.parse(
          await adoptAnalysisMorphemeSenseGloss({
            sessionId,
            analysisId: 'ta-then',
            morphemeId: 'm-then',
            value: 'then',
          }),
        );

        expect(changes.tokenAnalyses.puts[0].morphemes[0]).toMatchObject({
          gloss: { en: 'then', fr: 'ensuite' },
          entryRef: ENTRY,
          senseRef: SENSE,
        });
        expect(step.summary.kind).toBe('catalogAdoptGloss');
      });

      it('rejects adopting a blank gloss', async () => {
        await seedDraft(linked);
        const { openSession, adoptAnalysisSenseGloss } = await activateSessionCommands();
        const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

        await expect(
          adoptAnalysisSenseGloss({ sessionId, analysisId: 'ta-then', value: '' }),
        ).rejects.toThrow('must not be blank');
      });
    });

    it('deletes token analyses with their links, replying with the changes', async () => {
      await seedDraft(glossedThen);
      const { openSession, deleteAnalyses } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      await expect(
        deleteAnalyses({ sessionId, analysisIds: ['ta-then'] }).then(changesOf),
      ).resolves.toStrictEqual({
        intent: 'deleteAnalyses',
        tokenAnalyses: {
          puts: [],
          deletes: ['ta-then'],
          removed: [expect.objectContaining({ id: 'ta-then' })],
        },
        tokenAnalysisLinks: {
          puts: [],
          deletes: ['tl-then'],
          removed: [expect.objectContaining({ id: 'tl-then' })],
        },
      });
    });

    it("merges token analyses into a survivor in the session's language, replying with the changes", async () => {
      await seedDraft({
        tokenAnalyses: [
          ...glossedThen.tokenAnalyses,
          { id: 'ta-later', ...FIXTURE_STAMPS, surfaceText: 'Then', gloss: { en: 'later' } },
        ],
        tokenAnalysisLinks: [
          ...glossedThen.tokenAnalysisLinks,
          {
            id: 'tl-later',
            analysisId: 'ta-later',
            ...FIXTURE_STAMPS,
            status: 'approved',
            token: { tokenRef: 'GEN 29:2:0', surfaceText: 'Then' },
          },
        ],
      });
      const { openSession, mergeAnalysesInto } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      const { changes } = JSON.parse(
        await mergeAnalysesInto({
          sessionId,
          survivorAnalysisId: 'ta-then',
          mergedAnalysisIds: ['ta-later'],
          content: { gloss: 'then', morphemes: [] },
        }),
      );

      expect(changes).toMatchObject({
        intent: 'mergeAnalysesInto',
        tokenAnalyses: { puts: [{ id: 'ta-then', gloss: { en: 'then' } }], deletes: ['ta-later'] },
        tokenAnalysisLinks: { puts: [{ id: 'tl-later', analysisId: 'ta-then' }] },
      });
    });

    const translatedVerse = {
      segmentAnalyses: [
        {
          id: 'sa-1',
          ...FIXTURE_STAMPS,
          surfaceText: 'Then Jacob went on his journey',
          freeTranslation: { en: 'Jacob set out' },
        },
      ],
      segmentAnalysisLinks: [
        {
          id: 'sl-1',
          analysisId: 'sa-1',
          ...FIXTURE_STAMPS,
          status: 'approved' as const,
          segmentId: 'GEN 29:1',
        },
      ],
    };

    /** Lists a project among the source's projects, stored holding `analysis`. */
    function storeProjectHolding(analysis: Partial<TextAnalysis>): void {
      const project = {
        ...makeStubProject('proj-1'),
        analysis: { ...emptyAnalysis(), ...analysis },
      };
      jest
        .mocked(projectStorage.getProjectSummariesForSource)
        .mockResolvedValue([toProjectSummary(project)]);
      jest.mocked(projectStorage.getProject).mockResolvedValue(project);
    }

    it('has a session restore from the project it was retargeted to', async () => {
      await seedDraft(glossedThen);
      storeProjectHolding({});
      const { openSession, setSaveTarget, discardAll } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      await setSaveTarget({ sessionId, interlinearProjectId: 'proj-1' });
      await discardAll({ sessionId });

      expect(projectStorage.getProject).toHaveBeenCalledWith(expect.anything(), 'proj-1');
    });

    it('has a session save to no project once its target is cleared', async () => {
      await seedDraft(glossedThen);
      storeProjectHolding({});
      const { openSession, setSaveTarget, discardAll } = await activateSessionCommands();
      const { sessionId } = JSON.parse(
        await openSession({ sourceProjectId: 'src-project', interlinearProjectId: 'proj-1' }),
      );

      await setSaveTarget({ sessionId });
      await discardAll({ sessionId });

      expect(projectStorage.getProject).not.toHaveBeenCalled();
    });

    it('logs the error and rethrows when a session cannot be retargeted', async () => {
      const { setSaveTarget } = await activateSessionCommands();

      await expect(
        setSaveTarget({ sessionId: 'not-a-session', interlinearProjectId: 'proj-1' }),
      ).rejects.toThrow('no session not-a-session is open');
      expect(__mockLogger.error).toHaveBeenCalledWith(
        'Interlinearizer: failed to set the save target of session not-a-session',
        expect.any(Error),
      );
    });

    it('marks the draft unsaved once the project it saves to is deleted', async () => {
      const repository = await seedDraft(glossedThen);
      storeProjectHolding({});
      const { openSession, detachFromProject } = await activateSessionCommands();
      const { sessionId } = JSON.parse(
        await openSession({ sourceProjectId: 'src-project', interlinearProjectId: 'proj-1' }),
      );

      await detachFromProject({ sessionId });

      await expect(repository.exportAll()).resolves.toMatchObject({ draft: { dirty: true } });
    });

    it('marks the draft saved when an undo leads back to an emptied draft it saved, once its project is deleted', async () => {
      const repository = await seedDraft(glossedThen);
      jest.mocked(projectStorage.saveDraftToProject).mockResolvedValue(makeStubProject('proj-1'));
      const {
        openSession,
        deleteAnalyses,
        writeGloss,
        saveDraftToProject,
        detachFromProject,
        undoEdit,
      } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
      await deleteAnalyses({ sessionId, analysisIds: ['ta-then'] });
      await saveDraftToProject(sessionId, 'src-project', 'proj-1');
      await writeGloss({ sessionId, tokenRef: 'GEN 29:1:0', surfaceText: 'Then', value: 'puis' });

      await detachFromProject({ sessionId });
      await undoEdit({ sessionId });

      await expect(repository.exportAll()).resolves.toMatchObject({ draft: { dirty: false } });
    });

    it('marks the draft unsaved when an undo leads back to content it saved that is not empty, once its project is deleted', async () => {
      const repository = await seedDraft(glossedThen);
      jest.mocked(projectStorage.saveDraftToProject).mockResolvedValue({
        ...makeStubProject('proj-1'),
        analysis: { ...emptyAnalysis(), ...glossedThen },
      });
      const { openSession, writeGloss, saveDraftToProject, detachFromProject, undoEdit } =
        await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
      await saveDraftToProject(sessionId, 'src-project', 'proj-1');
      await writeGloss({ sessionId, tokenRef: 'GEN 29:1:0', surfaceText: 'Then', value: 'puis' });

      await detachFromProject({ sessionId });
      await undoEdit({ sessionId });

      await expect(repository.exportAll()).resolves.toMatchObject({ draft: { dirty: true } });
    });

    it('logs the error and rethrows when a session cannot be detached', async () => {
      const { detachFromProject } = await activateSessionCommands();

      await expect(detachFromProject({ sessionId: 'not-a-session' })).rejects.toThrow(
        'no session not-a-session is open',
      );
      expect(__mockLogger.error).toHaveBeenCalledWith(
        'Interlinearizer: failed to detach session not-a-session from its project',
        expect.any(Error),
      );
    });

    it("discards a book's changes in a draft saving to no project, marking it unsaved", async () => {
      const repository = await seedDraft({ ...glossedThen, ...translatedVerse });
      const { openSession, discardBook } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      const reply = JSON.parse(
        await discardBook({ sessionId, bookCode: 'GEN', changeId: 'change-1' }),
      );

      expect(reply).toStrictEqual({
        changeId: 'change-1',
        changes: {
          intent: 'discardBook',
          segmentAnalyses: {
            puts: [],
            deletes: ['sa-1'],
            removed: [expect.objectContaining({ id: 'sa-1' })],
          },
          segmentAnalysisLinks: {
            puts: [],
            deletes: ['sl-1'],
            removed: [expect.objectContaining({ id: 'sl-1' })],
          },
          tokenAnalyses: {
            puts: [],
            deletes: ['ta-then'],
            removed: [expect.objectContaining({ id: 'ta-then' })],
          },
          tokenAnalysisLinks: {
            puts: [],
            deletes: ['tl-then'],
            removed: [expect.objectContaining({ id: 'tl-then' })],
          },
        },
        poolBuckets: { then: [] },
        poolAnalyses: [],
        resegmentedBooks: [],
        staleTranslationBooks: [],
        staleGlossBooks: [],
        canUndo: true,
        canRedo: false,
        step: { summary: { kind: 'discardBook', book: 'GEN' } },
        hasFreeTranslations: false,
      });
      expect(projectStorage.getProject).not.toHaveBeenCalled();
      await expect(repository.exportAll()).resolves.toMatchObject({ draft: { dirty: true } });
    });

    it("restores what the project holds for a book, re-anchored to the book's text", async () => {
      await seedDraft({});
      storeProjectHolding(translatedVerse);
      const { openSession, discardBook } = await activateSessionCommands();
      const { sessionId } = JSON.parse(
        await openSession({ sourceProjectId: 'src-project', interlinearProjectId: 'proj-1' }),
      );

      const reply = JSON.parse(await discardBook({ sessionId, bookCode: 'GEN' }));

      expect(reply).toMatchObject({
        changes: {
          intent: 'discardBook',
          segmentAnalyses: { puts: [{ id: 'sa-1' }] },
          segmentAnalysisLinks: { puts: [{ id: 'sl-1', status: 'approved' }] },
        },
        hasFreeTranslations: true,
      });
      expect(projectStorage.getProject).toHaveBeenCalledWith(expect.anything(), 'proj-1');
      expect(bookService.getVerseBook).toHaveBeenCalledWith('src-project', 'GEN');
    });

    it('answers a retried discard with the free translations its first reply reported', async () => {
      await seedDraft({});
      storeProjectHolding(translatedVerse);
      const { openSession, discardAll } = await activateSessionCommands();
      const { sessionId } = JSON.parse(
        await openSession({ sourceProjectId: 'src-project', interlinearProjectId: 'proj-1' }),
      );
      const first = JSON.parse(await discardAll({ sessionId, changeId: 'change-1' }));

      const retried = JSON.parse(await discardAll({ sessionId, changeId: 'change-1' }));

      expect(first.hasFreeTranslations).toBe(true);
      expect(retried).toStrictEqual(first);
    });

    it('reads its envelope and discards changes to a book and then to the whole draft, never reading the draft whole', async () => {
      const repository = await seedDraft({});
      storeProjectHolding(glossedThen);
      const exportAll = jest.spyOn(repository, 'exportAll');
      const getWholeDraft = jest.spyOn(repository, 'getWholeDraft');
      const { openSession, getDraftEnvelope, writeGloss, discardBook, discardAll } =
        await activateSessionCommands();

      const { sessionId } = JSON.parse(
        await openSession({ sourceProjectId: 'src-project', interlinearProjectId: 'proj-1' }),
      );
      await getDraftEnvelope({ sessionId });
      const gloss = { sessionId, tokenRef: 'GEN 29:2:0', surfaceText: 'And', value: 'and' };
      await writeGloss(gloss);
      const bookReply = JSON.parse(await discardBook({ sessionId, bookCode: 'GEN' }));
      await writeGloss(gloss);
      const allReply = JSON.parse(await discardAll({ sessionId }));

      expect(bookReply.changes).toMatchObject({
        tokenAnalyses: { puts: [{ id: 'ta-then' }] },
        tokenAnalysisLinks: { puts: [{ id: 'tl-then' }] },
      });
      expect(bookReply.changes.tokenAnalysisLinks.deletes).toHaveLength(1);
      expect(allReply.changes.tokenAnalysisLinks.deletes).toHaveLength(1);
      expect(allReply.changes.tokenAnalysisLinks.puts ?? []).toStrictEqual([]);
      expect(exportAll).not.toHaveBeenCalled();
      expect(getWholeDraft).not.toHaveBeenCalled();
    });

    it('stales what it restores into a book the text lacks', async () => {
      await seedDraft({});
      storeProjectHolding(translatedVerse);
      jest.mocked(bookService.getVerseBook).mockResolvedValue(undefined);
      const { openSession, discardBook } = await activateSessionCommands();
      const { sessionId } = JSON.parse(
        await openSession({ sourceProjectId: 'src-project', interlinearProjectId: 'proj-1' }),
      );

      const reply = JSON.parse(await discardBook({ sessionId, bookCode: 'GEN' }));

      expect(reply.changes.segmentAnalysisLinks.puts).toStrictEqual([
        expect.objectContaining({ id: 'sl-1', status: 'stale' }),
      ]);
    });

    it('discards every unsaved change, marking the draft saved', async () => {
      const repository = await seedDraft({});
      storeProjectHolding(glossedThen);
      const { openSession, writeGloss, discardAll } = await activateSessionCommands();
      const { sessionId } = JSON.parse(
        await openSession({ sourceProjectId: 'src-project', interlinearProjectId: 'proj-1' }),
      );
      await writeGloss({ sessionId, tokenRef: 'GEN 29:2:0', surfaceText: 'And', value: 'and' });

      const reply = JSON.parse(await discardAll({ sessionId, changeId: 'change-1' }));

      expect(reply).toMatchObject({
        changeId: 'change-1',
        changes: {
          intent: 'discardAll',
          tokenAnalyses: { puts: [{ id: 'ta-then' }] },
          tokenAnalysisLinks: { puts: [{ id: 'tl-then' }] },
        },
        hasFreeTranslations: false,
      });
      expect(reply.changes.tokenAnalyses.deletes).toHaveLength(1);
      await expect(repository.exportAll()).resolves.toMatchObject({ draft: { dirty: false } });
    });

    it.each<[string, RemovalPreviewRequest, Partial<TextAnalysis>]>([
      [
        'clearing glosses empties',
        { intent: 'clearAnalysisGlosses', analysisIds: ['ta-then'] },
        {
          tokenAnalyses: [
            { id: 'ta-then', ...FIXTURE_STAMPS, surfaceText: 'Then', gloss: { en: 'next' } },
          ],
        },
      ],
      [
        'giving up a stale place reclaims',
        { intent: 'discardStaleAnalysis', analysisId: 'ta-then', tokenRef: 'GEN 29:1:0' },
        staleToken,
      ],
      [
        'reapplying under another spelling reclaims',
        {
          intent: 'reapplyStaleAnalysis',
          analysisId: 'ta-then',
          staleTokenRef: 'GEN 29:1:0',
          tokenRef: 'GEN 29:2:0',
          surfaceText: 'Than',
        },
        staleToken,
      ],
    ])('names the analysis %s, applying nothing', async (_case, request, analysis) => {
      await seedDraft(analysis);
      const { openSession, previewRemovals, undoEdit } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      await expect(previewRemovals({ sessionId, request }).then(JSON.parse)).resolves.toStrictEqual(
        ['ta-then'],
      );
      await expect(undoEdit({ sessionId })).resolves.toBeUndefined();
    });

    it.each([
      ['changes analyses without removing one', 'ta-then'],
      ['changes nothing', 'ta-unknown'],
    ])('names no analysis for a command that %s', async (_case, analysisId) => {
      await seedDraft(glossedThen);
      const { openSession, previewRemovals } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));

      await expect(
        previewRemovals({
          sessionId,
          request: { intent: 'clearAnalysisGlosses', analysisIds: [analysisId] },
        }),
      ).resolves.toBe('[]');
    });

    it('logs the error and rethrows when asked to preview a command it cannot', async () => {
      const { openSession, previewRemovals } = await activateSessionCommands();
      const { sessionId } = JSON.parse(await openSession({ sourceProjectId: 'src-project' }));
      const request: unknown = JSON.parse('{ "intent": "writeGloss" }');

      await expect(
        // @ts-expect-error -- a request PAPI passes through unchecked
        previewRemovals({ sessionId, request }),
      ).rejects.toThrow('cannot preview the removals of {"intent":"writeGloss"}');
      expect(__mockLogger.error).toHaveBeenCalledWith(
        `Interlinearizer: failed to preview removals in session ${sessionId}`,
        expect.any(Error),
      );
    });

    const exodus: TokenSnapshot[] = [
      { tokenRef: 'EXO 1:1:0', surfaceText: 'Now' },
      { tokenRef: 'EXO 1:1:4', surfaceText: 'these' },
    ];

    it.each([
      [
        'createPhrase',
        (c: SessionCommands, id: string) => c.createPhrase({ sessionId: id, tokens: exodus }),
      ],
      [
        'updatePhrase',
        (c: SessionCommands, id: string) =>
          c.updatePhrase({ sessionId: id, phraseId: 'pl-1', tokens: exodus }),
      ],
      [
        'mergePhrases',
        (c: SessionCommands, id: string) =>
          c.mergePhrases({ sessionId: id, targetPhraseId: 'pl-1', tokens: exodus }),
      ],
      [
        'approvePhrase',
        (c: SessionCommands, id: string) => c.approvePhrase({ sessionId: id, phraseId: 'pl-1' }),
      ],
      [
        'splitPhrase',
        (c: SessionCommands, id: string) =>
          c.splitPhrase({ sessionId: id, phraseId: 'pl-1', splitAfterTokenRef: 'EXO 1:1:0' }),
      ],
      [
        'mergeSegments',
        (c: SessionCommands, id: string) =>
          c.mergeSegments({ sessionId: id, secondSegmentStartRef: 'EXO 1:2:0' }),
      ],
      [
        'splitSegment',
        (c: SessionCommands, id: string) =>
          c.splitSegment({ sessionId: id, tokenRef: 'EXO 1:1:3' }),
      ],
      [
        'moveBoundary',
        (c: SessionCommands, id: string) =>
          c.moveBoundary({ sessionId: id, fromRef: 'EXO 1:2:0', toRef: 'EXO 1:2:4' }),
      ],
    ])(
      'refuses %s in a book the project has no text for, logging the error',
      async (intent, command) => {
        await seedDraft(suggested(exodus));
        jest.mocked(bookService.getVerseBook).mockResolvedValue(undefined);
        jest.mocked(bookService.getSegmentedBook).mockResolvedValue(undefined);
        const commands = await activateSessionCommands();
        const { sessionId } = JSON.parse(
          await commands.openSession({ sourceProjectId: 'src-project' }),
        );

        await expect(command(commands, sessionId)).rejects.toThrow(
          'project src-project has no text for book EXO',
        );
        expect(__mockLogger.error).toHaveBeenCalledWith(
          `Interlinearizer: failed to ${intent} in session ${sessionId}`,
          expect.any(Error),
        );
      },
    );

    it('closes every session when its registrations are disposed', async () => {
      const { context, openSession } = await activateSessionCommands();
      await openSession({ sourceProjectId: 'src-project' });

      await context.registrations.runAllUnsubscribers();

      expect(projectStorage.releaseDraftRepository).toHaveBeenCalledWith('src-project');
    });
  });

  describe('deactivate', () => {
    it('returns true to indicate successful deactivation', async () => {
      const result = await deactivate();

      expect(result).toBe(true);
    });

    it('logs deactivation', async () => {
      await deactivate();

      expect(__mockLogger.debug).toHaveBeenCalledWith('Interlinearizer extension is deactivating!');
    });
  });

  describe('interlinearizer.importPt9Project command', () => {
    const mockImport = jest.mocked(pt9ImportService.importPt9Project);

    it('registers the interlinearizer.importPt9Project command with no caller timeout', async () => {
      const context = createTestActivationContext();

      await activate(context);

      expect(__mockRegisterCommand).toHaveBeenCalledWith(
        'interlinearizer.importPt9Project',
        expect.any(Function),
        expect.any(Object),
        { timeoutMilliseconds: 0 },
      );
    });

    it('returns the import result as JSON without a warning when data was imported', async () => {
      mockImport.mockResolvedValue({ outcome: 'imported', projectId: 'import-id' });
      const handler = await getImportPt9ProjectHandler();

      const result = await handler('src-project');

      expect(mockImport).toHaveBeenCalledWith(expect.anything(), 'src-project');
      expect(JSON.parse(result)).toStrictEqual({ outcome: 'imported', projectId: 'import-id' });
      expect(__mockNotificationsSend).not.toHaveBeenCalled();
    });

    it('sends a warning notification when the stored import was kept', async () => {
      mockImport.mockResolvedValue({ outcome: 'staleKept', projectId: 'import-id' });
      const handler = await getImportPt9ProjectHandler();

      const result = await handler('src-project');

      expect(JSON.parse(result)).toStrictEqual({ outcome: 'staleKept', projectId: 'import-id' });
      expect(__mockNotificationsSend).toHaveBeenCalledWith({
        message: '%interlinearizer_warning_pt9Import_sourceEmpty%',
        severity: 'warning',
      });
    });

    it('sends an error notification and returns the outcome when a first import converts nothing', async () => {
      mockImport.mockResolvedValue({ outcome: 'notConverted', filesPt9NeverLoads: ['a.xml'] });
      const handler = await getImportPt9ProjectHandler();

      const result = await handler('src-project');

      expect(JSON.parse(result)).toStrictEqual({
        outcome: 'notConverted',
        filesPt9NeverLoads: ['a.xml'],
      });
      expect(__mockNotificationsSend).toHaveBeenCalledWith({
        message: '%interlinearizer_error_pt9Import_failed%',
        severity: 'error',
      });
    });

    it('logs the error, sends an error notification, and rethrows when the import fails', async () => {
      mockImport.mockRejectedValue(new Error('nothing to import'));
      const handler = await getImportPt9ProjectHandler();

      await expect(handler('src-project')).rejects.toThrow('nothing to import');
      expect(__mockLogger.error).toHaveBeenCalledWith(
        'Interlinearizer: failed to import Paratext 9 interlinear data',
        expect.any(Error),
      );
      expect(__mockNotificationsSend).toHaveBeenCalledWith({
        message: '%interlinearizer_error_pt9Import_failed%',
        severity: 'error',
      });
    });
  });

  describe('interlinearizer.createEditableCopy command', () => {
    const mockCopy = jest.mocked(projectStorage.createEditableCopy);

    it('registers the interlinearizer.createEditableCopy command', async () => {
      const context = createTestActivationContext();

      await activate(context);

      expect(__mockRegisterCommand).toHaveBeenCalledWith(
        'interlinearizer.createEditableCopy',
        expect.any(Function),
        expect.any(Object),
        undefined,
      );
    });

    it("returns the created copy's summary", async () => {
      const copy = { ...makeStubProject('copy-id'), name: 'My Copy' };
      mockCopy.mockResolvedValue(copy);
      const handler = await getCreateEditableCopyHandler();

      const result = await handler('import-id', 'My Copy', 'my description');

      expect(mockCopy).toHaveBeenCalledWith(
        expect.anything(),
        'import-id',
        'My Copy',
        'my description',
      );
      expect(JSON.parse(result)).toStrictEqual(toProjectSummary(copy));
    });

    it('logs the error, sends an error notification, and rethrows when the copy fails', async () => {
      mockCopy.mockRejectedValue(new Error('not a Paratext 9 import'));
      const handler = await getCreateEditableCopyHandler();

      await expect(handler('plain-id', 'My Copy')).rejects.toThrow('not a Paratext 9 import');
      expect(__mockLogger.error).toHaveBeenCalledWith(
        'Interlinearizer: failed to create an editable copy',
        expect.any(Error),
      );
      expect(__mockNotificationsSend).toHaveBeenCalledWith({
        message: '%interlinearizer_error_createEditableCopy_failed%',
        severity: 'error',
      });
    });
  });
});
