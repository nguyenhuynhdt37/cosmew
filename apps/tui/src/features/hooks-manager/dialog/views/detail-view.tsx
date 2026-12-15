/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {HOOK_UNBLOCKABLE_EVENTS, type HookEventName, type HookSummaryView} from '@cosmew/contracts';
import {hookEventDescription} from '../../copy';
import {OpenDialogErrorDetails, type OpenDialogErrorLine} from '../../../../ui/dialog/open-dialog-error';
import {safeText} from '../../../../ui/primitives/text-line';
import {
  formatHandlerTargetLabel,
  formatHookSource,
  formatHookType,
  HOOK_MATCHER_EVENT_SET,
  hookConfigExampleLines,
} from '../formatters';
import type {LegacyDetailTarget} from '../types';
import type {HooksDialogController} from '../use-hooks-dialog';

function LegacyHookDetailView(props: {
  controller: HooksDialogController;
  hook: HookSummaryView;
  target: LegacyDetailTarget;
  embedded?: boolean;
}) {
  const c = () => props.controller;
  const h = () => props.hook;

  const lines = (): OpenDialogErrorLine[] => {
    const t = c().t;
    const hook = h();
    return [
      {text: t(`Event:      ${hook.event}`, `Sự kiện:        ${hook.event}`), tone: 'accent', bold: true},
      {text: t(`Source:     ${formatHookSource(hook)}`, `Nguồn:          ${formatHookSource(hook, t)}`)},
      {text: t(`Type:       ${formatHookType(hook)}`, `Loại:           ${formatHookType(hook)}`)},
      {
        text: t(
          `Matcher:    ${hook.matcher ? safeText(hook.matcher) : 'All targets (no matcher)'}`,
          `Quy tắc khớp:   ${hook.matcher ? safeText(hook.matcher) : 'mọi đối tượng'}`,
        ),
      },
      {
        text: t(
          `Timeout:    ${Math.max(1, Math.round(hook.timeoutMs / 1000))}s`,
          `Thời hạn:       ${Math.max(1, Math.round(hook.timeoutMs / 1000))} giây`,
        ),
      },
      ...(hook.statusMessage
        ? [{text: t(`Status msg: ${safeText(hook.statusMessage)}`, `Thông báo:      ${safeText(hook.statusMessage)}`)}]
        : []),
      {text: ''},
      {text: `${formatHandlerTargetLabel(hook.handlerType, t)}`, tone: 'accent', bold: true},
      {text: safeText(hook.command)},
      {text: ''},
      {text: hookEventDescription(hook.event, t)},
    ];
  };

  const title = () => {
    const hook = h();
    return `${hook.event}${hook.matcher ? ` · ${safeText(hook.matcher)}` : ''}`;
  };

  return (
    <OpenDialogErrorDetails
      title={title()}
      subtitle={formatHookSource(h())}
      summary={
        c().snapshot().enabled === false
          ? c().t('Paused in plan mode', 'Đang tạm dừng trong chế độ lập kế hoạch')
          : c().t('Active hook (read-only view)', 'Hook đang hoạt động (chỉ đọc)')
      }
      summaryTone={c().snapshot().enabled === false ? 'warning' : 'success'}
      lines={lines()}
      actions={c().detailActions(props.target)}
      width={c().size.width}
      embedded={props.embedded}
      onClose={() => c().setDetailTarget(undefined)}
    />
  );
}

function LegacyEventDetailView(props: {
  controller: HooksDialogController;
  event: HookEventName;
  target: LegacyDetailTarget;
  embedded?: boolean;
}) {
  const c = () => props.controller;
  const ev = () => props.event;
  const act = () => c().activeCounts()[ev()] ?? 0;
  const inst = () => c().installedCounts()[ev()] ?? 0;

  const lines = (): OpenDialogErrorLine[] => {
    const t = c().t;
    const eventName = ev();
    const attached = c()
      .hooks()
      .filter(h => h.event === eventName);
    const activeCount = act();
    const installedCount = inst();
    const list: OpenDialogErrorLine[] = [
      {text: hookEventDescription(eventName, t), tone: 'accent', bold: true},
      {
        text: t(
          `Installed: ${installedCount} · Active: ${activeCount} · Matcher: ${HOOK_MATCHER_EVENT_SET.has(eventName) ? 'Supported' : 'None'} · ${HOOK_UNBLOCKABLE_EVENTS.has(eventName) ? 'Observe-only' : 'Can block action'}`,
          `Đã cài: ${installedCount} · Hoạt động: ${activeCount} · Quy tắc khớp: ${HOOK_MATCHER_EVENT_SET.has(eventName) ? 'có hỗ trợ' : 'không có'} · ${HOOK_UNBLOCKABLE_EVENTS.has(eventName) ? 'Chỉ quan sát' : 'Có thể chặn thao tác'}`,
        ),
      },
      {text: ''},
      {
        text: t(`Registered handlers (${attached.length})`, `Bộ xử lý đã đăng ký (${attached.length})`),
        tone: 'accent',
        bold: true,
      },
    ];
    if (attached.length === 0) {
      list.push({
        text:
          installedCount > 0
            ? t(
                'Installed hooks for this event are disabled or awaiting SHA-256 trust.',
                'Hook đã cài cho sự kiện này đang tắt hoặc chờ duyệt mã băm SHA-256.',
              )
            : t(
                `No active handlers. Configure hooks.${eventName} in ~/.cosmew/settings.json.`,
                `Chưa có bộ xử lý đang hoạt động. Cấu hình hooks.${eventName} trong ~/.cosmew/settings.json.`,
              ),
      });
    } else {
      for (const h of attached) {
        list.push({
          text: `• [${formatHookSource(h)}]${h.matcher ? ` (${safeText(h.matcher)})` : ''} ${safeText(h.command)}`,
        });
      }
    }
    list.push(
      {text: ''},
      {
        text: t('Example configuration (~/.cosmew/settings.json)', 'Cấu hình mẫu (~/.cosmew/settings.json)'),
        tone: 'accent',
        bold: true,
      },
    );
    for (const example of hookConfigExampleLines(eventName)) {
      list.push({text: example});
    }
    return list;
  };

  return (
    <OpenDialogErrorDetails
      title={c().t(`Event · ${ev()}`, `Sự kiện · ${ev()}`)}
      subtitle={c().t(`${act()} active / ${inst()} installed`, `${act()} hoạt động / ${inst()} đã cài`)}
      summary={
        c().snapshot().enabled === false
          ? c().t('Paused in plan mode', 'Đang tạm dừng trong chế độ lập kế hoạch')
          : act() > 0
            ? c().t('Active', 'Đang hoạt động')
            : inst() > 0
              ? 'Untrusted'
              : c().t('Not configured', 'Chưa cấu hình')
      }
      summaryTone={
        c().snapshot().enabled === false ? 'warning' : act() > 0 ? 'success' : inst() > 0 ? 'warning' : 'dim'
      }
      lines={lines()}
      actions={c().detailActions(props.target)}
      width={c().size.width}
      embedded={props.embedded}
      onClose={() => c().setDetailTarget(undefined)}
    />
  );
}

export function LegacyHooksDetailView(props: {
  controller: HooksDialogController;
  target: LegacyDetailTarget;
  embedded?: boolean;
}) {
  return (
    <Show
      when={props.target.kind === 'hook'}
      fallback={
        <LegacyEventDetailView
          controller={props.controller}
          event={(props.target as Extract<LegacyDetailTarget, {kind: 'event'}>).event}
          target={props.target}
          embedded={props.embedded}
        />
      }
    >
      <LegacyHookDetailView
        controller={props.controller}
        hook={(props.target as Extract<LegacyDetailTarget, {kind: 'hook'}>).hook}
        target={props.target}
        embedded={props.embedded}
      />
    </Show>
  );
}
