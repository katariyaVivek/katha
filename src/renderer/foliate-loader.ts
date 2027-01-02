import {
  METADATA_LIMITS,
  type BookMetadata,
  type BookSource,
  type PageListItem,
  type SectionInfo,
  type TextDirection,
  type TocItem,
} from './contract';
import {
  buildFallbackSpineToc,
  flattenTocLabels,
  normalizePageList,
  normalizeTocTree,
  stripHrefFragment,
} from './foliate-toc';
import { attachSecurityTransforms } from './sanitizer';
import {
  EPUB_ARCHIVE_LIMITS,
  UnsafeEpubArchiveError,
  validateEntryName,
  validateEpubArchive,
} from './zip-validator';
import {
  EPUB,
  type FoliateContributor,
  type FoliateLoader,
  type FoliateMetadata,
} from './vendor/foliate-js/epub.js';

export { METADATA_LIMITS };

const archiveTextDecoder = new TextDecoder('utf-8', { fatal: false });

function clampString(value: string, maxLength: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxLength) {
    return trimmed;
  }
  let end = maxLength;
  const lastCodeUnit = trimmed.charCodeAt(end - 1);
  if (lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff) {
    end -= 1;
  }
  return trimmed.slice(0, end).trimEnd();
}

function assertCompressedSizeWithinLimit(byteLength: number): void {
  if (byteLength > EPUB_ARCHIVE_LIMITS.maxCompressedBytes) {
    throw new UnsafeEpubArchiveError([
      {
        code: 'MAX_COMPRESSED_BYTES_EXCEEDED',
        message: `Archive compressed size (${byteLength} bytes) exceeds limit (${EPUB_ARCHIVE_LIMITS.maxCompressedBytes} bytes).`,
      },
    ]);
  }
}

async function sourceToBytes(source: BookSource): Promise<Uint8Array> {
  if (source instanceof Blob) {
    assertCompressedSizeWithinLimit(source.size);
    const buffer = await source.arrayBuffer();
    return new Uint8Array(buffer);
  }
  assertCompressedSizeWithinLimit(source.byteLength);
  if (source instanceof ArrayBuffer) {
    return new Uint8Array(source);
  }
  return new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
}

function formatLanguageMap(value: string | Record<string, string> | undefined): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (value && typeof value === 'object') {
    const first = Object.values(value).find((v) => typeof v === 'string' && v.trim().length > 0);
    return first?.trim();
  }
  return undefined;
}

function normalizeDirection(value: unknown): TextDirection | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const lower = value.trim().toLowerCase();
  if (lower === 'ltr' || lower === 'rtl' || lower === 'auto') {
    return lower;
  }
  return undefined;
}

function normalizeContributorName(item: string | FoliateContributor): string | undefined {
  if (typeof item === 'string') {
    const trimmed = item.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return formatLanguageMap(item.name);
}

export function normalizeMetadata(raw: FoliateMetadata | undefined): BookMetadata {
  const rawTitle = formatLanguageMap(raw?.title);
  const clampedTitle = rawTitle !== undefined ? clampString(rawTitle, METADATA_LIMITS.maxTitleLength) : '';
  const title = clampedTitle.length > 0 ? clampedTitle : 'Untitled Book';
  const titleDir = clampedTitle.length > 0 ? normalizeDirection(raw?.titleDir) : undefined;

  const rawAuthors = raw?.author;
  const authorList = Array.isArray(rawAuthors)
    ? rawAuthors
    : rawAuthors !== undefined
      ? [rawAuthors]
      : [];
  const authors: string[] = [];
  const authorDirs: Array<TextDirection | undefined> = [];
  for (const item of authorList) {
    if (authors.length >= METADATA_LIMITS.maxAuthors) {
      break;
    }
    const name = normalizeContributorName(item);
    if (name !== undefined) {
      const clampedName = clampString(name, METADATA_LIMITS.maxAuthorLength);
      if (clampedName.length > 0) {
        authors.push(clampedName);
        const dir = typeof item === 'object' && item !== null ? normalizeDirection(item.dir) : undefined;
        authorDirs.push(dir);
      }
    }
  }
  const hasAuthorDirs = authorDirs.some((dir) => dir !== undefined);

  const rawLang = raw?.language;
  const rawLanguage = Array.isArray(rawLang)
    ? rawLang.find((l) => typeof l === 'string' && l.trim().length > 0)?.trim()
    : typeof rawLang === 'string' && rawLang.trim().length > 0
      ? rawLang.trim()
      : undefined;
  const clampedLanguage =
    rawLanguage !== undefined ? clampString(rawLanguage, METADATA_LIMITS.maxLanguageLength) : '';
  const language = clampedLanguage.length > 0 ? clampedLanguage : undefined;

  return {
    title,
    ...(titleDir !== undefined ? { titleDir } : {}),
    authors,
    ...(hasAuthorDirs ? { authorDirs } : {}),
    ...(language !== undefined ? { language } : {}),
  };
}

function createValidatedArchiveLoader(
  entries: ReadonlyMap<string, Uint8Array>,
): FoliateLoader & { close: () => Promise<void> } {
  let archiveEntries: ReadonlyMap<string, Uint8Array> | null = entries;
  const LOADER_YIELD_SLICE_MS = 4;
  let lastYieldAt =
    typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : 0;

  const maybeYield = async (): Promise<void> => {
    if (
      typeof setTimeout === 'function' &&
      typeof performance !== 'undefined' &&
      typeof performance.now === 'function' &&
      performance.now() - lastYieldAt >= LOADER_YIELD_SLICE_MS
    ) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      lastYieldAt = performance.now();
    }
  };

  const lookupEntry = (name: string): Uint8Array | undefined => {
    if (!archiveEntries) return undefined;
    const direct = archiveEntries.get(name);
    if (direct !== undefined) return direct;
    const check = validateEntryName(name);
    if (check.normalized !== null) {
      return archiveEntries.get(check.normalized);
    }
    return undefined;
  };

  const loadText = async (name: string): Promise<string | null> => {
    await maybeYield();
    const data = lookupEntry(name);
    if (data === undefined) return null;
    return archiveTextDecoder.decode(data);
  };

  const loadBlob = async (name: string, type?: string): Promise<Blob | null> => {
    await maybeYield();
    const data = lookupEntry(name);
    if (data === undefined) return null;
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    return new Blob([copy], type ? { type } : undefined);
  };

  const getSize = (name: string): number => lookupEntry(name)?.byteLength ?? 0;

  return {
    loadText,
    loadBlob,
    getSize,
    close: async () => {
      archiveEntries = null;
    },
  };
}

export interface LoadedEpub {
  readonly book: EPUB;
  readonly closeZip: () => Promise<void>;
  readonly metadata: BookMetadata;
  readonly sections: SectionInfo[];
  readonly toc: TocItem[];
  readonly pageList: PageListItem[];
}

export async function loadValidatedEpub(source: BookSource): Promise<LoadedEpub> {
  const bytes = await sourceToBytes(source);

  // Yield to the event loop before ZIP validation so it starts in its own task
  // rather than extending the dynamic module evaluation microtask checkpoint.
  await new Promise<void>((resolve) => setTimeout(resolve, 0));

  // Layer 1: Single-parser ZIP validation and inflation (SEC-03, SEC-04).
  // Validated entries are served directly to foliate-js without invoking zip.js.
  const validation = await validateEpubArchive(bytes);
  if (!validation.ok) {
    throw new UnsafeEpubArchiveError(validation.violations);
  }

  // Yield to the event loop between ZIP inflation and EPUB XML parsing so
  // opening a book does not monopolize the main thread in one long task.
  await new Promise<void>((resolve) => setTimeout(resolve, 0));

  const loader = createValidatedArchiveLoader(validation.entries);
  try {
    const book = await new EPUB(loader).init();

    // Layers 2 & 3: Hook book.transformTarget for DOM/CSS sanitization and per-document CSP
    // before any chapter or subresource blob: URL is created (SEC-01, SEC-02).
    const spineHrefs = new Set(book.sections.map((section) => section.id));
    const securityTransforms = attachSecurityTransforms(book.transformTarget, { spineHrefs });
    const originalDestroy = book.destroy.bind(book);
    book.destroy = () => {
      securityTransforms.revokeBlobUrls();
      originalDestroy();
    };

    const metadata = normalizeMetadata(book.metadata);
    const normalizedToc = normalizeTocTree(book.toc);
    const tocLabels = flattenTocLabels(normalizedToc);
    const sections: SectionInfo[] = book.sections.map((section, index) => {
      const label = tocLabels.get(stripHrefFragment(section.id));
      return {
        index,
        id: section.id,
        href: section.id,
        ...(label !== undefined ? { title: label } : {}),
        linear: section.linear !== 'no',
      };
    });

    if (sections.length === 0) {
      book.destroy();
      await loader.close();
      throw new Error('EPUB contains no readable spine sections.');
    }

    const toc = normalizedToc.length > 0 ? normalizedToc : buildFallbackSpineToc(sections);
    const pageList = normalizePageList(book.pageList);

    return { book, closeZip: loader.close, metadata, sections, toc, pageList };
  } catch (err) {
    await loader.close().catch(() => {});
    throw err;
  }
}

/**
 * Validates an EPUB archive and extracts its publication metadata without mounting a reader view.
 */
export async function inspectEpubMetadata(source: BookSource): Promise<BookMetadata> {
  const { book, closeZip, metadata } = await loadValidatedEpub(source);
  try {
    return metadata;
  } finally {
    book.destroy();
    await closeZip().catch(() => {});
  }
}
