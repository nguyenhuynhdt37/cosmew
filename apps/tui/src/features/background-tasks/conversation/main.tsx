/** @jsxImportSource @opentui/solid */
import {useTheme} from '../../../contexts/theme';
import {Box} from '../../../ui/primitives/primitives';
import {AgentConversationBody, AgentConversationFooter, AgentConversationHeader} from './message-views';
import type {AgentConversationProps} from './types';
import {useAgentConversation} from './use-conversation';

/** Full-height child conversation, rendered with consistent transcript styling and keymap. */
export function AgentConversation(props: AgentConversationProps) {
  const theme = useTheme();
  const state = useAgentConversation(props);

  return (
    <Box
      width={props.width}
      height={state.height()}
      backgroundColor={theme.color('background')}
      flexDirection="column"
      minWidth={0}
      overflow="hidden"
    >
      <AgentConversationHeader state={state} />
      <AgentConversationBody state={state} />
      <AgentConversationFooter state={state} />
    </Box>
  );
}
