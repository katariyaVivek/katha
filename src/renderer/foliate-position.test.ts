import { describe, expect, it } from 'vitest';
import { analyzeStory } from '../analysis';
import type { BookMetadata, BookPosition, SectionInfo } from './contract';
import { createPositionTracker } from './foliate-position';
import { EXCLUDED_SEARCH_TAGS } from './foliate-search';
import { NON_CONTENT_TAG_NAMES } from './non-content-tags';
import type { EPUB } from './vendor/foliate-js/epub.js';

interface TestNode {
  readonly nodeType: 1 | 3;
  readonly nodeName: string;
  readonly localName?: string;
  readonly tagName?: string;
  readonly nodeValue: string | null;
  readonly childNodes: TestNode[];
  parentNode: TestNode | null;
  readonly textContent: string;
  getAttribute?(name: string): string | null;
}

interface TestDocument {
  readonly documentElement: TestNode | null;
  readonly body: TestNode | null;
}

function makeText(value: string): TestNode {
  return {
    nodeType: 3,
    nodeName: '#text',
    nodeValue: value,
    childNodes: [],
    parentNode: null,
    get textContent() {
      return this.nodeValue ?? '';
    },
  };
}

function makeEl(
  tag: string,
  children: Array<TestNode | string> = [],
  options: {
    lang?: string;
    className?: string;
    role?: string;
    epubType?: string;
    omitLocalName?: boolean;
    omitTagName?: boolean;
  } = {},
): TestNode {
  const childNodes = children.map((child) => (typeof child === 'string' ? makeText(child) : child));
  const el: TestNode = {
    nodeType: 1,
    nodeName: tag.toUpperCase(),
    ...(options.omitLocalName ? {} : { localName: tag }),
    ...(options.omitTagName ? {} : { tagName: tag.toUpperCase() }),
    nodeValue: null,
    childNodes,
    parentNode: null,
    get textContent() {
      return this.childNodes.map((child) => child.textContent).join('');
    },
    getAttribute(name: string) {
      if (name === 'lang' && options.lang !== undefined) {
        return options.lang;
      }
      if (name === 'class' && options.className !== undefined) {
        return options.className;
      }
      if (name === 'role' && options.role !== undefined) {
        return options.role;
      }
      if (name === 'epub:type' && options.epubType !== undefined) {
        return options.epubType;
      }
      return null;
    },
  };
  for (const child of childNodes) {
    child.parentNode = el;
  }
  return el;
}

function makeDoc(bodyChildren: Array<TestNode | string>, headChildren: Array<TestNode | string> = []): Document {
  const head = makeEl('head', headChildren);
  const body = makeEl('body', bodyChildren);
  const html = makeEl('html', [head, body], { lang: 'en' });
  const doc: TestDocument = {
    documentElement: html,
    body,
  };
  return doc as unknown as Document;
}

function createTrackerForDocs(docs: readonly unknown[], sectionTitles?: readonly string[]) {
  const sections: SectionInfo[] = docs.map((_, index) => ({
    index,
    id: `ch${index + 1}`,
    title: sectionTitles?.[index] ?? `Chapter ${index + 1}`,
    href: `ch${index + 1}.xhtml`,
    linear: true,
  }));

  const book = {
    sections: docs.map((doc, index) => ({
      id: `ch${index + 1}`,
      cfi: `epubcfi(/6/${(index + 1) * 2}[ch${index + 1}])`,
      linear: 'yes',
      createDocument: async () => doc as Document,
    })),
  } as unknown as EPUB;

  const metadata: BookMetadata = {
    title: 'Test Book',
    authors: ['Test Author'],
    language: 'en',
  };

  const initialPosition: BookPosition = {
    sectionIndex: 0,
    characterOffset: 0,
  };

  return createPositionTracker({
    book,
    sections,
    metadata,
    initialPosition,
    isClosed: () => false,
    assertOpen: () => {},
  });
}

describe('foliate-position non-content element filtering', () => {
  it('excludes <style>, <script>, <template>, <noscript>, and <iframe> text from readPrefixText, readSnippetAt, and readSectionSentences', async () => {
    const cleanDoc = makeDoc([
      makeEl('p', ['First visible sentence. Second visible sentence.']),
      makeEl('p', ['Third visible sentence.']),
    ]);

    const hostileDoc = makeDoc(
      [
        makeEl('style', ['.secret { color: red; }']),
        makeEl('script', ['window.__pwned = "SECRET_SCRIPT";']),
        makeEl('template', [makeEl('p', ['HIDDEN_TEMPLATE_SPOILER'])]),
        makeEl('noscript', ['HIDDEN_NOSCRIPT_FALLBACK']),
        makeEl('iframe', ['HIDDEN_IFRAME_FALLBACK']),
        makeEl('p', ['First visible sentence. Second visible sentence.']),
        makeEl('script', ['const laterSecret = "MID_CHAPTER_SCRIPT";']),
        makeEl('p', ['Third visible sentence.']),
      ],
      [makeEl('title', ['HEAD_TITLE_TEXT'])],
    );

    const cleanTracker = createTrackerForDocs([cleanDoc]);
    const hostileTracker = createTrackerForDocs([hostileDoc]);

    const midOffset = 'First visible sentence. '.length;
    const endOffset = 'First visible sentence. Second visible sentence.Third visible sentence.'.length;

    const cleanPrefix = await cleanTracker.readPrefixText({ sectionIndex: 0, characterOffset: midOffset });
    const hostilePrefix = await hostileTracker.readPrefixText({ sectionIndex: 0, characterOffset: midOffset });
    expect(hostilePrefix.text).toBe(cleanPrefix.text);
    expect(hostilePrefix.text).toBe('First visible sentence. ');

    const cleanFullPrefix = await cleanTracker.readPrefixText({ sectionIndex: 0, characterOffset: endOffset });
    const hostileFullPrefix = await hostileTracker.readPrefixText({ sectionIndex: 0, characterOffset: endOffset });
    expect(hostileFullPrefix.text).toBe(cleanFullPrefix.text);
    expect(hostileFullPrefix.text).not.toContain('secret');
    expect(hostileFullPrefix.text).not.toContain('SECRET_SCRIPT');
    expect(hostileFullPrefix.text).not.toContain('HIDDEN_TEMPLATE_SPOILER');
    expect(hostileFullPrefix.text).not.toContain('HIDDEN_NOSCRIPT_FALLBACK');
    expect(hostileFullPrefix.text).not.toContain('HIDDEN_IFRAME_FALLBACK');
    expect(hostileFullPrefix.text).not.toContain('MID_CHAPTER_SCRIPT');
    expect(hostileFullPrefix.text).not.toContain('HEAD_TITLE_TEXT');

    const cleanSnippet = await cleanTracker.readSnippetAt({ sectionIndex: 0, characterOffset: midOffset });
    const hostileSnippet = await hostileTracker.readSnippetAt({ sectionIndex: 0, characterOffset: midOffset });
    expect(hostileSnippet).toBe(cleanSnippet);
    expect(hostileSnippet).toContain('Second visible sentence.');

    const cleanSentences = await cleanTracker.readSectionSentences({ sectionIndex: 0, characterOffset: 0 });
    const hostileSentences = await hostileTracker.readSectionSentences({ sectionIndex: 0, characterOffset: 0 });
    expect(hostileSentences).toEqual(cleanSentences);
  });

  it('excludes all non-content and active tags case-insensitively across localName, tagName, and nodeName', async () => {
    const excludedTags = [
      'head',
      'title',
      'script',
      'style',
      'noscript',
      'template',
      'iframe',
      'object',
      'embed',
      'applet',
      'noembed',
      'noframes',
      'frame',
      'frameset',
      'base',
      'foreignobject',
      'xmp',
      'plaintext',
    ] as const;

    const hostileChildren: TestNode[] = [
      ...excludedTags.map((tag) => makeEl(tag, [`LEAK_${tag.toUpperCase()}`])),
      // Case-insensitive checks with missing localName / tagName
      makeEl('SCRIPT', ['LEAK_UPPER_TAGNAME'], { omitLocalName: true }),
      makeEl('Style', ['LEAK_NODENAME_ONLY'], { omitLocalName: true, omitTagName: true }),
      makeEl('foreignObject', [makeEl('div', ['LEAK_FOREIGN_OBJECT'])]),
      makeEl('p', ['Clean prose only.']),
    ];

    const tracker = createTrackerForDocs([makeDoc(hostileChildren)]);
    const prefix = await tracker.readPrefixText({ sectionIndex: 0, characterOffset: 1000 });
    const snippet = await tracker.readSnippetAt({ sectionIndex: 0, characterOffset: 0 });
    const sentences = await tracker.readSectionSentences({ sectionIndex: 0, characterOffset: 0 });

    expect(prefix.text).toBe('Clean prose only.');
    expect(snippet).toBe('Clean prose only.');
    expect(sentences).toEqual([
      {
        sectionIndex: 0,
        startOffset: 0,
        endOffset: 'Clean prose only.'.length,
        text: 'Clean prose only.',
        language: 'en',
      },
    ]);

    expect(EXCLUDED_SEARCH_TAGS).toBe(NON_CONTENT_TAG_NAMES);
    for (const tag of excludedTags) {
      expect(EXCLUDED_SEARCH_TAGS.has(tag)).toBe(true);
    }
  });

  it('never falls back to raw textContent when a real DOM tree contains only excluded elements', async () => {
    const scriptOnlyDoc = makeDoc([
      makeEl('style', ['body { display: none; }']),
      makeEl('script', ['alert("hidden")']),
      makeEl('template', ['Hidden template content']),
    ]);
    expect(scriptOnlyDoc.body?.textContent).toContain('alert("hidden")');

    const tracker = createTrackerForDocs([scriptOnlyDoc]);
    const prefix = await tracker.readPrefixText({ sectionIndex: 0, characterOffset: 500 });
    const snippet = await tracker.readSnippetAt({ sectionIndex: 0, characterOffset: 0 });
    const sentences = await tracker.readSectionSentences({ sectionIndex: 0, characterOffset: 0 });

    expect(prefix.text).toBe('');
    expect(snippet).toBe('');
    expect(sentences).toEqual([]);
  });

  it('preserves fallback compatibility for minimal mock documents without childNodes', async () => {
    const minimalMockDoc = { body: { textContent: 'Minimal stub prose.' } };
    const tracker = createTrackerForDocs([minimalMockDoc]);

    const prefix = await tracker.readPrefixText({ sectionIndex: 0, characterOffset: 100 });
    const snippet = await tracker.readSnippetAt({ sectionIndex: 0, characterOffset: 0 });
    const sentences = await tracker.readSectionSentences({ sectionIndex: 0, characterOffset: 0 });

    expect(prefix.text).toBe('Minimal stub prose.');
    expect(snippet).toBe('Minimal stub prose.');
    expect(sentences).toHaveLength(1);
    expect(sentences[0]?.text).toBe('Minimal stub prose.');
  });

  it('preserves language runs on clean chapters with inline language switches', async () => {
    const bilingualDoc = makeDoc([
      makeEl('p', [
        'Hello world. ',
        makeEl('span', ['Bonjour le monde.'], { lang: 'fr' }),
      ]),
    ]);
    const tracker = createTrackerForDocs([bilingualDoc]);
    const sentences = await tracker.readSectionSentences({ sectionIndex: 0, characterOffset: 0 });

    expect(sentences).toEqual([
      {
        sectionIndex: 0,
        startOffset: 0,
        endOffset: 'Hello world.'.length,
        text: 'Hello world.',
        language: 'en',
      },
      {
        sectionIndex: 0,
        startOffset: 'Hello world. '.length,
        endOffset: 'Hello world. Bonjour le monde.'.length,
        text: 'Bonjour le monde.',
        language: 'fr',
      },
    ]);
  });

  it('marks figure captions, role="figure", caption/credit/illustration classes, and epub:type ranges as excluded while keeping body prose characters', async () => {
    const captionHeavyDoc = makeDoc([
      makeEl('section', [
        makeEl('figure', [
          makeEl('figcaption', [
            'Maren Halstead at the stone pier. [Copyright 1894 by Alder & Pine.]\n',
          ]),
        ]),
        makeEl('p', [
          makeEl('span', ['M'], { className: 'dropcap' }),
          'aren Halstead carried the brass lantern along the stone pier.\n',
        ]),
        makeEl(
          'div',
          [
            makeEl('p', ['Corbin Vane on the quay. [Copyright 1894 by Alder & Pine.]\n']),
          ],
          { role: 'figure' },
        ),
        makeEl('p', ['"Wait for the tide," said Corbin Vane to Maren Halstead.\n'], {
          className: 'smallcaps',
        }),
        makeEl(
          'div',
          [
            makeEl('p', ['Frontispiece by Theodore Vance. [Copyright 1894 by Alder & Pine.]\n'], {
              className: 'caption',
            }),
          ],
          { className: 'figcenter' },
        ),
        makeEl('p', ['Illustration credit: Herbert Bellamy.\n'], { className: 'img-credit' }),
        makeEl('aside', ['Tamsin Rowan sketched in ink. [Copyright 1894 by Alder & Pine.]\n'], {
          epubType: 'caption',
        }),
        makeEl('p', ['Engraved by Herbert Bellamy for Alder & Pine.\n'], {
          epubType: 'credit',
        }),
        makeEl('div', ['Tamsin Rowan standing by the harbour bell.\n'], {
          epubType: 'illustration',
        }),
        makeEl('p', ['Corbin Vane nodded to Maren Halstead before checking the moorings.\n']),
      ], { epubType: 'chapter' }),
    ]);

    const tracker = createTrackerForDocs([captionHeavyDoc]);
    const prefix = await tracker.readPrefixText({ sectionIndex: 0, characterOffset: 10000 });

    expect(prefix.excludedRanges).toBeDefined();
    expect(prefix.excludedRanges!.length).toBeGreaterThan(0);

    const analysis = analyzeStory({
      text: prefix.text,
      excludedRanges: prefix.excludedRanges,
    });
    const names = analysis.characters.map((c) => c.mainName.toLowerCase());

    // Real body-text characters are discovered with body-only mention counts
    const maren = analysis.characters.find((c) => c.mainName.toLowerCase().includes('maren halstead'));
    const corbin = analysis.characters.find((c) => c.mainName.toLowerCase().includes('corbin vane'));
    expect(maren).toBeDefined();
    expect(corbin).toBeDefined();
    expect(maren!.mentionCount).toBe(3);
    expect(corbin!.mentionCount).toBe(2);
    // First appearance offset must point to body text, not the leading <figcaption>
    expect(maren!.firstAppearanceOffset).toBeGreaterThan(
      prefix.text.indexOf('[Copyright 1894 by Alder & Pine.]'),
    );

    // Captions, credits, publishers, illustrators, and caption-only characters are excluded
    expect(names.some((n) => n.includes('copyright'))).toBe(false);
    expect(names.some((n) => n.includes('alder'))).toBe(false);
    expect(names.some((n) => n.includes('pine'))).toBe(false);
    expect(names.some((n) => n.includes('theodore'))).toBe(false);
    expect(names.some((n) => n.includes('herbert'))).toBe(false);
    expect(names.some((n) => n.includes('tamsin'))).toBe(false);
    expect(names.some((n) => n.includes('frontispiece'))).toBe(false);
  });
});

describe('foliate-position handleRelocate visibleEndOffset for roll and standard modes', () => {
  it('computes an increasing visibleEndOffset as a roll chapter scrolls without exposing off-screen text', async () => {
    const p1Text = 'Jim Hawkins stood by the inn door. ';
    const p2Text = 'Billy Bones slammed his sea-chest onto the floor. ';
    const p3Text = 'Long John Silver whispered a secret plan in the dark.';

    const p1TextNode = makeText(p1Text);
    const p2TextNode = makeText(p2Text);
    const p3TextNode = makeText(p3Text);
    const doc = makeDoc([makeEl('p', [p1TextNode]), makeEl('p', [p2TextNode]), makeEl('p', [p3TextNode])]);

    const makeRange = (
      startContainer: TestNode,
      startOffset: number,
      endContainer: TestNode,
      endOffset: number,
    ): Range =>
      ({
        startContainer,
        startOffset,
        endContainer,
        endOffset,
      }) as unknown as Range;

    const attachOwnerDoc = (node: TestNode): void => {
      (node as unknown as { ownerDocument: Document }).ownerDocument = doc;
      for (const child of node.childNodes) {
        attachOwnerDoc(child);
      }
    };
    attachOwnerDoc((doc as unknown as TestDocument).documentElement!);

    (doc as unknown as { createRange: () => unknown }).createRange = () => {
      const range = {
        startContainer: doc.body as unknown as TestNode,
        startOffset: 0,
        endContainer: doc.body as unknown as TestNode,
        endOffset: 0,
        setStart(node: TestNode, offset: number) {
          range.startContainer = node;
          range.startOffset = offset;
        },
        setEnd(node: TestNode, offset: number) {
          range.endContainer = node;
          range.endOffset = offset;
        },
        collapse(toStart = false) {
          if (toStart) {
            range.endContainer = range.startContainer;
            range.endOffset = range.startOffset;
          } else {
            range.startContainer = range.endContainer;
            range.startOffset = range.endOffset;
          }
        },
      };
      return range;
    };

    const positions: BookPosition[] = [];
    const tracker = createPositionTracker({
      book: {
        sections: [
          {
            id: 'ch1',
            cfi: 'epubcfi(/6/2[ch1])',
            linear: 'yes',
            createDocument: async () => doc,
          },
        ],
      } as unknown as EPUB,
      sections: [{ index: 0, id: 'ch1', title: 'Chapter 1', href: 'ch1.xhtml', linear: true }],
      metadata: { title: 'Treasure Island', authors: ['R. L. Stevenson'], language: 'en' },
      initialPosition: { sectionIndex: 0, characterOffset: 0 },
      onPositionChange: (pos) => positions.push(pos),
      isClosed: () => false,
      assertOpen: () => {},
    });

    // Viewport [0, 400]: only p1 is visible
    tracker.handleRelocate({
      index: 0,
      fraction: 0,
      range: makeRange(p1TextNode, 0, p1TextNode, p1Text.length),
    });
    const posTop = positions[positions.length - 1]!;
    expect(posTop.visibleEndOffset).toBe(p1Text.length);

    const prefixTop = await tracker.readPrefixText({
      sectionIndex: 0,
      characterOffset: posTop.visibleEndOffset!,
    });
    expect(prefixTop.text).toContain('Jim Hawkins');
    expect(prefixTop.text).not.toContain('Billy Bones');
    expect(prefixTop.text).not.toContain('Long John Silver');

    // Viewport [250, 700]: p2 enters viewport, p3 still off-screen
    tracker.handleRelocate({
      index: 0,
      fraction: 0.4,
      range: makeRange(p1TextNode, 12, p2TextNode, p2Text.length),
    });
    const posMid = positions[positions.length - 1]!;
    expect(posMid.visibleEndOffset).toBe((p1Text + p2Text).length);
    expect(posMid.visibleEndOffset!).toBeGreaterThan(posTop.visibleEndOffset!);

    const prefixMid = await tracker.readPrefixText({
      sectionIndex: 0,
      characterOffset: posMid.visibleEndOffset!,
    });
    expect(prefixMid.text).toContain('Billy Bones');
    expect(prefixMid.text).not.toContain('Long John Silver');

    // Viewport [600, 1200]: p3 enters viewport
    tracker.handleRelocate({
      index: 0,
      fraction: 0.8,
      range: makeRange(p2TextNode, 0, p3TextNode, p3Text.length),
    });
    const posBottom = positions[positions.length - 1]!;
    expect(posBottom.visibleEndOffset).toBe((p1Text + p2Text + p3Text).length);
    expect(posBottom.visibleEndOffset!).toBeGreaterThan(posMid.visibleEndOffset!);
  });
});
