import {z} from 'zod';
import {userQuestionSchema, type ToolDescriptor} from '@cosmew/contracts';
import type {ToolDispatcherOptions, ToolOutput} from '../../context/types';
import type {ToolHandler} from '../types';

/**
 * `request_user_input` (ADR 0042) dựa theo `request_user_input_spec.rs` của Codex (openai/codex
 * 090be4df, đọc ngày 2026-11-17): gồm 1 đến 3 câu hỏi ngắn kèm lựa chọn có nhãn; client tự thêm
 * tuỳ chọn tự nhập "Other"; kết quả trả về dạng `{"answers": {id: {"answers": [...]}}}`. Tiếp nhận từ
 * `question.ts` của OpenCode: `multiple`, và hộp thoại bị đóng là một câu trả lời ("The user dismissed this
 * question"), không phải lỗi. Câu trả lời chỉ là văn bản cho model, tuyệt đối không cấp quyền.
 */
export const questionInput = z.strictObject({
  questions: z.array(userQuestionSchema).min(1).max(3),
});

export const questionDescriptor: ToolDescriptor = {
  name: 'request_user_input',
  capability: 'user.input',
  description:
    'Ask 1-3 clarifying questions with recommended options after inspecting code (never permissions; text only).',
  inputSchema: {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: {type: 'string', description: 'snake_case.'},
            header: {type: 'string', description: '<=24 chars.'},
            question: {type: 'string'},
            options: {
              type: 'array',
              description: '2-3 items; "(Recommended)" first; no "Other".',
              items: {
                type: 'object',
                properties: {
                  label: {type: 'string'},
                  description: {type: 'string'},
                },
                required: ['label', 'description'],
                additionalProperties: false,
              },
            },
            multiple: {type: 'boolean'},
          },
          required: ['id', 'header', 'question', 'options'],
          additionalProperties: false,
        },
      },
    },
    required: ['questions'],
    additionalProperties: false,
  },
  parallel: false,
};

const refuse = (content: string): ToolOutput => ({status: 'error', code: 'INVALID_INPUT', content});

export function questionHandler(options: ToolDispatcherOptions): ToolHandler {
  return {
    descriptor: questionDescriptor,
    available: () => !!options.agentState?.askUser && options.agentState.canAskUser?.() !== false,
    prepare(args) {
      const parsed = questionInput.safeParse(args);
      if (!parsed.success)
        return refuse(
          'Expected {questions: [{id (snake_case), header (<= 24 chars), question, options: [{label, description}], multiple?}]} with 1-3 questions.',
        );
      const ids = parsed.data.questions.map(q => q.id);
      if (new Set(ids).size !== ids.length) return refuse('Question ids must be unique.');
      if (parsed.data.questions.some(q => q.options.some(o => /^other\b/i.test(o.label))))
        return refuse('Do not include an "Other" option; the client adds a free-form answer automatically.');
      return {
        kind: 'question',
        execute: async signal => {
          const outcome = await options.agentState!.askUser!(parsed.data.questions, signal);
          signal?.throwIfAborted();
          if (outcome.kind === 'unavailable')
            return {
              status: 'error',
              code: 'UNAVAILABLE',
              content: `request_user_input is unavailable: ${outcome.reason}`,
            };
          if (outcome.kind === 'dismissed')
            return {
              status: 'ok',
              content: 'The user dismissed this question. Continue with your best judgement and say what you assumed.',
            };
          return {status: 'ok', content: JSON.stringify({answers: outcome.answers})};
        },
      };
    },
  };
}
