export const LANDING_COPY = {
  en: {
    title: 'Cosmew — Coding agent for your terminal',
    description:
      'Work with your code from the terminal. Connect your model account, review edits and decide which tools Cosmew can run.',
    skip: 'Skip to content',
    docs: 'Docs',
    search: 'Search docs',
    language: 'Tiếng Việt',
    theme: 'Toggle light or dark theme',
    heading: 'A coding agent for your terminal.',
    intro: 'Connect the model you use. Explore a codebase, review changes, and decide which tools Cosmew can run.',
    install: 'Installation guide',
    try: 'Try the terminal',
    copy: 'Copy install command',
    copied: 'Command copied',
    copyFailed: 'Select the command to copy it',
    platforms: 'macOS, Linux and Windows',
    terminalLabel: 'Sample Cosmew terminal session',
    terminalPrompt: 'Show me where the API validates input.',
    terminalTool: 'Read src/routes.ts',
    terminalAnswer: 'The router validates each request before calling the handler.',
    terminalMode: 'Permissions',
    terminalComposer: 'Type a prompt or /help',
    terminalTitle: 'Try Cosmew in your browser',
    terminalDescription:
      'An interactive simulation. Try /help, inspect a permission prompt, or open the tasks panel. The demo uses sample data and runs in this page.',
    features: 'What you can do',
    featureList: [
      {
        title: 'Work in the terminal',
        text: 'Use a fullscreen workspace or keep the conversation in terminal scrollback.',
        slug: 'terminal-ui',
      },
      {
        title: 'Pick up a session',
        text: 'Resume saved conversations, rename them or fork a new thread.',
        slug: 'sessions',
      },
      {
        title: 'Keep working during long tasks',
        text: 'Move a shell command to the background or delegate scoped work to a child agent.',
        slug: 'background-tasks',
      },
      {
        title: 'Connect your tools',
        text: 'Manage user MCP servers, skills, plugins and lifecycle hooks from the terminal.',
        slug: 'mcp-and-subagents',
      },
      {
        title: 'Run from scripts',
        text: 'Use headless execution with JSONL events, permission modes and turn budgets.',
        slug: 'cli-and-automation',
      },
      {
        title: 'Review your changes',
        text: 'Inspect Git diffs and use checkpoints to restore supported tracked edits.',
        slug: 'checkpoints',
      },
    ],
    safety: 'You decide what runs.',
    safetyIntro:
      'Cosmew checks tool requests against workspace policy before running them. Start in Plan mode to explore a project with read-only permissions.',
    safetyPoints: [
      {
        title: 'Explicit rules',
        text: 'Deny, ask and allow rules control edits, commands, web access and integration tools.',
      },
      {
        title: 'Optional OS sandbox',
        text: 'On macOS and Linux, enable command isolation and scope outbound access by domain.',
      },
      {
        title: 'Approval for repository settings',
        text: 'Settings that widen access require approval of the exact file contents.',
      },
    ],
    safetyLink: 'Read permissions and sandbox docs',
    trace: 'Explore the tool lifecycle in 3D',
    providers: 'Use your model account.',
    providerIntro:
      'Connect an API key, a supported OAuth account, or a compatible endpoint. Cosmew makes model requests directly and runs its own tool loop.',
    providerGroups: [
      {title: 'Direct presets', text: 'OpenAI, Anthropic, Google Gemini, OpenRouter, xAI and DeepSeek.'},
      {
        title: 'Cloud and local endpoints',
        text: 'Configure Azure OpenAI, Amazon Bedrock, Google Vertex AI, Ollama or a custom gateway.',
      },
    ],
    providerLink: 'See providers and sign-in',
    cta: 'Open your first project',
    ctaInfo: 'Install Cosmew, choose a model and explore a repository in Plan mode.',
    quickstart: 'Start the walkthrough',
    releases: 'Changelog',
    license: 'MIT license',
    footer: 'Open-source terminal coding agent',
  },
  vi: {
    title: 'Cosmew — Trợ lý lập trình trong terminal',
    description:
      'Làm việc với mã nguồn ngay trong terminal. Kết nối tài khoản mô hình, xem sửa đổi và quyết định Cosmew được dùng công cụ nào.',
    skip: 'Đến nội dung chính',
    docs: 'Tài liệu',
    search: 'Tìm tài liệu',
    language: 'English',
    theme: 'Chuyển chế độ sáng hoặc tối',
    heading: 'Trợ lý lập trình ngay trong terminal.',
    intro:
      'Kết nối mô hình bạn dùng. Khảo sát mã nguồn, rà soát thay đổi và quyết định Cosmew được chạy những công cụ nào.',
    install: 'Hướng dẫn cài đặt',
    try: 'Thử trong terminal',
    copy: 'Sao chép lệnh cài đặt',
    copied: 'Đã sao chép lệnh',
    copyFailed: 'Hãy chọn lệnh để sao chép',
    platforms: 'macOS, Linux và Windows',
    terminalLabel: 'Ví dụ một phiên Cosmew trong terminal',
    terminalPrompt: 'Chỉ cho tôi nơi API kiểm tra dữ liệu đầu vào.',
    terminalTool: 'Đọc src/routes.ts',
    terminalAnswer: 'Router kiểm tra từng yêu cầu trước khi chuyển cho hàm xử lý.',
    terminalMode: 'Quyền',
    terminalComposer: 'Nhập yêu cầu hoặc /help',
    terminalTitle: 'Thử Cosmew trong trình duyệt',
    terminalDescription:
      'Thử gõ /help, xem lời nhắc cấp quyền hoặc mở bảng tác vụ. Bản mô phỏng dùng dữ liệu mẫu và chạy ngay trên trang này.',
    features: 'Bạn có thể làm gì',
    featureList: [
      {
        title: 'Làm việc trong terminal',
        text: 'Mở giao diện toàn màn hình hoặc giữ hội thoại trong lịch sử cuộn của terminal.',
        slug: 'terminal-ui',
      },
      {
        title: 'Tiếp tục phiên đã lưu',
        text: 'Mở lại hội thoại, đổi tên hoặc tách thành một phiên mới.',
        slug: 'sessions',
      },
      {
        title: 'Tiếp tục làm việc khi có tác vụ dài',
        text: 'Đưa lệnh shell xuống nền hoặc giao phần việc cụ thể cho trợ lý phụ.',
        slug: 'background-tasks',
      },
      {
        title: 'Kết nối công cụ của bạn',
        text: 'Quản lý máy chủ MCP, kỹ năng, plugin và hook vòng đời ngay trong terminal.',
        slug: 'mcp-and-subagents',
      },
      {
        title: 'Chạy qua script',
        text: 'Tự động hóa bằng chế độ headless với sự kiện JSONL, chế độ quyền và ngân sách theo lượt.',
        slug: 'cli-and-automation',
      },
      {
        title: 'Rà soát thay đổi',
        text: 'Xem diff Git và dùng điểm lưu để khôi phục các chỉnh sửa được hỗ trợ.',
        slug: 'checkpoints',
      },
    ],
    safety: 'Bạn quyết định thao tác nào được chạy.',
    safetyIntro:
      'Cosmew kiểm tra yêu cầu gọi công cụ theo quy tắc của workspace. Dùng chế độ Plan để khảo sát dự án với quyền chỉ đọc.',
    safetyPoints: [
      {
        title: 'Quy tắc rõ ràng',
        text: 'Quy tắc từ chối, hỏi và cho phép áp dụng cho sửa tệp, chạy lệnh, truy cập web và gọi công cụ tích hợp.',
      },
      {
        title: 'Sandbox tùy chọn',
        text: 'Trên macOS và Linux, bạn có thể cô lập lệnh và giới hạn truy cập mạng theo tên miền.',
      },
      {title: 'Duyệt thiết lập của dự án', text: 'Mọi thiết lập nới quyền cần được duyệt theo đúng nội dung tệp.'},
    ],
    safetyLink: 'Đọc về phân quyền và sandbox',
    trace: 'Xem vòng đời công cụ dưới dạng 3D',
    providers: 'Dùng tài khoản mô hình của bạn.',
    providerIntro:
      'Kết nối bằng khóa API, tài khoản OAuth được hỗ trợ hoặc điểm cuối tương thích. Cosmew gọi thẳng API mô hình và tự điều phối công cụ.',
    providerGroups: [
      {title: 'Kết nối có sẵn', text: 'OpenAI, Anthropic, Google Gemini, OpenRouter, xAI và DeepSeek.'},
      {
        title: 'Đám mây và cục bộ',
        text: 'Cấu hình Azure OpenAI, Amazon Bedrock, Google Vertex AI, Ollama hoặc gateway riêng.',
      },
    ],
    providerLink: 'Xem nhà cung cấp và cách đăng nhập',
    cta: 'Mở dự án đầu tiên',
    ctaInfo: 'Cài Cosmew, chọn mô hình rồi khảo sát một dự án ở chế độ Plan.',
    quickstart: 'Mở hướng dẫn',
    releases: 'Nhật ký phát hành',
    license: 'Giấy phép MIT',
    footer: 'Trợ lý lập trình mã nguồn mở trong terminal',
  },
};
