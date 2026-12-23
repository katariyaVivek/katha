export const isCFI: RegExp;

export function joinIndir(...cfis: string[]): string;

export function fromRange(
  range: Range,
  filter?: (node: Node) => number,
): string;

export function toRange(
  doc: Document,
  parts: unknown,
  filter?: (node: Node) => number,
): Range;

export function parse(cfi: string): unknown;
