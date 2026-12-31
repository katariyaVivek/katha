import { describe, expect, it } from 'vitest';
import { MAX_CFI_LENGTH } from '../storage/library-db';
import { extractPrefixText } from './contract';
import {
  buildSentencePosition,
  computeSectionCharacterOffset,
  extractSectionSentences,
  findSentenceStartOffset,
  resolveCharacterOffsetRangeInDocument,
  resolveSentenceRangeInDocument,
  snapRangeToSentenceStart,
} from './sentence-anchor';

interface FakeNode {
  readonly nodeType: number;
  readonly nodeName: string;
  readonly localName?: string;
  nodeValue?: string;
  parentNode: FakeNode | null;
  ownerDocument: FakeDocument;
  readonly childNodes: FakeNode[];
  readonly textContent: string;
  id?: string;
}

interface FakeRange {
  startContainer: FakeNode;
  startOffset: number;
  endContainer: FakeNode;
  endOffset: number;
  collapsed: boolean;
  setStart(node: FakeNode, offset: number): void;
  setEnd(node: FakeNode, offset: number): void;
  collapse(toStart?: boolean): void;
}

interface FakeDocument {
  documentElement: FakeNode;
  body: FakeNode;
  createRange(): FakeRange;
}

function createFakeDom(buildBody: (createEl: (tag: string, children: FakeNode[]) => FakeNode, createText: (value: string) => FakeNode) => FakeNode): FakeDocument {
  const doc: FakeDocument = {
    documentElement: null as unknown as FakeNode,
    body: null as unknown as FakeNode,
    createRange() {
      const r: FakeRange = {
        startContainer: doc.body,
        startOffset: 0,
        endContainer: doc.body,
        endOffset: 0,
        collapsed: true,
        setStart(node: FakeNode, offset: number) {
          r.startContainer = node;
          r.startOffset = offset;
          r.collapsed = r.startContainer === r.endContainer && r.startOffset === r.endOffset;
        },
        setEnd(node: FakeNode, offset: number) {
          r.endContainer = node;
          r.endOffset = offset;
          r.collapsed = r.startContainer === r.endContainer && r.startOffset === r.endOffset;
        },
        collapse(toStart = false) {
          if (toStart) {
            r.endContainer = r.startContainer;
            r.endOffset = r.startOffset;
          } else {
            r.startContainer = r.endContainer;
            r.startOffset = r.endOffset;
          }
          r.collapsed = true;
        },
      };
      return r;
    },
  };

  const createText = (value: string): FakeNode => ({
    nodeType: 3,
    nodeName: '#text',
    nodeValue: value,
    parentNode: null,
    ownerDocument: doc,
    childNodes: [],
    get textContent() {
      return this.nodeValue ?? '';
    },
  });

  const createEl = (tag: string, children: FakeNode[]): FakeNode => {
    const el: FakeNode = {
      nodeType: 1,
      nodeName: tag.toUpperCase(),
      localName: tag.toLowerCase(),
      parentNode: null,
      ownerDocument: doc,
      childNodes: children,
      get textContent() {
        return this.childNodes.map((c) => c.textContent).join('');
      },
    };
    for (const child of children) {
      child.parentNode = el;
    }
    return el;
  };

  const head = createEl('head', []);
  const body = buildBody(createEl, createText);
  const html = createEl('html', [head, body]);
  doc.documentElement = html;
  doc.body = body;
  return doc;
}

describe('sentence-anchor', () => {
  it('snaps mid-sentence offsets and inter-sentence whitespace to the containing sentence start', () => {
    const paragraph = 'First sentence. Second sentence! Third sentence?';
    const secondIdx = paragraph.indexOf('Second');
    const thirdIdx = paragraph.indexOf('Third');

    // Inside first sentence -> 0
    expect(findSentenceStartOffset(paragraph, 6, 'en')).toBe(0);
    // On the space right after "First sentence." -> advances to "Second sentence!"
    expect(findSentenceStartOffset(paragraph, secondIdx - 1, 'en')).toBe(secondIdx);
    // Mid-way through second sentence -> start of "Second sentence!"
    expect(findSentenceStartOffset(paragraph, secondIdx + 8, 'en')).toBe(secondIdx);
    // Mid-way through third sentence -> start of "Third sentence?"
    expect(findSentenceStartOffset(paragraph, thirdIdx + 4, 'en')).toBe(thirdIdx);
  });

  it('snaps across inline elements within the same paragraph block and computes accurate characterOffset', () => {
    let emText!: FakeNode;
    let tailText!: FakeNode;
    const doc = createFakeDom((el, text) =>
      el('body', [
        text('\n  '),
        el('h1', [text('Chapter 1')]),
        text('\n  '),
        el('p', [
          text('The bells rang softly. '),
          el('em', [(emText = text('Lanterns'))]),
          (tailText = text(' flickered along the quay. Fog settled over the pier.')),
        ]),
        text('\n'),
      ]),
    );

    // Point into the middle of "Lanterns flickered along the quay." inside tailText
    const visibleRange = doc.createRange();
    visibleRange.setStart(tailText, 12); // inside "along"
    visibleRange.setEnd(tailText, 20);

    const anchor = snapRangeToSentenceStart(visibleRange as unknown as Range, 'en');
    expect(anchor).not.toBeNull();
    // Should snap back across <em> to the start of "Lanterns"
    expect(anchor!.node).toBe(emText as unknown as Text);
    expect(anchor!.offset).toBe(0);
    expect(anchor!.range.collapsed).toBe(true);

    const charOffset = computeSectionCharacterOffset(
      doc as unknown as Document,
      anchor!.node,
      anchor!.offset,
    );
    const trimmedBody = doc.body.textContent.trim();
    expect(trimmedBody.slice(charOffset)).toMatch(/^Lanterns flickered along the quay\./);

    // Build full sentence position with CFI
    const pos = buildSentencePosition(
      0,
      'epubcfi(/6/4[ch1])',
      visibleRange as unknown as Range,
      'en',
    );
    expect(pos.sectionIndex).toBe(0);
    expect(pos.characterOffset).toBe(charOffset);
    expect(pos.cfi).toBeDefined();
    expect(pos.cfi).toMatch(/^epubcfi\(\/6\/4\[ch1\]!\/4\//);
  });

  it('preserves the no-spoiler invariant with extractPrefixText when later text is appended', () => {
    let targetText!: FakeNode;
    const buildDoc = (extraText: string) =>
      createFakeDom((el, text) =>
        el('body', [
          text('  '),
          el('p', [
            (targetText = text(`Opening sentence. Second sentence here.${extraText}`)),
          ]),
        ]),
      );

    const docShort = buildDoc('');
    const rangeShort = docShort.createRange();
    rangeShort.setStart(targetText, 25); // mid "Second sentence here."
    rangeShort.collapse(true);
    const posShort = buildSentencePosition(0, 'epubcfi(/6/4)', rangeShort as unknown as Range, 'en');
    const prefixShort = extractPrefixText([docShort.body.textContent.trim()], posShort);

    const docLong = buildDoc(' Spoiler reveal in a later sentence!');
    const rangeLong = docLong.createRange();
    rangeLong.setStart(targetText, 25);
    rangeLong.collapse(true);
    const posLong = buildSentencePosition(0, 'epubcfi(/6/4)', rangeLong as unknown as Range, 'en');
    const prefixLong = extractPrefixText([docLong.body.textContent.trim()], posLong);

    expect(posLong.characterOffset).toBe(posShort.characterOffset);
    expect(posLong.cfi).toBe(posShort.cfi);
    expect(prefixLong.text).toBe(prefixShort.text);
    expect(prefixLong.text).toBe('Opening sentence. ');
    expect(prefixLong.text).not.toContain('Spoiler');
  });

  it('omits oversized CFI generated from a hostile 5.24 MB element id while preserving sectionIndex and characterOffset', () => {
    let hostilePara!: FakeNode;
    let targetText!: FakeNode;
    const doc = createFakeDom((el, text) =>
      el('body', [
        el('p', [text('First sentence. ')]),
        (hostilePara = el('p', [(targetText = text('Second sentence inside hostile element.'))])),
      ]),
    );
    hostilePara.id = 'a'.repeat(5_242_880); // 5.24 MB hostile id

    const visibleRange = doc.createRange();
    visibleRange.setStart(targetText, 7);
    visibleRange.setEnd(targetText, 15);

    const pos = buildSentencePosition(
      2,
      'epubcfi(/6/8[ch3])',
      visibleRange as unknown as Range,
      'en',
    );

    expect(pos.sectionIndex).toBe(2);
    expect(pos.characterOffset).toBe('First sentence. '.length);
    expect(pos.cfi).toBeUndefined();
  });

  it('omits oversized spine sectionCfi (> MAX_CFI_LENGTH) both with and without visibleRange and preserves exact boundary lengths', () => {
    let targetText!: FakeNode;
    const doc = createFakeDom((el, text) =>
      el('body', [el('p', [(targetText = text('Boundary sentence check.'))])]),
    );
    const range = doc.createRange();
    range.setStart(targetText, 5);
    range.collapse(true);

    // Oversized spine sectionCfi (> 2048 chars)
    const oversizedSectionCfi = `epubcfi(/6/4[${'s'.repeat(MAX_CFI_LENGTH)}])`;
    const posWithRange = buildSentencePosition(1, oversizedSectionCfi, range as unknown as Range, 'en');
    expect(posWithRange.sectionIndex).toBe(1);
    expect(posWithRange.characterOffset).toBe(0);
    expect(posWithRange.cfi).toBeUndefined();

    const posWithoutRange = buildSentencePosition(1, oversizedSectionCfi, null, 'en');
    expect(posWithoutRange.sectionIndex).toBe(1);
    expect(posWithoutRange.characterOffset).toBe(0);
    expect(posWithoutRange.cfi).toBeUndefined();

    // Exact MAX_CFI_LENGTH (2048) is preserved; MAX_CFI_LENGTH + 1 (2049) is omitted
    const prefix = 'epubcfi(/6/4[';
    const suffix = '])';
    const exactIdLen = MAX_CFI_LENGTH - prefix.length - suffix.length;
    const exactCfi = `${prefix}${'b'.repeat(exactIdLen)}${suffix}`;
    expect(exactCfi.length).toBe(MAX_CFI_LENGTH);
    expect(buildSentencePosition(0, exactCfi, null, 'en').cfi).toBe(exactCfi);

    const overByOneCfi = `${prefix}${'b'.repeat(exactIdLen + 1)}${suffix}`;
    expect(overByOneCfi.length).toBe(MAX_CFI_LENGTH + 1);
    expect(buildSentencePosition(0, overByOneCfi, null, 'en').cfi).toBeUndefined();
  });

  it('extracts ordered section sentences from arbitrary characterOffset values', () => {
    const text = 'First sentence. Second sentence! Third sentence?';
    const secondStart = text.indexOf('Second');
    const thirdStart = text.indexOf('Third');

    // From offset 0 -> all three sentences with exact offsets and language
    const all = extractSectionSentences(1, text, 0, 'en');
    expect(all).toEqual([
      { sectionIndex: 1, startOffset: 0, endOffset: 15, text: 'First sentence.', language: 'en' },
      { sectionIndex: 1, startOffset: secondStart, endOffset: secondStart + 16, text: 'Second sentence!', language: 'en' },
      { sectionIndex: 1, startOffset: thirdStart, endOffset: text.length, text: 'Third sentence?', language: 'en' },
    ]);

    // Mid-sentence inside sentence 2 -> starts at sentence 2 boundary
    const fromMidSecond = extractSectionSentences(1, text, secondStart + 5, 'en');
    expect(fromMidSecond.map((s) => s.text)).toEqual(['Second sentence!', 'Third sentence?']);
    expect(fromMidSecond[0]?.startOffset).toBe(secondStart);

    // Inter-sentence whitespace before sentence 3 -> starts at sentence 3
    const fromWhitespace = extractSectionSentences(1, text, thirdStart - 1, 'en');
    expect(fromWhitespace.map((s) => s.text)).toEqual(['Third sentence?']);

    // At or past text length -> starts at last sentence
    const fromEnd = extractSectionSentences(1, text, text.length + 50, 'en');
    expect(fromEnd.map((s) => s.text)).toEqual(['Third sentence?']);

    // Empty / whitespace-only text -> empty array
    expect(extractSectionSentences(0, '   \n\t  ', 0, 'en')).toEqual([]);
  });

  it('falls back to deterministic regex segmentation when Intl.Segmenter is unavailable', () => {
    const originalSegmenter = Intl.Segmenter;
    try {
      Reflect.set(Intl, 'Segmenter', undefined);
      const text = 'Alpha one. "Beta two!" Gamma three?';
      const betaStart = text.indexOf('"Beta');
      const sentences = extractSectionSentences(0, text, betaStart + 3);
      expect(sentences.map((s) => s.text)).toEqual(['"Beta two!"', 'Gamma three?']);
      expect(sentences[0]?.startOffset).toBe(betaStart);
      expect(sentences[0]?.language).toBeUndefined();
    } finally {
      Reflect.set(Intl, 'Segmenter', originalSegmenter);
    }
  });

  it('ignores non-content elements in computeSectionCharacterOffset and range resolution', () => {
    let cleanFirst!: FakeNode;
    let cleanSecond!: FakeNode;
    const cleanDoc = createFakeDom((el, text) =>
      el('body', [
        el('p', [(cleanFirst = text('First sentence. '))]),
        el('p', [(cleanSecond = text('Second sentence.'))]),
      ]),
    );

    let hostileFirst!: FakeNode;
    let hostileSecond!: FakeNode;
    const hostileDoc = createFakeDom((el, text) =>
      el('body', [
        el('style', [text('.hidden { color: red; }')]),
        el('script', [text('window.__evil = true;')]),
        el('template', [el('p', [text('Hidden template text.')])]),
        el('noscript', [text('Noscript fallback.')]),
        el('iframe', [text('Iframe fallback.')]),
        el('p', [(hostileFirst = text('First sentence. '))]),
        el('object', [text('Object fallback.')]),
        el('p', [(hostileSecond = text('Second sentence.'))]),
      ]),
    );

    const cleanFirstOffset = computeSectionCharacterOffset(cleanDoc as unknown as Document, cleanFirst as unknown as Node, 6);
    const hostileFirstOffset = computeSectionCharacterOffset(hostileDoc as unknown as Document, hostileFirst as unknown as Node, 6);
    expect(hostileFirstOffset).toBe(cleanFirstOffset);
    expect(hostileFirstOffset).toBe(6);

    const cleanSecondOffset = computeSectionCharacterOffset(cleanDoc as unknown as Document, cleanSecond as unknown as Node, 0);
    const hostileSecondOffset = computeSectionCharacterOffset(hostileDoc as unknown as Document, hostileSecond as unknown as Node, 0);
    expect(hostileSecondOffset).toBe(cleanSecondOffset);
    expect(hostileSecondOffset).toBe('First sentence. '.length);

    // Element-level anchor offset before second paragraph skips non-content siblings
    const elementAnchorOffset = computeSectionCharacterOffset(
      hostileDoc as unknown as Document,
      hostileDoc.body as unknown as Node,
      7,
    );
    expect(elementAnchorOffset).toBe('First sentence. '.length);

    // resolveSentenceRangeInDocument maps exact sentence offsets to visible text nodes
    const sentenceRange = resolveSentenceRangeInDocument(hostileDoc as unknown as Document, {
      startOffset: 'First sentence. '.length,
      endOffset: 'First sentence. Second sentence.'.length,
      text: 'Second sentence.',
    });
    expect(sentenceRange).not.toBeNull();
    expect(sentenceRange?.startContainer).toBe(hostileSecond);
    expect(sentenceRange?.startOffset).toBe(0);
    expect(sentenceRange?.endContainer).toBe(hostileSecond);
    expect(sentenceRange?.endOffset).toBe('Second sentence.'.length);

    // resolveCharacterOffsetRangeInDocument maps characterOffset 0 to visible prose, not <style>
    const charRange = resolveCharacterOffsetRangeInDocument(hostileDoc as unknown as Document, 0);
    expect(charRange).not.toBeNull();
    expect(charRange?.startContainer).toBe(hostileFirst);
    expect(charRange?.startOffset).toBe(0);
  });

  it('skips prose substring matching for image and math synthetic speech items', () => {
    let introText!: FakeNode;
    let mathX!: FakeNode;
    let mathPlus!: FakeNode;
    let mathY!: FakeNode;
    const doc = createFakeDom((createEl, createText) => {
      introText = createText('See Figure 1 and recall x plus y before reading further. ');
      mathX = createText('x');
      mathPlus = createText('+');
      mathY = createText('y');
      return createEl('body', [
        createEl('p', [introText]),
        createEl('img', []),
        createEl('math', []),
        createEl('math', [createEl('mi', [mathX]), createEl('mo', [mathPlus]), createEl('mi', [mathY])]),
      ]);
    });

    const introLen = (introText.nodeValue ?? '').length;

    // Image alt text matching earlier prose must return null instead of matching prose
    const imageRange = resolveSentenceRangeInDocument(doc as unknown as Document, {
      startOffset: introLen,
      endOffset: introLen,
      text: 'Figure 1',
      kind: 'image',
    });
    expect(imageRange).toBeNull();

    // Empty <math alttext="..."> (startOffset === endOffset) whose speech text appears in earlier prose returns null
    const emptyMathRange = resolveSentenceRangeInDocument(doc as unknown as Document, {
      startOffset: introLen,
      endOffset: introLen,
      text: 'x plus y',
      kind: 'math',
    });
    expect(emptyMathRange).toBeNull();

    // Non-empty <math> resolves strictly to its own [startOffset, endOffset] span, never earlier prose
    const nonEmptyMathRange = resolveSentenceRangeInDocument(doc as unknown as Document, {
      startOffset: introLen,
      endOffset: introLen + 3,
      text: 'x plus y',
      kind: 'math',
    });
    expect(nonEmptyMathRange).not.toBeNull();
    expect(nonEmptyMathRange?.startContainer).toBe(mathX);
    expect(nonEmptyMathRange?.startOffset).toBe(0);
    expect(nonEmptyMathRange?.endContainer).toBe(mathY);
    expect(nonEmptyMathRange?.endOffset).toBe(1);
  });
});
