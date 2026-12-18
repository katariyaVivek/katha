import { describe, expect, it } from 'vitest';
import {
  extractPrefixText,
  type BookMetadata,
  type BookPosition,
  type BookRenderer,
  type BookSession,
  type BookSource,
  type OpenBookOptions,
  type PrefixText,
  type SectionInfo,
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

    let position: BookPosition = options?.initialPosition ?? {
      sectionIndex: 0,
      characterOffset: 0,
    };
    let closed = false;

    const assertOpen = (): void => {
      if (closed) {
        throw new Error('BookSession is closed');
      }
    };

    const sectionTexts = this.sectionTexts;
    const metadata = this.metadata;

    return {
      metadata,
      sections,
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
      async nextSection(): Promise<BookPosition | null> {
        assertOpen();
        if (position.sectionIndex + 1 >= sections.length) {
          return null;
        }
        position = { sectionIndex: position.sectionIndex + 1, characterOffset: 0 };
        return position;
      },
      async previousSection(): Promise<BookPosition | null> {
        assertOpen();
        if (position.sectionIndex <= 0) {
          return null;
        }
        position = { sectionIndex: position.sectionIndex - 1, characterOffset: 0 };
        return position;
      },
      async readPrefixText(upTo?: BookPosition): Promise<PrefixText> {
        assertOpen();
        return extractPrefixText(sectionTexts, upTo ?? position);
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
      ['Chapter one text.', 'Elizabeth met Darcy at the ball.', 'Spoiler chapter.'],
      { sectionIndex: 1, characterOffset: 19, cfi: 'epubcfi(/6/4!/4/2/1:19)' },
    );

    expect(result.sections).toEqual(['Chapter one text.', 'Elizabeth met Darcy']);
    expect(result.text).toBe('Chapter one text.\nElizabeth met Darcy');
    expect(result.position).toEqual({
      sectionIndex: 1,
      characterOffset: 19,
      cfi: 'epubcfi(/6/4!/4/2/1:19)',
    });
  });

  it('satisfies the no-spoiler invariant when later text or later sections are appended', () => {
    const position: BookPosition = { sectionIndex: 1, characterOffset: 12 };
    const before = extractPrefixText(['Opening scene.', 'Mr. Bennet spoke.'], position);
    const after = extractPrefixText(
      [
        'Opening scene.',
        'Mr. Bennet spoke. Later revelation that must never leak.',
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
      { title: 'Pride and Prejudice', authors: ['Jane Austen'], language: 'en' },
      ['It is a truth universally acknowledged.', 'Mr. Bennet was among the earliest.', 'Chapter three.'],
    );

    const session = await renderer.open(new Uint8Array([0x50, 0x4b]), { layout: 'paginated' });
    expect(renderer.engineName).toBe('in-memory-stub');
    expect(session.metadata.title).toBe('Pride and Prejudice');
    expect(session.sections).toHaveLength(3);
    expect(session.currentPosition()).toEqual({ sectionIndex: 0, characterOffset: 0 });

    expect(await session.previousSection()).toBeNull();
    expect(await session.nextSection()).toEqual({ sectionIndex: 1, characterOffset: 0 });
    expect(await session.goToSection(2)).toEqual({ sectionIndex: 2, characterOffset: 0 });
    expect(await session.nextSection()).toBeNull();

    const prefix = await session.readPrefixText({ sectionIndex: 1, characterOffset: 10 });
    expect(prefix.text).toBe('It is a truth universally acknowledged.\nMr. Bennet');

    await session.close();
    expect(() => session.currentPosition()).toThrow('BookSession is closed');
  });
});
