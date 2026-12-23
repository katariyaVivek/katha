/**
 * Public renderer boundary for Katha.
 *
 * UI and storage modules import only from this module or `./contract` and never
 * touch `src/renderer/vendor/foliate-js/` directly (ADR 001).
 */

export type {
  BookMetadata,
  BookPosition,
  BookRenderer,
  BookSession,
  BookSource,
  ContentKeydownHandler,
  OpenBookOptions,
  PrefixText,
  ReadingLayout,
  ScrollDirection,
  ScrollEdge,
  ScrollOptions,
  SectionInfo,
  TocItem,
} from './contract';
export { extractPrefixText } from './contract';
export { FoliateBookRenderer, inspectEpubMetadata, type FoliateRendererOptions } from './foliate-adapter';
export { METADATA_LIMITS } from './foliate-loader';
export {
  EPUB_ARCHIVE_LIMITS,
  UnsafeEpubArchiveError,
  validateEpubArchive,
  type ZipArchiveLimits,
  type ZipValidationResult,
  type ZipViolation,
  type ZipViolationCode,
} from './zip-validator';
export { MalformedXhtmlError, STRICT_EPUB_CSP } from './sanitizer';

import type { BookRenderer } from './contract';
import { FoliateBookRenderer, type FoliateRendererOptions } from './foliate-adapter';

export function createBookRenderer(options?: FoliateRendererOptions): BookRenderer {
  return new FoliateBookRenderer(options);
}
