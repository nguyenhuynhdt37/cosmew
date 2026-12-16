import {
  sanitizeNotificationText,
  type DesktopNotificationEvent,
  type HookNotificationType,
  type HookRanEvent,
  type InteractionEvent,
  type ModelEvent,
  type PermissionPromptRequest,
} from '@cosmew/contracts';
import {basename} from 'node:path';
import type {ReactiveAgentEvent, ReactiveAgentEventKind, UserPreferences} from './types/client-types';
import type {CosmewBackendPorts} from './types/ports';

const APPROVAL_NOTIFICATION_LABELS = {
  'fs.read': 'Read',
  'fs.write': 'Edit',
  'agent.state.write': 'Agent state',
  'agent.spawn': 'Agent',
  'process.execute': 'Bash',
  'network.connect': 'WebFetch',
  'network.search': 'WebSearch',
  'mcp.call': 'MCP',
  'extension.service': 'Extension',
  'settings.read': 'Settings',
  'settings.trust': 'Settings trust',
} satisfies Record<PermissionPromptRequest['capability'], string>;

class NotificationDeduplicator {
  private readonly recent = new Set<string>();

  accept(id: string): boolean {
    const seen = this.recent.delete(id);
    this.recent.add(id);
    if (this.recent.size > 512) this.recent.delete(this.recent.values().next().value!);
    return !seen;
  }
}

export type HostNotificationKind = DesktopNotificationEvent['kind'] | 'auth_success';

export interface HostNotificationInput {
  id: string;
  kind: HostNotificationKind;
  sessionId: string;
  body: string;
}

export function mapHookNotificationType(kind: HostNotificationKind): HookNotificationType {
  switch (kind) {
    case 'approval_needed':
      return 'permission_prompt';
    case 'input_needed':
      return 'idle_prompt';
    case 'auth_success':
      return 'auth_success';
    case 'turn_completed':
      return 'turn_completed';
    case 'turn_failed':
      return 'turn_failed';
  }
}

export interface NotificationsHost {
  readonly ports: CosmewBackendPorts;
  currentSessionId(): string | undefined;
  userPreferences(): UserPreferences;
  clearStatusUsage(): void;
  notifyStateChange(): void;
}

/**
 * Quản lý sự kiện phản ứng của agent, sự kiện tương tác, bộ lắng nghe hook
 * và thông báo desktop/hook đã khử trùng lặp.
 */
export class NotificationHub {
  private eventSeq = 0;
  private latestEvent: ReactiveAgentEvent = {seq: 0, kind: 'idle', timestamp: Date.now()};
  private readonly eventListeners = new Set<(event: ReactiveAgentEvent) => void>();
  private readonly interactionListeners = new Set<(event: InteractionEvent) => void>();
  private readonly desktopNotificationListeners = new Set<(event: DesktopNotificationEvent) => void>();
  private readonly desktopNotificationIds = new NotificationDeduplicator();
  private readonly hookNotificationIds = new NotificationDeduplicator();
  private readonly hookListeners = new Set<(event: HookRanEvent) => void>();

  constructor(private readonly host: NotificationsHost) {}

  currentReactiveEvent(): ReactiveAgentEvent {
    return this.latestEvent;
  }

  emitReactiveEvent(kind: ReactiveAgentEventKind, detail?: string): ReactiveAgentEvent {
    if (kind !== 'streaming' && kind !== 'reasoning' && kind !== 'tool') this.host.clearStatusUsage();
    const event: ReactiveAgentEvent = {
      seq: ++this.eventSeq,
      kind,
      detail: detail ? (this.host.ports.sanitizeText ? this.host.ports.sanitizeText(detail) : detail) : undefined,
      timestamp: Date.now(),
    };
    this.latestEvent = event;
    for (const listener of this.eventListeners) {
      try {
        listener(event);
      } catch {
        // Bỏ qua lỗi từ observer
      }
    }
    return event;
  }

  notify(kind: ReactiveAgentEventKind, detail?: string): void {
    const event: ReactiveAgentEvent = {
      seq: ++this.eventSeq,
      kind,
      detail: detail ? (this.host.ports.sanitizeText ? this.host.ports.sanitizeText(detail) : detail) : undefined,
      timestamp: Date.now(),
    };
    for (const listener of this.eventListeners) {
      try {
        listener(event);
      } catch {
        // Bỏ qua lỗi từ observer
      }
    }
    this.host.notifyStateChange();
  }

  emitHookRan(event: Extract<ModelEvent, {type: 'hook.ran'}>): void {
    const clean = {
      ...event,
      name: this.host.ports.sanitizeText(event.name),
      summary: this.host.ports.sanitizeText(event.summary),
    };
    this.notify('hook.ran', clean.summary);
    for (const listener of [...this.hookListeners]) {
      try {
        listener({...clean});
      } catch {
        /* bên quan sát không có thẩm quyền */
      }
    }
  }

  notifyDesktop(input: HostNotificationInput): void {
    const hasHook = Boolean(this.host.ports.onNotificationHook);
    const hasUi = input.kind !== 'auth_success' && this.desktopNotificationListeners.size > 0;
    if (!hasHook && !hasUi) return;
    let workspaceName: string;
    let title: string;
    let body: string;
    try {
      const redact = (text: string) => this.host.ports.redactText?.(text) ?? this.host.ports.sanitizeText(text);
      const clean = (text: string, maxLen: number) =>
        sanitizeNotificationText(redact(sanitizeNotificationText(redact(text), Infinity)), maxLen);
      workspaceName = clean(basename(this.host.ports.workspace), 40) || 'workspace';
      title = sanitizeNotificationText(`Cosmew · ${workspaceName}`, 80);
      body = clean(input.body, 180);
    } catch {
      return;
    }
    if (this.host.ports.onNotificationHook && this.hookNotificationIds.accept(input.id)) {
      const notificationType = mapHookNotificationType(input.kind);
      try {
        this.host.ports.onNotificationHook({
          notificationType,
          sessionId: input.sessionId,
          title,
          message: body,
        });
      } catch {
        /* điều phối hook không được làm gián đoạn thông báo */
      }
    }
    if (input.kind === 'auth_success' || !hasUi) return;
    try {
      if (this.host.userPreferences().desktopNotifications !== true) return;
    } catch {
      return;
    }
    if (!this.desktopNotificationIds.accept(input.id)) return;
    const event: DesktopNotificationEvent = {
      id: input.id,
      kind: input.kind,
      sessionId: input.sessionId,
      workspaceName,
      title,
      body,
      createdAt: new Date().toISOString(),
    };
    for (const listener of [...this.desktopNotificationListeners]) {
      try {
        listener(structuredClone(event));
      } catch {
        // Observer không thể làm gián đoạn thực thi hay việc gửi sự kiện tới các listener khác.
      }
    }
  }

  notifyAuthSuccess(input: {id: string; sessionId?: string; body: string}): void {
    this.notifyDesktop({
      id: input.id,
      kind: 'auth_success',
      sessionId: input.sessionId ?? this.host.currentSessionId() ?? '',
      body: input.body,
    });
  }

  emitInteraction(event: InteractionEvent, sessionId = this.host.currentSessionId() ?? ''): void {
    if (event.type === 'permission.requested') {
      this.notifyDesktop({
        id: `approval:${event.request.approvalId}`,
        kind: 'approval_needed',
        sessionId,
        body: `Approval needed (${APPROVAL_NOTIFICATION_LABELS[event.request.capability]})`,
      });
    } else if (event.type === 'question.asked') {
      this.notifyDesktop({
        id: `question:${event.request.questionId}`,
        kind: 'input_needed',
        sessionId,
        body: 'Input needed',
      });
    }
    for (const listener of this.interactionListeners) {
      try {
        listener(structuredClone(event));
      } catch {
        // Lỗi từ observer không được làm thay đổi kết quả cấp quyền hay gián đoạn các observer khác.
      }
    }
  }

  onHookRan(listener: (event: HookRanEvent) => void): () => void {
    this.hookListeners.add(listener);
    return () => this.hookListeners.delete(listener);
  }

  onReactiveEvent(listener: (event: ReactiveAgentEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onInteractionEvent(listener: (event: InteractionEvent) => void): () => void {
    this.interactionListeners.add(listener);
    return () => this.interactionListeners.delete(listener);
  }

  onDesktopNotification(listener: (event: DesktopNotificationEvent) => void): () => void {
    this.desktopNotificationListeners.add(listener);
    return () => this.desktopNotificationListeners.delete(listener);
  }
}
