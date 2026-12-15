import {extname} from 'node:path';
import * as babelPlugin from 'prettier/plugins/babel';
import {JS_EXTENSIONS, TS_MODULE_EXTENSIONS, type AstModuleAnalysis, type ModuleSpecifierOccurrence} from './types';

interface AstNodeLike {
  type?: string;
  loc?: {start?: {line?: number}};
  program?: {body?: AstNodeLike[]};
  source?: AstNodeLike;
  expression?: AstNodeLike;
  callee?: AstNodeLike;
  arguments?: AstNodeLike[];
  argument?: AstNodeLike;
  parameter?: AstNodeLike;
  literal?: AstNodeLike;
  name?: string;
  value?: unknown;
  [key: string]: unknown;
}

type BabelParseOptions = Parameters<typeof babelPlugin.parsers.babel.parse>[1];

function extractStringLiteral(node: AstNodeLike | undefined): string | undefined {
  if (!node || typeof node !== 'object') return undefined;
  if ((node.type === 'StringLiteral' || node.type === 'Literal') && typeof node.value === 'string') {
    return node.value;
  }
  if (node.type === 'TSLiteralType') {
    return extractStringLiteral(node.literal);
  }
  return undefined;
}

function extractAstroFrontmatter(content: string): {code: string; lineOffset: number} | null {
  const match = /^(?:\uFEFF)?---[ \t]*\r?\n([\s\S]*?)\r?\n---(?=[ \t]*(?:\r?\n|$))/.exec(content);
  if (!match) return null;
  return {code: match[1]!, lineOffset: 1};
}

/**
 * Single-pass AST analysis (via Prettier's Babel/TS parser) extracting:
 * - all static, type-only, re-export, `import()`, `require()`, and `import('...').T` specifiers
 * - `export * from '...'` line numbers
 * - pure-barrel and business-logic indicators for TS module files (`.ts`/`.tsx`/`.mts`/`.cts`)
 */
export function analyzeModuleAst(content: string, filepath: string): AstModuleAnalysis {
  const ext = extname(filepath).toLowerCase();
  let source = content;
  let parsePath = filepath;
  let lineOffset = 0;

  if (ext === '.astro') {
    const frontmatter = extractAstroFrontmatter(content);
    if (!frontmatter) {
      return {specifiers: [], exportAllLines: [], isPureBarrel: false, hasBusinessLogic: false};
    }
    source = frontmatter.code;
    parsePath = `${filepath}.ts`;
    lineOffset = frontmatter.lineOffset;
  }

  const parser = JS_EXTENSIONS.has(ext) ? babelPlugin.parsers.babel : babelPlugin.parsers['babel-ts'];
  const ast = parser.parse(source, {filepath: parsePath} as BabelParseOptions) as AstNodeLike;

  const specifiers: ModuleSpecifierOccurrence[] = [];
  const exportAllLines: number[] = [];

  const recordSpecifier = (specifier: string | undefined, node: AstNodeLike): void => {
    if (!specifier) return;
    const line = (node.loc?.start?.line ?? 1) + lineOffset;
    specifiers.push({specifier, line});
  };

  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }

    const node = value as AstNodeLike;
    switch (node.type) {
      case 'ExportAllDeclaration': {
        const line = (node.loc?.start?.line ?? 1) + lineOffset;
        exportAllLines.push(line);
        recordSpecifier(extractStringLiteral(node.source), node);
        break;
      }
      case 'ImportDeclaration':
      case 'ExportNamedDeclaration':
      case 'ImportExpression':
        recordSpecifier(extractStringLiteral(node.source), node);
        break;
      case 'TSExternalModuleReference':
        recordSpecifier(extractStringLiteral(node.expression), node);
        break;
      case 'CallExpression': {
        const isDynamicImport = node.callee?.type === 'Import';
        const isRequire = node.callee?.type === 'Identifier' && node.callee.name === 'require';
        if (isDynamicImport || isRequire) {
          recordSpecifier(extractStringLiteral(node.arguments?.[0]), node);
        }
        break;
      }
      case 'TSImportType': {
        const spec =
          extractStringLiteral(node.source) ??
          extractStringLiteral(node.argument) ??
          extractStringLiteral(node.parameter);
        recordSpecifier(spec, node);
        break;
      }
    }

    for (const [key, child] of Object.entries(node)) {
      if (
        key === 'loc' ||
        key === 'start' ||
        key === 'end' ||
        key === 'tokens' ||
        key === 'comments' ||
        key === 'extra'
      ) {
        continue;
      }
      if (child && typeof child === 'object') visit(child);
    }
  };

  visit(ast);

  const isTsModule = TS_MODULE_EXTENSIONS.has(ext);
  const body = Array.isArray(ast.program?.body) ? ast.program.body : [];
  const isPureBarrel =
    isTsModule &&
    body.length > 0 &&
    body.every(
      stmt => (stmt.type === 'ExportNamedDeclaration' || stmt.type === 'ExportAllDeclaration') && Boolean(stmt.source),
    );
  const hasBusinessLogic =
    isTsModule &&
    body.some(
      stmt =>
        stmt.type !== 'ImportDeclaration' &&
        stmt.type !== 'ExportAllDeclaration' &&
        !(stmt.type === 'ExportNamedDeclaration' && Boolean(stmt.source)),
    );

  return {specifiers, exportAllLines, isPureBarrel, hasBusinessLogic};
}

/**
 * Parse a TS/TSX/JS/JSX/Astro file into an AST and extract all module specifiers.
 * Thin wrapper around `analyzeModuleAst` preserving the legacy public API.
 */
export function extractModuleSpecifiers(content: string, filepath: string): ModuleSpecifierOccurrence[] {
  return analyzeModuleAst(content, filepath).specifiers;
}
