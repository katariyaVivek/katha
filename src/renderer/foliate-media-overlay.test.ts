import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MediaOverlaySnapshot } from './contract';
import {
  createMediaOverlayController,
  DEFAULT_MEDIA_OVERLAY_ACTIVE_CLASS,
} from './foliate-media-overlay';
import type { SpeechSynthesisLike } from '../speech/read-aloud';
import { READ_ALOUD_HIGHLIGHT_ATTR } from './foliate-read-aloud';
import { EPUB, SMIL_LIMITS } from './vendor/foliate-js/epub.js';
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
  textContent = '';
  parentElement: FakeElement | null = null;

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

  it('caps parsed <par> entries and resolveURL calls at SMIL_LIMITS.maxNodes', async () => {
    const excessCount = 50;
    const totalPars = SMIL_LIMITS.maxNodes + excessCount;
    const parNodes: SmilNode[] = [];
    for (let i = 0; i < totalPars; i += 1) {
      parNodes.push(
        makeSmilNode('par', { id: `p${i}` }, [
          makeSmilNode('text', { src: `../mobydick.xhtml#w${i}` }),
          makeSmilNode('audio', {
            src: '../audio/mobydick.mp3',
            clipBegin: `${i}`,
            clipEnd: `${i + 1}`,
          }),
        ]),
      );
    }
    const smilDoc = makeSmilNode('smil', {}, [makeSmilNode('body', {}, parNodes)]);

    const { overlay } = createRealMediaOverlay(smilDoc, {
      'EPUB/audio/mobydick.mp3': 'mp3',
    });

    const OriginalURL = globalThis.URL;
    let urlConstructorCalls = 0;
    const CountingURL = new Proxy(OriginalURL, {
      construct(target, args, newTarget) {
        urlConstructorCalls += 1;
        return Reflect.construct(target, args, newTarget);
      },
    });
    vi.stubGlobal('URL', CountingURL);
    try {
      let seenItemsLength = -1;
      await overlay.start(0, (_item, _index, items) => {
        seenItemsLength = items.length;
        return true;
      });
      expect(seenItemsLength).toBe(SMIL_LIMITS.maxNodes);
      // Two resolveURL calls per <par> (text + audio), strictly capped at SMIL_LIMITS.maxNodes
      expect(urlConstructorCalls).toBe(SMIL_LIMITS.maxNodes * 2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('skips <par> elements nested deeper than SMIL_LIMITS.maxDepth while preserving valid entries', async () => {
    // Wrap a <par> deeper than SMIL_LIMITS.maxDepth inside nested <seq> elements
    let deepBranch = makeSmilNode('par', { id: 'too-deep' }, [
      makeSmilNode('text', { src: '../mobydick.xhtml#too-deep' }),
      makeSmilNode('audio', { src: '../audio/mobydick.mp3', clipBegin: '0', clipEnd: '1' }),
    ]);
    for (let d = 0; d < SMIL_LIMITS.maxDepth + 10; d += 1) {
      deepBranch = makeSmilNode('seq', { id: `seq-${d}` }, [deepBranch]);
    }

    // Wrap a valid <par> inside a moderate <seq> nesting well within SMIL_LIMITS.maxDepth
    const validNestedPar = makeSmilNode('seq', { id: 'valid-seq' }, [
      makeSmilNode('par', { id: 'valid-par' }, [
        makeSmilNode('text', { src: '../mobydick.xhtml#valid' }),
        makeSmilNode('audio', { src: '../audio/mobydick.mp3', clipBegin: '1', clipEnd: '2' }),
      ]),
    ]);

    const smilDoc = makeSmilNode('smil', {}, [
      makeSmilNode('body', {}, [deepBranch, validNestedPar]),
    ]);

    const { overlay } = createRealMediaOverlay(smilDoc, {
      'EPUB/audio/mobydick.mp3': 'mp3',
    });

    const collectedTexts: string[] = [];
    await overlay.start(0, (item) => {
      collectedTexts.push(item.text);
      return false;
    });

    expect(collectedTexts).toEqual(['EPUB/mobydick.xhtml#valid']);
  });
});

interface FakeUtterance {
  text: string;
  lang: string;
  rate: number;
  voice: SpeechSynthesisVoice | null;
  onend: ((ev: Event) => void) | null;
  onerror: ((ev: Event) => void) | null;
}

function createFakeSpeechHarness(voices: SpeechSynthesisVoice[] = []) {
  const spoken: FakeUtterance[] = [];
  const events: string[] = [];
  let active: FakeUtterance | null = null;

  const synthesis: SpeechSynthesisLike = {
    speak(utterance: SpeechSynthesisUtterance) {
      const fake = utterance as unknown as FakeUtterance;
      active = fake;
      spoken.push(fake);
      events.push(`speak:${fake.text}@${fake.rate}`);
    },
    pause() {
      events.push('pause');
    },
    resume() {
      events.push('resume');
    },
    cancel() {
      events.push('cancel');
      active = null;
    },
    getVoices() {
      return [...voices];
    },
  };

  const createUtterance = (text: string): SpeechSynthesisUtterance =>
    ({
      text,
      lang: '',
      rate: 1,
      voice: null,
      onend: null,
      onerror: null,
    }) as unknown as SpeechSynthesisUtterance;

  const finishCurrent = (): boolean => {
    const current = active;
    if (!current) return false;
    active = null;
    current.onend?.(new Event('end'));
    return true;
  };

  return {
    synthesis,
    createUtterance,
    spoken,
    events,
    getActive: () => active,
    finishCurrent,
  };
}

describe('SMIL audio-free and mixed TTS fallback', () => {
  const originalAudio = globalThis.Audio;
  const originalDOMParser = globalThis.DOMParser;

  afterEach(() => {
    StubAudio.instances = [];
    globalThis.Audio = originalAudio;
    globalThis.DOMParser = originalDOMParser;
    vi.restoreAllMocks();
  });

  function setupSmilTtsBook(options: {
    smilDoc: SmilNode;
    elements: Record<string, { text: string; lang?: string }>;
    audioBlobs?: Record<string, string>;
    media?: { activeClass?: string; playbackActiveClass?: string };
    bookLanguage?: string;
    voices?: SpeechSynthesisVoice[];
    synthesis?: SpeechSynthesisLike | null;
    createUtterance?: ((text: string) => SpeechSynthesisUtterance) | null;
  }) {
    StubAudio.instances = [];
    globalThis.Audio = StubAudio as unknown as typeof Audio;
    globalThis.DOMParser = class StubDOMParser {
      parseFromString() {
        return options.smilDoc;
      }
    } as unknown as typeof DOMParser;

    let blobCounter = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:audio-${blobCounter++}`);
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

    const sec = createFakeSectionDoc(Object.keys(options.elements));
    for (const [id, spec] of Object.entries(options.elements)) {
      const el = sec.elements.get(id)!;
      el.textContent = spec.text;
      if (spec.lang) {
        el.setAttribute('lang', spec.lang);
      }
    }

    const epub = new EPUB({
      loadText: async () => '',
      loadBlob: async (name: string) => new Blob([options.audioBlobs?.[name] ?? 'audio']),
      getSize: () => 10,
    });
    epub.sections = [
      {
        id: 'EPUB/mobydick.xhtml',
        mediaOverlay: { href: 'EPUB/mo/mobydick.smil' },
      } as never,
    ];
    if (options.media) {
      epub.media = options.media;
    }
    if (options.bookLanguage) {
      epub.metadata = { language: options.bookLanguage };
    }

    const realOverlay = epub.getMediaOverlay!();
    (realOverlay as unknown as { loadXML: (href: string) => Promise<SmilNode> }).loadXML = async () =>
      options.smilDoc;
    epub.getMediaOverlay = () => realOverlay;

    const harness = createFakeSpeechHarness(options.voices ?? []);
    const controller = createMediaOverlayController({
      book: epub,
      getRendererEl: () => ({ getContents: () => [{ index: 0, doc: sec.doc }] }) as never,
      getCurrentEngine: () => 'paginator',
      goToSection: vi.fn(async () => undefined),
      isClosed: () => false,
      ...(options.bookLanguage !== undefined ? { bookLanguage: options.bookLanguage } : {}),
      synthesis: options.synthesis !== undefined ? options.synthesis : harness.synthesis,
      createUtterance:
        options.createUtterance !== undefined ? options.createUtterance : harness.createUtterance,
    })!;

    return { controller, sec, harness };
  }

  it('speaks single-fragment audio-free SMIL, applies active/playback classes, and returns to idle', async () => {
    const smilDoc = makeSmilNode('smil', {}, [
      makeSmilNode('body', {}, [
        makeSmilNode('par', { id: 'first' }, [
          makeSmilNode('text', { src: '../mobydick.xhtml#mobyexcerpt' }),
        ]),
      ]),
    ]);

    const { controller, sec, harness } = setupSmilTtsBook({
      smilDoc,
      elements: {
        mobyexcerpt: { text: '  Call me Ishmael.  Some years ago. ' },
      },
      media: {
        activeClass: 'active-item',
        playbackActiveClass: 'rendered-with-mo',
      },
      bookLanguage: 'en',
      voices: [
        { voiceURI: 'v-en', name: 'English', lang: 'en-US', localService: true, default: true } as SpeechSynthesisVoice,
      ],
    });

    const started = await controller.start(0);
    await new Promise((r) => setTimeout(r, 0));

    expect(started).toBe(true);
    expect(controller.getState()).toBe('playing');
    expect(harness.spoken).toHaveLength(1);
    expect(harness.spoken[0]?.text).toBe('Call me Ishmael. Some years ago.');
    expect(harness.spoken[0]?.lang).toBe('en');
    expect(harness.spoken[0]?.voice?.voiceURI).toBe('v-en');

    const el = sec.elements.get('mobyexcerpt')!;
    expect(el.classList.contains('active-item')).toBe(true);
    expect(el.classList.contains(DEFAULT_MEDIA_OVERLAY_ACTIVE_CLASS)).toBe(true);
    expect(sec.documentElement.classList.contains('rendered-with-mo')).toBe(true);

    // Finish utterance -> transitions back to idle and clears classes
    expect(harness.finishCurrent()).toBe(true);
    await new Promise((r) => setTimeout(r, 0));

    expect(controller.getState()).toBe('idle');
    expect(el.classList.contains('active-item')).toBe(false);
    expect(el.classList.contains(DEFAULT_MEDIA_OVERLAY_ACTIVE_CLASS)).toBe(false);
    expect(sec.documentElement.classList.contains('rendered-with-mo')).toBe(false);
  });

  it('speaks multi-fragment audio-free SMIL sequentially in SMIL order with highlight transitions', async () => {
    const smilDoc = makeSmilNode('smil', {}, [
      makeSmilNode('body', {}, [
        makeSmilNode('par', { id: 'p1' }, [makeSmilNode('text', { src: '../mobydick.xhtml#first' })]),
        makeSmilNode('par', { id: 'p2' }, [makeSmilNode('text', { src: '../mobydick.xhtml#second' })]),
        makeSmilNode('par', { id: 'p3' }, [makeSmilNode('text', { src: '../mobydick.xhtml#third' })]),
        makeSmilNode('par', { id: 'p4' }, [makeSmilNode('text', { src: '../mobydick.xhtml#fourth' })]),
      ]),
    ]);

    const { controller, sec, harness } = setupSmilTtsBook({
      smilDoc,
      elements: {
        first: { text: 'First fragment.' },
        second: { text: 'Second fragment.' },
        third: { text: 'Third fragment.' },
        fourth: { text: 'Fourth fragment.' },
      },
      bookLanguage: 'en',
    });

    await controller.start(0);
    await new Promise((r) => setTimeout(r, 0));

    // When playbackActiveClass is omitted, root document classes are not mutated
    expect(sec.documentElement.classList.values()).toEqual([]);

    const ids = ['first', 'second', 'third', 'fourth'] as const;
    for (let i = 0; i < ids.length; i += 1) {
      const id = ids[i]!;
      expect(sec.elements.get(id)!.classList.contains(DEFAULT_MEDIA_OVERLAY_ACTIVE_CLASS)).toBe(true);
      for (const otherId of ids) {
        if (otherId !== id) {
          expect(sec.elements.get(otherId)!.classList.contains(DEFAULT_MEDIA_OVERLAY_ACTIVE_CLASS)).toBe(false);
        }
      }
      expect(harness.finishCurrent()).toBe(true);
      await new Promise((r) => setTimeout(r, 0));
    }

    expect(harness.spoken.map((u) => u.text)).toEqual([
      'First fragment.',
      'Second fragment.',
      'Third fragment.',
      'Fourth fragment.',
    ]);
    expect(controller.getState()).toBe('idle');
    expect(sec.documentElement.classList.values()).toEqual([]);
  });

  it('plays mixed audio and TTS SMIL entries in exact SMIL order', async () => {
    const smilDoc = makeSmilNode('smil', {}, [
      makeSmilNode('body', {}, [
        makeSmilNode('par', { id: 'p1' }, [
          makeSmilNode('text', { src: '../mobydick.xhtml#first' }),
          makeSmilNode('audio', { src: '../audio/clip1.mp3', clipBegin: '0:00:00', clipEnd: '0:00:05' }),
        ]),
        makeSmilNode('par', { id: 'p2' }, [
          makeSmilNode('text', { src: '../mobydick.xhtml#second' }),
        ]),
        makeSmilNode('par', { id: 'p3' }, [
          makeSmilNode('text', { src: '../mobydick.xhtml#third' }),
          makeSmilNode('audio', { src: '../audio/clip2.mp3', clipBegin: '0:00:00', clipEnd: '0:00:04' }),
        ]),
      ]),
    ]);

    const { controller, sec, harness } = setupSmilTtsBook({
      smilDoc,
      elements: {
        first: { text: 'Audio clip one.' },
        second: { text: 'Spoken via TTS fallback.' },
        third: { text: 'Audio clip two.' },
      },
      audioBlobs: {
        'EPUB/audio/clip1.mp3': 'mp3-1',
        'EPUB/audio/clip2.mp3': 'mp3-2',
      },
    });

    await controller.start(0);
    await new Promise((r) => setTimeout(r, 0));

    // Entry 0: audio clip 1
    expect(StubAudio.instances).toHaveLength(1);
    expect(harness.spoken).toHaveLength(0);
    StubAudio.instances[0]!.triggerCanPlayThrough();
    await Promise.resolve();
    expect(sec.elements.get('first')!.classList.contains(DEFAULT_MEDIA_OVERLAY_ACTIVE_CLASS)).toBe(true);

    // Finish audio clip 1 -> advances to Entry 1 (TTS)
    StubAudio.instances[0]!.triggerEnded();
    await new Promise((r) => setTimeout(r, 0));
    expect(harness.spoken).toHaveLength(1);
    expect(harness.spoken[0]?.text).toBe('Spoken via TTS fallback.');
    expect(sec.elements.get('second')!.classList.contains(DEFAULT_MEDIA_OVERLAY_ACTIVE_CLASS)).toBe(true);

    // Finish Entry 1 (TTS) -> advances to Entry 2 (audio clip 2)
    expect(harness.finishCurrent()).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(StubAudio.instances).toHaveLength(2);
    StubAudio.instances[1]!.triggerCanPlayThrough();
    await Promise.resolve();
    expect(sec.elements.get('third')!.classList.contains(DEFAULT_MEDIA_OVERLAY_ACTIVE_CLASS)).toBe(true);

    // Finish audio clip 2 -> ends cleanly
    StubAudio.instances[1]!.triggerEnded();
    await new Promise((r) => setTimeout(r, 0));
    expect(controller.getState()).toBe('idle');
  });

  it('supports pause, resume, rate updates, phrase stepping, and stop cleanup during TTS fallback', async () => {
    const smilDoc = makeSmilNode('smil', {}, [
      makeSmilNode('body', {}, [
        makeSmilNode('par', { id: 'p1' }, [makeSmilNode('text', { src: '../mobydick.xhtml#first' })]),
        makeSmilNode('par', { id: 'p2' }, [makeSmilNode('text', { src: '../mobydick.xhtml#second' })]),
        makeSmilNode('par', { id: 'p3' }, [makeSmilNode('text', { src: '../mobydick.xhtml#third' })]),
      ]),
    ]);

    const { controller, sec, harness } = setupSmilTtsBook({
      smilDoc,
      elements: {
        first: { text: 'Alpha phrase.' },
        second: { text: 'Beta phrase.', lang: 'fr-FR' },
        third: { text: 'Gamma phrase.' },
      },
      bookLanguage: 'en',
      voices: [
        { voiceURI: 'v-en', name: 'English', lang: 'en-US', localService: true, default: true } as SpeechSynthesisVoice,
        { voiceURI: 'v-fr', name: 'French', lang: 'fr-FR', localService: true, default: false } as SpeechSynthesisVoice,
      ],
    });

    await controller.start(0);
    await new Promise((r) => setTimeout(r, 0));
    expect(harness.spoken.at(-1)?.text).toBe('Alpha phrase.');
    expect(harness.spoken.at(-1)?.rate).toBe(1);

    // Pause preserves active highlight
    expect(controller.pause()).toBe(true);
    expect(controller.getState()).toBe('paused');
    expect(harness.events.at(-1)).toBe('pause');
    expect(sec.elements.get('first')!.classList.contains(DEFAULT_MEDIA_OVERLAY_ACTIVE_CLASS)).toBe(true);

    // Rate change while paused applies on resume
    expect(controller.setRate(1.5)).toBe(1.5);
    expect(controller.resume()).toBe(true);
    expect(controller.getState()).toBe('playing');
    expect(harness.spoken.at(-1)?.text).toBe('Alpha phrase.');
    expect(harness.spoken.at(-1)?.rate).toBe(1.5);

    // Rate change while playing restarts utterance with updated rate
    expect(controller.setRate(2)).toBe(2);
    expect(harness.spoken.at(-1)?.text).toBe('Alpha phrase.');
    expect(harness.spoken.at(-1)?.rate).toBe(2);

    // nextPhrase steps to #second (canceling active utterance) and honors element lang
    await controller.nextPhrase();
    await new Promise((r) => setTimeout(r, 0));
    expect(harness.spoken.at(-1)?.text).toBe('Beta phrase.');
    expect(harness.spoken.at(-1)?.lang).toBe('fr-FR');
    expect(harness.spoken.at(-1)?.voice?.voiceURI).toBe('v-fr');
    expect(harness.spoken.at(-1)?.rate).toBe(2);

    // previousPhrase steps back to #first
    await controller.previousPhrase();
    await new Promise((r) => setTimeout(r, 0));
    expect(harness.spoken.at(-1)?.text).toBe('Alpha phrase.');

    // stop() cancels active utterance and prevents stale onend from advancing
    const staleUtterance = harness.getActive()!;
    const staleOnEnd = staleUtterance.onend;
    controller.stop();
    expect(controller.getState()).toBe('idle');
    expect(harness.events.at(-1)).toBe('cancel');
    staleOnEnd?.(new Event('end'));
    await new Promise((r) => setTimeout(r, 0));
    expect(controller.getState()).toBe('idle');
  });

  it('skips empty fragments cleanly and returns to idle when speech synthesis is unavailable', async () => {
    const smilDoc = makeSmilNode('smil', {}, [
      makeSmilNode('body', {}, [
        makeSmilNode('par', { id: 'p1' }, [makeSmilNode('text', { src: '../mobydick.xhtml#empty' })]),
        makeSmilNode('par', { id: 'p2' }, [makeSmilNode('text', { src: '../mobydick.xhtml#spoken' })]),
      ]),
    ]);

    const { controller, harness } = setupSmilTtsBook({
      smilDoc,
      elements: {
        empty: { text: '   \n\t  ' },
        spoken: { text: 'Only spoken fragment.' },
      },
    });

    await controller.start(0);
    await new Promise((r) => setTimeout(r, 0));

    expect(harness.spoken).toHaveLength(1);
    expect(harness.spoken[0]?.text).toBe('Only spoken fragment.');
    expect(harness.finishCurrent()).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(controller.getState()).toBe('idle');

    // When speech synthesis is unavailable, controller transitions cleanly to idle
    const { controller: unsupportedController } = setupSmilTtsBook({
      smilDoc,
      elements: {
        empty: { text: 'Text' },
        spoken: { text: 'More text' },
      },
      synthesis: null,
      createUtterance: null,
    });

    const started = await unsupportedController.start(0);
    expect(started).toBe(false);
    expect(unsupportedController.getState()).toBe('idle');
  });
});

describe('paginated Media Overlay page-turn fragment selection (MOA-NAV-050 / MOA-NAV-060)', () => {
  it('selects the first fragment on the visible paginated page instead of an earlier page whose frame-relative right exceeds 0', async () => {
    const smilItems: FoliateMediaOverlayItem[] = [
      { text: 'EPUB/nav.xhtml#page3-frag', begin: 0, end: 2 },
      { text: 'EPUB/nav.xhtml#page4-frag', begin: 2, end: 4 },
      { text: 'EPUB/nav.xhtml#page5-first', begin: 4, end: 6 },
      { text: 'EPUB/nav.xhtml#page5-second', begin: 6, end: 8 },
    ];
    let matchedText: string | null = null;
    class FilteringOverlay extends FakeOverlay {
      override async start(
        sectionIndex: number,
        filter?: (item: FoliateMediaOverlayItem) => boolean,
      ): Promise<void> {
        this.startCalls.push({ sectionIndex });
        for (const item of smilItems) {
          if (!filter || filter(item)) {
            matchedText = item.text;
            this.emitHighlight(item);
            return;
          }
        }
      }
    }

    const overlay = new FilteringOverlay();
    const sec = createFakeSectionDoc(['page3-frag', 'page4-frag', 'page5-first', 'page5-second']);

    // Simulate foliate-paginator on page 5 (size=700, start=3500, end=4200, iframe page 5 = [2800, 3500])
    // with centered #container at left=300 in a 1280px window, so frameRect.left = 300 - 2800 = -2500.
    // Page 4 fragment has iframe-local [2200, 2700], so frameRect.left + right = +200 (> 0!).
    const rectsById: Record<string, Array<{ left: number; right: number; top: number; bottom: number; width: number; height: number }>> = {
      'page3-frag': [{ left: 1500, right: 2050, top: 40, bottom: 80, width: 550, height: 40 }],
      'page4-frag': [{ left: 2200, right: 2700, top: 40, bottom: 80, width: 500, height: 40 }],
      'page5-first': [{ left: 2850, right: 3450, top: 20, bottom: 60, width: 600, height: 40 }],
      'page5-second': [{ left: 2850, right: 3450, top: 80, bottom: 120, width: 600, height: 40 }],
    };
    for (const [id, rects] of Object.entries(rectsById)) {
      const el = sec.elements.get(id)! as unknown as Record<string, unknown>;
      el.getClientRects = () => rects;
      el.getBoundingClientRect = () => rects[0];
    }
    (sec.doc as unknown as Record<string, unknown>).defaultView = {
      innerWidth: 700,
      innerHeight: 600,
      top: { innerWidth: 1280, innerHeight: 800 },
      frameElement: {
        getBoundingClientRect: () => ({ left: -2500, right: 4500, top: 80, bottom: 680, width: 7000, height: 600 }),
      },
    };

    const scrollRangeIntoView = vi.fn(async () => false);
    const paginator = {
      scrolled: false,
      page: 5,
      pages: 10,
      size: 700,
      start: 3500,
      end: 4200,
      getContents: () => [{ index: 0, doc: sec.doc }],
      scrollRangeIntoView,
    };

    const book = {
      sections: [{ id: 'EPUB/nav.xhtml', mediaOverlay: { href: 'EPUB/nav.smil' } }],
      getMediaOverlay: () => overlay,
    } as unknown as EPUB;

    const controller = createMediaOverlayController({
      book,
      getRendererEl: () => paginator as never,
      getCurrentEngine: () => 'paginator',
      goToSection: vi.fn(async () => undefined),
      isClosed: () => false,
    })!;

    await controller.start(0);
    await Promise.resolve();

    expect(matchedText).toBe('EPUB/nav.xhtml#page5-first');
    expect(sec.elements.get('page5-first')!.classList.contains(DEFAULT_MEDIA_OVERLAY_ACTIVE_CLASS)).toBe(true);
    expect(sec.elements.get('page4-frag')!.classList.contains(DEFAULT_MEDIA_OVERLAY_ACTIVE_CLASS)).toBe(false);
    controller.destroy();
  });

  it('prefers fragments starting on the destination page over a fragment wrapping from the previous page, and falls back to a wrapping fragment when none starts on the page', async () => {
    const runScenario = async (includeStartingFragment: boolean): Promise<string | null> => {
      const smilItems: FoliateMediaOverlayItem[] = includeStartingFragment
        ? [
            { text: 'EPUB/nav.xhtml#wrapping', begin: 0, end: 3 },
            { text: 'EPUB/nav.xhtml#starts-here', begin: 3, end: 6 },
          ]
        : [{ text: 'EPUB/nav.xhtml#wrapping', begin: 0, end: 6 }];

      let matchedHref: string | null = null;
      class FilteringOverlay extends FakeOverlay {
        override async start(
          sectionIndex: number,
          filter?: (item: FoliateMediaOverlayItem) => boolean,
        ): Promise<void> {
          this.startCalls.push({ sectionIndex });
          for (const item of smilItems) {
            if (!filter || filter(item)) {
              matchedHref = item.text;
              this.emitHighlight(item);
              return;
            }
          }
        }
      }

      const overlay = new FilteringOverlay();
      const sec = createFakeSectionDoc(['wrapping', 'starts-here']);
      const wrappingEl = sec.elements.get('wrapping')! as unknown as Record<string, unknown>;
      wrappingEl.getClientRects = () => [
        { left: 2200, right: 2750, top: 520, bottom: 580, width: 550, height: 60 },
        { left: 2850, right: 3400, top: 10, bottom: 50, width: 550, height: 40 },
      ];
      const startsHereEl = sec.elements.get('starts-here')! as unknown as Record<string, unknown>;
      startsHereEl.getClientRects = () => [
        { left: 2850, right: 3400, top: 80, bottom: 120, width: 550, height: 40 },
      ];
      (sec.doc as unknown as Record<string, unknown>).defaultView = {
        innerWidth: 700,
        innerHeight: 600,
        top: { innerWidth: 1280, innerHeight: 800 },
      };

      const paginator = {
        scrolled: false,
        page: 5,
        pages: 10,
        size: 700,
        start: 3500,
        end: 4200,
        getContents: () => [{ index: 0, doc: sec.doc }],
      };

      const book = {
        sections: [{ id: 'EPUB/nav.xhtml', mediaOverlay: { href: 'EPUB/nav.smil' } }],
        getMediaOverlay: () => overlay,
      } as unknown as EPUB;

      const controller = createMediaOverlayController({
        book,
        getRendererEl: () => paginator as never,
        getCurrentEngine: () => 'paginator',
        goToSection: vi.fn(async () => undefined),
        isClosed: () => false,
      })!;

      await controller.start(0);
      controller.destroy();
      return matchedHref;
    };

    expect(await runScenario(true)).toBe('EPUB/nav.xhtml#starts-here');
    expect(await runScenario(false)).toBe('EPUB/nav.xhtml#wrapping');
  });
});
