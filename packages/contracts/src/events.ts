import type {ErrorCode} from './errors';
import type {GoalEvent} from './goals';
import type {CONTRACT_VERSION, ModelEvent} from './models';
import type {PermissionPromptRequest} from './permissions';
import type {PendingQuestion} from './tools';

export {CosmewError, FutrynError, HannesError, ProviderBillingError, type ErrorCode} from './errors';

/** Observer notifications, not durable execution envelopes or permission grants. */
export type InteractionEvent =
  {type: 'permission.requested'; request: PermissionPromptRequest} | {type: 'question.asked'; request: PendingQuestion};

/** One JSON object per line from `cosmew exec --json`; seq orders the entire run. */
export type HeadlessEvent = {
  contractVersion:
    | '1.85'
    | '1.86'
    | '1.87'
    | '1.88'
    | '1.89'
    | '1.90'
    | '1.91'
    | '1.92'
    | '1.93'
    | '1.94'
    | '1.95'
    | '1.96'
    | '1.98'
    | '1.100'
    | '1.101'
    | '1.102'
    | '1.104'
    | '1.105'
    | '1.106'
    | '1.107'
    | '1.108'
    | '1.109'
    | '1.110'
    | '1.111'
    | '1.112'
    | '1.113'
    | '1.114'
    | typeof CONTRACT_VERSION;
  seq: number;
} & (
  | ModelEvent
  | InteractionEvent
  | {type: 'turn.completed'}
  | {type: 'goal'; event: GoalEvent}
  | {type: 'turn.failed'; error: {code: ErrorCode; message: string}}
);
