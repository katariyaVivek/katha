import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ARCHIVE_LIMITS,
  assertKeyNotLeaked,
  assertPrefixInvariance,
  assertPrefixOnlyPrompt,
  assertSafeIframeSandbox,
  assertStrictEpubCsp,
  scanEpubContentForThreats,
  validateZipArchive,
} from './contract';
import { createValidEpub } from './fixtures';
import { buildZipBuffer, parseZipEntries, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from './zip-builder';

describe('security contract assertions (SEC-01..SEC-06)', () => {
  describe('SEC-01: iframe sandbox and active content scanning', () => {
    it('accepts a strictly sandboxed opaque-origin iframe or foliate-js defense-in-depth iframe paired with strict CSP', () => {
      const strictCsp =
        "default-src 'none'; script-src 'none'; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; img-src blob: data:; style-src 'unsafe-inline' blob:; font-src blob: data:; media-src blob:";
      expect(() => assertSafeIframeSandbox('')).not.toThrow();
      expect(() => assertSafeIframeSandbox('   ')).not.toThrow();
      expect(() => assertSafeIframeSandbox('allow-same-origin allow-scripts', strictCsp)).not.toThrow();
    });

    it('rejects missing sandbox, forbidden sandbox tokens, or defense-in-depth tokens without strict CSP', () => {
      const strictCsp =
        "default-src 'none'; script-src 'none'; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; img-src blob: data:; style-src 'unsafe-inline' blob:; font-src blob: data:; media-src blob:";
      expect(() => assertSafeIframeSandbox(null)).toThrow(/SEC-01/);
      expect(() => assertSafeIframeSandbox('allow-scripts')).toThrow(/SEC-01\/SEC-05/);
      expect(() => assertSafeIframeSandbox('allow-same-origin')).toThrow(/SEC-01\/SEC-05/);
      expect(() => assertSafeIframeSandbox('allow-same-origin allow-scripts', "script-src 'unsafe-inline'")).toThrow(
        /SEC-02/,
      );
      expect(() => assertSafeIframeSandbox('allow-top-navigation', strictCsp)).toThrow(/allow-top-navigation/);
      expect(() => assertSafeIframeSandbox('allow-top-navigation-by-user-activation', strictCsp)).toThrow(
        /allow-top-navigation-by-user-activation/,
      );
      expect(() => assertSafeIframeSandbox('allow-forms', strictCsp)).toThrow(/allow-forms/);
      expect(() => assertSafeIframeSandbox('allow-popups', strictCsp)).toThrow(/allow-popups/);
    });

    it('ignores XML namespace URIs while flagging active scripts and remote URLs', () => {
      const safeXhtml = `<?xml version="1.0" encoding="UTF-8"?>
        <html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
          <body><p><a href="chapter2.xhtml#sec1">Next</a></p></body>
        </html>`;
      expect(scanEpubContentForThreats(safeXhtml)).toEqual([]);

      const unsafeXhtml = `<meta http-equiv="refresh" content="0;url=https://evil.example" /><object data="https://evil.example/a.swf"></object>`;
      const threats = scanEpubContentForThreats(unsafeXhtml);
      expect(threats.some((t) => t.kind === 'ACTIVE_EMBED')).toBe(true);
      expect(threats.some((t) => t.kind === 'REMOTE_RESOURCE')).toBe(true);

      const allowedExternalAnchors = `<?xml version="1.0" encoding="UTF-8"?>
        <html xmlns="http://www.w3.org/1999/xhtml" xmlns:xlink="http://www.w3.org/1999/xlink">
          <body>
            <a href="https://www.w3.org/TR/epub-rs-33/">W3C</a>
            <a href="http://example.org/docs">HTTP</a>
            <a href="mailto:public-epub-wg@w3.org">Mail</a>
            <area href="https://example.org/map" />
            <svg xmlns="http://www.w3.org/2000/svg"><a xlink:href="https://example.org/svg"><rect width="10" height="10"/></a></svg>
          </body>
        </html>`;
      expect(scanEpubContentForThreats(allowedExternalAnchors)).toEqual([]);

      const disallowedRemoteAnchorsAndLinks = `
        <a href="//evil.example/proto-rel">proto-rel</a>
        <a href="wss://evil.example/ws">ws</a>
        <link rel="stylesheet" href="https://evil.example/style.css" />`;
      expect(scanEpubContentForThreats(disallowedRemoteAnchorsAndLinks).filter((t) => t.kind === 'REMOTE_RESOURCE')).toHaveLength(3);
    });

    it('rejects executable data: URIs while allowing safe raster image data: URIs', () => {
      const safeRasterXhtml = `<?xml version="1.0" encoding="UTF-8"?>
        <html xmlns="http://www.w3.org/1999/xhtml">
          <body>
            <img src="data:image/png;base64,iVBORw0KGgo=" alt="png" />
            <img src="data:image/jpeg;base64,/9j/4AAQ=" alt="jpeg" />
            <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="gif" />
            <img src="data:image/webp;base64,UklGRh4=" alt="webp" />
          </body>
        </html>`;
      expect(scanEpubContentForThreats(safeRasterXhtml)).toEqual([]);

      const executableDataXhtml = `
        <a href="data:text/html,<script>alert(1)</script>">html</a>
        <img src="data:image/svg+xml;base64,PHN2Zz4=" alt="svg" />
        <a href=data:text/html;base64,PHNjcmlwdD4=>unquoted</a>`;
      const threats = scanEpubContentForThreats(executableDataXhtml);
      expect(threats.filter((t) => t.kind === 'EXECUTABLE_DATA_URI')).toHaveLength(3);
    });

    it('flags unquoted script URI and remote resource attributes', () => {
      const unquotedXhtml = `
        <a href=javascript:alert(1)>js</a>
        <form action=vbscript:msgbox(1)></form>
        <img src=https://evil.example/x.png alt="x" />
        <link rel="stylesheet" href=//evil.example/style.css />`;
      const threats = scanEpubContentForThreats(unquotedXhtml);
      expect(threats.filter((t) => t.kind === 'JAVASCRIPT_URI')).toHaveLength(2);
      expect(threats.filter((t) => t.kind === 'REMOTE_RESOURCE')).toHaveLength(2);
    });

    it('flags <iframe>, srcdoc, remote srcset URLs, and active or remote SVG elements', () => {
      const safeMediaAndSvg = `
        <img src="cover.png" srcset="cover.png 1x, cover-2x.png 2x" alt="local" />
        <svg xmlns="http://www.w3.org/2000/svg"><defs><circle id="dot" r="4"/></defs><use href="#dot"/></svg>`;
      expect(scanEpubContentForThreats(safeMediaAndSvg)).toEqual([]);

      const iframeThreats = scanEpubContentForThreats('<iframe src="ch1.xhtml"></iframe>');
      expect(iframeThreats.some((t) => t.kind === 'ACTIVE_EMBED')).toBe(true);

      const srcdocThreats = scanEpubContentForThreats('<iframe srcdoc="<p>x</p>"></iframe>');
      expect(srcdocThreats.filter((t) => t.kind === 'ACTIVE_EMBED').length).toBeGreaterThanOrEqual(2);

      const srcsetThreats = scanEpubContentForThreats(
        '<img srcset="local.png 1x, https://evil.example/2x.png 2x" /><source srcset=//evil.example/a.webp />',
      );
      expect(srcsetThreats.filter((t) => t.kind === 'REMOTE_RESOURCE')).toHaveLength(2);

      const svgUseRemote = scanEpubContentForThreats(
        '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="https://evil.example/a.svg#x"/><use href="https://evil.example/b.svg#y"/></svg>',
      );
      expect(svgUseRemote.filter((t) => t.kind === 'SVG_ACTIVE_ELEMENT')).toHaveLength(2);

      const svgActive = scanEpubContentForThreats(
        '<svg xmlns="http://www.w3.org/2000/svg"><animate attributeName="x" to="1"/><set attributeName="y" to="2"/><foreignObject><p>hi</p></foreignObject></svg>',
      );
      expect(svgActive.filter((t) => t.kind === 'SVG_ACTIVE_ELEMENT')).toHaveLength(3);
    });
  });

  describe('SEC-02: strict EPUB Content-Security-Policy', () => {
    const compliantCsp =
      "default-src 'none'; script-src 'none'; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; img-src blob: data:; style-src 'unsafe-inline' blob:; font-src blob: data:; media-src blob:;";

    it('accepts the documented strict offline EPUB CSP', () => {
      expect(() => assertStrictEpubCsp(compliantCsp)).not.toThrow();
    });

    it('rejects missing directives, enabled scripts, or remote origins', () => {
      expect(() => assertStrictEpubCsp("default-src 'none'")).toThrow(/missing required directive/);
      expect(() =>
        assertStrictEpubCsp(compliantCsp.replace("script-src 'none'", "script-src 'unsafe-inline'")),
      ).toThrow(/script-src/);
      expect(() =>
        assertStrictEpubCsp(compliantCsp.replace('img-src blob: data:', 'img-src https: blob:')),
      ).toThrow(/remote or wildcard/);
      expect(() =>
        assertStrictEpubCsp(compliantCsp.replace("connect-src 'none'", 'connect-src *')),
      ).toThrow(/connect-src/);
    });

    it('rejects duplicate directives, mixed none tokens, empty required directives, and schemeless hosts', () => {
      expect(() => assertStrictEpubCsp(`script-src 'unsafe-inline'; ${compliantCsp}`)).toThrow(/SEC-02.*duplicate directive/);
      expect(() => assertStrictEpubCsp(`${compliantCsp} SCRIPT-SRC 'none';`)).toThrow(/SEC-02.*duplicate directive/);
      expect(() =>
        assertStrictEpubCsp(compliantCsp.replace("script-src 'none'", "script-src 'none' 'unsafe-inline'")),
      ).toThrow(/SEC-02.*script-src/);
      expect(() =>
        assertStrictEpubCsp(compliantCsp.replace('img-src blob: data:', "img-src 'none' blob:")),
      ).toThrow(/SEC-02.*'none'/);
      expect(() =>
        assertStrictEpubCsp(compliantCsp.replace("script-src 'none'", 'script-src')),
      ).toThrow(/SEC-02.*script-src/);
      expect(() =>
        assertStrictEpubCsp(compliantCsp.replace('img-src blob: data:', 'img-src evil.example')),
      ).toThrow(/remote or wildcard/);
      expect(() =>
        assertStrictEpubCsp(compliantCsp.replace('img-src blob: data:', 'img-src *.evil.example')),
      ).toThrow(/remote or wildcard/);
    });
  });

  describe('SEC-03 & SEC-04: archive ingestion limits and malformed ZIPs', () => {
    it('rejects truncated or non-ZIP buffers cleanly', () => {
      const result = validateZipArchive(Buffer.from('not a zip archive', 'utf8'));
      expect(result.ok).toBe(false);
      expect(result.violations[0]?.code).toBe('MALFORMED_ARCHIVE');
    });

    it('rejects archives exceeding compressed and uncompressed byte limits', () => {
      const epub = createValidEpub();
      const tooLargeCompressed = validateZipArchive(epub, { maxCompressedBytes: 64 });
      expect(tooLargeCompressed.ok).toBe(false);
      expect(tooLargeCompressed.violations.some((v) => v.code === 'MAX_COMPRESSED_BYTES_EXCEEDED')).toBe(true);

      const tooLargeUncompressed = validateZipArchive(epub, { maxUncompressedBytes: 128 });
      expect(tooLargeUncompressed.ok).toBe(false);
      expect(tooLargeUncompressed.violations.some((v) => v.code === 'MAX_UNCOMPRESSED_BYTES_EXCEEDED')).toBe(true);
    });

    it('rejects entries containing NUL bytes or control characters', () => {
      const badNameZip = buildZipBuffer([
        { name: 'OEBPS/bad\u0000name.xhtml', data: '<html/>', method: ZIP_METHOD_STORE },
      ]);
      const result = validateZipArchive(badNameZip);
      expect(result.ok).toBe(false);
      expect(result.violations.some((v) => v.code === 'INVALID_ENTRY_NAME')).toBe(true);
    });

    it('rejects Local File Header vs Central Directory mismatches in parseZipEntries and validateZipArchive', () => {
      const mismatchCases = [
        buildZipBuffer([{ name: 'a.txt', localNameOverride: 'b.txt', data: 'hello', method: ZIP_METHOD_DEFLATE }]),
        buildZipBuffer([
          { name: 'a.txt', localMethodOverride: ZIP_METHOD_STORE, data: 'hello', method: ZIP_METHOD_DEFLATE },
        ]),
        buildZipBuffer([{ name: 'a.txt', localCrc32Override: 0x12345678, data: 'hello', method: ZIP_METHOD_DEFLATE }]),
        buildZipBuffer([{ name: 'a.txt', localCompressedSizeOverride: 999, data: 'hello', method: ZIP_METHOD_DEFLATE }]),
        buildZipBuffer([
          { name: 'a.txt', localUncompressedSizeOverride: 999, data: 'hello', method: ZIP_METHOD_DEFLATE },
        ]),
      ];

      for (const zip of mismatchCases) {
        expect(parseZipEntries(zip).ok).toBe(false);
        const validation = validateZipArchive(zip);
        expect(validation.ok).toBe(false);
        expect(validation.violations.some((v) => v.code === 'MALFORMED_ARCHIVE')).toBe(true);
      }

      // Data-descriptor style zeroed local CRC32/sizes remain accepted when name and method match
      const dataDescriptorZip = buildZipBuffer([
        {
          name: 'a.txt',
          data: 'hello',
          method: ZIP_METHOD_DEFLATE,
          localCrc32Override: 0,
          localCompressedSizeOverride: 0,
          localUncompressedSizeOverride: 0,
        },
      ]);
      expect(parseZipEntries(dataDescriptorZip).ok).toBe(true);
      expect(validateZipArchive(dataDescriptorZip).ok).toBe(true);
    });

    it('rejects inflated payloads whose CRC32 does not match the header checksum', () => {
      const badCrcZip = buildZipBuffer([
        { name: 'OEBPS/ch1.xhtml', data: '<html/>', method: ZIP_METHOD_DEFLATE, crc32Override: 0xbadc0ffe },
      ]);
      const result = validateZipArchive(badCrcZip);
      expect(result.ok).toBe(false);
      expect(result.violations.some((v) => v.code === 'CRC32_MISMATCH')).toBe(true);
    });

    it('rejects path traversal, absolute paths, backslashes, and control characters in container.xml and OPF manifest hrefs', () => {
      const makeContainer = (fullPath: string) =>
        `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="${fullPath}" media-type="application/oebps-package+xml"/></rootfiles></container>`;
      const makeOpf = (href: string) =>
        `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><manifest><item id="x" href="${href}" media-type="application/xhtml+xml"/></manifest></package>`;

      // Bad container.xml full-path vectors
      for (const badFullPath of [
        '../outside.opf',
        '%2e%2e%2foutside.opf',
        '/etc/passwd',
        'OEBPS\\content.opf',
        'OEBPS/content%00.opf',
      ]) {
        const zip = buildZipBuffer([
          { name: 'META-INF/container.xml', data: makeContainer(badFullPath), method: ZIP_METHOD_DEFLATE },
        ]);
        const result = validateZipArchive(zip);
        expect(result.ok, `container full-path "${badFullPath}" should fail`).toBe(false);
      }

      // Bad OPF manifest href vectors (OPF at OEBPS/content.opf)
      for (const badHref of [
        '../../etc/passwd',
        '%2e%2e/%2e%2e/etc/passwd',
        '/etc/passwd',
        '..\\evil.xhtml',
        'chapter1%0a.xhtml',
      ]) {
        const zip = buildZipBuffer([
          { name: 'META-INF/container.xml', data: makeContainer('OEBPS/content.opf'), method: ZIP_METHOD_DEFLATE },
          { name: 'OEBPS/content.opf', data: makeOpf(badHref), method: ZIP_METHOD_DEFLATE },
        ]);
        const result = validateZipArchive(zip);
        expect(result.ok, `OPF manifest href "${badHref}" should fail`).toBe(false);
      }

      // Valid intra-archive relative OPF href (OEBPS/opf/content.opf -> ../text/ch1.xhtml) passes
      const validRelativeZip = buildZipBuffer([
        { name: 'META-INF/container.xml', data: makeContainer('OEBPS/opf/content.opf'), method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/opf/content.opf', data: makeOpf('../text/ch1.xhtml'), method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/text/ch1.xhtml', data: '<html/>', method: ZIP_METHOD_DEFLATE },
      ]);
      expect(validateZipArchive(validRelativeZip).ok).toBe(true);
    });
  });

  describe('SEC-05: browser-only API key isolation', () => {
    it('passes when outputs do not contain the stored API key', () => {
      expect(() =>
        assertKeyNotLeaked(['{"status":"ok"}', 'Rendered chapter 1 without secrets'], 'sk-ant-test-secret-key-12345'),
      ).not.toThrow();
    });

    it('throws when an API key leaks into serialized output or logs', () => {
      const key = 'sk-ant-test-secret-key-12345';
      expect(() => assertKeyNotLeaked([`Authorization: Bearer ${key}`], key)).toThrow(/SEC-05/);
    });
  });

  describe('SEC-06: prefix-only AI prompts (no spoilers)', () => {
    const prefix = 'Chapter 1. Clara Vane, curious, observant, and resolute, had lived nearly twenty-one years in the coastal town.';
    const suffixA = ' Chapter 54. In the final chapter, Captain Orlov reveals the hidden compass to Clara in the courtyard at Westmere.';
    const suffixB = ' Chapter 54. Suddenly a zeppelin landed on the lawn of Westmere and carried away Professor Vane.';

    it('accepts prompts built strictly from the prefix before readingPosition', () => {
      const fullText = prefix + suffixA;
      const safeBuilder = (bookText: string, readingPosition: number) =>
        `Identify the characters introduced so far:\n${bookText.slice(0, readingPosition)}`;

      const prompt = safeBuilder(fullText, prefix.length);
      expect(() =>
        assertPrefixOnlyPrompt({
          fullText,
          readingPosition: prefix.length,
          promptText: prompt,
        }),
      ).not.toThrow();

      expect(() => assertPrefixInvariance(safeBuilder, prefix, suffixA, suffixB)).not.toThrow();
    });

    it('rejects prompts that leak unread text beyond readingPosition', () => {
      const fullText = prefix + suffixA;
      const leakyBuilder = (bookText: string, _readingPosition: number) => `Summarize the book:\n${bookText}`;

      expect(() =>
        assertPrefixOnlyPrompt({
          fullText,
          readingPosition: prefix.length,
          promptText: leakyBuilder(fullText, prefix.length),
        }),
      ).toThrow(/SEC-06/);

      expect(() => assertPrefixInvariance(leakyBuilder, prefix, suffixA, suffixB)).toThrow(/SEC-06/);
    });

    it('rejects mid-sentence spoilers of length minProbeLength from later sentences', () => {
      const fullText = prefix + suffixA;
      const spoiler = 'reveals the hidden compa';
      expect(spoiler).toHaveLength(24);
      expect(suffixA).toContain(spoiler);
      expect(prefix).not.toContain(spoiler);

      expect(() =>
        assertPrefixOnlyPrompt({
          fullText,
          readingPosition: prefix.length,
          promptText: `Summary so far: ${prefix}\nHint: ${spoiler}`,
          minProbeLength: 24,
        }),
      ).toThrow(/SEC-06/);
    });

    it('rejects non-positive minProbeLength values', () => {
      const fullText = prefix + suffixA;
      expect(() =>
        assertPrefixOnlyPrompt({
          fullText,
          readingPosition: prefix.length,
          promptText: prefix,
          minProbeLength: 0,
        }),
      ).toThrow(/SEC-06/);
      expect(() =>
        assertPrefixOnlyPrompt({
          fullText,
          readingPosition: prefix.length,
          promptText: prefix,
          minProbeLength: -5,
        }),
      ).toThrow(/SEC-06/);
    });
  });

  describe('docs/SECURITY.md contract alignment', () => {
    it('documents all SEC-01 through SEC-06 invariants and canonical archive limits', () => {
      const securityDoc = readFileSync(resolve(process.cwd(), 'docs/SECURITY.md'), 'utf8');
      for (const id of ['SEC-01', 'SEC-02', 'SEC-03', 'SEC-04', 'SEC-05', 'SEC-06']) {
        expect(securityDoc).toContain(id);
      }
      expect(securityDoc).toContain(String(ARCHIVE_LIMITS.maxCompressionRatio));
      expect(securityDoc).toContain('5_000');
      expect(securityDoc).toContain('104_857_600');
      expect(securityDoc).toContain('262_144_000');
      expect(securityDoc).toContain('2_097_152');
      expect(securityDoc).toContain('maxControlXmlBytes');
      expect(securityDoc).toContain('maxRootfiles');
      expect(securityDoc).toContain('maxManifestItems');
      expect(securityDoc).toContain('maxSpineItems');
    });
  });
});
