import {createContext, type Accessor} from 'solid-js';
import type {Renderable} from '@opentui/core';

export const TranscriptComputations = createContext<((phase: string, id: string) => void) | undefined>(undefined);
export const SearchAnchors = createContext<Map<string, Renderable> | null>(null);
export const TranscriptMeasurements = createContext<{enabled: () => boolean; measure: (id: string) => void}>();
export const PromptAnchors = createContext<Map<string, Renderable> | null>(null);
export const TranscriptToggleKey = createContext<Accessor<string> | undefined>(undefined);
