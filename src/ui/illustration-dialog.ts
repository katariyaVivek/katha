import {
  getImageProviderDisplayName,
  isSceneIllustrationMimeType,
  matchesIllustrationMagicBytes,
  type ImageProviderId,
  type SceneIllustrationMimeType,
} from '../ai/image-types';
import { attachDialogFocusTrap } from './dialog-focus-trap';

export interface SceneIllustrationDialogPayload {
  /** Present when viewing/editing an already-saved illustration from the timeline. */
  readonly savedId?: string;
  readonly sectionTitle: string;
  readonly altText: string;
  readonly passage: string;
  readonly provider: ImageProviderId;
  readonly model: string;
  readonly mimeType: SceneIllustrationMimeType;
  readonly imageBytes: Uint8Array;
}

export interface IllustrationDialogCallbacks {
  readonly onSave: (altText: string) => void;
  readonly onDiscard: () => void;
  readonly onDelete?: () => void;
}

export interface IllustrationDialog {
  readonly root: HTMLDivElement;
  readonly heading: HTMLHeadingElement;
  readonly aiBadge: HTMLSpanElement;
  readonly image: HTMLImageElement;
  readonly altInput: HTMLTextAreaElement;
  readonly passageText: HTMLElement;
  readonly saveButton: HTMLButtonElement;
  readonly discardButton: HTMLButtonElement;
  readonly deleteButton: HTMLButtonElement;
  show(payload: SceneIllustrationDialogPayload): void;
  hide(): void;
  isHidden(): boolean;
  focus(): void;
  getAltText(): string;
  containsTarget(target: EventTarget | null): boolean;
}

function createBlobUrlFromBytes(bytes: Uint8Array, mimeType: string): string | null {
  if (typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return null;
  }
  if (!isSceneIllustrationMimeType(mimeType) || !matchesIllustrationMagicBytes(bytes, mimeType)) {
    return null;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return URL.createObjectURL(new Blob([copy], { type: mimeType }));
}

function revokeBlobUrl(url: string | null): void {
  if (url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url);
  }
}

/**
 * Renders the accessible Scene Illustration modal dialog (`role="dialog"`, `aria-modal="true"`)
 * inside `#reader-view` with Tab focus containment.
 *
 * Shows:
 * - A visible "AI-made" badge
 * - The generated image with live `alt` synced to the editable alt text
 * - Editable alt text (initialized to the spoiler-free scene description)
 * - The book passage it came from (rendered strictly via `textContent`)
 * - Save and Discard actions (plus Delete when viewing a saved illustration)
 */
export function createIllustrationDialog(callbacks: IllustrationDialogCallbacks): IllustrationDialog {
  let currentObjectUrl: string | null = null;
  let isSavedMode = false;

  const root = document.createElement('div');
  root.id = 'illustration-dialog';
  root.className = 'illustration-dialog';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-labelledby', 'illustration-dialog-heading');
  root.tabIndex = -1;
  root.hidden = true;

  const header = document.createElement('div');
  header.className = 'illustration-dialog-header';

  const titleGroup = document.createElement('div');
  titleGroup.className = 'illustration-dialog-title-group';

  const heading = document.createElement('h2');
  heading.id = 'illustration-dialog-heading';
  heading.className = 'illustration-dialog-heading';
  heading.textContent = 'Scene illustration';

  const aiBadge = document.createElement('span');
  aiBadge.id = 'illustration-ai-badge';
  aiBadge.className = 'illustration-ai-badge';
  aiBadge.textContent = 'AI-made';

  titleGroup.append(heading, aiBadge);

  const meta = document.createElement('p');
  meta.id = 'illustration-dialog-meta';
  meta.className = 'illustration-dialog-meta';

  header.append(titleGroup, meta);

  const body = document.createElement('div');
  body.id = 'illustration-dialog-body';
  body.className = 'illustration-dialog-body';
  body.tabIndex = 0;

  const figure = document.createElement('figure');
  figure.className = 'illustration-dialog-figure';

  const image = document.createElement('img');
  image.id = 'illustration-dialog-image';
  image.className = 'illustration-dialog-image';
  image.alt = '';

  const figcaption = document.createElement('figcaption');
  figcaption.id = 'illustration-dialog-caption';
  figcaption.className = 'illustration-dialog-caption';
  figcaption.textContent = 'AI-made illustration based only on text read so far.';

  figure.append(image, figcaption);

  const altField = document.createElement('div');
  altField.className = 'illustration-alt-field';

  const altLabel = document.createElement('label');
  altLabel.htmlFor = 'illustration-alt-input';
  altLabel.className = 'typography-label';
  altLabel.textContent = 'Alt text (scene description)';

  const altInput = document.createElement('textarea');
  altInput.id = 'illustration-alt-input';
  altInput.className = 'illustration-alt-input';
  altInput.rows = 3;
  altInput.setAttribute('aria-describedby', 'illustration-alt-error');

  const altError = document.createElement('p');
  altError.id = 'illustration-alt-error';
  altError.className = 'ai-key-error';
  altError.setAttribute('role', 'alert');
  altError.hidden = true;

  altInput.addEventListener('input', () => {
    const trimmed = altInput.value.trim();
    image.alt = trimmed.length > 0 ? trimmed : 'AI-made scene illustration';
    if (trimmed.length > 0 && !altError.hidden) {
      altError.textContent = '';
      altError.hidden = true;
      altInput.removeAttribute('aria-invalid');
    }
  });

  altField.append(altLabel, altInput, altError);

  const passageSection = document.createElement('div');
  passageSection.className = 'illustration-passage-section';

  const passageHeading = document.createElement('h3');
  passageHeading.id = 'illustration-passage-heading';
  passageHeading.className = 'illustration-passage-heading';
  passageHeading.textContent = 'Passage from the book';

  const passageText = document.createElement('blockquote');
  passageText.id = 'illustration-passage';
  passageText.className = 'illustration-passage';

  passageSection.append(passageHeading, passageText);

  body.append(figure, altField, passageSection);

  const actions = document.createElement('div');
  actions.className = 'illustration-dialog-actions';

  const saveButton = document.createElement('button');
  saveButton.id = 'illustration-save-button';
  saveButton.type = 'button';
  saveButton.className = 'button primary-button illustration-save-button';
  saveButton.textContent = 'Save';

  const discardButton = document.createElement('button');
  discardButton.id = 'illustration-discard-button';
  discardButton.type = 'button';
  discardButton.className = 'button illustration-discard-button';
  discardButton.textContent = 'Discard';

  const deleteButton = document.createElement('button');
  deleteButton.id = 'illustration-delete-button';
  deleteButton.type = 'button';
  deleteButton.className = 'button illustration-delete-button';
  deleteButton.textContent = 'Delete';
  deleteButton.hidden = true;

  saveButton.addEventListener('click', () => {
    const trimmed = altInput.value.trim();
    if (trimmed.length === 0) {
      altError.textContent = 'Enter alt text describing the illustration before saving.';
      altError.hidden = false;
      altInput.setAttribute('aria-invalid', 'true');
      altInput.focus();
      return;
    }
    altError.textContent = '';
    altError.hidden = true;
    altInput.removeAttribute('aria-invalid');
    callbacks.onSave(trimmed);
  });

  discardButton.addEventListener('click', () => {
    callbacks.onDiscard();
  });

  deleteButton.addEventListener('click', () => {
    callbacks.onDelete?.();
  });

  actions.append(saveButton, discardButton, deleteButton);
  root.append(header, body, actions);
  attachDialogFocusTrap(root);

  return {
    root,
    heading,
    aiBadge,
    image,
    altInput,
    passageText,
    saveButton,
    discardButton,
    deleteButton,
    show(payload: SceneIllustrationDialogPayload): void {
      revokeBlobUrl(currentObjectUrl);
      currentObjectUrl = createBlobUrlFromBytes(payload.imageBytes, payload.mimeType);

      isSavedMode = typeof payload.savedId === 'string' && payload.savedId.length > 0;
      const providerLabel = getImageProviderDisplayName(payload.provider);
      meta.textContent = `${payload.sectionTitle} · ${providerLabel} (${payload.model})`;

      const initialAlt = payload.altText.trim() || 'AI-made scene illustration';
      image.src = currentObjectUrl ?? '';
      image.alt = initialAlt;

      altInput.value = initialAlt;
      altError.textContent = '';
      altError.hidden = true;
      altInput.removeAttribute('aria-invalid');

      passageText.textContent = payload.passage.trim() || payload.sectionTitle;

      saveButton.textContent = isSavedMode ? 'Save changes' : 'Save';
      discardButton.textContent = isSavedMode ? 'Close' : 'Discard';
      deleteButton.hidden = !isSavedMode;

      root.hidden = false;
      body.scrollTop = 0;
    },
    hide(): void {
      revokeBlobUrl(currentObjectUrl);
      currentObjectUrl = null;
      image.removeAttribute('src');
      image.alt = '';
      altInput.value = '';
      altError.textContent = '';
      altError.hidden = true;
      altInput.removeAttribute('aria-invalid');
      passageText.textContent = '';
      meta.textContent = '';
      deleteButton.hidden = true;
      root.hidden = true;
      body.scrollTop = 0;
    },
    isHidden: () => root.hidden,
    focus(): void {
      root.focus();
    },
    getAltText(): string {
      return altInput.value.trim();
    },
    containsTarget(target: EventTarget | null): boolean {
      if (target === root) {
        return true;
      }
      return typeof Node !== 'undefined' && target instanceof Node && root.contains(target);
    },
  };
}
