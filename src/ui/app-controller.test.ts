import { describe, expect, it, vi } from 'vitest';
import { MalformedXhtmlError } from '../renderer/sanitizer';
import { UnsafeEpubArchiveError, type ZipViolationCode } from '../renderer/zip-validator';
import { LibraryStorageError } from '../storage/library-db';

vi.mock('../renderer', async () => {
  const { EPUB_ARCHIVE_LIMITS, UnsafeEpubArchiveError: ZipUnsafeError } = await import('../renderer/zip-validator');
  const { MalformedXhtmlError: SanitizerMalformedXhtmlError } = await import('../renderer/sanitizer');
  return {
    createBookRenderer: vi.fn(),
    EPUB_ARCHIVE_LIMITS,
    MalformedXhtmlError: SanitizerMalformedXhtmlError,
    UnsafeEpubArchiveError: ZipUnsafeError,
  };
});

import { describeError, formatSectionAnnouncement } from './app-controller';

describe('describeError', () => {
  it('translates undersized non-ZIP End of Central Directory errors to plain reader guidance', () => {
    const err = new UnsafeEpubArchiveError([
      {
        code: 'MALFORMED_ARCHIVE',
        message: 'Archive is too small to contain a ZIP End of Central Directory record.',
      },
    ]);

    const message = describeError(err);
    expect(message).toContain('.epub');
    expect(message).toContain('DRM-free');
    expect(message).not.toContain('End of Central Directory');
    expect(message).not.toContain('Unsafe EPUB archive rejected');
  });

  it('translates missing ZIP End of Central Directory signature errors to plain reader guidance', () => {
    const err = new UnsafeEpubArchiveError([
      {
        code: 'MALFORMED_ARCHIVE',
        message: 'Missing ZIP End of Central Directory signature.',
      },
    ]);

    const message = describeError(err);
    expect(message).toContain('.epub');
    expect(message).not.toContain('End of Central Directory');
    expect(message).not.toContain('Unsafe EPUB archive rejected');
  });

  it('keeps local-header mismatch MALFORMED_ARCHIVE errors under Unsafe EPUB archive rejected', () => {
    const err = new UnsafeEpubArchiveError([
      {
        code: 'MALFORMED_ARCHIVE',
        message: 'Local file header filename "evil.xhtml" does not match Central Directory filename "ch1.xhtml".',
      },
    ]);

    const message = describeError(err);
    expect(message).toMatch(/^Unsafe EPUB archive rejected:/);
    expect(message).not.toContain('Central Directory');
  });

  it('maps every SEC-03 and SEC-04 violation code to a plain explanation with Unsafe EPUB archive rejected prefix', () => {
    const codes: readonly ZipViolationCode[] = [
      'MALFORMED_ARCHIVE',
      'MAX_COMPRESSED_BYTES_EXCEEDED',
      'MAX_ENTRY_COUNT_EXCEEDED',
      'PATH_TRAVERSAL',
      'ABSOLUTE_PATH',
      'INVALID_ENTRY_NAME',
      'DUPLICATE_ENTRY',
      'MAX_ENTRY_UNCOMPRESSED_BYTES_EXCEEDED',
      'MAX_UNCOMPRESSED_BYTES_EXCEEDED',
      'MAX_COMPRESSION_RATIO_EXCEEDED',
      'FORGED_UNCOMPRESSED_SIZE',
      'CRC32_MISMATCH',
      'UNSUPPORTED_COMPRESSION_METHOD',
    ];

    for (const code of codes) {
      const err = new UnsafeEpubArchiveError([
        {
          code,
          message: `Raw technical message for ${code}`,
        },
      ]);
      const message = describeError(err);
      expect(message, `Expected prefix for ${code}`).toMatch(/^Unsafe EPUB archive rejected:/);
      expect(message, `Expected raw technical message to be translated for ${code}`).not.toContain(
        `Raw technical message for ${code}`,
      );
    }
  });

  it('preserves LibraryStorageError messages', () => {
    const err = new LibraryStorageError(
      'QUOTA_EXCEEDED',
      'Not enough browser storage space to save this book. Try removing an existing book first.',
    );
    expect(describeError(err)).toBe(err.message);
  });

  it('maps generic EPUB parser errors to plain reader guidance without forwarding raw jargon', () => {
    const err = new Error('TypeError: Cannot read properties of undefined (reading "rootfiles")');
    const message = describeError(err);
    expect(message).toContain('.epub');
    expect(message).not.toContain('rootfiles');
    expect(message).not.toContain('TypeError');
  });

  it('maps MalformedXhtmlError and foliate malformed XHTML errors to plain malformed XHTML guidance', () => {
    const sanitizerErr = new MalformedXhtmlError('Opening and ending tag mismatch: p line 5 and div');
    const sanitizerMessage = describeError(sanitizerErr);
    expect(sanitizerMessage).toBe('Could not display this chapter because it contains malformed XHTML.');
    expect(sanitizerMessage).not.toContain('line 5');

    const loaderErr = new Error('Malformed XHTML in OEBPS/ch2.xhtml: Opening and ending tag mismatch');
    loaderErr.name = 'MalformedXhtmlError';
    expect(describeError(loaderErr)).toBe('Could not display this chapter because it contains malformed XHTML.');
  });
});

describe('formatSectionAnnouncement', () => {
  it('formats section number with trimmed chapter title when present', () => {
    const session = {
      sections: [
        { index: 0, id: 'ch1', href: 'ch1.xhtml', title: '  Chapter 1: Fog at the Pier  ', linear: true },
        { index: 1, id: 'ch2', href: 'ch2.xhtml', title: 'Chapter 2: The Bell Tower', linear: true },
      ],
    };

    expect(formatSectionAnnouncement(session, { sectionIndex: 0, characterOffset: 0 })).toBe(
      'Section 1 of 2: Chapter 1: Fog at the Pier',
    );
    expect(formatSectionAnnouncement(session, { sectionIndex: 1, characterOffset: 0 })).toBe(
      'Section 2 of 2: Chapter 2: The Bell Tower',
    );
  });

  it('omits the colon when a section has no title or only whitespace', () => {
    const session = {
      sections: [
        { index: 0, id: 's1', href: 's1.xhtml', linear: true },
        { index: 1, id: 's2', href: 's2.xhtml', title: '   ', linear: true },
      ],
    };

    expect(formatSectionAnnouncement(session, { sectionIndex: 0, characterOffset: 0 })).toBe('Section 1 of 2');
    expect(formatSectionAnnouncement(session, { sectionIndex: 1, characterOffset: 0 })).toBe('Section 2 of 2');
  });
});
