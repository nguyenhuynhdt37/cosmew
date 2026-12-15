import type {BackgroundTask, CosmewClient, UiLanguage} from '@cosmew/sdk';

export type VisibleTask = BackgroundTask & {
  foreground?: boolean;
  waitingForPermission?: boolean;
  interrupted?: boolean;
};

export function taskStatusLabel(task: VisibleTask): string {
  if (task.interrupted) return 'interrupted';
  if (task.status === 'running' && task.waitingForPermission) return 'waiting for permission';
  return task.status;
}

/** UI projection only. Foreground children stay foreground and retain their SDK stop path. */
export function sessionTasks(client: CosmewClient, {runningOnly = false} = {}): VisibleTask[] {
  if (!client.toolsEnabled()) return [];
  const background = client.backgroundTasks().filter(task => !runningOnly || task.status === 'running');
  const backgroundIds = new Set(background.map(task => task.id));
  const foreground: VisibleTask[] = client
    .subagents()
    .filter(agent => (!runningOnly || agent.status === 'running') && !backgroundIds.has(agent.id))
    .map(agent => ({
      id: agent.id,
      kind: 'agent',
      foreground: !agent.background,
      description: agent.description,
      status:
        agent.status === 'completed'
          ? 'done'
          : agent.status === 'failed'
            ? 'failed'
            : agent.status === 'running'
              ? 'running'
              : 'stopped',
      startedAt: agent.createdAt,
      outputTail: runningOnly
        ? ''
        : (agent.summary || agent.steps.map(step => step.text ?? step.output ?? '').join('\n')).slice(-8192),
    }));
  if (runningOnly) return [...background, ...foreground];
  const waiting = new Set(
    client
      .listPendingPermissions()
      .map(request => request.subagent?.agentId)
      .filter(Boolean),
  );
  return [...background, ...foreground].map(task => ({
    ...task,
    ...(task.kind === 'agent' && task.status === 'running' && waiting.has(task.id) ? {waitingForPermission: true} : {}),
    ...(task.kind === 'agent' && client.inspectSubagent(task.id)?.status === 'interrupted' ? {interrupted: true} : {}),
  }));
}

/** `server`: a shell task that looks like a long-running dev server or watcher. */
export type TaskCategory = 'agent' | 'shell' | 'server';
export type TaskSection = 'agents' | 'shell';

const SERVER_COMMAND =
  /\b(?:dev|serve|server|start|watch|preview|storybook|vite|next|nuxt|astro|webpack-dev-server|uvicorn|gunicorn|flask\s+run|rails\s+s(?:erver)?|artisan\s+serve|http\.server|live-server|nodemon|ts-node-dev)\b/i;
const LOCAL_URL = /\b(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|\[::\]):(\d{2,5})(\/[^\s'")\]]*)?/gi;
const LISTENING_PORT =
  /\b(?:listening|running|started|serving|ready|available)\b[^\n]{0,60}?\b(?:port|on|at)\s*:?\s*(\d{2,5})\b/gi;

export interface ServerEndpoint {
  port: number;
  /** `http://localhost:PORT[/path]`; loopback aliases (0.0.0.0, [::]) are normalized. */
  url: string;
}

/** Last local address or listening port printed in a task's output tail, if any. */
export function detectServerEndpoint(outputTail: string): ServerEndpoint | undefined {
  if (!outputTail) return undefined;
  let best: {index: number; endpoint: ServerEndpoint} | undefined;
  for (const match of outputTail.matchAll(LOCAL_URL)) {
    const port = Number(match[1]);
    if (!(port > 0 && port <= 65535)) continue;
    const path = match[2] && match[2] !== '/' ? match[2] : '';
    best = {index: match.index ?? 0, endpoint: {port, url: `http://localhost:${port}${path}`}};
  }
  for (const match of outputTail.matchAll(LISTENING_PORT)) {
    const port = Number(match[1]);
    if (!(port > 0 && port <= 65535) || (best && (match.index ?? 0) < best.index)) continue;
    best = {index: match.index ?? 0, endpoint: {port, url: `http://localhost:${port}`}};
  }
  return best?.endpoint;
}

export function taskCategory(task: Pick<VisibleTask, 'kind' | 'status' | 'description' | 'outputTail'>): TaskCategory {
  if (task.kind === 'agent') return 'agent';
  if (task.status !== 'running') return 'shell';
  return detectServerEndpoint(task.outputTail) || SERVER_COMMAND.test(task.description) ? 'server' : 'shell';
}

export function taskSection(task: Pick<VisibleTask, 'kind'>): TaskSection {
  return task.kind === 'agent' ? 'agents' : 'shell';
}

const ICONS: Record<TaskCategory, string> = {agent: '◆', shell: '$', server: '⇄'};
const LABELS: Record<TaskCategory, string> = {agent: 'Agent', shell: 'Shell', server: 'Dev server'};
export const taskIcon = (task: Parameters<typeof taskCategory>[0]): string => ICONS[taskCategory(task)];
export const taskKindLabel = (task: Parameters<typeof taskCategory>[0]): string => LABELS[taskCategory(task)];

/** Agents first, shell tasks after; recency inside each section is the input order. */
export function sortTasksBySection<T extends Pick<VisibleTask, 'kind'>>(tasks: readonly T[]): T[] {
  return [...tasks.filter(task => task.kind === 'agent'), ...tasks.filter(task => task.kind !== 'agent')];
}

export interface TaskBreakdown {
  agents: number;
  shells: number;
  servers: number;
  total: number;
}

export function taskBreakdown(tasks: readonly Parameters<typeof taskCategory>[0][]): TaskBreakdown {
  const result = {agents: 0, shells: 0, servers: 0, total: tasks.length};
  for (const task of tasks) {
    const category = taskCategory(task);
    if (category === 'agent') result.agents++;
    else if (category === 'server') result.servers++;
    else result.shells++;
  }
  return result;
}

/** `2 agents · 1 shell · 1 dev server`; empty categories are omitted. */
export function formatTaskBreakdown(
  breakdown: Pick<TaskBreakdown, 'agents' | 'shells' | 'servers'>,
  language: UiLanguage = 'en',
): string {
  const parts: string[] = [];
  const {agents, shells, servers} = breakdown;
  if (agents) parts.push(`${agents} ${language === 'vi' ? 'tác nhân' : agents === 1 ? 'agent' : 'agents'}`);
  if (shells) parts.push(`${shells} ${language === 'vi' ? 'lệnh shell' : shells === 1 ? 'shell' : 'shells'}`);
  if (servers)
    parts.push(`${servers} ${language === 'vi' ? 'máy chủ dev' : servers === 1 ? 'dev server' : 'dev servers'}`);
  return parts.join(' · ');
}

/**
 * Label for a pinned shell row. Never includes the command: arguments stay out of the composer (they can hold
 * secrets); the task panel shows the redacted command. A detected dev server adds its port.
 */
export function taskShellLabel(task: Parameters<typeof taskCategory>[0], ordinal: number): string {
  if (taskCategory(task) !== 'server') return `Shell task ${ordinal}`;
  const endpoint = detectServerEndpoint(task.outputTail);
  return endpoint ? `Dev server ${ordinal} · :${endpoint.port}` : `Dev server ${ordinal}`;
}
