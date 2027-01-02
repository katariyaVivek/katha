import type { StoredBookmark, StoredHighlight } from './library-db';

export interface ExportAnnotationsInput {
  readonly title: string;
  readonly authors?: readonly string[];
  readonly bookmarks: readonly StoredBookmark[];
  readonly highlights: readonly StoredHighlight[];
  readonly exportedAt?: Date;
}

const DEFAULT_FILENAME_SLUG = 'book';
const MAX_FILENAME_SLUG_LENGTH = 80;
const FALLBACK_BOOK_TITLE = 'Untitled book';
const FALLBACK_SECTION_TITLE = 'Untitled section';

function compareReadingOrder(
  a: {
    readonly sectionIndex: number;
    readonly characterOffset: number;
    readonly createdAt: number;
    readonly id: string;
  },
  b: {
    readonly sectionIndex: number;
    readonly characterOffset: number;
    readonly createdAt: number;
    readonly id: string;
  },
): number {
  return (
    a.sectionIndex - b.sectionIndex ||
    a.characterOffset - b.characterOffset ||
    a.createdAt - b.createdAt ||
    a.id.localeCompare(b.id)
  );
}

export function sortBookmarksForExport(bookmarks: readonly StoredBookmark[]): StoredBookmark[] {
  return [...bookmarks].sort(compareReadingOrder);
}

export function sortHighlightsForExport(highlights: readonly StoredHighlight[]): StoredHighlight[] {
  return [...highlights].sort(compareReadingOrder);
}

function collapseInlineText(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

function escapeMarkdownText(text: string): string {
  return text
    .replace(/[\\[\]!`*_~]/g, '\\$&')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeInlineText(raw: string): string {
  return escapeMarkdownText(collapseInlineText(raw));
}

function normalizeLineEndings(raw: string): string {
  return raw.replace(/\r\n?/g, '\n');
}

function escapeMarkdownMultiline(text: string): string {
  return normalizeLineEndings(text)
    .split('\n')
    .map((line) => escapeMarkdownText(line))
    .join('\n');
}

function formatBlockquote(text: string): string {
  const normalized = escapeMarkdownMultiline(text).trim();
  if (normalized.length === 0) {
    return '>';
  }
  return normalized
    .split('\n')
    .map((line) => (line.length > 0 ? `> ${line}` : '>'))
    .join('\n');
}

function formatExportDate(date?: Date): string {
  const target = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  return target.toISOString().slice(0, 10);
}

/**
 * Builds a safe, lowercase `<slug>-notes.md` filename from a book title,
 * falling back to `book-notes.md` when no safe alphanumeric characters remain.
 */
export function buildAnnotationsFilename(title: string): string {
  const normalized = typeof title === 'string' ? title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '') : '';
  const slug = normalized
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_FILENAME_SLUG_LENGTH)
    .replace(/-+$/g, '');

  const safeSlug = slug.length > 0 ? slug : DEFAULT_FILENAME_SLUG;
  return `${safeSlug}-notes.md`;
}

/**
 * Formats a book's bookmarks, highlights, and notes into deterministic UTF-8 Markdown.
 */
export function formatAnnotationsMarkdown(input: ExportAnnotationsInput): string {
  const safeTitle = escapeInlineText(input.title) || FALLBACK_BOOK_TITLE;
  const safeAuthors = (input.authors ?? [])
    .map((author) => escapeInlineText(author))
    .filter((author) => author.length > 0);
  const exportedDate = formatExportDate(input.exportedAt);

  const sortedBookmarks = sortBookmarksForExport(input.bookmarks);
  const sortedHighlights = sortHighlightsForExport(input.highlights);

  const lines: string[] = [`# ${safeTitle}`, ''];

  if (safeAuthors.length > 0) {
    const label = safeAuthors.length === 1 ? 'Author' : 'Authors';
    lines.push(`- **${label}:** ${safeAuthors.join(', ')}`);
  }
  lines.push(`- **Exported:** ${exportedDate}`);

  if (sortedBookmarks.length === 0 && sortedHighlights.length === 0) {
    lines.push('', '_No bookmarks or highlights saved._');
    return `${lines.join('\n')}\n`;
  }

  if (sortedBookmarks.length > 0) {
    lines.push('', '## Bookmarks', '');
    for (const bookmark of sortedBookmarks) {
      const sectionTitle = escapeInlineText(bookmark.sectionTitle) || FALLBACK_SECTION_TITLE;
      const snippet = escapeInlineText(bookmark.snippet);
      if (snippet.length > 0) {
        lines.push(`- **${sectionTitle}** — ${snippet}`);
      } else {
        lines.push(`- **${sectionTitle}**`);
      }
    }
  }

  if (sortedHighlights.length > 0) {
    lines.push('', '## Highlights');
    for (const highlight of sortedHighlights) {
      const sectionTitle = escapeInlineText(highlight.sectionTitle) || FALLBACK_SECTION_TITLE;
      lines.push('', `### ${sectionTitle}`, '', formatBlockquote(highlight.text));

      const normalizedNote = escapeMarkdownMultiline(highlight.note).trim();
      if (normalizedNote.length > 0) {
        if (normalizedNote.includes('\n')) {
          lines.push('', '**Note:**', normalizedNote);
        } else {
          lines.push('', `**Note:** ${normalizedNote}`);
        }
      }
    }
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Triggers an offline browser file download using an in-memory UTF-8 Markdown `Blob`
 * and immediately revokes the temporary object URL.
 */
export function downloadMarkdownFile(filename: string, content: string): void {
  if (typeof document === 'undefined' || typeof URL?.createObjectURL !== 'function') {
    throw new Error('File downloads are not supported in this browser environment.');
  }
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  try {
    anchor.href = objectUrl;
    anchor.download = filename;
    anchor.rel = 'noopener';
    if (anchor.style) {
      anchor.style.display = 'none';
    }
    if (document.body) {
      document.body.append(anchor);
    }
    anchor.click();
  } finally {
    if (typeof anchor.remove === 'function') {
      anchor.remove();
    } else if (anchor.parentNode) {
      anchor.parentNode.removeChild(anchor);
    }
    if (typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(objectUrl);
    }
  }
}
