import { describe, expect, it } from 'vitest';
import {
  DEFAULT_READING_TYPOGRAPHY,
  extractPrefixText,
  type BookMetadata,
  type BookPosition,
  type BookRenderer,
  type BookSession,
  type BookSource,
  type OpenBookOptions,
  type PrefixText,
  type ReadingLayout,
  type ReadingTheme,
  type ReadingTypography,
  type SectionInfo,
  type TocItem,
} from './contract';

class InMemoryBookRenderer implements BookRenderer {
  readonly engineName = 'in-memory-stub';

  constructor(
    private readonly metadata: BookMetadata,
    private readonly sectionTexts: readonly string[],
  ) {}

  async open(_source: BookSource, options?: OpenBookOptions): Promise<BookSession> {
    const sections: SectionInfo[] = this.sectionTexts.map((_, index) => ({
      index,
      id: `sec-${index}`,
      href: `chapter-${index + 1}.xhtml`,
      title: `Chapter ${index + 1}`,
      linear: true,
    }));

    const toc: TocItem[] = sections.map((section) => ({
      label: section.title ?? `Section ${section.index + 1}`,
      href: section.href,
      subitems: [],
    }));

    let position: BookPosition = options?.initialPosition ?? {
      sectionIndex: 0,
      characterOffset: 0,
    };
    let layout: ReadingLayout = options?.layout ?? 'scrolled';
    let typography: ReadingTypography = { ...DEFAULT_READING_TYPOGRAPHY, ...options?.typography };
    let theme: ReadingTheme | undefined = options?.theme;
    let closed = false;

    const assertOpen = (): void => {
      if (closed) {
        throw new Error('BookSession is closed');
      }
    };

    const sectionTexts = this.sectionTexts;
    const metadata = this.metadata;

    const nextSection = async (): Promise<BookPosition | null> => {
      assertOpen();
      if (position.sectionIndex + 1 >= sections.length) {
        return null;
      }
      position = { sectionIndex: position.sectionIndex + 1, characterOffset: 0 };
      return position;
    };

    const previousSection = async (): Promise<BookPosition | null> => {
      assertOpen();
      if (position.sectionIndex <= 0) {
        return null;
      }
      position = { sectionIndex: position.sectionIndex - 1, characterOffset: 0 };
      return position;
    };

    return {
      metadata,
      sections,
      toc,
      pageProgressionDirection: 'ltr',
      renditionOrientation: 'auto',
      supportsLayoutSwitching: true,
      supportsTypography: true,
      getZoom: () => 'fit-page',
      setZoom: () => {},
      currentLayout(): ReadingLayout {
        assertOpen();
        return layout;
      },
      setLayout(nextLayout: ReadingLayout): void {
        assertOpen();
        layout = nextLayout;
      },
      currentTypography(): ReadingTypography {
        assertOpen();
        return { ...typography };
      },
      setTypography(update: Partial<ReadingTypography>): void {
        assertOpen();
        typography = { ...typography, ...update };
      },
      currentTheme(): ReadingTheme | undefined {
        assertOpen();
        return theme;
      },
      setTheme(nextTheme: ReadingTheme | undefined): void {
        assertOpen();
        theme = nextTheme;
      },
      currentPosition(): BookPosition {
        assertOpen();
        return position;
      },
      async goToSection(sectionIndex: number): Promise<BookPosition> {
        assertOpen();
        if (!Number.isInteger(sectionIndex) || sectionIndex < 0 || sectionIndex >= sections.length) {
          throw new RangeError(`Invalid section index: ${sectionIndex}`);
        }
        position = { sectionIndex, characterOffset: 0 };
        return position;
      },
      async goToHref(href: string): Promise<BookPosition | null> {
        assertOpen();
        const base = href.split('#')[0] ?? href;
        const idx = sections.findIndex((s) => s.href === base);
        if (idx < 0) return null;
        position = { sectionIndex: idx, characterOffset: 0 };
        return position;
      },
      async goToCfi(cfi: string, fallbackSectionIndex?: number): Promise<BookPosition | null> {
        assertOpen();
        const trimmed = cfi.trim();
        if (trimmed.length === 0 && fallbackSectionIndex === undefined) {
          return null;
        }
        const idx =
          fallbackSectionIndex !== undefined && fallbackSectionIndex >= 0 && fallbackSectionIndex < sections.length
            ? fallbackSectionIndex
            : 0;
        position = { sectionIndex: idx, characterOffset: 0, ...(trimmed ? { cfi: trimmed } : {}) };
        return position;
      },
      nextSection,
      previousSection,
      nextPage: nextSection,
      previousPage: previousSection,
      scrollBy(delta: number): boolean {
        assertOpen();
        return layout === 'scrolled' && Number.isFinite(delta) && delta !== 0;
      },
      scrollPage(): boolean {
        assertOpen();
        return layout === 'scrolled';
      },
      scrollToEdge(): boolean {
        assertOpen();
        return layout === 'scrolled';
      },
      async readPrefixText(upTo?: BookPosition): Promise<PrefixText> {
        assertOpen();
        return extractPrefixText(sectionTexts, upTo ?? position);
      },
      async readSectionSentences() {
        assertOpen();
        return [];
      },
      async search(query: string) {
        assertOpen();
        return { query: query.trim(), matches: [], truncated: false };
      },
      async goToSearchMatch() {
        assertOpen();
        return null;
      },
      clearSearchHighlights(): void {
        assertOpen();
      },
      async close(): Promise<void> {
        closed = true;
      },
    };
  }
}

describe('extractPrefixText', () => {
  it('returns all prior sections plus the current section up to characterOffset', () => {
    const result = extractPrefixText(
      ['Chapter one text.', 'Aurelia met Kestrel at the pier.', 'Spoiler chapter.'],
      { sectionIndex: 1, characterOffset: 19, cfi: 'epubcfi(/6/4!/4/2/1:19)' },
    );

    expect(result.sections).toEqual(['Chapter one text.', 'Aurelia met Kestrel']);
    expect(result.text).toBe('Chapter one text.\nAurelia met Kestrel');
    expect(result.position).toEqual({
      sectionIndex: 1,
      characterOffset: 19,
      cfi: 'epubcfi(/6/4!/4/2/1:19)',
    });
  });

  it('satisfies the no-spoiler invariant when later text or later sections are appended', () => {
    const position: BookPosition = { sectionIndex: 1, characterOffset: 12 };
    const before = extractPrefixText(['Opening scene.', 'Dr. Corvus spoke.'], position);
    const after = extractPrefixText(
      [
        'Opening scene.',
        'Dr. Corvus spoke. Later revelation that must never leak.',
        'An entire future chapter with major plot twists.',
      ],
      position,
    );

    expect(after.text).toBe(before.text);
    expect(after.sections).toEqual(before.sections);
  });

  it('handles start-of-book and clamps offsets beyond section length', () => {
    const start = extractPrefixText(['First chapter'], { sectionIndex: 0, characterOffset: 0 });
    expect(start.text).toBe('');
    expect(start.sections).toEqual(['']);

    const clamped = extractPrefixText(['Short'], { sectionIndex: 0, characterOffset: 999 });
    expect(clamped.text).toBe('Short');
    expect(clamped.position.characterOffset).toBe(5);
  });

  it('throws RangeError for invalid sectionIndex or characterOffset', () => {
    expect(() => extractPrefixText([], { sectionIndex: 0, characterOffset: 0 })).toThrow(RangeError);
    expect(() => extractPrefixText(['Only one'], { sectionIndex: -1, characterOffset: 0 })).toThrow(RangeError);
    expect(() => extractPrefixText(['Only one'], { sectionIndex: 1, characterOffset: 0 })).toThrow(RangeError);
    expect(() => extractPrefixText(['Only one'], { sectionIndex: 0.5, characterOffset: 0 })).toThrow(RangeError);
    expect(() => extractPrefixText(['Only one'], { sectionIndex: 0, characterOffset: -3 })).toThrow(RangeError);
    expect(() => extractPrefixText(['Only one'], { sectionIndex: 0, characterOffset: 1.5 })).toThrow(RangeError);
  });
});

describe('BookRenderer adapter contract', () => {
  it('supports opening a book, navigating sections, reading prefix text, and closing', async () => {
    const renderer = new InMemoryBookRenderer(
      { title: 'The Lantern Harbor', authors: ['Mira Solis'], language: 'en' },
      ['The harbor bells rang softly at dusk.', 'Dr. Corvus was among the earliest.', 'Chapter three.'],
    );

    const session = await renderer.open(new Uint8Array([0x50, 0x4b]), { layout: 'paginated' });
    expect(renderer.engineName).toBe('in-memory-stub');
    expect(session.metadata.title).toBe('The Lantern Harbor');
    expect(session.sections).toHaveLength(3);
    expect(session.toc).toEqual([
      { label: 'Chapter 1', href: 'chapter-1.xhtml', subitems: [] },
      { label: 'Chapter 2', href: 'chapter-2.xhtml', subitems: [] },
      { label: 'Chapter 3', href: 'chapter-3.xhtml', subitems: [] },
    ]);
    expect(await session.goToHref('chapter-2.xhtml#sub')).toEqual({ sectionIndex: 1, characterOffset: 0 });
    expect(await session.goToHref('missing.xhtml')).toBeNull();
    await session.goToSection(0);
    expect(session.supportsLayoutSwitching).toBe(true);
    expect(session.currentLayout()).toBe('paginated');
    expect(session.scrollBy(60)).toBe(false);
    expect(session.scrollPage('forward')).toBe(false);
    expect(session.scrollToEdge('end')).toBe(false);
    session.setLayout('scrolled');
    expect(session.currentLayout()).toBe('scrolled');
    expect(session.scrollBy(60)).toBe(true);
    expect(session.scrollPage('forward')).toBe(true);
    expect(session.scrollToEdge('start')).toBe(true);
    session.setLayout('paginated');
    expect(session.currentLayout()).toBe('paginated');
    expect(session.currentPosition()).toEqual({ sectionIndex: 0, characterOffset: 0 });

    expect(await session.previousSection()).toBeNull();
    expect(await session.previousPage()).toBeNull();
    expect(await session.nextPage()).toEqual({ sectionIndex: 1, characterOffset: 0 });
    expect(await session.previousPage()).toEqual({ sectionIndex: 0, characterOffset: 0 });
    expect(await session.nextSection()).toEqual({ sectionIndex: 1, characterOffset: 0 });
    expect(await session.goToSection(2)).toEqual({ sectionIndex: 2, characterOffset: 0 });
    expect(await session.nextSection()).toBeNull();
    expect(await session.nextPage()).toBeNull();

    const prefix = await session.readPrefixText({ sectionIndex: 1, characterOffset: 10 });
    expect(prefix.text).toBe('The harbor bells rang softly at dusk.\nDr. Corvus');

    await session.close();
    expect(() => session.currentPosition()).toThrow('BookSession is closed');
    expect(() => session.currentLayout()).toThrow('BookSession is closed');
    expect(() => session.setLayout('scrolled')).toThrow('BookSession is closed');
  });
});
