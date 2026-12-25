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
  BookSentence,
  BookSession,
  BookSource,
  ContentKeydownHandler,
  FootnoteActivateHandler,
  FootnoteContent,
  FootnoteInlineNode,
  FootnoteInlineTag,
  OpenBookOptions,
  PageProgressionDirection,
  PrefixText,
  ReadingFontFamily,
  ReadingLayout,
  ReadingLineHeight,
  ReadingMargins,
  ReadingTheme,
  ReadingTypography,
  ScrollDirection,
  ScrollEdge,
  ScrollOptions,
  SearchMatch,
  SearchOptions,
  SearchResult,
  SearchSnippet,
  SectionInfo,
  TextDirection,
  TocItem,
} from './contract';
export {
  DEFAULT_READING_TYPOGRAPHY,
  extractPrefixText,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  FONT_SIZE_STEP,
} from './contract';
export { FoliateBookRenderer, inspectEpubMetadata, type FoliateRendererOptions } from './foliate-adapter';
export { METADATA_LIMITS } from './foliate-loader';
export { TOC_LIMITS } from './foliate-toc';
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
