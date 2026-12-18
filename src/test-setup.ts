import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';

function describeFetchTarget(input: string | URL | Request): string {
  if (typeof input === 'string') {
    return input;
  }
  if (input instanceof URL) {
    return input.href;
  }
  return input.url;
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

function createOfflineError(api: string, target: string): Error {
  return new Error(
    `Offline test guard blocked outbound network request via ${api} to "${target}". Tests must not use the network.`,
  );
}

const blockedFetch: typeof globalThis.fetch = async (input) => {
  throw createOfflineError('fetch', describeFetchTarget(input));
};

globalThis.fetch = blockedFetch;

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

syncBuiltinESMExports();
