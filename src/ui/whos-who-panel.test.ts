import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildWhosWhoFamilyTreeFromCharacters,
  type WhosWhoCharacter,
} from '../analysis/whos-who';
import { createWhosWhoPanel, formatWhosWhoAiStatus, formatWhosWhoCount } from './whos-who-panel';

interface StubNode {
  readonly nodeType: 1 | 3;
  textContent: string;
}

interface StubElement extends StubNode {
  readonly nodeType: 1;
  readonly tagName: string;
  id: string;
  href: string;
  className: string;
  value: string;
  hidden: boolean;
  tabIndex: number;
  readonly dataset: Record<string, string>;
  readonly attributes: Record<string, string>;
  readonly classes: Set<string>;
  readonly classList: {
    toggle(cls: string, force?: boolean): boolean;
  };
  readonly children: StubNode[];
  readonly listeners: Record<string, Array<(event: unknown) => void>>;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  append(...nodes: StubNode[]): void;
  replaceChildren(...nodes: StubNode[]): void;
  addEventListener(type: string, listener: (event: unknown) => void): void;
  contains(node: unknown): boolean;
  focus(): void;
  scrollIntoView(): void;
}

function collectText(node: StubNode): string {
  if (node.nodeType === 3) {
    return node.textContent;
  }
  const el = node as StubElement;
  if (el.children.length === 0) {
    return el.textContent;
  }
  return el.children.map(collectText).join('');
}

function findElementsByTag(root: StubElement, tagName: string): StubElement[] {
  const out: StubElement[] = [];
  const target = tagName.toUpperCase();
  const visit = (el: StubElement): void => {
    if (el.tagName === target) {
      out.push(el);
    }
    for (const child of el.children) {
      if (child.nodeType === 1) {
        visit(child as StubElement);
      }
    }
  };
  visit(root);
  return out;
}

function installStubDom() {
  let activeElement: StubElement | null = null;
  let innerHtmlAssigned = false;

  const createElement = (tag: string): StubElement => {
    const classes = new Set<string>();
    const el: StubElement = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      id: '',
      href: '',
      className: '',
      value: '',
      textContent: '',
      hidden: false,
      tabIndex: 0,
      dataset: {},
      attributes: {},
      classes,
      classList: {
        toggle(cls: string, force?: boolean) {
          if (force === undefined) {
            if (classes.has(cls)) {
              classes.delete(cls);
              return false;
            }
            classes.add(cls);
            return true;
          }
          if (force) {
            classes.add(cls);
            return true;
          }
          classes.delete(cls);
          return false;
        },
      },
      children: [],
      listeners: {},
      setAttribute(name: string, value: string) {
        el.attributes[name] = value;
      },
      removeAttribute(name: string) {
        delete el.attributes[name];
      },
      append(...nodes: StubNode[]) {
        el.children.push(...nodes);
      },
      replaceChildren(...nodes: StubNode[]) {
        el.children.length = 0;
        el.children.push(...nodes);
      },
      addEventListener(type: string, listener: (event: unknown) => void) {
        (el.listeners[type] ??= []).push(listener);
      },
      contains(node: unknown) {
        if (node === el) return true;
        return el.children.some((child) => child.nodeType === 1 && (child as StubElement).contains(node));
      },
      focus() {
        activeElement = el;
      },
      scrollIntoView() {
        // no-op
      },
    };
    Object.defineProperty(el, 'innerHTML', {
      set() {
        innerHtmlAssigned = true;
        throw new Error('innerHTML must never be used in whos-who-panel');
      },
      get() {
        return '';
      },
    });
    return el;
  };

  vi.stubGlobal('document', {
    get activeElement() {
      return activeElement;
    },
    createElement,
    createElementNS(_ns: string, tag: string): StubElement {
      return createElement(tag);
    },
    createTextNode(text: string): StubNode {
      return { nodeType: 3, textContent: text };
    },
  });

  return {
    getActiveElement: () => activeElement,
    wasInnerHtmlAssigned: () => innerHtmlAssigned,
  };
}

describe("Who's who panel", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('formats character counts with singular and plural forms', () => {
    expect(formatWhosWhoCount(0)).toBe('0 characters so far');
    expect(formatWhosWhoCount(1)).toBe('1 character so far');
    expect(formatWhosWhoCount(4)).toBe('4 characters so far');
  });

  it('renders characters safely without innerHTML and wires first/last appearance links', () => {
    const dom = installStubDom();
    const onSelectAppearance = vi.fn();
    const panel = createWhosWhoPanel({ onSelectAppearance });

    const characters: WhosWhoCharacter[] = [
      {
        id: 'char-1',
        mainName: 'Jim <script>alert(1)</script> Hawkins',
        aliases: ['Jim', 'Master Hawkins'],
        firstAppearanceOffset: 10,
        lastAppearanceOffset: 142,
        mentionCount: 5,
        firstAppearance: { sectionIndex: 0, characterOffset: 10, sectionTitle: 'Chapter 1: Benbow Inn' },
        lastAppearance: { sectionIndex: 1, characterOffset: 42, sectionTitle: 'Chapter 2: Black Dog' },
      },
    ];

    panel.setCharacters(characters);

    expect(dom.wasInnerHtmlAssigned()).toBe(false);
    expect(panel.count.textContent).toBe('1 character so far');
    expect(panel.emptyState.hidden).toBe(true);
    expect(panel.list.hidden).toBe(false);

    const listEl = panel.list as unknown as StubElement;
    expect(listEl.tagName).toBe('OL');
    expect(listEl.children).toHaveLength(1);

    const row = listEl.children[0] as StubElement;
    expect(collectText(row)).toContain('Jim <script>alert(1)</script> Hawkins');
    expect(collectText(row)).toContain('Other names: Jim, Master Hawkins');
    expect(collectText(row)).toContain('First appearance: Chapter 1: Benbow Inn');
    expect(collectText(row)).toContain('Last appearance so far: Chapter 2: Black Dog');

    const links = findElementsByTag(row, 'A');
    expect(links).toHaveLength(2);
    expect(links[0]?.attributes['aria-label']).toBe(
      'First appearance: Chapter 1: Benbow Inn (Jim <script>alert(1)</script> Hawkins)',
    );
    expect(links[1]?.attributes['aria-label']).toBe(
      'Last appearance so far: Chapter 2: Black Dog (Jim <script>alert(1)</script> Hawkins)',
    );

    const firstEvent = { preventDefault: vi.fn() };
    links[0]?.listeners.click?.[0]?.(firstEvent);
    expect(firstEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(onSelectAppearance).toHaveBeenCalledWith(characters[0], 'first', characters[0]!.firstAppearance);

    const lastEvent = { preventDefault: vi.fn() };
    links[1]?.listeners.click?.[0]?.(lastEvent);
    expect(lastEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(onSelectAppearance).toHaveBeenCalledWith(characters[0], 'last', characters[0]!.lastAppearance);

    expect(panel.focusCharacter('char-1')).toBe(true);
    expect(row.classes.has('is-active')).toBe(true);
    expect(row.attributes['aria-current']).toBe('true');
    expect(dom.getActiveElement()?.tagName).toBe('H3');
  });

  it('renders a short accessible relations list per character with passage links and no innerHTML', () => {
    const dom = installStubDom();
    const onSelectAppearance = vi.fn();
    const onSelectRelation = vi.fn();
    const panel = createWhosWhoPanel({ onSelectAppearance, onSelectRelation });

    const characters: WhosWhoCharacter[] = [
      {
        id: 'char-1',
        mainName: 'Jim Hawkins',
        aliases: ['Jim'],
        firstAppearanceOffset: 0,
        lastAppearanceOffset: 120,
        mentionCount: 4,
        firstAppearance: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1: Benbow Inn' },
        lastAppearance: { sectionIndex: 1, characterOffset: 20, sectionTitle: 'Chapter 2: Bristol Docks' },
        relations: [
          {
            targetCharacterId: 'char-2',
            targetName: 'Billy Bones',
            kind: 'talks-to',
            label: 'talks with',
            count: 2,
            evidenceOffset: 30,
            passage: { sectionIndex: 0, characterOffset: 30, sectionTitle: 'Chapter 1: Benbow Inn' },
          },
          {
            targetCharacterId: 'char-3',
            targetName: 'Dr. Livesey',
            kind: 'explicit',
            label: 'friend of',
            count: 1,
            evidenceOffset: 90,
            passage: { sectionIndex: 1, characterOffset: 10, sectionTitle: 'Chapter 2: Bristol Docks' },
          },
        ],
      },
    ];

    panel.setCharacters(characters);

    expect(dom.wasInnerHtmlAssigned()).toBe(false);

    const listEl = panel.list as unknown as StubElement;
    const row = listEl.children[0] as StubElement;

    const subHeadings = findElementsByTag(row, 'H4');
    expect(subHeadings).toHaveLength(1);
    expect(subHeadings[0]?.textContent).toBe('Relations so far');

    const nestedLists = findElementsByTag(row, 'UL');
    expect(nestedLists).toHaveLength(1);
    expect(nestedLists[0]?.attributes['aria-labelledby']).toBe(subHeadings[0]?.id);

    const relLinks = findElementsByTag(nestedLists[0]!, 'A');
    expect(relLinks).toHaveLength(2);
    expect(collectText(relLinks[0]!)).toContain('Talks with Billy Bones (2 times)');
    expect(collectText(relLinks[0]!)).toContain('Chapter 1: Benbow Inn');
    expect(relLinks[0]?.attributes['aria-label']).toContain(
      'Talks with Billy Bones (2 times) — Chapter 1: Benbow Inn, for Jim Hawkins',
    );
    expect(collectText(relLinks[1]!)).toContain('Friend of Dr. Livesey');
    expect(relLinks[1]?.attributes['aria-label']).toContain(
      'Friend of Dr. Livesey — Chapter 2: Bristol Docks, for Jim Hawkins',
    );

    const clickEvent = { preventDefault: vi.fn() };
    relLinks[1]?.listeners.click?.[0]?.(clickEvent);
    expect(clickEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(onSelectRelation).toHaveBeenCalledWith(characters[0], characters[0]!.relations![1]);
  });

  it('defaults to List view, switches to Map view via click and keyboard, and renders accessible SVG plus connections list without innerHTML', () => {
    const dom = installStubDom();
    const onSelectAppearance = vi.fn();
    const onSelectRelation = vi.fn();
    const panel = createWhosWhoPanel({ onSelectAppearance, onSelectRelation });

    const characters: WhosWhoCharacter[] = [
      {
        id: 'char-1',
        mainName: 'Jim Hawkins',
        aliases: ['Jim'],
        firstAppearanceOffset: 0,
        lastAppearanceOffset: 120,
        mentionCount: 4,
        firstAppearance: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1: Benbow Inn' },
        lastAppearance: { sectionIndex: 1, characterOffset: 20, sectionTitle: 'Chapter 2: Bristol Docks' },
        relations: [
          {
            targetCharacterId: 'char-2',
            targetName: 'Billy Bones',
            kind: 'talks-to',
            label: 'talks with',
            count: 2,
            evidenceOffset: 30,
            passage: { sectionIndex: 0, characterOffset: 30, sectionTitle: 'Chapter 1: Benbow Inn' },
          },
          {
            targetCharacterId: 'char-3',
            targetName: 'Mrs. Sarah Hawkins',
            kind: 'explicit',
            label: 'son of',
            count: 1,
            evidenceOffset: 10,
            passage: { sectionIndex: 0, characterOffset: 10, sectionTitle: 'Chapter 1: Benbow Inn' },
          },
        ],
      },
      {
        id: 'char-2',
        mainName: 'Billy Bones',
        aliases: ['Captain Bones'],
        firstAppearanceOffset: 20,
        lastAppearanceOffset: 80,
        mentionCount: 3,
        firstAppearance: { sectionIndex: 0, characterOffset: 20, sectionTitle: 'Chapter 1: Benbow Inn' },
        lastAppearance: { sectionIndex: 0, characterOffset: 80, sectionTitle: 'Chapter 1: Benbow Inn' },
        relations: [
          {
            targetCharacterId: 'char-1',
            targetName: 'Jim Hawkins',
            kind: 'talks-to',
            label: 'talks with',
            count: 2,
            evidenceOffset: 30,
            passage: { sectionIndex: 0, characterOffset: 30, sectionTitle: 'Chapter 1: Benbow Inn' },
          },
        ],
      },
      {
        id: 'char-3',
        mainName: 'Mrs. Sarah Hawkins',
        aliases: [],
        firstAppearanceOffset: 5,
        lastAppearanceOffset: 50,
        mentionCount: 2,
        firstAppearance: { sectionIndex: 0, characterOffset: 5, sectionTitle: 'Chapter 1: Benbow Inn' },
        lastAppearance: { sectionIndex: 0, characterOffset: 50, sectionTitle: 'Chapter 1: Benbow Inn' },
        relations: [
          {
            targetCharacterId: 'char-1',
            targetName: 'Jim Hawkins',
            kind: 'explicit',
            label: 'mother of',
            count: 1,
            evidenceOffset: 10,
            passage: { sectionIndex: 0, characterOffset: 10, sectionTitle: 'Chapter 1: Benbow Inn' },
          },
        ],
      },
    ];

    panel.setCharacters(characters);

    expect(dom.wasInnerHtmlAssigned()).toBe(false);
    expect(panel.getActiveTab()).toBe('list');

    const rootEl = panel.root as unknown as StubElement;
    const buttons = findElementsByTag(rootEl, 'BUTTON');
    const listTab = buttons.find((b) => b.id === 'whos-who-tab-list');
    const mapTab = buttons.find((b) => b.id === 'whos-who-tab-map');
    expect(listTab?.attributes['aria-selected']).toBe('true');
    expect(mapTab?.attributes['aria-selected']).toBe('false');

    // Switch to Map via keyboard ArrowRight on tablist
    const tablist = findElementsByTag(rootEl, 'DIV').find((d) => d.attributes.role === 'tablist');
    const keyEvent = { key: 'ArrowRight', preventDefault: vi.fn() };
    tablist?.listeners.keydown?.[0]?.(keyEvent);
    expect(keyEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(panel.getActiveTab()).toBe('map');
    expect(mapTab?.attributes['aria-selected']).toBe('true');
    expect(dom.getActiveElement()?.id).toBe('whos-who-tab-map');

    // Verify accessible SVG structure: role="img", title, desc, nodes, labelled edges
    const svgEl = panel.mapSvg as unknown as StubElement;
    expect(svgEl.attributes.role).toBe('img');
    expect(svgEl.attributes['aria-labelledby']).toBe('whos-who-map-title');
    expect(svgEl.attributes['aria-describedby']).toBe('whos-who-map-desc');
    expect(findElementsByTag(svgEl, 'TITLE')[0]?.textContent).toBe('Character relationship map so far');
    expect(findElementsByTag(svgEl, 'DESC')[0]?.textContent).toContain('3 characters and 2 connections');

    const svgText = collectText(svgEl);
    expect(svgText).toContain('Jim Hawkins');
    expect(svgText).toContain('Billy Bones');
    expect(svgText).toContain('talks with');
    expect(svgText).toContain('son / mother');

    // Verify equivalent screen-reader/keyboard connections list with passage links
    const mapListEl = panel.mapList as unknown as StubElement;
    expect(mapListEl.children).toHaveLength(3);
    const mapLinks = findElementsByTag(mapListEl, 'A');
    expect(mapLinks.length).toBeGreaterThanOrEqual(3);

    const clickEvent = { preventDefault: vi.fn() };
    mapLinks[0]?.listeners.click?.[0]?.(clickEvent);
    expect(clickEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(onSelectRelation).toHaveBeenCalledTimes(1);

    // focusCharacter switches back to list tab and focuses the character heading
    expect(panel.focusCharacter('char-2')).toBe(true);
    expect(panel.getActiveTab()).toBe('list');
    expect(dom.getActiveElement()?.tagName).toBe('H3');
  });

  it('lists saved AI-made scene illustrations in the Map view grouped by chapter', () => {
    installStubDom();
    const onSelectIllustration = vi.fn();
    const onRemoveIllustration = vi.fn();

    const panel = createWhosWhoPanel({
      onSelectAppearance: vi.fn(),
      onSelectIllustration,
      onRemoveIllustration,
    });

    // Even with zero characters, having saved illustrations enables the Map tab and shows them in the section
    panel.setCharacters([], 'Chapter 1: The Harbor');
    panel.setIllustrations?.([
      {
        id: 'ill-ch2',
        bookId: 'book-1',
        sectionIndex: 1,
        sectionTitle: 'Chapter 2: The Lighthouse',
        altText: 'Beam of light sweeping the rocky coast.',
        passage: 'The lighthouse beam swept the coast.',
        promptUsed: 'Book illustration: Beam of light',
        provider: 'openai',
        model: 'gpt-image-1',
        mimeType: 'image/png',
        imageData: new Uint8Array([1, 2, 3, 4]).buffer,
        characterOffset: 240,
        source: 'ai',
        createdAt: 2000,
      },
      {
        id: 'ill-ch1',
        bookId: 'book-1',
        sectionIndex: 0,
        sectionTitle: 'Chapter 1: The Harbor',
        altText: 'Lantern light across the misty harbor pier.',
        passage: 'Captain Rowan stood at the pier.',
        promptUsed: 'Book illustration: Lantern light',
        provider: 'openai',
        model: 'gpt-image-1',
        mimeType: 'image/png',
        imageData: new Uint8Array([5, 6, 7, 8]).buffer,
        characterOffset: 120,
        source: 'ai',
        createdAt: 1000,
      },
    ]);

    const rootEl = panel.root as unknown as StubElement;
    const illustrationsList = panel.illustrationsList as unknown as StubElement;
    expect(illustrationsList.hidden).toBe(false);
    // Grouped into 2 chapters in reading order (Chapter 1 before Chapter 2)
    expect(illustrationsList.children).toHaveLength(2);
    const firstChapterText = collectText(illustrationsList.children[0]!);
    const secondChapterText = collectText(illustrationsList.children[1]!);
    expect(firstChapterText).toContain('Chapter 1: The Harbor');
    expect(firstChapterText).toContain('AI-made');
    expect(firstChapterText).toContain('Lantern light across the misty harbor pier.');
    expect(secondChapterText).toContain('Chapter 2: The Lighthouse');

    // View and Remove buttons invoke their callbacks
    const buttons = findElementsByTag(illustrationsList, 'BUTTON');
    const viewBtn = buttons.find((b) => b.textContent === 'View');
    const removeBtn = buttons.find((b) => b.textContent === 'Remove');
    expect(viewBtn).toBeDefined();
    expect(removeBtn).toBeDefined();

    viewBtn?.listeners.click?.[0]?.({});
    expect(onSelectIllustration).toHaveBeenCalledWith(expect.objectContaining({ id: 'ill-ch1' }));

    removeBtn?.listeners.click?.[0]?.({});
    expect(onRemoveIllustration).toHaveBeenCalledWith(expect.objectContaining({ id: 'ill-ch1' }));

    // Clearing illustrations hides the list and restores empty message
    panel.setIllustrations?.([]);
    expect(illustrationsList.hidden).toBe(true);
    expect(collectText(rootEl)).toContain('No saved scene illustrations yet');
  });

  it('restores keyboard focus with focusIllustration for matching item, remaining item, and empty list', () => {
    const dom = installStubDom();
    const panel = createWhosWhoPanel({ onSelectAppearance: vi.fn() });
    const rootEl = panel.root as unknown as StubElement;

    const characters: WhosWhoCharacter[] = [
      {
        id: 'char-1',
        mainName: 'Captain Rowan',
        aliases: [],
        firstAppearanceOffset: 0,
        lastAppearanceOffset: 100,
        firstAppearance: { sectionIndex: 0, sectionTitle: 'Chapter 1: The Harbor', characterOffset: 0 },
        lastAppearance: { sectionIndex: 0, sectionTitle: 'Chapter 1: The Harbor', characterOffset: 100 },
        mentionCount: 2,
        relations: [],
      },
    ];
    const ill1 = {
      id: 'ill-1',
      bookId: 'book-1',
      sectionIndex: 0,
      sectionTitle: 'Chapter 1: The Harbor',
      altText: 'Lantern light across the misty harbor pier.',
      passage: 'Captain Rowan stood at the pier.',
      promptUsed: 'Book illustration: Lantern light',
      provider: 'openai' as const,
      model: 'gpt-image-1',
      mimeType: 'image/png' as const,
      imageData: new Uint8Array([1, 2, 3, 4]).buffer,
      characterOffset: 120,
      source: 'ai' as const,
      createdAt: 1000,
    };
    const ill2 = {
      id: 'ill-2',
      bookId: 'book-1',
      sectionIndex: 1,
      sectionTitle: 'Chapter 2: The Lighthouse',
      altText: 'Beam of light sweeping the rocky coast.',
      passage: 'The lighthouse beam swept the coast.',
      promptUsed: 'Book illustration: Beam of light',
      provider: 'openai' as const,
      model: 'gpt-image-1',
      mimeType: 'image/png' as const,
      imageData: new Uint8Array([5, 6, 7, 8]).buffer,
      characterOffset: 240,
      source: 'ai' as const,
      createdAt: 2000,
    };

    panel.setCharacters(characters);
    panel.setIllustrations?.([ill1, ill2]);

    // Hidden panel returns false and does not move focus
    expect(panel.focusIllustration?.('ill-2')).toBe(false);
    expect(dom.getActiveElement()).toBeNull();

    // Visible panel focuses matching illustration's View button
    panel.setHidden(false);
    expect(panel.focusIllustration?.('ill-2')).toBe(true);
    expect(panel.getActiveTab()).toBe('map');
    expect(dom.getActiveElement()?.className).toContain('whos-who-illustrations-view-button');
    expect(dom.getActiveElement()?.attributes['aria-label']).toContain('Chapter 2: The Lighthouse');

    // Missing/deleted ID falls back to the first remaining illustration's View button
    panel.setIllustrations?.([ill2]);
    expect(panel.focusIllustration?.('ill-1')).toBe(true);
    expect(dom.getActiveElement()?.className).toContain('whos-who-illustrations-view-button');
    expect(dom.getActiveElement()?.attributes['aria-label']).toContain('Chapter 2: The Lighthouse');

    // Empty illustrations list with characters present focuses #whos-who-illustrations-heading (tabIndex = -1)
    panel.setIllustrations?.([]);
    expect(panel.focusIllustration?.()).toBe(true);
    expect(dom.getActiveElement()?.id).toBe('whos-who-illustrations-heading');
    expect(dom.getActiveElement()?.tabIndex).toBe(-1);

    // Empty illustrations list with zero characters still keeps mapPanel visible, focusing #whos-who-illustrations-heading
    panel.setCharacters([]);
    expect(panel.focusIllustration?.()).toBe(true);
    expect(dom.getActiveElement()?.id).toBe('whos-who-illustrations-heading');
    expect(findElementsByTag(rootEl, 'H3').find((h) => h.id === 'whos-who-illustrations-heading')?.tabIndex).toBe(-1);
  });

  it('shows Family tab only when explicit families exist, renders accessible SVG and list with passage links, and renders Timeline without innerHTML', () => {
    const dom = installStubDom();
    const onSelectAppearance = vi.fn();
    const onSelectPassage = vi.fn();
    const panel = createWhosWhoPanel({ onSelectAppearance, onSelectPassage });

    const rootEl = panel.root as unknown as StubElement;
    const buttons = findElementsByTag(rootEl, 'BUTTON');
    const familyTab = buttons.find((b) => b.id === 'whos-who-tab-family')!;
    const timelineTab = buttons.find((b) => b.id === 'whos-who-tab-timeline')!;
    const tablist = findElementsByTag(rootEl, 'DIV').find((d) => d.attributes.role === 'tablist')!;

    // Initially no families -> Family tab is hidden
    expect(familyTab.hidden).toBe(true);

    // Characters WITHOUT explicit kinship -> Family tab remains hidden
    panel.setCharacters([
      {
        id: 'c1',
        mainName: 'Jim Hawkins',
        aliases: [],
        firstAppearanceOffset: 0,
        lastAppearanceOffset: 40,
        mentionCount: 2,
        firstAppearance: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 40, sectionTitle: 'Chapter 1' },
        relations: [
          {
            targetCharacterId: 'c2',
            targetName: 'Billy Bones',
            kind: 'talks-to',
            label: 'talks with',
            count: 1,
            evidenceOffset: 20,
            passage: { sectionIndex: 0, characterOffset: 20, sectionTitle: 'Chapter 1' },
          },
        ],
      },
      {
        id: 'c2',
        mainName: 'Billy Bones',
        aliases: [],
        firstAppearanceOffset: 10,
        lastAppearanceOffset: 30,
        mentionCount: 2,
        firstAppearance: { sectionIndex: 0, characterOffset: 10, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 30, sectionTitle: 'Chapter 1' },
      },
    ]);
    expect(familyTab.hidden).toBe(true);

    // Keyboard End skips hidden Family tab and lands on Timeline
    tablist.listeners.keydown?.[0]?.({ key: 'End', preventDefault: vi.fn() });
    expect(panel.getActiveTab()).toBe('timeline');
    expect(timelineTab.attributes['aria-selected']).toBe('true');

    // Supply an explicit family -> Family tab becomes visible
    panel.setCharacters([
      {
        id: 'c1',
        mainName: 'Jim Hawkins',
        aliases: [],
        firstAppearanceOffset: 0,
        lastAppearanceOffset: 40,
        mentionCount: 2,
        firstAppearance: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1: Benbow Inn' },
        lastAppearance: { sectionIndex: 0, characterOffset: 40, sectionTitle: 'Chapter 1: Benbow Inn' },
        relations: [
          {
            targetCharacterId: 'c3',
            targetName: 'Mrs. Sarah Hawkins',
            kind: 'explicit',
            label: 'son of',
            count: 1,
            evidenceOffset: 12,
            passage: { sectionIndex: 0, characterOffset: 12, sectionTitle: 'Chapter 1: Benbow Inn' },
          },
        ],
      },
      {
        id: 'c3',
        mainName: 'Mrs. Sarah Hawkins',
        aliases: [],
        firstAppearanceOffset: 12,
        lastAppearanceOffset: 35,
        mentionCount: 2,
        firstAppearance: { sectionIndex: 0, characterOffset: 12, sectionTitle: 'Chapter 1: Benbow Inn' },
        lastAppearance: { sectionIndex: 0, characterOffset: 35, sectionTitle: 'Chapter 1: Benbow Inn' },
        relations: [
          {
            targetCharacterId: 'c1',
            targetName: 'Jim Hawkins',
            kind: 'explicit',
            label: 'mother of',
            count: 1,
            evidenceOffset: 12,
            passage: { sectionIndex: 0, characterOffset: 12, sectionTitle: 'Chapter 1: Benbow Inn' },
          },
        ],
      },
    ]);
    expect(familyTab.hidden).toBe(false);

    // Switch to Family tab and inspect SVG + accessible list
    panel.setActiveTab('family', { focusTab: true });
    expect(panel.getActiveTab()).toBe('family');
    const famSvg = panel.familySvg as unknown as StubElement;
    expect(famSvg.attributes.role).toBe('img');
    expect(findElementsByTag(famSvg, 'TITLE')[0]?.textContent).toBe('Family tree so far');
    expect(collectText(famSvg)).toContain('Hawkins family');
    expect(collectText(famSvg)).toContain('Jim Hawkins');
    expect(collectText(famSvg)).toContain('Mrs. Sarah Hawkins');

    const famListEl = panel.familyList as unknown as StubElement;
    const famLinks = findElementsByTag(famListEl, 'A');
    expect(famLinks).toHaveLength(1);
    expect(collectText(famLinks[0]!)).toContain('Chapter 1: Benbow Inn');
    famLinks[0]?.listeners.click?.[0]?.({ preventDefault: vi.fn() });
    expect(onSelectPassage).toHaveBeenCalledTimes(1);

    // Supply Timeline and verify chapters, first appearances, speakers, and verbatim events
    panel.setTimeline?.({
      chapters: [
        {
          sectionIndex: 0,
          sectionTitle: 'Chapter 1: Benbow Inn',
          firstAppearances: [
            {
              characterId: 'c1',
              name: 'Jim Hawkins',
              passage: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1: Benbow Inn' },
            },
          ],
          mainSpeakers: [
            {
              characterId: 'c1',
              name: 'Jim Hawkins',
              quoteCount: 2,
              passage: { sectionIndex: 0, characterOffset: 15, sectionTitle: 'Chapter 1: Benbow Inn' },
            },
          ],
          events: [
            {
              text: 'Billy Bones arrived at the Benbow Inn with his heavy sea-chest.',
              passage: { sectionIndex: 0, characterOffset: 25, sectionTitle: 'Chapter 1: Benbow Inn' },
            },
          ],
        },
      ],
    });
    panel.setActiveTab('timeline');
    const tlEl = panel.timelineList as unknown as StubElement;
    expect(tlEl.children).toHaveLength(1);
    const tlText = collectText(tlEl);
    expect(tlText).toContain('Chapter 1: Benbow Inn');
    expect(tlText).toContain('Jim Hawkins (2 quotes)');
    expect(tlText).toContain('Billy Bones arrived at the Benbow Inn with his heavy sea-chest.');

    const tlLinks = findElementsByTag(tlEl, 'A');
    expect(tlLinks).toHaveLength(3);
    tlLinks[2]?.listeners.click?.[0]?.({ preventDefault: vi.fn() });
    expect(onSelectPassage).toHaveBeenCalledTimes(2);

    // Clearing families while on Family tab falls back cleanly to List tab
    panel.setActiveTab('family');
    panel.setFamilyTree?.({ families: [] });
    expect(familyTab.hidden).toBe(true);
    expect(panel.getActiveTab()).toBe('list');
    expect(dom.wasInnerHtmlAssigned()).toBe(false);
  });

  it('preserves keyboard focus across AI edits, empty submits, removals, undo-merge, and cancelEditing', () => {
    const dom = installStubDom();
    const onSelectAppearance = vi.fn();
    let characters: WhosWhoCharacter[] = [
      {
        id: 'char-1',
        mainName: 'Clara Vance',
        aliases: [],
        source: 'ai',
        descriptionSoFar: 'Watches the lantern pier.',
        descriptionSource: 'ai',
        firstAppearanceOffset: 0,
        lastAppearanceOffset: 60,
        mentionCount: 3,
        firstAppearance: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 60, sectionTitle: 'Chapter 1' },
        relations: [
          {
            targetCharacterId: 'char-2',
            targetName: 'Captain Rowan',
            kind: 'explicit',
            label: 'ally of',
            count: 1,
            evidenceOffset: 20,
            source: 'ai',
            passage: { sectionIndex: 0, characterOffset: 20, sectionTitle: 'Chapter 1' },
          },
        ],
      },
      {
        id: 'char-2',
        mainName: 'Captain Rowan',
        aliases: ['Rowan'],
        aiMergedFrom: ['char-rowan-alt'],
        descriptionSoFar: 'Checks the mooring ropes.',
        descriptionSource: 'ai',
        firstAppearanceOffset: 10,
        lastAppearanceOffset: 80,
        mentionCount: 2,
        firstAppearance: { sectionIndex: 0, characterOffset: 10, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 80, sectionTitle: 'Chapter 1' },
      },
    ];

    const panel = createWhosWhoPanel({
      onSelectAppearance,
      onCorrectAiDescription(character, nextDescription) {
        characters = characters.map((c) =>
          c.id === character.id ? { ...c, descriptionSoFar: nextDescription, descriptionSource: 'user' } : c,
        );
        panel.setCharacters(characters);
      },
      onRemoveAiDescription(character) {
        characters = characters.map((c) => {
          if (c.id !== character.id) return c;
          const { descriptionSoFar: _d, descriptionSource: _s, ...rest } = c;
          return rest;
        });
        panel.setCharacters(characters);
      },
      onRenameAiCharacter(character, nextName) {
        characters = characters.map((c) => (c.id === character.id ? { ...c, mainName: nextName } : c));
        panel.setCharacters(characters);
      },
      onRemoveAiCharacter(character) {
        characters = characters.filter((c) => c.id !== character.id);
        panel.setCharacters(characters);
      },
      onUndoAiMerge(character) {
        characters = characters.map((c) => {
          if (c.id !== character.id) return c;
          const { aiMergedFrom: _m, ...rest } = c;
          return rest;
        });
        panel.setCharacters(characters);
      },
      onRemoveAiRelation(character, relation) {
        characters = characters.map((c) =>
          c.id === character.id
            ? { ...c, relations: (c.relations ?? []).filter((r) => r !== relation) }
            : c,
        );
        panel.setCharacters(characters);
      },
    });

    panel.setHidden(false);
    panel.setCharacters(characters);

    const listEl = panel.list as unknown as StubElement;
    const findBtn = (label: string): StubElement =>
      findElementsByTag(listEl, 'BUTTON').find((b) => b.attributes['aria-label'] === label)!;

    // 1. Description empty submit keeps form open with inline validation error and focus on input; cancel restores focus
    const editDescBtn1 = findBtn('Edit description for Clara Vance');
    editDescBtn1.listeners.click?.[0]?.({});
    expect(panel.isEditing()).toBe(true);
    const descForm1 = findElementsByTag(listEl, 'FORM').find((f) => !f.hidden)!;
    const descInput1 = findElementsByTag(descForm1, 'INPUT')[0]! as StubElement & { value: string };
    descInput1.value = '   ';
    descForm1.listeners.submit?.[0]?.({ preventDefault: vi.fn() });
    expect(descForm1.hidden).toBe(false);
    expect(panel.isEditing()).toBe(true);
    expect(descInput1.attributes['aria-invalid']).toBe('true');
    expect(dom.getActiveElement()).toBe(descInput1);
    const descCancelBtn1 = findElementsByTag(descForm1, 'BUTTON').find((b) => b.textContent === 'Cancel')!;
    descCancelBtn1.listeners.click?.[0]?.({});
    expect(descForm1.hidden).toBe(true);
    expect(panel.isEditing()).toBe(false);
    expect(dom.getActiveElement()).toBe(editDescBtn1);

    // 2. Description save re-renders and restores focus to replacement Edit button
    editDescBtn1.listeners.click?.[0]?.({});
    descInput1.value = 'Harbor keeper at the lantern pier.';
    descForm1.listeners.submit?.[0]?.({ preventDefault: vi.fn() });
    expect(dom.getActiveElement()?.attributes['aria-label']).toBe('Edit description for Clara Vance');
    expect(dom.getActiveElement()).not.toBe(editDescBtn1);

    // 3. Description removal falls back to the character's name heading
    const removeDescBtn = findBtn('Remove description for Clara Vance');
    removeDescBtn.focus();
    removeDescBtn.listeners.click?.[0]?.({});
    expect(dom.getActiveElement()?.tagName).toBe('H3');
    expect(collectText(dom.getActiveElement()!)).toBe('Clara Vance');

    // 4. AI character rename empty submit keeps form open with validation error and focus on input; cancel restores focus
    const editNameBtn = findBtn('Edit name for Clara Vance');
    editNameBtn.listeners.click?.[0]?.({});
    expect(panel.isEditing()).toBe(true);
    const renameForm = findElementsByTag(listEl, 'FORM').find((f) => !f.hidden)!;
    const renameInput = findElementsByTag(renameForm, 'INPUT')[0]! as StubElement & { value: string };
    renameInput.value = '   ';
    renameForm.listeners.submit?.[0]?.({ preventDefault: vi.fn() });
    expect(renameForm.hidden).toBe(false);
    expect(renameInput.attributes['aria-invalid']).toBe('true');
    expect(dom.getActiveElement()).toBe(renameInput);
    const renameCancelBtn = findElementsByTag(renameForm, 'BUTTON').find((b) => b.textContent === 'Cancel')!;
    renameCancelBtn.listeners.click?.[0]?.({});
    expect(renameForm.hidden).toBe(true);
    expect(dom.getActiveElement()).toBe(editNameBtn);

    // 5. AI character rename save restores focus to replacement Edit name button
    editNameBtn.listeners.click?.[0]?.({});
    renameInput.value = 'Clara V.';
    renameForm.listeners.submit?.[0]?.({ preventDefault: vi.fn() });
    expect(dom.getActiveElement()?.attributes['aria-label']).toBe('Edit name for Clara V.');

    // 6. Opening two inline forms then calling cancelEditing hides both and focuses the active form's trigger
    const editNameBtn2 = findBtn('Edit name for Clara V.');
    const editRowanDescBtn = findBtn('Edit description for Captain Rowan');
    editNameBtn2.listeners.click?.[0]?.({});
    editRowanDescBtn.listeners.click?.[0]?.({});
    expect(panel.isEditing()).toBe(true);
    expect(panel.cancelEditing({ restoreFocus: true })).toBe(true);
    expect(panel.isEditing()).toBe(false);
    expect(dom.getActiveElement()).toBe(editRowanDescBtn);
    expect(panel.cancelEditing({ restoreFocus: true })).toBe(false);

    // 7. Relation removal falls back to the character's name heading
    const removeRelBtn = findElementsByTag(listEl, 'BUTTON').find((b) =>
      b.attributes['aria-label']?.startsWith('Remove AI connection'),
    )!;
    removeRelBtn.focus();
    removeRelBtn.listeners.click?.[0]?.({});
    expect(dom.getActiveElement()?.tagName).toBe('H3');
    expect(collectText(dom.getActiveElement()!)).toBe('Clara V.');

    // 8. Undo merge falls back to the character's name heading
    const undoMergeBtn = findBtn('Undo merge for Captain Rowan');
    undoMergeBtn.focus();
    undoMergeBtn.listeners.click?.[0]?.({});
    expect(dom.getActiveElement()?.tagName).toBe('H3');
    expect(collectText(dom.getActiveElement()!)).toBe('Captain Rowan');

    // 9. Removing an AI character falls back to the next remaining row's name heading
    const removeCharBtn = findBtn('Remove AI character Clara V.');
    removeCharBtn.focus();
    removeCharBtn.listeners.click?.[0]?.({});
    expect(dom.getActiveElement()?.tagName).toBe('H3');
    expect(collectText(dom.getActiveElement()!)).toBe('Captain Rowan');

    // 10. Removing the last remaining character falls back to the panel heading
    const rowanHeading = findElementsByTag(listEl, 'H3')[0]!;
    rowanHeading.focus();
    panel.setCharacters([]);
    expect(dom.getActiveElement()).toBe(panel.heading as unknown as StubElement);
  });

  it('preserves keyboard focus in Map view across AI character removals, undo-merge, connection removals, last-character removal, and non-destructive re-renders', () => {
    const dom = installStubDom();
    const onSelectAppearance = vi.fn();
    let characters: WhosWhoCharacter[] = [
      {
        id: 'char-1',
        mainName: 'Clara Vance',
        aliases: [],
        source: 'ai',
        firstAppearanceOffset: 0,
        lastAppearanceOffset: 60,
        mentionCount: 5,
        firstAppearance: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 60, sectionTitle: 'Chapter 1' },
        relations: [
          {
            targetCharacterId: 'char-2',
            targetName: 'Captain Rowan',
            kind: 'talks-to',
            label: 'talks to',
            count: 2,
            evidenceOffset: 10,
            passage: { sectionIndex: 0, characterOffset: 10, sectionTitle: 'Chapter 1' },
          },
          {
            targetCharacterId: 'char-2',
            targetName: 'Captain Rowan',
            kind: 'explicit',
            label: 'ally of',
            count: 1,
            evidenceOffset: 20,
            source: 'ai',
            passage: { sectionIndex: 0, characterOffset: 20, sectionTitle: 'Chapter 1' },
          },
          {
            targetCharacterId: 'char-3',
            targetName: 'Mira Solis',
            kind: 'explicit',
            label: 'sister of',
            count: 1,
            evidenceOffset: 30,
            source: 'ai',
            passage: { sectionIndex: 0, characterOffset: 30, sectionTitle: 'Chapter 1' },
          },
        ],
      },
      {
        id: 'char-2',
        mainName: 'Captain Rowan',
        aliases: ['Rowan'],
        aiMergedFrom: ['char-rowan-alt'],
        firstAppearanceOffset: 10,
        lastAppearanceOffset: 80,
        mentionCount: 4,
        firstAppearance: { sectionIndex: 0, characterOffset: 10, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 80, sectionTitle: 'Chapter 1' },
      },
      {
        id: 'char-3',
        mainName: 'Mira Solis',
        aliases: [],
        source: 'ai',
        firstAppearanceOffset: 25,
        lastAppearanceOffset: 90,
        mentionCount: 2,
        firstAppearance: { sectionIndex: 0, characterOffset: 25, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 90, sectionTitle: 'Chapter 1' },
      },
    ];

    const panel = createWhosWhoPanel({
      onSelectAppearance,
      onRemoveAiCharacter(character) {
        characters = characters.filter((c) => c.id !== character.id);
        panel.setCharacters(characters);
      },
      onUndoAiMerge(character) {
        characters = characters.map((c) => {
          if (c.id !== character.id) return c;
          const { aiMergedFrom: _m, ...rest } = c;
          return rest;
        });
        panel.setCharacters(characters);
      },
      onRemoveAiRelation(character, relation) {
        characters = characters.map((c) =>
          c.id === character.id
            ? { ...c, relations: (c.relations ?? []).filter((r) => r !== relation) }
            : c,
        );
        panel.setCharacters(characters);
      },
    });

    panel.setHidden(false);
    panel.setActiveTab('map');
    panel.setCharacters(characters);

    const mapListEl = panel.mapList as unknown as StubElement;
    const findMapBtn = (label: string): StubElement =>
      findElementsByTag(mapListEl, 'BUTTON').find((b) => b.attributes['aria-label'] === label)!;

    // 1. Non-destructive re-render preserves focus on Remove AI character button
    const removeClaraBtn = findMapBtn('Remove AI character Clara Vance from map');
    removeClaraBtn.focus();
    characters = characters.map((c) => (c.id === 'char-3' ? { ...c, mentionCount: 3 } : c));
    panel.setCharacters(characters);
    expect(dom.getActiveElement()?.attributes['aria-label']).toBe('Remove AI character Clara Vance from map');
    expect(dom.getActiveElement()).not.toBe(removeClaraBtn);

    // 2. Non-destructive re-render preserves focus on Undo merge button
    const undoRowanBtn = findMapBtn('Undo merge for Captain Rowan');
    undoRowanBtn.focus();
    characters = characters.map((c) => (c.id === 'char-3' ? { ...c, mentionCount: 2 } : c));
    panel.setCharacters(characters);
    expect(dom.getActiveElement()?.attributes['aria-label']).toBe('Undo merge for Captain Rowan');
    expect(dom.getActiveElement()).not.toBe(undoRowanBtn);

    // 3. Non-destructive re-render preserves focus on index-aligned Remove AI connection button (index 1, after non-AI index 0)
    const removeAllyRelBtn = findElementsByTag(mapListEl, 'BUTTON').find((b) =>
      b.attributes['aria-label']?.startsWith('Remove AI connection Ally of Captain Rowan'),
    )!;
    removeAllyRelBtn.focus();
    characters = characters.map((c) => (c.id === 'char-3' ? { ...c, mentionCount: 3 } : c));
    panel.setCharacters(characters);
    expect(dom.getActiveElement()?.attributes['aria-label']).toMatch(
      /^Remove AI connection Ally of Captain Rowan/,
    );
    expect(dom.getActiveElement()).not.toBe(removeAllyRelBtn);

    // 4. Removing an AI connection shifts the next AI connection into the same index and focuses its Remove button
    const removeAllyRelBtn2 = dom.getActiveElement()!;
    removeAllyRelBtn2.listeners.click?.[0]?.({});
    expect(dom.getActiveElement()?.attributes['aria-label']).toMatch(
      /^Remove AI connection Sister of Mira Solis/,
    );

    // 5. Removing the last AI connection at that index falls back to the character's map heading
    const removeSisterRelBtn = dom.getActiveElement()!;
    removeSisterRelBtn.listeners.click?.[0]?.({});
    expect(dom.getActiveElement()?.tagName).toBe('H4');
    expect(collectText(dom.getActiveElement()!)).toBe('Clara Vance');

    // 6. Undo merge in Map view falls back to the character's map heading
    const undoRowanBtn2 = findMapBtn('Undo merge for Captain Rowan');
    undoRowanBtn2.focus();
    undoRowanBtn2.listeners.click?.[0]?.({});
    expect(dom.getActiveElement()?.tagName).toBe('H4');
    expect(collectText(dom.getActiveElement()!)).toBe('Captain Rowan');

    // 7. Removing a non-final AI character (row 0) falls back to the next remaining row's map heading
    const removeClaraBtn2 = findMapBtn('Remove AI character Clara Vance from map');
    removeClaraBtn2.focus();
    removeClaraBtn2.listeners.click?.[0]?.({});
    expect(dom.getActiveElement()?.tagName).toBe('H4');
    expect(collectText(dom.getActiveElement()!)).toBe('Captain Rowan');

    // 8. Removing the final row in a multi-row map list clamps rowIndex to the previous row's map heading
    const removeMiraBtn = findMapBtn('Remove AI character Mira Solis from map');
    removeMiraBtn.focus();
    removeMiraBtn.listeners.click?.[0]?.({});
    expect(dom.getActiveElement()?.tagName).toBe('H4');
    expect(collectText(dom.getActiveElement()!)).toBe('Captain Rowan');

    // 9. Removing the last remaining AI character via Map Remove button focuses panel.heading
    characters = [
      {
        id: 'char-last',
        mainName: 'Last AI Character',
        aliases: [],
        source: 'ai',
        firstAppearanceOffset: 0,
        lastAppearanceOffset: 10,
        mentionCount: 1,
        firstAppearance: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 10, sectionTitle: 'Chapter 1' },
      },
    ];
    panel.setCharacters(characters);
    const removeLastBtn = findMapBtn('Remove AI character Last AI Character from map');
    removeLastBtn.focus();
    removeLastBtn.listeners.click?.[0]?.({});
    expect(dom.getActiveElement()).toBe(panel.heading as unknown as StubElement);
  });

  it('announces loading via a polite status region and keeps #whos-who-empty inside the active visible tabpanel', () => {
    installStubDom();
    const panel = createWhosWhoPanel({ onSelectAppearance: vi.fn() });
    const rootEl = panel.root as unknown as StubElement;
    const loadingEl = panel.loadingState as unknown as StubElement;
    const emptyEl = panel.emptyState as unknown as StubElement;
    const listPanel = findElementsByTag(rootEl, 'DIV').find((d) => d.id === 'whos-who-tabpanel-list')!;
    const mapPanel = findElementsByTag(rootEl, 'DIV').find((d) => d.id === 'whos-who-tabpanel-map')!;
    const illustrationsSection = findElementsByTag(rootEl, 'SECTION').find(
      (s) => s.id === 'whos-who-illustrations-section',
    )!;

    // #whos-who-loading has role="status" and aria-live="polite"
    expect(loadingEl.attributes.role).toBe('status');
    expect(loadingEl.attributes['aria-live']).toBe('polite');

    // Initial empty state: listPanel is visible and owns #whos-who-empty
    expect(listPanel.hidden).toBe(false);
    expect(listPanel.contains(emptyEl)).toBe(true);
    expect(emptyEl.hidden).toBe(false);

    // Loading state hides #whos-who-empty while keeping the active tabpanel visible
    panel.setLoading(true);
    expect(loadingEl.hidden).toBe(false);
    expect(emptyEl.hidden).toBe(true);
    expect(listPanel.hidden).toBe(false);

    panel.setLoading(false);
    expect(loadingEl.hidden).toBe(true);
    expect(emptyEl.hidden).toBe(false);
    expect(listPanel.hidden).toBe(false);

    // Switching to Map tab with 0 characters and 0 illustrations keeps mapPanel visible and moves #whos-who-empty inside it
    panel.setActiveTab('map');
    expect(listPanel.hidden).toBe(true);
    expect(mapPanel.hidden).toBe(false);
    expect(mapPanel.contains(emptyEl)).toBe(true);
    expect(emptyEl.hidden).toBe(false);
    expect(illustrationsSection.hidden).toBe(false);

    // Edge case: Map tab with 0 characters and >= 1 saved illustration keeps mapPanel and illustrationsSection visible with #whos-who-empty hidden
    panel.setIllustrations?.([
      {
        id: 'ill-empty-book',
        bookId: 'book-1',
        sectionIndex: 0,
        sectionTitle: 'Chapter 1: Harbor',
        altText: 'Mist over the stone pier.',
        passage: 'Mist hung over the pier.',
        promptUsed: 'Book illustration: Mist',
        provider: 'openai',
        model: 'gpt-image-1',
        mimeType: 'image/png',
        imageData: new Uint8Array([1, 2, 3]).buffer,
        characterOffset: 10,
        source: 'ai',
        createdAt: 1000,
      },
    ]);
    expect(mapPanel.hidden).toBe(false);
    expect(illustrationsSection.hidden).toBe(false);
    expect(emptyEl.hidden).toBe(true);

    // Switching back to List tab moves #whos-who-empty back into listPanel and reveals it
    panel.setActiveTab('list');
    expect(listPanel.hidden).toBe(false);
    expect(mapPanel.hidden).toBe(true);
    expect(listPanel.contains(emptyEl)).toBe(true);
    expect(emptyEl.hidden).toBe(false);
  });

  it('wires unique aria-controls and synced aria-expanded on inline edit buttons and unique aria-labels on same-chapter illustrations', () => {
    const dom = installStubDom();
    const panel = createWhosWhoPanel({ onSelectAppearance: vi.fn() });
    panel.setHidden(false);

    const characters: WhosWhoCharacter[] = [
      {
        id: 'char/a 1',
        mainName: 'Clara Vance',
        aliases: [],
        source: 'ai',
        descriptionSoFar: 'Watches the lantern pier.',
        descriptionSource: 'ai',
        firstAppearanceOffset: 0,
        lastAppearanceOffset: 50,
        mentionCount: 2,
        firstAppearance: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 50, sectionTitle: 'Chapter 1' },
      },
      {
        id: 'char/a 2',
        mainName: 'Captain Rowan',
        aliases: [],
        source: 'ai',
        descriptionSoFar: 'Checks the mooring ropes.',
        descriptionSource: 'ai',
        firstAppearanceOffset: 10,
        lastAppearanceOffset: 60,
        mentionCount: 2,
        firstAppearance: { sectionIndex: 0, characterOffset: 10, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 60, sectionTitle: 'Chapter 1' },
      },
    ];
    panel.setCharacters(characters);

    const listEl = panel.list as unknown as StubElement;
    const buttons = findElementsByTag(listEl, 'BUTTON');
    const forms = findElementsByTag(listEl, 'FORM');

    const editName1 = buttons.find((b) => b.attributes['aria-label'] === 'Edit name for Clara Vance')!;
    const editName2 = buttons.find((b) => b.attributes['aria-label'] === 'Edit name for Captain Rowan')!;
    const editDesc1 = buttons.find((b) => b.attributes['aria-label'] === 'Edit description for Clara Vance')!;
    const editDesc2 = buttons.find((b) => b.attributes['aria-label'] === 'Edit description for Captain Rowan')!;

    const controlIds = [
      editName1.attributes['aria-controls'],
      editName2.attributes['aria-controls'],
      editDesc1.attributes['aria-controls'],
      editDesc2.attributes['aria-controls'],
    ];
    // All four IDs are non-empty, whitespace-free, unique, and match actual form IDs
    expect(new Set(controlIds).size).toBe(4);
    for (const id of controlIds) {
      expect(id).toBeTruthy();
      expect(id).not.toMatch(/\s/);
      expect(forms.some((f) => f.id === id)).toBe(true);
    }

    expect(editName1.attributes['aria-expanded']).toBe('false');
    expect(editDesc1.attributes['aria-expanded']).toBe('false');

    // Open and Cancel rename form
    editName1.listeners.click?.[0]?.({});
    expect(editName1.attributes['aria-expanded']).toBe('true');
    const renameForm1 = forms.find((f) => f.id === editName1.attributes['aria-controls'])!;
    const renameCancel1 = findElementsByTag(renameForm1, 'BUTTON').find((b) => b.textContent === 'Cancel')!;
    renameCancel1.listeners.click?.[0]?.({});
    expect(editName1.attributes['aria-expanded']).toBe('false');

    // Open and Submit description form
    editDesc1.listeners.click?.[0]?.({});
    expect(editDesc1.attributes['aria-expanded']).toBe('true');
    const descForm1 = forms.find((f) => f.id === editDesc1.attributes['aria-controls'])!;
    descForm1.listeners.submit?.[0]?.({ preventDefault: vi.fn() });
    expect(editDesc1.attributes['aria-expanded']).toBe('false');

    // Second activation collapses the open form and keeps focus on the disclosure button
    editName1.listeners.click?.[0]?.({});
    expect(editName1.attributes['aria-expanded']).toBe('true');
    expect(renameForm1.hidden).toBe(false);
    editName1.listeners.click?.[0]?.({});
    expect(editName1.attributes['aria-expanded']).toBe('false');
    expect(renameForm1.hidden).toBe(true);
    expect(dom.getActiveElement()).toBe(editName1);

    editDesc1.listeners.click?.[0]?.({});
    expect(editDesc1.attributes['aria-expanded']).toBe('true');
    expect(descForm1.hidden).toBe(false);
    editDesc1.listeners.click?.[0]?.({});
    expect(editDesc1.attributes['aria-expanded']).toBe('false');
    expect(descForm1.hidden).toBe(true);
    expect(dom.getActiveElement()).toBe(editDesc1);

    // Opening a sibling form closes the previously open form, and cancelEditing resets aria-expanded
    editName1.listeners.click?.[0]?.({});
    expect(editName1.attributes['aria-expanded']).toBe('true');
    expect(renameForm1.hidden).toBe(false);
    editDesc1.listeners.click?.[0]?.({});
    expect(editName1.attributes['aria-expanded']).toBe('false');
    expect(renameForm1.hidden).toBe(true);
    expect(editDesc1.attributes['aria-expanded']).toBe('true');
    expect(descForm1.hidden).toBe(false);
    expect(panel.cancelEditing({ restoreFocus: true })).toBe(true);
    expect(editName1.attributes['aria-expanded']).toBe('false');
    expect(editDesc1.attributes['aria-expanded']).toBe('false');

    // Open then setHidden(true) resets aria-expanded
    editName1.listeners.click?.[0]?.({});
    expect(editName1.attributes['aria-expanded']).toBe('true');
    panel.setHidden(true);
    expect(editName1.attributes['aria-expanded']).toBe('false');

    // Multiple illustrations in the same chapter have distinct aria-labels on View and Remove buttons
    panel.setIllustrations?.([
      {
        id: 'ill-same-1',
        bookId: 'book-1',
        sectionIndex: 0,
        sectionTitle: 'Chapter 1: Harbor',
        altText: 'Lantern glowing on the timber pier.',
        passage: 'Lantern glowing.',
        promptUsed: 'Lantern',
        provider: 'openai',
        model: 'gpt-image-1',
        mimeType: 'image/png',
        imageData: new Uint8Array([1, 2]).buffer,
        characterOffset: 10,
        source: 'ai',
        createdAt: 1000,
      },
      {
        id: 'ill-same-2',
        bookId: 'book-1',
        sectionIndex: 0,
        sectionTitle: 'Chapter 1: Harbor',
        altText: 'Small skiff tied beside the stone wall.',
        passage: 'Small skiff.',
        promptUsed: 'Skiff',
        provider: 'openai',
        model: 'gpt-image-1',
        mimeType: 'image/png',
        imageData: new Uint8Array([3, 4]).buffer,
        characterOffset: 80,
        source: 'ai',
        createdAt: 2000,
      },
    ]);

    const illustrationsList = panel.illustrationsList as unknown as StubElement;
    const illButtons = findElementsByTag(illustrationsList, 'BUTTON');
    const viewLabels = illButtons.filter((b) => b.textContent === 'View').map((b) => b.attributes['aria-label']);
    const removeLabels = illButtons.filter((b) => b.textContent === 'Remove').map((b) => b.attributes['aria-label']);
    expect(viewLabels).toHaveLength(2);
    expect(removeLabels).toHaveLength(2);
    expect(new Set(viewLabels).size).toBe(2);
    expect(new Set(removeLabels).size).toBe(2);
    expect(viewLabels[0]).toContain('Chapter 1: Harbor');
    expect(viewLabels[1]).toContain('Chapter 1: Harbor');
  });

  it('provides keyboard-accessible character highlight toggle buttons in the Map connections list synced with SVG nodes', () => {
    const dom = installStubDom();
    const panel = createWhosWhoPanel({ onSelectAppearance: vi.fn() });
    panel.setHidden(false);

    const characters: WhosWhoCharacter[] = [
      {
        id: 'char-1',
        mainName: 'Jim Hawkins',
        aliases: [],
        firstAppearanceOffset: 0,
        lastAppearanceOffset: 60,
        mentionCount: 3,
        firstAppearance: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 60, sectionTitle: 'Chapter 1' },
        relations: [
          {
            targetCharacterId: 'char-2',
            targetName: 'Billy Bones',
            kind: 'talks-to',
            label: 'talks with',
            count: 2,
            evidenceOffset: 20,
            passage: { sectionIndex: 0, characterOffset: 20, sectionTitle: 'Chapter 1' },
          },
        ],
      },
      {
        id: 'char-2',
        mainName: 'Billy Bones',
        aliases: [],
        firstAppearanceOffset: 15,
        lastAppearanceOffset: 50,
        mentionCount: 2,
        firstAppearance: { sectionIndex: 0, characterOffset: 15, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 50, sectionTitle: 'Chapter 1' },
      },
    ];
    panel.setCharacters(characters);
    panel.setActiveTab('map');

    const mapListEl = panel.mapList as unknown as StubElement;
    const mapSvgEl = panel.mapSvg as unknown as StubElement;
    const selectBtns = findElementsByTag(mapListEl, 'BUTTON').filter((b) =>
      b.className.includes('whos-who-map-select-btn'),
    );
    expect(selectBtns).toHaveLength(2);

    const jimBtn = selectBtns.find((b) => b.attributes['aria-label'] === 'Highlight Jim Hawkins on relationship map')!;
    const bonesBtn = selectBtns.find((b) => b.attributes['aria-label'] === 'Highlight Billy Bones on relationship map')!;
    expect(jimBtn.attributes['aria-pressed']).toBe('false');
    expect(bonesBtn.attributes['aria-pressed']).toBe('false');

    // Activating Jim's button highlights Jim's SVG node, connected edge, and list item
    jimBtn.focus();
    jimBtn.listeners.click?.[0]?.({});
    expect(jimBtn.attributes['aria-pressed']).toBe('true');
    expect(bonesBtn.attributes['aria-pressed']).toBe('false');

    const svgNodes = findElementsByTag(mapSvgEl, 'G').filter((g) => g.attributes['data-character-id']);
    const jimNode = svgNodes.find((g) => g.attributes['data-character-id'] === 'char-1')!;
    const bonesNode = svgNodes.find((g) => g.attributes['data-character-id'] === 'char-2')!;
    expect(jimNode.classes.has('is-active')).toBe(true);
    expect(bonesNode.classes.has('is-active')).toBe(false);

    // Clicking Billy's SVG node syncs aria-pressed back to the Connections list buttons
    bonesNode.listeners.click?.[0]?.({});
    expect(jimBtn.attributes['aria-pressed']).toBe('false');
    expect(bonesBtn.attributes['aria-pressed']).toBe('true');
    expect(bonesNode.classes.has('is-active')).toBe(true);

    // Clicking Billy's button again toggles highlight off
    bonesBtn.listeners.click?.[0]?.({});
    expect(bonesBtn.attributes['aria-pressed']).toBe('false');
    expect(bonesNode.classes.has('is-active')).toBe(false);

    // Re-rendering while focused on selectBtn preserves focus on the replacement selectBtn
    jimBtn.focus();
    panel.setCharacters([
      ...characters,
      {
        id: 'char-3',
        mainName: 'Dr. Livesey',
        aliases: [],
        firstAppearanceOffset: 70,
        lastAppearanceOffset: 90,
        mentionCount: 1,
        firstAppearance: { sectionIndex: 0, characterOffset: 70, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 90, sectionTitle: 'Chapter 1' },
      },
    ]);
    expect(dom.getActiveElement()?.attributes['aria-label']).toBe('Highlight Jim Hawkins on relationship map');
  });

  it('sorts Who’s who list by importance by default and switches to first appearance via Sort by select', () => {
    installStubDom();
    const panel = createWhosWhoPanel({ onSelectAppearance: vi.fn() });

    const characters: WhosWhoCharacter[] = [
      {
        id: 'char-minor',
        mainName: 'Orson Fenwick',
        aliases: [],
        firstAppearanceOffset: 10,
        lastAppearanceOffset: 25,
        mentionCount: 1,
        speakingLineCount: 0,
        totalRelationCount: 0,
        firstAppearance: { sectionIndex: 0, characterOffset: 10, sectionTitle: 'CHAPTER I.' },
        lastAppearance: { sectionIndex: 0, characterOffset: 25, sectionTitle: 'CHAPTER I.' },
      },
      {
        id: 'char-lead',
        mainName: 'Maren Halstead',
        aliases: ['Maren'],
        firstAppearanceOffset: 120,
        lastAppearanceOffset: 600,
        mentionCount: 14,
        speakingLineCount: 6,
        totalRelationCount: 4,
        firstAppearance: { sectionIndex: 0, characterOffset: 120, sectionTitle: 'CHAPTER I.' },
        lastAppearance: { sectionIndex: 0, characterOffset: 600, sectionTitle: 'CHAPTER II.' },
      },
      {
        id: 'char-mid',
        mainName: 'Corbin Vane',
        aliases: [],
        firstAppearanceOffset: 60,
        lastAppearanceOffset: 420,
        mentionCount: 5,
        speakingLineCount: 2,
        totalRelationCount: 1,
        firstAppearance: { sectionIndex: 0, characterOffset: 60, sectionTitle: 'CHAPTER I.' },
        lastAppearance: { sectionIndex: 0, characterOffset: 420, sectionTitle: 'CHAPTER II.' },
      },
    ];

    panel.setCharacters(characters);

    const listEl = panel.list as unknown as StubElement;
    const getDisplayedNames = (): string[] =>
      listEl.children.map((li) => collectText(findElementsByTag(li as StubElement, 'H3')[0]!));

    // Default sort order is importance so far
    expect(panel.getSortOrder?.()).toBe('importance');
    expect(getDisplayedNames()).toEqual(['Maren Halstead', 'Corbin Vane', 'Orson Fenwick']);

    // Switch to first appearance via the select control
    const sortSelectEl = panel.sortSelect as unknown as StubElement;
    sortSelectEl.value = 'first-appearance';
    sortSelectEl.listeners.change?.[0]?.({});
    expect(panel.getSortOrder?.()).toBe('first-appearance');
    expect(getDisplayedNames()).toEqual(['Orson Fenwick', 'Corbin Vane', 'Maren Halstead']);

    // Switch back to importance via API
    panel.setSortOrder?.('importance');
    expect(getDisplayedNames()).toEqual(['Maren Halstead', 'Corbin Vane', 'Orson Fenwick']);
  });

  it('caps Relationship Map SVG to top 15 most important characters by default, expands with Show all, and always lists all characters in the accessible connections list', () => {
    installStubDom();
    const panel = createWhosWhoPanel({ onSelectAppearance: vi.fn() });

    const characters: WhosWhoCharacter[] = Array.from({ length: 18 }, (_, i) => {
      const rank = i + 1;
      const targetIdx = i === 0 ? 1 : 0;
      return {
        id: `char-${rank}`,
        mainName: `Character ${String(rank).padStart(2, '0')}`,
        aliases: [],
        firstAppearanceOffset: i * 100,
        lastAppearanceOffset: i * 100 + 80,
        // Reverse importance so Character 18 is most important and Character 01 is least
        mentionCount: rank * 2,
        speakingLineCount: rank,
        totalRelationCount: 1,
        firstAppearance: { sectionIndex: 0, characterOffset: i * 100, sectionTitle: 'CHAPTER I.' },
        lastAppearance: { sectionIndex: 0, characterOffset: i * 100 + 80, sectionTitle: 'CHAPTER I.' },
        relations: [
          {
            targetCharacterId: `char-${targetIdx + 1}`,
            targetName: `Character ${String(targetIdx + 1).padStart(2, '0')}`,
            kind: 'talks-to',
            label: 'talks with',
            count: 1,
            evidenceOffset: i * 100 + 20,
            passage: { sectionIndex: 0, characterOffset: i * 100 + 20, sectionTitle: 'CHAPTER I.' },
          },
        ],
      };
    });

    panel.setCharacters(characters);
    panel.setActiveTab('map');

    const mapSvgEl = panel.mapSvg as unknown as StubElement;
    const mapListEl = panel.mapList as unknown as StubElement;
    const showAllBtn = panel.mapShowAllButton as unknown as StubElement;

    const getSvgNodes = () =>
      findElementsByTag(mapSvgEl, 'G').filter((g) => g.attributes['data-character-id']);

    // Default: SVG shows top 15 most important (Character 18 down to Character 04)
    expect(getSvgNodes()).toHaveLength(15);
    expect(getSvgNodes().some((g) => g.attributes['data-character-id'] === 'char-18')).toBe(true);
    expect(getSvgNodes().some((g) => g.attributes['data-character-id'] === 'char-1')).toBe(false);
    expect(showAllBtn.hidden).toBe(false);
    expect(showAllBtn.attributes['aria-pressed']).toBe('false');
    expect(showAllBtn.textContent).toBe('Show all (18)');

    // Accessible connections list ALWAYS includes all 18 characters
    expect(mapListEl.children).toHaveLength(18);
    expect(collectText(mapListEl)).toContain('Character 01');
    expect(collectText(mapListEl)).toContain('Character 18');

    // Clicking Show all expands SVG to all 18 nodes
    showAllBtn.listeners.click?.[0]?.({});
    expect(getSvgNodes()).toHaveLength(18);
    expect(showAllBtn.attributes['aria-pressed']).toBe('true');
    expect(showAllBtn.textContent).toBe('Show top 15');

    // Clicking again collapses back to top 15
    showAllBtn.listeners.click?.[0]?.({});
    expect(getSvgNodes()).toHaveLength(15);
    expect(showAllBtn.attributes['aria-pressed']).toBe('false');
  });

  it('preserves keyboard focus on Timeline and Family links across async DOM re-renders', () => {
    const dom = installStubDom();
    const onSelectPassage = vi.fn();
    const panel = createWhosWhoPanel({ onSelectAppearance: vi.fn(), onSelectPassage });
    panel.setHidden(false);

    panel.setCharacters([
      {
        id: 'char-1',
        mainName: 'Maren Halstead',
        aliases: [],
        firstAppearanceOffset: 10,
        lastAppearanceOffset: 120,
        mentionCount: 4,
        firstAppearance: { sectionIndex: 0, characterOffset: 10, sectionTitle: 'Chapter 1: Harbor' },
        lastAppearance: { sectionIndex: 1, characterOffset: 120, sectionTitle: 'Chapter 2: Lantern' },
      },
    ]);

    panel.setActiveTab('timeline');
    panel.setTimeline?.({
      chapters: [
        {
          sectionIndex: 0,
          sectionTitle: 'Chapter 1: Harbor',
          firstAppearances: [],
          mainSpeakers: [],
          events: [
            {
              text: 'Maren Halstead arrived at the harbor before dusk.',
              passage: { sectionIndex: 0, characterOffset: 15, sectionTitle: 'Chapter 1: Harbor' },
            },
          ],
        },
        {
          sectionIndex: 1,
          sectionTitle: 'Chapter 2: Lantern',
          firstAppearances: [],
          mainSpeakers: [],
          events: [
            {
              text: 'Corbin Vane lit the brass lantern on the pier.',
              passage: { sectionIndex: 1, characterOffset: 40, sectionTitle: 'Chapter 2: Lantern' },
            },
          ],
        },
      ],
    });

    const timelineListEl = panel.timelineList as unknown as StubElement;
    const ch1EventLinkBefore = findElementsByTag(timelineListEl, 'A').find(
      (a) => a.dataset.timelineKind === 'event' && collectText(a).includes('Maren Halstead arrived'),
    )!;
    expect(ch1EventLinkBefore).toBeDefined();
    ch1EventLinkBefore.focus();
    expect(dom.getActiveElement()).toBe(ch1EventLinkBefore);

    // Async refresh updates Chapter 2 while Chapter 1 event link is focused
    panel.setTimeline?.({
      chapters: [
        {
          sectionIndex: 0,
          sectionTitle: 'Chapter 1: Harbor',
          firstAppearances: [],
          mainSpeakers: [],
          events: [
            {
              text: 'Maren Halstead arrived at the harbor before dusk.',
              passage: { sectionIndex: 0, characterOffset: 15, sectionTitle: 'Chapter 1: Harbor' },
            },
          ],
        },
        {
          sectionIndex: 1,
          sectionTitle: 'Chapter 2: Lantern',
          firstAppearances: [],
          mainSpeakers: [],
          events: [
            {
              text: 'Corbin Vane lit the brass lantern on the pier.',
              passage: { sectionIndex: 1, characterOffset: 40, sectionTitle: 'Chapter 2: Lantern' },
            },
            {
              text: 'Maren Halstead inspected the tide chart.',
              passage: { sectionIndex: 1, characterOffset: 110, sectionTitle: 'Chapter 2: Lantern' },
            },
          ],
        },
      ],
    });

    const activeAfterTimelineRerender = dom.getActiveElement();
    expect(activeAfterTimelineRerender).not.toBeNull();
    expect(activeAfterTimelineRerender).not.toBe(ch1EventLinkBefore);
    expect(activeAfterTimelineRerender?.dataset.timelineKind).toBe('event');
    expect(collectText(activeAfterTimelineRerender!)).toContain('Maren Halstead arrived at the harbor before dusk.');

    // Activating the restored link still navigates to Chapter 1
    activeAfterTimelineRerender?.listeners.click?.[0]?.({ preventDefault: vi.fn() });
    expect(onSelectPassage).toHaveBeenCalledWith(
      'event in Chapter 1: Harbor',
      { sectionIndex: 0, characterOffset: 15, sectionTitle: 'Chapter 1: Harbor' },
      null,
    );

    // Family view link focus preservation across re-render and fallback on empty tree
    const baseFamilyChars: WhosWhoCharacter[] = [
      {
        id: 'char-1',
        mainName: 'Maren Halstead',
        aliases: [],
        firstAppearanceOffset: 10,
        lastAppearanceOffset: 120,
        mentionCount: 4,
        firstAppearance: { sectionIndex: 0, characterOffset: 10, sectionTitle: 'Chapter 1: Harbor' },
        lastAppearance: { sectionIndex: 1, characterOffset: 120, sectionTitle: 'Chapter 2: Lantern' },
        relations: [
          {
            targetCharacterId: 'char-2',
            targetName: 'Tessa Halstead',
            kind: 'explicit',
            label: 'mother of',
            count: 1,
            evidenceOffset: 55,
            passage: { sectionIndex: 1, characterOffset: 55, sectionTitle: 'Chapter 2: Lantern' },
          },
        ],
      },
      {
        id: 'char-2',
        mainName: 'Tessa Halstead',
        aliases: [],
        firstAppearanceOffset: 50,
        lastAppearanceOffset: 90,
        mentionCount: 2,
        firstAppearance: { sectionIndex: 1, characterOffset: 50, sectionTitle: 'Chapter 2: Lantern' },
        lastAppearance: { sectionIndex: 1, characterOffset: 90, sectionTitle: 'Chapter 2: Lantern' },
      },
    ];
    panel.setCharacters(baseFamilyChars);
    panel.setActiveTab('family');

    const familyListEl = panel.familyList as unknown as StubElement;
    const famLinkBefore = findElementsByTag(familyListEl, 'A')[0]!;
    famLinkBefore.focus();
    expect(dom.getActiveElement()).toBe(famLinkBefore);

    panel.setCharacters([
      ...baseFamilyChars,
      {
        id: 'char-3',
        mainName: 'Gideon Halstead',
        aliases: [],
        firstAppearanceOffset: 95,
        lastAppearanceOffset: 115,
        mentionCount: 2,
        firstAppearance: { sectionIndex: 1, characterOffset: 95, sectionTitle: 'Chapter 2: Lantern' },
        lastAppearance: { sectionIndex: 1, characterOffset: 115, sectionTitle: 'Chapter 2: Lantern' },
      },
    ]);

    const activeAfterFamilyRerender = dom.getActiveElement();
    expect(activeAfterFamilyRerender).not.toBeNull();
    expect(activeAfterFamilyRerender).not.toBe(famLinkBefore);
    expect(collectText(activeAfterFamilyRerender!)).toContain('Halstead');

    // When family tree empties, focus falls back to the panel heading instead of dropping to body
    panel.setFamilyTree?.({ families: [] });
    expect(dom.getActiveElement()?.id).toBe('whos-who-heading');
  });

  it('only creates blob URLs for saved illustrations with valid raster MIME types and magic bytes', () => {
    installStubDom();
    const createdUrls: string[] = [];
    const createObjectUrlMock = vi.fn(() => {
      const url = `blob:gallery-${createdUrls.length + 1}`;
      createdUrls.push(url);
      return url;
    });
    const revokeObjectUrlMock = vi.fn();
    vi.stubGlobal('URL', {
      createObjectURL: createObjectUrlMock,
      revokeObjectURL: revokeObjectUrlMock,
    });

    const panel = createWhosWhoPanel({ onSelectAppearance: vi.fn() });
    const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    panel.setIllustrations?.([
      {
        id: 'ill-svg',
        bookId: 'book-1',
        sectionIndex: 0,
        sectionTitle: 'Chapter 1',
        altText: 'SVG payload',
        passage: 'Harbor pier.',
        promptUsed: 'Harbor pier.',
        provider: 'fixture',
        model: 'legacy',
        mimeType: 'image/svg+xml' as unknown as 'image/png',
        imageData: svgBytes.slice().buffer,
        characterOffset: 10,
        source: 'ai',
        createdAt: 1000,
      },
      {
        id: 'ill-spoofed',
        bookId: 'book-1',
        sectionIndex: 0,
        sectionTitle: 'Chapter 1',
        altText: 'Spoofed PNG payload',
        passage: 'Harbor pier.',
        promptUsed: 'Harbor pier.',
        provider: 'openai',
        model: 'gpt-image-1',
        mimeType: 'image/png',
        imageData: svgBytes.slice().buffer,
        characterOffset: 20,
        source: 'ai',
        createdAt: 2000,
      },
      {
        id: 'ill-valid-png',
        bookId: 'book-1',
        sectionIndex: 0,
        sectionTitle: 'Chapter 1',
        altText: 'Valid PNG harbor pier.',
        passage: 'Harbor pier.',
        promptUsed: 'Harbor pier.',
        provider: 'openai',
        model: 'gpt-image-1',
        mimeType: 'image/png',
        imageData: pngBytes.slice().buffer,
        characterOffset: 30,
        source: 'ai',
        createdAt: 3000,
      },
    ]);

    expect(createObjectUrlMock).toHaveBeenCalledTimes(1);
    const illustrationsList = panel.illustrationsList as unknown as StubElement;
    const imgs = findElementsByTag(illustrationsList, 'IMG');
    expect(imgs).toHaveLength(1);
    const imgEl = imgs[0] as unknown as { src?: string; alt?: string };
    expect(imgEl.src).toBe('blob:gallery-1');
    expect(imgEl.alt).toBe('');
  });

  it('uses decorative empty alt text on saved illustration thumbnails while keeping the visible caption', () => {
    installStubDom();
    class StubBlob {
      readonly parts: unknown[];
      readonly type: string;
      constructor(parts: unknown[], options?: { type?: string }) {
        this.parts = parts;
        this.type = options?.type ?? '';
      }
    }
    vi.stubGlobal('Blob', StubBlob);
    const createObjectUrlMock = vi.fn(() => 'blob:decorative-thumb-1');
    const revokeObjectUrlMock = vi.fn();
    vi.stubGlobal('URL', {
      createObjectURL: createObjectUrlMock,
      revokeObjectURL: revokeObjectUrlMock,
    });

    const panel = createWhosWhoPanel({ onSelectAppearance: vi.fn() });
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const description =
      'Lantern light over the foggy stone pier with Captain Rowan and Clara Vance watching the moored skiff.';

    panel.setIllustrations?.([
      {
        id: 'ill-decorative-1',
        bookId: 'book-1',
        sectionIndex: 0,
        sectionTitle: 'Chapter 1: Fog at the Pier',
        altText: description,
        passage: 'Captain Rowan stood at the weathered stone pier.',
        promptUsed: 'Book illustration: Harbor pier',
        provider: 'openai',
        model: 'gpt-image-1',
        mimeType: 'image/png',
        imageData: pngBytes.slice().buffer,
        characterOffset: 10,
        source: 'ai',
        createdAt: 1000,
      },
      {
        id: 'ill-empty-alt',
        bookId: 'book-1',
        sectionIndex: 0,
        sectionTitle: 'Chapter 1: Fog at the Pier',
        altText: '',
        passage: 'A brass lantern glowed above the moored skiff.',
        promptUsed: 'Book illustration: Lantern',
        provider: 'openai',
        model: 'gpt-image-1',
        mimeType: 'image/png',
        imageData: pngBytes.slice().buffer,
        characterOffset: 20,
        source: 'ai',
        createdAt: 2000,
      },
    ]);

    expect(createObjectUrlMock).toHaveBeenCalledTimes(2);
    const illustrationsList = panel.illustrationsList as unknown as StubElement;
    const thumbs = findElementsByTag(illustrationsList, 'IMG').filter((img) =>
      img.className.includes('whos-who-illustrations-thumb'),
    );
    expect(thumbs).toHaveLength(2);
    for (const thumb of thumbs) {
      expect((thumb as unknown as { alt?: string }).alt).toBe('');
    }

    const captions = findElementsByTag(illustrationsList, 'P').filter((p) =>
      p.className.includes('whos-who-illustrations-caption'),
    );
    expect(captions).toHaveLength(2);
    expect(collectText(captions[0]!)).toBe(description);
    expect(collectText(captions[1]!)).toBe('');

    const badges = findElementsByTag(illustrationsList, 'SPAN').filter((span) =>
      span.className.includes('whos-who-illustrations-badge'),
    );
    expect(badges).toHaveLength(2);
    expect(badges[0]!.textContent).toBe('AI-made');

    const buttons = findElementsByTag(illustrationsList, 'BUTTON');
    const fallbackViewBtn = buttons.find(
      (b) =>
        b.className.includes('whos-who-illustrations-view-button') &&
        b.attributes['aria-label'] === 'View scene illustration 2 from Chapter 1: Fog at the Pier',
    );
    const fallbackRemoveBtn = buttons.find(
      (b) =>
        b.className.includes('whos-who-illustrations-remove-button') &&
        b.attributes['aria-label'] === 'Remove scene illustration 2 from Chapter 1: Fog at the Pier',
    );
    expect(fallbackViewBtn).toBeDefined();
    expect(fallbackRemoveBtn).toBeDefined();
  });

  it('announces AI offline and error fallback states via polite live region on #whos-who-ai-status without innerHTML', () => {
    const dom = installStubDom();

    expect(formatWhosWhoAiStatus({ enabled: true, requestCount: 1 })).toBe('AI on · 1 request');
    expect(formatWhosWhoAiStatus({ enabled: false, requestCount: 2 })).toBe('AI off · 2 requests');
    expect(formatWhosWhoAiStatus({ enabled: true, requestCount: 2, fallback: 'offline' })).toBe(
      'AI offline · Using built-in analysis · 2 requests',
    );
    expect(formatWhosWhoAiStatus({ enabled: true, requestCount: 1, fallback: 'error' })).toBe(
      'AI unavailable · Using built-in analysis · 1 request',
    );

    const panel = createWhosWhoPanel({ onSelectAppearance: vi.fn() });
    const root = panel.root as unknown as StubElement;
    const statusEl = findElementsByTag(root, 'P').find((el) => el.id === 'whos-who-ai-status');
    expect(statusEl).toBeDefined();
    expect(statusEl!.attributes['role']).toBe('status');
    expect(statusEl!.attributes['aria-live']).toBe('polite');
    expect(statusEl!.attributes['aria-atomic']).toBe('true');

    // Offline fallback with preserved earlier chapter notes
    panel.setAiStatus?.({
      enabled: true,
      requestCount: 2,
      fallback: 'offline',
      hasEarlierAiNotes: true,
    });
    expect(statusEl!.hidden).toBe(false);
    expect(statusEl!.attributes['data-fallback']).toBe('offline');
    expect(collectText(statusEl!)).toContain('AI offline · Using built-in analysis · 2 requests');
    expect(collectText(statusEl!)).toContain('Earlier chapter AI notes kept.');

    // Provider error fallback without earlier notes
    panel.setAiStatus?.({
      enabled: true,
      requestCount: 0,
      fallback: 'error',
      hasEarlierAiNotes: false,
    });
    expect(statusEl!.hidden).toBe(false);
    expect(statusEl!.attributes['data-fallback']).toBe('error');
    expect(collectText(statusEl!)).toBe('AI unavailable · Using built-in analysis · 0 requests');

    // Returning to active state clears data-fallback and restores compact status text
    panel.setAiStatus?.({
      enabled: true,
      requestCount: 3,
      fallback: 'none',
    });
    expect(statusEl!.attributes['data-fallback']).toBeUndefined();
    expect(collectText(statusEl!)).toBe('AI on · 3 requests');

    expect(dom.wasInnerHtmlAssigned()).toBe(false);
  });

  it('formats and renders bad_key and rate_limit fallback states with optional earlier notes', () => {
    const dom = installStubDom();

    expect(formatWhosWhoAiStatus({ enabled: true, requestCount: 1, fallback: 'bad_key' })).toBe(
      'AI key rejected · Using built-in analysis · 1 request',
    );
    expect(formatWhosWhoAiStatus({ enabled: true, requestCount: 2, fallback: 'rate_limit' })).toBe(
      'AI rate limited · Using built-in analysis · 2 requests',
    );

    const panel = createWhosWhoPanel({ onSelectAppearance: vi.fn() });
    const root = panel.root as unknown as StubElement;
    const statusEl = findElementsByTag(root, 'P').find((el) => el.id === 'whos-who-ai-status');
    expect(statusEl).toBeDefined();

    panel.setAiStatus?.({
      enabled: true,
      requestCount: 1,
      fallback: 'bad_key',
      hasEarlierAiNotes: true,
    });
    expect(statusEl!.hidden).toBe(false);
    expect(statusEl!.attributes['data-fallback']).toBe('bad_key');
    expect(collectText(statusEl!)).toContain('AI key rejected · Using built-in analysis · 1 request');
    expect(collectText(statusEl!)).toContain('Earlier chapter AI notes kept.');

    panel.setAiStatus?.({
      enabled: true,
      requestCount: 2,
      fallback: 'rate_limit',
      hasEarlierAiNotes: true,
    });
    expect(statusEl!.hidden).toBe(false);
    expect(statusEl!.attributes['data-fallback']).toBe('rate_limit');
    expect(collectText(statusEl!)).toContain('AI rate limited · Using built-in analysis · 2 requests');
    expect(collectText(statusEl!)).toContain('Earlier chapter AI notes kept.');

    panel.setAiStatus?.({
      enabled: true,
      requestCount: 0,
      fallback: 'rate_limit',
      hasEarlierAiNotes: false,
    });
    expect(statusEl!.attributes['data-fallback']).toBe('rate_limit');
    expect(collectText(statusEl!)).toBe('AI rate limited · Using built-in analysis · 0 requests');

    expect(dom.wasInnerHtmlAssigned()).toBe(false);
  });

  it('keeps Edit name and Remove controls for renamed AI characters (source: user) without showing the AI badge unless aiMergedFrom is non-empty', () => {
    const dom = installStubDom();
    const onRenameAiCharacter = vi.fn();
    const onRemoveAiCharacter = vi.fn();
    const panel = createWhosWhoPanel({
      onSelectAppearance: vi.fn(),
      onRenameAiCharacter,
      onRemoveAiCharacter,
    });

    panel.setCharacters([
      {
        id: 'ai-char-1',
        mainName: 'Clara V.',
        aliases: ['Clara Vance'],
        mentionCount: 4,
        source: 'user',
        firstAppearanceOffset: 0,
        lastAppearanceOffset: 50,
        firstAppearance: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 50, sectionTitle: 'Chapter 1' },
      },
      {
        id: 'ai-char-2',
        mainName: 'Captain R.',
        aliases: ['Captain Rowan'],
        mentionCount: 3,
        source: 'user',
        aiMergedFrom: ['Rowan'],
        firstAppearanceOffset: 60,
        lastAppearanceOffset: 100,
        firstAppearance: { sectionIndex: 0, characterOffset: 60, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 100, sectionTitle: 'Chapter 1' },
      },
    ]);

    const listEl = panel.list as unknown as StubElement;
    const listItems = findElementsByTag(listEl, 'LI').filter((li) => li.className === 'whos-who-item');
    expect(listItems).toHaveLength(2);

    const renamedOnlyItem = listItems.find((li) => li.dataset.characterId === 'ai-char-1')!;
    const renamedMergedItem = listItems.find((li) => li.dataset.characterId === 'ai-char-2')!;

    // Renamed AI character without aiMergedFrom: no AI badge, but Edit name & Remove remain
    const renamedOnlyBadges = findElementsByTag(renamedOnlyItem, 'SPAN').filter(
      (s) => s.className === 'ai-badge',
    );
    expect(renamedOnlyBadges).toHaveLength(0);
    expect(renamedOnlyItem.dataset.aiSource).toBeUndefined();

    const editNameBtn = findElementsByTag(renamedOnlyItem, 'BUTTON').find(
      (b) => b.attributes['aria-label'] === 'Edit name for Clara V.',
    );
    const removeBtn = findElementsByTag(renamedOnlyItem, 'BUTTON').find(
      (b) => b.attributes['aria-label'] === 'Remove character Clara V.',
    );
    expect(editNameBtn).toBeDefined();
    expect(removeBtn).toBeDefined();

    // Can rename again and remove
    editNameBtn!.listeners.click?.[0]?.({});
    const renameForm = findElementsByTag(renamedOnlyItem, 'FORM')[0]!;
    const renameInput = findElementsByTag(renameForm, 'INPUT')[0]! as StubElement & { value: string };
    renameInput.value = 'Clara Vance-Hale';
    renameForm.listeners.submit?.[0]?.({ preventDefault: vi.fn() });
    expect(onRenameAiCharacter).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'ai-char-1', mainName: 'Clara V.' }),
      'Clara Vance-Hale',
    );

    removeBtn!.listeners.click?.[0]?.({});
    expect(onRemoveAiCharacter).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'ai-char-1', mainName: 'Clara V.' }),
    );

    // Renamed AI character WITH aiMergedFrom: keeps AI merge badge AND Edit name / Remove
    const renamedMergedBadges = findElementsByTag(renamedMergedItem, 'SPAN').filter(
      (s) => s.className === 'ai-badge',
    );
    expect(renamedMergedBadges).toHaveLength(1);
    expect(collectText(renamedMergedBadges[0]!)).toContain('AI-generated character merge');
    expect(
      findElementsByTag(renamedMergedItem, 'BUTTON').find(
        (b) => b.attributes['aria-label'] === 'Edit name for Captain R.',
      ),
    ).toBeDefined();
    expect(
      findElementsByTag(renamedMergedItem, 'BUTTON').find(
        (b) => b.attributes['aria-label'] === 'Remove character Captain R.',
      ),
    ).toBeDefined();

    // Map view also keeps Remove button with neutral character wording for renamed AI character
    panel.setActiveTab('map');
    const mapListEl = panel.mapList as unknown as StubElement;
    expect(
      findElementsByTag(mapListEl, 'BUTTON').find(
        (b) => b.attributes['aria-label'] === 'Remove character Clara V. from map',
      ),
    ).toBeDefined();

    expect(dom.wasInnerHtmlAssigned()).toBe(false);
  });

  it('toggles aria-live on #whos-who-loading and #whos-who-ai-status via setPoliteAnnouncementsSuppressed without hiding visual updates', () => {
    installStubDom();
    const panel = createWhosWhoPanel({ onSelectAppearance: vi.fn() });
    const root = panel.root as unknown as StubElement;
    const loadingEl = panel.loadingState as unknown as StubElement;
    const aiStatusEl = findElementsByTag(root, 'P').find((el) => el.id === 'whos-who-ai-status')!;

    expect(aiStatusEl).toBeDefined();
    expect(loadingEl.attributes['role']).toBe('status');
    expect(loadingEl.attributes['aria-live']).toBe('polite');
    expect(aiStatusEl.attributes['role']).toBe('status');
    expect(aiStatusEl.attributes['aria-live']).toBe('polite');

    // Suppress polite announcements while read-aloud is speaking
    panel.setPoliteAnnouncementsSuppressed?.(true);
    expect(loadingEl.attributes['aria-live']).toBe('off');
    expect(aiStatusEl.attributes['aria-live']).toBe('off');

    // Visual loading and AI status updates still render normally while suppressed
    panel.setLoading(true);
    expect(loadingEl.hidden).toBe(false);
    expect(loadingEl.textContent).toContain('Finding characters');
    expect(loadingEl.attributes['aria-live']).toBe('off');

    panel.setAiStatus?.({
      enabled: true,
      requestCount: 1,
      fallback: 'none',
    });
    expect(aiStatusEl.hidden).toBe(false);
    expect(aiStatusEl.textContent).toBe('AI on · 1 request');
    expect(aiStatusEl.attributes['aria-live']).toBe('off');

    // Restore polite announcements when speech stops
    panel.setPoliteAnnouncementsSuppressed?.(false);
    expect(loadingEl.attributes['aria-live']).toBe('polite');
    expect(aiStatusEl.attributes['aria-live']).toBe('polite');
    expect(loadingEl.hidden).toBe(false);
    expect(aiStatusEl.hidden).toBe(false);
  });

  it('moves keyboard focus to listTab when hiding a focused familyTab while visible, but does not steal focus when hidden', () => {
    const dom = installStubDom();
    const panel = createWhosWhoPanel({ onSelectAppearance: vi.fn() });
    const root = panel.root as unknown as StubElement;
    const listTab = findElementsByTag(root, 'BUTTON').find((el) => el.id === 'whos-who-tab-list')!;
    const familyTab = findElementsByTag(root, 'BUTTON').find((el) => el.id === 'whos-who-tab-family')!;

    const familyChars: WhosWhoCharacter[] = [
      {
        id: 'char-1',
        mainName: 'Maren Halstead',
        aliases: [],
        firstAppearanceOffset: 10,
        lastAppearanceOffset: 120,
        mentionCount: 4,
        firstAppearance: { sectionIndex: 0, characterOffset: 10, sectionTitle: 'Chapter 1: Harbor' },
        lastAppearance: { sectionIndex: 1, characterOffset: 120, sectionTitle: 'Chapter 2: Lantern' },
        relations: [
          {
            targetCharacterId: 'char-2',
            targetName: 'Tessa Halstead',
            kind: 'explicit',
            label: 'mother of',
            count: 1,
            evidenceOffset: 55,
            passage: { sectionIndex: 1, characterOffset: 55, sectionTitle: 'Chapter 2: Lantern' },
          },
        ],
      },
      {
        id: 'char-2',
        mainName: 'Tessa Halstead',
        aliases: [],
        firstAppearanceOffset: 50,
        lastAppearanceOffset: 90,
        mentionCount: 2,
        firstAppearance: { sectionIndex: 1, characterOffset: 50, sectionTitle: 'Chapter 2: Lantern' },
        lastAppearance: { sectionIndex: 1, characterOffset: 90, sectionTitle: 'Chapter 2: Lantern' },
      },
    ];

    panel.setHidden(false);
    panel.setCharacters(familyChars);
    panel.setActiveTab('family', { focusTab: true });

    expect(familyTab.hidden).toBe(false);
    expect(dom.getActiveElement()).toBe(familyTab);

    // Hiding the focused Family tab while panel is visible moves focus to List tab
    panel.setFamilyTree?.({ families: [] });
    expect(familyTab.hidden).toBe(true);
    expect(panel.getActiveTab()).toBe('list');
    expect(listTab.attributes['aria-selected']).toBe('true');
    expect(listTab.tabIndex).toBe(0);
    expect(familyTab.attributes['aria-selected']).toBe('false');
    expect(familyTab.tabIndex).toBe(-1);
    expect(dom.getActiveElement()).toBe(listTab);

    // When the panel itself is hidden, background updates must not call focus()
    panel.setFamilyTree?.(buildWhosWhoFamilyTreeFromCharacters(familyChars));
    panel.setActiveTab('family', { focusTab: true });
    expect(dom.getActiveElement()).toBe(familyTab);

    panel.setHidden(true);
    panel.setFamilyTree?.({ families: [] });
    expect(familyTab.hidden).toBe(true);
    expect(panel.getActiveTab()).toBe('list');
    expect(dom.getActiveElement()).not.toBe(listTab);
  });

  it('skips main-thread family tree build when setCharacters is called with deferFamilyTree: true, while still clearing on empty characters', () => {
    installStubDom();
    const panel = createWhosWhoPanel({ onSelectAppearance: vi.fn() });
    const root = panel.root as unknown as StubElement;
    const familyTab = findElementsByTag(root, 'BUTTON').find((el) => el.id === 'whos-who-tab-family')!;
    const familyListEl = panel.familyList as unknown as StubElement;
    const familySvgEl = panel.familySvg as unknown as StubElement;

    const familyChars: WhosWhoCharacter[] = [
      {
        id: 'char-1',
        mainName: 'Maren Halstead',
        aliases: [],
        firstAppearanceOffset: 10,
        lastAppearanceOffset: 120,
        mentionCount: 4,
        firstAppearance: { sectionIndex: 0, characterOffset: 10, sectionTitle: 'Chapter 1: Harbor' },
        lastAppearance: { sectionIndex: 1, characterOffset: 120, sectionTitle: 'Chapter 2: Lantern' },
        relations: [
          {
            targetCharacterId: 'char-2',
            targetName: 'Tessa Halstead',
            kind: 'explicit',
            label: 'mother of',
            count: 1,
            evidenceOffset: 55,
            passage: { sectionIndex: 1, characterOffset: 55, sectionTitle: 'Chapter 2: Lantern' },
          },
        ],
      },
      {
        id: 'char-2',
        mainName: 'Tessa Halstead',
        aliases: [],
        firstAppearanceOffset: 50,
        lastAppearanceOffset: 90,
        mentionCount: 2,
        firstAppearance: { sectionIndex: 1, characterOffset: 50, sectionTitle: 'Chapter 2: Lantern' },
        lastAppearance: { sectionIndex: 1, characterOffset: 90, sectionTitle: 'Chapter 2: Lantern' },
      },
    ];

    panel.setHidden(false);
    panel.setCharacters(familyChars, undefined, { deferFamilyTree: true });

    // List view is rendered, but family tree build/render was deferred
    expect((panel.list as unknown as StubElement).children.length).toBe(2);
    expect(familyTab.hidden).toBe(true);
    expect(familyListEl.children.length).toBe(0);
    expect(familySvgEl.children.length).toBe(0);

    // Caller then supplies the precomputed family tree
    panel.setFamilyTree?.(buildWhosWhoFamilyTreeFromCharacters(familyChars));
    expect(familyTab.hidden).toBe(false);
    expect(familyListEl.children.length).toBe(1);

    // Empty characters still clears the family view even when deferFamilyTree is true
    panel.setCharacters([], undefined, { deferFamilyTree: true });
    expect(familyTab.hidden).toBe(true);
    expect(familyListEl.children.length).toBe(0);
    expect(familySvgEl.children.length).toBe(0);
  });

  it('keeps every button and link aria-label aligned with its visible text across List, Map, and Family views (WCAG 2.2 SC 2.5.3)', () => {
    installStubDom();
    const panel = createWhosWhoPanel({
      onSelectAppearance: vi.fn(),
      onSelectRelation: vi.fn(),
      onSelectPassage: vi.fn(),
      onRenameAiCharacter: vi.fn(),
      onRemoveAiCharacter: vi.fn(),
      onUndoAiMerge: vi.fn(),
      onCorrectAiDescription: vi.fn(),
      onRemoveAiDescription: vi.fn(),
      onRemoveAiRelation: vi.fn(),
    });

    const characters: WhosWhoCharacter[] = [
      {
        id: 'char-ai',
        mainName: 'Clara Vance',
        aliases: ['Miss Vance'],
        source: 'ai',
        descriptionSoFar: 'Harbor watchkeeper investigating the lantern.',
        descriptionSource: 'ai',
        firstAppearanceOffset: 10,
        lastAppearanceOffset: 140,
        mentionCount: 6,
        firstAppearance: { sectionIndex: 0, characterOffset: 10, sectionTitle: 'Chapter 1: Harbor' },
        lastAppearance: { sectionIndex: 1, characterOffset: 140, sectionTitle: 'Chapter 2: Lantern' },
        relations: [
          {
            targetCharacterId: 'char-merged',
            targetName: 'Captain Rowan',
            kind: 'explicit',
            label: 'mother of',
            count: 1,
            evidenceOffset: 45,
            passage: { sectionIndex: 0, characterOffset: 45, sectionTitle: 'Chapter 1: Harbor' },
          },
          {
            targetCharacterId: 'char-other',
            targetName: 'Mira Solis',
            kind: 'explicit',
            label: 'ally of',
            source: 'ai',
            count: 1,
            evidenceOffset: 110,
            passage: { sectionIndex: 1, characterOffset: 110, sectionTitle: 'Chapter 2: Lantern' },
          },
        ],
      },
      {
        id: 'char-merged',
        mainName: 'Captain Rowan',
        aliases: ['Rowan'],
        aiMergedFrom: ['Rowan'],
        descriptionSoFar: 'Retired ship captain.',
        descriptionSource: 'user',
        firstAppearanceOffset: 20,
        lastAppearanceOffset: 150,
        mentionCount: 5,
        firstAppearance: { sectionIndex: 0, characterOffset: 20, sectionTitle: 'Chapter 1: Harbor' },
        lastAppearance: { sectionIndex: 1, characterOffset: 150, sectionTitle: 'Chapter 2: Lantern' },
        relations: [
          {
            targetCharacterId: 'char-ai',
            targetName: 'Clara Vance',
            kind: 'talks-to',
            label: 'talks with',
            count: 2,
            evidenceOffset: 80,
            passage: { sectionIndex: 1, characterOffset: 80, sectionTitle: 'Chapter 2: Lantern' },
          },
        ],
      },
      {
        id: 'char-other',
        mainName: 'Mira Solis',
        aliases: [],
        firstAppearanceOffset: 90,
        lastAppearanceOffset: 120,
        mentionCount: 2,
        firstAppearance: { sectionIndex: 1, characterOffset: 90, sectionTitle: 'Chapter 2: Lantern' },
        lastAppearance: { sectionIndex: 1, characterOffset: 120, sectionTitle: 'Chapter 2: Lantern' },
      },
    ];

    panel.setHidden(false);
    panel.setCharacters(characters);

    const normalize = (value: string): string => value.replace(/\s+/g, ' ').trim();
    const assertLabelInName = (viewName: string, container: StubElement): number => {
      const controls = [
        ...findElementsByTag(container, 'BUTTON'),
        ...findElementsByTag(container, 'A'),
      ];
      let checked = 0;
      for (const control of controls) {
        const ariaLabel = control.attributes['aria-label'];
        if (!ariaLabel) continue;
        const visibleText = normalize(collectText(control));
        if (!visibleText) continue;
        checked += 1;
        const normalizedAria = normalize(ariaLabel);
        expect(
          normalizedAria.includes(visibleText),
          `${viewName} ${control.tagName} visible text "${visibleText}" must appear verbatim in aria-label "${normalizedAria}"`,
        ).toBe(true);
      }
      return checked;
    };

    const listChecked = assertLabelInName('List', panel.list as unknown as StubElement);
    expect(listChecked).toBeGreaterThanOrEqual(10);

    panel.setActiveTab('map');
    const mapChecked = assertLabelInName('Map', panel.mapList as unknown as StubElement);
    expect(mapChecked).toBeGreaterThanOrEqual(6);

    panel.setActiveTab('family');
    const familyChecked = assertLabelInName('Family', panel.familyList as unknown as StubElement);
    expect(familyChecked).toBeGreaterThanOrEqual(1);
  });

  it('shows accessible inline validation on empty rename and description submits and clears errors on input, save, cancel, and reopen', () => {
    const dom = installStubDom();
    const onRenameAiCharacter = vi.fn();
    const onCorrectAiDescription = vi.fn();
    const panel = createWhosWhoPanel({
      onSelectAppearance: vi.fn(),
      onRenameAiCharacter,
      onCorrectAiDescription,
    });

    panel.setHidden(false);
    panel.setCharacters([
      {
        id: 'char-1',
        mainName: 'Clara Vance',
        aliases: [],
        source: 'ai',
        descriptionSoFar: 'Harbor keeper at the lantern pier.',
        descriptionSource: 'ai',
        firstAppearanceOffset: 0,
        lastAppearanceOffset: 40,
        mentionCount: 3,
        firstAppearance: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 40, sectionTitle: 'Chapter 1' },
      },
    ]);

    const listEl = panel.list as unknown as StubElement;
    const findBtn = (label: string): StubElement =>
      findElementsByTag(listEl, 'BUTTON').find((b) => b.attributes['aria-label'] === label)!;

    // Rename form validation
    const editNameBtn = findBtn('Edit name for Clara Vance');
    editNameBtn.listeners.click?.[0]?.({});
    const renameForm = findElementsByTag(listEl, 'FORM').find((f) => f.id.includes('rename-form'))!;
    const renameInput = findElementsByTag(renameForm, 'INPUT')[0]! as StubElement & { value: string };
    const renameError = findElementsByTag(renameForm, 'P').find((p) => p.attributes['role'] === 'alert');
    expect(renameError).toBeDefined();
    expect(renameError!.hidden).toBe(true);
    expect(renameInput.attributes['aria-invalid']).toBeUndefined();
    expect(renameInput.attributes['aria-describedby']).toBeUndefined();

    // Whitespace submit keeps form open, focuses input, sets aria-invalid + aria-describedby, shows alert
    renameInput.value = '   ';
    renameForm.listeners.submit?.[0]?.({ preventDefault: vi.fn() });
    expect(onRenameAiCharacter).not.toHaveBeenCalled();
    expect(renameForm.hidden).toBe(false);
    expect(editNameBtn.attributes['aria-expanded']).toBe('true');
    expect(dom.getActiveElement()).toBe(renameInput);
    expect(renameInput.attributes['aria-invalid']).toBe('true');
    expect(renameInput.attributes['aria-describedby']).toBe(renameError!.id);
    expect(renameError!.hidden).toBe(false);
    expect(renameError!.textContent.trim().length).toBeGreaterThan(0);

    // Typing whitespace keeps error; typing non-empty text clears error, aria-invalid, and aria-describedby
    renameInput.value = '  ';
    renameInput.listeners.input?.[0]?.({});
    expect(renameError!.hidden).toBe(false);
    expect(renameInput.attributes['aria-invalid']).toBe('true');

    renameInput.value = 'Clara V.';
    renameInput.listeners.input?.[0]?.({});
    expect(renameError!.hidden).toBe(true);
    expect(renameError!.textContent).toBe('');
    expect(renameInput.attributes['aria-invalid']).toBeUndefined();
    expect(renameInput.attributes['aria-describedby']).toBeUndefined();

    // Trigger error again then cancel -> clears validation state and restores focus
    renameInput.value = '';
    renameForm.listeners.submit?.[0]?.({ preventDefault: vi.fn() });
    expect(renameInput.attributes['aria-invalid']).toBe('true');
    const renameCancelBtn = findElementsByTag(renameForm, 'BUTTON').find((b) => b.textContent === 'Cancel')!;
    renameCancelBtn.listeners.click?.[0]?.({});
    expect(renameForm.hidden).toBe(true);
    expect(editNameBtn.attributes['aria-expanded']).toBe('false');
    expect(renameError!.hidden).toBe(true);
    expect(renameInput.attributes['aria-invalid']).toBeUndefined();
    expect(renameInput.attributes['aria-describedby']).toBeUndefined();
    expect(dom.getActiveElement()).toBe(editNameBtn);

    // Reopening starts clean
    editNameBtn.listeners.click?.[0]?.({});
    expect(renameInput.attributes['aria-invalid']).toBeUndefined();
    expect(renameError!.hidden).toBe(true);
    renameInput.value = 'Clara Vance-Hale';
    renameForm.listeners.submit?.[0]?.({ preventDefault: vi.fn() });
    expect(onRenameAiCharacter).toHaveBeenCalledTimes(1);
    expect(renameForm.hidden).toBe(true);

    // Description form validation
    const editDescBtn = findBtn('Edit description for Clara Vance');
    editDescBtn.listeners.click?.[0]?.({});
    const descForm = findElementsByTag(listEl, 'FORM').find((f) => f.id.includes('desc-form'))!;
    const descInput = findElementsByTag(descForm, 'INPUT')[0]! as StubElement & { value: string };
    const descError = findElementsByTag(descForm, 'P').find((p) => p.attributes['role'] === 'alert');
    expect(descError).toBeDefined();
    expect(descError!.hidden).toBe(true);

    descInput.value = '   ';
    descForm.listeners.submit?.[0]?.({ preventDefault: vi.fn() });
    expect(onCorrectAiDescription).not.toHaveBeenCalled();
    expect(descForm.hidden).toBe(false);
    expect(editDescBtn.attributes['aria-expanded']).toBe('true');
    expect(dom.getActiveElement()).toBe(descInput);
    expect(descInput.attributes['aria-invalid']).toBe('true');
    expect(descInput.attributes['aria-describedby']).toBe(descError!.id);
    expect(descError!.hidden).toBe(false);
    expect(descError!.textContent.trim().length).toBeGreaterThan(0);

    // Typing non-empty text clears error
    descInput.value = 'Lantern keeper.';
    descInput.listeners.input?.[0]?.({});
    expect(descError!.hidden).toBe(true);
    expect(descError!.textContent).toBe('');
    expect(descInput.attributes['aria-invalid']).toBeUndefined();
    expect(descInput.attributes['aria-describedby']).toBeUndefined();

    // Trigger error again then cancelEditing -> clears validation state
    descInput.value = '';
    descForm.listeners.submit?.[0]?.({ preventDefault: vi.fn() });
    expect(descInput.attributes['aria-invalid']).toBe('true');
    expect(panel.cancelEditing({ restoreFocus: false })).toBe(true);
    expect(descForm.hidden).toBe(true);
    expect(descError!.hidden).toBe(true);
    expect(descInput.attributes['aria-invalid']).toBeUndefined();
    expect(descInput.attributes['aria-describedby']).toBeUndefined();

    expect(dom.wasInnerHtmlAssigned()).toBe(false);
  });

  it('closes open inline editors and clears validation state on tab switch without moving focus, while preserving editors on same-tab calls', () => {
    const dom = installStubDom();
    const panel = createWhosWhoPanel({ onSelectAppearance: vi.fn() });

    panel.setHidden(false);
    panel.setCharacters([
      {
        id: 'char-1',
        mainName: 'Clara Vance',
        aliases: [],
        source: 'ai',
        descriptionSoFar: 'Harbor keeper at the lantern pier.',
        descriptionSource: 'ai',
        firstAppearanceOffset: 0,
        lastAppearanceOffset: 40,
        mentionCount: 3,
        firstAppearance: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 40, sectionTitle: 'Chapter 1' },
      },
    ]);

    const listEl = panel.list as unknown as StubElement;
    const findBtn = (label: string): StubElement =>
      findElementsByTag(listEl, 'BUTTON').find((b) => b.attributes['aria-label'] === label)!;

    const editNameBtn = findBtn('Edit name for Clara Vance');
    const editDescBtn = findBtn('Edit description for Clara Vance');
    const renameForm = findElementsByTag(listEl, 'FORM').find((f) => f.id.includes('rename-form'))!;
    const renameInput = findElementsByTag(renameForm, 'INPUT')[0]! as StubElement & { value: string };
    const renameError = findElementsByTag(renameForm, 'P').find((p) => p.attributes['role'] === 'alert')!;
    const descForm = findElementsByTag(listEl, 'FORM').find((f) => f.id.includes('desc-form'))!;
    const descInput = findElementsByTag(descForm, 'INPUT')[0]! as StubElement & { value: string };
    const descError = findElementsByTag(descForm, 'P').find((p) => p.attributes['role'] === 'alert')!;
    const rootEl = panel.root as unknown as StubElement;
    const mapTabBtn = findElementsByTag(rootEl, 'BUTTON').find((b) => b.id === 'whos-who-tab-map')!;

    // 1. Open rename form with validation error; setActiveTab('list') keeps it open; switching to Map closes and clears it
    editNameBtn.listeners.click?.[0]?.({});
    renameInput.value = '   ';
    renameForm.listeners.submit?.[0]?.({ preventDefault: vi.fn() });
    expect(renameInput.attributes['aria-invalid']).toBe('true');

    // Calling setActiveTab('list') while already on List must NOT dismiss active editors
    panel.setActiveTab('list');
    expect(renameForm.hidden).toBe(false);
    expect(panel.isEditing()).toBe(true);

    // Switching to Map tab closes the form, resets aria-expanded, clears errors, and does not move focus
    mapTabBtn.focus();
    panel.setActiveTab('map');

    expect(renameForm.hidden).toBe(true);
    expect(editNameBtn.attributes['aria-expanded']).toBe('false');
    expect(renameError.hidden).toBe(true);
    expect(renameInput.attributes['aria-invalid']).toBeUndefined();
    expect(renameInput.attributes['aria-describedby']).toBeUndefined();
    expect(dom.getActiveElement()).toBe(mapTabBtn);

    // 2. Return to List tab, open description form with validation error, and verify switching to Map closes and clears it
    panel.setActiveTab('list');
    expect(panel.isEditing()).toBe(false);
    expect(renameForm.hidden).toBe(true);

    editDescBtn.listeners.click?.[0]?.({});
    descInput.value = '';
    descForm.listeners.submit?.[0]?.({ preventDefault: vi.fn() });
    expect(descInput.attributes['aria-invalid']).toBe('true');

    panel.setActiveTab('list');
    expect(descForm.hidden).toBe(false);
    expect(panel.isEditing()).toBe(true);

    mapTabBtn.focus();
    panel.setActiveTab('map');

    expect(descForm.hidden).toBe(true);
    expect(editDescBtn.attributes['aria-expanded']).toBe('false');
    expect(descError.hidden).toBe(true);
    expect(descInput.attributes['aria-invalid']).toBeUndefined();
    expect(descInput.attributes['aria-describedby']).toBeUndefined();
    expect(dom.getActiveElement()).toBe(mapTabBtn);

    // Returning to List tab shows forms closed and clean
    panel.setActiveTab('list');
    expect(panel.isEditing()).toBe(false);
    expect(renameForm.hidden).toBe(true);
    expect(descForm.hidden).toBe(true);
  });

  it('clears currentTimeline and empties timelineList when setCharacters([]) is called', () => {
    installStubDom();
    const panel = createWhosWhoPanel({ onSelectAppearance: vi.fn() });

    panel.setHidden(false);
    panel.setCharacters([
      {
        id: 'char-1',
        mainName: 'Maren Halstead',
        aliases: [],
        firstAppearanceOffset: 10,
        lastAppearanceOffset: 120,
        mentionCount: 4,
        firstAppearance: { sectionIndex: 0, characterOffset: 10, sectionTitle: 'Chapter 1: Harbor' },
        lastAppearance: { sectionIndex: 1, characterOffset: 120, sectionTitle: 'Chapter 2: Lantern' },
      },
    ]);
    panel.setActiveTab('timeline');
    panel.setTimeline?.({
      chapters: [
        {
          sectionIndex: 0,
          sectionTitle: 'Chapter 1: Harbor',
          firstAppearances: [],
          mainSpeakers: [],
          events: [
            {
              text: 'Maren Halstead arrived at the harbor before dusk.',
              passage: { sectionIndex: 0, characterOffset: 15, sectionTitle: 'Chapter 1: Harbor' },
            },
          ],
        },
        {
          sectionIndex: 1,
          sectionTitle: 'Chapter 2: Lantern',
          firstAppearances: [],
          mainSpeakers: [],
          events: [
            {
              text: 'Corbin Vane lit the brass lantern on the pier.',
              passage: { sectionIndex: 1, characterOffset: 40, sectionTitle: 'Chapter 2: Lantern' },
            },
          ],
        },
      ],
    });

    const timelineListEl = panel.timelineList as unknown as StubElement;
    const rootEl = panel.root as unknown as StubElement;
    const timelineEmptyEl = findElementsByTag(rootEl, 'P').find((p) => p.id === 'whos-who-timeline-empty')!;
    expect(timelineListEl.children.length).toBe(2);
    expect(timelineListEl.hidden).toBe(false);
    expect(timelineEmptyEl.hidden).toBe(true);

    // Navigating to a position with zero characters must clear currentTimeline and empty timelineList
    panel.setCharacters([]);
    expect(timelineListEl.children.length).toBe(0);
    expect(timelineListEl.hidden).toBe(true);
    expect(timelineEmptyEl.hidden).toBe(false);

    // Even if characters were already empty, a subsequent setCharacters([]) clears any stale timeline
    panel.setTimeline?.({
      chapters: [
        {
          sectionIndex: 0,
          sectionTitle: 'Chapter 1: Harbor',
          firstAppearances: [],
          mainSpeakers: [],
          events: [
            {
              text: 'Maren Halstead arrived at the harbor before dusk.',
              passage: { sectionIndex: 0, characterOffset: 15, sectionTitle: 'Chapter 1: Harbor' },
            },
          ],
        },
      ],
    });
    expect(timelineListEl.children.length).toBe(1);
    panel.setCharacters([]);
    expect(timelineListEl.children.length).toBe(0);
    expect(timelineListEl.hidden).toBe(true);
    expect(timelineEmptyEl.hidden).toBe(false);
  });

  it('renders AI provenance markers, badges, and screen-reader labels in Family and Timeline views and re-renders when provenance changes', () => {
    const dom = installStubDom();
    const panel = createWhosWhoPanel({
      onSelectAppearance: vi.fn(),
      onSelectPassage: vi.fn(),
    });
    panel.setHidden(false);

    const passage = { sectionIndex: 0, characterOffset: 30, sectionTitle: 'Chapter 1: Harbor' };

    // 1. Start with rule-only characters in Family view
    const ruleFamilyChars: WhosWhoCharacter[] = [
      {
        id: 'c1',
        mainName: 'Mr. Henry Vance',
        aliases: [],
        firstAppearanceOffset: 0,
        lastAppearanceOffset: 40,
        mentionCount: 3,
        firstAppearance: passage,
        lastAppearance: passage,
        relations: [
          {
            targetCharacterId: 'c2',
            targetName: 'Clara Vance',
            kind: 'explicit',
            label: 'father of',
            count: 1,
            evidenceOffset: 30,
            passage,
          },
        ],
      },
      {
        id: 'c2',
        mainName: 'Clara Vance',
        aliases: ['Miss Vance'],
        firstAppearanceOffset: 20,
        lastAppearanceOffset: 60,
        mentionCount: 4,
        firstAppearance: passage,
        lastAppearance: passage,
      },
    ];

    panel.setCharacters(ruleFamilyChars);
    panel.setActiveTab('family');

    const famSvg = panel.familySvg as unknown as StubElement;
    const famList = panel.familyList as unknown as StubElement;

    expect(findElementsByTag(famSvg, 'DESC')[0]?.textContent).not.toContain('(AI-generated)');
    expect(findElementsByTag(famList, 'SPAN').filter((s) => s.className === 'ai-badge')).toHaveLength(0);

    // 2. Update the exact same characters/link with AI provenance -> familySig must trigger re-render
    const aiFamilyChars: WhosWhoCharacter[] = [
      {
        ...ruleFamilyChars[0]!,
        source: 'ai',
        relations: [
          {
            ...ruleFamilyChars[0]!.relations![0]!,
            source: 'ai',
          },
        ],
      },
      {
        ...ruleFamilyChars[1]!,
        aiMergedFrom: ['Miss Vance'],
      },
    ];
    panel.setCharacters(aiFamilyChars);

    const famDesc = findElementsByTag(famSvg, 'DESC')[0]?.textContent ?? '';
    expect(famDesc).toContain('Mr. Henry Vance (AI-generated)');
    expect(famDesc).toContain('Clara Vance (AI-generated)');
    expect(famDesc).toContain('1 link (AI-generated)');

    const svgGroups = findElementsByTag(famSvg, 'G');
    const aiNodes = svgGroups.filter((g) => (g.attributes.class ?? '').includes('whos-who-map-node--ai'));
    const aiEdges = svgGroups.filter((g) => (g.attributes.class ?? '').includes('whos-who-map-edge--ai'));
    expect(aiNodes).toHaveLength(2);
    expect(aiEdges).toHaveLength(1);
    expect(aiEdges[0]?.attributes['data-ai-source']).toBe('ai');
    expect(collectText(aiNodes[0]!)).toContain('· AI');
    expect(collectText(aiEdges[0]!)).toContain('(AI)');

    const famBadges = findElementsByTag(famList, 'SPAN').filter((s) => s.className === 'ai-badge');
    // 2 AI members (non-link, with sr-only) + 1 AI family link (decorative)
    expect(famBadges).toHaveLength(3);
    expect(famBadges.some((b) => collectText(b).includes('AI-generated character'))).toBe(true);
    expect(famBadges.some((b) => collectText(b).includes('AI-generated character merge'))).toBe(true);

    const famLinkAnchor = findElementsByTag(famList, 'A')[0]!;
    expect(famLinkAnchor.attributes['aria-label']).toContain('(AI-generated)');
    const famLinkItem = findElementsByTag(famList, 'LI').find(
      (li) => li.className === 'whos-who-relation-item',
    )!;
    expect(famLinkItem.dataset.aiSource).toBe('ai');
    const famLinkBadge = findElementsByTag(famLinkItem, 'SPAN').find((s) => s.className === 'ai-badge')!;
    expect(famLinkBadge.attributes['aria-hidden']).toBe('true');
    expect(famLinkBadge.dataset.aiOrigin).toBe('true');
    expect(collectText(famLinkBadge)).toBe('AI');
    expect(findElementsByTag(famLinkBadge, 'SPAN').filter((s) => s.className === 'sr-only')).toHaveLength(0);

    // 3. Timeline view: start with rule-only timeline, then update with AI provenance -> timelineSig must re-render
    panel.setActiveTab('timeline');
    const ruleTimeline = {
      chapters: [
        {
          sectionIndex: 0,
          sectionTitle: 'Chapter 1: Harbor',
          firstAppearances: [
            { characterId: 'c1', name: 'Mr. Henry Vance', passage },
            { characterId: 'c2', name: 'Clara Vance', passage },
            { characterId: 'c3', name: 'Owen Vance', passage },
          ],
          mainSpeakers: [
            { characterId: 'c1', name: 'Mr. Henry Vance', quoteCount: 2, passage },
            { characterId: 'c3', name: 'Owen Vance', quoteCount: 1, passage },
          ],
          events: [
            {
              text: 'Clara Vance arrived at the harbor gate before dawn.',
              passage,
            },
          ],
        },
      ],
    };

    panel.setTimeline?.(ruleTimeline);
    const timelineListEl = panel.timelineList as unknown as StubElement;
    expect(findElementsByTag(timelineListEl, 'SPAN').filter((s) => s.className === 'ai-badge')).toHaveLength(0);

    panel.setTimeline?.({
      chapters: [
        {
          ...ruleTimeline.chapters[0]!,
          firstAppearances: [
            { characterId: 'c1', name: 'Mr. Henry Vance', passage, source: 'ai' },
            { characterId: 'c2', name: 'Clara Vance', passage, aiMerged: true },
            { characterId: 'c3', name: 'Owen Vance', passage, source: 'rules' },
          ],
          mainSpeakers: [
            { characterId: 'c1', name: 'Mr. Henry Vance', quoteCount: 2, passage, hasAiAttribution: true },
            { characterId: 'c3', name: 'Owen Vance', quoteCount: 1, passage, source: 'rules' },
          ],
        },
      ],
    });

    const timelineItems = findElementsByTag(timelineListEl, 'LI').filter(
      (li) => li.className === 'whos-who-relation-item',
    );
    // 3 first appearances + 2 main speakers + 1 verbatim event
    expect(timelineItems).toHaveLength(6);

    const aiTimelineItems = timelineItems.filter((li) => li.dataset.aiSource === 'ai');
    expect(aiTimelineItems).toHaveLength(3);

    const timelineBadges = findElementsByTag(timelineListEl, 'SPAN').filter(
      (s) => s.className === 'ai-badge',
    );
    expect(timelineBadges).toHaveLength(3);
    for (const badge of timelineBadges) {
      expect(badge.attributes['aria-hidden']).toBe('true');
      expect(badge.dataset.aiOrigin).toBe('true');
      expect(collectText(badge)).toBe('AI');
      expect(findElementsByTag(badge, 'SPAN').filter((s) => s.className === 'sr-only')).toHaveLength(0);
    }

    const timelineLinks = findElementsByTag(timelineListEl, 'A');
    const c1FirstLink = timelineLinks.find(
      (a) => a.dataset.timelineKind === 'first-appearance' && a.dataset.characterId === 'c1',
    )!;
    const c2FirstLink = timelineLinks.find(
      (a) => a.dataset.timelineKind === 'first-appearance' && a.dataset.characterId === 'c2',
    )!;
    const c3FirstLink = timelineLinks.find(
      (a) => a.dataset.timelineKind === 'first-appearance' && a.dataset.characterId === 'c3',
    )!;
    const c1SpeakerLink = timelineLinks.find(
      (a) => a.dataset.timelineKind === 'speaker' && a.dataset.characterId === 'c1',
    )!;
    const c3SpeakerLink = timelineLinks.find(
      (a) => a.dataset.timelineKind === 'speaker' && a.dataset.characterId === 'c3',
    )!;
    const eventLink = timelineLinks.find((a) => a.dataset.timelineKind === 'event')!;

    expect(c1FirstLink.attributes['aria-label']).toContain('(AI-generated)');
    expect(c2FirstLink.attributes['aria-label']).toContain('(AI-generated)');
    expect(c3FirstLink.attributes['aria-label']).not.toContain('(AI-generated)');
    expect(c1SpeakerLink.attributes['aria-label']).toContain('(AI-generated)');
    expect(c3SpeakerLink.attributes['aria-label']).not.toContain('(AI-generated)');
    expect(eventLink.attributes['aria-label']).not.toContain('(AI-generated)');

    // Verbatim event item must have no AI badge and no data-ai-source
    const eventLi = timelineItems[5]!;
    expect(eventLi.dataset.aiSource).toBeUndefined();
    expect(findElementsByTag(eventLi, 'SPAN').filter((s) => s.className === 'ai-badge')).toHaveLength(0);

    expect(dom.wasInnerHtmlAssigned()).toBe(false);
  });

  it('marks link-adjacent AI badges as decorative across List, Map, Family, and Timeline while keeping sr-only text on non-link badges', () => {
    const dom = installStubDom();
    const panel = createWhosWhoPanel({
      onSelectAppearance: vi.fn(),
      onSelectRelation: vi.fn(),
      onSelectPassage: vi.fn(),
    });
    panel.setHidden(false);

    const passage = { sectionIndex: 0, characterOffset: 30, sectionTitle: 'Chapter 1: Harbor' };
    const characters: WhosWhoCharacter[] = [
      {
        id: 'c1',
        mainName: 'Mr. Henry Vance',
        aliases: [],
        firstAppearanceOffset: 0,
        lastAppearanceOffset: 40,
        mentionCount: 3,
        source: 'ai',
        descriptionSoFar: 'Stands watch beside the harbor lantern.',
        descriptionSource: 'ai',
        firstAppearance: passage,
        lastAppearance: passage,
        relations: [
          {
            targetCharacterId: 'c2',
            targetName: 'Clara Vance',
            kind: 'explicit',
            label: 'father of',
            count: 1,
            evidenceOffset: 30,
            source: 'ai',
            passage,
          },
          {
            targetCharacterId: 'c3',
            targetName: 'Owen Vance',
            kind: 'explicit',
            label: 'travels with',
            count: 2,
            evidenceOffset: 35,
            source: 'rules',
            passage,
          },
        ],
      },
      {
        id: 'c2',
        mainName: 'Clara Vance',
        aliases: ['Miss Vance'],
        firstAppearanceOffset: 20,
        lastAppearanceOffset: 60,
        mentionCount: 4,
        aiMergedFrom: ['Miss Vance'],
        firstAppearance: passage,
        lastAppearance: passage,
      },
      {
        id: 'c3',
        mainName: 'Owen Vance',
        aliases: [],
        firstAppearanceOffset: 25,
        lastAppearanceOffset: 65,
        mentionCount: 2,
        firstAppearance: passage,
        lastAppearance: passage,
      },
    ];

    panel.setCharacters(characters);
    panel.setTimeline?.({
      chapters: [
        {
          sectionIndex: 0,
          sectionTitle: 'Chapter 1: Harbor',
          firstAppearances: [
            { characterId: 'c1', name: 'Mr. Henry Vance', passage, source: 'ai' },
            { characterId: 'c3', name: 'Owen Vance', passage, source: 'rules' },
          ],
          mainSpeakers: [
            { characterId: 'c1', name: 'Mr. Henry Vance', quoteCount: 2, passage, hasAiAttribution: true },
            { characterId: 'c3', name: 'Owen Vance', quoteCount: 1, passage, source: 'rules' },
          ],
          events: [
            { text: 'Clara Vance arrived at the harbor gate.', passage },
          ],
        },
      ],
    });

    const assertDecorativeLinkItem = (li: StubElement) => {
      const anchor = findElementsByTag(li, 'A')[0]!;
      expect(anchor.attributes['aria-label']).toContain('(AI-generated)');
      const badges = findElementsByTag(li, 'SPAN').filter((s) => s.className === 'ai-badge');
      expect(badges).toHaveLength(1);
      const badge = badges[0]!;
      expect(badge.attributes['aria-hidden']).toBe('true');
      expect(badge.dataset.aiOrigin).toBe('true');
      expect(collectText(badge)).toBe('AI');
      expect(findElementsByTag(badge, 'SPAN').filter((s) => s.className === 'sr-only')).toHaveLength(0);
    };

    const assertSrOnlyBadge = (badge: StubElement, expectedSrText: string) => {
      expect(badge.attributes['aria-hidden']).toBeUndefined();
      expect(badge.dataset.aiOrigin).toBe('true');
      const srSpans = findElementsByTag(badge, 'SPAN').filter((s) => s.className === 'sr-only');
      expect(srSpans).toHaveLength(1);
      expect(collectText(srSpans[0]!)).toBe(expectedSrText);
    };

    // 1. List view: relation link badge is decorative; name-row & description badges keep sr-only
    panel.setActiveTab('list');
    const listEl = panel.list as unknown as StubElement;
    const listRelItems = findElementsByTag(listEl, 'LI').filter((li) => li.className === 'whos-who-relation-item');
    expect(listRelItems).toHaveLength(2);
    assertDecorativeLinkItem(listRelItems[0]!);
    expect(findElementsByTag(listRelItems[1]!, 'A')[0]!.attributes['aria-label']).not.toContain('(AI-generated)');
    expect(findElementsByTag(listRelItems[1]!, 'SPAN').filter((s) => s.className === 'ai-badge')).toHaveLength(0);

    const listNameRow = findElementsByTag(listEl, 'DIV').find((d) => d.className === 'whos-who-name-row')!;
    const listNameBadge = findElementsByTag(listNameRow, 'SPAN').find((s) => s.className === 'ai-badge')!;
    assertSrOnlyBadge(listNameBadge, 'AI-generated character');

    const listDesc = findElementsByTag(listEl, 'P').find((p) => p.className === 'whos-who-description')!;
    const listDescBadge = findElementsByTag(listDesc, 'SPAN').find((s) => s.className === 'ai-badge')!;
    assertSrOnlyBadge(listDescBadge, 'AI-generated description');

    // 2. Map view: relation link badge is decorative; character name-row badge keeps sr-only
    panel.setActiveTab('map');
    const mapListEl = panel.mapList as unknown as StubElement;
    const mapRelItems = findElementsByTag(mapListEl, 'LI').filter((li) => li.className === 'whos-who-relation-item');
    expect(mapRelItems).toHaveLength(2);
    assertDecorativeLinkItem(mapRelItems[0]!);
    expect(findElementsByTag(mapRelItems[1]!, 'A')[0]!.attributes['aria-label']).not.toContain('(AI-generated)');
    expect(findElementsByTag(mapRelItems[1]!, 'SPAN').filter((s) => s.className === 'ai-badge')).toHaveLength(0);

    const mapNameRow = findElementsByTag(mapListEl, 'DIV').find((d) => d.className === 'whos-who-name-row')!;
    const mapNameBadge = findElementsByTag(mapNameRow, 'SPAN').find((s) => s.className === 'ai-badge')!;
    assertSrOnlyBadge(mapNameBadge, 'AI-generated character');

    // 3. Family view: family link badge is decorative; non-AI family link has no badge; member name badges keep sr-only
    panel.setActiveTab('family');
    const famListEl = panel.familyList as unknown as StubElement;
    const famRelItems = findElementsByTag(famListEl, 'LI').filter((li) => li.className === 'whos-who-relation-item');
    const aiFamRelItems = famRelItems.filter((li) => li.dataset.aiSource === 'ai');
    const nonAiFamRelItems = famRelItems.filter((li) => li.dataset.aiSource !== 'ai');
    expect(aiFamRelItems).toHaveLength(1);
    expect(nonAiFamRelItems.length).toBeGreaterThanOrEqual(1);
    assertDecorativeLinkItem(aiFamRelItems[0]!);
    for (const nonAiLi of nonAiFamRelItems) {
      expect(findElementsByTag(nonAiLi, 'A')[0]!.attributes['aria-label']).not.toContain('(AI-generated)');
      expect(findElementsByTag(nonAiLi, 'SPAN').filter((s) => s.className === 'ai-badge')).toHaveLength(0);
    }

    const famMembersP = findElementsByTag(famListEl, 'P').find((p) => p.className === 'whos-who-family-members')!;
    const famMemberBadges = findElementsByTag(famMembersP, 'SPAN').filter((s) => s.className === 'ai-badge');
    expect(famMemberBadges).toHaveLength(2);
    assertSrOnlyBadge(famMemberBadges[0]!, 'AI-generated character');
    assertSrOnlyBadge(famMemberBadges[1]!, 'AI-generated character merge');

    // 4 & 5. Timeline view: first-appearance and main-speaker link badges are decorative
    panel.setActiveTab('timeline');
    const timelineListEl = panel.timelineList as unknown as StubElement;
    const timelineItems = findElementsByTag(timelineListEl, 'LI').filter(
      (li) => li.className === 'whos-who-relation-item',
    );
    expect(timelineItems).toHaveLength(5);
    assertDecorativeLinkItem(timelineItems[0]!); // AI first appearance
    expect(findElementsByTag(timelineItems[1]!, 'SPAN').filter((s) => s.className === 'ai-badge')).toHaveLength(0);
    assertDecorativeLinkItem(timelineItems[2]!); // AI main speaker
    expect(findElementsByTag(timelineItems[3]!, 'SPAN').filter((s) => s.className === 'ai-badge')).toHaveLength(0);
    expect(findElementsByTag(timelineItems[4]!, 'SPAN').filter((s) => s.className === 'ai-badge')).toHaveLength(0);

    expect(dom.wasInnerHtmlAssigned()).toBe(false);
  });

  it('wraps SVG pill text in an inner span and scales foreignObject dimensions with root font size', () => {
    const dom = installStubDom();
    let rootFontSize = '16px';
    const stubDoc = (globalThis as unknown as { document: Record<string, unknown> }).document;
    stubDoc.documentElement = {};
    vi.stubGlobal('getComputedStyle', () => ({ fontSize: rootFontSize }));

    const characters: WhosWhoCharacter[] = [
      {
        id: 'clara',
        mainName: 'Clara Vance',
        aliases: [],
        mentionCount: 4,
        firstAppearanceOffset: 10,
        lastAppearanceOffset: 120,
        firstAppearance: { sectionIndex: 0, characterOffset: 10, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 120, sectionTitle: 'Chapter 1' },
        relations: [
          {
            kind: 'explicit',
            label: 'mother of',
            targetCharacterId: 'julian',
            targetName: 'Julian Vance',
            count: 2,
            evidenceOffset: 40,
            passage: { sectionIndex: 0, characterOffset: 40, sectionTitle: 'Chapter 1' },
          },
          {
            kind: 'appears-with',
            label: 'appears with',
            targetCharacterId: 'thomas',
            targetName: 'Thomas Reed',
            count: 2,
            evidenceOffset: 80,
            passage: { sectionIndex: 0, characterOffset: 80, sectionTitle: 'Chapter 1' },
          },
        ],
      },
      {
        id: 'julian',
        mainName: 'Julian Vance',
        aliases: [],
        mentionCount: 3,
        firstAppearanceOffset: 30,
        lastAppearanceOffset: 140,
        firstAppearance: { sectionIndex: 0, characterOffset: 30, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 140, sectionTitle: 'Chapter 1' },
        relations: [],
      },
      {
        id: 'thomas',
        mainName: 'Thomas Reed',
        aliases: [],
        mentionCount: 2,
        firstAppearanceOffset: 70,
        lastAppearanceOffset: 150,
        firstAppearance: { sectionIndex: 0, characterOffset: 70, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 150, sectionTitle: 'Chapter 1' },
        relations: [],
      },
    ];

    const panel = createWhosWhoPanel({ onSelectAppearance: vi.fn() });
    panel.setHidden(false);
    panel.setCharacters(characters);

    const mapSvgEl = panel.mapSvg as unknown as StubElement;
    const familySvgEl = panel.familySvg as unknown as StubElement;

    const mapViewBox1x = mapSvgEl.attributes.viewBox!.split(' ').map(Number);
    const familyViewBox1x = familySvgEl.attributes.viewBox!.split(' ').map(Number);
    const mapFos1x = findElementsByTag(mapSvgEl, 'foreignObject');
    const familyFos1x = findElementsByTag(familySvgEl, 'foreignObject');
    expect(mapFos1x.length).toBeGreaterThan(0);
    expect(familyFos1x.length).toBeGreaterThan(0);

    // Every pill div must wrap its label text inside an inner <span> for block ellipsis truncation
    for (const fo of [...mapFos1x, ...familyFos1x]) {
      const div = fo.children[0] as StubElement;
      expect(div.tagName).toBe('DIV');
      expect(div.children).toHaveLength(1);
      const span = div.children[0] as StubElement;
      expect(span.tagName).toBe('SPAN');
      expect(span.textContent.length).toBeGreaterThan(0);
    }

    const firstMapFoW1x = Number(mapFos1x[0]!.attributes.width);
    const firstMapFoH1x = Number(mapFos1x[0]!.attributes.height);
    const firstFamilyFoW1x = Number(familyFos1x[0]!.attributes.width);
    const firstFamilyFoH1x = Number(familyFos1x[0]!.attributes.height);

    // Switch root font size to 200% (32px) and activate map and family tabs
    rootFontSize = '32px';
    panel.setActiveTab('map');
    panel.setActiveTab('family');

    const mapViewBox2x = mapSvgEl.attributes.viewBox!.split(' ').map(Number);
    const familyViewBox2x = familySvgEl.attributes.viewBox!.split(' ').map(Number);
    expect(mapViewBox2x[2]).toBeCloseTo(mapViewBox1x[2]! * 2, 1);
    expect(mapViewBox2x[3]).toBeCloseTo(mapViewBox1x[3]! * 2, 1);
    expect(familyViewBox2x[2]).toBeCloseTo(familyViewBox1x[2]! * 2, 1);
    expect(familyViewBox2x[3]).toBeCloseTo(familyViewBox1x[3]! * 2, 1);

    const mapFos2x = findElementsByTag(mapSvgEl, 'foreignObject');
    const familyFos2x = findElementsByTag(familySvgEl, 'foreignObject');
    expect(Number(mapFos2x[0]!.attributes.width)).toBe(firstMapFoW1x * 2);
    expect(Number(mapFos2x[0]!.attributes.height)).toBe(firstMapFoH1x * 2);
    expect(Number(familyFos2x[0]!.attributes.width)).toBe(firstFamilyFoW1x * 2);
    expect(Number(familyFos2x[0]!.attributes.height)).toBe(firstFamilyFoH1x * 2);

    expect(dom.wasInnerHtmlAssigned()).toBe(false);
  });

  it('renders Edit and Remove controls and Edited badges for AI and user-edited relations across List, Map, and Family tabs with unique DOM IDs', () => {
    const dom = installStubDom();
    const onEditAiRelation = vi.fn();
    const onRemoveAiRelation = vi.fn();
    const onEditAiFamilyLink = vi.fn();
    const onRemoveAiFamilyLink = vi.fn();

    const panel = createWhosWhoPanel({
      onSelectAppearance: vi.fn(),
      onSelectRelation: vi.fn(),
      onSelectPassage: vi.fn(),
      onEditAiRelation,
      onRemoveAiRelation,
      onEditAiFamilyLink,
      onRemoveAiFamilyLink,
    });

    const characters: WhosWhoCharacter[] = [
      {
        id: 'char-clara',
        mainName: 'Clara Vance',
        aliases: [],
        firstAppearanceOffset: 0,
        lastAppearanceOffset: 120,
        mentionCount: 5,
        firstAppearance: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 1, characterOffset: 120, sectionTitle: 'Chapter 2' },
        relations: [
          {
            targetCharacterId: 'char-rowan',
            targetName: 'Captain Rowan',
            kind: 'explicit',
            label: 'sister of',
            source: 'ai',
            count: 1,
            evidenceOffset: 30,
            passage: { sectionIndex: 0, characterOffset: 30, sectionTitle: 'Chapter 1' },
          },
          {
            targetCharacterId: 'char-mira',
            targetName: 'Mira Solis',
            kind: 'explicit',
            label: 'cousin of',
            source: 'user',
            count: 1,
            evidenceOffset: 60,
            passage: { sectionIndex: 0, characterOffset: 60, sectionTitle: 'Chapter 1' },
          },
          {
            targetCharacterId: 'char-owen',
            targetName: 'Owen Hale',
            kind: 'explicit',
            label: 'brother of',
            source: 'rules',
            count: 1,
            evidenceOffset: 90,
            passage: { sectionIndex: 1, characterOffset: 90, sectionTitle: 'Chapter 2' },
          },
        ],
      },
      {
        id: 'char-rowan',
        mainName: 'Captain Rowan',
        aliases: [],
        firstAppearanceOffset: 10,
        lastAppearanceOffset: 110,
        mentionCount: 4,
        firstAppearance: { sectionIndex: 0, characterOffset: 10, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 1, characterOffset: 110, sectionTitle: 'Chapter 2' },
      },
      {
        id: 'char-mira',
        mainName: 'Mira Solis',
        aliases: [],
        firstAppearanceOffset: 20,
        lastAppearanceOffset: 100,
        mentionCount: 3,
        firstAppearance: { sectionIndex: 0, characterOffset: 20, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 1, characterOffset: 100, sectionTitle: 'Chapter 2' },
      },
      {
        id: 'char-owen',
        mainName: 'Owen Hale',
        aliases: [],
        firstAppearanceOffset: 25,
        lastAppearanceOffset: 95,
        mentionCount: 2,
        firstAppearance: { sectionIndex: 0, characterOffset: 25, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 1, characterOffset: 95, sectionTitle: 'Chapter 2' },
      },
    ];

    panel.setHidden(false);
    panel.setCharacters(characters);

    // Every element with an id inside the panel must be globally unique across List, Map, and Family tabs
    const allIds: string[] = [];
    const collectIds = (node: StubElement) => {
      if (node.id) {
        allIds.push(node.id);
      }
      for (const child of node.children) {
        if ('tagName' in child) {
          collectIds(child as StubElement);
        }
      }
    };
    collectIds(panel.root as unknown as StubElement);
    expect(new Set(allIds).size).toBe(allIds.length);

    // Verify List tab controls and badges
    const listEl = panel.list as unknown as StubElement;
    const listRelItems = findElementsByTag(listEl, 'LI').filter((li) => li.className === 'whos-who-relation-item');
    expect(listRelItems).toHaveLength(3);

    // AI relation: AI badge + Edit + Remove
    expect(listRelItems[0]!.dataset.aiSource).toBe('ai');
    expect(findElementsByTag(listRelItems[0]!, 'SPAN').filter((s) => s.className === 'ai-badge')).toHaveLength(1);
    const listAiBtns = findElementsByTag(listRelItems[0]!, 'BUTTON').filter((b) =>
      b.attributes['aria-label']?.includes('Sister of Captain Rowan'),
    );
    expect(listAiBtns.map((b) => b.textContent)).toEqual(['Edit', 'Remove']);

    // User-edited relation: Edited badge + Edit + Remove
    expect(listRelItems[1]!.dataset.aiSource).toBe('user');
    const listEditedBadges = findElementsByTag(listRelItems[1]!, 'SPAN').filter(
      (s) => s.className === 'whos-who-edited-badge',
    );
    expect(listEditedBadges).toHaveLength(1);
    expect(listEditedBadges[0]!.textContent).toBe('Edited');
    const listUserBtns = findElementsByTag(listRelItems[1]!, 'BUTTON').filter((b) =>
      b.attributes['aria-label']?.includes('Cousin of Mira Solis'),
    );
    expect(listUserBtns.map((b) => b.textContent)).toEqual(['Edit', 'Remove']);

    // Rule-based relation: no badges and no buttons
    expect(listRelItems[2]!.dataset.aiSource).toBeUndefined();
    expect(findElementsByTag(listRelItems[2]!, 'BUTTON')).toHaveLength(0);
    expect(findElementsByTag(listRelItems[2]!, 'FORM')).toHaveLength(0);

    // Edit & save in List tab
    listAiBtns[0]!.listeners.click?.[0]?.({});
    const listForm = findElementsByTag(listRelItems[0]!, 'FORM')[0]!;
    const listInput = findElementsByTag(listForm, 'INPUT')[0]! as StubElement & { value: string };
    expect(listForm.hidden).toBe(false);
    expect(listInput.value).toBe('sister of');
    listInput.value = '  mentor of  ';
    listForm.listeners.submit?.[0]?.({ preventDefault: vi.fn() });
    expect(onEditAiRelation).toHaveBeenCalledTimes(1);
    expect(onEditAiRelation.mock.calls[0]![0].id).toBe('char-clara');
    expect(onEditAiRelation.mock.calls[0]![1].targetCharacterId).toBe('char-rowan');
    expect(onEditAiRelation.mock.calls[0]![2]).toBe('mentor of');

    // Remove in List tab (on user-edited relation too)
    listUserBtns[1]!.listeners.click?.[0]?.({});
    expect(onRemoveAiRelation).toHaveBeenCalledTimes(1);
    expect(onRemoveAiRelation.mock.calls[0]![1].targetCharacterId).toBe('char-mira');

    // Verify Map tab controls and edit/remove callbacks
    panel.setActiveTab('map');
    const mapListEl = panel.mapList as unknown as StubElement;
    const mapRelItems = findElementsByTag(mapListEl, 'LI').filter((li) => li.className === 'whos-who-relation-item');
    expect(mapRelItems).toHaveLength(3);
    expect(findElementsByTag(mapRelItems[1]!, 'SPAN').filter((s) => s.className === 'whos-who-edited-badge')).toHaveLength(1);
    expect(findElementsByTag(mapRelItems[2]!, 'BUTTON')).toHaveLength(0);

    const mapAiEditBtn = findElementsByTag(mapRelItems[0]!, 'BUTTON').find((b) => b.textContent === 'Edit')!;
    mapAiEditBtn.listeners.click?.[0]?.({});
    const mapForm = findElementsByTag(mapRelItems[0]!, 'FORM')[0]!;
    const mapInput = findElementsByTag(mapForm, 'INPUT')[0]! as StubElement & { value: string };
    mapInput.value = 'aunt of';
    mapForm.listeners.submit?.[0]?.({ preventDefault: vi.fn() });
    expect(onEditAiRelation).toHaveBeenCalledTimes(2);
    expect(onEditAiRelation.mock.calls[1]![2]).toBe('aunt of');

    // Verify Family tab controls, badges, and edit/remove callbacks
    panel.setActiveTab('family');
    const familyListEl = panel.familyList as unknown as StubElement;
    const famRelItems = findElementsByTag(familyListEl, 'LI').filter((li) => li.className === 'whos-who-relation-item');
    expect(famRelItems.length).toBeGreaterThanOrEqual(3);

    const aiFamItem = famRelItems.find((li) => li.dataset.aiSource === 'ai')!;
    const userFamItem = famRelItems.find((li) => li.dataset.aiSource === 'user')!;
    const ruleFamItem = famRelItems.find((li) => li.dataset.aiSource === undefined)!;
    expect(aiFamItem).toBeDefined();
    expect(userFamItem).toBeDefined();
    expect(ruleFamItem).toBeDefined();

    expect(findElementsByTag(aiFamItem, 'SPAN').filter((s) => s.className === 'ai-badge')).toHaveLength(1);
    expect(findElementsByTag(userFamItem, 'SPAN').filter((s) => s.className === 'whos-who-edited-badge')).toHaveLength(1);
    expect(findElementsByTag(ruleFamItem, 'BUTTON')).toHaveLength(0);

    const famEditBtn = findElementsByTag(aiFamItem, 'BUTTON').find((b) => b.textContent === 'Edit')!;
    const famRemoveBtn = findElementsByTag(userFamItem, 'BUTTON').find((b) => b.textContent === 'Remove')!;
    famEditBtn.listeners.click?.[0]?.({});
    const famForm = findElementsByTag(aiFamItem, 'FORM')[0]!;
    const famInput = findElementsByTag(famForm, 'INPUT')[0]! as StubElement & { value: string };
    famInput.value = 'mother of';
    famForm.listeners.submit?.[0]?.({ preventDefault: vi.fn() });
    expect(onEditAiFamilyLink).toHaveBeenCalledTimes(1);
    expect(onEditAiFamilyLink.mock.calls[0]![1]).toBe('mother of');

    famRemoveBtn.listeners.click?.[0]?.({});
    expect(onRemoveAiFamilyLink).toHaveBeenCalledTimes(1);

    // WCAG 2.2 SC 2.5.3: visible text must appear verbatim in aria-label on all Family buttons
    for (const btn of findElementsByTag(familyListEl, 'BUTTON')) {
      const ariaLabel = btn.attributes['aria-label'];
      if (ariaLabel) {
        expect(ariaLabel).toContain(btn.textContent);
      }
    }

    expect(dom.wasInnerHtmlAssigned()).toBe(false);
  });

  it('validates empty relation labels, enforces single-open-form, and supports isEditing/cancelEditing across List, Map, and Family tabs', () => {
    const dom = installStubDom();
    const onEditAiRelation = vi.fn();
    const onEditAiFamilyLink = vi.fn();

    const panel = createWhosWhoPanel({
      onSelectAppearance: vi.fn(),
      onEditAiRelation,
      onEditAiFamilyLink,
    });

    panel.setHidden(false);
    panel.setCharacters([
      {
        id: 'char-clara',
        mainName: 'Clara Vance',
        aliases: [],
        descriptionSoFar: 'Harbor watchkeeper.',
        descriptionSource: 'ai',
        firstAppearanceOffset: 0,
        lastAppearanceOffset: 80,
        mentionCount: 4,
        firstAppearance: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 80, sectionTitle: 'Chapter 1' },
        relations: [
          {
            targetCharacterId: 'char-rowan',
            targetName: 'Captain Rowan',
            kind: 'explicit',
            label: 'sister of',
            source: 'ai',
            count: 1,
            evidenceOffset: 30,
            passage: { sectionIndex: 0, characterOffset: 30, sectionTitle: 'Chapter 1' },
          },
        ],
      },
      {
        id: 'char-rowan',
        mainName: 'Captain Rowan',
        aliases: [],
        firstAppearanceOffset: 10,
        lastAppearanceOffset: 70,
        mentionCount: 3,
        firstAppearance: { sectionIndex: 0, characterOffset: 10, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 70, sectionTitle: 'Chapter 1' },
      },
    ]);

    const listEl = panel.list as unknown as StubElement;
    const editDescBtn = findElementsByTag(listEl, 'BUTTON').find(
      (b) => b.attributes['aria-label'] === 'Edit description for Clara Vance',
    )!;
    const listRelItem = findElementsByTag(listEl, 'LI').find((li) => li.className === 'whos-who-relation-item')!;
    const listRelEditBtn = findElementsByTag(listRelItem, 'BUTTON').find((b) => b.textContent === 'Edit')!;
    const listRelForm = findElementsByTag(listRelItem, 'FORM')[0]!;
    const listRelInput = findElementsByTag(listRelForm, 'INPUT')[0]! as StubElement & { value: string };
    const listRelError = findElementsByTag(listRelForm, 'P').find((p) => p.attributes.role === 'alert')!;

    // Opening relation edit form closes previously open description form
    editDescBtn.listeners.click?.[0]?.({});
    expect(editDescBtn.attributes['aria-expanded']).toBe('true');
    listRelEditBtn.listeners.click?.[0]?.({});
    expect(editDescBtn.attributes['aria-expanded']).toBe('false');
    expect(listRelEditBtn.attributes['aria-expanded']).toBe('true');
    expect(listRelForm.hidden).toBe(false);
    expect(panel.isEditing()).toBe(true);

    // Whitespace submit shows role="alert" validation error and keeps form open
    listRelInput.value = '   ';
    listRelForm.listeners.submit?.[0]?.({ preventDefault: vi.fn() });
    expect(onEditAiRelation).not.toHaveBeenCalled();
    expect(listRelForm.hidden).toBe(false);
    expect(listRelError.hidden).toBe(false);
    expect(listRelError.textContent).toBe('Enter a relation label before saving.');
    expect(listRelInput.attributes['aria-invalid']).toBe('true');
    expect(listRelInput.attributes['aria-describedby']).toBe(listRelError.id);
    expect(dom.getActiveElement()).toBe(listRelInput);

    // Typing clears validation error
    listRelInput.value = 'ally of';
    listRelInput.listeners.input?.[0]?.({});
    expect(listRelError.hidden).toBe(true);
    expect(listRelInput.attributes['aria-invalid']).toBeUndefined();

    // cancelEditing in List tab closes form and restores focus to Edit button
    expect(panel.cancelEditing({ restoreFocus: true })).toBe(true);
    expect(listRelForm.hidden).toBe(true);
    expect(listRelEditBtn.attributes['aria-expanded']).toBe('false');
    expect(panel.isEditing()).toBe(false);
    expect(dom.getActiveElement()).toBe(listRelEditBtn);

    // Map tab: isEditing and cancelEditing
    panel.setActiveTab('map');
    const mapListEl = panel.mapList as unknown as StubElement;
    const mapRelItem = findElementsByTag(mapListEl, 'LI').find((li) => li.className === 'whos-who-relation-item')!;
    const mapRelEditBtn = findElementsByTag(mapRelItem, 'BUTTON').find((b) => b.textContent === 'Edit')!;
    const mapRelForm = findElementsByTag(mapRelItem, 'FORM')[0]!;
    mapRelEditBtn.listeners.click?.[0]?.({});
    expect(panel.isEditing()).toBe(true);
    expect(mapRelForm.hidden).toBe(false);
    expect(panel.cancelEditing({ restoreFocus: true })).toBe(true);
    expect(panel.isEditing()).toBe(false);
    expect(mapRelForm.hidden).toBe(true);
    expect(dom.getActiveElement()).toBe(mapRelEditBtn);

    // Family tab: validation, isEditing, and cancelEditing
    panel.setActiveTab('family');
    const familyListEl = panel.familyList as unknown as StubElement;
    const famRelItem = findElementsByTag(familyListEl, 'LI').find((li) => li.className === 'whos-who-relation-item')!;
    const famEditBtn = findElementsByTag(famRelItem, 'BUTTON').find((b) => b.textContent === 'Edit')!;
    const famForm = findElementsByTag(famRelItem, 'FORM')[0]!;
    const famInput = findElementsByTag(famForm, 'INPUT')[0]! as StubElement & { value: string };
    const famError = findElementsByTag(famForm, 'P').find((p) => p.attributes.role === 'alert')!;
    famEditBtn.listeners.click?.[0]?.({});
    expect(panel.isEditing()).toBe(true);
    famInput.value = '';
    famForm.listeners.submit?.[0]?.({ preventDefault: vi.fn() });
    expect(onEditAiFamilyLink).not.toHaveBeenCalled();
    expect(famError.hidden).toBe(false);
    expect(panel.cancelEditing({ restoreFocus: true })).toBe(true);
    expect(famForm.hidden).toBe(true);
    expect(famError.hidden).toBe(true);
    expect(panel.isEditing()).toBe(false);
    expect(dom.getActiveElement()).toBe(famEditBtn);
  });

  it('restores focus cleanly after editing or removing relations and family links, including when the Family tab disappears', () => {
    const dom = installStubDom();
    const panel = createWhosWhoPanel({
      onSelectAppearance: vi.fn(),
    });

    const makeCharacters = (
      claraRowanRel: NonNullable<WhosWhoCharacter['relations']>,
    ): WhosWhoCharacter[] => [
      {
        id: 'char-clara',
        mainName: 'Clara Vance',
        aliases: [],
        firstAppearanceOffset: 0,
        lastAppearanceOffset: 80,
        mentionCount: 4,
        firstAppearance: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 80, sectionTitle: 'Chapter 1' },
        relations: claraRowanRel,
      },
      {
        id: 'char-rowan',
        mainName: 'Captain Rowan',
        aliases: [],
        firstAppearanceOffset: 10,
        lastAppearanceOffset: 70,
        mentionCount: 3,
        firstAppearance: { sectionIndex: 0, characterOffset: 10, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 70, sectionTitle: 'Chapter 1' },
      },
    ];

    panel.setHidden(false);
    panel.setCharacters(
      makeCharacters([
        {
          targetCharacterId: 'char-rowan',
          targetName: 'Captain Rowan',
          kind: 'explicit',
          label: 'sister of',
          source: 'ai',
          count: 1,
          evidenceOffset: 30,
          passage: { sectionIndex: 0, characterOffset: 30, sectionTitle: 'Chapter 1' },
        },
      ]),
    );

    // 1. List tab: focus inside relation edit form restores to replacement Edit button on re-render
    const listEl = panel.list as unknown as StubElement;
    const listEditBtn = findElementsByTag(listEl, 'BUTTON').find((b) => b.textContent === 'Edit')!;
    listEditBtn.listeners.click?.[0]?.({});
    panel.setCharacters(
      makeCharacters([
        {
          targetCharacterId: 'char-rowan',
          targetName: 'Captain Rowan',
          kind: 'explicit',
          label: 'aunt of',
          source: 'user',
          count: 1,
          evidenceOffset: 30,
          passage: { sectionIndex: 0, characterOffset: 30, sectionTitle: 'Chapter 1' },
        },
      ]),
    );
    expect(dom.getActiveElement()?.attributes['aria-label']).toBe(
      'Edit connection Aunt of Captain Rowan for Clara Vance',
    );

    // 2. Map tab: focus inside relation edit form restores to replacement Edit button on re-render
    panel.setActiveTab('map');
    const mapListEl = panel.mapList as unknown as StubElement;
    const mapEditBtn = findElementsByTag(mapListEl, 'BUTTON').find((b) => b.textContent === 'Edit')!;
    mapEditBtn.listeners.click?.[0]?.({});
    panel.setCharacters(
      makeCharacters([
        {
          targetCharacterId: 'char-rowan',
          targetName: 'Captain Rowan',
          kind: 'explicit',
          label: 'mother of',
          source: 'user',
          count: 1,
          evidenceOffset: 30,
          passage: { sectionIndex: 0, characterOffset: 30, sectionTitle: 'Chapter 1' },
        },
      ]),
    );
    expect(dom.getActiveElement()?.attributes['aria-label']).toBe(
      'Edit connection Mother of Captain Rowan for Clara Vance',
    );

    // 3. Family tab: editing kinship label restores focus to the same pair's replacement Edit button
    panel.setActiveTab('family');
    const familyListEl = panel.familyList as unknown as StubElement;
    const famEditBtn = findElementsByTag(familyListEl, 'BUTTON').find((b) => b.textContent === 'Edit')!;
    famEditBtn.listeners.click?.[0]?.({});
    panel.setCharacters(
      makeCharacters([
        {
          targetCharacterId: 'char-rowan',
          targetName: 'Captain Rowan',
          kind: 'explicit',
          label: 'sister of',
          source: 'user',
          count: 1,
          evidenceOffset: 30,
          passage: { sectionIndex: 0, characterOffset: 30, sectionTitle: 'Chapter 1' },
        },
      ]),
    );
    expect(panel.getActiveTab()).toBe('family');
    expect(dom.getActiveElement()?.attributes['aria-label']).toContain('Edit family link');

    // 4. Family tab: editing kinship label to non-kinship removes the Family tab and focuses heading cleanly
    const famEditBtn2 = findElementsByTag(familyListEl, 'BUTTON').find((b) => b.textContent === 'Edit')!;
    famEditBtn2.listeners.click?.[0]?.({});
    panel.setCharacters(
      makeCharacters([
        {
          targetCharacterId: 'char-rowan',
          targetName: 'Captain Rowan',
          kind: 'explicit',
          label: 'rival of',
          source: 'user',
          count: 1,
          evidenceOffset: 30,
          passage: { sectionIndex: 0, characterOffset: 30, sectionTitle: 'Chapter 1' },
        },
      ]),
    );
    expect(panel.getActiveTab()).toBe('list');
    expect(dom.getActiveElement()).toBe(panel.heading as unknown as StubElement);
  });
});
