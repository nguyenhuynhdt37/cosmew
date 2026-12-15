/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {HOOK_UNBLOCKABLE_EVENTS, type HookEventName, type HookSummaryView} from '@cosmew/contracts';
import {hookEventDescription} from '../../copy';
import {OpenDialogSelect} from '../../../../ui/dialog/open-dialog-select/main';
import {OpenDialogTabs} from '../../../../ui/dialog/open-dialog';
import {safeText} from '../../../../ui/primitives/text-line';
import type {OpenDialogSelectKeybind} from '../../../../ui/dialog/open-dialog-select/types';
import {formatHandlerTargetLabel, formatHookSource, formatHookType, HOOK_MATCHER_EVENT_SET} from '../formatters';
import type {LegacyHooksTab} from '../types';
import type {HooksDialogController} from '../use-hooks-dialog';

export function LegacyHooksTabsView(props: {controller: HooksDialogController; embedded?: boolean}) {
  const c = () => props.controller;

  return (
    <Show
      when={c().effectiveTab() === 'events'}
      fallback={
        <OpenDialogSelect<HookSummaryView, LegacyHooksTab>
          title={c().t('Hooks', 'Hook')}
          placeholder={c().t(
            'Search hooks by event, matcher, command, or scope…',
            'Tìm hook theo sự kiện, quy tắc khớp, lệnh hoặc phạm vi…',
          )}
          options={c().hookOptions()}
          query={c().queries().handlers}
          onQueryChange={q => c().setTabQuery('handlers', q)}
          tabs={props.embedded ? undefined : c().tabs()}
          selectedTab={props.embedded ? undefined : c().effectiveTab()}
          onSelectTab={props.embedded ? undefined : next => c().setManualTab(next)}
          subheader={
            props.embedded ? (
              <OpenDialogTabs
                tabs={c().tabs()}
                selected={c().effectiveTab()}
                onSelect={next => c().setManualTab(next)}
                width={c().size.width}
              />
            ) : undefined
          }
          emptyText={c().t(
            'No active hooks configured. Configure in ~/.cosmew/settings.json or switch to Events.',
            'Chưa có hook đang hoạt động. Cấu hình trong ~/.cosmew/settings.json hoặc mở thẻ Sự kiện.',
          )}
          noMatchText={c().t(
            'No matching hooks. Press Esc to clear search.',
            'Không tìm thấy hook phù hợp. Nhấn Esc để xóa bộ lọc.',
          )}
          notice={c().statusNotice()}
          detailLines={active => {
            const t = c().t;
            const h = active?.value;
            if (!h)
              return [
                t(
                  'Configure hooks in ~/.cosmew/settings.json or install a plugin.',
                  'Cấu hình hook trong ~/.cosmew/settings.json hoặc cài plugin.',
                ),
              ];
            return [
              `${formatHandlerTargetLabel(h.handlerType, t)}: ${safeText(h.command)}`,
              t(
                `Matcher: ${h.matcher ? safeText(h.matcher) : 'all'} · Source: ${formatHookSource(h)} · ${formatHookType(h)} · ${Math.max(1, Math.round(h.timeoutMs / 1000))}s`,
                `Quy tắc khớp: ${h.matcher ? safeText(h.matcher) : 'tất cả'} · Nguồn: ${formatHookSource(h, t)} · ${formatHookType(h)} · ${Math.max(1, Math.round(h.timeoutMs / 1000))} giây`,
              ),
              ...(h.statusMessage
                ? [t(`Status: ${safeText(h.statusMessage)}`, `Trạng thái: ${safeText(h.statusMessage)}`)]
                : []),
            ];
          }}
          selectLabel={active => (active ? c().t('details', 'chi tiết') : undefined)}
          onSelect={opt => c().setDetailTarget({kind: 'hook', hook: opt.value})}
          keybinds={c().sharedKeybinds() as readonly OpenDialogSelectKeybind<HookSummaryView>[]}
          width={c().size.width}
          embedded={props.embedded}
          onClose={c().closeDialog}
        />
      }
    >
      <OpenDialogSelect<HookEventName, LegacyHooksTab>
        title={c().t('Hook Events', 'Sự kiện của hook')}
        placeholder={c().t('Search 20 lifecycle hook events…', 'Tìm trong 20 sự kiện vòng đời của hook…')}
        options={c().eventOptions()}
        query={c().queries().events}
        onQueryChange={q => c().setTabQuery('events', q)}
        tabs={props.embedded ? undefined : c().tabs()}
        selectedTab={props.embedded ? undefined : c().effectiveTab()}
        onSelectTab={props.embedded ? undefined : next => c().setManualTab(next)}
        subheader={
          props.embedded ? (
            <OpenDialogTabs
              tabs={c().tabs()}
              selected={c().effectiveTab()}
              onSelect={next => c().setManualTab(next)}
              width={c().size.width}
            />
          ) : undefined
        }
        noMatchText={c().t(
          'No matching hook events. Press Esc to clear search.',
          'Không tìm thấy sự kiện phù hợp. Nhấn Esc để xóa bộ lọc.',
        )}
        notice={c().statusNotice()}
        detailLines={active => {
          const t = c().t;
          const ev = active?.value;
          if (!ev)
            return [
              t(
                'Select one of the 20 lifecycle events to inspect its guide and handlers.',
                'Chọn một trong 20 sự kiện vòng đời để xem hướng dẫn và các bộ xử lý.',
              ),
            ];
          const act = c().activeCounts()[ev] ?? 0;
          const inst = c().installedCounts()[ev] ?? 0;
          return [
            `${ev} — ${hookEventDescription(ev, t)}`,
            t(
              `Matcher: ${HOOK_MATCHER_EVENT_SET.has(ev) ? 'Supported' : 'None'} · ${HOOK_UNBLOCKABLE_EVENTS.has(ev) ? 'Observe-only' : 'Can block action'} · Active: ${act} · Installed: ${inst}`,
              `Quy tắc khớp: ${HOOK_MATCHER_EVENT_SET.has(ev) ? 'có hỗ trợ' : 'không có'} · ${HOOK_UNBLOCKABLE_EVENTS.has(ev) ? 'Chỉ quan sát' : 'Có thể chặn thao tác'} · Hoạt động: ${act} · Đã cài: ${inst}`,
            ),
          ];
        }}
        selectLabel={active => (active ? 'inspect' : undefined)}
        onSelect={opt => c().setDetailTarget({kind: 'event', event: opt.value})}
        keybinds={c().sharedKeybinds() as readonly OpenDialogSelectKeybind<HookEventName>[]}
        width={c().size.width}
        embedded={props.embedded}
        onClose={c().closeDialog}
      />
    </Show>
  );
}
