export interface ReaderViewport {
  readonly root: HTMLDivElement;
  clear(): void;
  focus(): void;
}

/**
 * Renders the reader viewport container (`<div id="reader-viewport">`).
 */
export function createReaderViewport(): ReaderViewport {
  const root = document.createElement('div');
  root.id = 'reader-viewport';
  root.className = 'reader-viewport';
  root.setAttribute('role', 'region');
  root.setAttribute('aria-labelledby', 'page-heading');
  root.tabIndex = 0;

  return {
    root,
    clear(): void {
      root.replaceChildren();
    },
    focus(): void {
      root.focus();
    },
  };
}
