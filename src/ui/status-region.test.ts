import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStatusRegion } from './status-region';

interface StubElement {
  readonly tagName: string;
  id: string;
  type: string;
  className: string;
  textContent: string;
  hidden: boolean;
  readonly attributes: Record<string, string>;
  readonly children: StubElement[];
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  append(...nodes: StubElement[]): void;
  addEventListener(event: string, listener: () => void): void;
}

function installStubDocument(): void {
  vi.stubGlobal('document', {
    createElement(tag: string): StubElement {
      const el: StubElement = {
        tagName: tag.toUpperCase(),
        id: '',
        type: '',
        className: '',
        textContent: '',
        hidden: false,
        attributes: {},
        children: [],
        setAttribute(name: string, value: string): void {
          el.attributes[name] = value;
        },
        getAttribute(name: string): string | null {
          return name in el.attributes ? (el.attributes[name] ?? null) : null;
        },
        removeAttribute(name: string): void {
          delete el.attributes[name];
        },
        append(...nodes: StubElement[]): void {
          el.children.push(...nodes);
        },
        addEventListener(): void {},
      };
      return el;
    },
  });
}

describe('createStatusRegion polite announcement suppression', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('suppresses polite #status-region updates while speaking and keeps assertive #error-region active', () => {
    installStubDocument();
    const region = createStatusRegion();

    expect(region.statusRegion.getAttribute('aria-live')).toBe('polite');
    expect(region.errorRegion.getAttribute('role')).toBe('alert');
    expect(region.errorRegion.getAttribute('aria-live')).toBe('assertive');
    expect(region.isPoliteAnnouncementsSuppressed()).toBe(false);

    // Normal polite announcement works before suppression
    region.announceStatus('Opened book.');
    expect(region.statusRegion.textContent).toBe('Opened book.');
    expect(region.statusBar.hidden).toBe(false);

    // Enable speech suppression
    region.setPoliteAnnouncementsSuppressed(true);
    expect(region.isPoliteAnnouncementsSuppressed()).toBe(true);
    expect(region.statusRegion.getAttribute('aria-live')).toBe('off');

    // Polite announcements are ignored while suppressed
    region.announceStatus('Next page, Section 1 of 2');
    expect(region.statusRegion.textContent).toBe('Opened book.');

    // Assertive errors still announce while suppressed
    region.announceError('Read aloud could not speak this section.');
    expect(region.errorRegion.textContent).toBe('Read aloud could not speak this section.');
    expect(region.errorRegion.hidden).toBe(false);

    // Resume polite announcements immediately when suppression turns off
    region.setPoliteAnnouncementsSuppressed(false);
    expect(region.isPoliteAnnouncementsSuppressed()).toBe(false);
    expect(region.statusRegion.getAttribute('aria-live')).toBe('polite');

    region.announceStatus('Read aloud paused.');
    expect(region.statusRegion.textContent).toBe('Read aloud paused.');
    expect(region.statusBar.hidden).toBe(false);
    expect(region.errorRegion.hidden).toBe(true);
  });

  it('delivers explicit userAction feedback during polite suppression while keeping passive updates suppressed', () => {
    installStubDocument();
    const region = createStatusRegion();

    region.announceStatus('Opened book.');
    region.setPoliteAnnouncementsSuppressed(true);
    expect(region.statusRegion.getAttribute('aria-live')).toBe('off');

    // Explicit user-triggered validation feedback updates #status-bar and announces politely
    region.announceStatus('Print page "999" not found.', undefined, { userAction: true });
    expect(region.statusRegion.textContent).toBe('Print page "999" not found.');
    expect(region.statusBar.hidden).toBe(false);
    expect(region.statusRegion.getAttribute('aria-live')).toBe('polite');
    expect(region.errorRegion.hidden).toBe(true);

    // Subsequent passive status update stays suppressed and restores aria-live="off"
    region.announceStatus('Next page, Section 1 of 2');
    expect(region.statusRegion.textContent).toBe('Print page "999" not found.');
    expect(region.statusRegion.getAttribute('aria-live')).toBe('off');

    // Explicit export confirmation also delivers during suppression
    region.announceStatus('Exported 1 bookmark to sample-notes.md.', undefined, { userAction: true });
    expect(region.statusRegion.textContent).toBe('Exported 1 bookmark to sample-notes.md.');
    expect(region.statusBar.hidden).toBe(false);
    expect(region.statusRegion.getAttribute('aria-live')).toBe('polite');

    // Clearing with userAction hides #status-bar cleanly and restores aria-live="off"
    region.announceStatus('', undefined, { userAction: true });
    expect(region.statusRegion.textContent).toBe('');
    expect(region.statusBar.hidden).toBe(true);
    expect(region.statusRegion.getAttribute('aria-live')).toBe('off');
  });

  it('preserves undo action button visibility and hides it on subsequent plain status announcements', () => {
    installStubDocument();
    const region = createStatusRegion();

    region.announceStatus('Removed "Sample" from your library.', {
      ariaLabel: 'Undo removing Sample',
      label: 'Undo',
    });
    expect(region.statusBar.hidden).toBe(false);
    expect(region.undoButton.hidden).toBe(false);
    expect(region.undoButton.textContent).toBe('Undo');
    expect(region.undoButton.getAttribute('aria-label')).toBe('Undo removing Sample');

    region.announceStatus('');
    expect(region.statusBar.hidden).toBe(true);
    expect(region.undoButton.hidden).toBe(true);
  });
});
