import type {SessionSummary} from '@cosmew/contracts';
import type {CosmewClient, DisplayMode} from '@cosmew/sdk';
import type {MouseEvent} from '@opentui/core';
import type {JSX} from '@opentui/solid';
import type {TranscriptNotice} from '../../ui/feedback/notices';
import type {UiThemeToken} from '../../ui/tokens/theme-types';

export interface WelcomeUpdateHint {
  currentVersion: string;
  latestVersion: string;
}

export interface WelcomeProps {
  status: ReturnType<CosmewClient['status']>;
  width?: number;
  version?: string;
  updateAvailable?: WelcomeUpdateHint | null;
  animationTime?: number;
  animate?: boolean;
  onCommand?: (command: string) => void;
}

export interface HeroSessionSummary extends Pick<SessionSummary, 'id' | 'title' | 'messageCount'> {
  workspace?: string;
  updatedAt?: string;
}

export interface HeroPermissionBadge {
  label: string;
  role: UiThemeToken;
  sandbox: {
    readonly label: string;
    readonly role: 'success' | 'dim';
  };
}

export type HeroMouseTrigger = (event: MouseEvent, value: string, callback?: (value: string) => void) => void;

export type HeroQuickStartKey = '/model' | '/resume' | '/view' | '/sandbox' | '@file' | 'Shift+Tab';

export interface WelcomeHeroProps {
  status: ReturnType<CosmewClient['status']>;
  width: number;
  version?: string;
  updateAvailable?: WelcomeUpdateHint | null;
  availableRows?: number;
  inline?: boolean;
  displayMode?: DisplayMode;
  recentSessions?: readonly HeroSessionSummary[];
  skillCount?: number;
  mcpConnected?: number;
  mcpTotal?: number;
  animate?: boolean;
  animationTime?: number;
  onCommand?: (command: string) => void;
  onResumeSession?: (sessionId: string) => void;
  onPrefill?: (text: string) => void;
  onCycleMode?: () => void;
}

export interface HeroHeaderSectionProps {
  full: boolean;
  panelWidth: number;
  innerWidth: number;
  mascotWidth: number;
  headerAsideWidth: number;
  workspaceName: string;
  versionLabel: string;
  latestUpdate: string;
  readiness: string;
  readyColor?: string;
  viewLabel: string;
  action: string;
  connected: boolean;
  wordmarkColors: readonly (string | undefined)[];
  animate?: boolean;
  animationTime?: number;
  onCommand?: (command: string) => void;
  triggerAction: HeroMouseTrigger;
}

export interface HeroColumnsSectionProps {
  full: boolean;
  threeCol: boolean;
  innerWidth: number;
  leftWidth: number;
  rightWidth: number;
  thirdWidth: number;
  model?: string;
  reasoningEffort?: string | null;
  fastMode?: boolean;
  connected: boolean;
  accountAlias?: string;
  permissions: HeroPermissionBadge;
  viewLabel: string;
  skillCount?: number;
  mcpConnected?: number;
  mcpTotal?: number;
  workspace: string;
  sideRecent: readonly HeroSessionSummary[];
  onCommand?: (command: string) => void;
  onResumeSession?: (sessionId: string) => void;
  onCycleMode?: () => void;
  triggerAction: HeroMouseTrigger;
  triggerQuickStart: (event: MouseEvent, key: HeroQuickStartKey) => void;
}

export interface HeroFieldProps {
  label: string;
  width: number;
  value: string;
  color?: string;
  bold?: boolean;
  onClick?: (event: MouseEvent) => void;
  suffix?: {label: string; color?: string; onClick?: (event: MouseEvent) => void};
  trailingSuffix?: {label: string; color?: string; onClick?: (event: MouseEvent) => void};
}

export interface HeroWorkspaceFieldsProps {
  width: number;
  full: boolean;
  model?: string;
  reasoningEffort?: string | null;
  fastMode?: boolean;
  connected: boolean;
  accountAlias?: string;
  permissions: HeroPermissionBadge;
  viewLabel: string;
  skillCount?: number;
  mcpConnected?: number;
  mcpTotal?: number;
  workspace: string;
  onCommand?: (command: string) => void;
  onCycleMode?: () => void;
  triggerAction: HeroMouseTrigger;
}

export interface HeroRecentSessionRowProps {
  session: HeroSessionSummary;
  containerWidth: number;
  explicitBoxWidth?: boolean;
  detailMaxWidth: number;
  onResumeSession?: (sessionId: string) => void;
  triggerAction: HeroMouseTrigger;
}

export interface HeroBottomRecentSessionsProps {
  recent: readonly HeroSessionSummary[];
  innerWidth: number;
  onCommand?: (command: string) => void;
  onResumeSession?: (sessionId: string) => void;
  triggerAction: HeroMouseTrigger;
}

export type StageMouseTrigger = (event: MouseEvent, value: string, callback?: (val: string) => void) => void;

export type StageQuickActionKey = '/model' | '/resume' | '/view' | '/sandbox' | '@file' | 'Shift+Tab';

export interface HomeStageProps {
  status: ReturnType<CosmewClient['status']>;
  width: number;
  rows: number;
  stageWidth: number;
  version?: string;
  displayMode?: DisplayMode;
  updateAvailable?: WelcomeUpdateHint | null;
  recentSessions?: readonly HeroSessionSummary[];
  skillCount?: number;
  mcpConnected?: number;
  mcpTotal?: number;
  animateMascot?: boolean;
  autocompleteOpen?: boolean;
  notices?: readonly TranscriptNotice[];
  toast?: string;
  warning?: string;
  exitKey?: string;
  textSelection?: boolean;
  selectionMessage?: string;
  sandboxBlockedOperations?: number;
  goalChip?: {label: string; active: boolean};
  composer: JSX.Element;
  onCommand?: (command: string) => void;
  onResumeSession?: (sessionId: string) => void;
  onPrefill?: (text: string) => void;
  onCycleMode?: () => void;
  onWarningClick?: () => void;
  onSandboxClick?: () => void;
  onGoalClick?: () => void;
}

export interface HomeStageTopBarProps {
  width: number;
  pad: number;
  barWidth: number;
  resolvedVersion: string;
  latestUpdate: string;
  readyColor?: string;
  readiness: string;
  action: string;
  connected: boolean;
  workspace: string;
  viewLabel: string;
  onCommand?: (command: string) => void;
  trigger: StageMouseTrigger;
}

export interface HomeStageBottomBarProps {
  width: number;
  pad: number;
  barWidth: number;
  exitKey?: string;
  textSelection?: boolean;
  selectionMessage?: string;
  modeColor?: string;
  modeLabel: string;
  model?: string;
  sandboxEnabled: boolean;
  sandboxBlockedOperations?: number;
  goalChip?: {label: string; active: boolean};
  onCommand?: (command: string) => void;
  onCycleMode?: () => void;
  onSandboxClick?: () => void;
  onGoalClick?: () => void;
  trigger: StageMouseTrigger;
}

export interface HomeStageEnvironmentStripProps {
  stageWidth: number;
  model?: string;
  connected: boolean;
  accountAlias?: string;
  permissions: HeroPermissionBadge;
  extensionsText: string;
  mcpTotal?: number;
  onCommand?: (command: string) => void;
  onCycleMode?: () => void;
  trigger: StageMouseTrigger;
}

export interface HomeStageQuickActionsProps {
  stageWidth: number;
  actions: readonly [StageQuickActionKey, string][];
  onTriggerQuick: (event: MouseEvent, key: StageQuickActionKey) => void;
}

export interface HomeStageSessionSectionProps {
  stageWidth: number;
  recent: readonly HeroSessionSummary[];
  showStarters: boolean;
  onCommand?: (command: string) => void;
  onResumeSession?: (sessionId: string) => void;
  onPrefill?: (text: string) => void;
  trigger: StageMouseTrigger;
}

export interface HomeStageBrandProps {
  stageWidth: number;
  mascotWidth: number;
  wordmarkColors: readonly (string | undefined)[];
  animateMascot?: boolean;
}
