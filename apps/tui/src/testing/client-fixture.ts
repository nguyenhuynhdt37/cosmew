import {emptySettings, FutrynError, type ImageModelStatus, type Selection} from '@cosmew/contracts';
import {FutrynClient, type FutrynBackendPorts} from '@cosmew/sdk';

export type ClientFixtureOverrides = Partial<FutrynBackendPorts> & {
  imageModelStatus?: () => ImageModelStatus;
  selectImageModel?: (selection: Selection | null) => ImageModelStatus;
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
  const {imageModelStatus, selectImageModel, ...portOverrides} = overrides;
  const state = emptySettings();
  const unavailable = (): never => {
    throw new FutrynError('UNSUPPORTED');
  };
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
  };
  return {client: new FutrynClient(ports), ports, settings: state};
}
export type ClientFixture = ReturnType<typeof createClientFixture>;
