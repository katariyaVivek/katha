export interface FoliateLoader {
  loadText: (name: string) => Promise<string | null>;
  loadBlob: (name: string, type?: string) => Promise<Blob | null>;
  getSize: (name: string) => number;
  sha1?: (data: Uint8Array) => Promise<Uint8Array>;
  maxControlXmlBytes?: number;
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
  readonly mediaOverlay?: { readonly id?: string; readonly href: string; readonly mediaType?: string } | null;
  load: () => Promise<string | null>;
  unload: () => void;
  createDocument: () => Promise<Document>;
  resolveHref?: (href: string) => string;
}

export interface FoliateMediaOverlayItem {
  readonly text: string;
  readonly begin?: number;
  readonly end?: number;
  readonly audio?: null;
}

export interface FoliateMediaOverlayTTSSession {
  pause?(): void;
  resume?(): void;
  stop?(): void;
  setRate?(rate: number): void;
}

export interface FoliateMediaOverlayTTSContext {
  readonly rate: number;
  readonly paused: boolean;
  readonly onEnd: () => void;
  readonly onError: (error: unknown) => void;
}

export type FoliateMediaOverlayTTSHandler = (
  item: FoliateMediaOverlayItem,
  context: FoliateMediaOverlayTTSContext,
) =>
  | FoliateMediaOverlayTTSSession
  | null
  | undefined
  | Promise<FoliateMediaOverlayTTSSession | null | undefined>;

export interface FoliateMediaOverlay extends EventTarget {
  start(
    sectionIndex: number,
    filter?: (item: FoliateMediaOverlayItem, index: number, items: FoliateMediaOverlayItem[]) => boolean,
  ): Promise<void>;
  pause(): void;
  resume(): void;
  stop(): void;
  prev(): void;
  next(): void;
  setVolume(volume: number): void;
  setRate(rate: number): void;
  setTTSHandler?(handler: FoliateMediaOverlayTTSHandler | null): void;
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

export interface FoliateNavLimits {
  readonly maxNodes?: number;
  readonly maxDepth?: number;
}

export const SMIL_LIMITS: {
  readonly maxNodes: number;
  readonly maxDepth: number;
};

export interface FoliateNcxResult {
  toc: FoliateTocItem[] | null;
  pageList: FoliateTocItem[] | null;
  others: Array<{ label: string; list: FoliateTocItem[] }>;
}

export function parseNav(
  doc: Document,
  resolve?: (href: string) => string,
  limits?: FoliateNavLimits,
): FoliateNavResult;

export function parseNCX(
  doc: Document,
  resolve?: (href: string) => string,
  limits?: FoliateNavLimits,
): FoliateNcxResult;

export interface FoliateManifestItem {
  id?: string;
  href: string;
  mediaType: string;
  properties?: string[];
  fallback?: string;
  mediaOverlay?: string;
}

export interface FoliateLoaderResources {
  manifest: FoliateManifestItem[];
  getItemByHref?: (href: string) => FoliateManifestItem | undefined;
  resolveFallback?: (
    item: FoliateManifestItem,
    isSupported: (candidate: FoliateManifestItem) => boolean,
  ) => FoliateManifestItem | null | undefined;
}

export interface FoliateResourceLoaderOptions {
  loadText: (name: string) => Promise<string | null>;
  loadBlob: (name: string, type?: string) => Promise<Blob | null>;
  resources: FoliateLoaderResources;
}

export class Loader {
  eventTarget: EventTarget;
  loadText: (name: string) => Promise<string | null>;
  loadBlob: (name: string, type?: string) => Promise<Blob | null>;
  resources: FoliateLoaderResources;
  manifest: FoliateManifestItem[];
  assets: FoliateManifestItem[];
  constructor(options: FoliateResourceLoaderOptions);
  createURL(
    href: string,
    data: BlobPart | Promise<BlobPart | null> | null,
    type: string,
    parent?: string,
  ): Promise<string>;
  ref(href: string, parent?: string): string | undefined;
  unref(href: string): void;
  loadItem(item: FoliateManifestItem | null | undefined, parents?: string[]): Promise<string | null>;
  loadHref(href: string, base: string, parents?: string[]): Promise<string | null>;
  loadReplaced(item: FoliateManifestItem, parents?: string[]): Promise<string | null>;
  replaceCSS(str: string, href: string, parents?: string[]): Promise<string>;
  replaceString(str: string, href: string, parents?: string[]): Promise<string>;
  unloadItem(item: FoliateManifestItem | null | undefined): void;
  destroy(): void;
}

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
  media?: { activeClass?: string; playbackActiveClass?: string; duration?: string };
  dir?: string;
  getMediaOverlay?: () => FoliateMediaOverlay;
  splitTOCHref?: (href: string) => [string, string | null];
  getTOCFragment?: (doc: Document, id: string) => Element | null;
  resolveCFI?: (cfi: string) => { index: number; anchor: (doc: Document) => Element | Range | null } | null;
  resolveHref?: (href: string) => { index: number; anchor: (doc: Document) => Element | Range } | null;
  isExternal?: (uri: string) => boolean;
}
