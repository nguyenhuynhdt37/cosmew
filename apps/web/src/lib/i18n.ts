import type {Locale} from './site-config';

export interface FeatureCell {
  readonly code: string;
  readonly icon: 'key' | 'shield' | 'cpu' | 'blocks' | 'database' | 'terminal';
  readonly tag: string;
  readonly title: string;
  readonly description: string;
  readonly detail: string;
}

export interface ShortcutRow {
  readonly keys: string;
  readonly action: string;
}

export interface ReleaseTarget {
  readonly pkg: string;
  readonly arch: string;
  readonly runner: string;
}

export interface FaqItem {
  readonly id: string;
  readonly question: string;
  readonly answer: string;
}

export interface NumericStat {
  readonly label: string;
  readonly prefix?: string;
  readonly value: number;
  readonly suffix?: string;
  readonly caption: string;
}

export interface TranslationBundle {
  readonly langLabel: string;
  readonly htmlLang: string;
  readonly metaTitle: string;
  readonly metaDescription: string;
  readonly intro: {
    readonly eyebrow: string;
    readonly subtitle: string;
    readonly skipLabel: string;
    readonly replayLabel: string;
    readonly logs: readonly string[];
  };
  readonly nav: {
    readonly docs: string;
    readonly security: string;
    readonly distribution: string;
    readonly shortcuts: string;
    readonly github: string;
    readonly searchTrigger: string;
    readonly themeToggleLabel: string;
    readonly langSwitchLabel: string;
  };
  readonly hero: {
    readonly statusTag: string;
    readonly title: string;
    readonly titlePrefix: string;
    readonly titleHighlight: string;
    readonly subtitle: string;
    readonly primaryCta: string;
    readonly secondaryCta: string;
    readonly installHeading: string;
    readonly copyLabel: string;
    readonly copiedLabel: string;
    readonly copiedToast: string;
    readonly numericStats: readonly NumericStat[];
  };
  readonly simulator: {
    readonly windowTitle: string;
    readonly telemetryBar: string;
    readonly replayStream: string;
    readonly shiftTabHint: string;
    readonly starsOn: string;
    readonly starsOff: string;
    readonly promptText: string;
    readonly thinkingLine: string;
    readonly allowOnceBtn: string;
    readonly allowSessionBtn: string;
    readonly approvedOutput: string;
    readonly approvedToast: string;
    readonly deniedOutput: string;
    readonly deniedToast: string;
    readonly modeChangedToast: string;
    readonly tabs: {
      readonly session: string;
      readonly mcp: string;
      readonly tasks: string;
    };
    readonly footerShortcuts: string;
  };
  readonly architecture: {
    readonly eyebrow: string;
    readonly heading: string;
    readonly lead: string;
    readonly cells: readonly FeatureCell[];
  };
  readonly securitySection: {
    readonly eyebrow: string;
    readonly heading: string;
    readonly lead: string;
    readonly stepPrompt: string;
    readonly liveBadge: string;
    readonly autoPlayLabel: string;
    readonly pausedLabel: string;
    readonly replayLabel: string;
    readonly resetViewLabel: string;
    readonly orbitHint: string;
    readonly dispatcherSubheading: string;
  };
  readonly globalSection: {
    readonly eyebrow: string;
    readonly heading: string;
    readonly lead: string;
    readonly provenanceNote: string;
    readonly globeHint: string;
    readonly targets: readonly ReleaseTarget[];
  };
  readonly workflowSection: {
    readonly eyebrow: string;
    readonly heading: string;
    readonly lead: string;
    readonly commandsTitle: string;
    readonly shortcutsTitle: string;
    readonly commands: readonly ShortcutRow[];
    readonly shortcuts: readonly ShortcutRow[];
  };
  readonly faq: {
    readonly eyebrow: string;
    readonly heading: string;
    readonly lead: string;
    readonly items: readonly FaqItem[];
  };
  readonly commandPalette: {
    readonly title: string;
    readonly placeholder: string;
    readonly empty: string;
    readonly docsGroup: string;
    readonly actionsGroup: string;
    readonly copyNpm: string;
    readonly copyBun: string;
    readonly switchLanguage: string;
    readonly toggleTheme: string;
    readonly replayIntro: string;
  };
  readonly dock: {
    readonly top: string;
    readonly terminal: string;
    readonly search: string;
    readonly docs: string;
    readonly intro: string;
    readonly theme: string;
    readonly github: string;
  };
  readonly ctaBanner: {
    readonly eyebrow: string;
    readonly heading: string;
    readonly lead: string;
    readonly docsButton: string;
    readonly deployNote: string;
  };
  readonly footer: {
    readonly builtWith: string;
    readonly docsLink: string;
    readonly providersLink: string;
    readonly sandboxLink: string;
    readonly cliLink: string;
  };
}

export const TRANSLATIONS: Record<Locale, TranslationBundle> = {
  en: {
    langLabel: 'EN',
    htmlLang: 'en',
    metaTitle: 'Cosmew — Open-Source Coding Companion in Your Terminal',
    metaDescription:
      'TypeScript and Bun coding agent harness with direct model APIs, Claude-compatible permissions, OS sandbox, managed MCP, subagents, and durable SQLite sessions.',
    intro: {
      eyebrow: 'HARNESS INITIALIZING',
      subtitle: 'Direct Model APIs · Deterministic Guardrails · Native Binaries',
      skipLabel: 'Skip [Esc]',
      replayLabel: 'Intro',
      logs: [
        '[00.04s] runtime  :: bun 1.4.4 + typescript contracts [OK]',
        '[00.14s] security :: ToolDispatcher + OS Keyring [ARMED]',
        '[00.26s] protocol :: contract v1.110 · mcp + subagents [READY]',
      ],
    },
    nav: {
      docs: 'Docs',
      security: 'Guardrails',
      distribution: 'Global',
      shortcuts: 'Workflow',
      github: 'GitHub',
      searchTrigger: 'Quick Search',
      themeToggleLabel: 'Toggle light or dark site theme',
      langSwitchLabel: 'Switch to Vietnamese',
    },
    hero: {
      statusTag: 'BẢN XEM TRƯỚC · CONTRACT v1.110',
      title: 'Your coding companion, right in the terminal.',
      titlePrefix: 'Your coding companion,',
      titleHighlight: 'right in the terminal.',
      subtitle:
        'Cosmew is an independent TypeScript + Bun coding agent harness. It connects directly to your chosen model APIs and runs its own agent loop, tools, permissions, OS sandbox, MCP servers, and subagents in one crisp fullscreen TUI.',
      primaryCta: 'Read Documentation',
      secondaryCta: 'Explore on GitHub',
      installHeading: 'INSTALL COSMEW',
      copyLabel: 'Copy',
      copiedLabel: 'Copied',
      copiedToast: 'Install command copied to clipboard.',
      numericStats: [
        {label: 'CONTRACT', prefix: 'v1.', value: 110, caption: 'Typed events & schemas'},
        {label: 'NATIVE TARGETS', value: 5, suffix: ' OS', caption: 'macOS, Linux & Windows'},
        {label: 'BUILTIN TOOLS', value: 25, suffix: '+', caption: 'Guarded by ToolDispatcher'},
        {label: 'KEYRING VAULT', value: 100, suffix: '%', caption: 'Zero plaintext secrets'},
      ],
    },
    simulator: {
      windowTitle: 'cosmew — ~/workspace/api-service',
      telemetryBar: 'SQLite WAL · Keyring OK · 14.5 KB Prompt',
      replayStream: 'Replay',
      shiftTabHint: 'Press Shift+Tab or click badge to cycle mode',
      starsOn: 'Stars: ON',
      starsOff: 'Stars: OFF',
      promptText: 'Harden outside-workspace symlink checks before applying patches.',
      thinkingLine: 'Thinking · effort: high · checking packages/security/src/tool-policy.ts',
      allowOnceBtn: '[1] Allow once',
      allowSessionBtn: '[2] Allow session',
      approvedOutput: '$ bun test packages/security  ->  ✓ 38 pass, 0 fail [184ms]',
      approvedToast: 'Patch & test execution approved (38/38 passed).',
      deniedOutput: '✕ Action blocked by /plan read-only policy — switch mode with Shift+Tab',
      deniedToast: 'Blocked by /plan read-only policy.',
      modeChangedToast: 'Switched permission mode to',
      tabs: {
        session: '/chat · Patch & Diff',
        mcp: '/mcp · OAuth & Registry',
        tasks: '/tasks · Subagents',
      },
      footerShortcuts: 'Tab complete · Shift+Tab mode · Ctrl+O details · Ctrl+B background · /help',
    },
    architecture: {
      eyebrow: '01 // ARCHITECTURE',
      heading: 'Built like a real engineering harness, not a wrapper.',
      lead: 'Every subsystem communicates across strict contracts: Core orchestrates, Security decides permissions, Workspace owns filesystem invariants, and Persistence writes durable SQLite state.',
      cells: [
        {
          code: '01',
          icon: 'key',
          tag: 'NHÀ CUNG CẤP & KEYRING',
          title: 'Direct model APIs. Zero external runtime lock-in.',
          description:
            'Connect OpenAI, Anthropic, Gemini, Bedrock, Vertex, Azure, DeepSeek, OpenRouter, or custom gateways via ~/.cosmew/config.toml.',
          detail: 'Keys live in the OS keyring or --env references — never plaintext files.',
        },
        {
          code: '02',
          icon: 'shield',
          tag: 'PERMISSIONS & SANDBOX',
          title: 'Claude-style modes with deterministic enforcement.',
          description:
            'Cycle default, acceptEdits, and plan with Shift+Tab. Repository settings that widen access stay ignored until SHA-256 trusted.',
          detail: 'Optional macOS Seatbelt & Linux Bubblewrap with loopback proxy filtering.',
        },
        {
          code: '03',
          icon: 'cpu',
          tag: 'SUBAGENTS & /TASKS',
          title: 'Delegate parallel work and inspect every child turn.',
          description:
            'Spawn subagents, move long builds to the background with Ctrl+B, switch sibling agents live, and send follow-up instructions with i.',
          detail: 'Finished task logs stay inspectable after restart without auto-replaying.',
        },
        {
          code: '04',
          icon: 'blocks',
          tag: 'QUẢN LÝ MCP',
          title: 'User-scoped MCP with OAuth and lazy tool_search.',
          description:
            'Manage stdio and HTTP servers from ~/.cosmew/mcp.json, browse the official MCP Registry, and resolve auth via cosmew mcp doctor.',
          detail: 'Large tool catalogs defer loading through tool_search and mcp_resource.',
        },
        {
          code: '05',
          icon: 'database',
          tag: 'DURABLE SESSIONS',
          title: 'Resume, fork, compact, and track real context cost.',
          description:
            'SQLite storage preserves interrupted turns safely without blindly re-executing side effects. Measure usage per provider and session.',
          detail: 'Run /usage, /context, and /doctor for live anti-over-optimization audits.',
        },
        {
          code: '06',
          icon: 'terminal',
          tag: 'HEADLESS & SELF-UPDATE',
          title: 'Scriptable CI automation and verified upgrades.',
          description:
            'Drive single tasks with cosmew exec --json for streamed JSONL output or serve ACP over stdio. Upgrade binaries with cosmew update.',
          detail: 'Standalone updates verify SHA256SUMS.txt before atomic replacement.',
        },
      ],
    },
    securitySection: {
      eyebrow: '02 // LONG-TASK ENGINE & SECURITY',
      heading: 'Watch how a long task runs end-to-end inside Cosmew.',
      lead: 'Explore the 3D execution graph from context intake through parallel subagents, zero-bypass ToolDispatcher checks, sandboxed self-healing loops, and durable SQLite persistence.',
      stepPrompt: 'SELECT STAGE TO INSPECT',
      liveBadge: '3D TASK GRAPH · THREE.JS',
      autoPlayLabel: 'Auto-Play',
      pausedLabel: 'Paused',
      replayLabel: 'Replay',
      resetViewLabel: 'Reset 3D',
      orbitHint: 'Drag canvas to orbit · Click any 3D node or timeline stage',
      dispatcherSubheading: '6-STEP TOOLDISPATCHER GUARDRAILS',
    },
    globalSection: {
      eyebrow: '03 // GLOBAL DISTRIBUTION',
      heading: 'Native binaries. Zero runtime friction. Worldwide.',
      lead: 'Cosmew compiles OpenTUI, tree-sitter-bash WASM grammars, and SQLite bindings into standalone platform packages with OIDC Trusted Publishing and SHA-256 verification.',
      provenanceNote: 'Every release matrix publishes SHA256SUMS.txt and verifies binaries via cosmew update.',
      globeHint: 'DRAG TO ROTATE 3D GLOBE · HUB: VIETNAM -> GLOBAL',
      targets: [
        {pkg: 'cosmew-darwin-arm64', arch: 'macOS Apple Silicon', runner: 'macos-14'},
        {pkg: 'cosmew-darwin-x64', arch: 'macOS Intel x86_64', runner: 'macos-15-intel'},
        {pkg: 'cosmew-linux-x64', arch: 'Linux x86_64', runner: 'ubuntu-latest'},
        {pkg: 'cosmew-linux-arm64', arch: 'Linux ARM64', runner: 'ubuntu-24.04-arm'},
        {pkg: 'cosmew-windows-x64', arch: 'Windows x64 (ConPTY)', runner: 'windows-latest'},
      ],
    },
    workflowSection: {
      eyebrow: '04 // TERMINAL WORKFLOW',
      heading: 'Keyboard-first speed from first prompt to code review.',
      lead: 'Use @ for file mentions, $ for skills, and / for commands right inside the prompt composer.',
      commandsTitle: 'Everyday slash commands',
      shortcutsTitle: 'Essential keybindings',
      commands: [
        {keys: '/login · /model · /effort', action: 'Connect accounts, switch providers, and tune reasoning effort.'},
        {
          keys: '/plan · /chat · /review',
          action: 'Explore read-only, implement patches, or review working tree diffs.',
        },
        {keys: '/tasks · /agents · /mcp', action: 'Inspect background shells, subagent transcripts, and MCP servers.'},
        {keys: '/resume · /fork · /compact', action: 'Restore sessions, branch conversations, or compact context.'},
        {keys: '/permissions · /sandbox', action: 'Audit allow/ask/deny rules and toggle OS containment.'},
        {keys: '/usage · /context · /update', action: 'Inspect token attribution, budget alerts, and upgrade CLI.'},
      ],
      shortcuts: [
        {keys: 'Shift+Tab', action: 'Cycle default -> acceptEdits -> plan'},
        {keys: 'Ctrl+O', action: 'Toggle detailed transcript & tool payloads'},
        {keys: 'Ctrl+B', action: 'Move active command to background /tasks'},
        {keys: 'Ctrl+Q', action: 'Toggle native terminal text selection for copy'},
        {keys: 'PgUp / PgDn', action: 'Scroll transcript history smoothly'},
        {keys: 'Esc', action: 'Interrupt current turn or dismiss overlay'},
      ],
    },
    faq: {
      eyebrow: '05 // ENGINEERING FAQ',
      heading: 'Common questions from systems & security reviewers.',
      lead: 'Clear answers about credential storage, untrusted repository settings, multi-model routing, and static website hosting.',
      items: [
        {
          id: 'faq-providers',
          question: 'Does Cosmew proxy traffic through a third-party server or wrap external CLIs?',
          answer:
            'No. Cosmew talks directly from your machine to your configured API endpoints (OpenAI, Anthropic, Gemini, Bedrock, Vertex, Azure, DeepSeek, OpenRouter, Ollama, or custom gateways) and executes all tools locally.',
        },
        {
          id: 'faq-security',
          question: 'Can a cloned repository override my permission mode or auto-run MCP servers?',
          answer:
            'Never silently. Repository .cosmew/settings.json files can only tighten rules by default. Any rule widening access requires explicit approval bound to its SHA-256 hash, and repository MCP files are never auto-launched.',
        },
        {
          id: 'faq-sandbox',
          question: 'How does the optional OS sandbox protect secrets and local networks?',
          answer:
            'Enabling /sandbox runs commands under macOS Seatbelt or Linux Bubblewrap, restricting writes to the workspace, denying ~/.ssh and ~/.aws reads, and routing HTTP/HTTPS through a loopback proxy that blocks private IP resolution.',
        },
        {
          id: 'faq-deploy',
          question: 'Can I host this documentation portal under a university subdomain or subpath?',
          answer:
            'Yes. Building apps/web with PUBLIC_SITE_URL and optional PUBLIC_BASE_PATH emits a pure static bundle with Pagefind offline search ready for any university subdomain, subpath, Cloudflare Pages, or GitHub Pages.',
        },
      ],
    },
    commandPalette: {
      title: 'Cosmew Quick Command Palette',
      placeholder: 'Jump to docs, copy install command, or run an action...',
      empty: 'No matching command or documentation page.',
      docsGroup: 'Documentation',
      actionsGroup: 'Quick Actions',
      copyNpm: 'Copy npm install command',
      copyBun: 'Copy bun install command',
      switchLanguage: 'Switch to Tiếng Việt (/vi/)',
      toggleTheme: 'Toggle Dark / Light theme',
      replayIntro: 'Replay Boot Intro animation',
    },
    dock: {
      top: 'Top',
      terminal: 'TUI Demo',
      search: 'Search ⌘K',
      docs: 'Docs',
      intro: 'Replay Intro',
      theme: 'Theme',
      github: 'GitHub',
    },
    ctaBanner: {
      eyebrow: '06 // START BUILDING',
      heading: 'Deploy Cosmew locally in under a minute.',
      lead: 'Open your repository, verify folder trust, choose a theme, and stay in complete control of every edit and command.',
      docsButton: 'Open Full Guide',
      deployNote:
        'Documentation & website deploy cleanly to any subdomain, subpath, Cloudflare Pages, or GitHub Pages.',
    },
    footer: {
      builtWith: 'Cosmew · TypeScript & Bun Coding Agent Harness · MIT-ready Web Docs',
      docsLink: 'Getting Started',
      providersLink: 'Providers & Auth',
      sandboxLink: 'Permissions & Sandbox',
      cliLink: 'Headless CLI & Deploy',
    },
  },
  vi: {
    langLabel: 'VI',
    htmlLang: 'vi',
    metaTitle: 'Cosmew — Trợ Lý Lập Trình Mã Nguồn Mở Ngay Trong Terminal',
    metaDescription:
      'Coding agent harness viết bằng TypeScript & Bun: kết nối trực tiếp API các model, mô hình quyền chuẩn Claude Code, Sandbox OS, MCP và Subagents bền vững.',
    intro: {
      eyebrow: 'ĐANG KHỞI TẠO HARNESS',
      subtitle: 'Gọi API Trực Tiếp · Bảo Mật Xác Định · Binary Bản Địa',
      skipLabel: 'Bỏ qua [Esc]',
      replayLabel: 'Intro',
      logs: [
        '[00.04s] runtime  :: bun 1.4.4 + typescript contracts [OK]',
        '[00.14s] security :: ToolDispatcher + OS Keyring [SẴN SÀNG]',
        '[00.26s] protocol :: contract v1.110 · mcp + subagents [CHẠY]',
      ],
    },
    nav: {
      docs: 'Tài liệu',
      security: 'Bảo mật',
      distribution: 'Toàn cầu',
      shortcuts: 'Phím tắt',
      github: 'GitHub',
      searchTrigger: 'Tìm nhanh',
      themeToggleLabel: 'Đổi giao diện Sáng hoặc Tối cho trang web',
      langSwitchLabel: 'Chuyển sang Tiếng Anh',
    },
    hero: {
      statusTag: 'BẢN XEM TRƯỚC · CONTRACT v1.110',
      title: 'Người bạn đồng hành lập trình, ngay trong terminal.',
      titlePrefix: 'Người bạn đồng hành lập trình,',
      titleHighlight: 'ngay trong terminal.',
      subtitle:
        'Cosmew là coding agent harness độc lập xây dựng trên TypeScript và Bun. Công cụ kết nối trực tiếp tới API model bạn chọn, tự vận hành vòng lặp agent, tool, phân quyền, sandbox OS, MCP và subagents trong một giao diện terminal toàn màn hình.',
      primaryCta: 'Đọc Tài liệu',
      secondaryCta: 'Xem trên GitHub',
      installHeading: 'CÀI ĐẶT COSMEW',
      copyLabel: 'Sao chép',
      copiedLabel: 'Đã chép',
      copiedToast: 'Đã sao chép câu lệnh cài đặt vào bộ nhớ tạm.',
      numericStats: [
        {label: 'CONTRACT', prefix: 'v1.', value: 110, caption: 'Kiểu sự kiện & schema chặt'},
        {label: 'NỀN TẢNG', value: 5, suffix: ' OS', caption: 'macOS, Linux & Windows'},
        {label: 'CÔNG CỤ LÕI', value: 25, suffix: '+', caption: 'Đi qua chốt ToolDispatcher'},
        {label: 'LƯU KHÓA', value: 100, suffix: '%', caption: 'Tuyệt đối không plaintext'},
      ],
    },
    simulator: {
      windowTitle: 'cosmew — ~/workspace/api-service',
      telemetryBar: 'SQLite WAL · Keyring OK · Prompt 14.5 KB',
      replayStream: 'Chạy lại',
      shiftTabHint: 'Nhấn Shift+Tab hoặc bấm vào nhãn để xoay chế độ',
      starsOn: 'Sao nền: BẬT',
      starsOff: 'Sao nền: TẮT',
      promptText: 'Siết chặt kiểm tra symlink ngoài workspace trước khi chạy apply_patch.',
      thinkingLine: 'Suy luận · effort: high · đang kiểm tra packages/security/src/tool-policy.ts',
      allowOnceBtn: '[1] Duyệt lần này',
      allowSessionBtn: '[2] Duyệt cả phiên',
      approvedOutput: '$ bun test packages/security  ->  ✓ 38 đạt, 0 lỗi [184ms]',
      approvedToast: 'Đã duyệt bản vá & vượt qua 38/38 test bảo mật.',
      deniedOutput: '✕ Bị chặn bởi chế độ chỉ đọc /plan — nhấn Shift+Tab để chuyển chế độ',
      deniedToast: 'Thao tác bị từ chối bởi chế độ chỉ đọc /plan.',
      modeChangedToast: 'Đã chuyển chế độ quyền sang',
      tabs: {
        session: '/chat · Sửa & Diff',
        mcp: '/mcp · OAuth & Registry',
        tasks: '/tasks · Subagents',
      },
      footerShortcuts: 'Tab gợi ý · Shift+Tab đổi mode · Ctrl+O chi tiết · Ctrl+B chạy nền · /help',
    },
    architecture: {
      eyebrow: '01 // KIẾN TRÚC LÕI',
      heading: 'Thiết kế như một harness kỹ thuật thực thụ, không phải wrapper.',
      lead: 'Mỗi phân hệ giao tiếp qua contract chặt chẽ: Core điều phối, Security quyết định quyền, Workspace kiểm soát hệ thống file, và Persistence ghi trạng thái SQLite bền vững.',
      cells: [
        {
          code: '01',
          icon: 'key',
          tag: 'NHÀ CUNG CẤP & KEYRING',
          title: 'Gọi trực tiếp API model. Không khoá chặt vào một hãng.',
          description:
            'Kết nối OpenAI, Anthropic, Gemini, Bedrock, Vertex, Azure, DeepSeek, OpenRouter hoặc gateway riêng qua ~/.cosmew/config.toml.',
          detail: 'API key lưu an toàn trong OS keyring hoặc biến môi trường --env, tuyệt đối không lưu chữ thường.',
        },
        {
          code: '02',
          icon: 'shield',
          tag: 'QUYỀN & SANDBOX',
          title: 'Cơ chế phân quyền kiểu Claude Code với kiểm soát xác định.',
          description:
            'Xoay vòng default, acceptEdits và plan bằng Shift+Tab. Cấu hình trong repo nếu nới quyền sẽ bị bỏ qua tới khi duyệt đúng mã SHA-256.',
          detail: 'Tuỳ chọn bật macOS Seatbelt & Linux Bubblewrap kèm proxy lọc domain loopback.',
        },
        {
          code: '03',
          icon: 'cpu',
          tag: 'SUBAGENTS & /TASKS',
          title: 'Ủy quyền tác vụ song song và soi từng lượt chạy của agent con.',
          description:
            'Khởi tạo subagents, đẩy lệnh build chạy lâu xuống nền bằng Ctrl+B, chuyển qua lại giữa các agent con và gửi thêm chỉ thị bằng phím i.',
          detail: 'Nhật ký tác vụ đã xong vẫn xem lại được sau khi khởi động lại, không tự chạy lại ngầm.',
        },
        {
          code: '04',
          icon: 'blocks',
          tag: 'QUẢN LÝ MCP',
          title: 'Quản lý MCP cấp người dùng có OAuth và tool_search tải lười.',
          description:
            'Điều phối server stdio và HTTP từ ~/.cosmew/mcp.json, tra cứu MCP Registry chính thức và kiểm tra chẩn đoán qua cosmew mcp doctor.',
          detail: 'Danh mục tool lớn tự động tải lười qua tool_search và mcp_resource để tiết kiệm ngữ cảnh.',
        },
        {
          code: '05',
          icon: 'database',
          tag: 'PHIÊN BỀN VỮNG',
          title: 'Khôi phục, rẽ nhánh, nén ngữ cảnh và đo chi phí thực.',
          description:
            'SQLite lưu trọn vẹn bằng chứng tool khi bị ngắt quãng mà không chạy lại tác vụ gây tác dụng phụ. Theo dõi chi phí và quota từng provider.',
          detail: 'Dùng /usage, /context và /doctor để kiểm toán hiệu quả tối ưu token trực tiếp.',
        },
        {
          code: '06',
          icon: 'terminal',
          tag: 'HEADLESS & TỰ CẬP NHẬT',
          title: 'Tự động hoá CI/CD và nâng cấp có kiểm chứng SHA-256.',
          description:
            'Chạy tác vụ tự động qua cosmew exec --json xuất luồng JSONL hoặc phục vụ giao thức ACP qua stdio. Tự nâng cấp gọn bằng cosmew update.',
          detail: 'Bản binary độc lập đối chiếu chữ ký SHA256SUMS.txt trước khi thay thế nguyên tử.',
        },
      ],
    },
    securitySection: {
      eyebrow: '02 // LUỒNG TASK DÀI & BẢO MẬT',
      heading: 'Theo dõi trọn vẹn vòng đời một task dài trong không gian 3D.',
      lead: 'Tương tác với đồ thị thực thi 3D: từ bước nạp ngữ cảnh, tách nhánh subagents song song, hội tụ qua chốt ToolDispatcher, vòng lặp tự sửa trong Sandbox đến lưu bền vững SQLite WAL.',
      stepPrompt: 'CHỌN CHẶNG BẢO MẬT ĐỂ SOI',
      liveBadge: 'ĐỒ THỊ TASK 3D · THREE.JS',
      autoPlayLabel: 'Tự chạy',
      pausedLabel: 'Tạm dừng',
      replayLabel: 'Chạy lại',
      resetViewLabel: 'Đặt lại góc',
      orbitHint: 'Kéo để xoay góc nhìn 3D · Bấm vào khối 3D hoặc mốc thời gian',
      dispatcherSubheading: '6 LỚP KIỂM SOÁT CỦA TOOLDISPATCHER',
    },
    globalSection: {
      eyebrow: '03 // PHÁT HÀNH TOÀN CẦU',
      heading: 'Binary bản địa. Không phụ thuộc runtime. Sẵn sàng toàn cầu.',
      lead: 'Cosmew đóng gói OpenTUI, ngữ pháp tree-sitter-bash WASM và SQLite thành 5 gói binary riêng biệt theo hệ điều hành với chữ ký OIDC Trusted Publishing.',
      provenanceNote: 'Mỗi bản phát hành công bố SHA256SUMS.txt và xác thực nguyên tử qua lệnh cosmew update.',
      globeHint: 'KÉO CHUỘT ĐỂ XOAY ĐỊA CẦU 3D · TỪ VIỆT NAM RA TOÀN CẦU',
      targets: [
        {pkg: 'cosmew-darwin-arm64', arch: 'macOS Apple Silicon', runner: 'macos-14'},
        {pkg: 'cosmew-darwin-x64', arch: 'macOS Intel x86_64', runner: 'macos-15-intel'},
        {pkg: 'cosmew-linux-x64', arch: 'Linux x86_64', runner: 'ubuntu-latest'},
        {pkg: 'cosmew-linux-arm64', arch: 'Linux ARM64', runner: 'ubuntu-24.04-arm'},
        {pkg: 'cosmew-windows-x64', arch: 'Windows x64 (ConPTY)', runner: 'windows-latest'},
      ],
    },
    workflowSection: {
      eyebrow: '04 // QUY TRÌNH TERMINAL',
      heading: 'Tốc độ ưu tiên bàn phím từ câu lệnh đầu đến bước review code.',
      lead: 'Gõ @ để chèn tên file, $ để gọi skill và / để mở bảng lệnh ngay trong khung soạn thảo.',
      commandsTitle: 'Các lệnh slash thường dùng',
      shortcutsTitle: 'Phím tắt thiết yếu',
      commands: [
        {keys: '/login · /model · /effort', action: 'Đăng nhập tài khoản, đổi model và chỉnh mức độ suy luận.'},
        {keys: '/plan · /chat · /review', action: 'Khảo sát chỉ đọc, lập trình sửa code hoặc review thay đổi Git.'},
        {keys: '/tasks · /agents · /mcp', action: 'Quản lý tiến trình nền, hội thoại subagent và máy chủ MCP.'},
        {keys: '/resume · /fork · /compact', action: 'Mở lại phiên cũ, rẽ nhánh hội thoại hoặc nén ngữ cảnh.'},
        {keys: '/permissions · /sandbox', action: 'Kiểm tra luật allow/ask/deny và bật tắt Sandbox OS.'},
        {keys: '/usage · /context · /update', action: 'Xem thống kê token, giới hạn context và cập nhật phiên bản.'},
      ],
      shortcuts: [
        {keys: 'Shift+Tab', action: 'Xoay vòng chế độ default -> acceptEdits -> plan'},
        {keys: 'Ctrl+O', action: 'Mở rộng hoặc thu gọn chi tiết tool trong transcript'},
        {keys: 'Ctrl+B', action: 'Chuyển lệnh đang chạy xuống nền trong /tasks'},
        {keys: 'Ctrl+Q', action: 'Bật/tắt chế độ bôi đen chữ gốc của terminal để copy'},
        {keys: 'PgUp / PgDn', action: 'Cuộn lịch sử hội thoại nhanh và mượt'},
        {keys: 'Esc', action: 'Ngắt lượt suy luận đang chạy hoặc đóng bảng phủ hiện tại'},
      ],
    },
    faq: {
      eyebrow: '05 // GIẢI ĐÁP KỸ THUẬT',
      heading: 'Câu hỏi thường gặp về kiến trúc, bảo mật & triển khai.',
      lead: 'Thông tin minh bạch về cách Cosmew bảo vệ khoá API, kiểm soát cấu hình trong repository và xuất bản trang tài liệu.',
      items: [
        {
          id: 'faq-providers',
          question: 'Cosmew có đẩy dữ liệu qua máy chủ trung gian hay gọi bọc CLI của hãng khác không?',
          answer:
            'Không. Cosmew kết nối thẳng từ máy bạn tới API bạn cấu hình (OpenAI, Anthropic, Gemini, Bedrock, Vertex, Azure, DeepSeek, OpenRouter, Ollama hoặc custom gateway) và tự chạy toàn bộ công cụ cục bộ.',
        },
        {
          id: 'faq-security',
          question: 'Repository vừa clone có thể tự ý nới quyền hoặc âm thầm chạy MCP server không?',
          answer:
            'Tuyệt đối không. File .cosmew/settings.json trong repo chỉ được phép siết chặt quyền mặc định; mọi quy tắc nới quyền đều bị bỏ qua tới khi bạn duyệt đúng mã băm SHA-256, và file MCP trong repo không bao giờ tự khởi chạy.',
        },
        {
          id: 'faq-sandbox',
          question: 'Sandbox OS bảo vệ khoá bí mật và mạng nội bộ như thế nào?',
          answer:
            'Khi bật /sandbox, lệnh chạy trong macOS Seatbelt hoặc Linux Bubblewrap: khoá ghi ngoài workspace, chặn đọc ~/.ssh và ~/.aws, đồng thời mọi kết nối HTTP/HTTPS phải qua proxy loopback chặn dải IP nội bộ.',
        },
        {
          id: 'faq-deploy',
          question: 'Website này có dễ xuất bản lên subdomain hoặc thư mục con của trường đại học không?',
          answer:
            'Có. Chỉ cần chạy build với PUBLIC_SITE_URL và PUBLIC_BASE_PATH (nếu chạy trong thư mục con), toàn bộ trang tĩnh + tìm kiếm Pagefind sẵn sàng chạy trên Nginx của trường, Cloudflare Pages hoặc GitHub Pages.',
        },
      ],
    },
    commandPalette: {
      title: 'Bảng Lệnh Nhanh Cosmew',
      placeholder: 'Tìm nhanh trang tài liệu, chép lệnh cài đặt hoặc chạy thao tác...',
      empty: 'Không tìm thấy trang hoặc lệnh phù hợp.',
      docsGroup: 'Tài liệu kỹ thuật',
      actionsGroup: 'Thao tác nhanh',
      copyNpm: 'Sao chép lệnh cài npm',
      copyBun: 'Sao chép lệnh cài bun',
      switchLanguage: 'Switch to English (/)',
      toggleTheme: 'Đổi giao diện Sáng / Tối',
      replayIntro: 'Phát lại màn Boot Intro',
    },
    dock: {
      top: 'Đầu trang',
      terminal: 'Demo TUI',
      search: 'Tìm ⌘K',
      docs: 'Tài liệu',
      intro: 'Xem Intro',
      theme: 'Giao diện',
      github: 'GitHub',
    },
    ctaBanner: {
      eyebrow: '06 // BẮT ĐẦU NGAY',
      heading: 'Triển khai Cosmew trên máy bạn chỉ trong chưa đầy một phút.',
      lead: 'Mở thư mục dự án, xác nhận độ tin cậy, chọn theme yêu thích và giữ toàn quyền kiểm soát từng dòng code được sửa.',
      docsButton: 'Xem Hướng Dẫn Đầy Đủ',
      deployNote:
        'Website và tài liệu hỗ trợ xuất bản tĩnh lên subdomain trường học, Cloudflare Pages hoặc GitHub Pages.',
    },
    footer: {
      builtWith: 'Cosmew · Harness Coding Agent TypeScript & Bun · Tài liệu Web Song Ngữ',
      docsLink: 'Bắt đầu nhanh',
      providersLink: 'Nhà cung cấp & Xác thực',
      sandboxLink: 'Quyền & Sandbox',
      cliLink: 'CLI Tự động & Triển khai',
    },
  },
};
