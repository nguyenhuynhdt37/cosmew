import {spawn} from 'node:child_process';
import {FutrynError} from '@cosmew/contracts';

export async function openExternalURL(url: string): Promise<void> {
  const executable =
    process.platform === 'darwin' ? '/usr/bin/open' : process.platform === 'win32' ? 'rundll32.exe' : 'xdg-open';
  const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(executable, args, {stdio: 'ignore', shell: false});
    child.once('error', reject);
    child.once('exit', code => (code === 0 ? resolve() : reject(new FutrynError('TRANSPORT'))));
  });
}
