import { isSceneIllustrationMimeType, matchesIllustrationMagicBytes } from '../ai/image-types';
import { buildRelationshipMap, type RelationshipMap } from '../analysis/relationship-map';
import type { StoryTimeline } from '../analysis/timeline';
import type { CharacterRelation } from '../analysis/types';
import {
  buildWhosWhoFamilyTreeFromCharacters,
  sortWhosWhoCharacters,
  type CharacterAppearanceLocation,
  type WhosWhoCharacter,
  type WhosWhoCharacterRelation,
  type WhosWhoFamilyLink,
  type WhosWhoFamilyTree,
  type WhosWhoSortOrder,
} from '../analysis/whos-who';
import type { StoredSceneIllustration } from '../storage';

export type AppearanceKind = 'first' | 'last';
export type WhosWhoViewTab = 'list' | 'map' | 'family' | 'timeline';
export const DEFAULT_MAP_NODE_LIMIT = 15;

const SVG_NS = 'http://www.w3.org/2000/svg';
const XHTML_NS = 'http://www.w3.org/1999/xhtml';

export type WhosWhoAiFallbackReason = 'none' | 'offline' | 'bad_key' | 'rate_limit' | 'error';

export interface WhosWhoAiStatusState {
  readonly enabled: boolean;
  readonly requestCount: number;
  readonly fallback?: WhosWhoAiFallbackReason;
  readonly hasEarlierAiNotes?: boolean;
}

export interface WhosWhoPanelCallbacks {
  readonly onSelectAppearance: (
    character: WhosWhoCharacter,
    kind: AppearanceKind,
    location: CharacterAppearanceLocation,
  ) => void;
  readonly onSelectRelation?: (
    character: WhosWhoCharacter,
    relation: WhosWhoCharacterRelation,
  ) => void;
  readonly onSelectIllustration?: (illustration: StoredSceneIllustration) => void;
  readonly onRemoveIllustration?: (illustration: StoredSceneIllustration) => void;
  readonly onCorrectAiDescription?: (character: WhosWhoCharacter, nextDescription: string) => void;
  readonly onRemoveAiDescription?: (character: WhosWhoCharacter) => void;
  readonly onRenameAiCharacter?: (character: WhosWhoCharacter, nextName: string) => void;
  readonly onRemoveAiCharacter?: (character: WhosWhoCharacter) => void;
  readonly onUndoAiMerge?: (character: WhosWhoCharacter) => void;
  readonly onEditAiRelation?: (
    character: WhosWhoCharacter,
    relation: WhosWhoCharacterRelation,
    nextLabel: string,
  ) => void;
  readonly onRemoveAiRelation?: (character: WhosWhoCharacter, relation: WhosWhoCharacterRelation) => void;
  readonly onEditAiFamilyLink?: (link: WhosWhoFamilyLink, nextLabel: string) => void;
  readonly onRemoveAiFamilyLink?: (link: WhosWhoFamilyLink) => void;
  readonly onSelectPassage?: (
    description: string,
    location: CharacterAppearanceLocation,
    characterId?: string | null,
  ) => void;
  readonly onActiveCharacterChange?: (characterId: string | null) => void;
}

export interface WhosWhoPanel {
  readonly root: HTMLElement;
  readonly heading: HTMLHeadingElement;
  readonly count: HTMLParagraphElement;
  readonly loadingState: HTMLParagraphElement;
  readonly emptyState: HTMLParagraphElement;
  readonly list: HTMLOListElement;
  readonly sortSelect?: HTMLSelectElement;
  readonly mapSvg: SVGSVGElement;
  readonly mapList: HTMLOListElement;
  readonly mapShowAllButton?: HTMLButtonElement;
  readonly familySvg: SVGSVGElement;
  readonly familyList: HTMLOListElement;
  readonly timelineList: HTMLOListElement;
  readonly illustrationsList?: HTMLOListElement;
  getActiveTab(): WhosWhoViewTab;
  setActiveTab(tab: WhosWhoViewTab, options?: { readonly focusTab?: boolean }): void;
  getSortOrder?(): WhosWhoSortOrder;
  setSortOrder?(order: WhosWhoSortOrder): void;
  setHidden(hidden: boolean): void;
  setLoading(loading: boolean): void;
  setAiStatus?(state: WhosWhoAiStatusState): void;
  setPoliteAnnouncementsSuppressed?(suppressed: boolean): void;
  setCharacters(
    characters: readonly WhosWhoCharacter[],
    activeCharacterId?: string | null,
    options?: { readonly deferFamilyTree?: boolean },
  ): void;
  setIllustrations?(illustrations: readonly StoredSceneIllustration[]): void;
  setFamilyTree?(tree: WhosWhoFamilyTree): void;
  setTimeline?(timeline: StoryTimeline): void;
  setActiveCharacter(characterId: string | null): void;
  isEditing(): boolean;
  cancelEditing(options?: { readonly restoreFocus?: boolean }): boolean;
  focusHeading(): void;
  focusCharacter(characterId: string): boolean;
  focusIllustration?(illustrationId?: string): boolean;
  clear(): void;
  containsTarget(target: EventTarget | null): boolean;
}

function createAiBadge(
  srContext: string,
  options?: { readonly decorative?: boolean },
): HTMLSpanElement {
  const badge = document.createElement('span');
  badge.className = 'ai-badge';
  badge.dataset.aiOrigin = 'true';

  if (options?.decorative) {
    badge.setAttribute('aria-hidden', 'true');
    badge.textContent = 'AI';
    return badge;
  }

  const visible = document.createElement('span');
  visible.setAttribute('aria-hidden', 'true');
  visible.textContent = 'AI';

  const sr = document.createElement('span');
  sr.className = 'sr-only';
  sr.textContent = `AI-generated ${srContext}`;

  badge.append(visible, sr);
  return badge;
}


/**
 * The offline summary opens with "Also called X." The card already lists every
 * alias under "Other names", so the card drops that sentence instead of saying
 * the same names twice. AI and reader-written descriptions are left as they are.
 */
function withoutAliasSentence(character: {
  readonly descriptionSoFar?: string;
  readonly descriptionSource?: string;
  readonly aliases: readonly string[];
}): string {
  const text = character.descriptionSoFar ?? '';
  if ((character.descriptionSource ?? 'rules') !== 'rules' || character.aliases.length === 0) {
    return text;
  }
  const trimmed = text.replace(/^Also called .*?\.\s+(?=Mentioned )/, '');
  return trimmed.length > 0 ? trimmed : text;
}

export function formatWhosWhoAiStatus(state: WhosWhoAiStatusState): string {
  const reqWord = state.requestCount === 1 ? 'request' : 'requests';
  if (state.enabled) {
    if (state.fallback === 'offline') {
      return `AI offline · Using built-in analysis · ${state.requestCount} ${reqWord}`;
    }
    if (state.fallback === 'bad_key') {
      return `AI key rejected · Using built-in analysis · ${state.requestCount} ${reqWord}`;
    }
    if (state.fallback === 'rate_limit') {
      return `AI rate limited · Using built-in analysis · ${state.requestCount} ${reqWord}`;
    }
    if (state.fallback === 'error') {
      return `AI unavailable · Using built-in analysis · ${state.requestCount} ${reqWord}`;
    }
    return `AI on · ${state.requestCount} ${reqWord}`;
  }
  return `AI off · ${state.requestCount} ${reqWord}`;
}

export function formatWhosWhoCount(count: number): string {
  if (count === 0) {
    return '0 characters so far';
  }
  return count === 1 ? '1 character so far' : `${count} characters so far`;
}

export function formatWhosWhoRelationText(relation: WhosWhoCharacterRelation): string {
  const rawLabel = relation.label.trim();
  const capitalized =
    rawLabel.length > 0 ? `${rawLabel[0]!.toUpperCase()}${rawLabel.slice(1)}` : 'Related to';
  const base = `${capitalized} ${relation.targetName}`;
  if (relation.kind === 'talks-to' && relation.count > 1) {
    return `${base} (${relation.count} times)`;
  }
  if (relation.kind === 'appears-with' && relation.count > 1) {
    return `${base} (${relation.count} paragraphs)`;
  }
  return base;
}

function createSvgElement<K extends keyof SVGElementTagNameMap>(tag: K): SVGElementTagNameMap[K] {
  if (typeof document.createElementNS === 'function') {
    return document.createElementNS(SVG_NS, tag);
  }
  return document.createElement(tag) as unknown as SVGElementTagNameMap[K];
}

function getRootFontScale(): number {
  if (
    typeof document === 'undefined' ||
    !document.documentElement ||
    typeof getComputedStyle !== 'function'
  ) {
    return 1;
  }
  const rootFontPx = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
  if (!Number.isFinite(rootFontPx) || rootFontPx <= 0) {
    return 1;
  }
  return Math.max(1, rootFontPx / 16);
}

function createXhtmlDiv(className: string, text: string): HTMLDivElement {
  const div = (
    typeof document.createElementNS === 'function'
      ? document.createElementNS(XHTML_NS, 'div')
      : document.createElement('div')
  ) as HTMLDivElement;
  div.setAttribute('class', className);
  const label = (
    typeof document.createElementNS === 'function'
      ? document.createElementNS(XHTML_NS, 'span')
      : document.createElement('span')
  ) as HTMLSpanElement;
  label.textContent = text;
  div.append(label);
  return div;
}

function truncateSvgLabel(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  return `${trimmed.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function estimateTextWidth(text: string, charWidth: number, padding: number, minWidth: number): number {
  return Math.max(minWidth, Math.round(text.length * charWidth + padding));
}

function buildMapFromWhosWhoCharacters(characters: readonly WhosWhoCharacter[]): RelationshipMap {
  const relations: CharacterRelation[] = [];
  for (const character of characters) {
    for (const rel of character.relations ?? []) {
      relations.push({
        sourceCharacterId: character.id,
        targetCharacterId: rel.targetCharacterId,
        kind: rel.kind,
        label: rel.label,
        count: rel.count,
        evidenceOffset: rel.evidenceOffset,
        ...(rel.source !== undefined ? { source: rel.source } : {}),
      });
    }
  }
  return buildRelationshipMap({ characters, relations });
}

function describeRelationshipMap(map: RelationshipMap, totalCharacterCount: number): string {
  const nodeCount = map.nodes.length;
  const edgeCount = map.edges.length;
  const nodeWord = nodeCount === 1 ? 'character' : 'characters';
  const edgeWord = edgeCount === 1 ? 'connection' : 'connections';
  if (nodeCount === 0) {
    return 'No characters discovered in the text read so far.';
  }
  const aiNodeCount = map.nodes.filter((n) => n.source === 'ai').length;
  const aiNodeSummary =
    aiNodeCount > 0 ? ` (${aiNodeCount} AI-generated)` : '';
  const isCapped = totalCharacterCount > nodeCount;
  const scopePrefix = isCapped
    ? `Showing top ${nodeCount} of ${totalCharacterCount} characters${aiNodeSummary}`
    : `${nodeCount} ${nodeWord}${aiNodeSummary}`;
  if (edgeCount === 0) {
    return isCapped
      ? `${scopePrefix} with no connections among the shown characters yet. Every character and connection is listed below.`
      : `${scopePrefix} discovered so far with no connections yet.`;
  }
  const edgeSummaries = map.edges
    .slice(0, 12)
    .map((e) => {
      const aiSuffix = e.source === 'ai' ? ' (AI-generated)' : '';
      return `${e.sourceName} and ${e.targetName}: ${e.label}${aiSuffix}`;
    });
  const moreSuffix =
    edgeCount > 12 ? ` And ${edgeCount - 12} more connections in the list below.` : '';
  const cappedSuffix = isCapped ? ' Every character and connection is listed below.' : '';
  return `${scopePrefix} and ${edgeCount} ${edgeWord} discovered so far. ${edgeSummaries.join('; ')}.${moreSuffix}${cappedSuffix}`;
}

function describeFamilyTree(tree: WhosWhoFamilyTree): string {
  const count = tree.families.length;
  if (count === 0) {
    return 'No family groups discovered in the text read so far.';
  }
  const famWord = count === 1 ? 'family' : 'families';
  const summaries = tree.families.slice(0, 6).map((fam) => {
    const names = fam.members
      .map((m) => {
        const isAiMember = m.source === 'ai' || m.aiMerged === true;
        return isAiMember ? `${m.name} (AI-generated)` : m.name;
      })
      .join(', ');
    const aiLinkCount = fam.links.filter((l) => l.source === 'ai').length;
    const aiLinkSuffix =
      aiLinkCount > 0
        ? `; ${aiLinkCount} ${aiLinkCount === 1 ? 'link' : 'links'} (AI-generated)`
        : '';
    return `${fam.name} (${names}${aiLinkSuffix})`;
  });
  return `${count} ${famWord} discovered so far: ${summaries.join('; ')}.`;
}

/**
 * Renders the docked "Who's who" side panel (`<aside id="whos-who-panel">`)
 * with up to four views:
 * - "List" (default): screen-reader-friendly list of characters, appearances, and relations
 * - "Map": deterministic, accessible SVG relationship map plus an equivalent keyboard-navigable
 *   connections list with passage links
 * - "Family" (shown only when the book has >= 1 family with 2+ linked members): deterministic
 *   SVG family tree plus an equivalent keyboard-navigable list with passage citations
 * - "Timeline": chapter-by-chapter list of first appearances, main speakers, and short verbatim
 *   event sentences from the book itself, each linking back to its passage
 *
 * Every character name, alias, relation, event sentence, and chapter title is rendered strictly
 * via `textContent` and `document.createTextNode()`—never `innerHTML`—to prevent HTML injection
 * from untrusted EPUB content.
 */
export function createWhosWhoPanel(callbacks: WhosWhoPanelCallbacks): WhosWhoPanel {
  let activeTab: WhosWhoViewTab = 'list';
  let sortOrder: WhosWhoSortOrder = 'importance';
  let showAllMapNodes = false;
  let activeCharacterId: string | null = null;
  let renderedSignature: string | null = null;
  let renderedMapFontScale = 1;
  let renderedFamilySignature: string | null = null;
  let renderedTimelineSignature: string | null = null;
  let currentCharacters: readonly WhosWhoCharacter[] = [];
  let currentIllustrations: readonly StoredSceneIllustration[] = [];
  let illustrationObjectUrls: string[] = [];
  let currentFamilyTree: WhosWhoFamilyTree = { families: [] };
  let currentTimeline: StoryTimeline = { chapters: [] };
  let renderedRows: Array<{
    readonly id: string;
    readonly item: HTMLLIElement;
    readonly nameHeading: HTMLHeadingElement;
    readonly firstLink: HTMLAnchorElement;
    readonly lastLink: HTMLAnchorElement;
    readonly relationLinks: HTMLAnchorElement[];
    readonly editNameBtn: HTMLButtonElement | null;
    readonly removeCharBtn: HTMLButtonElement | null;
    readonly undoMergeBtn: HTMLButtonElement | null;
    readonly renameForm: HTMLFormElement | null;
    readonly clearRenameError: (() => void) | null;
    readonly editDescBtn: HTMLButtonElement | null;
    readonly removeDescBtn: HTMLButtonElement | null;
    readonly descForm: HTMLFormElement | null;
    readonly clearDescError: (() => void) | null;
    readonly editRelBtns: Array<HTMLButtonElement | null>;
    readonly removeRelBtns: Array<HTMLButtonElement | null>;
    readonly relForms: Array<HTMLFormElement | null>;
    readonly clearRelErrors: Array<(() => void) | null>;
  }> = [];
  let renderedMapListRows: Array<{
    readonly id: string;
    readonly item: HTMLLIElement;
    readonly nameHeading: HTMLHeadingElement;
    readonly selectBtn: HTMLButtonElement;
    readonly relationLinks: HTMLAnchorElement[];
    readonly removeCharBtn: HTMLButtonElement | null;
    readonly undoMergeBtn: HTMLButtonElement | null;
    readonly editRelBtns: Array<HTMLButtonElement | null>;
    readonly removeRelBtns: Array<HTMLButtonElement | null>;
    readonly relForms: Array<HTMLFormElement | null>;
    readonly clearRelErrors: Array<(() => void) | null>;
  }> = [];
  let renderedSvgNodes: Array<{
    readonly id: string;
    readonly group: SVGGElement;
  }> = [];
  let renderedSvgEdges: Array<{
    readonly sourceId: string;
    readonly targetId: string;
    readonly group: SVGGElement;
  }> = [];
  let renderedIllustrationItems: Array<{
    readonly id: string;
    readonly item: HTMLLIElement;
    readonly viewBtn: HTMLButtonElement;
  }> = [];
  let renderedFamilyLinks: Array<{
    readonly key: string;
    readonly pairKey: string;
    readonly anchor: HTMLAnchorElement;
    readonly editBtn: HTMLButtonElement | null;
    readonly removeBtn: HTMLButtonElement | null;
    readonly editForm: HTMLFormElement | null;
    readonly clearEditError: (() => void) | null;
  }> = [];
  let renderedTimelineLinks: Array<{
    readonly key: string;
    readonly sectionIndex: number;
    readonly kind: 'first-appearance' | 'speaker' | 'event';
    readonly anchor: HTMLAnchorElement;
  }> = [];

  const root = document.createElement('aside');
  root.id = 'whos-who-panel';
  root.className = 'whos-who-panel';
  root.setAttribute('aria-label', "Who's who");
  root.hidden = true;

  const header = document.createElement('div');
  header.className = 'whos-who-header';

  const heading = document.createElement('h2');
  heading.id = 'whos-who-heading';
  heading.className = 'whos-who-heading';
  heading.tabIndex = -1;
  heading.textContent = "Who's who";

  const count = document.createElement('p');
  count.id = 'whos-who-count';
  count.className = 'whos-who-count';
  count.textContent = formatWhosWhoCount(0);

  const aiStatus = document.createElement('p');
  aiStatus.id = 'whos-who-ai-status';
  aiStatus.className = 'whos-who-ai-status';
  aiStatus.setAttribute('role', 'status');
  aiStatus.setAttribute('aria-live', 'polite');
  aiStatus.setAttribute('aria-atomic', 'true');
  aiStatus.hidden = true;

  header.append(heading, count, aiStatus);

  // Accessible view switcher: List (default for screen-reader and keyboard users) | Map
  const tablist = document.createElement('div');
  tablist.className = 'whos-who-tabs';
  tablist.setAttribute('role', 'tablist');
  tablist.setAttribute('aria-label', "Who's who views");

  const listTab = document.createElement('button');
  listTab.id = 'whos-who-tab-list';
  listTab.type = 'button';
  listTab.className = 'whos-who-tab';
  listTab.setAttribute('role', 'tab');
  listTab.setAttribute('aria-selected', 'true');
  listTab.setAttribute('aria-controls', 'whos-who-tabpanel-list');
  listTab.tabIndex = 0;
  listTab.textContent = 'List';

  const mapTab = document.createElement('button');
  mapTab.id = 'whos-who-tab-map';
  mapTab.type = 'button';
  mapTab.className = 'whos-who-tab';
  mapTab.setAttribute('role', 'tab');
  mapTab.setAttribute('aria-selected', 'false');
  mapTab.setAttribute('aria-controls', 'whos-who-tabpanel-map');
  mapTab.tabIndex = -1;
  mapTab.textContent = 'Map';

  const familyTab = document.createElement('button');
  familyTab.id = 'whos-who-tab-family';
  familyTab.type = 'button';
  familyTab.className = 'whos-who-tab';
  familyTab.setAttribute('role', 'tab');
  familyTab.setAttribute('aria-selected', 'false');
  familyTab.setAttribute('aria-controls', 'whos-who-tabpanel-family');
  familyTab.tabIndex = -1;
  familyTab.textContent = 'Family';
  familyTab.hidden = true;

  const timelineTab = document.createElement('button');
  timelineTab.id = 'whos-who-tab-timeline';
  timelineTab.type = 'button';
  timelineTab.className = 'whos-who-tab';
  timelineTab.setAttribute('role', 'tab');
  timelineTab.setAttribute('aria-selected', 'false');
  timelineTab.setAttribute('aria-controls', 'whos-who-tabpanel-timeline');
  timelineTab.tabIndex = -1;
  timelineTab.textContent = 'Timeline';

  tablist.append(listTab, mapTab, familyTab, timelineTab);

  const loadingState = document.createElement('p');
  loadingState.id = 'whos-who-loading';
  loadingState.className = 'whos-who-empty';
  loadingState.setAttribute('role', 'status');
  loadingState.setAttribute('aria-live', 'polite');
  loadingState.textContent = 'Finding characters in the text read so far…';
  loadingState.hidden = true;

  const emptyState = document.createElement('p');
  emptyState.id = 'whos-who-empty';
  emptyState.className = 'whos-who-empty';
  emptyState.textContent =
    'No characters found in the text read so far. Keep reading, and characters will appear here without spoilers.';

  // Tabpanel 1: Screen-reader-friendly List view (default)
  const listPanel = document.createElement('div');
  listPanel.id = 'whos-who-tabpanel-list';
  listPanel.className = 'whos-who-tabpanel';
  listPanel.setAttribute('role', 'tabpanel');
  listPanel.setAttribute('aria-labelledby', listTab.id);
  listPanel.hidden = false;

  const sortBar = document.createElement('div');
  sortBar.id = 'whos-who-sort-bar';
  sortBar.className = 'whos-who-sort-bar';
  sortBar.hidden = true;

  const sortLabel = document.createElement('label');
  sortLabel.htmlFor = 'whos-who-sort';
  sortLabel.className = 'whos-who-sort-label';
  sortLabel.textContent = 'Sort by';

  const sortSelect = document.createElement('select');
  sortSelect.id = 'whos-who-sort';
  sortSelect.className = 'whos-who-sort-select';

  const importanceOption = document.createElement('option');
  importanceOption.value = 'importance';
  importanceOption.textContent = 'Importance so far';

  const firstAppearanceOption = document.createElement('option');
  firstAppearanceOption.value = 'first-appearance';
  firstAppearanceOption.textContent = 'First appearance';

  sortSelect.append(importanceOption, firstAppearanceOption);
  sortSelect.value = sortOrder;
  sortBar.append(sortLabel, sortSelect);

  const list = document.createElement('ol');
  list.id = 'whos-who-list';
  list.className = 'whos-who-list';
  list.setAttribute('aria-label', 'Characters so far');
  list.hidden = true;
  listPanel.append(emptyState, sortBar, list);
  let emptyStateHost: 'list' | 'map' = 'list';

  // Tabpanel 2: Accessible SVG Relationship Map + equivalent keyboard-navigable connections list
  const mapPanel = document.createElement('div');
  mapPanel.id = 'whos-who-tabpanel-map';
  mapPanel.className = 'whos-who-tabpanel whos-who-map-panel';
  mapPanel.setAttribute('role', 'tabpanel');
  mapPanel.setAttribute('aria-labelledby', mapTab.id);
  mapPanel.hidden = true;

  const mapLegend = document.createElement('ul');
  mapLegend.className = 'whos-who-map-legend';
  mapLegend.setAttribute('aria-label', 'Relationship map line key');

  const legendEntries: ReadonlyArray<{ readonly kind: string; readonly label: string }> = [
    { kind: 'explicit', label: 'Kinship or role' },
    { kind: 'talks-to', label: 'Talks with' },
    { kind: 'appears-with', label: 'Appears with' },
  ];
  for (const entry of legendEntries) {
    const li = document.createElement('li');
    li.className = 'whos-who-map-legend-item';

    const swatch = document.createElement('span');
    swatch.className = `whos-who-map-swatch whos-who-map-swatch--${entry.kind}`;
    swatch.setAttribute('aria-hidden', 'true');

    const labelSpan = document.createElement('span');
    labelSpan.className = 'whos-who-map-legend-label';
    labelSpan.textContent = entry.label;

    li.append(swatch, labelSpan);
    mapLegend.append(li);
  }

  const mapControls = document.createElement('div');
  mapControls.id = 'whos-who-map-controls';
  mapControls.className = 'whos-who-map-controls';
  mapControls.hidden = true;

  const mapSummary = document.createElement('p');
  mapSummary.id = 'whos-who-map-summary';
  mapSummary.className = 'whos-who-map-summary';
  mapSummary.textContent = '';

  const mapShowAllButton = document.createElement('button');
  mapShowAllButton.id = 'whos-who-map-show-all';
  mapShowAllButton.type = 'button';
  mapShowAllButton.className = 'whos-who-inline-btn whos-who-map-show-all-btn';
  mapShowAllButton.setAttribute('aria-pressed', 'false');
  mapShowAllButton.textContent = 'Show all';

  mapControls.append(mapSummary, mapShowAllButton);

  const mapCanvas = document.createElement('div');
  mapCanvas.className = 'whos-who-map-canvas';

  const mapSvg = createSvgElement('svg');
  mapSvg.id = 'whos-who-map-svg';
  mapSvg.setAttribute('class', 'whos-who-map-svg');
  mapSvg.setAttribute('role', 'img');
  mapSvg.setAttribute('aria-labelledby', 'whos-who-map-title');
  mapSvg.setAttribute('aria-describedby', 'whos-who-map-desc');
  mapSvg.setAttribute('viewBox', '0 0 360 220');

  mapCanvas.append(mapSvg);

  const mapNoEdges = document.createElement('p');
  mapNoEdges.id = 'whos-who-map-no-edges';
  mapNoEdges.className = 'whos-who-empty';
  mapNoEdges.textContent =
    'No connections between characters yet. Keep reading, and edges will appear as characters interact.';
  mapNoEdges.hidden = true;

  const mapListHeading = document.createElement('h3');
  mapListHeading.id = 'whos-who-map-list-heading';
  mapListHeading.className = 'whos-who-map-list-heading';
  mapListHeading.textContent = 'Connections list';

  const mapList = document.createElement('ol');
  mapList.id = 'whos-who-map-list';
  mapList.className = 'whos-who-map-list';
  mapList.setAttribute('aria-labelledby', mapListHeading.id);

  // Scene illustrations section inside Map view (lists saved AI-made scene illustrations at their chapter)
  const illustrationsSection = document.createElement('section');
  illustrationsSection.id = 'whos-who-illustrations-section';
  illustrationsSection.className = 'whos-who-illustrations-section';
  illustrationsSection.setAttribute('aria-labelledby', 'whos-who-illustrations-heading');

  const illustrationsHeading = document.createElement('h3');
  illustrationsHeading.id = 'whos-who-illustrations-heading';
  illustrationsHeading.className = 'whos-who-illustrations-heading';
  illustrationsHeading.tabIndex = -1;
  illustrationsHeading.textContent = 'Scene illustrations';

  const illustrationsEmpty = document.createElement('p');
  illustrationsEmpty.id = 'whos-who-illustrations-empty';
  illustrationsEmpty.className = 'whos-who-empty';
  illustrationsEmpty.textContent = 'No saved scene illustrations yet.';

  const illustrationsList = document.createElement('ol');
  illustrationsList.id = 'whos-who-illustrations-list';
  illustrationsList.className = 'whos-who-illustrations-list';
  illustrationsList.setAttribute('aria-labelledby', illustrationsHeading.id);
  illustrationsList.hidden = true;

  illustrationsSection.append(illustrationsHeading, illustrationsEmpty, illustrationsList);

  mapPanel.append(mapLegend, mapControls, mapCanvas, mapNoEdges, mapListHeading, mapList, illustrationsSection);

  // Tabpanel 3: Accessible SVG Family Tree + equivalent keyboard-navigable list (shown only when families exist)
  const familyPanel = document.createElement('div');
  familyPanel.id = 'whos-who-tabpanel-family';
  familyPanel.className = 'whos-who-tabpanel whos-who-family-panel';
  familyPanel.setAttribute('role', 'tabpanel');
  familyPanel.setAttribute('aria-labelledby', familyTab.id);
  familyPanel.hidden = true;

  const familyLegend = document.createElement('ul');
  familyLegend.className = 'whos-who-map-legend';
  familyLegend.setAttribute('aria-label', 'Family tree line key');

  const familyLegendEntries: ReadonlyArray<{ readonly kind: string; readonly label: string }> = [
    { kind: 'explicit', label: 'Explicit kinship' },
    { kind: 'weak', label: 'Shared surname (weak)' },
  ];
  for (const entry of familyLegendEntries) {
    const li = document.createElement('li');
    li.className = 'whos-who-map-legend-item';

    const swatch = document.createElement('span');
    swatch.className = `whos-who-map-swatch whos-who-family-swatch--${entry.kind}`;
    swatch.setAttribute('aria-hidden', 'true');

    const labelSpan = document.createElement('span');
    labelSpan.className = 'whos-who-map-legend-label';
    labelSpan.textContent = entry.label;

    li.append(swatch, labelSpan);
    familyLegend.append(li);
  }

  const familyCanvas = document.createElement('div');
  familyCanvas.className = 'whos-who-map-canvas whos-who-family-canvas';

  const familySvg = createSvgElement('svg');
  familySvg.id = 'whos-who-family-svg';
  familySvg.setAttribute('class', 'whos-who-map-svg whos-who-family-svg');
  familySvg.setAttribute('role', 'img');
  familySvg.setAttribute('aria-labelledby', 'whos-who-family-title');
  familySvg.setAttribute('aria-describedby', 'whos-who-family-desc');
  familySvg.setAttribute('viewBox', '0 0 360 180');
  familyCanvas.append(familySvg);

  const familyListHeading = document.createElement('h3');
  familyListHeading.id = 'whos-who-family-list-heading';
  familyListHeading.className = 'whos-who-map-list-heading';
  familyListHeading.textContent = 'Families list';

  const familyList = document.createElement('ol');
  familyList.id = 'whos-who-family-list';
  familyList.className = 'whos-who-map-list whos-who-family-list';
  familyList.setAttribute('aria-labelledby', familyListHeading.id);

  familyPanel.append(familyLegend, familyCanvas, familyListHeading, familyList);

  // Tabpanel 4: Story Timeline (chapters read so far, first appearances, main speakers, verbatim event sentences)
  const timelinePanel = document.createElement('div');
  timelinePanel.id = 'whos-who-tabpanel-timeline';
  timelinePanel.className = 'whos-who-tabpanel whos-who-timeline-panel';
  timelinePanel.setAttribute('role', 'tabpanel');
  timelinePanel.setAttribute('aria-labelledby', timelineTab.id);
  timelinePanel.hidden = true;

  const timelineEmpty = document.createElement('p');
  timelineEmpty.id = 'whos-who-timeline-empty';
  timelineEmpty.className = 'whos-who-empty';
  timelineEmpty.textContent =
    'No chapters read yet. Keep reading, and your timeline will appear here without spoilers.';
  timelineEmpty.hidden = true;

  const timelineList = document.createElement('ol');
  timelineList.id = 'whos-who-timeline-list';
  timelineList.className = 'whos-who-timeline-list';
  timelineList.setAttribute('aria-label', 'Timeline of chapters read so far');

  timelinePanel.append(timelineEmpty, timelineList);

  root.append(header, tablist, loadingState, listPanel, mapPanel, familyPanel, timelinePanel);

  const placeEmptyStateIn = (target: 'list' | 'map'): void => {
    if (emptyStateHost === target) {
      return;
    }
    if (target === 'map') {
      listPanel.replaceChildren(sortBar, list);
      mapPanel.replaceChildren(
        emptyState,
        mapLegend,
        mapControls,
        mapCanvas,
        mapNoEdges,
        mapListHeading,
        mapList,
        illustrationsSection,
      );
    } else {
      mapPanel.replaceChildren(
        mapLegend,
        mapControls,
        mapCanvas,
        mapNoEdges,
        mapListHeading,
        mapList,
        illustrationsSection,
      );
      listPanel.replaceChildren(emptyState, sortBar, list);
    }
    emptyStateHost = target;
  };

  const getTabButton = (tab: WhosWhoViewTab): HTMLButtonElement => {
    if (tab === 'map') return mapTab;
    if (tab === 'family') return familyTab;
    if (tab === 'timeline') return timelineTab;
    return listTab;
  };

  const getVisibleTabs = (): WhosWhoViewTab[] => {
    const tabs: WhosWhoViewTab[] = ['list', 'map'];
    if (currentFamilyTree.families.length > 0) {
      tabs.push('family');
    }
    tabs.push('timeline');
    return tabs;
  };

  const revokeIllustrationUrls = (): void => {
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      for (const url of illustrationObjectUrls) {
        URL.revokeObjectURL(url);
      }
    }
    illustrationObjectUrls = [];
  };

  const renderIllustrations = (illustrations: readonly StoredSceneIllustration[]): void => {
    revokeIllustrationUrls();
    currentIllustrations = illustrations;
    renderedIllustrationItems = [];

    if (illustrations.length === 0) {
      illustrationsEmpty.hidden = false;
      illustrationsList.hidden = true;
      illustrationsList.replaceChildren();
      return;
    }

    illustrationsEmpty.hidden = true;
    illustrationsList.hidden = false;

    // Group saved illustrations by chapter in reading order
    const sortedIllustrations = [...illustrations].sort((a, b) => {
      if (a.sectionIndex !== b.sectionIndex) return a.sectionIndex - b.sectionIndex;
      return a.createdAt - b.createdAt;
    });
    const chapterGroups: Array<{
      readonly sectionIndex: number;
      readonly sectionTitle: string;
      readonly items: StoredSceneIllustration[];
    }> = [];
    for (const ill of sortedIllustrations) {
      const lastGroup = chapterGroups[chapterGroups.length - 1];
      if (lastGroup && lastGroup.sectionIndex === ill.sectionIndex) {
        lastGroup.items.push(ill);
      } else {
        chapterGroups.push({
          sectionIndex: ill.sectionIndex,
          sectionTitle: ill.sectionTitle,
          items: [ill],
        });
      }
    }

    const chapterElements: HTMLLIElement[] = [];
    for (const group of chapterGroups) {
      const chapterLi = document.createElement('li');
      chapterLi.className = 'whos-who-illustrations-chapter';
      chapterLi.dataset.sectionIndex = String(group.sectionIndex);

      const chapterHeading = document.createElement('h4');
      chapterHeading.className = 'whos-who-illustrations-chapter-heading';
      chapterHeading.append(document.createTextNode(group.sectionTitle));

      const itemsList = document.createElement('ol');
      itemsList.className = 'whos-who-illustrations-items';
      itemsList.setAttribute('aria-label', `Scene illustrations in ${group.sectionTitle}`);

      for (let itemIdx = 0; itemIdx < group.items.length; itemIdx += 1) {
        const ill = group.items[itemIdx]!;
        const itemLi = document.createElement('li');
        itemLi.className = 'whos-who-illustrations-item';
        itemLi.dataset.illustrationId = ill.id;

        if (
          typeof Blob !== 'undefined' &&
          typeof URL !== 'undefined' &&
          typeof URL.createObjectURL === 'function' &&
          isSceneIllustrationMimeType(ill.mimeType) &&
          matchesIllustrationMagicBytes(new Uint8Array(ill.imageData), ill.mimeType)
        ) {
          const url = URL.createObjectURL(new Blob([ill.imageData], { type: ill.mimeType }));
          illustrationObjectUrls.push(url);
          const thumb = document.createElement('img');
          thumb.className = 'whos-who-illustrations-thumb';
          thumb.src = url;
          thumb.alt = '';
          itemLi.append(thumb);
        }

        const badge = document.createElement('span');
        badge.className = 'illustration-ai-badge whos-who-illustrations-badge';
        badge.textContent = 'AI-made';

        const caption = document.createElement('p');
        caption.className = 'whos-who-illustrations-caption';
        caption.append(document.createTextNode(ill.altText));

        const itemActions = document.createElement('div');
        itemActions.className = 'whos-who-illustrations-actions';

        const illNumber = itemIdx + 1;
        const altSnippet = truncateSvgLabel(ill.altText, 48);
        const illDescriptor = altSnippet
          ? `scene illustration ${illNumber} from ${group.sectionTitle}: ${altSnippet}`
          : `scene illustration ${illNumber} from ${group.sectionTitle}`;

        const viewBtn = document.createElement('button');
        viewBtn.type = 'button';
        viewBtn.className = 'button whos-who-illustrations-view-button';
        viewBtn.textContent = 'View';
        viewBtn.setAttribute('aria-label', `View ${illDescriptor}`);
        viewBtn.addEventListener('click', () => {
          callbacks.onSelectIllustration?.(ill);
        });

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'button whos-who-illustrations-remove-button';
        removeBtn.textContent = 'Remove';
        removeBtn.setAttribute('aria-label', `Remove ${illDescriptor}`);
        removeBtn.addEventListener('click', () => {
          callbacks.onRemoveIllustration?.(ill);
        });

        itemActions.append(viewBtn, removeBtn);
        itemLi.append(badge, caption, itemActions);
        itemsList.append(itemLi);
        renderedIllustrationItems.push({ id: ill.id, item: itemLi, viewBtn });
      }

      chapterLi.append(chapterHeading, itemsList);
      chapterElements.push(chapterLi);
    }

    illustrationsList.replaceChildren(...chapterElements);
  };

  const syncPanelVisibility = (): void => {
    const hasCharacters = currentCharacters.length > 0;
    const hasIllustrations = currentIllustrations.length > 0;
    const hasFamilies = currentFamilyTree.families.length > 0;
    const hasTimeline = currentTimeline.chapters.length > 0;

    const familyTabHadFocus =
      !hasFamilies && typeof document !== 'undefined' && document.activeElement === familyTab;
    familyTab.hidden = !hasFamilies;
    if (activeTab === 'family' && !hasFamilies) {
      activeTab = 'list';
    }

    const tabs: readonly WhosWhoViewTab[] = ['list', 'map', 'family', 'timeline'];
    for (const tab of tabs) {
      const btn = getTabButton(tab);
      const isSelected = activeTab === tab && !btn.hidden;
      btn.setAttribute('aria-selected', String(isSelected));
      btn.tabIndex = isSelected ? 0 : -1;
    }

    if (familyTabHadFocus && !root.hidden) {
      getTabButton(activeTab).focus();
    }

    if (activeTab === 'timeline') {
      emptyState.hidden = true;
      listPanel.hidden = true;
      sortBar.hidden = true;
      list.hidden = true;
      mapPanel.hidden = true;
      familyPanel.hidden = true;
      timelinePanel.hidden = false;
      timelineEmpty.hidden = hasTimeline;
      timelineList.hidden = !hasTimeline;
      return;
    }

    timelinePanel.hidden = true;

    if (activeTab === 'map' && !hasCharacters) {
      listPanel.hidden = true;
      sortBar.hidden = true;
      list.hidden = true;
      familyPanel.hidden = true;
      mapPanel.hidden = false;
      mapLegend.hidden = true;
      mapControls.hidden = true;
      mapCanvas.hidden = true;
      mapNoEdges.hidden = true;
      mapListHeading.hidden = true;
      mapList.hidden = true;
      illustrationsSection.hidden = false;
      if (hasIllustrations) {
        emptyState.hidden = true;
      } else {
        placeEmptyStateIn('map');
        emptyState.hidden = loadingState.hidden === false;
      }
      return;
    }

    if (!hasCharacters) {
      placeEmptyStateIn('list');
      emptyState.hidden = loadingState.hidden === false;
      listPanel.hidden = false;
      sortBar.hidden = true;
      mapPanel.hidden = true;
      familyPanel.hidden = true;
      list.hidden = true;
      return;
    }

    emptyState.hidden = true;
    listPanel.hidden = activeTab !== 'list';
    sortBar.hidden = activeTab !== 'list';
    list.hidden = activeTab !== 'list';
    mapPanel.hidden = activeTab !== 'map';
    if (activeTab === 'map') {
      mapLegend.hidden = false;
      mapControls.hidden = currentCharacters.length <= DEFAULT_MAP_NODE_LIMIT;
      mapCanvas.hidden = false;
      mapListHeading.hidden = false;
      mapList.hidden = false;
      illustrationsSection.hidden = false;
    }
    familyPanel.hidden = activeTab !== 'family' || !hasFamilies;
  };

  const updateActiveCharacterId = (nextId: string | null): void => {
    if (activeCharacterId === nextId) {
      return;
    }
    activeCharacterId = nextId;
    callbacks.onActiveCharacterChange?.(activeCharacterId);
  };

  const syncActiveRows = (): void => {
    for (const row of renderedRows) {
      const isActive = activeCharacterId !== null && row.id === activeCharacterId;
      row.item.classList.toggle('is-active', isActive);
      if (isActive) {
        row.item.setAttribute('aria-current', 'true');
      } else {
        row.item.removeAttribute('aria-current');
      }
    }
    for (const row of renderedMapListRows) {
      const isActive = activeCharacterId !== null && row.id === activeCharacterId;
      row.item.classList.toggle('is-active', isActive);
      row.selectBtn.setAttribute('aria-pressed', String(isActive));
      if (isActive) {
        row.item.setAttribute('aria-current', 'true');
      } else {
        row.item.removeAttribute('aria-current');
      }
    }
    for (const node of renderedSvgNodes) {
      const isActive = activeCharacterId !== null && node.id === activeCharacterId;
      node.group.classList.toggle('is-active', isActive);
    }
    for (const edge of renderedSvgEdges) {
      const isConnected =
        activeCharacterId !== null &&
        (edge.sourceId === activeCharacterId || edge.targetId === activeCharacterId);
      edge.group.classList.toggle('is-connected', isConnected);
    }
  };

  const closeOpenEditForms = (): void => {
    for (const row of renderedRows) {
      if (row.renameForm) {
        row.renameForm.hidden = true;
        row.editNameBtn?.setAttribute('aria-expanded', 'false');
        row.clearRenameError?.();
      }
      if (row.descForm) {
        row.descForm.hidden = true;
        row.editDescBtn?.setAttribute('aria-expanded', 'false');
        row.clearDescError?.();
      }
      for (let i = 0; i < row.relForms.length; i += 1) {
        const relForm = row.relForms[i];
        if (relForm) {
          relForm.hidden = true;
          row.editRelBtns[i]?.setAttribute('aria-expanded', 'false');
          row.clearRelErrors[i]?.();
        }
      }
    }
    for (const row of renderedMapListRows) {
      for (let i = 0; i < row.relForms.length; i += 1) {
        const relForm = row.relForms[i];
        if (relForm) {
          relForm.hidden = true;
          row.editRelBtns[i]?.setAttribute('aria-expanded', 'false');
          row.clearRelErrors[i]?.();
        }
      }
    }
    for (const entry of renderedFamilyLinks) {
      if (entry.editForm) {
        entry.editForm.hidden = true;
        entry.editBtn?.setAttribute('aria-expanded', 'false');
        entry.clearEditError?.();
      }
    }
  };

  const createRelationEditControls = (options: {
    readonly idPrefix: string;
    readonly initialLabel: string;
    readonly source: 'ai' | 'user';
    readonly badgeContext: string;
    readonly editButtonAriaLabel: string;
    readonly removeButtonAriaLabel: string;
    readonly inputLabelText: string;
    readonly container: HTMLElement;
    readonly onSave: (nextLabel: string) => void;
    readonly onRemove: () => void;
  }): {
    readonly actionsEl: HTMLDivElement;
    readonly formEl: HTMLFormElement;
    readonly editBtn: HTMLButtonElement;
    readonly removeBtn: HTMLButtonElement;
    readonly clearError: () => void;
  } => {
    const actionsEl = document.createElement('div');
    actionsEl.className = 'whos-who-ai-actions';

    if (options.source === 'ai') {
      actionsEl.append(createAiBadge(options.badgeContext, { decorative: true }));
    } else {
      const editedBadge = document.createElement('span');
      editedBadge.className = 'whos-who-edited-badge';
      editedBadge.textContent = 'Edited';
      actionsEl.append(editedBadge);
    }

    const formId = `${options.idPrefix}-form`;
    const inputId = `${options.idPrefix}-input`;
    const errorId = `${options.idPrefix}-error`;

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'whos-who-inline-btn';
    editBtn.textContent = 'Edit';
    editBtn.setAttribute('aria-label', options.editButtonAriaLabel);
    editBtn.setAttribute('aria-controls', formId);
    editBtn.setAttribute('aria-expanded', 'false');

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'whos-who-inline-btn';
    removeBtn.textContent = 'Remove';
    removeBtn.setAttribute('aria-label', options.removeButtonAriaLabel);
    removeBtn.addEventListener('click', () => {
      options.onRemove();
    });

    const formEl = document.createElement('form');
    formEl.id = formId;
    formEl.className = 'whos-who-edit-form';
    formEl.hidden = true;

    const labelEl = document.createElement('label');
    labelEl.htmlFor = inputId;
    labelEl.className = 'sr-only';
    labelEl.textContent = options.inputLabelText;

    const inputEl = document.createElement('input');
    inputEl.id = inputId;
    inputEl.type = 'text';
    inputEl.className = 'whos-who-edit-input';
    inputEl.value = options.initialLabel;

    const errorEl = document.createElement('p');
    errorEl.id = errorId;
    errorEl.className = 'whos-who-edit-error';
    errorEl.setAttribute('role', 'alert');
    errorEl.hidden = true;

    const resetValidation = (): void => {
      errorEl.textContent = '';
      errorEl.hidden = true;
      inputEl.removeAttribute('aria-invalid');
      inputEl.removeAttribute('aria-describedby');
    };

    const showValidation = (message: string): void => {
      errorEl.textContent = message;
      errorEl.hidden = false;
      inputEl.setAttribute('aria-invalid', 'true');
      inputEl.setAttribute('aria-describedby', errorId);
    };

    inputEl.addEventListener('input', () => {
      if (inputEl.value.trim().length > 0) {
        resetValidation();
      }
    });

    const saveBtn = document.createElement('button');
    saveBtn.type = 'submit';
    saveBtn.className = 'whos-who-inline-btn whos-who-inline-btn--primary';
    saveBtn.textContent = 'Save';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'whos-who-inline-btn';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', () => {
      resetValidation();
      formEl.hidden = true;
      editBtn.setAttribute('aria-expanded', 'false');
      editBtn.focus();
    });

    formEl.addEventListener('submit', (event) => {
      event.preventDefault();
      const nextLabel = inputEl.value.trim();
      if (nextLabel.length === 0) {
        showValidation('Enter a relation label before saving.');
        inputEl.focus();
        return;
      }
      resetValidation();
      options.onSave(nextLabel);
      formEl.hidden = true;
      editBtn.setAttribute('aria-expanded', 'false');
      if (options.container.contains(editBtn)) {
        editBtn.focus();
      }
    });

    editBtn.addEventListener('click', () => {
      if (!formEl.hidden) {
        resetValidation();
        formEl.hidden = true;
        editBtn.setAttribute('aria-expanded', 'false');
        editBtn.focus();
        return;
      }
      closeOpenEditForms();
      resetValidation();
      inputEl.value = options.initialLabel;
      formEl.hidden = false;
      editBtn.setAttribute('aria-expanded', 'true');
      inputEl.focus();
    });

    formEl.append(labelEl, inputEl, errorEl, saveBtn, cancelBtn);
    actionsEl.append(editBtn, removeBtn);

    return {
      actionsEl,
      formEl,
      editBtn,
      removeBtn,
      clearError: resetValidation,
    };
  };

  const setActiveTab = (tab: WhosWhoViewTab, options?: { readonly focusTab?: boolean }): void => {
    const nextTab: WhosWhoViewTab =
      tab === 'family' && currentFamilyTree.families.length === 0 ? 'list' : tab;
    const changed = nextTab !== activeTab;
    activeTab = nextTab;
    if (changed) {
      closeOpenEditForms();
    }
    if (activeTab === 'map' || activeTab === 'family') {
      syncSvgFontScale();
    }
    syncPanelVisibility();
    if (options?.focusTab) {
      getTabButton(activeTab).focus();
    }
  };

  listTab.addEventListener('click', () => {
    setActiveTab('list');
  });
  mapTab.addEventListener('click', () => {
    setActiveTab('map');
  });
  familyTab.addEventListener('click', () => {
    setActiveTab('family');
  });
  timelineTab.addEventListener('click', () => {
    setActiveTab('timeline');
  });
  tablist.addEventListener('keydown', (event: KeyboardEvent) => {
    const visibleTabs = getVisibleTabs();
    const currentIdx = Math.max(0, visibleTabs.indexOf(activeTab));
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      const next = visibleTabs[(currentIdx + 1) % visibleTabs.length]!;
      setActiveTab(next, { focusTab: true });
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      const prev = visibleTabs[(currentIdx - 1 + visibleTabs.length) % visibleTabs.length]!;
      setActiveTab(prev, { focusTab: true });
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActiveTab(visibleTabs[0]!, { focusTab: true });
    } else if (event.key === 'End') {
      event.preventDefault();
      setActiveTab(visibleTabs[visibleTabs.length - 1]!, { focusTab: true });
    }
  });

  const renderMapView = (characters: readonly WhosWhoCharacter[]): void => {
    const rankedCharacters = sortWhosWhoCharacters(characters, 'importance');
    const exceedsLimit = rankedCharacters.length > DEFAULT_MAP_NODE_LIMIT;
    const visibleCharacters =
      exceedsLimit && !showAllMapNodes
        ? rankedCharacters.slice(0, DEFAULT_MAP_NODE_LIMIT)
        : rankedCharacters;

    mapControls.hidden = !exceedsLimit;
    if (exceedsLimit) {
      if (showAllMapNodes) {
        mapSummary.textContent = `Showing all ${rankedCharacters.length} characters`;
        mapShowAllButton.textContent = `Show top ${DEFAULT_MAP_NODE_LIMIT}`;
        mapShowAllButton.setAttribute('aria-pressed', 'true');
        mapShowAllButton.setAttribute(
          'aria-label',
          `Show top ${DEFAULT_MAP_NODE_LIMIT} most important characters on relationship map`,
        );
      } else {
        mapSummary.textContent = `Showing top ${DEFAULT_MAP_NODE_LIMIT} of ${rankedCharacters.length} characters`;
        mapShowAllButton.textContent = `Show all (${rankedCharacters.length})`;
        mapShowAllButton.setAttribute('aria-pressed', 'false');
        mapShowAllButton.setAttribute(
          'aria-label',
          `Show all (${rankedCharacters.length}) characters on relationship map`,
        );
      }
    }

    const fontScale = getRootFontScale();
    renderedMapFontScale = fontScale;
    const map = buildMapFromWhosWhoCharacters(visibleCharacters);
    const mapWidth = Math.round(map.width * fontScale * 100) / 100;
    const mapHeight = Math.round(map.height * fontScale * 100) / 100;
    mapSvg.setAttribute('viewBox', `0 0 ${mapWidth} ${mapHeight}`);

    const titleEl = createSvgElement('title');
    titleEl.id = 'whos-who-map-title';
    titleEl.textContent = 'Character relationship map so far';

    const descEl = createSvgElement('desc');
    descEl.id = 'whos-who-map-desc';
    descEl.textContent = describeRelationshipMap(map, rankedCharacters.length);

    const edgesLayer = createSvgElement('g');
    edgesLayer.setAttribute('class', 'whos-who-map-edges');
    edgesLayer.setAttribute('aria-hidden', 'true');

    // Reserve node pill bounding boxes so edge label pills never overlap nodes or each other
    interface SvgRectBox {
      readonly x: number;
      readonly y: number;
      readonly w: number;
      readonly h: number;
    }
    const pillH = Math.round(32 * fontScale);
    const placedBoxes: SvgRectBox[] = map.nodes.map((node) => {
      const isAiNode = node.source === 'ai';
      const displayName = isAiNode
        ? `${truncateSvgLabel(node.name, 14)} · AI`
        : truncateSvgLabel(node.name, 18);
      const pillW = Math.round(estimateTextWidth(displayName, 8.2, 24, 72) * fontScale);
      const nodeX = node.x * fontScale;
      const nodeY = node.y * fontScale;
      return {
        x: nodeX - pillW / 2,
        y: nodeY - pillH / 2,
        w: pillW,
        h: pillH,
      };
    });

    const edgeMargin = 4 * fontScale;
    const intersectsAnyBox = (candidate: SvgRectBox, pad: number): boolean => {
      if (
        candidate.x < edgeMargin ||
        candidate.y < edgeMargin ||
        candidate.x + candidate.w > mapWidth - edgeMargin ||
        candidate.y + candidate.h > mapHeight - edgeMargin
      ) {
        return true;
      }
      for (const box of placedBoxes) {
        if (
          candidate.x - pad < box.x + box.w &&
          candidate.x + candidate.w + pad > box.x &&
          candidate.y - pad < box.y + box.h &&
          candidate.y + candidate.h + pad > box.y
        ) {
          return true;
        }
      }
      return false;
    };

    const edgeKindPriority = (kind: string): number =>
      kind === 'explicit' ? 0 : kind === 'talks-to' ? 1 : 2;
    const prioritizedEdges = [...map.edges].sort(
      (a, b) => edgeKindPriority(a.kind) - edgeKindPriority(b.kind),
    );

    const labelH = Math.round(24 * fontScale);
    const boxPad = 3 * fontScale;
    renderedSvgEdges = [];
    for (const edge of prioritizedEdges) {
      const isAiEdge = edge.source === 'ai';
      const edgeGroup = createSvgElement('g');
      edgeGroup.setAttribute(
        'class',
        `whos-who-map-edge whos-who-map-edge--${edge.kind}${isAiEdge ? ' whos-who-map-edge--ai' : ''}`,
      );
      edgeGroup.setAttribute('data-edge-id', edge.id);
      edgeGroup.setAttribute('data-source-id', edge.sourceId);
      edgeGroup.setAttribute('data-target-id', edge.targetId);
      edgeGroup.setAttribute('data-relation-kind', edge.kind);
      if (isAiEdge) {
        edgeGroup.setAttribute('data-ai-source', 'ai');
      }

      const sourceX = Math.round(edge.sourceX * fontScale * 100) / 100;
      const sourceY = Math.round(edge.sourceY * fontScale * 100) / 100;
      const targetX = Math.round(edge.targetX * fontScale * 100) / 100;
      const targetY = Math.round(edge.targetY * fontScale * 100) / 100;
      const labelX = edge.labelX * fontScale;
      const labelY = edge.labelY * fontScale;

      const line = createSvgElement('line');
      line.setAttribute('class', 'whos-who-map-edge-line');
      line.setAttribute('x1', String(sourceX));
      line.setAttribute('y1', String(sourceY));
      line.setAttribute('x2', String(targetX));
      line.setAttribute('y2', String(targetY));
      edgeGroup.append(line);

      const rawLabel = isAiEdge ? `${truncateSvgLabel(edge.label, 16)} (AI)` : truncateSvgLabel(edge.label, 20);
      const labelW = Math.round(estimateTextWidth(rawLabel, 7.6, 16, 52) * fontScale);

      // Try midpoint first, then offset positions along the edge, then perpendicular to midpoint
      const dx = targetX - sourceX;
      const dy = targetY - sourceY;
      const edgeLen = Math.hypot(dx, dy);
      const perpOffset = (pillH + labelH) / 2 + boxPad + 1;
      const perpCandidates: ReadonlyArray<{ readonly cx: number; readonly cy: number }> =
        edgeLen > 0
          ? [
              { cx: labelX + (-dy / edgeLen) * perpOffset, cy: labelY + (dx / edgeLen) * perpOffset },
              { cx: labelX - (-dy / edgeLen) * perpOffset, cy: labelY - (dx / edgeLen) * perpOffset },
            ]
          : [];
      const candidatePoints: ReadonlyArray<{ readonly cx: number; readonly cy: number }> = [
        { cx: labelX, cy: labelY },
        {
          cx: sourceX + dx * 0.35,
          cy: sourceY + dy * 0.35,
        },
        {
          cx: sourceX + dx * 0.65,
          cy: sourceY + dy * 0.65,
        },
        ...perpCandidates,
      ];

      let placedLabelBox: SvgRectBox | null = null;
      for (const pt of candidatePoints) {
        const box: SvgRectBox = {
          x: Math.round((pt.cx - labelW / 2) * 100) / 100,
          y: Math.round((pt.cy - labelH / 2) * 100) / 100,
          w: labelW,
          h: labelH,
        };
        if (!intersectsAnyBox(box, boxPad)) {
          placedLabelBox = box;
          break;
        }
      }

      if (placedLabelBox) {
        placedBoxes.push(placedLabelBox);
        const labelFo = createSvgElement('foreignObject');
        labelFo.setAttribute('x', String(placedLabelBox.x));
        labelFo.setAttribute('y', String(placedLabelBox.y));
        labelFo.setAttribute('width', String(labelW));
        labelFo.setAttribute('height', String(labelH));
        labelFo.append(
          createXhtmlDiv(
            `whos-who-map-edge-label-pill${isAiEdge ? ' whos-who-map-edge-label-pill--ai' : ''}`,
            rawLabel,
          ),
        );
        edgeGroup.append(labelFo);
      }

      edgesLayer.append(edgeGroup);
      renderedSvgEdges.push({
        sourceId: edge.sourceId,
        targetId: edge.targetId,
        group: edgeGroup,
      });
    }

    const nodesLayer = createSvgElement('g');
    nodesLayer.setAttribute('class', 'whos-who-map-nodes');
    nodesLayer.setAttribute('aria-hidden', 'true');

    renderedSvgNodes = [];
    for (const node of map.nodes) {
      const isAiNode = node.source === 'ai';
      const nodeGroup = createSvgElement('g');
      nodeGroup.setAttribute('class', `whos-who-map-node${isAiNode ? ' whos-who-map-node--ai' : ''}`);
      nodeGroup.setAttribute('data-character-id', node.id);
      if (isAiNode) {
        nodeGroup.setAttribute('data-ai-source', 'ai');
      }

      const displayName = isAiNode
        ? `${truncateSvgLabel(node.name, 14)} · AI`
        : truncateSvgLabel(node.name, 18);
      const pillW = Math.round(estimateTextWidth(displayName, 8.2, 24, 72) * fontScale);
      const nodeX = node.x * fontScale;
      const nodeY = node.y * fontScale;

      const nodeFo = createSvgElement('foreignObject');
      nodeFo.setAttribute('x', String(Math.round((nodeX - pillW / 2) * 100) / 100));
      nodeFo.setAttribute('y', String(Math.round((nodeY - pillH / 2) * 100) / 100));
      nodeFo.setAttribute('width', String(pillW));
      nodeFo.setAttribute('height', String(pillH));
      nodeFo.append(
        createXhtmlDiv(
          `whos-who-map-node-pill${isAiNode ? ' whos-who-map-node-pill--ai' : ''}`,
          displayName,
        ),
      );

      nodeGroup.addEventListener('click', () => {
        updateActiveCharacterId(node.id);
        syncActiveRows();
      });

      nodeGroup.append(nodeFo);
      nodesLayer.append(nodeGroup);
      renderedSvgNodes.push({ id: node.id, group: nodeGroup });
    }

    mapSvg.replaceChildren(titleEl, descEl, edgesLayer, nodesLayer);
    const hasAnyRelation =
      map.edges.length > 0 || rankedCharacters.some((c) => (c.relations?.length ?? 0) > 0);
    mapNoEdges.hidden = hasAnyRelation;

    // Build equivalent screen-reader-friendly and keyboard-accessible connections list
    // Always lists EVERY character and EVERY connection even when the SVG shows the top 15.
    renderedMapListRows = [];
    const mapItems: HTMLLIElement[] = [];

    for (const character of rankedCharacters) {

      const li = document.createElement('li');
      li.className = 'whos-who-map-list-item';
      li.dataset.characterId = character.id;

      const isAiChar = character.source === 'ai';
      const isAiMerged = (character.aiMergedFrom?.length ?? 0) > 0;

      const nameRow = document.createElement('div');
      nameRow.className = 'whos-who-name-row';

      const nameHeading = document.createElement('h4');
      nameHeading.className = 'whos-who-map-list-name';
      nameHeading.tabIndex = -1;
      nameHeading.append(document.createTextNode(character.mainName));
      nameRow.append(nameHeading);

      const selectBtn = document.createElement('button');
      selectBtn.type = 'button';
      selectBtn.className = 'whos-who-inline-btn whos-who-map-select-btn';
      selectBtn.textContent = 'Highlight';
      selectBtn.setAttribute('aria-label', `Highlight ${character.mainName} on relationship map`);
      selectBtn.setAttribute('aria-pressed', String(activeCharacterId === character.id));
      selectBtn.addEventListener('click', () => {
        updateActiveCharacterId(activeCharacterId === character.id ? null : character.id);
        syncActiveRows();
      });
      nameRow.append(selectBtn);

      if (isAiChar || isAiMerged) {
        nameRow.append(createAiBadge(isAiChar ? 'character' : 'character merge'));
      }
      let removeCharBtn: HTMLButtonElement | null = null;
      let undoMergeBtn: HTMLButtonElement | null = null;
      if (isAiChar || character.source === 'user') {
        const removeCharButton = document.createElement('button');
        removeCharButton.type = 'button';
        removeCharButton.className = 'whos-who-inline-btn';
        removeCharButton.textContent = 'Remove';
        removeCharButton.setAttribute(
          'aria-label',
          isAiChar
            ? `Remove AI character ${character.mainName} from map`
            : `Remove character ${character.mainName} from map`,
        );
        removeCharButton.addEventListener('click', () => {
          callbacks.onRemoveAiCharacter?.(character);
        });
        removeCharBtn = removeCharButton;
        nameRow.append(removeCharButton);
      } else if (isAiMerged) {
        const undoMergeButton = document.createElement('button');
        undoMergeButton.type = 'button';
        undoMergeButton.className = 'whos-who-inline-btn';
        undoMergeButton.textContent = 'Undo merge';
        undoMergeButton.setAttribute('aria-label', `Undo merge for ${character.mainName}`);
        undoMergeButton.addEventListener('click', () => {
          callbacks.onUndoAiMerge?.(character);
        });
        undoMergeBtn = undoMergeButton;
        nameRow.append(undoMergeButton);
      }

      li.append(nameRow);

      const relationLinks: HTMLAnchorElement[] = [];
      const editRelBtns: Array<HTMLButtonElement | null> = [];
      const removeRelBtns: Array<HTMLButtonElement | null> = [];
      const relForms: Array<HTMLFormElement | null> = [];
      const clearRelErrors: Array<(() => void) | null> = [];
      const relations = character.relations ?? [];
      if (relations.length > 0) {
        const relList = document.createElement('ul');
        relList.className = 'whos-who-relations-list';
        relList.setAttribute('aria-label', `Connections for ${character.mainName}`);

        const encodedId = encodeURIComponent(character.id);
        for (let relIdx = 0; relIdx < relations.length; relIdx += 1) {
          const relation = relations[relIdx]!;
          const isAiRel = relation.source === 'ai';
          const isUserRel = relation.source === 'user';
          const relItem = document.createElement('li');
          relItem.className = 'whos-who-relation-item';
          if (isAiRel) {
            relItem.dataset.aiSource = 'ai';
          } else if (isUserRel) {
            relItem.dataset.aiSource = 'user';
          }

          const relLink = document.createElement('a');
          relLink.href = `#whos-who-map-relation-${encodedId}-${relIdx}`;
          relLink.className = 'whos-who-relation-link';
          relLink.dataset.characterId = character.id;
          relLink.dataset.relationKind = relation.kind;
          relLink.dataset.targetCharacterId = relation.targetCharacterId;

          const relationText = formatWhosWhoRelationText(relation);
          relLink.setAttribute(
            'aria-label',
            `${relationText} — ${relation.passage.sectionTitle}, for ${character.mainName}${isAiRel ? ' (AI-generated)' : ''}`,
          );

          const passageSpan = document.createElement('span');
          passageSpan.className = 'whos-who-relation-passage';
          passageSpan.append(document.createTextNode(` — ${relation.passage.sectionTitle}`));

          relLink.append(document.createTextNode(relationText), passageSpan);
          relLink.addEventListener('click', (event) => {
            event.preventDefault();
            callbacks.onSelectRelation?.(character, relation);
          });

          relItem.append(relLink);
          let editRelBtn: HTMLButtonElement | null = null;
          let removeRelBtn: HTMLButtonElement | null = null;
          let relForm: HTMLFormElement | null = null;
          let clearRelError: (() => void) | null = null;
          if (isAiRel || isUserRel) {
            const controls = createRelationEditControls({
              idPrefix: `whos-who-map-rel-${encodedId}-${relIdx}`,
              initialLabel: relation.label,
              source: isAiRel ? 'ai' : 'user',
              badgeContext: 'connection',
              editButtonAriaLabel: isAiRel
                ? `Edit AI connection ${relationText} for ${character.mainName}`
                : `Edit connection ${relationText} for ${character.mainName}`,
              removeButtonAriaLabel: isAiRel
                ? `Remove AI connection ${relationText} for ${character.mainName}`
                : `Remove connection ${relationText} for ${character.mainName}`,
              inputLabelText: `Edit connection label for ${character.mainName} and ${relation.targetName}`,
              container: mapList,
              onSave: (nextLabel) => {
                callbacks.onEditAiRelation?.(character, relation, nextLabel);
              },
              onRemove: () => {
                callbacks.onRemoveAiRelation?.(character, relation);
              },
            });
            editRelBtn = controls.editBtn;
            removeRelBtn = controls.removeBtn;
            relForm = controls.formEl;
            clearRelError = controls.clearError;
            relItem.append(controls.actionsEl, controls.formEl);
          }
          relList.append(relItem);
          relationLinks.push(relLink);
          editRelBtns.push(editRelBtn);
          removeRelBtns.push(removeRelBtn);
          relForms.push(relForm);
          clearRelErrors.push(clearRelError);
        }

        li.append(relList);
      } else {
        const noneEl = document.createElement('p');
        noneEl.className = 'whos-who-map-list-none';
        noneEl.textContent = 'No connections so far.';
        li.append(noneEl);
      }

      mapItems.push(li);
      renderedMapListRows.push({
        id: character.id,
        item: li,
        nameHeading,
        selectBtn,
        relationLinks,
        removeCharBtn,
        undoMergeBtn,
        editRelBtns,
        removeRelBtns,
        relForms,
        clearRelErrors,
      });
    }

    mapList.replaceChildren(...mapItems);
  };

  const renderFamilyView = (tree: WhosWhoFamilyTree): void => {
    const fontScale = getRootFontScale();
    const familySig = `${fontScale}\n${tree.families
      .map(
        (fam) =>
          `${fam.id}|${fam.name}|${fam.members
            .map((m) => `${m.id}:${m.name}:${m.generation}:${m.source ?? ''}:${m.aiMerged ? '1' : '0'}`)
            .join(',')}|${fam.links
            .map(
              (l) =>
                `${l.id}:${l.label}:${l.strength}:${l.source ?? ''}:${l.passage.sectionIndex}:${l.passage.characterOffset}:${l.passage.sectionTitle}`,
            )
            .join(';')}`,
      )
      .join('\n')}`;

    currentFamilyTree = tree;
    if (renderedFamilySignature === familySig) {
      syncPanelVisibility();
      return;
    }
    renderedFamilySignature = familySig;

    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    let focusedFamilyControl: {
      readonly key: string;
      readonly pairKey: string;
      readonly index: number;
      readonly kind: 'anchor' | 'edit' | 'remove';
    } | null = null;
    if (activeEl !== null) {
      for (let i = 0; i < renderedFamilyLinks.length; i += 1) {
        const entry = renderedFamilyLinks[i]!;
        if (entry.anchor === activeEl) {
          focusedFamilyControl = { key: entry.key, pairKey: entry.pairKey, index: i, kind: 'anchor' };
          break;
        }
        if (
          entry.editBtn === activeEl ||
          (entry.editForm !== null && entry.editForm.contains(activeEl))
        ) {
          focusedFamilyControl = { key: entry.key, pairKey: entry.pairKey, index: i, kind: 'edit' };
          break;
        }
        if (entry.removeBtn === activeEl) {
          focusedFamilyControl = { key: entry.key, pairKey: entry.pairKey, index: i, kind: 'remove' };
          break;
        }
      }
    }

    if (tree.families.length === 0) {
      renderedFamilyLinks = [];
      familySvg.replaceChildren();
      familyList.replaceChildren();
      syncPanelVisibility();
      if (focusedFamilyControl && !root.hidden) {
        heading.focus();
      }
      return;
    }

    // Stack family groups vertically in a single accessible SVG canvas
    const groupGap = Math.round(36 * fontScale);
    const headerHeight = Math.round(28 * fontScale);
    let totalWidth = Math.round(360 * fontScale);
    let totalHeight = 0;
    for (let i = 0; i < tree.families.length; i += 1) {
      const fam = tree.families[i]!;
      totalWidth = Math.max(totalWidth, Math.round(fam.width * fontScale * 100) / 100);
      totalHeight += headerHeight + Math.round(fam.height * fontScale * 100) / 100 + (i > 0 ? groupGap : 0);
    }
    totalHeight = Math.max(Math.round(140 * fontScale), Math.round((totalHeight + 12 * fontScale) * 100) / 100);

    familySvg.setAttribute('viewBox', `0 0 ${totalWidth} ${totalHeight}`);

    const titleEl = createSvgElement('title');
    titleEl.id = 'whos-who-family-title';
    titleEl.textContent = 'Family tree so far';

    const descEl = createSvgElement('desc');
    descEl.id = 'whos-who-family-desc';
    descEl.textContent = describeFamilyTree(tree);

    const groupsLayer = createSvgElement('g');
    groupsLayer.setAttribute('class', 'whos-who-family-groups');
    groupsLayer.setAttribute('aria-hidden', 'true');

    const headerH = Math.round(26 * fontScale);
    const labelH = Math.round(24 * fontScale);
    const pillH = Math.round(32 * fontScale);
    let yCursor = Math.round(8 * fontScale);
    for (const fam of tree.families) {
      const famWidth = fam.width * fontScale;
      const famHeight = fam.height * fontScale;
      const xOffset = Math.round(((totalWidth - famWidth) / 2) * 100) / 100;
      const famGroup = createSvgElement('g');
      famGroup.setAttribute('class', 'whos-who-family-group');
      famGroup.setAttribute('data-family-id', fam.id);

      const displayFamilyName = truncateSvgLabel(fam.name, 28);
      const headerW = Math.min(
        Math.round((totalWidth - 16 * fontScale) * 100) / 100,
        Math.round(estimateTextWidth(displayFamilyName, 8.4, 20, 96) * fontScale),
      );
      const headerFo = createSvgElement('foreignObject');
      headerFo.setAttribute(
        'x',
        String(Math.round(((totalWidth - headerW) / 2) * 100) / 100),
      );
      headerFo.setAttribute('y', String(yCursor));
      headerFo.setAttribute('width', String(headerW));
      headerFo.setAttribute('height', String(headerH));
      headerFo.append(createXhtmlDiv('whos-who-family-svg-heading', displayFamilyName));
      famGroup.append(headerFo);

      const treeYOffset = yCursor + headerHeight;

      for (const link of fam.links) {
        const isAiLink = link.source === 'ai';
        const edgeGroup = createSvgElement('g');
        edgeGroup.setAttribute(
          'class',
          `whos-who-family-edge whos-who-family-edge--${link.strength}${isAiLink ? ' whos-who-map-edge--ai' : ''}`,
        );
        edgeGroup.setAttribute('data-link-id', link.id);
        edgeGroup.setAttribute('data-strength', link.strength);
        if (isAiLink) {
          edgeGroup.setAttribute('data-ai-source', 'ai');
        }

        const line = createSvgElement('line');
        line.setAttribute('class', 'whos-who-family-edge-line');
        line.setAttribute('x1', String(Math.round((xOffset + link.sourceX * fontScale) * 100) / 100));
        line.setAttribute('y1', String(Math.round((treeYOffset + link.sourceY * fontScale) * 100) / 100));
        line.setAttribute('x2', String(Math.round((xOffset + link.targetX * fontScale) * 100) / 100));
        line.setAttribute('y2', String(Math.round((treeYOffset + link.targetY * fontScale) * 100) / 100));
        edgeGroup.append(line);

        const displayLabel = isAiLink
          ? `${truncateSvgLabel(link.label, 18)} (AI)`
          : truncateSvgLabel(link.label, 22);
        const labelW = Math.round(estimateTextWidth(displayLabel, 7.6, 16, 56) * fontScale);

        const labelFo = createSvgElement('foreignObject');
        labelFo.setAttribute(
          'x',
          String(Math.round((xOffset + link.labelX * fontScale - labelW / 2) * 100) / 100),
        );
        labelFo.setAttribute(
          'y',
          String(Math.round((treeYOffset + link.labelY * fontScale - labelH / 2) * 100) / 100),
        );
        labelFo.setAttribute('width', String(labelW));
        labelFo.setAttribute('height', String(labelH));
        labelFo.append(
          createXhtmlDiv(
            `whos-who-map-edge-label-pill${isAiLink ? ' whos-who-map-edge-label-pill--ai' : ''}`,
            displayLabel,
          ),
        );
        edgeGroup.append(labelFo);

        famGroup.append(edgeGroup);
      }

      for (const member of fam.members) {
        const isAiMember = member.source === 'ai' || member.aiMerged === true;
        const nodeGroup = createSvgElement('g');
        nodeGroup.setAttribute(
          'class',
          `whos-who-family-node${member.isWeakMember ? ' is-weak' : ''}${isAiMember ? ' whos-who-map-node--ai' : ''}`,
        );
        nodeGroup.setAttribute('data-character-id', member.id);
        if (isAiMember) {
          nodeGroup.setAttribute('data-ai-source', 'ai');
        }

        const displayName = isAiMember
          ? `${truncateSvgLabel(member.name, 14)} · AI`
          : truncateSvgLabel(member.name, 18);
        const pillW = Math.round(estimateTextWidth(displayName, 8.2, 24, 72) * fontScale);

        const nodeFo = createSvgElement('foreignObject');
        nodeFo.setAttribute(
          'x',
          String(Math.round((xOffset + member.x * fontScale - pillW / 2) * 100) / 100),
        );
        nodeFo.setAttribute(
          'y',
          String(Math.round((treeYOffset + member.y * fontScale - pillH / 2) * 100) / 100),
        );
        nodeFo.setAttribute('width', String(pillW));
        nodeFo.setAttribute('height', String(pillH));
        nodeFo.append(
          createXhtmlDiv(
            `whos-who-map-node-pill${isAiMember ? ' whos-who-map-node-pill--ai' : ''}`,
            displayName,
          ),
        );
        nodeGroup.append(nodeFo);

        famGroup.append(nodeGroup);
      }

      groupsLayer.append(famGroup);
      yCursor += headerHeight + Math.round(famHeight * 100) / 100 + groupGap;
    }

    familySvg.replaceChildren(titleEl, descEl, groupsLayer);

    // Equivalent screen-reader and keyboard-accessible family list with passage citations
    const famItems: HTMLLIElement[] = [];
    const nextFamilyLinks: Array<{
      readonly key: string;
      readonly pairKey: string;
      readonly anchor: HTMLAnchorElement;
      readonly editBtn: HTMLButtonElement | null;
      readonly removeBtn: HTMLButtonElement | null;
      readonly editForm: HTMLFormElement | null;
      readonly clearEditError: (() => void) | null;
    }> = [];
    for (const fam of tree.families) {
      const li = document.createElement('li');
      li.className = 'whos-who-map-list-item whos-who-family-list-item';
      li.dataset.familyId = fam.id;

      const famHeading = document.createElement('h4');
      famHeading.className = 'whos-who-map-list-name';
      famHeading.append(document.createTextNode(fam.name));
      li.append(famHeading);

      const membersSummary = document.createElement('p');
      membersSummary.className = 'whos-who-family-members';
      const membersLabel = document.createElement('span');
      membersLabel.className = 'whos-who-label';
      membersLabel.textContent = 'Members: ';
      membersSummary.append(membersLabel);
      for (let mIdx = 0; mIdx < fam.members.length; mIdx += 1) {
        const member = fam.members[mIdx]!;
        if (mIdx > 0) {
          membersSummary.append(document.createTextNode(', '));
        }
        membersSummary.append(document.createTextNode(member.name));
        const isAiChar = member.source === 'ai';
        const isAiMerged = member.aiMerged === true;
        if (isAiChar || isAiMerged) {
          membersSummary.append(
            document.createTextNode(' '),
            createAiBadge(isAiChar ? 'character' : 'character merge'),
          );
        }
      }
      li.append(membersSummary);

      const linksList = document.createElement('ul');
      linksList.className = 'whos-who-relations-list';
      linksList.setAttribute('aria-label', `Family links in ${fam.name}`);

      const encodedFamId = encodeURIComponent(fam.id);
      for (let idx = 0; idx < fam.links.length; idx += 1) {
        const link = fam.links[idx]!;
        const isAiLink = link.source === 'ai';
        const isUserLink = link.source === 'user';
        const linkItem = document.createElement('li');
        linkItem.className = 'whos-who-relation-item';
        if (isAiLink) {
          linkItem.dataset.aiSource = 'ai';
        } else if (isUserLink) {
          linkItem.dataset.aiSource = 'user';
        }

        const anchor = document.createElement('a');
        anchor.href = `#whos-who-family-${encodedFamId}-${idx}`;
        anchor.className = 'whos-who-relation-link';
        anchor.dataset.familyLinkStrength = link.strength;
        anchor.dataset.sourceCharacterId = link.sourceId;
        anchor.dataset.targetCharacterId = link.targetId;

        const summaryText = `${link.sourceName} and ${link.targetName}: ${link.label}`;
        anchor.setAttribute(
          'aria-label',
          `${summaryText} — ${link.passage.sectionTitle}, passage${isAiLink ? ' (AI-generated)' : ''}`,
        );

        const passageSpan = document.createElement('span');
        passageSpan.className = 'whos-who-relation-passage';
        passageSpan.append(document.createTextNode(` — ${link.passage.sectionTitle}`));

        anchor.append(document.createTextNode(summaryText), passageSpan);
        anchor.addEventListener('click', (event) => {
          event.preventDefault();
          callbacks.onSelectPassage?.(summaryText, link.passage, link.sourceId);
        });

        linkItem.append(anchor);
        let editBtn: HTMLButtonElement | null = null;
        let removeBtn: HTMLButtonElement | null = null;
        let editForm: HTMLFormElement | null = null;
        let clearEditError: (() => void) | null = null;
        if (isAiLink || isUserLink) {
          const controls = createRelationEditControls({
            idPrefix: `whos-who-family-link-${encodedFamId}-${idx}`,
            initialLabel: link.label,
            source: isAiLink ? 'ai' : 'user',
            badgeContext: 'family link',
            editButtonAriaLabel: isAiLink
              ? `Edit AI family link ${summaryText}`
              : `Edit family link ${summaryText}`,
            removeButtonAriaLabel: isAiLink
              ? `Remove AI family link ${summaryText}`
              : `Remove family link ${summaryText}`,
            inputLabelText: `Edit family link label for ${link.sourceName} and ${link.targetName}`,
            container: familyList,
            onSave: (nextLabel) => {
              callbacks.onEditAiFamilyLink?.(link, nextLabel);
            },
            onRemove: () => {
              callbacks.onRemoveAiFamilyLink?.(link);
            },
          });
          editBtn = controls.editBtn;
          removeBtn = controls.removeBtn;
          editForm = controls.formEl;
          clearEditError = controls.clearError;
          linkItem.append(controls.actionsEl, controls.formEl);
        }
        nextFamilyLinks.push({
          key: `${fam.id}:${link.sourceId}:${link.targetId}:${link.label}:${link.passage.sectionIndex}:${link.passage.characterOffset}`,
          pairKey: `${fam.id}:${link.sourceId}:${link.targetId}`,
          anchor,
          editBtn,
          removeBtn,
          editForm,
          clearEditError,
        });
        linksList.append(linkItem);
      }

      li.append(linksList);
      famItems.push(li);
    }

    renderedFamilyLinks = nextFamilyLinks;
    familyList.replaceChildren(...famItems);
    syncPanelVisibility();

    if (focusedFamilyControl && !root.hidden && !familyPanel.hidden) {
      const replacement =
        renderedFamilyLinks.find((entry) => entry.key === focusedFamilyControl.key) ??
        renderedFamilyLinks.find((entry) => entry.pairKey === focusedFamilyControl.pairKey);
      if (replacement) {
        if (focusedFamilyControl.kind === 'edit') {
          (replacement.editBtn ?? replacement.anchor).focus();
        } else if (focusedFamilyControl.kind === 'remove') {
          (replacement.removeBtn ?? replacement.anchor).focus();
        } else {
          replacement.anchor.focus();
        }
      } else {
        const fallback =
          renderedFamilyLinks[Math.min(focusedFamilyControl.index, renderedFamilyLinks.length - 1)];
        if (fallback) {
          fallback.anchor.focus();
        } else {
          heading.focus();
        }
      }
    }
  };

  const renderTimelineView = (timeline: StoryTimeline): void => {
    const timelineSig = timeline.chapters
      .map(
        (ch) =>
          `${ch.sectionIndex}|${ch.sectionTitle}|${ch.firstAppearances
            .map(
              (a) =>
                `${a.characterId}:${a.name}:${a.passage.characterOffset}:${a.source ?? ''}:${a.aiMerged ? '1' : '0'}`,
            )
            .join(',')}|${ch.mainSpeakers
            .map(
              (s) =>
                `${s.characterId}:${s.name}:${s.quoteCount}:${s.passage.characterOffset}:${s.source ?? ''}:${s.aiMerged ? '1' : '0'}:${s.hasAiAttribution ? '1' : '0'}`,
            )
            .join(',')}|${ch.events
            .map((e) => `${e.passage.characterOffset}:${e.text}`)
            .join(';')}`,
      )
      .join('\n');

    currentTimeline = timeline;
    if (renderedTimelineSignature === timelineSig) {
      syncPanelVisibility();
      return;
    }
    renderedTimelineSignature = timelineSig;

    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    const focusedTimelineLink =
      activeEl !== null ? (renderedTimelineLinks.find((entry) => entry.anchor === activeEl) ?? null) : null;

    if (timeline.chapters.length === 0) {
      renderedTimelineLinks = [];
      timelineList.replaceChildren();
      syncPanelVisibility();
      if (focusedTimelineLink && !root.hidden) {
        heading.focus();
      }
      return;
    }

    const chapterItems: HTMLLIElement[] = [];
    const nextTimelineLinks: Array<{
      readonly key: string;
      readonly sectionIndex: number;
      readonly kind: 'first-appearance' | 'speaker' | 'event';
      readonly anchor: HTMLAnchorElement;
    }> = [];
    for (let chapterIdx = 0; chapterIdx < timeline.chapters.length; chapterIdx += 1) {
      const chapter = timeline.chapters[chapterIdx]!;
      const li = document.createElement('li');
      li.className = 'whos-who-timeline-item';
      li.dataset.sectionIndex = String(chapter.sectionIndex);

      const chHeading = document.createElement('h3');
      chHeading.className = 'whos-who-timeline-chapter';
      chHeading.append(document.createTextNode(chapter.sectionTitle));
      li.append(chHeading);

      let hasDetails = false;

      if (chapter.firstAppearances.length > 0) {
        hasDetails = true;
        const section = document.createElement('div');
        section.className = 'whos-who-timeline-group';

        const subHeading = document.createElement('h4');
        const subId = `whos-who-timeline-first-${chapterIdx}`;
        subHeading.id = subId;
        subHeading.className = 'whos-who-relations-heading';
        subHeading.textContent = 'First appearances';

        const ul = document.createElement('ul');
        ul.className = 'whos-who-relations-list';
        ul.setAttribute('aria-labelledby', subId);

        for (let idx = 0; idx < chapter.firstAppearances.length; idx += 1) {
          const item = chapter.firstAppearances[idx]!;
          const isAiChar = item.source === 'ai';
          const isAiMerged = item.aiMerged === true;
          const isAiItem = isAiChar || isAiMerged;
          const itemLi = document.createElement('li');
          itemLi.className = 'whos-who-relation-item';
          if (isAiItem) {
            itemLi.dataset.aiSource = 'ai';
          }

          const a = document.createElement('a');
          a.href = `#whos-who-timeline-first-${chapterIdx}-${idx}`;
          a.className = 'whos-who-relation-link';
          a.dataset.timelineKind = 'first-appearance';
          a.dataset.characterId = item.characterId;
          a.setAttribute(
            'aria-label',
            `First appearance of ${item.name} in ${item.passage.sectionTitle}${isAiItem ? ' (AI-generated)' : ''}`,
          );
          a.append(document.createTextNode(item.name));
          a.addEventListener('click', (event) => {
            event.preventDefault();
            callbacks.onSelectPassage?.(
              `first appearance of ${item.name}`,
              item.passage,
              item.characterId,
            );
          });
          nextTimelineLinks.push({
            key: `${chapter.sectionIndex}:first-appearance:${item.characterId}:${item.passage.characterOffset}`,
            sectionIndex: chapter.sectionIndex,
            kind: 'first-appearance',
            anchor: a,
          });

          itemLi.append(a);
          if (isAiItem) {
            itemLi.append(createAiBadge(isAiChar ? 'character' : 'character merge', { decorative: true }));
          }
          ul.append(itemLi);
        }

        section.append(subHeading, ul);
        li.append(section);
      }

      if (chapter.mainSpeakers.length > 0) {
        hasDetails = true;
        const section = document.createElement('div');
        section.className = 'whos-who-timeline-group';

        const subHeading = document.createElement('h4');
        const subId = `whos-who-timeline-speakers-${chapterIdx}`;
        subHeading.id = subId;
        subHeading.className = 'whos-who-relations-heading';
        subHeading.textContent = 'Main speakers';

        const ul = document.createElement('ul');
        ul.className = 'whos-who-relations-list';
        ul.setAttribute('aria-labelledby', subId);

        for (let idx = 0; idx < chapter.mainSpeakers.length; idx += 1) {
          const speaker = chapter.mainSpeakers[idx]!;
          const isAiChar = speaker.source === 'ai';
          const isAiMerged = speaker.aiMerged === true;
          const hasAiAttribution = speaker.hasAiAttribution === true;
          const isAiSpeaker = isAiChar || isAiMerged || hasAiAttribution;
          const itemLi = document.createElement('li');
          itemLi.className = 'whos-who-relation-item';
          if (isAiSpeaker) {
            itemLi.dataset.aiSource = 'ai';
          }

          const quoteWord = speaker.quoteCount === 1 ? 'quote' : 'quotes';
          const text = `${speaker.name} (${speaker.quoteCount} ${quoteWord})`;

          const a = document.createElement('a');
          a.href = `#whos-who-timeline-speaker-${chapterIdx}-${idx}`;
          a.className = 'whos-who-relation-link';
          a.dataset.timelineKind = 'speaker';
          a.dataset.characterId = speaker.characterId;
          a.setAttribute(
            'aria-label',
            `${text} in ${speaker.passage.sectionTitle}${isAiSpeaker ? ' (AI-generated)' : ''}`,
          );
          a.append(document.createTextNode(text));
          a.addEventListener('click', (event) => {
            event.preventDefault();
            callbacks.onSelectPassage?.(
              `dialogue by ${speaker.name}`,
              speaker.passage,
              speaker.characterId,
            );
          });
          nextTimelineLinks.push({
            key: `${chapter.sectionIndex}:speaker:${speaker.characterId}:${speaker.passage.characterOffset}`,
            sectionIndex: chapter.sectionIndex,
            kind: 'speaker',
            anchor: a,
          });

          itemLi.append(a);
          if (isAiSpeaker) {
            itemLi.append(
              createAiBadge(
                hasAiAttribution
                  ? 'speaker attribution'
                  : isAiChar
                    ? 'character'
                    : 'character merge',
                { decorative: true },
              ),
            );
          }
          ul.append(itemLi);
        }

        section.append(subHeading, ul);
        li.append(section);
      }

      if (chapter.events.length > 0) {
        hasDetails = true;
        const section = document.createElement('div');
        section.className = 'whos-who-timeline-group';

        const subHeading = document.createElement('h4');
        const subId = `whos-who-timeline-events-${chapterIdx}`;
        subHeading.id = subId;
        subHeading.className = 'whos-who-relations-heading';
        subHeading.textContent = 'Events from the text';

        const ul = document.createElement('ul');
        ul.className = 'whos-who-relations-list whos-who-timeline-events';
        ul.setAttribute('aria-labelledby', subId);

        for (let idx = 0; idx < chapter.events.length; idx += 1) {
          const ev = chapter.events[idx]!;
          const itemLi = document.createElement('li');
          itemLi.className = 'whos-who-relation-item';

          const a = document.createElement('a');
          a.href = `#whos-who-timeline-event-${chapterIdx}-${idx}`;
          a.className = 'whos-who-relation-link whos-who-timeline-event-link';
          a.dataset.timelineKind = 'event';
          a.setAttribute('aria-label', `Passage in ${ev.passage.sectionTitle}: ${ev.text}`);
          a.append(document.createTextNode(ev.text));
          a.addEventListener('click', (event) => {
            event.preventDefault();
            callbacks.onSelectPassage?.(
              `event in ${ev.passage.sectionTitle}`,
              ev.passage,
              null,
            );
          });
          nextTimelineLinks.push({
            key: `${chapter.sectionIndex}:event:${ev.passage.characterOffset}:${ev.text}`,
            sectionIndex: chapter.sectionIndex,
            kind: 'event',
            anchor: a,
          });

          itemLi.append(a);
          ul.append(itemLi);
        }

        section.append(subHeading, ul);
        li.append(section);
      }

      if (!hasDetails) {
        const noneEl = document.createElement('p');
        noneEl.className = 'whos-who-map-list-none';
        noneEl.textContent = 'No new characters, speakers, or events in this section so far.';
        li.append(noneEl);
      }

      chapterItems.push(li);
    }

    renderedTimelineLinks = nextTimelineLinks;
    timelineList.replaceChildren(...chapterItems);
    syncPanelVisibility();

    if (focusedTimelineLink && !root.hidden && !timelinePanel.hidden) {
      const replacement =
        renderedTimelineLinks.find((entry) => entry.key === focusedTimelineLink.key) ??
        renderedTimelineLinks.find(
          (entry) =>
            entry.sectionIndex === focusedTimelineLink.sectionIndex &&
            entry.kind === focusedTimelineLink.kind,
        ) ??
        renderedTimelineLinks.find((entry) => entry.sectionIndex === focusedTimelineLink.sectionIndex) ??
        renderedTimelineLinks[0];
      if (replacement) {
        replacement.anchor.focus();
      } else {
        heading.focus();
      }
    }
  };

  mapShowAllButton.addEventListener('click', () => {
    showAllMapNodes = !showAllMapNodes;
    if (currentCharacters.length > 0) {
      renderMapView(currentCharacters);
      syncActiveRows();
    }
  });

  const renderListItems = (characters: readonly WhosWhoCharacter[]): void => {
    const orderedCharacters = sortWhosWhoCharacters(characters, sortOrder);
    renderedRows = [];
    const items: HTMLLIElement[] = [];
    for (const character of orderedCharacters) {
      const li = document.createElement('li');
      li.className = 'whos-who-item';
      li.dataset.characterId = character.id;

      const isAiChar = character.source === 'ai';
      const canEditOrRemoveChar = isAiChar || character.source === 'user';
      const isAiMerged = (character.aiMergedFrom?.length ?? 0) > 0;
      if (isAiChar || isAiMerged) {
        li.dataset.aiSource = 'ai';
      }

      const nameRow = document.createElement('div');
      nameRow.className = 'whos-who-name-row';

      const nameHeading = document.createElement('h3');
      nameHeading.className = 'whos-who-name';
      nameHeading.tabIndex = -1;
      nameHeading.append(document.createTextNode(character.mainName));
      nameRow.append(nameHeading);

      if (isAiChar || isAiMerged) {
        nameRow.append(createAiBadge(isAiChar ? 'character' : 'character merge'));
      }
      li.append(nameRow);

      const encodedId = encodeURIComponent(character.id);
      let editNameBtn: HTMLButtonElement | null = null;
      let removeCharBtn: HTMLButtonElement | null = null;
      let undoMergeBtn: HTMLButtonElement | null = null;
      let renameForm: HTMLFormElement | null = null;
      let clearRenameError: (() => void) | null = null;
      let editDescBtn: HTMLButtonElement | null = null;
      let removeDescBtn: HTMLButtonElement | null = null;
      let descForm: HTMLFormElement | null = null;
      let clearDescError: (() => void) | null = null;

      if (canEditOrRemoveChar || isAiMerged) {
        const charActions = document.createElement('div');
        charActions.className = 'whos-who-ai-actions';
        if (canEditOrRemoveChar) {
          const renameFormId = `whos-who-rename-form-${encodedId}`;
          const editNameButton = document.createElement('button');
          editNameButton.type = 'button';
          editNameButton.className = 'whos-who-inline-btn';
          editNameButton.textContent = 'Edit name';
          editNameButton.setAttribute('aria-label', `Edit name for ${character.mainName}`);
          editNameButton.setAttribute('aria-controls', renameFormId);
          editNameButton.setAttribute('aria-expanded', 'false');
          editNameBtn = editNameButton;

          const removeCharButton = document.createElement('button');
          removeCharButton.type = 'button';
          removeCharButton.className = 'whos-who-inline-btn';
          removeCharButton.textContent = 'Remove';
          removeCharButton.setAttribute(
            'aria-label',
            isAiChar ? `Remove AI character ${character.mainName}` : `Remove character ${character.mainName}`,
          );
          removeCharButton.addEventListener('click', () => {
            callbacks.onRemoveAiCharacter?.(character);
          });
          removeCharBtn = removeCharButton;

          const renameFormEl = document.createElement('form');
          renameFormEl.id = renameFormId;
          renameFormEl.className = 'whos-who-edit-form';
          renameFormEl.hidden = true;
          renameForm = renameFormEl;

          const renameInputId = `whos-who-rename-${encodedId}`;
          const renameErrorId = `whos-who-rename-error-${encodedId}`;
          const renameLabel = document.createElement('label');
          renameLabel.htmlFor = renameInputId;
          renameLabel.className = 'sr-only';
          renameLabel.textContent = `Correct name for ${character.mainName}`;

          const renameInput = document.createElement('input');
          renameInput.id = renameInputId;
          renameInput.type = 'text';
          renameInput.className = 'whos-who-edit-input';
          renameInput.value = character.mainName;

          const renameError = document.createElement('p');
          renameError.id = renameErrorId;
          renameError.className = 'whos-who-edit-error';
          renameError.setAttribute('role', 'alert');
          renameError.hidden = true;

          const resetRenameValidation = (): void => {
            renameError.textContent = '';
            renameError.hidden = true;
            renameInput.removeAttribute('aria-invalid');
            renameInput.removeAttribute('aria-describedby');
          };
          clearRenameError = resetRenameValidation;

          const showRenameValidation = (message: string): void => {
            renameError.textContent = message;
            renameError.hidden = false;
            renameInput.setAttribute('aria-invalid', 'true');
            renameInput.setAttribute('aria-describedby', renameErrorId);
          };

          renameInput.addEventListener('input', () => {
            if (renameInput.value.trim().length > 0) {
              resetRenameValidation();
            }
          });

          const renameSave = document.createElement('button');
          renameSave.type = 'submit';
          renameSave.className = 'whos-who-inline-btn whos-who-inline-btn--primary';
          renameSave.textContent = 'Save';

          const renameCancel = document.createElement('button');
          renameCancel.type = 'button';
          renameCancel.className = 'whos-who-inline-btn';
          renameCancel.textContent = 'Cancel';
          renameCancel.addEventListener('click', () => {
            resetRenameValidation();
            renameFormEl.hidden = true;
            editNameButton.setAttribute('aria-expanded', 'false');
            editNameButton.focus();
          });

          renameFormEl.addEventListener('submit', (event) => {
            event.preventDefault();
            const nextName = renameInput.value.trim();
            if (nextName.length === 0) {
              showRenameValidation('Enter a character name before saving.');
              renameInput.focus();
              return;
            }
            resetRenameValidation();
            callbacks.onRenameAiCharacter?.(character, nextName);
            renameFormEl.hidden = true;
            editNameButton.setAttribute('aria-expanded', 'false');
            if (list.contains(editNameButton)) {
              editNameButton.focus();
            }
          });

          editNameButton.addEventListener('click', () => {
            if (!renameFormEl.hidden) {
              resetRenameValidation();
              renameFormEl.hidden = true;
              editNameButton.setAttribute('aria-expanded', 'false');
              editNameButton.focus();
              return;
            }
            closeOpenEditForms();
            resetRenameValidation();
            renameInput.value = character.mainName;
            renameFormEl.hidden = false;
            editNameButton.setAttribute('aria-expanded', 'true');
            renameInput.focus();
          });

          renameFormEl.append(renameLabel, renameInput, renameError, renameSave, renameCancel);
          charActions.append(editNameButton, removeCharButton);
          li.append(charActions, renameFormEl);
        } else if (isAiMerged) {
          const undoMergeButton = document.createElement('button');
          undoMergeButton.type = 'button';
          undoMergeButton.className = 'whos-who-inline-btn';
          undoMergeButton.textContent = 'Undo merge';
          undoMergeButton.setAttribute('aria-label', `Undo merge for ${character.mainName}`);
          undoMergeButton.addEventListener('click', () => {
            callbacks.onUndoAiMerge?.(character);
          });
          undoMergeBtn = undoMergeButton;
          charActions.append(undoMergeButton);
          li.append(charActions);
        }
      }

      if (character.descriptionSoFar) {
        const descBlock = document.createElement('div');
        descBlock.className = 'whos-who-description-block';

        const descEl = document.createElement('p');
        descEl.className = 'whos-who-description';
        descEl.dataset.descriptionSource = character.descriptionSource ?? 'rules';

        if (character.descriptionSource === 'ai') {
          descEl.append(createAiBadge('description'), document.createTextNode(' '));
        } else if (character.descriptionSource === 'user') {
          const editedBadge = document.createElement('span');
          editedBadge.className = 'whos-who-edited-badge';
          editedBadge.textContent = 'Edited';
          descEl.append(editedBadge, document.createTextNode(' '));
        }
        descEl.append(document.createTextNode(withoutAliasSentence(character)));
        descBlock.append(descEl);

        if (character.descriptionSource === 'ai' || character.descriptionSource === 'user') {
          const descActions = document.createElement('div');
          descActions.className = 'whos-who-ai-actions';

          const descFormId = `whos-who-desc-form-${encodedId}`;
          const editDescButton = document.createElement('button');
          editDescButton.type = 'button';
          editDescButton.className = 'whos-who-inline-btn';
          editDescButton.textContent = 'Edit';
          editDescButton.setAttribute('aria-label', `Edit description for ${character.mainName}`);
          editDescButton.setAttribute('aria-controls', descFormId);
          editDescButton.setAttribute('aria-expanded', 'false');
          editDescBtn = editDescButton;

          const removeDescButton = document.createElement('button');
          removeDescButton.type = 'button';
          removeDescButton.className = 'whos-who-inline-btn';
          removeDescButton.textContent = 'Remove';
          removeDescButton.setAttribute('aria-label', `Remove description for ${character.mainName}`);
          removeDescButton.addEventListener('click', () => {
            callbacks.onRemoveAiDescription?.(character);
          });
          removeDescBtn = removeDescButton;

          const descFormEl = document.createElement('form');
          descFormEl.id = descFormId;
          descFormEl.className = 'whos-who-edit-form';
          descFormEl.hidden = true;
          descForm = descFormEl;

          const descInputId = `whos-who-desc-${encodedId}`;
          const descErrorId = `whos-who-desc-error-${encodedId}`;
          const descLabel = document.createElement('label');
          descLabel.htmlFor = descInputId;
          descLabel.className = 'sr-only';
          descLabel.textContent = `Edit description for ${character.mainName}`;

          const descInput = document.createElement('input');
          descInput.id = descInputId;
          descInput.type = 'text';
          descInput.className = 'whos-who-edit-input';
          descInput.value = character.descriptionSoFar;

          const descError = document.createElement('p');
          descError.id = descErrorId;
          descError.className = 'whos-who-edit-error';
          descError.setAttribute('role', 'alert');
          descError.hidden = true;

          const resetDescValidation = (): void => {
            descError.textContent = '';
            descError.hidden = true;
            descInput.removeAttribute('aria-invalid');
            descInput.removeAttribute('aria-describedby');
          };
          clearDescError = resetDescValidation;

          const showDescValidation = (message: string): void => {
            descError.textContent = message;
            descError.hidden = false;
            descInput.setAttribute('aria-invalid', 'true');
            descInput.setAttribute('aria-describedby', descErrorId);
          };

          descInput.addEventListener('input', () => {
            if (descInput.value.trim().length > 0) {
              resetDescValidation();
            }
          });

          const descSave = document.createElement('button');
          descSave.type = 'submit';
          descSave.className = 'whos-who-inline-btn whos-who-inline-btn--primary';
          descSave.textContent = 'Save';

          const descCancel = document.createElement('button');
          descCancel.type = 'button';
          descCancel.className = 'whos-who-inline-btn';
          descCancel.textContent = 'Cancel';
          descCancel.addEventListener('click', () => {
            resetDescValidation();
            descFormEl.hidden = true;
            editDescButton.setAttribute('aria-expanded', 'false');
            editDescButton.focus();
          });

          descFormEl.addEventListener('submit', (event) => {
            event.preventDefault();
            const nextDesc = descInput.value.trim();
            if (nextDesc.length === 0) {
              showDescValidation('Enter a description before saving.');
              descInput.focus();
              return;
            }
            resetDescValidation();
            callbacks.onCorrectAiDescription?.(character, nextDesc);
            descFormEl.hidden = true;
            editDescButton.setAttribute('aria-expanded', 'false');
            if (list.contains(editDescButton)) {
              editDescButton.focus();
            }
          });

          editDescButton.addEventListener('click', () => {
            if (!descFormEl.hidden) {
              resetDescValidation();
              descFormEl.hidden = true;
              editDescButton.setAttribute('aria-expanded', 'false');
              editDescButton.focus();
              return;
            }
            closeOpenEditForms();
            resetDescValidation();
            descInput.value = character.descriptionSoFar ?? '';
            descFormEl.hidden = false;
            editDescButton.setAttribute('aria-expanded', 'true');
            descInput.focus();
          });

          descFormEl.append(descLabel, descInput, descError, descSave, descCancel);
          descActions.append(editDescButton, removeDescButton);
          descBlock.append(descActions, descFormEl);
        }

        li.append(descBlock);
      }

      if (character.aliases.length > 0) {
        const aliasesEl = document.createElement('p');
        aliasesEl.className = 'whos-who-aliases';

        const aliasLabel = document.createElement('span');
        aliasLabel.className = 'whos-who-label';
        aliasLabel.textContent = 'Other names: ';

        aliasesEl.append(aliasLabel, document.createTextNode(character.aliases.join(', ')));
        li.append(aliasesEl);
      }

      const appearances = document.createElement('div');
      appearances.className = 'whos-who-appearances';

      const firstLink = document.createElement('a');
      firstLink.href = `#whos-who-first-${encodedId}`;
      firstLink.className = 'whos-who-appearance-link';
      firstLink.dataset.characterId = character.id;
      firstLink.dataset.appearance = 'first';
      firstLink.setAttribute(
        'aria-label',
        `First appearance: ${character.firstAppearance.sectionTitle} (${character.mainName})`,
      );
      const firstLabel = document.createElement('span');
      firstLabel.className = 'whos-who-appearance-kind';
      firstLabel.textContent = 'First appearance: ';
      firstLink.append(firstLabel, document.createTextNode(character.firstAppearance.sectionTitle));
      firstLink.addEventListener('click', (event) => {
        event.preventDefault();
        callbacks.onSelectAppearance(character, 'first', character.firstAppearance);
      });

      const lastLink = document.createElement('a');
      lastLink.href = `#whos-who-last-${encodedId}`;
      lastLink.className = 'whos-who-appearance-link';
      lastLink.dataset.characterId = character.id;
      lastLink.dataset.appearance = 'last';
      lastLink.setAttribute(
        'aria-label',
        `Last appearance so far: ${character.lastAppearance.sectionTitle} (${character.mainName})`,
      );
      const lastLabel = document.createElement('span');
      lastLabel.className = 'whos-who-appearance-kind';
      lastLabel.textContent = 'Last appearance so far: ';
      lastLink.append(lastLabel, document.createTextNode(character.lastAppearance.sectionTitle));
      lastLink.addEventListener('click', (event) => {
        event.preventDefault();
        callbacks.onSelectAppearance(character, 'last', character.lastAppearance);
      });

      appearances.append(firstLink, lastLink);
      li.append(appearances);

      const relationLinks: HTMLAnchorElement[] = [];
      const editRelBtns: Array<HTMLButtonElement | null> = [];
      const removeRelBtns: Array<HTMLButtonElement | null> = [];
      const relForms: Array<HTMLFormElement | null> = [];
      const clearRelErrors: Array<(() => void) | null> = [];
      const relations = character.relations ?? [];
      if (relations.length > 0) {
        const relationsSection = document.createElement('div');
        relationsSection.className = 'whos-who-relations';

        const relationsHeading = document.createElement('h4');
        const relHeadingId = `whos-who-relations-heading-${encodedId}`;
        relationsHeading.id = relHeadingId;
        relationsHeading.className = 'whos-who-relations-heading';
        relationsHeading.textContent = 'Relations so far';

        const relationsList = document.createElement('ul');
        relationsList.className = 'whos-who-relations-list';
        relationsList.setAttribute('aria-labelledby', relHeadingId);

        for (let relIdx = 0; relIdx < relations.length; relIdx += 1) {
          const relation = relations[relIdx]!;
          const isAiRel = relation.source === 'ai';
          const isUserRel = relation.source === 'user';
          const relItem = document.createElement('li');
          relItem.className = 'whos-who-relation-item';
          if (isAiRel) {
            relItem.dataset.aiSource = 'ai';
          } else if (isUserRel) {
            relItem.dataset.aiSource = 'user';
          }

          const relLink = document.createElement('a');
          relLink.href = `#whos-who-relation-${encodedId}-${relIdx}`;
          relLink.className = 'whos-who-relation-link';
          relLink.dataset.characterId = character.id;
          relLink.dataset.relationKind = relation.kind;
          relLink.dataset.targetCharacterId = relation.targetCharacterId;

          const relationText = formatWhosWhoRelationText(relation);
          relLink.setAttribute(
            'aria-label',
            `${relationText} — ${relation.passage.sectionTitle}, for ${character.mainName}${isAiRel ? ' (AI-generated)' : ''}`,
          );

          const passageSpan = document.createElement('span');
          passageSpan.className = 'whos-who-relation-passage';
          passageSpan.append(document.createTextNode(` — ${relation.passage.sectionTitle}`));

          relLink.append(document.createTextNode(relationText), passageSpan);
          relLink.addEventListener('click', (event) => {
            event.preventDefault();
            callbacks.onSelectRelation?.(character, relation);
          });

          relItem.append(relLink);
          let editRelBtn: HTMLButtonElement | null = null;
          let removeRelBtn: HTMLButtonElement | null = null;
          let relForm: HTMLFormElement | null = null;
          let clearRelError: (() => void) | null = null;
          if (isAiRel || isUserRel) {
            const controls = createRelationEditControls({
              idPrefix: `whos-who-list-rel-${encodedId}-${relIdx}`,
              initialLabel: relation.label,
              source: isAiRel ? 'ai' : 'user',
              badgeContext: 'connection',
              editButtonAriaLabel: isAiRel
                ? `Edit AI connection ${relationText} for ${character.mainName}`
                : `Edit connection ${relationText} for ${character.mainName}`,
              removeButtonAriaLabel: isAiRel
                ? `Remove AI connection ${relationText} for ${character.mainName}`
                : `Remove connection ${relationText} for ${character.mainName}`,
              inputLabelText: `Edit connection label for ${character.mainName} and ${relation.targetName}`,
              container: list,
              onSave: (nextLabel) => {
                callbacks.onEditAiRelation?.(character, relation, nextLabel);
              },
              onRemove: () => {
                callbacks.onRemoveAiRelation?.(character, relation);
              },
            });
            editRelBtn = controls.editBtn;
            removeRelBtn = controls.removeBtn;
            relForm = controls.formEl;
            clearRelError = controls.clearError;
            relItem.append(controls.actionsEl, controls.formEl);
          }
          relationsList.append(relItem);
          relationLinks.push(relLink);
          editRelBtns.push(editRelBtn);
          removeRelBtns.push(removeRelBtn);
          relForms.push(relForm);
          clearRelErrors.push(clearRelError);
        }

        relationsSection.append(relationsHeading, relationsList);
        li.append(relationsSection);
      }

      items.push(li);
      renderedRows.push({
        id: character.id,
        item: li,
        nameHeading,
        firstLink,
        lastLink,
        relationLinks,
        editNameBtn,
        removeCharBtn,
        undoMergeBtn,
        renameForm,
        clearRenameError,
        editDescBtn,
        removeDescBtn,
        descForm,
        clearDescError,
        editRelBtns,
        removeRelBtns,
        relForms,
        clearRelErrors,
      });
    }

    list.replaceChildren(...items);
  };

  const setSortOrder = (nextOrder: WhosWhoSortOrder): void => {
    const normalized: WhosWhoSortOrder =
      nextOrder === 'first-appearance' ? 'first-appearance' : 'importance';
    if (sortOrder === normalized) {
      return;
    }
    sortOrder = normalized;
    sortSelect.value = normalized;
    if (currentCharacters.length > 0) {
      renderListItems(currentCharacters);
      syncActiveRows();
    }
  };

  sortSelect.addEventListener('change', () => {
    const val = sortSelect.value === 'first-appearance' ? 'first-appearance' : 'importance';
    setSortOrder(val);
  });

  const syncSvgFontScale = (): void => {
    const fontScale = getRootFontScale();
    if (currentCharacters.length > 0 && renderedMapFontScale !== fontScale) {
      renderMapView(currentCharacters);
      syncActiveRows();
    }
    if (currentFamilyTree.families.length > 0) {
      renderFamilyView(currentFamilyTree);
    }
  };

  if (typeof ResizeObserver === 'function') {
    const fontScaleObserver = new ResizeObserver(() => {
      if (!root.hidden) {
        syncSvgFontScale();
      }
    });
    fontScaleObserver.observe(root);
    fontScaleObserver.observe(header);
  }

  return {
    root,
    heading,
    count,
    loadingState,
    emptyState,
    list,
    sortSelect,
    mapSvg,
    mapList,
    mapShowAllButton,
    familySvg,
    familyList,
    timelineList,
    illustrationsList,
    getActiveTab(): WhosWhoViewTab {
      return activeTab;
    },
    setActiveTab,
    getSortOrder(): WhosWhoSortOrder {
      return sortOrder;
    },
    setSortOrder,
    setHidden(hidden: boolean): void {
      root.hidden = hidden;
      if (hidden) {
        closeOpenEditForms();
      } else {
        syncSvgFontScale();
      }
    },
    setLoading(loading: boolean): void {
      loadingState.hidden = !loading;
      if (renderedRows.length === 0) {
        syncPanelVisibility();
      }
    },
    setAiStatus(state: WhosWhoAiStatusState): void {
      if (!state.enabled && state.requestCount === 0) {
        aiStatus.hidden = true;
        aiStatus.removeAttribute('data-fallback');
        aiStatus.replaceChildren();
        aiStatus.textContent = '';
        return;
      }
      aiStatus.hidden = false;
      const fallback = state.enabled ? (state.fallback ?? 'none') : 'none';
      const formatted = formatWhosWhoAiStatus({
        ...state,
        fallback,
      });
      if (fallback !== 'none') {
        aiStatus.setAttribute('data-fallback', fallback);
        const primary = document.createElement('span');
        primary.className = 'whos-who-ai-status-primary';
        primary.textContent = formatted;
        if (state.hasEarlierAiNotes) {
          const detail = document.createElement('span');
          detail.className = 'whos-who-ai-status-detail';
          detail.textContent = 'Earlier chapter AI notes kept.';
          aiStatus.textContent = '';
          aiStatus.replaceChildren(primary, detail);
        } else {
          aiStatus.textContent = '';
          aiStatus.replaceChildren(primary);
        }
        return;
      }
      aiStatus.removeAttribute('data-fallback');
      aiStatus.replaceChildren();
      aiStatus.textContent = formatted;
    },
    setPoliteAnnouncementsSuppressed(suppressed: boolean): void {
      const liveValue = suppressed ? 'off' : 'polite';
      loadingState.setAttribute('aria-live', liveValue);
      aiStatus.setAttribute('aria-live', liveValue);
    },
    setFamilyTree(tree: WhosWhoFamilyTree): void {
      renderFamilyView(tree);
    },
    setTimeline(timeline: StoryTimeline): void {
      renderTimelineView(timeline);
    },
    setCharacters(
      characters: readonly WhosWhoCharacter[],
      nextActiveId?: string | null,
      options?: { readonly deferFamilyTree?: boolean },
    ): void {
      if (nextActiveId !== undefined) {
        updateActiveCharacterId(nextActiveId);
      }
      loadingState.hidden = true;

      const nextSignature = characters
        .map((c) => {
          const relSig = (c.relations ?? [])
            .map(
              (r) =>
                `${r.kind}:${r.label}:${r.targetCharacterId}:${r.targetName}:${r.count}:${r.passage.sectionIndex}:${r.passage.characterOffset}:${r.passage.sectionTitle}:${r.source ?? ''}`,
            )
            .join(';');
          return `${c.id}|${c.mainName}|${c.aliases.join(',')}|${c.mentionCount}|${c.speakingLineCount ?? ''}|${c.totalRelationCount ?? ''}|${c.descriptionSoFar ?? ''}|${c.descriptionSource ?? ''}|${c.source ?? ''}|${(c.aiMergedFrom ?? []).join(',')}|${c.firstAppearance.sectionIndex}:${c.firstAppearance.characterOffset}:${c.firstAppearance.sectionTitle}|${c.lastAppearance.sectionIndex}:${c.lastAppearance.characterOffset}:${c.lastAppearance.sectionTitle}|${relSig}`;
        })
        .join('\n');

      if (renderedSignature === nextSignature) {
        if (characters.length === 0 && currentTimeline.chapters.length > 0) {
          renderTimelineView({ chapters: [] });
        }
        syncSvgFontScale();
        syncActiveRows();
        return;
      }

      // Capture focus if the user is currently focused inside either view
      const currentActiveEl = typeof document !== 'undefined' ? document.activeElement : null;
      let focusedTarget:
        | {
            readonly view: 'list';
            readonly id: string;
            readonly rowIndex: number;
            readonly kind:
              | 'heading'
              | 'first'
              | 'last'
              | 'edit-name'
              | 'remove-char'
              | 'undo-merge'
              | 'edit-desc'
              | 'remove-desc';
          }
        | {
            readonly view: 'list';
            readonly id: string;
            readonly rowIndex: number;
            readonly kind: 'relation' | 'edit-relation' | 'remove-relation';
            readonly relationIndex: number;
          }
        | {
            readonly view: 'map';
            readonly id: string;
            readonly rowIndex: number;
            readonly kind: 'heading' | 'select' | 'remove-char' | 'undo-merge';
          }
        | {
            readonly view: 'map';
            readonly id: string;
            readonly rowIndex: number;
            readonly kind: 'relation' | 'edit-relation' | 'remove-relation';
            readonly relationIndex: number;
          }
        | null = null;
      if (currentActiveEl) {
        for (let rowIndex = 0; rowIndex < renderedRows.length; rowIndex += 1) {
          const row = renderedRows[rowIndex]!;
          if (currentActiveEl === row.nameHeading) {
            focusedTarget = { view: 'list', id: row.id, rowIndex, kind: 'heading' };
            break;
          }
          if (currentActiveEl === row.firstLink) {
            focusedTarget = { view: 'list', id: row.id, rowIndex, kind: 'first' };
            break;
          }
          if (currentActiveEl === row.lastLink) {
            focusedTarget = { view: 'list', id: row.id, rowIndex, kind: 'last' };
            break;
          }
          if (
            currentActiveEl === row.editNameBtn ||
            (row.renameForm !== null && row.renameForm.contains(currentActiveEl))
          ) {
            focusedTarget = { view: 'list', id: row.id, rowIndex, kind: 'edit-name' };
            break;
          }
          if (currentActiveEl === row.removeCharBtn) {
            focusedTarget = { view: 'list', id: row.id, rowIndex, kind: 'remove-char' };
            break;
          }
          if (currentActiveEl === row.undoMergeBtn) {
            focusedTarget = { view: 'list', id: row.id, rowIndex, kind: 'undo-merge' };
            break;
          }
          if (
            currentActiveEl === row.editDescBtn ||
            (row.descForm !== null && row.descForm.contains(currentActiveEl))
          ) {
            focusedTarget = { view: 'list', id: row.id, rowIndex, kind: 'edit-desc' };
            break;
          }
          if (currentActiveEl === row.removeDescBtn) {
            focusedTarget = { view: 'list', id: row.id, rowIndex, kind: 'remove-desc' };
            break;
          }
          const relIdx = row.relationLinks.indexOf(currentActiveEl as HTMLAnchorElement);
          if (relIdx >= 0) {
            focusedTarget = { view: 'list', id: row.id, rowIndex, kind: 'relation', relationIndex: relIdx };
            break;
          }
          const editRelIdx = row.editRelBtns.findIndex(
            (btn, i) => btn === currentActiveEl || Boolean(row.relForms[i]?.contains(currentActiveEl)),
          );
          if (editRelIdx >= 0) {
            focusedTarget = {
              view: 'list',
              id: row.id,
              rowIndex,
              kind: 'edit-relation',
              relationIndex: editRelIdx,
            };
            break;
          }
          const removeRelIdx = row.removeRelBtns.indexOf(currentActiveEl as HTMLButtonElement);
          if (removeRelIdx >= 0) {
            focusedTarget = {
              view: 'list',
              id: row.id,
              rowIndex,
              kind: 'remove-relation',
              relationIndex: removeRelIdx,
            };
            break;
          }
        }
        if (!focusedTarget) {
          for (let rowIndex = 0; rowIndex < renderedMapListRows.length; rowIndex += 1) {
            const row = renderedMapListRows[rowIndex]!;
            if (currentActiveEl === row.nameHeading) {
              focusedTarget = { view: 'map', id: row.id, rowIndex, kind: 'heading' };
              break;
            }
            if (currentActiveEl === row.selectBtn) {
              focusedTarget = { view: 'map', id: row.id, rowIndex, kind: 'select' };
              break;
            }
            if (currentActiveEl === row.removeCharBtn) {
              focusedTarget = { view: 'map', id: row.id, rowIndex, kind: 'remove-char' };
              break;
            }
            if (currentActiveEl === row.undoMergeBtn) {
              focusedTarget = { view: 'map', id: row.id, rowIndex, kind: 'undo-merge' };
              break;
            }
            const relIdx = row.relationLinks.indexOf(currentActiveEl as HTMLAnchorElement);
            if (relIdx >= 0) {
              focusedTarget = { view: 'map', id: row.id, rowIndex, kind: 'relation', relationIndex: relIdx };
              break;
            }
            const editRelIdx = row.editRelBtns.findIndex(
              (btn, i) => btn === currentActiveEl || Boolean(row.relForms[i]?.contains(currentActiveEl)),
            );
            if (editRelIdx >= 0) {
              focusedTarget = {
                view: 'map',
                id: row.id,
                rowIndex,
                kind: 'edit-relation',
                relationIndex: editRelIdx,
              };
              break;
            }
            const removeRelIdx = row.removeRelBtns.indexOf(currentActiveEl as HTMLButtonElement);
            if (removeRelIdx >= 0) {
              focusedTarget = {
                view: 'map',
                id: row.id,
                rowIndex,
                kind: 'remove-relation',
                relationIndex: removeRelIdx,
              };
              break;
            }
          }
        }
      }

      renderedSignature = nextSignature;
      currentCharacters = characters;
      count.textContent = formatWhosWhoCount(characters.length);
      renderedRows = [];
      renderedMapListRows = [];
      renderedSvgNodes = [];
      renderedSvgEdges = [];

      if (characters.length === 0) {
        emptyState.hidden = activeTab === 'timeline';
        list.replaceChildren();
        mapSvg.replaceChildren();
        mapList.replaceChildren();
        renderFamilyView({ families: [] });
        renderTimelineView({ chapters: [] });
        syncPanelVisibility();
        if (focusedTarget && !root.hidden) {
          heading.focus();
        }
        return;
      }

      emptyState.hidden = true;

      renderListItems(characters);
      renderMapView(characters);
      if (!options?.deferFamilyTree) {
        renderFamilyView(buildWhosWhoFamilyTreeFromCharacters(characters));
        syncPanelVisibility();
      }
      syncActiveRows();

      if (focusedTarget && !root.hidden) {
        if (focusedTarget.view === 'list') {
          const replacement = renderedRows.find((row) => row.id === focusedTarget.id);
          if (replacement) {
            if (focusedTarget.kind === 'first') {
              replacement.firstLink.focus();
            } else if (focusedTarget.kind === 'last') {
              replacement.lastLink.focus();
            } else if (focusedTarget.kind === 'relation') {
              const relLink = replacement.relationLinks[focusedTarget.relationIndex];
              if (relLink) {
                relLink.focus();
              } else {
                replacement.nameHeading.focus();
              }
            } else if (focusedTarget.kind === 'edit-relation') {
              const relEditBtn = replacement.editRelBtns[focusedTarget.relationIndex];
              if (relEditBtn) {
                relEditBtn.focus();
              } else {
                replacement.nameHeading.focus();
              }
            } else if (focusedTarget.kind === 'remove-relation') {
              const relRemoveBtn = replacement.removeRelBtns[focusedTarget.relationIndex];
              if (relRemoveBtn) {
                relRemoveBtn.focus();
              } else {
                replacement.nameHeading.focus();
              }
            } else if (focusedTarget.kind === 'edit-name') {
              (replacement.editNameBtn ?? replacement.nameHeading).focus();
            } else if (focusedTarget.kind === 'remove-char') {
              (replacement.removeCharBtn ?? replacement.nameHeading).focus();
            } else if (focusedTarget.kind === 'undo-merge') {
              (replacement.undoMergeBtn ?? replacement.nameHeading).focus();
            } else if (focusedTarget.kind === 'edit-desc') {
              (replacement.editDescBtn ?? replacement.nameHeading).focus();
            } else if (focusedTarget.kind === 'remove-desc') {
              (replacement.removeDescBtn ?? replacement.nameHeading).focus();
            } else {
              replacement.nameHeading.focus();
            }
          } else {
            const fallbackRow = renderedRows[Math.min(focusedTarget.rowIndex, renderedRows.length - 1)];
            if (fallbackRow) {
              fallbackRow.nameHeading.focus();
            } else {
              heading.focus();
            }
          }
        } else {
          const replacement = renderedMapListRows.find((row) => row.id === focusedTarget.id);
          if (replacement) {
            if (focusedTarget.kind === 'relation') {
              const relLink = replacement.relationLinks[focusedTarget.relationIndex];
              if (relLink) {
                relLink.focus();
              } else {
                replacement.nameHeading.focus();
              }
            } else if (focusedTarget.kind === 'edit-relation') {
              const relEditBtn = replacement.editRelBtns[focusedTarget.relationIndex];
              if (relEditBtn) {
                relEditBtn.focus();
              } else {
                replacement.nameHeading.focus();
              }
            } else if (focusedTarget.kind === 'remove-relation') {
              const relRemoveBtn = replacement.removeRelBtns[focusedTarget.relationIndex];
              if (relRemoveBtn) {
                relRemoveBtn.focus();
              } else {
                replacement.nameHeading.focus();
              }
            } else if (focusedTarget.kind === 'select') {
              replacement.selectBtn.focus();
            } else if (focusedTarget.kind === 'remove-char') {
              (replacement.removeCharBtn ?? replacement.nameHeading).focus();
            } else if (focusedTarget.kind === 'undo-merge') {
              (replacement.undoMergeBtn ?? replacement.nameHeading).focus();
            } else {
              replacement.nameHeading.focus();
            }
          } else {
            const fallbackRow =
              renderedMapListRows[Math.min(focusedTarget.rowIndex, renderedMapListRows.length - 1)];
            if (fallbackRow) {
              fallbackRow.nameHeading.focus();
            } else {
              heading.focus();
            }
          }
        }
      }
    },
    setActiveCharacter(characterId: string | null): void {
      updateActiveCharacterId(characterId);
      syncActiveRows();
    },
    setIllustrations(illustrations: readonly StoredSceneIllustration[]): void {
      renderIllustrations(illustrations);
      syncPanelVisibility();
    },
    isEditing(): boolean {
      if (root.hidden) {
        return false;
      }
      if (activeTab === 'list') {
        return renderedRows.some(
          (row) =>
            (row.renameForm !== null && !row.renameForm.hidden) ||
            (row.descForm !== null && !row.descForm.hidden) ||
            row.relForms.some((form) => form !== null && !form.hidden),
        );
      }
      if (activeTab === 'map') {
        return renderedMapListRows.some((row) =>
          row.relForms.some((form) => form !== null && !form.hidden),
        );
      }
      if (activeTab === 'family') {
        return renderedFamilyLinks.some((entry) => entry.editForm !== null && !entry.editForm.hidden);
      }
      return false;
    },
    cancelEditing(options?: { readonly restoreFocus?: boolean }): boolean {
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
      let cancelled = false;
      const cancelState: {
        focusedTrigger: { readonly btn: HTMLButtonElement; readonly tab: WhosWhoViewTab } | null;
        fallbackTrigger: { readonly btn: HTMLButtonElement; readonly tab: WhosWhoViewTab } | null;
      } = {
        focusedTrigger: null,
        fallbackTrigger: null,
      };

      const cancelForm = (
        form: HTMLFormElement | null | undefined,
        trigger: HTMLButtonElement | null | undefined,
        clearError: (() => void) | null | undefined,
        tab: WhosWhoViewTab,
      ): void => {
        if (!form || form.hidden) {
          return;
        }
        if (!cancelState.focusedTrigger && trigger && activeEl && form.contains(activeEl)) {
          cancelState.focusedTrigger = { btn: trigger, tab };
        }
        if (!cancelState.fallbackTrigger && trigger) {
          cancelState.fallbackTrigger = { btn: trigger, tab };
        }
        form.hidden = true;
        trigger?.setAttribute('aria-expanded', 'false');
        clearError?.();
        cancelled = true;
      };

      for (const row of renderedRows) {
        cancelForm(row.renameForm, row.editNameBtn, row.clearRenameError, 'list');
        cancelForm(row.descForm, row.editDescBtn, row.clearDescError, 'list');
        for (let i = 0; i < row.relForms.length; i += 1) {
          cancelForm(row.relForms[i], row.editRelBtns[i], row.clearRelErrors[i], 'list');
        }
      }
      for (const row of renderedMapListRows) {
        for (let i = 0; i < row.relForms.length; i += 1) {
          cancelForm(row.relForms[i], row.editRelBtns[i], row.clearRelErrors[i], 'map');
        }
      }
      for (const entry of renderedFamilyLinks) {
        cancelForm(entry.editForm, entry.editBtn, entry.clearEditError, 'family');
      }

      if (!cancelled) {
        return false;
      }
      const target = cancelState.focusedTrigger ?? cancelState.fallbackTrigger;
      if (options?.restoreFocus && !root.hidden && target && activeTab === target.tab) {
        target.btn.focus();
      }
      return true;
    },
    focusHeading(): void {
      heading.focus();
    },
    focusCharacter(characterId: string): boolean {
      const row = renderedRows.find((entry) => entry.id === characterId);
      if (!row) {
        return false;
      }
      if (activeTab !== 'list') {
        setActiveTab('list');
      }
      updateActiveCharacterId(characterId);
      syncActiveRows();
      if (typeof row.item.scrollIntoView === 'function') {
        row.item.scrollIntoView({ block: 'nearest' });
      }
      row.nameHeading.focus();
      return true;
    },
    focusIllustration(illustrationId?: string): boolean {
      if (root.hidden) {
        return false;
      }
      if (activeTab !== 'map') {
        setActiveTab('map');
      }
      if (renderedIllustrationItems.length > 0 && !mapPanel.hidden && !illustrationsList.hidden) {
        const target =
          (illustrationId ? renderedIllustrationItems.find((entry) => entry.id === illustrationId) : undefined) ??
          renderedIllustrationItems[0];
        if (target) {
          if (typeof target.item.scrollIntoView === 'function') {
            target.item.scrollIntoView({ block: 'nearest' });
          }
          target.viewBtn.focus();
          return true;
        }
      }
      if (!mapPanel.hidden) {
        illustrationsHeading.focus();
        return true;
      }
      heading.focus();
      return true;
    },
    clear(): void {
      updateActiveCharacterId(null);
      sortOrder = 'importance';
      sortSelect.value = 'importance';
      showAllMapNodes = false;
      renderedSignature = null;
      renderedMapFontScale = 1;
      renderedFamilySignature = null;
      renderedTimelineSignature = null;
      currentCharacters = [];
      currentFamilyTree = { families: [] };
      currentTimeline = { chapters: [] };
      renderedRows = [];
      renderedMapListRows = [];
      renderedSvgNodes = [];
      renderedSvgEdges = [];
      renderedFamilyLinks = [];
      renderedTimelineLinks = [];
      loadingState.hidden = true;
      sortBar.hidden = true;
      mapControls.hidden = true;
      count.textContent = formatWhosWhoCount(0);
      emptyState.hidden = false;
      list.replaceChildren();
      mapSvg.replaceChildren();
      mapList.replaceChildren();
      renderIllustrations([]);
      familySvg.replaceChildren();
      familyList.replaceChildren();
      timelineList.replaceChildren();
      syncPanelVisibility();
    },
    containsTarget(target: EventTarget | null): boolean {
      if (target === null || typeof target !== 'object') {
        return false;
      }
      if (typeof Node !== 'undefined') {
        return target instanceof Node && root.contains(target);
      }
      return root.contains(target as Node);
    },
  };
}
