import { describe, expect, it, vi } from 'vitest';
import {
  AiHttpTransportError,
  fetchBoundedJson,
  MAX_TEXT_AI_RESPONSE_BYTES,
} from './http-transport';

describe('fetchBoundedJson', () => {
  it('always passes credentials: omit, referrerPolicy: no-referrer, and redirect: error for GET requests', async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>(async () => {
      return new Response(JSON.stringify({ data: [{ id: 'model-1' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const result = await fetchBoundedJson({
      url: 'https://api.example.com/v1/models',
      method: 'GET',
      headers: { authorization: 'Bearer test-key' },
      timeoutMs: 5_000,
      maxResponseBytes: MAX_TEXT_AI_RESPONSE_BYTES,
      fetchImpl: fetchMock,
    });

    expect(result).toEqual({
      ok: true,
      status: 200,
      data: { data: [{ id: 'model-1' }] },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.example.com/v1/models');
    expect(init).toMatchObject({
      method: 'GET',
      headers: { authorization: 'Bearer test-key' },
      redirect: 'error',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    expect(init).not.toHaveProperty('body');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('always passes credentials: omit, referrerPolicy: no-referrer, and redirect: error for POST requests with a body', async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>(async () => {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const payload = JSON.stringify({ model: 'custom-model', messages: [] });
    const result = await fetchBoundedJson({
      url: 'https://katha.example/api/v1/chat/completions',
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer custom-key',
      },
      body: payload,
      timeoutMs: 5_000,
      maxResponseBytes: MAX_TEXT_AI_RESPONSE_BYTES,
      fetchImpl: fetchMock,
    });

    expect(result).toEqual({
      ok: true,
      status: 200,
      data: { ok: true },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0]!;
    expect(init).toMatchObject({
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      body: payload,
    });
  });

  it('blocks redirect responses with REDIRECT_BLOCKED', async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>(async () => {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://evil.example/steal' },
      });
    });

    await expect(
      fetchBoundedJson({
        url: 'https://api.example.com/v1/models',
        method: 'GET',
        headers: {},
        timeoutMs: 5_000,
        maxResponseBytes: MAX_TEXT_AI_RESPONSE_BYTES,
        fetchImpl: fetchMock,
      }),
    ).rejects.toMatchObject({
      name: 'AiHttpTransportError',
      code: 'REDIRECT_BLOCKED',
      status: 302,
    } satisfies Partial<AiHttpTransportError>);
  });
});
