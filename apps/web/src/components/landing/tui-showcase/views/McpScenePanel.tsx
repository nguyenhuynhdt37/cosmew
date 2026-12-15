import {useMemo} from 'react';
import {Plus, Search, X} from 'lucide-react';
import {TabsContent} from '@/components/ui/tabs';
import {REGISTRY_CANDIDATES} from '@/lib/tui/main';
import {MCP_GRID_COLS, MINI_BTN_CLS} from '../constants';
import type {McpScenePanelProps} from '../types';

export function McpScenePanel({
  locale,
  runtime,
  mcpQuery,
  onMcpQueryChange,
  onToggleServer,
  onDoctor,
  onOAuthRefresh,
  onInstallRegistry,
  onRemoveRegistry,
}: McpScenePanelProps) {
  const isVi = locale === 'vi';
  const enabledCount = runtime.mcpServers.filter(s => s.enabled).length;
  const availableRegistry = REGISTRY_CANDIDATES.filter(cand => !runtime.mcpServers.some(srv => srv.id === cand.id));
  const searchableTools = useMemo(() => {
    const q = mcpQuery.trim().toLowerCase();
    return runtime.mcpServers.flatMap(srv =>
      srv.sampleTools
        .map(tool => ({fqn: `mcp__${srv.name}__${tool}`, server: srv.name, enabled: srv.enabled}))
        .filter(item => !q || item.fqn.toLowerCase().includes(q) || item.server.toLowerCase().includes(q)),
    );
  }, [runtime.mcpServers, mcpQuery]);

  return (
    <TabsContent value="mcp" className="mt-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-(--tui-info)">/mcp</span>
          <span className="text-(--tui-muted)">
            ~/.cosmew/mcp.json ·{' '}
            {isVi
              ? `${enabledCount}/${runtime.mcpServers.length} đang bật`
              : `${enabledCount}/${runtime.mcpServers.length} enabled`}
          </span>
        </div>
        <div className="flex w-full items-center gap-1.5 rounded-lg border border-(--tui-border) bg-(--tui-panel) px-2.5 py-1 sm:w-auto">
          <Search className="size-3 shrink-0 text-(--tui-muted)" />
          <input
            data-testid="mcp-tool-search"
            type="text"
            value={mcpQuery}
            onChange={e => onMcpQueryChange(e.target.value)}
            placeholder={
              isVi ? 'tool_search (vd: pull_request, trace)...' : 'tool_search (e.g. pull_request, trace)...'
            }
            className="w-full bg-transparent font-mono text-base text-(--tui-fg) placeholder:text-(--tui-muted) focus:outline-none sm:w-52 sm:text-[11px]"
          />
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-(--tui-border) bg-(--tui-panel) text-xs">
        <div
          className={`${MCP_GRID_COLS} border-b border-(--tui-border) bg-(--tui-elevated) px-4 py-2 text-[11px] text-(--tui-muted)`}
        >
          <span>{isVi ? 'MÁY CHỦ' : 'SERVER'}</span>
          <span>{isVi ? 'GIAO THỨC' : 'TRANSPORT'}</span>
          <span>{isVi ? 'DANH MỤC' : 'CATALOG'}</span>
          <span>{isVi ? 'TRẠNG THÁI' : 'STATUS'}</span>
          <span>{isVi ? 'THAO TÁC' : 'ACTIONS'}</span>
        </div>
        {runtime.mcpServers.map(srv => (
          <div
            key={srv.id}
            data-testid={`mcp-row-${srv.id}`}
            className={`${MCP_GRID_COLS} items-center border-b border-(--tui-border) px-4 py-2 last:border-b-0`}
          >
            <span className="font-medium text-(--tui-fg)">{srv.name}</span>
            <span className="text-(--tui-muted)">{srv.transport}</span>
            <span>
              {srv.toolsCount} {isVi ? 'công cụ' : 'tools'} {srv.lazySearch ? '(tool_search)' : ''}
            </span>
            <span className={srv.enabled ? 'text-(--tui-diff-add)' : 'text-(--tui-muted)'}>
              {srv.enabled ? (isVi ? 'đang kết nối' : 'connected') : isVi ? 'đã tắt' : 'disabled'}
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid={`mcp-toggle-${srv.id}`}
                onClick={() => onToggleServer(srv.id)}
                className={`${MINI_BTN_CLS} text-(--tui-fg) hover:border-(--tui-accent)`}
              >
                {srv.enabled ? (isVi ? 'Tắt' : 'Disable') : isVi ? 'Bật' : 'Enable'}
              </button>
              <button
                type="button"
                data-testid={`mcp-doctor-${srv.id}`}
                onClick={() => onDoctor(srv)}
                className={`${MINI_BTN_CLS} text-(--tui-info) hover:border-(--tui-info)`}
              >
                Doctor
              </button>
              {srv.authKind === 'oauth' ? (
                <button
                  type="button"
                  onClick={() => onOAuthRefresh(srv)}
                  className={`${MINI_BTN_CLS} text-(--tui-accent) hover:border-(--tui-accent)`}
                >
                  OAuth
                </button>
              ) : null}
              {srv.installedFromRegistry ? (
                <button
                  type="button"
                  aria-label={isVi ? `Gỡ ${srv.name}` : `Remove ${srv.name}`}
                  onClick={() => onRemoveRegistry(srv.id)}
                  className="cursor-pointer rounded border border-(--tui-border) bg-(--tui-bg) p-0.5 text-(--tui-muted) hover:text-(--tui-diff-remove)"
                >
                  <X className="size-3" />
                </button>
              ) : null}
            </div>
          </div>
        ))}
      </div>

      {availableRegistry.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="text-(--tui-muted)">MCP Registry:</span>
          {availableRegistry.map(cand => (
            <button
              key={cand.id}
              type="button"
              data-testid={`mcp-install-${cand.id}`}
              onClick={() => onInstallRegistry(cand)}
              className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-(--tui-border) bg-(--tui-panel) px-2.5 py-0.5 text-(--tui-fg) hover:border-(--tui-accent)"
            >
              <Plus className="size-3 text-(--tui-accent)" />
              <span>
                {cand.name} ({cand.transport.split(' ')[0]} · {cand.toolsCount} {isVi ? 'công cụ' : 'tools'})
              </span>
            </button>
          ))}
        </div>
      ) : null}

      <div className="rounded-xl border border-(--tui-border) bg-(--tui-panel) px-3.5 py-2 text-[11px]">
        <div className="mb-1 text-(--tui-muted)">
          tool_search {mcpQuery ? `("${mcpQuery}")` : isVi ? '(mẫu tải lười ADR 0119)' : '(ADR 0119 lazy catalog)'}:
        </div>
        <div className="flex flex-wrap gap-1.5">
          {searchableTools.length > 0 ? (
            searchableTools.map(item => (
              <span
                key={item.fqn}
                className={`rounded border border-(--tui-border) bg-(--tui-bg) px-2 py-0.5 ${
                  item.enabled ? 'text-(--tui-info)' : 'text-(--tui-muted) opacity-55'
                }`}
              >
                {item.fqn}
              </span>
            ))
          ) : (
            <span className="text-(--tui-muted)">
              {isVi ? 'Không có tool khớp từ khóa.' : 'No tools matched query.'}
            </span>
          )}
        </div>
      </div>

      <div data-testid="mcp-doctor-output" className="flex flex-wrap gap-2 text-xs">
        <span className="text-(--tui-info)">$ cosmew mcp doctor {runtime.mcpDoctorReport.server}</span>
        <span className={runtime.mcpDoctorReport.ok ? 'text-(--tui-diff-add)' : 'text-(--tui-accent)'}>
          · {runtime.mcpDoctorReport.line}
        </span>
      </div>
    </TabsContent>
  );
}
