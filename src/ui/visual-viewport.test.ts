import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindVisualViewportSync } from './visual-viewport';

describe('bindVisualViewportSync', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('syncs --visual-viewport-height and --keyboard-inset-bottom on resize and scroll and scrolls focused input into view', () => {
    const props = new Map<string, string>();
    const vvListeners = new Map<string, Array<() => void>>();
    const winListeners = new Map<string, Array<() => void>>();

    const mockVisualViewport = {
      height: 844,
      offsetTop: 0,
      addEventListener(type: string, fn: () => void) {
        const list = vvListeners.get(type) ?? [];
        list.push(fn);
        vvListeners.set(type, list);
      },
      removeEventListener(type: string, fn: () => void) {
        const list = vvListeners.get(type) ?? [];
        vvListeners.set(
          type,
          list.filter((entry) => entry !== fn),
        );
      },
    };

    const scrollIntoView = vi.fn();
    const fakeInput = {
      tagName: 'INPUT',
      isContentEditable: false,
      scrollIntoView,
    };
    const fakeContainer = {
      contains: (node: unknown) => node === fakeInput,
    };

    vi.stubGlobal('window', {
      innerHeight: 844,
      visualViewport: mockVisualViewport,
      addEventListener(type: string, fn: () => void) {
        const list = winListeners.get(type) ?? [];
        list.push(fn);
        winListeners.set(type, list);
      },
      removeEventListener(type: string, fn: () => void) {
        const list = winListeners.get(type) ?? [];
        winListeners.set(
          type,
          list.filter((entry) => entry !== fn),
        );
      },
    });
    vi.stubGlobal('document', {
      activeElement: fakeInput,
      documentElement: {
        style: {
          setProperty(name: string, value: string) {
            props.set(name, value);
          },
          removeProperty(name: string) {
            props.delete(name);
          },
        },
      },
    });

    const sync = bindVisualViewportSync({
      getActiveContainer: () => fakeContainer as unknown as HTMLElement,
    });

    expect(props.get('--visual-viewport-height')).toBe('844px');
    expect(props.get('--keyboard-inset-bottom')).toBe('0px');

    // Simulate virtual keyboard opening (viewport shrinks by 300px)
    mockVisualViewport.height = 544;
    for (const fn of vvListeners.get('resize') ?? []) {
      fn();
    }

    expect(props.get('--visual-viewport-height')).toBe('544px');
    expect(props.get('--keyboard-inset-bottom')).toBe('300px');
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });

    sync.destroy();
    expect(vvListeners.get('resize')).toEqual([]);
  });
});
