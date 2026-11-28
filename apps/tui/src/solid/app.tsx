/** @jsxImportSource @opentui/solid */
import type {JSX} from '@opentui/solid';
import type {ThemeEngine} from '../theme/theme';
import {ClientProvider, type CosmewClient} from './contexts/client';
import {ThemeProvider} from './contexts/theme';
import {KeymapProvider} from './contexts/keymap';
import {OverlayProvider} from './contexts/overlay';
import {TerminalSizeProvider} from './contexts/terminal-size';
import {SolidShell, type SolidShellProps} from './shell';

export interface SolidAppProps extends SolidShellProps {
  client: CosmewClient;
  themeEngine: ThemeEngine;
  children?: JSX.Element;
}

export function SolidApp(props: SolidAppProps) {
  return (
    <ClientProvider client={props.client}>
      <ThemeProvider engine={props.themeEngine}>
        <TerminalSizeProvider>
          <KeymapProvider>
            <OverlayProvider>{props.children ?? <SolidShell {...props} />}</OverlayProvider>
          </KeymapProvider>
        </TerminalSizeProvider>
      </ThemeProvider>
    </ClientProvider>
  );
}
