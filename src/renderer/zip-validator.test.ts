import { describe, expect, it, vi } from 'vitest';
import {
  ADVERSARIAL_FIXTURES,
  createAbsolutePathEpub,
  createBackslashTraversalEpub,
  createContainerPathTraversalEpub,
  createCorruptedCrc32Epub,
  createDuplicateEntryEpub,
  createEncryptedEntryEpub,
  createEocdCountMismatchEpub,
  createExcessiveEntriesEpub,
  createExcessiveSpineItemsEpub,
  createExternalOpfUriEpub,
  createForgedSizeEpub,
  createLocalHeaderMismatchEpub,
  createMultiEntryForgedSizeEpub,
  createMultipleEocdEpub,
  createNestedOpfManifestEpub,
  createNumericXmlEntityTraversalEpub,
  createOpfManifestTraversalEpub,
  createOverlappingRangeEpub,
  createOversizedDoubleEncodedNavEpub,
  createOversizedMediaOverlayRefEpub,
  createOversizedOpfEpub,
  createOversizedPaddedSpineTocNcxEpub,
  createOversizedQueryNavEpub,
  createOversizedShadowedSpineTocNcxEpub,
  createOversizedSmilMediaTypeEpub,
  createPathTraversalEpub,
  createPathTraversalWithLargePayloadsEpub,
  createPercentEncodedOpfPathEpub,
  createQuotedGtXmlAttributeEpub,
  createSpacePaddedOpfAbsoluteHrefEpub,
  createSpacePaddedOpfTraversalEpub,
  createUnicodePathExtraFieldEpub,
  createValidEpub,
  createZip64SentinelEpub,
  createZipBombEpub,
} from '../../test/security/fixtures';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../../test/security/zip-builder';
import { TOC_LIMITS } from './foliate-toc';
import { EPUB, parseNav, parseNCX, type FoliateTocItem } from './vendor/foliate-js/epub.js';
import { EPUB_ARCHIVE_LIMITS, validateEpubArchive, validateEpubXmlReferences } from './zip-validator';

describe('browser-side ZIP pre-validator (Layer 1: SEC-03 & SEC-04)', () => {
  it('accepts a clean valid EPUB archive and returns a canonical in-memory archive map', async () => {
    const result = await validateEpubArchive(createValidEpub());
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.summary.entryCount).toBe(5);
    expect(result.summary.uncompressedBytes).toBeGreaterThan(0);
    if (!result.ok) throw new Error('Expected valid archive');

    expect(result.entries.size).toBe(5);
    expect(new TextDecoder().decode(result.entries.get('mimetype'))).toBe('application/epub+zip');
    expect(new TextDecoder().decode(result.entries.get('META-INF/container.xml'))).toContain('OEBPS/content.opf');
    expect(new TextDecoder().decode(result.entries.get('OEBPS/chapter1.xhtml'))).toContain('Chapter 1');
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
    expect(tooLargeCompressed.violations).toHaveLength(1);
    expect(tooLargeCompressed.violations[0]?.code).toBe('MAX_COMPRESSED_BYTES_EXCEEDED');
    expect(tooLargeCompressed.summary.entryCount).toBe(0);
    expect(tooLargeCompressed.summary.uncompressedBytes).toBe(0);

    // Non-ZIP garbage exceeding maxCompressedBytes must return immediately without MALFORMED_ARCHIVE
    const oversizedGarbage = new Uint8Array(64);
    const tooLargeGarbage = await validateEpubArchive(oversizedGarbage, { maxCompressedBytes: 32 });
    expect(tooLargeGarbage.ok).toBe(false);
    expect(tooLargeGarbage.violations).toHaveLength(1);
    expect(tooLargeGarbage.violations[0]?.code).toBe('MAX_COMPRESSED_BYTES_EXCEEDED');
    expect(tooLargeGarbage.summary.entryCount).toBe(0);
    expect(tooLargeGarbage.summary.compressedBytes).toBe(64);

    const tooLargeUncompressed = await validateEpubArchive(valid, { maxUncompressedBytes: 64 });
    expect(tooLargeUncompressed.ok).toBe(false);
    expect(tooLargeUncompressed.violations.some((v) => v.code === 'MAX_UNCOMPRESSED_BYTES_EXCEEDED')).toBe(true);

    expect(EPUB_ARCHIVE_LIMITS.maxCompressedBytes).toBe(104_857_600);
    expect(EPUB_ARCHIVE_LIMITS.maxUncompressedBytes).toBe(262_144_000);
    expect(EPUB_ARCHIVE_LIMITS.maxEntryUncompressedBytes).toBe(52_428_800);
    expect(EPUB_ARCHIVE_LIMITS.maxCompressionRatio).toBe(100);
    expect(EPUB_ARCHIVE_LIMITS.maxEntryCount).toBe(5_000);
    expect(EPUB_ARCHIVE_LIMITS.maxControlXmlBytes).toBe(2_097_152);
    expect(EPUB_ARCHIVE_LIMITS.maxRootfiles).toBe(16);
    expect(EPUB_ARCHIVE_LIMITS.maxManifestItems).toBe(5_000);
    expect(EPUB_ARCHIVE_LIMITS.maxSpineItems).toBe(5_000);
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

  it('rejects parser-differential ZIP structures (EOCD mismatch, multi-EOCD, trailing bytes, non-zero disk, ZIP64, 0x7075, overlaps, encryption)', async () => {
    const cases = [
      { name: 'eocd-count-mismatch', buf: createEocdCountMismatchEpub() },
      { name: 'multiple-eocd', buf: createMultipleEocdEpub() },
      { name: 'zip64-sentinel', buf: createZip64SentinelEpub() },
      { name: 'unicode-path-extra-field', buf: createUnicodePathExtraFieldEpub() },
      { name: 'overlapping-range', buf: createOverlappingRangeEpub() },
      { name: 'encrypted-entry', buf: createEncryptedEntryEpub() },
    ];

    for (const c of cases) {
      const result = await validateEpubArchive(c.buf);
      expect(result.ok, `${c.name} should fail`).toBe(false);
      expect(result.entries, `${c.name} should not expose entries`).toBeUndefined();
      expect(result.violations.some((v) => v.code === 'MALFORMED_ARCHIVE')).toBe(true);
    }

    // Trailing bytes after EOCD comment
    const valid = createValidEpub();
    const withTrailing = Buffer.concat([valid, Buffer.from('trailing-garbage')]);
    const trailingRes = await validateEpubArchive(withTrailing);
    expect(trailingRes.ok).toBe(false);
    expect(trailingRes.violations[0]?.code).toBe('MALFORMED_ARCHIVE');

    // Non-zero disk number in EOCD
    const multiDisk = Buffer.from(valid);
    multiDisk.writeUInt16LE(1, multiDisk.length - 22 + 4);
    const multiDiskRes = await validateEpubArchive(multiDisk);
    expect(multiDiskRes.ok).toBe(false);
    expect(multiDiskRes.violations[0]?.code).toBe('MALFORMED_ARCHIVE');

    // Standalone ZIP64 locator (0x07064b50) without 0xffff sentinels
    const eocdOffset = valid.length - 22;
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    const withLocatorOnly = Buffer.concat([valid.subarray(0, eocdOffset), locator, valid.subarray(eocdOffset)]);
    const locatorRes = await validateEpubArchive(withLocatorOnly);
    expect(locatorRes.ok).toBe(false);
    expect(locatorRes.violations[0]?.code).toBe('MALFORMED_ARCHIVE');
  });

  it('rejects quoted > XML attributes, numeric XML entity traversal, external OPF URI schemes, and non-.opf/.xml OPF paths', async () => {
    const quotedGt = await validateEpubArchive(createQuotedGtXmlAttributeEpub());
    expect(quotedGt.ok).toBe(false);
    expect(quotedGt.violations.some((v) => v.code === 'PATH_TRAVERSAL')).toBe(true);

    const entityTraversal = await validateEpubArchive(createNumericXmlEntityTraversalEpub());
    expect(entityTraversal.ok).toBe(false);
    expect(entityTraversal.violations.some((v) => v.code === 'PATH_TRAVERSAL')).toBe(true);

    const externalOpf = await validateEpubArchive(createExternalOpfUriEpub());
    expect(externalOpf.ok).toBe(false);
    expect(externalOpf.violations.some((v) => v.code === 'INVALID_ENTRY_NAME')).toBe(true);

    // Test multiple external URI schemes and protocol-relative paths in container.xml & non-.opf package file
    const makeContainer = (fullPath: string) =>
      `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile media-type="a>b" full-path="${fullPath}"/></rootfiles></container>`;
    const makePkg = (href: string) =>
      `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><manifest><item id="x" href="${href}" media-type="application/xhtml+xml"/></manifest></package>`;

    for (const schemeHref of [
      'http://evil.example/ch.xhtml',
      'https://evil.example/ch.xhtml',
      'file:///etc/passwd',
      'data:text/html,<script>alert(1)</script>',
      'javascript:alert(1)',
      '//evil.example/ch.xhtml',
      '&#x2e;&#x2e;/&#x2e;&#x2e;/evil.xhtml',
    ]) {
      const zip = buildZipBuffer([
        { name: 'META-INF/container.xml', data: makeContainer('OEBPS/package.pkg'), method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/package.pkg', data: makePkg(schemeHref), method: ZIP_METHOD_DEFLATE },
      ]);
      const res = await validateEpubArchive(zip);
      expect(res.ok, `non-.opf package href "${schemeHref}" should fail`).toBe(false);
    }

    // Quoted > in container.xml hiding external URI
    const badContainerZip = buildZipBuffer([
      {
        name: 'META-INF/container.xml',
        data: makeContainer('https://evil.example/content.opf'),
        method: ZIP_METHOD_DEFLATE,
      },
    ]);
    const badContainerRes = await validateEpubArchive(badContainerZip);
    expect(badContainerRes.ok).toBe(false);
  });

  it('validates both raw and percent-decoded OPF rootfile paths and rejects unresolved rootfile targets', async () => {
    const makeContainer = (fullPath: string) =>
      `<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="${fullPath}" media-type="application/oebps-package+xml"/></rootfiles></container>`;
    const makeOpf = (extraItem = '') =>
      `<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><manifest><item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>${extraItem}</manifest><spine><itemref idref="ch1"/></spine></package>`;

    // 1. Percent-encoded OPF bypass fixture must fail with manifest violations
    const percentBypass = await validateEpubArchive(createPercentEncodedOpfPathEpub());
    expect(percentBypass.ok).toBe(false);
    expect(
      percentBypass.violations.some((v) => v.code === 'INVALID_ENTRY_NAME' || v.code === 'PATH_TRAVERSAL'),
    ).toBe(true);

    // 2. Decoy benign decoded OPF must not shadow a malicious percent-encoded OPF
    const decoyShadowZip = buildZipBuffer([
      { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
      { name: 'META-INF/container.xml', data: makeContainer('OEBPS/content.%6fpf'), method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/content.opf', data: makeOpf(), method: ZIP_METHOD_DEFLATE },
      {
        name: 'OEBPS/content.%6fpf',
        data: makeOpf('<item id="evil" href="https://evil.example/exfil.xhtml" media-type="application/xhtml+xml"/>'),
        method: ZIP_METHOD_DEFLATE,
      },
      { name: 'OEBPS/chapter1.xhtml', data: '<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>', method: ZIP_METHOD_DEFLATE },
    ]);
    const decoyShadowRes = await validateEpubArchive(decoyShadowZip);
    expect(decoyShadowRes.ok).toBe(false);
    expect(decoyShadowRes.violations.some((v) => v.code === 'INVALID_ENTRY_NAME')).toBe(true);

    // 3. Unresolved rootfile target must fail with MALFORMED_ARCHIVE instead of silently skipping
    const missingRootfileZip = buildZipBuffer([
      { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
      { name: 'META-INF/container.xml', data: makeContainer('OEBPS/missing.opf'), method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/chapter1.xhtml', data: '<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>', method: ZIP_METHOD_DEFLATE },
    ]);
    const missingRootfileRes = await validateEpubArchive(missingRootfileZip);
    expect(missingRootfileRes.ok).toBe(false);
    expect(missingRootfileRes.violations.some((v) => v.code === 'MALFORMED_ARCHIVE')).toBe(true);

    // 4. Valid benign literal-percent OPF control must pass with zero violations
    const benignLiteralPercentZip = buildZipBuffer([
      { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
      { name: 'META-INF/container.xml', data: makeContainer('OEBPS/content.%6fpf'), method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/content.%6fpf', data: makeOpf(), method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/chapter1.xhtml', data: '<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>', method: ZIP_METHOD_DEFLATE },
    ]);
    const benignLiteralPercentRes = await validateEpubArchive(benignLiteralPercentZip);
    expect(benignLiteralPercentRes.ok).toBe(true);
    expect(benignLiteralPercentRes.violations).toEqual([]);
  });

  it('aborts forged-size amplification immediately, stops inflating later entries, and keeps uncompressedBytes bounded', async () => {
    const hostile = createMultiEntryForgedSizeEpub(4, 2 * 1024 * 1024);
    const result = await validateEpubArchive(hostile);

    expect(result.ok).toBe(false);
    expect(result.entries).toBeUndefined();
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]?.code).toBe('FORGED_UNCOMPRESSED_SIZE');
    expect(result.violations[0]?.entry).toBe('OEBPS/forged-0.bin');
    // Must abort before inflating multi-megabyte forged entries; only the small minimal EPUB entries precede forged-0.bin
    expect(result.summary.uncompressedBytes).toBeLessThan(64 * 1024);
  });

  it('allows valid empty DEFLATE entries and preserves MAX_UNCOMPRESSED_BYTES_EXCEEDED classification on budget overrides', async () => {
    const withEmptyDeflate = buildZipBuffer([
      { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
      { name: 'OEBPS/empty.txt', data: '', method: ZIP_METHOD_DEFLATE },
    ]);
    const emptyRes = await validateEpubArchive(withEmptyDeflate);
    expect(emptyRes.ok).toBe(true);
    expect(emptyRes.violations).toEqual([]);
    if (!emptyRes.ok) throw new Error('Expected empty DEFLATE entry archive to pass');
    expect(emptyRes.entries.get('OEBPS/empty.txt')?.byteLength).toBe(0);

    // Valid archive with a small maxUncompressedBytes override must report MAX_UNCOMPRESSED_BYTES_EXCEEDED (not FORGED_UNCOMPRESSED_SIZE)
    const budgetRes = await validateEpubArchive(createValidEpub(), { maxUncompressedBytes: 64 });
    expect(budgetRes.ok).toBe(false);
    expect(budgetRes.entries).toBeUndefined();
    expect(budgetRes.violations).toHaveLength(1);
    expect(budgetRes.violations[0]?.code).toBe('MAX_UNCOMPRESSED_BYTES_EXCEEDED');
    expect(budgetRes.summary.uncompressedBytes).toBeLessThanOrEqual(64);

    // Forged entry declaring a larger size than actual must still report FORGED_UNCOMPRESSED_SIZE and stop inflating subsequent entries
    const overDeclaredZip = buildZipBuffer([
      {
        name: 'OEBPS/short.bin',
        data: 'short',
        method: ZIP_METHOD_DEFLATE,
        declaredUncompressedSizeOverride: 256,
      },
      {
        name: 'OEBPS/later.bin',
        data: Buffer.alloc(128 * 1024, 0x42),
        method: ZIP_METHOD_STORE,
      },
    ]);
    const overDeclaredRes = await validateEpubArchive(overDeclaredZip);
    expect(overDeclaredRes.ok).toBe(false);
    expect(overDeclaredRes.entries).toBeUndefined();
    expect(overDeclaredRes.violations.some((v) => v.code === 'FORGED_UNCOMPRESSED_SIZE')).toBe(true);
    expect(overDeclaredRes.summary.uncompressedBytes).toBe(5);
  });

  it('clamps OPF manifest hrefs with leading / or excess ../ to container root only when the target exists in validatedEntries', async () => {
    const makeContainer = (fullPath: string) =>
      `<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="${fullPath}" media-type="application/oebps-package+xml"/></rootfiles></container>`;
    const makeOpf = (extraHref: string) =>
      `<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><manifest><item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/><item id="img" href="${extraHref}" media-type="image/jpeg"/></manifest><spine><itemref idref="ch1"/></spine></package>`;

    const buildWithHref = (href: string, includeTarget = true) =>
      buildZipBuffer([
        { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
        { name: 'META-INF/container.xml', data: makeContainer('EPUB/package.opf'), method: ZIP_METHOD_DEFLATE },
        { name: 'EPUB/package.opf', data: makeOpf(href), method: ZIP_METHOD_DEFLATE },
        { name: 'EPUB/chapter1.xhtml', data: '<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>', method: ZIP_METHOD_DEFLATE },
        ...(includeTarget
          ? [
              {
                name: 'media/imgs/monastery.jpg',
                data: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
                method: ZIP_METHOD_DEFLATE as 0 | 8,
              },
            ]
          : []),
      ]);

    // 1. Valid path-absolute OPF manifest href resolving to existing container-root entry
    const pathAbsoluteRes = await validateEpubArchive(buildWithHref('/media/imgs/monastery.jpg'));
    expect(pathAbsoluteRes.ok).toBe(true);
    expect(pathAbsoluteRes.violations).toEqual([]);

    // 2. Valid leaking-relative OPF manifest href resolving to existing container-root entry
    const leakingRelativeRes = await validateEpubArchive(buildWithHref('../../../../media/imgs/monastery.jpg'));
    expect(leakingRelativeRes.ok).toBe(true);
    expect(leakingRelativeRes.violations).toEqual([]);

    // 3. Missing target with leading / must fail with ABSOLUTE_PATH
    const missingAbsoluteRes = await validateEpubArchive(buildWithHref('/media/imgs/monastery.jpg', false));
    expect(missingAbsoluteRes.ok).toBe(false);
    expect(missingAbsoluteRes.violations.some((v) => v.code === 'ABSOLUTE_PATH')).toBe(true);

    // 4. Missing target with excess ../ must fail with PATH_TRAVERSAL
    const missingRelativeRes = await validateEpubArchive(buildWithHref('../../../../media/imgs/monastery.jpg', false));
    expect(missingRelativeRes.ok).toBe(false);
    expect(missingRelativeRes.violations.some((v) => v.code === 'PATH_TRAVERSAL')).toBe(true);

    // 5. Percent-encoded dots/slashes, protocol-relative, drive letters, backslashes, control chars, and external schemes remain rejected even when target exists
    for (const unsafeHref of [
      '%2e%2e/%2e%2e/media/imgs/monastery.jpg',
      '%252e%252e/%252e%252e/media/imgs/monastery.jpg',
      '%2fmedia/imgs/monastery.jpg',
      '../media%2fimgs/monastery.jpg',
      '..%5cmedia/imgs/monastery.jpg',
      '\\media\\imgs\\monastery.jpg',
      '//media/imgs/monastery.jpg',
      'C:/media/imgs/monastery.jpg',
      '/media/imgs/monastery.jpg\u0000',
      'https://evil.example/monastery.jpg',
    ]) {
      const res = await validateEpubArchive(buildWithHref(unsafeHref, true));
      expect(res.ok, `OPF href "${unsafeHref}" should be rejected`).toBe(false);
    }

    // 6. META-INF/container.xml full-path must NEVER be clamped even when target exists
    for (const containerFullPath of ['/EPUB/package.opf', '../../EPUB/package.opf']) {
      const containerZip = buildZipBuffer([
        { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
        { name: 'META-INF/container.xml', data: makeContainer(containerFullPath), method: ZIP_METHOD_DEFLATE },
        { name: 'EPUB/package.opf', data: makeOpf('chapter1.xhtml'), method: ZIP_METHOD_DEFLATE },
        { name: 'EPUB/chapter1.xhtml', data: '<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>', method: ZIP_METHOD_DEFLATE },
      ]);
      const res = await validateEpubArchive(containerZip);
      expect(res.ok, `container.xml full-path "${containerFullPath}" should be rejected`).toBe(false);
    }
  });

  it('trims leading and trailing spaces in XML reference paths before absolute, traversal, and emptiness checks', async () => {
    const makeContainer = (fullPath: string) =>
      `<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="${fullPath}" media-type="application/oebps-package+xml"/></rootfiles></container>`;
    const makeOpf = (extraHref: string) =>
      `<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><manifest><item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/><item id="item2" href="${extraHref}" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="ch1"/></spine></package>`;

    const buildWithHref = (href: string, extraEntries: Array<{ name: string; data: string }> = []) =>
      buildZipBuffer([
        { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
        { name: 'META-INF/container.xml', data: makeContainer('OEBPS/content.opf'), method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/content.opf', data: makeOpf(href), method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/chapter1.xhtml', data: '<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>', method: ZIP_METHOD_DEFLATE },
        ...extraEntries.map((entry) => ({ ...entry, method: ZIP_METHOD_DEFLATE as 0 | 8 })),
      ]);

    // 1. New SEC-04 fixtures fail with expected violation codes
    const spacedAbsFixture = await validateEpubArchive(createSpacePaddedOpfAbsoluteHrefEpub());
    expect(spacedAbsFixture.ok).toBe(false);
    expect(spacedAbsFixture.violations.some((v) => v.code === 'ABSOLUTE_PATH')).toBe(true);

    const spacedTravFixture = await validateEpubArchive(createSpacePaddedOpfTraversalEpub());
    expect(spacedTravFixture.ok).toBe(false);
    expect(spacedTravFixture.violations.some((v) => v.code === 'PATH_TRAVERSAL')).toBe(true);

    // 2. Space-padded absolute, protocol-relative, and drive paths fail with ABSOLUTE_PATH
    for (const href of [
      ' /nonexistent.xhtml',
      '/nonexistent.xhtml ',
      ' /nonexistent.xhtml ',
      ' C:/Windows/win.ini',
      ' //evil.example/ch.xhtml',
    ]) {
      const res = await validateEpubArchive(buildWithHref(href));
      expect(res.ok, `OPF href "${href}" should fail`).toBe(false);
      expect(
        res.violations.some((v) => v.code === 'ABSOLUTE_PATH'),
        `OPF href "${href}" expected ABSOLUTE_PATH, got ${res.violations.map((v) => v.code).join(', ')}`,
      ).toBe(true);
    }

    // 3. Space-padded parent traversal fails with PATH_TRAVERSAL
    for (const href of [' ../../outside.xhtml', '../../outside.xhtml ', '../.. ', ' ../.. ']) {
      const res = await validateEpubArchive(buildWithHref(href));
      expect(res.ok, `OPF href "${href}" should fail`).toBe(false);
      expect(
        res.violations.some((v) => v.code === 'PATH_TRAVERSAL'),
        `OPF href "${href}" expected PATH_TRAVERSAL, got ${res.violations.map((v) => v.code).join(', ')}`,
      ).toBe(true);
    }

    // 4. Percent-encoded %20-padded absolute and traversal paths fail even when target exists in archive
    const existingTarget = [{ name: 'target.xhtml', data: '<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>' }];
    for (const href of ['%20/nonexistent.xhtml', '%20/target.xhtml', '%20C:/Windows/win.ini']) {
      const res = await validateEpubArchive(buildWithHref(href, existingTarget));
      expect(res.ok, `OPF href "${href}" should fail`).toBe(false);
      expect(
        res.violations.some((v) => v.code === 'ABSOLUTE_PATH'),
        `OPF href "${href}" expected ABSOLUTE_PATH, got ${res.violations.map((v) => v.code).join(', ')}`,
      ).toBe(true);
    }
    for (const href of ['%20../../outside.xhtml', '%20../../target.xhtml', '../..%20']) {
      const res = await validateEpubArchive(buildWithHref(href, existingTarget));
      expect(res.ok, `OPF href "${href}" should fail`).toBe(false);
      expect(
        res.violations.some((v) => v.code === 'PATH_TRAVERSAL'),
        `OPF href "${href}" expected PATH_TRAVERSAL, got ${res.violations.map((v) => v.code).join(', ')}`,
      ).toBe(true);
    }

    // 5. Whitespace-only and control-character references fail with INVALID_ENTRY_NAME
    for (const href of ['   ', '%20%20', '   #section1', '\t../../outside.xhtml', '\n/outside.xhtml']) {
      const res = await validateEpubArchive(buildWithHref(href));
      expect(res.ok, `OPF href "${JSON.stringify(href)}" should fail`).toBe(false);
      expect(
        res.violations.some((v) => v.code === 'INVALID_ENTRY_NAME'),
        `OPF href "${JSON.stringify(href)}" expected INVALID_ENTRY_NAME, got ${res.violations.map((v) => v.code).join(', ')}`,
      ).toBe(true);
    }

    // 6. Space-padded META-INF/container.xml full-path escapes still fail
    for (const containerFullPath of [' /OEBPS/content.opf', ' ../../OEBPS/content.opf', '../.. ', '   ']) {
      const containerZip = buildZipBuffer([
        { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
        { name: 'META-INF/container.xml', data: makeContainer(containerFullPath), method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/content.opf', data: makeOpf('chapter1.xhtml'), method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/chapter1.xhtml', data: '<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>', method: ZIP_METHOD_DEFLATE },
      ]);
      const res = await validateEpubArchive(containerZip);
      expect(res.ok, `container.xml full-path "${containerFullPath}" should be rejected`).toBe(false);
    }

    // 7. Legitimate filenames with internal spaces still pass
    const internalSpaceZip = buildWithHref('my folder/chapter 2.xhtml', [
      { name: 'OEBPS/my folder/chapter 2.xhtml', data: '<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>' },
    ]);
    const internalSpaceRes = await validateEpubArchive(internalSpaceZip);
    expect(internalSpaceRes.ok).toBe(true);
    expect(internalSpaceRes.violations).toEqual([]);
  });

  it('rejects oversized OPF, container.xml, META-INF control XML, nav, and ncx documents before parsing', async () => {
    // 1. Oversized OPF fixture fails with MAX_CONTROL_XML_BYTES_EXCEEDED
    const oversizedOpfRes = await validateEpubArchive(createOversizedOpfEpub());
    expect(oversizedOpfRes.ok).toBe(false);
    expect(oversizedOpfRes.violations).toHaveLength(1);
    expect(oversizedOpfRes.violations[0]?.code).toBe('MAX_CONTROL_XML_BYTES_EXCEEDED');
    expect(oversizedOpfRes.violations[0]?.entry).toBe('OEBPS/content.opf');

    // 2. Oversized META-INF/container.xml fails before DOMParser runs
    const parseSpy = vi.fn(() => {
      throw new Error('DOMParser must not be invoked on oversized control XML');
    });
    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString = parseSpy;
      },
    );
    try {
      const oversizedContainer =
        '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><!-- ' +
        'a'.repeat(EPUB_ARCHIVE_LIMITS.maxControlXmlBytes + 1024) +
        ' --><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>';
      const containerZip = buildZipBuffer([
        { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
        { name: 'META-INF/container.xml', data: oversizedContainer, method: ZIP_METHOD_STORE },
      ]);
      const containerRes = await validateEpubArchive(containerZip);
      expect(containerRes.ok).toBe(false);
      expect(containerRes.violations.some((v) => v.code === 'MAX_CONTROL_XML_BYTES_EXCEEDED')).toBe(true);
      expect(parseSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }

    // 3. Oversized META-INF/encryption.xml fails with MAX_CONTROL_XML_BYTES_EXCEEDED
    const oversizedEncZip = buildZipBuffer([
      { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
      {
        name: 'META-INF/encryption.xml',
        data: `<encryption><!-- ${'e'.repeat(EPUB_ARCHIVE_LIMITS.maxControlXmlBytes + 1024)} --></encryption>`,
        method: ZIP_METHOD_STORE,
      },
    ]);
    const encRes = await validateEpubArchive(oversizedEncZip);
    expect(encRes.ok).toBe(false);
    expect(encRes.violations.some((v) => v.code === 'MAX_CONTROL_XML_BYTES_EXCEEDED' && v.entry === 'META-INF/encryption.xml')).toBe(true);

    const makeContainer = () =>
      `<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;

    // 4. Oversized EPUB 3 nav document fails with MAX_CONTROL_XML_BYTES_EXCEEDED
    const navOpf = `<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="ch1"/></spine></package>`;
    const oversizedNav = `<html xmlns="http://www.w3.org/1999/xhtml"><!-- ${'n'.repeat(EPUB_ARCHIVE_LIMITS.maxControlXmlBytes + 1024)} --></html>`;
    const navZip = buildZipBuffer([
      { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
      { name: 'META-INF/container.xml', data: makeContainer(), method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/content.opf', data: navOpf, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/nav.xhtml', data: oversizedNav, method: ZIP_METHOD_STORE },
      { name: 'OEBPS/chapter1.xhtml', data: '<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>', method: ZIP_METHOD_DEFLATE },
    ]);
    const navRes = await validateEpubArchive(navZip);
    expect(navRes.ok).toBe(false);
    expect(navRes.violations.some((v) => v.code === 'MAX_CONTROL_XML_BYTES_EXCEEDED' && v.entry === 'OEBPS/nav.xhtml')).toBe(true);

    // 5. Oversized EPUB 2 ncx document (referenced via media-type and spine toc) fails with MAX_CONTROL_XML_BYTES_EXCEEDED
    const ncxOpf = `<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0"><manifest><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/></manifest><spine toc="ncx"><itemref idref="ch1"/></spine></package>`;
    const oversizedNcx = `<ncx><!-- ${'c'.repeat(EPUB_ARCHIVE_LIMITS.maxControlXmlBytes + 1024)} --></ncx>`;
    const ncxZip = buildZipBuffer([
      { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
      { name: 'META-INF/container.xml', data: makeContainer(), method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/content.opf', data: ncxOpf, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/toc.ncx', data: oversizedNcx, method: ZIP_METHOD_STORE },
      { name: 'OEBPS/chapter1.xhtml', data: '<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>', method: ZIP_METHOD_DEFLATE },
    ]);
    const ncxRes = await validateEpubArchive(ncxZip);
    expect(ncxRes.ok).toBe(false);
    expect(ncxRes.violations.some((v) => v.code === 'MAX_CONTROL_XML_BYTES_EXCEEDED' && v.entry === 'OEBPS/toc.ncx')).toBe(true);
  });

  it('rejects excessive OPF spine items, manifest items, and container rootfiles in both fallback and DOMParser paths', async () => {
    // 1. Excessive <spine> <itemref> fixture fails with MAX_SPINE_ITEMS_EXCEEDED
    const excessiveSpineRes = await validateEpubArchive(createExcessiveSpineItemsEpub());
    expect(excessiveSpineRes.ok).toBe(false);
    expect(excessiveSpineRes.violations.some((v) => v.code === 'MAX_SPINE_ITEMS_EXCEEDED')).toBe(true);

    const makeContainer = (count = 1) =>
      `<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>${Array.from({ length: count }, () => '<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>').join('')}</rootfiles></container>`;

    // 2. Excessive <manifest> <item> count fails with MAX_MANIFEST_ITEMS_EXCEEDED
    const manifestItemsXml = Array.from(
      { length: EPUB_ARCHIVE_LIMITS.maxManifestItems + 1 },
      (_, i) => `<item id="i${i}" href="chapter1.xhtml" media-type="application/xhtml+xml"/>`,
    ).join('');
    const excessiveManifestOpf = `<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><manifest>${manifestItemsXml}</manifest><spine><itemref idref="i0"/></spine></package>`;
    const manifestZip = buildZipBuffer([
      { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
      { name: 'META-INF/container.xml', data: makeContainer(1), method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/content.opf', data: excessiveManifestOpf, method: ZIP_METHOD_STORE },
      { name: 'OEBPS/chapter1.xhtml', data: '<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>', method: ZIP_METHOD_DEFLATE },
    ]);
    const manifestRes = await validateEpubArchive(manifestZip);
    expect(manifestRes.ok).toBe(false);
    expect(manifestRes.violations.some((v) => v.code === 'MAX_MANIFEST_ITEMS_EXCEEDED')).toBe(true);

    // 3. Excessive <rootfile> count fails with MAX_ROOTFILES_EXCEEDED
    const rootfilesZip = buildZipBuffer([
      { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
      { name: 'META-INF/container.xml', data: makeContainer(EPUB_ARCHIVE_LIMITS.maxRootfiles + 1), method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/content.opf', data: '<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><manifest/><spine/></package>', method: ZIP_METHOD_DEFLATE },
    ]);
    const rootfilesRes = await validateEpubArchive(rootfilesZip);
    expect(rootfilesRes.ok).toBe(false);
    expect(rootfilesRes.violations.some((v) => v.code === 'MAX_ROOTFILES_EXCEEDED')).toBe(true);

    // 4. Verify DOMParser path enforces the exact same limits and does not invoke DOMParser on oversized OPF
    const parseCalls: string[] = [];
    class MockElement {
      readonly localName: string;
      readonly attrs: Map<string, string>;
      readonly children: MockElement[] = [];
      constructor(localName: string, attrs: Record<string, string> = {}) {
        this.localName = localName;
        this.attrs = new Map(Object.entries(attrs));
      }
      getAttribute(name: string): string | null {
        return this.attrs.get(name) ?? null;
      }
      getElementsByTagName(tag: string): MockElement[] {
        const out: MockElement[] = [];
        const walk = (el: MockElement): void => {
          for (const child of el.children) {
            if (tag === '*' || child.localName === tag) out.push(child);
            walk(child);
          }
        };
        walk(this);
        return out;
      }
    }
    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(xml: string): {
          documentElement: MockElement;
          getElementsByTagName: (tag: string) => MockElement[];
        } {
          parseCalls.push(xml.slice(0, 64));
          const root = new MockElement('root');
          if (xml.includes('<container')) {
            const rfMatches = [...xml.matchAll(/<rootfile\b[^>]*full-path="([^"]*)"[^>]*>/g)];
            for (const m of rfMatches) {
              root.children.push(new MockElement('rootfile', { 'full-path': m[1]! }));
            }
          } else if (xml.includes('<package')) {
            const manifest = new MockElement('manifest');
            const spine = new MockElement('spine');
            const itemMatches = [...xml.matchAll(/<item\b[^>]*href="([^"]*)"[^>]*>/g)];
            for (const m of itemMatches) {
              manifest.children.push(new MockElement('item', { href: m[1]! }));
            }
            const refMatches = [...xml.matchAll(/<itemref\b[^>]*>/g)];
            for (const _ of refMatches) {
              spine.children.push(new MockElement('itemref'));
            }
            root.children.push(manifest, spine);
          }
          return {
            documentElement: root,
            getElementsByTagName: (tag: string) => root.getElementsByTagName(tag),
          };
        }
      },
    );
    try {
      // Oversized OPF must NOT pass the OPF XML to DOMParser
      parseCalls.length = 0;
      const domOversizedRes = await validateEpubArchive(createOversizedOpfEpub());
      expect(domOversizedRes.ok).toBe(false);
      expect(domOversizedRes.violations[0]?.code).toBe('MAX_CONTROL_XML_BYTES_EXCEEDED');
      // Only META-INF/container.xml should have been parsed, never the oversized OPF
      expect(parseCalls).toHaveLength(1);
      expect(parseCalls[0]).toContain('<container');

      // Excessive spine & manifest items fail under DOMParser path too
      const domSpineRes = await validateEpubArchive(createExcessiveSpineItemsEpub(25), { maxSpineItems: 20 });
      expect(domSpineRes.ok).toBe(false);
      expect(domSpineRes.violations.some((v) => v.code === 'MAX_SPINE_ITEMS_EXCEEDED')).toBe(true);

      const domManifestRes = await validateEpubArchive(manifestZip, { maxManifestItems: 10 });
      expect(domManifestRes.ok).toBe(false);
      expect(domManifestRes.violations.some((v) => v.code === 'MAX_MANIFEST_ITEMS_EXCEEDED')).toBe(true);

      const domRootfilesRes = await validateEpubArchive(rootfilesZip);
      expect(domRootfilesRes.ok).toBe(false);
      expect(domRootfilesRes.violations.some((v) => v.code === 'MAX_ROOTFILES_EXCEEDED')).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('rejects all four parser-differential oversized control XML fixtures in both fallback and DOMParser paths', async () => {
    const cases = [
      {
        name: 'query-string nav (nav.xhtml?x=1)',
        build: () => createOversizedQueryNavEpub(),
        expectedEntry: 'OEBPS/nav.xhtml',
      },
      {
        name: 'double-encoded nav (nav%25201.xhtml)',
        build: () => createOversizedDoubleEncodedNavEpub(),
        expectedEntry: 'OEBPS/nav%201.xhtml',
      },
      {
        name: 'padded spine/@toc (id=" ncx ")',
        build: () => createOversizedPaddedSpineTocNcxEpub(),
        expectedEntry: 'OEBPS/toc.ncx',
      },
      {
        name: 'shadowed <dc:spine toc="decoy"/>',
        build: () => createOversizedShadowedSpineTocNcxEpub(),
        expectedEntry: 'OEBPS/toc.ncx',
      },
    ];

    // 1. Fallback XML scanner path (Node environment without DOMParser)
    for (const tc of cases) {
      const res = await validateEpubArchive(tc.build());
      expect(res.ok, `${tc.name} should fail in fallback path`).toBe(false);
      expect(
        res.violations.some((v) => v.code === 'MAX_CONTROL_XML_BYTES_EXCEEDED' && v.entry === tc.expectedEntry),
        `${tc.name} expected MAX_CONTROL_XML_BYTES_EXCEEDED on ${tc.expectedEntry}, got ${JSON.stringify(res.violations)}`,
      ).toBe(true);
    }

    // 2. DOMParser path with full attribute and multi-<*:spine> fidelity
    class MockDomElement {
      readonly localName: string;
      readonly attrs: Map<string, string>;
      readonly children: MockDomElement[] = [];
      constructor(localName: string, attrs: Record<string, string> = {}) {
        this.localName = localName;
        this.attrs = new Map(Object.entries(attrs));
      }
      getAttribute(name: string): string | null {
        return this.attrs.get(name) ?? null;
      }
      getElementsByTagName(tag: string): MockDomElement[] {
        const out: MockDomElement[] = [];
        const walk = (el: MockDomElement): void => {
          for (const child of el.children) {
            if (tag === '*' || child.localName === tag) out.push(child);
            walk(child);
          }
        };
        walk(this);
        return out;
      }
    }

    const parseTagAttrs = (attrText: string): Record<string, string> => {
      const attrs: Record<string, string> = {};
      for (const m of attrText.matchAll(/([A-Za-z_][\w:.-]*)\s*=\s*"([^"]*)"/g)) {
        attrs[m[1]!] = m[2]!;
      }
      return attrs;
    };

    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(xml: string): {
          documentElement: MockDomElement;
          getElementsByTagName: (tag: string) => MockDomElement[];
        } {
          const root = new MockDomElement('root');
          if (xml.includes('<container')) {
            for (const m of xml.matchAll(/<rootfile\b([^>]*)\/?>/g)) {
              root.children.push(new MockDomElement('rootfile', parseTagAttrs(m[1]!)));
            }
          } else if (xml.includes('<package')) {
            const manifest = new MockDomElement('manifest');
            for (const m of xml.matchAll(/<item\b([^>]*)\/?>/g)) {
              manifest.children.push(new MockDomElement('item', parseTagAttrs(m[1]!)));
            }
            root.children.push(manifest);
            for (const m of xml.matchAll(/<(?:[A-Za-z_][\w.-]*:)?spine\b([^>]*)\/?>/g)) {
              root.children.push(new MockDomElement('spine', parseTagAttrs(m[1]!)));
            }
          }
          return {
            documentElement: root,
            getElementsByTagName: (tag: string) => root.getElementsByTagName(tag),
          };
        }
      },
    );
    try {
      for (const tc of cases) {
        const res = await validateEpubArchive(tc.build());
        expect(res.ok, `${tc.name} should fail in DOMParser path`).toBe(false);
        expect(
          res.violations.some((v) => v.code === 'MAX_CONTROL_XML_BYTES_EXCEEDED' && v.entry === tc.expectedEntry),
          `${tc.name} (DOMParser) expected MAX_CONTROL_XML_BYTES_EXCEEDED on ${tc.expectedEntry}, got ${JSON.stringify(res.violations)}`,
        ).toBe(true);
      }
    } finally {
      vi.unstubAllGlobals();
    }

    // 3. Valid under-limit EPUBs with query-string nav or percent-encoded nav still pass without false rejections
    const validQueryNav = createOversizedQueryNavEpub(1024);
    const validQueryRes = await validateEpubArchive(validQueryNav);
    expect(validQueryRes.ok).toBe(true);
    expect(validQueryRes.violations).toEqual([]);

    const validDoubleEncodedNav = createOversizedDoubleEncodedNavEpub(1024);
    const validDoubleEncodedRes = await validateEpubArchive(validDoubleEncodedNav);
    expect(validDoubleEncodedRes.ok).toBe(true);
    expect(validDoubleEncodedRes.violations).toEqual([]);
  });

  it('rejects oversized control XML in EPUB.#loadXML before DOMParser even when bypassing zip-validator', async () => {
    const parseCalls: string[] = [];
    const OPF_NS = 'http://www.idpf.org/2007/opf';
    const CONTAINER_NS = 'urn:oasis:names:tc:opendocument:xmlns:container';

    class MiniEl {
      readonly nodeType = 1;
      readonly localName: string;
      readonly namespaceURI: string | null;
      readonly attrs: Map<string, string>;
      readonly children: MiniEl[] = [];
      parentNode: MiniEl | null = null;
      ownerDocument: { documentElement: MiniEl } | null = null;
      constructor(localName: string, attrs: Record<string, string> = {}, ns: string | null = OPF_NS) {
        this.localName = localName;
        this.namespaceURI = ns;
        this.attrs = new Map(Object.entries(attrs));
      }
      append(...nodes: MiniEl[]): this {
        for (const node of nodes) {
          node.parentNode = this;
          this.children.push(node);
        }
        return this;
      }
      setOwnerDocument(doc: { documentElement: MiniEl }): void {
        this.ownerDocument = doc;
        for (const child of this.children) child.setOwnerDocument(doc);
      }
      get id(): string {
        return this.attrs.get('id') ?? '';
      }
      get childNodes(): MiniEl[] {
        return this.children;
      }
      get textContent(): string {
        return '';
      }
      getAttribute(name: string): string | null {
        return this.attrs.get(name) ?? null;
      }
      getAttributeNS(_ns: string, name: string): string | null {
        return this.attrs.get(name) ?? null;
      }
      getElementsByTagNameNS(_ns: string, name: string): MiniEl[] {
        const out: MiniEl[] = [];
        const walk = (el: MiniEl): void => {
          for (const child of el.children) {
            if (name === '*' || child.localName === name) out.push(child);
            walk(child);
          }
        };
        walk(this);
        return out;
      }
      getElementsByTagName(name: string): MiniEl[] {
        return this.getElementsByTagNameNS('*', name);
      }
    }

    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(xml: string): unknown {
          parseCalls.push(xml.slice(0, 64));
          if (xml.includes('<container')) {
            const root = new MiniEl('container', {}, CONTAINER_NS).append(
              new MiniEl(
                'rootfile',
                { 'full-path': 'OEBPS/content.opf', 'media-type': 'application/oebps-package+xml' },
                CONTAINER_NS,
              ),
            );
            return {
              documentElement: root,
              querySelector: () => null,
              getElementsByTagNameNS: (ns: string, name: string) => root.getElementsByTagNameNS(ns, name),
            };
          }
          if (xml.includes('<package')) {
            const manifest = new MiniEl('manifest', {}, OPF_NS).append(
              new MiniEl('item', {
                id: 'nav',
                href: 'nav.xhtml',
                'media-type': 'application/xhtml+xml',
                properties: 'nav',
              }),
              new MiniEl('item', {
                id: 'ch1',
                href: 'chapter1.xhtml',
                'media-type': 'application/xhtml+xml',
              }),
            );
            const spine = new MiniEl('spine', {}, OPF_NS).append(new MiniEl('itemref', { idref: 'ch1' }));
            const pkg = new MiniEl('package', { version: '3.0' }, OPF_NS).append(manifest, spine);
            const doc = {
              documentElement: pkg,
              querySelector: () => null,
              lookupNamespaceURI: (p: string | null) => (p === null ? OPF_NS : null),
              lookupPrefix: () => null,
              getElementsByTagNameNS: (ns: string, name: string) => pkg.getElementsByTagNameNS(ns, name),
              getElementsByTagName: (name: string) => pkg.getElementsByTagName(name),
            };
            pkg.setOwnerDocument(doc);
            return doc;
          }
          throw new Error('DOMParser must not be called on oversized control XML');
        }
      },
    );

    try {
      const oversizedPayload = `<html xmlns="http://www.w3.org/1999/xhtml"><!-- ${'x'.repeat(EPUB_ARCHIVE_LIMITS.maxControlXmlBytes + 1024)} --></html>`;

      // 1. Oversized nav.xhtml with honest getSize rejects before loadText and DOMParser
      parseCalls.length = 0;
      const loadNavSpy = vi.fn(async (name: string) => {
        if (name === 'META-INF/container.xml') return '<container/>';
        if (name === 'OEBPS/content.opf') return '<package/>';
        if (name === 'OEBPS/nav.xhtml') return oversizedPayload;
        return null;
      });
      const epubWithSize = new EPUB({
        loadText: loadNavSpy,
        loadBlob: async () => null,
        getSize: (name) => (name === 'OEBPS/nav.xhtml' ? Buffer.byteLength(oversizedPayload, 'utf8') : 128),
      });
      await expect(epubWithSize.init()).rejects.toMatchObject({ code: 'MAX_CONTROL_XML_BYTES_EXCEEDED' });
      expect(loadNavSpy).not.toHaveBeenCalledWith('OEBPS/nav.xhtml');
      expect(parseCalls).toHaveLength(2); // Only container.xml and content.opf

      // 2. Oversized nav.xhtml when getSize lies (returns 0) still rejects before DOMParser
      parseCalls.length = 0;
      const epubLyingSize = new EPUB({
        loadText: async (name) => {
          if (name === 'META-INF/container.xml') return '<container/>';
          if (name === 'OEBPS/content.opf') return '<package/>';
          if (name === 'OEBPS/nav.xhtml') return oversizedPayload;
          return null;
        },
        loadBlob: async () => null,
        getSize: () => 0,
      });
      await expect(epubLyingSize.init()).rejects.toMatchObject({ code: 'MAX_CONTROL_XML_BYTES_EXCEEDED' });
      expect(parseCalls).toHaveLength(2);

      // 3. Multi-byte UTF-8 control XML whose char length < limit but byte length > limit still rejects before DOMParser
      parseCalls.length = 0;
      const multibyteContainer = `<container><!-- ${'€'.repeat(Math.floor(EPUB_ARCHIVE_LIMITS.maxControlXmlBytes / 3) + 1024)} --></container>`;
      expect(multibyteContainer.length).toBeLessThan(EPUB_ARCHIVE_LIMITS.maxControlXmlBytes);
      expect(Buffer.byteLength(multibyteContainer, 'utf8')).toBeGreaterThan(EPUB_ARCHIVE_LIMITS.maxControlXmlBytes);
      const epubMultibyte = new EPUB({
        loadText: async (name) => (name === 'META-INF/container.xml' ? multibyteContainer : null),
        loadBlob: async () => null,
        getSize: () => 0,
      });
      await expect(epubMultibyte.init()).rejects.toMatchObject({ code: 'MAX_CONTROL_XML_BYTES_EXCEEDED' });
      expect(parseCalls).toHaveLength(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('caps node count and nesting depth in parseNav and parseNCX to TOC_LIMITS', () => {
    const XHTML_NS = 'http://www.w3.org/1999/xhtml';
    const EPUB_NS = 'http://www.idpf.org/2007/ops';
    const NCX_NS = 'http://www.daisy.org/z3986/2005/ncx/';

    class SimpleNode {
      readonly nodeType = 1;
      readonly localName: string;
      readonly tagName: string;
      readonly namespaceURI: string;
      readonly attrs: Map<string, string>;
      readonly children: SimpleNode[] = [];
      readonly text: string;
      constructor(tagName: string, attrs: Record<string, string> = {}, ns = XHTML_NS, text = '') {
        this.tagName = tagName;
        this.localName = tagName.includes(':') ? tagName.split(':')[1]! : tagName;
        this.namespaceURI = ns;
        this.attrs = new Map(Object.entries(attrs));
        this.text = text;
      }
      get firstElementChild(): SimpleNode | null {
        return this.children[0] ?? null;
      }
      get textContent(): string {
        return this.text + this.children.map((c) => c.textContent).join('');
      }
      getAttribute(name: string): string | null {
        return this.attrs.get(name) ?? null;
      }
      getAttributeNS(_ns: string, local: string): string | null {
        for (const [k, v] of this.attrs.entries()) {
          if (k === local || k.endsWith(`:${local}`)) return v;
        }
        return null;
      }
      getElementsByTagNameNS(ns: string, localName: string): SimpleNode[] {
        const out: SimpleNode[] = [];
        const walk = (el: SimpleNode): void => {
          for (const child of el.children) {
            if ((ns === '*' || child.namespaceURI === ns) && (localName === '*' || child.localName === localName)) {
              out.push(child);
            }
            walk(child);
          }
        };
        walk(this);
        return out;
      }
      getElementsByTagName(name: string): SimpleNode[] {
        return this.getElementsByTagNameNS('*', name);
      }
    }

    const countNodes = (items: readonly FoliateTocItem[] | null | undefined): number => {
      if (!items) return 0;
      let total = 0;
      for (const item of items) {
        total += 1 + countNodes(item.subitems);
      }
      return total;
    };

    const measureDepth = (items: readonly FoliateTocItem[] | null | undefined): number => {
      if (!items || items.length === 0) return 0;
      let max = 0;
      for (const item of items) {
        max = Math.max(max, 1 + measureDepth(item.subitems));
      }
      return max;
    };

    // 1. parseNav enforces TOC_LIMITS.maxNodes
    const wideOl = new SimpleNode('ol');
    for (let i = 0; i < TOC_LIMITS.maxNodes + 500; i++) {
      const li = new SimpleNode('li');
      li.children.push(new SimpleNode('a', { href: `ch${i}.xhtml` }, XHTML_NS, `Chapter ${i}`));
      wideOl.children.push(li);
    }
    const wideNav = new SimpleNode('nav', { 'epub:type': 'toc' });
    wideNav.children.push(wideOl);
    const wideHtml = new SimpleNode('html');
    wideHtml.children.push(wideNav);
    const wideNavDoc = {
      documentElement: wideHtml,
      lookupNamespaceURI: (p: string | null) => (p === null ? XHTML_NS : p === 'epub' ? EPUB_NS : null),
      lookupPrefix: (ns: string) => (ns === EPUB_NS ? 'epub' : null),
      getElementsByTagNameNS: (ns: string, name: string) => wideHtml.getElementsByTagNameNS(ns, name),
      getElementsByTagName: (name: string) => wideHtml.getElementsByTagName(name),
    } as unknown as Document;

    const wideNavResult = parseNav(wideNavDoc);
    expect(countNodes(wideNavResult.toc)).toBe(TOC_LIMITS.maxNodes);

    // 2. parseNav enforces TOC_LIMITS.maxDepth
    let deepOl = new SimpleNode('ol');
    for (let d = 0; d < TOC_LIMITS.maxDepth + 20; d++) {
      const li = new SimpleNode('li');
      li.children.push(new SimpleNode('a', { href: `d${d}.xhtml` }, XHTML_NS, `Depth ${d}`));
      if (d > 0) li.children.push(deepOl);
      const parentOl = new SimpleNode('ol');
      parentOl.children.push(li);
      deepOl = parentOl;
    }
    const deepNav = new SimpleNode('nav', { 'epub:type': 'toc' });
    deepNav.children.push(deepOl);
    const deepHtml = new SimpleNode('html');
    deepHtml.children.push(deepNav);
    const deepNavDoc = {
      documentElement: deepHtml,
      lookupNamespaceURI: (p: string | null) => (p === null ? XHTML_NS : p === 'epub' ? EPUB_NS : null),
      lookupPrefix: (ns: string) => (ns === EPUB_NS ? 'epub' : null),
      getElementsByTagNameNS: (ns: string, name: string) => deepHtml.getElementsByTagNameNS(ns, name),
      getElementsByTagName: (name: string) => deepHtml.getElementsByTagName(name),
    } as unknown as Document;

    const deepNavResult = parseNav(deepNavDoc);
    expect(measureDepth(deepNavResult.toc)).toBe(TOC_LIMITS.maxDepth);

    // 3. parseNCX enforces TOC_LIMITS.maxNodes
    const makeNavPoint = (label: string, src: string, child?: SimpleNode): SimpleNode => {
      const np = new SimpleNode('navPoint', {}, NCX_NS);
      const navLabel = new SimpleNode('navLabel', {}, NCX_NS);
      navLabel.children.push(new SimpleNode('text', {}, NCX_NS, label));
      np.children.push(navLabel, new SimpleNode('content', { src }, NCX_NS));
      if (child) np.children.push(child);
      return np;
    };

    const wideNavMap = new SimpleNode('navMap', {}, NCX_NS);
    for (let i = 0; i < TOC_LIMITS.maxNodes + 500; i++) {
      wideNavMap.children.push(makeNavPoint(`Chapter ${i}`, `ch${i}.xhtml`));
    }
    const wideNcxRoot = new SimpleNode('ncx', {}, NCX_NS);
    wideNcxRoot.children.push(wideNavMap);
    const wideNcxDoc = {
      documentElement: wideNcxRoot,
      lookupNamespaceURI: (p: string | null) => (p === null ? NCX_NS : null),
      lookupPrefix: () => null,
    } as unknown as Document;

    const wideNcxResult = parseNCX(wideNcxDoc);
    expect(countNodes(wideNcxResult.toc)).toBe(TOC_LIMITS.maxNodes);

    // 4. parseNCX enforces TOC_LIMITS.maxDepth
    let deepNavPoint = makeNavPoint('Leaf', 'leaf.xhtml');
    for (let d = 0; d < TOC_LIMITS.maxDepth + 20; d++) {
      deepNavPoint = makeNavPoint(`Level ${d}`, `l${d}.xhtml`, deepNavPoint);
    }
    const deepNavMap = new SimpleNode('navMap', {}, NCX_NS);
    deepNavMap.children.push(deepNavPoint);
    const deepNcxRoot = new SimpleNode('ncx', {}, NCX_NS);
    deepNcxRoot.children.push(deepNavMap);
    const deepNcxDoc = {
      documentElement: deepNcxRoot,
      lookupNamespaceURI: (p: string | null) => (p === null ? NCX_NS : null),
      lookupPrefix: () => null,
    } as unknown as Document;

    const deepNcxResult = parseNCX(deepNcxDoc);
    expect(measureDepth(deepNcxResult.toc)).toBe(TOC_LIMITS.maxDepth);
  });

  it('rejects oversized SMIL media-type and media-overlay-referenced entries in both fallback and DOMParser paths', async () => {
    const encoder = new TextEncoder();
    const oversizedSmilBytes = encoder.encode(
      `<smil xmlns="http://www.w3.org/ns/SMIL" version="3.0"><body><!-- ${'s'.repeat(EPUB_ARCHIVE_LIMITS.maxControlXmlBytes + 1024)} --></body></smil>`,
    );
    const makeEntries = (opfXml: string, smilPath: string, smilBytes: Uint8Array = oversizedSmilBytes) =>
      new Map<string, Uint8Array>([
        [
          'META-INF/container.xml',
          encoder.encode(
            `<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
          ),
        ],
        ['OEBPS/content.opf', encoder.encode(opfXml)],
        ['OEBPS/chapter1.xhtml', encoder.encode('<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>')],
        [smilPath, smilBytes],
      ]);

    const archiveCases = [
      {
        name: 'oversized application/smil+xml fixture',
        build: () => createOversizedSmilMediaTypeEpub(),
        expectedEntry: 'OEBPS/chapter1.smil',
      },
      {
        name: 'oversized media-overlay reference with spoofed media-type fixture',
        build: () => createOversizedMediaOverlayRefEpub(),
        expectedEntry: 'OEBPS/overlay.dat',
      },
    ];

    const xmlRefCases = [
      {
        name: 'parameterized application/smil+xml; charset=utf-8',
        entries: makeEntries(
          `<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><manifest><item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/><item id="mo1" href="chapter1.smil" media-type="application/smil+xml; charset=utf-8"/></manifest><spine><itemref idref="ch1"/></spine></package>`,
          'OEBPS/chapter1.smil',
        ),
        expectedEntry: 'OEBPS/chapter1.smil',
      },
      {
        name: 'media-overlay target with missing media-type and padded IDs',
        entries: makeEntries(
          `<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><manifest><item id=" mo1 " href="missing-mime.xml"/><item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml" media-overlay=" mo1 "/></manifest><spine><itemref idref="ch1"/></spine></package>`,
          'OEBPS/missing-mime.xml',
        ),
        expectedEntry: 'OEBPS/missing-mime.xml',
      },
    ];

    const runAssertions = async (mode: string): Promise<void> => {
      for (const tc of archiveCases) {
        const res = await validateEpubArchive(tc.build());
        expect(res.ok, `${tc.name} should fail in ${mode}`).toBe(false);
        expect(
          res.violations.some((v) => v.code === 'MAX_CONTROL_XML_BYTES_EXCEEDED' && v.entry === tc.expectedEntry),
          `${tc.name} (${mode}) expected MAX_CONTROL_XML_BYTES_EXCEEDED on ${tc.expectedEntry}, got ${JSON.stringify(res.violations)}`,
        ).toBe(true);
      }

      for (const tc of xmlRefCases) {
        const violations = validateEpubXmlReferences(tc.entries);
        expect(
          violations.some((v) => v.code === 'MAX_CONTROL_XML_BYTES_EXCEEDED' && v.entry === tc.expectedEntry),
          `${tc.name} (${mode}) expected MAX_CONTROL_XML_BYTES_EXCEEDED on ${tc.expectedEntry}, got ${JSON.stringify(violations)}`,
        ).toBe(true);
      }

      // Valid under-limit SMIL EPUBs must pass cleanly
      const validSmilRes = await validateEpubArchive(createOversizedSmilMediaTypeEpub(1024));
      expect(validSmilRes.ok, `under-limit SMIL should pass in ${mode}`).toBe(true);
      expect(validSmilRes.violations).toEqual([]);

      const validMediaOverlayRefRes = await validateEpubArchive(createOversizedMediaOverlayRefEpub(1024));
      expect(validMediaOverlayRefRes.ok, `under-limit media-overlay ref should pass in ${mode}`).toBe(true);
      expect(validMediaOverlayRefRes.violations).toEqual([]);
    };

    // 1. Fallback XML scanner path (Node without DOMParser)
    await runAssertions('fallback scanner');

    // 2. DOMParser path
    class MockDomElement {
      readonly localName: string;
      readonly attrs: Map<string, string>;
      readonly children: MockDomElement[] = [];
      constructor(localName: string, attrs: Record<string, string> = {}) {
        this.localName = localName;
        this.attrs = new Map(Object.entries(attrs));
      }
      getAttribute(name: string): string | null {
        return this.attrs.get(name) ?? null;
      }
      getElementsByTagName(tag: string): MockDomElement[] {
        const out: MockDomElement[] = [];
        const walk = (el: MockDomElement): void => {
          for (const child of el.children) {
            if (tag === '*' || child.localName === tag) out.push(child);
            walk(child);
          }
        };
        walk(this);
        return out;
      }
    }

    const parseTagAttrs = (attrText: string): Record<string, string> => {
      const attrs: Record<string, string> = {};
      for (const m of attrText.matchAll(/([A-Za-z_][\w:.-]*)\s*=\s*"([^"]*)"/g)) {
        attrs[m[1]!] = m[2]!;
      }
      return attrs;
    };

    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(xml: string): {
          documentElement: MockDomElement;
          getElementsByTagName: (tag: string) => MockDomElement[];
        } {
          const root = new MockDomElement('root');
          if (xml.includes('<container')) {
            for (const m of xml.matchAll(/<rootfile\b([^>]*)\/?>/g)) {
              root.children.push(new MockDomElement('rootfile', parseTagAttrs(m[1]!)));
            }
          } else if (xml.includes('<package')) {
            const manifest = new MockDomElement('manifest');
            for (const m of xml.matchAll(/<item\b([^>]*)\/?>/g)) {
              manifest.children.push(new MockDomElement('item', parseTagAttrs(m[1]!)));
            }
            root.children.push(manifest);
            for (const m of xml.matchAll(/<(?:[A-Za-z_][\w.-]*:)?spine\b([^>]*)\/?>/g)) {
              root.children.push(new MockDomElement('spine', parseTagAttrs(m[1]!)));
            }
          }
          return {
            documentElement: root,
            getElementsByTagName: (tag: string) => root.getElementsByTagName(tag),
          };
        }
      },
    );
    try {
      await runAssertions('DOMParser');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('walks nested OPF <manifest> trees in O(N) without nested getElementsByTagName("*") calls and aborts early on limits', async () => {
    // 1. Fallback XML scanner path accepts deeply nested <manifest> fixture cleanly
    const nestedEpub = createNestedOpfManifestEpub(200, 4_000);
    const fallbackRes = await validateEpubArchive(nestedEpub);
    expect(fallbackRes.ok).toBe(true);
    expect(fallbackRes.violations).toEqual([]);

    // 2. Instrumented tree-building DOMParser mock verifying strict O(N) single-pass traversal
    let opfElementVisits = 0;
    let opfWildcardCalls = 0;
    let totalOpfElements = 0;
    let returnNullRoot = false;

    class TreeElement {
      readonly _localName: string;
      readonly attrs: Map<string, string>;
      readonly children: TreeElement[] = [];
      readonly isOpfNode: boolean;
      constructor(localName: string, attrs: Record<string, string>, isOpfNode: boolean) {
        this._localName = localName;
        this.attrs = new Map(Object.entries(attrs));
        this.isOpfNode = isOpfNode;
      }
      get localName(): string {
        if (this.isOpfNode) {
          opfElementVisits += 1;
        }
        return this._localName;
      }
      getAttribute(name: string): string | null {
        return this.attrs.get(name) ?? null;
      }
      getElementsByTagName(tag: string): TreeElement[] {
        if (this.isOpfNode && tag === '*') {
          opfWildcardCalls += 1;
        }
        const out: TreeElement[] = [];
        const stack: TreeElement[] = [...this.children].reverse();
        while (stack.length > 0) {
          const cur = stack.pop()!;
          if (tag === '*' || cur._localName === tag) out.push(cur);
          for (let i = cur.children.length - 1; i >= 0; i -= 1) {
            stack.push(cur.children[i]!);
          }
        }
        return out;
      }
    }

    const parseTagAttrs = (attrText: string): Record<string, string> => {
      const attrs: Record<string, string> = {};
      for (const m of attrText.matchAll(/([A-Za-z_][\w:.-]*)\s*=\s*"([^"]*)"/g)) {
        attrs[m[1]!] = m[2]!;
      }
      return attrs;
    };

    const parseXmlTree = (xml: string, isOpfNode: boolean): TreeElement | null => {
      const tagRegex = /<(\/?)([A-Za-z_][\w:.-]*)([^>]*?)(\/?)>/g;
      const stack: TreeElement[] = [];
      let root: TreeElement | null = null;
      let match: RegExpExecArray | null;
      while ((match = tagRegex.exec(xml)) !== null) {
        const isClosing = match[1] === '/';
        const fullName = match[2]!;
        const attrText = match[3] ?? '';
        const isSelfClosing = match[4] === '/';
        if (isClosing) {
          stack.pop();
          continue;
        }
        const colonIdx = fullName.indexOf(':');
        const localName = colonIdx >= 0 ? fullName.slice(colonIdx + 1) : fullName;
        const el = new TreeElement(localName, parseTagAttrs(attrText), isOpfNode);
        if (isOpfNode) {
          totalOpfElements += 1;
        }
        if (stack.length === 0) {
          root = el;
        } else {
          stack[stack.length - 1]!.children.push(el);
        }
        if (!isSelfClosing) {
          stack.push(el);
        }
      }
      return root;
    };

    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(xml: string): {
          documentElement: TreeElement | null;
          getElementsByTagName: (tag: string) => TreeElement[];
        } {
          const isOpf = xml.includes('<package');
          if (isOpf && returnNullRoot) {
            return {
              documentElement: null,
              getElementsByTagName: (tag: string) => {
                if (tag === '*') opfWildcardCalls += 1;
                return [];
              },
            };
          }
          const root = parseXmlTree(xml, isOpf);
          return {
            documentElement: root,
            getElementsByTagName: (tag: string) => {
              if (isOpf && tag === '*') opfWildcardCalls += 1;
              if (root === null) return [];
              const out: TreeElement[] = [];
              if (tag === '*' || root._localName === tag) out.push(root);
              out.push(...root.getElementsByTagName(tag));
              return out;
            },
          };
        }
      },
    );

    try {
      // Nested <manifest> fixture must be visited strictly once per element with zero '*' scans
      opfElementVisits = 0;
      opfWildcardCalls = 0;
      totalOpfElements = 0;
      const domNestedRes = await validateEpubArchive(nestedEpub);
      expect(domNestedRes.ok).toBe(true);
      expect(domNestedRes.violations).toEqual([]);
      expect(opfWildcardCalls).toBe(0);
      expect(totalOpfElements).toBeGreaterThan(4_200);
      expect(opfElementVisits).toBe(totalOpfElements);

      // Early abort when maxManifestItems is exceeded
      const manyManifestItemsOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <manifest>
    ${Array.from({ length: 200 }, (_, i) => `<item id="i${i}" href="c${i}.xhtml" media-type="application/xhtml+xml"/>`).join('\n    ')}
    ${'<x/>'.repeat(500)}
  </manifest>
  <spine><itemref idref="i0"/></spine>
</package>`;
      const manifestAbortEntries = new Map<string, Uint8Array>([
        [
          'META-INF/container.xml',
          new TextEncoder().encode(
            '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
          ),
        ],
        ['OEBPS/content.opf', new TextEncoder().encode(manyManifestItemsOpf)],
      ]);
      opfElementVisits = 0;
      opfWildcardCalls = 0;
      totalOpfElements = 0;
      const manifestAbortViolations = validateEpubXmlReferences(manifestAbortEntries, { maxManifestItems: 10 });
      expect(manifestAbortViolations.some((v) => v.code === 'MAX_MANIFEST_ITEMS_EXCEEDED')).toBe(true);
      expect(opfWildcardCalls).toBe(0);
      expect(opfElementVisits).toBeLessThan(25);

      // Early abort when maxSpineItems is exceeded
      const manySpineItemsOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <manifest>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    ${Array.from({ length: 200 }, () => '<itemref idref="ch1"/>').join('\n    ')}
    ${'<x/>'.repeat(500)}
  </spine>
</package>`;
      const spineAbortEntries = new Map<string, Uint8Array>([
        ['META-INF/container.xml', manifestAbortEntries.get('META-INF/container.xml')!],
        ['OEBPS/content.opf', new TextEncoder().encode(manySpineItemsOpf)],
      ]);
      opfElementVisits = 0;
      opfWildcardCalls = 0;
      totalOpfElements = 0;
      const spineAbortViolations = validateEpubXmlReferences(spineAbortEntries, { maxSpineItems: 10 });
      expect(spineAbortViolations.some((v) => v.code === 'MAX_SPINE_ITEMS_EXCEEDED')).toBe(true);
      expect(opfWildcardCalls).toBe(0);
      expect(opfElementVisits).toBeLessThan(25);

      // Null documentElement is handled cleanly without throwing
      returnNullRoot = true;
      opfElementVisits = 0;
      opfWildcardCalls = 0;
      const nullRootViolations = validateEpubXmlReferences(spineAbortEntries);
      expect(nullRootViolations).toEqual([]);
      expect(opfWildcardCalls).toBe(0);
      expect(opfElementVisits).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('short-circuits before inflating any entry on header violations and declared total uncompressed size overrides', async () => {
    const OriginalDecompressionStream = globalThis.DecompressionStream;
    let decompressionCalls = 0;
    vi.stubGlobal(
      'DecompressionStream',
      class CountingDecompressionStream extends OriginalDecompressionStream {
        constructor(format: CompressionFormat) {
          super(format);
          decompressionCalls += 1;
        }
      },
    );

    try {
      // 1. Path traversal paired with multi-megabyte valid DEFLATE payloads must inflate 0 bytes
      decompressionCalls = 0;
      const traversalRes = await validateEpubArchive(createPathTraversalWithLargePayloadsEpub());
      expect(traversalRes.ok).toBe(false);
      expect(traversalRes.entries).toBeUndefined();
      expect(traversalRes.violations.some((v) => v.code === 'PATH_TRAVERSAL')).toBe(true);
      expect(traversalRes.summary.uncompressedBytes).toBe(0);
      expect(decompressionCalls).toBe(0);

      // 2. Duplicate normalized entry paired with large DEFLATE payloads must inflate 0 bytes
      const largePayload = Buffer.alloc(512 * 1024);
      let state = 0x51a7c0de;
      for (let i = 0; i < largePayload.length; i += 64) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        largePayload[i] = state & 0xff;
        largePayload[i + 1] = (state >>> 8) & 0xff;
        largePayload[i + 2] = (state >>> 16) & 0xff;
        largePayload[i + 3] = (state >>> 24) & 0xff;
      }
      const duplicateWithLargePayload = buildZipBuffer([
        { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
        { name: 'OEBPS/dup.txt', data: 'first', method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/./dup.txt', data: 'second', method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/large-0.bin', data: largePayload, method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/large-1.bin', data: largePayload, method: ZIP_METHOD_DEFLATE },
      ]);
      decompressionCalls = 0;
      const duplicateRes = await validateEpubArchive(duplicateWithLargePayload);
      expect(duplicateRes.ok).toBe(false);
      expect(duplicateRes.entries).toBeUndefined();
      expect(duplicateRes.violations.some((v) => v.code === 'DUPLICATE_ENTRY')).toBe(true);
      expect(duplicateRes.summary.uncompressedBytes).toBe(0);
      expect(decompressionCalls).toBe(0);

      // 3. Declared total uncompressed size exceeding maxUncompressedBytes must fail before inflation
      const multiEntryDeclaredOverLimit = buildZipBuffer([
        { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
        { name: 'OEBPS/chunk-0.bin', data: largePayload, method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/chunk-1.bin', data: largePayload, method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/chunk-2.bin', data: largePayload, method: ZIP_METHOD_DEFLATE },
      ]);
      decompressionCalls = 0;
      const declaredTotalRes = await validateEpubArchive(multiEntryDeclaredOverLimit, {
        maxUncompressedBytes: 1024 * 1024,
      });
      expect(declaredTotalRes.ok).toBe(false);
      expect(declaredTotalRes.entries).toBeUndefined();
      expect(declaredTotalRes.violations).toHaveLength(1);
      expect(declaredTotalRes.violations[0]?.code).toBe('MAX_UNCOMPRESSED_BYTES_EXCEEDED');
      expect(declaredTotalRes.summary.uncompressedBytes).toBe(0);
      expect(decompressionCalls).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('aborts inflation early and skips later batches on UNSUPPORTED_COMPRESSION_METHOD, CRC32_MISMATCH, and corrupt DEFLATE MALFORMED_ARCHIVE', async () => {
    const OriginalDecompressionStream = globalThis.DecompressionStream;
    let decompressionCalls = 0;
    vi.stubGlobal(
      'DecompressionStream',
      class CountingDecompressionStream extends OriginalDecompressionStream {
        constructor(format: CompressionFormat) {
          super(format);
          decompressionCalls += 1;
        }
      },
    );

    const laterBatchPayload = Buffer.alloc(128 * 1024);
    let state = 0x2468ace1;
    for (let i = 0; i < laterBatchPayload.length; i += 64) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      laterBatchPayload[i] = state & 0xff;
      laterBatchPayload[i + 1] = (state >>> 8) & 0xff;
      laterBatchPayload[i + 2] = (state >>> 16) & 0xff;
      laterBatchPayload[i + 3] = (state >>> 24) & 0xff;
    }

    // Fill the remainder of batch 1 (INFLATE_BATCH_SIZE = 8) with tiny STORE entries so
    // the large DEFLATE entries land strictly in batch 2+.
    const fillerBatch1Entries = Array.from({ length: 7 }, (_, i) => ({
      name: `OEBPS/pad-${i}.txt`,
      data: 'ok',
      method: ZIP_METHOD_STORE as typeof ZIP_METHOD_STORE,
    }));
    const laterBatchEntries = Array.from({ length: 4 }, (_, i) => ({
      name: `OEBPS/later-batch-${i}.bin`,
      data: laterBatchPayload,
      method: ZIP_METHOD_DEFLATE as typeof ZIP_METHOD_DEFLATE,
    }));

    try {
      // 1. UNSUPPORTED_COMPRESSION_METHOD in batch 1 skips remaining batch entries and all later batches
      const unsupportedMethodZip = buildZipBuffer([
        {
          name: 'OEBPS/bzip2.bin',
          data: 'unsupported-payload',
          method: 12 as unknown as typeof ZIP_METHOD_STORE,
        },
        ...fillerBatch1Entries,
        ...laterBatchEntries,
      ]);
      decompressionCalls = 0;
      const unsupportedRes = await validateEpubArchive(unsupportedMethodZip);
      expect(unsupportedRes.ok).toBe(false);
      expect(unsupportedRes.entries).toBeUndefined();
      expect(unsupportedRes.violations).toHaveLength(1);
      expect(unsupportedRes.violations[0]?.code).toBe('UNSUPPORTED_COMPRESSION_METHOD');
      expect(unsupportedRes.summary.uncompressedBytes).toBe(0);
      expect(decompressionCalls).toBe(0);

      // 2. CRC32_MISMATCH in batch 1 aborts immediately and skips later batches
      const badCrcPayload = 'corrupted-crc-entry';
      const badCrcZip = buildZipBuffer([
        {
          name: 'OEBPS/bad-crc.txt',
          data: badCrcPayload,
          method: ZIP_METHOD_STORE,
          crc32Override: 0xdeadbeef,
        },
        ...fillerBatch1Entries,
        ...laterBatchEntries,
      ]);
      decompressionCalls = 0;
      const badCrcRes = await validateEpubArchive(badCrcZip);
      expect(badCrcRes.ok).toBe(false);
      expect(badCrcRes.entries).toBeUndefined();
      expect(badCrcRes.violations).toHaveLength(1);
      expect(badCrcRes.violations[0]?.code).toBe('CRC32_MISMATCH');
      expect(badCrcRes.summary.uncompressedBytes).toBe(badCrcPayload.length);
      expect(decompressionCalls).toBe(0);

      // 3. Corrupt DEFLATE stream (MALFORMED_ARCHIVE) in batch 1 aborts immediately and skips later batches
      const corruptEntryName = 'OEBPS/corrupt.bin';
      const corruptDeflateZip = Buffer.from(
        buildZipBuffer([
          {
            name: corruptEntryName,
            data: 'corrupt-deflate-stream-payload-0123456789',
            method: ZIP_METHOD_DEFLATE,
          },
          ...fillerBatch1Entries,
          ...laterBatchEntries,
        ]),
      );
      // Overwrite the first entry's compressed payload right after its 30-byte local header + filename
      // with invalid DEFLATE block header bits (0xff -> BTYPE=11 reserved/invalid).
      const payloadOffset = 30 + Buffer.byteLength(corruptEntryName, 'utf8');
      corruptDeflateZip[payloadOffset] = 0xff;
      corruptDeflateZip[payloadOffset + 1] = 0xff;
      corruptDeflateZip[payloadOffset + 2] = 0xff;
      corruptDeflateZip[payloadOffset + 3] = 0xff;

      decompressionCalls = 0;
      const corruptRes = await validateEpubArchive(corruptDeflateZip);
      expect(corruptRes.ok).toBe(false);
      expect(corruptRes.entries).toBeUndefined();
      expect(corruptRes.violations).toHaveLength(1);
      expect(corruptRes.violations[0]?.code).toBe('MALFORMED_ARCHIVE');
      expect(corruptRes.summary.uncompressedBytes).toBe(0);
      // Only the single corrupt DEFLATE entry in batch 1 invokes DecompressionStream; batch 2 is skipped
      expect(decompressionCalls).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
