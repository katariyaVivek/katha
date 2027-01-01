import type { ExternalLinkActivation } from '../renderer';
import { attachDialogFocusTrap } from './dialog-focus-trap';

export interface ExternalLinkDialogCallbacks {
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

export interface ExternalLinkDialog {
  readonly root: HTMLDivElement;
  readonly heading: HTMLHeadingElement;
  readonly description: HTMLParagraphElement;
  readonly destination: HTMLParagraphElement;
  readonly confirmButton: HTMLButtonElement;
  readonly cancelButton: HTMLButtonElement;
  show(link: ExternalLinkActivation): void;
  hide(): void;
  isHidden(): boolean;
  focus(): void;
  containsTarget(target: EventTarget | null): boolean;
}

/**
 * Renders a docked modal external link confirmation dialog (`role="dialog"`, `aria-modal="true"`)
 * inside `#reader-view` with Tab focus containment. All content is constructed strictly via
 * `document.createElement` and `textContent` — never `innerHTML`.
 */
export function createExternalLinkDialog(callbacks: ExternalLinkDialogCallbacks): ExternalLinkDialog {
  const root = document.createElement('div');
  root.id = 'external-link-dialog';
  root.className = 'external-link-dialog';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-labelledby', 'external-link-dialog-heading');
  root.setAttribute('aria-describedby', 'external-link-dialog-description external-link-dialog-url');
  root.tabIndex = -1;
  root.hidden = true;

  const header = document.createElement('div');
  header.className = 'external-link-dialog-header';

  const heading = document.createElement('h2');
  heading.id = 'external-link-dialog-heading';
  heading.className = 'external-link-dialog-heading';
  heading.textContent = 'Open external link?';

  const actions = document.createElement('div');
  actions.className = 'external-link-dialog-actions';

  const confirmButton = document.createElement('button');
  confirmButton.type = 'button';
  confirmButton.id = 'external-link-confirm-button';
  confirmButton.className = 'button primary-button external-link-confirm-button';
  confirmButton.textContent = 'Open link';
  confirmButton.addEventListener('click', () => {
    callbacks.onConfirm();
  });

  const cancelButton = document.createElement('button');
  cancelButton.type = 'button';
  cancelButton.id = 'external-link-cancel-button';
  cancelButton.className = 'button external-link-cancel-button';
  cancelButton.textContent = 'Cancel';
  cancelButton.addEventListener('click', () => {
    callbacks.onCancel();
  });

  header.append(heading);

  const body = document.createElement('div');
  body.id = 'external-link-dialog-body';
  body.className = 'external-link-dialog-body';
  body.tabIndex = 0;

  const description = document.createElement('p');
  description.id = 'external-link-dialog-description';
  description.className = 'external-link-dialog-description';
  description.textContent = 'This link will open an external web page in a new browser tab.';

  const destination = document.createElement('p');
  destination.id = 'external-link-dialog-url';
  destination.className = 'external-link-dialog-url';

  body.append(description, destination);
  actions.append(confirmButton, cancelButton);
  root.append(header, body, actions);
  attachDialogFocusTrap(root);

  return {
    root,
    heading,
    description,
    destination,
    confirmButton,
    cancelButton,
    show(link: ExternalLinkActivation): void {
      if (link.kind === 'email') {
        heading.textContent = 'Open email link?';
        description.textContent = 'This link will open your system email application to compose a message.';
        confirmButton.textContent = 'Open email';
      } else {
        heading.textContent = 'Open external link?';
        description.textContent = 'This link will open an external web page in a new browser tab.';
        confirmButton.textContent = 'Open link';
      }
      destination.textContent = link.url;
      root.hidden = false;
      body.scrollTop = 0;
    },
    hide(): void {
      root.hidden = true;
      destination.textContent = '';
      body.scrollTop = 0;
    },
    isHidden: () => root.hidden,
    focus(): void {
      root.focus();
    },
    containsTarget(target: EventTarget | null): boolean {
      if (target === root) {
        return true;
      }
      return typeof Node !== 'undefined' && target instanceof Node && root.contains(target);
    },
  };
}
