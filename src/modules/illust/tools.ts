import type {IllustTool, PathfinderOp} from './types';

/** Toolbar order and Illustrator's single-key shortcuts. */
export const TOOL_DEFS: {id: IllustTool; label: string; key: string}[] = [
  {id: 'select', label: 'Selection', key: 'V'},
  {id: 'direct', label: 'Direct Selection', key: 'A'},
  {id: 'pen', label: 'Pen', key: 'P'},
  {id: 'line', label: 'Line Segment', key: '\\'},
  {id: 'rect', label: 'Rectangle', key: 'M'},
  {id: 'rounded', label: 'Rounded Rectangle', key: ''},
  {id: 'ellipse', label: 'Ellipse', key: 'L'},
  {id: 'polygon', label: 'Polygon', key: ''},
  {id: 'star', label: 'Star', key: ''},
  {id: 'rotate', label: 'Rotate', key: 'R'},
  {id: 'eyedropper', label: 'Eyedropper', key: 'I'},
  {id: 'hand', label: 'Hand', key: 'H'},
  {id: 'zoom', label: 'Zoom', key: 'Z'}
];

export const TOOL_SHORTCUTS: Record<string, IllustTool> =
  Object.fromEntries(TOOL_DEFS.filter(t => t.key).map(t => [t.key.toLowerCase(), t.id]));

/** Illustrator's shape tool group, shown as one toolbar button with a flyout. */
export const SHAPE_TOOLS: IllustTool[] = ['rect', 'rounded', 'ellipse', 'polygon', 'star'];

/** Photoshop-style fixed zoom steps, the same as Photo: 10%, then every 25% up to 2000%. */
export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 20;
export const ZOOM_LEVELS: number[] = [MIN_ZOOM, ...Array.from({length: 80}, (_, i) => (i + 1) * 0.25)];
export const clampZoom = (z: number) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));
export function stepZoomLevel(current: number, direction: 1 | -1) {
  const pct = current * 100;
  if (direction === 1) return ZOOM_LEVELS.find(level => level * 100 > pct + 0.01) ?? MAX_ZOOM;
  let prev = MIN_ZOOM;
  for (const level of ZOOM_LEVELS) {
    if (level * 100 >= pct - 0.01) break;
    prev = level;
  }
  return prev;
}

/** Illustrator's Pathfinder panel: Shape Modes on the first row, Pathfinders on the second. */
export const SHAPE_MODE_DEFS: {op: PathfinderOp; label: string}[] = [
  {op: 'unite', label: 'Unite'},
  {op: 'minusFront', label: 'Minus Front'},
  {op: 'intersect', label: 'Intersect'},
  {op: 'exclude', label: 'Exclude'}
];

export const PATHFINDER_OP_DEFS: {op: PathfinderOp; label: string}[] = [
  {op: 'divide', label: 'Divide'},
  {op: 'trim', label: 'Trim'},
  {op: 'merge', label: 'Merge'},
  {op: 'crop', label: 'Crop'},
  {op: 'outline', label: 'Outline'},
  {op: 'minusBack', label: 'Minus Back'}
];

export const PATHFINDER_DEFS = [...SHAPE_MODE_DEFS, ...PATHFINDER_OP_DEFS];

export const PATHFINDER_LABEL = Object.fromEntries(PATHFINDER_DEFS.map(p => [p.op, p.label])) as Record<PathfinderOp, string>;
