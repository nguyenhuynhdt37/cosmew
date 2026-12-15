/** @jsxImportSource @opentui/solid */
import {callClient} from '../../platform/client-call';
import {createEffect, createMemo, createSignal, onCleanup, Show} from 'solid-js';
import {useClient} from '../../contexts/client';
import {useInputEnabled} from '../../contexts/input-scope';
import {createKeybindings, useKeymap} from '../../contexts/keymap';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {useUiText} from '../../contexts/ui-language';
import {Box} from '../../ui/primitives/primitives';
import {ClickableFooterBar, type FooterActionItem} from '../../ui/layout/action-bar';
import {DialogBody, DialogFrame, useDialogRows} from '../../ui/dialog/dialog-layout';
import {safeText, TextLine, truncatePath} from '../../ui/primitives/text-line';
import {useUiTheme} from '../../ui/tokens/ui-theme';
import {Onboarding, useOnboarding} from '../onboarding/main';
export interface StartupGateOptions {
  detachOnExit?: boolean;
  onReady(): void;
  onExit(): void;
}
export function useStartupGate(options: StartupGateOptions) {
  const client = useClient();
  const onboarding = useOnboarding();
  const copy = useUiText(
    {
      step: (step: number, total: number) => `Step ${step} of ${total}`,
      disable: 'Could not disable workspace tools.',
      enable: 'Could not enable workspace tools. Restart Cosmew to retry.',
      trust: 'Could not save workspace trust. Press Enter to retry.',
    },
    {
      step: (step: number, total: number) => `Bước ${step}/${total}`,
      disable: 'Không tắt được công cụ trong thư mục làm việc.',
      enable: 'Không bật được công cụ trong thư mục làm việc. Hãy khởi động lại Cosmew để thử lại.',
      trust: 'Không lưu được quyết định về thư mục. Nhấn Enter để thử lại.',
    },
  );
  const [trusted, setTrusted] = createSignal(client.workspaceTrusted());
  const needsTrust = !trusted();
  const settingUp = !!onboarding.step;
  const steps = settingUp ? onboarding.steps.length + Number(needsTrust) : 1;
  const [index, setIndex] = createSignal(0);
  const [exiting, setExiting] = createSignal(false);
  let opened = false;
  let readySent = false;
  let trusting = false;
  let mounted = true;
  const [error, setError] = createSignal<'disable' | 'enable' | 'trust'>();
  const emitReady = () => {
    if (!mounted || exiting() || readySent) return;
    readySent = true;
    options.onReady();
  };
  if (!trusted() || onboarding.step) void callClient(client, 'setToolsEnabled', false).catch(() => setError('disable'));
  onCleanup(() => {
    opened = false;
    readySent = false;
    mounted = false;
    if (!options.detachOnExit) void callClient(client, 'setToolsEnabled', false).catch(() => {});
  });
  const showTrust = () => !onboarding.step && !trusted() && !exiting();
  createEffect(() => {
    if (!trusted() || onboarding.step || exiting() || opened) return;
    opened = true;
    void callClient(client, 'setToolsEnabled', true)
      .then(() => {
        emitReady();
      })
      .catch(() => {
        if (mounted) setError('enable');
      });
  });
  const exit = () => {
    setExiting(true);
    void callClient(client, 'setToolsEnabled', false)
      .finally(options.onExit)
      .catch(() => {});
  };
  const trust = () => {
    if (trusting) return;
    trusting = true;
    void callClient(client, 'trustWorkspace')
      .then(() => {
        trusting = false;
        if (!mounted || exiting()) return;
        if (client.toolsEnabled()) {
          opened = true;
          setTrusted(true);
          emitReady();
        } else {
          setTrusted(true);
        }
      })
      .catch(() => {
        trusting = false;
        if (mounted) setError('trust');
      });
  };
  const confirm = (target = index()) => {
    if (target === 0) return exit();
    trust();
  };
  const canGoBack = () => {
    if (onboarding.step) return onboarding.canGoBack;
    return settingUp && showTrust();
  };
  const back = () => {
    if (onboarding.step) return onboarding.back();
    if (!settingUp || !showTrust() || !onboarding.back(true)) return false;
    setIndex(0);
    return true;
  };
  useKeymap(
    {
      previous: () => setIndex(i => 1 - i),
      next: () => setIndex(i => 1 - i),
      submit: () => confirm(),
      close: () => {
        if (settingUp) back();
        else exit();
      },
    },
    {isActive: showTrust},
  );
  createKeybindings(
    {},
    {
      isActive: showTrust,
      onKey: (input, key) => {
        if (key.eventType === 'release' || key.ctrl || key.meta || key.super) return;
        if (input === '1') {
          setIndex(0);
          return true;
        }
        if (input === '2') {
          setIndex(1);
          return true;
        }
      },
    },
  );
  return {
    onboarding,
    get progress() {
      const step = onboarding.step;
      return copy().step(step ? onboarding.steps.indexOf(step) + 1 : steps, steps);
    },
    get error() {
      const failure = error();
      return failure ? copy()[failure] : onboarding.error;
    },
    get showTrust() {
      return showTrust();
    },
    get index() {
      return index();
    },
    setIndex,
    confirm,
    get canGoBack() {
      return canGoBack();
    },
    back,
    exit,
    workspace: client.workspace(),
  };
}
export interface StartupGateProps {
  state: ReturnType<typeof useStartupGate>;
  width?: number;
}
export function StartupGate(props: StartupGateProps) {
  const {color} = useTheme();
  const ui = useUiTheme();
  const terminal = useTerminalSize();
  const dialogRows = useDialogRows();
  const width = () => props.width ?? terminal().columns;
  const rows = () => dialogRows() ?? terminal().rows;
  const spacious = () => rows() >= 18;
  const enabled = useInputEnabled(() => props.state.showTrust);
  const copy = useUiText(
    {
      choose: 'choose',
      confirm: 'confirm',
      back: 'back',
      exit: 'exit',
      title: 'Accessing workspace:',
      enablesTools: 'Trust enables workspace tools.',
      actions: 'Tools can read, edit, and run files.',
      grants: 'Trust grants no tool permissions.',
      remembers: 'Cosmew remembers workspace consent.',
      choices: ['No, exit', 'Yes, I trust this folder'],
    },
    {
      choose: 'chọn',
      confirm: 'xác nhận',
      back: 'quay lại',
      exit: 'thoát',
      title: 'Truy cập thư mục làm việc',
      enablesTools: 'Tin cậy thư mục sẽ bật các công cụ làm việc.',
      actions: 'Công cụ có thể đọc, sửa và chạy tệp.',
      grants: 'Quyết định này không cấp quyền dùng công cụ.',
      remembers: 'Cosmew sẽ ghi nhớ lựa chọn cho thư mục này.',
      choices: ['Không, thoát', 'Có, tôi tin cậy thư mục này'],
    },
  );
  const footerItems = createMemo<FooterActionItem[]>(() => [
    {id: 'choose', keys: '↑/↓', label: copy().choose},
    {id: 'confirm', keys: 'Enter', label: copy().confirm, onTrigger: () => props.state.confirm()},
    props.state.canGoBack
      ? {
          id: 'back',
          keys: 'Esc',
          label: copy().back,
          onTrigger: () => {
            props.state.back();
          },
        }
      : {id: 'exit', keys: 'Esc', label: copy().exit, onTrigger: () => props.state.exit()},
  ]);
  return (
    <>
      <Show when={props.state.error}>
        <TextLine>{props.state.error}</TextLine>
      </Show>
      <Show
        when={!props.state.onboarding.step}
        fallback={
          <Onboarding
            step={props.state.onboarding.step!}
            progress={props.state.progress}
            languageNotice={props.state.onboarding.languageNotice}
            finish={props.state.onboarding.finish}
            back={props.state.canGoBack ? props.state.back : undefined}
            onExit={props.state.exit}
            width={props.width}
          />
        }
      >
        <Show when={props.state.showTrust}>
          <DialogFrame
            width={width()}
            accent={color('warning')}
            header={{title: copy().title, subtitle: props.state.progress}}
            subject={<TextLine bold>{truncatePath(safeText(props.state.workspace), width() - 2)}</TextLine>}
            body={
              <DialogBody>
                <TextLine>{copy().enablesTools}</TextLine>
                <TextLine>{copy().actions}</TextLine>
                <TextLine>{copy().grants}</TextLine>
                <TextLine color={color('foregroundMuted')}>{copy().remembers}</TextLine>
              </DialogBody>
            }
            options={
              <Box flexDirection="column" marginTop={spacious() ? 1 : 0}>
                {copy().choices.map((label, i) => (
                  <Box
                    onMouseDown={event => {
                      if (event.button !== 0 || event.modifiers?.shift || event.modifiers?.alt || event.modifiers?.ctrl)
                        return;
                      event.stopPropagation();
                      if (!enabled()) return;
                      if (props.state.index === i) props.state.confirm(i);
                      else props.state.setIndex(i);
                    }}
                  >
                    <TextLine
                      bold={props.state.index === i}
                      color={props.state.index === i ? ui.color('selected') : undefined}
                    >
                      {`${props.state.index === i ? '❯' : ' '} ${label}`}
                    </TextLine>
                  </Box>
                ))}
              </Box>
            }
            footer={<ClickableFooterBar isActive={props.state.showTrust} wrap items={footerItems()} />}
          />
        </Show>
      </Show>
    </>
  );
}
