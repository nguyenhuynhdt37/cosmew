import {
  PUBLIC_BUILTIN_TOOLS_COUNT,
  PUBLIC_CONTRACT_VERSION,
  PUBLIC_HOOK_EVENTS_COUNT,
  PUBLIC_RELEASE_VERSION,
  PUBLIC_SQLITE_SCHEMA_VERSION,
} from './site-config';
import type {LandingCopyLocale} from './landing-copy-types';

export const LANDING_COPY_VI: LandingCopyLocale = {
  title: 'Cosmew — Trợ lý lập trình terminal có OS sandbox, MCP & tạo ảnh đa tài khoản',
  description:
    'Coding agent mã nguồn mở viết bằng TypeScript & Bun chạy ngay trong terminal. Gọi trực tiếp API mô hình, phân quyền kiểu Claude Code, sandbox Seatbelt/Bubblewrap, MCP Studio và tạo ảnh đa tài khoản 4 tầng.',
  skip: 'Chuyển tới nội dung chính',
  nav: {
    ariaLabel: 'Điều hướng chính',
    terminal: 'TUI Tương tác',
    features: 'Năng lực',
    security: 'Bảo mật',
    providers: 'Nhà cung cấp',
    faq: 'Hỏi đáp',
    docs: 'Tài liệu',
    search: 'Tìm kiếm',
    language: 'English',
    theme: 'Chuyển giao diện sáng hoặc tối',
    github: 'Cosmew trên GitHub',
  },
  hero: {
    releaseLabel: `v${PUBLIC_RELEASE_VERSION} · Contract ${PUBLIC_CONTRACT_VERSION} · ${PUBLIC_BUILTIN_TOOLS_COUNT} Công cụ`,
    headingLead: 'Trợ lý lập trình chuẩn xác ',
    headingAccent: 'ngay trong terminal của bạn.',
    intro:
      'Kết nối thẳng các tài khoản mô hình bạn đang dùng. Rà soát diff rõ ràng, định tuyến tạo ảnh đa tài khoản, kết nối máy chủ MCP và kiểm soát chặt quyền hệ điều hành trước khi thay đổi bất kỳ tệp nào.',
    installCta: 'Cài đặt Cosmew',
    tryCta: 'Trải nghiệm TUI Tương tác',
    installTabsLabel: 'Các phương thức cài đặt',
    copyLabel: 'Sao chép lệnh cài đặt',
    copiedLabel: 'Đã sao chép lệnh',
    copyFailedLabel: 'Hãy chọn lệnh để sao chép thủ công',
    metricsAriaLabel: 'Các thông số kỹ thuật đã kiểm chứng của Cosmew',
    metrics: [
      {
        value: `${PUBLIC_BUILTIN_TOOLS_COUNT}`,
        label: 'Công cụ tích hợp',
        detail: 'Đi qua chốt ToolDispatcher',
      },
      {
        value: `${PUBLIC_HOOK_EVENTS_COUNT}`,
        label: 'Sự kiện Hook',
        detail: 'Command, HTTP, prompt & agent',
      },
      {
        value: '4 tầng',
        label: 'Định tuyến tạo ảnh',
        detail: 'Đa tài khoản ADR 0200',
      },
      {
        value: 'OS Sandbox',
        label: 'Seatbelt & bwrap',
        detail: 'Proxy giới hạn theo tên miền',
      },
    ],
  },
  studio: {
    eyebrow: 'Studio TUI Tương tác',
    title: 'Dùng thử luồng làm việc terminal trực tiếp trên trình duyệt.',
    description:
      'Xoay chế độ quyền bằng Shift+Tab, duyệt bản vá diff, tìm công cụ MCP tải lười hoặc điều phối subagent chạy nền. Chạy mô phỏng hoàn toàn cục bộ, không gửi yêu cầu ra ngoài.',
    frameLabel: 'Khung mô phỏng TUI tương tác Cosmew',
    shortcutsHeading: 'Phím & lệnh thử nhanh',
    shortcuts: [
      {key: 'Shift+Tab', label: 'Đổi chế độ quyền'},
      {key: '/help', label: 'Danh mục lệnh'},
      {key: '/image-model', label: 'Chọn model ảnh'},
      {key: '/permissions', label: 'Luật phân quyền'},
      {key: '/mcp', label: 'MCP Studio'},
      {key: '/tasks', label: 'Tác vụ nền & agent'},
    ],
  },
  bento: {
    eyebrow: 'Kiến trúc & Năng lực',
    title: 'Thiết kế cho công việc mã nguồn chuyên sâu.',
    description:
      'Mọi phân hệ — từ sinh ảnh đa tài khoản, điểm lưu SQLite WAL cho tới khám phá MCP tải lười — vận hành thống nhất trong một runtime có thể kiểm toán.',
    routingLabel: 'Định tuyến đa tài khoản 4 tầng (ADR 0200)',
    routingSteps: ['Ghim / Config', 'Tài khoản hiện tại', 'Xếp hạng Tầng 1–4', 'Fail-Explicit'],
    routingGuarantees: ['/image-model', 'Kiểm tra magic bytes', 'Ghi nguyên tử openat'],
    ecosystemTiles: [
      {code: 'tool_search', label: 'Tải lười MCP', detail: 'Nạp danh mục công cụ lớn theo nhu cầu'},
      {code: 'mcp_resource', label: 'Đọc tài nguyên MCP', detail: 'Truy cập URI máy chủ qua cổng quyền'},
      {code: '0600 vault', label: 'Khoá file 0600', detail: 'AES-256-GCM không bão popup Keychain'},
      {
        code: `${PUBLIC_HOOK_EVENTS_COUNT} hooks`,
        label: 'Hook & Plugin',
        detail: 'Plugin duyệt hash & cài npm có quản lý',
      },
    ],
    cards: [
      {
        id: 'image-gen',
        eyebrow: 'ADR 0200 · Công cụ tích hợp #30',
        title: 'Tạo ảnh đa tài khoản (generate_image)',
        description:
          'Sinh tài sản đồ hoạ trực tiếp vào dự án bằng mọi tài khoản đã đăng nhập — ngay cả khi model chat hiện tại chỉ xử lý văn bản. Hỗ trợ Google Gemini Nano Banana, OpenAI gpt-image, OpenRouter, xAI và 9Router với xếp hạng 4 tầng tất định, kiểm tra magic bytes và ghi tệp nguyên tử openat chống symlink escape.',
        slug: 'models-and-effort',
        linkLabel: 'Tài liệu mô hình & tạo ảnh',
        tags: ['Gemini Nano Banana', 'OpenAI gpt-image', 'OpenRouter', 'xAI', '9Router'],
      },
      {
        id: 'terminal-ui',
        eyebrow: 'Giao diện Solid bản địa',
        title: 'Native Solid Terminal UI',
        description:
          'Chuyển mượt giữa không gian toàn màn hình và lịch sử cuộn inline. Tích hợp phím Vim, 4 bảng màu sáng/tối tinh chỉnh, song ngữ EN/VI và tốc độ khởi động nhanh gọn.',
        slug: 'terminal-ui',
        linkLabel: 'Tài liệu giao diện TUI',
        tags: ['Toàn màn hình & inline', 'Chế độ Vim', 'Song ngữ EN / VI', '4 giao diện'],
      },
      {
        id: 'sessions',
        eyebrow: `SQLite Schema v${PUBLIC_SQLITE_SCHEMA_VERSION} WAL`,
        title: 'Phiên SQLite & Điểm lưu Checkpoints',
        description:
          'Lưu bền vững hội thoại phân nhóm theo dự án với /resume, /fork và thẻ phiên đang chạy. Xem diff trực tiếp và hoàn tác các chỉnh sửa đã theo dõi bằng checkpoint.',
        slug: 'sessions',
        linkLabel: 'Phiên làm việc & điểm lưu',
        tags: ['/resume', '/fork', 'restore_checkpoint'],
      },
      {
        id: 'subagents',
        eyebrow: 'Thực thi song song',
        title: 'Subagent cô lập & Tác vụ nền',
        description:
          'Giao phần việc khảo sát hoặc sửa mã cho subagent trong Git worktree tách biệt và đẩy bộ test nặng xuống nền bằng Ctrl+B trong khi theo dõi tiến độ trực tiếp.',
        slug: 'background-tasks',
        linkLabel: 'Tài liệu tác vụ nền',
        tags: ['Git worktree', 'Ctrl+B shell', '/tasks'],
      },
      {
        id: 'headless',
        eyebrow: 'CI, Script & IDE',
        title: 'CLI Headless & Cầu nối ACP',
        description:
          'Tự động hoá review và tác vụ CI qua cosmew exec --json với luồng JSONL định kiểu, giới hạn số lượt chạy và cầu nối Agent Client Protocol (ACP) cho trình soạn thảo.',
        slug: 'cli-and-automation',
        linkLabel: 'Tài liệu CLI & tự động hoá',
        tags: ['cosmew exec --json', 'Luồng JSONL', 'ACP stdio'],
      },
      {
        id: 'ecosystem',
        eyebrow: 'Mở rộng & Bảo mật không phiền toái',
        title: `MCP Studio, Skills, Plugins & ${PUBLIC_HOOK_EVENTS_COUNT} Hook vòng đời`,
        description:
          'Kết nối máy chủ MCP stdio/HTTP của người dùng với tool_search tải lười và mcp_resource. Bí mật nằm trong vault AES-256-GCM dùng khoá file 0600 (ADR 0199) xoá bỏ bão hộp thoại mật khẩu macOS Keychain, đi kèm skills, plugin npm quản lý chặt và 20 sự kiện hook.',
        slug: 'mcp-and-subagents',
        linkLabel: 'Tài liệu MCP, hooks & plugins',
        tags: ['tool_search', 'mcp_resource', 'OAuth + vault 0600', 'Plugin npm'],
      },
    ],
  },
  security: {
    eyebrow: 'Kiến trúc Bảo mật & Cô lập',
    title: 'Kiểm soát tập trung, không đường gọi vòng.',
    intro:
      'Mọi công cụ tích hợp, tác nhân con và lời gọi MCP đều phải đi qua chốt kiểm duyệt ToolDispatcher duy nhất. Tệp cấu hình trong repository luôn bị coi là dữ liệu không tin cậy cho tới khi bạn duyệt đúng mã băm SHA-256.',
    linkLabel: 'Đọc kiến trúc phân quyền & sandbox',
    pillars: [
      {
        id: 'dispatcher',
        code: '01',
        badge: 'Chốt duy nhất',
        title: 'Single-Gate ToolDispatcher',
        description:
          'Mọi lệnh gọi đi trọn chu trình validate → normalize → policy → approve → revalidate → audit → redact. Tuyệt đối không có lối rẽ tắt nào vượt cổng.',
      },
      {
        id: 'permissions',
        code: '02',
        badge: 'deny > ask > allow',
        title: 'Chế độ quyền & Luật chuẩn Claude Code',
        description:
          'Xoay nhanh giữa default, acceptEdits và chỉ đọc plan bằng Shift+Tab, hoặc dùng bypassPermissions khi cần. Mọi quyền tạm tự động thu hồi ngay khi siết luật.',
      },
      {
        id: 'sandbox',
        code: '03',
        badge: 'Đóng chặt khi lỗi',
        title: 'OS Sandbox (Seatbelt & Bubblewrap)',
        description:
          'Cô lập tuỳ chọn bằng macOS Seatbelt và Linux Bubblewrap đi qua proxy HTTP/CONNECT giới hạn theo tên miền; luôn khoá chặt .git, .cosmew và các tệp bí mật.',
      },
      {
        id: 'vault',
        code: '04',
        badge: 'ADR 0199 + Cổng tin cậy',
        title: 'Vault khoá file 0600 không bão popup & Duyệt repo theo hash',
        description:
          'Credential mã hoá AES-256-GCM với khoá ~/.cosmew/vault.key (0600) loại bỏ bão hộp thoại Keychain macOS. Tệp settings nới quyền trong repo buộc duyệt đúng SHA-256.',
      },
    ],
    traceEyebrow: 'Đồ thị Thực thi 3D Tương tác',
    traceTitle: 'Khám phá trực tiếp vòng đời công cụ 6 giai đoạn',
    traceCaption:
      'Xoay đồ thị 3D hoặc bấm từng nút để theo dõi cách nạp ngữ cảnh, subagent song song, chốt ToolDispatcher, kiểm thử trong sandbox OS và lưu bền vững SQLite WAL liên kết chặt chẽ.',
  },
  providers: {
    eyebrow: 'Kết nối Mô hình Trực tiếp',
    title: 'Dùng tài khoản, đám mây hoặc gateway của chính bạn.',
    intro:
      'Cosmew gọi thẳng API của nhà cung cấp và tự vận hành vòng lặp agent — tuyệt đối không bọc hay uỷ thác cho tiến trình agent bên ngoài. Hỗ trợ khoá API, OAuth và endpoint tương thích.',
    linkLabel: 'Xem danh sách nhà cung cấp & đăng nhập',
    highlightedProvider: '9Router',
    groups: [
      {
        id: 'direct',
        eyebrow: '01 · API Bản địa & OAuth',
        title: 'Các nhà cung cấp trực tiếp & OAuth',
        description:
          'Hỗ trợ đầy đủ streaming, gọi công cụ, điều chỉnh mức effort suy luận và chuyển đổi linh hoạt giữa nhiều tài khoản.',
        providers: ['Anthropic', 'OpenAI / ChatGPT OAuth', 'Google Gemini', 'xAI Grok', 'DeepSeek'],
      },
      {
        id: 'cloud',
        eyebrow: '02 · Đám mây Doanh nghiệp',
        title: 'Bộ kết nối Enterprise Cloud',
        description:
          'Vận hành ngay trong hạ tầng thanh toán, phân quyền IAM và vùng lưu trữ dữ liệu doanh nghiệp theo giao thức gốc.',
        providers: ['Azure OpenAI', 'Amazon Bedrock', 'Google Vertex AI'],
      },
      {
        id: 'gateways',
        eyebrow: '03 · Gateway & Cục bộ',
        title: 'Router đa mô hình, Local & Endpoint riêng',
        description:
          'Định tuyến cả tác vụ mã nguồn lẫn tạo ảnh qua các bộ tổng hợp mô hình, runtime cục bộ hoặc gateway tương thích OpenAI.',
        providers: ['OpenRouter', '9Router', 'Ollama / Ollama Cloud', 'Gateway tương thích OpenAI tuỳ chỉnh'],
      },
    ],
  },
  faqSection: {
    eyebrow: 'Câu hỏi thường gặp',
    title: 'Những điểm quan trọng trước khi cài đặt.',
    subtitle: 'Giải đáp ngắn gọn, rõ ràng về cơ chế bảo mật, sandbox, tạo ảnh đa tài khoản, vault và kết nối mô hình.',
  },
  faqs: [
    {
      question: 'Cosmew bảo vệ mã nguồn và bí mật thế nào khi chạy lệnh shell?',
      answer:
        'Mọi lời gọi công cụ đều đi qua chốt ToolDispatcher duy nhất áp dụng luật deny > ask > allow và chế độ quyền (default, acceptEdits, chỉ đọc plan). Khi bật sandbox OS bằng /sandbox, macOS Seatbelt hoặc Linux Bubblewrap giới hạn quyền ghi trong thư mục tin cậy, che chặt .git, .cosmew cùng tệp nhạy cảm, và lọc kết nối mạng qua proxy loopback theo danh sách tên miền. Nếu sandbox lỗi, lệnh dừng cứng chứ không tự chạy trần.',
    },
    {
      question: 'Công cụ tạo ảnh đa tài khoản (generate_image) chọn mô hình theo thứ tự nào?',
      answer:
        'Cosmew phân giải ứng viên tất định trên tất cả tài khoản đủ điều kiện theo thứ tự: tham số explicit → lựa chọn ghim /image-model → cấu hình [model_routing] trong ~/.cosmew/config.toml → tài khoản phiên hiện tại → xếp hạng 4 tầng (Gemini/Vertex, OpenAI/Azure, OpenRouter & gateway tuỳ chỉnh như 9Router, rồi xAI). Mặc định fail-explicit không âm thầm gọi sang tài khoản khác, xác thực magic bytes base64 và ghi nguyên tử openat an toàn với symlink.',
    },
    {
      question: 'Vì sao Cosmew dùng khoá file 0600 trên macOS thay vì hỏi Apple Keychain liên tục?',
      answer:
        'Theo ADR 0199, các binary CLI ký khác nhau sau khi nâng cấp hoặc chạy bản dev bằng Bun khiến macOS Keychain bật hàng chục hộp thoại mật khẩu liên tiếp. Cosmew mã hoá toàn bộ API key và OAuth token trong ~/.cosmew/vault.v1.enc (AES-256-GCM) mở bằng khoá 32 byte tại ~/.cosmew/vault.key (quyền 0600 trong thư mục 0700) — tương đương mức bảo vệ khoá SSH và không gây bão popup. Bạn vẫn có thể bật lại Keychain qua COSMEW_VAULT_BACKEND=keychain.',
    },
    {
      question: 'Một repository vừa clone có thể tự chạy máy chủ MCP hoặc nới lỏng quyền của tôi không?',
      answer:
        'Không bao giờ. Mọi tệp cấu hình trong repository đều bị xem là dữ liệu không tin cậy. File .cosmew/settings.json của dự án chỉ được siết chặt quyền; mọi quy tắc nới quyền bị bỏ qua cho tới khi bạn duyệt đúng nội dung theo mã băm SHA-256 trên TTY tương tác. Máy chủ MCP khai báo trong repo không bao giờ tự khởi chạy — chỉ ~/.cosmew/mcp.json của người dùng và plugin đã duyệt hash mới được chạy.',
    },
    {
      question: 'Cosmew có gọi ngầm các CLI coding agent khác bên dưới không?',
      answer:
        'Tuyệt đối không. Cosmew gọi trực tiếp API của nhà cung cấp mô hình (Anthropic, OpenAI, ChatGPT OAuth, Google Gemini, Azure, Bedrock, Vertex AI, OpenRouter, 9Router, Ollama và gateway riêng) rồi tự điều phối vòng lặp agent TypeScript & Bun, chính sách quyền, lịch sử SQLite v17 và toàn bộ 30 công cụ tích hợp.',
    },
    {
      question: 'Tôi có thể chạy Cosmew trong pipeline CI, script hoặc tích hợp với IDE không?',
      answer:
        'Có. Dùng cosmew exec --json để chạy tự động không cần giao diện với sự kiện JSONL có cấu trúc, --permission-mode, --allowedTools và giới hạn lượt chạy (mọi thao tác cần hỏi TTY sẽ bị từ chối ngay). Ngoài ra, Cosmew tích hợp cầu nối Agent Client Protocol (ACP) qua stdio và web companion chạy trên loopback.',
    },
  ],
  schemaFeatures: [
    '30 công cụ tích hợp đi qua chốt ToolDispatcher duy nhất với xác thực schema và lọc bí mật tự động',
    'Chế độ quyền tương thích Claude Code (default, acceptEdits, plan, bypassPermissions) và luật deny > ask > allow',
    'Sandbox OS tuỳ chọn bằng macOS Seatbelt và Linux Bubblewrap kèm proxy HTTP/CONNECT lọc theo tên miền',
    'Tạo ảnh đa tài khoản 4 tầng (generate_image, ADR 0200) hỗ trợ Gemini, OpenAI, OpenRouter, xAI và 9Router',
    'Vault mã hoá AES-256-GCM dùng khoá file 0600 trên macOS (ADR 0199) loại bỏ bão hộp thoại Keychain',
    'MCP Studio có tool_search tải lười, mcp_resource, xác thực OAuth, skills, plugins và 20 sự kiện hook vòng đời',
    'Giao diện terminal Solid bản địa hỗ trợ toàn màn hình & inline, phím Vim, song ngữ EN/VI và phiên SQLite v17 WAL',
    'Chạy headless cosmew exec --json cho CI/script, subagent tách biệt bằng Git worktree và cầu nối ACP stdio cho IDE',
  ],
  cta: {
    eyebrow: 'Sẵn sàng trong chưa đầy một phút',
    title: 'Cài đặt Cosmew và khảo sát dự án đầu tiên ở chế độ Plan.',
    description:
      'Bắt đầu ở chế độ chỉ đọc an toàn tuyệt đối, kết nối tài khoản mô hình sẵn có và chuyển sang acceptEdits hoặc sandbox theo đúng nhịp kiểm soát của bạn.',
    primaryCta: 'Mở hướng dẫn nhanh',
    githubCta: 'Xem trên GitHub',
    copyLabel: 'Sao chép lệnh npm install',
    copiedLabel: 'Đã sao chép',
  },
  footer: {
    tagline:
      'Coding agent mã nguồn mở viết bằng TypeScript & Bun chạy trong terminal với OS sandbox, MCP Studio và định tuyến đa tài khoản.',
    docsHeading: 'Tài liệu',
    ecosystemHeading: 'Hệ sinh thái',
    projectHeading: 'Dự án',
    docsLinks: [
      {label: 'Tổng quan', slug: 'overview'},
      {label: 'Cài đặt & bắt đầu', slug: 'getting-started'},
      {label: 'Mô hình & Effort', slug: 'models-and-effort'},
      {label: 'Phân quyền & Sandbox', slug: 'permissions-and-sandbox'},
    ],
    ecosystemLinks: [
      {label: 'Công cụ tích hợp', slug: 'tools'},
      {label: 'MCP & Subagents', slug: 'mcp-and-subagents'},
      {label: 'CLI & Tự động hoá', slug: 'cli-and-automation'},
      {label: 'Kiến trúc hệ thống', slug: 'architecture'},
    ],
    changelog: 'Nhật ký phát hành',
    license: 'Giấy phép MIT',
    sitemap: 'Sơ đồ trang',
    llms: 'llms.txt',
  },
};
