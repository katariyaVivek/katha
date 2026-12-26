import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MediaOverlaySnapshot } from './contract';
import {
  createMediaOverlayController,
  DEFAULT_MEDIA_OVERLAY_ACTIVE_CLASS,
} from './foliate-media-overlay';
import { READ_ALOUD_HIGHLIGHT_ATTR } from './foliate-read-aloud';
import { EPUB } from './vendor/foliate-js/epub.js';
import type { FoliateMediaOverlay, FoliateMediaOverlayItem } from './vendor/foliate-js/epub';

class FakeClassList {
  private readonly set = new Set<string>();

  add(...tokens: string[]): void {
    for (const token of tokens) {
      if (token) this.set.add(token);
    }
  }

  remove(...tokens: string[]): void {
    for (const token of tokens) {
      this.set.delete(token);
    }
  }

  contains(token: string): boolean {
    return this.set.has(token);
  }

  values(): string[] {
    return [...this.set];
  }
}

class FakeElement {
  readonly classList = new FakeClassList();
  readonly attrs = new Map<string, string>();
  readonly id: string;
  readonly localName: string;
  readonly tagName: string;
  readonly children: FakeElement[];

  constructor(id = '', localName = 'div', children: FakeElement[] = []) {
    this.id = id;
    this.localName = localName;
    this.tagName = localName.toUpperCase();
    this.children = children;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  getBoundingClientRect(): { left: number; right: number; top: number; bottom: number; width: number; height: number } {
    return { left: 10, right: 200, top: 80, bottom: 110, width: 190, height: 30 };
  }
}

function createFakeSectionDoc(
  elementIds: string[],
  options: {
    wrapSvg?: boolean;
    rangeRects?: Record<
      string,
      {
        clientRects?: Array<{ left: number; top: number; width: number; height: number }>;
        boundingRect?: { left: number; top: number; width: number; height: number };
      }
    >;
  } = {},
): {
  doc: Document;
  documentElement: FakeElement;
  body: FakeElement;
  svgRoot: FakeElement | null;
  elements: Map<string, FakeElement>;
} {
  const documentElement = new FakeElement('html', 'html');
  const elements = new Map<string, FakeElement>();
  for (const id of elementIds) {
    elements.set(id, new FakeElement(id, options.wrapSvg ? 'g' : 'span'));
  }
  const svgRoot = options.wrapSvg ? new FakeElement('svg-root', 'svg', [...elements.values()]) : null;
  const body = new FakeElement('body', 'body', svgRoot ? [svgRoot] : [...elements.values()]);
  const doc: Record<string, unknown> = {
    documentElement,
    body,
    defaultView: {
      innerWidth: 1200,
      innerHeight: 800,
    },
    getElementById(id: string) {
      return elements.get(id) ?? null;
    },
  };
  if (options.rangeRects) {
    const rectsMap = options.rangeRects;
    doc.createRange = () => {
      let selectedEl: FakeElement | null = null;
      return {
        selectNodeContents(node: FakeElement) {
          selectedEl = node;
        },
        getClientRects() {
          const entry = selectedEl ? rectsMap[selectedEl.id] : undefined;
          return entry?.clientRects ?? [];
        },
        getBoundingClientRect() {
          const entry = selectedEl ? rectsMap[selectedEl.id] : undefined;
          return entry?.boundingRect ?? { left: 0, top: 0, width: 0, height: 0 };
        },
      };
    };
  }
  return { doc: doc as unknown as Document, documentElement, body, svgRoot, elements };
}

class FakeOverlay extends EventTarget implements FoliateMediaOverlay {
  startCalls: Array<{ sectionIndex: number }> = [];
  pauseCalls = 0;
  resumeCalls = 0;
  stopCalls = 0;
  nextCalls = 0;
  prevCalls = 0;
  lastRate = 1;

  async start(sectionIndex: number): Promise<void> {
    this.startCalls.push({ sectionIndex });
  }

  pause(): void {
    this.pauseCalls += 1;
  }

  resume(): void {
    this.resumeCalls += 1;
  }

  stop(): void {
    this.stopCalls += 1;
  }

  next(): void {
    this.nextCalls += 1;
  }

  prev(): void {
    this.prevCalls += 1;
  }

  setVolume(_volume: number): void {
    // no-op
  }

  setRate(rate: number): void {
    this.lastRate = rate;
  }

  emitHighlight(item: FoliateMediaOverlayItem): void {
    this.dispatchEvent(new CustomEvent('highlight', { detail: item }));
  }

  emitUnhighlight(item?: FoliateMediaOverlayItem): void {
    this.dispatchEvent(new CustomEvent('unhighlight', { detail: item }));
  }

  emitEnd(): void {
    this.dispatchEvent(new CustomEvent('end'));
  }

  emitError(err: Error = new Error('audio error')): void {
    this.dispatchEvent(new CustomEvent('error', { detail: err }));
  }
}

describe('createMediaOverlayController', () => {
  it('applies playbackActiveClass on documentElement and activeClass on target without data-katha-read-aloud', async () => {
    const overlay = new FakeOverlay();
    const sec0 = createFakeSectionDoc(['w1', 'w2']);
    const sec1 = createFakeSectionDoc(['p1']);
    const loadedDocs = new Map<number, Document>([[0, sec0.doc]]);

    const goToSection = vi.fn(async (index: number) => {
      if (index === 1) {
        loadedDocs.set(1, sec1.doc);
      }
    });

    const book = {
      sections: [
        { id: 'EPUB/ch1.xhtml', mediaOverlay: { href: 'EPUB/ch1.smil' } },
        { id: 'EPUB/ch2.xhtml', mediaOverlay: { href: 'EPUB/ch2.smil' } },
      ],
      media: {
        activeClass: 'active-item',
        playbackActiveClass: 'rendered-with-mo',
      },
      getMediaOverlay: () => overlay,
    } as unknown as EPUB;

    const controller = createMediaOverlayController({
      book,
      getRendererEl: () =>
        ({
          getContents: () =>
            [...loadedDocs.entries()].map(([index, doc]) => ({ index, doc })),
        }) as never,
      getCurrentEngine: () => 'paginator',
      goToSection,
      isClosed: () => false,
    });
    expect(controller).not.toBeNull();

    await controller!.start(0);
    expect(sec0.documentElement.classList.contains('rendered-with-mo')).toBe(true);

    overlay.emitHighlight({ text: 'EPUB/ch1.xhtml#w1', begin: 0, end: 1 });
    await Promise.resolve();

    const w1 = sec0.elements.get('w1')!;
    expect(w1.classList.contains(DEFAULT_MEDIA_OVERLAY_ACTIVE_CLASS)).toBe(true);
    expect(w1.classList.contains('active-item')).toBe(true);
    expect(w1.hasAttribute(READ_ALOUD_HIGHLIGHT_ATTR)).toBe(false);
    expect(sec0.documentElement.classList.contains('rendered-with-mo')).toBe(true);

    // Transition to section 1: playbackActiveClass moves from sec0 to sec1
    overlay.emitHighlight({ text: 'EPUB/ch2.xhtml#p1', begin: 0, end: 2 });
    await new Promise((r) => setTimeout(r, 0));

    expect(goToSection).toHaveBeenCalledWith(1);
    expect(sec0.documentElement.classList.contains('rendered-with-mo')).toBe(false);
    expect(w1.classList.contains('active-item')).toBe(false);
    expect(w1.classList.contains(DEFAULT_MEDIA_OVERLAY_ACTIVE_CLASS)).toBe(false);
    expect(sec1.documentElement.classList.contains('rendered-with-mo')).toBe(true);
    const p1 = sec1.elements.get('p1')!;
    expect(p1.classList.contains('active-item')).toBe(true);
    expect(p1.classList.contains(DEFAULT_MEDIA_OVERLAY_ACTIVE_CLASS)).toBe(true);
    expect(p1.hasAttribute(READ_ALOUD_HIGHLIGHT_ATTR)).toBe(false);

    // Stopping clears both element highlight and playbackActiveClass
    controller!.stop();
    expect(sec1.documentElement.classList.contains('rendered-with-mo')).toBe(false);
    expect(p1.classList.contains('active-item')).toBe(false);
    expect(p1.classList.contains(DEFAULT_MEDIA_OVERLAY_ACTIVE_CLASS)).toBe(false);
    expect(controller!.getState()).toBe('idle');
  });

  it('resets state, activeHref, and classes on overlay end, error, and destroy', async () => {
    const overlay = new FakeOverlay();
    const sec0 = createFakeSectionDoc(['first']);
    const snapshots: MediaOverlaySnapshot[] = [];

    const book = {
      sections: [{ id: 'EPUB/ch1.xhtml', mediaOverlay: { href: 'EPUB/ch1.smil' } }],
      media: {
        activeClass: 'my-active-class',
        playbackActiveClass: 'my-document-playing',
      },
      getMediaOverlay: () => overlay,
    } as unknown as EPUB;

    const controller = createMediaOverlayController({
      book,
      getRendererEl: () => ({ getContents: () => [{ index: 0, doc: sec0.doc }] }) as never,
      getCurrentEngine: () => 'paginator',
      goToSection: vi.fn(async () => undefined),
      isClosed: () => false,
    })!;

    controller.subscribe((snap) => snapshots.push(snap));

    await controller.start(0);
    overlay.emitHighlight({ text: 'EPUB/ch1.xhtml#first', begin: 0, end: 5 });
    await Promise.resolve();

    const firstEl = sec0.elements.get('first')!;
    expect(controller.getSnapshot().state).toBe('playing');
    expect(controller.getSnapshot().activeHref).toBe('EPUB/ch1.xhtml#first');
    expect(sec0.documentElement.classList.contains('my-document-playing')).toBe(true);
    expect(firstEl.classList.contains('my-active-class')).toBe(true);

    // Book end event clears everything and transitions to idle
    overlay.emitEnd();
    expect(controller.getSnapshot().state).toBe('idle');
    expect(controller.getSnapshot().activeHref).toBeNull();
    expect(sec0.documentElement.classList.contains('my-document-playing')).toBe(false);
    expect(firstEl.classList.contains('my-active-class')).toBe(false);
    expect(firstEl.classList.contains(DEFAULT_MEDIA_OVERLAY_ACTIVE_CLASS)).toBe(false);
    expect(snapshots.at(-1)?.state).toBe('idle');
    expect(snapshots.at(-1)?.activeHref).toBeNull();

    // Error event also clears playbackActiveClass and returns to idle
    await controller.start(0);
    overlay.emitHighlight({ text: 'EPUB/ch1.xhtml#first', begin: 0, end: 5 });
    await Promise.resolve();
    expect(sec0.documentElement.classList.contains('my-document-playing')).toBe(true);
    overlay.emitError(new Error('decode failed'));
    expect(controller.getState()).toBe('idle');
    expect(sec0.documentElement.classList.contains('my-document-playing')).toBe(false);
    expect(firstEl.classList.contains('my-active-class')).toBe(false);

    // destroy() clears classes and unsubscribes overlay listeners
    await controller.start(0);
    overlay.emitHighlight({ text: 'EPUB/ch1.xhtml#first', begin: 0, end: 5 });
    await Promise.resolve();
    controller.destroy();
    expect(sec0.documentElement.classList.contains('my-document-playing')).toBe(false);
    expect(firstEl.classList.contains('my-active-class')).toBe(false);
  });

  it('toggles playbackActiveClass on both <html> and wrapped <svg> roots and activeClass on <g> targets across lifecycle', async () => {
    const overlay = new FakeOverlay();
    const svgSec = createFakeSectionDoc(['first', 'second', 'third'], { wrapSvg: true });
    const xhtmlSec = createFakeSectionDoc(['p1']);
    const loadedDocs = new Map<number, Document>([[0, svgSec.doc]]);

    const goToSection = vi.fn(async (index: number) => {
      if (index === 1) {
        loadedDocs.set(1, xhtmlSec.doc);
      }
    });

    const book = {
      sections: [
        { id: 'EPUB/mobydick.svg', mediaOverlay: { href: 'EPUB/mo/mobydick.smil' } },
        { id: 'EPUB/ch2.xhtml', mediaOverlay: { href: 'EPUB/mo/ch2.smil' } },
      ],
      media: {
        activeClass: 'active-item',
        playbackActiveClass: 'rendered-with-mo',
      },
      getMediaOverlay: () => overlay,
    } as unknown as EPUB;

    const controller = createMediaOverlayController({
      book,
      getRendererEl: () =>
        ({
          getContents: () => [...loadedDocs.entries()].map(([index, doc]) => ({ index, doc })),
        }) as never,
      getCurrentEngine: () => 'paginator',
      goToSection,
      isClosed: () => false,
    })!;

    await controller.start(0);
    expect(svgSec.documentElement.classList.contains('rendered-with-mo')).toBe(true);
    expect(svgSec.svgRoot!.classList.contains('rendered-with-mo')).toBe(true);

    // Highlight #first, then #second, then #third
    overlay.emitHighlight({ text: 'EPUB/mobydick.svg#first', begin: 29.268, end: 44.783 });
    await Promise.resolve();
    expect(svgSec.elements.get('first')!.classList.contains('active-item')).toBe(true);
    expect(svgSec.elements.get('first')!.classList.contains(DEFAULT_MEDIA_OVERLAY_ACTIVE_CLASS)).toBe(true);

    expect(controller.pause()).toBe(true);
    expect(controller.getState()).toBe('paused');
    expect(svgSec.svgRoot!.classList.contains('rendered-with-mo')).toBe(true);

    expect(controller.resume()).toBe(true);
    expect(controller.getState()).toBe('playing');

    overlay.emitHighlight({ text: 'EPUB/mobydick.svg#second', begin: 44.783, end: 50.45 });
    await Promise.resolve();
    expect(svgSec.elements.get('first')!.classList.contains('active-item')).toBe(false);
    expect(svgSec.elements.get('second')!.classList.contains('active-item')).toBe(true);

    overlay.emitHighlight({ text: 'EPUB/mobydick.svg#third', begin: 50.45, end: 87.85 });
    await Promise.resolve();
    expect(svgSec.elements.get('second')!.classList.contains('active-item')).toBe(false);
    expect(svgSec.elements.get('third')!.classList.contains('active-item')).toBe(true);

    // Section transition clears playbackActiveClass on both <html> and wrapped <svg>
    overlay.emitHighlight({ text: 'EPUB/ch2.xhtml#p1', begin: 0, end: 2 });
    await new Promise((r) => setTimeout(r, 0));
    expect(svgSec.documentElement.classList.contains('rendered-with-mo')).toBe(false);
    expect(svgSec.svgRoot!.classList.contains('rendered-with-mo')).toBe(false);
    expect(xhtmlSec.documentElement.classList.contains('rendered-with-mo')).toBe(true);

    // stop(), error, and destroy() all clear wrapped <svg> playbackActiveClass
    controller.stop();
    expect(xhtmlSec.documentElement.classList.contains('rendered-with-mo')).toBe(false);

    await controller.start(0);
    overlay.emitHighlight({ text: 'EPUB/mobydick.svg#first', begin: 29.268, end: 44.783 });
    await Promise.resolve();
    expect(svgSec.svgRoot!.classList.contains('rendered-with-mo')).toBe(true);
    overlay.emitError(new Error('svg audio error'));
    expect(svgSec.documentElement.classList.contains('rendered-with-mo')).toBe(false);
    expect(svgSec.svgRoot!.classList.contains('rendered-with-mo')).toBe(false);
    expect(svgSec.elements.get('first')!.classList.contains('active-item')).toBe(false);

    await controller.start(0);
    overlay.emitHighlight({ text: 'EPUB/mobydick.svg#second', begin: 44.783, end: 50.45 });
    await Promise.resolve();
    expect(svgSec.svgRoot!.classList.contains('rendered-with-mo')).toBe(true);
    controller.destroy();
    expect(svgSec.documentElement.classList.contains('rendered-with-mo')).toBe(false);
    expect(svgSec.svgRoot!.classList.contains('rendered-with-mo')).toBe(false);
    expect(svgSec.elements.get('second')!.classList.contains('active-item')).toBe(false);
  });

  it('skips root class mutations when playbackActiveClass is omitted or whitespace-only and ignores detached documents', async () => {
    for (const playbackActiveClass of [undefined, '   ']) {
      const overlay = new FakeOverlay();
      const svgSec = createFakeSectionDoc(['first'], { wrapSvg: true });
      const book = {
        sections: [{ id: 'EPUB/mobydick.svg', mediaOverlay: { href: 'EPUB/mo/mobydick.smil' } }],
        media: { activeClass: 'active-item', playbackActiveClass },
        getMediaOverlay: () => overlay,
      } as unknown as EPUB;

      const controller = createMediaOverlayController({
        book,
        getRendererEl: () => ({ getContents: () => [{ index: 0, doc: svgSec.doc }] }) as never,
        getCurrentEngine: () => 'paginator',
        goToSection: vi.fn(async () => undefined),
        isClosed: () => false,
      })!;

      await controller.start(0);
      overlay.emitHighlight({ text: 'EPUB/mobydick.svg#first', begin: 0, end: 5 });
      await Promise.resolve();
      expect(svgSec.documentElement.classList.values()).toEqual([]);
      expect(svgSec.svgRoot!.classList.values()).toEqual([]);
      expect(svgSec.elements.get('first')!.classList.contains('active-item')).toBe(true);
      controller.destroy();
    }

    // Detached iframe document throwing on classList.remove does not throw
    const overlay = new FakeOverlay();
    const svgSec = createFakeSectionDoc(['first'], { wrapSvg: true });
    const book = {
      sections: [{ id: 'EPUB/mobydick.svg', mediaOverlay: { href: 'EPUB/mo/mobydick.smil' } }],
      media: { activeClass: 'active-item', playbackActiveClass: 'rendered-with-mo' },
      getMediaOverlay: () => overlay,
    } as unknown as EPUB;
    const controller = createMediaOverlayController({
      book,
      getRendererEl: () => ({ getContents: () => [{ index: 0, doc: svgSec.doc }] }) as never,
      getCurrentEngine: () => 'paginator',
      goToSection: vi.fn(async () => undefined),
      isClosed: () => false,
    })!;
    await controller.start(0);
    vi.spyOn(svgSec.documentElement.classList, 'remove').mockImplementation(() => {
      throw new Error('detached iframe');
    });
    expect(() => controller.stop()).not.toThrow();
    expect(svgSec.svgRoot!.classList.contains('rendered-with-mo')).toBe(false);
  });

  it('guards scrollRangeIntoView in paginator and fxl modes when SVG <g> ranges have zero-area or non-finite rects', async () => {
    for (const engine of ['paginator', 'fxl'] as const) {
      const overlay = new FakeOverlay();
      const svgSec = createFakeSectionDoc(['empty', 'nanRect', 'visible'], {
        wrapSvg: true,
        rangeRects: {
          empty: {
            clientRects: [{ left: 0, top: 0, width: 0, height: 0 }],
            boundingRect: { left: 0, top: 0, width: 0, height: 0 },
          },
          nanRect: {
            clientRects: [],
            boundingRect: { left: Number.NaN, top: 10, width: 100, height: 20 },
          },
          visible: {
            clientRects: [],
            boundingRect: { left: 20, top: 20, width: 180, height: 24 },
          },
        },
      });
      const scrollRangeIntoView = vi.fn();
      const book = {
        sections: [{ id: 'EPUB/mobydick.svg', mediaOverlay: { href: 'EPUB/mo/mobydick.smil' } }],
        media: { activeClass: 'active-item', playbackActiveClass: 'rendered-with-mo' },
        getMediaOverlay: () => overlay,
      } as unknown as EPUB;

      const controller = createMediaOverlayController({
        book,
        getRendererEl: () =>
          ({
            getContents: () => [{ index: 0, doc: svgSec.doc }],
            scrollRangeIntoView,
          }) as never,
        getCurrentEngine: () => engine,
        goToSection: vi.fn(async () => undefined),
        isClosed: () => false,
      })!;

      await controller.start(0);
      overlay.emitHighlight({ text: 'EPUB/mobydick.svg#empty', begin: 0, end: 1 });
      await Promise.resolve();
      overlay.emitHighlight({ text: 'EPUB/mobydick.svg#nanRect', begin: 1, end: 2 });
      await Promise.resolve();
      expect(scrollRangeIntoView).not.toHaveBeenCalled();

      overlay.emitHighlight({ text: 'EPUB/mobydick.svg#visible', begin: 2, end: 3 });
      await Promise.resolve();
      expect(scrollRangeIntoView).toHaveBeenCalledTimes(1);
      controller.destroy();
    }
  });

  it('ignores duplicate highlight events for the same href while goToSection is in flight', async () => {
    const overlay = new FakeOverlay();
    const page1 = createFakeSectionDoc(['first']);
    const page3 = createFakeSectionDoc(['third']);
    let currentIndex = 0;
    let resolveNav!: () => void;
    const goToSection = vi.fn(
      (idx: number) =>
        new Promise<void>((resolve) => {
          resolveNav = () => {
            currentIndex = idx;
            resolve();
          };
        }),
    );

    const book = {
      sections: [
        { id: 'EPUB/page_001.xhtml', mediaOverlay: { href: 'EPUB/mo/mobydick.smil' } },
        { id: 'EPUB/page_003.xhtml', mediaOverlay: { href: 'EPUB/mo/mobydick.smil' } },
      ],
      media: { activeClass: 'active-item', playbackActiveClass: 'rendered-with-mo' },
      getMediaOverlay: () => overlay,
    } as unknown as EPUB;

    const controller = createMediaOverlayController({
      book,
      getRendererEl: () =>
        ({
          getContents: () => [{ index: currentIndex, doc: currentIndex === 0 ? page1.doc : page3.doc }],
        }) as never,
      getCurrentEngine: () => 'fxl',
      goToSection,
      isClosed: () => false,
    })!;

    await controller.start(0);
    overlay.emitHighlight({ text: 'EPUB/page_003.xhtml#third', begin: 50.45, end: 87.85 });
    // Duplicate highlight event (e.g. from audio 'playing') arrives before goToSection resolves
    overlay.emitHighlight({ text: 'EPUB/page_003.xhtml#third', begin: 50.45, end: 87.85 });

    expect(goToSection).toHaveBeenCalledTimes(1);
    expect(goToSection).toHaveBeenCalledWith(1);

    resolveNav();
    await Promise.resolve();
    await Promise.resolve();

    expect(page3.elements.get('third')!.classList.contains('-epub-media-overlay-active')).toBe(true);
    expect(page3.elements.get('third')!.classList.contains('active-item')).toBe(true);
    expect(page3.documentElement.classList.contains('rendered-with-mo')).toBe(true);
    controller.destroy();
  });

  it('navigates via goToSection when a loaded FXL portrait document wrapper is hidden (display: none)', async () => {
    const overlay = new FakeOverlay();
    const doc1 = createFakeSectionDoc(['c01s0008']);
    const doc2 = createFakeSectionDoc(['c01p0002']);
    const wrapperStyle = { display: 'none' };
    (doc2.doc as unknown as Record<string, unknown>).defaultView = {
      frameElement: {
        style: { display: 'block' },
        parentElement: { style: wrapperStyle },
      },
    };

    const goToSection = vi.fn(async () => {
      wrapperStyle.display = 'block';
    });

    const book = {
      sections: [
        { id: 'EPUB/mobydick_1.xhtml', mediaOverlay: { href: 'EPUB/mo/mobydick.smil' } },
        { id: 'EPUB/mobydick_2.xhtml', mediaOverlay: { href: 'EPUB/mo/mobydick.smil' } },
      ],
      media: { activeClass: 'active-item', playbackActiveClass: 'rendered-with-mo' },
      getMediaOverlay: () => overlay,
    } as unknown as EPUB;

    const controller = createMediaOverlayController({
      book,
      getRendererEl: () =>
        ({
          getContents: () => [
            { index: 0, doc: doc1.doc },
            { index: 1, doc: doc2.doc },
          ],
        }) as never,
      getCurrentEngine: () => 'fxl',
      goToSection,
      isClosed: () => false,
    })!;

    await controller.start(0);
    overlay.emitHighlight({ text: 'EPUB/mobydick_2.xhtml#c01p0002', begin: 106.45, end: 134.13 });
    await Promise.resolve();
    await Promise.resolve();

    expect(goToSection).toHaveBeenCalledTimes(1);
    expect(goToSection).toHaveBeenCalledWith(1);
    expect(wrapperStyle.display).toBe('block');
    expect(doc2.elements.get('c01p0002')!.classList.contains('active-item')).toBe(true);
    controller.destroy();
  });
});

interface SmilNode {
  namespaceURI: string;
  localName: string;
  children: SmilNode[];
  attrs: Record<string, string>;
  getAttribute(name: string): string | null;
  getElementsByTagNameNS(ns: string, localName: string): SmilNode[];
  lookupNamespaceURI(prefix: string | null): string | null;
  lookupPrefix(ns: string): string | null;
}

function makeSmilNode(
  localName: string,
  attrs: Record<string, string> = {},
  children: SmilNode[] = [],
): SmilNode {
  const ns = 'http://www.w3.org/ns/SMIL';
  return {
    namespaceURI: ns,
    localName,
    children,
    attrs,
    getAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name]! : null;
    },
    lookupNamespaceURI(prefix: string | null) {
      return prefix === null ? ns : null;
    },
    lookupPrefix(_ns: string) {
      return null;
    },
    getElementsByTagNameNS(queryNs: string, queryLocal: string) {
      const result: SmilNode[] = [];
      const walk = (node: SmilNode): void => {
        for (const child of node.children) {
          if (child.namespaceURI === queryNs && child.localName === queryLocal) {
            result.push(child);
          }
          walk(child);
        }
      };
      walk(this);
      return result;
    },
  };
}

class StubAudio extends EventTarget {
  static instances: StubAudio[] = [];
  readonly src: string;
  currentTime = 0;
  volume = 1;
  playbackRate = 1;
  paused = true;

  constructor(url: string) {
    super();
    this.src = url;
    StubAudio.instances.push(this);
  }

  async play(): Promise<void> {
    this.paused = false;
    this.dispatchEvent(new Event('playing'));
  }

  pause(): void {
    this.paused = true;
  }

  triggerCanPlayThrough(): void {
    this.dispatchEvent(new Event('canplaythrough'));
  }

  triggerTimeUpdate(time: number): void {
    this.currentTime = time;
    this.dispatchEvent(new Event('timeupdate'));
  }

  triggerEnded(): void {
    this.paused = true;
    this.dispatchEvent(new Event('ended'));
  }
}

describe('foliate-js MediaOverlay SMIL lifecycle', () => {
  const originalAudio = globalThis.Audio;
  const originalDOMParser = globalThis.DOMParser;

  afterEach(() => {
    StubAudio.instances = [];
    globalThis.Audio = originalAudio;
    globalThis.DOMParser = originalDOMParser;
    vi.restoreAllMocks();
  });

  function createRealMediaOverlay(smilDoc: SmilNode, audioBlobs: Record<string, string>) {
    StubAudio.instances = [];
    globalThis.Audio = StubAudio as unknown as typeof Audio;
    globalThis.DOMParser = class StubDOMParser {
      parseFromString() {
        return smilDoc;
      }
    } as unknown as typeof DOMParser;

    let blobCounter = 0;
    const urlToAudio = new Map<string, string>();
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
      const id = `blob:audio-${blobCounter++}`;
      const tag = (blob as unknown as { __src?: string }).__src ?? id;
      urlToAudio.set(id, tag);
      return id;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

    const epub = new EPUB({
      loadText: async () => '',
      loadBlob: async (name: string) => {
        const b = new Blob([audioBlobs[name] ?? 'audio']);
        (b as unknown as { __src?: string }).__src = name;
        return b;
      },
      getSize: () => 10,
    });
    epub.sections = [
      {
        id: 'EPUB/mobydick.xhtml',
        mediaOverlay: { href: 'EPUB/mo/mobydick.smil' },
      } as never,
    ];
    // Access MediaOverlay via getMediaOverlay with overridden loadXML
    const overlay = epub.getMediaOverlay!();
    (overlay as unknown as { loadXML: (href: string) => Promise<SmilNode> }).loadXML = async () =>
      smilDoc;
    return { overlay, urlToAudio };
  }

  it('defaults omitted clipBegin to 0 and advances on timeupdate without stalling', async () => {
    const smilDoc = makeSmilNode('smil', {}, [
      makeSmilNode('body', {}, [
        makeSmilNode('par', { id: 'first' }, [
          makeSmilNode('text', { src: '../mobydick.xhtml#first' }),
          makeSmilNode('audio', { src: '../audio/mobydick.mp3', clipEnd: '0:00:44.783' }),
        ]),
        makeSmilNode('par', { id: 'second' }, [
          makeSmilNode('text', { src: '../mobydick.xhtml#second' }),
          makeSmilNode('audio', {
            src: '../audio/mobydick.mp3',
            clipBegin: '0:00:44.783',
            clipEnd: '0:00:50.450',
          }),
        ]),
      ]),
    ]);

    const { overlay } = createRealMediaOverlay(smilDoc, {
      'EPUB/audio/mobydick.mp3': 'mp3',
    });

    const highlighted: FoliateMediaOverlayItem[] = [];
    let endedCount = 0;
    overlay.addEventListener('highlight', (e) => {
      highlighted.push((e as CustomEvent<FoliateMediaOverlayItem>).detail);
    });
    overlay.addEventListener('end', () => {
      endedCount += 1;
    });

    await overlay.start(0);
    expect(StubAudio.instances).toHaveLength(1);
    const audio = StubAudio.instances[0]!;
    audio.triggerCanPlayThrough();
    await Promise.resolve();

    expect(audio.currentTime).toBe(0);
    expect(highlighted[0]?.text).toBe('EPUB/mobydick.xhtml#first');
    expect(highlighted[0]?.begin).toBe(0);

    // Advance past clipEnd of first clip -> should highlight second clip without stalling
    audio.triggerTimeUpdate(45.0);
    expect(highlighted.at(-1)?.text).toBe('EPUB/mobydick.xhtml#second');

    // Advance past clipEnd of final clip -> should dispatch 'end'
    audio.triggerTimeUpdate(51.0);
    await new Promise((r) => setTimeout(r, 0));
    expect(endedCount).toBe(1);
  });

  it('advances to audioIndex + 1 on next() in multi-audio SMIL and dispatches end after final clip', async () => {
    const smilDoc = makeSmilNode('smil', {}, [
      makeSmilNode('body', {}, [
        makeSmilNode('par', { id: 'first' }, [
          makeSmilNode('text', { src: '../mobydick.xhtml#first' }),
          makeSmilNode('audio', {
            src: '../audio/mobydick_1.mp3',
            clipBegin: '0:00:29.268',
            clipEnd: '0:00:44.783',
          }),
        ]),
        makeSmilNode('par', { id: 'third' }, [
          makeSmilNode('text', { src: '../mobydick.xhtml#third' }),
          makeSmilNode('audio', {
            src: '../audio/mobydick_1.mp3',
            clipBegin: '0:00:50.450',
            clipEnd: '0:02:00.000',
          }),
        ]),
        makeSmilNode('par', { id: 'fourth' }, [
          makeSmilNode('text', { src: '../mobydick.xhtml#fourth' }),
          makeSmilNode('audio', {
            src: '../audio/mobydick_2.mp3',
            clipBegin: '0:00:00.000',
            clipEnd: '0:00:18.500',
          }),
        ]),
      ]),
    ]);

    const { overlay, urlToAudio } = createRealMediaOverlay(smilDoc, {
      'EPUB/audio/mobydick_1.mp3': 'mp3-1',
      'EPUB/audio/mobydick_2.mp3': 'mp3-2',
    });

    const highlighted: string[] = [];
    let endedCount = 0;
    overlay.addEventListener('highlight', (e) => {
      highlighted.push((e as CustomEvent<FoliateMediaOverlayItem>).detail.text);
    });
    overlay.addEventListener('end', () => {
      endedCount += 1;
    });

    await overlay.start(0);
    StubAudio.instances[0]!.triggerCanPlayThrough();
    await Promise.resolve();
    expect(highlighted.at(-1)).toBe('EPUB/mobydick.xhtml#first');
    expect(urlToAudio.get(StubAudio.instances[0]!.src)).toBe('EPUB/audio/mobydick_1.mp3');

    // next() within same audio file -> #third
    overlay.next();
    await new Promise((r) => setTimeout(r, 0));
    StubAudio.instances[1]!.triggerCanPlayThrough();
    await Promise.resolve();
    expect(highlighted.at(-1)).toBe('EPUB/mobydick.xhtml#third');
    expect(urlToAudio.get(StubAudio.instances[1]!.src)).toBe('EPUB/audio/mobydick_1.mp3');

    // next() across audio file boundary -> #fourth in mobydick_2.mp3
    overlay.next();
    await new Promise((r) => setTimeout(r, 0));
    expect(StubAudio.instances).toHaveLength(3);
    StubAudio.instances[2]!.triggerCanPlayThrough();
    await Promise.resolve();
    expect(highlighted.at(-1)).toBe('EPUB/mobydick.xhtml#fourth');
    expect(urlToAudio.get(StubAudio.instances[2]!.src)).toBe('EPUB/audio/mobydick_2.mp3');
    expect(endedCount).toBe(0);

    // next() after final clip -> dispatches 'end'
    overlay.next();
    await new Promise((r) => setTimeout(r, 0));
    expect(endedCount).toBe(1);
  });
});
