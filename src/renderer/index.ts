/**
 * Public renderer boundary for Katha.
 *
 * UI and storage modules import only from this module or `./contract` and never
 * touch `src/renderer/vendor/foliate-js/` directly (ADR 001).
 */

export type {
  BookHeading,
  BookMetadata,
  BookPosition,
  BookRenderer,
  BookSentence,
  BookSession,
  BookSource,
  ContentKeydownHandler,
  ExternalLinkActivateHandler,
  ExternalLinkActivation,
  ExternalLinkKind,
  FixedLayoutZoom,
  FootnoteActivateHandler,
  FootnoteContent,
  FootnoteInlineNode,
  FootnoteInlineTag,
  HighlightAnnotation,
  HighlightSelection,
  HighlightSentenceStep,
  MediaOverlaySession,
  MediaOverlaySnapshot,
  MediaOverlayState,
  OpenBookOptions,
  PageListItem,
  PageProgressionDirection,
  PrefixText,
  ReadAloudExtractOptions,
  ReadAloudHighlightStyle,
  ReadingFontFamily,
  ReadingLayout,
  ReadingLineHeight,
  ReadingMargins,
  ReadingTheme,
  ReadingTypography,
  RenditionOrientation,
  ScrollDirection,
  ScrollEdge,
  ScrollOptions,
  SearchMatch,
  SearchOptions,
  SearchResult,
  SearchSnippet,
  SectionInfo,
  TextDirection,
  TextSelectionChangeHandler,
  TocItem,
} from './contract';
export {
  DEFAULT_FIXED_LAYOUT_ZOOM,
  DEFAULT_READING_TYPOGRAPHY,
  extractPrefixText,
  FIXED_LAYOUT_ZOOM_MAX,
  FIXED_LAYOUT_ZOOM_MIN,
  FIXED_LAYOUT_ZOOM_STEP,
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
export {
  MalformedXhtmlError,
  parseAllowedExternalAnchorUri,
  STRICT_EPUB_CSP,
  type ValidatedExternalAnchorUri,
} from './sanitizer';

import type { BookRenderer } from './contract';
import { FoliateBookRenderer, type FoliateRendererOptions } from './foliate-adapter';

export function createBookRenderer(options?: FoliateRendererOptions): BookRenderer {
  return new FoliateBookRenderer(options);
}
