/** @jsxImportSource @opentui/solid */
import {mergeProps, Show} from 'solid-js';
import {useTerminalSize} from '../../contexts/terminal-size';
import {Box} from '../../ui/primitives/primitives';
import {Rule} from '../../ui/primitives/rule';
import {TextLine} from '../../ui/primitives/text-line';
import {Autocomplete} from '../autocomplete/main';
import {VoiceIndicator} from '../voice/main';
import {useComposer} from './hooks/use-composer';
import {useComposerViewModel} from './hooks/use-composer-view-model';
import {UpdateBanner} from './status/banners';
import type {ComposerProps, ComposerViewProps} from './types';
import {ComposerInput} from './views/composer-input';
import {ComposerImageAttachments, ComposerSlotBar} from './views/composer-overlays';
import {ComposerSearchView} from './views/composer-search';
import {ComposerStandardFooter} from './views/composer-standard-footer';
import {HeroFooter} from './views/hero-footer';
import {QueuedMessages} from './views/queued-messages';

/** View có kiểm soát giúp shell chia sẻ quyền ngắt lệnh mà không cần dùng ref. */
export function ComposerView(props: ComposerViewProps) {
  const vm = useComposerViewModel(props);

  return (
    <Show
      when={vm.outerWidth() >= 6}
      fallback={
        <TextLine width={vm.outerWidth()} wrap="truncate-end">
          {props.controller.draft.value || vm.hint()}
        </TextLine>
      }
    >
      <Show
        when={!props.controller.search}
        fallback={
          <ComposerSearchView controller={props.controller} outerWidth={vm.outerWidth()} activity={props.activity} />
        }
      >
        <Box flexDirection="column" width={vm.outerWidth()} minWidth={0}>
          <Show when={!vm.compactExit()}>
            <QueuedMessages messages={props.controller.queued} width={vm.outerWidth()} />
            {props.activity}
          </Show>
          <Show when={!vm.compactExit() && props.controller.items.length > 0}>
            <Autocomplete
              items={props.controller.items}
              selected={props.controller.selected}
              query={props.controller.completionQuery}
              width={vm.outerWidth()}
              onSelect={index => props.controller.selectCompletion(index)}
              onAccept={index => props.controller.acceptCompletionAt(index)}
              onScroll={delta => props.controller.moveCompletion(delta)}
            />
          </Show>
          <ComposerSlotBar
            controller={props.controller}
            outerWidth={vm.outerWidth()}
            compactExit={vm.compactExit()}
            slot={vm.slot()}
            multiline={vm.multiline()}
            multilineLabel={vm.multilineLabel()}
          />
          <ComposerImageAttachments
            controller={props.controller}
            outerWidth={vm.outerWidth()}
            compactExit={vm.compactExit()}
          />
          <VoiceIndicator state={vm.compactExit() ? null : props.controller.voiceIndicator} width={vm.outerWidth()} />
          <Rule width={vm.outerWidth()} color={vm.ruleColor()} />
          <ComposerInput
            controller={props.controller}
            outerWidth={vm.outerWidth()}
            innerWidth={vm.innerWidth()}
            gutterCells={vm.gutterCells()}
            maxRows={vm.maxRows()}
            isActive={vm.isActive()}
            inputEnabled={vm.inputEnabled()}
            heroStage={vm.heroStage()}
            mode={vm.mode()}
            displayValue={vm.displayValue()}
            displayCursor={vm.displayCursor()}
            marker={vm.marker()}
            promptColor={vm.promptColor()}
            accentBarColor={vm.accentBarColor()}
            hint={vm.hint()}
          />
          <Show when={vm.heroStage()}>
            <HeroFooter controller={props.controller} vm={vm} onFooterAction={props.onFooterAction} />
          </Show>
          <Rule width={vm.outerWidth()} color={vm.ruleColor()} />
          <Show when={vm.heroStage()}>
            <UpdateBanner
              banner={vm.compactExit() ? undefined : props.updateBanner}
              width={vm.outerWidth()}
              inset={0}
              isActive={vm.isActive()}
              onUpdate={props.onUpdateClick}
              onDismiss={props.onUpdateDismiss}
            />
          </Show>
          <Show when={!vm.heroStage()}>
            <ComposerStandardFooter view={props} vm={vm} />
          </Show>
        </Box>
      </Show>
    </Show>
  );
}

export function Composer(props: ComposerProps) {
  const terminal = useTerminalSize();
  const controller = useComposer(
    mergeProps(props, {
      get startupSuggestion() {
        return props.placeholder === undefined ? props.startupSuggestion : (false as const);
      },
      get inputWidth() {
        return Math.max(1, (props.width ?? terminal().columns ?? 80) - 3);
      },
    }),
  );
  return (
    <ComposerView
      controller={controller}
      width={props.width}
      maxRows={props.maxRows}
      placeholder={props.placeholder}
      isActive={props.isActive}
    />
  );
}
