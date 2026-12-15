/**
 * @file Jest mock for @papi/backend. Provides papi and logger so main.ts can be unit-tested without
 * loading the real Platform API.
 */

const mockRegisterWebViewProvider = jest.fn();
const mockRegisterCommand = jest.fn();
const mockSendCommand = jest.fn();
const mockOpenWebView = jest.fn();
const mockSelectProject = jest.fn();
const mockGetOpenWebViewDefinition = jest.fn();
const mockOnDidOpenWebView = jest.fn();
const mockOnDidUpdateWebView = jest.fn();
const mockOnDidCloseWebView = jest.fn();
const mockRegisterValidator = jest.fn();
const mockReadUserData = jest.fn();
const mockWriteUserData = jest.fn();
const mockDeleteUserData = jest.fn();
const mockNotificationsSend = jest.fn();
const mockProjectDataProvidersGet = jest.fn();
const mockGetMetadataForAllProjects = jest.fn();
const mockGetLocalizedString = jest.fn();
const mockGetLocalizedProjectTitle = jest.fn();
const mockCreateNetworkEventEmitterAsync = jest.fn();
const mockGetNetworkEvent = jest.fn();
const mockReloadWebView = jest.fn();
const mockSettingsGet = jest.fn();
const mockLogger = {
  debug: jest.fn(),
  error: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
};

const papi = {
  commands: {
    registerCommand: mockRegisterCommand,
    sendCommand: mockSendCommand,
  },
  dialogs: {
    selectProject: mockSelectProject,
  },
  projectSettings: {
    registerValidator: mockRegisterValidator,
  },
  settings: {
    get: mockSettingsGet,
  },
  notifications: {
    send: mockNotificationsSend,
  },
  projectDataProviders: {
    get: mockProjectDataProvidersGet,
  },
  projectLookup: {
    getMetadataForAllProjects: mockGetMetadataForAllProjects,
  },
  localization: {
    getLocalizedString: mockGetLocalizedString,
    getLocalizedProjectTitle: mockGetLocalizedProjectTitle,
  },
  network: {
    createNetworkEventEmitterAsync: mockCreateNetworkEventEmitterAsync,
    getNetworkEvent: mockGetNetworkEvent,
  },
  storage: {
    readUserData: mockReadUserData,
    writeUserData: mockWriteUserData,
    deleteUserData: mockDeleteUserData,
  },
  webViewProviders: {
    registerWebViewProvider: mockRegisterWebViewProvider,
  },
  webViews: {
    openWebView: mockOpenWebView,
    getOpenWebViewDefinition: mockGetOpenWebViewDefinition,
    onDidOpenWebView: mockOnDidOpenWebView,
    onDidUpdateWebView: mockOnDidUpdateWebView,
    onDidCloseWebView: mockOnDidCloseWebView,
    reloadWebView: mockReloadWebView,
  },
};

/**
 * Re-exports each internal jest fn as a `__mock*` property so tests can assert on registrations
 * without re-importing them.
 */
const defaultExport = {
  ...papi,
  __mockRegisterWebViewProvider: mockRegisterWebViewProvider,
  __mockRegisterCommand: mockRegisterCommand,
  __mockSendCommand: mockSendCommand,
  __mockOpenWebView: mockOpenWebView,
  __mockSelectProject: mockSelectProject,
  __mockGetOpenWebViewDefinition: mockGetOpenWebViewDefinition,
  __mockOnDidOpenWebView: mockOnDidOpenWebView,
  __mockOnDidUpdateWebView: mockOnDidUpdateWebView,
  __mockOnDidCloseWebView: mockOnDidCloseWebView,
  __mockRegisterValidator: mockRegisterValidator,
  __mockReadUserData: mockReadUserData,
  __mockWriteUserData: mockWriteUserData,
  __mockDeleteUserData: mockDeleteUserData,
  __mockNotificationsSend: mockNotificationsSend,
  __mockProjectDataProvidersGet: mockProjectDataProvidersGet,
  __mockGetMetadataForAllProjects: mockGetMetadataForAllProjects,
  __mockGetLocalizedString: mockGetLocalizedString,
  __mockGetLocalizedProjectTitle: mockGetLocalizedProjectTitle,
  __mockCreateNetworkEventEmitterAsync: mockCreateNetworkEventEmitterAsync,
  __mockGetNetworkEvent: mockGetNetworkEvent,
  __mockReloadWebView: mockReloadWebView,
  __mockSettingsGet: mockSettingsGet,
  __mockLogger: mockLogger,
};

module.exports = {
  __esModule: true,
  default: defaultExport,
  logger: mockLogger,
};

/** Marks this file as a module so top-level const/let are module-scoped; avoids TS "redeclare" when both papi-backend and papi-frontend mocks are in the project (they are used mutually exclusively by Jest). */
export {};
