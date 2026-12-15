import {describe, expect, test} from 'bun:test';
import {reduceTranscript} from './state/reducer';
import {taskNotificationSummary, transcriptPlainText, type TranscriptItem} from './model';

const SUBAGENT_OK =
  '<subagent id="ag-1" status="completed" type="worker" description="Fix auth">\nAll auth tests pass.\n</subagent>';
const SUBAGENT_ERR =
  '<subagent id="ag-2" status="failed" type="reviewer" description="Check &quot;PR&quot;" error="TIMEOUT">\nTimed out after 60s.\n</subagent>';
const TASK_DONE =
  '<task-notification>\nBackground command "bun test" completed (exit code 0)\nThis background command has already exited.\n{"id":"t1"}\n</task-notification>';

describe('synthetic notification isolation in transcript logic', () => {
  test('taskNotificationSummary summarizes <subagent> (with and without error) and <task-notification>', () => {
    expect(taskNotificationSummary(SUBAGENT_OK)).toBe('Subagent worker "Fix auth" · completed');
    expect(taskNotificationSummary(SUBAGENT_ERR)).toBe('Subagent reviewer "Check "PR"" · failed (TIMEOUT)');
    expect(taskNotificationSummary(TASK_DONE)).toBe('Background command "bun test" completed (exit code 0)');
    expect(taskNotificationSummary('Please fix auth')).toBeUndefined();
    expect(taskNotificationSummary('<subagent incomplete>')).toBeUndefined();
  });

  test('transcriptPlainText renders synthetic notifications as one-line summaries without user prompt markers', () => {
    const items: TranscriptItem[] = [
      {id: 'u1', role: 'user', content: 'Run checks'},
      {id: 's1', role: 'user', content: SUBAGENT_OK},
      {id: 't1', role: 'user', content: TASK_DONE},
      {id: 'a1', role: 'assistant', content: 'Everything is green.'},
    ];
    const plain = transcriptPlainText(items);
    expect(plain).toContain('> Run checks');
    expect(plain).toContain('Subagent worker "Fix auth" · completed');
    expect(plain).toContain('Background command "bun test" completed (exit code 0)');
    expect(plain).not.toContain('> <subagent');
    expect(plain).not.toContain('> <task-notification>');
    expect(plain).not.toContain('All auth tests pass.');
    expect(plain).not.toContain('{"id":"t1"}');
  });

  test('resumed long command notifications render a bounded summary and omit the raw payload', () => {
    const command = 'bun\t  test ' + 'path/'.repeat(85);
    const notification = `<task-notification>\nBackground command "${command}" completed\n{"id":"legacy-command"}\n</task-notification>`;
    const summary = 'Background command "bun test ' + 'path/'.repeat(85);
    expect(taskNotificationSummary(notification)).toBe(summary.slice(0, 239) + '…');
    const plain = transcriptPlainText([{id: 'legacy', role: 'user', content: notification}]);
    expect(plain.trim()).toBe(summary.slice(0, 239) + '…');
  });

  test('reduceTranscript preserves synthetic notification summary across both steered and drained begin turns', () => {
    let state = reduceTranscript({items: []}, {type: 'begin', id: 'turn-1', prompt: 'Inspect repo', now: 100});
    state = reduceTranscript(state, {
      type: 'event',
      now: 200,
      event: {type: 'steered', steerId: 'steer-sub', content: SUBAGENT_OK} as never,
    });
    state = reduceTranscript(state, {type: 'finish', now: 300});
    state = reduceTranscript(state, {type: 'begin', id: 'drain-sub', prompt: SUBAGENT_ERR, now: 400});
    state = reduceTranscript(state, {type: 'finish', now: 500});

    const userItems = state.items.filter(item => item.role === 'user');
    expect(userItems.map(item => taskNotificationSummary(item.content))).toEqual([
      undefined,
      'Subagent worker "Fix auth" · completed',
      'Subagent reviewer "Check "PR"" · failed (TIMEOUT)',
    ]);
  });
});
