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
});
