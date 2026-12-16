/** @jsxImportSource @opentui/solid */
import {createMemo, For, Match, Switch} from 'solid-js';
import type {MouseEvent} from '@opentui/core';
import {fitShortcutWidths, modeParts} from '../../status/logic';
import {compactUsage} from '../../usage/logic';
import {useInputEnabled} from '../../../contexts/input-scope';
import {useTheme} from '../../../contexts/theme';
import {useUiLanguage, useTranslateText} from '../../../contexts/ui-language';
import {Box, Text} from '../../../ui/primitives/primitives';
import {KeyHint} from '../../../ui/input/key-hint';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {NoticeLine} from '../../../ui/feedback/notices';
import {computeStatusParts, fieldAction, isPrimaryClick, partsEqual} from './helpers';
import {ShortcutList} from './shortcuts';
import type {ComposerFooterAction, ComposerFooterProps, StatusPart} from './types';

export function ComposerFooter(props: ComposerFooterProps) {
  const ui = useUiTheme();
  const theme = useTheme();
  const {language} = useUiLanguage();
  const tr = useTranslateText();
  const enabled = useInputEnabled(() => props.isActive !== false);
  const triggerAction = (event: MouseEvent, action: ComposerFooterAction | undefined) => {
    if (!action || !props.onAction || !enabled() || !isPrimaryClick(event)) return;
    event.stopPropagation();
    props.onAction(action);
  };
  const inset = createMemo(() => (props.width <= 2 || (props.busy && props.width < 36) ? 0 : 2));
  const contentWidth = createMemo(() => Math.max(1, props.width - 2));
  const mode = createMemo(() => props.mode);
  const model = createMemo(() => props.model);
  const effort = createMemo(() => props.effort);
  const fastMode = createMemo(() => !!props.fastMode);
  const hasContext = createMemo(() => Boolean(props.context));
  const usedTokens = createMemo(() => props.context?.usedTokens);
  const modelLimitTokens = createMemo(() => props.context?.modelLimitTokens ?? null);
  const compactRemaining = createMemo(() => props.remaining ?? props.context?.remainingUntilAutoCompact ?? null);
  const goalLabel = createMemo(() => props.goalChip?.label);
  const goalActive = createMemo(() => Boolean(props.goalChip?.active));
  const displayMode = createMemo(() => props.displayMode);
  const hasAction = createMemo(() => Boolean(props.onAction));
  const usage = createMemo(() => {
    const used = usedTokens();
    return compactUsage(
      hasContext() && used !== undefined ? {usedTokens: used, modelLimitTokens: modelLimitTokens()} : undefined,
      props.costUSD,
    );
  });
  const contextOnly = createMemo(() => {
    const used = usedTokens();
    return compactUsage(
      hasContext() && used !== undefined ? {usedTokens: used, modelLimitTokens: modelLimitTokens()} : undefined,
      null,
    );
  });
  const tokensOnly = createMemo(() => {
    const used = usedTokens();
    return hasContext() && used !== undefined ? compactUsage({usedTokens: used, modelLimitTokens: null}, null) : '';
  });
  const agents = createMemo(() => props.agents);
  const shells = createMemo(() => props.shells);
  const modeInfo = createMemo(() => modeParts(mode(), language()));
  const labelColor = createMemo(() =>
    mode() === 'bypassPermissions'
      ? ui.color('bypass')
      : mode() === 'plan'
        ? ui.color('planMode')
        : mode() === 'acceptEdits'
          ? theme.color('warning')
          : ui.color('dim'),
  );
  const parts = createMemo<StatusPart[]>(
    () =>
      computeStatusParts({
        width: props.width,
        inset: inset(),
        contentWidth: contentWidth(),
        mode: mode(),
        modeLabel: modeInfo().label,
        modeHint: modeInfo().hint,
        labelColor: labelColor(),
        language: language(),
        tr,
        busy: props.busy,
        interruptKey: props.interruptKey,
        hasContext: hasContext(),
        compactRemaining: compactRemaining(),
        modelId: model(),
        showHelp: props.showHelp,
        usage: usage(),
        contextOnly: contextOnly(),
        tokensOnly: tokensOnly(),
        bash: props.bash,
        transcriptHint: props.transcriptHint,
        agents: agents(),
        shells: shells(),
        effort: effort(),
        fastMode: fastMode(),
        goalLabel: goalLabel(),
        goalActive: goalActive(),
        displayMode: displayMode(),
        colors: {
          warning: theme.color('warning'),
          bashMode: ui.color('bashMode'),
          thinking: ui.color('thinking'),
          command: ui.color('command'),
          dim: ui.color('dim'),
        },
      }),
    [],
    {equals: partsEqual},
  );

  const handleStatusClick = (event: MouseEvent) => {
    if (!props.onAction || !enabled() || !isPrimaryClick(event)) return;
    const target = event.currentTarget ?? event.target;
    const col = event.x - (target?.x ?? inset());
    const limit = Math.max(1, props.width - inset());
    if (col < 0 || col >= limit) return;
    const hit = parts().find(part => col >= part.start && col < part.end);
    const action = hit ? fieldAction(hit.field) : undefined;
    if (!action) return;
    event.stopPropagation();
    props.onAction(action);
  };

  // Dòng trạng thái bắt click bằng một thẻ Text duy nhất giữ nhánh streaming nóng chỉ tốn tổng cộng hai nút Yoga.
  const statusLine = () => (
    <Box width={props.width} height={1} paddingLeft={inset()} flexShrink={0} minWidth={0}>
      <Text
        color={ui.color('dim')}
        minWidth={0}
        wrap="truncate-end"
        onMouseDown={hasAction() ? handleStatusClick : undefined}
      >
        <For each={parts()}>
          {(part, index) => (
            <Text>
              {index() ? ' · ' : ''}
              {part.key ? <KeyHint keys={part.key} label={part.label} /> : <Text color={part.color}>{part.label}</Text>}
            </Text>
          )}
        </For>
      </Text>
    </Box>
  );

  return (
    <Switch fallback={statusLine()}>
      <Match when={props.exitKey}>
        {key => (
          <Box paddingLeft={props.width >= 20 ? 2 : 0} width={props.width} flexShrink={0} minWidth={0}>
            <Text wrap="truncate-end" minWidth={0}>
              <KeyHint
                keys={props.width < 24 ? `${tr('Press', 'Nhấn')} ${key().replace('+', '-')}` : key()}
                label={props.width < 24 ? tr('again', 'lần nữa') : tr('again to exit', 'lần nữa để thoát')}
                essential
              />
            </Text>
          </Box>
        )}
      </Match>
      <Match when={props.shortcuts}>
        {columns => {
          const widths = createMemo(() => fitShortcutWidths(columns(), contentWidth()));
          return props.width >= 96 ? (
            <Box width={props.width} paddingLeft={2}>
              <For each={columns()}>
                {(column, index) => (
                  <Box
                    width={widths()[index()]}
                    paddingRight={index() < columns().length - 1 ? 2 : 0}
                    flexDirection="column"
                    minWidth={0}
                  >
                    <For each={column}>
                      {label => (
                        <Text color={ui.color('dim')} wrap="wrap">
                          {label}
                        </Text>
                      )}
                    </For>
                  </Box>
                )}
              </For>
            </Box>
          ) : (
            <ShortcutList columns={columns()} width={props.width} />
          );
        }}
      </Match>
      <Match when={props.message}>
        {message => {
          const pad = () => (props.width >= 4 ? 2 : 0);
          return (
            <Box flexDirection="column" width={props.width} minWidth={0}>
              <Box paddingLeft={pad()} width={props.width} minWidth={0}>
                <NoticeLine width={Math.max(1, props.width - pad())} text={message()} />
              </Box>
              {statusLine()}
            </Box>
          );
        }}
      </Match>
      <Match when={compactRemaining() != null && !hasContext()}>
        <Box
          width={props.width}
          paddingLeft={props.width >= 4 ? 2 : 0}
          justifyContent="flex-end"
          minWidth={0}
          onMouseDown={event => triggerAction(event, 'compact')}
        >
          <Text
            color={ui.color('dim')}
            wrap={props.width < 20 ? 'truncate-end' : 'wrap'}
            minWidth={0}
          >{`${tr('Context left until auto-compact', 'Ngữ cảnh còn lại trước khi tự nén')}: ${compactRemaining()}%`}</Text>
        </Box>
      </Match>
    </Switch>
  );
}
