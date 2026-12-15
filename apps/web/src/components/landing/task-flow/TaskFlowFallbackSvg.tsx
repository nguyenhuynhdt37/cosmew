import {NODE_SPECS, SVG_COORDS} from './node-specs';
import type {TaskFlowFallbackSvgProps} from './types';

export function TaskFlowFallbackSvg({
  locale,
  activeStageIndex,
  onSelectStage,
  webglFailed,
  contextLost,
  prefersReducedMotion,
  compactOrbitHint,
}: TaskFlowFallbackSvgProps) {
  return (
    <div
      data-testid="three-svg-fallback"
      className="absolute inset-0 flex flex-col items-center justify-center gap-4 p-6 text-center font-mono text-xs text-muted-foreground"
    >
      <svg
        viewBox="0 0 760 180"
        className="w-full max-w-3xl text-foreground"
        role="img"
        aria-label={locale === 'vi' ? 'Sơ đồ thực thi 6 giai đoạn Cosmew' : 'Cosmew 6-stage execution graph'}
      >
        <path
          d="M70 88 L205 88 M205 88 L345 40 M205 88 L345 88 M205 88 L345 136 M345 40 L485 88 M345 88 L485 88 M345 136 L485 88 M485 88 L605 88 M605 88 L700 88"
          stroke="currentColor"
          strokeOpacity="0.28"
          strokeWidth="2.5"
          fill="none"
        />
        <path
          d="M605 88 Q405 4 205 88"
          stroke="#fb923c"
          strokeOpacity={activeStageIndex === 4 ? '0.9' : '0.35'}
          strokeWidth={activeStageIndex === 4 ? '2.5' : '1.75'}
          strokeDasharray="5 4"
          fill="none"
        />
        {NODE_SPECS.map(node => {
          const [cx, cy] = SVG_COORDS[node.id];
          const active = node.stageIndex === activeStageIndex;
          const r = active ? 15 : 11;
          const stroke = node.svgColor;
          const fill = active ? node.svgColor : 'var(--card)';

          return (
            <g
              key={node.id}
              role="button"
              tabIndex={0}
              aria-label={node.label[locale]}
              onClick={() => onSelectStage(node.stageIndex)}
              onKeyDown={event => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  onSelectStage(node.stageIndex);
                }
              }}
              className="cursor-pointer focus:outline-none"
            >
              {node.id === 'intake' ? (
                <polygon
                  points={`${cx},${cy - r} ${cx + r},${cy + r} ${cx - r},${cy + r}`}
                  fill={fill}
                  stroke={stroke}
                  strokeWidth="2.5"
                />
              ) : node.id === 'orchestrate' || node.id === 'dispatcher' ? (
                <polygon
                  points={`${cx},${cy - r} ${cx + r},${cy} ${cx},${cy + r} ${cx - r},${cy}`}
                  fill={fill}
                  stroke={stroke}
                  strokeWidth="2.5"
                />
              ) : node.id === 'sandboxVerify' ? (
                <rect
                  x={cx - r}
                  y={cy - r}
                  width={r * 2}
                  height={r * 2}
                  rx="2"
                  fill={fill}
                  stroke={stroke}
                  strokeWidth="2.5"
                />
              ) : node.id === 'sqliteWal' ? (
                <ellipse cx={cx} cy={cy} rx={r + 2} ry={r - 2} fill={fill} stroke={stroke} strokeWidth="2.5" />
              ) : (
                <circle cx={cx} cy={cy} r={r} fill={fill} stroke={stroke} strokeWidth="2.5" />
              )}
            </g>
          );
        })}
      </svg>
      <p className="max-w-md text-[11px] leading-relaxed text-muted-foreground">
        {webglFailed || contextLost
          ? locale === 'vi'
            ? 'Đang hiển thị sơ đồ 2D (WebGL tạm thời không khả dụng) · Chọn khối hoặc mốc bên dưới'
            : '2D diagram active (WebGL unavailable) · Select any node or stage below'
          : prefersReducedMotion
            ? locale === 'vi'
              ? 'Chế độ giảm chuyển động đang bật · Chọn mốc bên dưới để kiểm tra'
              : 'Reduced motion active · Select any stage below to inspect'
            : compactOrbitHint}
      </p>
    </div>
  );
}
