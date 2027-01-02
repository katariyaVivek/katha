import { describe, expect, it } from 'vitest';
import { MAX_CFI_LENGTH } from '../storage/library-db';
import { extractPrefixText } from './contract';
import {
  buildSentencePosition,
  collectDocumentSentenceRanges,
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

  it('collectDocumentSentenceRanges matches computeSectionCharacterOffset across multi-block chapters, inline elements, leading whitespace, and non-content elements', () => {
    const doc = createFakeDom((el, text) =>
      el('body', [
        text('\n   \t  '),
        text(''),
        el('style', [text('.hidden { display: none; }')]),
        el('script', [text('window.__ignored = 1;')]),
        el('template', [el('p', [text('Template text should be ignored.')])]),
        el('noscript', [text('Noscript fallback text.')]),
        el('iframe', [text('Iframe fallback text.')]),
        el('h1', [text('  Chapter One  ')]),
        text('\n  '),
        el('p', [
          text(''),
          text('First sentence. '),
          el('em', [text('Second')]),
          text(''),
          text(' sentence '),
          el('strong', [text('continues')]),
          text(' here! '),
          el('span', [text('Third sentence?')]),
        ]),
        el('object', [text('Object fallback text.')]),
        el('blockquote', [
          el('p', [text('Quoted line one. '), text('Quoted line two.')]),
        ]),
        text('   \n  '),
      ]),
    );

    const sentences = collectDocumentSentenceRanges(doc as unknown as Document, 'en');
    expect(sentences.map((s) => s.text)).toEqual([
      'Chapter One',
      'First sentence.',
      'Second sentence continues here!',
      'Third sentence?',
      'Quoted line one.',
      'Quoted line two.',
    ]);

    for (let i = 0; i < sentences.length; i += 1) {
      const sentence = sentences[i]!;
      expect(sentence.index).toBe(i);
      expect(sentence.total).toBe(sentences.length);
      const expectedOffset = computeSectionCharacterOffset(
        doc as unknown as Document,
        sentence.range.startContainer,
        sentence.range.startOffset,
      );
      expect(sentence.characterOffset).toBe(expectedOffset);
    }
  });

  it('returns an empty array for whitespace-only and empty chapters without underflowing offsets', () => {
    const whitespaceDoc = createFakeDom((el, text) =>
      el('body', [
        text('   \n\t  '),
        el('style', [text('body { margin: 0; }')]),
        el('p', [text('   '), el('span', [text('\n\t')]), text('')]),
        el('script', [text('console.log("ignored");')]),
        text('  '),
      ]),
    );
    expect(collectDocumentSentenceRanges(whitespaceDoc as unknown as Document, 'en')).toEqual([]);

    const emptyDoc = createFakeDom((el) => el('body', [el('p', [])]));
    expect(collectDocumentSentenceRanges(emptyDoc as unknown as Document, 'en')).toEqual([]);
  });

  it('maps adjacent sentences across exact text-node boundaries and empty inline nodes using the monotonic cursor', () => {
    let firstNode!: FakeNode;
    let secondNode!: FakeNode;
    let thirdNode!: FakeNode;
    const doc = createFakeDom((el, text) =>
      el('body', [
        el('p', [
          (firstNode = text('Alpha one.')),
          text(''),
          el('span', [(secondNode = text(' Beta two!'))]),
          text(''),
          (thirdNode = text(' Gamma three?')),
        ]),
      ]),
    );

    const sentences = collectDocumentSentenceRanges(doc as unknown as Document, 'en');
    expect(sentences.map((s) => s.text)).toEqual(['Alpha one.', 'Beta two!', 'Gamma three?']);
    expect(sentences[0]?.range.startContainer).toBe(firstNode);
    expect(sentences[0]?.range.startOffset).toBe(0);
    expect(sentences[0]?.range.endContainer).toBe(firstNode);
    expect(sentences[0]?.range.endOffset).toBe('Alpha one.'.length);
    expect(sentences[1]?.range.startContainer).toBe(secondNode);
    expect(sentences[1]?.range.startOffset).toBe(1);
    expect(sentences[2]?.range.startContainer).toBe(thirdNode);
    expect(sentences[2]?.range.startOffset).toBe(1);

    for (const sentence of sentences) {
      expect(sentence.characterOffset).toBe(
        computeSectionCharacterOffset(
          doc as unknown as Document,
          sentence.range.startContainer,
          sentence.range.startOffset,
        ),
      );
    }
  });

  it('collects thousands of sentences across many blocks and inline nodes in linear time with exact offsets', () => {
    const blockCount = 600;
    const sentencesPerBlock = 4; // 2,400 sentences across <p> blocks
    const inlineSentenceCount = 1_200; // + 1,200 sentences in one block with 2,400+ inline text nodes

    const expectedOffsets: number[] = [];
    const doc = createFakeDom((el, text) => {
      const children: FakeNode[] = [text('   \n')];
      let trimmedCursor = 0;

      for (let b = 0; b < blockCount; b += 1) {
        const pChildren: FakeNode[] = [];
        for (let s = 0; s < sentencesPerBlock; s += 1) {
          const piece = `Block ${b} line ${s}.`;
          if (s > 0) {
            pChildren.push(text(' '));
            trimmedCursor += 1;
          }
          expectedOffsets.push(trimmedCursor);
          pChildren.push(el('span', [text(piece)]));
          trimmedCursor += piece.length;
        }
        children.push(el('p', pChildren));
        children.push(text('\n'));
        trimmedCursor += 1;
      }

      // Single large block with many inline text nodes and empty text nodes
      const inlineNodes: FakeNode[] = [];
      for (let i = 0; i < inlineSentenceCount; i += 1) {
        const piece = `Inline ${i}.`;
        if (i > 0) {
          inlineNodes.push(text(' '));
          inlineNodes.push(text(''));
          trimmedCursor += 1;
        }
        expectedOffsets.push(trimmedCursor);
        inlineNodes.push(el('em', [text(piece)]));
        trimmedCursor += piece.length;
      }
      children.push(el('p', inlineNodes));
      children.push(text('   \n'));

      return el('body', children);
    });

    const startMs = performance.now();
    const sentences = collectDocumentSentenceRanges(doc as unknown as Document, 'en');
    const elapsedMs = performance.now() - startMs;

    expect(sentences).toHaveLength(blockCount * sentencesPerBlock + inlineSentenceCount);
    expect(elapsedMs).toBeLessThan(2000);

    for (let i = 0; i < sentences.length; i += 1) {
      expect(sentences[i]!.characterOffset).toBe(expectedOffsets[i]);
      expect(sentences[i]!.index).toBe(i);
      expect(sentences[i]!.total).toBe(sentences.length);
    }

    // Spot-check parity against computeSectionCharacterOffset at start, middle, and end
    for (const idx of [0, Math.floor(sentences.length / 2), sentences.length - 1]) {
      const s = sentences[idx]!;
      expect(s.characterOffset).toBe(
        computeSectionCharacterOffset(
          doc as unknown as Document,
          s.range.startContainer,
          s.range.startOffset,
        ),
      );
    }
  });

  it('handles start-of-block fast path and single-pass computeSectionCharacterOffset edge cases', () => {
    expect(findSentenceStartOffset('   First sentence. Second sentence.', 0, 'en')).toBe(3);
    expect(findSentenceStartOffset('   First sentence. Second sentence.', 2, 'en')).toBe(3);
    expect(findSentenceStartOffset('   First sentence. Second sentence.', 3, 'en')).toBe(3);
    expect(findSentenceStartOffset('   ', 0, 'en')).toBe(3);
    expect(findSentenceStartOffset('', 0, 'en')).toBe(0);

    let leadingWs!: FakeNode;
    let bodyText!: FakeNode;
    let trailingWs!: FakeNode;
    let pEl!: FakeNode;
    let detachedText!: FakeNode;
    const doc = createFakeDom((el, text) => {
      detachedText = text('Detached');
      return el('body', [
        (leadingWs = text('   ')),
        (pEl = el('p', [(bodyText = text('Hello world')), (trailingWs = text('   '))])),
      ]);
    });

    // Anchor in leading whitespace -> 0
    expect(computeSectionCharacterOffset(doc as unknown as Document, leadingWs as unknown as Node, 2)).toBe(0);
    // Anchor at start of first non-whitespace text -> 0
    expect(computeSectionCharacterOffset(doc as unknown as Document, bodyText as unknown as Node, 0)).toBe(0);
    // Anchor in middle of text -> exact offset
    expect(computeSectionCharacterOffset(doc as unknown as Document, bodyText as unknown as Node, 6)).toBe(6);
    // Anchor inside trailing whitespace -> clamped to trimmed length ("Hello world".length === 11)
    expect(computeSectionCharacterOffset(doc as unknown as Document, trailingWs as unknown as Node, 3)).toBe(11);
    // Element-node anchor after first child -> 11
    expect(computeSectionCharacterOffset(doc as unknown as Document, pEl as unknown as Node, 1)).toBe(11);
    // Detached node not in root -> 0
    expect(computeSectionCharacterOffset(doc as unknown as Document, detachedText as unknown as Node, 2)).toBe(0);
  });
});
