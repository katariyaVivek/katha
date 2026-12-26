import { buildRelationshipMap, type RelationshipMap } from '../analysis/relationship-map';
import type { CharacterRelation } from '../analysis/types';
import type {
  CharacterAppearanceLocation,
  WhosWhoCharacter,
  WhosWhoCharacterRelation,
} from '../analysis/whos-who';

export type AppearanceKind = 'first' | 'last';
export type WhosWhoViewTab = 'list' | 'map';

const SVG_NS = 'http://www.w3.org/2000/svg';
const XHTML_NS = 'http://www.w3.org/1999/xhtml';

export interface WhosWhoAiStatusState {
  readonly enabled: boolean;
  readonly requestCount: number;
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
  readonly onCorrectAiDescription?: (character: WhosWhoCharacter, nextDescription: string) => void;
  readonly onRemoveAiDescription?: (character: WhosWhoCharacter) => void;
  readonly onRenameAiCharacter?: (character: WhosWhoCharacter, nextName: string) => void;
  readonly onRemoveAiCharacter?: (character: WhosWhoCharacter) => void;
  readonly onUndoAiMerge?: (character: WhosWhoCharacter) => void;
  readonly onRemoveAiRelation?: (character: WhosWhoCharacter, relation: WhosWhoCharacterRelation) => void;
}

export interface WhosWhoPanel {
  readonly root: HTMLElement;
  readonly heading: HTMLHeadingElement;
  readonly count: HTMLParagraphElement;
  readonly loadingState: HTMLParagraphElement;
  readonly emptyState: HTMLParagraphElement;
  readonly list: HTMLOListElement;
  readonly mapSvg: SVGSVGElement;
  readonly mapList: HTMLOListElement;
  getActiveTab(): WhosWhoViewTab;
  setActiveTab(tab: WhosWhoViewTab, options?: { readonly focusTab?: boolean }): void;
  setHidden(hidden: boolean): void;
  setLoading(loading: boolean): void;
  setAiStatus?(state: WhosWhoAiStatusState): void;
  setCharacters(characters: readonly WhosWhoCharacter[], activeCharacterId?: string | null): void;
  setActiveCharacter(characterId: string | null): void;
  focusHeading(): void;
  focusCharacter(characterId: string): boolean;
  clear(): void;
  containsTarget(target: EventTarget | null): boolean;
}

function createAiBadge(srContext: string): HTMLSpanElement {
  const badge = document.createElement('span');
  badge.className = 'ai-badge';
  badge.dataset.aiOrigin = 'true';

  const visible = document.createElement('span');
  visible.setAttribute('aria-hidden', 'true');
  visible.textContent = 'AI';

  const sr = document.createElement('span');
  sr.className = 'sr-only';
  sr.textContent = `AI-generated ${srContext}`;

  badge.append(visible, sr);
  return badge;
}

export function formatWhosWhoAiStatus(state: WhosWhoAiStatusState): string {
  const reqWord = state.requestCount === 1 ? 'request' : 'requests';
  if (state.enabled) {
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

function createXhtmlDiv(className: string, text: string): HTMLDivElement {
  const div = (
    typeof document.createElementNS === 'function'
      ? document.createElementNS(XHTML_NS, 'div')
      : document.createElement('div')
  ) as HTMLDivElement;
  div.setAttribute('class', className);
  div.textContent = text;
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

function describeRelationshipMap(map: RelationshipMap): string {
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
  if (edgeCount === 0) {
    return `${nodeCount} ${nodeWord}${aiNodeSummary} discovered so far with no connections yet.`;
  }
  const edgeSummaries = map.edges
    .slice(0, 12)
    .map((e) => {
      const aiSuffix = e.source === 'ai' ? ' (AI-generated)' : '';
      return `${e.sourceName} and ${e.targetName}: ${e.label}${aiSuffix}`;
    });
  const suffix =
    edgeCount > 12 ? ` And ${edgeCount - 12} more connections in the list below.` : '';
  return `${nodeCount} ${nodeWord}${aiNodeSummary} and ${edgeCount} ${edgeWord} discovered so far. ${edgeSummaries.join('; ')}.${suffix}`;
}

/**
 * Renders the docked "Who's who" side panel (`<aside id="whos-who-panel">`)
 * with two views:
 * - "List" (default): screen-reader-friendly list of characters, appearances, and relations
 * - "Map": deterministic, accessible SVG relationship map plus an equivalent keyboard-navigable
 *   connections list with passage links
 *
 * Every character name, alias, relation, and chapter title is rendered strictly via
 * `textContent` and `document.createTextNode()`—never `innerHTML`—to prevent
 * HTML injection from untrusted EPUB content.
 */
export function createWhosWhoPanel(callbacks: WhosWhoPanelCallbacks): WhosWhoPanel {
  let activeTab: WhosWhoViewTab = 'list';
  let activeCharacterId: string | null = null;
  let renderedSignature: string | null = null;
  let currentCharacters: readonly WhosWhoCharacter[] = [];
  let renderedRows: Array<{
    readonly id: string;
    readonly item: HTMLLIElement;
    readonly nameHeading: HTMLHeadingElement;
    readonly firstLink: HTMLAnchorElement;
    readonly lastLink: HTMLAnchorElement;
    readonly relationLinks: HTMLAnchorElement[];
  }> = [];
  let renderedMapListRows: Array<{
    readonly id: string;
    readonly item: HTMLLIElement;
    readonly nameHeading: HTMLHeadingElement;
    readonly relationLinks: HTMLAnchorElement[];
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

  tablist.append(listTab, mapTab);

  const loadingState = document.createElement('p');
  loadingState.id = 'whos-who-loading';
  loadingState.className = 'whos-who-empty';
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
  listPanel.hidden = true;

  const list = document.createElement('ol');
  list.id = 'whos-who-list';
  list.className = 'whos-who-list';
  list.setAttribute('aria-label', 'Characters so far');
  list.hidden = true;
  listPanel.append(list);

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

  mapPanel.append(mapLegend, mapCanvas, mapNoEdges, mapListHeading, mapList);

  root.append(header, tablist, loadingState, emptyState, listPanel, mapPanel);

  const syncPanelVisibility = (): void => {
    const hasCharacters = currentCharacters.length > 0;
    const isList = activeTab === 'list';

    listTab.setAttribute('aria-selected', String(isList));
    listTab.tabIndex = isList ? 0 : -1;
    mapTab.setAttribute('aria-selected', String(!isList));
    mapTab.tabIndex = isList ? -1 : 0;

    if (!hasCharacters) {
      listPanel.hidden = true;
      mapPanel.hidden = true;
      list.hidden = true;
      return;
    }

    listPanel.hidden = !isList;
    list.hidden = !isList;
    mapPanel.hidden = isList;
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

  const setActiveTab = (tab: WhosWhoViewTab, options?: { readonly focusTab?: boolean }): void => {
    activeTab = tab;
    syncPanelVisibility();
    if (options?.focusTab) {
      (tab === 'list' ? listTab : mapTab).focus();
    }
  };

  listTab.addEventListener('click', () => {
    setActiveTab('list');
  });
  mapTab.addEventListener('click', () => {
    setActiveTab('map');
  });
  tablist.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const next: WhosWhoViewTab = activeTab === 'list' ? 'map' : 'list';
      setActiveTab(next, { focusTab: true });
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActiveTab('list', { focusTab: true });
    } else if (event.key === 'End') {
      event.preventDefault();
      setActiveTab('map', { focusTab: true });
    }
  });

  const renderMapView = (characters: readonly WhosWhoCharacter[]): void => {
    const map = buildMapFromWhosWhoCharacters(characters);
    mapSvg.setAttribute('viewBox', `0 0 ${map.width} ${map.height}`);

    const titleEl = createSvgElement('title');
    titleEl.id = 'whos-who-map-title';
    titleEl.textContent = 'Character relationship map so far';

    const descEl = createSvgElement('desc');
    descEl.id = 'whos-who-map-desc';
    descEl.textContent = describeRelationshipMap(map);

    const edgesLayer = createSvgElement('g');
    edgesLayer.setAttribute('class', 'whos-who-map-edges');
    edgesLayer.setAttribute('aria-hidden', 'true');

    renderedSvgEdges = [];
    for (const edge of map.edges) {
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

      const line = createSvgElement('line');
      line.setAttribute('class', 'whos-who-map-edge-line');
      line.setAttribute('x1', String(edge.sourceX));
      line.setAttribute('y1', String(edge.sourceY));
      line.setAttribute('x2', String(edge.targetX));
      line.setAttribute('y2', String(edge.targetY));
      edgeGroup.append(line);

      const rawLabel = isAiEdge ? `${truncateSvgLabel(edge.label, 16)} (AI)` : truncateSvgLabel(edge.label, 20);
      const labelW = estimateTextWidth(rawLabel, 6.4, 16, 52);
      const labelH = 20;

      const labelFo = createSvgElement('foreignObject');
      labelFo.setAttribute('x', String(Math.round((edge.labelX - labelW / 2) * 100) / 100));
      labelFo.setAttribute('y', String(Math.round((edge.labelY - labelH / 2) * 100) / 100));
      labelFo.setAttribute('width', String(labelW));
      labelFo.setAttribute('height', String(labelH));
      labelFo.append(
        createXhtmlDiv(
          `whos-who-map-edge-label-pill${isAiEdge ? ' whos-who-map-edge-label-pill--ai' : ''}`,
          rawLabel,
        ),
      );

      edgeGroup.append(labelFo);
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
      const pillW = estimateTextWidth(displayName, 7.4, 24, 72);
      const pillH = 30;

      const nodeFo = createSvgElement('foreignObject');
      nodeFo.setAttribute('x', String(Math.round((node.x - pillW / 2) * 100) / 100));
      nodeFo.setAttribute('y', String(Math.round((node.y - pillH / 2) * 100) / 100));
      nodeFo.setAttribute('width', String(pillW));
      nodeFo.setAttribute('height', String(pillH));
      nodeFo.append(
        createXhtmlDiv(
          `whos-who-map-node-pill${isAiNode ? ' whos-who-map-node-pill--ai' : ''}`,
          displayName,
        ),
      );

      nodeGroup.addEventListener('click', () => {
        activeCharacterId = node.id;
        syncActiveRows();
      });

      nodeGroup.append(nodeFo);
      nodesLayer.append(nodeGroup);
      renderedSvgNodes.push({ id: node.id, group: nodeGroup });
    }

    mapSvg.replaceChildren(titleEl, descEl, edgesLayer, nodesLayer);
    mapNoEdges.hidden = map.edges.length > 0;

    // Build equivalent screen-reader-friendly and keyboard-accessible connections list
    renderedMapListRows = [];
    const mapItems: HTMLLIElement[] = [];
    const charById = new Map(characters.map((c) => [c.id, c]));

    for (const node of map.nodes) {
      const character = charById.get(node.id);
      if (!character) continue;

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

      if (isAiChar || isAiMerged) {
        nameRow.append(createAiBadge(isAiChar ? 'character' : 'character merge'));
      }
      if (isAiChar) {
        const removeCharBtn = document.createElement('button');
        removeCharBtn.type = 'button';
        removeCharBtn.className = 'whos-who-inline-btn';
        removeCharBtn.textContent = 'Remove';
        removeCharBtn.setAttribute('aria-label', `Remove AI character ${character.mainName} from map`);
        removeCharBtn.addEventListener('click', () => {
          callbacks.onRemoveAiCharacter?.(character);
        });
        nameRow.append(removeCharBtn);
      } else if (isAiMerged) {
        const undoMergeBtn = document.createElement('button');
        undoMergeBtn.type = 'button';
        undoMergeBtn.className = 'whos-who-inline-btn';
        undoMergeBtn.textContent = 'Undo merge';
        undoMergeBtn.setAttribute('aria-label', `Undo AI merge for ${character.mainName}`);
        undoMergeBtn.addEventListener('click', () => {
          callbacks.onUndoAiMerge?.(character);
        });
        nameRow.append(undoMergeBtn);
      }

      li.append(nameRow);

      const relationLinks: HTMLAnchorElement[] = [];
      const relations = character.relations ?? [];
      if (relations.length > 0) {
        const relList = document.createElement('ul');
        relList.className = 'whos-who-relations-list';
        relList.setAttribute('aria-label', `Connections for ${character.mainName}`);

        const encodedId = encodeURIComponent(character.id);
        for (let relIdx = 0; relIdx < relations.length; relIdx += 1) {
          const relation = relations[relIdx]!;
          const isAiRel = relation.source === 'ai';
          const relItem = document.createElement('li');
          relItem.className = 'whos-who-relation-item';
          if (isAiRel) {
            relItem.dataset.aiSource = 'ai';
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
            `${relationText}${isAiRel ? ' (AI-generated)' : ''} for ${character.mainName}, passage in ${relation.passage.sectionTitle}`,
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
          if (isAiRel) {
            relItem.append(createAiBadge('connection'));
            const removeRelBtn = document.createElement('button');
            removeRelBtn.type = 'button';
            removeRelBtn.className = 'whos-who-inline-btn';
            removeRelBtn.textContent = 'Remove';
            removeRelBtn.setAttribute(
              'aria-label',
              `Remove AI connection ${relationText} for ${character.mainName}`,
            );
            removeRelBtn.addEventListener('click', () => {
              callbacks.onRemoveAiRelation?.(character, relation);
            });
            relItem.append(removeRelBtn);
          }
          relList.append(relItem);
          relationLinks.push(relLink);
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
        relationLinks,
      });
    }

    mapList.replaceChildren(...mapItems);
  };

  return {
    root,
    heading,
    count,
    loadingState,
    emptyState,
    list,
    mapSvg,
    mapList,
    getActiveTab(): WhosWhoViewTab {
      return activeTab;
    },
    setActiveTab,
    setHidden(hidden: boolean): void {
      root.hidden = hidden;
    },
    setLoading(loading: boolean): void {
      loadingState.hidden = !loading;
      if (loading && renderedRows.length === 0) {
        emptyState.hidden = true;
        listPanel.hidden = true;
        mapPanel.hidden = true;
        list.hidden = true;
      }
    },
    setAiStatus(state: WhosWhoAiStatusState): void {
      if (!state.enabled && state.requestCount === 0) {
        aiStatus.hidden = true;
        aiStatus.textContent = '';
        return;
      }
      aiStatus.hidden = false;
      aiStatus.textContent = formatWhosWhoAiStatus(state);
    },
    setCharacters(characters: readonly WhosWhoCharacter[], nextActiveId?: string | null): void {
      if (nextActiveId !== undefined) {
        activeCharacterId = nextActiveId;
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
          return `${c.id}|${c.mainName}|${c.aliases.join(',')}|${c.descriptionSoFar ?? ''}|${c.descriptionSource ?? ''}|${c.source ?? ''}|${(c.aiMergedFrom ?? []).join(',')}|${c.firstAppearance.sectionIndex}:${c.firstAppearance.characterOffset}:${c.firstAppearance.sectionTitle}|${c.lastAppearance.sectionIndex}:${c.lastAppearance.characterOffset}:${c.lastAppearance.sectionTitle}|${relSig}`;
        })
        .join('\n');

      if (renderedSignature === nextSignature) {
        syncActiveRows();
        return;
      }

      // Capture focus if the user is currently focused inside either view
      const currentActiveEl = typeof document !== 'undefined' ? document.activeElement : null;
      let focusedTarget:
        | { readonly view: 'list'; readonly id: string; readonly kind: 'heading' | 'first' | 'last' }
        | { readonly view: 'list'; readonly id: string; readonly kind: 'relation'; readonly relationIndex: number }
        | { readonly view: 'map'; readonly id: string; readonly kind: 'heading' }
        | { readonly view: 'map'; readonly id: string; readonly kind: 'relation'; readonly relationIndex: number }
        | null = null;
      if (currentActiveEl) {
        for (const row of renderedRows) {
          if (currentActiveEl === row.nameHeading) {
            focusedTarget = { view: 'list', id: row.id, kind: 'heading' };
            break;
          }
          if (currentActiveEl === row.firstLink) {
            focusedTarget = { view: 'list', id: row.id, kind: 'first' };
            break;
          }
          if (currentActiveEl === row.lastLink) {
            focusedTarget = { view: 'list', id: row.id, kind: 'last' };
            break;
          }
          const relIdx = row.relationLinks.indexOf(currentActiveEl as HTMLAnchorElement);
          if (relIdx >= 0) {
            focusedTarget = { view: 'list', id: row.id, kind: 'relation', relationIndex: relIdx };
            break;
          }
        }
        if (!focusedTarget) {
          for (const row of renderedMapListRows) {
            if (currentActiveEl === row.nameHeading) {
              focusedTarget = { view: 'map', id: row.id, kind: 'heading' };
              break;
            }
            const relIdx = row.relationLinks.indexOf(currentActiveEl as HTMLAnchorElement);
            if (relIdx >= 0) {
              focusedTarget = { view: 'map', id: row.id, kind: 'relation', relationIndex: relIdx };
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
        emptyState.hidden = false;
        list.replaceChildren();
        mapSvg.replaceChildren();
        mapList.replaceChildren();
        syncPanelVisibility();
        if (focusedTarget && !root.hidden) {
          heading.focus();
        }
        return;
      }

      emptyState.hidden = true;

      const items: HTMLLIElement[] = [];
      for (const character of characters) {
        const li = document.createElement('li');
        li.className = 'whos-who-item';
        li.dataset.characterId = character.id;

        const isAiChar = character.source === 'ai';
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

        if (isAiChar || isAiMerged) {
          const charActions = document.createElement('div');
          charActions.className = 'whos-who-ai-actions';
          if (isAiChar) {
            const editNameBtn = document.createElement('button');
            editNameBtn.type = 'button';
            editNameBtn.className = 'whos-who-inline-btn';
            editNameBtn.textContent = 'Edit name';
            editNameBtn.setAttribute('aria-label', `Edit AI character name ${character.mainName}`);

            const removeCharBtn = document.createElement('button');
            removeCharBtn.type = 'button';
            removeCharBtn.className = 'whos-who-inline-btn';
            removeCharBtn.textContent = 'Remove';
            removeCharBtn.setAttribute('aria-label', `Remove AI character ${character.mainName}`);
            removeCharBtn.addEventListener('click', () => {
              callbacks.onRemoveAiCharacter?.(character);
            });

            const renameForm = document.createElement('form');
            renameForm.className = 'whos-who-edit-form';
            renameForm.hidden = true;

            const renameInputId = `whos-who-rename-${encodeURIComponent(character.id)}`;
            const renameLabel = document.createElement('label');
            renameLabel.htmlFor = renameInputId;
            renameLabel.className = 'sr-only';
            renameLabel.textContent = `Correct name for ${character.mainName}`;

            const renameInput = document.createElement('input');
            renameInput.id = renameInputId;
            renameInput.type = 'text';
            renameInput.className = 'whos-who-edit-input';
            renameInput.value = character.mainName;

            const renameSave = document.createElement('button');
            renameSave.type = 'submit';
            renameSave.className = 'whos-who-inline-btn whos-who-inline-btn--primary';
            renameSave.textContent = 'Save';

            const renameCancel = document.createElement('button');
            renameCancel.type = 'button';
            renameCancel.className = 'whos-who-inline-btn';
            renameCancel.textContent = 'Cancel';
            renameCancel.addEventListener('click', () => {
              renameForm.hidden = true;
              editNameBtn.focus();
            });

            renameForm.addEventListener('submit', (event) => {
              event.preventDefault();
              const nextName = renameInput.value.trim();
              if (nextName.length > 0) {
                callbacks.onRenameAiCharacter?.(character, nextName);
              }
              renameForm.hidden = true;
            });

            editNameBtn.addEventListener('click', () => {
              renameInput.value = character.mainName;
              renameForm.hidden = false;
              renameInput.focus();
            });

            renameForm.append(renameLabel, renameInput, renameSave, renameCancel);
            charActions.append(editNameBtn, removeCharBtn);
            li.append(charActions, renameForm);
          } else if (isAiMerged) {
            const undoMergeBtn = document.createElement('button');
            undoMergeBtn.type = 'button';
            undoMergeBtn.className = 'whos-who-inline-btn';
            undoMergeBtn.textContent = 'Undo merge';
            undoMergeBtn.setAttribute('aria-label', `Undo AI merge for ${character.mainName}`);
            undoMergeBtn.addEventListener('click', () => {
              callbacks.onUndoAiMerge?.(character);
            });
            charActions.append(undoMergeBtn);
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
          descEl.append(document.createTextNode(character.descriptionSoFar));
          descBlock.append(descEl);

          if (character.descriptionSource === 'ai' || character.descriptionSource === 'user') {
            const descActions = document.createElement('div');
            descActions.className = 'whos-who-ai-actions';

            const editDescBtn = document.createElement('button');
            editDescBtn.type = 'button';
            editDescBtn.className = 'whos-who-inline-btn';
            editDescBtn.textContent = 'Edit';
            editDescBtn.setAttribute('aria-label', `Edit description for ${character.mainName}`);

            const removeDescBtn = document.createElement('button');
            removeDescBtn.type = 'button';
            removeDescBtn.className = 'whos-who-inline-btn';
            removeDescBtn.textContent = 'Remove';
            removeDescBtn.setAttribute('aria-label', `Remove description for ${character.mainName}`);
            removeDescBtn.addEventListener('click', () => {
              callbacks.onRemoveAiDescription?.(character);
            });

            const descForm = document.createElement('form');
            descForm.className = 'whos-who-edit-form';
            descForm.hidden = true;

            const descInputId = `whos-who-desc-${encodeURIComponent(character.id)}`;
            const descLabel = document.createElement('label');
            descLabel.htmlFor = descInputId;
            descLabel.className = 'sr-only';
            descLabel.textContent = `Edit description for ${character.mainName}`;

            const descInput = document.createElement('input');
            descInput.id = descInputId;
            descInput.type = 'text';
            descInput.className = 'whos-who-edit-input';
            descInput.value = character.descriptionSoFar;

            const descSave = document.createElement('button');
            descSave.type = 'submit';
            descSave.className = 'whos-who-inline-btn whos-who-inline-btn--primary';
            descSave.textContent = 'Save';

            const descCancel = document.createElement('button');
            descCancel.type = 'button';
            descCancel.className = 'whos-who-inline-btn';
            descCancel.textContent = 'Cancel';
            descCancel.addEventListener('click', () => {
              descForm.hidden = true;
              editDescBtn.focus();
            });

            descForm.addEventListener('submit', (event) => {
              event.preventDefault();
              const nextDesc = descInput.value.trim();
              if (nextDesc.length > 0) {
                callbacks.onCorrectAiDescription?.(character, nextDesc);
              }
              descForm.hidden = true;
            });

            editDescBtn.addEventListener('click', () => {
              descInput.value = character.descriptionSoFar ?? '';
              descForm.hidden = false;
              descInput.focus();
            });

            descForm.append(descLabel, descInput, descSave, descCancel);
            descActions.append(editDescBtn, removeDescBtn);
            descBlock.append(descActions, descForm);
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

        const encodedId = encodeURIComponent(character.id);

        const firstLink = document.createElement('a');
        firstLink.href = `#whos-who-first-${encodedId}`;
        firstLink.className = 'whos-who-appearance-link';
        firstLink.dataset.characterId = character.id;
        firstLink.dataset.appearance = 'first';
        firstLink.setAttribute(
          'aria-label',
          `First appearance of ${character.mainName}: ${character.firstAppearance.sectionTitle}`,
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
          `Last appearance so far of ${character.mainName}: ${character.lastAppearance.sectionTitle}`,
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
            const relItem = document.createElement('li');
            relItem.className = 'whos-who-relation-item';
            if (isAiRel) {
              relItem.dataset.aiSource = 'ai';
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
              `${relationText}${isAiRel ? ' (AI-generated)' : ''} for ${character.mainName}, passage in ${relation.passage.sectionTitle}`,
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
            if (isAiRel) {
              relItem.append(createAiBadge('connection'));
              const removeRelBtn = document.createElement('button');
              removeRelBtn.type = 'button';
              removeRelBtn.className = 'whos-who-inline-btn';
              removeRelBtn.textContent = 'Remove';
              removeRelBtn.setAttribute(
                'aria-label',
                `Remove AI connection ${relationText} for ${character.mainName}`,
              );
              removeRelBtn.addEventListener('click', () => {
                callbacks.onRemoveAiRelation?.(character, relation);
              });
              relItem.append(removeRelBtn);
            }
            relationsList.append(relItem);
            relationLinks.push(relLink);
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
        });
      }

      list.replaceChildren(...items);
      renderMapView(characters);
      syncPanelVisibility();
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
            } else {
              replacement.nameHeading.focus();
            }
          } else {
            heading.focus();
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
            } else {
              replacement.nameHeading.focus();
            }
          } else {
            heading.focus();
          }
        }
      }
    },
    setActiveCharacter(characterId: string | null): void {
      activeCharacterId = characterId;
      syncActiveRows();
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
      activeCharacterId = characterId;
      syncActiveRows();
      if (typeof row.item.scrollIntoView === 'function') {
        row.item.scrollIntoView({ block: 'nearest' });
      }
      row.nameHeading.focus();
      return true;
    },
    clear(): void {
      activeCharacterId = null;
      renderedSignature = null;
      currentCharacters = [];
      renderedRows = [];
      renderedMapListRows = [];
      renderedSvgNodes = [];
      renderedSvgEdges = [];
      loadingState.hidden = true;
      count.textContent = formatWhosWhoCount(0);
      emptyState.hidden = false;
      list.replaceChildren();
      mapSvg.replaceChildren();
      mapList.replaceChildren();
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
