import {afterEach, describe, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {
  buildRepoMap,
  detectOutlineLanguage,
  extractFileOutline,
  JsonRpcConnection,
  LspClient,
  LspManager,
  LSP_LIMITS,
  searchStaticWorkspaceSymbols,
  type ServerSpec,
} from '@cosmew/code-intel';
import type {ServiceProcess} from '@cosmew/contracts';
import {SessionGrants} from '@cosmew/security';
import {DEFAULT_SANDBOX_CONFIG, ToolDispatcher, type ApprovalRequest} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  cleanups.push(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

describe('Phase 3A — Stateful Cross-Line Symbol Outline Lexer', () => {
  test('Rust lifetimes, char literals, raw strings, and multi-line where-clauses extract accurately', () => {
    const rs = [
      "const OPEN_BRACE: char = '{';",
      "const ESC_QUOTE: char = '\\'';",
      "const HEX_CHAR: char = '\\x41';",
      "const UNI_CHAR: char = '\\u{1F600}';",
      "const EMOJI_CHAR: char = '😀';",
      'const RAW_DOC: &str = r#"',
      'pub struct FakeInsideRaw { x: i32 }',
      'pub fn fake_inside_raw() {}',
      '"#;',
      "pub struct Foo<'a> {",
      "    slice: &'a str,",
      '}',
      "pub trait Bar<'a, 'b: 'a> {",
      "    fn borrow_pair(&'a self, other: &'b str) -> &'a str;",
      '}',
      "impl<'a> Foo<'a> {",
      "    pub fn new(slice: &'a str) -> Self { Self { slice } }",
      '}',
      "impl<'a> Bar<'a, 'a> for Foo<'a> {",
      "    fn borrow_pair(&'a self, _other: &'a str) -> &'a str { self.slice }",
      '}',
      'impl<T> Clone for Boxed<T>',
      'where',
      '    T: Clone + Send,',
      '{',
      '    fn clone(&self) -> Self { todo!() }',
      '}',
      'pub fn p() {}',
    ].join('\n');

    const outline = extractFileOutline(rs, 'src/lifetimes.rs');
    const names = outline.map(s => `${s.kind}:${s.name}`);
    expect(names).toContain('Struct:Foo');
    expect(names).toContain('Trait:Bar');
    expect(names).toContain('Module:impl Foo');
    expect(names).toContain('Module:impl Boxed');
    expect(names).toContain('Function:p');
    expect(names).not.toContain('Struct:FakeInsideRaw');
    expect(names).not.toContain('Function:fake_inside_raw');

    const barTrait = outline.find(s => s.kind === 'Trait' && s.name === 'Bar')!;
    expect(barTrait.children?.map(c => `${c.kind}:${c.name}`)).toEqual(['Method:borrow_pair']);

    const implFoos = outline.filter(s => s.name === 'impl Foo');
    expect(implFoos).toHaveLength(2);
    expect(implFoos[0]!.children?.map(c => c.name)).toEqual(['new']);
    expect(implFoos[1]!.children?.map(c => c.name)).toEqual(['borrow_pair']);

    const implBoxed = outline.find(s => s.name === 'impl Boxed')!;
    expect(implBoxed.children?.map(c => `${c.kind}:${c.name}`)).toEqual(['Method:clone']);

    // Column accuracy: `pub fn p() {}` -> `p` is at column 8, not column 1 from `pub`.
    const fnP = outline.find(s => s.name === 'p')!;
    expect(fnP.column).toBe(8);
  });

  test('C++14 digit separators, pointer-attached names, out-of-line methods, constructors, Allman braces, and .hxx', () => {
    expect(detectOutlineLanguage('include/engine.hxx')).toBe('c-like');
    const cpp = [
      "constexpr int MILLION = 1'000'000;",
      "constexpr int MASK = 0xDE'AD'BE'EF;",
      'const char *RAW = R"delim(',
      'void fakeInsideRawCpp() {}',
      ')delim";',
      'namespace core',
      '{',
      '  class Widget',
      '  {',
      '  public:',
      '    Widget(int w) : w_(w) {}',
      '    ~Widget() {}',
      '    int *rawData();',
      '    void render()',
      '    {',
      "      int step = 1'000;",
      '    }',
      '  private:',
      '    int w_;',
      '  };',
      '}',
      'int *createBuffer(int size)',
      '{',
      '  return nullptr;',
      '}',
      'const char **getArgs(void);',
      'void core::Widget::render()',
      '{',
      '}',
      'core::Widget::Widget(int w) : w_(w) {}',
    ].join('\n');

    const outline = extractFileOutline(cpp, 'include/widget.hxx');
    const ns = outline.find(s => s.kind === 'Namespace' && s.name === 'core')!;
    expect(ns).toBeDefined();
    const widget = ns.children?.find(c => c.kind === 'Class' && c.name === 'Widget')!;
    expect(widget).toBeDefined();
    expect(widget.children?.map(c => `${c.kind}:${c.name}`)).toEqual([
      'Method:Widget',
      'Method:~Widget',
      'Method:rawData',
      'Method:render',
    ]);

    const topNames = outline.map(s => `${s.kind}:${s.name}`);
    expect(topNames).toContain('Function:createBuffer');
    expect(topNames).toContain('Function:getArgs');
    expect(topNames).toContain('Method:core::Widget::render');
    expect(topNames).toContain('Method:core::Widget::Widget');
    expect(topNames).not.toContain('Function:fakeInsideRawCpp');

    const createBuf = outline.find(s => s.name === 'createBuffer')!;
    expect(createBuf.column).toBe(6); // `int *createBuffer` -> `createBuffer` starts at col 6
  });

  test('TS/JS multi-line templates, regex literals, Allman braces, arrow functions with default calls, and accurate columns', () => {
    const ts = [
      'export const x = 1;',
      'async function a() {}',
      '/* x */ export const y = 2;',
      'export const fn = (a = foo(), cb: () => void): string => {',
      '  const msg = `hello ${obj.get({k: 1})}',
      'export function fakeInsideTemplate() {',
      '  class FakeClass {}',
      '}',
      '`;',
      '  if (/"/.test(msg) || /\'/.test(msg) || /[{}]/.test(msg)) {',
      '    return msg;',
      '  }',
      '  return "ok";',
      '};',
      'export const DATA = 1; const hiddenArrow = () => 2;',
      'export const genericArrow = <T>(v: T): T => v;',
      'export class AllmanService',
      '{',
      '  run(x: number)',
      '  {',
      '    const ratio = (x + 1) / 2;',
      '    const jsx = <div>a</div>;',
      '    return ratio;',
      '  }',
      '}',
      'export function afterAll() {}',
    ].join('\n');

    const outline = extractFileOutline(ts, 'src/complex.tsx');
    expect(outline.map(s => `${s.kind}:${s.name}`)).toEqual([
      'Constant:x',
      'Function:a',
      'Constant:y',
      'Function:fn',
      'Constant:DATA',
      'Function:genericArrow',
      'Class:AllmanService',
      'Function:afterAll',
    ]);

    // Verify exact 1-based columns (never matching 'x' inside 'export' or 'a' inside 'async').
    expect(outline.find(s => s.name === 'x')!.column).toBe(14);
    expect(outline.find(s => s.name === 'a')!.column).toBe(16);
    expect(outline.find(s => s.name === 'y')!.column).toBe(22);

    const svc = outline.find(s => s.name === 'AllmanService')!;
    expect(svc.children?.map(c => `${c.kind}:${c.name}`)).toEqual(['Method:run']);
  });

  test('Go multi-line raw backtick strings (including trailing backslash) do not corrupt outline', () => {
    const go = [
      'package sample',
      'const Query = `',
      'func FakeInsideRaw() {}',
      'type FakeStruct struct {}',
      'C:\\path\\`',
      'func RealFunc() error {',
      '  return nil',
      '}',
    ].join('\n');

    const outline = extractFileOutline(go, 'sample.go');
    expect(outline.map(s => `${s.kind}:${s.name}`)).toEqual(['Constant:Query', 'Function:RealFunc']);
  });

  test('Python prefixed and assigned triple-quoted strings do not emit fake symbols or swallow trailing code', () => {
    const py = [
      'r"""',
      'def fake_in_raw_doc():',
      '    pass',
      '"""',
      'SQL = """',
      'def fake_in_sql():',
      '    pass',
      '"""',
      'PROMPT = fr"""',
      'class FakeInFstring:',
      '    pass',
      '"""',
      'class Store:',
      '    QUERY = """',
      'def fake_inside_class_sql():',
      '    pass',
      '"""',
      '    def fetch(self):',
      '        return 1',
      'def d():',
      '    pass',
    ].join('\n');

    const outline = extractFileOutline(py, 'store.py');
    expect(outline.map(s => `${s.kind}:${s.name}`)).toEqual([
      'Constant:SQL',
      'Constant:PROMPT',
      'Class:Store',
      'Function:d',
    ]);
    const store = outline.find(s => s.name === 'Store')!;
    expect(store.children?.map(c => `${c.kind}:${c.name}`)).toEqual(['Method:fetch']);
    // Column of `d` in `def d():` is 5, not 1 from `def`.
    expect(outline.find(s => s.name === 'd')!.column).toBe(5);
  });

  test('Kotlin generic functions and Swift initializers are extracted accurately', () => {
    const kt = [
      'class Repo<T> {',
      '  fun <R> mapValue(fn: (T) -> R): R { TODO() }',
      '  suspend fun <K, V : Comparable<V>> load(k: K): V { TODO() }',
      '}',
      'fun <T : Comparable<T>> List<T>.topItem(): T = first()',
    ].join('\n');
    const ktOut = extractFileOutline(kt, 'Repo.kt');
    expect(ktOut.map(s => `${s.kind}:${s.name}`)).toEqual(['Class:Repo', 'Function:topItem']);
    expect(ktOut[0]!.children?.map(c => `${c.kind}:${c.name}`)).toEqual(['Method:mapValue', 'Method:load']);

    const swift = [
      'public struct Session {',
      '  public init(token: String) {}',
      '  convenience init?(raw: String) {}',
      '  public func refresh() {}',
      '}',
    ].join('\n');
    const swiftOut = extractFileOutline(swift, 'Session.swift');
    expect(swiftOut.map(s => `${s.kind}:${s.name}`)).toEqual(['Struct:Session']);
    expect(swiftOut[0]!.children?.map(c => `${c.kind}:${c.name}`)).toEqual([
      'Method:init',
      'Method:init',
      'Method:refresh',
    ]);
  });

  test('supports Ruby, PHP, Dart, Elixir, Scala, Zig, Lua, Shell, SQL, and Vue/Svelte SFCs with exact line offsets', () => {
    // Ruby
    const rb = [
      '=begin',
      'def fake_doc; end',
      '=end',
      'module Billing',
      '  class Invoice',
      '    def total=(val)',
      '      @total = val',
      '    end',
      '    def compute(x = 1)',
      '      x + 1',
      '    end',
      '  end',
      'end',
    ].join('\n');
    const rbOut = extractFileOutline(rb, 'billing.rb');
    expect(rbOut.map(s => `${s.kind}:${s.name}`)).toEqual(['Module:Billing']);
    const rbCls = rbOut[0]!.children![0]!;
    expect(`${rbCls.kind}:${rbCls.name}`).toBe('Class:Invoice');
    expect(rbCls.children?.map(c => `${c.kind}:${c.name}`)).toEqual(['Method:total=', 'Method:compute']);

    // PHP
    const php = [
      '<?php',
      'namespace App\\Billing;',
      'class ChargeService',
      '{',
      '  public function charge(int $cents): bool { return true; }',
      '}',
      'function helper_fn(): void {}',
    ].join('\n');
    const phpOut = extractFileOutline(php, 'ChargeService.php');
    expect(phpOut.map(s => `${s.kind}:${s.name}`)).toEqual([
      'Namespace:App\\Billing',
      'Class:ChargeService',
      'Function:helper_fn',
    ]);
    expect(phpOut[1]!.children?.map(c => `${c.kind}:${c.name}`)).toEqual(['Method:charge']);

    // Dart
    const dart = [
      'class Counter {',
      '  int get value => _value;',
      '  Future<void> increment() async {}',
      '}',
      'void main() {}',
    ].join('\n');
    const dartOut = extractFileOutline(dart, 'counter.dart');
    expect(dartOut.map(s => `${s.kind}:${s.name}`)).toEqual(['Class:Counter', 'Function:main']);
    expect(dartOut[0]!.children?.map(c => `${c.kind}:${c.name}`)).toEqual(['Method:value', 'Method:increment']);

    // Elixir
    const ex = [
      'defmodule Payments.Worker do',
      '  @moduledoc """',
      '  def fake_in_doc(), do: :ok',
      '  """',
      '  def run(id), do: id',
      '  defp validate(x) do',
      '    x',
      '  end',
      'end',
    ].join('\n');
    const exOut = extractFileOutline(ex, 'worker.ex');
    expect(exOut.map(s => `${s.kind}:${s.name}`)).toEqual(['Module:Payments.Worker']);
    expect(exOut[0]!.children?.map(c => `${c.kind}:${c.name}:${c.exported}`)).toEqual([
      'Method:run:true',
      'Method:validate:false',
    ]);

    // Scala
    const scala = ['sealed trait Event', 'object Dispatcher {', '  def dispatch(e: Event): Unit = {}', '}'].join('\n');
    const scalaOut = extractFileOutline(scala, 'Dispatcher.scala');
    expect(scalaOut.map(s => `${s.kind}:${s.name}`)).toEqual(['Trait:Event', 'Module:Dispatcher']);
    expect(scalaOut[1]!.children?.map(c => `${c.kind}:${c.name}`)).toEqual(['Method:dispatch']);

    // Zig
    const zig = [
      'pub const Point = struct {',
      '    x: f64,',
      '    pub fn norm(self: Point) f64 {',
      '        return self.x;',
      '    }',
      '};',
      'pub fn main() void {}',
    ].join('\n');
    const zigOut = extractFileOutline(zig, 'point.zig');
    expect(zigOut.map(s => `${s.kind}:${s.name}`)).toEqual(['Struct:Point', 'Function:main']);
    expect(zigOut[0]!.children?.map(c => `${c.kind}:${c.name}`)).toEqual(['Method:norm']);

    // Lua
    const lua = [
      '--[[',
      'function fake_in_comment() end',
      ']]',
      'local function helper(x) return x end',
      'function M:render(ctx) end',
      'M.init = function() end',
    ].join('\n');
    const luaOut = extractFileOutline(lua, 'ui.lua');
    expect(luaOut.map(s => `${s.kind}:${s.name}:${s.exported}`)).toEqual([
      'Function:helper:false',
      'Method:M:render:true',
      'Function:M.init:true',
    ]);

    // Shell
    const sh = [
      '#!/usr/bin/env bash',
      'cat <<EOF',
      'fake_in_heredoc() {',
      '  echo hi',
      '}',
      'EOF',
      'export API_HOST=localhost',
      'deploy_app() {',
      '  echo deploying',
      '}',
      'function rollback_app {',
      '  echo rollback',
      '}',
    ].join('\n');
    const shOut = extractFileOutline(sh, 'deploy.sh');
    expect(shOut.map(s => `${s.kind}:${s.name}`)).toEqual([
      'Constant:API_HOST',
      'Function:deploy_app',
      'Function:rollback_app',
    ]);

    // SQL
    const sql = [
      'CREATE TABLE IF NOT EXISTS "public"."users" (id INT);',
      'CREATE OR REPLACE FUNCTION get_user(uid INT) RETURNS TEXT AS $$',
      'CREATE TABLE fake_inside_body (id INT);',
      '$$ LANGUAGE plpgsql;',
      'CREATE VIEW active_users AS SELECT * FROM users;',
    ].join('\n');
    const sqlOut = extractFileOutline(sql, 'schema.sql');
    expect(sqlOut.map(s => `${s.kind}:${s.name}`)).toEqual([
      'Struct:public.users',
      'Function:get_user',
      'Interface:active_users',
    ]);

    // Vue SFC with HTML comment + exact line offsets
    const vue = [
      '<template>',
      '  <!-- <script>export function fakeInHtmlComment() {}</script> -->',
      '  <div>{{ title }}</div>',
      '</template>',
      '',
      '<script setup lang="ts">',
      'export interface CardProps {',
      '  title: string;',
      '}',
      'export function formatCard(p: CardProps) {',
      '  return p.title;',
      '}',
      '</script>',
    ].join('\n');
    const vueOut = extractFileOutline(vue, 'Card.vue');
    expect(vueOut.map(s => `${s.kind}:${s.name}@${s.line}:${s.column}`)).toEqual([
      'Interface:CardProps@7:18',
      'Function:formatCard@10:17',
    ]);

    // Svelte SFC with module + instance script blocks
    const svelte = [
      '<script context="module" lang="ts">export const MODULE_ID = "card";</script>',
      '<script lang="ts">',
      'export function handleClick() {}',
      '</script>',
      '<button on:click={handleClick} />',
    ].join('\n');
    const svelteOut = extractFileOutline(svelte, 'Card.svelte');
    expect(svelteOut.map(s => `${s.kind}:${s.name}@${s.line}:${s.column}`)).toEqual([
      'Constant:MODULE_ID@1:49',
      'Function:handleClick@3:17',
    ]);
  });
});

describe('Phase 3A — Static Repo Map (.gitignore, skip dirs, BFS source-root priority)', () => {
  test('respects .gitignore (wildcards, directories, anchoring, negation, nested) and extended build/cache skip dirs', () => {
    const root = makeTempDir('cosmew-p3-gitignore-');
    mkdirSync(join(root, 'src', 'generated'), {recursive: true});
    mkdirSync(join(root, 'src', 'keep'), {recursive: true});
    mkdirSync(join(root, 'bazel-out', 'x'), {recursive: true});
    mkdirSync(join(root, '.gradle', 'caches'), {recursive: true});
    mkdirSync(join(root, 'Pods', 'Lib'), {recursive: true});
    mkdirSync(join(root, 'DerivedData', 'App'), {recursive: true});
    mkdirSync(join(root, 'bin'), {recursive: true});
    mkdirSync(join(root, 'obj'), {recursive: true});
    mkdirSync(join(root, 'tmp'), {recursive: true});

    writeFileSync(
      join(root, '.gitignore'),
      ['# Ignore generated code', 'generated/', '*.gen.ts', '!keep.gen.ts', '/root-ignored.ts'].join('\n'),
    );
    writeFileSync(join(root, 'src', '.gitignore'), 'local-skip.ts\n');

    writeFileSync(join(root, 'root-ignored.ts'), 'export function rootIgnoredFn() {}\n');
    writeFileSync(join(root, 'src', 'root-ignored.ts'), 'export function nestedSameNameKept() {}\n');
    writeFileSync(join(root, 'src', 'generated', 'types.ts'), 'export function generatedDirFn() {}\n');
    writeFileSync(join(root, 'src', 'schema.gen.ts'), 'export function wildcardIgnoredFn() {}\n');
    writeFileSync(join(root, 'src', 'keep.gen.ts'), 'export function negatedKeepFn() {}\n');
    writeFileSync(join(root, 'src', 'local-skip.ts'), 'export function nestedIgnoredFn() {}\n');
    writeFileSync(join(root, 'src', 'keep', 'main.ts'), 'export function realAppFn() {}\n');

    // Build/cache skip dirs should never be walked.
    for (const [rel, fn] of [
      ['bazel-out/x/a.ts', 'bazelLeak'],
      ['.gradle/caches/a.ts', 'gradleLeak'],
      ['Pods/Lib/a.ts', 'podsLeak'],
      ['DerivedData/App/a.ts', 'derivedLeak'],
      ['bin/a.ts', 'binLeak'],
      ['obj/a.ts', 'objLeak'],
      ['tmp/a.ts', 'tmpLeak'],
    ] as const) {
      writeFileSync(join(root, rel), `export function ${fn}() {}\n`);
    }

    const workspace = new WorkspaceRoot(root);
    const map = buildRepoMap({workspace, root: workspace.resolve('.'), canRead: () => true});

    expect(map.content).toContain('realAppFn');
    expect(map.content).toContain('negatedKeepFn');
    expect(map.content).toContain('nestedSameNameKept');
    for (const hidden of [
      'rootIgnoredFn',
      'generatedDirFn',
      'wildcardIgnoredFn',
      'nestedIgnoredFn',
      'bazelLeak',
      'gradleLeak',
      'podsLeak',
      'derivedLeak',
      'binLeak',
      'objLeak',
      'tmpLeak',
    ]) {
      expect(map.content).not.toContain(hidden);
    }
  });

  test('BFS prioritizes src/ ahead of 5000 files in assets/ and does not let non-source files starve source roots', () => {
    const root = makeTempDir('cosmew-p3-bfs-');
    mkdirSync(join(root, 'assets'), {recursive: true});
    mkdirSync(join(root, 'src', 'images'), {recursive: true});
    mkdirSync(join(root, 'src', 'core'), {recursive: true});

    // 5000 asset files (which sort alphabetically BEFORE `src/`!)
    for (let i = 0; i < 5_000; i++) {
      writeFileSync(join(root, 'assets', `img-${String(i).padStart(4, '0')}.png`), 'PNG');
    }
    // Also place 500 non-source files inside `src/images/` to confirm non-source files do not exhaust walk budget.
    for (let i = 0; i < 500; i++) {
      writeFileSync(join(root, 'src', 'images', `icon-${String(i).padStart(4, '0')}.svg`), '<svg/>');
    }
    writeFileSync(join(root, 'src', 'core', 'engine.ts'), 'export function bootCoreEngine() { return true; }\n');

    const workspace = new WorkspaceRoot(root);
    const map1 = buildRepoMap({workspace, root: workspace.resolve('.'), canRead: () => true});
    const map2 = buildRepoMap({workspace, root: workspace.resolve('.'), canRead: () => true});
    expect(map1.content).toBe(map2.content);
    expect(map1.content).toContain('src/core/engine.ts');
    expect(map1.content).toContain('bootCoreEngine');

    // Even when assets/ also contains hundreds of `.ts` files, `src/` (tier 0) wins before `assets/` (tier 2).
    for (let i = 0; i < 200; i++) {
      writeFileSync(
        join(root, 'assets', `widget-${String(i).padStart(3, '0')}.ts`),
        `export function assetWidget${i}() {}\n`,
      );
    }
    const capped = buildRepoMap({workspace, root: workspace.resolve('.'), canRead: () => true, maxFiles: 5});
    expect(capped.content).toContain('src/core/engine.ts');
    expect(capped.content).toContain('bootCoreEngine');

    const sym = searchStaticWorkspaceSymbols({
      workspace,
      root: workspace.resolve('.'),
      canRead: () => true,
      query: 'bootCoreEngine',
    });
    expect(sym.lines.some(line => line.includes('src/core/engine.ts') && line.includes('bootCoreEngine'))).toBe(true);
  });
});

describe('Phase 3A — Static Fallback & LSP Runtime Hardening', () => {
  test('static documentSymbol labels output with [static] and skips binary files; workspaceSymbol scans outside root', async () => {
    const root = makeTempDir('cosmew-p3-ws-');
    const extraDir = makeTempDir('cosmew-p3-extra-');
    mkdirSync(join(root, 'src'), {recursive: true});
    mkdirSync(join(extraDir, 'lib'), {recursive: true});

    writeFileSync(join(root, 'src', 'main.ts'), 'export function mainWorkspaceFn() {}\n');
    writeFileSync(join(root, 'src', 'corrupt.ts'), Buffer.from([0x65, 0x78, 0x00, 0x00, 0x01, 0x02]));
    writeFileSync(join(extraDir, 'lib', 'anchor.ts'), 'export function extraAnchorFn() {}\n');
    writeFileSync(join(extraDir, 'lib', 'sibling.ts'), 'export function extraSiblingSymbol() {}\n');

    const workspace = new WorkspaceRoot(root);
    const unavailableLsp = new LspManager({workspace, canRead: () => true});
    const dispatcher = new ToolDispatcher({
      workspace,
      grants: new SessionGrants(),
      sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, additionalDirectories: [extraDir]}),
      codeIntel: unavailableLsp,
      redact: t => t,
      approve: async () => 'deny',
    });

    const invoke = (input: Record<string, unknown>) => dispatcher.invoke({id: crypto.randomUUID(), name: 'lsp', input});

    // Normal text file outline is labeled [static].
    const docOk = await invoke({operation: 'documentSymbol', path: 'src/main.ts'});
    expect(docOk.status).toBe('ok');
    expect(docOk.content).toContain('[static]');
    expect(docOk.content).toContain('Function mainWorkspaceFn :1');

    // Binary file is detected by looksBinary and produces no garbage outline.
    const docBin = await invoke({operation: 'documentSymbol', path: 'src/corrupt.ts'});
    expect(docBin.status).toBe('ok');
    expect(docBin.content).toContain('[static]');
    expect(docBin.content.toLowerCase()).toContain('binary');

    // workspaceSymbol on a file in additionalDirectories scans that external root (finding sibling.ts), not main workspace.
    const wsSym = await invoke({
      operation: 'workspaceSymbol',
      path: join(extraDir, 'lib', 'anchor.ts'),
      query: 'extraSiblingSymbol',
    });
    expect(wsSym.status).toBe('ok');
    expect(wsSym.content).toContain('extraSiblingSymbol');
  });

  test('lsp_rename detects stale content on secondary multi-file WorkspaceEdit targets', async () => {
    const root = makeTempDir('cosmew-p3-rename-');
    writeFileSync(join(root, 'a.ts'), 'export function target() {}\n');
    writeFileSync(join(root, 'b.ts'), 'import {target} from "./a";\ntarget();\n');

    let receive: (data: Uint8Array) => void = () => {};
    let renameDeferred: {id: number} | null = null;
    const feed = (msg: unknown) => {
      const body = Buffer.from(JSON.stringify(msg));
      receive(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
    };
    const proc: ServiceProcess = {
      pid: undefined,
      onData: fn => {
        receive = fn;
      },
      onExit: () => {},
      kill: () => {},
      write: bytes => {
        const raw = Buffer.from(bytes).toString();
        const msg = JSON.parse(raw.slice(raw.indexOf('\r\n\r\n') + 4)) as {id?: number; method?: string};
        if (msg.method === 'initialize') {
          feed({jsonrpc: '2.0', id: msg.id, result: {capabilities: {textDocumentSync: 1}}});
        } else if (msg.method === 'textDocument/hover') {
          feed({jsonrpc: '2.0', id: msg.id, result: {contents: 'ok'}});
        } else if (msg.method === 'textDocument/rename') {
          renameDeferred = {id: msg.id!};
        } else if (msg.method === 'shutdown') {
          feed({jsonrpc: '2.0', id: msg.id, result: null});
        }
      },
    };

    const workspace = new WorkspaceRoot(root);
    const spec: ServerSpec = {
      id: 'typescript',
      extensions: ['.ts'],
      roots: [],
      languageId: () => 'typescript',
      commands: () => [['fake']],
      install: 'fake',
    };
    const manager = new LspManager({workspace, launch: () => proc, servers: [spec], canRead: () => true});
    cleanups.push(() => manager.shutdown());

    const asked: ApprovalRequest[] = [];
    const dispatcher = new ToolDispatcher({
      workspace,
      grants: new SessionGrants(),
      sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false}),
      codeIntel: manager,
      redact: t => t,
      approve: async req => {
        asked.push(req);
        return 'once';
      },
    });

    // Open and sync b.ts first via an LSP hover so the client holds b.ts's synced snapshot.
    const hoverB = await dispatcher.invoke({
      id: crypto.randomUUID(),
      name: 'lsp',
      input: {operation: 'hover', path: 'b.ts', line: 2, character: 1},
    });
    expect(hoverB.status).toBe('ok');

    // Start rename anchored on a.ts; while rename is in flight, mutate secondary file b.ts on disk.
    const renamePromise = dispatcher.invoke({
      id: crypto.randomUUID(),
      name: 'lsp_rename',
      input: {path: 'a.ts', line: 1, character: 17, newName: 'renamed'},
    });

    const deadline = Date.now() + 500;
    while (!renameDeferred && Date.now() < deadline) await Bun.sleep(2);
    expect(renameDeferred).not.toBeNull();

    writeFileSync(join(root, 'b.ts'), '// concurrently edited\nimport {target} from "./a";\ntarget();\n');

    feed({
      jsonrpc: '2.0',
      id: renameDeferred!.id,
      result: {
        changes: {
          [pathToFileURL(join(root, 'a.ts')).href]: [
            {range: {start: {line: 0, character: 16}, end: {line: 0, character: 22}}, newText: 'renamed'},
          ],
          [pathToFileURL(join(root, 'b.ts')).href]: [
            {range: {start: {line: 1, character: 0}, end: {line: 1, character: 6}}, newText: 'renamed'},
          ],
        },
      },
    });

    const outcome = await renamePromise;
    expect(outcome.status).toBe('error');
    expect(outcome.code).toBe('STALE_PATCH');
    expect(asked).toHaveLength(0);
  });

  test('LspManager.syncFile rejects files larger than 8 MiB without silently truncating them', async () => {
    const root = makeTempDir('cosmew-p3-oversize-');
    const oversized = 'export const x = "' + 'a'.repeat(LSP_LIMITS.maxSyncFileBytes + 128) + '";\n';
    writeFileSync(join(root, 'huge.ts'), oversized);

    const methods: string[] = [];
    let receive: (data: Uint8Array) => void = () => {};
    const feed = (msg: unknown) => {
      const body = Buffer.from(JSON.stringify(msg));
      receive(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
    };
    const proc: ServiceProcess = {
      pid: undefined,
      onData: fn => {
        receive = fn;
      },
      onExit: () => {},
      kill: () => {},
      write: bytes => {
        const raw = Buffer.from(bytes).toString();
        const msg = JSON.parse(raw.slice(raw.indexOf('\r\n\r\n') + 4)) as {id?: number; method?: string};
        if (msg.method) methods.push(msg.method);
        if (msg.method === 'initialize') feed({jsonrpc: '2.0', id: msg.id, result: {capabilities: {}}});
        else if (msg.method === 'shutdown') feed({jsonrpc: '2.0', id: msg.id, result: null});
      },
    };

    const workspace = new WorkspaceRoot(root);
    const spec: ServerSpec = {
      id: 'typescript',
      extensions: ['.ts'],
      roots: [],
      languageId: () => 'typescript',
      commands: () => [['fake']],
      install: 'fake',
    };
    const manager = new LspManager({workspace, launch: () => proc, servers: [spec]});
    cleanups.push(() => manager.shutdown());

    await expect(
      manager.request(workspace.resolve('huge.ts'), 'textDocument/hover', uri => ({textDocument: {uri}})),
    ).rejects.toMatchObject({code: 'INVALID_INPUT', lspMessage: expect.stringContaining('8 MiB')});
    expect(methods).not.toContain('textDocument/didOpen');
  });

  test('LspManager retries transient initial startup failures within budget instead of permanently locking entry.failed', async () => {
    const root = makeTempDir('cosmew-p3-retry-');
    writeFileSync(join(root, 'a.ts'), 'export const ok = 1;\n');
    const workspace = new WorkspaceRoot(root);

    let attempts = 0;
    const launch = (): ServiceProcess => {
      attempts++;
      if (attempts <= 2) throw new Error('transient spawn failure');
      let receive: (data: Uint8Array) => void = () => {};
      const feed = (msg: unknown) => {
        const body = Buffer.from(JSON.stringify(msg));
        receive(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
      };
      return {
        pid: undefined,
        onData: fn => {
          receive = fn;
        },
        onExit: () => {},
        kill: () => {},
        write: bytes => {
          const raw = Buffer.from(bytes).toString();
          const msg = JSON.parse(raw.slice(raw.indexOf('\r\n\r\n') + 4)) as {id?: number; method?: string};
          if (msg.method === 'initialize') feed({jsonrpc: '2.0', id: msg.id, result: {capabilities: {}}});
          else if (msg.method === 'textDocument/hover') feed({jsonrpc: '2.0', id: msg.id, result: {contents: 'alive'}});
          else if (msg.method === 'shutdown') feed({jsonrpc: '2.0', id: msg.id, result: null});
        },
      };
    };

    const spec: ServerSpec = {
      id: 'typescript',
      extensions: ['.ts'],
      roots: [],
      languageId: () => 'typescript',
      commands: () => [['fake']],
      install: 'fake',
    };
    const manager = new LspManager({
      workspace,
      launch,
      servers: [spec],
      restartBaseMs: 5,
      failedCooldownMs: 30,
    });
    cleanups.push(() => manager.shutdown());
    const file = workspace.resolve('a.ts');

    // First two startup failures remain retryable (status stays ok).
    await expect(manager.request(file, 'textDocument/hover', uri => ({textDocument: {uri}}))).rejects.toMatchObject({
      code: 'RUNTIME_UNAVAILABLE',
    });
    expect(manager.status(file).ok).toBe(true);
    await expect(manager.request(file, 'textDocument/hover', uri => ({textDocument: {uri}}))).rejects.toMatchObject({
      code: 'RUNTIME_UNAVAILABLE',
    });
    expect(manager.status(file).ok).toBe(true);

    // Third attempt succeeds cleanly.
    const ok = await manager.request<{contents: string}>(file, 'textDocument/hover', uri => ({textDocument: {uri}}));
    expect(ok.result.contents).toBe('alive');
    expect(attempts).toBe(3);
  });

  test('LspManager locks entry temporarily after exhausting startup retries and recovers after failedCooldownMs', async () => {
    const root = makeTempDir('cosmew-p3-cooldown-');
    writeFileSync(join(root, 'a.ts'), 'export const ok = 1;\n');
    const workspace = new WorkspaceRoot(root);

    let failLaunch = true;
    let attempts = 0;
    const launch = (): ServiceProcess => {
      attempts++;
      if (failLaunch) throw new Error('temporary outage');
      let receive: (data: Uint8Array) => void = () => {};
      const feed = (msg: unknown) => {
        const body = Buffer.from(JSON.stringify(msg));
        receive(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
      };
      return {
        pid: undefined,
        onData: fn => {
          receive = fn;
        },
        onExit: () => {},
        kill: () => {},
        write: bytes => {
          const raw = Buffer.from(bytes).toString();
          const msg = JSON.parse(raw.slice(raw.indexOf('\r\n\r\n') + 4)) as {id?: number; method?: string};
          if (msg.method === 'initialize') feed({jsonrpc: '2.0', id: msg.id, result: {capabilities: {}}});
          else if (msg.method === 'textDocument/hover')
            feed({jsonrpc: '2.0', id: msg.id, result: {contents: 'recovered'}});
          else if (msg.method === 'shutdown') feed({jsonrpc: '2.0', id: msg.id, result: null});
        },
      };
    };

    const spec: ServerSpec = {
      id: 'typescript',
      extensions: ['.ts'],
      roots: [],
      languageId: () => 'typescript',
      commands: () => [['fake']],
      install: 'fake',
    };
    const manager = new LspManager({
      workspace,
      launch,
      servers: [spec],
      restartBaseMs: 2,
      failedCooldownMs: 35,
    });
    cleanups.push(() => manager.shutdown());
    const file = workspace.resolve('a.ts');

    // Exhaust initial attempt + maxRestarts (4 attempts total).
    for (let i = 0; i < LSP_LIMITS.maxRestarts + 1; i++) {
      await expect(manager.request(file, 'textDocument/hover', uri => ({textDocument: {uri}}))).rejects.toMatchObject({
        code: 'RUNTIME_UNAVAILABLE',
      });
    }
    expect(attempts).toBe(LSP_LIMITS.maxRestarts + 1);
    expect(manager.status(file).ok).toBe(false);

    // Wait for cooldown to expire, then recover.
    failLaunch = false;
    await Bun.sleep(45);
    expect(manager.status(file).ok).toBe(true);
    const res = await manager.request<{contents: string}>(file, 'textDocument/hover', uri => ({textDocument: {uri}}));
    expect(res.result.contents).toBe('recovered');
  });

  test('workspaceSymbol static fallback on an outside-workspace file requires approval and excludes secrets', async () => {
    const root = makeTempDir('cosmew-p3-out-ws-');
    const outside = makeTempDir('cosmew-p3-outside-');
    writeFileSync(join(outside, 'anchor.ts'), 'export function outsideAnchor() {}\n');
    writeFileSync(join(outside, 'peer.ts'), 'export function outsidePeerTarget() {}\n');
    writeFileSync(join(outside, '.env.ts'), 'export const outsidePeerTargetSecret = 1;\n');

    const workspace = new WorkspaceRoot(root);
    const unavailableLsp = new LspManager({workspace, canRead: () => true});

    const askedDeny: ApprovalRequest[] = [];
    const denyDispatcher = new ToolDispatcher({
      workspace,
      grants: new SessionGrants(),
      sandbox: () => ({...DEFAULT_SANDBOX_CONFIG}),
      codeIntel: unavailableLsp,
      redact: t => t,
      approve: async req => {
        askedDeny.push(req);
        return 'deny';
      },
    });
    const blocked = await denyDispatcher.invoke({
      id: crypto.randomUUID(),
      name: 'lsp',
      input: {operation: 'workspaceSymbol', path: join(outside, 'anchor.ts'), query: 'outsidePeerTarget'},
    });
    expect(blocked.status).toBe('denied');
    expect(askedDeny).toHaveLength(1);
    expect(askedDeny[0]!.review?.outsideWorkspace).toBe(true);

    const allowDispatcher = new ToolDispatcher({
      workspace,
      grants: new SessionGrants(),
      sandbox: () => ({...DEFAULT_SANDBOX_CONFIG}),
      codeIntel: unavailableLsp,
      redact: t => t,
      approve: async () => 'once',
    });
    const allowed = await allowDispatcher.invoke({
      id: crypto.randomUUID(),
      name: 'lsp',
      input: {operation: 'workspaceSymbol', path: join(outside, 'anchor.ts'), query: 'outsidePeerTarget'},
    });
    expect(allowed.status).toBe('ok');
    expect(allowed.content).toContain('outsidePeerTarget');
    expect(allowed.content).not.toContain('outsidePeerTargetSecret');
    expect(allowed.content).not.toContain('.env.ts');
  });

  test('lsp_rename detects stale anchor content even for files in additionalDirectories', async () => {
    const root = makeTempDir('cosmew-p3-ext-ren-ws-');
    const extraDir = makeTempDir('cosmew-p3-ext-ren-dir-');
    const extFile = join(extraDir, 'ext.ts');
    writeFileSync(extFile, 'export function target() {}\n');

    let receive: (data: Uint8Array) => void = () => {};
    let renameId: number | null = null;
    const feed = (msg: unknown) => {
      const body = Buffer.from(JSON.stringify(msg));
      receive(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
    };
    const proc: ServiceProcess = {
      pid: undefined,
      onData: fn => {
        receive = fn;
      },
      onExit: () => {},
      kill: () => {},
      write: bytes => {
        const raw = Buffer.from(bytes).toString();
        const msg = JSON.parse(raw.slice(raw.indexOf('\r\n\r\n') + 4)) as {id?: number; method?: string};
        if (msg.method === 'initialize') feed({jsonrpc: '2.0', id: msg.id, result: {capabilities: {}}});
        else if (msg.method === 'textDocument/rename') renameId = msg.id!;
        else if (msg.method === 'shutdown') feed({jsonrpc: '2.0', id: msg.id, result: null});
      },
    };

    const workspace = new WorkspaceRoot(root);
    const spec: ServerSpec = {
      id: 'typescript',
      extensions: ['.ts'],
      roots: [],
      languageId: () => 'typescript',
      commands: () => [['fake']],
      install: 'fake',
    };
    const manager = new LspManager({workspace, launch: () => proc, servers: [spec]});
    cleanups.push(() => manager.shutdown());

    const dispatcher = new ToolDispatcher({
      workspace,
      grants: new SessionGrants(),
      sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false, additionalDirectories: [extraDir]}),
      codeIntel: manager,
      redact: t => t,
      approve: async () => 'once',
    });

    const pending = dispatcher.invoke({
      id: crypto.randomUUID(),
      name: 'lsp_rename',
      input: {path: extFile, line: 1, character: 17, newName: 'renamed'},
    });
    const deadline = Date.now() + 500;
    while (renameId === null && Date.now() < deadline) await Bun.sleep(2);
    expect(renameId).not.toBeNull();

    // Mutate external anchor file while rename is in flight.
    writeFileSync(extFile, '// changed\nexport function target() {}\n');
    feed({
      jsonrpc: '2.0',
      id: renameId,
      result: {
        changes: {
          [pathToFileURL(extFile).href]: [
            {range: {start: {line: 0, character: 16}, end: {line: 0, character: 22}}, newText: 'renamed'},
          ],
        },
      },
    });

    const res = await pending;
    expect(res.status).toBe('error');
    expect(res.code).toBe('STALE_PATCH');
  });

  test('hostile gitignore globs and adversarial syntax lines stay strictly linear (0 ReDoS)', () => {
    const root = makeTempDir('cosmew-p3-redos-');
    writeFileSync(join(root, '.gitignore'), 'a/**/a/**/a/**/a/**/b\n*a*a*a*a*a*a*a*a*b\n');
    const deep = join(root, 'src', 'a', 'a', 'a', 'a', 'a', 'a');
    mkdirSync(deep, {recursive: true});
    writeFileSync(join(deep, 'aaaaaaaaaaaaaaaaaaaaaaaaaa.ts'), 'export function linearOk() {}\n');

    const t0 = performance.now();
    const workspace = new WorkspaceRoot(root);
    const map = buildRepoMap({workspace, root: workspace.resolve('.'), canRead: () => true});
    expect(performance.now() - t0).toBeLessThan(200);
    expect(map.content).toContain('linearOk');

    const hostileArrow = `export const x = ${'('.repeat(2000)}${')'.repeat(2000)} => 1;\nexport function okAfter() {}\n`;
    const t1 = performance.now();
    const outline = extractFileOutline(hostileArrow, 'hostile.ts');
    expect(performance.now() - t1).toBeLessThan(200);
    expect(outline.some(s => s.name === 'okAfter')).toBe(true);
  });

  test('LspClient.pullDiagnostics isolates per-caller AbortSignals when sharing an active pull', async () => {
    let receive: (data: Uint8Array) => void = () => {};
    const sentMethods: string[] = [];
    let pullRequestId: number | null = null;
    const feed = (msg: unknown) => {
      const body = Buffer.from(JSON.stringify(msg));
      receive(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
    };
    const proc: ServiceProcess = {
      pid: undefined,
      onData: fn => {
        receive = fn;
      },
      onExit: () => {},
      kill: () => {},
      write: bytes => {
        const raw = Buffer.from(bytes).toString();
        const msg = JSON.parse(raw.slice(raw.indexOf('\r\n\r\n') + 4)) as {id?: number; method?: string};
        if (msg.method) sentMethods.push(msg.method);
        if (msg.method === 'initialize') {
          feed({
            jsonrpc: '2.0',
            id: msg.id,
            result: {capabilities: {diagnosticProvider: {interFileDependencies: false, workspaceDiagnostics: false}}},
          });
        } else if (msg.method === 'textDocument/diagnostic') {
          pullRequestId = msg.id!;
        }
      },
    };

    const client = new LspClient(proc, '/workspace');
    cleanups.push(() => client.terminate());
    await client.initialize();

    const uri = 'file:///workspace/shared.ts';
    client.sync(uri, 'typescript', 'const x: number = "bad";');

    const acA = new AbortController();
    const acB = new AbortController();
    const callerA = client.waitForDiagnostics(uri, client.seq, acA.signal);
    const callerB = client.waitForDiagnostics(uri, client.seq, acB.signal);

    // Only one underlying pull request is sent.
    expect(sentMethods.filter(m => m === 'textDocument/diagnostic')).toHaveLength(1);
    expect(pullRequestId).not.toBeNull();

    // Aborting caller A rejects ONLY caller A without cancelling the shared request for caller B.
    acA.abort();
    await expect(callerA).rejects.toMatchObject({code: 'CANCELLED'});
    expect(sentMethods).not.toContain('$/cancelRequest');

    // Server replies -> caller B still receives the full diagnostic result.
    feed({
      jsonrpc: '2.0',
      id: pullRequestId,
      result: {
        kind: 'full',
        resultId: 'r1',
        items: [
          {
            message: 'Type string is not assignable to number',
            severity: 1,
            range: {start: {line: 0, character: 0}, end: {line: 0, character: 5}},
          },
        ],
      },
    });
    const diagB = await callerB;
    expect(diagB?.map(d => d.message)).toEqual(['Type string is not assignable to number']);

    // When ALL callers abort, the underlying request IS cancelled via $/cancelRequest.
    client.sync(uri, 'typescript', 'const x: number = "bad2";');
    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const p1 = client.waitForDiagnostics(uri, client.seq, ac1.signal);
    const p2 = client.waitForDiagnostics(uri, client.seq, ac2.signal);
    ac1.abort();
    await expect(p1).rejects.toMatchObject({code: 'CANCELLED'});
    expect(sentMethods).not.toContain('$/cancelRequest');
    ac2.abort();
    await expect(p2).rejects.toMatchObject({code: 'CANCELLED'});
    expect(sentMethods).toContain('$/cancelRequest');
  });

  test('JsonRpcConnection cleans up pending entry, timer, and AbortSignal listener when send throws synchronously (EPIPE)', async () => {
    let writeCalls = 0;
    const proc: ServiceProcess = {
      pid: undefined,
      onData: () => {},
      onExit: () => {},
      kill: () => {},
      write: () => {
        writeCalls++;
        const err = Object.assign(new Error('write EPIPE'), {code: 'EPIPE'});
        throw err;
      },
    };
    const rpc = new JsonRpcConnection(proc);
    const ac = new AbortController();
    let listenerRemoved = false;
    const origRemove = ac.signal.removeEventListener.bind(ac.signal);
    ac.signal.removeEventListener = ((...args: Parameters<AbortSignal['removeEventListener']>) => {
      listenerRemoved = true;
      return origRemove(...args);
    }) as AbortSignal['removeEventListener'];

    await expect(rpc.request('textDocument/hover', {}, {timeoutMs: 25, signal: ac.signal})).rejects.toMatchObject({
      code: 'EPIPE',
    });

    // Pending map is empty, listener was removed immediately, and neither abort nor timer fires another write.
    expect(listenerRemoved).toBe(true);
    expect((rpc as unknown as {pending: Map<number, unknown>}).pending.size).toBe(0);
    const callsAfterReject = writeCalls;
    ac.abort();
    await Bun.sleep(45);
    expect(writeCalls).toBe(callsAfterReject);
    rpc.close('done');
  });

  test('symlinked .gitignore is ignored safely during static repo map', () => {
    const root = makeTempDir('cosmew-p3-symlink-gi-');
    const outside = makeTempDir('cosmew-p3-symlink-out-');
    writeFileSync(join(outside, 'evil-ignore'), '*.ts\n');
    symlinkSync(join(outside, 'evil-ignore'), join(root, '.gitignore'));
    mkdirSync(join(root, 'src'), {recursive: true});
    writeFileSync(join(root, 'src', 'app.ts'), 'export function safeApp() {}\n');

    const workspace = new WorkspaceRoot(root);
    const map = buildRepoMap({workspace, root: workspace.resolve('.'), canRead: () => true});
    expect(map.content).toContain('safeApp');
  });
});
