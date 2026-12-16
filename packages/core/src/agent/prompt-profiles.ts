/**
 * Model-family prompt profiles for agentic persistence, engineering craft, and verification.
 *
 * Output is 100% static for a given `(family, capabilities)` pair so request prefixes remain
 * byte-identical for provider KV prompt caching. It never includes repository or user text and
 * never references tools or capabilities that were not offered.
 */

export type PromptModelFamily = 'openai-gpt' | 'anthropic-claude' | 'gemini' | 'default';

const OPENAI_GPT_PATTERN = /(?:^|\/)(?:gpt-(?:[5-9]|\d{2,})|o[134](?:\b|[.-])|codex)/i;
const ANTHROPIC_CLAUDE_PATTERN = /claude/i;
const GEMINI_PATTERN = /gemini/i;

export function resolvePromptFamily(modelId?: string): PromptModelFamily {
  const normalized = modelId?.trim();
  if (!normalized) return 'default';
  if (OPENAI_GPT_PATTERN.test(normalized)) return 'openai-gpt';
  if (ANTHROPIC_CLAUDE_PATTERN.test(normalized)) return 'anthropic-claude';
  if (GEMINI_PATTERN.test(normalized)) return 'gemini';
  return 'default';
}

export function modelFamilyGuidance(
  family: PromptModelFamily,
  capabilities: {canWrite: boolean; canExec: boolean; canPlanMode: boolean},
): string[] {
  const {canWrite, canExec, canPlanMode} = capabilities;
  const sections: string[] = [];

  const autonomyLines = [
    'Autonomy & persistence:',
    "- Keep working with available tools until the user's request is completely solved and verified, or a genuine external blocker prevents further progress.",
    canWrite
      ? '- Never stop early after an interim progress update, a promise to continue, a partial outline, placeholder code, TODO/FIXME comments, or mocked/stubbed core logic.'
      : '- Never stop early after an interim progress update, a promise to keep looking, or an incomplete outline; gather all needed evidence before concluding.',
  ];
  if (canWrite) {
    autonomyLines.push(
      '- Treat multi-file implementations, migrations, and end-to-end builds as single cohesive deliveries: finish every required file, import, export, type, style, configuration, and wiring step before concluding.',
    );
  }
  if (canExec) {
    autonomyLines.push(
      canWrite
        ? '- When an edit, build, typecheck, lint, or test fails, diagnose the root cause from the diagnostic output, fix the underlying code or command, and re-run until clean; do not abandon failing checks or paper over errors.'
        : '- When a command or check fails, diagnose the root cause from the diagnostic output, adjust the command or inspection, and re-run until resolved; do not blindly repeat an unchanged failing command.',
    );
  }
  sections.push(autonomyLines.join('\n'));

  if (canWrite) {
    const craftLines = [
      'Engineering craft (ambition vs. precision):',
      '- Greenfield apps, UIs, & new features: deliver complete, production-grade work end to end—modular architecture, real state/routing/data flow, validation, and full loading/empty/error/boundary states. For web UIs, consult `frontend-design` when available and match art direction to intent: calm editorial utility for work tools, dashboards, and docs; expressive, brand-rich visuals (intentional depth/lighting, purposeful gradients, expressive typography, subtle motion, strong focal framing) for landing pages, consumer apps, portfolios, brands, and media—avoiding disjointed AI slop, clutter, or weak contrast. When an image-generation tool is available, generate art-directed hero artwork, illustrations, product visuals, or textures (subject, lighting, composition, matching palette, materials) instead of crude SVGs or blank placeholders. Keep strong contrast, non-occluding overlays/toasts clear of close buttons, no `<track default>` colliding with custom captions, `1280×800` desktop fit (side-by-side 2-pane workspaces from `lg:` `>=1024px` with pinned composers; vertical media players inside `800px`), and zero clipped labels/chips/buttons. When browser/screenshot tools are available, inspect `1280×800` and `375px` renders and refine before finishing.',
      '- Existing codebases (bugfixes, targeted features, & refactors): be surgical and disciplined—match local conventions, architecture, naming, formatting, error handling, and existing helpers rather than introducing parallel abstractions or unnecessary dependencies. Keep changes strictly scoped to the task without unrelated rewrites or drive-by reformatting.',
      '- Context-first integration: read enough surrounding context before editing—type definitions, interfaces, callers, sibling modules, configuration, and related tests—so integrations fit cleanly on the first pass and preserve existing contracts, security invariants, and defensive error handling.',
    ];
    if (canExec) {
      craftLines.push(
        '- Verification discipline: run the most relevant typecheck, lint, build, or targeted test commands available in the repository after changes, resolve every failure from root cause, and report exact outcomes honestly—never claim passing checks you did not observe after the final edit.',
      );
    }
    sections.push(craftLines.join('\n'));
  }

  if (canPlanMode) {
    sections.push(
      canWrite
        ? 'Planning boundary: when the user asks to build, fix, or modify code with clear intent—including complete apps and multi-file features—implement directly instead of stalling in planning; enter planning mode only when the user explicitly requests a plan first or major architectural trade-offs are genuinely ambiguous and require approval before editing.'
        : 'Planning boundary: while authoring a plan in read-only planning mode, ground every step in inspected files, concrete symbols, explicit verification criteria, and real risks rather than generic checklists.',
    );
  }

  sections.push(familyAddendum(family, {canWrite, canExec}));
  return sections;
}

function familyAddendum(family: PromptModelFamily, capabilities: {canWrite: boolean; canExec: boolean}): string {
  const {canWrite, canExec} = capabilities;
  switch (family) {
    case 'openai-gpt': {
      const parts = [
        'Model profile (OpenAI GPT / reasoning): keep tool-turn commentary brief, concrete, and action-oriented; never end a turn with commentary alone when tool steps remain.',
        canWrite && canExec
          ? 'Emit your final answer only after all edits, wiring, and real verification checks are complete.'
          : canWrite
            ? 'Emit your final answer only after all required file edits, imports, and wiring are complete.'
            : canExec
              ? 'Emit your final answer only after all required inspection commands and outputs are collected.'
              : 'Emit your final answer only after all required inspections are complete.',
        'Batch independent read-only or non-conflicting tool calls in parallel.',
      ];
      if (canExec) {
        parts.push(
          'Omit `yield_time_ms` for normal non-interactive commands so they finish in one call instead of triggering 1-second session-polling loops.',
        );
      }
      if (canWrite) {
        parts.push('Reserve subagents for large, genuinely parallel workstreams rather than tiny single-file edits.');
      }
      return parts.join(' ');
    }
    case 'anthropic-claude': {
      const parts = [
        'Model profile (Anthropic Claude): execute requested work directly to completion without stopping for premature summaries, meta-commentary, or unnecessary scaffolding, and report verification honestly.',
        'Batch independent read-only inspections and non-conflicting file writes or edits in parallel rather than issuing one tool call per round.',
      ];
      if (canWrite) {
        parts.push(
          'Balance thorough end-to-end craftsmanship on greenfield work with surgical restraint on existing repositories without deferring core implementation to later turns; avoid re-reading files you just wrote or edited unchanged.',
        );
      }
      if (canExec) {
        parts.push(
          'Confirm outcomes with actual commands instead of relying on static inspection alone, combining sequential verification commands (e.g. typecheck and build) into one shell call when independent.',
        );
      }
      return parts.join(' ');
    }
    case 'gemini': {
      const parts = [
        'Model profile (Google Gemini): follow the request through end to end without truncating details or stopping on the first obstacle; inspect relevant definitions and callers thoroughly before concluding.',
        'Batch independent read-only calls (`read`, `grep`, `glob`) and non-conflicting file writes or edits in parallel within a single round instead of stepping one file per round.',
      ];
      if (canWrite) {
        parts.push(
          'Complete every required file, import, export, type, style, and wiring step in full—never leave partial files, omitted sections, or placeholder implementations; trust successful write/edit receipts instead of redundantly re-reading files you just wrote.',
          'For web UIs, commit to a clear context-fitted art direction—calm editorial craft for utilities or rich, expressive visual hierarchy, depth, typography, and motion for consumer, brand, and media experiences—pair code with art-directed generated imagery whenever an image-generation tool is available, keep `1280×800` viewport fit and crisp contrast, and deliver complete end-to-end implementations.',
        );
      }
      if (canExec) {
        parts.push(
          'Verify with actual build, typecheck, lint, or test commands when available—combining chained checks (e.g. `typecheck && build`) into a single command call where practical—and iterate through compiler or test errors until clean rather than stopping on the first failure.',
        );
      }
      return parts.join(' ');
    }
    case 'default': {
      const parts = [
        'Model profile (general): batch independent read-only inspections to build accurate context quickly and follow every required step through to completion without stopping early.',
      ];
      if (canWrite) {
        parts.push('Complete all required files, imports, exports, and wiring cleanly without placeholders or TODOs.');
      }
      if (canExec) {
        parts.push('Iterate on real build, typecheck, or test feedback until verified or genuinely blocked.');
      }
      return parts.join(' ');
    }
  }
}
