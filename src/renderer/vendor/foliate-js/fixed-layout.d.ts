export function parseViewport(str: string | null | undefined): Record<string, string> | undefined;
export function getViewport(
  doc: Document,
  viewport?: string | { width?: number | string; height?: number | string },
): { width?: number | string; height?: number | string };

export class FixedLayout extends HTMLElement {
  open(book: unknown): void;
  goTo(target: { index: number; anchor?: unknown }): Promise<unknown>;
  next(): Promise<void>;
  prev(): Promise<void>;
  setFrameTitle(title: string): void;
  getContents(): Array<{ index: number; doc: Document; overlayer?: unknown }>;
  destroy(): void;
}
