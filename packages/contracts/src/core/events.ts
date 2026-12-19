import type {GoalEvent} from '../automation/goals';
import type {ModelEvent} from '../models/messages';
import type {CONTRACT_VERSION} from '../models/provider';
import type {PermissionPromptRequest} from '../permissions/types';
import type {PendingQuestion} from '../tools/tools';
import type {ErrorCode} from './errors';

/** Thông báo dành cho observer, không phải gói thực thi bền vững hay sự cấp quyền. */
export type InteractionEvent =
  {type: 'permission.requested'; request: PermissionPromptRequest} | {type: 'question.asked'; request: PendingQuestion};

/** Một đối tượng JSON trên mỗi dòng từ `cosmew exec --json`; seq sắp xếp thứ tự toàn bộ lượt chạy. */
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
    | '1.115'
    | '1.116'
    | '1.117'
    | '1.118'
    | typeof CONTRACT_VERSION;
  seq: number;
} & (
  | ModelEvent
  | InteractionEvent
  | {type: 'turn.completed'}
  | {type: 'goal'; event: GoalEvent}
  | {type: 'turn.failed'; error: {code: ErrorCode; message: string}}
);
