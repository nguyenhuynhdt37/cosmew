/** @jsxImportSource @opentui/solid */
import {createContext, createSignal, useContext, type Accessor} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {isUiLanguage, type UiLanguage} from '@cosmew/sdk';
import {callClient} from '../platform/client-call';
import type {CosmewClient} from './client';

interface UiLanguageState {
  language: Accessor<UiLanguage>;
  setLanguage(language: UiLanguage): Promise<void>;
}

const defaultState: UiLanguageState = {language: () => 'en', setLanguage: async () => {}};
const UiLanguageContext = createContext(defaultState);

export function UiLanguageProvider(props: {
  client?: CosmewClient;
  initialLanguage?: UiLanguage;
  children: JSX.Element;
}) {
  const initial = props.initialLanguage ?? props.client?.userPreferences?.()?.uiLanguage;
  const [language, select] = createSignal<UiLanguage>(isUiLanguage(initial) ? initial : 'en');
  const state: UiLanguageState = {
    language,
    async setLanguage(next) {
      if (props.client) {
        const saved = await callClient(props.client, 'updateUserPreferences', {uiLanguage: next});
        if (saved.uiLanguage !== next) throw new Error('The backend did not accept the display language.');
      }
      select(next);
    },
  };
  return <UiLanguageContext.Provider value={state}>{props.children}</UiLanguageContext.Provider>;
}

export function useUiLanguage(): UiLanguageState {
  return useContext(UiLanguageContext);
}

export function sessionOnlyLanguageNotice(language: UiLanguage): string {
  return language === 'vi'
    ? 'Không lưu được ngôn ngữ. Lựa chọn chỉ áp dụng trong phiên này.'
    : 'Could not save language. This choice applies only to this session.';
}

export function useTranslateText(): (en: string, vi: string) => string {
  const {language} = useUiLanguage();
  return (en, vi) => (language() === 'vi' ? vi : en);
}

/** Giữ kiểu dữ liệu văn bản giao diện khớp với bản tiếng Anh, còn ngôn ngữ hiện hành được đọc reactive. */
export function useUiText<T>(en: T, vi: NoInfer<T>): Accessor<T> {
  const {language} = useUiLanguage();
  return () => (language() === 'vi' ? vi : en);
}
