import type {DedicatedVoicePresetId, VoiceModelCandidate, VoiceStatus} from '@cosmew/contracts';

export type VoiceRecordingPhase = 'idle' | 'warmup' | 'listening' | 'transcribing';

export const VOICE_STUDIO_TABS = ['Models', 'Providers', 'Controls', 'Language'] as const;
export type VoiceStudioTab = (typeof VOICE_STUDIO_TABS)[number];

export interface VoiceCaptureDevice {
  readonly index: number;
  readonly name: string;
  readonly isDefault: boolean;
}

export interface VoiceRecorderCallbacks {
  readonly deviceName?: string | null;
  readonly onLevel?: (rms: number) => void;
  readonly onSegment?: (wavBytes: Uint8Array) => void;
  readonly onSilenceLimit?: () => void;
  readonly onMaxDuration?: () => void;
  readonly onError?: (error: Error) => void;
}

export interface ActiveVoiceRecorder {
  readonly backend: 'opentui-native' | 'cli-fallback';
  stop(): Promise<Uint8Array | null>;
  cancel(): void;
}

export interface ComposerVoiceIndicatorState {
  readonly phase: VoiceRecordingPhase;
  readonly elapsedMs: number;
  readonly waveform: string;
  readonly language: string;
  readonly modelLabel?: string;
  readonly liveStreaming?: boolean;
  readonly speaking?: boolean;
  readonly inFlightSegments?: number;
  readonly committedSegments?: number;
}

export interface VoiceDialogProps {
  width?: number;
  initialTab?: VoiceStudioTab;
  initialQuery?: string;
  embedded?: boolean;
  onChanged?: () => void;
  onClose?: () => void;
}

export type VoiceModelOptionValue =
  {readonly kind: 'auto'} | {readonly kind: 'candidate'; readonly candidate: VoiceModelCandidate};

export type VoiceControlOptionValue =
  | {readonly kind: 'toggle-space'}
  | {readonly kind: 'cycle-mode'}
  | {readonly kind: 'toggle-autosubmit'}
  | {readonly kind: 'select-device'; readonly deviceName: string | null};

export type VoiceProviderActionId = 'activate' | 'set-key' | 'set-endpoint' | 'test' | 'delete-key' | 'disable';

export type VoiceSubView =
  | {readonly kind: 'provider-actions'; readonly preset: DedicatedVoicePresetId}
  | {readonly kind: 'prompt-key'; readonly preset: DedicatedVoicePresetId}
  | {readonly kind: 'prompt-endpoint'; readonly preset: DedicatedVoicePresetId}
  | {readonly kind: 'confirm-delete-key'; readonly preset: DedicatedVoicePresetId};

export type TranslateFn = (en: string, vi: string) => string;

export interface VoiceSummaryLabels {
  readonly status: VoiceStatus;
  readonly devices: readonly VoiceCaptureDevice[];
}
