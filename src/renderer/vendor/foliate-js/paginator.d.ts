export interface PaginatorScrollOptions {
  readonly delta?: number;
  readonly page?: number;
  readonly edge?: 'start' | 'end' | null;
  readonly instant?: boolean;
}

export class Paginator extends HTMLElement {
  readonly atStart?: boolean;
  readonly atEnd?: boolean;
  readonly page?: number;
  readonly pages?: number;
  readonly scrolled?: boolean;
  readonly size?: number;
  readonly start?: number;
  readonly end?: number;
  readonly viewSize?: number;
  open(book: unknown): void;
  render(): void;
  goTo(target: { index: number; anchor?: unknown }): Promise<unknown>;
  next(): Promise<void>;
  prev(): Promise<void>;
  scrollContent(options?: PaginatorScrollOptions): boolean;
  scrollRangeIntoView?(range: Range, options?: { readonly instant?: boolean }): Promise<boolean>;
  setStyles(styles: string | [string, string]): void;
  setFrameTitle(title: string): void;
  getContents(): Array<{ index: number; doc: Document; overlayer?: unknown }>;
  destroy(): void;
}
