import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  if (typeof globalThis.HTMLElement === 'undefined') {
    (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = class {};
  }
  if (typeof globalThis.customElements === 'undefined') {
    (globalThis as unknown as { customElements: unknown }).customElements = {
      get: () => undefined,
      define: () => {},
    };
  }
});

import { getRollDocumentViewport } from './foliate-roll';

function makeElement(
  localName: string,
  attrs: Record<string, string | null> = {},
  extra: Record<string, unknown> = {},
): Element {
  return {
    localName,
    getAttribute(name: string) {
      return attrs[name] ?? null;
    },
    ...extra,
  } as unknown as Element;
}

describe('getRollDocumentViewport', () => {
  it('extracts dimensions from a direct SVG root element viewBox or width/height attributes', () => {
    const svgViewBoxDoc = {
      documentElement: makeElement('svg', { viewBox: '0 0 1200 1600' }),
    } as unknown as Document;
    expect(getRollDocumentViewport(svgViewBoxDoc)).toEqual({ width: 1200, height: 1600 });

    const svgAttrDoc = {
      documentElement: makeElement('svg', { width: '800px', height: '600px' }),
    } as unknown as Document;
    expect(getRollDocumentViewport(svgAttrDoc)).toEqual({ width: 800, height: 600 });
  });

  it('extracts dimensions from a sanitizer-wrapped standalone SVG inside XHTML body', () => {
    const svgEl = makeElement('svg', { viewBox: '0 0 718 591' });
    const doc = {
      documentElement: makeElement('html'),
      body: {
        children: [svgEl],
        firstElementChild: svgEl,
      },
      querySelector: () => null,
    } as unknown as Document;

    expect(getRollDocumentViewport(doc)).toEqual({ width: 718, height: 591 });
  });

  it('extracts dimensions from meta[name="viewport"] when present', () => {
    const metaEl = makeElement('meta', { content: 'width=1674, height=1378' });
    const doc = {
      documentElement: makeElement('html'),
      body: { children: [], firstElementChild: null },
      querySelector: (selector: string) => (selector === 'meta[name="viewport"]' ? metaEl : null),
    } as unknown as Document;

    expect(getRollDocumentViewport(doc)).toEqual({ width: 1674, height: 1378 });
  });

  it('falls back to defaultViewport (string or object) when document lacks SVG/meta viewport', () => {
    const emptyDoc = {
      documentElement: makeElement('html'),
      body: { children: [], firstElementChild: null },
      querySelector: () => null,
    } as unknown as Document;

    expect(getRollDocumentViewport(emptyDoc, 'width=1000, height=1400')).toEqual({ width: 1000, height: 1400 });
    expect(getRollDocumentViewport(emptyDoc, { width: 900, height: 1200 })).toEqual({ width: 900, height: 1200 });
  });

  it('falls back to intrinsic img naturalWidth/naturalHeight when no viewport metadata exists', () => {
    const imgEl = makeElement('img', {}, { naturalWidth: 1674, naturalHeight: 1378 });
    const doc = {
      documentElement: makeElement('html'),
      body: { children: [imgEl], firstElementChild: imgEl },
      querySelector: (selector: string) => (selector === 'img' ? imgEl : null),
    } as unknown as Document;

    expect(getRollDocumentViewport(doc)).toEqual({ width: 1674, height: 1378 });
  });

  it('returns null for reflowable documents without explicit viewport or loaded image dimensions', () => {
    const reflowDoc = {
      documentElement: makeElement('html'),
      body: { children: [makeElement('p')], firstElementChild: makeElement('p') },
      querySelector: () => null,
    } as unknown as Document;

    expect(getRollDocumentViewport(reflowDoc)).toBeNull();
  });
});
