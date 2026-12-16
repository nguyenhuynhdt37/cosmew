import type {Locale} from './site-config';
import {LANDING_COPY_EN} from './landing-copy-en';
import {LANDING_COPY_VI} from './landing-copy-vi';
import type {
  LandingBentoCard,
  LandingCopyLocale,
  LandingFaqItem,
  LandingFooterLink,
  LandingMetric,
  LandingProviderGroup,
  LandingSecurityPillar,
  LandingShortcutHint,
} from './landing-copy-types';

export type {
  LandingBentoCard,
  LandingCopyLocale,
  LandingFaqItem,
  LandingFooterLink,
  LandingMetric,
  LandingProviderGroup,
  LandingSecurityPillar,
  LandingShortcutHint,
};

export const LANDING_COPY: Record<Locale, LandingCopyLocale> = {
  en: LANDING_COPY_EN,
  vi: LANDING_COPY_VI,
};
