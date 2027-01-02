/**
 * Layer 2 (DOM-based XHTML/HTML/SVG/CSS sanitization) and Layer 3 (per-document CSP
 * injection) hooked into foliate-js's book.transformTarget before blob: URL creation.
 *
 * Enforces SEC-01 and SEC-02 from docs/SECURITY.md and ADR 001 (docs/DECISIONS.md).
 */

import type { ExternalLinkKind } from './contract';

const XHTML_NS = 'http://www.w3.org/1999/xhtml';
const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Mandatory per-document Content-Security-Policy injected into every rendered
 * XHTML, HTML, and SVG document before blob: URL creation (SEC-02).
 */
export const STRICT_EPUB_CSP =
  "default-src 'none'; script-src 'none'; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; img-src blob: data:; style-src blob:; font-src blob: data:; media-src blob:";

const INTERNAL_KATHA_ATTR_PREFIX = 'data-katha-';
const INLINE_STYLE_MARKER_ATTR = 'data-katha-style';

/**
 * Maximum element nesting depth retained by `sanitizeDomTree`.
 * High enough that legitimate EPUB 2/3 books never lose structure, while bounding
 * ingress and downstream reader DOM traversals against stack overflow.
 */
export const MAX_SANITIZE_DOM_DEPTH = 256;

const FORBIDDEN_ELEMENTS: ReadonlySet<string> = new Set([
  'script',
  'noscript',
  'noembed',
  'noframes',
  'xmp',
  'plaintext',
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

const SVG_URL_PRESENTATION_ATTRIBUTES: ReadonlySet<string> = new Set([
  'fill',
  'stroke',
  'filter',
  'clip-path',
  'mask',
  'marker',
  'marker-start',
  'marker-mid',
  'marker-end',
  'cursor',
]);

const SAFE_RASTER_DATA_URI_REGEX = /^data:\s*image\/(?:png|jpeg|gif|webp)\s*[;,]/i;
const SVG_DATA_URI_REGEX = /^data:\s*image\/svg\+xml\s*(;[^,]*)?,([\s\S]*)$/i;
const URI_SCHEME_REGEX = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const PROTOCOL_RELATIVE_URI_REGEX = /^[\\/]{2}/;
const JS_MIME_REGEX = /\/(?:x-)?(?:javascript|ecmascript)/i;

/**
 * Thrown when an `application/xhtml+xml` document fails XML parsing.
 */
export class MalformedXhtmlError extends Error {
  constructor(detail?: string) {
    const trimmed = detail?.trim();
    super(trimmed ? `Malformed XHTML document: ${trimmed}` : 'Malformed XHTML document.');
    this.name = 'MalformedXhtmlError';
  }
}

const XSL_MIME_TYPES: ReadonlySet<string> = new Set([
  'text/xsl',
  'application/xslt+xml',
]);

/**
 * Raster image MIME types permitted as raw binary subresources and wrapped in a
 * `STRICT_EPUB_CSP` XHTML host document when loaded directly as a spine or top-level item.
 * (`image/svg+xml` is intentionally excluded and routed through DOM sanitization.)
 */
const SAFE_RASTER_IMAGE_MIME_TYPES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/jxl',
  'image/bmp',
  'image/x-icon',
  'image/vnd.microsoft.icon',
]);

/**
 * Fail-closed allowlist of non-markup, non-CSS MIME types permitted to pass through
 * `attachSecurityTransforms()` as raw bytes (safe raster images, fonts, audio/video media,
 * and plain text). All unknown or active MIME types are blocked/coerced.
 */
const SAFE_PASSTHROUGH_MIME_TYPES: ReadonlySet<string> = new Set([
  ...SAFE_RASTER_IMAGE_MIME_TYPES,
  // Fonts
  'font/woff',
  'font/woff2',
  'font/ttf',
  'font/otf',
  'font/collection',
  'font/sfnt',
  'application/font-woff',
  'application/font-woff2',
  'application/font-sfnt',
  'application/vnd.ms-opentype',
  'application/x-font-ttf',
  'application/x-font-truetype',
  'application/x-font-opentype',
  'application/x-font-woff',
  'application/vnd.ms-fontobject',
  // Audio and video media
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/ogg',
  'audio/wav',
  'audio/webm',
  'audio/aac',
  'audio/flac',
  'audio/opus',
  'video/mp4',
  'video/webm',
  'video/ogg',
  // Safe plain text
  'text/plain',
  'text/vtt',
]);

const SVG_SPINE_WRAPPER_RESET_CSS = `html, body {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
}
body > svg {
  display: block;
  width: 100%;
  height: 100%;
  max-width: 100%;
}`;

const RASTER_SPINE_WRAPPER_RESET_CSS = `html, body {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
}
body {
  display: flex;
  align-items: center;
  justify-content: center;
}
body > img {
  display: block;
  max-width: 100%;
  max-height: 100%;
  width: auto;
  height: auto;
}`;

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function wrapRasterImageInXhtml(
  rawData: string | Blob,
  mime: string,
): SanitizedMarkupResult {
  const createdBlobUrls: string[] = [];
  const imageBlob = new Blob([rawData], { type: mime });
  const imageBlobUrl = URL.createObjectURL(imageBlob);
  createdBlobUrls.push(imageBlobUrl);

  const resetBlobUrl = createCssBlobUrl(RASTER_SPINE_WRAPPER_RESET_CSS, createdBlobUrls);
  const content =
    `<html xmlns="${XHTML_NS}">` +
    `<head>` +
    `<meta http-equiv="Content-Security-Policy" content="${STRICT_EPUB_CSP}"/>` +
    `<link rel="stylesheet" type="text/css" href="${escapeXmlAttr(resetBlobUrl)}"/>` +
    `</head>` +
    `<body><img src="${escapeXmlAttr(imageBlobUrl)}" alt=""/></body>` +
    `</html>`;

  return {
    content,
    mediaType: 'application/xhtml+xml',
    createdBlobUrls,
  };
}

function isXmlFamilyMime(mime: string): boolean {
  return mime === 'application/xml' || mime === 'text/xml' || mime.endsWith('+xml');
}

function createMinimalXhtmlFallback(): string {
  return `<html xmlns="${XHTML_NS}"><head><meta http-equiv="Content-Security-Policy" content="${STRICT_EPUB_CSP}"/></head><body/></html>`;
}

const XML_PREDEFINED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

/**
 * Decodes XML numeric character references (`&#...;`, `&#x...;`) and predefined entities
 * (`&amp;`, `&lt;`, `&gt;`, `&quot;`, `&apos;`) in a single non-recursive pass for
 * `<?xml-stylesheet?>` pseudo-attribute values.
 *
 * Fails closed (returns `null`) on bare ampersands, unclosed references, unknown named
 * entities, invalid numeric syntax, zero code points, UTF-16 surrogates, or out-of-range
 * Unicode scalar values.
 */
function decodeXmlPseudoAttrValue(raw: string): string | null {
  if (!raw.includes('&')) {
    return raw;
  }

  let out = '';
  let i = 0;
  while (i < raw.length) {
    const ampIdx = raw.indexOf('&', i);
    if (ampIdx === -1) {
      out += raw.slice(i);
      break;
    }
    out += raw.slice(i, ampIdx);

    const semiIdx = raw.indexOf(';', ampIdx + 1);
    if (semiIdx === -1) {
      return null;
    }

    const token = raw.slice(ampIdx + 1, semiIdx);
    if (token.startsWith('#')) {
      let cp: number;
      if (token.startsWith('#x')) {
        const hex = token.slice(2);
        if (!/^[0-9a-fA-F]+$/.test(hex)) {
          return null;
        }
        cp = Number.parseInt(hex, 16);
      } else {
        const dec = token.slice(1);
        if (!/^[0-9]+$/.test(dec)) {
          return null;
        }
        cp = Number.parseInt(dec, 10);
      }

      if (
        !Number.isSafeInteger(cp) ||
        cp <= 0 ||
        cp > 0x10ffff ||
        (cp >= 0xd800 && cp <= 0xdfff)
      ) {
        return null;
      }
      out += String.fromCodePoint(cp);
    } else {
      const decoded = Object.prototype.hasOwnProperty.call(XML_PREDEFINED_ENTITIES, token)
        ? XML_PREDEFINED_ENTITIES[token]
        : undefined;
      if (decoded === undefined) {
        return null;
      }
      out += decoded;
    }

    i = semiIdx + 1;
  }

  return out;
}

/**
 * Returns true ONLY for safe CSS `<?xml-stylesheet type="text/css" href="..."?>` processing
 * instructions with a non-empty safe URI and well-formed, non-duplicate pseudo-attributes.
 * Rejects `type="text/xsl"`, `type="application/xml"`, untyped, or unknown processing instructions.
 */
function isSafeCssStylesheetPi(node: ChildNode): boolean {
  if (node.nodeName !== 'xml-stylesheet') {
    return false;
  }
  const data = (node.nodeValue ?? '').trim();
  if (data.length === 0) {
    return false;
  }

  const attrs = new Map<string, string>();
  const attrRegex = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(data)) !== null) {
    if (data.slice(lastIndex, match.index).trim().length > 0) {
      return false;
    }
    const name = match[1]!.toLowerCase();
    const rawValue = match[2] ?? match[3] ?? '';
    const decodedValue = decodeXmlPseudoAttrValue(rawValue);
    if (decodedValue === null) {
      return false;
    }
    const value = decodedValue.trim();
    if (attrs.has(name)) {
      return false;
    }
    attrs.set(name, value);
    lastIndex = attrRegex.lastIndex;
  }
  if (data.slice(lastIndex).trim().length > 0) {
    return false;
  }

  const type = (attrs.get('type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  const href = attrs.get('href') ?? '';
  if (type !== 'text/css' || href.length === 0) {
    return false;
  }
  return !isUnsafeUri(href);
}

/**
 * Returns true if a URI value is unsafe. Enforces a fail-closed scheme allowlist:
 * permits only relative archive paths, `#fragment` links, `blob:` URIs, and safe raster
 * `data:` URIs (`image/png`, `image/jpeg`, `image/gif`, `image/webp`). Rejects
 * protocol-relative URLs (`//`, `\\`, `/\`, `\/`) and all other RFC 3986 URI schemes.
 */
export function isUnsafeUri(rawValue: string): boolean {
  // Strip ASCII whitespace and control characters before scheme detection
  const normalized = rawValue.replace(/[\u0000-\u0020]+/g, '').trim();
  if (normalized.length === 0) return false;
  if (PROTOCOL_RELATIVE_URI_REGEX.test(normalized)) {
    return true;
  }
  if (!URI_SCHEME_REGEX.test(normalized)) {
    return false;
  }
  if (/^blob:/i.test(normalized)) {
    return false;
  }
  if (/^data:/i.test(normalized)) {
    return !SAFE_RASTER_DATA_URI_REGEX.test(rawValue.trim());
  }
  return true;
}

export interface ValidatedExternalAnchorUri {
  readonly url: string;
  readonly kind: ExternalLinkKind;
}

const ASCII_CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;

/**
 * Validates whether a raw URI string is an allowed consent-gated external anchor
 * destination (`http:`, `https:`, or `mailto:`).
 *
 * Rejects empty values, ASCII control characters (preventing obfuscated schemes such
 * as `m\tailto:` or `ht\ttp:`), protocol-relative URLs, relative archive paths, and
 * all other URI schemes.
 */
export function parseAllowedExternalAnchorUri(rawValue: string): ValidatedExternalAnchorUri | null {
  const trimmed = rawValue.trim();
  if (trimmed.length === 0 || ASCII_CONTROL_CHAR_REGEX.test(trimmed)) {
    return null;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname.length > 0) {
        return { url: trimmed, kind: 'web' };
      }
    } catch {
      return null;
    }
    return null;
  }
  if (/^mailto:/i.test(trimmed)) {
    if (trimmed.slice(7).trim().length === 0) {
      return null;
    }
    return { url: trimmed, kind: 'email' };
  }
  return null;
}

const SRCSET_WIDTH_DESCRIPTOR_REGEX = /^[0-9]+w$/;
const SRCSET_DENSITY_DESCRIPTOR_REGEX = /^(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?x$/;

function isAsciiWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

function isValidSrcsetDescriptor(descriptor: string): boolean {
  if (SRCSET_WIDTH_DESCRIPTOR_REGEX.test(descriptor)) {
    const value = Number.parseInt(descriptor.slice(0, -1), 10);
    return Number.isFinite(value) && value > 0;
  }
  if (SRCSET_DENSITY_DESCRIPTOR_REGEX.test(descriptor)) {
    const value = Number(descriptor.slice(0, -1));
    return Number.isFinite(value) && value > 0;
  }
  return false;
}

/**
 * Sanitizes an HTML/SVG `srcset` or `imagesrcset` attribute value following the WHATWG HTML
 * srcset parsing algorithm (section 4.8.4.2.1) with strict width (`w`) and pixel-density (`x`)
 * descriptor validation. Drops candidates with empty URLs, invalid/multiple descriptors, or URLs
 * rejected by `isUnsafeUri`, while preserving local archive paths, `blob:` URIs, and safe raster
 * `data:` URIs.
 */
export function sanitizeSrcset(rawSrcset: string): string {
  const safeCandidates: string[] = [];
  let pos = 0;
  const len = rawSrcset.length;

  while (pos < len) {
    // Splitting loop: skip leading ASCII whitespace and commas
    while (pos < len && (rawSrcset[pos] === ',' || isAsciiWhitespace(rawSrcset[pos] ?? ''))) {
      pos++;
    }
    if (pos >= len) break;

    // Collect URL as a sequence of non-ASCII-whitespace code points
    const urlStart = pos;
    while (pos < len && !isAsciiWhitespace(rawSrcset[pos] ?? '')) {
      pos++;
    }
    let url = rawSrcset.slice(urlStart, pos);

    const descriptors: string[] = [];

    // If URL ends with U+002C COMMA, strip all trailing commas and end candidate with no descriptors
    if (url.endsWith(',')) {
      let end = url.length;
      while (end > 0 && url[end - 1] === ',') {
        end--;
      }
      url = url.slice(0, end);
    } else {
      // Descriptor tokenizer (WHATWG HTML 4.8.4.2.1)
      while (pos < len && isAsciiWhitespace(rawSrcset[pos] ?? '')) {
        pos++;
      }

      let currentDescriptor = '';
      let state: 'in-descriptor' | 'in-parens' | 'after-descriptor' = 'in-descriptor';

      while (true) {
        const ch = pos < len ? (rawSrcset[pos] ?? '') : '';
        const isEof = pos >= len;

        if (state === 'in-descriptor') {
          if (isEof) {
            if (currentDescriptor.length > 0) {
              descriptors.push(currentDescriptor);
            }
            break;
          }
          if (isAsciiWhitespace(ch)) {
            if (currentDescriptor.length > 0) {
              descriptors.push(currentDescriptor);
              currentDescriptor = '';
            }
            state = 'after-descriptor';
          } else if (ch === ',') {
            pos++;
            if (currentDescriptor.length > 0) {
              descriptors.push(currentDescriptor);
            }
            break;
          } else if (ch === '(') {
            currentDescriptor += ch;
            state = 'in-parens';
          } else {
            currentDescriptor += ch;
          }
        } else if (state === 'in-parens') {
          if (isEof) {
            descriptors.push(currentDescriptor);
            break;
          }
          currentDescriptor += ch;
          if (ch === ')') {
            state = 'in-descriptor';
          }
        } else {
          // state === 'after-descriptor'
          if (isEof) {
            break;
          }
          if (!isAsciiWhitespace(ch)) {
            state = 'in-descriptor';
            continue;
          }
        }

        pos++;
      }
    }

    if (url.length === 0 || isUnsafeUri(url)) {
      continue;
    }

    if (descriptors.length === 0) {
      safeCandidates.push(url);
    } else if (descriptors.length === 1 && isValidSrcsetDescriptor(descriptors[0] ?? '')) {
      safeCandidates.push(`${url} ${descriptors[0]}`);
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

    // Handle url(...) tokens per CSS Syntax Level 3: strip any leading comments before
    // checking for a quoted url("...")/url('...'); if unquoted, skip to the first
    // unescaped ')' without entering quote mode.
    if (isUrlFunctionAt(cssText, i)) {
      out += cssText.slice(i, i + 4);
      let j = i + 4;
      while (j < len) {
        if (isCssWhitespace(cssText[j]!)) {
          out += cssText[j]!;
          j++;
        } else if (cssText[j] === '/' && cssText[j + 1] === '*') {
          out += ' ';
          j = skipCssComment(cssText, j);
        } else {
          break;
        }
      }
      if (j >= len) {
        i = len;
        continue;
      }
      if (cssText[j] === '"' || cssText[j] === "'") {
        i = j;
        continue;
      }
      const closeParen = findUnquotedCssUrlCloseParen(cssText, j);
      const afterClose = closeParen < len ? closeParen + 1 : len;
      out += cssText.slice(j, afterClose);
      i = afterClose;
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

/**
 * Decodes CSS backslash-newline continuations and CSS Unicode hex escapes (only ASCII
 * identifier characters `[a-zA-Z0-9_-]` outside strings, and non-delimiter characters
 * inside strings) plus single-character ASCII identifier escapes (`[a-zA-Z0-9_-]`) outside
 * strings, while preserving escaped punctuation/delimiters outside strings and
 * quote/backslash delimiters inside strings.
 */
function decodeCssEscapes(cssText: string): string {
  let out = '';
  let i = 0;
  const len = cssText.length;
  let quote: '"' | "'" | null = null;
  let inUnquotedUrl = false;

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
        if (quote !== null) {
          if (
            decoded === quote ||
            decoded === '\\' ||
            decoded === '\n' ||
            decoded === '\r' ||
            decoded === '\f'
          ) {
            out += cssText.slice(start, j);
          } else {
            out += decoded;
          }
        } else if (/^[a-zA-Z0-9_-]$/.test(decoded)) {
          out += decoded;
        } else {
          out += cssText.slice(start, j);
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
      } else if (/^[a-zA-Z0-9_-]$/.test(next)) {
        out += next;
      } else {
        out += `\\${next}`;
      }
      i += 2;
      continue;
    }

    if (inUnquotedUrl) {
      if (ch === ')') {
        inUnquotedUrl = false;
      }
      out += ch;
      i++;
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
    if (quote === null && ch === '(' && isUrlFunctionAt(out, out.length - 4)) {
      let argStart = i + 1;
      while (argStart < len && isCssWhitespace(cssText[argStart]!)) {
        argStart++;
      }
      if (argStart >= len || (cssText[argStart] !== '"' && cssText[argStart] !== "'")) {
        inUnquotedUrl = true;
      }
    }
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
    if (ch === '\\') {
      const next = text[i + 1];
      i += next !== undefined && next !== '\n' && next !== '\r' && next !== '\f' ? 2 : 1;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i = skipCssComment(text, i);
      continue;
    }
    if (isUrlFunctionAt(text, i)) {
      i = skipCssUrlToken(text, i);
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
    if (ch === '\\') {
      i++;
      continue;
    }
    if (isUrlFunctionAt(text, i)) {
      i = skipCssUrlToken(text, i) - 1;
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

function readCssString(css: string, start: number): { content: string; end: number } {
  const quote = css[start]!;
  const end = skipCssString(css, start);
  let isClosedByQuote = false;
  if (end >= start + 2 && css[end - 1] === quote) {
    let backslashes = 0;
    for (let k = end - 2; k > start && css[k] === '\\'; k--) {
      backslashes++;
    }
    isClosedByQuote = backslashes % 2 === 0;
  }
  const contentEnd = isClosedByQuote ? end - 1 : end;
  return { content: css.slice(start + 1, contentEnd), end };
}

const CSS_DYNAMIC_VALUE_FUNCTION_NAMES = ['var', 'env', 'attr'] as const;

function isDynamicCssValueFunctionAt(css: string, idx: number): boolean {
  if (idx < 0) return false;
  if (idx > 0 && isCssIdentChar(css[idx - 1]!)) return false;
  for (const name of CSS_DYNAMIC_VALUE_FUNCTION_NAMES) {
    const endIdx = idx + name.length;
    if (endIdx < css.length && css[endIdx] === '(' && css.slice(idx, endIdx).toLowerCase() === name) {
      return true;
    }
  }
  return false;
}

function hasUnsafeCssStringOrUrl(fragment: string): boolean {
  let i = 0;
  const len = fragment.length;

  while (i < len) {
    const ch = fragment[i]!;
    if (ch === '\\' && i + 1 < len) {
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const { content, end } = readCssString(fragment, i);
      if (isUnsafeUri(decodeCssValue(content).trim())) {
        return true;
      }
      i = end;
      continue;
    }
    if (ch === '/' && fragment[i + 1] === '*') {
      i = skipCssComment(fragment, i);
      continue;
    }
    if (isUrlFunctionAt(fragment, i)) {
      const openParenIdx = i + 3;
      const closeParenIdx = findCssUrlTokenCloseParen(fragment, openParenIdx);
      const inner = fragment.slice(openParenIdx + 1, closeParenIdx);
      if (isUnsafeCssUrlInner(inner)) {
        return true;
      }
      i = closeParenIdx < len ? closeParenIdx + 1 : len;
      continue;
    }
    if (isDynamicCssValueFunctionAt(fragment, i)) {
      return true;
    }
    i++;
  }

  return false;
}

function hasUnescapedBadUrlChar(unquotedUrl: string): boolean {
  let i = 0;
  while (i < unquotedUrl.length) {
    const ch = unquotedUrl[i]!;
    if (ch === '\\') {
      const next = unquotedUrl[i + 1];
      i += next !== undefined && next !== '\n' && next !== '\r' && next !== '\f' ? 2 : 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '(') {
      return true;
    }
    i += 1;
  }
  return false;
}

function isUnsafeCssUrlInner(inner: string): boolean {
  const trimmed = inner.trim();
  if (trimmed.length === 0) return false;
  if (trimmed[0] === '"' || trimmed[0] === "'") {
    const { content, end } = readCssString(trimmed, 0);
    if (isUnsafeUri(decodeCssValue(content).trim())) {
      return true;
    }
    const trailing = trimmed.slice(end).trim();
    return trailing.length > 0 && hasUnsafeCssStringOrUrl(trailing);
  }
  if (hasUnescapedBadUrlChar(trimmed)) {
    return true;
  }
  if (isUnsafeUri(decodeCssValue(trimmed).trim())) {
    return true;
  }
  return hasUnsafeCssStringOrUrl(trimmed);
}

function sanitizeCssImports(cssText: string): string {
  let out = '';
  let i = 0;
  const len = cssText.length;

  while (i < len) {
    const ch = cssText[i]!;
    if (ch === '\\' && i + 1 < len) {
      out += cssText.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const end = skipCssString(cssText, i);
      out += cssText.slice(i, end);
      i = end;
      continue;
    }
    if (ch === '/' && cssText[i + 1] === '*') {
      const end = skipCssComment(cssText, i);
      out += cssText.slice(i, end);
      i = end;
      continue;
    }
    if (isUrlFunctionAt(cssText, i)) {
      const end = skipCssUrlToken(cssText, i);
      out += cssText.slice(i, end);
      i = end;
      continue;
    }
    if (
      ch === '@' &&
      i + 7 <= len &&
      cssText.slice(i, i + 7).toLowerCase() === '@import' &&
      (i + 7 === len || !isCssIdentChar(cssText[i + 7]!))
    ) {
      let j = i + 7;
      let parenDepth = 0;
      while (j < len) {
        const c = cssText[j]!;
        if (c === '\\' && j + 1 < len) {
          j += 2;
          continue;
        }
        if (c === '"' || c === "'") {
          j = skipCssString(cssText, j);
          continue;
        }
        if (c === '/' && cssText[j + 1] === '*') {
          j = skipCssComment(cssText, j);
          continue;
        }
        if (isUrlFunctionAt(cssText, j)) {
          j = skipCssUrlToken(cssText, j);
          continue;
        }
        if (c === '(') {
          parenDepth++;
          j++;
          continue;
        }
        if (c === ')') {
          if (parenDepth > 0) parenDepth--;
          j++;
          continue;
        }
        if (parenDepth === 0) {
          if (c === ';') {
            j++;
            break;
          }
          if (c === '{' || c === '}') {
            break;
          }
        }
        j++;
      }

      const ruleBody = cssText.slice(i + 7, j);
      out += hasUnsafeCssStringOrUrl(ruleBody) ? '/* stripped */' : cssText.slice(i, j);
      i = j;
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

const CSS_URL_FUNCTION_NAMES = ['-webkit-image-set', 'image-set', 'image', 'src'] as const;

function matchCssUrlFunctionAt(css: string, idx: number): string | null {
  if (idx > 0 && isCssIdentChar(css[idx - 1]!)) return null;
  for (const name of CSS_URL_FUNCTION_NAMES) {
    const endIdx = idx + name.length;
    if (endIdx < css.length && css[endIdx] === '(' && css.slice(idx, endIdx).toLowerCase() === name) {
      return css.slice(idx, endIdx);
    }
  }
  return null;
}

function sanitizeCssUrlFunctions(cssText: string): string {
  let out = '';
  let i = 0;
  const len = cssText.length;

  while (i < len) {
    const ch = cssText[i]!;
    if (ch === '\\' && i + 1 < len) {
      out += cssText.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const end = skipCssString(cssText, i);
      out += cssText.slice(i, end);
      i = end;
      continue;
    }
    if (ch === '/' && cssText[i + 1] === '*') {
      const end = skipCssComment(cssText, i);
      out += cssText.slice(i, end);
      i = end;
      continue;
    }
    if (isUrlFunctionAt(cssText, i)) {
      const end = skipCssUrlToken(cssText, i);
      out += cssText.slice(i, end);
      i = end;
      continue;
    }

    const fnName = matchCssUrlFunctionAt(cssText, i);
    if (fnName !== null) {
      const openParenIdx = i + fnName.length;
      const closeParenIdx = findMatchingParen(cssText, openParenIdx);
      const inner = cssText.slice(openParenIdx + 1, closeParenIdx);
      const afterIdx = closeParenIdx < len ? closeParenIdx + 1 : len;

      if (fnName.toLowerCase() === 'src') {
        const strippedInner = decodeCssValue(inner.trim());
        if (hasUnsafeCssStringOrUrl(inner) || isUnsafeUri(strippedInner)) {
          out += 'none';
        } else {
          out += cssText.slice(i, afterIdx);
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

      i = afterIdx;
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

function sanitizeCssUrls(cssText: string): string {
  let out = '';
  let i = 0;
  const len = cssText.length;

  while (i < len) {
    const ch = cssText[i]!;
    if (ch === '\\' && i + 1 < len) {
      out += cssText.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const end = skipCssString(cssText, i);
      out += cssText.slice(i, end);
      i = end;
      continue;
    }
    if (ch === '/' && cssText[i + 1] === '*') {
      const end = skipCssComment(cssText, i);
      out += cssText.slice(i, end);
      i = end;
      continue;
    }
    if (isUrlFunctionAt(cssText, i)) {
      const openParenIdx = i + 3;
      const closeParenIdx = findCssUrlTokenCloseParen(cssText, openParenIdx);
      const inner = cssText.slice(openParenIdx + 1, closeParenIdx);
      const afterIdx = closeParenIdx < len ? closeParenIdx + 1 : len;
      out += isUnsafeCssUrlInner(inner) ? 'none' : cssText.slice(i, afterIdx);
      i = afterIdx;
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

function sanitizeCssExpressions(cssText: string): string {
  let out = '';
  let i = 0;
  const len = cssText.length;

  while (i < len) {
    const ch = cssText[i]!;
    if (ch === '\\' && i + 1 < len) {
      out += cssText.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const end = skipCssString(cssText, i);
      out += cssText.slice(i, end);
      i = end;
      continue;
    }
    if (ch === '/' && cssText[i + 1] === '*') {
      const end = skipCssComment(cssText, i);
      out += cssText.slice(i, end);
      i = end;
      continue;
    }
    if (isUrlFunctionAt(cssText, i)) {
      const end = skipCssUrlToken(cssText, i);
      out += cssText.slice(i, end);
      i = end;
      continue;
    }
    if (
      (ch === 'e' || ch === 'E') &&
      (i === 0 || !isCssIdentChar(cssText[i - 1]!)) &&
      i + 10 < len &&
      cssText.slice(i, i + 10).toLowerCase() === 'expression'
    ) {
      let openParenIdx = i + 10;
      while (openParenIdx < len && isCssWhitespace(cssText[openParenIdx]!)) {
        openParenIdx++;
      }
      if (openParenIdx < len && cssText[openParenIdx] === '(') {
        const closeParenIdx = findMatchingParen(cssText, openParenIdx);
        const afterIdx = closeParenIdx < len ? closeParenIdx + 1 : len;
        out += 'none';
        i = afterIdx;
        continue;
      }
    }

    out += ch;
    i++;
  }

  return out;
}

const EPUB_CSS_PROPERTY_MAP: ReadonlyMap<string, string> = new Map([
  ['-epub-hyphens', 'hyphens'],
  ['-epub-line-break', 'line-break'],
  ['-epub-text-align-last', 'text-align-last'],
  ['-epub-text-emphasis', 'text-emphasis'],
  ['-epub-text-emphasis-style', 'text-emphasis-style'],
  ['-epub-text-emphasis-color', 'text-emphasis-color'],
  ['-epub-text-emphasis-position', 'text-emphasis-position'],
  ['-epub-text-orientation', 'text-orientation'],
  ['-epub-text-transform', 'text-transform'],
  ['-epub-text-underline-position', 'text-underline-position'],
  ['-epub-word-break', 'word-break'],
  ['-epub-writing-mode', 'writing-mode'],
  ['-epub-text-combine-horizontal', 'text-combine-upright'],
  ['-epub-text-combine', 'text-combine-upright'],
]);

function isCssIdentChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    ch === '-' ||
    ch === '_'
  );
}

function skipCssString(css: string, start: number): number {
  const quote = css[start]!;
  let i = start + 1;
  while (i < css.length) {
    const ch = css[i]!;
    if (ch === '\\' && i + 1 < css.length) {
      i += 2;
      continue;
    }
    if (ch === quote || ch === '\n' || ch === '\r' || ch === '\f') {
      return ch === quote ? i + 1 : i;
    }
    i += 1;
  }
  return css.length;
}

function skipCssComment(css: string, start: number): number {
  const closeIdx = css.indexOf('*/', start + 2);
  return closeIdx === -1 ? css.length : closeIdx + 2;
}

function findUnquotedCssUrlCloseParen(text: string, start: number): number {
  let i = start;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '\\') {
      const next = text[i + 1];
      // Per CSS Syntax Level 3 §4.3.8 & §4.3.14, backslash followed by a newline or EOF is an
      // invalid escape and does not escape the newline (or a following ')').
      i += next !== undefined && next !== '\n' && next !== '\r' && next !== '\f' ? 2 : 1;
      continue;
    }
    if (ch === ')') {
      return i;
    }
    i += 1;
  }
  return text.length;
}

function findCssUrlTokenCloseParen(text: string, openParenIdx: number): number {
  let argStart = openParenIdx + 1;
  while (argStart < text.length && isCssWhitespace(text[argStart]!)) {
    argStart += 1;
  }
  if (argStart < text.length && (text[argStart] === '"' || text[argStart] === "'")) {
    return findMatchingParen(text, openParenIdx);
  }
  return findUnquotedCssUrlCloseParen(text, argStart);
}

function skipCssUrlToken(css: string, start: number): number {
  const openParen = start + 3;
  const closeParen = findCssUrlTokenCloseParen(css, openParen);
  return closeParen < css.length ? closeParen + 1 : css.length;
}

function isUrlFunctionAt(css: string, idx: number): boolean {
  if (idx < 0 || idx + 3 >= css.length) return false;
  if (idx > 0 && isCssIdentChar(css[idx - 1]!)) return false;
  return css.slice(idx, idx + 4).toLowerCase() === 'url(';
}

function replaceUnquotedCssKeyword(value: string, targetLower: string, replacement: string): string {
  let out = '';
  let i = 0;
  const targetLen = targetLower.length;

  while (i < value.length) {
    const ch = value[i]!;
    if (ch === '"' || ch === "'") {
      const end = skipCssString(value, i);
      out += value.slice(i, end);
      i = end;
      continue;
    }
    if (ch === '/' && value[i + 1] === '*') {
      const end = skipCssComment(value, i);
      out += value.slice(i, end);
      i = end;
      continue;
    }
    if (isUrlFunctionAt(value, i)) {
      const end = skipCssUrlToken(value, i);
      out += value.slice(i, end);
      i = end;
      continue;
    }
    if (
      i + targetLen <= value.length &&
      value.slice(i, i + targetLen).toLowerCase() === targetLower &&
      (i === 0 || !isCssIdentChar(value[i - 1]!)) &&
      (i + targetLen === value.length || !isCssIdentChar(value[i + targetLen]!))
    ) {
      out += replacement;
      i += targetLen;
      continue;
    }
    out += ch;
    i += 1;
  }

  return out;
}

function normalizeEpubDeclarationValue(propLower: string, value: string): string {
  if (propLower === '-epub-text-combine') {
    return replaceUnquotedCssKeyword(value, 'horizontal', 'all');
  }
  if (propLower === 'text-transform' || propLower === '-epub-text-transform') {
    return replaceUnquotedCssKeyword(value, '-epub-fullwidth', 'full-width');
  }
  if (propLower === 'text-orientation' || propLower === '-epub-text-orientation') {
    return replaceUnquotedCssKeyword(value, 'sideways-right', 'sideways');
  }
  return value;
}

/**
 * Normalizes EPUB 3 `-epub-*` CSS properties and legacy EPUB 3.0 properties/values
 * into standard CSS equivalents supported by Chromium. Only rewrites property
 * declarations (at start of string, after `{`, or after `;`) and never touches
 * quoted strings, comments, `url(...)` tokens, or selectors.
 */
function normalizeEpubCss(cssText: string): string {
  let out = '';
  let i = 0;
  let atDeclStart = true;

  while (i < cssText.length) {
    const ch = cssText[i]!;

    if (ch === '"' || ch === "'") {
      const end = skipCssString(cssText, i);
      out += cssText.slice(i, end);
      i = end;
      atDeclStart = false;
      continue;
    }

    if (ch === '/' && cssText[i + 1] === '*') {
      const end = skipCssComment(cssText, i);
      out += cssText.slice(i, end);
      i = end;
      continue;
    }

    if (isUrlFunctionAt(cssText, i)) {
      const end = skipCssUrlToken(cssText, i);
      out += cssText.slice(i, end);
      i = end;
      atDeclStart = false;
      continue;
    }

    if (atDeclStart) {
      if (isCssWhitespace(ch)) {
        out += ch;
        i += 1;
        continue;
      }

      if (isCssIdentChar(ch)) {
        let propEnd = i;
        while (propEnd < cssText.length && isCssIdentChar(cssText[propEnd]!)) {
          propEnd += 1;
        }
        const propName = cssText.slice(i, propEnd);
        const propLower = propName.toLowerCase();
        const mappedProp = EPUB_CSS_PROPERTY_MAP.get(propLower);
        const needsValueNormalization =
          propLower === '-epub-text-combine' ||
          propLower === 'text-transform' ||
          propLower === '-epub-text-transform' ||
          propLower === 'text-orientation' ||
          propLower === '-epub-text-orientation';

        if (mappedProp !== undefined || needsValueNormalization) {
          let colonIdx = propEnd;
          while (colonIdx < cssText.length && isCssWhitespace(cssText[colonIdx]!)) {
            colonIdx += 1;
          }
          if (cssText[colonIdx] === ':' && cssText[colonIdx + 1] !== ':') {
            // Scan declaration value until unquoted `;`, `}`, `{`, or EOF
            let valEnd = colonIdx + 1;
            let parenDepth = 0;
            while (valEnd < cssText.length) {
              const vch = cssText[valEnd]!;
              if (vch === '"' || vch === "'") {
                valEnd = skipCssString(cssText, valEnd);
                continue;
              }
              if (vch === '/' && cssText[valEnd + 1] === '*') {
                valEnd = skipCssComment(cssText, valEnd);
                continue;
              }
              if (isUrlFunctionAt(cssText, valEnd)) {
                valEnd = skipCssUrlToken(cssText, valEnd);
                continue;
              }
              if (vch === '(') {
                parenDepth += 1;
              } else if (vch === ')' && parenDepth > 0) {
                parenDepth -= 1;
              } else if (parenDepth === 0 && (vch === ';' || vch === '}' || vch === '{')) {
                break;
              }
              valEnd += 1;
            }

            // Only rewrite if this is actually a declaration (not a selector ending in `{`)
            if (cssText[valEnd] !== '{') {
              const rawValue = cssText.slice(colonIdx + 1, valEnd);
              const normalizedProp = mappedProp ?? propName;
              const normalizedValue = needsValueNormalization
                ? normalizeEpubDeclarationValue(propLower, rawValue)
                : rawValue;
              out += normalizedProp + cssText.slice(propEnd, colonIdx + 1) + normalizedValue;
              i = valEnd;
              atDeclStart = false;
              continue;
            }
          }
        }

        out += propName;
        i = propEnd;
        atDeclStart = false;
        continue;
      }

      if (ch === '{' || ch === ';') {
        out += ch;
        i += 1;
        atDeclStart = true;
        continue;
      }

      out += ch;
      i += 1;
      atDeclStart = false;
      continue;
    }

    out += ch;
    i += 1;
    if (ch === '{' || ch === ';') {
      atDeclStart = true;
    }
  }

  return out;
}

/**
 * Sanitizes CSS text (standalone stylesheets, <style> elements, and style="" attributes)
 * by stripping comments, decoding escapes, removing remote/dangerous @import rules,
 * unsafe url(...)/image-set(...)/src(...) values, legacy expression(...), and normalizing
 * EPUB 3 prefixed properties and legacy values.
 */
export function sanitizeCss(cssText: string): string {
  // 1. Replace CSS comments (including unclosed trailing comments) with a single space
  let sanitized = stripCssComments(cssText);

  // 2. Decode backslash-newline continuations and CSS Unicode hex escapes, then re-strip
  //    any CSS comments synthesized by backslash-newline continuation removal (e.g. /\\\n*x*/)
  sanitized = decodeCssEscapes(sanitized);
  sanitized = stripCssComments(sanitized);

  // 3. Replace unsafe/remote @import rules with /* stripped */ so deletion never merges tokens
  sanitized = sanitizeCssImports(sanitized);

  // 4. Neutralize unsafe bare quoted strings, URLs, and dynamic value functions inside image-set(), -webkit-image-set(), image(), and src()
  sanitized = sanitizeCssUrlFunctions(sanitized);

  // 5. Strip unsafe/remote url(...) references
  sanitized = sanitizeCssUrls(sanitized);

  // 6. Neutralize legacy IE CSS expressions
  sanitized = sanitizeCssExpressions(sanitized);

  // 7. Normalize EPUB 3 prefixed properties and legacy EPUB 3.0 values
  sanitized = normalizeEpubCss(sanitized);

  return sanitized;
}

function stripUnquotedBraces(cssDeclarations: string): string {
  let out = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < cssDeclarations.length; i++) {
    const ch = cssDeclarations[i]!;
    if (quote !== null) {
      out += ch;
      if (ch === '\\' && i + 1 < cssDeclarations.length) {
        out += cssDeclarations[++i]!;
      } else if (ch === quote || ch === '\n' || ch === '\r' || ch === '\f') {
        quote = null;
      }
      continue;
    }
    if (isUrlFunctionAt(cssDeclarations, i)) {
      const end = skipCssUrlToken(cssDeclarations, i);
      out += cssDeclarations.slice(i, end);
      i = end - 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === '{' || ch === '}') {
      continue;
    }
    out += ch;
  }
  return out;
}

function createCssBlobUrl(cssText: string, createdBlobUrls: string[]): string {
  const url = URL.createObjectURL(new Blob([cssText], { type: 'text/css' }));
  createdBlobUrls.push(url);
  return url;
}

function revokeObjectUrlSafely(url: string): void {
  try {
    URL.revokeObjectURL(url);
  } catch {
    // Ignore already-revoked or invalid blob URLs
  }
}

function createStylesheetLink(
  doc: Document,
  href: string,
  media?: string | null,
  title?: string | null,
): Element {
  const link = doc.createElementNS(XHTML_NS, 'link');
  link.setAttribute('rel', 'stylesheet');
  link.setAttribute('href', href);
  const trimmedMedia = media?.trim();
  if (trimmedMedia) {
    link.setAttribute('media', trimmedMedia);
  }
  const trimmedTitle = title?.trim();
  if (trimmedTitle) {
    link.setAttribute('title', trimmedTitle);
  }
  return link;
}

function createInlineSvgStyle(
  doc: Document,
  cssText: string,
  media?: string | null,
  title?: string | null,
): Element {
  const style = doc.createElementNS(SVG_NS, 'style');
  style.setAttribute('type', 'text/css');
  const trimmedMedia = media?.trim();
  if (trimmedMedia) {
    style.setAttribute('media', trimmedMedia);
  }
  const trimmedTitle = title?.trim();
  if (trimmedTitle) {
    style.setAttribute('title', trimmedTitle);
  }
  style.textContent = cssText;
  return style;
}

function ensureHeadElement(doc: Document): Element | null {
  const root = doc.documentElement;
  if (!root) return null;

  const firstChildElement = root.children[0];
  if (firstChildElement && firstChildElement.namespaceURI === XHTML_NS && firstChildElement.localName === 'head') {
    return firstChildElement;
  }

  const head = doc.createElementNS(XHTML_NS, 'head');
  root.insertBefore(head, root.firstChild);
  return head;
}

function injectPerDocumentCsp(doc: Document): void {
  const head = ensureHeadElement(doc);
  if (!head) return;

  const meta = doc.createElementNS(XHTML_NS, 'meta');
  meta.setAttribute('http-equiv', 'Content-Security-Policy');
  meta.setAttribute('content', STRICT_EPUB_CSP);

  head.insertBefore(meta, head.firstChild);
}

interface SanitizeDomOptions {
  readonly isSvg: boolean;
  readonly isHtml: boolean;
  readonly createdBlobUrls: string[];
  readonly externalStyleLinks?: Element[];
  readonly allowSvgDataUri?: boolean;
  readonly preserveInlineStyleMarkers?: ReadonlySet<string>;
  readonly recordedInlineStyleMarkers?: Set<string>;
  readonly inlineStyleCounter?: { value: number };
  readonly maxDepth?: number;
}

/**
 * Decodes, parses, DOM-sanitizes, and re-encodes a `data:image/svg+xml` URI exclusively for
 * `<img src="...">`. Returns `null` if decoding fails, XML parsing yields a `parsererror`,
 * or the root element is not `<svg>`.
 */
function sanitizeSvgDataUri(rawValue: string, createdBlobUrls: string[]): string | null {
  const match = SVG_DATA_URI_REGEX.exec(rawValue.trim());
  if (!match) {
    return null;
  }

  const rawParams = match[1] ?? '';
  const rawPayload = match[2] ?? '';
  const paramTokens = rawParams
    .split(';')
    .map((token) => token.trim().toLowerCase())
    .filter((token) => token.length > 0);
  const isBase64 = paramTokens.length > 0 && paramTokens[paramTokens.length - 1] === 'base64';

  let svgMarkup: string;
  try {
    if (isBase64) {
      const cleanedBase64 = rawPayload.replace(/[\t\n\f\r ]+/g, '');
      if (cleanedBase64.length === 0) {
        return null;
      }
      const binary = atob(cleanedBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      svgMarkup = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    } else {
      svgMarkup = decodeURIComponent(rawPayload);
    }
  } catch {
    return null;
  }

  if (svgMarkup.trim().length === 0) {
    return null;
  }

  let svgDoc: Document;
  try {
    svgDoc = new DOMParser().parseFromString(svgMarkup, 'image/svg+xml');
  } catch {
    return null;
  }

  const root = svgDoc.documentElement;
  if (!root || svgDoc.querySelector('parsererror') || root.localName.toLowerCase() !== 'svg') {
    return null;
  }

  try {
    sanitizeDomTree(svgDoc, {
      isSvg: true,
      isHtml: false,
      createdBlobUrls,
      allowSvgDataUri: false,
    });

    const serialized = new XMLSerializer().serializeToString(svgDoc);
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(serialized)}`;
  } catch (err) {
    if (err instanceof RangeError) {
      return null;
    }
    throw err;
  }
}

function sanitizeDomTree(doc: Document, options: SanitizeDomOptions): void {
  // Strip all comments and all XML processing instructions except safe CSS stylesheets
  // (<?xml-stylesheet type="text/css" href="..."?> with a safe URI).
  let topNode: ChildNode | null = doc.firstChild;
  while (topNode) {
    const next = topNode.nextSibling;
    if (topNode.nodeType === 7 /* PROCESSING_INSTRUCTION_NODE */) {
      if (!isSafeCssStylesheetPi(topNode)) {
        topNode.parentNode?.removeChild(topNode);
      }
    } else if (topNode.nodeType === 8 /* COMMENT_NODE */) {
      topNode.parentNode?.removeChild(topNode);
    }
    topNode = next;
  }

  const root = doc.documentElement;
  if (!root) return;

  const inlineStyleRules: string[] = [];
  const inlineStyleCounter = options.inlineStyleCounter ?? { value: 0 };
  const maxDepth = Math.max(1, options.maxDepth ?? MAX_SANITIZE_DOM_DEPTH);

  const stack: Array<{ element: Element; insideSvg: boolean; depth: number }> = [
    { element: root, insideSvg: options.isSvg, depth: 1 },
  ];

  while (stack.length > 0) {
    const { element, insideSvg, depth } = stack.pop()!;

    if (depth > maxDepth) {
      element.parentNode?.removeChild(element);
      continue;
    }

    const localName = element.localName.toLowerCase();
    const isNowInsideSvg = insideSvg || localName === 'svg';

    // Remove forbidden elements outright
    if (FORBIDDEN_ELEMENTS.has(localName)) {
      element.parentNode?.removeChild(element);
      continue;
    }

    // Remove <meta http-equiv="refresh"> and any pre-existing CSP meta tags
    if (localName === 'meta') {
      const httpEquiv = (element.getAttribute('http-equiv') ?? '').trim().toLowerCase();
      if (httpEquiv === 'refresh' || httpEquiv === 'content-security-policy') {
        element.parentNode?.removeChild(element);
        continue;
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
        continue;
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
        continue;
      }
    }

    // Rewrite <style> elements into blob: <link rel="stylesheet"> in document order,
    // except in non-spine SVG documents (which cannot load external blob: subresources inside <img>)
    if (localName === 'style') {
      const rawCss = element.textContent ?? '';
      const cleanedCss = sanitizeCss(rawCss);
      const media = element.getAttribute('media');
      const title = element.getAttribute('title');
      const parent = element.parentNode;

      if (cleanedCss.trim().length === 0) {
        parent?.removeChild(element);
        continue;
      }

      if (options.isSvg && !options.externalStyleLinks) {
        if (parent) {
          const inlineStyle = createInlineSvgStyle(doc, cleanedCss, media, title);
          parent.insertBefore(inlineStyle, element);
          parent.removeChild(element);
        }
        continue;
      }

      const blobUrl = createCssBlobUrl(cleanedCss, options.createdBlobUrls);
      const link = createStylesheetLink(doc, blobUrl, media, title);

      if (options.externalStyleLinks) {
        parent?.removeChild(element);
        options.externalStyleLinks.push(link);
      } else if (options.isHtml && insideSvg) {
        // In text/html, <link> inside <svg> breaks out of foreign content on re-parse
        parent?.removeChild(element);
        ensureHeadElement(doc)?.appendChild(link);
      } else if (parent) {
        parent.insertBefore(link, element);
        parent.removeChild(element);
      }
      continue;
    }

    // Sanitize attributes (snapshot first so removals never skip subsequent attributes)
    const attrs = Array.from(element.attributes);
    let removedLinkHref = false;
    let hasSafeLinkHref = false;
    let extractedInlineCss = '';
    for (const attr of attrs) {
      const attrNameLower = attr.name.toLowerCase();
      const attrLocalLower = attr.localName.toLowerCase();

      // Always preserve XML namespace declarations
      if (attrNameLower === 'xmlns' || attrNameLower.startsWith('xmlns:')) {
        continue;
      }

      // Strip all internal Katha attributes (data-katha-*) to prevent untrusted EPUB markup
      // from spoofing reader stylesheets, character controls, accessibility bindings, or inline style markers.
      // During HTML re-parse convergence passes, preserve only inline-style markers generated by earlier passes.
      if (
        attrLocalLower.startsWith(INTERNAL_KATHA_ATTR_PREFIX) ||
        attrNameLower.startsWith(INTERNAL_KATHA_ATTR_PREFIX)
      ) {
        if (
          attrLocalLower === INLINE_STYLE_MARKER_ATTR &&
          attrNameLower === INLINE_STYLE_MARKER_ATTR &&
          options.preserveInlineStyleMarkers?.has(attr.value)
        ) {
          continue;
        }
        element.removeAttributeNode(attr);
        continue;
      }

      // Strip all inline event handlers (on*), srcdoc, ping, and attributionsrc
      if (
        attrLocalLower.startsWith('on') ||
        attrLocalLower === 'srcdoc' ||
        attrLocalLower === 'ping' ||
        attrLocalLower === 'attributionsrc'
      ) {
        element.removeAttributeNode(attr);
        continue;
      }

      // Strip unsafe URI attributes (with sanitized SVG data URI support exclusively on <img src>,
      // and consent-gated http:/https:/mailto: external links exclusively on <a href>, <a xlink:href>, and <area href>)
      if (URI_ATTRIBUTES.has(attrNameLower) || URI_ATTRIBUTES.has(attrLocalLower)) {
        if (
          localName === 'img' &&
          attrLocalLower === 'src' &&
          options.allowSvgDataUri !== false &&
          SVG_DATA_URI_REGEX.test(attr.value.trim())
        ) {
          const sanitizedSvgUri = sanitizeSvgDataUri(attr.value, options.createdBlobUrls);
          if (sanitizedSvgUri !== null) {
            attr.value = sanitizedSvgUri;
          } else {
            element.removeAttributeNode(attr);
          }
          continue;
        }
        const isExternalAnchorAttr =
          (localName === 'a' && (attrLocalLower === 'href' || attrNameLower === 'xlink:href')) ||
          (localName === 'area' && attrLocalLower === 'href');
        if (isExternalAnchorAttr && parseAllowedExternalAnchorUri(attr.value) !== null) {
          continue;
        }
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

      // Sanitize SVG presentation attributes that accept CSS url() values
      if (SVG_URL_PRESENTATION_ATTRIBUTES.has(attrLocalLower)) {
        const cleaned = sanitizeCss(attr.value).trim();
        if (cleaned.length === 0) {
          element.removeAttributeNode(attr);
        } else {
          attr.value = cleaned;
        }
        continue;
      }

      // Extract sanitized inline style attributes into a generated blob: stylesheet
      if (attrLocalLower === 'style') {
        const cleaned = stripUnquotedBraces(sanitizeCss(attr.value)).trim();
        element.removeAttributeNode(attr);
        if (cleaned.length > 0) {
          extractedInlineCss = cleaned;
        }
      }
    }

    if (extractedInlineCss.length > 0) {
      const marker = `s${inlineStyleCounter.value++}`;
      element.setAttribute(INLINE_STYLE_MARKER_ATTR, marker);
      options.recordedInlineStyleMarkers?.add(marker);
      inlineStyleRules.push(
        `[${INLINE_STYLE_MARKER_ATTR}="${marker}"]:not(#__katha_s0):not(#__katha_s1) { ${extractedInlineCss} }`,
      );
    }

    // Remove <link> elements whose href is missing, empty, or was stripped
    if (localName === 'link' && (removedLinkHref || !hasSafeLinkHref)) {
      element.parentNode?.removeChild(element);
      continue;
    }

    // Strip any processing instructions and comments nested inside elements
    if (element.childNodes) {
      for (const node of Array.from(element.childNodes)) {
        if (
          node.nodeType === 7 /* PROCESSING_INSTRUCTION_NODE */ ||
          node.nodeType === 8 /* COMMENT_NODE */
        ) {
          element.removeChild(node);
        }
      }
    }

    // Enforce maximum DOM depth: strip element children beyond maxDepth so output trees stay bounded
    const children = Array.from(element.children);
    if (depth >= maxDepth) {
      for (const child of children) {
        element.removeChild(child);
      }
      continue;
    }

    // Push children in reverse order so the stack traverses in exact pre-order document order
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push({ element: children[i]!, insideSvg: isNowInsideSvg, depth: depth + 1 });
    }
  }

  if (options.externalStyleLinks) {
    if (inlineStyleRules.length > 0) {
      const inlineBlobUrl = createCssBlobUrl(inlineStyleRules.join('\n'), options.createdBlobUrls);
      options.externalStyleLinks.push(createStylesheetLink(doc, inlineBlobUrl));
    }
    return;
  }

  if (options.isSvg) {
    if (inlineStyleRules.length > 0) {
      root.appendChild(createInlineSvgStyle(doc, inlineStyleRules.join('\n')));
    }
    return;
  }

  if (inlineStyleRules.length > 0) {
    const inlineBlobUrl = createCssBlobUrl(inlineStyleRules.join('\n'), options.createdBlobUrls);
    ensureHeadElement(doc)?.appendChild(createStylesheetLink(doc, inlineBlobUrl));
  }
}

const NUMERIC_SVG_LENGTH_REGEX = /^\s*(\d+(?:\.\d+)?)\s*(?:px)?\s*$/i;

function parsePositiveSvgLength(raw: string | null): number | null {
  if (!raw) return null;
  const match = NUMERIC_SVG_LENGTH_REGEX.exec(raw);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function extractSvgViewport(svgRoot: Element): { width: string; height: string } | null {
  const rawViewBox = svgRoot.getAttribute('viewBox') ?? svgRoot.getAttribute('viewbox');
  if (rawViewBox) {
    const parts = rawViewBox.trim().split(/[\s,]+/).filter((part) => part.length > 0);
    if (parts.length === 4) {
      const minX = Number(parts[0]);
      const minY = Number(parts[1]);
      const width = Number(parts[2]);
      const height = Number(parts[3]);
      if (
        Number.isFinite(minX) &&
        Number.isFinite(minY) &&
        Number.isFinite(width) &&
        width > 0 &&
        Number.isFinite(height) &&
        height > 0
      ) {
        return { width: String(width), height: String(height) };
      }
    }
  }

  const width = parsePositiveSvgLength(svgRoot.getAttribute('width'));
  const height = parsePositiveSvgLength(svgRoot.getAttribute('height'));
  if (width !== null && height !== null) {
    return { width: String(width), height: String(height) };
  }

  return null;
}

function wrapDocumentRootInXhtml(
  doc: Document,
  options: {
    readonly isSvg: boolean;
    readonly styleLinks: readonly Element[];
    readonly createdBlobUrls: string[];
  },
): void {
  const root = doc.documentElement;
  if (!root) return;

  // Remove any non-HTML DocumentType (e.g., <!DOCTYPE svg ...>) before switching root to <html>
  let topNode: ChildNode | null = doc.firstChild;
  while (topNode) {
    const next = topNode.nextSibling;
    if (topNode.nodeType === 10 /* DOCUMENT_TYPE_NODE */) {
      topNode.parentNode?.removeChild(topNode);
    }
    topNode = next;
  }

  const html = doc.createElementNS(XHTML_NS, 'html');
  const head = doc.createElementNS(XHTML_NS, 'head');
  const body = doc.createElementNS(XHTML_NS, 'body');

  const meta = doc.createElementNS(XHTML_NS, 'meta');
  meta.setAttribute('http-equiv', 'Content-Security-Policy');
  meta.setAttribute('content', STRICT_EPUB_CSP);
  head.appendChild(meta);

  if (options.isSvg) {
    const viewport = extractSvgViewport(root);
    if (viewport) {
      const viewportMeta = doc.createElementNS(XHTML_NS, 'meta');
      viewportMeta.setAttribute('name', 'viewport');
      viewportMeta.setAttribute('content', `width=${viewport.width}, height=${viewport.height}`);
      head.appendChild(viewportMeta);
    }

    const resetBlobUrl = createCssBlobUrl(SVG_SPINE_WRAPPER_RESET_CSS, options.createdBlobUrls);
    head.appendChild(createStylesheetLink(doc, resetBlobUrl));
  }

  for (const link of options.styleLinks) {
    head.appendChild(link);
  }

  html.appendChild(head);
  html.appendChild(body);

  doc.replaceChild(html, root);
  body.appendChild(root);
}

export interface SanitizedMarkupResult {
  content: string;
  mediaType: string;
  createdBlobUrls: string[];
}

export interface SanitizeMarkupOptions {
  /** Wrap standalone `image/svg+xml` spine items inside an XHTML document with `<head>` CSP. */
  readonly wrapSvgInXhtml?: boolean;
}

const MAX_HTML_SANITIZE_PASSES = 3;

function collectActiveLinkHrefs(doc: Document): Set<string> {
  const hrefs = new Set<string>();
  const root = doc.documentElement;
  if (!root) return hrefs;

  const stack: Element[] = [root];
  while (stack.length > 0) {
    const element = stack.pop()!;
    if (element.localName.toLowerCase() === 'link') {
      const href = element.getAttribute('href');
      if (href) {
        hrefs.add(href);
      }
    }
    const children = element.children;
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push(children[i]!);
    }
  }

  return hrefs;
}

function sanitizeHtmlDocument(
  parser: DOMParser,
  markup: string,
  createdBlobUrls: string[],
): SanitizedMarkupResult {
  const allPassBlobUrls: string[] = [];
  const generatedInlineStyleMarkers = new Set<string>();
  const inlineStyleCounter = { value: 0 };
  let currentMarkup = markup;
  let previousSerialized: string | null = null;

  try {
    for (let pass = 0; pass < MAX_HTML_SANITIZE_PASSES; pass++) {
      const doc = parser.parseFromString(currentMarkup, 'text/html');
      if (!doc.documentElement) {
        break;
      }

      const passBlobUrls: string[] = [];
      sanitizeDomTree(doc, {
        isSvg: false,
        isHtml: true,
        createdBlobUrls: passBlobUrls,
        ...(pass > 0 ? { preserveInlineStyleMarkers: new Set(generatedInlineStyleMarkers) } : {}),
        recordedInlineStyleMarkers: generatedInlineStyleMarkers,
        inlineStyleCounter,
      });
      allPassBlobUrls.push(...passBlobUrls);
      injectPerDocumentCsp(doc);

      const serialized = `<!doctype html>\n${doc.documentElement.outerHTML}`;
      if (previousSerialized !== null && serialized === previousSerialized) {
        const activeHrefs = collectActiveLinkHrefs(doc);
        for (const url of allPassBlobUrls) {
          if (activeHrefs.has(url)) {
            createdBlobUrls.push(url);
          } else {
            revokeObjectUrlSafely(url);
          }
        }
        return {
          content: serialized,
          mediaType: 'text/html',
          createdBlobUrls,
        };
      }

      previousSerialized = serialized;
      currentMarkup = serialized;
    }
  } catch (err) {
    for (const url of allPassBlobUrls) {
      revokeObjectUrlSafely(url);
    }
    throw err;
  }

  for (const url of allPassBlobUrls) {
    revokeObjectUrlSafely(url);
  }
  return {
    content: createMinimalXhtmlFallback(),
    mediaType: 'application/xhtml+xml',
    createdBlobUrls,
  };
}

function isXhtmlHtmlRoot(root: Element | null): boolean {
  return root !== null && root.namespaceURI === XHTML_NS && root.localName === 'html';
}

/**
 * Parses, sanitizes via DOM APIs (Layer 2), rewrites inline styles into blob: stylesheets,
 * injects strict per-document CSP (Layer 3), and re-serializes an XHTML, HTML, XML, or SVG document string.
 */
export function sanitizeMarkupDocument(
  markup: string,
  mediaType: string,
  options?: SanitizeMarkupOptions,
): SanitizedMarkupResult {
  const normalizedType = mediaType.split(';')[0]?.trim().toLowerCase() || 'application/xhtml+xml';
  const parser = new DOMParser();
  const createdBlobUrls: string[] = [];
  const wrappedRootMaxDepth = Math.max(1, MAX_SANITIZE_DOM_DEPTH - 2);

  try {
    if (normalizedType === 'image/svg+xml') {
      const doc = parser.parseFromString(markup, 'image/svg+xml');
      if (doc.querySelector('parsererror') || !doc.documentElement) {
        return {
          content: createMinimalXhtmlFallback(),
          mediaType: 'application/xhtml+xml',
          createdBlobUrls,
        };
      }

      if (options?.wrapSvgInXhtml) {
        const styleLinks: Element[] = [];
        sanitizeDomTree(doc, {
          isSvg: true,
          isHtml: false,
          createdBlobUrls,
          externalStyleLinks: styleLinks,
          maxDepth: wrappedRootMaxDepth,
        });
        wrapDocumentRootInXhtml(doc, { isSvg: true, styleLinks, createdBlobUrls });
        return {
          content: new XMLSerializer().serializeToString(doc),
          mediaType: 'application/xhtml+xml',
          createdBlobUrls,
        };
      }

      sanitizeDomTree(doc, { isSvg: true, isHtml: false, createdBlobUrls });
      return {
        content: new XMLSerializer().serializeToString(doc),
        mediaType: 'image/svg+xml',
        createdBlobUrls,
      };
    }

    if (normalizedType === 'text/html') {
      return sanitizeHtmlDocument(parser, markup, createdBlobUrls);
    }

    if (normalizedType === 'application/xhtml+xml') {
      const xmlDoc = parser.parseFromString(markup, 'application/xhtml+xml');
      const parserError = xmlDoc.querySelector('parsererror');
      if (parserError || !xmlDoc.documentElement) {
        const detail = (parserError?.textContent ?? '').trim();
        throw new MalformedXhtmlError(detail);
      }
      if (!xmlDoc.documentElement.namespaceURI) {
        return sanitizeHtmlDocument(parser, markup, createdBlobUrls);
      }

      if (!isXhtmlHtmlRoot(xmlDoc.documentElement)) {
        const rootIsSvg = xmlDoc.documentElement.localName.toLowerCase() === 'svg';
        const styleLinks: Element[] = [];
        sanitizeDomTree(xmlDoc, {
          isSvg: rootIsSvg,
          isHtml: false,
          createdBlobUrls,
          externalStyleLinks: styleLinks,
          maxDepth: wrappedRootMaxDepth,
        });
        wrapDocumentRootInXhtml(xmlDoc, { isSvg: rootIsSvg, styleLinks, createdBlobUrls });
        return {
          content: new XMLSerializer().serializeToString(xmlDoc),
          mediaType: 'application/xhtml+xml',
          createdBlobUrls,
        };
      }

      sanitizeDomTree(xmlDoc, { isSvg: false, isHtml: false, createdBlobUrls });
      injectPerDocumentCsp(xmlDoc);
      return {
        content: new XMLSerializer().serializeToString(xmlDoc),
        mediaType: 'application/xhtml+xml',
        createdBlobUrls,
      };
    }

    // All other XML-family MIME types (application/xml, text/xml, application/mathml+xml, *+xml):
    // parse as XML, sanitize via DOM, coerce non-HTML roots into an XHTML wrapper with <head> CSP.
    const xmlDoc = parser.parseFromString(markup, 'application/xml');
    if (xmlDoc.querySelector('parsererror') || !xmlDoc.documentElement) {
      return {
        content: createMinimalXhtmlFallback(),
        mediaType: 'application/xhtml+xml',
        createdBlobUrls,
      };
    }

    if (isXhtmlHtmlRoot(xmlDoc.documentElement)) {
      sanitizeDomTree(xmlDoc, { isSvg: false, isHtml: false, createdBlobUrls });
      injectPerDocumentCsp(xmlDoc);
    } else {
      const rootIsSvg = xmlDoc.documentElement.localName.toLowerCase() === 'svg';
      const styleLinks: Element[] = [];
      sanitizeDomTree(xmlDoc, {
        isSvg: rootIsSvg,
        isHtml: false,
        createdBlobUrls,
        externalStyleLinks: styleLinks,
        maxDepth: wrappedRootMaxDepth,
      });
      wrapDocumentRootInXhtml(xmlDoc, { isSvg: rootIsSvg, styleLinks, createdBlobUrls });
    }

    return {
      content: new XMLSerializer().serializeToString(xmlDoc),
      mediaType: 'application/xhtml+xml',
      createdBlobUrls,
    };
  } catch (err) {
    if (err instanceof RangeError) {
      for (const url of createdBlobUrls) {
        revokeObjectUrlSafely(url);
      }
      return {
        content: createMinimalXhtmlFallback(),
        mediaType: 'application/xhtml+xml',
        createdBlobUrls: [],
      };
    }
    throw err;
  }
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
  readonly isTopLevel?: boolean;
}

export interface SecurityTransformOptions {
  /** Set of EPUB spine section hrefs (matching foliate-js `detail.name`). */
  readonly spineHrefs?: ReadonlySet<string>;
}

export interface SecurityTransformHandle {
  /** Revokes all synthetic blob: stylesheet URLs created during document sanitization. */
  revokeBlobUrls(): void;
}

/**
 * Attaches Layer 2 (DOM/CSS sanitization) and Layer 3 (per-document CSP injection)
 * listeners to a foliate-js book's `transformTarget` before any chapters or resources load.
 * Enforces a fail-closed MIME allowlist and wraps standalone SVG spine chapters in XHTML.
 * Returns a handle whose `revokeBlobUrls()` revokes all synthetic stylesheet blob: URLs.
 */
export function attachSecurityTransforms(
  transformTarget: EventTarget,
  options?: SecurityTransformOptions,
): SecurityTransformHandle {
  const spineHrefs = options?.spineHrefs;
  const trackedBlobUrls = new Set<string>();
  let revoked = false;

  const revokeUrlSafely = revokeObjectUrlSafely;

  // Block script and XSLT manifest items from ever being loaded as blob: URLs
  transformTarget.addEventListener('load', (event) => {
    const detail = (event as CustomEvent<TransformLoadDetail>).detail;
    if (!detail) return;
    const loadMime = (detail.type ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
    if (detail.isScript || (loadMime && (JS_MIME_REGEX.test(loadMime) || XSL_MIME_TYPES.has(loadMime)))) {
      detail.allow = false;
    }
  });

  // Fail-closed MIME routing: sanitize HTML/XML/SVG/CSS, allow safe binary media/fonts/rasters,
  // and coerce unknown or active MIME types to empty text/plain.
  transformTarget.addEventListener('data', (event) => {
    const detail = (event as CustomEvent<TransformDataDetail>).detail;
    if (!detail) return;

    const itemName = detail.name;
    const isSpineItem = typeof itemName === 'string' && spineHrefs !== undefined && spineHrefs.has(itemName);
    const isTopLevel = detail.isTopLevel === true;
    const originalDataPromise = Promise.resolve(detail.data);
    const originalTypePromise = Promise.resolve(detail.type);

    const transformedPromise = Promise.all([originalDataPromise, originalTypePromise]).then(
      async ([rawData, rawType]) => {
        const mime = (rawType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';

        if (!mime || JS_MIME_REGEX.test(mime) || XSL_MIME_TYPES.has(mime)) {
          return { data: '', type: 'text/plain' };
        }

        if (mime === 'text/css') {
          const text = typeof rawData === 'string' ? rawData : await rawData.text();
          return { data: sanitizeCss(text), type: 'text/css' };
        }

        if (mime === 'text/html' || isXmlFamilyMime(mime)) {
          const text = typeof rawData === 'string' ? rawData : await rawData.text();
          const sanitized = sanitizeMarkupDocument(text, mime, {
            wrapSvgInXhtml: mime === 'image/svg+xml' && (isSpineItem || isTopLevel),
          });
          for (const url of sanitized.createdBlobUrls) {
            if (revoked) {
              revokeUrlSafely(url);
            } else {
              trackedBlobUrls.add(url);
            }
          }
          return { data: sanitized.content, type: sanitized.mediaType };
        }

        if (SAFE_PASSTHROUGH_MIME_TYPES.has(mime)) {
          if (SAFE_RASTER_IMAGE_MIME_TYPES.has(mime) && (isSpineItem || isTopLevel)) {
            const wrapped = wrapRasterImageInXhtml(rawData, mime);
            for (const url of wrapped.createdBlobUrls) {
              if (revoked) {
                revokeUrlSafely(url);
              } else {
                trackedBlobUrls.add(url);
              }
            }
            return { data: wrapped.content, type: wrapped.mediaType };
          }
          return { data: rawData, type: mime };
        }

        // Fail-closed: block unknown or unallowlisted MIME types
        return { data: '', type: 'text/plain' };
      },
    );

    detail.data = transformedPromise.then((res) => res.data);
    detail.type = transformedPromise.then((res) => res.type);
  });

  return {
    revokeBlobUrls(): void {
      revoked = true;
      for (const url of trackedBlobUrls) {
        revokeUrlSafely(url);
      }
      trackedBlobUrls.clear();
    },
  };
}
