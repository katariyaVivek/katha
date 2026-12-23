import { appTitle } from '../app';

export interface StatusRegionView {
  readonly elements: readonly [HTMLHeadingElement, HTMLParagraphElement, HTMLParagraphElement];
  readonly pageHeading: HTMLHeadingElement;
  readonly statusRegion: HTMLParagraphElement;
  readonly errorRegion: HTMLParagraphElement;
  setHeading(text: string): void;
  announceStatus(message: string): void;
  announceError(message: string): void;
}

/**
 * Renders the top-level heading and polite/assertive live regions inside `<main id="app">`.
 */
export function createStatusRegion(): StatusRegionView {
  const pageHeading = document.createElement('h1');
  pageHeading.id = 'page-heading';
  pageHeading.textContent = appTitle();

  const statusRegion = document.createElement('p');
  statusRegion.id = 'status-region';
  statusRegion.className = 'status-banner';
  statusRegion.setAttribute('role', 'status');
  statusRegion.setAttribute('aria-live', 'polite');
  statusRegion.setAttribute('aria-atomic', 'true');
  statusRegion.hidden = true;

  const errorRegion = document.createElement('p');
  errorRegion.id = 'error-region';
  errorRegion.className = 'status-banner status-error';
  errorRegion.setAttribute('role', 'alert');
  errorRegion.setAttribute('aria-live', 'assertive');
  errorRegion.setAttribute('aria-atomic', 'true');
  errorRegion.hidden = true;

  const setHeading = (text: string): void => {
    pageHeading.textContent = text;
  };

  const announceStatus = (message: string): void => {
    errorRegion.hidden = true;
    errorRegion.textContent = '';
    statusRegion.textContent = message;
    statusRegion.hidden = message.length === 0;
  };

  const announceError = (message: string): void => {
    statusRegion.hidden = true;
    statusRegion.textContent = '';
    errorRegion.textContent = message;
    errorRegion.hidden = message.length === 0;
  };

  return {
    elements: [pageHeading, statusRegion, errorRegion],
    pageHeading,
    statusRegion,
    errorRegion,
    setHeading,
    announceStatus,
    announceError,
  };
}
