import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertStrictEpubCsp, scanEpubContentForThreats } from '../../test/security/contract';
import { isUnsafeUri, sanitizeCss, sanitizeSrcset, STRICT_EPUB_CSP } from './sanitizer';

describe('EPUB sanitizer, per-document CSP, and adapter isolation', () => {
  it('defines a STRICT_EPUB_CSP that passes assertStrictEpubCsp', () => {
    expect(() => assertStrictEpubCsp(STRICT_EPUB_CSP)).not.toThrow();
    expect(STRICT_EPUB_CSP).toContain("script-src 'none'");
    expect(STRICT_EPUB_CSP).toContain("connect-src 'none'");
    expect(STRICT_EPUB_CSP).toContain('img-src blob: data:');
    expect(STRICT_EPUB_CSP).toContain("style-src 'unsafe-inline' blob:");
    expect(STRICT_EPUB_CSP).toContain('font-src blob: data:');
    expect(STRICT_EPUB_CSP).toContain('media-src blob:');
  });

  it('flags dangerous and remote URIs while permitting local paths, blob:, and safe raster data: URIs', () => {
    expect(isUnsafeUri('javascript:alert(1)')).toBe(true);
    expect(isUnsafeUri('  JaVaScRiPt:void(0)')).toBe(true);
    expect(isUnsafeUri('vbscript:msgbox(1)')).toBe(true);
    expect(isUnsafeUri('https://evil.example/tracker.png')).toBe(true);
    expect(isUnsafeUri('http://evil.example/style.css')).toBe(true);
    expect(isUnsafeUri('//evil.example/font.woff2')).toBe(true);
    expect(isUnsafeUri('ws://evil.example/socket')).toBe(true);
    expect(isUnsafeUri('wss://evil.example/socket')).toBe(true);
    expect(isUnsafeUri('data:text/html,<script>alert(1)</script>')).toBe(true);
    expect(isUnsafeUri('data:image/svg+xml;base64,PHN2Zz4=')).toBe(true);

    expect(isUnsafeUri('chapter2.xhtml#sec1')).toBe(false);
    expect(isUnsafeUri('blob:http://localhost:4173/1234-5678')).toBe(false);
    expect(isUnsafeUri('data:image/png;base64,iVBORw0KGgo=')).toBe(false);
    expect(isUnsafeUri('data:image/jpeg;base64,/9j/4AAQ=')).toBe(false);
    expect(isUnsafeUri('data:image/gif;base64,R0lGODlhAQABAAAAACw=')).toBe(false);
    expect(isUnsafeUri('data:image/webp;base64,UklGRh4=')).toBe(false);
  });

  it('sanitizes srcset candidate lists by stripping remote and executable data: candidates', () => {
    expect(sanitizeSrcset('cover-1x.webp 1x, https://evil.example/cover-2x.webp 2x')).toBe('cover-1x.webp 1x');
    expect(sanitizeSrcset('https://evil.example/a.png 1x, //evil.example/b.png 2x')).toBe('');
    expect(
      sanitizeSrcset(
        'data:image/png;base64,iVBORw0KGgo= 1x, data:image/svg+xml;base64,PHN2Zz4= 2x',
      ),
    ).toBe('data:image/png;base64,iVBORw0KGgo= 1x');
  });

  it('sanitizes CSS @import and url(...) remote/dangerous references while preserving blob: and safe raster data:', () => {
    const hostileCss = `
      @import url("http://evil.example/import.css");
      @import "https://evil.example/other.css";
      @font-face { font-family: "EvilFont"; src: url("//evil.example/font.woff2"); }
      .bg { background-image: url("https://evil.example/pixel.png"); }
      .ok { background-image: url("blob:http://localhost:4173/abc"); }
      .raster { background-image: url("data:image/png;base64,iVBORw0KGgo="); }
    `;
    const cleaned = sanitizeCss(hostileCss);
    expect(scanEpubContentForThreats(cleaned)).toEqual([]);
    expect(cleaned).toContain('blob:http://localhost:4173/abc');
    expect(cleaned).toContain('data:image/png;base64,iVBORw0KGgo=');
  });

  it('enforces ADR 001 adapter isolation: no file outside src/renderer/ imports from vendor/foliate-js', () => {
    const srcRoot = resolve(process.cwd(), 'src');
    const rendererRoot = resolve(srcRoot, 'renderer');

    const walkFiles = (dir: string): string[] => {
      const results: string[] = [];
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) {
          results.push(...walkFiles(full));
        } else if (/\.(?:ts|tsx|js|mjs)$/.test(entry)) {
          results.push(full);
        }
      }
      return results;
    };

    const filesOutsideRenderer = walkFiles(srcRoot).filter((file) => !file.startsWith(rendererRoot));
    expect(filesOutsideRenderer.length).toBeGreaterThan(0);

    for (const file of filesOutsideRenderer) {
      const content = readFileSync(file, 'utf8');
      expect(
        content,
        `${relative(process.cwd(), file)} must not import directly from foliate-js vendor directory`,
      ).not.toMatch(/vendor\/foliate-js|foliate-adapter/);
    }
  });
});
