import dgram from 'node:dgram';
import dns from 'node:dns';
import dnsPromises from 'node:dns/promises';
import http from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import {
  test as base,
  expect,
  type APIRequestContext,
  type BrowserContext,
} from '@playwright/test';

const ALLOWED_HTTP_ORIGINS = new Set(['http://localhost:4173', 'http://127.0.0.1:4173']);
const ALLOWED_WS_ORIGINS = new Set(['ws://localhost:4173', 'ws://127.0.0.1:4173']);
const ALLOWED_ORIGINS = new Set([...ALLOWED_HTTP_ORIGINS, ...ALLOWED_WS_ORIGINS]);
const ALLOWED_PROTOCOLS = new Set(['data:', 'blob:', 'about:']);
const DEFAULT_BASE_URL = 'http://localhost:4173';

const API_REQUEST_METHODS = ['fetch', 'get', 'post', 'put', 'patch', 'delete', 'head'] as const;
type ApiRequestMethod = (typeof API_REQUEST_METHODS)[number];

const DNS_RESOLVER_METHODS = [
  'resolve',
  'resolve4',
  'resolve6',
  'resolveAny',
  'resolveCaa',
  'resolveCname',
  'resolveMx',
  'resolveNaptr',
  'resolveNs',
  'resolvePtr',
  'resolveSoa',
  'resolveSrv',
  'resolveTlsa',
  'resolveTxt',
  'reverse',
] as const;
type DnsResolverMethod = (typeof DNS_RESOLVER_METHODS)[number];

const wrappedApiRequestContexts = new WeakSet<APIRequestContext>();
const guardBlockedUrlsMap = new WeakMap<OfflineGuard, string[]>();
let nodeOfflineGuardInstalled = false;

export function isAllowedNetworkUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    return true;
  }

  return ALLOWED_ORIGINS.has(parsed.origin);
}

export function isAllowedWebSocketUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  return parsed.protocol === 'ws:' && ALLOWED_WS_ORIGINS.has(parsed.origin);
}

function isAllowedApiRequestUrl(rawUrl: string, baseURL = DEFAULT_BASE_URL): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl, baseURL);
  } catch {
    return false;
  }

  return ALLOWED_HTTP_ORIGINS.has(parsed.origin);
}

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1';
}

function createNodeOfflineError(api: string, target: string): Error {
  return new Error(
    `Offline test guard blocked outbound network request via ${api} to "${target}". Tests must not use the network.`,
  );
}

function describeFetchTarget(input: string | URL | Request): string {
  if (typeof input === 'string') {
    return input;
  }
  if (input instanceof URL) {
    return input.href;
  }
  return input.url;
}

function describeUrlOrStringTarget(input: string | URL): string {
  return typeof input === 'string' ? input : input.href;
}

function describeHttpTarget(defaultProtocol: 'http:' | 'https:', input: unknown): string {
  if (typeof input === 'string') {
    return input;
  }
  if (input instanceof URL) {
    return input.href;
  }
  if (typeof input === 'object' && input !== null) {
    const opts = input as http.RequestOptions;
    const protocol = opts.protocol ?? defaultProtocol;
    const host = opts.hostname ?? opts.host ?? 'localhost';
    const port =
      opts.port !== undefined && opts.port !== null && !host.includes(':')
        ? `:${String(opts.port)}`
        : '';
    const path = opts.path ?? '/';
    return `${protocol}//${host}${port}${path}`;
  }
  return 'unknown';
}

function hasSocketPath(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    'socketPath' in value &&
    typeof (value as { socketPath?: unknown }).socketPath === 'string' &&
    (value as { socketPath: string }).socketPath.length > 0
  );
}

function extractHostWithoutPort(host: string): string {
  if (host.startsWith('[')) {
    const closing = host.indexOf(']');
    return closing === -1 ? host : host.slice(1, closing);
  }
  return host.split(':')[0] ?? '';
}

function isAllowedNodeHttpArgs(args: unknown[]): boolean {
  const first = args[0];
  const second = args[1];

  if (hasSocketPath(first) || hasSocketPath(second)) {
    return true;
  }

  if (typeof first === 'string' || first instanceof URL) {
    try {
      const parsed = first instanceof URL ? first : new URL(first);
      return isLoopbackHost(parsed.hostname);
    } catch {
      return false;
    }
  }

  if (typeof first === 'object' && first !== null) {
    const opts = first as { hostname?: unknown; host?: unknown };
    if (typeof opts.hostname === 'string' && opts.hostname.length > 0) {
      return isLoopbackHost(opts.hostname);
    }
    if (typeof opts.host === 'string' && opts.host.length > 0) {
      return isLoopbackHost(extractHostWithoutPort(opts.host));
    }
    return true;
  }

  return false;
}

function isAllowedNodeHttp2Authority(authority: string | URL): boolean {
  try {
    const parsed = authority instanceof URL ? authority : new URL(authority);
    return isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

function describeDgramTarget(typeOrOptions?: dgram.SocketType | dgram.SocketOptions): string {
  if (!typeOrOptions) {
    return 'unknown';
  }
  if (typeof typeOrOptions === 'string') {
    return typeOrOptions;
  }
  return typeOrOptions.type;
}

function describeDgramBindTarget(args: unknown[]): string {
  const first = args[0];
  if (typeof first === 'number') {
    const address = typeof args[1] === 'string' ? args[1] : '0.0.0.0';
    return `${address}:${String(first)}`;
  }
  if (typeof first === 'object' && first !== null) {
    const opts = first as { port?: unknown; address?: unknown };
    const address = typeof opts.address === 'string' ? opts.address : '0.0.0.0';
    const port = opts.port !== undefined && opts.port !== null ? `:${String(opts.port)}` : '';
    return `${address}${port}`;
  }
  return 'socket';
}

function describeDgramSendTarget(args: unknown[]): string {
  if (typeof args[1] === 'number' && typeof args[2] === 'number' && typeof args[3] === 'number') {
    const address = typeof args[4] === 'string' ? args[4] : 'localhost';
    return `${address}:${String(args[3])}`;
  }
  if (typeof args[1] === 'number') {
    const address = typeof args[2] === 'string' ? args[2] : 'localhost';
    return `${address}:${String(args[1])}`;
  }
  return 'datagram';
}

function describeDgramConnectTarget(args: unknown[]): string {
  const port = args[0];
  const address = typeof args[1] === 'string' ? args[1] : 'localhost';
  return `${address}:${String(port ?? 'unknown')}`;
}

function installNodeOfflineGuard(): void {
  if (nodeOfflineGuardInstalled) {
    return;
  }
  nodeOfflineGuardInstalled = true;

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const target = describeFetchTarget(input);
    if (!isAllowedNetworkUrl(target)) {
      throw createNodeOfflineError('fetch', target);
    }
    return originalFetch(input, init);
  }) as typeof globalThis.fetch;

  const OriginalWebSocket = globalThis.WebSocket;
  class GuardedWebSocket extends OriginalWebSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      const target = describeUrlOrStringTarget(url);
      if (!isAllowedWebSocketUrl(target)) {
        throw createNodeOfflineError('WebSocket', target);
      }
      if (protocols === undefined) {
        super(url);
      } else {
        super(url, protocols);
      }
    }
  }
  globalThis.WebSocket = GuardedWebSocket as unknown as typeof globalThis.WebSocket;

  const originalHttpRequest = http.request;
  const originalHttpGet = http.get;
  const originalHttpsRequest = https.request;
  const originalHttpsGet = https.get;
  const originalHttp2Connect = http2.connect;

  http.request = (function guardedHttpRequest(this: unknown, ...args: unknown[]) {
    if (isAllowedNodeHttpArgs(args)) {
      return (originalHttpRequest as (...innerArgs: unknown[]) => http.ClientRequest).apply(
        this,
        args,
      );
    }
    throw createNodeOfflineError('node:http.request', describeHttpTarget('http:', args[0]));
  }) as typeof http.request;

  http.get = (function guardedHttpGet(this: unknown, ...args: unknown[]) {
    if (isAllowedNodeHttpArgs(args)) {
      return (originalHttpGet as (...innerArgs: unknown[]) => http.ClientRequest).apply(this, args);
    }
    throw createNodeOfflineError('node:http.get', describeHttpTarget('http:', args[0]));
  }) as typeof http.get;

  https.request = (function guardedHttpsRequest(this: unknown, ...args: unknown[]) {
    if (isAllowedNodeHttpArgs(args)) {
      return (originalHttpsRequest as (...innerArgs: unknown[]) => http.ClientRequest).apply(
        this,
        args,
      );
    }
    throw createNodeOfflineError('node:https.request', describeHttpTarget('https:', args[0]));
  }) as typeof https.request;

  https.get = (function guardedHttpsGet(this: unknown, ...args: unknown[]) {
    if (isAllowedNodeHttpArgs(args)) {
      return (originalHttpsGet as (...innerArgs: unknown[]) => http.ClientRequest).apply(
        this,
        args,
      );
    }
    throw createNodeOfflineError('node:https.get', describeHttpTarget('https:', args[0]));
  }) as typeof https.get;

  http2.connect = (function guardedHttp2Connect(
    this: unknown,
    authority: string | URL,
    ...rest: unknown[]
  ) {
    if (isAllowedNodeHttp2Authority(authority)) {
      return (originalHttp2Connect as (...innerArgs: unknown[]) => http2.ClientHttp2Session).apply(
        this,
        [authority, ...rest],
      );
    }
    throw createNodeOfflineError('node:http2.connect', describeUrlOrStringTarget(authority));
  }) as typeof http2.connect;

  dgram.createSocket = ((typeOrOptions: dgram.SocketType | dgram.SocketOptions) => {
    throw createNodeOfflineError('node:dgram.createSocket', describeDgramTarget(typeOrOptions));
  }) as typeof dgram.createSocket;

  const OriginalDgramSocket = dgram.Socket;
  OriginalDgramSocket.prototype.bind = function blockedDgramSocketBind(...args: unknown[]) {
    throw createNodeOfflineError('node:dgram.Socket.prototype.bind', describeDgramBindTarget(args));
  } as typeof dgram.Socket.prototype.bind;
  OriginalDgramSocket.prototype.send = function blockedDgramSocketSend(...args: unknown[]) {
    throw createNodeOfflineError('node:dgram.Socket.prototype.send', describeDgramSendTarget(args));
  } as typeof dgram.Socket.prototype.send;
  OriginalDgramSocket.prototype.connect = function blockedDgramSocketConnect(...args: unknown[]) {
    throw createNodeOfflineError(
      'node:dgram.Socket.prototype.connect',
      describeDgramConnectTarget(args),
    );
  } as typeof dgram.Socket.prototype.connect;

  function BlockedDgramSocket(typeOrOptions?: dgram.SocketType | dgram.SocketOptions): dgram.Socket {
    throw createNodeOfflineError('node:dgram.Socket', describeDgramTarget(typeOrOptions));
  }
  BlockedDgramSocket.prototype = OriginalDgramSocket.prototype;
  dgram.Socket = BlockedDgramSocket as unknown as typeof dgram.Socket;

  const originalDnsLookup = dns.lookup;
  const originalDnsPromisesLookup = dnsPromises.lookup;
  const originalDnsLookupService = dns.lookupService;
  const originalDnsPromisesLookupService = dnsPromises.lookupService;

  const guardedDnsPromisesLookup = (async (hostname: string, ...rest: unknown[]) => {
    if (typeof hostname === 'string' && isLoopbackHost(hostname)) {
      return (originalDnsPromisesLookup as (...innerArgs: unknown[]) => Promise<unknown>)(
        hostname,
        ...rest,
      );
    }
    throw createNodeOfflineError('node:dns/promises.lookup', String(hostname));
  }) as typeof dnsPromises.lookup;

  const guardedDnsLookup = Object.assign(
    function guardedDnsLookupFn(this: unknown, hostname: string, ...rest: unknown[]) {
      if (typeof hostname === 'string' && isLoopbackHost(hostname)) {
        return (originalDnsLookup as (...innerArgs: unknown[]) => unknown).apply(this, [
          hostname,
          ...rest,
        ]);
      }
      throw createNodeOfflineError('node:dns.lookup', String(hostname));
    },
    { __promisify__: guardedDnsPromisesLookup },
  ) as unknown as typeof dns.lookup;

  dns.lookup = guardedDnsLookup;
  dnsPromises.lookup = guardedDnsPromisesLookup;

  const guardedDnsPromisesLookupService = (async (address: string, port: number) => {
    if (typeof address === 'string' && isLoopbackHost(address)) {
      return originalDnsPromisesLookupService(address, port);
    }
    throw createNodeOfflineError(
      'node:dns/promises.lookupService',
      `${address}:${String(port)}`,
    );
  }) as typeof dnsPromises.lookupService;

  const guardedDnsLookupService = Object.assign(
    function guardedDnsLookupServiceFn(
      this: unknown,
      address: string,
      port: number,
      ...rest: unknown[]
    ) {
      if (typeof address === 'string' && isLoopbackHost(address)) {
        return (originalDnsLookupService as (...innerArgs: unknown[]) => unknown).apply(this, [
          address,
          port,
          ...rest,
        ]);
      }
      throw createNodeOfflineError('node:dns.lookupService', `${address}:${String(port)}`);
    },
    { __promisify__: guardedDnsPromisesLookupService },
  ) as unknown as typeof dns.lookupService;

  dns.lookupService = guardedDnsLookupService;
  dnsPromises.lookupService = guardedDnsPromisesLookupService;

  const dnsRecord = dns as unknown as Record<DnsResolverMethod, (...args: unknown[]) => unknown>;
  const dnsPromisesRecord = dnsPromises as unknown as Record<
    DnsResolverMethod,
    (...args: unknown[]) => Promise<unknown>
  >;
  const dnsResolverProto = dns.Resolver.prototype as unknown as Record<
    DnsResolverMethod,
    (...args: unknown[]) => unknown
  >;
  const dnsPromisesResolverProto = dnsPromises.Resolver.prototype as unknown as Record<
    DnsResolverMethod,
    (...args: unknown[]) => Promise<unknown>
  >;

  for (const method of DNS_RESOLVER_METHODS) {
    dnsRecord[method] = (hostname: unknown) => {
      throw createNodeOfflineError(`node:dns.${method}`, String(hostname));
    };
    dnsPromisesRecord[method] = async (hostname: unknown) => {
      throw createNodeOfflineError(`node:dns/promises.${method}`, String(hostname));
    };
    dnsResolverProto[method] = (hostname: unknown) => {
      throw createNodeOfflineError(`node:dns.Resolver.prototype.${method}`, String(hostname));
    };
    dnsPromisesResolverProto[method] = async (hostname: unknown) => {
      throw createNodeOfflineError(
        `node:dns/promises.Resolver.prototype.${method}`,
        String(hostname),
      );
    };
  }

  syncBuiltinESMExports();
}

installNodeOfflineGuard();

function extractApiRequestUrl(urlOrRequest: unknown): string {
  if (typeof urlOrRequest === 'string') {
    return urlOrRequest;
  }
  if (typeof urlOrRequest === 'object' && urlOrRequest !== null && 'url' in urlOrRequest) {
    const urlProp = (urlOrRequest as { url: unknown }).url;
    if (typeof urlProp === 'function') {
      return String((urlProp as () => unknown)());
    }
    if (typeof urlProp === 'string') {
      return urlProp;
    }
  }
  return String(urlOrRequest);
}

function wrapApiRequestContext(
  apiRequest: APIRequestContext,
  blockedUrls: string[],
  baseURL?: string,
): void {
  if (wrappedApiRequestContexts.has(apiRequest)) {
    return;
  }
  wrappedApiRequestContexts.add(apiRequest);

  const record = apiRequest as unknown as Record<
    ApiRequestMethod,
    (...args: unknown[]) => Promise<unknown>
  >;

  for (const method of API_REQUEST_METHODS) {
    const original = record[method].bind(apiRequest);
    record[method] = async (...args: unknown[]) => {
      const rawUrl = extractApiRequestUrl(args[0]);
      if (!isAllowedApiRequestUrl(rawUrl, baseURL)) {
        blockedUrls.push(rawUrl);
        throw createNodeOfflineError(`APIRequestContext.${method}`, rawUrl);
      }
      return original(...args);
    };
  }
}

export interface OfflineGuard {
  readonly blockedUrls: readonly string[];
  assertNoBlockedRequests(): void;
}

export async function installOfflineGuard(context: BrowserContext): Promise<OfflineGuard> {
  installNodeOfflineGuard();
  const blockedUrls: string[] = [];

  await context.route('**/*', async (route) => {
    const url = route.request().url();
    if (isAllowedNetworkUrl(url)) {
      await route.continue();
      return;
    }
    blockedUrls.push(url);
    await route.abort('blockedbyclient');
  });

  await context.routeWebSocket('**/*', (ws) => {
    const url = ws.url();
    if (isAllowedWebSocketUrl(url)) {
      ws.connectToServer();
      return;
    }
    blockedUrls.push(url);
    void ws.close({ code: 1008, reason: 'Blocked by offline test guard' });
  });

  wrapApiRequestContext(context.request, blockedUrls);

  const guard: OfflineGuard = {
    blockedUrls,
    assertNoBlockedRequests() {
      if (blockedUrls.length > 0) {
        const list = blockedUrls.map((url) => `  - ${url}`).join('\n');
        throw new Error(`Offline test guard blocked external network request(s):\n${list}`);
      }
    },
  };
  guardBlockedUrlsMap.set(guard, blockedUrls);
  return guard;
}

export const test = base.extend<{ offlineGuard: OfflineGuard }>({
  offlineGuard: [
    async ({ context }, use) => {
      const guard = await installOfflineGuard(context);
      await use(guard);
      guard.assertNoBlockedRequests();
    },
    { auto: true },
  ],
  request: async ({ request, offlineGuard, baseURL }, use) => {
    const blockedUrls = guardBlockedUrlsMap.get(offlineGuard) ?? [];
    wrapApiRequestContext(request, blockedUrls, baseURL);
    await use(request);
  },
});

export { expect };
