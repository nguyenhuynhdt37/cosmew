/** @jsxImportSource @opentui/solid */
import {Box, Text, safeText, useUiTheme} from '../../ui';
import {useTheme} from '../../contexts/theme';
import type {PlanItem} from '@cosmew/contracts';
import {
  CONTEXT_GLYPH,
  contextTokens,
  type ContextBlock,
  type ContextCellKind,
} from '../../../core/features/usage/logic';
import {PLAN_GLYPHS} from '../../../core/features/plan/logic';
export function TodoItems(props: {items: readonly PlanItem[]; width?: number}) {
  return (
    <Box width={props.width} flexDirection="column" minWidth={0}>
      {props.items.map(item => (
        <Text
          bold={item.status === 'in_progress'}
          dimColor={item.status === 'completed' || item.status === 'cancelled'}
          strikethrough={item.status === 'completed' || item.status === 'cancelled'}
        >
          {PLAN_GLYPHS[item.status]} {safeText(item.step)}
        </Text>
      ))}
    </Box>
  );
}
export function ContextBlockView({block, width}: {block: ContextBlock; width?: number}) {
  const {color} = useTheme();
  const ui = useUiTheme();
  const uiColor = ui.color;
  const muted = color('foregroundMuted');
  const legend = block.categories;
  return (
    <Box flexDirection="column" paddingLeft={5} width={width}>
      {block.rows.map((row, at) => {
        const side = at === 0 ? undefined : at === 1 ? 'header' : legend[at - 2];
        return (
          <Text wrap="truncate-end">
            {row
              .reduce<{kind: ContextCellKind; text: string}[]>((runs, kind, i) => {
                const glyph = `${CONTEXT_GLYPH[kind]}${i < row.length - 1 ? ' ' : ''}`;
                const last = runs.at(-1);
                if (last?.kind === kind) last.text += glyph;
                else runs.push({kind, text: glyph});
                return runs;
              }, [])
              .map(({kind, text}) => (
                <Text color={cellColor(kind)}>{text}</Text>
              ))}
            {side === 'header' ? <Text>{'   Estimated usage by category'}</Text> : null}
            {side && side !== 'header' ? (
              <Text>
                {'   '}
                <Text color={cellColor(side.kind)}>{CONTEXT_GLYPH[side.kind]}</Text>
                {` ${side.label}: `}
                <Text color={muted}>{`${contextTokens(side.tokens)} tokens (${side.percent}%)`}</Text>
              </Text>
            ) : null}
          </Text>
        );
      })}
      <Text> </Text>
      <Text>
        <Text bold>Context window:</Text>
        {`  ${block.limitTokens ? `${contextTokens(block.limitTokens)} tokens` : 'Not reported'}`}
      </Text>
      <Text> </Text>
      <Text>
        <Text bold>MCP tools</Text>
        <Text color={muted}> · /mcp</Text>
      </Text>
      <Text color={muted}>{block.mcpNote}</Text>
      <Text> </Text>
      <Text>
        <Text bold>Custom agents</Text>
        <Text color={muted}> · .cosmew/agents/</Text>
      </Text>
      <Text color={muted}>{`└ ${block.agents} agents`}</Text>
      <Text> </Text>
      <Text>
        <Text bold>Skills</Text>
        <Text color={muted}> · /skills</Text>
      </Text>
      <Text color={muted}>{`└ ${block.skills} skills`}</Text>
      <Text> </Text>
      <Text color={muted}>{block.note}</Text>
    </Box>
  );
  function cellColor(kind: ContextCellKind) {
    return kind === 'free' || kind === 'buffer' ? muted : kind === 'instructions' ? color('info') : uiColor('rule');
  }
}
