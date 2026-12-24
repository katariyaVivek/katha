import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_READING_TYPOGRAPHY } from './contract';
import {
  buildReaderContentStyles,
  createReaderStylesManager,
  getPaginatorMarginAttributes,
  normalizeTypography,
} from './foliate-styles';

function createFakeDocWithHead(): {
  readonly doc: Document;
  readonly headChildren: Array<{
    nodeType: number;
    localName: string;
    attrs: Map<string, string>;
    nextSibling: unknown;
    getAttribute(name: string): string | null;
    setAttribute(name: string, value: string): void;
  }>;
} {
  const headChildren: Array<{
    nodeType: number;
    localName: string;
    attrs: Map<string, string>;
    nextSibling: unknown;
    getAttribute(name: string): string | null;
    setAttribute(name: string, value: string): void;
  }> = [];

  const doc = {
    head: {
      get firstChild() {
        return headChildren[0] ?? null;
      },
      querySelector(sel: string) {
        if (sel === 'link[data-katha-reader-styles]') {
          return headChildren.find((c) => c.attrs.has('data-katha-reader-styles')) ?? null;
        }
        return null;
      },
      insertBefore(node: (typeof headChildren)[number], ref: (typeof headChildren)[number] | null) {
        const idx = ref ? headChildren.indexOf(ref) : -1;
        if (idx === -1) headChildren.push(node);
        else headChildren.splice(idx, 0, node);
        return node;
      },
    },
    createElementNS(_ns: string, tagName: string) {
      const attrs = new Map<string, string>();
      return {
        nodeType: 1,
        localName: tagName,
        attrs,
        nextSibling: null,
        getAttribute(name: string) {
          return attrs.get(name.toLowerCase()) ?? null;
        },
        setAttribute(name: string, value: string) {
          attrs.set(name.toLowerCase(), value);
        },
      };
    },
  } as unknown as Document;

  return { doc, headChildren };
}

describe('foliate-styles typography generation and blob lifecycle', () => {
  it('generates default CSS without !important overrides so publisher fonts remain intact', () => {
    const css = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY);
    expect(css).toContain("font-family: Georgia, 'Iowan Old Style', serif;");
    expect(css).toContain('line-height: 1.65;');
    expect(css).toContain('padding: 0.75rem 1rem 2rem;');
    expect(css).not.toContain('font-family: Georgia, \'Iowan Old Style\', serif !important');
    expect(css).not.toContain('html {\n  font-size:');
  });

  it('generates explicit CSS overrides for non-default font family, size, line spacing, and margins', () => {
    const css = buildReaderContentStyles({
      fontFamily: 'sans-serif',
      fontSize: 140,
      lineHeight: 'wide',
      margins: 'wide',
    });
    expect(css).toContain('font-size: 140% !important;');
    expect(css).toContain("font-family: system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif !important;");
    expect(css).toContain('line-height: 2.1 !important;');
    expect(css).toContain('padding: 0.75rem clamp(1.5rem, 8vw, 3.5rem) 2rem;');

    const monoCss = buildReaderContentStyles({
      fontFamily: 'monospace',
      fontSize: 80,
      lineHeight: 'compact',
      margins: 'narrow',
    });
    expect(monoCss).toContain('font-size: 80% !important;');
    expect(monoCss).toContain("ui-monospace, 'SFMono-Regular'");
    expect(monoCss).toContain('line-height: 1.4 !important;');
    expect(monoCss).toContain('padding: 0.75rem 0.5rem 2rem;');
  });

  it('normalizes invalid typography fields individually against the base settings', () => {
    const base = {
      fontFamily: 'serif' as const,
      fontSize: 120,
      lineHeight: 'relaxed' as const,
      margins: 'wide' as const,
    };
    const result = normalizeTypography(
      {
        fontFamily: 'invalid' as never,
        fontSize: 500,
        lineHeight: 'compact',
        margins: 'narrow',
      },
      base,
    );
    expect(result).toEqual({
      fontFamily: 'serif',
      fontSize: 120,
      lineHeight: 'compact',
      margins: 'narrow',
    });
  });

  it('maps margin presets to foliate-paginator margin and max-inline-size attributes', () => {
    expect(getPaginatorMarginAttributes('narrow')).toEqual({ margin: '24px', maxInlineSize: '840px' });
    expect(getPaginatorMarginAttributes('normal')).toEqual({ margin: '48px', maxInlineSize: '720px' });
    expect(getPaginatorMarginAttributes('wide')).toEqual({ margin: '72px', maxInlineSize: '560px' });
  });

  it('swaps link[data-katha-reader-styles] href in loaded documents and revokes replaced blob URLs', () => {
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const url = `blob:styles-test-${createdUrls.length}`;
      createdUrls.push(url);
      return url;
    });
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
      revokedUrls.push(url);
    });

    try {
      const manager = createReaderStylesManager(buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY));
      manager.createBlobUrl();

      const { doc: doc1, headChildren: head1 } = createFakeDocWithHead();
      const { doc: doc2, headChildren: head2 } = createFakeDocWithHead();
      manager.injectIntoDocument(doc1);

      expect(head1).toHaveLength(1);
      expect(head1[0]!.getAttribute('href')).toBe('blob:styles-test-0');

      // Live update swaps href on doc1, injects into doc2, and revokes blob:styles-test-0
      manager.updateStyles(
        buildReaderContentStyles({ ...DEFAULT_READING_TYPOGRAPHY, fontSize: 130 }),
        [doc1, doc2],
      );

      expect(createdUrls).toEqual(['blob:styles-test-0', 'blob:styles-test-1']);
      expect(revokedUrls).toEqual(['blob:styles-test-0']);
      expect(head1).toHaveLength(1);
      expect(head1[0]!.getAttribute('href')).toBe('blob:styles-test-1');
      expect(head2).toHaveLength(1);
      expect(head2[0]!.getAttribute('href')).toBe('blob:styles-test-1');

      // Final revoke cleans up the active blob URL
      manager.revoke();
      expect(revokedUrls).toEqual(['blob:styles-test-0', 'blob:styles-test-1']);
    } finally {
      createSpy.mockRestore();
      revokeSpy.mockRestore();
    }
  });
});
