export interface ServiceWorkerContainerLike {
  register(
    scriptURL: string,
    options?: RegistrationOptions,
  ): Promise<ServiceWorkerRegistration>;
}

export interface RegisterServiceWorkerOptions {
  readonly isProd?: boolean;
  readonly serviceWorker?: ServiceWorkerContainerLike | undefined;
  readonly scriptUrl?: string;
  readonly scope?: string;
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

  const scriptUrl = options.scriptUrl ?? './sw.js';
  const scope = options.scope ?? './';

  try {
    return await serviceWorker.register(scriptUrl, { scope });
  } catch {
    return null;
  }
}
