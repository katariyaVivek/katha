/**
 * Shared non-content and active element tag names excluded from chapter text
 * extraction, in-book search indexing, and character offset calculations.
 *
 * Covers non-content structural tags (`head`, `title`, `style`, `noscript`,
 * `template`) and forbidden text-bearing active elements stripped by
 * `src/renderer/sanitizer.ts` so raw `section.createDocument()` walks stay
 * aligned with sanitized rendered chapter DOMs.
 */
export const NON_CONTENT_TAG_NAMES: ReadonlySet<string> = new Set([
  'head',
  'title',
  'script',
  'style',
  'noscript',
  'template',
  'iframe',
  'object',
  'embed',
  'applet',
  'noembed',
  'noframes',
  'frame',
  'frameset',
  'base',
  'foreignobject',
  'xmp',
  'plaintext',
]);

const NODE_TYPE_ELEMENT = 1;

/**
 * Returns a node's element tag name in lowercase using case-insensitive
 * `localName`, `tagName`, or `nodeName` fallback.
 */
export function getTagNameLower(node: Node): string {
  const el = node as { localName?: unknown; tagName?: unknown; nodeName?: unknown };
  if (typeof el.localName === 'string' && el.localName.length > 0) {
    return el.localName.toLowerCase();
  }
  if (typeof el.tagName === 'string' && el.tagName.length > 0) {
    return el.tagName.toLowerCase();
  }
  if (typeof el.nodeName === 'string' && el.nodeName.length > 0) {
    return el.nodeName.toLowerCase();
  }
  return '';
}

/**
 * Returns true if `node` is an `ELEMENT_NODE` whose tag name is in
 * `NON_CONTENT_TAG_NAMES`.
 */
export function isNonContentElement(node: Node): boolean {
  return node.nodeType === NODE_TYPE_ELEMENT && NON_CONTENT_TAG_NAMES.has(getTagNameLower(node));
}
