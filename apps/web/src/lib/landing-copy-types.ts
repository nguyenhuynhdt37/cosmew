export interface LandingMetric {
  readonly value: string;
  readonly label: string;
  readonly detail: string;
}

export interface LandingShortcutHint {
  readonly key: string;
  readonly label: string;
}

export interface LandingBentoCard {
  readonly id: 'image-gen' | 'terminal-ui' | 'sessions' | 'subagents' | 'headless' | 'ecosystem';
  readonly eyebrow: string;
  readonly title: string;
  readonly description: string;
  readonly slug: string;
  readonly linkLabel: string;
  readonly tags: readonly string[];
}

export interface LandingSecurityPillar {
  readonly id: 'dispatcher' | 'permissions' | 'sandbox' | 'vault';
  readonly code: string;
  readonly badge: string;
  readonly title: string;
  readonly description: string;
}

export interface LandingProviderGroup {
  readonly id: 'direct' | 'cloud' | 'gateways';
  readonly eyebrow: string;
  readonly title: string;
  readonly description: string;
  readonly providers: readonly string[];
}

export interface LandingFaqItem {
  readonly question: string;
  readonly answer: string;
}

export interface LandingFooterLink {
  readonly label: string;
  readonly slug: string;
}

export interface LandingCopyLocale {
  readonly title: string;
  readonly description: string;
  readonly skip: string;
  readonly nav: {
    readonly ariaLabel: string;
    readonly terminal: string;
    readonly features: string;
    readonly security: string;
    readonly providers: string;
    readonly faq: string;
    readonly docs: string;
    readonly search: string;
    readonly language: string;
    readonly theme: string;
    readonly github: string;
  };
  readonly hero: {
    readonly releaseLabel: string;
    readonly headingLead: string;
    readonly headingAccent: string;
    readonly intro: string;
    readonly installCta: string;
    readonly tryCta: string;
    readonly installTabsLabel: string;
    readonly copyLabel: string;
    readonly copiedLabel: string;
    readonly copyFailedLabel: string;
    readonly metricsAriaLabel: string;
    readonly metrics: readonly LandingMetric[];
  };
  readonly studio: {
    readonly eyebrow: string;
    readonly title: string;
    readonly description: string;
    readonly frameLabel: string;
    readonly shortcutsHeading: string;
    readonly shortcuts: readonly LandingShortcutHint[];
  };
  readonly bento: {
    readonly eyebrow: string;
    readonly title: string;
    readonly description: string;
    readonly routingLabel: string;
    readonly routingSteps: readonly string[];
    readonly routingGuarantees: readonly string[];
    readonly ecosystemTiles: readonly {readonly code: string; readonly label: string; readonly detail: string}[];
    readonly cards: readonly LandingBentoCard[];
  };
  readonly security: {
    readonly eyebrow: string;
    readonly title: string;
    readonly intro: string;
    readonly linkLabel: string;
    readonly pillars: readonly LandingSecurityPillar[];
    readonly traceEyebrow: string;
    readonly traceTitle: string;
    readonly traceCaption: string;
  };
  readonly providers: {
    readonly eyebrow: string;
    readonly title: string;
    readonly intro: string;
    readonly linkLabel: string;
    readonly highlightedProvider: string;
    readonly groups: readonly LandingProviderGroup[];
  };
  readonly faqSection: {
    readonly eyebrow: string;
    readonly title: string;
    readonly subtitle: string;
  };
  readonly faqs: readonly LandingFaqItem[];
  readonly schemaFeatures: readonly string[];
  readonly cta: {
    readonly eyebrow: string;
    readonly title: string;
    readonly description: string;
    readonly primaryCta: string;
    readonly githubCta: string;
    readonly copyLabel: string;
    readonly copiedLabel: string;
  };
  readonly footer: {
    readonly tagline: string;
    readonly docsHeading: string;
    readonly ecosystemHeading: string;
    readonly projectHeading: string;
    readonly docsLinks: readonly LandingFooterLink[];
    readonly ecosystemLinks: readonly LandingFooterLink[];
    readonly changelog: string;
    readonly license: string;
    readonly sitemap: string;
    readonly llms: string;
  };
}
