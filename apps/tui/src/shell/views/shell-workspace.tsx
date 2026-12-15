/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {InputScope} from '../../contexts/input-scope';
import {Notices} from '../../ui/feedback/notices';
import {Box} from '../../ui/primitives/primitives';
import type {ShellController, SolidAppSlots} from '../types';
import {FullscreenContextHeader} from './context-header';
import {ShellComposerPane} from './shell-composer-pane';
import {ShellTranscriptPane} from './shell-transcript-pane';

export interface ShellWorkspaceProps {
  controller: ShellController;
  slots?: SolidAppSlots;
  suspend?: (work: () => void | Promise<void>) => Promise<void>;
  writeTranscript?: (text: string) => void;
}

export function ShellWorkspace(props: ShellWorkspaceProps) {
  return (
    <>
      <Show when={props.controller.showContextHeader()}>
        <FullscreenContextHeader
          workspace={props.controller.status().workspace}
          sessionTitle={props.controller.status().sessionTitle ?? undefined}
          diffFiles={props.controller.shellDiff.headerDiffSummary().files}
          diffAdditions={props.controller.shellDiff.headerDiffSummary().additions}
          diffDeletions={props.controller.shellDiff.headerDiffSummary().deletions}
          diffOpen={props.controller.shellDiff.diffOpen()}
          runningTasks={Math.max(props.controller.composer.tasks.length, props.controller.composer.backgroundShells)}
          taskBreakdown={props.controller.composer.taskBreakdown}
          displayMode={props.controller.display.displayMode()}
          width={props.controller.terminal().columns}
          onAction={props.controller.chrome.handleHeaderAction}
        />
      </Show>
      <ShellTranscriptPane
        controller={props.controller}
        slot={props.slots?.transcript}
        suspend={props.suspend}
        writeTranscript={props.writeTranscript}
      />
      {props.slots?.plan}
      <Show when={props.controller.ready()}>
        <InputScope active={!props.controller.overlay.active && !props.controller.detail.detailed}>
          <Box
            flexDirection="column"
            flexShrink={0}
            visible={!props.controller.overlay.active && !props.controller.detail.detailed}
            maxHeight={props.controller.overlay.active || props.controller.detail.detailed ? 0 : undefined}
            overflow="hidden"
            onMouseDown={() => {
              props.controller.shellDiff.blurIfFocused();
            }}
          >
            <Show
              when={
                props.controller.scrollBack() > 0 &&
                !props.controller.overlay.active &&
                !props.controller.detail.detailed &&
                props.controller.notices.notices().length > 0
              }
            >
              <Notices notices={props.controller.notices.notices()} width={props.controller.terminal().columns} />
            </Show>
            <ShellComposerPane
              controller={props.controller}
              composerSlot={props.slots?.composer}
              planSlot={props.slots?.plan}
              statusSlot={props.slots?.status}
            />
          </Box>
        </InputScope>
      </Show>
    </>
  );
}
