import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSearchPanel, formatSearchStatus } from './search-panel';

interface StubNode {
  readonly nodeType: 1 | 3;
  textContent: string;
}

interface StubElement extends StubNode {
  readonly nodeType: 1;
  readonly tagName: string;
  id: string;
  type: string;
  className: string;
  value: string;
  placeholder: string;
  htmlFor: string;
  hidden: boolean;
  readonly dataset: Record<string, string>;
  readonly attributes: Record<string, string>;
  readonly children: StubNode[];
  readonly listeners: Record<string, Array<(event: unknown) => void>>;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  append(...nodes: StubNode[]): void;
  replaceChildren(...nodes: StubNode[]): void;
  addEventListener(type: string, listener: (event: unknown) => void): void;
  contains(node: unknown): boolean;
  focus(): void;
  select(): void;
}

function installStubDom() {
  const elementsById = new Map<string, StubElement>();
  let activeElement: StubElement | null = null;
  let innerHtmlAssigned = false;

  const createElement = (tag: string): StubElement => {
    let id = '';
    const el: StubElement = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      get id() {
        return id;
      },
      set id(nextId: string) {
        id = nextId;
        if (nextId) {
          elementsById.set(nextId, el);
        }
      },
      type: '',
      className: '',
      textContent: '',
      value: '',
      placeholder: '',
      htmlFor: '',
      hidden: false,
      dataset: {},
      attributes: {},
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
      select() {},
    };
    Object.defineProperty(el, 'innerHTML', {
      set() {
        innerHtmlAssigned = true;
        throw new Error('innerHTML must never be used in search-panel');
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
    elementsById,
    getActiveElement: () => activeElement,
    wasInnerHtmlAssigned: () => innerHtmlAssigned,
  };
}

describe('formatSearchStatus', () => {
  it('formats zero, singular, plural, and truncated result counts', () => {
    expect(formatSearchStatus({ query: '', matches: [], truncated: false })).toBe(
      'Enter a word or phrase to search',
    );
    expect(formatSearchStatus({ query: 'xyz', matches: [], truncated: false })).toBe(
      'No results for "xyz"',
    );
    expect(
      formatSearchStatus({
        query: 'whale',
        matches: [
          {
            cfi: 'epubcfi(/6/4!/4/2/1:0,/4/2/1:5)',
            sectionIndex: 0,
            sectionTitle: 'Chapter 1',
            snippet: { before: '', match: 'whale', after: '' },
          },
        ],
        truncated: false,
      }),
    ).toBe('1 result for "whale"');
    expect(
      formatSearchStatus({
        query: 'whale',
        matches: [
          {
            cfi: 'epubcfi(/6/4!/4/2/1:0,/4/2/1:5)',
            sectionIndex: 0,
            sectionTitle: 'Chapter 1',
            snippet: { before: '', match: 'whale', after: '' },
          },
          {
            cfi: 'epubcfi(/6/6!/4/2/1:0,/4/2/1:5)',
            sectionIndex: 1,
            sectionTitle: 'Chapter 2',
            snippet: { before: '', match: 'whale', after: '' },
          },
        ],
        truncated: false,
      }),
    ).toBe('2 results for "whale"');
    expect(
      formatSearchStatus({
        query: 'the',
        matches: Array.from({ length: 200 }, (_, i) => ({
          cfi: `epubcfi(/6/4!/4/2/1:${i},/4/2/1:${i + 3})`,
          sectionIndex: 0,
          sectionTitle: 'Chapter 1',
          snippet: { before: '', match: 'the', after: '' },
        })),
        truncated: true,
      }),
    ).toBe('Showing first 200 results for "the"');
  });
});

describe('createSearchPanel', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders semantic landmark, polite live region, and builds snippets strictly with text nodes and <mark>', () => {
    const dom = installStubDom();
    const onSubmit = vi.fn();
    const onClear = vi.fn();
    const onSelectMatch = vi.fn();

    const panel = createSearchPanel({ onSubmit, onClear, onSelectMatch });

    const root = dom.elementsById.get('search-panel')!;
    const status = dom.elementsById.get('search-status')!;
    const results = dom.elementsById.get('search-results')!;

    expect(root.tagName).toBe('ASIDE');
    expect(root.attributes['aria-label']).toBe('Search in book');
    expect(root.hidden).toBe(true);
    expect(status.attributes['role']).toBe('status');
    expect(status.attributes['aria-live']).toBe('polite');
    expect(status.attributes['aria-atomic']).toBe('true');

    const hostileMatch = {
      cfi: 'epubcfi(/6/4!/4/2/1:0,/4/2/1:5)',
      sectionIndex: 0,
      sectionTitle: '<img src=x onerror=alert(1)> Chapter 1',
      snippet: {
        before: '<script>alert(1)</script> ',
        match: 'whale',
        after: ' <b>bold</b>',
      },
    };

    panel.setResults({
      query: 'whale',
      matches: [hostileMatch],
      truncated: false,
    });

    expect(dom.wasInnerHtmlAssigned()).toBe(false);
    expect(status.textContent).toBe('1 result for "whale"');
    expect(results.children).toHaveLength(1);

    const li = results.children[0] as StubElement;
    const button = li.children[0] as StubElement;
    const chapterEl = button.children[0] as StubElement;
    const snippetEl = button.children[1] as StubElement;

    expect(chapterEl.textContent).toBe('<img src=x onerror=alert(1)> Chapter 1');
    expect(snippetEl.children).toHaveLength(3);
    expect(snippetEl.children[0]?.nodeType).toBe(3);
    expect(snippetEl.children[0]?.textContent).toBe('<script>alert(1)</script> ');
    expect((snippetEl.children[1] as StubElement).tagName).toBe('MARK');
    expect(snippetEl.children[1]?.textContent).toBe('whale');
    expect(snippetEl.children[2]?.nodeType).toBe(3);
    expect(snippetEl.children[2]?.textContent).toBe(' <b>bold</b>');

    // Selecting a result calls onSelectMatch and setActiveMatch marks aria-current
    button.listeners['click']?.[0]?.({});
    expect(onSelectMatch).toHaveBeenCalledWith(hostileMatch);

    panel.setActiveMatch(hostileMatch.cfi);
    expect(button.attributes['aria-current']).toBe('true');

    // Clicking Clear resets input, status, results, triggers onClear, and focuses input
    const input = dom.elementsById.get('search-input')!;
    input.value = 'whale';
    const clearBtn = dom.elementsById.get('search-clear')!;
    clearBtn.listeners['click']?.[0]?.({});

    expect(input.value).toBe('');
    expect(results.children).toHaveLength(0);
    expect(status.textContent).toBe('Enter a word or phrase to search');
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(dom.getActiveElement()).toBe(input);
  });

  it('toggles aria-live on #search-status via setPoliteAnnouncementsSuppressed without blocking visual updates', () => {
    const dom = installStubDom();
    const panel = createSearchPanel({
      onSubmit: vi.fn(),
      onClear: vi.fn(),
      onSelectMatch: vi.fn(),
    });

    const status = dom.elementsById.get('search-status')!;
    const error = dom.elementsById.get('search-error')!;
    expect(status.attributes['role']).toBe('status');
    expect(status.attributes['aria-live']).toBe('polite');
    expect(error.attributes['role']).toBe('alert');
    expect(error.attributes['aria-live']).not.toBe('off');
    expect(error.hidden).toBe(true);

    panel.setPoliteAnnouncementsSuppressed?.(true);
    expect(status.attributes['role']).toBe('status');
    expect(status.attributes['aria-live']).toBe('off');
    expect(error.attributes['role']).toBe('alert');
    expect(error.attributes['aria-live']).not.toBe('off');

    panel.setSearching('harbor');
    expect(status.hidden).toBe(false);
    expect(status.textContent).toBe('Searching for "harbor"...');
    expect(status.attributes['aria-live']).toBe('off');
    expect(error.hidden).toBe(true);

    panel.setResults({ query: 'harbor', matches: [], truncated: false });
    expect(status.hidden).toBe(false);
    expect(status.textContent).toBe('No results for "harbor"');
    expect(status.attributes['aria-live']).toBe('off');
    expect(error.hidden).toBe(true);

    panel.setError('Search failed');
    expect(error.hidden).toBe(false);
    expect(error.textContent).toBe('Search failed');
    expect(error.attributes['role']).toBe('alert');
    expect(error.attributes['aria-live']).not.toBe('off');
    expect(status.hidden).toBe(true);
    expect(status.textContent).toBe('');
    expect(status.attributes['aria-live']).toBe('off');

    panel.clear();
    expect(error.hidden).toBe(true);
    expect(error.textContent).toBe('');
    expect(status.hidden).toBe(false);
    expect(status.textContent).toBe('Enter a word or phrase to search');
    expect(status.attributes['aria-live']).toBe('off');

    panel.setPoliteAnnouncementsSuppressed?.(false);
    expect(status.attributes['role']).toBe('status');
    expect(status.attributes['aria-live']).toBe('polite');
  });
});
