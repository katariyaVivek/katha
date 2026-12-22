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
import { buildZipBuffer, ZIP_METHOD_STORE } from './zip-builder';

describe('security contract assertions (SEC-01..SEC-06)', () => {
  describe('SEC-01: iframe sandbox and active content scanning', () => {
    it('accepts a strictly sandboxed opaque-origin iframe', () => {
      expect(() => assertSafeIframeSandbox('')).not.toThrow();
      expect(() => assertSafeIframeSandbox('   ')).not.toThrow();
    });

    it('rejects missing sandbox or forbidden sandbox tokens', () => {
      expect(() => assertSafeIframeSandbox(null)).toThrow(/SEC-01/);
      expect(() => assertSafeIframeSandbox('allow-scripts')).toThrow(/allow-scripts/);
      expect(() => assertSafeIframeSandbox('allow-same-origin')).toThrow(/allow-same-origin/);
      expect(() => assertSafeIframeSandbox('allow-top-navigation')).toThrow(/allow-top-navigation/);
      expect(() => assertSafeIframeSandbox('allow-forms')).toThrow(/allow-forms/);
      expect(() => assertSafeIframeSandbox('allow-popups')).toThrow(/allow-popups/);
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
    });
  });
});
