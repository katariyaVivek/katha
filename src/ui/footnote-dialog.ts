import type { FootnoteContent, FootnoteInlineNode } from '../renderer';
import { attachDialogFocusTrap } from './dialog-focus-trap';

function buildInlineDomNodes(nodes: readonly FootnoteInlineNode[]): Node[] {
  const result: Node[] = [];
  for (const node of nodes) {
    if (node.type === 'text') {
      result.push(document.createTextNode(node.text));
    } else if (node.type === 'br') {
      result.push(document.createElement('br'));
    } else {
      const el = document.createElement(node.tag);
      const children = buildInlineDomNodes(node.children);
      if (children.length > 0) {
        el.append(...children);
      }
      result.push(el);
    }
  }
  return result;
}

export interface FootnoteDialogCallbacks {
  readonly onClose: () => void;
  readonly onGoToNote: () => void;
}

export interface FootnoteDialog {
  readonly root: HTMLDivElement;
  readonly heading: HTMLHeadingElement;
  readonly body: HTMLDivElement;
  readonly goToButton: HTMLButtonElement;
  readonly closeButton: HTMLButtonElement;
  show(footnote: FootnoteContent): void;
  hide(): void;
  isHidden(): boolean;
  focus(): void;
  containsTarget(target: EventTarget | null): boolean;
}

/**
 * Renders a docked modal footnote dialog (`role="dialog"`, `aria-modal="true"`)
 * inside `#reader-view` with Tab focus containment. All footnote content is constructed strictly via
 * `document.createElement` and `document.createTextNode` / `textContent` — never `innerHTML`.
 */
export function createFootnoteDialog(callbacks: FootnoteDialogCallbacks): FootnoteDialog {
  const root = document.createElement('div');
  root.id = 'footnote-dialog';
  root.className = 'footnote-dialog';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-labelledby', 'footnote-dialog-heading');
  root.tabIndex = -1;
  root.hidden = true;

  const header = document.createElement('div');
  header.className = 'footnote-dialog-header';

  const heading = document.createElement('h2');
  heading.id = 'footnote-dialog-heading';
  heading.className = 'footnote-dialog-heading';
  heading.textContent = 'Footnote';

  const actions = document.createElement('div');
  actions.className = 'footnote-dialog-actions';

  const goToButton = document.createElement('button');
  goToButton.type = 'button';
  goToButton.id = 'footnote-go-to-button';
  goToButton.className = 'button footnote-action-button';
  goToButton.textContent = 'Go to note';
  goToButton.hidden = true;
  goToButton.addEventListener('click', () => {
    callbacks.onGoToNote();
  });

  const closeButton = document.createElement('button');
  closeButton.type = 'button';
  closeButton.id = 'footnote-close-button';
  closeButton.className = 'button footnote-close-button';
  closeButton.textContent = 'Close';
  closeButton.addEventListener('click', () => {
    callbacks.onClose();
  });

  actions.append(goToButton, closeButton);
  header.append(heading, actions);

  const body = document.createElement('div');
  body.id = 'footnote-dialog-body';
  body.className = 'footnote-dialog-body';
  body.tabIndex = 0;

  root.append(header, body);
  attachDialogFocusTrap(root);

  return {
    root,
    heading,
    body,
    goToButton,
    closeButton,
    show(footnote: FootnoteContent): void {
      heading.textContent = footnote.label;
      const paragraphElements: HTMLParagraphElement[] = [];
      for (const paragraphNodes of footnote.paragraphs) {
        const p = document.createElement('p');
        const domNodes = buildInlineDomNodes(paragraphNodes);
        if (domNodes.length > 0) {
          p.append(...domNodes);
        }
        paragraphElements.push(p);
      }
      body.replaceChildren(...paragraphElements);
      goToButton.hidden = !(footnote.isCrossChapter && Boolean(footnote.targetHref));
      root.hidden = false;
      body.scrollTop = 0;
    },
    hide(): void {
      root.hidden = true;
      body.replaceChildren();
      body.scrollTop = 0;
      goToButton.hidden = true;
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
