import {
  CosmewError,
  isSessionInScope,
  type Attachment,
  type Usage,
  type WorkspaceDiffFile,
  type WorkspaceDiffOptions,
  type WorkspaceDiffReport,
} from '@cosmew/contracts';
import {quotaItems, type AccountLimits} from '../../limits';
import type {ImageAttachmentInput, ImageAttachmentView} from '../types/client-types';
import type {WorkspaceResourcesHost} from './types';

/** Quản lý tệp đính kèm chờ gửi, truy vấn tệp/diff workspace và hạn mức tài khoản trực tiếp/turn cuối. */
export class AttachmentsAndDiffManager {
  private imageSequence = 0;
  private imageGeneration = 0;
  private pendingImagesList: {view: ImageAttachmentView; attachment: Attachment}[] = [];
  private pendingPromptAttachmentsList: Attachment[] = [];
  /** Kết quả hạn mức trực tiếp theo account id từ lần gọi refreshLimits() gần nhất. */
  private readonly liveLimits = new Map<string, AccountLimits>();
  private limitsRefresh: Promise<void> | null = null;
  private readonly limitsPending = new Set<string>();

  constructor(private readonly host: WorkspaceResourcesHost) {}

  // ---- Tệp đính kèm ----
  stagePromptAttachments(attachments: readonly Attachment[] | undefined): void {
    this.pendingPromptAttachmentsList = attachments?.length ? attachments.slice(0, 4).map(item => ({...item})) : [];
  }

  clearPromptAttachments(): void {
    this.pendingPromptAttachmentsList.length = 0;
  }

  clearAttachments(): void {
    this.pendingImagesList = [];
    this.pendingPromptAttachmentsList = [];
    this.imageGeneration++;
  }

  pendingImages(): readonly {view: ImageAttachmentView; attachment: Attachment}[] {
    return this.pendingImagesList;
  }

  drainAttachmentsForSend(): Attachment[] {
    const images = [
      ...this.pendingImagesList.splice(0).map(i => i.attachment),
      ...this.pendingPromptAttachmentsList.splice(0),
    ];
    this.imageGeneration++;
    return images;
  }

  async attachImage(input: ImageAttachmentInput): Promise<ImageAttachmentView> {
    if (this.host.isSending()) throw new CosmewError('POLICY');
    if (!this.host.ports.prepareImage) throw new CosmewError('UNSUPPORTED');
    const generation = this.imageGeneration;
    const attachment = await this.host.ports.prepareImage(input);
    if (this.host.isSending() || generation !== this.imageGeneration) throw new CosmewError('POLICY');
    if (this.pendingImagesList.length >= 8) throw new CosmewError('INVALID_INPUT');
    const number = ++this.imageSequence;
    const view: ImageAttachmentView = {
      id: crypto.randomUUID(),
      label: `[Image #${number}]`,
      mediaType: attachment.mime as ImageAttachmentInput['mediaType'],
    };
    this.pendingImagesList.push({view, attachment});
    this.host.notifyStateChange();
    return {...view};
  }

  imageAttachments(): ImageAttachmentView[] {
    return this.pendingImagesList.map(i => ({...i.view}));
  }

  removeImageAttachment(id: string): boolean {
    const index = this.pendingImagesList.findIndex(i => i.view.id === id);
    if (index < 0) return false;
    this.pendingImagesList.splice(index, 1);
    this.host.notifyStateChange();
    return true;
  }

  // ---- Hạn mức ----
  limits(): AccountLimits[] {
    const providers = new Map(this.host.ports.listProviders().map(p => [p.id, p]));
    const accounts = this.host.ports.listAccounts().filter(account => account.status !== 'logged-out');
    const knownAccounts = new Map(accounts.map(account => [account.id, account]));
    type QuotaItem = NonNullable<Usage['quota']>[number] & {modelId?: string};
    const snapshots = new Map<string, Map<string, QuotaItem>>();
    const collect = (
      accountId: string | undefined,
      providerId: string | undefined,
      quota?: Usage['quota'],
      modelId?: string,
    ) => {
      if (!accountId || !knownAccounts.has(accountId)) return;
      if (providerId && knownAccounts.get(accountId)!.providerId !== providerId) return;
      const items = snapshots.get(accountId) ?? new Map<string, QuotaItem>();
      for (const item of quota ?? []) {
        const key = JSON.stringify([
          item.kind ?? 'unknown',
          item.name,
          item.kind === 'rate-limit' ? modelId : undefined,
        ]);
        const previous = items.get(key);
        if (
          Number.isFinite(Date.parse(item.observedAt)) &&
          (!previous || Date.parse(item.observedAt) > Date.parse(previous.observedAt))
        )
          items.set(key, {...item, modelId});
      }
      snapshots.set(accountId, items);
    };
    if (this.host.ports.listQuotaSources) {
      for (const source of this.host.ports.listQuotaSources())
        collect(source.accountId, source.providerId, source.quota, source.modelId);
    } else {
      for (const summary of this.host.ports.listSessions()) {
        if (!isSessionInScope(summary, this.host.ports.workspace)) continue;
        const record = this.host.ports.getSession(summary.id);
        const usages = [...(record?.turns ?? []).map(turn => turn.usage), record?.additionalUsage];
        for (const usage of usages) {
          for (const source of usage?.breakdown ?? [])
            collect(source.accountId, source.providerId, source.quota, source.modelId);
        }
      }
    }
    return accounts.map(account => {
      const providerName = providers.get(account.providerId)?.name ?? account.providerId;
      const base = {accountId: account.id, alias: account.alias, providerId: account.providerId, providerName};
      const live = this.liveLimits.get(account.id);
      const checking = this.limitsPending.has(account.id) || undefined;
      const quota = [...(snapshots.get(account.id)?.values() ?? [])];
      const reported = quotaItems(quota).map((item, index) => ({
        ...item,
        ...(quota[index]?.modelId ? {modelId: quota[index]!.modelId} : {}),
        label:
          item.kind === 'rate-limit' && quota[index]?.modelId ? `${item.label} (${quota[index]!.modelId})` : item.label,
      }));
      const items = [...(live?.items ?? []), ...reported];
      if (items.length) {
        const observed = [live?.items.length ? live.observedAt : null, ...quota.map(q => q.observedAt)]
          .filter((at): at is string => Boolean(at))
          .sort((a, b) => Date.parse(b) - Date.parse(a));
        return {
          ...base,
          source: live?.items.length
            ? reported.length
              ? ('mixed' as const)
              : ('live' as const)
            : ('last-turn' as const),
          status: live?.error ? ('error' as const) : ('available' as const),
          observedAt: observed[0] ?? null,
          items,
          stale: Boolean(
            live?.stale || live?.error || items.some(item => item.resetAt && Date.parse(item.resetAt) <= Date.now()),
          ),
          note: live?.note,
          error: live?.error,
          checking,
        };
      }
      const supportsHeaders = ['openai', 'anthropic', 'chatgpt-api'].includes(account.providerId);
      return {
        ...base,
        source: 'unavailable' as const,
        status: live?.error
          ? ('error' as const)
          : (live?.status ?? (supportsHeaders ? ('unavailable' as const) : ('unsupported' as const))),
        observedAt: live?.observedAt ?? null,
        items: [],
        note:
          live?.note ??
          (supportsHeaders
            ? 'No provider-reported snapshot yet. Limits appear only when returned in response headers; no supported account quota refresh endpoint.'
            : 'Account quota refresh is unsupported for this provider. No provider-reported limits are available.'),
        error: live?.error,
        checking,
      };
    });
  }

  refreshLimits(signal?: AbortSignal): Promise<void> {
    const fetchLimits = this.host.ports.fetchAccountLimits;
    if (!fetchLimits || signal?.aborted) return Promise.resolve();
    this.limitsRefresh ??= (async () => {
      const providers = new Map(this.host.ports.listProviders().map(p => [p.id, p]));
      await Promise.allSettled(
        this.host.ports
          .listAccounts()
          .filter(account => account.status !== 'logged-out')
          .map(async account => {
            if (signal?.aborted) return;
            const base = {
              accountId: account.id,
              alias: account.alias,
              providerId: account.providerId,
              providerName: providers.get(account.providerId)?.name ?? account.providerId,
            };
            try {
              const request = fetchLimits(account, signal);
              if (!request) return;
              this.limitsPending.add(account.id);
              this.host.notifyStateChange();
              const result = await request;
              if (signal?.aborted) return;
              this.liveLimits.set(account.id, {
                ...base,
                source: 'live',
                status: result.items.length ? 'available' : 'unavailable',
                observedAt: new Date().toISOString(),
                items: result.items.map(item => ({
                  ...item,
                  source: 'live' as const,
                  observedAt: new Date().toISOString(),
                })),
                note: result.note,
                stale: false,
              });
            } catch (error) {
              if (
                signal?.aborted ||
                (error instanceof CosmewError && error.code === 'CANCELLED') ||
                (error instanceof Error && error.name === 'AbortError')
              )
                return;
              const previous = this.liveLimits.get(account.id);
              this.liveLimits.set(account.id, {
                ...base,
                source: 'live',
                status: 'error',
                observedAt: previous?.observedAt ?? null,
                items: previous?.items ?? [],
                note: previous?.note,
                stale: true,
                error: error instanceof CosmewError ? error.code : 'PROTOCOL',
              });
            } finally {
              this.limitsPending.delete(account.id);
            }
          }),
      );
      this.host.notifyStateChange();
    })().finally(() => {
      this.limitsRefresh = null;
    });
    return this.limitsRefresh;
  }

  // ---- Tệp & Diff Workspace ----
  listWorkspaceFiles(query?: string): string[] {
    return this.host.ports.listWorkspaceFiles(query);
  }

  getWorkspaceDiff(options: WorkspaceDiffOptions = {}): WorkspaceDiffReport {
    options = {base: options.base ?? 'session'};
    if (!this.host.toolsEnabled())
      return {
        workspace: this.host.ports.workspace,
        gitAvailable: false,
        state: 'denied',
        message: 'Folder consent required.',
        base: options.base,
        capabilities: {
          session: {available: false, reason: 'Folder consent required.'},
          uncommitted: {available: false, reason: 'Folder consent required.'},
          branch: {available: false, reason: 'Folder consent required.'},
        },
        files: [],
        totalAdditions: 0,
        totalDeletions: 0,
      };
    return structuredClone(this.host.ports.getWorkspaceDiff(options));
  }

  async refreshWorkspaceDiff(options: WorkspaceDiffOptions = {}): Promise<WorkspaceDiffReport> {
    options = {base: options.base ?? 'session'};
    if (!this.host.toolsEnabled()) return this.getWorkspaceDiff(options);
    const report = await (this.host.ports.refreshWorkspaceDiff
      ? this.host.ports.refreshWorkspaceDiff(options)
      : this.host.ports.getWorkspaceDiff(options));
    if (!this.host.toolsEnabled()) return this.getWorkspaceDiff(options);
    return structuredClone(report);
  }

  reviewEvidence(files: readonly WorkspaceDiffFile[]): (WorkspaceDiffFile & {contentWithheld?: true})[] {
    const allowed = (path: string) => this.host.ports.readAllowedWithoutApproval?.(path) ?? false;
    return files.map(file =>
      allowed(file.path) && (!file.oldPath || allowed(file.oldPath))
        ? file
        : {...file, lines: [], contentWithheld: true as const},
    );
  }
}
