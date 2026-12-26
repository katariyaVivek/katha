import type { BookMetadata, BookRenderer, BookSession, BookSource, OpenBookOptions } from './contract';
import type { FoliateRendererOptions } from './foliate-adapter';

export function createBookRenderer(options?: FoliateRendererOptions): BookRenderer {
  let innerPromise: Promise<BookRenderer> | null = null;
  const loadInner = (): Promise<BookRenderer> => {
    if (!innerPromise) {
      innerPromise = import('./foliate-adapter').then(
        ({ FoliateBookRenderer }) => new FoliateBookRenderer(options),
      );
    }
    return innerPromise;
  };
  return {
    engineName: 'foliate-js',
    async open(source: BookSource, openOptions?: OpenBookOptions): Promise<BookSession> {
      const inner = await loadInner();
      return inner.open(source, openOptions);
    },
  };
}

export async function inspectEpubMetadata(source: BookSource): Promise<BookMetadata> {
  const { inspectEpubMetadata: load } = await import('./foliate-loader');
  return load(source);
}
