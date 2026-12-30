import { appTitle } from '../app';
import type { TextDirection } from '../renderer';

export interface StatusUndoAction {
  readonly ariaLabel: string;
  readonly label?: string;
  readonly onClick?: () => void;
}

export interface StatusAnnouncementOptions {
  readonly userAction?: boolean;
  /**
   * When false, the message is announced to assistive technology but not shown
   * in the status line. Use it for running commentary such as page turns, which the
   * reader already sees in the footer.
   */
  readonly visual?: boolean;
}

export interface StatusRegionOptions {
  readonly onUndo?: () => void;
}

export interface StatusRegionView {
  readonly elements: readonly [HTMLHeadingElement, HTMLDivElement, HTMLParagraphElement];
  readonly pageHeading: HTMLHeadingElement;
  readonly statusBar: HTMLDivElement;
  readonly statusRegion: HTMLParagraphElement;
  readonly undoButton: HTMLButtonElement;
  readonly errorRegion: HTMLParagraphElement;
  setHeading(text: string, dir?: TextDirection): void;
  announceStatus(message: string, undoAction?: StatusUndoAction, options?: StatusAnnouncementOptions): void;
  announceError(message: string): void;
  hideUndoAction(): void;
  setPoliteAnnouncementsSuppressed(suppressed: boolean): void;
  isPoliteAnnouncementsSuppressed(): boolean;
}

/**
 * Renders the top-level heading and polite/assertive live regions inside `<main id="app">`.
 */
export function createStatusRegion(options?: StatusRegionOptions): StatusRegionView {
  const pageHeading = document.createElement('h1');
  pageHeading.id = 'page-heading';
  pageHeading.textContent = appTitle();

  const statusBar = document.createElement('div');
  statusBar.id = 'status-bar';
  statusBar.className = 'status-banner status-bar';
  statusBar.hidden = true;

  const statusRegion = document.createElement('p');
  statusRegion.id = 'status-region';
  statusRegion.className = 'status-message';
  statusRegion.setAttribute('role', 'status');
  statusRegion.setAttribute('aria-live', 'polite');
  statusRegion.setAttribute('aria-atomic', 'true');

  let activeActionHandler: (() => void) | null = null;

  const undoButton = document.createElement('button');
  undoButton.id = 'undo-remove-button';
  undoButton.type = 'button';
  undoButton.className = 'button status-action-button';
  undoButton.textContent = 'Undo';
  undoButton.hidden = true;
  undoButton.addEventListener('click', () => {
    if (activeActionHandler) {
      activeActionHandler();
    } else {
      options?.onUndo?.();
    }
  });

  statusBar.append(statusRegion, undoButton);

  const errorRegion = document.createElement('p');
  errorRegion.id = 'error-region';
  errorRegion.className = 'status-banner status-error';
  errorRegion.setAttribute('role', 'alert');
  errorRegion.setAttribute('aria-live', 'assertive');
  errorRegion.setAttribute('aria-atomic', 'true');
  errorRegion.hidden = true;

  let politeAnnouncementsSuppressed = false;

  const setHeading = (text: string, dir?: TextDirection): void => {
    pageHeading.textContent = text;
    if (dir !== undefined) {
      pageHeading.setAttribute('dir', dir);
    } else {
      pageHeading.removeAttribute('dir');
    }
  };

  const hideUndoAction = (): void => {
    activeActionHandler = null;
    undoButton.hidden = true;
    undoButton.removeAttribute('aria-label');
  };

  const setPoliteAnnouncementsSuppressed = (suppressed: boolean): void => {
    politeAnnouncementsSuppressed = suppressed;
    statusRegion.setAttribute('aria-live', suppressed ? 'off' : 'polite');
  };

  const announceStatus = (
    message: string,
    undoAction?: StatusUndoAction,
    announceOptions?: StatusAnnouncementOptions,
  ): void => {
    if (politeAnnouncementsSuppressed && !announceOptions?.userAction) {
      statusRegion.setAttribute('aria-live', 'off');
      return;
    }
    if (politeAnnouncementsSuppressed) {
      statusRegion.setAttribute('aria-live', message.length > 0 ? 'polite' : 'off');
    }
    errorRegion.hidden = true;
    errorRegion.textContent = '';
    statusRegion.textContent = message;
    const wasShown = !statusBar.hidden;
    statusBar.hidden = message.length === 0;
    // Lightweight DOM stubs in unit tests have no classList; this class is purely visual.
    const barClasses = (statusBar as Partial<HTMLElement>).classList;
    if (barClasses) {
      // A message that is spoken but not shown must not move the page: if the
      // line is on screen, keep its box and hide only the text (is-quiet);
      // otherwise keep it collapsed (is-announcement-only).
      const shownBefore =
        wasShown && !barClasses.contains('is-announcement-only') && !barClasses.contains('is-quiet');
      const silent = announceOptions?.visual === false && message.length > 0;
      barClasses.toggle('is-quiet', silent && (shownBefore || barClasses.contains('is-quiet')));
      barClasses.toggle('is-announcement-only', silent && !barClasses.contains('is-quiet'));
    }
    if (message.length > 0 && undoAction) {
      activeActionHandler = undoAction.onClick ?? null;
      undoButton.textContent = undoAction.label ?? 'Undo';
      undoButton.setAttribute('aria-label', undoAction.ariaLabel);
      undoButton.hidden = false;
    } else {
      hideUndoAction();
    }
  };

  const announceError = (message: string): void => {
    statusBar.hidden = true;
    statusRegion.textContent = '';
    hideUndoAction();
    errorRegion.textContent = message;
    errorRegion.hidden = message.length === 0;
  };

  return {
    elements: [pageHeading, statusBar, errorRegion],
    pageHeading,
    statusBar,
    statusRegion,
    undoButton,
    errorRegion,
    setHeading,
    announceStatus,
    announceError,
    hideUndoAction,
    setPoliteAnnouncementsSuppressed,
    isPoliteAnnouncementsSuppressed: () => politeAnnouncementsSuppressed,
  };
}
