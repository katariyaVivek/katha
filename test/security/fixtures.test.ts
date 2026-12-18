import { describe, expect, it } from 'vitest';
import { scanEpubContentForThreats, validateZipArchive } from './contract';
import {
  ADVERSARIAL_FIXTURES,
  createAbsolutePathEpub,
  createBackslashTraversalEpub,
  createDuplicateEntryEpub,
  createExcessiveEntriesEpub,
  createForgedSizeEpub,
  createInlineScriptEpub,
  createJavascriptLinkEpub,
  createPathTraversalEpub,
  createRemoteResourceEpub,
  createValidEpub,
  createZipBombEpub,
} from './fixtures';
import { inflateZipEntryBounded, parseZipEntries } from './zip-builder';

function readEntryText(epub: Buffer, entryName: string): string {
  const parsed = parseZipEntries(epub);
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) {
    throw new Error(parsed.reason);
  }
  const entry = parsed.entries.find((item) => item.name === entryName);
  expect(entry).toBeDefined();
  if (!entry) {
    throw new Error(`Missing expected entry ${entryName}`);
  }
  const inflated = inflateZipEntryBounded(entry, 1024 * 1024);
  expect(inflated.ok).toBe(true);
  if (!inflated.ok) {
    throw new Error(inflated.reason);
  }
  return inflated.data.toString('utf8');
}

describe('offline adversarial EPUB fixture generator', () => {
  it('generates a valid minimal EPUB 3 baseline with zero security violations', () => {
    const epub = createValidEpub();
    const archiveCheck = validateZipArchive(epub);
    expect(archiveCheck.ok).toBe(true);
    expect(archiveCheck.violations).toEqual([]);
    expect(archiveCheck.summary.entryCount).toBe(5);

    expect(readEntryText(epub, 'mimetype')).toBe('application/epub+zip');
    expect(readEntryText(epub, 'META-INF/container.xml')).toContain('OEBPS/content.opf');

    const chapter = readEntryText(epub, 'OEBPS/chapter1.xhtml');
    expect(scanEpubContentForThreats(chapter)).toEqual([]);
  });

  it('produces byte-for-byte deterministic buffers across repeated builds', () => {
    expect(createValidEpub().equals(createValidEpub())).toBe(true);

    for (const fixture of ADVERSARIAL_FIXTURES) {
      const first = fixture.build();
      const second = fixture.build();
      expect(first.equals(second), `fixture "${fixture.id}" should be deterministic`).toBe(true);
    }
  });

  it('builds structurally valid content-threat EPUBs with detectable SEC-01/SEC-02 payloads', () => {
    const inlineScriptEpub = createInlineScriptEpub();
    expect(validateZipArchive(inlineScriptEpub).ok).toBe(true);
    const scriptThreats = scanEpubContentForThreats(readEntryText(inlineScriptEpub, 'OEBPS/chapter1.xhtml'));
    expect(scriptThreats.some((t) => t.kind === 'INLINE_SCRIPT')).toBe(true);
    expect(scriptThreats.some((t) => t.kind === 'EVENT_HANDLER')).toBe(true);

    const jsLinkEpub = createJavascriptLinkEpub();
    expect(validateZipArchive(jsLinkEpub).ok).toBe(true);
    const jsLinkThreats = scanEpubContentForThreats(readEntryText(jsLinkEpub, 'OEBPS/chapter1.xhtml'));
    expect(jsLinkThreats.some((t) => t.kind === 'JAVASCRIPT_URI')).toBe(true);

    const remoteEpub = createRemoteResourceEpub();
    expect(validateZipArchive(remoteEpub).ok).toBe(true);
    const remoteThreats = scanEpubContentForThreats(readEntryText(remoteEpub, 'OEBPS/chapter1.xhtml'));
    expect(remoteThreats.filter((t) => t.kind === 'REMOTE_RESOURCE').length).toBeGreaterThanOrEqual(4);
  });

  it('rejects path-traversal, absolute-path, backslash, and duplicate-entry archives (SEC-04)', () => {
    const traversal = validateZipArchive(createPathTraversalEpub());
    expect(traversal.ok).toBe(false);
    expect(traversal.violations.some((v) => v.code === 'PATH_TRAVERSAL')).toBe(true);

    const absolute = validateZipArchive(createAbsolutePathEpub());
    expect(absolute.ok).toBe(false);
    expect(absolute.violations.some((v) => v.code === 'ABSOLUTE_PATH')).toBe(true);

    const backslash = validateZipArchive(createBackslashTraversalEpub());
    expect(backslash.ok).toBe(false);
    expect(backslash.violations.some((v) => v.code === 'PATH_TRAVERSAL')).toBe(true);

    const duplicate = validateZipArchive(createDuplicateEntryEpub());
    expect(duplicate.ok).toBe(false);
    expect(duplicate.violations.some((v) => v.code === 'DUPLICATE_ENTRY')).toBe(true);
  });

  it('rejects zip-bomb, forged-size, and excessive-entry archives (SEC-03)', () => {
    const zipBomb = validateZipArchive(createZipBombEpub());
    expect(zipBomb.ok).toBe(false);
    expect(zipBomb.violations.some((v) => v.code === 'MAX_COMPRESSION_RATIO_EXCEEDED')).toBe(true);

    const forged = validateZipArchive(createForgedSizeEpub());
    expect(forged.ok).toBe(false);
    expect(forged.violations.some((v) => v.code === 'FORGED_UNCOMPRESSED_SIZE')).toBe(true);

    const excessive = validateZipArchive(createExcessiveEntriesEpub());
    expect(excessive.ok).toBe(false);
    expect(excessive.violations.some((v) => v.code === 'MAX_ENTRY_COUNT_EXCEEDED')).toBe(true);
  });

  it('matches catalog expectations for every adversarial fixture', () => {
    for (const fixture of ADVERSARIAL_FIXTURES) {
      const result = validateZipArchive(fixture.build());
      expect(result.ok, `catalog expectation mismatch for "${fixture.id}"`).toBe(fixture.expectArchiveValid);
    }
  });
});
