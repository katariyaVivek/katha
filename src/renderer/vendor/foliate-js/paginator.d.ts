export interface PaginatorScrollOptions {
  readonly delta?: number;
  readonly page?: number;
  readonly edge?: 'start' | 'end' | null;
  readonly instant?: boolean;
}

export class Paginator extends HTMLElement {
  readonly atStart?: boolean;
  readonly atEnd?: boolean;
  open(book: unknown): void;
  goTo(target: { index: number; anchor?: unknown }): Promise<unknown>;
  next(): Promise<void>;
  prev(): Promise<void>;
  scrollContent(options?: PaginatorScrollOptions): boolean;
  setStyles(styles: string | [string, string]): void;
  setFrameTitle(title: string): void;
  getContents(): Array<{ index: number; doc: Document; overlayer?: unknown }>;
  destroy(): void;
}
