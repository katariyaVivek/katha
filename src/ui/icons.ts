const SVG_NS = 'http://www.w3.org/2000/svg';

export type ToolbarIconName =
  | 'arrow-left'
  | 'arrow-right'
  | 'history-back'
  | 'toc'
  | 'search'
  | 'read-aloud'
  | 'audio-controls'
  | 'whos-who'
  | 'bookmark'
  | 'notes'
  | 'more'
  | 'settings'
  | 'illustrate'
  | 'check'
  | 'close'
  | 'chevron-up'
  | 'chevron-down';

function createSvgElement(tag: string): SVGElement {
  if (typeof document !== 'undefined' && typeof document.createElementNS === 'function') {
    return document.createElementNS(SVG_NS, tag);
  }
  return document.createElement(tag) as unknown as SVGElement;
}

function addChild(parent: SVGElement, tag: string, attrs: Readonly<Record<string, string>>): void {
  const el = createSvgElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    el.setAttribute(key, value);
  }
  parent.append(el);
}

/**
 * Creates a decorative inline SVG icon (`aria-hidden="true"`, `focusable="false"`).
 * Uses stroke="currentColor" so it adapts automatically to every theme and forced-colors mode.
 *
 * Icon spec: 24px grid, drawn at 20px (`--icon-size`), 1.75 stroke, round caps and
 * joins, no fills except the pressed bookmark and the three "more" dots.
 */
export function createToolbarIcon(name: ToolbarIconName, className = 'toolbar-icon'): SVGElement {
  const svg = createSvgElement('svg');
  svg.setAttribute('class', className);
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '20');
  svg.setAttribute('height', '20');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.75');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');

  switch (name) {
    case 'arrow-left':
      addChild(svg, 'path', { d: 'M19 12H5' });
      addChild(svg, 'path', { d: 'M12 19l-7-7 7-7' });
      break;
    case 'arrow-right':
      addChild(svg, 'path', { d: 'M5 12h14' });
      addChild(svg, 'path', { d: 'M12 5l7 7-7 7' });
      break;
    case 'history-back':
      addChild(svg, 'path', { d: 'M9 14L4 9l5-5' });
      addChild(svg, 'path', { d: 'M20 20v-7a4 4 0 0 0-4-4H4' });
      break;
    case 'toc':
      addChild(svg, 'path', { d: 'M8 6h13' });
      addChild(svg, 'path', { d: 'M8 12h13' });
      addChild(svg, 'path', { d: 'M8 18h13' });
      addChild(svg, 'path', { d: 'M3 6h.01' });
      addChild(svg, 'path', { d: 'M3 12h.01' });
      addChild(svg, 'path', { d: 'M3 18h.01' });
      break;
    case 'search':
      addChild(svg, 'circle', { cx: '11', cy: '11', r: '7' });
      addChild(svg, 'path', { d: 'M21 21l-4.35-4.35' });
      break;
    case 'read-aloud':
      addChild(svg, 'polygon', { points: '11 5 6 9 2 9 2 15 6 15 11 19 11 5' });
      addChild(svg, 'path', { d: 'M15.54 8.46a5 5 0 0 1 0 7.07' });
      addChild(svg, 'path', { d: 'M19.07 4.93a10 10 0 0 1 0 14.14' });
      break;
    case 'audio-controls':
      addChild(svg, 'line', { x1: '4', y1: '21', x2: '4', y2: '14' });
      addChild(svg, 'line', { x1: '4', y1: '10', x2: '4', y2: '3' });
      addChild(svg, 'line', { x1: '12', y1: '21', x2: '12', y2: '12' });
      addChild(svg, 'line', { x1: '12', y1: '8', x2: '12', y2: '3' });
      addChild(svg, 'line', { x1: '20', y1: '21', x2: '20', y2: '16' });
      addChild(svg, 'line', { x1: '20', y1: '12', x2: '20', y2: '3' });
      addChild(svg, 'line', { x1: '1', y1: '14', x2: '7', y2: '14' });
      addChild(svg, 'line', { x1: '9', y1: '8', x2: '15', y2: '8' });
      addChild(svg, 'line', { x1: '17', y1: '16', x2: '23', y2: '16' });
      break;
    case 'whos-who':
      addChild(svg, 'path', { d: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2' });
      addChild(svg, 'circle', { cx: '9', cy: '7', r: '4' });
      addChild(svg, 'path', { d: 'M22 21v-2a4 4 0 0 0-3-3.87' });
      addChild(svg, 'path', { d: 'M16 3.13a4 4 0 0 1 0 7.75' });
      break;
    case 'bookmark':
      addChild(svg, 'path', {
        class: 'toolbar-icon-bookmark-path',
        d: 'M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z',
      });
      break;
    case 'notes':
      addChild(svg, 'path', { d: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20' });
      addChild(svg, 'path', { d: 'M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z' });
      addChild(svg, 'line', { x1: '9', y1: '7', x2: '16', y2: '7' });
      addChild(svg, 'line', { x1: '9', y1: '11', x2: '16', y2: '11' });
      break;
    case 'more':
      addChild(svg, 'circle', { cx: '12', cy: '12', r: '1.5', fill: 'currentColor' });
      addChild(svg, 'circle', { cx: '5', cy: '12', r: '1.5', fill: 'currentColor' });
      addChild(svg, 'circle', { cx: '19', cy: '12', r: '1.5', fill: 'currentColor' });
      break;
    case 'settings':
      addChild(svg, 'circle', { cx: '12', cy: '12', r: '3' });
      addChild(svg, 'path', {
        d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
      });
      break;
    case 'illustrate':
      addChild(svg, 'rect', { x: '3', y: '3', width: '18', height: '18', rx: '2', ry: '2' });
      addChild(svg, 'circle', { cx: '8.5', cy: '8.5', r: '1.5' });
      addChild(svg, 'polyline', { points: '21 15 16 10 5 21' });
      break;
    case 'check':
      addChild(svg, 'polyline', { points: '20 6 9 17 4 12' });
      break;
    case 'close':
      addChild(svg, 'path', { d: 'M18 6L6 18' });
      addChild(svg, 'path', { d: 'M6 6l12 12' });
      break;
    case 'chevron-up':
      addChild(svg, 'polyline', { points: '18 15 12 9 6 15' });
      break;
    case 'chevron-down':
      addChild(svg, 'polyline', { points: '6 9 12 15 18 9' });
      break;
  }

  return svg;
}
