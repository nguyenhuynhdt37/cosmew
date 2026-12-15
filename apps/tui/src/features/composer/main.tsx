/** @jsxImportSource @opentui/solid */
import {createMemo, mergeProps, Show} from 'solid-js';
import {isBashDraft} from './logic';
import {useInputEnabled} from '../../contexts/input-scope';
import {useTheme} from '../../contexts/theme';
import {useTranslateText} from '../../contexts/ui-language';
import {useTerminalSize} from '../../contexts/terminal-size';
import {Box} from '../../ui/primitives/primitives';
import {Rule} from '../../ui/primitives/rule';
import {TextLine, safeText} from '../../ui/primitives/text-line';
import {useUiTheme} from '../../ui/tokens/ui-theme';
import {Autocomplete} from '../autocomplete/main';
import {UpdateBanner} from './status/banners';
import {useComposer} from './use-composer';
import type {ComposerProps, ComposerViewProps} from './view-types';
import {QueuedMessages} from './views/queued-messages';
import {ComposerSearchView} from './views/composer-search';
import {ComposerImageAttachments, ComposerSlotBar} from './views/composer-overlays';
import {ComposerInput} from './views/composer-input';
import {HeroFooter} from './views/hero-footer';
import {ComposerStandardFooter} from './views/composer-standard-footer';

/** Controlled view lets the shell share interrupt ownership without refs. */
export function ComposerView(props: ComposerViewProps) {
  const terminal = useTerminalSize();
  const theme = useTheme();
  const ui = useUiTheme();
  const tr = useTranslateText();

  const isActive = () => props.isActive !== false;
  const maxRows = () => Math.max(1, props.maxRows ?? 6);
  const showHints = () => props.showHints !== false;
  const fullscreen = () => !!props.fullscreen;
  const heroStage = () => !!props.heroStage;
  const compactExit = () => !!props.controller.exitKey && terminal().rows <= 10;
  const outerWidth = () => Math.max(1, props.width ?? terminal().columns ?? 80);
  const gutterCells = () => (heroStage() ? 4 : 2);
  const innerWidth = () => Math.max(1, outerWidth() - gutterCells());
  const hint = () => {
    if (props.controller.draft.value === '!') return props.placeholder ?? tr('Type a shell command', 'Nhập lệnh shell');
    if (props.controller.busy)
      return props.controller.queued.length
        ? tr('↑ edit queued messages', '↑ sửa tin nhắn đang chờ')
        : tr('Type to queue or steer', 'Nhập để xếp hàng hoặc điều hướng');
    const suggestion = props.controller.startupSuggestion;
    return (
      props.placeholder ??
      (suggestion
        ? `${tr('Suggestion', 'Gợi ý')} · ${suggestion}`
        : outerWidth() >= 56
          ? tr('Ask anything, or type / for commands, @ for files', 'Nhập câu hỏi, / để xem lệnh, @ để chọn tệp')
          : tr('Type a message', 'Nhập tin nhắn'))
    );
  };
  // `#` is only a dispatch prefix now: it keeps the normal prompt and rules (spec 2).
  const mode = () => (isBashDraft(props.controller.draft) ? 'bash' : 'prompt');
  const promptColor = () =>
    mode() === 'bash' ? ui.color('bashMode') : theme.color(props.controller.busy ? 'foregroundMuted' : 'foreground');
  const ruleColor = () => (mode() === 'bash' ? ui.color('bashMode') : undefined);
  const accentBarColor = () => (mode() === 'bash' ? ui.color('bashMode') : ui.color('accent'));
  const displayValue = () =>
    mode() === 'prompt' ? props.controller.draft.value : props.controller.draft.value.slice(1);
  const displayCursor = () => Math.max(0, props.controller.draft.cursor - (mode() === 'prompt' ? 0 : 1));
  const marker = () => (mode() === 'bash' ? '! ' : '❯ ');
  const effort = () =>
    props.controller.status.activeModel?.reasoningEfforts?.length
      ? safeText(props.controller.status.reasoningEffort ?? 'default')
      : '';
  const multiline = createMemo(() => displayValue().split('\n').length);
  const multilineLabel = () =>
    `${tr('Multiline · line', 'Nhiều dòng · dòng')} ${displayValue().slice(0, displayCursor()).split('\n').length}/${multiline()}`;
  const slot = () =>
    props.controller.slotNotice ||
    (!props.controller.exitKey && props.controller.pasteDeletedHint
      ? tr('ctrl+y to paste deleted text', 'ctrl+y để dán đoạn đã xóa')
      : '');
  const inputEnabled = useInputEnabled(() => isActive());

  return (
    <Show
      when={outerWidth() >= 6}
      fallback={
        <TextLine width={outerWidth()} wrap="truncate-end">
          {props.controller.draft.value || hint()}
        </TextLine>
      }
    >
      <Show
        when={!props.controller.search}
        fallback={
          <ComposerSearchView controller={props.controller} outerWidth={outerWidth()} activity={props.activity} />
        }
      >
        <Box flexDirection="column" width={outerWidth()} minWidth={0}>
          <Show when={!compactExit()}>
            <QueuedMessages messages={props.controller.queued} width={outerWidth()} />
            {props.activity}
          </Show>
          <Show when={!compactExit() && props.controller.items.length > 0}>
            <Autocomplete
              items={props.controller.items}
              selected={props.controller.selected}
              query={props.controller.completionQuery}
              width={outerWidth()}
              onSelect={index => props.controller.selectCompletion(index)}
              onAccept={index => props.controller.acceptCompletionAt(index)}
              onScroll={delta => props.controller.moveCompletion(delta)}
            />
          </Show>
          <ComposerSlotBar
            controller={props.controller}
            outerWidth={outerWidth()}
            compactExit={compactExit()}
            slot={slot()}
            multiline={multiline()}
            multilineLabel={multilineLabel()}
          />
          <ComposerImageAttachments
            controller={props.controller}
            outerWidth={outerWidth()}
            compactExit={compactExit()}
          />
          <Rule width={outerWidth()} color={ruleColor()} />
          <ComposerInput
            controller={props.controller}
            outerWidth={outerWidth()}
            innerWidth={innerWidth()}
            gutterCells={gutterCells()}
            maxRows={maxRows()}
            isActive={isActive()}
            inputEnabled={inputEnabled()}
            heroStage={heroStage()}
            mode={mode()}
            displayValue={displayValue()}
            displayCursor={displayCursor()}
            marker={marker()}
            promptColor={promptColor()}
            accentBarColor={accentBarColor()}
            hint={hint()}
          />
          <Show when={heroStage()}>
            <HeroFooter
              controller={props.controller}
              outerWidth={outerWidth()}
              accentBarColor={accentBarColor()}
              effort={effort()}
              displayValue={displayValue()}
              mode={mode()}
              inputEnabled={inputEnabled()}
              onFooterAction={props.onFooterAction}
            />
          </Show>
          <Rule width={outerWidth()} color={ruleColor()} />
          <Show when={heroStage()}>
            <UpdateBanner
              banner={compactExit() ? undefined : props.updateBanner}
              width={outerWidth()}
              inset={0}
              isActive={isActive()}
              onUpdate={props.onUpdateClick}
              onDismiss={props.onUpdateDismiss}
            />
          </Show>
          <Show when={!heroStage()}>
            <ComposerStandardFooter
              controller={props.controller}
              outerWidth={outerWidth()}
              compactExit={compactExit()}
              fullscreen={fullscreen()}
              isActive={isActive()}
              inputEnabled={inputEnabled()}
              showHints={showHints()}
              mode={mode()}
              effort={effort()}
              usage={props.usage}
              warning={props.warning}
              transcriptHint={props.transcriptHint}
              goalChip={props.goalChip}
              displayMode={props.displayMode}
              updateBanner={props.updateBanner}
              toastInTranscript={props.toastInTranscript}
              onFooterAction={props.onFooterAction}
              onSandboxClick={props.onSandboxClick}
              onSessionModeClick={props.onSessionModeClick}
              onWarningClick={props.onWarningClick}
              onUpdateClick={props.onUpdateClick}
              onUpdateDismiss={props.onUpdateDismiss}
            />
          </Show>
        </Box>
      </Show>
    </Show>
  );
}

export function Composer(props: ComposerProps) {
  const terminal = useTerminalSize();
  const controller = useComposer(
    mergeProps(props, {
      get startupSuggestion() {
        return props.placeholder === undefined ? props.startupSuggestion : (false as const);
      },
      get inputWidth() {
        return Math.max(1, (props.width ?? terminal().columns ?? 80) - 3);
      },
    }),
  );
  return (
    <ComposerView
      controller={controller}
      width={props.width}
      maxRows={props.maxRows}
      placeholder={props.placeholder}
      isActive={props.isActive}
    />
  );
}
