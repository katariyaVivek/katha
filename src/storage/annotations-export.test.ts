import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildAnnotationsFilename,
  downloadMarkdownFile,
  formatAnnotationsMarkdown,
  type StoredBookmark,
  type StoredHighlight,
} from './index';

function makeBookmark(overrides?: Partial<StoredBookmark>): StoredBookmark {
  return {
    id: 'bm-1',
    bookId: 'book-1',
    cfi: 'epubcfi(/6/2!/4/2/1:0)',
    sectionIndex: 0,
    characterOffset: 0,
    sectionTitle: 'Chapter 1: Loomings',
    snippet: 'Call me Ishmael.',
    createdAt: 1000,
    ...overrides,
  };
}

function makeHighlight(overrides?: Partial<StoredHighlight>): StoredHighlight {
  return {
    id: 'hl-1',
    bookId: 'book-1',
    cfi: 'epubcfi(/6/2!/4/2/1:0,/4/2/1:16)',
    sectionIndex: 0,
    characterOffset: 0,
    sectionTitle: 'Chapter 1: Loomings',
    text: 'Call me Ishmael.',
    note: '',
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

describe('annotations-export', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('buildAnnotationsFilename', () => {
    it('sanitizes normal titles and punctuation into lowercase <slug>-notes.md', () => {
      expect(buildAnnotationsFilename('Moby-Dick; or, The Whale')).toBe('moby-dick-or-the-whale-notes.md');
      expect(buildAnnotationsFilename('  Pride & Prejudice!  ')).toBe('pride-prejudice-notes.md');
    });

    it('strips diacritics and path-traversal or unsafe filesystem characters', () => {
      expect(buildAnnotationsFilename('Les Misérables')).toBe('les-miserables-notes.md');
      expect(buildAnnotationsFilename('../secret\\book:name*?"<>|')).toBe('secret-book-name-notes.md');
    });

    it('falls back to book-notes.md when no safe characters remain', () => {
      expect(buildAnnotationsFilename('')).toBe('book-notes.md');
      expect(buildAnnotationsFilename('   ---   ')).toBe('book-notes.md');
      expect(buildAnnotationsFilename('???!!!')).toBe('book-notes.md');
      expect(buildAnnotationsFilename('日本語')).toBe('book-notes.md');
    });

    it('clamps excessively long slugs cleanly without trailing hyphens', () => {
      const longTitle = 'a'.repeat(79) + ' ' + 'b'.repeat(40);
      const filename = buildAnnotationsFilename(longTitle);
      expect(filename).toBe(`${'a'.repeat(79)}-notes.md`);
      expect(filename.endsWith('--notes.md')).toBe(false);
    });
  });

  describe('formatAnnotationsMarkdown', () => {
    it('formats title, authors, export date, bookmarks, and highlights with notes', () => {
      const md = formatAnnotationsMarkdown({
        title: 'Moby-Dick; or, The Whale',
        authors: ['Herman Melville'],
        exportedAt: new Date('2026-12-26T10:30:00Z'),
        bookmarks: [
          makeBookmark({
            id: 'bm-1',
            sectionTitle: 'Chapter 1: Loomings',
            snippet: 'Call me Ishmael.',
          }),
          makeBookmark({
            id: 'bm-2',
            sectionIndex: 1,
            sectionTitle: 'Chapter 2: The Spouter-Inn',
            snippet: '',
          }),
        ],
        highlights: [
          makeHighlight({
            id: 'hl-1',
            sectionTitle: 'Chapter 1: Loomings',
            text: 'Call me Ishmael.',
            note: 'Opening narrator introduction.',
          }),
          makeHighlight({
            id: 'hl-2',
            sectionIndex: 1,
            sectionTitle: 'Chapter 2: The Spouter-Inn',
            text: 'Entering that gable-ended Spouter-Inn.',
            note: '',
          }),
        ],
      });

      expect(md).toBe(
        [
          '# Moby-Dick; or, The Whale',
          '',
          '- **Author:** Herman Melville',
          '- **Exported:** 2026-12-26',
          '',
          '## Bookmarks',
          '',
          '- **Chapter 1: Loomings** — Call me Ishmael.',
          '- **Chapter 2: The Spouter-Inn**',
          '',
          '## Highlights',
          '',
          '### Chapter 1: Loomings',
          '',
          '> Call me Ishmael.',
          '',
          '**Note:** Opening narrator introduction.',
          '',
          '### Chapter 2: The Spouter-Inn',
          '',
          '> Entering that gable-ended Spouter-Inn.',
          '',
        ].join('\n'),
      );
    });

    it('formats multiple authors, multiline notes, multiline quotes, and special characters safely', () => {
      const md = formatAnnotationsMarkdown({
        title: '  Collected <Essays> & "Notes"\nSecond Line  ',
        authors: ['Ada Lovelace', '  ', 'Charles Babbage'],
        exportedAt: new Date('2026-05-01T00:00:00Z'),
        bookmarks: [
          makeBookmark({
            sectionTitle: 'Part 1: <Intro>\n& Notes',
            snippet: 'Contains *asterisks*, `backticks`, & <script>alert(1)</script>',
          }),
        ],
        highlights: [
          makeHighlight({
            sectionTitle: 'Part 1: <Intro>',
            text: 'First line of quote\r\n\r\nSecond line of quote',
            note: 'Line one of note\r\nLine two of note\n\n- Bullet item',
          }),
        ],
      });

      expect(md).toContain('# Collected &lt;Essays&gt; & "Notes" Second Line');
      expect(md).toContain('- **Authors:** Ada Lovelace, Charles Babbage');
      expect(md).toContain('- **Exported:** 2026-05-01');
      expect(md).toContain(
        '- **Part 1: &lt;Intro&gt; & Notes** — Contains \\*asterisks\\*, \\`backticks\\`, & &lt;script&gt;alert(1)&lt;/script&gt;',
      );
      expect(md).toContain('### Part 1: &lt;Intro&gt;');
      expect(md).toContain('> First line of quote\n>\n> Second line of quote');
      expect(md).toContain('**Note:**\nLine one of note\nLine two of note\n\n- Bullet item');
      expect(md).not.toContain('<script>');
    });

    it('escapes tracking images, malicious Markdown links, raw HTML tags, and Markdown syntax across all fields', () => {
      const md = formatAnnotationsMarkdown({
        title: '![track](https://evil.example/title.png) <img src="https://evil.example/t.gif" onerror="alert(1)">',
        authors: ['[Evil Author](javascript:alert(1))', 'A_B ~C~ \\*D\\*'],
        exportedAt: new Date('2026-06-15T00:00:00Z'),
        bookmarks: [
          makeBookmark({
            sectionTitle: 'Chapter [1](https://evil.example/ch1) <https://evil.example/auto>',
            snippet: '![pixel](https://evil.example/p.png) _italic_ ~strike~ \\`code\\`',
          }),
        ],
        highlights: [
          makeHighlight({
            sectionTitle: 'Section <img src=x onerror=alert(1)> !important',
            text: 'Line 1 with ![img](https://evil.example/q.png) & [link](https://evil.example)\r\n\r\nLine 2 with <img src="https://evil.example/a.png"> and \\*literal\\*',
            note: 'Note line 1: [click](javascript:alert(1)) & <script>alert(1)</script>\r\nNote line 2: ![beacon](https://evil.example/n.png) _em_ ~del~ `code`',
          }),
        ],
      });

      expect(md).toContain(
        '# \\!\\[track\\](https://evil.example/title.png) &lt;img src="https://evil.example/t.gif" onerror="alert(1)"&gt;',
      );
      expect(md).toContain(
        '- **Authors:** \\[Evil Author\\](javascript:alert(1)), A\\_B \\~C\\~ \\\\\\*D\\\\\\*',
      );
      expect(md).toContain(
        '- **Chapter \\[1\\](https://evil.example/ch1) &lt;https://evil.example/auto&gt;** — \\!\\[pixel\\](https://evil.example/p.png) \\_italic\\_ \\~strike\\~ \\\\\\`code\\\\\\`',
      );
      expect(md).toContain('### Section &lt;img src=x onerror=alert(1)&gt; \\!important');
      expect(md).toContain(
        [
          '> Line 1 with \\!\\[img\\](https://evil.example/q.png) & \\[link\\](https://evil.example)',
          '>',
          '> Line 2 with &lt;img src="https://evil.example/a.png"&gt; and \\\\\\*literal\\\\\\*',
        ].join('\n'),
      );
      expect(md).toContain(
        [
          '**Note:**',
          'Note line 1: \\[click\\](javascript:alert(1)) & &lt;script&gt;alert(1)&lt;/script&gt;',
          'Note line 2: \\!\\[beacon\\](https://evil.example/n.png) \\_em\\_ \\~del\\~ \\`code\\`',
        ].join('\n'),
      );
      expect(md).not.toContain('<img');
      expect(md).not.toContain('<script>');
      expect(md).not.toContain('<https://');
    });

    it('sorts bookmarks and highlights deterministically by sectionIndex, characterOffset, createdAt, and id without mutating inputs', () => {
      const bookmarks: StoredBookmark[] = [
        makeBookmark({ id: 'bm-b', sectionIndex: 1, characterOffset: 10, createdAt: 200, snippet: 'S1-C10-T200-B' }),
        makeBookmark({ id: 'bm-a', sectionIndex: 1, characterOffset: 10, createdAt: 200, snippet: 'S1-C10-T200-A' }),
        makeBookmark({ id: 'bm-early', sectionIndex: 1, characterOffset: 10, createdAt: 100, snippet: 'S1-C10-T100' }),
        makeBookmark({ id: 'bm-offset', sectionIndex: 1, characterOffset: 2, createdAt: 999, snippet: 'S1-C2' }),
        makeBookmark({ id: 'bm-sec0', sectionIndex: 0, characterOffset: 500, createdAt: 999, snippet: 'S0-C500' }),
      ];
      const highlights: StoredHighlight[] = [
        makeHighlight({ id: 'hl-b', sectionIndex: 0, characterOffset: 50, createdAt: 300, text: 'H-S0-C50-T300-B' }),
        makeHighlight({ id: 'hl-a', sectionIndex: 0, characterOffset: 50, createdAt: 300, text: 'H-S0-C50-T300-A' }),
        makeHighlight({ id: 'hl-early', sectionIndex: 0, characterOffset: 50, createdAt: 100, text: 'H-S0-C50-T100' }),
        makeHighlight({ id: 'hl-sec2', sectionIndex: 2, characterOffset: 0, createdAt: 10, text: 'H-S2-C0' }),
        makeHighlight({ id: 'hl-offset', sectionIndex: 0, characterOffset: 5, createdAt: 999, text: 'H-S0-C5' }),
      ];
      const originalBookmarkIds = bookmarks.map((b) => b.id);
      const originalHighlightIds = highlights.map((h) => h.id);

      const md = formatAnnotationsMarkdown({
        title: 'Order Test',
        exportedAt: new Date('2026-01-02T00:00:00Z'),
        bookmarks,
        highlights,
      });

      expect(bookmarks.map((b) => b.id)).toEqual(originalBookmarkIds);
      expect(highlights.map((h) => h.id)).toEqual(originalHighlightIds);

      const bookmarkOrder = ['S0-C500', 'S1-C2', 'S1-C10-T100', 'S1-C10-T200-A', 'S1-C10-T200-B'];
      let prevIdx = -1;
      for (const marker of bookmarkOrder) {
        const idx = md.indexOf(marker);
        expect(idx).toBeGreaterThan(prevIdx);
        prevIdx = idx;
      }

      const highlightOrder = ['H-S0-C5', 'H-S0-C50-T100', 'H-S0-C50-T300-A', 'H-S0-C50-T300-B', 'H-S2-C0'];
      prevIdx = -1;
      for (const marker of highlightOrder) {
        const idx = md.indexOf(marker);
        expect(idx).toBeGreaterThan(prevIdx);
        prevIdx = idx;
      }
    });

    it('handles empty title, missing authors, and zero annotations gracefully', () => {
      const md = formatAnnotationsMarkdown({
        title: '   ',
        exportedAt: new Date('2026-01-02T00:00:00Z'),
        bookmarks: [],
        highlights: [],
      });

      expect(md).toBe('# Untitled book\n\n- **Exported:** 2026-01-02\n\n_No bookmarks or highlights saved._\n');
    });
  });

  describe('downloadMarkdownFile', () => {
    it('creates a UTF-8 Markdown Blob, clicks a temporary download anchor, removes it, and revokes the object URL', async () => {
      let createdBlob: Blob | null = null;
      const createObjectURL = vi.fn((obj: Blob | MediaSource) => {
        createdBlob = obj instanceof Blob ? obj : null;
        return 'blob:https://local.test/notes-123';
      });
      const revokeObjectURL = vi.fn();

      const appended: unknown[] = [];
      const click = vi.fn();
      const remove = vi.fn();
      const anchor = {
        href: '',
        download: '',
        rel: '',
        style: { display: '' },
        click,
        remove,
      };

      vi.stubGlobal('document', {
        createElement: vi.fn((tag: string) => {
          expect(tag).toBe('a');
          return anchor;
        }),
        body: {
          append: vi.fn((node: unknown) => {
            appended.push(node);
          }),
        },
      });
      vi.spyOn(URL, 'createObjectURL').mockImplementation(createObjectURL);
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revokeObjectURL);

      downloadMarkdownFile('moby-dick-notes.md', '# Moby-Dick\n');

      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(createdBlob).toBeInstanceOf(Blob);
      expect(createdBlob!.type).toBe('text/markdown;charset=utf-8');
      expect(await createdBlob!.text()).toBe('# Moby-Dick\n');

      expect(anchor.href).toBe('blob:https://local.test/notes-123');
      expect(anchor.download).toBe('moby-dick-notes.md');
      expect(anchor.rel).toBe('noopener');
      expect(anchor.style.display).toBe('none');
      expect(appended).toEqual([anchor]);
      expect(click).toHaveBeenCalledTimes(1);
      expect(remove).toHaveBeenCalledTimes(1);
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:https://local.test/notes-123');
    });

    it('still cleans up the anchor and revokes the object URL if click throws', () => {
      const revokeObjectURL = vi.fn();
      const remove = vi.fn();
      const anchor = {
        href: '',
        download: '',
        rel: '',
        style: { display: '' },
        click: vi.fn(() => {
          throw new Error('click blocked');
        }),
        remove,
      };

      vi.stubGlobal('document', {
        createElement: vi.fn(() => anchor),
        body: { append: vi.fn() },
      });
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:https://local.test/notes-err');
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revokeObjectURL);

      expect(() => downloadMarkdownFile('book-notes.md', '# Book\n')).toThrow('click blocked');
      expect(remove).toHaveBeenCalledTimes(1);
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:https://local.test/notes-err');
    });
  });
});
