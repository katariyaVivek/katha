export interface ServiceWorkerContainerLike {
  register(
    scriptURL: string,
    options?: RegistrationOptions,
  ): Promise<ServiceWorkerRegistration>;
}

export interface RegisterServiceWorkerOptions {
  readonly isProd?: boolean;
  readonly serviceWorker?: ServiceWorkerContainerLike | undefined;
  readonly baseUrl?: string;
  readonly scriptUrl?: string;
  readonly scope?: string;
}

export function resolveServiceWorkerPaths(baseUrl?: string): {
  readonly scriptUrl: string;
  readonly scope: string;
} {
  const trimmed = baseUrl?.trim();
  if (!trimmed || trimmed === '/' || trimmed === './') {
    return {
      scriptUrl: './sw.js',
      scope: './',
    };
  }
  const scope = trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
  return {
    scriptUrl: `${scope}sw.js`,
    scope,
  };
}

export async function registerServiceWorker(
  options: RegisterServiceWorkerOptions = {},
): Promise<ServiceWorkerRegistration | null> {
  const isProd = options.isProd ?? import.meta.env.PROD;
  if (!isProd) {
    return null;
  }

  const serviceWorker =
    'serviceWorker' in options
      ? options.serviceWorker
      : typeof navigator !== 'undefined' && 'serviceWorker' in navigator
        ? navigator.serviceWorker
        : undefined;

  if (!serviceWorker || typeof serviceWorker.register !== 'function') {
    return null;
  }

  const defaults = resolveServiceWorkerPaths(options.baseUrl ?? import.meta.env.BASE_URL);
  const scriptUrl = options.scriptUrl ?? defaults.scriptUrl;
  const scope = options.scope ?? defaults.scope;

  try {
    return await serviceWorker.register(scriptUrl, { scope });
  } catch {
    return null;
  }
}
