import { describe, expect, it, vi } from 'vitest';
import {
  registerServiceWorker,
  resolveServiceWorkerPaths,
  type ServiceWorkerContainerLike,
} from './register-sw';

describe('registerServiceWorker', () => {
  it('skips registration outside production builds', async () => {
    const register = vi.fn();
    const serviceWorker: ServiceWorkerContainerLike = { register };

    const result = await registerServiceWorker({ isProd: false, serviceWorker });

    expect(result).toBeNull();
    expect(register).not.toHaveBeenCalled();
  });

  it('skips registration when navigator.serviceWorker is unavailable', async () => {
    const result = await registerServiceWorker({ isProd: true, serviceWorker: undefined });

    expect(result).toBeNull();
  });

  it('registers ./sw.js with relative ./ scope in production builds', async () => {
    const fakeRegistration = { scope: 'https://example.com/katha/' } as ServiceWorkerRegistration;
    const register = vi.fn().mockResolvedValue(fakeRegistration);
    const serviceWorker: ServiceWorkerContainerLike = { register };

    const result = await registerServiceWorker({ isProd: true, serviceWorker });

    expect(register).toHaveBeenCalledTimes(1);
    expect(register).toHaveBeenCalledWith('./sw.js', { scope: './' });
    expect(result).toBe(fakeRegistration);
  });

  it('returns null instead of rejecting when registration fails', async () => {
    const register = vi.fn().mockRejectedValue(new Error('Service worker blocked'));
    const serviceWorker: ServiceWorkerContainerLike = { register };

    const result = await registerServiceWorker({ isProd: true, serviceWorker });

    expect(register).toHaveBeenCalledTimes(1);
    expect(result).toBeNull();
  });

  it('registers /katha/sw.js with /katha/ scope when baseUrl is /katha/', async () => {
    const fakeRegistration = {
      scope: 'https://katariyavivek.github.io/katha/',
    } as ServiceWorkerRegistration;
    const register = vi.fn().mockResolvedValue(fakeRegistration);
    const serviceWorker: ServiceWorkerContainerLike = { register };

    const result = await registerServiceWorker({
      isProd: true,
      baseUrl: '/katha/',
      serviceWorker,
    });

    expect(register).toHaveBeenCalledTimes(1);
    expect(register).toHaveBeenCalledWith('/katha/sw.js', { scope: '/katha/' });
    expect(result).toBe(fakeRegistration);
  });

  it('normalizes trailing slash when resolving service worker paths', () => {
    expect(resolveServiceWorkerPaths('/katha')).toEqual({
      scriptUrl: '/katha/sw.js',
      scope: '/katha/',
    });
    expect(resolveServiceWorkerPaths('./')).toEqual({
      scriptUrl: './sw.js',
      scope: './',
    });
    expect(resolveServiceWorkerPaths(undefined)).toEqual({
      scriptUrl: './sw.js',
      scope: './',
    });
  });
});
