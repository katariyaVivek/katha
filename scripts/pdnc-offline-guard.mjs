// Node 22 offline network guard for the PDNC score runner.
// Uses Node 22 built-in modules only with zero external dependencies.
// Exported as a pure helper so `scripts/pdnc-offline-preload.mjs` can install it via
// `node --import` before ESM imports load and `scripts/pdnc-run.mjs` can install it
// idempotently at runtime without affecting `scripts/pdnc-record-ai.mjs`.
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

const GUARD_INSTALLED_SYMBOL = Symbol.for('katha.pdncOfflineGuardInstalled');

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
];

const DNS_HOSTNAME_METHODS = ['lookup', ...DNS_RESOLVER_METHODS];

function describeFetchTarget(input) {
  if (typeof input === 'string') {
    return input;
  }
  if (input instanceof URL) {
    return input.href;
  }
  if (input && typeof input === 'object' && typeof input.url === 'string') {
    return input.url;
  }
  return String(input);
}

function describeUrlOrStringTarget(input) {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : String(input);
}

function describeHttpTarget(defaultProtocol, input) {
  if (typeof input === 'string') {
    return input;
  }
  if (input instanceof URL) {
    return input.href;
  }
  if (!input || typeof input !== 'object') {
    return `${defaultProtocol}//unknown`;
  }
  const protocol = input.protocol ?? defaultProtocol;
  const host = input.hostname ?? input.host ?? 'localhost';
  const port =
    input.port !== undefined && input.port !== null && !String(host).includes(':')
      ? `:${String(input.port)}`
      : '';
  const path = input.path ?? '/';
  return `${protocol}//${host}${port}${path}`;
}

function isIpcPath(value) {
  return typeof value === 'string' && value.length > 0 && Number.isNaN(Number(value));
}

function isIpcNetConnect(args) {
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
    return isIpcPath(first.path) && first.port === undefined;
  }
  return false;
}

function describeNetTarget(args) {
  const first = args[0];
  if (Array.isArray(first)) {
    return describeNetTarget(first);
  }
  if (typeof first === 'number' || (typeof first === 'string' && !Number.isNaN(Number(first)))) {
    const host = typeof args[1] === 'string' ? args[1] : 'localhost';
    return `${host}:${String(first)}`;
  }
  if (typeof first === 'object' && first !== null) {
    if (typeof first.path === 'string' && first.port === undefined) {
      return first.path;
    }
    const host =
      typeof first.host === 'string'
        ? first.host
        : typeof first.hostname === 'string'
          ? first.hostname
          : 'localhost';
    const port = first.port !== undefined && first.port !== null ? `:${String(first.port)}` : '';
    return `${host}${port}`;
  }
  return 'unknown';
}

function describeTlsTarget(args) {
  const first = args[0];
  if (typeof first === 'number') {
    const second = args[1];
    const host =
      typeof second === 'string'
        ? second
        : typeof second === 'object' && second !== null && typeof second.host === 'string'
          ? second.host
          : 'localhost';
    return `${host}:${String(first)}`;
  }
  if (typeof first === 'object' && first !== null) {
    if (typeof first.path === 'string' && first.port === undefined) {
      return first.path;
    }
    const host =
      typeof first.host === 'string'
        ? first.host
        : typeof first.servername === 'string'
          ? first.servername
          : 'localhost';
    const port = first.port !== undefined && first.port !== null ? `:${String(first.port)}` : '';
    return `${host}${port}`;
  }
  return 'unknown';
}

function describeDgramTarget(typeOrOptions) {
  if (!typeOrOptions) {
    return 'unknown';
  }
  if (typeof typeOrOptions === 'string') {
    return typeOrOptions;
  }
  return String(typeOrOptions.type ?? 'unknown');
}

function describeDgramBindTarget(args) {
  const first = args[0];
  if (typeof first === 'number') {
    const address = typeof args[1] === 'string' ? args[1] : '0.0.0.0';
    return `${address}:${String(first)}`;
  }
  if (typeof first === 'object' && first !== null) {
    const address = typeof first.address === 'string' ? first.address : '0.0.0.0';
    const port = first.port !== undefined && first.port !== null ? `:${String(first.port)}` : '';
    return `${address}${port}`;
  }
  return 'socket';
}

function describeDgramSendTarget(args) {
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

function describeDgramConnectTarget(args) {
  const port = args[0];
  const address = typeof args[1] === 'string' ? args[1] : 'localhost';
  return `${address}:${String(port ?? 'unknown')}`;
}

function createOfflineError(api, target) {
  return new Error(
    `PDNC offline guard blocked outbound network request via ${api} to "${target}". PDNC scoring must run completely offline.`,
  );
}

export function isPdncOfflineGuardInstalled() {
  return globalThis[GUARD_INSTALLED_SYMBOL] === true;
}

export function installPdncOfflineGuard() {
  if (isPdncOfflineGuardInstalled()) {
    return;
  }
  globalThis[GUARD_INSTALLED_SYMBOL] = true;

  globalThis.fetch = async (input) => {
    throw createOfflineError('fetch', describeFetchTarget(input));
  };

  class BlockedWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;

    constructor(url) {
      throw createOfflineError('WebSocket', describeUrlOrStringTarget(url));
    }
  }
  globalThis.WebSocket = BlockedWebSocket;

  http.request = (input) => {
    throw createOfflineError('node:http.request', describeHttpTarget('http:', input));
  };
  http.get = (input) => {
    throw createOfflineError('node:http.get', describeHttpTarget('http:', input));
  };
  https.request = (input) => {
    throw createOfflineError('node:https.request', describeHttpTarget('https:', input));
  };
  https.get = (input) => {
    throw createOfflineError('node:https.get', describeHttpTarget('https:', input));
  };
  http2.connect = (authority) => {
    throw createOfflineError('node:http2.connect', describeUrlOrStringTarget(authority));
  };

  const originalNetConnect = net.connect;
  const originalNetCreateConnection = net.createConnection;
  const originalSocketConnect = net.Socket.prototype.connect;

  net.connect = function blockedNetConnect(...args) {
    if (isIpcNetConnect(args)) {
      return originalNetConnect.apply(this, args);
    }
    throw createOfflineError('node:net.connect', describeNetTarget(args));
  };

  net.createConnection = function blockedNetCreateConnection(...args) {
    if (isIpcNetConnect(args)) {
      return originalNetCreateConnection.apply(this, args);
    }
    throw createOfflineError('node:net.createConnection', describeNetTarget(args));
  };

  net.Socket.prototype.connect = function blockedSocketConnect(...args) {
    if (isIpcNetConnect(args)) {
      return originalSocketConnect.apply(this, args);
    }
    throw createOfflineError('node:net.Socket.prototype.connect', describeNetTarget(args));
  };

  tls.connect = (...args) => {
    throw createOfflineError('node:tls.connect', describeTlsTarget(args));
  };

  dgram.createSocket = (typeOrOptions) => {
    throw createOfflineError('node:dgram.createSocket', describeDgramTarget(typeOrOptions));
  };

  const OriginalDgramSocket = dgram.Socket;
  OriginalDgramSocket.prototype.bind = function blockedDgramSocketBind(...args) {
    throw createOfflineError('node:dgram.Socket.prototype.bind', describeDgramBindTarget(args));
  };
  OriginalDgramSocket.prototype.send = function blockedDgramSocketSend(...args) {
    throw createOfflineError('node:dgram.Socket.prototype.send', describeDgramSendTarget(args));
  };
  OriginalDgramSocket.prototype.connect = function blockedDgramSocketConnect(...args) {
    throw createOfflineError('node:dgram.Socket.prototype.connect', describeDgramConnectTarget(args));
  };

  function BlockedDgramSocket(typeOrOptions) {
    throw createOfflineError('node:dgram.Socket', describeDgramTarget(typeOrOptions));
  }
  BlockedDgramSocket.prototype = OriginalDgramSocket.prototype;
  dgram.Socket = BlockedDgramSocket;

  for (const method of DNS_HOSTNAME_METHODS) {
    dns[method] = (hostname) => {
      throw createOfflineError(`node:dns.${method}`, String(hostname));
    };
    dnsPromises[method] = async (hostname) => {
      throw createOfflineError(`node:dns/promises.${method}`, String(hostname));
    };
  }

  for (const method of DNS_RESOLVER_METHODS) {
    dns.Resolver.prototype[method] = (hostname) => {
      throw createOfflineError(`node:dns.Resolver.prototype.${method}`, String(hostname));
    };
    dnsPromises.Resolver.prototype[method] = async (hostname) => {
      throw createOfflineError(`node:dns/promises.Resolver.prototype.${method}`, String(hostname));
    };
  }

  const blockedDnsPromisesLookupService = async (address, port) => {
    throw createOfflineError('node:dns/promises.lookupService', `${address}:${String(port)}`);
  };

  dns.lookupService = Object.assign(
    (address, port) => {
      throw createOfflineError('node:dns.lookupService', `${address}:${String(port)}`);
    },
    { __promisify__: blockedDnsPromisesLookupService },
  );
  dnsPromises.lookupService = blockedDnsPromisesLookupService;

  class BlockedWorker {
    constructor(filename) {
      throw createOfflineError('node:worker_threads.Worker', describeUrlOrStringTarget(filename));
    }
  }
  workerThreads.Worker = BlockedWorker;

  syncBuiltinESMExports();
}
