/** @jsxImportSource @opentui/solid */
import {createSignal, onCleanup, Show} from 'solid-js';
import type {UiLanguage} from '@cosmew/sdk';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {useUiLanguage, useUiText} from '../../contexts/ui-language';
import {DialogFrame, LiveDialog, useDialogRows} from '../../ui/dialog/dialog-layout';
import {KeyHint} from '../../ui/input/key-hint';
import {ListPicker} from '../../ui/input/list-picker';
import {TextLine} from '../../ui/primitives/text-line';

export const LANGUAGE_NAMES: Record<UiLanguage, string> = {en: 'English', vi: 'Tiếng Việt'};

const options = [
  {id: 'en', label: LANGUAGE_NAMES.en},
  {id: 'vi', label: LANGUAGE_NAMES.vi},
] as const;

export function LanguageDialog(props: {
  width: number;
  onClose?: () => void;
  onSelect?: (language: UiLanguage) => void | Promise<void>;
  onboarding?: boolean;
  onboardingStep?: string;
}) {
  const {language, setLanguage} = useUiLanguage();
  const text = useUiText(
    {
      title: 'Interface language',
      select: 'select',
      cancel: 'cancel',
      exit: 'exit',
      saving: 'Saving language…',
      failed: 'Could not save language. Try again.',
    },
    {
      title: 'Ngôn ngữ giao diện',
      select: 'chọn',
      cancel: 'hủy',
      exit: 'thoát',
      saving: 'Đang lưu ngôn ngữ…',
      failed: 'Không lưu được ngôn ngữ. Hãy thử lại.',
    },
  );
  const theme = useTheme();
  const terminal = useTerminalSize();
  const rows = useDialogRows();
  const [saving, setSaving] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  let mounted = true;
  onCleanup(() => {
    mounted = false;
  });

  const choose = async (id: UiLanguage) => {
    if (saving()) return;
    setSaving(true);
    setFailed(false);
    try {
      await setLanguage(id);
      if (!mounted) return;
      if (props.onSelect) await props.onSelect(id);
      else props.onClose?.();
    } catch {
      if (mounted) setFailed(true);
    } finally {
      if (mounted) setSaving(false);
    }
  };

  const close = () => {
    if (!saving()) props.onClose?.();
  };

  return (
    <LiveDialog rows={rows() ?? terminal().rows}>
      <DialogFrame
        width={props.width}
        header={{
          title: props.onboarding ? 'Language / Ngôn ngữ' : text().title,
          subtitle: props.onboardingStep,
        }}
        showClose={Boolean(props.onClose)}
        onClose={close}
        body={
          <ListPicker
            items={options.map(option => ({...option, current: language() === option.id}))}
            filterable={false}
            showSearch={false}
            visibleRows={options.length}
            initialCursor={language() === 'vi' ? 1 : 0}
            hint={false}
            onSelect={option => void choose(option.id)}
            onCancel={props.onClose ? close : undefined}
          />
        }
        footer={
          <>
            <Show when={saving() || failed()}>
              <TextLine color={theme.color(failed() ? 'error' : 'foregroundMuted')}>
                {failed() ? text().failed : text().saving}
              </TextLine>
            </Show>
            <KeyHint
              keys="Enter"
              label={`${text().select}${props.onClose ? ` · Esc ${props.onboarding ? text().exit : text().cancel}` : ''}`}
            />
          </>
        }
      />
    </LiveDialog>
  );
}
