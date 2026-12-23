import { describe, expect, it } from 'vitest';
import {
  ADVERSARIAL_FIXTURES,
  createAbsolutePathEpub,
  createBackslashTraversalEpub,
  createContainerPathTraversalEpub,
  createCorruptedCrc32Epub,
  createDuplicateEntryEpub,
  createExcessiveEntriesEpub,
  createForgedSizeEpub,
  createLocalHeaderMismatchEpub,
  createOpfManifestTraversalEpub,
  createPathTraversalEpub,
  createValidEpub,
  createZipBombEpub,
} from '../../test/security/fixtures';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../../test/security/zip-builder';
import { EPUB_ARCHIVE_LIMITS, validateEpubArchive } from './zip-validator';

describe('browser-side ZIP pre-validator (Layer 1: SEC-03 & SEC-04)', () => {
  it('accepts a clean valid EPUB archive', async () => {
    const result = await validateEpubArchive(createValidEpub());
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.summary.entryCount).toBe(5);
    expect(result.summary.uncompressedBytes).toBeGreaterThan(0);
  });

  it('matches the expected archive validity for every adversarial fixture in ADVERSARIAL_FIXTURES', async () => {
    for (const fixture of ADVERSARIAL_FIXTURES) {
      const result = await validateEpubArchive(fixture.build());
      expect(
        result.ok,
        `fixture "${fixture.id}" (${fixture.invariantId}) expected ok=${fixture.expectArchiveValid}`,
      ).toBe(fixture.expectArchiveValid);
    }
  });

  it('rejects SEC-03 zip bomb, forged uncompressed size, excessive entries, header mismatch, and corrupted CRC32', async () => {
    const bomb = await validateEpubArchive(createZipBombEpub());
    expect(bomb.ok).toBe(false);
    expect(bomb.violations.some((v) => v.code === 'MAX_COMPRESSION_RATIO_EXCEEDED')).toBe(true);

    const forged = await validateEpubArchive(createForgedSizeEpub());
    expect(forged.ok).toBe(false);
    expect(
      forged.violations.some(
        (v) => v.code === 'FORGED_UNCOMPRESSED_SIZE' || v.code === 'MAX_COMPRESSION_RATIO_EXCEEDED',
      ),
    ).toBe(true);

    const excessive = await validateEpubArchive(createExcessiveEntriesEpub());
    expect(excessive.ok).toBe(false);
    expect(excessive.violations.some((v) => v.code === 'MAX_ENTRY_COUNT_EXCEEDED')).toBe(true);

    const mismatch = await validateEpubArchive(createLocalHeaderMismatchEpub());
    expect(mismatch.ok).toBe(false);
    expect(mismatch.violations.some((v) => v.code === 'MALFORMED_ARCHIVE')).toBe(true);

    const badCrc = await validateEpubArchive(createCorruptedCrc32Epub());
    expect(badCrc.ok).toBe(false);
    expect(badCrc.violations.some((v) => v.code === 'CRC32_MISMATCH')).toBe(true);
  });

  it('rejects SEC-04 path traversal, absolute paths, backslash traversal, duplicates, and XML reference escapes', async () => {
    const cases = [
      { name: 'path-traversal', buf: createPathTraversalEpub(), code: 'PATH_TRAVERSAL' },
      { name: 'absolute-path', buf: createAbsolutePathEpub(), code: 'ABSOLUTE_PATH' },
      { name: 'backslash-traversal', buf: createBackslashTraversalEpub(), code: 'PATH_TRAVERSAL' },
      { name: 'duplicate-entry', buf: createDuplicateEntryEpub(), code: 'DUPLICATE_ENTRY' },
      { name: 'container-traversal', buf: createContainerPathTraversalEpub(), code: 'PATH_TRAVERSAL' },
      { name: 'opf-manifest-traversal', buf: createOpfManifestTraversalEpub(), code: 'PATH_TRAVERSAL' },
    ] as const;

    for (const c of cases) {
      const result = await validateEpubArchive(c.buf);
      expect(result.ok, `${c.name} should fail`).toBe(false);
      expect(
        result.violations.some((v) => v.code === c.code),
        `${c.name} expected violation ${c.code}, got ${result.violations.map((v) => v.code).join(', ')}`,
      ).toBe(true);
    }
  });

  it('rejects non-ZIP buffers, zero-byte compressed anomalies, and custom size limit violations', async () => {
    const notZip = await validateEpubArchive(new TextEncoder().encode('plain text not a zip'));
    expect(notZip.ok).toBe(false);
    expect(notZip.violations[0]?.code).toBe('MALFORMED_ARCHIVE');

    const zeroCompressedAnomaly = buildZipBuffer([
      {
        name: 'OEBPS/zero.txt',
        data: '',
        method: ZIP_METHOD_STORE,
        declaredUncompressedSizeOverride: 100,
      },
    ]);
    const anomalyRes = await validateEpubArchive(zeroCompressedAnomaly);
    expect(anomalyRes.ok).toBe(false);
    expect(anomalyRes.violations.some((v) => v.code === 'MAX_COMPRESSION_RATIO_EXCEEDED')).toBe(true);

    const valid = createValidEpub();
    const tooLargeCompressed = await validateEpubArchive(valid, { maxCompressedBytes: 32 });
    expect(tooLargeCompressed.ok).toBe(false);
    expect(tooLargeCompressed.violations.some((v) => v.code === 'MAX_COMPRESSED_BYTES_EXCEEDED')).toBe(true);

    const tooLargeUncompressed = await validateEpubArchive(valid, { maxUncompressedBytes: 64 });
    expect(tooLargeUncompressed.ok).toBe(false);
    expect(tooLargeUncompressed.violations.some((v) => v.code === 'MAX_UNCOMPRESSED_BYTES_EXCEEDED')).toBe(true);

    expect(EPUB_ARCHIVE_LIMITS.maxCompressedBytes).toBe(104_857_600);
    expect(EPUB_ARCHIVE_LIMITS.maxUncompressedBytes).toBe(262_144_000);
    expect(EPUB_ARCHIVE_LIMITS.maxEntryUncompressedBytes).toBe(52_428_800);
    expect(EPUB_ARCHIVE_LIMITS.maxCompressionRatio).toBe(100);
    expect(EPUB_ARCHIVE_LIMITS.maxEntryCount).toBe(5_000);
  });

  it('rejects unsupported compression methods (anything other than STORE=0 or DEFLATE=8)', async () => {
    const zip = buildZipBuffer([
      {
        name: 'OEBPS/ch1.xhtml',
        data: '<html/>',
        method: ZIP_METHOD_DEFLATE,
      },
    ]);
    // Patch compression method in both local header (offset 8) and central dir header
    const patched = new Uint8Array(zip);
    const view = new DataView(patched.buffer, patched.byteOffset, patched.byteLength);
    view.setUint16(8, 12, true); // BZIP2 = 12 in local header
    // Find central directory signature 0x02014b50
    for (let i = 0; i <= patched.byteLength - 46; i++) {
      if (view.getUint32(i, true) === 0x02014b50) {
        view.setUint16(i + 10, 12, true);
        break;
      }
    }
    const result = await validateEpubArchive(patched);
    expect(result.ok).toBe(false);
    expect(result.violations.some((v) => v.code === 'UNSUPPORTED_COMPRESSION_METHOD')).toBe(true);
  });
});
