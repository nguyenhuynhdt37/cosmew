import {afterEach, describe, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  buildRepoMap,
  extractFileOutline,
  formatDocumentOutline,
  LspManager,
  searchStaticWorkspaceSymbols,
} from '@cosmew/code-intel';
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

describe('ADR 0187 — Multi-language static symbol outline', () => {
  test('extracts TypeScript/JS top-level symbols, exported constants, arrow functions, and class methods while ignoring comments', () => {
    const source = [
      '/* function fakeInsideBlockComment() {}',
      ' * class NotARealClass {}',
      ' */',
      '// export function fakeLineComment() {}',
      'export interface UserRecord {',
      '  id: string;',
      '}',
      'export type UserId = string;',
      'export enum Role { Admin, Member }',
      'export const DEFAULT_ROLE = Role.Member;',
      'export const formatUser = (u: UserRecord) => u.id;',
      'export class UserService {',
      '  constructor(private readonly db: unknown) {}',
      '  async findById(id: UserId): Promise<UserRecord | null> {',
      '    if (id) return null;',
      '    for (const x of []) void x;',
      '    return null;',
      '  }',
      '  private helper() {}',
      '}',
      'function internalHelper() {}',
    ].join('\n');

    const outline = extractFileOutline(source, 'src/user-service.ts');
    expect(outline.map(s => `${s.kind}:${s.name}@${s.line}`)).toEqual([
      'Interface:UserRecord@5',
      'Type:UserId@8',
      'Enum:Role@9',
      'Constant:DEFAULT_ROLE@10',
      'Function:formatUser@11',
      'Class:UserService@12',
      'Function:internalHelper@21',
    ]);
    const cls = outline.find(s => s.name === 'UserService')!;
    expect(cls.children?.map(c => `${c.kind}:${c.name}@${c.line}`)).toEqual(['Method:findById@14', 'Method:helper@19']);
    const formatted = formatDocumentOutline(outline);
    expect(formatted).toContain('Class UserService :12');
    expect(formatted).toContain('  Method findById :14');
    expect(formatted.join('\n')).not.toContain('fakeInsideBlockComment');
    expect(formatted.join('\n')).not.toContain('NotARealClass');
    expect(formatted.join('\n')).not.toContain('fakeLineComment');
  });

  test('extracts Python, Go, Rust, and Java/C-like outlines accurately', () => {
    const py = [
      '"""',
      'def fake_in_docstring():',
      '    pass',
      '"""',
      'MAX_RETRIES = 3',
      'class Worker:',
      '    async def run(self):',
      '        return 1',
      'def helper():',
      '    pass',
    ].join('\n');
    const pyOut = extractFileOutline(py, 'worker.py');
    expect(pyOut.map(s => `${s.kind}:${s.name}`)).toEqual(['Constant:MAX_RETRIES', 'Class:Worker', 'Function:helper']);
    expect(pyOut[1]!.children?.map(c => `${c.kind}:${c.name}`)).toEqual(['Method:run']);

    const go = [
      'package store',
      'type Config struct { Host string }',
      'type Store interface { Get(id string) error }',
      'func (c *Config) Validate() error { return nil }',
      'func Open(path string) *Config { return nil }',
    ].join('\n');
    expect(extractFileOutline(go, 'store.go').map(s => `${s.kind}:${s.name}`)).toEqual([
      'Struct:Config',
      'Interface:Store',
      'Method:Validate',
      'Function:Open',
    ]);

    const rs = [
      'pub struct Engine { id: u64 }',
      'pub trait Runner { fn start(&self); }',
      'impl Engine {',
      '  pub async fn execute(&self) {}',
      '}',
      'pub fn create_engine() -> Engine { todo!() }',
    ].join('\n');
    const rsOut = extractFileOutline(rs, 'engine.rs');
    expect(rsOut.map(s => `${s.kind}:${s.name}`)).toEqual([
      'Struct:Engine',
      'Trait:Runner',
      'Module:impl Engine',
      'Function:create_engine',
    ]);
    expect(rsOut[2]!.children?.map(c => `${c.kind}:${c.name}`)).toEqual(['Method:execute']);

    const java = ['public class BillingService {', '  public int calculateTotal(int a) { return a; }', '}'].join('\n');
    const javaOut = extractFileOutline(java, 'BillingService.java');
    expect(javaOut.map(s => `${s.kind}:${s.name}`)).toEqual(['Class:BillingService']);
    expect(javaOut[0]!.children?.map(c => `${c.kind}:${c.name}`)).toEqual(['Method:calculateTotal']);
  });

  test('runs linearly without ReDoS on adversarial long lines', () => {
    const adversarial = `${'export const x = ' + 'a'.repeat(50_000)}\nexport function afterLongLine() {}\n`;
    const started = performance.now();
    const out = extractFileOutline(adversarial, 'huge.ts');
    expect(performance.now() - started).toBeLessThan(200);
    expect(out.some(s => s.name === 'afterLongLine')).toBe(true);
  });
});

describe('ADR 0187 — Static Repo Map & ToolDispatcher security invariants', () => {
  function createEnv(options?: {
    denyTool?: boolean;
    askTool?: boolean;
    planMode?: boolean;
    approveDecision?: 'once' | 'deny';
    onToolPolicyMutate?: () => void;
  }) {
    const root = makeTempDir('cosmew-repomap-');
    const outside = makeTempDir('cosmew-repomap-out-');
    mkdirSync(join(root, 'src'), {recursive: true});
    mkdirSync(join(root, 'node_modules', 'pkg'), {recursive: true});
    mkdirSync(join(root, '.git'), {recursive: true});
    mkdirSync(join(root, 'state'), {recursive: true});

    writeFileSync(
      join(root, 'src', 'beta.ts'),
      'export class PaymentGateway {\n  charge(amount: number) { return amount; }\n}\n',
    );
    writeFileSync(
      join(root, 'src', 'alpha.ts'),
      'export interface Order { id: string }\nexport function processOrder(order: Order) { return order.id; }\n',
    );
    writeFileSync(join(root, 'src', 'denied.ts'), 'export function secretDeniedFunction() {}\n');
    writeFileSync(join(root, '.env'), 'SECRET_TOKEN=TOP_SECRET\n');
    writeFileSync(join(root, '.env.ts'), 'export const SECRET_ENV_SYMBOL = "LEAK";\n');
    writeFileSync(join(root, '.git', 'internal.ts'), 'export function gitInternalLeak() {}\n');
    writeFileSync(join(root, 'node_modules', 'pkg', 'index.ts'), 'export function vendorLeak() {}\n');
    writeFileSync(join(outside, 'external.ts'), 'export function outsideVisibleFn() {}\n');
    writeFileSync(join(outside, '.env.ts'), 'export const OUTSIDE_SECRET_SYM = 1;\n');
    symlinkSync(join(outside, 'external.ts'), join(root, 'src', 'escape-link.ts'));

    const workspace = new WorkspaceRoot(root);
    // Intentionally unavailable LspManager (no launch / no sandbox) to prove zero-subprocess operation.
    const unavailableLsp = new LspManager({workspace, canRead: () => true});
    expect(unavailableLsp.available()).toBe(false);

    const asked: ApprovalRequest[] = [];
    let toolPolicyEffect: 'allow' | 'ask' | 'deny' | undefined = options?.denyTool
      ? 'deny'
      : options?.askTool
        ? 'ask'
        : undefined;

    const dispatcher = new ToolDispatcher({
      workspace,
      grants: new SessionGrants(),
      stateDirectory: join(root, 'state'),
      readPolicy: rel => (rel === 'src/denied.ts' ? 'deny' : undefined),
      toolPolicy: name => (name === 'lsp' ? toolPolicyEffect : undefined),
      sandbox: () => ({
        ...DEFAULT_SANDBOX_CONFIG,
        readOnly: Boolean(options?.planMode),
        permissionMode: options?.planMode ? 'plan' : 'default',
      }),
      codeIntel: unavailableLsp,
      redact: text => text,
      approve: async req => {
        asked.push(req);
        options?.onToolPolicyMutate?.();
        return options?.approveDecision ?? 'deny';
      },
    });

    const invoke = (input: Record<string, unknown>, signal?: AbortSignal) =>
      dispatcher.invoke({id: crypto.randomUUID(), name: 'lsp', input}, signal);

    return {
      root,
      outside,
      workspace,
      dispatcher,
      asked,
      invoke,
      setToolPolicy: (next: 'allow' | 'ask' | 'deny' | undefined) => {
        toolPolicyEffect = next;
      },
    };
  }

  test('produces deterministic repoMap, documentSymbol, and workspaceSymbol even when no language server is available', async () => {
    const env = createEnv({planMode: true});
    // Available in plan mode and discoverable even when LspManager.available() is false.
    expect(env.dispatcher.descriptors().map(d => d.name)).toContain('lsp');

    const map1 = await env.invoke({operation: 'repoMap', path: '.'});
    const map2 = await env.invoke({operation: 'repoMap', path: '.'});
    expect(map1.status).toBe('ok');
    // Byte-identical deterministic output for KV-cache stability.
    expect(map1.content).toBe(map2.content);
    // Alphabetical ordering: src/alpha.ts strictly precedes src/beta.ts.
    expect(map1.content.indexOf('src/alpha.ts')).toBeGreaterThan(-1);
    expect(map1.content.indexOf('src/beta.ts')).toBeGreaterThan(map1.content.indexOf('src/alpha.ts'));
    expect(map1.content).toContain('processOrder :2');
    expect(map1.content).toContain('class PaymentGateway :1 [charge :2]');

    // Security isolation: denied, secret, .git, node_modules, and symlink escape must NEVER appear.
    for (const forbidden of [
      'secretDeniedFunction',
      'denied.ts',
      'SECRET_ENV_SYMBOL',
      'gitInternalLeak',
      'vendorLeak',
      'outsideVisibleFn',
      'escape-link.ts',
    ]) {
      expect(map1.content).not.toContain(forbidden);
    }

    // Query filtering narrows repoMap cleanly.
    const filtered = await env.invoke({operation: 'repoMap', path: 'src', query: 'Payment'});
    expect(filtered.status).toBe('ok');
    expect(filtered.content).toContain('PaymentGateway');
    expect(filtered.content).not.toContain('processOrder');

    // Static fallback for documentSymbol on a single file.
    const docSym = await env.invoke({operation: 'documentSymbol', path: 'src/beta.ts'});
    expect(docSym.status).toBe('ok');
    expect(docSym.content).toContain('Class PaymentGateway :1');
    expect(docSym.content).toContain('  Method charge :2');

    // Static workspaceSymbol works directly on a directory path.
    const wsSym = await env.invoke({operation: 'workspaceSymbol', path: 'src', query: 'charge'});
    expect(wsSym.status).toBe('ok');
    expect(wsSym.content).toContain('src/beta.ts:2:');
    expect(wsSym.content).toContain('Method PaymentGateway.charge');

    // Semantic operations still fail closed with LSP_UNAVAILABLE when no server exists.
    const hover = await env.invoke({operation: 'hover', path: 'src/alpha.ts', line: 1, character: 1});
    expect(hover.status).toBe('error');
    expect(hover.code).toBe('LSP_UNAVAILABLE');
  });

  test('enforces Tool(lsp) deny, ask, and mid-approval policy tightening on directory repoMap', async () => {
    const denied = createEnv({denyTool: true});
    expect(denied.dispatcher.descriptors().map(d => d.name)).not.toContain('lsp');
    const denyRes = await denied.invoke({operation: 'repoMap', path: '.'});
    expect(denyRes.status).toBe('denied');
    expect(denied.asked).toHaveLength(0);

    const askedDeny = createEnv({askTool: true, approveDecision: 'deny'});
    const res1 = await askedDeny.invoke({operation: 'repoMap', path: 'src'});
    expect(res1.status).toBe('denied');
    expect(askedDeny.asked).toHaveLength(1);

    const askedAllow = createEnv({askTool: true, approveDecision: 'once'});
    const res2 = await askedAllow.invoke({operation: 'repoMap', path: 'src'});
    expect(res2.status).toBe('ok');
    expect(res2.content).toContain('processOrder');

    // Tightening Tool(lsp) to deny while approval is pending must block execution on revalidation.
    const tightened = createEnv({
      askTool: true,
      approveDecision: 'once',
      onToolPolicyMutate: () => tightened.setToolPolicy('deny'),
    });
    const res3 = await tightened.invoke({operation: 'repoMap', path: 'src'});
    expect(res3.status).toBe('denied');
  });

  test('outside-workspace directory repoMap requires approval and still excludes secrets once approved', async () => {
    const deniedOut = createEnv({approveDecision: 'deny'});
    const blocked = await deniedOut.invoke({operation: 'repoMap', path: deniedOut.outside});
    expect(blocked.status).toBe('denied');
    expect(deniedOut.asked).toHaveLength(1);
    expect(deniedOut.asked[0]!.review?.outsideWorkspace).toBe(true);

    const allowedOut = createEnv({approveDecision: 'once'});
    const ok = await allowedOut.invoke({operation: 'repoMap', path: allowedOut.outside});
    expect(ok.status).toBe('ok');
    expect(ok.content).toContain('outsideVisibleFn');
    expect(ok.content).not.toContain('OUTSIDE_SECRET_SYM');
    expect(ok.content).not.toContain('.env.ts');
  });

  test('respects AbortSignal cancellation and char/file truncation bounds', () => {
    const root = makeTempDir('cosmew-repomap-bounds-');
    for (let i = 0; i < 8; i++) {
      writeFileSync(join(root, `file-${i}.ts`), `export function symbolNumber${i}() {}\n`);
    }
    const workspace = new WorkspaceRoot(root);
    const rootPath = workspace.resolve('.');

    const capped = buildRepoMap({workspace, root: rootPath, canRead: () => true, maxFiles: 3});
    expect(capped.filesShown).toBe(3);
    expect(capped.truncated).toBe(true);
    expect(capped.content).toContain('truncated');

    const ac = new AbortController();
    ac.abort();
    expect(() => buildRepoMap({workspace, root: rootPath, canRead: () => true, signal: ac.signal})).toThrow();
    expect(() =>
      searchStaticWorkspaceSymbols({
        workspace,
        root: rootPath,
        canRead: () => true,
        query: 'symbol',
        signal: ac.signal,
      }),
    ).toThrow();
  });
});
