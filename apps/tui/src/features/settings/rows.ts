import {emptyVoiceStatus, type AppearanceConfig} from '@cosmew/contracts';
import {formatVoiceConfigValue} from '../voice/main';
import {formatWebSearchConfigValue} from '../web-search/main';
import {
  APPEARANCE_DESCRIPTIONS,
  untrustedSettingsSummary,
  type ConfigurationOverrides,
  type ConfigurationRow,
  type SettingRow,
  type SettingsClient,
} from './schema';

/** Các dòng hiển thị trong /config, theo đúng thứ tự ánh xạ chỉ số của controller. */
export function settingsRows(appearance: AppearanceConfig, effectiveMode: 'dark' | 'light'): SettingRow[] {
  const a = appearance.animations;
  return [
    {
      label: 'Theme',
      value: appearance.syncWithSystem
        ? `Sync with system: day ${appearance.lightTheme} / night ${appearance.darkTheme} (Enter to choose)`
        : `${appearance.theme} (Enter to choose)`,
    },
    {
      label: 'Color Mode',
      // Khi đang đồng bộ thì chế độ theo terminal; nhấn Enter mở các khe giao diện thay vì âm thầm tắt đồng bộ.
      value: appearance.syncWithSystem
        ? `SYNC (resolved: ${effectiveMode}, Enter to choose themes)`
        : `${appearance.mode === 'system' ? 'AUTO' : appearance.mode.toUpperCase()} (resolved: ${effectiveMode})`,
    },
    {label: 'Wallpaper', value: 'Unavailable for these themes'},
    {label: 'Animations Enabled', value: a.enabled ? 'ENABLED' : 'DISABLED'},
    {label: 'Motion Mode', value: a.motion.toUpperCase()},
    {label: 'Animation Speed', value: `${a.speed.toFixed(2)}x`},
    {label: 'Cell Size / Density', value: `${a.cellSize}x`},
    {label: 'Readability Veil', value: `${Math.round(a.veil * 100)}%`},
    {label: 'Reduce motion', value: a.reducedMotion ? 'ON' : 'OFF'},
    {label: 'Pause When Unfocused', value: a.pauseUnfocused ? 'ON' : 'OFF'},
    {label: 'Reactive Agent Effects', value: a.reactiveEffects ? 'ON' : 'OFF'},
    {label: 'Syntax Highlighting', value: appearance.syntaxHighlighting ? 'ON' : 'OFF'},
    {label: 'Sidebar Panel', value: appearance.sidebar ? 'VISIBLE' : 'COLLAPSED'},
  ];
}

export function appearanceConfigRows(
  client: SettingsClient,
  appearance: AppearanceConfig,
  effectiveMode: 'dark' | 'light',
): ConfigurationRow[] {
  return settingsRows(appearance, effectiveMode).map((row, index) => {
    const source = client.appearanceSource(
      index === 0
        ? 'theme'
        : index === 1
          ? 'mode'
          : index === 2
            ? 'wallpaper'
            : index === 11
              ? 'syntaxHighlighting'
              : index === 12
                ? 'sidebar'
                : 'animations',
    );
    return {
      ...row,
      action: `appearance-${index}` as const,
      source,
      scope: index === 2 ? 'readonly' : source === 'workspace' ? 'session' : 'global',
      description: APPEARANCE_DESCRIPTIONS[index],
      ...(index === 2 ? {disabled: 'Wallpaper is unavailable for the current themes.'} : {}),
    };
  });
}

export function generalConfigRows(
  client: SettingsClient,
  overrides: ConfigurationOverrides | undefined,
  language: 'en' | 'vi',
): ConfigurationRow[] {
  const status = client.status();
  const {autoCompact, autoFormat, verbose, showTurnDuration, learnFromMistakes, desktopNotifications, displayMode} = {
    ...client.userPreferences(),
    ...overrides?.userPreferences,
  };
  const untrusted = untrustedSettingsSummary(client);
  return [
    ...(untrusted.count > 0
      ? [
          {
            label: 'Untrusted repository settings',
            value: `${untrusted.count} awaiting trust · Enter for /permissions`,
            action: 'permissions' as const,
            source: 'session',
            scope: 'session' as const,
            description: `Untrusted ${untrusted.scopes.join(', ')} ignored — press Enter to review in /permissions`,
          },
        ]
      : []),
    {
      label: 'Auto-compact',
      value: autoCompact ? 'ON' : 'OFF',
      action: 'autoCompact',
      source: 'user',
      scope: 'global',
      description: 'Automatically summarize older turns before hitting the context limit',
    },
    {
      label: 'Verbose',
      value: verbose ? 'ON' : 'OFF',
      action: 'verbose',
      source: 'user',
      scope: 'global',
      description: 'Expand tool calls, outputs, and thinking blocks in the transcript',
    },
    {
      label: 'Show turn duration',
      value: showTurnDuration ? 'ON' : 'OFF',
      action: 'showTurnDuration',
      source: 'user',
      scope: 'global',
      description: 'Display elapsed response time under completed turns',
    },
    {
      label: 'Format edited files',
      value: autoFormat ? 'ON' : 'OFF',
      action: 'autoFormat',
      source: 'user',
      scope: 'global',
      description: 'Format modified files with configured project formatters',
    },
    {
      label: 'Display mode',
      value: displayMode === 'inline' ? 'INLINE' : 'FULLSCREEN',
      action: 'displayMode',
      source: 'user',
      scope: 'global',
      description: 'Choose Fullscreen interactive workspace or Inline native terminal scrollback (/view, Alt+V)',
    },
    {
      label: 'Workspace',
      value: status.workspace,
      source: 'launch directory',
      scope: 'readonly',
      description: 'Authorized project root for this session',
    },
    {
      label: 'Active directory',
      value: status.workspace,
      scope: 'readonly',
      description: 'Working directory locked at launch',
      disabled: 'Changing directory requires a new CLI launch; workspace authorization is bound to this directory.',
    },
    {
      label: 'Shell',
      value: 'Runtime-selected shell',
      scope: 'readonly',
      description: 'Shell selected by runtime for command execution',
      disabled: 'There is no persistent shell-selection API. exec_command validates the shell for each invocation.',
    },
    {
      label: 'Notifications',
      value: desktopNotifications ? 'ON' : 'OFF',
      action: 'desktopNotifications',
      source: 'user',
      scope: 'global',
      description: 'Send desktop notifications when a turn finishes or awaits approval',
    },
    {
      label: 'Language',
      value: language === 'vi' ? 'Tiếng Việt' : 'English',
      action: 'ui-language',
      source: 'user',
      scope: 'global',
      description: 'Choose the language used in the terminal interface',
    },
    {
      label: 'Learn from mistakes',
      value: learnFromMistakes === false ? 'OFF' : 'ON',
      action: 'learnFromMistakes',
      source: 'user',
      scope: 'global',
      description: 'Save lessons from user corrections to memory',
    },
    {
      label: 'Terminal shortcuts',
      value: 'Defaults plus ~/.cosmew/keybindings.json (run /keybindings to edit)',
      action: 'keybindings',
      source: 'keymap',
      scope: 'global',
      description: 'Press Enter to edit ~/.cosmew/keybindings.json in $VISUAL/$EDITOR',
    },
    {
      label: 'Editor mode',
      value: overrides?.editorMode ?? client.editorMode(),
      action: 'editor-mode',
      source: 'user',
      scope: 'global',
      description: 'Switch composer input between normal and Vim keybindings',
    },
  ];
}

export function modelsConfigRows(client: SettingsClient, language: 'en' | 'vi' = 'en'): ConfigurationRow[] {
  const status = client.status();
  const tr = (en: string, vi: string) => (language === 'vi' ? vi : en);
  const webSearchValue = formatWebSearchConfigValue(client.webSearchStatus(), tr);
  const voiceValue = formatVoiceConfigValue(
    typeof client.voiceStatus === 'function' ? client.voiceStatus() : emptyVoiceStatus(),
    tr,
  );
  return [
    {
      label: 'Provider',
      value: status.activeProvider?.name ?? 'Not connected',
      action: 'accounts',
      source: 'account selection',
      scope: 'global',
      description: 'Manage connected providers and authentication',
    },
    {
      label: 'Account',
      value: status.activeAccount?.alias ?? 'Not connected',
      action: 'accounts',
      source: 'user',
      scope: 'global',
      description: 'Switch or manage the active provider account',
    },
    {
      label: 'Default model',
      value: status.selection?.modelId ?? 'Not selected',
      action: 'models',
      source: 'user / session selection',
      scope: 'global',
      description: 'Select default model across sessions',
    },
    {
      label: 'Reasoning effort',
      value: status.reasoningEffort ?? 'Provider default',
      action: 'effort',
      source: 'per-model preference',
      scope: 'global',
      description: 'Set reasoning effort level for the active model',
      ...(!status.activeModel?.reasoningEfforts?.length
        ? {disabled: 'The active model does not advertise reasoning effort controls.'}
        : {}),
    },
    {
      label: 'Endpoint / sign-in',
      value: 'Use secure provider connection flow',
      action: 'accounts',
      scope: 'global',
      description: 'Configure provider API keys, OAuth, or custom endpoints',
    },
    {
      label: 'Web search',
      value: webSearchValue,
      action: 'web-search',
      source: 'user / vault',
      scope: 'global',
      description: 'Configure built-in Web Search provider, encrypted API keys, and test connectivity (/search)',
    },
    {
      label: 'Voice dictation',
      value: voiceValue,
      action: 'voice',
      source: 'user / vault',
      scope: 'global',
      description:
        'Configure multilingual Voice STT models, dedicated Voice API keys, microphone, and F5 shortcut (/voice)',
    },
    {
      label: 'Tools capability',
      value: status.activeModel?.capabilities.tools ?? 'Unknown',
      action: 'status',
      scope: 'readonly',
      description: 'Tool calling support reported by the active model',
    },
  ];
}
