/** @jsxImportSource @opentui/solid */
import type {CliRenderer} from '@opentui/core';
import {render, type JSX} from '@opentui/solid';
import {BYPASS_PERMISSIONS_WARNING} from '@cosmew/contracts';
import type {DisplayMode} from '@cosmew/sdk';
import type {SurfaceScreenMode} from '../contexts/display-mode';
import type {SolidAppSlots} from '../shell/shell';
import type {ThemeEngine} from '../theme/engine';
import {queryTerminalBackground} from '../theme/terminal-background';
import type {FutrynTuiOptions} from '../types';
import {Box} from '../ui/primitives/primitives';
import {TextLine} from '../ui/primitives/text-line';
import type {TerminalInput} from './input/terminal-exit';
import {suspendProcess, type RuntimeStdoutStream} from './solid-runtime-terminal';

export interface SolidRuntimeOptions extends FutrynTuiOptions {
  initialCommand?: string;
  stdin?: TerminalInput;
  signal?: AbortSignal;
  stdout?: RuntimeStdoutStream;
  stderr?: NodeJS.WritableStream;
  slots?: SolidAppSlots;
}

/** Ngăn xếp dọn dẹp tài nguyên LIFO xả hết mọi teardown đã đăng ký ngay cả khi một hàm ném lỗi. */
export class CleanupStack {
  private readonly items: (() => void)[] = [];

  push(cleanup: () => void): void {
    this.items.push(cleanup);
  }

  drain(): void {
    let firstError: unknown;
    let hasError = false;
    while (this.items.length > 0) {
      try {
        this.items.pop()!();
      } catch (error) {
        if (!hasError) {
          hasError = true;
          firstError = error;
        }
      }
    }
    if (hasError) throw firstError;
  }
}

export function buildSolidAppTree(params: {
  SolidApp: typeof import('../shell/app').SolidApp;
  options: SolidRuntimeOptions;
  engine: ThemeEngine;
  initialDisplayMode: DisplayMode;
  interactive: boolean;
  terminalNotifications: boolean;
  detachOnExit: boolean;
  stdout: RuntimeStdoutStream;
  writeTerminal: (chunk: string) => void;
  editDraft: (text: string, markdown?: boolean) => Promise<string | undefined>;
  suspend: (work: () => void | Promise<void>) => Promise<void>;
  getRenderer: () => CliRenderer | undefined;
  onSurfaceChange: (surface: SurfaceScreenMode) => void;
  onExit: () => void;
  registerShutdown: (fn: () => Promise<void>) => void;
  registerDraft: (read: () => string) => void;
}): () => JSX.Element {
  const {SolidApp, options, engine, interactive, terminalNotifications} = params;
  return () => (
    <SolidApp
      client={options.client}
      themeEngine={engine}
      displayMode={params.initialDisplayMode}
      onSurfaceChange={params.onSurfaceChange}
      initialCommand={options.initialCommand}
      detachOnExit={params.detachOnExit}
      slots={
        options.slots ??
        (!interactive
          ? {
              status: (
                <Box flexDirection="column">
                  <TextLine>Cosmew · Solid + OpenTUI</TextLine>
                  <TextLine>Non-TTY preview · workspace access and interactive input are disabled.</TextLine>
                  {options.client.permissionMode() === 'bypassPermissions' ? (
                    <TextLine>{BYPASS_PERMISSIONS_WARNING}</TextLine>
                  ) : null}
                  {options.initialCommand ? (
                    <TextLine>Initial command skipped: the interactive command requires a TTY.</TextLine>
                  ) : null}
                </Box>
              ),
            }
          : undefined)
      }
      onExit={params.onExit}
      setTerminalTitle={
        terminalNotifications
          ? title => {
              try {
                params.getRenderer()?.setTerminalTitle(title);
              } catch {}
            }
          : undefined
      }
      writeTranscript={text => {
        params.stdout.write(text);
      }}
      writeTerminal={interactive ? sequence => params.writeTerminal(sequence) : undefined}
      onEditPlan={text => params.editDraft(text, true)}
      suspend={params.suspend}
      registerShutdown={params.registerShutdown}
      // Giữ màn hình chào rỗi không vẽ khung hình; hoạt ảnh trực tiếp chỉ dành cho spinner của turn đang chạy.
      animateMascot={false}
      registerDraft={params.registerDraft}
      onSuspend={suspendProcess}
      initialUpdateCheck={options.initialUpdateCheck}
      checkForUpdate={options.checkForUpdate}
      runUpdate={options.runUpdate}
    />
  );
}

export async function renderNonTtyPreview(params: {
  tree: () => JSX.Element;
  options: SolidRuntimeOptions;
  stdout: RuntimeStdoutStream;
  testing: typeof import('@opentui/core/testing') | undefined;
  setRenderer: (renderer: CliRenderer) => void;
}): Promise<void> {
  const {createTestRenderer} = params.testing ?? (await import('@opentui/core/testing'));
  const view = await createTestRenderer({
    width: params.options.cols ?? params.stdout.columns ?? 80,
    height: params.options.rows ?? 40,
    exitOnCtrlC: false,
    consoleMode: 'disabled',
  });
  params.setRenderer(view.renderer);
  await render(params.tree, view.renderer);
  await view.flush();
  params.stdout.write(
    view
      .captureCharFrame()
      .split('\n')
      .map(line => line.trimEnd())
      .join('\n')
      .trimEnd() + '\n',
  );
}

export async function probeTerminalBackground(params: {
  earlyBackground: ReturnType<typeof queryTerminalBackground> | undefined;
  runtime: boolean;
  hasRenderer: boolean;
  stdin: TerminalInput;
  stdout: RuntimeStdoutStream;
  engine: ThemeEngine;
}): Promise<Awaited<ReturnType<typeof queryTerminalBackground>>> {
  const background = await params.earlyBackground;
  if (background) params.engine.applyTerminalBackground(background);
  if (!params.runtime && !params.hasRenderer) {
    params.engine.applyTerminalBackground(await queryTerminalBackground({stdin: params.stdin, stdout: params.stdout}));
  }
  return background;
}
