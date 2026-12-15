import {onCleanup, type Accessor, type Setter} from 'solid-js';
import type {
  McpCatalogItem,
  McpCatalogRecipe,
  McpImportSource,
  McpManagedServer,
  McpManagerSnapshot,
} from '@cosmew/sdk';
import {readClipboardText} from '../../../platform/clipboard/main';
import type {McpTranslate} from '../copy';
import {submitMcpFormStep} from '../form/server-form-state';
import type {McpOpenTab} from '../views/mcp-studio-tabs';
import {serverStatus} from '../presentation';
import {catalogInstalledServer, looksLikeMcpSnippet, suggestedServerName} from '../presentation-actions';
import {shortPath, type McpConfirmRequest, type McpForm, type McpFormCallbacks, type McpStep} from '../types';

export interface McpFlowDeps {
  tr: McpTranslate;
  taskBusy: () => boolean;
  readClipboard?: () => Promise<string | undefined>;
  stack: {
    current: () => McpStep;
    push: (step: McpStep) => void;
    pop: () => void;
    replace: (step: McpStep) => void;
    reset: (step: McpStep) => void;
  };
  snapshot: Accessor<McpManagerSnapshot | undefined>;
  servers: () => McpManagedServer[];
  serverByName: (name: string) => McpManagedServer | undefined;
  existingNames: () => string[];
  sources: Accessor<McpImportSource[]>;
  activeQuery: () => string;
  pendingServers: Accessor<ReadonlySet<string>>;
  runAction: (action: import('@cosmew/sdk').McpManagementAction) => void;
  acceptSnapshot: (latest: McpManagerSnapshot) => void;
  handlePostConnect: (server: McpManagedServer | undefined, opts?: {fromRoot?: boolean; fallbackMsg?: string}) => void;
  setRootTab: Setter<McpOpenTab>;
  setJustAdded: Setter<string[]>;
  setPasteDraftText: Setter<string>;
  setDiscardFormOpen: Setter<boolean>;
  setReturnServerName: Setter<string | undefined>;
  setMessage: Setter<string>;
  setNoticeTone: Setter<'info' | 'success' | 'error'>;
  openAuthFor: (serverName: string, autoTriggered?: boolean, replace?: boolean) => void;
}

export function useMcpFormFlow(deps: McpFlowDeps) {
  const {tr} = deps;
  let mounted = true;
  let readingQuickClipboard = false;
  onCleanup(() => {
    mounted = false;
  });

  const openPaste = (snippet = '', autoParse = false) => {
    deps.setMessage('');
    deps.setPasteDraftText(snippet);
    deps.stack.push({kind: 'paste', initialSnippet: snippet, autoParse});
  };

  const openImportReview = (sourceFilterId?: string) => {
    const allSources = deps.sources();
    const visible = allSources.filter(
      src => (!sourceFilterId || src.id === sourceFilterId) && (src.candidates.length > 0 || src.problems.length > 0),
    );
    const targetSources = visible.length > 0 ? visible : allSources;
    deps.stack.push({
      kind: 'review',
      mode: 'import',
      groups: targetSources.map(source => ({
        label: `${source.label} · ${shortPath(source.path)}`,
        items: source.candidates.map(candidate => ({candidate, alreadyConfigured: candidate.alreadyConfigured})),
        problems: source.problems,
      })),
    });
  };

  const triggerQuickPaste = () => {
    if (readingQuickClipboard || deps.taskBusy()) return;
    readingQuickClipboard = true;
    const reader = deps.readClipboard ?? readClipboardText;
    void Promise.resolve()
      .then(() => reader())
      .then(clip => {
        if (!mounted) return;
        const trimmed = clip?.trim() ?? '';
        if (trimmed) openPaste(clip!.replace(/\r\n?/g, '\n'), true);
        else openPaste('', false);
      })
      .catch(() => {
        if (mounted) openPaste('', false);
      })
      .finally(() => {
        readingQuickClipboard = false;
      });
  };

  const openConfirm = (request: McpConfirmRequest, returnForm?: McpForm) => {
    deps.setMessage('');
    deps.stack.push({kind: 'confirm', request, returnForm});
  };

  const formCallbacks: McpFormCallbacks = {
    openForm: (labels, finish, secret = false, initial, guidance) => {
      deps.setMessage('');
      deps.setNoticeTone('info');
      const form: McpForm = {
        labels,
        values: initial ?? labels.map(() => ''),
        initial,
        at: 0,
        finish,
        secret,
        ...guidance,
      };
      deps.stack.push({kind: 'server-form', form});
    },
    ask: (action, summary, opts) => {
      openConfirm({
        title: opts?.title ?? tr('Confirm change', 'Xác nhận thay đổi'),
        message: summary,
        confirmLabel: opts?.confirmLabel ?? tr('Confirm', 'Xác nhận'),
        confirmTone: 'accent',
        defaultFocus: 'confirm',
        action,
      });
    },
    existingNames: deps.existingNames,
    setMessage: deps.setMessage,
    setNoticeTone: deps.setNoticeTone,
  };

  const chooseCatalogRecipe = (catalog: McpCatalogItem, recipe: McpCatalogRecipe) => {
    if (recipe.kind === 'manual') {
      openPaste(recipe.suggestedSnippet ?? '', Boolean(recipe.suggestedSnippet));
      return;
    }
    const defaultName = suggestedServerName(catalog.id, deps.existingNames());
    deps.stack.push({kind: 'catalog-install', catalog, recipe, name: defaultName});
  };

  const chooseCatalogEntry = (entry: McpCatalogItem) => {
    const existing = catalogInstalledServer(entry, deps.servers());
    if (existing) {
      deps.setRootTab('Installed');
      deps.setReturnServerName(existing.name);
      deps.stack.reset({kind: 'root'});
      deps.stack.push({kind: 'server-actions', serverName: existing.name});
      return;
    }
    if (entry.recipes.length === 1) {
      chooseCatalogRecipe(entry, entry.recipes[0]!);
      return;
    }
    deps.stack.push({kind: 'catalog-recipes', catalog: entry});
  };

  const handleSpaceToggleServer = (serverName: string) => {
    if (deps.taskBusy() || deps.pendingServers().has(serverName)) return;
    const server = deps.serverByName(serverName);
    if (!server) return;
    const kind = serverStatus(server, tr).kind;
    if (kind === 'connecting') return;
    if (kind === 'auth') return deps.openAuthFor(server.name, false);
    if (kind === 'connected') return deps.runAction({type: 'disable', name: server.name});
    if (kind === 'failed') return deps.runAction({type: 'reconnect', name: server.name});
    deps.runAction({type: server.enabled ? 'reconnect' : 'enable', name: server.name});
  };

  const handleEnterServer = (serverName: string) => {
    const server = deps.serverByName(serverName);
    if (!server) return;
    deps.setMessage('');
    deps.setReturnServerName(server.name);
    const kind = serverStatus(server, tr).kind;
    if (kind === 'auth') return deps.openAuthFor(server.name, false);
    if (kind === 'failed') return deps.stack.push({kind: 'server-error', serverName: server.name});
    deps.stack.push({kind: 'server-actions', serverName: server.name});
  };

  const handleRawPasteOnRoot = (raw: string): boolean => {
    if (deps.activeQuery().length > 0 || !looksLikeMcpSnippet(raw)) return false;
    openPaste(raw.replace(/\r\n?/g, '\n'), true);
    return true;
  };

  const handleSetupSnapshot = (latest: McpManagerSnapshot) => {
    const names = new Set(deps.snapshot()?.servers.map(server => server.name));
    deps.setJustAdded(previous => [
      ...previous,
      ...latest.servers.filter(server => !names.has(server.name) && !server.enabled).map(server => server.name),
    ]);
    deps.acceptSnapshot(latest);
  };

  const handleSetupAdded = (server: McpManagedServer, opts?: {connectAttempted?: boolean}) => {
    deps.setPasteDraftText('');
    if (opts?.connectAttempted) {
      deps.handlePostConnect(server);
    } else {
      deps.stack.reset({kind: 'root'});
      deps.setRootTab('Installed');
      deps.setReturnServerName(server.name);
      deps.setNoticeTone('info');
      deps.setMessage(
        tr(
          `Saved ${server.name}. Press Space to connect or Enter for actions.`,
          `Đã lưu ${server.name}. Nhấn Space để kết nối hoặc Enter để xem thao tác.`,
        ),
      );
    }
  };

  const updateCurrentForm = (updater: (current: McpForm | undefined) => McpForm | undefined) => {
    const step = deps.stack.current();
    if (step.kind !== 'server-form') return;
    const next = updater(step.form);
    if (!next) deps.stack.pop();
    else deps.stack.replace({kind: 'server-form', form: next});
  };

  const submitCurrentForm = () => {
    const step = deps.stack.current();
    if (step.kind !== 'server-form' || deps.taskBusy()) return;
    submitMcpFormStep(step.form, {
      existingNames: deps.existingNames,
      setForm: next => {
        if (next) deps.stack.replace({kind: 'server-form', form: next});
        else deps.stack.pop();
      },
      setNoticeTone: deps.setNoticeTone,
      setMessage: deps.setMessage,
      hasConfirmation: () => deps.stack.current().kind === 'confirm',
      onConfirmedForm: saved => {
        const cur = deps.stack.current();
        if (cur.kind === 'confirm') deps.stack.replace({...cur, returnForm: saved});
      },
    });
  };

  const cancelCurrentForm = () => {
    const step = deps.stack.current();
    if (step.kind !== 'server-form') return;
    const currentForm = step.form;
    if (currentForm.at > 0) {
      deps.setMessage('');
      deps.stack.replace({kind: 'server-form', form: {...currentForm, at: currentForm.at - 1}});
      return;
    }
    const dirty = currentForm.values.some((value, at) => value !== (currentForm.initial?.[at] ?? ''));
    if (dirty) deps.setDiscardFormOpen(true);
    else {
      deps.setMessage('');
      deps.stack.pop();
    }
  };

  return {
    openPaste,
    openImportReview,
    openConfirm,
    triggerQuickPaste,
    formCallbacks,
    chooseCatalogEntry,
    chooseCatalogRecipe,
    handleSpaceToggleServer,
    handleEnterServer,
    handleRawPasteOnRoot,
    handleSetupSnapshot,
    handleSetupAdded,
    updateCurrentForm,
    submitCurrentForm,
    cancelCurrentForm,
  };
}
