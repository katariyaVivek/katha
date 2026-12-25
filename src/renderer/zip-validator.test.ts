import { describe, expect, it } from 'vitest';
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
  createExternalOpfUriEpub,
  createForgedSizeEpub,
  createLocalHeaderMismatchEpub,
  createMultiEntryForgedSizeEpub,
  createMultipleEocdEpub,
  createNumericXmlEntityTraversalEpub,
  createOpfManifestTraversalEpub,
  createOverlappingRangeEpub,
  createPathTraversalEpub,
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
import { EPUB_ARCHIVE_LIMITS, validateEpubArchive } from './zip-validator';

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
        method: ZIP_METHOD_DEFLATE,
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
});
