/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {DialogFrame, LiveDialog} from '../../ui/dialog/dialog-layout';
import {KeyHint} from '../../ui/input/key-hint';
import {PanelTabs} from '../../ui/layout/panel-tabs';
import {TextLine} from '../../ui/primitives/text-line';
import {HELP_TABS, type HelpDialogProps} from './types';
import {useHelp} from './use-help';
import {HelpCommandPane} from './views/help-command-pane';
import {HelpGeneralView} from './views/help-general-view';

export function HelpDialog(props: HelpDialogProps) {
  const vm = useHelp(props);

  return (
    <LiveDialog rows={vm.dialogRows()}>
      <DialogFrame
        width={vm.size.width}
        ruleGlyph="▔"
        header={{title: vm.copy('Help')}}
        subject={
          <PanelTabs
            compact={vm.size.width < 52}
            tabs={HELP_TABS.map(vm.copy)}
            selected={vm.copy(vm.tab())}
            isActive={!vm.focus.detailFocused()}
            onClose={vm.size.width >= 56 ? () => vm.router.close() : undefined}
            onSelect={vm.selectTabByLabel}
          />
        }
        body={
          <Show
            when={vm.tab() === 'General'}
            fallback={
              <Show
                when={vm.tab() === 'Commands'}
                fallback={
                  <Show
                    when={vm.customCommands().length}
                    fallback={
                      <TextLine color={vm.theme.color('foregroundMuted')}>
                        {vm.copy('No custom commands found. Add skills under .cosmew/skills/ or ~/.cosmew/skills/.')}
                      </TextLine>
                    }
                  >
                    <HelpCommandPane
                      width={vm.size.width}
                      rows={vm.dialogRows()}
                      maxVisibleRows={vm.size.visibleRows}
                      fullScreen={vm.fullScreen()}
                      items={vm.customCommands()}
                      placeholder={vm.copy('Filter custom commands…')}
                      highlightedCommand={vm.highlightedCommand()}
                      commandActions={vm.commandActions()}
                      focus={vm.focus}
                      copy={vm.copy}
                      onHighlight={vm.handleHighlight}
                      onSelect={vm.select}
                    />
                  </Show>
                }
              >
                <HelpCommandPane
                  width={vm.size.width}
                  rows={vm.dialogRows()}
                  maxVisibleRows={vm.size.visibleRows}
                  fullScreen={vm.fullScreen()}
                  items={vm.builtInCommands()}
                  placeholder={vm.copy('Filter commands…')}
                  highlightedCommand={vm.highlightedCommand()}
                  commandActions={vm.commandActions()}
                  focus={vm.focus}
                  copy={vm.copy}
                  onHighlight={vm.handleHighlight}
                  onSelect={vm.select}
                />
              </Show>
            }
          >
            <HelpGeneralView
              vietnamese={vm.vietnamese()}
              fullScreen={vm.fullScreen()}
              width={vm.size.width}
              quickJumpPills={vm.quickJumpPills()}
              shortcuts={vm.shortcuts()}
              copy={vm.copy}
            />
          </Show>
        }
        footer={
          <>
            <Show when={vm.message()}>
              <TextLine wrap="truncate-end" color={vm.theme.color('warning')}>
                {vm.message()}
              </TextLine>
            </Show>
            <KeyHint keys="" label={vm.footerHint()} />
          </>
        }
      />
    </LiveDialog>
  );
}
