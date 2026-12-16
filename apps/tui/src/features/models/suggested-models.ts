/**
 * Bản xem trước danh mục gợi ý cho các provider tích hợp chưa kết nối (ADR 0135).
 * Chỉ dùng để hiển thị các mục provider+model có thể chọn trong `/model` trước khi đăng nhập; không khẳng định
 * năng lực hay giới hạn model (tuân thủ ADR 0078).
 */
export const SUGGESTED_PROVIDER_MODELS: Readonly<Record<string, readonly {id: string; name: string}[]>> = {
  openai: [
    {id: 'gpt-5.4', name: 'GPT-5.4'},
    {id: 'gpt-5.4-mini', name: 'GPT-5.4 mini'},
    {id: 'o3', name: 'o3'},
  ],
  anthropic: [
    {id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5'},
    {id: 'claude-opus-4-5', name: 'Claude Opus 4.5'},
    {id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5'},
  ],
  gemini: [
    {id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro'},
    {id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash'},
  ],
  openrouter: [
    {id: 'anthropic/claude-sonnet-4-5', name: 'Claude Sonnet 4.5 (OpenRouter)'},
    {id: 'openai/gpt-5.4', name: 'GPT-5.4 (OpenRouter)'},
    {id: 'google/gemini-2.5-pro', name: 'Gemini 2.5 Pro (OpenRouter)'},
  ],
  deepseek: [
    {id: 'deepseek-chat', name: 'DeepSeek Chat'},
    {id: 'deepseek-reasoner', name: 'DeepSeek Reasoner'},
  ],
  xai: [
    {id: 'grok-4', name: 'Grok 4'},
    {id: 'grok-code-fast-1', name: 'Grok Code Fast 1'},
  ],
  ollama: [
    {id: 'qwen2.5-coder', name: 'Qwen 2.5 Coder'},
    {id: 'llama3.3', name: 'Llama 3.3'},
  ],
  'chatgpt-api': [
    {id: 'gpt-5.4', name: 'GPT-5.4'},
    {id: 'gpt-5.3-codex', name: 'GPT-5.3 Codex'},
  ],
};
