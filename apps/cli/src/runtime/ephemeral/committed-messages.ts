import type {Message, SessionRecord} from '@cosmew/contracts';

export function committedMessages(record: SessionRecord): Message[] {
  if (record.recovery) return record.recovery.messages;
  return record.messages
    .filter(message => message.state === 'committed')
    .map(({revision: _revision, state: _state, ...message}) => message);
}
