/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {renderToString} from '../session-view';
import {SolidApp} from '../../shell/app';
import {Transcript} from '../../features/transcript/main';
import {LiveDialog} from '../../ui/dialog/dialog-layout';
import {PermissionRequestDialog} from '../../features/permissions/main';
import {Plan} from '../../features/plan/main';
import {messagesToTranscript} from '../../features/transcript/model';
import {createClientFixture} from '../client-fixture';
import {ThemeEngine} from '../../theme/engine';

for (const width of [80, 36])
  test(`Solid composed golden ${width} columns`, async () => {
    const {client} = createClientFixture();
    const themeEngine = new ThemeEngine({env: {NO_COLOR: '1'}, systemDarkPreference: true});
    const tree = () => (
      <SolidApp
        client={client}
        themeEngine={themeEngine}
        width={width}
        slots={{
          transcript: (
            <Transcript
              historyOffset={0}
              animate={false}
              width={width}
              items={messagesToTranscript(
                [
                  {
                    role: 'user',
                    content: 'Inspect the integration and preserve permission boundaries · Tiếng Việt 日本語',
                  },
                  {
                    role: 'assistant',
                    content:
                      '**Ready**\n\n- Checked tool policy\n- Kept legacy default\n\n```ts\nconst ready = true;\n```',
                    toolCalls: [{id: 'read-1', name: 'read', input: {path: 'note.txt'}}],
                  },
                  {role: 'tool', toolCallId: 'read-1', toolName: 'read', content: 'Safe fixture content'},
                ],
                'golden',
              )}
            />
          ),
          plan: (
            <Plan
              width={width}
              plan={{
                updatedAt: '2026-11-18T00:00:00Z',
                items: [{step: 'Verify integrated UI', status: 'in_progress'}],
                explanation: 'Integration verification',
              }}
            />
          ),
        }}
      />
    );
    const actual = (await renderToString(tree, {columns: width})) + '\n';
    const dir = join(import.meta.dir, 'golden-solid');
    const path = join(dir, `integrated-${width}.txt`);
    if (process.env.UPDATE_GOLDEN === '1') writeFileSync(path, actual);

    let expected = '';
    try {
      expected = readFileSync(path, 'utf8');
    } catch {
      /* A missing baseline fails; inspect the /tmp candidate first. */
    }
    expect(actual).toBe(expected);
  });

// Phase F: pending tool activity remains above the inline prompt at both widths.
for (const width of [80, 36])
  test(`Solid inline permission golden ${width} columns`, async () => {
    const {client} = createClientFixture();
    const themeEngine = new ThemeEngine({env: {NO_COLOR: '1'}});
    const request = client.enqueuePermissionRequest({
      capability: 'process.execute',
      action: 'exec_command',
      target: 'bun test',
      reason: 'Run tests',
      commandSandbox: 'disabled',
      decisions: ['once', 'session'],
    });
    const actual =
      (await renderToString(
        () => (
          <SolidApp
            client={client}
            themeEngine={themeEngine}
            width={width}
            slots={{
              transcript: (
                <Transcript
                  bounded
                  animate={false}
                  showSpinner={false}
                  width={width}
                  items={[
                    {
                      id: 'pending',
                      role: 'assistant',
                      content: 'Checking the workspace.',
                      streaming: true,
                      toolCalls: [{id: 'bash', name: 'exec_command', input: {cmd: 'bun test'}}],
                    },
                  ]}
                />
              ),
              composer: (
                <LiveDialog rows={24}>
                  <PermissionRequestDialog width={width} request={request} />
                </LiveDialog>
              ),
            }}
          />
        ),
        {columns: width},
      )) + '\n';
    const path = join(import.meta.dir, 'golden-solid', `permission-${width}.txt`);
    if (process.env.UPDATE_GOLDEN === '1') writeFileSync(path, actual);
    expect(actual).toBe(readFileSync(path, 'utf8'));
  });
