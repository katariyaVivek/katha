export interface FoliateLoader {
  loadText: (name: string) => Promise<string | null>;
  loadBlob: (name: string, type?: string) => Promise<Blob | null>;
  getSize: (name: string) => number;
  sha1?: (data: Uint8Array) => Promise<Uint8Array>;
}

export type FoliateTextDirection = 'ltr' | 'rtl' | 'auto';

export interface FoliateContributor {
  name?: string | Record<string, string>;
  dir?: FoliateTextDirection;
  role?: string | string[];
}

export interface FoliateMetadata {
  title?: string | Record<string, string>;
  titleDir?: FoliateTextDirection;
  author?: string | FoliateContributor | Array<string | FoliateContributor>;
  language?: string | string[];
  identifier?: string;
}

export interface FoliateSectionRendition {
  readonly layout?: string;
  readonly orientation?: string;
  readonly flow?: string;
  readonly spread?: string;
  readonly viewport?: string;
}

export interface FoliateSection {
  readonly id: string;
  readonly linear?: string;
  readonly cfi?: string;
  readonly size?: number;
  readonly pageSpread?: 'left' | 'right' | 'center';
  readonly renditionOverrides?: {
    readonly layout?: 'pre-paginated' | 'reflowable';
    readonly spread?: 'none' | 'landscape' | 'portrait' | 'both' | 'auto';
    readonly flow?: 'paginated' | 'scrolled-doc' | 'scrolled-continuous' | 'auto';
  };
  readonly rendition?: FoliateSectionRendition;
  readonly alignXCenter?: boolean;
  load: () => Promise<string | null>;
  unload: () => void;
  createDocument: () => Promise<Document>;
  resolveHref?: (href: string) => string;
}

export interface FoliateTocItem {
  label?: string;
  href?: string | null;
  subitems?: FoliateTocItem[] | null;
}

export interface FoliateNavResult {
  toc: FoliateTocItem[] | null;
  pageList: FoliateTocItem[] | null;
  landmarks: FoliateTocItem[] | null;
  others: Array<{ label: string; type: string[]; list: FoliateTocItem[] | null }>;
}

export function parseNav(doc: Document, resolve?: (href: string) => string): FoliateNavResult;

export class EPUB {
  constructor(loader: FoliateLoader);
  init(): Promise<EPUB>;
  destroy(): void;
  transformTarget: EventTarget;
  sections: FoliateSection[];
  metadata: FoliateMetadata;
  toc?: FoliateTocItem[];
  pageList?: FoliateTocItem[] | null;
  rendition?: { layout?: string; orientation?: string; flow?: string; spread?: string; viewport?: string };
  dir?: string;
  splitTOCHref?: (href: string) => [string, string | null];
  getTOCFragment?: (doc: Document, id: string) => Element | null;
  resolveCFI?: (cfi: string) => { index: number; anchor: (doc: Document) => Element | Range | null } | null;
  resolveHref?: (href: string) => { index: number; anchor: (doc: Document) => Element | Range } | null;
  isExternal?: (uri: string) => boolean;
}
