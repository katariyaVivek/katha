import { lazyImport } from '../ui/lazy-import';
import type { BookMetadata, BookRenderer, BookSession, BookSource, OpenBookOptions } from './contract';
import type { FoliateRendererOptions } from './foliate-adapter';

export function createBookRenderer(options?: FoliateRendererOptions): BookRenderer {
  let innerPromise: Promise<BookRenderer> | null = null;
  const loadInner = (): Promise<BookRenderer> => {
    if (!innerPromise) {
      innerPromise = lazyImport(() => import('./foliate-adapter'))
        .then(({ FoliateBookRenderer }) => new FoliateBookRenderer(options))
        .catch((err) => {
          innerPromise = null;
          throw err;
        });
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
  const { inspectEpubMetadata: load } = await lazyImport(() => import('./foliate-loader'));
  return load(source);
}
