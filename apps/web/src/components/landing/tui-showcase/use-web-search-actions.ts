import type {Dispatch, SetStateAction} from 'react';
import {toast} from 'sonner';
import type {Locale} from '@/lib/site-config';
import type {WebSearchPreference, WebSearchProviderId} from '@/lib/tui-types';
import type {TuiRuntimeState} from '@/lib/tui/main';

interface WebSearchActionsDeps {
  locale: Locale;
  setRuntime: Dispatch<SetStateAction<TuiRuntimeState>>;
}

/** Các hành động cấu hình Web Search (/search) cho TUI Showcase. */
export function createWebSearchActions({locale, setRuntime}: WebSearchActionsDeps) {
  const isVi = locale === 'vi';

  const selectWebSearchPreference = (preference: WebSearchPreference) => {
    setRuntime(prev => ({...prev, webSearch: {...prev.webSearch, preference}}));
    toast.success(`Web Search → ${preference}`);
  };

  const saveWebSearchKey = (providerId: WebSearchProviderId) => {
    setRuntime(prev => ({
      ...prev,
      webSearch: {
        ...prev.webSearch,
        providers: prev.webSearch.providers.map(p => (p.id === providerId ? {...p, hasVaultKey: true} : p)),
      },
    }));
    toast.success(
      isVi
        ? `Đã lưu khóa mã hóa vào SecureVault (cosmew:web-search:${providerId}).`
        : `Encrypted key saved to SecureVault (cosmew:web-search:${providerId}).`,
    );
  };

  const deleteWebSearchKey = (providerId: WebSearchProviderId) => {
    setRuntime(prev => ({
      ...prev,
      webSearch: {
        ...prev.webSearch,
        providers: prev.webSearch.providers.map(p =>
          p.id === providerId ? {...p, hasVaultKey: false, lastTest: undefined} : p,
        ),
      },
    }));
    toast.info(isVi ? `Đã xóa khóa ${providerId} khỏi SecureVault.` : `Removed ${providerId} key from SecureVault.`);
  };

  const testWebSearchProvider = (providerId: WebSearchProviderId) => {
    setRuntime(prev => {
      const target = prev.webSearch.providers.find(p => p.id === providerId);
      if (!target) return prev;
      const canAuth = target.hasVaultKey || target.hasEnvKey || target.keylessFreeTier;
      const lastTest = canAuth
        ? {
            ok: true,
            latencyMs: target.id === 'exa' ? 162 : 134,
            message: {
              en: `Connected to ${target.endpoint} · 3 sample results verified`,
              vi: `Kết nối thành công tới ${target.endpoint} · xác minh 3 kết quả mẫu`,
            },
          }
        : {
            ok: false,
            latencyMs: 92,
            message: {
              en: `AUTH (401): Missing ${target.envVar} in SecureVault or host env`,
              vi: `AUTH (401): Thiếu khóa ${target.envVar} trong SecureVault hoặc biến môi trường`,
            },
          };
      return {
        ...prev,
        webSearch: {
          ...prev.webSearch,
          providers: prev.webSearch.providers.map(p => (p.id === providerId ? {...p, lastTest} : p)),
        },
      };
    });
  };

  return {
    selectWebSearchPreference,
    saveWebSearchKey,
    deleteWebSearchKey,
    testWebSearchProvider,
  };
}
