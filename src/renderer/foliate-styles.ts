export const READER_CONTENT_STYLES = `
:root {
  color-scheme: light dark;
}
html, body {
  margin: 0;
  padding: 0;
}
body {
  font-family: Georgia, 'Iowan Old Style', serif;
  line-height: 1.65;
  color: #1f1b16;
  background: transparent;
  padding: 0.75rem 1rem 2rem;
  overflow-wrap: anywhere;
}
img, svg, video {
  max-width: 100%;
  height: auto;
}
:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 2px;
}
@media (prefers-color-scheme: dark) {
  body {
    color: #ece6dc;
  }
  a:any-link {
    color: #9cc2ff;
  }
  a:visited {
    color: #d0b3ff;
  }
}
@media (prefers-contrast: more) {
  body {
    color: #000000;
    background: #ffffff;
  }
  a:any-link {
    color: #0000ee;
  }
  a:visited {
    color: #551a8b;
  }
}
@media (prefers-contrast: more) and (prefers-color-scheme: dark) {
  body {
    color: #ffffff;
    background: #000000;
  }
  a:any-link {
    color: #9cc2ff;
  }
  a:visited {
    color: #d0b3ff;
  }
}
@media (forced-colors: active) {
  body {
    color: CanvasText;
    background: Canvas;
  }
  a:any-link {
    color: LinkText;
  }
  a:visited {
    color: VisitedText;
  }
  :focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
@media (prefers-reduced-motion: reduce) {
  html {
    scroll-behavior: auto;
  }
  *,
  *::before,
  *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}
`;

export const FIXED_LAYOUT_CONTENT_STYLES = `
:where(html) {
  color-scheme: light;
  background-color: #ffffff;
  color: #1f1b16;
}
:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 2px;
}
@media (forced-colors: active) {
  :where(html) {
    color-scheme: light dark;
    background-color: Canvas;
    color: CanvasText;
  }
  body {
    color: CanvasText;
    background: Canvas;
  }
  a:any-link {
    color: LinkText;
  }
  a:visited {
    color: VisitedText;
  }
  :focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
@media (prefers-reduced-motion: reduce) {
  html {
    scroll-behavior: auto;
  }
  *,
  *::before,
  *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}
`;

export interface ReaderStylesManager {
  createBlobUrl(): void;
  injectIntoDocument(doc: Document): void;
  revoke(): void;
}

export function createReaderStylesManager(css: string = READER_CONTENT_STYLES): ReaderStylesManager {
  let readerStylesBlobUrl: string | null = null;

  const createBlobUrl = (): void => {
    readerStylesBlobUrl = URL.createObjectURL(new Blob([css], { type: 'text/css' }));
  };

  const injectIntoDocument = (doc: Document): void => {
    if (!readerStylesBlobUrl || !doc.head || typeof doc.createElementNS !== 'function') {
      return;
    }
    if (typeof doc.head.querySelector === 'function' && doc.head.querySelector('link[data-katha-reader-styles]')) {
      return;
    }
    const link = doc.createElementNS('http://www.w3.org/1999/xhtml', 'link');
    link.setAttribute('rel', 'stylesheet');
    link.setAttribute('href', readerStylesBlobUrl);
    link.setAttribute('data-katha-reader-styles', 'true');

    // Insert after any leading CSP <meta> tag so author stylesheets can override base defaults
    const firstChild = doc.head.firstChild;
    const isLeadingCspMeta =
      firstChild !== null &&
      firstChild.nodeType === 1 &&
      (firstChild as Element).localName?.toLowerCase() === 'meta' &&
      ((firstChild as Element).getAttribute('http-equiv') ?? '').trim().toLowerCase() === 'content-security-policy';

    if (isLeadingCspMeta) {
      doc.head.insertBefore(link, firstChild.nextSibling);
    } else {
      doc.head.insertBefore(link, firstChild);
    }
  };

  const revoke = (): void => {
    if (readerStylesBlobUrl) {
      try {
        URL.revokeObjectURL(readerStylesBlobUrl);
      } catch {
        // Ignore already-revoked blob URL
      }
      readerStylesBlobUrl = null;
    }
  };

  return {
    createBlobUrl,
    injectIntoDocument,
    revoke,
  };
}
