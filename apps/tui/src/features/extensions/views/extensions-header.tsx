/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {OpenDialogHeader, OpenDialogTabs} from '../../../ui/dialog/open-dialog';
import {Box} from '../../../ui/primitives/primitives';
import {Rule} from '../../../ui/primitives/rule';
import type {ExtensionsHeaderProps} from '../types';

export function ExtensionsHeader(props: ExtensionsHeaderProps) {
  return (
    <Box
      flexDirection="column"
      width="100%"
      flexShrink={0}
      paddingTop={1}
      paddingLeft={props.inset}
      paddingRight={props.inset}
      backgroundColor={props.backgroundColor}
      onSizeChange={function () {
        props.onHeightChange(Math.max(2, this.height));
      }}
    >
      <Show
        when={props.inlineTabs}
        fallback={
          <>
            <OpenDialogHeader
              title={props.title}
              width={props.width}
              isActive={props.isActive}
              onClose={props.onClose}
            />
            <OpenDialogTabs
              tabs={props.tabs}
              selected={props.selected}
              onSelect={props.onSelect}
              width={props.innerWidth}
              isActive={props.isActive}
            />
          </>
        }
      >
        <OpenDialogHeader
          width={props.width}
          isActive={props.isActive}
          onClose={props.onClose}
          left={
            <OpenDialogTabs
              tabs={props.tabs}
              selected={props.selected}
              onSelect={props.onSelect}
              width={Math.max(16, props.innerWidth - 6)}
              isActive={props.isActive}
            />
          }
        />
      </Show>
      <Rule width={props.innerWidth} color={props.borderColor} glyph="─" />
    </Box>
  );
}
