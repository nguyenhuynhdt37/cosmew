import type {ToolDescriptor} from '@cosmew/contracts';
import {clonePlainJson, type ToolOutput} from '../context/main';
import type {McpToolSource} from '../handlers/mcp/mcp-handler';
import type {ToolHandler} from '../handlers/types';

/** Đăng ký thuộc sở hữu tầng composition. Mức lộ diện chỉ là metadata khám phá, không phải quyền. */
export class ToolRegistry {
  private readonly entries = new Map<string, {handler: ToolHandler; exposed: boolean}>();
  register(handler: ToolHandler, exposed = true): void {
    const {name} = handler.descriptor;
    if (!/^[a-z][a-z0-9_]{0,99}$/.test(name) || this.entries.has(name))
      throw new Error('Invalid or duplicate tool identity');
    this.entries.set(name, {handler, exposed});
  }
  get(name: string) {
    return this.entries.get(name);
  }
  descriptors(): ToolDescriptor[] {
    const out: ToolDescriptor[] = [];
    for (const entry of this.entries.values()) {
      if (entry.exposed && (entry.handler.discoverable?.() ?? entry.handler.available())) {
        out.push(clonePlainJson(entry.handler.descriptor));
      }
    }
    return out;
  }
  availableNames(): string[] {
    const out: string[] = [];
    for (const [name, entry] of this.entries) {
      if (entry.exposed && entry.handler.available()) out.push(name);
    }
    return out;
  }
}

/** Chỉ khớp tên chính xác: không có bí danh native-runtime, fallback hay handler chưa đăng ký. */
const TOOL_NAME_HINTS: Readonly<Record<string, string>> = {
  bash: 'exec_command',
  shell: 'exec_command',
  run_command: 'exec_command',
  execute_command: 'exec_command',
  view_file: 'read',
  read_file: 'read',
  edit_file: 'edit',
  str_replace_editor: 'edit',
  str_replace: 'edit',
  write_file: 'write',
  create_file: 'write',
  search_files: 'grep',
  ripgrep: 'grep',
  find_files: 'glob',
  list_files: 'glob',
  ls: 'glob',
  todowrite: 'update_plan',
  todo_write: 'update_plan',
  create_image: 'generate_image',
  image_generate: 'generate_image',
  make_image: 'generate_image',
  draw_image: 'generate_image',
};

export class ToolRouter {
  constructor(
    private readonly registry: ToolRegistry,
    private readonly mcp?: McpToolSource,
    private readonly isVisible?: (name: string) => boolean,
  ) {}
  resolve(name: string): {handler: ToolHandler} | ToolOutput {
    const dynamic = this.mcp?.resolve(name);
    if (dynamic) {
      if (!dynamic.available())
        return (
          dynamic.unavailable ?? {
            status: 'error',
            code: 'TOOL_UNAVAILABLE',
            content: 'The MCP tool is no longer connected.',
          }
        );
      return {handler: dynamic};
    }
    const entry = this.registry.get(name);
    if (!entry || !entry.exposed) {
      const lower = name.toLowerCase();
      const hint = Object.hasOwn(TOOL_NAME_HINTS, lower) ? TOOL_NAME_HINTS[lower] : undefined;
      const content =
        hint && this.isHintAvailable(hint)
          ? `Unknown tool "${name}". Use "${hint}" instead.`
          : `Unknown tool "${name}". Available: ${this.names().join(', ')}.`;
      return {
        status: 'error',
        code: 'UNKNOWN_TOOL',
        content,
      };
    }
    if (!entry.handler.available())
      return (
        entry.handler.unavailable ?? {status: 'error', code: 'TOOL_UNAVAILABLE', content: 'The tool is unavailable.'}
      );
    return {handler: entry.handler};
  }
  private isHintAvailable(name: string): boolean {
    const entry = this.registry.get(name);
    if (!entry || !entry.exposed || !entry.handler.available()) return false;
    return this.isVisible ? this.isVisible(name) : true;
  }
  private names(): string[] {
    const extra: ToolDescriptor[] = this.mcp?.descriptors() ?? [];
    const names = [...this.registry.descriptors().map(d => d.name), ...extra.map(d => d.name)];
    return this.isVisible ? names.filter(name => this.isVisible!(name)) : names;
  }
}
