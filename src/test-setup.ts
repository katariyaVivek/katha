import dgram from 'node:dgram';
import dns from 'node:dns';
import dnsPromises from 'node:dns/promises';
import http from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import tls from 'node:tls';
import workerThreads from 'node:worker_threads';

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

function describeHttpTarget(
  defaultProtocol: 'http:' | 'https:',
  input: string | URL | http.RequestOptions,
): string {
  if (typeof input === 'string') {
    return input;
  }
  if (input instanceof URL) {
    return input.href;
  }
  const protocol = input.protocol ?? defaultProtocol;
  const host = input.hostname ?? input.host ?? 'localhost';
  const port =
    input.port !== undefined && input.port !== null && !host.includes(':')
      ? `:${String(input.port)}`
      : '';
  const path = input.path ?? '/';
  return `${protocol}//${host}${port}${path}`;
}

function isIpcPath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && Number.isNaN(Number(value));
}

function isIpcNetConnect(args: unknown[]): boolean {
  if (args.length === 0) {
    return false;
  }
  const first = args[0];
  if (isIpcPath(first)) {
    return true;
  }
  if (Array.isArray(first)) {
    return isIpcNetConnect(first);
  }
  if (typeof first === 'object' && first !== null) {
    const opts = first as { path?: unknown; port?: unknown };
    return isIpcPath(opts.path) && opts.port === undefined;
  }
  return false;
}

function describeNetTarget(args: unknown[]): string {
  const first = args[0];
  if (Array.isArray(first)) {
    return describeNetTarget(first);
  }
  if (typeof first === 'number' || (typeof first === 'string' && !Number.isNaN(Number(first)))) {
    const host = typeof args[1] === 'string' ? args[1] : 'localhost';
    return `${host}:${String(first)}`;
  }
  if (typeof first === 'object' && first !== null) {
    const opts = first as { host?: unknown; hostname?: unknown; port?: unknown; path?: unknown };
    if (typeof opts.path === 'string' && opts.port === undefined) {
      return opts.path;
    }
    const host =
      typeof opts.host === 'string'
        ? opts.host
        : typeof opts.hostname === 'string'
          ? opts.hostname
          : 'localhost';
    const port = opts.port !== undefined && opts.port !== null ? `:${String(opts.port)}` : '';
    return `${host}${port}`;
  }
  return 'unknown';
}

function describeTlsTarget(args: unknown[]): string {
  const first = args[0];
  if (typeof first === 'number') {
    const second = args[1];
    const host =
      typeof second === 'string'
        ? second
        : typeof second === 'object' && second !== null && 'host' in second && typeof second.host === 'string'
          ? second.host
          : 'localhost';
    return `${host}:${String(first)}`;
  }
  if (typeof first === 'object' && first !== null) {
    const opts = first as { host?: unknown; servername?: unknown; port?: unknown; path?: unknown };
    if (typeof opts.path === 'string' && opts.port === undefined) {
      return opts.path;
    }
    const host =
      typeof opts.host === 'string'
        ? opts.host
        : typeof opts.servername === 'string'
          ? opts.servername
          : 'localhost';
    const port = opts.port !== undefined && opts.port !== null ? `:${String(opts.port)}` : '';
    return `${host}${port}`;
  }
  return 'unknown';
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

function createOfflineError(api: string, target: string): Error {
  return new Error(
    `Offline test guard blocked outbound network request via ${api} to "${target}". Tests must not use the network.`,
  );
}

const blockedFetch: typeof globalThis.fetch = async (input) => {
  throw createOfflineError('fetch', describeFetchTarget(input));
};

globalThis.fetch = blockedFetch;

class BlockedWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  constructor(url: string | URL, _protocols?: string | string[]) {
    throw createOfflineError('WebSocket', describeUrlOrStringTarget(url));
  }
}

globalThis.WebSocket = BlockedWebSocket as unknown as typeof globalThis.WebSocket;

const blockedHttpRequest = ((input: string | URL | http.RequestOptions) => {
  throw createOfflineError('node:http.request', describeHttpTarget('http:', input));
}) as typeof http.request;

const blockedHttpGet = ((input: string | URL | http.RequestOptions) => {
  throw createOfflineError('node:http.get', describeHttpTarget('http:', input));
}) as typeof http.get;

const blockedHttpsRequest = ((input: string | URL | https.RequestOptions) => {
  throw createOfflineError('node:https.request', describeHttpTarget('https:', input));
}) as typeof https.request;

const blockedHttpsGet = ((input: string | URL | https.RequestOptions) => {
  throw createOfflineError('node:https.get', describeHttpTarget('https:', input));
}) as typeof https.get;

http.request = blockedHttpRequest;
http.get = blockedHttpGet;
https.request = blockedHttpsRequest;
https.get = blockedHttpsGet;

const blockedHttp2Connect = ((authority: string | URL) => {
  throw createOfflineError('node:http2.connect', describeUrlOrStringTarget(authority));
}) as typeof http2.connect;

http2.connect = blockedHttp2Connect;

const originalNetConnect = net.connect;
const originalNetCreateConnection = net.createConnection;
const originalSocketConnect = net.Socket.prototype.connect;

const blockedNetConnect = (function (this: unknown, ...args: unknown[]) {
  if (isIpcNetConnect(args)) {
    return (originalNetConnect as (...innerArgs: unknown[]) => net.Socket).apply(this, args);
  }
  throw createOfflineError('node:net.connect', describeNetTarget(args));
}) as typeof net.connect;

const blockedNetCreateConnection = (function (this: unknown, ...args: unknown[]) {
  if (isIpcNetConnect(args)) {
    return (originalNetCreateConnection as (...innerArgs: unknown[]) => net.Socket).apply(this, args);
  }
  throw createOfflineError('node:net.createConnection', describeNetTarget(args));
}) as typeof net.createConnection;

const blockedSocketConnect = (function (this: net.Socket, ...args: unknown[]) {
  if (isIpcNetConnect(args)) {
    return (originalSocketConnect as (this: net.Socket, ...innerArgs: unknown[]) => net.Socket).apply(
      this,
      args,
    );
  }
  throw createOfflineError('node:net.Socket.prototype.connect', describeNetTarget(args));
}) as typeof net.Socket.prototype.connect;

net.connect = blockedNetConnect;
net.createConnection = blockedNetCreateConnection;
net.Socket.prototype.connect = blockedSocketConnect;

const blockedTlsConnect = ((...args: unknown[]) => {
  throw createOfflineError('node:tls.connect', describeTlsTarget(args));
}) as typeof tls.connect;

tls.connect = blockedTlsConnect;

const blockedDgramCreateSocket = ((typeOrOptions: dgram.SocketType | dgram.SocketOptions) => {
  throw createOfflineError('node:dgram.createSocket', describeDgramTarget(typeOrOptions));
}) as typeof dgram.createSocket;

dgram.createSocket = blockedDgramCreateSocket;

const OriginalDgramSocket = dgram.Socket;

OriginalDgramSocket.prototype.bind = function blockedDgramSocketBind(...args: unknown[]) {
  throw createOfflineError('node:dgram.Socket.prototype.bind', describeDgramBindTarget(args));
} as typeof dgram.Socket.prototype.bind;

OriginalDgramSocket.prototype.send = function blockedDgramSocketSend(...args: unknown[]) {
  throw createOfflineError('node:dgram.Socket.prototype.send', describeDgramSendTarget(args));
} as typeof dgram.Socket.prototype.send;

OriginalDgramSocket.prototype.connect = function blockedDgramSocketConnect(...args: unknown[]) {
  throw createOfflineError('node:dgram.Socket.prototype.connect', describeDgramConnectTarget(args));
} as typeof dgram.Socket.prototype.connect;

function BlockedDgramSocket(typeOrOptions?: dgram.SocketType | dgram.SocketOptions): dgram.Socket {
  throw createOfflineError('node:dgram.Socket', describeDgramTarget(typeOrOptions));
}
BlockedDgramSocket.prototype = OriginalDgramSocket.prototype;

dgram.Socket = BlockedDgramSocket as unknown as typeof dgram.Socket;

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

const DNS_HOSTNAME_METHODS = ['lookup', ...DNS_RESOLVER_METHODS] as const;

type DnsResolverMethod = (typeof DNS_RESOLVER_METHODS)[number];
type DnsHostnameMethod = (typeof DNS_HOSTNAME_METHODS)[number];

const dnsRecord = dns as unknown as Record<DnsHostnameMethod, (...args: unknown[]) => unknown>;
const dnsPromisesRecord = dnsPromises as unknown as Record<
  DnsHostnameMethod,
  (...args: unknown[]) => Promise<unknown>
>;

for (const method of DNS_HOSTNAME_METHODS) {
  dnsRecord[method] = (hostname: unknown) => {
    throw createOfflineError(`node:dns.${method}`, String(hostname));
  };
  dnsPromisesRecord[method] = async (hostname: unknown) => {
    throw createOfflineError(`node:dns/promises.${method}`, String(hostname));
  };
}

const dnsResolverProto = dns.Resolver.prototype as unknown as Record<
  DnsResolverMethod,
  (...args: unknown[]) => unknown
>;
const dnsPromisesResolverProto = dnsPromises.Resolver.prototype as unknown as Record<
  DnsResolverMethod,
  (...args: unknown[]) => Promise<unknown>
>;

for (const method of DNS_RESOLVER_METHODS) {
  dnsResolverProto[method] = (hostname: unknown) => {
    throw createOfflineError(`node:dns.Resolver.prototype.${method}`, String(hostname));
  };
  dnsPromisesResolverProto[method] = async (hostname: unknown) => {
    throw createOfflineError(`node:dns/promises.Resolver.prototype.${method}`, String(hostname));
  };
}

const blockedDnsPromisesLookupService = (async (address: string, port: number) => {
  throw createOfflineError('node:dns/promises.lookupService', `${address}:${String(port)}`);
}) as typeof dnsPromises.lookupService;

const blockedDnsLookupService = Object.assign(
  (address: string, port: number) => {
    throw createOfflineError('node:dns.lookupService', `${address}:${String(port)}`);
  },
  { __promisify__: blockedDnsPromisesLookupService },
) as unknown as typeof dns.lookupService;

dns.lookupService = blockedDnsLookupService;
dnsPromises.lookupService = blockedDnsPromisesLookupService;

class BlockedWorker {
  constructor(filename: string | URL, _options?: workerThreads.WorkerOptions) {
    throw createOfflineError('node:worker_threads.Worker', describeUrlOrStringTarget(filename));
  }
}

workerThreads.Worker = BlockedWorker as unknown as typeof workerThreads.Worker;

syncBuiltinESMExports();
