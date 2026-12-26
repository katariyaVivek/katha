import { describe, expect, it } from 'vitest';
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
});
