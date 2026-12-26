import type {
  CharacterAppearanceLocation,
  WhosWhoCharacter,
  WhosWhoCharacterRelation,
} from '../analysis/whos-who';

export type AppearanceKind = 'first' | 'last';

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
}

export interface WhosWhoPanel {
  readonly root: HTMLElement;
  readonly heading: HTMLHeadingElement;
  readonly count: HTMLParagraphElement;
  readonly loadingState: HTMLParagraphElement;
  readonly emptyState: HTMLParagraphElement;
  readonly list: HTMLOListElement;
  setHidden(hidden: boolean): void;
  setLoading(loading: boolean): void;
  setCharacters(characters: readonly WhosWhoCharacter[], activeCharacterId?: string | null): void;
  setActiveCharacter(characterId: string | null): void;
  focusHeading(): void;
  focusCharacter(characterId: string): boolean;
  clear(): void;
  containsTarget(target: EventTarget | null): boolean;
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

/**
 * Renders the docked "Who's who" side panel (`<aside id="whos-who-panel">`).
 *
 * Every character name, alias, relation, and chapter title is rendered strictly via
 * `textContent` and `document.createTextNode()`—never `innerHTML`—to prevent
 * HTML injection from untrusted EPUB content.
 */
export function createWhosWhoPanel(callbacks: WhosWhoPanelCallbacks): WhosWhoPanel {
  let activeCharacterId: string | null = null;
  let renderedSignature: string | null = null;
  let renderedRows: Array<{
    readonly id: string;
    readonly item: HTMLLIElement;
    readonly nameHeading: HTMLHeadingElement;
    readonly firstLink: HTMLAnchorElement;
    readonly lastLink: HTMLAnchorElement;
    readonly relationLinks: HTMLAnchorElement[];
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

  header.append(heading, count);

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

  const list = document.createElement('ol');
  list.id = 'whos-who-list';
  list.className = 'whos-who-list';
  list.setAttribute('aria-label', 'Characters so far');
  list.hidden = true;

  root.append(header, loadingState, emptyState, list);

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
  };

  return {
    root,
    heading,
    count,
    loadingState,
    emptyState,
    list,
    setHidden(hidden: boolean): void {
      root.hidden = hidden;
    },
    setLoading(loading: boolean): void {
      loadingState.hidden = !loading;
      if (loading && renderedRows.length === 0) {
        emptyState.hidden = true;
        list.hidden = true;
      }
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
                `${r.kind}:${r.label}:${r.targetCharacterId}:${r.targetName}:${r.count}:${r.passage.sectionIndex}:${r.passage.characterOffset}:${r.passage.sectionTitle}`,
            )
            .join(';');
          return `${c.id}|${c.mainName}|${c.aliases.join(',')}|${c.firstAppearance.sectionIndex}:${c.firstAppearance.characterOffset}:${c.firstAppearance.sectionTitle}|${c.lastAppearance.sectionIndex}:${c.lastAppearance.characterOffset}:${c.lastAppearance.sectionTitle}|${relSig}`;
        })
        .join('\n');

      if (renderedSignature === nextSignature) {
        syncActiveRows();
        return;
      }

      // Capture focus if the user is currently focused inside the character list
      const currentActiveEl = typeof document !== 'undefined' ? document.activeElement : null;
      let focusedTarget:
        | { readonly id: string; readonly kind: 'heading' | 'first' | 'last' }
        | { readonly id: string; readonly kind: 'relation'; readonly relationIndex: number }
        | null = null;
      if (currentActiveEl) {
        for (const row of renderedRows) {
          if (currentActiveEl === row.nameHeading) {
            focusedTarget = { id: row.id, kind: 'heading' };
            break;
          }
          if (currentActiveEl === row.firstLink) {
            focusedTarget = { id: row.id, kind: 'first' };
            break;
          }
          if (currentActiveEl === row.lastLink) {
            focusedTarget = { id: row.id, kind: 'last' };
            break;
          }
          const relIdx = row.relationLinks.indexOf(currentActiveEl as HTMLAnchorElement);
          if (relIdx >= 0) {
            focusedTarget = { id: row.id, kind: 'relation', relationIndex: relIdx };
            break;
          }
        }
      }

      renderedSignature = nextSignature;
      count.textContent = formatWhosWhoCount(characters.length);
      renderedRows = [];

      if (characters.length === 0) {
        emptyState.hidden = false;
        list.hidden = true;
        list.replaceChildren();
        if (focusedTarget && !root.hidden) {
          heading.focus();
        }
        return;
      }

      emptyState.hidden = true;
      list.hidden = false;

      const items: HTMLLIElement[] = [];
      for (const character of characters) {
        const li = document.createElement('li');
        li.className = 'whos-who-item';
        li.dataset.characterId = character.id;

        const nameHeading = document.createElement('h3');
        nameHeading.className = 'whos-who-name';
        nameHeading.tabIndex = -1;
        nameHeading.append(document.createTextNode(character.mainName));
        li.append(nameHeading);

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
            const relItem = document.createElement('li');
            relItem.className = 'whos-who-relation-item';

            const relLink = document.createElement('a');
            relLink.href = `#whos-who-relation-${encodedId}-${relIdx}`;
            relLink.className = 'whos-who-relation-link';
            relLink.dataset.characterId = character.id;
            relLink.dataset.relationKind = relation.kind;
            relLink.dataset.targetCharacterId = relation.targetCharacterId;

            const relationText = formatWhosWhoRelationText(relation);
            relLink.setAttribute(
              'aria-label',
              `${relationText} for ${character.mainName}, passage in ${relation.passage.sectionTitle}`,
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
      syncActiveRows();

      if (focusedTarget && !root.hidden) {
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
      renderedRows = [];
      loadingState.hidden = true;
      count.textContent = formatWhosWhoCount(0);
      emptyState.hidden = false;
      list.hidden = true;
      list.replaceChildren();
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
