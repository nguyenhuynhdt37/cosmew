import {createSignal, onCleanup} from 'solid-js';
import type {UiLanguage} from '@cosmew/sdk';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {useUiLanguage, useUiText} from '../../contexts/ui-language';
import {useDialogRows} from '../../ui/dialog/dialog-layout';
import {LANGUAGE_OPTIONS, type LanguageDialogProps} from './types';

export function useLanguageDialog(props: LanguageDialogProps) {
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

  const dialogRows = () => rows() ?? terminal().rows;
  const title = () => (props.onboarding ? 'Language / Ngôn ngữ' : text().title);
  const items = () => LANGUAGE_OPTIONS.map(option => ({...option, current: language() === option.id}));
  const initialCursor = () => (language() === 'vi' ? 1 : 0);
  const statusColor = () => theme.color(failed() ? 'error' : 'foregroundMuted');
  const statusMessage = () => (failed() ? text().failed : text().saving);
  const footerLabel = () =>
    `${text().select}${props.onClose ? ` · Esc ${props.onboarding ? text().exit : text().cancel}` : ''}`;

  return {
    dialogRows,
    title,
    items,
    initialCursor,
    saving,
    failed,
    statusColor,
    statusMessage,
    footerLabel,
    choose,
    close,
  };
}
