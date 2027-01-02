import { describe, expect, it } from 'vitest';
import { scanEpubContentForThreats, validateZipArchive } from './contract';
import {
  ADVERSARIAL_FIXTURES,
  createAbsolutePathEpub,
  createActiveSvgEpub,
  createBackslashTraversalEpub,
  createBackslashUrlMarkerAttributionsrcEpub,
  createContainerPathTraversalEpub,
  createCorruptedCrc32Epub,
  createCssDynamicUrlFunctionsEpub,
  createCssEscapedHyphenImageSetEpub,
  createCssQuoteDesyncBypassEpub,
  createCssUnquotedUrlBadTokenBypassEpub,
  createCssUrlRedosEpub,
  createCyclicOpfRefinesEpub,
  createDeeplyNestedChapterXhtmlEpub,
  createDeeplyNestedNavAnchorEpub,
  createDuplicateEntryEpub,
  createEncodedXmlStylesheetPiEpub,
  createExcessiveEntriesEpub,
  createExecutableDataUriEpub,
  createForeignContentCommentMxssEpub,
  createForgedSizeEpub,
  createIframeSrcdocEpub,
  createInlineScriptEpub,
  createJavascriptLinkEpub,
  createLargeManifestHrefLookupEpub,
  createLoaderSrcsetXmlPiRedosEpub,
  createLocalHeaderMismatchEpub,
  createMalformedOpfPrefixEpub,
  createNestedOpfManifestEpub,
  createOpfManifestTraversalEpub,
  createOpfRefinesDagEpub,
  createOversizedSmilFragmentEpub,
  createPathTraversalEpub,
  createPathTraversalWithLargePayloadsEpub,
  createRemoteResourceEpub,
  createRemoteSrcsetEpub,
  createSpoofedDataKathaAttrsEpub,
  createSvgDataUriRedosEpub,
  createUnquotedAttributeThreatEpub,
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

    const dataUriEpub = createExecutableDataUriEpub();
    expect(validateZipArchive(dataUriEpub).ok).toBe(true);
    const dataUriThreats = scanEpubContentForThreats(readEntryText(dataUriEpub, 'OEBPS/chapter1.xhtml'));
    expect(dataUriThreats.filter((t) => t.kind === 'EXECUTABLE_DATA_URI').length).toBeGreaterThanOrEqual(2);

    const unquotedEpub = createUnquotedAttributeThreatEpub();
    expect(validateZipArchive(unquotedEpub).ok).toBe(true);
    const unquotedThreats = scanEpubContentForThreats(readEntryText(unquotedEpub, 'OEBPS/chapter1.xhtml'));
    expect(unquotedThreats.some((t) => t.kind === 'JAVASCRIPT_URI')).toBe(true);
    expect(unquotedThreats.some((t) => t.kind === 'REMOTE_RESOURCE')).toBe(true);

    const iframeEpub = createIframeSrcdocEpub();
    expect(validateZipArchive(iframeEpub).ok).toBe(true);
    const iframeThreats = scanEpubContentForThreats(readEntryText(iframeEpub, 'OEBPS/chapter1.xhtml'));
    expect(iframeThreats.filter((t) => t.kind === 'ACTIVE_EMBED').length).toBeGreaterThanOrEqual(3);

    const srcsetEpub = createRemoteSrcsetEpub();
    expect(validateZipArchive(srcsetEpub).ok).toBe(true);
    const srcsetThreats = scanEpubContentForThreats(readEntryText(srcsetEpub, 'OEBPS/chapter1.xhtml'));
    expect(srcsetThreats.filter((t) => t.kind === 'REMOTE_RESOURCE').length).toBeGreaterThanOrEqual(2);

    const svgEpub = createActiveSvgEpub();
    expect(validateZipArchive(svgEpub).ok).toBe(true);
    const svgThreats = scanEpubContentForThreats(readEntryText(svgEpub, 'OEBPS/chapter1.xhtml'));
    expect(svgThreats.filter((t) => t.kind === 'SVG_ACTIVE_ELEMENT').length).toBeGreaterThanOrEqual(5);

    const hardenedVectorsEpub = createBackslashUrlMarkerAttributionsrcEpub();
    expect(validateZipArchive(hardenedVectorsEpub).ok).toBe(true);
    const hardenedChapter = readEntryText(hardenedVectorsEpub, 'OEBPS/chapter1.xhtml');
    expect(hardenedChapter).toContain('href="\\\\evil.example/escape"');
    expect(hardenedChapter).toContain('href="/\\evil.example/escape1"');
    expect(hardenedChapter).toContain('href="\\/evil.example/escape2"');
    expect(hardenedChapter).toContain('marker="url(https://evil.example/marker.svg#m)"');
    expect(hardenedChapter).toContain('attributionsrc="https://evil.example/attr-link"');
    expect(hardenedChapter).toContain('attributionsrc=""');

    const escapedHyphenCssEpub = createCssEscapedHyphenImageSetEpub();
    expect(validateZipArchive(escapedHyphenCssEpub).ok).toBe(true);
    const escapedHyphenChapter = readEntryText(escapedHyphenCssEpub, 'OEBPS/chapter1.xhtml');
    expect(escapedHyphenChapter).toContain('image\\-set("https://evil.example/escaped-imgset.png" 1x)');
    expect(escapedHyphenChapter).toContain('\\-webkit\\-image\\-set(\'https://evil.example/escaped-webkit.png\' 1x)');
    expect(escapedHyphenChapter).toContain('image\\-set("data:image/svg+xml,');
    expect(escapedHyphenChapter).toContain('.w-1\\/2 { width: 50%; }');

    const quoteDesyncCssEpub = createCssQuoteDesyncBypassEpub();
    expect(validateZipArchive(quoteDesyncCssEpub).ok).toBe(true);
    const quoteDesyncChapter = readEntryText(quoteDesyncCssEpub, 'OEBPS/chapter1.xhtml');
    expect(quoteDesyncChapter).toContain("content: 'url('; ");
    expect(quoteDesyncChapter).toContain('url("https://evil.example/quote-desync-quoted.png")');
    expect(quoteDesyncChapter).toContain('url(https://evil.example/quote-desync-unquoted.png)');
    expect(quoteDesyncChapter).toContain('url("https://evil.example/quote-desync-font.woff2")');
    expect(quoteDesyncChapter).toContain('url("data:image/svg+xml;base64,');
    expect(quoteDesyncChapter).toContain('content: "src(";');
    expect(quoteDesyncChapter).toContain("image-set('https://evil.example/quote-desync-imgset.png' 1x)");

    const unquotedBadUrlEpub = createCssUnquotedUrlBadTokenBypassEpub();
    expect(validateZipArchive(unquotedBadUrlEpub).ok).toBe(true);
    const unquotedBadUrlChapter = readEntryText(unquotedBadUrlEpub, 'OEBPS/chapter1.xhtml');
    expect(unquotedBadUrlChapter).toContain("url(a'); background-image: url(https://evil.example/unq-badurl-1.png)");
    expect(unquotedBadUrlChapter).toContain('\\75\\72\\6c(a\')');
    expect(unquotedBadUrlChapter).toContain('https://evil.example/unq-badurl-inline.png');
    expect(unquotedBadUrlChapter).toContain('https://evil.example/unq-badurl-svg.svg#g');

    const encodedXmlStylesheetPiEpub = createEncodedXmlStylesheetPiEpub();
    expect(validateZipArchive(encodedXmlStylesheetPiEpub).ok).toBe(true);
    const encodedPiChapter = readEntryText(encodedXmlStylesheetPiEpub, 'OEBPS/chapter1.xhtml');
    expect(encodedPiChapter).toContain('<?xml-stylesheet type="text/css" href="&#104;ttps://evil.example/pi-dec-https.css"?>');
    expect(encodedPiChapter).toContain('<?xml-stylesheet type="text/css" href="&#x68;ttp://evil.example/pi-hex-http.css"?>');
    expect(encodedPiChapter).toContain('<?xml-stylesheet type="text/css" href="&#47;&#47;evil.example/pi-dec-proto-rel.css"?>');
    expect(encodedPiChapter).toContain('<?xml-stylesheet type="text/css" href="&#x5c;&#x5c;evil.example/pi-hex-backslash.css"?>');
    expect(encodedPiChapter).toContain('<?xml-stylesheet type="text/css" href="https&#58;//evil.example/pi-dec-colon.css"?>');
    expect(encodedPiChapter).toContain('<?xml-stylesheet type="text/css" href="ht&#x09;tps://evil.example/pi-hex-tab.css"?>');

    const spoofedKathaAttrsEpub = createSpoofedDataKathaAttrsEpub();
    expect(validateZipArchive(spoofedKathaAttrsEpub).ok).toBe(true);
    const spoofedKathaChapter = readEntryText(spoofedKathaAttrsEpub, 'OEBPS/chapter1.xhtml');
    expect(spoofedKathaChapter).toContain('data-katha-reader-styles="true"');
    expect(spoofedKathaChapter).toContain('data-katha-character-name="true"');
    expect(spoofedKathaChapter).toContain('data-katha-character-id="spoofed-char"');
    expect(spoofedKathaChapter).toContain('data-katha-aria-details-bound="true"');
    expect(spoofedKathaChapter).toContain('data-katha-hash-focus-bound="true"');
    expect(spoofedKathaChapter).toContain('data-katha-read-aloud="true"');
    expect(spoofedKathaChapter).toContain('data-katha-read-aloud-word="true"');

    const foreignCommentMxssEpub = createForeignContentCommentMxssEpub();
    expect(validateZipArchive(foreignCommentMxssEpub).ok).toBe(true);
    expect(foreignCommentMxssEpub.equals(createForeignContentCommentMxssEpub())).toBe(true);
    const foreignCommentOpf = readEntryText(foreignCommentMxssEpub, 'OEBPS/content.opf');
    expect(foreignCommentOpf).toContain('media-type="text/html; charset=utf-8"');
    const foreignCommentChapter = readEntryText(foreignCommentMxssEpub, 'OEBPS/chapter1.html');
    expect(foreignCommentChapter).toContain('<form><math><mtext></form><form><mglyph><svg><mtext><title><!--</title>');
    expect(foreignCommentChapter).toContain('http-equiv="refresh"');
    expect(foreignCommentChapter).toContain('onerror="window.__kathaOnError = true"');

    const dynamicCssUrlEpub = createCssDynamicUrlFunctionsEpub();
    expect(validateZipArchive(dynamicCssUrlEpub).ok).toBe(true);
    const dynamicCssChapter = readEntryText(dynamicCssUrlEpub, 'OEBPS/chapter1.xhtml');
    expect(dynamicCssChapter).toContain('--u-remote: "https://evil.example/var-tracker.png"');
    expect(dynamicCssChapter).toContain('--u-svg: "data:image/svg+xml;base64,');
    expect(dynamicCssChapter).toContain('image-set(var(--u-remote) 1x)');
    expect(dynamicCssChapter).toContain('-webkit-image-set(VAR(--u-svg) 1x)');
    expect(dynamicCssChapter).toContain('src(var(--u-remote))');
    expect(dynamicCssChapter).toContain('image(var(--u-svg))');
    expect(dynamicCssChapter).toContain('env(safe-area-inset-top,');
    expect(dynamicCssChapter).toContain('src(attr(data-bg url))');
    expect(dynamicCssChapter).toContain('image-set(\\76\\61\\72(--u-remote) 1x)');
    expect(dynamicCssChapter).toContain('image-set(var(--u-remote) 1x, url("images/safe.png") 2x)');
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

    const containerTraversal = validateZipArchive(createContainerPathTraversalEpub());
    expect(containerTraversal.ok).toBe(false);
    expect(containerTraversal.violations.some((v) => v.code === 'PATH_TRAVERSAL')).toBe(true);

    const opfTraversal = validateZipArchive(createOpfManifestTraversalEpub());
    expect(opfTraversal.ok).toBe(false);
    expect(opfTraversal.violations.some((v) => v.code === 'PATH_TRAVERSAL')).toBe(true);
  });

  it('rejects zip-bomb, forged-size, excessive-entry, header-mismatch, and corrupted-CRC32 archives (SEC-03)', () => {
    const zipBomb = validateZipArchive(createZipBombEpub());
    expect(zipBomb.ok).toBe(false);
    expect(zipBomb.violations.some((v) => v.code === 'MAX_COMPRESSION_RATIO_EXCEEDED')).toBe(true);

    const forged = validateZipArchive(createForgedSizeEpub());
    expect(forged.ok).toBe(false);
    expect(forged.violations.some((v) => v.code === 'FORGED_UNCOMPRESSED_SIZE')).toBe(true);

    const excessive = validateZipArchive(createExcessiveEntriesEpub());
    expect(excessive.ok).toBe(false);
    expect(excessive.violations.some((v) => v.code === 'MAX_ENTRY_COUNT_EXCEEDED')).toBe(true);

    const headerMismatch = validateZipArchive(createLocalHeaderMismatchEpub());
    expect(headerMismatch.ok).toBe(false);
    expect(headerMismatch.violations.some((v) => v.code === 'MALFORMED_ARCHIVE')).toBe(true);

    const corruptedCrc = validateZipArchive(createCorruptedCrc32Epub());
    expect(corruptedCrc.ok).toBe(false);
    expect(corruptedCrc.violations.some((v) => v.code === 'CRC32_MISMATCH')).toBe(true);
  });

  it('builds structurally valid SEC-03 OPF metadata DoS fixtures', () => {
    const cyclicEpub = createCyclicOpfRefinesEpub();
    expect(validateZipArchive(cyclicEpub).ok).toBe(true);
    const cyclicOpf = readEntryText(cyclicEpub, 'OEBPS/content.opf');
    expect(cyclicOpf).toContain('refines="#self-ref"');
    expect(cyclicOpf).toContain('refines="#cycle-a"');
    expect(cyclicOpf).toContain('refines="#cycle-b"');

    const dagEpub = createOpfRefinesDagEpub();
    expect(validateZipArchive(dagEpub).ok).toBe(true);
    const dagOpf = readEntryText(dagEpub, 'OEBPS/content.opf');
    expect(dagOpf).toContain('id="dag-0"');
    expect(dagOpf).toContain('id="dag-18"');

    const prefixEpub = createMalformedOpfPrefixEpub();
    expect(validateZipArchive(prefixEpub).ok).toBe(true);
    const prefixOpf = readEntryText(prefixEpub, 'OEBPS/content.opf');
    expect(prefixOpf).toContain('prefix="a: a: a: ');

    const smilFragmentEpub = createOversizedSmilFragmentEpub();
    expect(validateZipArchive(smilFragmentEpub).ok).toBe(true);
    const smilXml = readEntryText(smilFragmentEpub, 'OEBPS/chapter1.smil');
    expect(smilXml).toContain('<text src="chapter1.xhtml#frag-');
    expect(smilXml.length).toBeGreaterThan(64 * 1024);

    const cssUrlRedosEpub = createCssUrlRedosEpub();
    expect(validateZipArchive(cssUrlRedosEpub).ok).toBe(true);
    expect(cssUrlRedosEpub.equals(createCssUrlRedosEpub())).toBe(true);
    const cssRedosChapter = readEntryText(cssUrlRedosEpub, 'OEBPS/chapter1.xhtml');
    const cssRedosStylesheet = readEntryText(cssUrlRedosEpub, 'OEBPS/styles.css');
    expect(cssRedosChapter).toContain(`url(${' '.repeat(1_200)}`);
    expect(cssRedosChapter).toContain(' url(  '.repeat(10));
    expect(cssRedosStylesheet).toContain(`url(${' '.repeat(1_200)}`);
    expect(cssRedosStylesheet).toContain(' url(  '.repeat(10));

    const nestedManifestEpub = createNestedOpfManifestEpub();
    expect(validateZipArchive(nestedManifestEpub).ok).toBe(true);
    expect(nestedManifestEpub.equals(createNestedOpfManifestEpub())).toBe(true);
    const nestedManifestOpf = readEntryText(nestedManifestEpub, 'OEBPS/content.opf');
    expect(nestedManifestOpf).toContain('<manifest>'.repeat(200));
    expect(nestedManifestOpf).toContain('<x/>'.repeat(100));

    const largeManifestEpub = createLargeManifestHrefLookupEpub();
    expect(validateZipArchive(largeManifestEpub).ok).toBe(true);
    expect(largeManifestEpub.equals(createLargeManifestHrefLookupEpub())).toBe(true);
    const largeManifestOpf = readEntryText(largeManifestEpub, 'OEBPS/content.opf');
    expect(largeManifestOpf).toContain('id="a0" href="assets/item-0.png"');
    expect(largeManifestOpf).toContain('id="a3999" href="assets/item-3999.png"');
    const largeManifestChapter = readEntryText(largeManifestEpub, 'OEBPS/chapter1.xhtml');
    expect(largeManifestChapter).toContain('src="assets/item-3999.png"');
    expect(largeManifestChapter).toContain('src="assets/missing-0.png"');

    const svgDataUriRedosEpub = createSvgDataUriRedosEpub();
    expect(validateZipArchive(svgDataUriRedosEpub).ok).toBe(true);
    expect(svgDataUriRedosEpub.equals(createSvgDataUriRedosEpub())).toBe(true);
    const svgRedosChapter = readEntryText(svgDataUriRedosEpub, 'OEBPS/chapter1.xhtml');
    expect(svgRedosChapter).toContain(`data:image/svg+xml${';'.repeat(100)}`);
    expect(svgRedosChapter).toContain(`data:image/svg+xml${'; '.repeat(100)}`);

    const loaderRedosEpub = createLoaderSrcsetXmlPiRedosEpub();
    expect(validateZipArchive(loaderRedosEpub).ok).toBe(true);
    expect(loaderRedosEpub.equals(createLoaderSrcsetXmlPiRedosEpub())).toBe(true);
    const loaderRedosChapter = readEntryText(loaderRedosEpub, 'OEBPS/chapter1.xhtml');
    expect(loaderRedosChapter).toContain(`<?xml-stylesheet ${' '.repeat(100)}`);
    expect(loaderRedosChapter).toContain('data-href="styles.css"?>');
    expect(loaderRedosChapter).toContain(`srcset="${'a  '.repeat(10)}`);

    const traversalLargeEpub = createPathTraversalWithLargePayloadsEpub();
    expect(traversalLargeEpub.equals(createPathTraversalWithLargePayloadsEpub())).toBe(true);
    const traversalLargeResult = validateZipArchive(traversalLargeEpub);
    expect(traversalLargeResult.ok).toBe(false);
    expect(traversalLargeResult.violations.some((v) => v.code === 'PATH_TRAVERSAL')).toBe(true);

    const deepChapterEpub = createDeeplyNestedChapterXhtmlEpub();
    expect(validateZipArchive(deepChapterEpub).ok).toBe(true);
    expect(deepChapterEpub.equals(createDeeplyNestedChapterXhtmlEpub())).toBe(true);
    const deepChapterXhtml = readEntryText(deepChapterEpub, 'OEBPS/chapter1.xhtml');
    expect(deepChapterXhtml).toContain('<div>'.repeat(1_000));
    expect(deepChapterXhtml).toContain('Deep leaf text');

    const deepNavEpub = createDeeplyNestedNavAnchorEpub();
    expect(validateZipArchive(deepNavEpub).ok).toBe(true);
    expect(deepNavEpub.equals(createDeeplyNestedNavAnchorEpub())).toBe(true);
    const deepNavXhtml = readEntryText(deepNavEpub, 'OEBPS/nav.xhtml');
    expect(deepNavXhtml).toContain('<span>'.repeat(1_000));
    expect(deepNavXhtml).toContain('Deep Text Anchor');
    expect(deepNavXhtml).toContain('Media Prefix');
  });

  it('matches catalog expectations for every adversarial fixture', () => {
    for (const fixture of ADVERSARIAL_FIXTURES) {
      const result = validateZipArchive(fixture.build());
      expect(result.ok, `catalog expectation mismatch for "${fixture.id}"`).toBe(fixture.expectArchiveValid);
    }
  });
});
