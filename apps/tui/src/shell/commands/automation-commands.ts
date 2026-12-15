import {
  formatDurationMs,
  parseBatchCommand,
  parseGoalCommand,
  parseLoopCommand,
  parseScheduleCommand,
} from '@cosmew/contracts';
import {callClient} from '../../platform/client-call';
import type {CommandAction, CommandHost} from './types';

export const goalCommand: CommandAction = async ({host, args}) => {
  const {client} = host;
  const parsedGoal = parseGoalCommand(args);
  const objective = (value: string) => `${value.slice(0, 80)}${value.length > 80 ? '…' : ''}`;
  switch (parsedGoal.action) {
    case 'error':
      host.notice(parsedGoal.message);
      break;
    case 'status': {
      const current = client.goal?.() ?? null;
      host.notice(
        current
          ? `Goal (${current.status} · turn ${current.turnsCompleted}/${current.maxTurns} · ${formatDurationMs(current.elapsedMs)}): ${objective(current.objective)}${current.stopReason ? ` · ${current.stopReason}` : ''}`
          : 'No active goal. Usage: /goal [--max-turns N] [--max-cost USD] [--max-time 30m] <objective>',
      );
      break;
    }
    case 'pause': {
      const paused = await callClient(client, 'pauseGoal', 'Paused by user.');
      host.notice(
        paused
          ? `Goal paused at turn ${paused.turnsCompleted}/${paused.maxTurns}. Run /goal resume to continue.`
          : 'No active goal to pause.',
      );
      break;
    }
    case 'clear': {
      const cleared = await callClient(client, 'clearGoal');
      host.notice(cleared ? 'Goal cleared.' : 'No active goal to clear.');
      break;
    }
    case 'resume': {
      if (host.busy()) {
        host.notice('Wait for the active turn or press Esc before resuming a goal.');
        break;
      }
      const resumed = await callClient(client, 'resumeGoal');
      host.notice(`Resumed goal (turn ${resumed.turnsCompleted}/${resumed.maxTurns}): ${objective(resumed.objective)}`);
      break;
    }
    case 'start': {
      if (host.busy()) {
        host.notice('Wait for the active turn or pause the current goal before starting a new goal.');
        break;
      }
      const started = await callClient(client, 'startGoal', parsedGoal.spec);
      host.notice(
        `Started goal (max ${started.maxTurns} turns, ${formatDurationMs(started.maxDurationMs)}): ${objective(started.objective)}`,
      );
      break;
    }
  }
};

export async function runScheduledCommand(host: CommandHost, handler: string, args: string): Promise<void> {
  const {client} = host;
  const parsedAuto = handler === 'loop' ? parseLoopCommand(args) : parseScheduleCommand(args);
  if (parsedAuto.action === 'error') {
    host.notice(parsedAuto.message);
    return;
  }
  if (parsedAuto.action === 'list') {
    const jobs = client.scheduledJobs();
    const active = jobs.filter(j => j.status === 'active' || j.status === 'running');
    if (active.length === 0) {
      host.notice(
        handler === 'loop'
          ? 'No active /loop jobs. Usage: /loop [interval] [--max N] [--until "text"] <prompt>'
          : 'No active /schedule jobs. Usage: /schedule every <interval> <prompt> · /schedule in <delay> <prompt>',
      );
    } else {
      host.notice(
        active
          .map(
            j =>
              `${j.id} (${j.kind}, every ${formatDurationMs(j.intervalMs)}, ${j.completedIterations}/${j.maxIterations}, ${j.status}): ${j.prompt.slice(0, 48)}`,
          )
          .join(' | '),
      );
    }
    return;
  }
  if (parsedAuto.action === 'stop') {
    const stopped = await callClient(client, 'stopScheduledJob', parsedAuto.target);
    host.notice(
      stopped.length
        ? `Stopped ${stopped.length} scheduled job${stopped.length === 1 ? '' : 's'}: ${stopped.map(j => j.id).join(', ')}.`
        : `No active scheduled job matching "${parsedAuto.target}".`,
    );
    return;
  }
  const job = await callClient(client, 'startScheduledJob', parsedAuto.spec);
  host.notice(
    `Started ${job.id} (${job.oneShot ? `in ${formatDurationMs(job.intervalMs)}` : `every ${formatDurationMs(job.intervalMs)}, max ${job.maxIterations}`}). Stop with /${job.kind} stop ${job.id}.`,
  );
}

export const batchCommand: CommandAction = async ({host, args}) => {
  const parsedBatch = parseBatchCommand(args);
  if (!parsedBatch.ok) {
    host.notice(parsedBatch.message);
    return;
  }
  await host.beforeWork?.();
  host.notice(
    `Running /batch with ${parsedBatch.request.items.length} task${parsedBatch.request.items.length === 1 ? '' : 's'}${parsedBatch.request.isolation ? ` (${parsedBatch.request.isolation})` : ''}…`,
  );
  const result = await host.client.runBatch(parsedBatch.request, {signal: host.signal});
  host.notice(result.summary);
};
