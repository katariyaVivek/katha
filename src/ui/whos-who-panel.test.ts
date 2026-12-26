import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WhosWhoCharacter } from '../analysis/whos-who';
import { createWhosWhoPanel, formatWhosWhoCount } from './whos-who-panel';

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
    expect(links[0]?.attributes['aria-label']).toContain('First appearance of');
    expect(links[1]?.attributes['aria-label']).toContain('Last appearance so far of');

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
    expect(relLinks[0]?.attributes['aria-label']).toContain('Talks with Billy Bones (2 times) for Jim Hawkins');
    expect(collectText(relLinks[1]!)).toContain('Friend of Dr. Livesey');
    expect(relLinks[1]?.attributes['aria-label']).toContain('Friend of Dr. Livesey for Jim Hawkins');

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
});
