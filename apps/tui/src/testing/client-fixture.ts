import {
  emptySettings,
  emptyWebSearchStatus,
  FutrynError,
  type ImageModelStatus,
  type Selection,
  type WebSearchConfigPatch,
  type WebSearchProviderId,
  type WebSearchStatus,
  type WebSearchTestResult,
} from '@cosmew/contracts';
import {LocalCosmewClient, type FutrynBackendPorts} from '@cosmew/sdk';

export type ClientFixtureOverrides = Partial<FutrynBackendPorts> & {
  imageModelStatus?: () => ImageModelStatus;
  selectImageModel?: (selection: Selection | null) => ImageModelStatus;
  webSearchStatus?: () => WebSearchStatus;
  updateWebSearch?: (patch: WebSearchConfigPatch) => Promise<WebSearchStatus> | WebSearchStatus;
  testWebSearch?: (provider?: WebSearchProviderId, signal?: AbortSignal) => Promise<WebSearchTestResult>;
};

const EMPTY_IMAGE_MODEL_STATUS: ImageModelStatus = {
  pinned: null,
  configuredModel: null,
  fallbackEnabled: true,
  resolved: null,
  candidates: [],
};

/** Real SDK over hermetic ports. Unsupported operations throw; no provider/OS compatibility claims. */
export function createClientFixture(overrides: ClientFixtureOverrides = {}) {
  const {imageModelStatus, selectImageModel, webSearchStatus, updateWebSearch, testWebSearch, ...portOverrides} =
    overrides;
  const state = emptySettings();
  const unavailable = (): never => {
    throw new FutrynError('UNSUPPORTED');
  };
  const webSearch =
    portOverrides.webSearch ??
    (webSearchStatus || updateWebSearch || testWebSearch
      ? {
          status: () => webSearchStatus?.() ?? emptyWebSearchStatus(),
          update: async (patch: WebSearchConfigPatch) =>
            updateWebSearch ? await updateWebSearch(patch) : (webSearchStatus?.() ?? emptyWebSearchStatus()),
          test: async (provider?: WebSearchProviderId, signal?: AbortSignal) =>
            testWebSearch
              ? await testWebSearch(provider, signal)
              : {
                  ok: true,
                  provider: provider ?? 'exa',
                  endpoint: 'https://mcp.exa.ai/mcp',
                  keySource: 'none',
                  latencyMs: 1,
                  message: 'Exa connected (1ms).',
                },
        }
      : undefined);
  const imageModels =
    portOverrides.imageModels ??
    (imageModelStatus || selectImageModel
      ? {
          status: () => imageModelStatus?.() ?? EMPTY_IMAGE_MODEL_STATUS,
          select: (selection: Selection | null) =>
            selectImageModel ? selectImageModel(selection) : (imageModelStatus?.() ?? EMPTY_IMAGE_MODEL_STATUS),
        }
      : undefined);
  const ports: FutrynBackendPorts = {
    workspace: '/fixture',
    settings: {read: () => structuredClone(state), update: change => change(state)},
    listProviders: () => [],
    listProviderPresets: () => [],
    addProvider: unavailable,
    removeProvider: unavailable,
    listAccounts: () => [],
    getAccount: unavailable,
    addAccount: unavailable,
    reauthenticateAccount: unavailable,
    useAccount: unavailable,
    renameAccount: unavailable,
    logoutAccount: unavailable,
    validateAccount: unavailable,
    discoverModels: unavailable,
    cachedModels: () => [],
    addManualModel: unavailable,
    selectModel: unavailable,
    resolveSelection: () => null,
    listSessions: () => [],
    getSession: () => undefined,
    deleteSession: unavailable,
    startSession: unavailable,
    resumeSession: unavailable,
    async *sendTurn() {
      unavailable();
    },
    loadCustomThemes: () => ({themes: [], errors: []}),
    saveCustomTheme: unavailable,
    removeCustomTheme: unavailable,
    listWorkspaceFiles: unavailable,
    getWorkspaceDiff: unavailable,
    sanitizeText: text => text,
    ...portOverrides,
    ...(imageModels ? {imageModels} : {}),
    ...(webSearch ? {webSearch} : {}),
  };
  return {client: new LocalCosmewClient(ports), ports, settings: state};
}
export type ClientFixture = ReturnType<typeof createClientFixture>;
