import http, { get as httpGet, request as httpRequest } from 'node:http';
import https, { get as httpsGet, request as httpsRequest } from 'node:https';
import { describe, expect, it } from 'vitest';

describe('offline network guard', () => {
  it('blocks globalThis.fetch with string, URL, and Request inputs', async () => {
    await expect(fetch('https://example.com')).rejects.toThrow(
      /Offline test guard blocked outbound network request via fetch to "https:\/\/example\.com"/,
    );
    await expect(fetch(new URL('https://example.com/books'))).rejects.toThrow(
      /https:\/\/example\.com\/books/,
    );
    await expect(fetch(new Request('https://example.com/api'))).rejects.toThrow(
      /https:\/\/example\.com\/api/,
    );
  });

  it('blocks node:http get and request calls', () => {
    expect(() => http.get('http://example.com')).toThrow(
      /Offline test guard blocked outbound network request via node:http\.get to "http:\/\/example\.com"/,
    );
    expect(() => http.request({ hostname: 'example.com', port: 8080, path: '/book' })).toThrow(
      /http:\/\/example\.com:8080\/book/,
    );
    expect(() => httpGet('http://example.com/named')).toThrow(/http:\/\/example\.com\/named/);
    expect(() => httpRequest(new URL('http://example.com/url'))).toThrow(/http:\/\/example\.com\/url/);
  });

  it('blocks node:https get and request calls', () => {
    expect(() => https.get('https://example.com')).toThrow(
      /Offline test guard blocked outbound network request via node:https\.get to "https:\/\/example\.com"/,
    );
    expect(() => https.request({ hostname: 'api.example.com', path: '/v1/chat' })).toThrow(
      /https:\/\/api\.example\.com\/v1\/chat/,
    );
    expect(() => httpsGet('https://example.com/named')).toThrow(/https:\/\/example\.com\/named/);
    expect(() => httpsRequest(new URL('https://example.com/url'))).toThrow(
      /https:\/\/example\.com\/url/,
    );
  });
});
