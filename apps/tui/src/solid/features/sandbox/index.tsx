/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {OptionList} from '../../ui/option-list';
import {createEffect, createMemo, createSignal, For, onCleanup, Show} from 'solid-js';
import type {SandboxDependenciesReport} from '@cosmew/contracts';
import {
  Box,
  ClickableFooterBar,
  DialogBody,
  DialogFrame,
  InspectorActions,
  MasterDetailPane,
  PillBar,
  StudioMetaGrid,
  StudioOverview,
  StudioProblemCard,
  StudioSection,
  StudioTabs,
  Text,
  TextLine,
  canSplitMasterDetail,
  useDialogRows,
  useMasterDetailFocus,
  useUiTheme,
  wrapText,
  type FooterActionItem,
  type InspectorActionItem,
  type StudioMetaRow,
  type StudioOverviewSegment,
  type StudioTabItem,
} from '../../ui';
import {useClient, useClientState} from '../../contexts/client';
import {createKeybindings as useKeybindings} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {useDialogSize, useDialogTask, type DialogProps} from '../picker';
import {SANDBOX_TABS, SANDBOX_MODES, activeSandboxMode, dependencyEntries} from '../../../core/features/sandbox/logic';

export function SandboxDialog(props: DialogProps) {
  const client = useClient();
  const router = useOverlay();
  const {color} = useTheme();
  const ui = useUiTheme();
  const state = useClientState();
  const size = useDialogSize(props);
  const terminal = useTerminalSize();
  const dialogRows = useDialogRows();
  const totalRows = () => dialogRows() ?? terminal().rows;
  const task = useDialogTask();
  const sandbox = createMemo(() => {
    state.revision();
    return client.permissionSettings().sandbox;
  });
  const [tab, setTab] = createSignal(0);
  const [cursor, setCursor] = createSignal(activeSandboxMode(sandbox()));
  const [error, setError] = createSignal('');
  const [depReport, setDepReport] = createSignal<SandboxDependenciesReport | null>(null);
  const [depStatus, setDepStatus] = createSignal<'loading' | 'ready' | 'error'>('loading');

  createEffect(() => {
    if (tab() !== 1) return;
    let active = true;
    setDepStatus('loading');
    void client
      .sandboxDependencies()
      .then(report => {
        if (active) {
          setDepReport(report);
          setDepStatus('ready');
        }
      })
      .catch(() => {
        if (active) setDepStatus('error');
      });
    onCleanup(() => {
      active = false;
    });
  });

  const moveTab = (delta: number) => {
    if (task.busy()) return;
    setTab(at => (at + delta + SANDBOX_TABS.length) % SANDBOX_TABS.length);
    setCursor(0);
  };
  const count = () => (tab() === 0 ? 3 : tab() === 2 ? 2 : 1);
  const applySelection = () => {
    const activeTab = tab();
    const activeCursor = cursor();
    if (activeTab !== 0 && activeTab !== 2) return;
    void task.run(async () => {
      try {
        if (activeTab === 0) await callClient(client, 'updateSandbox', SANDBOX_MODES[activeCursor]!.patch);
        else await callClient(client, 'updateSandbox', {allowUnsandboxedCommands: activeCursor === 0});
        setError('');
      } catch {
        setError('Could not save user sandbox settings.');
      }
    });
  };
  const optionSplit = () =>
    (tab() === 0 || tab() === 2) && canSplitMasterDetail(Math.max(20, size.width - 2), totalRows(), 88, 18);
  const wideDashboard = () => size.width >= 92 && totalRows() >= 18;
  const bodyWidth = () => Math.max(20, size.width - 2);
  const leftColWidth = () => Math.max(20, Math.floor((bodyWidth() - 3) / 2));
  const rightColWidth = () => Math.max(20, bodyWidth() - leftColWidth() - 3);
  const rightContentWidth = () => Math.max(16, rightColWidth() - 3);

  const inspectorActions = createMemo<InspectorActionItem[]>(() => {
    const activeTab = tab();
    if (activeTab === 0) {
      const mode = SANDBOX_MODES[cursor()];
      return mode
        ? [
            {
              id: 'apply',
              label: activeSandboxMode(sandbox()) === cursor() ? `${mode.label} (active)` : `Apply ${mode.label}`,
              tone: 'accent',
              hint: 'Enter',
              onTrigger: applySelection,
            },
          ]
        : [];
    }
    if (activeTab === 2) {
      return [
        {
          id: 'apply-override',
          label: cursor() === 0 ? 'Allow unsandboxed fallback' : 'Enforce strict sandbox mode',
          tone: 'accent',
          hint: 'Enter',
          onTrigger: applySelection,
        },
      ];
    }
    return [];
  });

  const focus = useMasterDetailFocus({
    enabled: optionSplit,
    actions: inspectorActions,
    isInputBusy: () => task.busy(),
  });

  useKeybindings(
    {
      Tabs: {
        'tabs:next': () => {
          moveTab(1);
        },
        'tabs:previous': () => {
          moveTab(-1);
        },
      },
    },
    {isActive: () => !task.busy() && !focus.detailFocused()},
  );
  useKeybindings(
    {
      Select: {
        'select:next': () => {
          setCursor(at => (at + 1) % count());
        },
        'select:previous': () => {
          setCursor(at => (at + count() - 1) % count());
        },
        'select:accept': () => {
          applySelection();
        },
      },
    },
    {isActive: () => !task.busy() && (tab() === 0 || tab() === 2) && !focus.detailFocused()},
  );

  const hasMissingDep = createMemo(() => {
    const report = depReport();
    return Boolean(report && report.items.some(item => !item.ok));
  });

  const studioTabs = createMemo<readonly StudioTabItem<(typeof SANDBOX_TABS)[number]>[]>(() => {
    const current = sandbox();
    return [
      {id: 'Mode', label: 'Mode', attention: !current.enabled},
      {
        id: 'Dependencies',
        label: 'Dependencies',
        compactLabel: 'Deps',
        attention: depStatus() === 'error' || hasMissingDep(),
      },
      {id: 'Overrides', label: 'Overrides'},
      {
        id: 'Config',
        label: 'Config',
        count: current.excludedCommands.length + current.allowedDomains.length,
      },
    ];
  });

  const overviewSegments = createMemo<readonly StudioOverviewSegment[]>(() => {
    const current = sandbox();
    return [
      {
        label: `Auto-allow: ${current.autoAllowBashIfSandboxed ? 'on' : 'off'}`,
        tone: current.autoAllowBashIfSandboxed ? 'success' : 'foregroundMuted',
      },
      {label: `Excluded: ${current.excludedCommands.length}`, tone: 'info'},
      {label: `Domains: ${current.allowedDomains.length}`, tone: 'info'},
    ];
  });

  const selectableItems = createMemo(() => {
    const activeTab = tab();
    const current = sandbox();
    if (activeTab === 0) {
      const activeIndex = activeSandboxMode(current);
      return SANDBOX_MODES.map((mode, at) => {
        const isCurrent = activeIndex === at;
        const statusTone = at === 2 ? 'foregroundMuted' : 'success';
        return {
          id: `mode:${at}`,
          label: `${mode.label}${isCurrent ? ' (active)' : ''}`,
          content: () => (
            <Text wrap="wrap">
              {mode.label}
              <Show when={isCurrent}>
                <Text color={color(statusTone)}>{' (active)'}</Text>
              </Show>
            </Text>
          ),
          numbered: false,
        };
      });
    }
    if (activeTab === 2) {
      return ['Allow unsandboxed fallback', 'Strict sandbox mode'].map((label, at) => {
        const isCurrent = current.allowUnsandboxedCommands === (at === 0);
        const statusTone = at === 0 ? 'warning' : 'success';
        return {
          id: `override:${at}`,
          label: `${label}${isCurrent ? ' (active)' : ''}`,
          content: () => (
            <Text wrap="wrap">
              {label}
              <Show when={isCurrent}>
                <Text color={color(statusTone)}>{' (active)'}</Text>
              </Show>
            </Text>
          ),
          numbered: false,
        };
      });
    }
    return [];
  });

  const configRows = createMemo<{text: string; heading?: boolean; muted?: boolean}[]>(() => {
    const current = sandbox();
    return [
      {text: 'Excluded commands', heading: true},
      ...(current.excludedCommands.length
        ? current.excludedCommands.map(value => ({text: `  • ${value}`}))
        : [{text: '  (none configured)', muted: true}]),
      {text: 'Allowed network domains', heading: true},
      ...(current.allowedDomains.length
        ? current.allowedDomains.map(value => ({text: `  • ${value}`}))
        : [{text: '  (none configured)', muted: true}]),
    ];
  });

  const dependencyLines = createMemo(() => {
    if (depStatus() === 'loading') return [{text: 'Checking sandbox dependencies…', tone: 'info' as const}];
    if (depStatus() === 'error' || !depReport())
      return [{text: 'Sandbox dependency report unavailable.', tone: 'error' as const}];
    return dependencyEntries(depReport()!);
  });

  const dependencyProblem = createMemo(() => {
    if (depStatus() === 'error') {
      return {
        title: 'Sandbox dependency check failed',
        explanation: 'Could not inspect host sandbox binaries. Open the Mode tab to adjust sandbox enforcement.',
        tone: 'error' as const,
      };
    }
    if (hasMissingDep()) {
      const missing = depReport()!
        .items.filter(item => !item.ok)
        .map(item => item.name)
        .join(', ');
      return {
        title: `Missing sandbox dependencies: ${missing}`,
        explanation:
          'Install the missing host tools listed above before enforcing strict sandboxing, or switch modes in the Mode tab.',
        tone: 'warning' as const,
      };
    }
    if (!sandbox().enabled) {
      return {
        title: 'Sandbox is disabled',
        explanation:
          'Host dependencies are checked, but OS sandboxing is currently off. Open the Mode tab to enable it.',
        tone: 'warning' as const,
      };
    }
    return undefined;
  });

  const narrow = () => size.width < 52;
  const scrollableTab = () => tab() === 1 || tab() === 3;
  const footerItems = createMemo<FooterActionItem[]>(() => {
    const busy = task.busy();
    if (optionSplit() && focus.detailFocused()) {
      return [
        {id: 'action', keys: '↑/↓', label: 'action'},
        {
          id: 'apply',
          keys: 'Enter',
          label: 'apply',
          disabled: busy || inspectorActions().length === 0,
          onTrigger: () => {
            focus.invokeAction(focus.actionCursor());
          },
        },
        {
          id: 'back',
          keys: 'Alt+←/Esc',
          label: 'back to list',
          onTrigger: () => {
            focus.focusMaster();
          },
        },
      ];
    }
    const triggerNextTab = () => {
      focus.focusMaster();
      moveTab(1);
    };
    const triggerClose = () => {
      router.close();
    };
    if (scrollableTab()) {
      return narrow()
        ? [
            {id: 'tab', keys: 'Tab', label: 'switch', disabled: busy, onTrigger: triggerNextTab},
            {id: 'scroll', keys: '↑/↓', label: 'scroll'},
            {id: 'close', keys: 'Esc', label: 'close', onTrigger: triggerClose},
          ]
        : [
            {id: 'tab', keys: 'Tab', label: 'to switch', disabled: busy, onTrigger: triggerNextTab},
            {id: 'scroll', keys: '↑/↓/PgUp/PgDn', label: 'to scroll'},
            {id: 'close', keys: 'Esc', label: 'to close', onTrigger: triggerClose},
          ];
    }
    return narrow()
      ? [
          {id: 'tab', keys: 'Tab', label: 'switch', disabled: busy, onTrigger: triggerNextTab},
          {id: 'apply', keys: 'Enter', label: 'apply', disabled: busy, onTrigger: applySelection},
          {id: 'close', keys: 'Esc', label: 'close', onTrigger: triggerClose},
        ]
      : [
          {id: 'tab', keys: 'Tab', label: 'to switch', disabled: busy, onTrigger: triggerNextTab},
          {id: 'choose', keys: '↑/↓', label: 'to choose'},
          {id: 'apply', keys: 'Enter', label: 'to apply', disabled: busy, onTrigger: applySelection},
          {id: 'close', keys: 'Esc', label: 'to close', onTrigger: triggerClose},
        ];
  });

  const sandboxSummaryRows = createMemo<StudioMetaRow[]>(() => {
    const current = sandbox();
    return [
      {
        label: 'Sandbox',
        value: current.enabled ? 'Enabled' : 'Disabled',
        tone: current.enabled ? 'success' : 'warning',
      },
      {
        label: 'Auto-allow',
        value: current.autoAllowBashIfSandboxed ? 'Enabled' : 'Disabled',
        tone: current.autoAllowBashIfSandboxed ? 'success' : 'foregroundMuted',
      },
      {
        label: 'Fallback',
        value: current.allowUnsandboxedCommands ? 'Allowed' : 'Strict',
        tone: current.allowUnsandboxedCommands ? 'warning' : 'success',
      },
      {label: 'Excluded', value: String(current.excludedCommands.length), tone: 'info'},
      {label: 'Allowed domains', value: String(current.allowedDomains.length), tone: 'info'},
    ];
  });

  const protectionMatrixRows = createMemo<StudioMetaRow[]>(() => {
    const activeTab = tab();
    const activeCursor = cursor();
    if (activeTab === 0) {
      if (activeCursor === 0) {
        return [
          {label: 'Filesystem write', value: 'Workspace + additional dirs only', tone: 'success'},
          {label: 'Protected paths', value: '.git, .cosmew, ~/.ssh, ~/.aws, keychain', tone: 'info'},
          {label: 'Network access', value: 'Loopback proxy (allowedDomains only)', tone: 'success'},
          {label: 'Prompt behavior', value: 'Auto-allow sandboxed Bash (deny/ask apply)', tone: 'success'},
        ];
      }
      if (activeCursor === 1) {
        return [
          {label: 'Filesystem write', value: 'Workspace + additional dirs only', tone: 'success'},
          {label: 'Protected paths', value: '.git, .cosmew, ~/.ssh, ~/.aws, keychain', tone: 'info'},
          {label: 'Network access', value: 'Loopback proxy (allowedDomains only)', tone: 'success'},
          {label: 'Prompt behavior', value: 'Ask before every shell command', tone: 'info'},
        ];
      }
      return [
        {label: 'Filesystem write', value: 'Unrestricted (standard OS permissions)', tone: 'warning'},
        {label: 'Protected paths', value: '.git, .cosmew, secrets (tool guards only)', tone: 'warning'},
        {label: 'Network access', value: 'Direct host network access', tone: 'warning'},
        {label: 'Prompt behavior', value: 'Ask before every shell command', tone: 'foregroundMuted'},
      ];
    }
    if (activeCursor === 0) {
      return [
        {label: 'Filesystem write', value: 'Host permissions if user approves escape', tone: 'warning'},
        {label: 'Protected paths', value: '.git, .cosmew, ~/.ssh, ~/.aws, keychain', tone: 'info'},
        {label: 'Network access', value: 'Direct host network on approved escape', tone: 'warning'},
        {label: 'Prompt behavior', value: 'Always prompt NO SANDBOX (no Always)', tone: 'warning'},
      ];
    }
    return [
      {label: 'Filesystem write', value: 'Workspace + additional dirs only', tone: 'success'},
      {label: 'Protected paths', value: '.git, .cosmew, ~/.ssh, ~/.aws, keychain', tone: 'info'},
      {label: 'Network access', value: 'Loopback proxy only (no escape)', tone: 'success'},
      {label: 'Prompt behavior', value: 'Reject dangerouslyDisableSandbox requests', tone: 'success'},
    ];
  });

  const openModeTab = () => {
    if (task.busy()) return;
    focus.focusMaster();
    setTab(0);
    setCursor(activeSandboxMode(sandbox()));
  };

  const renderDependencyList = (includeProblemCard: boolean) => (
    <Box flexDirection="column" minWidth={0}>
      <Show when={!sandbox().enabled}>
        <TextLine color={color('foregroundMuted')}>Sandbox is OFF (host dependency readiness):</TextLine>
      </Show>
      <For each={dependencyLines()}>
        {line => (
          <Text wrap="wrap" color={line.glyph ? undefined : color(line.tone)}>
            <Show when={line.glyph}>
              <Text color={color(line.tone)}>{`${line.glyph} `}</Text>
            </Show>
            {line.text}
          </Text>
        )}
      </For>
      <Show when={includeProblemCard && dependencyProblem()}>
        {problem => (
          <Box marginTop={1} flexDirection="column" minWidth={0}>
            <StudioProblemCard
              title={problem().title}
              explanation={problem().explanation}
              tone={problem().tone}
              quickFixLabel="open Mode tab"
              onQuickFix={openModeTab}
              isActive={!task.busy()}
              width={bodyWidth()}
            />
          </Box>
        )}
      </Show>
    </Box>
  );

  return (
    <DialogFrame
      width={size.width}
      ruleGlyph="─"
      header={{title: 'Sandbox'}}
      onClose={() => router.close()}
      subject={
        <>
          <StudioTabs
            tabs={studioTabs()}
            selected={SANDBOX_TABS[tab()]!}
            width={bodyWidth()}
            isActive={!task.busy()}
            showHint={totalRows() >= 18 && !narrow()}
            hint="Tab/Shift+Tab switch · Click any tab"
            onSelect={value => {
              if (task.busy()) return;
              const next = SANDBOX_TABS.indexOf(value);
              if (next >= 0) {
                focus.focusMaster();
                setTab(next);
                setCursor(next === 0 ? activeSandboxMode(sandbox()) : 0);
              }
            }}
          />
          <StudioOverview
            total={`Sandbox: ${sandbox().enabled ? 'Enabled' : 'Disabled'}`}
            segments={overviewSegments()}
            width={bodyWidth()}
          />
        </>
      }
      body={
        <Show
          when={scrollableTab()}
          fallback={
            <Show when={tab() === 0 || tab() === 2}>
              <MasterDetailPane
                width={Math.max(20, size.width - 2)}
                rows={totalRows()}
                minSplitWidth={88}
                masterRatio={0.48}
                masterMin={42}
                arrowFocus={false}
                focus={focus}
                actions={inspectorActions()}
                master={masterWidth => (
                  <OptionList
                    width={masterWidth}
                    cursor={cursor()}
                    onCursorChange={setCursor}
                    isActive={!task.busy() && !focus.detailFocused()}
                    items={selectableItems()}
                  />
                )}
                detail={detailWidth => {
                  const mode = SANDBOX_MODES[cursor()];
                  const cardWidth = Math.max(16, detailWidth - 2);
                  const spacious = totalRows() >= 30;
                  const sectionGap = spacious ? 1 : 0;
                  const summary =
                    tab() === 0
                      ? cursor() === 0
                        ? 'Runs Bash inside OS sandbox and automatically allows sandboxed commands without prompting (explicit deny/ask rules still apply).'
                        : cursor() === 1
                          ? 'Runs Bash inside OS sandbox for filesystem & network isolation while keeping regular confirmation prompts.'
                          : 'Disables OS sandboxing; every shell command falls back to standard permission prompts.'
                      : cursor() === 0
                        ? 'Permits commands explicitly marked as dangerouslyDisableSandbox after user approval.'
                        : 'Blocks any command attempting to bypass the sandbox.';
                  return (
                    <Box flexDirection="column" width={detailWidth} minWidth={0}>
                      <Text bold color={color('accent')} wrap="truncate-end">
                        {tab() === 0
                          ? (mode?.label ?? 'Sandbox Mode')
                          : cursor() === 0
                            ? 'Unsandboxed fallback'
                            : 'Strict sandbox mode'}
                      </Text>
                      <StudioSection title="Protection matrix" width={detailWidth} divider marginTop={sectionGap}>
                        <StudioMetaGrid width={detailWidth} rows={protectionMatrixRows()} />
                      </StudioSection>
                      <StudioSection title="How it works" width={detailWidth} marginTop={sectionGap}>
                        <For each={wrapText(summary, cardWidth)}>{line => <TextLine>{line}</TextLine>}</For>
                        <Show when={spacious}>
                          <For
                            each={wrapText(
                              'Protected always: .git, .cosmew, ~/.ssh, ~/.aws, keychain, and private network hosts.',
                              cardWidth,
                            )}
                          >
                            {line => <TextLine color={color('foregroundMuted')}>{line}</TextLine>}
                          </For>
                        </Show>
                      </StudioSection>
                      <Show when={tab() === 0 && !sandbox().enabled}>
                        <Box marginTop={sectionGap} flexDirection="column" minWidth={0}>
                          <StudioProblemCard
                            title="Sandbox is disabled"
                            explanation={
                              spacious
                                ? 'Shell commands run without OS filesystem or network isolation until you enable a sandbox mode.'
                                : 'Runs without OS isolation until enabled.'
                            }
                            quickFixLabel="select sandboxed mode"
                            onQuickFix={() => {
                              if (!task.busy()) setCursor(0);
                            }}
                            isActive={!task.busy()}
                            width={cardWidth}
                          />
                        </Box>
                      </Show>
                      <InspectorActions
                        actions={inspectorActions()}
                        focused={focus.detailFocused()}
                        cursor={focus.actionCursor()}
                        onInvoke={idx => focus.invokeAction(idx)}
                        arrowHint={false}
                      />
                    </Box>
                  );
                }}
              />
            </Show>
          }
        >
          <DialogBody arrowKeys active={!task.busy()}>
            <Show when={tab() === 1}>
              <Show when={wideDashboard()} fallback={renderDependencyList(true)}>
                <Box flexDirection="row" columnGap={3} width="100%" minWidth={0}>
                  <Box flexDirection="column" width={leftColWidth()} minWidth={0} flexShrink={0}>
                    {renderDependencyList(false)}
                  </Box>
                  <Box
                    flexDirection="column"
                    width={rightColWidth()}
                    minWidth={0}
                    flexShrink={0}
                    borderLeft
                    borderTop={false}
                    borderRight={false}
                    borderBottom={false}
                    borderStyle="single"
                    borderColor={ui.color('dim')}
                    paddingLeft={2}
                  >
                    <Text bold color={color('accent')} wrap="truncate-end">
                      Sandbox protection guide
                    </Text>
                    <StudioSection title="Sandbox summary" width={rightContentWidth()} divider>
                      <StudioMetaGrid width={rightContentWidth()} rows={sandboxSummaryRows()} />
                    </StudioSection>
                    <Show when={dependencyProblem()}>
                      {problem => (
                        <Box marginTop={totalRows() >= 28 ? 1 : 0} flexDirection="column" minWidth={0}>
                          <StudioProblemCard
                            title={problem().title}
                            explanation={problem().explanation}
                            tone={problem().tone}
                            quickFixLabel="open Mode tab"
                            onQuickFix={openModeTab}
                            isActive={!task.busy()}
                            width={rightContentWidth()}
                          />
                        </Box>
                      )}
                    </Show>
                    <Box marginTop={totalRows() >= 28 ? 1 : 0} flexDirection="column" minWidth={0}>
                      <For
                        each={wrapText(
                          totalRows() >= 28
                            ? 'OS sandboxing uses macOS Seatbelt (sandbox-exec) or Linux bubblewrap (bwrap) to confine shell writes to the workspace and trusted directories.'
                            : 'OS sandbox confines writes (Seatbelt / bwrap).',
                          rightContentWidth(),
                        )}
                      >
                        {line => <TextLine>{line}</TextLine>}
                      </For>
                      <For
                        each={wrapText(
                          'Always protected: .git, .cosmew, ~/.ssh, ~/.aws, keychain, and private network hosts.',
                          rightContentWidth(),
                        )}
                      >
                        {line => <TextLine color={color('foregroundMuted')}>{line}</TextLine>}
                      </For>
                    </Box>
                    <Box marginTop={totalRows() >= 28 ? 1 : 0}>
                      <PillBar
                        isActive={!task.busy()}
                        items={[
                          {
                            id: 'open-mode',
                            label: 'Open Mode tab',
                            tone: 'accent',
                            onTrigger: openModeTab,
                          },
                        ]}
                      />
                    </Box>
                  </Box>
                </Box>
              </Show>
            </Show>
            <Show when={tab() === 3}>
              <Show
                when={wideDashboard()}
                fallback={
                  <Box flexDirection="column" minWidth={0}>
                    <For each={configRows()}>
                      {row => (
                        <TextLine
                          color={
                            row.heading
                              ? color('markdownHeading')
                              : row.muted
                                ? color('foregroundMuted')
                                : color('syntaxFunction')
                          }
                        >
                          {row.text}
                        </TextLine>
                      )}
                    </For>
                  </Box>
                }
              >
                <Box flexDirection="row" columnGap={3} width="100%" minWidth={0}>
                  <Box flexDirection="column" width={leftColWidth()} minWidth={0} flexShrink={0}>
                    <StudioSection title="Excluded commands" width={leftColWidth()} divider tone="info">
                      <Show
                        when={sandbox().excludedCommands.length > 0}
                        fallback={<TextLine color={color('foregroundMuted')}>{'  (none configured)'}</TextLine>}
                      >
                        <For each={sandbox().excludedCommands}>
                          {value => <TextLine color={color('syntaxFunction')}>{`  • ${value}`}</TextLine>}
                        </For>
                      </Show>
                    </StudioSection>
                    <StudioSection title="Current sandbox status" width={leftColWidth()} divider marginTop={1}>
                      <TextLine color={sandbox().enabled ? color('success') : color('foregroundMuted')}>
                        {`  • Sandbox: ${sandbox().enabled ? 'Enabled' : 'Disabled'}`}
                      </TextLine>
                      <TextLine color={color('foregroundMuted')}>
                        {`  • Auto-allow: ${sandbox().autoAllowBashIfSandboxed ? 'Enabled' : 'Disabled'}`}
                      </TextLine>
                      <TextLine color={color('foregroundMuted')}>
                        {`  • Allow unsandboxed fallback: ${sandbox().allowUnsandboxedCommands ? 'Enabled' : 'Disabled'}`}
                      </TextLine>
                    </StudioSection>
                  </Box>
                  <Box
                    flexDirection="column"
                    width={rightColWidth()}
                    minWidth={0}
                    flexShrink={0}
                    borderLeft
                    borderTop={false}
                    borderRight={false}
                    borderBottom={false}
                    borderStyle="single"
                    borderColor={ui.color('dim')}
                    paddingLeft={2}
                  >
                    <StudioSection title="Allowed network domains" width={rightContentWidth()} divider tone="info">
                      <Show
                        when={sandbox().allowedDomains.length > 0}
                        fallback={<TextLine color={color('foregroundMuted')}>{'  (none configured)'}</TextLine>}
                      >
                        <For each={sandbox().allowedDomains}>
                          {value => <TextLine color={color('syntaxFunction')}>{`  • ${value}`}</TextLine>}
                        </For>
                      </Show>
                    </StudioSection>
                    <StudioSection title="Policy summary" width={rightContentWidth()} divider marginTop={1}>
                      <StudioMetaGrid width={rightContentWidth()} rows={sandboxSummaryRows()} />
                    </StudioSection>
                    <StudioSection title="Network policy" width={rightContentWidth()} marginTop={1}>
                      <For
                        each={wrapText(
                          'Allowed domains route through the Cosmew loopback proxy; localhost direct; private IPs blocked.',
                          rightContentWidth(),
                        )}
                      >
                        {line => <TextLine color={color('foregroundMuted')}>{line}</TextLine>}
                      </For>
                    </StudioSection>
                  </Box>
                </Box>
              </Show>
            </Show>
          </DialogBody>
        </Show>
      }
      footer={
        <>
          {error() ? <TextLine color={color('error')}>{error()}</TextLine> : null}
          <ClickableFooterBar items={footerItems()} />
        </>
      }
    />
  );
}
