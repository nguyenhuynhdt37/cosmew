import {
  PUBLIC_BUILTIN_TOOLS_COUNT,
  PUBLIC_CONTRACT_VERSION,
  PUBLIC_HOOK_EVENTS_COUNT,
  PUBLIC_RELEASE_VERSION,
  PUBLIC_SQLITE_SCHEMA_VERSION,
} from './site-config';
import type {LandingCopyLocale} from './landing-copy-types';

export const LANDING_COPY_EN: LandingCopyLocale = {
  title: 'Cosmew — Terminal coding agent with OS sandbox, MCP & image generation',
  description:
    'Open-source TypeScript & Bun terminal coding agent. Direct model APIs, Claude-Code permissions, macOS Seatbelt & Linux Bubblewrap sandbox, MCP Studio, and 4-tier multi-account image generation.',
  skip: 'Skip to main content',
  nav: {
    ariaLabel: 'Primary navigation',
    terminal: 'Interactive TUI',
    features: 'Capabilities',
    security: 'Security',
    providers: 'Providers',
    faq: 'FAQ',
    docs: 'Docs',
    search: 'Search',
    language: 'Tiếng Việt',
    theme: 'Switch light or dark theme',
    github: 'Cosmew on GitHub',
  },
  hero: {
    releaseLabel: `v${PUBLIC_RELEASE_VERSION} · Contract ${PUBLIC_CONTRACT_VERSION} · ${PUBLIC_BUILTIN_TOOLS_COUNT} Tools`,
    headingLead: 'Precision coding agent ',
    headingAccent: 'built for your terminal.',
    intro:
      'Connect your own model accounts directly. Inspect diffs, route multi-account image generation, connect MCP servers, and enforce strict OS-level permissions before a single byte changes.',
    installCta: 'Install Cosmew',
    tryCta: 'Explore Interactive TUI',
    installTabsLabel: 'Installation methods',
    copyLabel: 'Copy install command',
    copiedLabel: 'Copied to clipboard',
    copyFailedLabel: 'Select the command to copy it',
    metricsAriaLabel: 'Key verified Cosmew capabilities',
    metrics: [
      {
        value: `${PUBLIC_BUILTIN_TOOLS_COUNT}`,
        label: 'Built-in Tools',
        detail: 'Single ToolDispatcher gate',
      },
      {
        value: `${PUBLIC_HOOK_EVENTS_COUNT}`,
        label: 'Lifecycle Hooks',
        detail: 'Command, HTTP, prompt & agent',
      },
      {
        value: '4-Tier',
        label: 'Image Routing',
        detail: 'Multi-account ADR 0200',
      },
      {
        value: 'OS Sandbox',
        label: 'Seatbelt & bwrap',
        detail: 'Domain-scoped proxy',
      },
    ],
  },
  studio: {
    eyebrow: 'Interactive TUI Studio',
    title: 'Test the live terminal workflow in your browser.',
    description:
      'Switch permission modes with Shift+Tab, inspect diff approvals, search deferred MCP tools, or manage background subagents. Simulated locally with zero external calls.',
    frameLabel: 'Cosmew interactive TUI studio',
    shortcutsHeading: 'Try commands',
    shortcuts: [
      {key: 'Shift+Tab', label: 'Cycle modes'},
      {key: '/help', label: 'Command index'},
      {key: '/image-model', label: 'Image routing'},
      {key: '/permissions', label: 'Policy rules'},
      {key: '/mcp', label: 'MCP Studio'},
      {key: '/tasks', label: 'Bg & subagents'},
    ],
  },
  bento: {
    eyebrow: 'Architecture & Capabilities',
    title: 'Engineered for deep codebase work.',
    description:
      'Every subsystem—from multi-account image synthesis to SQLite WAL checkpoints and lazy MCP discovery—runs inside one coherent, auditable runtime.',
    routingLabel: '4-Tier Multi-Account Resolution (ADR 0200)',
    routingSteps: ['Pinned / Config', 'Active Account', 'Tier 1–4 Ranked', 'Fail-Explicit'],
    routingGuarantees: ['/image-model', 'Magic-byte verified', 'Atomic openat'],
    ecosystemTiles: [
      {code: 'tool_search', label: 'Lazy MCP Discovery', detail: 'Load large tool catalogs on demand'},
      {code: 'mcp_resource', label: 'Server Resources', detail: 'Read MCP URIs inside policy gates'},
      {code: '0600 vault', label: 'File-Key Vault', detail: 'AES-256-GCM without macOS Keychain storms'},
      {
        code: `${PUBLIC_HOOK_EVENTS_COUNT} hooks`,
        label: 'Lifecycle & Plugins',
        detail: 'Hash-verified plugins & managed npm',
      },
    ],
    cards: [
      {
        id: 'image-gen',
        eyebrow: 'ADR 0200 · Built-in Tool #30',
        title: 'Multi-Account Image Generation (generate_image)',
        description:
          'Generate production visual assets straight into your repository across signed-in accounts—even when your active chat model is text-only. Supports Google Gemini Nano Banana, OpenAI gpt-image, OpenRouter, xAI, and 9Router with deterministic 4-tier ranking, inline base64 magic-byte verification, and symlink-safe atomic openat writes.',
        slug: 'models-and-effort',
        linkLabel: 'Models & image routing docs',
        tags: ['Gemini Nano Banana', 'OpenAI gpt-image', 'OpenRouter', 'xAI', '9Router'],
      },
      {
        id: 'terminal-ui',
        eyebrow: 'Solid Native TUI',
        title: 'Native Solid Terminal UI',
        description:
          'Switch seamlessly between fullscreen workspaces and inline scrollback. Ships with Vim keybindings, 4 curated dark/light themes, bilingual EN/VI interface, and sub-3s startup.',
        slug: 'terminal-ui',
        linkLabel: 'Terminal UI docs',
        tags: ['Fullscreen & inline', 'Vim mode', 'EN / VI', '4 themes'],
      },
      {
        id: 'sessions',
        eyebrow: `SQLite Schema v${PUBLIC_SQLITE_SCHEMA_VERSION} WAL`,
        title: 'SQLite Sessions & Checkpoints',
        description:
          'Durable project-grouped conversations with /resume, /fork, and /sessions running tabs. Inspect diffs and restore tracked file edits via checkpoints.',
        slug: 'sessions',
        linkLabel: 'Sessions & checkpoints',
        tags: ['/resume', '/fork', 'restore_checkpoint'],
      },
      {
        id: 'subagents',
        eyebrow: 'Parallel Execution',
        title: 'Isolated Subagents & Background Tasks',
        description:
          'Delegate scoped research or edits to isolated Git worktree subagents and push long shell suites to background with Ctrl+B while monitoring live logs.',
        slug: 'background-tasks',
        linkLabel: 'Background tasks docs',
        tags: ['Git worktree', 'Ctrl+B shell', '/tasks'],
      },
      {
        id: 'headless',
        eyebrow: 'CI, Scripts & IDE',
        title: 'Headless CLI & ACP Bridge',
        description:
          'Automate code reviews and CI jobs via cosmew exec --json with typed JSONL streaming, strict turn budgets, and Agent Client Protocol (ACP) integration for editors.',
        slug: 'cli-and-automation',
        linkLabel: 'CLI & automation docs',
        tags: ['cosmew exec --json', 'JSONL stream', 'ACP stdio'],
      },
      {
        id: 'ecosystem',
        eyebrow: 'Extensibility & Zero-Popup Secrets',
        title: `MCP Studio, Skills, Plugins & ${PUBLIC_HOOK_EVENTS_COUNT} Lifecycle Hooks`,
        description:
          'Connect user stdio/HTTP MCP servers with lazy tool_search and mcp_resource. Credentials live in an AES-256-GCM vault backed by a 0600 file key (ADR 0199) so macOS never floods Keychain password prompts, alongside hash-trusted skills, managed npm plugins, and 20 lifecycle hook events.',
        slug: 'mcp-and-subagents',
        linkLabel: 'MCP, hooks & plugins docs',
        tags: ['tool_search', 'mcp_resource', 'OAuth + 0600 vault', 'Managed npm'],
      },
    ],
  },
  security: {
    eyebrow: 'Security & Containment',
    title: 'Zero-bypass governance by design.',
    intro:
      'Every built-in tool, subagent call, and MCP invocation converges through one audited ToolDispatcher gate. Repository files are treated as untrusted data until you inspect and approve their exact SHA-256 contents.',
    linkLabel: 'Read permissions & sandbox architecture',
    pillars: [
      {
        id: 'dispatcher',
        code: '01',
        badge: 'Single Gate',
        title: 'Single-Gate ToolDispatcher',
        description:
          'Every call passes strictly through validate → normalize → policy → approve → revalidate → audit → redact. No shortcut or alternate execution path exists.',
      },
      {
        id: 'permissions',
        code: '02',
        badge: 'deny > ask > allow',
        title: 'Claude-Code Permission Modes & Rules',
        description:
          'Rotate between default, acceptEdits, and read-only plan with Shift+Tab, or opt into bypassPermissions. Scoped grants auto-revoke the moment policy tightens.',
      },
      {
        id: 'sandbox',
        code: '03',
        badge: 'Fail-Closed OS',
        title: 'OS Sandbox (Seatbelt & Bubblewrap)',
        description:
          'Optional macOS Seatbelt and Linux Bubblewrap isolation routes outbound traffic through a domain-scoped HTTP/CONNECT proxy while locking .git, .cosmew, and secret files.',
      },
      {
        id: 'vault',
        code: '04',
        badge: 'ADR 0199 + Trust Gate',
        title: 'Zero-Popup 0600 File-Key Vault & Repo Trust Gate',
        description:
          'AES-256-GCM credentials use a 0600 ~/.cosmew/vault.key to eliminate macOS Keychain popup storms. Repo settings that widen permissions require SHA-256 approval.',
      },
    ],
    traceEyebrow: 'Interactive 3D Execution Topology',
    traceTitle: 'Inspect the 6-stage tool lifecycle in real time',
    traceCaption:
      'Orbit the 3D execution graph or click any node to inspect how context intake, parallel subagents, ToolDispatcher checks, OS sandbox verification, and SQLite WAL commits interlock.',
  },
  providers: {
    eyebrow: 'Direct Model Connectivity',
    title: 'Bring your own accounts, clouds, or gateways.',
    intro:
      'Cosmew talks directly to your configured provider APIs and runs its own agent loop—never delegating to opaque external agent binaries. Sign in with API keys, supported OAuth, or custom endpoints.',
    linkLabel: 'Explore providers & authentication',
    highlightedProvider: '9Router',
    groups: [
      {
        id: 'direct',
        eyebrow: '01 · Direct Native APIs & OAuth',
        title: 'Frontier APIs & OAuth Sign-In',
        description:
          'First-class streaming, tool calling, reasoning effort controls, and multi-account switching across leading model providers.',
        providers: ['Anthropic', 'OpenAI / ChatGPT OAuth', 'Google Gemini', 'xAI Grok', 'DeepSeek'],
      },
      {
        id: 'cloud',
        eyebrow: '02 · Enterprise Cloud',
        title: 'Regulated Cloud Adapters',
        description:
          'Deploy inside organization billing, IAM, and data-residency boundaries with native enterprise cloud protocols.',
        providers: ['Azure OpenAI', 'Amazon Bedrock', 'Google Vertex AI'],
      },
      {
        id: 'gateways',
        eyebrow: '03 · Gateways & Local',
        title: 'Routers, Local Models & Custom Endpoints',
        description:
          'Route text and image workloads through multi-model aggregators, local runtimes, or user-defined OpenAI-compatible gateways.',
        providers: ['OpenRouter', '9Router', 'Ollama / Ollama Cloud', 'Custom OpenAI-compatible gateways'],
      },
    ],
  },
  faqSection: {
    eyebrow: 'Frequently Asked Questions',
    title: 'Key details before you install.',
    subtitle: 'Direct answers on permissions, sandboxing, image routing, credentials, and provider architecture.',
  },
  faqs: [
    {
      question: 'How does Cosmew protect my codebase and secrets when running shell commands?',
      answer:
        'Every tool call goes through a single ToolDispatcher enforcing deny > ask > allow rules and mode checks (default, acceptEdits, read-only plan). When you enable the optional OS sandbox via /sandbox, macOS Seatbelt or Linux Bubblewrap restricts filesystem writes to trusted roots, masks .git, .cosmew, and sensitive files, and filters outbound network calls through a domain-scoped loopback proxy. If the sandbox fails, commands fail closed instead of running unsandboxed.',
    },
    {
      question: 'How does multi-account image generation (generate_image) pick a model?',
      answer:
        'Cosmew resolves candidates deterministically across all eligible signed-in accounts in strict order: explicit call override → pinned /image-model selection → ~/.cosmew/config.toml [model_routing] → active session account → 4-tier priority ranking (Gemini/Vertex, OpenAI/Azure, OpenRouter & custom gateways like 9Router, then xAI). It fails explicitly by default instead of silently billing another account, verifies inline base64 magic bytes, and writes atomically with symlink-safe openat.',
    },
    {
      question: 'Why does Cosmew use a 0600 file-key vault on macOS instead of prompting Apple Keychain?',
      answer:
        'Per ADR 0199, CLI binaries signed differently across updates or Bun dev builds triggered repeated macOS Keychain password popups. Cosmew encrypts all API keys and MCP OAuth tokens in ~/.cosmew/vault.v1.enc (AES-256-GCM) unlocked by a strict 0600 ~/.cosmew/vault.key inside a 0700 directory—matching SSH and Codex/OpenCode ergonomics with zero popup storms. You can opt back into Keychain anytime via COSMEW_VAULT_BACKEND=keychain.',
    },
    {
      question: 'Can a cloned repository silently execute MCP servers or loosen my permission rules?',
      answer:
        'No. Repository settings and configs are always treated as untrusted data. Project .cosmew/settings.json files can only tighten rules until you inspect and approve their exact SHA-256 hash in an interactive TTY prompt. Repository-defined MCP servers are never started automatically—only user-configured ~/.cosmew/mcp.json entries and hash-trusted installed plugins can run.',
    },
    {
      question: 'Does Cosmew wrap other coding-agent CLIs under the hood?',
      answer:
        'Never. Cosmew connects directly to model APIs (Anthropic, OpenAI, ChatGPT OAuth, Google Gemini, Azure, Bedrock, Vertex AI, OpenRouter, 9Router, Ollama, and custom gateways) and executes its own TypeScript & Bun agent loop, permission policy, SQLite v17 session store, and 30 built-in tools.',
    },
    {
      question: 'Can I run Cosmew in CI pipelines, scripts, or my existing IDE?',
      answer:
        'Yes. Use cosmew exec --json for non-interactive automation with structured JSONL events, --permission-mode, --allowedTools, and turn budgets (anything requiring TTY approval is denied automatically). For editor workflows, Cosmew also ships a local Agent Client Protocol (ACP) stdio bridge and a loopback web companion.',
    },
  ],
  schemaFeatures: [
    '30 built-in tools routed through a single-gate ToolDispatcher with schema validation and secret redaction',
    'Claude-Code compatible permission modes (default, acceptEdits, plan, bypassPermissions) and deny > ask > allow rules',
    'Optional macOS Seatbelt and Linux Bubblewrap OS sandbox with domain-scoped HTTP/CONNECT proxy',
    '4-tier multi-account image generation (generate_image, ADR 0200) across Gemini, OpenAI, OpenRouter, xAI, and 9Router',
    'Zero-popup AES-256-GCM credential vault backed by a 0600 file key on macOS (ADR 0199)',
    'MCP Studio with lazy tool_search, mcp_resource, OAuth authentication, skills, plugins, and 20 lifecycle hooks',
    'Native Solid terminal UI with fullscreen and inline modes, Vim bindings, EN/VI localization, and SQLite v17 WAL sessions',
    'Headless cosmew exec --json automation, isolated Git worktree subagents, and ACP stdio editor integration',
  ],
  cta: {
    eyebrow: 'Ready in under a minute',
    title: 'Install Cosmew and inspect your first repo in Plan mode.',
    description:
      'Start read-only with zero risk, connect your existing model accounts, and graduate to acceptEdits or sandboxed execution on your own terms.',
    primaryCta: 'Start Quickstart',
    githubCta: 'View on GitHub',
    copyLabel: 'Copy npm install command',
    copiedLabel: 'Copied',
  },
  footer: {
    tagline:
      'Open-source TypeScript & Bun terminal coding agent with OS sandboxing, MCP Studio, and multi-account routing.',
    docsHeading: 'Documentation',
    ecosystemHeading: 'Ecosystem',
    projectHeading: 'Project',
    docsLinks: [
      {label: 'Overview', slug: 'overview'},
      {label: 'Getting Started', slug: 'getting-started'},
      {label: 'Models & Effort', slug: 'models-and-effort'},
      {label: 'Permissions & Sandbox', slug: 'permissions-and-sandbox'},
    ],
    ecosystemLinks: [
      {label: 'Built-in Tools', slug: 'tools'},
      {label: 'MCP & Subagents', slug: 'mcp-and-subagents'},
      {label: 'CLI & Automation', slug: 'cli-and-automation'},
      {label: 'Architecture', slug: 'architecture'},
    ],
    changelog: 'Changelog',
    license: 'MIT License',
    sitemap: 'Sitemap',
    llms: 'llms.txt',
  },
};
