/**
 * @file Jest mock for @papi/frontend. Provides a logger stub and a minimal papi object so
 * WebView/frontend components can be unit-tested without loading the real Platform API.
 */

const mockLogger = {
  debug: jest.fn(),
  error: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
};

const mockSendCommand = jest.fn();
const mockNotificationsSend = jest.fn();
const mockNotificationsDismiss = jest.fn();
const mockGetLocalizedString = jest.fn();
const mockGetNetworkEvent = jest.fn();
const mockProjectDataProvidersGet = jest.fn();
const mockNetworkObjectsGet = jest.fn();
const mockOnDidCreateNetworkObject = jest.fn();
const mockWaitForNetworkObject = jest.fn();
const mockGetMetadataForProject = jest.fn();
const mockContextKeysSet = jest.fn();
const mockContextKeysRemove = jest.fn();

const papi = {
  commands: {
    sendCommand: mockSendCommand,
  },
  notifications: {
    send: mockNotificationsSend,
    dismiss: mockNotificationsDismiss,
  },
  localization: {
    getLocalizedString: mockGetLocalizedString,
  },
  network: {
    getNetworkEvent: mockGetNetworkEvent,
  },
  contextKeys: {
    set: mockContextKeysSet,
    remove: mockContextKeysRemove,
  },
  menuData: {
    dataProviderName: 'platform.menuDataServiceDataProvider',
  },
  projectLookup: {
    getMetadataForProject: mockGetMetadataForProject,
  },
  projectDataProviders: {
    get: mockProjectDataProvidersGet,
  },
  networkObjects: {
    get: mockNetworkObjectsGet,
    onDidCreateNetworkObject: mockOnDidCreateNetworkObject,
  },
  networkObjectStatus: {
    waitForNetworkObject: mockWaitForNetworkObject,
  },
};

module.exports = {
  __esModule: true,
  default: papi,
  logger: mockLogger,
};

/** Marks this file as a module so top-level const/let are module-scoped. */
export {};
