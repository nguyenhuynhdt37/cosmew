import {sanitizeNotificationText, type DesktopNotificationEvent} from '@cosmew/contracts';

const NOTIFICATION_TIMEOUT_MS = 2000;

export async function sendOsDesktopNotification(
  event: DesktopNotificationEvent,
  options?: {
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    run?: (cmd: readonly string[]) => Promise<boolean>;
  },
): Promise<boolean> {
  const env = options?.env ?? process.env;
  if (
    env.COSMEW_DISABLE_DESKTOP_NOTIFICATIONS === '1' ||
    env.CI === 'true' ||
    env.NODE_ENV === 'test' ||
    env.BUN_ENV === 'test'
  )
    return false;

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const title = sanitizeNotificationText(event.title, 80);
    const body = sanitizeNotificationText(event.body, 180);
    const platform = options?.platform ?? process.platform;
    let command: readonly string[];
    if (platform === 'darwin') {
      command = [
        '/usr/bin/osascript',
        '-e',
        'on run argv',
        '-e',
        'display notification (item 2 of argv) with title (item 1 of argv)',
        '-e',
        'end run',
        '--',
        title,
        body,
      ];
    } else if (platform === 'linux' && (env.DISPLAY || env.WAYLAND_DISPLAY)) {
      command = ['notify-send', '--', title, body];
    } else {
      return false;
    }

    if (!options?.run) {
      const [name, ...args] = command;
      // Đường dẫn trong repository và mục PATH tương đối không được chọn tệp thực thi thông báo.
      const executable = name === 'notify-send' ? Bun.which(name, {PATH: '/usr/local/bin:/usr/bin:/bin'}) : name;
      if (!executable) return false;
      const child = Bun.spawn([executable, ...args], {
        env,
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'ignore',
        timeout: NOTIFICATION_TIMEOUT_MS,
        killSignal: 'SIGKILL',
      });
      return (await child.exited) === 0;
    }

    const timeout = new Promise<boolean>(resolve => {
      timer = setTimeout(() => resolve(false), NOTIFICATION_TIMEOUT_MS);
    });
    return await Promise.race([options.run(command), timeout]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
