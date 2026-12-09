import {afterEach, expect, test} from 'bun:test';
import {SessionGrants} from '@cosmew/security';
import {DEFAULT_SANDBOX_CONFIG, ToolDispatcher, type ApprovalRequest} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';
import {
  isPublicAddress,
  parseFetchUrl,
  requestPinned,
  WebFetchRuntime,
} from '../../packages/tools/src/runtimes/web-fetch';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

test('SSRF address checks reject non-public IPv4, IPv6 and alternate URL spellings', () => {
  for (const ip of [
    '127.0.0.1',
    '0.0.0.0',
    '10.1.2.3',
    '172.16.1.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '198.18.1.1',
    '224.0.0.1',
    '::1',
    '::',
    '::ffff:127.0.0.1',
    'fc00::1',
    'fe80::1',
    '2001:db8::1',
    '2002:7f00:1::',
  ])
    expect({ip, public: isPublicAddress(ip)}).toEqual({ip, public: false});
  for (const ip of ['93.184.216.34', '1.1.1.1', '2606:4700:4700::1111']) expect(isPublicAddress(ip)).toBe(true);
  for (const url of [
    'file:///etc/passwd',
    'ftp://example.com/a',
    'https://user:pass@example.com',
    'http://2130706433',
    'http://0x7f000001',
    'http://[::1]',
    'http://localhost/a',
  ])
    expect(() => parseFetchUrl(url)).toThrow();
  expect(parseFetchUrl('https://example.com/search?q=bun').href).toBe('https://example.com/search?q=bun');
});

test('fetch approval keeps the origin as its scope and shows the redacted request URL', async () => {
  const requests: ApprovalRequest[] = [];
  const dispatcher = new ToolDispatcher({
    workspace: new WorkspaceRoot(process.cwd()),
    grants: new SessionGrants(),
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, permissionMode: 'default', readOnly: false}),
    redact: value => value.replaceAll('registered secret', '[REDACTED]'),
    approve: async request => {
      requests.push(request);
      return 'deny';
    },
  });
  const result = await dispatcher.invoke({
    id: 'review-fetch',
    name: 'web_fetch',
    input: {url: 'https://public.example/docs?query=parser&access_token=fixture-token&note=registered%20secret'},
  });
  expect(result.status).toBe('denied');
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    target: 'https://public.example',
    scopeKey: 'https://public.example',
    review: {target: 'https://public.example/docs?query=parser&access_token=[REDACTED]&note=[REDACTED]'},
  });
});

test('DNS answers are checked in full before a request; a redirect gets new policy and DNS checks', async () => {
  const calls: string[] = [];
  const authorized: string[] = [];
  const blocked = new WebFetchRuntime({
    resolve: async () => [{address: '127.0.0.1', family: 4}],
    request: async url => {
      calls.push(url.href);
      return {status: 200, headers: {'content-type': 'text/plain'}, body: Buffer.from('bad')};
    },
  });
  await expect(blocked.fetch('https://public.example/', {authorize: async () => true})).rejects.toMatchObject({
    code: 'POLICY',
  });
  expect(calls).toEqual([]);
  const mixed = new WebFetchRuntime({
    resolve: async () => [
      {address: '1.1.1.1', family: 4},
      {address: '10.1.1.1', family: 4},
    ],
    request: async () => {
      throw new Error('must not run');
    },
  });
  await expect(mixed.fetch('https://public.example/', {authorize: async () => true})).rejects.toMatchObject({
    code: 'POLICY',
  });
  const runtime = new WebFetchRuntime({
    resolve: async () => [{address: '1.1.1.1', family: 4}],
    request: async url => {
      calls.push(url.href);
      return {status: 302, headers: {location: 'http://127.0.0.1/private'}, body: new Uint8Array()};
    },
  });
  await expect(
    runtime.fetch('https://public.example/', {
      authorize: async url => {
        authorized.push(url);
        return true;
      },
    }),
  ).rejects.toMatchObject({code: 'POLICY'});
  expect(calls).toEqual(['https://public.example/']);
  expect(authorized).toEqual(['https://public.example/']);
});

test('redirect cross-domain denial prevents second connection; cancellation prevents all network', async () => {
  const calls: string[] = [];
  const auth: string[] = [];
  const runtime = new WebFetchRuntime({
    resolve: async () => [{address: '1.1.1.1', family: 4}],
    request: async url => {
      calls.push(url.href);
      return {status: 302, headers: {location: 'https://other.example/'}, body: new Uint8Array()};
    },
  });
  await expect(
    runtime.fetch('https://public.example/', {
      authorize: async url => {
        auth.push(url);
        return !url.includes('other');
      },
    }),
  ).rejects.toMatchObject({code: 'POLICY'});
  expect(calls).toEqual(['https://public.example/']);
  expect(auth).toEqual(['https://public.example/', 'https://other.example/']);
  const controller = new AbortController();
  controller.abort();
  await expect(
    runtime.fetch('https://public.example/', {authorize: async () => true, signal: controller.signal}),
  ).rejects.toMatchObject({code: 'CANCELLED'});
  expect(calls).toHaveLength(1);
});

test('real pinned HTTP transport connects only to the selected address and retains the URL Host', async () => {
  const hosts: string[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      hosts.push(request.headers.get('host') ?? '');
      return new Response('fixture content');
    },
  });
  cleanup.push(() => server.stop(true));
  const response = await requestPinned(
    new URL(`http://unresolvable.invalid:${server.port}/`),
    {address: '127.0.0.1', family: 4},
    new AbortController().signal,
  );
  expect(response.status).toBe(200);
  expect(Buffer.from(response.body).toString()).toBe('fixture content');
  expect(hosts).toEqual([`unresolvable.invalid:${server.port}`]);
});

test('bounded fetch converts HTML, removes active content, follows at most five redirects and times out', async () => {
  const runtime = new WebFetchRuntime({
    resolve: async () => [{address: '1.1.1.1', family: 4}],
    request: async () => ({
      status: 200,
      headers: {'content-type': 'text/html'},
      body: Buffer.from(
        '<h1>Reference</h1><script>secret-script()</script><style>.secret{}</style><p>Hello <b>world</b></p>',
      ),
    }),
  });
  const result = await runtime.fetch('https://public.example/', {authorize: async () => true});
  expect(result.content).toContain('# Reference');
  expect(result.content).toContain('**world**');
  expect(result.content).not.toContain('secret');
  const redirects = new WebFetchRuntime({
    resolve: async () => [{address: '1.1.1.1', family: 4}],
    request: async () => ({status: 302, headers: {location: '/again'}, body: new Uint8Array()}),
  });
  await expect(redirects.fetch('https://public.example/', {authorize: async () => true})).rejects.toMatchObject({
    code: 'PROTOCOL',
  });
  const huge = new WebFetchRuntime({
    resolve: async () => [{address: '1.1.1.1', family: 4}],
    request: async () => ({
      status: 200,
      headers: {'content-type': 'text/plain'},
      body: new Uint8Array(5 * 1024 * 1024 + 1),
    }),
  });
  await expect(huge.fetch('https://public.example/', {authorize: async () => true})).rejects.toMatchObject({
    code: 'PROTOCOL',
  });
  const slow = new WebFetchRuntime({
    resolve: () => new Promise(() => {}),
    request: async () => {
      throw new Error('unreachable');
    },
  });
  await expect(
    slow.fetch('https://public.example/', {authorize: async () => true, timeout: 0.01}),
  ).rejects.toMatchObject({code: 'TIMEOUT'});
});

test('text conversion omits scripts and styles just like markdown; html explicitly returns source', async () => {
  const runtime = new WebFetchRuntime({
    resolve: async () => [{address: '1.1.1.1', family: 4}],
    request: async () => ({
      status: 200,
      headers: {'content-type': 'text/html'},
      body: Buffer.from('<p>Visible</p><script>hidden-script</script><style>hidden-style</style>'),
    }),
  });
  const plain = await runtime.fetch('https://public.example/', {authorize: async () => true, format: 'text'});
  expect(plain.content).toContain('Visible');
  expect(plain.content).not.toContain('hidden-script');
  expect(plain.content).not.toContain('hidden-style');
  const html = await runtime.fetch('https://public.example/', {authorize: async () => true, format: 'html'});
  expect(html.content).toContain('<p>Visible</p>');
});

test('real HTTP transport cancels oversized and aborted streams without waiting for EOF', async () => {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname === '/big') return new Response(new Uint8Array(5 * 1024 * 1024 + 1));
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('pending'));
          },
        }),
      );
    },
  });
  cleanup.push(() => server.stop(true));
  const address = {address: '127.0.0.1', family: 4};
  await expect(
    requestPinned(new URL(`http://fixture.invalid:${server.port}/big`), address, new AbortController().signal),
  ).rejects.toMatchObject({code: 'PROTOCOL'});
  const signal = AbortSignal.timeout(20);
  await expect(requestPinned(new URL(`http://fixture.invalid:${server.port}/slow`), address, signal)).rejects.toThrow();
});

test('public IPv6 transport failure falls back only to the already validated IPv4 answer', async () => {
  const attempted: string[] = [];
  let resolutions = 0;
  const authorized: string[] = [];
  const runtime = new WebFetchRuntime({
    resolve: async () => {
      resolutions++;
      return [
        {address: '2606:4700:4700::1111', family: 6},
        {address: '1.1.1.1', family: 4},
      ];
    },
    request: async (_url, address) => {
      attempted.push(address.address);
      if (address.family === 6) throw Object.assign(new Error('unreachable'), {code: 'ECONNREFUSED'});
      return {status: 200, headers: {'content-type': 'text/plain'}, body: Buffer.from('reachable through IPv4')};
    },
  });
  const result = await runtime.fetch('https://public.example/', {
    authorize: async url => {
      authorized.push(url);
      return true;
    },
  });
  expect(result.content).toContain('reachable through IPv4');
  expect(attempted).toEqual(['2606:4700:4700::1111', '1.1.1.1']);
  expect(resolutions).toBe(1);
  expect(authorized).toEqual(['https://public.example/']);
});

test('address fallback never tries a private later answer or repeats a response/error at application level', async () => {
  let attempts = 0;
  const mixed = new WebFetchRuntime({
    resolve: async () => [
      {address: '2606:4700:4700::1111', family: 6},
      {address: '127.0.0.1', family: 4},
    ],
    request: async () => {
      attempts++;
      throw new Error('no connection permitted');
    },
  });
  await expect(mixed.fetch('https://public.example/', {authorize: async () => true})).rejects.toMatchObject({
    code: 'POLICY',
  });
  expect(attempts).toBe(0);
  const responseFailure = new WebFetchRuntime({
    resolve: async () => [
      {address: '2606:4700:4700::1111', family: 6},
      {address: '1.1.1.1', family: 4},
    ],
    request: async () => {
      attempts++;
      return {status: 403, headers: {}, body: new Uint8Array()};
    },
  });
  await expect(responseFailure.fetch('https://public.example/', {authorize: async () => true})).rejects.toMatchObject({
    code: 'TRANSPORT',
  });
  expect(attempts).toBe(1);
});

test('a black-holed first connection gets a bounded slice so validated IPv4 fits the total deadline', async () => {
  const tried: string[] = [];
  const budgets: number[] = [];
  const runtime = new WebFetchRuntime({
    resolve: async () => [
      {address: '2606:4700:4700::1111', family: 6},
      {address: '1.1.1.1', family: 4},
    ],
    request: async (_url, address, _signal, budget?: number) => {
      tried.push(address.address);
      expect(budget).toBeGreaterThan(0);
      expect(budget).toBeLessThanOrEqual(50);
      budgets.push(budget!);
      if (address.family === 6) {
        await Bun.sleep(budget!);
        throw Object.assign(new Error('connect timed out'), {code: 'ETIMEDOUT'});
      }
      return {status: 200, headers: {'content-type': 'text/plain'}, body: Buffer.from('fallback')};
    },
  });
  expect(
    (await runtime.fetch('https://public.example/', {timeout: 0.1, authorize: async () => true})).content,
  ).toContain('fallback');
  expect(tried).toHaveLength(2);
  expect(budgets).toHaveLength(2);
});

test('cancellation while trying the first address stops all later address attempts', async () => {
  const controller = new AbortController();
  let attempts = 0;
  const runtime = new WebFetchRuntime({
    resolve: async () => [
      {address: '2606:4700:4700::1111', family: 6},
      {address: '1.1.1.1', family: 4},
    ],
    request: async (_url, _address, signal) => {
      attempts++;
      queueMicrotask(() => controller.abort());
      return await new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(new Error('cancelled')), {once: true}),
      );
    },
  });
  await expect(
    runtime.fetch('https://public.example/', {signal: controller.signal, authorize: async () => true}),
  ).rejects.toMatchObject({code: 'CANCELLED'});
  expect(attempts).toBe(1);
});

test('fallback connections remain pinned on real local sockets without re-resolving the URL hostname', async () => {
  const hosts: string[] = [];
  const attempts: string[] = [];
  let resolutions = 0;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      hosts.push(request.headers.get('host') ?? '');
      return new Response('real pinned fallback');
    },
  });
  cleanup.push(() => server.stop(true));
  const runtime = new WebFetchRuntime({
    resolve: async () => {
      resolutions++;
      return [
        {address: '1.1.1.1', family: 4},
        {address: '8.8.8.8', family: 4},
      ];
    },
    request: (url, address, signal, budget) => {
      attempts.push(address.address);
      // Fixture-only adapter maps validated public test identities to two actual loopback sockets.
      return requestPinned(
        url,
        {address: address.address === '1.1.1.1' ? '127.0.0.2' : '127.0.0.1', family: 4},
        signal,
        budget,
      );
    },
  });
  expect(
    (await runtime.fetch(`http://unresolvable.invalid:${server.port}/`, {authorize: async () => true})).content,
  ).toContain('real pinned fallback');
  expect(resolutions).toBe(1);
  expect(attempts).toEqual(['1.1.1.1', '8.8.8.8']);
  expect(hosts).toEqual([`unresolvable.invalid:${server.port}`]);
});

test('DNS64/NAT64 64:ff9b::/96 answers embedding public IPv4 are skipped when public answers exist, while private or solo NAT64 fails closed', async () => {
  const attempted: string[] = [];
  const runtime = new WebFetchRuntime({
    resolve: async () => [
      {address: '64:ff9b::2a71:b06', family: 6},
      {address: '64:ff9b::5dbc:8302', family: 6},
      {address: '42.113.11.6', family: 4},
      {address: '93.188.131.2', family: 4},
    ],
    request: async (_url, address) => {
      attempted.push(address.address);
      return {status: 200, headers: {'content-type': 'text/plain'}, body: Buffer.from('ok via public ipv4')};
    },
  });
  const ok = await runtime.fetch('https://public.example/', {authorize: async () => true});
  expect(ok.content).toContain('ok via public ipv4');
  expect(attempted).toEqual(['42.113.11.6']);

  let blockedAttempts = 0;
  for (const answers of [
    // Private embedded IPv4 inside NAT64 WKP (127.0.0.1 and 169.254.169.254)
    [
      {address: '64:ff9b::7f00:1', family: 6},
      {address: '42.113.11.6', family: 4},
    ],
    [
      {address: '64:ff9b::a9fe:a9fe', family: 6},
      {address: '42.113.11.6', family: 4},
    ],
    [
      {address: '64:ff9b::10.0.0.1', family: 6},
      {address: '42.113.11.6', family: 4},
    ],
    // Local-use NAT64 prefix (RFC 8215 64:ff9b:1::/48)
    [
      {address: '64:ff9b:1::2a71:b06', family: 6},
      {address: '42.113.11.6', family: 4},
    ],
    // Solo NAT64 without any direct public destination
    [{address: '64:ff9b::2a71:b06', family: 6}],
  ]) {
    const denied = new WebFetchRuntime({
      resolve: async () => answers,
      request: async () => {
        blockedAttempts++;
        throw new Error('must not connect');
      },
    });
    await expect(denied.fetch('https://public.example/', {authorize: async () => true})).rejects.toMatchObject({
      code: 'POLICY',
    });
  }
  await expect(runtime.fetch('https://[64:ff9b::2a71:b06]/', {authorize: async () => true})).rejects.toMatchObject({
    code: 'POLICY',
  });
  expect(blockedAttempts).toBe(0);
});

test('parseFetchUrl rejects trailing-dot local/internal FQDNs and requestPinned handles case-insensitive identity and premature socket close', async () => {
  for (const url of [
    'http://localhost./',
    'http://sub.localhost./path',
    'http://printer.local./',
    'http://metadata.google.internal./computeMetadata/v1/',
    'http://127.0.0.1./',
  ]) {
    expect(() => parseFetchUrl(url)).toThrow();
  }

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch() {
      return new Response('ok-identity', {headers: {'content-encoding': 'Identity', 'content-type': 'text/plain'}});
    },
  });
  cleanup.push(() => server.stop(true));
  const ok = await requestPinned(
    new URL(`http://fixture.invalid:${server.port}/`),
    {address: '127.0.0.1', family: 4},
    new AbortController().signal,
  );
  expect(ok.status).toBe(200);
  expect(Buffer.from(ok.body).toString()).toBe('ok-identity');

  // Raw TCP server that sends headers with Content-Length: 100 then abruptly closes after 4 bytes.
  const {createServer} = await import('node:net');
  const rawServer = createServer(socket => {
    socket.once('data', () => {
      socket.write('HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 100\r\n\r\npart');
      socket.destroy();
    });
  });
  await new Promise<void>(resolve => rawServer.listen(0, '127.0.0.1', resolve));
  const port = (rawServer.address() as {port: number}).port;
  cleanup.push(() => new Promise<void>(resolve => rawServer.close(() => resolve())));
  await expect(
    requestPinned(
      new URL(`http://fixture.invalid:${port}/`),
      {address: '127.0.0.1', family: 4},
      AbortSignal.timeout(2000),
    ),
  ).rejects.toMatchObject({code: 'TRANSPORT'});
});

test('web_fetch and web_search enforce plan mode and deny rules before existing session grants and during revalidation', async () => {
  const grants = new SessionGrants();
  let mode: 'default' | 'plan' = 'default';
  let denyRules: string[] = [];
  let searchCalls = 0;
  let onApprove: (() => void) | undefined;
  const requests: ApprovalRequest[] = [];
  const dispatcher = new ToolDispatcher({
    workspace: new WorkspaceRoot(process.cwd()),
    grants,
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, permissionMode: mode, readOnly: false}),
    permissionRules: () => ({allow: [], ask: [], deny: denyRules}),
    web: {
      searchEndpoint: 'https://search.example/api',
      search: async () => {
        searchCalls++;
        return 'search-ok';
      },
    },
    redact: s => s,
    approve: async request => {
      requests.push(request);
      onApprove?.();
      return 'session';
    },
  });

  // 1. Grant session access for web_search, then hot-reload deny rule without clearing grants.
  expect(await dispatcher.invoke({id: 'ws-1', name: 'web_search', input: {query: 'first'}})).toMatchObject({
    status: 'ok',
    content: 'search-ok',
  });
  expect(searchCalls).toBe(1);
  expect(requests).toHaveLength(1);
  expect(grants.has('network.search', 'https://search.example')).toBe(true);

  denyRules = ['WebSearch'];
  expect(await dispatcher.invoke({id: 'ws-2', name: 'web_search', input: {query: 'denied-by-rule'}})).toMatchObject({
    status: 'denied',
    code: 'DENIED',
  });
  expect(searchCalls).toBe(1);
  expect(requests).toHaveLength(1);

  // 2. Plan mode also overrides an existing session grant on web_search and web_fetch.
  denyRules = [];
  mode = 'plan';
  expect(await dispatcher.invoke({id: 'ws-3', name: 'web_search', input: {query: 'denied-by-plan'}})).toMatchObject({
    status: 'denied',
    code: 'MODE_RESTRICTED',
  });
  expect(searchCalls).toBe(1);

  grants.grant('network.connect', 'https://public.example');
  expect(
    await dispatcher.invoke({id: 'wf-1', name: 'web_fetch', input: {url: 'https://public.example/'}}),
  ).toMatchObject({status: 'denied', code: 'MODE_RESTRICTED'});

  // 3. Hot-reloaded WebFetch deny rule overrides an existing network.connect session grant.
  mode = 'default';
  denyRules = ['WebFetch(domain:public.example)'];
  expect(
    await dispatcher.invoke({id: 'wf-2', name: 'web_fetch', input: {url: 'https://public.example/page'}}),
  ).toMatchObject({status: 'denied', code: 'DENIED'});
  expect(requests).toHaveLength(1);

  // 4. Mid-approval deny rule or plan switch is caught by revalidation before execution.
  grants.clear();
  denyRules = [];
  mode = 'default';
  onApprove = () => {
    denyRules = ['WebSearch'];
  };
  expect(await dispatcher.invoke({id: 'ws-4', name: 'web_search', input: {query: 'raced-deny'}})).toMatchObject({
    status: 'denied',
    code: 'DENIED',
  });
  expect(searchCalls).toBe(1);

  grants.clear();
  denyRules = [];
  onApprove = () => {
    mode = 'plan';
  };
  expect(await dispatcher.invoke({id: 'ws-5', name: 'web_search', input: {query: 'raced-plan'}})).toMatchObject({
    status: 'denied',
    code: 'MODE_RESTRICTED',
  });
  expect(searchCalls).toBe(1);
});
