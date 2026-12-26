import { describe, expect, it } from 'vitest';
import { DEFAULT_READING_TYPOGRAPHY } from './contract';
import {
  extractSpeechSentencesFromDocument,
  mathElementToSpeechText,
} from './foliate-position';
import { buildReaderContentStyles, FIXED_LAYOUT_CONTENT_STYLES } from './foliate-styles';
import {
  DEFAULT_READING_PREFERENCES,
  loadReadingPreferences,
  saveReadingPreferences,
} from '../storage/reading-preferences';

class StubText {
  readonly nodeType = 3;
  constructor(public textContent: string) {}
  get nodeValue(): string {
    return this.textContent;
  }
}

class StubEl {
  readonly nodeType = 1;
  readonly localName: string;
  readonly tagName: string;
  readonly childNodes: Array<StubEl | StubText> = [];
  readonly children: StubEl[] = [];
  private readonly attrs = new Map<string, string>();
  parentElement: StubEl | null = null;

  constructor(
    tag: string,
    attrs: Record<string, string> = {},
    children: Array<StubEl | string> = [],
  ) {
    this.localName = tag.toLowerCase();
    this.tagName = tag.toUpperCase();
    for (const [k, v] of Object.entries(attrs)) {
      this.attrs.set(k, v);
    }
    for (const child of children) {
      if (typeof child === 'string') {
        this.childNodes.push(new StubText(child));
      } else {
        child.parentElement = this;
        this.childNodes.push(child);
        this.children.push(child);
      }
    }
  }

  get textContent(): string {
    return this.childNodes.map((n) => n.textContent).join('');
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  getAttributeNS(_ns: string, name: string): string | null {
    return this.attrs.get(`xml:${name}`) ?? this.attrs.get(name) ?? null;
  }
}

function makeDoc(bodyChildren: Array<StubEl | string>, htmlLang = 'en'): Document {
  const body = new StubEl('body', {}, bodyChildren);
  const html = new StubEl('html', { lang: htmlLang }, [body]);
  return {
    documentElement: html,
    body,
  } as unknown as Document;
}

describe('DAISY accessibility renderer helpers', () => {
  describe('extractSpeechSentencesFromDocument', () => {
    it('announces informative image alt text when enabled and skips decorative images', () => {
      const doc = makeDoc([
        new StubEl('p', {}, ['First sentence.']),
        new StubEl('img', { alt: 'Moby Dick breaching', src: 'whale.png' }),
        new StubEl('img', { alt: '', role: 'presentation', src: 'divider.png' }),
        new StubEl('p', {}, ['Second sentence.']),
      ]);

      const withImages = extractSpeechSentencesFromDocument(doc, 0, 0, 'en', {
        announceImages: true,
      });
      expect(withImages).not.toBeNull();
      expect(withImages!.map((s) => s.text)).toEqual([
        'First sentence.',
        'Moby Dick breaching',
        'Second sentence.',
      ]);
      expect(withImages![1]?.kind).toBe('image');

      const withoutImages = extractSpeechSentencesFromDocument(doc, 0, 0, 'en', {
        announceImages: false,
      });
      expect(withoutImages).not.toBeNull();
      expect(withoutImages!.map((s) => s.text)).toEqual([
        'First sentence.',
        'Second sentence.',
      ]);
    });

    it('splits inline language changes into separate speech segments with accurate language tags', () => {
      const doc = makeDoc([
        new StubEl('p', {}, [
          'Hello ',
          new StubEl('span', { lang: 'de' }, ['Guten Morgen']),
          ' and ',
          new StubEl('span', { lang: 'fr' }, ['Bonjour']),
          ' friend.',
        ]),
      ]);

      const sentences = extractSpeechSentencesFromDocument(doc, 0, 0, 'en');
      expect(sentences).not.toBeNull();
      expect(sentences!.map((s) => ({ text: s.text, language: s.language }))).toEqual([
        { text: 'Hello', language: 'en' },
        { text: 'Guten Morgen', language: 'de' },
        { text: 'and', language: 'en' },
        { text: 'Bonjour', language: 'fr' },
        { text: 'friend.', language: 'en' },
      ]);
    });

    it('serializes MathML via alttext or Presentation MathML while skipping <annotation>', () => {
      const withAlt = new StubEl('math', { alttext: 'y equals x squared' }, [
        new StubEl('mi', {}, ['y']),
      ]);
      expect(mathElementToSpeechText(withAlt as unknown as Element)).toBe('y equals x squared');

      const presentationMath = new StubEl('math', {}, [
        new StubEl('semantics', {}, [
          new StubEl('mrow', {}, [
            new StubEl('mi', {}, ['σ']),
            new StubEl('mo', {}, ['=']),
            new StubEl('msqrt', {}, [
              new StubEl('mfrac', {}, [
                new StubEl('mi', {}, ['a']),
                new StubEl('mi', {}, ['b']),
              ]),
            ]),
          ]),
          new StubEl('annotation', { encoding: 'application/x-tex' }, ['\\sigma = \\sqrt{a/b}']),
        ]),
      ]);
      const spoken = mathElementToSpeechText(presentationMath as unknown as Element);
      expect(spoken).toContain('sigma');
      expect(spoken).toContain('square root of');
      expect(spoken).toContain('over');
      expect(spoken).not.toContain('x-tex');
    });

    it('speaks Greek phi and omega identifiers in inline MathML expressions', () => {
      const goldenRatio = new StubEl('math', {}, [
        new StubEl('mi', {}, ['φ']),
        new StubEl('mo', {}, ['=']),
        new StubEl('mfrac', {}, [
          new StubEl('mrow', {}, [
            new StubEl('mn', {}, ['1']),
            new StubEl('mo', {}, ['+']),
            new StubEl('msqrt', {}, [new StubEl('mn', {}, ['5'])]),
          ]),
          new StubEl('mn', {}, ['2']),
        ]),
      ]);
      const spoken = mathElementToSpeechText(goldenRatio as unknown as Element);
      expect(spoken).toContain('phi');
      expect(spoken).toContain('square root of 5');
      expect(spoken).toContain('over 2');
    });
  });

  describe('buildReaderContentStyles', () => {
    it('supports selectable Read Aloud highlight colors and Media Overlay active class', () => {
      const blueCss = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY, undefined, 'blue');
      expect(blueCss).toContain('.-epub-media-overlay-active');
      expect(blueCss).toContain('#bfdbfe');

      const greenCss = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY, undefined, 'green');
      expect(greenCss).toContain('#bbf7d0');

      const noneCss = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY, undefined, 'none');
      expect(noneCss).toContain('background-color: transparent');
    });

    it('layers default media overlay CSS with zero specificity and keeps !important overrides for themes, highlight styles, and accessibility media queries', () => {
      const defaultCss = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY);
      const darkMediaIdx = defaultCss.indexOf('@media (prefers-color-scheme: dark)');
      expect(darkMediaIdx).toBeGreaterThan(-1);
      const defaultLightSection = defaultCss.slice(0, darkMediaIdx);
      const mediaQuerySection = defaultCss.slice(darkMediaIdx);

      // Default light mode places color on :where(html) instead of body so playbackActiveClass inherits
      expect(defaultLightSection).toContain(':where(html) {\n  color: #1f1b16;\n}');
      expect(defaultLightSection).not.toMatch(/body\s*\{[^}]*color:\s*#1f1b16/);

      // Default light mode uses zero-specificity :where(.-epub-media-overlay-active) without !important
      const whereMoMatch = defaultLightSection.match(/:where\(\.-epub-media-overlay-active\)\s*\{([^}]*)\}/);
      expect(whereMoMatch).not.toBeNull();
      expect(whereMoMatch![1]).toContain('background-color: #fef08a;');
      expect(whereMoMatch![1]).not.toContain('!important');
      // TTS Read Aloud spans still keep !important
      expect(defaultLightSection).toMatch(/span\[data-katha-read-aloud="true"\][^{]*\{[^}]*background-color:\s*#fef08a\s*!important;/);

      // Accessibility media queries keep !important on .-epub-media-overlay-active
      expect(mediaQuerySection).toMatch(/\.-epub-media-overlay-active\s*\{[^}]*background-color:\s*#4a3700\s*!important;/);
      expect(mediaQuerySection).toMatch(/\.-epub-media-overlay-active\s*\{[^}]*background-color:\s*#ffea00\s*!important;/);
      expect(mediaQuerySection).toMatch(/\.-epub-media-overlay-active\s*\{[^}]*background-color:\s*Highlight\s*!important;/);

      // Explicit themes and custom readAloudHighlightStyle keep !important on .-epub-media-overlay-active
      for (const theme of ['dark', 'high-contrast'] as const) {
        const themeCss = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY, theme);
        expect(themeCss).not.toContain(':where(.-epub-media-overlay-active)');
        expect(themeCss).toMatch(/\.-epub-media-overlay-active\s*\{[^}]*background-color:[^;]+!important;/);
      }
      for (const style of ['blue', 'green', 'none'] as const) {
        const customCss = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY, undefined, style);
        expect(customCss).not.toContain(':where(.-epub-media-overlay-active)');
        expect(customCss).toMatch(/\.-epub-media-overlay-active[^{]*\{[^}]*background-color:[^;]+!important;/);
      }

      // Fixed-layout content styles also use zero-specificity fallback outside forced-colors
      const fxlForcedIdx = FIXED_LAYOUT_CONTENT_STYLES.indexOf('@media (forced-colors: active)');
      expect(fxlForcedIdx).toBeGreaterThan(-1);
      const fxlBase = FIXED_LAYOUT_CONTENT_STYLES.slice(0, fxlForcedIdx);
      const fxlForced = FIXED_LAYOUT_CONTENT_STYLES.slice(fxlForcedIdx);
      const fxlWhereMatch = fxlBase.match(/:where\(\.-epub-media-overlay-active\)\s*\{([^}]*)\}/);
      expect(fxlWhereMatch).not.toBeNull();
      expect(fxlWhereMatch![1]).not.toContain('!important');
      expect(fxlForced).toMatch(/\.-epub-media-overlay-active\s*\{[^}]*background-color:\s*Highlight\s*!important;/);
    });

    it('scales non-decorative images with fontSize when fontSize differs from 100', () => {
      const defaultCss = buildReaderContentStyles({ ...DEFAULT_READING_TYPOGRAPHY, fontSize: 100 });
      expect(defaultCss).not.toContain('zoom:');

      const scaledCss = buildReaderContentStyles({ ...DEFAULT_READING_TYPOGRAPHY, fontSize: 140 });
      expect(scaledCss).toContain('img:not([role="presentation"]):not([alt=""])');
      expect(scaledCss).toContain('zoom: 1.4');
    });
  });

  describe('reading preferences persistence for Read Aloud options', () => {
    it('persists and validates readAloudAnnounceImages and readAloudHighlightStyle', () => {
      const store = new Map<string, string>();
      const storage = {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      };

      expect(loadReadingPreferences(storage)).toEqual(DEFAULT_READING_PREFERENCES);

      saveReadingPreferences(
        {
          ...DEFAULT_READING_PREFERENCES,
          readAloudAnnounceImages: false,
          readAloudHighlightStyle: 'green',
        },
        storage,
      );
      const loaded = loadReadingPreferences(storage);
      expect(loaded.readAloudAnnounceImages).toBe(false);
      expect(loaded.readAloudHighlightStyle).toBe('green');
    });
  });
});
