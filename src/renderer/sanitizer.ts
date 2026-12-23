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
  'frame',
  'frameset',
  'template',
  'animate',
  'animatetransform',
  'animatemotion',
  'set',
  'foreignobject',
]);

const ALLOWED_LINK_RELS: ReadonlySet<string> = new Set(['stylesheet']);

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

function isHexDigit(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x46) ||
    (code >= 0x61 && code <= 0x66)
  );
}

function isCssWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

function decodeCssCodePoint(hex: string): string {
  const cp = Number.parseInt(hex, 16);
  if (!Number.isFinite(cp) || cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
    return '\uFFFD';
  }
  return String.fromCodePoint(cp);
}

/**
 * Replaces CSS comments (including unclosed trailing comments) with a single space while
 * preserving quoted CSS strings containing literal `/*` characters or escaped quotes.
 */
function stripCssComments(cssText: string): string {
  let out = '';
  let i = 0;
  const len = cssText.length;

  while (i < len) {
    const ch = cssText[i]!;

    // Preserve single- and double-quoted strings verbatim
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += ch;
      i++;
      while (i < len) {
        const sc = cssText[i]!;
        if (sc === '\\') {
          out += sc;
          i++;
          if (i < len) {
            if (cssText[i] === '\r' && cssText[i + 1] === '\n') {
              out += '\r\n';
              i += 2;
            } else {
              out += cssText[i]!;
              i++;
            }
          }
          continue;
        }
        out += sc;
        i++;
        if (sc === quote || sc === '\n' || sc === '\r' || sc === '\f') {
          break;
        }
      }
      continue;
    }

    // Replace CSS comments (closed or unclosed) with a single space
    if (ch === '/' && cssText[i + 1] === '*') {
      out += ' ';
      const closeIdx = cssText.indexOf('*/', i + 2);
      if (closeIdx === -1) {
        break;
      }
      i = closeIdx + 2;
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

/**
 * Decodes CSS backslash-newline continuations and CSS Unicode hex escapes (plus obfuscated
 * ASCII letter escapes outside strings and non-delimiter escapes inside strings) while
 * preserving escaped quote/backslash delimiters in valid CSS strings.
 */
function decodeCssEscapes(cssText: string): string {
  let out = '';
  let i = 0;
  const len = cssText.length;
  let quote: '"' | "'" | null = null;

  while (i < len) {
    const ch = cssText[i]!;

    if (ch === '\\' && i + 1 < len) {
      const next = cssText[i + 1]!;

      // Backslash-newline continuation
      if (next === '\r' && cssText[i + 2] === '\n') {
        i += 3;
        continue;
      }
      if (next === '\n' || next === '\r' || next === '\f') {
        i += 2;
        continue;
      }

      // CSS Unicode hex escape: \XXXXXX with optional single trailing whitespace
      if (isHexDigit(next)) {
        const start = i;
        let j = i + 1;
        while (j < len && j - (i + 1) < 6 && isHexDigit(cssText[j]!)) {
          j++;
        }
        const hex = cssText.slice(i + 1, j);
        if (j < len) {
          if (cssText[j] === '\r' && cssText[j + 1] === '\n') {
            j += 2;
          } else if (isCssWhitespace(cssText[j]!)) {
            j += 1;
          }
        }
        const decoded = decodeCssCodePoint(hex);
        if (
          quote !== null &&
          (decoded === quote || decoded === '\\' || decoded === '\n' || decoded === '\r' || decoded === '\f')
        ) {
          out += cssText.slice(start, j);
        } else {
          out += decoded;
        }
        i = j;
        continue;
      }

      // Single-character backslash escape
      if (quote !== null) {
        if (next === quote || next === '\\') {
          out += `\\${next}`;
        } else {
          out += next;
        }
      } else if (/^[a-zA-Z]$/.test(next)) {
        out += next;
      } else {
        out += `\\${next}`;
      }
      i += 2;
      continue;
    }

    if (quote !== null) {
      if (ch === quote || ch === '\n' || ch === '\r' || ch === '\f') {
        quote = null;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    }

    out += ch;
    i++;
  }

  return out;
}

/**
 * Unconditionally decodes all CSS escape sequences within an extracted URI value before
 * passing it to `isUnsafeUri`.
 */
function decodeCssValue(rawValue: string): string {
  let out = '';
  let i = 0;
  const len = rawValue.length;

  while (i < len) {
    const ch = rawValue[i]!;
    if (ch === '\\' && i + 1 < len) {
      const next = rawValue[i + 1]!;
      if (next === '\r' && rawValue[i + 2] === '\n') {
        i += 3;
        continue;
      }
      if (next === '\n' || next === '\r' || next === '\f') {
        i += 2;
        continue;
      }
      if (isHexDigit(next)) {
        let j = i + 1;
        while (j < len && j - (i + 1) < 6 && isHexDigit(rawValue[j]!)) {
          j++;
        }
        const hex = rawValue.slice(i + 1, j);
        if (j < len) {
          if (rawValue[j] === '\r' && rawValue[j + 1] === '\n') {
            j += 2;
          } else if (isCssWhitespace(rawValue[j]!)) {
            j += 1;
          }
        }
        out += decodeCssCodePoint(hex);
        i = j;
        continue;
      }
      out += next;
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }

  return out;
}

function findMatchingParen(text: string, openParenIdx: number): number {
  let depth = 1;
  let i = openParenIdx + 1;
  const len = text.length;
  let quote: '"' | "'" | null = null;

  while (i < len) {
    const ch = text[i]!;
    if (quote !== null) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === quote || ch === '\n' || ch === '\r' || ch === '\f') {
        quote = null;
      }
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
    i++;
  }

  return len;
}

function splitTopLevelCommas(text: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote !== null) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote || ch === '\n' || ch === '\r' || ch === '\f') {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      if (depth > 0) depth--;
    } else if (ch === ',' && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function hasUnsafeCssStringOrUrl(fragment: string): boolean {
  const urlRegex = /url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^)]*))\s*\)/gi;
  let urlMatch: RegExpExecArray | null;
  while ((urlMatch = urlRegex.exec(fragment)) !== null) {
    const target = decodeCssValue(urlMatch[1] ?? urlMatch[2] ?? urlMatch[3] ?? '').trim();
    if (isUnsafeUri(target)) {
      return true;
    }
  }

  const stringRegex = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/g;
  let strMatch: RegExpExecArray | null;
  while ((strMatch = stringRegex.exec(fragment)) !== null) {
    const target = decodeCssValue(strMatch[1] ?? strMatch[2] ?? '').trim();
    if (isUnsafeUri(target)) {
      return true;
    }
  }

  return false;
}

function sanitizeCssUrlFunctions(cssText: string): string {
  const fnRegex = /(?<![a-zA-Z0-9_-])(-webkit-image-set|image-set|src)\(/gi;
  let out = '';
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  while ((match = fnRegex.exec(cssText)) !== null) {
    const fnStart = match.index;
    const fnName = match[1]!;
    const openParenIdx = fnStart + match[0].length - 1;
    const closeParenIdx = findMatchingParen(cssText, openParenIdx);
    const inner = cssText.slice(openParenIdx + 1, closeParenIdx);
    const afterIdx = closeParenIdx < cssText.length ? closeParenIdx + 1 : cssText.length;

    out += cssText.slice(lastIdx, fnStart);

    if (fnName.toLowerCase() === 'src') {
      const strippedInner = decodeCssValue(inner.trim());
      if (hasUnsafeCssStringOrUrl(inner) || isUnsafeUri(strippedInner)) {
        out += 'none';
      } else {
        out += cssText.slice(fnStart, afterIdx);
      }
    } else {
      const options = splitTopLevelCommas(inner)
        .map((opt) => opt.trim())
        .filter((opt) => opt.length > 0 && !hasUnsafeCssStringOrUrl(opt));
      if (options.length === 0) {
        out += 'none';
      } else {
        out += `${fnName}(${options.join(', ')})`;
      }
    }

    lastIdx = afterIdx;
    fnRegex.lastIndex = afterIdx;
  }

  out += cssText.slice(lastIdx);
  return out;
}

function sanitizeCssExpressions(cssText: string): string {
  const exprRegex = /(?<![a-zA-Z0-9_-])expression\s*\(/gi;
  let out = '';
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  while ((match = exprRegex.exec(cssText)) !== null) {
    const start = match.index;
    const openParenIdx = start + match[0].length - 1;
    const closeParenIdx = findMatchingParen(cssText, openParenIdx);
    const afterIdx = closeParenIdx < cssText.length ? closeParenIdx + 1 : cssText.length;

    out += cssText.slice(lastIdx, start);
    out += 'none';
    lastIdx = afterIdx;
    exprRegex.lastIndex = afterIdx;
  }

  out += cssText.slice(lastIdx);
  return out;
}

/**
 * Sanitizes CSS text (standalone stylesheets, <style> elements, and style="" attributes)
 * by stripping comments, decoding escapes, removing remote/dangerous @import rules,
 * unsafe url(...)/image-set(...)/src(...) values, and legacy expression(...).
 */
export function sanitizeCss(cssText: string): string {
  // 1. Replace CSS comments (including unclosed trailing comments) with a single space
  let sanitized = stripCssComments(cssText);

  // 2. Decode backslash-newline continuations and CSS Unicode hex escapes
  sanitized = decodeCssEscapes(sanitized);

  // 3. Replace unsafe/remote @import rules with /* stripped */ so deletion never merges tokens
  sanitized = sanitized.replace(
    /@import\s*(?:url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^)\s]+))\s*\)|"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')[^;]*;?/gi,
    (match, u1?: string, u2?: string, u3?: string, s1?: string, s2?: string) => {
      const target = decodeCssValue(u1 ?? u2 ?? u3 ?? s1 ?? s2 ?? '').trim();
      return isUnsafeUri(target) ? '/* stripped */' : match;
    },
  );

  // 4. Neutralize unsafe bare quoted strings and URLs inside image-set(), -webkit-image-set(), and src()
  sanitized = sanitizeCssUrlFunctions(sanitized);

  // 5. Strip unsafe/remote url(...) references
  sanitized = sanitized.replace(
    /url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^)]*))\s*\)/gi,
    (match, q1?: string, q2?: string, unq?: string) => {
      const target = decodeCssValue(q1 ?? q2 ?? unq ?? '').trim();
      return isUnsafeUri(target) ? 'none' : match;
    },
  );

  // 6. Neutralize legacy IE CSS expressions
  sanitized = sanitizeCssExpressions(sanitized);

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

    // Restrict <link> elements to an explicit rel allowlist (stylesheet only)
    if (localName === 'link') {
      const relTokens = (element.getAttribute('rel') ?? '')
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter((token) => token.length > 0);
      if (relTokens.length === 0 || relTokens.some((token) => !ALLOWED_LINK_RELS.has(token))) {
        element.parentNode?.removeChild(element);
        return;
      }
    }

    // Sanitize attributes (snapshot first so removals never skip subsequent attributes)
    const attrs = Array.from(element.attributes);
    let removedLinkHref = false;
    let hasSafeLinkHref = false;
    for (const attr of attrs) {
      const attrNameLower = attr.name.toLowerCase();
      const attrLocalLower = attr.localName.toLowerCase();

      // Always preserve XML namespace declarations
      if (attrNameLower === 'xmlns' || attrNameLower.startsWith('xmlns:')) {
        continue;
      }

      // Strip all inline event handlers (on*), srcdoc, and ping
      if (attrLocalLower.startsWith('on') || attrLocalLower === 'srcdoc' || attrLocalLower === 'ping') {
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
        } else if (localName === 'link' && attrLocalLower === 'href' && attr.value.trim().length > 0) {
          hasSafeLinkHref = true;
        }
        continue;
      }

      // Sanitize srcset and imagesrcset candidate lists
      if (attrLocalLower === 'srcset' || attrLocalLower === 'imagesrcset') {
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

    // Remove <link> elements whose href is missing, empty, or was stripped
    if (localName === 'link' && (removedLinkHref || !hasSafeLinkHref)) {
      element.parentNode?.removeChild(element);
      return;
    }

    // Sanitize inline <style> element text and prevent </style breakout during text/html outerHTML serialization
    if (localName === 'style' && element.textContent) {
      element.textContent = sanitizeCss(element.textContent).replace(/<\/(style)/gi, '<\\/$1');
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
  const normalizedType = mediaType.split(';')[0]?.trim().toLowerCase() || 'application/xhtml+xml';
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
    const loadMime = (detail.type ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
    if (detail.isScript || (loadMime && JS_MIME_REGEX.test(loadMime))) {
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
