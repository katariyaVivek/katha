/**
 * Layer 2 (DOM-based XHTML/HTML/SVG/CSS sanitization) and Layer 3 (per-document CSP
 * injection) hooked into foliate-js's book.transformTarget before blob: URL creation.
 *
 * Enforces SEC-01 and SEC-02 from docs/SECURITY.md and ADR 001 (docs/DECISIONS.md).
 */

const XHTML_NS = 'http://www.w3.org/1999/xhtml';

/**
 * Mandatory per-document Content-Security-Policy injected into every rendered
 * XHTML, HTML, and SVG document before blob: URL creation (SEC-02).
 */
export const STRICT_EPUB_CSP =
  "default-src 'none'; script-src 'none'; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; img-src blob: data:; style-src 'unsafe-inline' blob:; font-src blob: data:; media-src blob:";

const FORBIDDEN_ELEMENTS: ReadonlySet<string> = new Set([
  'script',
  'object',
  'embed',
  'applet',
  'base',
  'iframe',
  'animate',
  'animatetransform',
  'animatemotion',
  'set',
  'foreignobject',
]);

const URI_ATTRIBUTES: ReadonlySet<string> = new Set([
  'href',
  'src',
  'action',
  'formaction',
  'data',
  'poster',
  'background',
  'xlink:href',
]);

const SAFE_RASTER_DATA_URI_REGEX = /^data:\s*image\/(?:png|jpeg|gif|webp)\s*[;,]/i;
const DANGEROUS_OR_REMOTE_URI_REGEX = /^(?:javascript|vbscript|https?|wss?):|^\/\//i;
const JS_MIME_REGEX = /\/(?:x-)?(?:javascript|ecmascript)/i;

/**
 * Returns true if a URI value is unsafe (javascript:, vbscript:, remote http/https/ws/wss/protocol-relative,
 * or non-raster-image data: URI). Allows relative archive paths, fragment links, blob:, and safe raster data: URIs.
 */
export function isUnsafeUri(rawValue: string): boolean {
  // Strip ASCII whitespace and control characters before scheme detection
  const normalized = rawValue.replace(/[\u0000-\u0020]+/g, '').trim();
  if (normalized.length === 0) return false;
  if (DANGEROUS_OR_REMOTE_URI_REGEX.test(normalized)) {
    return true;
  }
  if (/^data:/i.test(normalized)) {
    return !SAFE_RASTER_DATA_URI_REGEX.test(rawValue.trim());
  }
  return false;
}

/**
 * Sanitizes an HTML/SVG `srcset` attribute value, dropping candidates with remote URLs
 * or executable data: URIs while preserving local archive paths and safe raster data: URIs.
 */
export function sanitizeSrcset(rawSrcset: string): string {
  const safeCandidates: string[] = [];
  let i = 0;
  const len = rawSrcset.length;

  while (i < len) {
    // Skip leading whitespace and commas
    while (i < len && (rawSrcset[i] === ',' || /\s/.test(rawSrcset[i] ?? ''))) {
      i++;
    }
    if (i >= len) break;

    const urlStart = i;
    const restLower = rawSrcset.slice(i, i + 5).toLowerCase();
    if (restLower === 'data:') {
      // Data URIs may contain commas; read until whitespace
      while (i < len && !/\s/.test(rawSrcset[i] ?? '')) {
        i++;
      }
    } else {
      while (i < len && rawSrcset[i] !== ',' && !/\s/.test(rawSrcset[i] ?? '')) {
        i++;
      }
    }
    const url = rawSrcset.slice(urlStart, i);

    // Read optional descriptor up to next comma
    const descStart = i;
    while (i < len && rawSrcset[i] !== ',') {
      i++;
    }
    const descriptor = rawSrcset.slice(descStart, i).trim();

    if (url.length > 0 && !isUnsafeUri(url)) {
      safeCandidates.push(descriptor.length > 0 ? `${url} ${descriptor}` : url);
    }

    if (i < len && rawSrcset[i] === ',') {
      i++;
    }
  }

  return safeCandidates.join(', ');
}

/**
 * Sanitizes CSS text (standalone stylesheets, <style> elements, and style="" attributes)
 * by stripping remote/dangerous @import rules, unsafe url(...) values, and legacy expression(...).
 */
export function sanitizeCss(cssText: string): string {
  // Strip @import rules referencing unsafe/remote URLs
  let sanitized = cssText.replace(
    /@import\s+(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]+))\s*\)|"([^"]*)"|'([^']*)')[^;]*;?/gi,
    (match, u1?: string, u2?: string, u3?: string, s1?: string, s2?: string) => {
      const target = (u1 ?? u2 ?? u3 ?? s1 ?? s2 ?? '').trim();
      return isUnsafeUri(target) ? '' : match;
    },
  );

  // Strip unsafe/remote url(...) references
  sanitized = sanitized.replace(
    /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi,
    (match, q1?: string, q2?: string, unq?: string) => {
      const target = (q1 ?? q2 ?? unq ?? '').trim();
      return isUnsafeUri(target) ? 'none' : match;
    },
  );

  // Neutralize legacy IE CSS expressions
  sanitized = sanitized.replace(/expression\s*\([^)]*\)/gi, 'none');

  return sanitized;
}

function injectPerDocumentCsp(doc: Document, isSvg: boolean): void {
  const root = doc.documentElement;
  if (!root) return;

  const meta = doc.createElementNS(XHTML_NS, 'meta');
  meta.setAttribute('http-equiv', 'Content-Security-Policy');
  meta.setAttribute('content', STRICT_EPUB_CSP);

  if (isSvg) {
    root.insertBefore(meta, root.firstChild);
    return;
  }

  let head: Element | null =
    doc.head ??
    doc.getElementsByTagNameNS(XHTML_NS, 'head')[0] ??
    doc.querySelector('head');

  if (!head) {
    head = doc.createElementNS(XHTML_NS, 'head');
    root.insertBefore(head, root.firstChild);
  }

  head.insertBefore(meta, head.firstChild);
}

function sanitizeDomTree(doc: Document): void {
  // Strip XML processing instructions that reference remote/unsafe URIs (e.g., <?xml-stylesheet href="https://..."?>)
  let topNode: ChildNode | null = doc.firstChild;
  while (topNode) {
    const next = topNode.nextSibling;
    if (topNode.nodeType === 7 /* PROCESSING_INSTRUCTION_NODE */) {
      const data = topNode.nodeValue ?? '';
      const hrefMatch = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(data);
      const hrefVal = hrefMatch?.[1] ?? hrefMatch?.[2] ?? '';
      if (hrefVal && isUnsafeUri(hrefVal)) {
        topNode.parentNode?.removeChild(topNode);
      }
    }
    topNode = next;
  }

  const root = doc.documentElement;
  if (!root) return;

  const walk = (element: Element): void => {
    const localName = element.localName.toLowerCase();

    // Remove forbidden elements outright
    if (FORBIDDEN_ELEMENTS.has(localName)) {
      element.parentNode?.removeChild(element);
      return;
    }

    // Remove <meta http-equiv="refresh"> and any pre-existing CSP meta tags
    if (localName === 'meta') {
      const httpEquiv = (element.getAttribute('http-equiv') ?? '').trim().toLowerCase();
      if (httpEquiv === 'refresh' || httpEquiv === 'content-security-policy') {
        element.parentNode?.removeChild(element);
        return;
      }
    }

    // Remove <use> elements referencing remote or dangerous URLs
    if (localName === 'use') {
      const hrefAttr =
        element.getAttribute('href') ??
        element.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ??
        element.getAttribute('xlink:href');
      if (hrefAttr !== null && isUnsafeUri(hrefAttr)) {
        element.parentNode?.removeChild(element);
        return;
      }
    }

    // Sanitize attributes (snapshot first so removals never skip subsequent attributes)
    const attrs = Array.from(element.attributes);
    let removedLinkHref = false;
    for (const attr of attrs) {
      const attrNameLower = attr.name.toLowerCase();
      const attrLocalLower = attr.localName.toLowerCase();

      // Always preserve XML namespace declarations
      if (attrNameLower === 'xmlns' || attrNameLower.startsWith('xmlns:')) {
        continue;
      }

      // Strip all inline event handlers (on*) and srcdoc
      if (attrLocalLower.startsWith('on') || attrLocalLower === 'srcdoc') {
        element.removeAttributeNode(attr);
        continue;
      }

      // Strip unsafe URI attributes
      if (URI_ATTRIBUTES.has(attrNameLower) || URI_ATTRIBUTES.has(attrLocalLower)) {
        if (isUnsafeUri(attr.value)) {
          element.removeAttributeNode(attr);
          if (localName === 'link' && attrLocalLower === 'href') {
            removedLinkHref = true;
          }
        }
        continue;
      }

      // Sanitize srcset candidate lists
      if (attrLocalLower === 'srcset') {
        const cleaned = sanitizeSrcset(attr.value);
        if (cleaned.length === 0) {
          element.removeAttributeNode(attr);
        } else {
          attr.value = cleaned;
        }
        continue;
      }

      // Sanitize inline style attributes
      if (attrLocalLower === 'style') {
        const cleaned = sanitizeCss(attr.value);
        if (cleaned.trim().length === 0) {
          element.removeAttributeNode(attr);
        } else {
          attr.value = cleaned;
        }
      }
    }

    // Remove <link> elements whose href was stripped (e.g., remote stylesheets)
    if (removedLinkHref) {
      element.parentNode?.removeChild(element);
      return;
    }

    // Sanitize inline <style> element text
    if (localName === 'style' && element.textContent) {
      element.textContent = sanitizeCss(element.textContent);
    }

    // Recurse over element children (snapshot first)
    const children = Array.from(element.children);
    for (const child of children) {
      walk(child);
    }
  };

  walk(root);
}

/**
 * Parses, sanitizes via DOM APIs (Layer 2), injects strict per-document CSP (Layer 3),
 * and re-serializes an XHTML, HTML, or SVG document string.
 */
export function sanitizeMarkupDocument(markup: string, mediaType: string): { content: string; mediaType: string } {
  const normalizedType = mediaType.split(';')[0]?.trim().toLowerCase() ?? 'application/xhtml+xml';
  const parser = new DOMParser();

  if (normalizedType === 'image/svg+xml') {
    const doc = parser.parseFromString(markup, 'image/svg+xml');
    if (doc.querySelector('parsererror')) {
      return {
        content: `<svg xmlns="http://www.w3.org/2000/svg"><meta xmlns="${XHTML_NS}" http-equiv="Content-Security-Policy" content="${STRICT_EPUB_CSP}"/></svg>`,
        mediaType: 'image/svg+xml',
      };
    }
    sanitizeDomTree(doc);
    injectPerDocumentCsp(doc, true);
    return {
      content: new XMLSerializer().serializeToString(doc),
      mediaType: 'image/svg+xml',
    };
  }

  if (normalizedType === 'text/html') {
    const doc = parser.parseFromString(markup, 'text/html');
    sanitizeDomTree(doc);
    injectPerDocumentCsp(doc, false);
    return {
      content: `<!doctype html>\n${doc.documentElement.outerHTML}`,
      mediaType: 'text/html',
    };
  }

  // Default: application/xhtml+xml (fall back to text/html if malformed XML)
  const xmlDoc = parser.parseFromString(markup, 'application/xhtml+xml');
  if (xmlDoc.querySelector('parsererror') || !xmlDoc.documentElement?.namespaceURI) {
    const htmlDoc = parser.parseFromString(markup, 'text/html');
    sanitizeDomTree(htmlDoc);
    injectPerDocumentCsp(htmlDoc, false);
    return {
      content: `<!doctype html>\n${htmlDoc.documentElement.outerHTML}`,
      mediaType: 'text/html',
    };
  }

  sanitizeDomTree(xmlDoc);
  injectPerDocumentCsp(xmlDoc, false);
  return {
    content: new XMLSerializer().serializeToString(xmlDoc),
    mediaType: 'application/xhtml+xml',
  };
}

interface TransformLoadDetail {
  type?: string;
  isScript?: boolean;
  allow?: boolean | Promise<boolean>;
}

interface TransformDataDetail {
  data: string | Blob | Promise<string | Blob>;
  type: string | Promise<string>;
  readonly name?: string;
}

/**
 * Attaches Layer 2 (DOM/CSS sanitization) and Layer 3 (per-document CSP injection)
 * listeners to a foliate-js book's `transformTarget` before any chapters or resources load.
 */
export function attachSecurityTransforms(transformTarget: EventTarget): void {
  // Block script manifest items from ever being loaded as blob: URLs
  transformTarget.addEventListener('load', (event) => {
    const detail = (event as CustomEvent<TransformLoadDetail>).detail;
    if (!detail) return;
    if (detail.isScript || (detail.type && JS_MIME_REGEX.test(detail.type))) {
      detail.allow = false;
    }
  });

  // Transform XHTML, HTML, SVG, and CSS resources before blob: URL creation
  transformTarget.addEventListener('data', (event) => {
    const detail = (event as CustomEvent<TransformDataDetail>).detail;
    if (!detail) return;

    const originalDataPromise = Promise.resolve(detail.data);
    const originalTypePromise = Promise.resolve(detail.type);

    const transformedPromise = Promise.all([originalDataPromise, originalTypePromise]).then(
      async ([rawData, rawType]) => {
        const mime = (rawType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';

        if (JS_MIME_REGEX.test(mime)) {
          return { data: '', type: 'text/plain' };
        }

        const isMarkup = mime === 'application/xhtml+xml' || mime === 'text/html' || mime === 'image/svg+xml';
        const isCss = mime === 'text/css';

        if (!isMarkup && !isCss) {
          return { data: rawData, type: rawType };
        }

        const text = typeof rawData === 'string' ? rawData : await rawData.text();

        if (isCss) {
          return { data: sanitizeCss(text), type: 'text/css' };
        }

        const sanitized = sanitizeMarkupDocument(text, mime);
        return { data: sanitized.content, type: sanitized.mediaType };
      },
    );

    detail.data = transformedPromise.then((res) => res.data);
    detail.type = transformedPromise.then((res) => res.type);
  });
}
