import { describe, expect, it, vi } from 'vitest';
import { TOC_LIMITS, type SectionInfo, type TocItem } from '../renderer';
import { createTocPanel, findActiveTocHref, renderTocList, stripHrefFragment } from './toc-panel';

const sections: readonly SectionInfo[] = [
  { index: 0, id: 'OEBPS/ch1.xhtml', href: 'OEBPS/ch1.xhtml', title: 'Chapter 1', linear: true },
  { index: 1, id: 'OEBPS/ch2.xhtml', href: 'OEBPS/ch2.xhtml', title: 'Chapter 2', linear: true },
  { index: 2, id: 'OEBPS/ch3.xhtml', href: 'OEBPS/ch3.xhtml', title: 'Chapter 3', linear: true },
];

const nestedToc: readonly TocItem[] = [
  {
    label: 'Part I',
    href: null,
    subitems: [
      {
        label: 'Chapter 1',
        href: 'OEBPS/ch1.xhtml',
        subitems: [
          { label: 'Section 1.1', href: 'OEBPS/ch1.xhtml#s1-1', subitems: [] },
          { label: 'Section 1.2', href: 'OEBPS/ch1.xhtml#s1-2', subitems: [] },
        ],
      },
      {
        label: 'Chapter 2',
        href: 'OEBPS/ch2.xhtml#intro',
        subitems: [{ label: 'Section 2.1', href: 'OEBPS/ch2.xhtml#s2-1', subitems: [] }],
      },
    ],
  },
];

describe('stripHrefFragment', () => {
  it('removes #fragment and safely decodes URI-encoded paths', () => {
    expect(stripHrefFragment('OEBPS/chapter%201.xhtml#sec-2')).toBe('OEBPS/chapter 1.xhtml');
    expect(stripHrefFragment('OEBPS/ch1.xhtml')).toBe('OEBPS/ch1.xhtml');
    expect(stripHrefFragment('OEBPS/%E0%A4%A.xhtml#bad')).toBe('OEBPS/%E0%A4%A.xhtml');
  });
});

describe('findActiveTocHref', () => {
  it('prefers the bare section entry over fragment subitems when no fragment was explicitly selected', () => {
    expect(findActiveTocHref(nestedToc, sections, { sectionIndex: 0, characterOffset: 0 }, null)).toBe(
      'OEBPS/ch1.xhtml',
    );
  });

  it('preserves an explicitly selected fragment while the reader stays in the same spine section', () => {
    expect(
      findActiveTocHref(nestedToc, sections, { sectionIndex: 0, characterOffset: 120 }, 'OEBPS/ch1.xhtml#s1-2'),
    ).toBe('OEBPS/ch1.xhtml#s1-2');
  });

  it('resynchronizes to the new section when navigating away from a previously selected fragment', () => {
    expect(
      findActiveTocHref(nestedToc, sections, { sectionIndex: 1, characterOffset: 0 }, 'OEBPS/ch1.xhtml#s1-2'),
    ).toBe('OEBPS/ch2.xhtml#intro');
  });

  it('returns null when the current spine section has no matching TOC entry', () => {
    expect(findActiveTocHref(nestedToc, sections, { sectionIndex: 2, characterOffset: 0 }, null)).toBeNull();
  });

  it('bounds traversal depth and node count on deeply nested or oversized direct TocItem inputs', () => {
    let deep: TocItem = { label: 'Deep Target', href: 'OEBPS/ch1.xhtml', subitems: [] };
    for (let i = 0; i < 500; i++) {
      deep = { label: `Level ${i}`, href: `OEBPS/other-${i}.xhtml`, subitems: [deep] };
    }
    // Deep target beyond TOC_LIMITS.maxDepth must not cause stack overflow and is ignored
    expect(findActiveTocHref([deep], sections, { sectionIndex: 0, characterOffset: 0 }, null)).toBeNull();

    const oversized: TocItem[] = Array.from({ length: TOC_LIMITS.maxNodes + 50 }, (_, i) => ({
      label: `Item ${i}`,
      href: i === TOC_LIMITS.maxNodes + 10 ? 'OEBPS/ch1.xhtml' : `OEBPS/other-${i}.xhtml`,
      subitems: [],
    }));
    // Entry past TOC_LIMITS.maxNodes is not traversed
    expect(findActiveTocHref(oversized, sections, { sectionIndex: 0, characterOffset: 0 }, null)).toBeNull();
  });
});

describe('renderTocList defensive DOM bounds', () => {
  it('caps rendered DOM nodes at TOC_LIMITS.maxNodes and nesting depth at TOC_LIMITS.maxDepth', () => {
    class StubElement {
      readonly tagName: string;
      className = '';
      type = '';
      textContent = '';
      readonly dataset: Record<string, string> = {};
      readonly children: StubElement[] = [];
      constructor(tagName: string) {
        this.tagName = tagName;
      }
      append(...nodes: StubElement[]): void {
        this.children.push(...nodes);
      }
      replaceChildren(...nodes: StubElement[]): void {
        this.children.length = 0;
        this.children.push(...nodes);
      }
      addEventListener(): void {}
    }

    vi.stubGlobal('document', {
      createElement: (tag: string) => new StubElement(tag),
    });

    const countListItems = (el: StubElement): number => {
      let total = el.tagName === 'li' ? 1 : 0;
      for (const child of el.children) {
        total += countListItems(child);
      }
      return total;
    };

    const measureOlDepth = (el: StubElement): number => {
      let max = 0;
      for (const child of el.children) {
        max = Math.max(max, measureOlDepth(child));
      }
      return (el.tagName === 'ol' ? 1 : 0) + max;
    };

    try {
      // 1. Oversized flat list is capped at TOC_LIMITS.maxNodes
      const wideRoot = new StubElement('ol');
      const wideItems: TocItem[] = Array.from({ length: TOC_LIMITS.maxNodes + 100 }, (_, i) => ({
        label: `Item ${i}`,
        href: `ch${i}.xhtml`,
        subitems: [],
      }));
      renderTocList(wideRoot as unknown as HTMLOListElement, wideItems, () => {});
      expect(countListItems(wideRoot)).toBe(TOC_LIMITS.maxNodes);

      // 2. Deeply nested tree is capped at TOC_LIMITS.maxDepth without stack overflow
      let deep: TocItem = { label: 'Leaf', href: 'leaf.xhtml', subitems: [] };
      for (let i = 0; i < 500; i++) {
        deep = { label: `Level ${i}`, href: `l${i}.xhtml`, subitems: [deep] };
      }
      const deepRoot = new StubElement('ol');
      renderTocList(deepRoot as unknown as HTMLOListElement, [deep], () => {});
      expect(measureOlDepth(deepRoot)).toBe(TOC_LIMITS.maxDepth);
      expect(countListItems(deepRoot)).toBe(TOC_LIMITS.maxDepth);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('createTocPanel', () => {
  it('marks #toc-heading programmatically focusable and focuses it via focusHeading()', () => {
    let activeElement: StubElement | null = null;
    class StubElement {
      readonly tagName: string;
      id = '';
      className = '';
      type = '';
      textContent = '';
      value = '';
      htmlFor = '';
      placeholder = '';
      hidden = false;
      tabIndex = 0;
      readonly attributes: Record<string, string> = {};
      readonly dataset: Record<string, string> = {};
      readonly children: StubElement[] = [];
      constructor(tagName: string) {
        this.tagName = tagName;
      }
      setAttribute(name: string, value: string): void {
        this.attributes[name] = value;
      }
      getAttribute(name: string): string | null {
        return name in this.attributes ? (this.attributes[name] ?? null) : null;
      }
      removeAttribute(name: string): void {
        delete this.attributes[name];
      }
      append(...nodes: StubElement[]): void {
        this.children.push(...nodes);
      }
      replaceChildren(...nodes: StubElement[]): void {
        this.children.length = 0;
        this.children.push(...nodes);
      }
      addEventListener(): void {}
      focus(): void {
        activeElement = this;
      }
    }

    vi.stubGlobal('document', {
      createElement: (tag: string) => new StubElement(tag),
    });

    try {
      const panel = createTocPanel();
      const root = panel.root as unknown as StubElement;
      const heading = root.children.find((child) => child.tagName === 'h2');

      expect(heading).toBeDefined();
      expect(heading?.id).toBe('toc-heading');
      expect(heading?.tabIndex).toBe(-1);

      panel.focusHeading();
      expect(activeElement).toBe(heading);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
