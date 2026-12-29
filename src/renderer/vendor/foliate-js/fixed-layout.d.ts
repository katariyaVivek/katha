export function parseViewport(str: string | null | undefined): Record<string, string> | undefined;
export function getViewport(
  doc: Document,
  viewport?: string | { width?: number | string; height?: number | string },
): { width?: number | string; height?: number | string };

export class FixedLayout extends HTMLElement {
  readonly index: number;
  open(book: unknown): void;
  goToSpread(index: number, side?: 'left' | 'right' | 'center', reason?: string): Promise<void>;
  goTo(target: { index: number; anchor?: unknown }): Promise<unknown>;
  next(): Promise<void>;
  prev(): Promise<void>;
  setFrameTitle(title: string): void;
  canStepWithinSpread?(dir: number): boolean;
  getCurrentSpreadSectionRange?(): { readonly firstIndex: number; readonly lastIndex: number } | null;
  scrollRangeIntoView?(sectionIndex: number, range: Range, options?: { readonly instant?: boolean }): boolean;
  getContents(): Array<{ index: number; doc: Document; overlayer?: unknown }>;
  destroy(): void;
}
