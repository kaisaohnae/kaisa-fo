'use client';

import {useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent} from 'react';
import type {CanvasKit, Path, Surface} from 'canvaskit-wasm';
import type {Box, IllustDoc, IllustObject, IllustTool, PathfinderOp} from '@/modules/illust/types';
import {
  addAnchor, anchorsInBox, anchorsToPath, deleteAnchors, moveAnchors, moveSegment, pullAnchorHandles, boxesIntersect, convertAnchor, deleteAnchor, hitAnchor, hitSegment, openPathAnchors, constrainedBox, ellipsePath, linePath, mapPath, movePathPoint, normalizeBox,
  pathPoints, polygonPath, rectPath, roundedRectPath, starPath, rotatePath, snap45, translatePath, unionBox, type Anchor
} from '@/modules/illust/path';
import {GROUPED_OPS, hitObject, loadCanvasKit, makePath, pathBounds, pathfinder} from '@/modules/illust/canvaskit';
import {
  addToLayer, allObjects, arrange, cloneObjects, expandGroups, extract, insertAt, layerOf, mapLayer, mapObjects,
  newDoc, newId, newLayer, pickableObjects, selectedInOrder, splitSubpaths, type ArrangeMode
} from '@/modules/illust/doc';
import {
  PATHFINDER_DEFS, PATHFINDER_LABEL, PATHFINDER_OP_DEFS, SHAPE_MODE_DEFS, SHAPE_TOOLS, TOOL_DEFS, TOOL_SHORTCUTS, clampZoom, stepZoomLevel
} from '@/modules/illust/tools';
import {toVectorClipboard} from '@/modules/shared/vector-clipboard';
import {clearIllustWorkspace, loadIllustWorkspace, saveIllustWorkspace, type IllustGuide} from '@/modules/illust/persistence';
import {penCursor, type PenIntentKind} from './pen-cursors';
import {IllustMenubar, type IllustMenuItem, type IllustMenuKey} from './illust-menubar';
import {IconEye, IconLayerAction, IconLock, IllustToolIcon, PathfinderIcon} from './illust-icons';

type Snapshot = {label: string; doc: IllustDoc};
type Session = {id: string; name: string; doc: IllustDoc; past: Snapshot[]; future: Snapshot[]; label: string; dirty: boolean; at: number; guides: IllustGuide[]};
type View = {zoom: number; panX: number; panY: number};
type Pt = {x: number; y: number};
type DrawTool = 'rect' | 'rounded' | 'ellipse' | 'polygon' | 'star' | 'line';
type ShapeOptions = {radius: number; sides: number; points: number; inner: number};
const DRAW_NAMES: Record<DrawTool, string> = {rect: 'Rectangle', rounded: 'Rounded Rectangle', ellipse: 'Ellipse', polygon: 'Polygon', star: 'Star', line: 'Line'};

/**
 * The shape a drag draws, with Illustrator's modifiers: boxes use Shift (square) and Alt (from center);
 * polygons and stars grow from the center and turn with the pointer unless Shift keeps them upright.
 */
function buildShape(tool: DrawTool, a: Pt, p: Pt, shift: boolean, alt: boolean, o: ShapeOptions): string {
  if (tool === 'line') {
    const [x, y] = shift ? snap45(a.x, a.y, p.x, p.y) : [p.x, p.y];
    return linePath(a.x, a.y, x, y);
  }
  if (tool === 'polygon' || tool === 'star') {
    const r = Math.hypot(p.x - a.x, p.y - a.y);
    const angle = shift ? -Math.PI / 2 : Math.atan2(p.y - a.y, p.x - a.x);
    return tool === 'polygon' ? polygonPath(a.x, a.y, r, o.sides, angle) : starPath(a.x, a.y, r, o.points, o.inner, angle);
  }
  const box = constrainedBox(a.x, a.y, p.x, p.y, shift, alt);
  return tool === 'rect' ? rectPath(box) : tool === 'rounded' ? roundedRectPath(box, o.radius) : ellipsePath(box);
}
/** Direct Selection's selected anchors: object id → anchor command indices. */
type PointSel = Record<string, number[]>;

type Drag =
  | {kind: 'pan'; sx: number; sy: number; panX: number; panY: number}
  | {kind: 'move'; start: Pt; origin: IllustDoc; ids: string[]; alt: boolean; moved: boolean; dx: number; dy: number; base?: IllustDoc; moveIds?: string[]}
  | {kind: 'scale'; handle: number; box: Box; origin: IllustDoc; ids: string[]}
  | {kind: 'rotate'; c: Pt; a0: number; origin: IllustDoc; ids: string[]}
  | {kind: 'point'; start: Pt; objectId: string; cmd: number; idx: number; origin: IllustDoc; moved: boolean}
  | {kind: 'marquee'; start: Pt; end: Pt; additive: boolean; direct: boolean}
  | {kind: 'draw'; tool: DrawTool; anchor: Pt; end: Pt; shift: boolean; alt: boolean}
  | {kind: 'pen'; last: Pt; outOnly: boolean}
  | {kind: 'penClose'; moved: boolean}
  | {kind: 'points'; start: Pt; origin: IllustDoc; points: PointSel; moved: boolean}
  | {kind: 'pull'; objectId: string; index: number; origin: IllustDoc; moved: boolean}
  | {kind: 'segment'; start: Pt; objectId: string; cmd: number; t: number; origin: IllustDoc; moved: boolean}
  | {kind: 'guide'; guide: IllustGuide};

const HANDLE = 4;
const RULER = 20;
/** Just outside a corner of the bounding box the Selection tool rotates, as in Photo's Free Transform. */
const ROTATE_ZONE = 18;
const ROTATE_CURSOR_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">'
  + '<path d="M18 12a6 6 0 1 1-6-6h4" fill="none" stroke="white" stroke-width="4"/>'
  + '<path d="M18 12a6 6 0 1 1-6-6h4" fill="none" stroke="black" stroke-width="1.8"/>'
  + '<path d="M10 2 6 6l4 4" fill="none" stroke="black" stroke-width="1.8"/></svg>';
const ROTATE_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(ROTATE_CURSOR_SVG)}") 12 12, crosshair`;
const HANDLE_CURSORS = ['nwse-resize', 'ns-resize', 'nesw-resize', 'ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize', 'ew-resize'];
const BG = '#3c3c3c';
const SEL = '#4a9fff';
const LOCKED_KEYS = ['KeyN', 'KeyW'];
type KeyboardLock = {lock?: (codes?: string[]) => Promise<void>; unlock?: () => void};

/** Same tick spacing rule as Photo's rulers. */
function rulerStep(zoom: number) {
  let step = 50;
  while (step * zoom < 48) step *= 2;
  return step;
}

const handlePoints = (b: Box): Pt[] => [
  {x: b.x, y: b.y}, {x: b.x + b.w / 2, y: b.y}, {x: b.x + b.w, y: b.y}, {x: b.x + b.w, y: b.y + b.h / 2},
  {x: b.x + b.w, y: b.y + b.h}, {x: b.x + b.w / 2, y: b.y + b.h}, {x: b.x, y: b.y + b.h}, {x: b.x, y: b.y + b.h / 2}
];

/** New edges for a bounding-box handle drag. Edges may cross, which flips the artwork. */
function scaledEdges(b: Box, h: number, p: Pt, keep: boolean, center: boolean) {
  const left = h === 0 || h === 6 || h === 7, right = h >= 2 && h <= 4;
  const top = h <= 2, bottom = h >= 4 && h <= 6;
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  let x1 = b.x, y1 = b.y, x2 = b.x + b.w, y2 = b.y + b.h;
  if (keep && (left || right) && (top || bottom) && b.w && b.h) {
    const ax = center ? cx : left ? x2 : x1, ay = center ? cy : top ? y2 : y1;
    const dx = p.x - ax, dy = p.y - ay;
    const s = Math.max(Math.abs(dx) / (center ? b.w / 2 : b.w), Math.abs(dy) / (center ? b.h / 2 : b.h));
    const nx = ax + Math.sign(dx || 1) * (center ? b.w / 2 : b.w) * s, ny = ay + Math.sign(dy || 1) * (center ? b.h / 2 : b.h) * s;
    if (center) return {x1: 2 * cx - nx, y1: 2 * cy - ny, x2: nx, y2: ny, left, top};
    return {x1: left ? nx : ax, y1: top ? ny : ay, x2: left ? ax : nx, y2: top ? ay : ny, left, top};
  }
  if (left) x1 = p.x;
  if (right) x2 = p.x;
  if (top) y1 = p.y;
  if (bottom) y2 = p.y;
  if (center) {
    if (left) x2 = 2 * cx - x1;
    if (right) x1 = 2 * cx - x2;
    if (top) y2 = 2 * cy - y1;
    if (bottom) y1 = 2 * cy - y2;
  }
  return {x1, y1, x2, y2, left, top};
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const escapeXml = (s: string) => s.replace(/[<>&"]/g, c => ({'<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;'}[c]!));

function toSvg(doc: IllustDoc): string {
  const body = doc.layers.filter(l => !l.hidden).map(l => {
    const paths = l.objects.filter(o => !o.hidden).map(o =>
      `<path d="${o.d}" fill="${o.fill ?? 'none'}" fill-rule="${o.fillRule}"` +
      (o.stroke ? ` stroke="${o.stroke}" stroke-width="${o.strokeWidth}"` : '') + '/>').join('');
    return `<g id="${escapeXml(l.name)}">${paths}</g>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${doc.width}" height="${doc.height}" viewBox="0 0 ${doc.width} ${doc.height}">${body}</svg>`;
}

/** Imports the shapes of an SVG file; CanvasKit normalizes every path command (arcs included). */
function fromSvg(ck: CanvasKit, text: string): IllustDoc {
  const svg = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
  const vb = svg.getAttribute('viewBox')?.split(/[\s,]+/).map(Number);
  const width = Math.round(vb?.[2] || parseFloat(svg.getAttribute('width') || '') || 800);
  const height = Math.round(vb?.[3] || parseFloat(svg.getAttribute('height') || '') || 600);
  const doc = newDoc(width, height);
  const attr = (el: Element, name: string): string | null => {
    for (let e: Element | null = el; e && e !== svg.parentElement; e = e.parentElement) {
      const style = e.getAttribute('style')?.match(new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`))?.[1];
      const v = style ?? e.getAttribute(name);
      if (v) return v.trim();
    }
    return null;
  };
  const n = (el: Element, a: string) => parseFloat(el.getAttribute(a) || '0');
  const objects: IllustObject[] = [];
  svg.querySelectorAll('path,rect,circle,ellipse,line,polygon,polyline').forEach(el => {
    let d = '';
    const tag = el.tagName.toLowerCase();
    if (tag === 'path') d = el.getAttribute('d') || '';
    else if (tag === 'rect') d = rectPath({x: n(el, 'x'), y: n(el, 'y'), w: n(el, 'width'), h: n(el, 'height')});
    else if (tag === 'circle') d = ellipsePath({x: n(el, 'cx') - n(el, 'r'), y: n(el, 'cy') - n(el, 'r'), w: 2 * n(el, 'r'), h: 2 * n(el, 'r')});
    else if (tag === 'ellipse') d = ellipsePath({x: n(el, 'cx') - n(el, 'rx'), y: n(el, 'cy') - n(el, 'ry'), w: 2 * n(el, 'rx'), h: 2 * n(el, 'ry')});
    else if (tag === 'line') d = linePath(n(el, 'x1'), n(el, 'y1'), n(el, 'x2'), n(el, 'y2'));
    else d = 'M' + (el.getAttribute('points') || '').trim() + (tag === 'polygon' ? 'Z' : '');
    const path = ck.Path.MakeFromSVGString(d);
    if (!path) return;
    d = path.toSVGString();
    path.delete();
    const fill = attr(el, 'fill');
    const stroke = attr(el, 'stroke');
    objects.push({
      id: newId('obj'), name: tag === 'path' ? 'Path' : tag[0].toUpperCase() + tag.slice(1), d,
      fill: fill === 'none' ? null : fill?.startsWith('#') ? fill : '#000000',
      stroke: stroke && stroke !== 'none' && stroke.startsWith('#') ? stroke : null,
      strokeWidth: parseFloat(attr(el, 'stroke-width') || '1') || 1,
      fillRule: attr(el, 'fill-rule') === 'evenodd' ? 'evenodd' : 'nonzero',
      hidden: false, locked: false, groupId: null
    });
  });
  return addToLayer(doc, doc.layers[0].id, objects);
}

export default function IllustEditor() {
  const [ck, setCk] = useState<CanvasKit | null>(null);
  const [ckError, setCkError] = useState('');
  const [sessions, setSessions] = useState<Session[]>([]);
  const [activeId, setActiveId] = useState('');
  const [tool, setToolState] = useState<IllustTool>('select');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [activeLayerId, setActiveLayerId] = useState('');
  const [selectedLayerIds, setSelectedLayerIds] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [renameId, setRenameId] = useState('');
  const [view, setView] = useState<View>({zoom: 1, panX: 0, panY: 0});
  const [fill, setFill] = useState<string | null>('#ffffff');
  const [stroke, setStroke] = useState<string | null>('#000000');
  const [strokeWidth, setStrokeWidth] = useState(1);
  const [colorFocus, setColorFocus] = useState<'fill' | 'stroke'>('fill');
  const [outline, setOutline] = useState(false);
  const [showPathfinder, setShowPathfinder] = useState(true);
  const [sidebarTab, setSidebarTab] = useState<'layers' | 'history'>('layers');
  const [menuOpen, setMenuOpen] = useState<IllustMenuKey | null>(null);
  const [newDialog, setNewDialog] = useState<{width: number; height: number} | null>(null);
  const [pen, setPen] = useState<Anchor[]>([]);
  const [cursor, setCursor] = useState<Pt>({x: 0, y: 0});
  const [spacePan, setSpacePan] = useState(false);
  const [altDown, setAltDown] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [contextMenu, setContextMenu] = useState<{x: number; y: number} | null>(null);
  const [showRulers, setShowRulers] = useState(false);
  const [shapeTool, setShapeTool] = useState<IllustTool>('rect');
  const [shapeFlyout, setShapeFlyout] = useState(false);
  const holdTimerRef = useRef<number | null>(null);
  const [shapeOpts, setShapeOpts] = useState<ShapeOptions>({radius: 12, sides: 6, points: 5, inner: 0.5});
  const shapeOptsRef = useRef(shapeOpts);
  shapeOptsRef.current = shapeOpts;
  const [zoomDraft, setZoomDraft] = useState<string | null>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const restoredRef = useRef(false);

  const viewportRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const surfaceRef = useRef<Surface | null>(null);
  const pathCache = useRef(new Map<string, Path>());
  const dragRef = useRef<Drag | null>(null);
  const hoverRef = useRef<Pt | null>(null);
  const clipboardRef = useRef<IllustObject[]>([]);
  const lastPathfinderRef = useRef<PathfinderOp | null>(null);
  const lastMoveRef = useRef<{dx: number; dy: number; dup: boolean} | null>(null);
  const frameRef = useRef(0);
  /** The open path the pen is extending, replaced on finish instead of adding a new object. */
  const penTargetRef = useRef<string | null>(null);
  /** What a pen click would do at the pointer, for the cursor marker and the hover highlight. */
  const [penIntentKind, setPenIntentKind] = useState<PenIntentKind>('new');
  const penHoverRef = useRef<{kind: PenIntentKind; x: number; y: number} | null>(null);

  const session = sessions.find(s => s.id === activeId) ?? null;
  const doc = session?.doc ?? null;
  const hasDoc = !!doc;

  // Latest values for event handlers and the render loop.
  const guides = session?.guides ?? [];
  const live = useRef({doc, view, selectedIds, tool, pen, outline, activeLayerId, fill, stroke, strokeWidth, showRulers, guides});
  live.current = {doc, view, selectedIds, tool, pen, outline, activeLayerId, fill, stroke, strokeWidth, showRulers, guides};

  useEffect(() => {
    document.body.classList.add('illust-mode');
    return () => document.body.classList.remove('illust-mode');
  }, []);

  useEffect(() => {
    loadCanvasKit().then(setCk, error => setCkError(String(error?.message ?? error)));
  }, []);

  // ---------- Workspace autosave (restored on refresh, like Photo) ----------

  useEffect(() => {
    let cancelled = false;
    loadIllustWorkspace().then(w => {
      if (cancelled) return;
      if (w?.documents.length) {
        const restored: Session[] = w.documents.map(x => ({
          id: x.id, name: x.name, doc: x.doc, guides: x.guides ?? [], dirty: x.dirty, past: [], future: [], label: 'Restored', at: 0
        }));
        const active = restored.find(r => r.id === w.activeId) ?? restored[0];
        setSessions(restored);
        setActiveId(active.id);
        setActiveLayerId(active.doc.layers[active.doc.layers.length - 1].id);
        setView(w.view);
      }
      restoredRef.current = true;
    }, error => {
      console.error('Failed to restore the Illust workspace', error);
      restoredRef.current = true;
    });
    return () => { cancelled = true; };
  }, []);

  const workspaceRef = useRef({sessions, activeId, view});
  workspaceRef.current = {sessions, activeId, view};
  const persistWorkspace = useCallback(() => {
    if (!restoredRef.current) return;
    const w = workspaceRef.current;
    const job = w.sessions.length
      ? saveIllustWorkspace({
        version: 1, activeId: w.activeId, view: w.view,
        documents: w.sessions.map(x => ({id: x.id, name: x.name, doc: x.doc, guides: x.guides, dirty: x.dirty}))
      })
      : clearIllustWorkspace();
    job.catch(error => console.error('Illust autosave failed', error));
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(persistWorkspace, 1000);
    return () => window.clearTimeout(timer);
  }, [sessions, activeId, view, persistWorkspace]);

  useEffect(() => {
    window.addEventListener('pagehide', persistWorkspace);
    window.addEventListener('beforeunload', persistWorkspace);
    return () => {
      window.removeEventListener('pagehide', persistWorkspace);
      window.removeEventListener('beforeunload', persistWorkspace);
    };
  }, [persistWorkspace]);

  // ---------- Document sessions and history ----------

  const updateActive = useCallback((fn: (s: Session) => Session) => {
    setSessions(prev => prev.map(s => s.id === activeId ? fn(s) : s));
  }, [activeId]);

  /** Records a step. With `merge`, a repeat of the same step within a second replaces it (color pickers, fields). */
  const commit = useCallback((label: string, next: IllustDoc, merge = false) => {
    updateActive(s => {
      if (merge && s.label === label && Date.now() - s.at < 1000) return {...s, doc: next, at: Date.now(), dirty: true};
      return {...s, past: [...s.past, {label: s.label, doc: s.doc}], future: [], doc: next, label, dirty: true, at: Date.now()};
    });
  }, [updateActive]);

  /** Shows a drag preview without a history step; `finishDrag` records it. */
  const setLiveDoc = useCallback((next: IllustDoc) => updateActive(s => ({...s, doc: next})), [updateActive]);
  const finishDrag = useCallback((label: string, origin: IllustDoc) => {
    updateActive(s => ({...s, past: [...s.past, {label: s.label, doc: origin}], future: [], label, dirty: true, at: Date.now()}));
  }, [updateActive]);

  const edit = useCallback((label: string, fn: (d: IllustDoc) => IllustDoc, merge = false) => {
    const current = live.current.doc;
    if (current) commit(label, fn(current), merge);
  }, [commit]);

  const undo = useCallback(() => updateActive(s => {
    const prev = s.past[s.past.length - 1];
    if (!prev) return s;
    return {...s, past: s.past.slice(0, -1), future: [{label: s.label, doc: s.doc}, ...s.future], doc: prev.doc, label: prev.label, dirty: true, at: 0};
  }), [updateActive]);

  const redo = useCallback(() => updateActive(s => {
    const next = s.future[0];
    if (!next) return s;
    return {...s, future: s.future.slice(1), past: [...s.past, {label: s.label, doc: s.doc}], doc: next.doc, label: next.label, dirty: true, at: 0};
  }), [updateActive]);

  const jumpHistory = (index: number) => updateActive(s => {
    const all = [...s.past, {label: s.label, doc: s.doc}, ...s.future];
    return {...s, past: all.slice(0, index), doc: all[index].doc, label: all[index].label, future: all.slice(index + 1), at: 0};
  });

  const fitView = useCallback((d: IllustDoc) => {
    const el = viewportRef.current;
    if (!el) return;
    // Same fit rule as Photo: 92% of the space that fits the whole artboard.
    const zoom = clampZoom(Math.min(el.clientWidth / d.width, el.clientHeight / d.height) * 0.92);
    setView({zoom, panX: (el.clientWidth - d.width * zoom) / 2, panY: (el.clientHeight - d.height * zoom) / 2});
  }, []);

  const actualSize = useCallback(() => {
    const el = viewportRef.current, d = live.current.doc;
    if (!el || !d) return;
    setView({zoom: 1, panX: (el.clientWidth - d.width) / 2, panY: (el.clientHeight - d.height) / 2});
  }, []);

  const openSession = useCallback((name: string, d: IllustDoc, guides: IllustGuide[] = []) => {
    const s: Session = {id: newId('doc'), name, doc: d, past: [], future: [], label: 'Open', dirty: false, at: 0, guides};
    setSessions(prev => [...prev, s]);
    setActiveId(s.id);
    setSelectedIds([]);
    setActiveLayerId(d.layers[d.layers.length - 1].id);
    setSelectedLayerIds([d.layers[d.layers.length - 1].id]);
    setPen([]);
    requestAnimationFrame(() => fitView(d));
  }, [fitView]);

  const switchTo = (id: string) => {
    const s = sessions.find(x => x.id === id);
    if (!s) return;
    setActiveId(id);
    setSelectedIds([]);
    setPen([]);
    setActiveLayerId(s.doc.layers[s.doc.layers.length - 1].id);
    setSelectedLayerIds([]);
    requestAnimationFrame(() => fitView(s.doc));
  };

  const closeDocument = useCallback((id: string) => {
    const s = sessions.find(x => x.id === id);
    if (!s || (s.dirty && !window.confirm(`Close "${s.name}" without saving?`))) return;
    const rest = sessions.filter(x => x.id !== id);
    setSessions(rest);
    if (id === activeId) {
      const next = rest[rest.length - 1];
      setActiveId(next?.id ?? '');
      setSelectedIds([]);
      setPen([]);
      if (next) {
        setActiveLayerId(next.doc.layers[next.doc.layers.length - 1].id);
        requestAnimationFrame(() => fitView(next.doc));
      }
    }
  }, [sessions, activeId, fitView]);

  // ---------- Rendering ----------

  const getPath = useCallback((d: string, rule: IllustObject['fillRule']): Path => {
    const cache = pathCache.current;
    const key = rule + d;
    let p = cache.get(key);
    if (!p) {
      if (cache.size > 3000) { cache.forEach(x => x.delete()); cache.clear(); }
      p = makePath(ck!, d, rule);
      cache.set(key, p);
    }
    return p;
  }, [ck]);

  const boundsOf = useCallback((ids: string[]): Box | null => {
    const d = live.current.doc;
    if (!ck || !d) return null;
    return unionBox(selectedInOrder(d, ids).map(o => pathBounds(ck, o.d)));
  }, [ck]);

  /** Rulers and guides on a 2D canvas above the artwork, drawn the same way as Photo's. */
  const drawOverlay = () => {
    const canvas = overlayRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const vw = canvas.width / dpr, vh = canvas.height / dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, vw, vh);
    const {doc: d, view: v, showRulers: rulers, guides: gs} = live.current;
    if (!d) return;
    const drag = dragRef.current;
    const draft = drag?.kind === 'guide' ? drag.guide : null;
    const all = draft ? [...gs.filter(g => g.id !== draft.id), draft] : gs;
    if (all.length) {
      ctx.save();
      ctx.beginPath(); ctx.rect(v.panX, v.panY, d.width * v.zoom, d.height * v.zoom); ctx.clip();
      ctx.strokeStyle = '#00d8ff'; ctx.lineWidth = 1;
      ctx.beginPath();
      for (const g of all) {
        if (g.orientation === 'vertical') {
          const x = Math.round(v.panX + g.position * v.zoom) + 0.5;
          ctx.moveTo(x, v.panY); ctx.lineTo(x, v.panY + d.height * v.zoom);
        } else {
          const y = Math.round(v.panY + g.position * v.zoom) + 0.5;
          ctx.moveTo(v.panX, y); ctx.lineTo(v.panX + d.width * v.zoom, y);
        }
      }
      ctx.stroke(); ctx.restore();
    }
    if (rulers) {
      const step = rulerStep(v.zoom);
      ctx.fillStyle = '#30343a';
      ctx.fillRect(0, 0, vw, RULER);
      ctx.fillRect(0, 0, RULER, vh);
      ctx.strokeStyle = '#9ca8b5';
      ctx.fillStyle = '#cbd3dc';
      ctx.font = '9px ui-monospace, monospace';
      ctx.beginPath();
      for (let value = 0; value <= d.width; value += step) {
        const x = v.panX + value * v.zoom;
        if (x < RULER || x > vw) continue;
        ctx.moveTo(x + .5, RULER); ctx.lineTo(x + .5, 12);
        ctx.fillText(String(Math.round(value)), x + 2, 9);
      }
      for (let value = 0; value <= d.height; value += step) {
        const y = v.panY + value * v.zoom;
        if (y < RULER || y > vh) continue;
        ctx.moveTo(RULER, y + .5); ctx.lineTo(12, y + .5);
        ctx.save(); ctx.translate(8, y + 2); ctx.rotate(-Math.PI / 2); ctx.fillText(String(Math.round(value)), 0, 0); ctx.restore();
      }
      ctx.stroke();
      ctx.fillStyle = '#25282c'; ctx.fillRect(0, 0, RULER, RULER);
    }
  };

  const draw = useCallback(() => {
    frameRef.current = 0;
    const surface = surfaceRef.current;
    if (!ck || !surface) return;
    const c = surface.getCanvas();
    const dpr = window.devicePixelRatio || 1;
    const {doc: d, view: v, selectedIds: sel, tool: t, pen: anchors, outline: ol, fill: f, stroke: st, strokeWidth: sw} = live.current;
    c.clear(ck.parseColorString(BG));
    const paint = new ck.Paint();
    paint.setAntiAlias(true);
    const fillPaint = (color: string) => { paint.setStyle(ck.PaintStyle.Fill); paint.setColor(ck.parseColorString(color)); };
    const strokePaint = (color: string, width: number) => {
      paint.setStyle(ck.PaintStyle.Stroke); paint.setStrokeWidth(width); paint.setColor(ck.parseColorString(color));
    };
    const drawObject = (o: Pick<IllustObject, 'd' | 'fill' | 'stroke' | 'strokeWidth' | 'fillRule'>) => {
      if (!o.d) return;
      const p = getPath(o.d, o.fillRule);
      if (ol) { strokePaint('#000000', 1 / v.zoom); c.drawPath(p, paint); return; }
      if (o.fill) { fillPaint(o.fill); c.drawPath(p, paint); }
      if (o.stroke && o.strokeWidth > 0) { strokePaint(o.stroke, o.strokeWidth); c.drawPath(p, paint); }
    };
    if (d) {
      c.save();
      c.scale(dpr, dpr);
      c.translate(v.panX, v.panY);
      c.scale(v.zoom, v.zoom);
      fillPaint('#ffffff');
      c.drawRect(ck.XYWHRect(0, 0, d.width, d.height), paint);
      for (const layer of d.layers) {
        if (layer.hidden) continue;
        for (const o of layer.objects) if (!o.hidden) drawObject(o);
      }
      const drag = dragRef.current;
      if (drag?.kind === 'draw' && Math.hypot(drag.end.x - drag.anchor.x, drag.end.y - drag.anchor.y) > 0) {
        const shape = buildShape(drag.tool, drag.anchor, drag.end, drag.shift, drag.alt, shapeOptsRef.current);
        drawObject({d: shape, fill: drag.tool === 'line' ? null : f, stroke: drag.tool === 'line' ? st ?? '#000000' : st, strokeWidth: sw, fillRule: 'nonzero'});
      }
      // Selection outlines, in artwork space with a hairline width.
      const objects = selectedInOrder(d, sel);
      const hovered = hoverObjectRef.current && !sel.includes(hoverObjectRef.current) && !dragRef.current
        ? allObjects(d).find(o => o.id === hoverObjectRef.current) : null;
      if (hovered) { strokePaint(SEL, 1.5 / v.zoom); c.drawPath(getPath(hovered.d, hovered.fillRule), paint); }
      strokePaint(SEL, 1 / v.zoom);
      for (const o of objects) c.drawPath(getPath(o.d, o.fillRule), paint);
      if (anchors.length) {
        const preview = anchorsToPath(anchors, false);
        if (preview) {
          drawObject({d: preview, fill: null, stroke: st ?? '#000000', strokeWidth: sw, fillRule: 'nonzero'});
          strokePaint(SEL, 1 / v.zoom);
          c.drawPath(getPath(preview, 'nonzero'), paint);
        }
        const last = anchors[anchors.length - 1], hover = hoverRef.current;
        if (hover && !dragRef.current) {
          // Rubber band: the next segment as it would be drawn, curving out of the last handle.
          const target = penHoverRef.current?.kind === 'close' ? anchors[0] : hover;
          const inX = penHoverRef.current?.kind === 'close' ? anchors[0].inX : target.x;
          const inY = penHoverRef.current?.kind === 'close' ? anchors[0].inY : target.y;
          const band = `M${last.x} ${last.y}C${last.outX} ${last.outY} ${inX} ${inY} ${target.x} ${target.y}`;
          strokePaint(SEL, 1 / v.zoom);
          c.drawPath(getPath(band, 'nonzero'), paint);
        }
      }
      c.restore();

      // Handles and points in screen space.
      c.save();
      c.scale(dpr, dpr);
      const toScreen = (p: Pt): Pt => ({x: p.x * v.zoom + v.panX, y: p.y * v.zoom + v.panY});
      const square = (p: Pt, filled: boolean) => {
        const s = toScreen(p);
        const r = ck.XYWHRect(s.x - HANDLE, s.y - HANDLE, HANDLE * 2, HANDLE * 2);
        fillPaint(filled ? SEL : '#ffffff'); c.drawRect(r, paint);
        strokePaint(SEL, 1); c.drawRect(r, paint);
      };
      if (t === 'select' || t === 'rotate') {
        const box = boundsOf(sel);
        if (box && !dragRef.current?.kind.match(/^(move|rotate)$/)) {
          const a = toScreen({x: box.x, y: box.y});
          strokePaint(SEL, 1);
          c.drawRect(ck.XYWHRect(a.x, a.y, box.w * v.zoom, box.h * v.zoom), paint);
          if (t === 'select') handlePoints(box).forEach(p => square(p, false));
          else {
            const m = toScreen({x: box.x + box.w / 2, y: box.y + box.h / 2});
            c.drawLine(m.x - 6, m.y, m.x + 6, m.y, paint);
            c.drawLine(m.x, m.y - 6, m.x, m.y + 6, paint);
          }
        }
      }
      if (t === 'direct' || t === 'pen') {
        strokePaint(SEL, 1);
        for (const o of objects) {
          const pts = pathPoints(o.d);
          pts.forEach((p, i) => {
            if (p.anchor) return;
            // A cubic's first handle belongs to the previous anchor, the second to its own anchor.
            const owner = p.idx === 0 ? [...pts.slice(0, i)].reverse().find(q => q.anchor) : pts.find((q, j) => j > i && q.anchor);
            const a = toScreen(p);
            if (owner) { const b = toScreen(owner); strokePaint(SEL, 1); c.drawLine(a.x, a.y, b.x, b.y, paint); }
            fillPaint(SEL); c.drawCircle(a.x, a.y, 3, paint);
          });
          const picked = selPointsRef.current[o.id] ?? [];
          pts.filter(p => p.anchor).forEach(p => square(p, picked.includes(p.cmd)));
        }
      }
      anchors.forEach((a, i) => {
        if (a.outX !== a.x || a.outY !== a.y) {
          const o = toScreen({x: a.outX, y: a.outY}), n = toScreen({x: a.inX, y: a.inY});
          strokePaint(SEL, 1); c.drawLine(n.x, n.y, o.x, o.y, paint);
          fillPaint(SEL); c.drawCircle(o.x, o.y, 3, paint); c.drawCircle(n.x, n.y, 3, paint);
        }
        square(a, i === anchors.length - 1);
      });
      const ph = penHoverRef.current;
      if (t === 'pen' && ph && !dragRef.current) {
        // The anchor the pen would act on, highlighted like Photo's close-point hover.
        const sp = toScreen(ph);
        fillPaint(ph.kind === 'delete' ? '#ff6b6b' : '#ffcc33');
        c.drawCircle(sp.x, sp.y, 5, paint);
        strokePaint('#2288dd', 1);
        c.drawCircle(sp.x, sp.y, 5, paint);
      }
      if (drag?.kind === 'marquee') {
        const a = toScreen(drag.start), b = toScreen(drag.end);
        const r = normalizeBox(a.x, a.y, b.x, b.y);
        strokePaint('#9a9a9a', 1);
        c.drawRect(ck.XYWHRect(r.x, r.y, r.w, r.h), paint);
      }
      c.restore();
    }
    paint.delete();
    surface.flush();
    drawOverlay();
  }, [ck, getPath, boundsOf]);

  const requestDraw = useCallback(() => {
    if (!frameRef.current) frameRef.current = requestAnimationFrame(draw);
  }, [draw]);

  useEffect(() => { requestDraw(); });

  // One surface per canvas size; the canvas is re-sized with the viewport.
  useEffect(() => {
    const el = viewportRef.current, canvas = canvasRef.current;
    if (!ck || !el || !canvas) return;
    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.round(el.clientWidth * dpr));
      canvas.height = Math.max(1, Math.round(el.clientHeight * dpr));
      if (overlayRef.current) { overlayRef.current.width = canvas.width; overlayRef.current.height = canvas.height; }
      surfaceRef.current?.delete();
      surfaceRef.current = ck.MakeWebGLCanvasSurface(canvas) ?? ck.MakeSWCanvasSurface(canvas);
      requestDraw();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    return () => {
      ro.disconnect();
      surfaceRef.current?.delete();
      surfaceRef.current = null;
    };
  }, [ck, hasDoc, requestDraw]);

  useEffect(() => () => { pathCache.current.forEach(p => p.delete()); pathCache.current.clear(); }, []);

  // ---------- Selection and color ----------

  const toDoc = (e: {clientX: number; clientY: number}): Pt => {
    const r = canvasRef.current!.getBoundingClientRect();
    const v = live.current.view;
    return {x: (e.clientX - r.left - v.panX) / v.zoom, y: (e.clientY - r.top - v.panY) / v.zoom};
  };

  const select = useCallback((ids: string[]) => {
    setSelectedIds(ids);
    const d = live.current.doc;
    const first = d && ids.length ? allObjects(d).find(o => o.id === ids[ids.length - 1]) : null;
    if (first && d) {
      setFill(first.fill);
      setStroke(first.stroke);
      setStrokeWidth(first.strokeWidth);
      const layer = layerOf(d, first.id);
      if (layer) { setActiveLayerId(layer.id); setSelectedLayerIds([layer.id]); }
    }
  }, []);

  const hitTop = (p: Pt): IllustObject | null => {
    const d = live.current.doc;
    if (!ck || !d) return null;
    const objects = pickableObjects(d);
    const tol = 4 / live.current.view.zoom;
    for (let i = objects.length - 1; i >= 0; i--) {
      const o = live.current.outline ? {...objects[i], fill: null} : objects[i];
      if (hitObject(o, p.x, p.y, tol)) return objects[i];
    }
    return null;
  };

  const applyStyle = (patch: Partial<Pick<IllustObject, 'fill' | 'stroke' | 'strokeWidth'>>, label: string) => {
    const ids = live.current.selectedIds;
    if ('fill' in patch) setFill(patch.fill ?? null);
    if ('stroke' in patch) setStroke(patch.stroke ?? null);
    if (patch.strokeWidth !== undefined) setStrokeWidth(patch.strokeWidth);
    if (ids.length) edit(label, d => mapObjects(d, o => ids.includes(o.id) ? {...o, ...patch} : o), true);
  };

  const setTool = (next: IllustTool) => {
    if (live.current.tool === 'pen' && next !== 'pen') finishPenRef.current(false);
    if (SHAPE_TOOLS.includes(next)) setShapeTool(next);
    setShapeFlyout(false);
    setToolState(next);
  };

  // ---------- Object commands ----------

  const addObject = (o: Omit<IllustObject, 'id' | 'hidden' | 'locked' | 'groupId' | 'fillRule'>, label: string) => {
    const d = live.current.doc;
    if (!d) return;
    const layerId = d.layers.some(l => l.id === live.current.activeLayerId) ? live.current.activeLayerId : d.layers[d.layers.length - 1].id;
    const obj: IllustObject = {...o, id: newId('obj'), hidden: false, locked: false, groupId: null, fillRule: 'nonzero'};
    commit(label, addToLayer(d, layerId, [obj]));
    setSelectedIds([obj.id]);
  };

  const finishPen = (closed: boolean, anchors = live.current.pen, removeId: string | null = null) => {
    const targetId = penTargetRef.current;
    penTargetRef.current = null;
    setPen([]);
    if (anchors.length < 2) return;
    if (targetId) {
      const d = anchorsToPath(anchors, closed);
      edit('Pen', doc => {
        const next = mapObjects(doc, o => o.id === targetId ? {...o, d} : o);
        return removeId ? {...next, layers: next.layers.map(l => ({...l, objects: l.objects.filter(o => o.id !== removeId)}))} : next;
      });
      setSelectedIds([targetId]);
      return;
    }
    if (removeId) {
      // Joined onto another open path: the joined path becomes the result, keeping its style.
      penTargetRef.current = removeId;
      finishPen(closed, anchors);
      return;
    }
    const {fill: f, stroke: st, strokeWidth: sw} = live.current;
    addObject({name: 'Path', d: anchorsToPath(anchors, closed), fill: f, stroke: closed || f ? st : st ?? '#000000', strokeWidth: sw}, 'Pen');
  };
  const finishPenRef = useRef(finishPen);
  finishPenRef.current = finishPen;

  const deleteSelection = () => {
    const ids = live.current.selectedIds;
    if (!ids.length) return;
    edit('Delete', d => ({...d, layers: d.layers.map(l => ({...l, objects: l.objects.filter(o => !ids.includes(o.id))}))}));
    setSelectedIds([]);
  };

  /** Places objects just above (front) or below (back) the selection, or at the top/bottom of the active layer. */
  const placeRelative = (objects: IllustObject[], front: boolean, label: string) => {
    const d = live.current.doc;
    if (!d || !objects.length) return;
    const sel = selectedInOrder(d, live.current.selectedIds);
    const anchor = front ? sel[sel.length - 1] : sel[0];
    let next: IllustDoc;
    if (anchor) {
      const layer = layerOf(d, anchor.id)!;
      const i = layer.objects.findIndex(o => o.id === anchor.id);
      next = insertAt(d, layer.id, front ? i + 1 : i, objects);
    } else {
      const layerId = d.layers.some(l => l.id === live.current.activeLayerId) ? live.current.activeLayerId : d.layers[d.layers.length - 1].id;
      next = front ? addToLayer(d, layerId, objects) : insertAt(d, layerId, 0, objects);
    }
    commit(label, next);
    setSelectedIds(objects.map(o => o.id));
  };

  const copy = () => {
    const d = live.current.doc;
    if (!d || !ck) return;
    const picked = selectedInOrder(d, live.current.selectedIds);
    clipboardRef.current = picked;
    if (!picked.length) return;
    // Also on the system clipboard as SVG, which Photo pastes as vector shape layers.
    const text = toVectorClipboard(picked.map(o => {
      const b = pathBounds(ck, o.d);
      return {name: o.name, d: translatePath(o.d, -b.x, -b.y), x: b.x, y: b.y, w: b.w, h: b.h,
        fill: o.fill, stroke: o.stroke, strokeWidth: o.strokeWidth, fillRule: o.fillRule};
    }));
    void navigator.clipboard.writeText(text);
  };
  const cut = () => { copy(); deleteSelection(); };
  const paste = (mode: 'offset' | 'front' | 'back') => {
    const items = cloneObjects(clipboardRef.current);
    if (!items.length) return;
    if (mode === 'offset') {
      const moved = items.map(o => ({...o, d: translatePath(o.d, 10, 10)}));
      clipboardRef.current = moved;
      placeRelative(moved, true, 'Paste');
      return;
    }
    placeRelative(items, mode === 'front', mode === 'front' ? 'Paste in Front' : 'Paste in Back');
  };

  const nudge = (dx: number, dy: number) => {
    const ids = live.current.selectedIds;
    if (!ids.length) return;
    edit('Nudge', d => mapObjects(d, o => ids.includes(o.id) ? {...o, d: translatePath(o.d, dx, dy)} : o), true);
  };

  const transformAgain = () => {
    const m = lastMoveRef.current, d = live.current.doc;
    if (!m || !d) return;
    const sel = selectedInOrder(d, live.current.selectedIds);
    if (!sel.length) return;
    if (m.dup) placeRelative(cloneObjects(sel).map(o => ({...o, d: translatePath(o.d, m.dx, m.dy)})), true, 'Transform Again');
    else nudgeLabel(m.dx, m.dy, 'Transform Again');
  };
  const nudgeLabel = (dx: number, dy: number, label: string) => {
    const ids = live.current.selectedIds;
    edit(label, d => mapObjects(d, o => ids.includes(o.id) ? {...o, d: translatePath(o.d, dx, dy)} : o));
  };

  const doArrange = (mode: ArrangeMode) => {
    const ids = live.current.selectedIds;
    if (!ids.length) return;
    const labels: Record<ArrangeMode, string> = {front: 'Bring to Front', forward: 'Bring Forward', backward: 'Send Backward', back: 'Send to Back'};
    edit(labels[mode], d => arrange(d, ids, mode));
  };

  const group = () => {
    const d = live.current.doc, ids = live.current.selectedIds;
    if (!d || ids.length < 2) return;
    const gid = newId('group');
    const {doc: rest, picked, layerId, at} = extract(d, ids);
    commit('Group', insertAt(rest, layerId, at, picked.map(o => ({...o, groupId: gid}))));
  };
  const ungroup = () => {
    const ids = live.current.selectedIds;
    if (ids.length) edit('Ungroup', d => mapObjects(d, o => ids.includes(o.id) ? {...o, groupId: null} : o));
  };

  const setFlag = (flag: 'locked' | 'hidden', value: boolean, all: boolean) => {
    const ids = live.current.selectedIds;
    if (!all && !ids.length) return;
    const label = flag === 'locked' ? (value ? 'Lock' : 'Unlock All') : (value ? 'Hide' : 'Show All');
    edit(label, d => mapObjects(d, o => (all || ids.includes(o.id)) ? {...o, [flag]: value} : o));
    if (value) setSelectedIds([]);
  };

  const makeCompound = () => {
    const d = live.current.doc, ids = live.current.selectedIds;
    if (!d || ids.length < 2) return;
    const {doc: rest, picked, layerId, at} = extract(d, ids);
    const base = picked[0];
    const obj: IllustObject = {...base, id: newId('obj'), name: 'Compound Path', d: picked.map(o => o.d).join(''), fillRule: 'evenodd', groupId: null};
    commit('Make Compound Path', insertAt(rest, layerId, at, [obj]));
    setSelectedIds([obj.id]);
  };
  const releaseCompound = () => {
    const d = live.current.doc;
    if (!d) return;
    const targets = selectedInOrder(d, live.current.selectedIds).filter(o => splitSubpaths(o.d).length > 1);
    if (!targets.length) return;
    let next = d;
    const created: string[] = [];
    for (const t of targets) {
      const {doc: rest, layerId, at} = extract(next, [t.id]);
      const parts = splitSubpaths(t.d).map(sub => ({...t, id: newId('obj'), name: 'Path', d: sub, fillRule: 'nonzero' as const}));
      created.push(...parts.map(p => p.id));
      next = insertAt(rest, layerId, at, parts);
    }
    commit('Release Compound Path', next);
    setSelectedIds(created);
  };

  const runPathfinder = (op: PathfinderOp) => {
    const d = live.current.doc, ids = live.current.selectedIds;
    if (!ck || !d || ids.length < 2) return;
    const {doc: rest, picked, layerId, at} = extract(d, ids);
    const pieces = pathfinder(ck, picked, op);
    lastPathfinderRef.current = op;
    // Pathfinders leave a group of pieces (Ungroup to split them); Shape Modes leave one path.
    const groupId = GROUPED_OPS.has(op) && pieces.length > 1 ? newId('group') : null;
    const created: IllustObject[] = pieces.map(piece => ({
      ...piece, id: newId('obj'), name: 'Path', fillRule: 'nonzero', hidden: false, locked: false, groupId
    }));
    commit(PATHFINDER_LABEL[op], insertAt(rest, layerId, at, created));
    setSelectedIds(created.map(o => o.id));
  };

  const selectAll = () => {
    const d = live.current.doc;
    if (d) setSelectedIds(pickableObjects(d).map(o => o.id));
  };

  // ---------- Layer commands (same shortcuts as Photo) ----------

  const addLayer = () => {
    const d = live.current.doc;
    if (!d) return;
    const layer = newLayer(d.layers.length + 1);
    const i = d.layers.findIndex(l => l.id === live.current.activeLayerId);
    const layers = [...d.layers];
    layers.splice(i < 0 ? layers.length : i + 1, 0, layer);
    commit('New Layer', {...d, layers});
    setActiveLayerId(layer.id);
    setSelectedLayerIds([layer.id]);
  };

  const deleteLayers = () => {
    const d = live.current.doc;
    if (!d) return;
    const ids = selectedLayerIds.length ? selectedLayerIds : [live.current.activeLayerId];
    const layers = d.layers.filter(l => !ids.includes(l.id));
    if (!layers.length) return;
    commit('Delete Layer', {...d, layers});
    setActiveLayerId(layers[layers.length - 1].id);
    setSelectedLayerIds([]);
    setSelectedIds(prev => prev.filter(id => layers.some(l => l.objects.some(o => o.id === id))));
  };

  const duplicate = () => {
    const d = live.current.doc;
    if (!d) return;
    const sel = selectedInOrder(d, live.current.selectedIds);
    if (sel.length) { placeRelative(cloneObjects(sel), true, 'Duplicate'); return; }
    const src = d.layers.find(l => l.id === live.current.activeLayerId);
    if (!src) return;
    const copyLayer = {...src, id: newId('layer'), name: `${src.name} copy`, objects: cloneObjects(src.objects)};
    const layers = [...d.layers];
    layers.splice(layers.indexOf(src) + 1, 0, copyLayer);
    commit('Duplicate Layer', {...d, layers});
    setActiveLayerId(copyLayer.id);
    setSelectedLayerIds([copyLayer.id]);
  };

  /** Merges the selected layers into the topmost one, or merges down when only one is selected. */
  const mergeLayers = () => {
    const d = live.current.doc;
    if (!d) return;
    let ids = d.layers.filter(l => selectedLayerIds.includes(l.id)).map(l => l.id);
    if (ids.length < 2) {
      const i = d.layers.findIndex(l => l.id === live.current.activeLayerId);
      if (i < 1) return;
      ids = [d.layers[i - 1].id, d.layers[i].id];
    }
    const merged = d.layers.filter(l => ids.includes(l.id));
    const target = merged[merged.length - 1];
    const layers = d.layers.filter(l => !ids.includes(l.id) || l.id === target.id)
      .map(l => l.id === target.id ? {...l, objects: merged.flatMap(m => m.objects)} : l);
    commit('Merge Layers', {...d, layers});
    setActiveLayerId(target.id);
    setSelectedLayerIds([target.id]);
  };

  const moveLayer = (dir: 1 | -1) => {
    const d = live.current.doc;
    if (!d) return;
    const i = d.layers.findIndex(l => l.id === live.current.activeLayerId);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= d.layers.length) return;
    const layers = [...d.layers];
    [layers[i], layers[j]] = [layers[j], layers[i]];
    commit(dir > 0 ? 'Move Layer Up' : 'Move Layer Down', {...d, layers});
  };

  /** Same rules as Photo: Shift selects a range from the anchor, Ctrl/Command toggles, a plain click selects one. */
  const layerAnchorRef = useRef('');
  const clickLayer = (id: string, e: {shiftKey: boolean; ctrlKey: boolean; metaKey: boolean}) => {
    const d = live.current.doc;
    if (!d) return;
    setActiveLayerId(id);
    if (e.shiftKey) {
      const anchor = d.layers.some(l => l.id === layerAnchorRef.current) ? layerAnchorRef.current : activeLayerId || id;
      const a = d.layers.findIndex(l => l.id === anchor), b = d.layers.findIndex(l => l.id === id);
      setSelectedLayerIds(d.layers.slice(Math.min(a, b), Math.max(a, b) + 1).map(l => l.id));
      return;
    }
    layerAnchorRef.current = id;
    if (e.ctrlKey || e.metaKey) setSelectedLayerIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
    else setSelectedLayerIds([id]);
  };

  const objectAnchorRef = useRef('');
  const clickObject = (id: string, e: {shiftKey: boolean; ctrlKey: boolean; metaKey: boolean}) => {
    const d = live.current.doc;
    if (!d) return;
    const objects = allObjects(d);
    if (e.shiftKey && objects.some(o => o.id === objectAnchorRef.current)) {
      const a = objects.findIndex(o => o.id === objectAnchorRef.current), b = objects.findIndex(o => o.id === id);
      const pickable = new Set(pickableObjects(d).map(o => o.id));
      select(objects.slice(Math.min(a, b), Math.max(a, b) + 1).map(o => o.id).filter(x => pickable.has(x)));
      return;
    }
    objectAnchorRef.current = id;
    const ids = live.current.selectedIds;
    select(e.ctrlKey || e.metaKey ? (ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id]) : [id]);
  };

  // ---------- Photo's function keys, on vector art ----------

  const styleClipRef = useRef<Pick<IllustObject, 'fill' | 'stroke' | 'strokeWidth'> | null>(null);
  const copyStyle = () => {
    const d = live.current.doc;
    const o = d && selectedInOrder(d, live.current.selectedIds).pop();
    if (o) styleClipRef.current = {fill: o.fill, stroke: o.stroke, strokeWidth: o.strokeWidth};
  };
  const pasteStyle = () => { if (styleClipRef.current) applyStyle({...styleClipRef.current}, 'Paste Style'); };

  /** Crop: the artboard shrinks to the selection's bounds (all artwork when nothing is selected). */
  const cropArtboard = () => {
    const d = live.current.doc;
    if (!ck || !d) return;
    const ids = live.current.selectedIds.length ? live.current.selectedIds : allObjects(d).filter(o => !o.hidden).map(o => o.id);
    const box = boundsOf(ids);
    if (!box || box.w < 1 || box.h < 1) return;
    const next = mapObjects({...d, width: Math.ceil(box.w), height: Math.ceil(box.h)}, o => ({...o, d: translatePath(o.d, -box.x, -box.y)}));
    commit('Crop', next);
    updateActive(s => ({...s, guides: s.guides.map(g => ({...g, position: g.position - (g.orientation === 'vertical' ? box.x : box.y)}))}));
    requestAnimationFrame(() => fitView(next));
  };

  /** F7 / F8: reflect the selection across its own center. */
  const reflect = (horizontal: boolean) => {
    const ids = live.current.selectedIds;
    const box = boundsOf(ids);
    if (!box) return;
    const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
    edit(horizontal ? 'Reflect Horizontal' : 'Reflect Vertical', d => mapObjects(d, o => ids.includes(o.id)
      ? {...o, d: mapPath(o.d, (x, y) => horizontal ? [2 * cx - x, y] : [x, 2 * cy - y])} : o));
  };

  // ---------- Files ----------

  const createDocument = (width: number, height: number) => {
    setNewDialog(null);
    openSession(`Untitled-${sessions.length + 1}`, newDoc(width, height));
  };

  const openFiles = async (files: FileList | null) => {
    if (!files || !ck) return;
    for (const file of Array.from(files)) {
      const text = await file.text();
      const base = file.name.replace(/\.[^.]+$/, '');
      if (/\.svg$/i.test(file.name)) openSession(base, fromSvg(ck, text));
      else {
        const data = JSON.parse(text) as {format?: string; doc?: IllustDoc; guides?: IllustGuide[]};
        if (data.format !== 'kaisa-illust' || !data.doc) throw new Error(`${file.name} is not a Kaisa Illust file`);
        openSession(base, data.doc, data.guides ?? []);
      }
    }
  };

  const save = () => {
    if (!session) return;
    const file = {format: 'kaisa-illust', version: 1, doc: session.doc, guides: session.guides};
    download(new Blob([JSON.stringify(file)], {type: 'application/x-kaisa-illust'}), `${session.name}.killust`);
    updateActive(s => ({...s, dirty: false}));
  };

  const exportSvg = () => {
    if (session) download(new Blob([toSvg(session.doc)], {type: 'image/svg+xml'}), `${session.name}.svg`);
  };

  const exportPng = () => {
    if (!ck || !session) return;
    const d = session.doc;
    const surface = ck.MakeSurface(d.width, d.height);
    if (!surface) throw new Error('Could not create an export surface');
    const c = surface.getCanvas();
    const paint = new ck.Paint();
    paint.setAntiAlias(true);
    c.clear(ck.WHITE);
    for (const l of d.layers) {
      if (l.hidden) continue;
      for (const o of l.objects) {
        if (o.hidden) continue;
        const p = makePath(ck, o.d, o.fillRule);
        if (o.fill) { paint.setStyle(ck.PaintStyle.Fill); paint.setColor(ck.parseColorString(o.fill)); c.drawPath(p, paint); }
        if (o.stroke) {
          paint.setStyle(ck.PaintStyle.Stroke); paint.setStrokeWidth(o.strokeWidth);
          paint.setColor(ck.parseColorString(o.stroke)); c.drawPath(p, paint);
        }
        p.delete();
      }
    }
    const image = surface.makeImageSnapshot();
    const bytes = image.encodeToBytes();
    image.delete();
    paint.delete();
    surface.delete();
    if (!bytes) throw new Error('PNG encoding failed');
    download(new Blob([new Uint8Array(bytes)], {type: 'image/png'}), `${session.name}.png`);
  };

  const toggleFullscreen = async () => {
    if (document.fullscreenElement) { await document.exitFullscreen(); return; }
    await document.documentElement.requestFullscreen();
    await (navigator as Navigator & {keyboard?: KeyboardLock}).keyboard?.lock?.(LOCKED_KEYS);
  };

  useEffect(() => {
    const onChange = () => {
      const active = !!document.fullscreenElement;
      setFullscreen(active);
      if (!active) (navigator as Navigator & {keyboard?: KeyboardLock}).keyboard?.unlock?.();
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  // ---------- View ----------

  /** Sets the zoom keeping screen point (sx, sy) still, by default the viewport center. */
  const zoomTo = useCallback((next: (z: number) => number, sx?: number, sy?: number) => {
    const el = viewportRef.current;
    if (!el) return;
    setView(v => {
      const zoom = clampZoom(next(v.zoom));
      const x = sx ?? el.clientWidth / 2, y = sy ?? el.clientHeight / 2;
      return {zoom, panX: x - (x - v.panX) * zoom / v.zoom, panY: y - (y - v.panY) * zoom / v.zoom};
    });
  }, []);
  const zoomStep = useCallback((dir: 1 | -1, sx?: number, sy?: number) => zoomTo(z => stepZoomLevel(z, dir), sx, sy), [zoomTo]);

  const commitZoomInput = (raw: string) => {
    const pct = Number(raw);
    if (Number.isFinite(pct) && pct > 0) zoomTo(() => pct / 100);
    setZoomDraft(null);
  };

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    // Mouse wheel zooms around the pointer, 1.1x per notch, like Photo.
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomTo(z => z * (e.deltaY > 0 ? 1 / 1.1 : 1.1), e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener('wheel', onWheel, {passive: false});
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomTo, hasDoc]);

  // Keep the browser page itself from zooming on Ctrl+wheel or a pinch while the editor is open.
  useEffect(() => {
    const onWheel = (e: WheelEvent) => { if (e.ctrlKey) e.preventDefault(); };
    window.addEventListener('wheel', onWheel, {passive: false});
    return () => window.removeEventListener('wheel', onWheel);
  }, []);

  // ---------- Pointer ----------

  type PenIntent =
    | {kind: 'new' | 'close' | 'cusp'; x: number; y: number}
    | {kind: 'join' | 'continue'; x: number; y: number; objectId: string; anchors: Anchor[]}
    | {kind: 'convert' | 'delete'; x: number; y: number; objectId: string; index: number}
    | {kind: 'add'; x: number; y: number; objectId: string; cmd: number; t: number};

  /** Illustrator's pen rules for what a click does here, in priority order. */
  const penIntent = (p: Pt, alt: boolean): PenIntent => {
    const d = live.current.doc!;
    const anchors = live.current.pen;
    const tol = (HANDLE + 3) / live.current.view.zoom;
    const near = (a: Pt) => Math.hypot(a.x - p.x, a.y - p.y) <= tol;
    const endpointOf = (skip: string | null) => {
      for (const o of [...pickableObjects(d)].reverse()) {
        if (o.id === skip) continue;
        const found = openPathAnchors(o.d, p.x, p.y, tol);
        if (found) return {o, found};
      }
      return null;
    };
    if (anchors.length) {
      const first = anchors[0], last = anchors[anchors.length - 1];
      if (anchors.length >= 2 && near(first)) return {kind: 'close', x: first.x, y: first.y};
      if (near(last)) return {kind: 'cusp', x: last.x, y: last.y};
      const hit = endpointOf(penTargetRef.current);
      if (hit) {
        // Start the joined path at the grabbed endpoint, so it continues from the pen's last anchor.
        const joined = [...hit.found].reverse().map(a => ({...a, inX: a.outX, inY: a.outY, outX: a.inX, outY: a.inY}));
        return {kind: 'join', x: joined[0].x, y: joined[0].y, objectId: hit.o.id, anchors: joined};
      }
      return {kind: 'new', x: p.x, y: p.y};
    }
    const selected = selectedInOrder(d, live.current.selectedIds).reverse();
    if (alt) {
      for (const o of selected) {
        const index = hitAnchor(o.d, p.x, p.y, tol);
        if (index >= 0) { const q = pathPoints(o.d).find(pt => pt.cmd === index && pt.anchor)!; return {kind: 'convert', x: q.x, y: q.y, objectId: o.id, index}; }
      }
    }
    const hit = endpointOf(null);
    if (hit) { const a = hit.found[hit.found.length - 1]; return {kind: 'continue', x: a.x, y: a.y, objectId: hit.o.id, anchors: hit.found}; }
    for (const o of selected) {
      const index = hitAnchor(o.d, p.x, p.y, tol);
      if (index >= 0) { const q = pathPoints(o.d).find(pt => pt.cmd === index && pt.anchor)!; return {kind: 'delete', x: q.x, y: q.y, objectId: o.id, index}; }
      const seg = hitSegment(o.d, p.x, p.y, tol);
      if (seg) return {kind: 'add', x: p.x, y: p.y, objectId: o.id, cmd: seg.cmd, t: seg.t};
    }
    // Any other path under the pen takes an anchor too (and gets selected).
    for (const o of [...pickableObjects(d)].reverse()) {
      const seg = hitSegment(o.d, p.x, p.y, tol);
      if (seg) return {kind: 'add', x: p.x, y: p.y, objectId: o.id, cmd: seg.cmd, t: seg.t};
    }
    return {kind: 'new', x: p.x, y: p.y};
  };

  const updatePenHover = (p: Pt | null, alt: boolean) => {
    if (!p || live.current.tool !== 'pen' || !live.current.doc) { penHoverRef.current = null; return; }
    const intent = penIntent(p, alt);
    penHoverRef.current = intent.kind === 'new' || intent.kind === 'add' ? null : {kind: intent.kind, x: intent.x, y: intent.y};
    setPenIntentKind(prev => prev === intent.kind ? prev : intent.kind);
  };

  // Alt changes what the pen would do (convert), so refresh the marker without waiting for a move.
  useEffect(() => {
    updatePenHover(hoverRef.current, altDown);
    requestDraw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [altDown, tool, pen.length, selectedIds]);

  /** Handle under the pointer (scale), or the band just outside a corner (rotate). */
  const boxZone = (box: Box, p: Pt): {kind: 'scale'; handle: number} | {kind: 'rotate'} | null => {
    const z = live.current.view.zoom;
    const handles = handlePoints(box);
    const handle = handles.findIndex(h => Math.abs(h.x - p.x) * z <= HANDLE + 2 && Math.abs(h.y - p.y) * z <= HANDLE + 2);
    if (handle >= 0) return {kind: 'scale', handle};
    const inside = p.x >= box.x && p.x <= box.x + box.w && p.y >= box.y && p.y <= box.y + box.h;
    const nearCorner = [0, 2, 4, 6].some(i => Math.hypot(handles[i].x - p.x, handles[i].y - p.y) * z <= ROTATE_ZONE);
    return !inside && nearCorner ? {kind: 'rotate'} : null;
  };
  const [boxCursor, setBoxCursor] = useState<string | undefined>(undefined);
  const [selPoints, setSelPoints] = useState<PointSel>({});
  const selPointsRef = useRef(selPoints);
  selPointsRef.current = selPoints;
  const hoverObjectRef = useRef<string | null>(null);
  const pointCount = Object.values(selPoints).reduce((n, list) => n + list.length, 0);

  // Anchor picks only make sense on selected objects.
  useEffect(() => {
    setSelPoints(prev => {
      const kept = Object.fromEntries(Object.entries(prev).filter(([id]) => selectedIds.includes(id)));
      return Object.keys(kept).length === Object.keys(prev).length ? prev : kept;
    });
  }, [selectedIds]);
  useEffect(() => { setSelPoints({}); }, [tool, activeId]);

  /** Delete / arrows on selected anchors (Direct Selection). */
  const editPoints = (label: string, fn: (d: string, indices: number[]) => string) => {
    const sp = selPointsRef.current;
    edit(label, d => ({...d, layers: d.layers.map(l => ({...l, objects: l.objects
      .map(o => sp[o.id]?.length ? {...o, d: fn(o.d, sp[o.id])} : o)
      .filter(o => o.d)}))}));
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const d = live.current.doc;
    if (!d || !ck) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = toDoc(e);
    const v = live.current.view;
    // Ctrl/Command with the pen: Direct Selection for that click (a click ends a path in progress).
    const penCtrl = live.current.tool === 'pen' && (e.ctrlKey || e.metaKey);
    if (penCtrl && live.current.pen.length) finishPen(false);
    const t = penCtrl ? 'direct' : live.current.tool;
    const sel = live.current.selectedIds;
    if (e.button === 0 && !spacePan) {
      // Drag from a ruler for a new guide, or drag an existing guide with the Selection tool (as in Photo).
      const r = e.currentTarget.getBoundingClientRect();
      const lx = e.clientX - r.left, ly = e.clientY - r.top;
      const orientation = live.current.showRulers
        ? (lx >= RULER && ly < RULER ? 'horizontal' : ly >= RULER && lx < RULER ? 'vertical' : null) : null;
      const existing = t === 'select' && !orientation ? live.current.guides.find(g =>
        Math.abs((g.orientation === 'vertical' ? p.x : p.y) - g.position) * v.zoom <= 4) : undefined;
      if (orientation || existing) {
        dragRef.current = {kind: 'guide', guide: existing ? {...existing}
          : {id: newId('guide'), orientation: orientation!, position: Math.round(orientation === 'vertical' ? p.x : p.y)}};
        requestDraw();
        return;
      }
    }
    if (spacePan || t === 'hand' || e.button === 1) {
      dragRef.current = {kind: 'pan', sx: e.clientX, sy: e.clientY, panX: v.panX, panY: v.panY};
      return;
    }
    if (e.button !== 0) return;
    if (t === 'zoom') { const r = e.currentTarget.getBoundingClientRect(); zoomStep(e.altKey ? -1 : 1, e.clientX - r.left, e.clientY - r.top); return; }
    if (t === 'eyedropper') {
      const hit = hitTop(p);
      if (hit) applyStyle({fill: hit.fill, stroke: hit.stroke, strokeWidth: hit.strokeWidth}, 'Eyedropper');
      return;
    }
    if (t === 'line' || SHAPE_TOOLS.includes(t)) {
      dragRef.current = {kind: 'draw', tool: t as DrawTool, anchor: p, end: p, shift: e.shiftKey, alt: e.altKey};
      return;
    }
    if (t === 'pen') {
      const anchors = live.current.pen;
      const intent = penIntent(p, e.altKey);
      if (intent.kind === 'convert') {
        // Alt+click converts; Alt+drag pulls new smooth handles out of the anchor.
        dragRef.current = {kind: 'pull', objectId: intent.objectId, index: intent.index, origin: d, moved: false};
        return;
      }
      if (intent.kind === 'delete') {
        const o = allObjects(d).find(x => x.id === intent.objectId)!;
        const next = deleteAnchor(o.d, intent.index);
        if (next) commit('Delete Anchor Point', mapObjects(d, x => x.id === o.id ? {...x, d: next} : x));
        else { commit('Delete Anchor Point', {...d, layers: d.layers.map(l => ({...l, objects: l.objects.filter(x => x.id !== o.id)}))}); setSelectedIds([]); }
        return;
      }
      if (intent.kind === 'add') {
        commit('Add Anchor Point', mapObjects(d, x => x.id === intent.objectId ? {...x, d: addAnchor(x.d, intent.cmd, intent.t)} : x));
        if (!sel.includes(intent.objectId)) select([intent.objectId]);
        return;
      }
      if (intent.kind === 'continue') {
        penTargetRef.current = intent.objectId;
        select([intent.objectId]);
        setPen(intent.anchors);
        dragRef.current = {kind: 'pen', last: p, outOnly: true};
        return;
      }
      if (intent.kind === 'join') { finishPen(false, [...anchors, ...intent.anchors], intent.objectId); return; }
      if (intent.kind === 'close') { dragRef.current = {kind: 'penClose', moved: false}; return; }
      if (intent.kind === 'cusp') {
        // Clicking the last anchor drops its outgoing handle; dragging from it pulls out only that handle.
        setPen([...anchors.slice(0, -1), {...anchors[anchors.length - 1], outX: anchors[anchors.length - 1].x, outY: anchors[anchors.length - 1].y}]);
        dragRef.current = {kind: 'pen', last: p, outOnly: true};
        return;
      }
      const prev = anchors[anchors.length - 1];
      const [x, y] = prev && e.shiftKey ? snap45(prev.x, prev.y, p.x, p.y) : [p.x, p.y];
      setPen([...anchors, {x, y, inX: x, inY: y, outX: x, outY: y}]);
      dragRef.current = {kind: 'pen', last: {x, y}, outOnly: false};
      return;
    }
    if (t === 'rotate') {
      const box = boundsOf(sel);
      if (!box) return;
      const c = {x: box.x + box.w / 2, y: box.y + box.h / 2};
      dragRef.current = {kind: 'rotate', c, a0: Math.atan2(p.y - c.y, p.x - c.x), origin: d, ids: sel};
      return;
    }
    if (t === 'direct') {
      for (const o of selectedInOrder(d, sel).reverse()) {
        const pts = pathPoints(o.d);
        // Anchors win over handles lying on top of them.
        const hitPoint = pts.find(q => q.anchor && Math.hypot(q.x - p.x, q.y - p.y) * v.zoom <= HANDLE + 2)
          ?? pts.find(q => Math.hypot(q.x - p.x, q.y - p.y) * v.zoom <= HANDLE + 2);
        if (hitPoint?.anchor) {
          // Click selects the anchor, Shift+click adds or removes it; dragging moves every selected anchor.
          const current = selPointsRef.current;
          const has = current[o.id]?.includes(hitPoint.cmd);
          let next: PointSel;
          if (e.shiftKey) {
            const list = has ? current[o.id].filter(i => i !== hitPoint.cmd) : [...(current[o.id] ?? []), hitPoint.cmd];
            next = {...current, [o.id]: list};
          } else next = has ? current : {[o.id]: [hitPoint.cmd]};
          setSelPoints(next);
          dragRef.current = {kind: 'points', start: p, origin: d, points: next, moved: false};
          return;
        }
        if (hitPoint) {
          dragRef.current = {kind: 'point', start: p, objectId: o.id, cmd: hitPoint.cmd, idx: hitPoint.idx, origin: d, moved: false};
          return;
        }
      }
      // Grab the segment nearest the pointer and reshape it, as Illustrator's Direct Selection does.
      const segTol = (HANDLE + 2) / v.zoom;
      for (const o of [...pickableObjects(d)].reverse()) {
        const seg = hitSegment(o.d, p.x, p.y, segTol);
        if (seg) {
          if (!sel.includes(o.id)) select(e.shiftKey ? [...sel, o.id] : [o.id]);
          setSelPoints({});
          dragRef.current = {kind: 'segment', start: p, objectId: o.id, cmd: seg.cmd, t: seg.t, origin: d, moved: false};
          return;
        }
      }
      const hit = hitTop(p);
      if (hit) {
        const ids = e.shiftKey ? (sel.includes(hit.id) ? sel.filter(id => id !== hit.id) : [...sel, hit.id]) : sel.includes(hit.id) ? sel : [hit.id];
        select(ids);
        // Clicking inside a shape selects all of its anchors, as in Illustrator.
        setSelPoints(Object.fromEntries(selectedInOrder(d, ids).map(o => [o.id, pathPoints(o.d).filter(q => q.anchor).map(q => q.cmd)])));
        dragRef.current = {kind: 'move', start: p, origin: d, ids, alt: e.altKey, moved: false, dx: 0, dy: 0};
      } else {
        if (!e.shiftKey) { setSelectedIds([]); setSelPoints({}); }
        dragRef.current = {kind: 'marquee', start: p, end: p, additive: e.shiftKey, direct: true};
      }
      return;
    }
    // Selection tool
    const box = boundsOf(sel);
    if (box) {
      const zone = boxZone(box, p);
      if (zone?.kind === 'scale') { dragRef.current = {kind: 'scale', handle: zone.handle, box, origin: d, ids: sel}; return; }
      if (zone?.kind === 'rotate') {
        const c = {x: box.x + box.w / 2, y: box.y + box.h / 2};
        dragRef.current = {kind: 'rotate', c, a0: Math.atan2(p.y - c.y, p.x - c.x), origin: d, ids: sel};
        return;
      }
    }
    const hit = hitTop(p);
    if (hit) {
      const groupIds = expandGroups(d, [hit.id]);
      let ids = sel;
      if (e.shiftKey) ids = sel.includes(hit.id) ? sel.filter(id => !groupIds.includes(id)) : [...sel, ...groupIds];
      else if (!sel.includes(hit.id)) ids = groupIds;
      select(ids);
      dragRef.current = {kind: 'move', start: p, origin: d, ids, alt: e.altKey, moved: false, dx: 0, dy: 0};
    } else {
      if (!e.shiftKey) setSelectedIds([]);
      dragRef.current = {kind: 'marquee', start: p, end: p, additive: e.shiftKey, direct: false};
    }
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!live.current.doc) return;
    const p = toDoc(e);
    hoverRef.current = p;
    setCursor({x: Math.round(p.x), y: Math.round(p.y)});
    const drag = dragRef.current;
    if (!drag && (live.current.tool === 'select' || live.current.tool === 'direct')) {
      const over = hitTop(p)?.id ?? null;
      if (over !== hoverObjectRef.current) { hoverObjectRef.current = over; requestDraw(); }
    }
    if (!drag && live.current.tool === 'select') {
      const box = boundsOf(live.current.selectedIds);
      const zone = box ? boxZone(box, p) : null;
      const next = zone?.kind === 'rotate' ? ROTATE_CURSOR : zone?.kind === 'scale' ? HANDLE_CURSORS[zone.handle] : undefined;
      setBoxCursor(prev => prev === next ? prev : next);
    }
    if (!drag) { updatePenHover(p, e.altKey); if (live.current.tool === 'pen') requestDraw(); return; }
    if (drag.kind === 'guide') {
      drag.guide = {...drag.guide, position: Math.round(drag.guide.orientation === 'vertical' ? p.x : p.y)};
      requestDraw();
      return;
    }
    if (drag.kind === 'pan') {
      setView(v => ({...v, panX: drag.panX + e.clientX - drag.sx, panY: drag.panY + e.clientY - drag.sy}));
      return;
    }
    if (drag.kind === 'draw') {
      drag.end = p;
      drag.shift = e.shiftKey;
      drag.alt = e.altKey;
      requestDraw();
      return;
    }
    if (drag.kind === 'marquee') { drag.end = p; requestDraw(); return; }
    if (drag.kind === 'points') {
      let dx = p.x - drag.start.x, dy = p.y - drag.start.y;
      if (!drag.moved && Math.hypot(dx, dy) * live.current.view.zoom < 2) return;
      if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      drag.moved = true;
      const pts = drag.points;
      setLiveDoc(mapObjects(drag.origin, o => pts[o.id]?.length ? {...o, d: moveAnchors(o.d, pts[o.id], dx, dy)} : o));
      return;
    }
    if (drag.kind === 'pen') {
      const dx = p.x - drag.last.x, dy = p.y - drag.last.y;
      drag.last = p;
      setPen(prev => {
        if (!prev.length) return prev;
        const a = prev[prev.length - 1];
        let next: Anchor;
        if (spacePan) {
          // Space while dragging: reposition the anchor with its handles.
          next = {x: a.x + dx, y: a.y + dy, inX: a.inX + dx, inY: a.inY + dy, outX: a.outX + dx, outY: a.outY + dy};
        } else {
          const [ox, oy] = e.shiftKey ? snap45(a.x, a.y, p.x, p.y) : [p.x, p.y];
          // Alt (or dragging from an existing anchor) moves only the outgoing handle: a corner with a curve.
          next = drag.outOnly || e.altKey ? {...a, outX: ox, outY: oy} : {...a, outX: ox, outY: oy, inX: 2 * a.x - ox, inY: 2 * a.y - oy};
        }
        return [...prev.slice(0, -1), next];
      });
      return;
    }
    if (drag.kind === 'penClose') {
      // Dragging on the first anchor while closing shapes the closing curve.
      drag.moved = true;
      setPen(prev => {
        if (!prev.length) return prev;
        const f = prev[0];
        const [ox, oy] = e.shiftKey ? snap45(f.x, f.y, p.x, p.y) : [p.x, p.y];
        const head = e.altKey ? {...f, inX: 2 * f.x - ox, inY: 2 * f.y - oy} : {...f, outX: ox, outY: oy, inX: 2 * f.x - ox, inY: 2 * f.y - oy};
        return [head, ...prev.slice(1)];
      });
      return;
    }
    if (drag.kind === 'pull') {
      drag.moved = true;
      setLiveDoc(mapObjects(drag.origin, o => o.id === drag.objectId ? {...o, d: pullAnchorHandles(o.d, drag.index, p.x, p.y)} : o));
      return;
    }
    if (drag.kind === 'segment') {
      drag.moved = true;
      const dx = p.x - drag.start.x, dy = p.y - drag.start.y;
      setLiveDoc(mapObjects(drag.origin, o => o.id === drag.objectId ? {...o, d: moveSegment(o.d, drag.cmd, drag.t, dx, dy)} : o));
      return;
    }
    if (drag.kind === 'move') {
      let dx = p.x - drag.start.x, dy = p.y - drag.start.y;
      if (!drag.moved && Math.hypot(dx, dy) * live.current.view.zoom < 2) return;
      if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      drag.moved = true;
      drag.dx = dx; drag.dy = dy;
      if (!drag.base) {
        drag.base = drag.origin;
        drag.moveIds = drag.ids;
        if (drag.alt) {
          // Alt-drag leaves the originals and moves copies placed right above them.
          const picked = selectedInOrder(drag.origin, drag.ids);
          const copies = cloneObjects(picked);
          const layer = layerOf(drag.origin, picked[picked.length - 1].id)!;
          drag.base = insertAt(drag.origin, layer.id, layer.objects.findIndex(o => o.id === picked[picked.length - 1].id) + 1, copies);
          drag.moveIds = copies.map(o => o.id);
          setSelectedIds(drag.moveIds);
        }
      }
      const base = drag.base, ids = drag.moveIds!;
      setLiveDoc(mapObjects(base, o => ids.includes(o.id) ? {...o, d: translatePath(o.d, dx, dy)} : o));
      return;
    }
    if (drag.kind === 'scale') {
      const b = drag.box;
      const {x1, y1, x2, y2} = scaledEdges(b, drag.handle, p, e.shiftKey, e.altKey);
      const sx = b.w ? (x2 - x1) / b.w : 1, sy = b.h ? (y2 - y1) / b.h : 1;
      const ox = b.w ? x1 : b.x, oy = b.h ? y1 : b.y;
      setLiveDoc(mapObjects(drag.origin, o => drag.ids.includes(o.id)
        ? {...o, d: mapPath(o.d, (x, y) => [ox + (x - b.x) * sx, oy + (y - b.y) * sy])} : o));
      return;
    }
    if (drag.kind === 'rotate') {
      let a = Math.atan2(p.y - drag.c.y, p.x - drag.c.x) - drag.a0;
      if (e.shiftKey) a = Math.round(a / (Math.PI / 4)) * (Math.PI / 4);
      setLiveDoc(mapObjects(drag.origin, o => drag.ids.includes(o.id) ? {...o, d: rotatePath(o.d, drag.c.x, drag.c.y, a)} : o));
      return;
    }
    if (drag.kind === 'point') {
      drag.moved = true;
      const dx = p.x - drag.start.x, dy = p.y - drag.start.y;
      setLiveDoc(mapObjects(drag.origin, o => o.id === drag.objectId ? {...o, d: movePathPoint(o.d, drag.cmd, drag.idx, dx, dy)} : o));
    }
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    const d = live.current.doc;
    if (!drag || !d || !ck) return;
    if (drag.kind === 'guide') {
      // Dropped back on a ruler or off the artboard: the guide is removed.
      const r = e.currentTarget.getBoundingClientRect();
      const lx = e.clientX - r.left, ly = e.clientY - r.top;
      const g = drag.guide;
      const ruler = live.current.showRulers ? RULER : 0;
      const outside = lx < ruler || ly < ruler || lx > r.width || ly > r.height
        || g.position < 0 || g.position > (g.orientation === 'vertical' ? d.width : d.height);
      updateActive(s => ({
        ...s, dirty: true,
        guides: outside ? s.guides.filter(x => x.id !== g.id)
          : s.guides.some(x => x.id === g.id) ? s.guides.map(x => x.id === g.id ? g : x) : [...s.guides, g]
      }));
      requestDraw();
      return;
    }
    if (drag.kind === 'draw') {
      const {anchor: a, tool: t} = drag;
      const {fill: f, stroke: st, strokeWidth: sw} = live.current;
      let end = drag.end;
      if (Math.hypot(end.x - a.x, end.y - a.y) * live.current.view.zoom < 3) {
        // A click without a drag places a default-size shape there, as Illustrator's dialog would.
        if (t === 'line') { requestDraw(); return; }
        end = t === 'polygon' || t === 'star' ? {x: a.x, y: a.y - 50} : {x: a.x + 100, y: a.y + 100};
      }
      const d = buildShape(t, a, end, drag.shift || ((t === 'polygon' || t === 'star') && end !== drag.end), drag.alt, shapeOptsRef.current);
      addObject({name: DRAW_NAMES[t], d, fill: t === 'line' ? null : f, stroke: t === 'line' ? st ?? '#000000' : st, strokeWidth: sw}, DRAW_NAMES[t]);
      return;
    }
    if (drag.kind === 'marquee') {
      const r = normalizeBox(drag.start.x, drag.start.y, drag.end.x, drag.end.y);
      if (r.w * live.current.view.zoom > 2 || r.h * live.current.view.zoom > 2) {
        if (drag.direct) {
          // Direct Selection marquee picks the anchors inside it.
          const found: PointSel = {};
          for (const o of pickableObjects(d)) {
            const inside = anchorsInBox(o.d, r);
            if (inside.length) found[o.id] = inside;
          }
          const base = drag.additive ? selPointsRef.current : {};
          const merged: PointSel = {...base};
          for (const [id, list] of Object.entries(found)) merged[id] = [...new Set([...(merged[id] ?? []), ...list])];
          const ids = drag.additive ? [...new Set([...live.current.selectedIds, ...Object.keys(found)])] : Object.keys(found);
          select(ids);
          setSelPoints(merged);
        } else {
          const hits = pickableObjects(d).filter(o => boxesIntersect(r, pathBounds(ck, o.d))).map(o => o.id);
          const ids = expandGroups(d, hits);
          select(drag.additive ? [...new Set([...live.current.selectedIds, ...ids])] : ids);
        }
      }
      requestDraw();
      return;
    }
    if (drag.kind === 'move' && drag.moved) {
      finishDrag(drag.alt ? 'Duplicate' : 'Move', drag.origin);
      lastMoveRef.current = {dx: drag.dx, dy: drag.dy, dup: drag.alt};
      return;
    }
    if (drag.kind === 'scale') finishDrag('Scale', drag.origin);
    if (drag.kind === 'rotate') finishDrag('Rotate', drag.origin);
    if (drag.kind === 'point' && drag.moved) finishDrag('Move Point', drag.origin);
    if (drag.kind === 'segment' && drag.moved) finishDrag('Reshape Segment', drag.origin);
    if (drag.kind === 'points' && drag.moved) finishDrag('Move Anchor Points', drag.origin);
    if (drag.kind === 'penClose') finishPen(true);
    if (drag.kind === 'pull') {
      if (drag.moved) finishDrag('Convert Anchor Point', drag.origin);
      else commit('Convert Anchor Point', mapObjects(drag.origin, x => x.id === drag.objectId ? {...x, d: convertAnchor(x.d, drag.index)} : x));
    }
  };

  // ---------- Keyboard ----------

  const keyHandler = useRef<(e: KeyboardEvent) => void>(() => {});
  keyHandler.current = (e: KeyboardEvent) => {
    if (e.key === 'Alt') setAltDown(true);
    const mod = e.ctrlKey || e.metaKey;
    // Ctrl+N / Ctrl+W only reach the page in full screen (Keyboard Lock); Ctrl+Alt+N works anywhere.
    if (mod && !e.shiftKey && e.code === 'KeyN') { e.preventDefault(); if (!e.repeat) setNewDialog({width: 800, height: 600}); return; }
    if (mod && !e.shiftKey && !e.altKey && e.code === 'KeyW') { e.preventDefault(); if (activeId) closeDocument(activeId); return; }
    const target = e.target as HTMLElement;
    if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.tagName === 'SELECT' || target?.isContentEditable) return;
    if (newDialog) return;
    if (contextMenu) { if (e.key === 'Escape') { e.preventDefault(); setContextMenu(null); } return; }
    const drawing = dragRef.current;
    if (drawing?.kind === 'draw' && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      // While dragging: Up/Down change corner radius, polygon sides or star points, as in Illustrator.
      e.preventDefault();
      const step = e.key === 'ArrowUp' ? 1 : -1;
      setShapeOpts(o => {
        const next = drawing.tool === 'rounded' ? {...o, radius: Math.max(0, o.radius + step)}
          : drawing.tool === 'polygon' ? {...o, sides: Math.max(3, o.sides + step)}
          : drawing.tool === 'star' ? {...o, points: Math.max(3, o.points + step)} : o;
        shapeOptsRef.current = next;
        return next;
      });
      requestDraw();
      return;
    }
    if (e.code === 'Space') { e.preventDefault(); setSpacePan(true); return; }
    const key = e.key.toLowerCase();
    const has = !!live.current.doc;
    const run = (fn: () => void) => { e.preventDefault(); if (!e.repeat || e.key.startsWith('Arrow')) fn(); };

    if (mod) {
      if (e.shiftKey && e.code === 'F9') return run(() => setShowPathfinder(s => !s));
      if (key === 'o') return run(() => fileInputRef.current?.click());
      if (!has) return;
      if (e.shiftKey && e.code === 'KeyN') return run(addLayer);
      if (e.code === 'KeyJ') return run(duplicate);
      if (e.code === 'KeyE') return run(mergeLayers);
      if (e.code === 'KeyS') return run(e.shiftKey ? exportPng : save);
      if (e.code === 'KeyZ') return run(e.shiftKey ? redo : undo);
      if (e.code === 'KeyA') return run(e.shiftKey ? () => setSelectedIds([]) : selectAll);
      if (e.code === 'KeyC') return run(copy);
      if (e.code === 'KeyX') return run(cut);
      if (e.code === 'KeyV') return run(() => paste('offset'));
      if (e.code === 'KeyF') return run(() => paste('front'));
      if (e.code === 'KeyB') return run(() => paste('back'));
      if (e.code === 'KeyG') return run(e.shiftKey ? ungroup : group);
      if (e.code === 'KeyD') return run(transformAgain);
      if (e.code === 'KeyY') return run(() => setOutline(o => !o));
      if (e.code === 'KeyR') return run(() => setShowRulers(r => !r));
      if (e.code === 'BracketRight') return run(() => doArrange(e.shiftKey ? 'front' : 'forward'));
      if (e.code === 'BracketLeft') return run(() => doArrange(e.shiftKey ? 'back' : 'backward'));
      if (e.code === 'Digit2') return run(() => setFlag('locked', !e.altKey, e.altKey));
      if (e.code === 'Digit3') return run(() => setFlag('hidden', !e.altKey, e.altKey));
      if (e.code === 'Digit4') return run(() => lastPathfinderRef.current && runPathfinder(lastPathfinderRef.current));
      if (e.code === 'Digit8') return run(e.altKey && e.shiftKey ? releaseCompound : makeCompound);
      if (e.code === 'Equal' || key === '+') return run(() => zoomStep(1));
      if (e.code === 'Minus') return run(() => zoomStep(-1));
      if (e.code === 'Digit0') return run(() => live.current.doc && fitView(live.current.doc));
      if (e.code === 'Digit1') return run(actualSize);
      return;
    }
    if (!has) return;
    if (e.key === 'F2') return run(e.shiftKey ? copyStyle : pasteStyle);
    if (e.key === 'F3') return run(addLayer);
    if (e.key === 'F4') return run(deleteLayers);
    if (e.key === 'F5') return run(e.shiftKey ? () => fill && applyStyle({fill}, 'Fill') : cropArtboard);
    if (e.key === 'F7') return run(() => reflect(true));
    if (e.key === 'F8') return run(() => reflect(false));
    if (e.key === 'F12') return run(() => setSelectedIds([]));
    if (e.key === 'Enter' && live.current.pen.length) return run(() => finishPen(false));
    if (e.key === 'Escape') return run(() => { if (live.current.pen.length) finishPen(false); else setSelectedIds([]); });
    if ((e.key === 'Delete' || e.key === 'Backspace') && live.current.pen.length) return run(() => setPen(prev => prev.slice(0, -1)));
    if (e.key === 'Delete' || e.key === 'Backspace') return run(() => { if (live.current.selectedIds.length) deleteSelection(); else if (selectedLayerIds.length) deleteLayers(); });
    if ((e.key === 'Delete' || e.key === 'Backspace') && live.current.tool === 'direct' && pointCount) {
      return run(() => { editPoints('Delete Anchor Points', deleteAnchors); setSelPoints({}); });
    }
    if (e.key.startsWith('Arrow') && live.current.tool === 'direct' && pointCount) {
      const n = e.shiftKey ? 10 : 1;
      const dx = e.key === 'ArrowLeft' ? -n : e.key === 'ArrowRight' ? n : 0, dy = e.key === 'ArrowUp' ? -n : e.key === 'ArrowDown' ? n : 0;
      return run(() => editPoints('Nudge Anchor Points', (d, list) => moveAnchors(d, list, dx, dy)));
    }
    if (e.key.startsWith('Arrow')) {
      const n = e.shiftKey ? 10 : 1;
      return run(() => nudge(e.key === 'ArrowLeft' ? -n : e.key === 'ArrowRight' ? n : 0, e.key === 'ArrowUp' ? -n : e.key === 'ArrowDown' ? n : 0));
    }
    if (e.shiftKey && key === 'x') return run(() => {
      const f = live.current.fill, s = live.current.stroke;
      applyStyle({fill: s, stroke: f}, 'Swap Fill and Stroke');
    });
    if (e.altKey || e.shiftKey) return;
    if (key === 'x') return run(() => setColorFocus(c => c === 'fill' ? 'stroke' : 'fill'));
    if (key === 'd') return run(() => applyStyle({fill: '#ffffff', stroke: '#000000', strokeWidth: 1}, 'Default Fill and Stroke'));
    if (key === '/') return run(() => applyStyle(colorFocus === 'fill' ? {fill: null} : {stroke: null}, 'None'));
    if (TOOL_SHORTCUTS[key]) return run(() => setTool(TOOL_SHORTCUTS[key]));
  };

  useEffect(() => {
    const down = (e: KeyboardEvent) => keyHandler.current(e);
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpacePan(false);
      if (e.key === 'Alt') setAltDown(false);
    };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    return () => { window.removeEventListener('keydown', down, true); window.removeEventListener('keyup', up, true); };
  }, []);

  // ---------- Menus ----------

  const selCount = selectedIds.length;
  const menuItems: Record<IllustMenuKey, IllustMenuItem[]> = {
    file: [
      {label: 'New…', shortcut: 'Ctrl+Alt+N', action: () => setNewDialog({width: 800, height: 600})},
      {label: 'Open… (.killust, .svg)', shortcut: 'Ctrl+O', action: () => fileInputRef.current?.click(), disabled: !ck},
      {label: 'Save Project (.killust)', shortcut: 'Ctrl+S', action: save, disabled: !hasDoc},
      {label: 'Export SVG', action: exportSvg, disabled: !hasDoc},
      {label: 'Export as PNG', shortcut: 'Ctrl+Shift+S', action: exportPng, disabled: !hasDoc},
      {label: 'Close', shortcut: 'Ctrl+W', action: () => activeId && closeDocument(activeId), disabled: !hasDoc}
    ],
    edit: [
      {label: 'Undo', shortcut: 'Ctrl+Z', action: undo, disabled: !session?.past.length},
      {label: 'Redo', shortcut: 'Shift+Ctrl+Z', action: redo, disabled: !session?.future.length},
      {label: 'Cut', shortcut: 'Ctrl+X', action: cut, disabled: !selCount},
      {label: 'Copy', shortcut: 'Ctrl+C', action: copy, disabled: !selCount},
      {label: 'Paste', shortcut: 'Ctrl+V', action: () => paste('offset'), disabled: !hasDoc},
      {label: 'Paste in Front', shortcut: 'Ctrl+F', action: () => paste('front'), disabled: !hasDoc},
      {label: 'Paste in Back', shortcut: 'Ctrl+B', action: () => paste('back'), disabled: !hasDoc},
      {label: 'Clear', shortcut: 'Del', action: deleteSelection, disabled: !selCount}
    ],
    object: [
      {label: 'Transform Again', shortcut: 'Ctrl+D', action: transformAgain, disabled: !selCount},
      {label: 'Reflect Horizontal', shortcut: 'F7', action: () => reflect(true), disabled: !selCount},
      {label: 'Reflect Vertical', shortcut: 'F8', action: () => reflect(false), disabled: !selCount},
      {label: 'Crop Artboard to Selection', shortcut: 'F5', action: cropArtboard, disabled: !hasDoc},
      {label: 'Fill with Fill Color', shortcut: 'Shift+F5', action: () => fill && applyStyle({fill}, 'Fill'), disabled: !selCount || !fill},
      {label: 'Bring to Front', shortcut: 'Shift+Ctrl+]', action: () => doArrange('front'), disabled: !selCount},
      {label: 'Bring Forward', shortcut: 'Ctrl+]', action: () => doArrange('forward'), disabled: !selCount},
      {label: 'Send Backward', shortcut: 'Ctrl+[', action: () => doArrange('backward'), disabled: !selCount},
      {label: 'Send to Back', shortcut: 'Shift+Ctrl+[', action: () => doArrange('back'), disabled: !selCount},
      {label: 'Group', shortcut: 'Ctrl+G', action: group, disabled: selCount < 2},
      {label: 'Ungroup', shortcut: 'Shift+Ctrl+G', action: ungroup, disabled: !selCount},
      {label: 'Lock Selection', shortcut: 'Ctrl+2', action: () => setFlag('locked', true, false), disabled: !selCount},
      {label: 'Unlock All', shortcut: 'Alt+Ctrl+2', action: () => setFlag('locked', false, true), disabled: !hasDoc},
      {label: 'Hide Selection', shortcut: 'Ctrl+3', action: () => setFlag('hidden', true, false), disabled: !selCount},
      {label: 'Show All', shortcut: 'Alt+Ctrl+3', action: () => setFlag('hidden', false, true), disabled: !hasDoc},
      {label: 'Make Compound Path', shortcut: 'Ctrl+8', action: makeCompound, disabled: selCount < 2},
      {label: 'Release Compound Path', shortcut: 'Alt+Shift+Ctrl+8', action: releaseCompound, disabled: !selCount},
      {label: 'Repeat Pathfinder', shortcut: 'Ctrl+4', action: () => lastPathfinderRef.current && runPathfinder(lastPathfinderRef.current), disabled: selCount < 2}
    ],
    select: [
      {label: 'All', shortcut: 'Ctrl+A', action: selectAll, disabled: !hasDoc},
      {label: 'Deselect', shortcut: 'F12 / Shift+Ctrl+A', action: () => setSelectedIds([]), disabled: !selCount}
    ],
    layer: [
      {label: 'New Layer', shortcut: 'F3', action: addLayer, disabled: !hasDoc},
      {label: 'Duplicate', shortcut: 'Ctrl+J', action: duplicate, disabled: !hasDoc},
      {label: 'Delete Layer', shortcut: 'F4', action: deleteLayers, disabled: !doc || doc.layers.length < 2},
      {label: 'Copy Style', shortcut: 'Shift+F2', action: copyStyle, disabled: !selCount},
      {label: 'Paste Style', shortcut: 'F2', action: pasteStyle, disabled: !selCount},
      {label: 'Merge Layers', shortcut: 'Ctrl+E', action: mergeLayers, disabled: !hasDoc}
    ],
    view: [
      {label: outline ? 'Preview' : 'Outline', shortcut: 'Ctrl+Y', action: () => setOutline(o => !o), disabled: !hasDoc},
      {label: `${showRulers ? '✓ ' : ''}Show Rulers`, shortcut: 'Ctrl+R', action: () => setShowRulers(r => !r), disabled: !hasDoc},
      {label: 'Clear Guides', action: () => updateActive(s => ({...s, guides: [], dirty: true})), disabled: !guides.length},
      {label: 'Zoom In', shortcut: 'Ctrl++', action: () => zoomStep(1), disabled: !hasDoc},
      {label: 'Zoom Out', shortcut: 'Ctrl+-', action: () => zoomStep(-1), disabled: !hasDoc},
      {label: 'Fit Artboard in Window', shortcut: 'Ctrl+0', action: () => doc && fitView(doc), disabled: !hasDoc},
      {label: 'Actual Size', shortcut: 'Ctrl+1', action: actualSize, disabled: !hasDoc},
      {label: fullscreen ? 'Exit Full Screen' : 'Full Screen', action: () => void toggleFullscreen()}
    ],
    window: [
      {label: `${showPathfinder ? '✓ ' : ''}Pathfinder`, shortcut: 'Shift+Ctrl+F9', action: () => setShowPathfinder(s => !s)}
    ]
  };

  const contextItems: (IllustMenuItem | '-')[] = [
    {label: 'Undo', shortcut: 'Ctrl+Z', action: undo, disabled: !session?.past.length},
    {label: 'Redo', shortcut: 'Shift+Ctrl+Z', action: redo, disabled: !session?.future.length},
    '-',
    ...PATHFINDER_DEFS.map(p => ({label: `Pathfinder: ${p.label}`, action: () => runPathfinder(p.op), disabled: selCount < 2})),
    '-',
    {label: 'Cut', shortcut: 'Ctrl+X', action: cut, disabled: !selCount},
    {label: 'Copy', shortcut: 'Ctrl+C', action: copy, disabled: !selCount},
    {label: 'Paste', shortcut: 'Ctrl+V', action: () => paste('offset'), disabled: !clipboardRef.current.length},
    '-',
    {label: 'Group', shortcut: 'Ctrl+G', action: group, disabled: selCount < 2},
    {label: 'Ungroup', shortcut: 'Shift+Ctrl+G', action: ungroup, disabled: !selCount},
    {label: 'Make Compound Path', shortcut: 'Ctrl+8', action: makeCompound, disabled: selCount < 2},
    {label: 'Release Compound Path', shortcut: 'Alt+Shift+Ctrl+8', action: releaseCompound, disabled: !selCount},
    '-',
    {label: 'Bring to Front', shortcut: 'Shift+Ctrl+]', action: () => doArrange('front'), disabled: !selCount},
    {label: 'Bring Forward', shortcut: 'Ctrl+]', action: () => doArrange('forward'), disabled: !selCount},
    {label: 'Send Backward', shortcut: 'Ctrl+[', action: () => doArrange('backward'), disabled: !selCount},
    {label: 'Send to Back', shortcut: 'Shift+Ctrl+[', action: () => doArrange('back'), disabled: !selCount},
    '-',
    {label: 'Lock Selection', shortcut: 'Ctrl+2', action: () => setFlag('locked', true, false), disabled: !selCount},
    {label: 'Hide Selection', shortcut: 'Ctrl+3', action: () => setFlag('hidden', true, false), disabled: !selCount},
    {label: 'Delete', shortcut: 'Del', action: deleteSelection, disabled: !selCount}
  ];

  const selBox = selCount ? boundsOf(selectedIds) : null;
  const setBoxField = (field: keyof Box, value: number) => {
    if (!selBox || !Number.isFinite(value)) return;
    if ((field === 'w' || field === 'h') && value <= 0) return;
    const to = {...selBox, [field]: value};
    const ids = selectedIds;
    const sx = selBox.w ? to.w / selBox.w : 1, sy = selBox.h ? to.h / selBox.h : 1;
    edit('Transform', d => mapObjects(d, o => ids.includes(o.id)
      ? {...o, d: mapPath(o.d, (x, y) => [to.x + (x - selBox.x) * sx, to.y + (y - selBox.y) * sy])} : o), true);
  };

  const history = session ? [...session.past.map(s => s.label), session.label, ...session.future.map(s => s.label)] : [];
  const historyIndex = session?.past.length ?? 0;

  const swatch = (kind: 'fill' | 'stroke') => {
    const value = kind === 'fill' ? fill : stroke;
    return (
      <label className={`illust-swatch illust-swatch--${kind === 'fill' ? 'fg' : 'bg'}${colorFocus === kind ? ' is-focus' : ''}${value ? '' : ' is-none'}`}
        title={`${kind === 'fill' ? 'Fill' : 'Stroke'} (X to switch)`}
        style={kind === 'fill' ? {background: value ?? '#fff'} : {borderColor: value ?? '#fff'}}
        onClick={() => setColorFocus(kind)}>
        <input type="color" value={value ?? '#ffffff'}
          onChange={e => applyStyle(kind === 'fill' ? {fill: e.target.value} : {stroke: e.target.value}, kind === 'fill' ? 'Fill Color' : 'Stroke Color')} />
      </label>
    );
  };

  return (
    <div className="illust-app" onClick={() => { setMenuOpen(null); setContextMenu(null); }}
      onPointerDown={e => { if (!(e.target as Element).closest('.illust-tool-group')) setShapeFlyout(false); }}>
      <input ref={fileInputRef} type="file" accept=".killust,.svg,image/svg+xml" multiple hidden
        onChange={e => { void openFiles(e.target.files); e.target.value = ''; }} />

      <IllustMenubar open={menuOpen} items={menuItems} onOpenChange={setMenuOpen}
        documentLabel={session ? `${session.name}${session.dirty ? ' *' : ''} — ${session.doc.width} × ${session.doc.height}` : 'No document'} />

      <div className="illust-doctabs" onClick={e => e.stopPropagation()}>
        {sessions.map(s => (
          <div key={s.id} className={`illust-doctabs__tab${s.id === activeId ? ' is-active' : ''}`} onClick={() => switchTo(s.id)} title={s.name}>
            <span className="illust-doctabs__name">{s.name}{s.dirty ? ' *' : ''}</span>
            <button type="button" className="illust-doctabs__close" title="Close" onClick={e => { e.stopPropagation(); closeDocument(s.id); }}>×</button>
          </div>
        ))}
      </div>

      <div className="illust-options" onClick={e => e.stopPropagation()}>
        <span className="illust-options__tool">{TOOL_DEFS.find(t => t.id === tool)?.label.toUpperCase()}</span>
        <label className="illust-options__field">Fill
          <input type="color" value={fill ?? '#ffffff'} onChange={e => applyStyle({fill: e.target.value}, 'Fill Color')} />
          <input type="checkbox" title="None" checked={!fill} onChange={e => applyStyle({fill: e.target.checked ? null : '#ffffff'}, 'Fill Color')} />None
        </label>
        <label className="illust-options__field">Stroke
          <input type="color" value={stroke ?? '#000000'} onChange={e => applyStyle({stroke: e.target.value}, 'Stroke Color')} />
          <input type="checkbox" title="None" checked={!stroke} onChange={e => applyStyle({stroke: e.target.checked ? null : '#000000'}, 'Stroke Color')} />None
        </label>
        <label className="illust-options__field">Weight
          <input className="illust-options__number" type="number" min={0} max={200} step={0.5} value={strokeWidth}
            onChange={e => applyStyle({strokeWidth: Math.max(0, Number(e.target.value) || 0)}, 'Stroke Weight')} />pt
        </label>
        {selBox && (['x', 'y', 'w', 'h'] as const).map(field => (
          <label className="illust-options__field" key={field}>{field.toUpperCase()}
            <input className="illust-options__number" type="number" step={1} value={Math.round(selBox[field] * 100) / 100}
              onChange={e => setBoxField(field, Number(e.target.value))} />
          </label>
        ))}
        {tool === 'pen' && pen.length > 0 && <span className="illust-options__badge">{pen.length} point{pen.length === 1 ? '' : 's'} · Enter to finish</span>}
        {tool === 'rounded' && <label className="illust-options__field">Corner Radius
          <input className="illust-options__number" type="number" min={0} max={1000} value={shapeOpts.radius}
            onChange={e => setShapeOpts(o => ({...o, radius: Math.max(0, Number(e.target.value) || 0)}))} />pt</label>}
        {tool === 'polygon' && <label className="illust-options__field">Sides
          <input className="illust-options__number" type="number" min={3} max={100} value={shapeOpts.sides}
            onChange={e => setShapeOpts(o => ({...o, sides: Math.max(3, Number(e.target.value) || 3)}))} /></label>}
        {tool === 'star' && <>
          <label className="illust-options__field">Points
            <input className="illust-options__number" type="number" min={3} max={100} value={shapeOpts.points}
              onChange={e => setShapeOpts(o => ({...o, points: Math.max(3, Number(e.target.value) || 3)}))} /></label>
          <label className="illust-options__field">Inner
            <input type="range" min={10} max={95} value={Math.round(shapeOpts.inner * 100)}
              onChange={e => setShapeOpts(o => ({...o, inner: Number(e.target.value) / 100}))} />{Math.round(shapeOpts.inner * 100)}%</label>
        </>}
        {(SHAPE_TOOLS.includes(tool) && tool !== 'rect' && tool !== 'ellipse') && <span className="illust-options__badge">↑↓ while dragging</span>}
        {tool === 'zoom' && <label className="illust-options__field">Zoom
          <input type="number" min={10} max={2000} disabled={!hasDoc}
            value={zoomDraft ?? String(Math.round(view.zoom * 100))}
            onFocus={e => { setZoomDraft(String(Math.round(view.zoom * 100))); e.target.select(); }}
            onChange={e => setZoomDraft(e.target.value)}
            onBlur={e => commitZoomInput(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLInputElement).blur(); }
              else if (e.key === 'Escape') { e.preventDefault(); setZoomDraft(null); (e.target as HTMLInputElement).blur(); }
            }} />%</label>}
        {outline && <span className="illust-options__badge">Outline</span>}
      </div>

      <div className="illust-body">
        <aside aria-label="Tools" className="illust-toolbar" onClick={e => e.stopPropagation()}>
          <div className="illust-toolbar__tools">
            {TOOL_DEFS.filter(t => !SHAPE_TOOLS.includes(t.id) || t.id === 'rect').map(t => {
              if (t.id === 'rect') {
                // One button for the shape family: click uses the last shape, hold or right-click opens the list.
                const current = TOOL_DEFS.find(x => x.id === shapeTool)!;
                return (
                  <div key="shapes" className="illust-tool-group">
                    <button type="button" className={`illust-tool illust-tool--flyout${SHAPE_TOOLS.includes(tool) ? ' is-active' : ''}`}
                      title={`${current.label}${current.key ? ` (${current.key})` : ''} — hold for more shapes`} aria-label={current.label}
                      onPointerDown={() => { holdTimerRef.current = window.setTimeout(() => setShapeFlyout(true), 300); }}
                      onPointerUp={() => { if (holdTimerRef.current) window.clearTimeout(holdTimerRef.current); }}
                      onPointerLeave={() => { if (holdTimerRef.current) window.clearTimeout(holdTimerRef.current); }}
                      onContextMenu={e => { e.preventDefault(); setShapeFlyout(true); }}
                      onClick={() => { if (!shapeFlyout) setTool(shapeTool); }}>
                      <IllustToolIcon tool={shapeTool} />
                    </button>
                    {shapeFlyout && (
                      <div role="menu" className="illust-tool-flyout" onPointerDown={e => e.stopPropagation()}>
                        {SHAPE_TOOLS.map(id => {
                          const def = TOOL_DEFS.find(x => x.id === id)!;
                          return (
                            <button key={id} type="button" role="menuitem" className={shapeTool === id ? 'is-active' : ''} onClick={() => setTool(id)}>
                              <IllustToolIcon tool={id} size={18} /><span>{def.label}</span>{def.key && <kbd>{def.key}</kbd>}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              }
              return (
                <button key={t.id} type="button" className={`illust-tool${tool === t.id ? ' is-active' : ''}`}
                  title={`${t.label} (${t.key})${t.id === 'zoom' ? ' — double-click for 100%' : t.id === 'hand' ? ' — double-click to fit' : ''}`}
                  aria-label={t.label} onClick={() => setTool(t.id)}
                  onDoubleClick={t.id === 'zoom' ? actualSize : t.id === 'hand' ? () => doc && fitView(doc) : undefined}>
                  <IllustToolIcon tool={t.id} />
                </button>
              );
            })}
          </div>
          <div className="illust-toolbar__colors">
            <div className="illust-swatches">{colorFocus === 'fill' ? <>{swatch('stroke')}{swatch('fill')}</> : <>{swatch('fill')}{swatch('stroke')}</>}</div>
            <div className="illust-color-actions">
              <button type="button" title="Swap Fill and Stroke (Shift+X)" onClick={() => applyStyle({fill: stroke, stroke: fill}, 'Swap Fill and Stroke')}>⇄</button>
              <button type="button" title="Default Fill and Stroke (D)" onClick={() => applyStyle({fill: '#ffffff', stroke: '#000000', strokeWidth: 1}, 'Default Fill and Stroke')}>◩</button>
              <button type="button" title="None (/)" onClick={() => applyStyle(colorFocus === 'fill' ? {fill: null} : {stroke: null}, 'None')}>⧄</button>
            </div>
          </div>
        </aside>

 <div ref={viewportRef} className="illust-viewport"
          onDragOver={e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
          onDrop={e => { e.preventDefault(); void openFiles(e.dataTransfer.files); }} data-tool={spacePan ? 'hand' : tool} data-zoom-out={tool === 'zoom' && altDown ? '' : undefined}>
          {hasDoc && ck && (
            <canvas ref={canvasRef} className="illust-view-canvas"
              style={tool === 'pen' && !spacePan ? {cursor: penCursor(penIntentKind)} : tool === 'select' && !spacePan && boxCursor ? {cursor: boxCursor} : undefined}
              onPointerDown={onPointerDown} onPointerMove={onPointerMove}
              onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onDoubleClick={() => tool === 'pen' && finishPen(false)}
              onPointerLeave={() => { hoverRef.current = null; penHoverRef.current = null; hoverObjectRef.current = null; requestDraw(); }}
              onContextMenu={e => {
                e.preventDefault();
                e.stopPropagation();
                if (live.current.pen.length) finishPen(false);
                const hit = hitTop(toDoc(e));
                if (hit && !live.current.selectedIds.includes(hit.id)) select(expandGroups(live.current.doc!, [hit.id]));
                setMenuOpen(null);
                setContextMenu({x: e.clientX, y: e.clientY});
              }} />
          )}
          {hasDoc && ck && <canvas ref={overlayRef} className="illust-overlay-canvas" />}
          {!hasDoc && (
            <div className="illust-empty">
              <div className="illust-empty__actions">
                <button type="button" onClick={() => setNewDialog({width: 800, height: 600})}>New Document</button>
                <button type="button" disabled={!ck} onClick={() => fileInputRef.current?.click()}>Open…</button>
              </div>
              <p className="illust-empty__hint">{ckError ? `CanvasKit failed to load: ${ckError}` : ck ? 'Drop .killust or .svg files here · local only' : 'Loading vector engine…'}</p>
            </div>
          )}
        </div>

        <aside className="illust-sidebar" onClick={e => e.stopPropagation()}>
          {showPathfinder && (
            <div className="illust-panel illust-pathfinder">
              <div className="illust-panel__head"><span>Pathfinder</span></div>
              <div className="illust-pathfinder__label">Shape Modes:</div>
              <div className="illust-pathfinder__ops">
                {SHAPE_MODE_DEFS.map(p => (
                  <button key={p.op} type="button" title={p.label} aria-label={p.label} disabled={selCount < 2} onClick={() => runPathfinder(p.op)}>
                    <PathfinderIcon op={p.op} size={22} />
                  </button>
                ))}
              </div>
              <div className="illust-pathfinder__label">Pathfinders:</div>
              <div className="illust-pathfinder__ops">
                {PATHFINDER_OP_DEFS.map(p => (
                  <button key={p.op} type="button" title={p.label} aria-label={p.label} disabled={selCount < 2} onClick={() => runPathfinder(p.op)}>
                    <PathfinderIcon op={p.op} size={22} />
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="illust-sidebar__tabs">
            <button type="button" className={sidebarTab === 'layers' ? 'is-active' : ''} onClick={() => setSidebarTab('layers')}>Layers</button>
            <button type="button" className={sidebarTab === 'history' ? 'is-active' : ''} onClick={() => setSidebarTab('history')}>History</button>
          </div>
          {sidebarTab === 'layers' ? (
            <div className="illust-panel">
              <div className="illust-panel__head">
                <span>Layers</span>
                <div className="illust-panel__actions">
                  <button type="button" title="New Layer (Shift+Ctrl+N)" aria-label="New Layer" disabled={!hasDoc} onClick={addLayer}><IconLayerAction action="add" /></button>
                  <button type="button" title="Delete Layer" aria-label="Delete Layer" className="illust-layer-action--delete"
                    disabled={!doc || doc.layers.length < 2} onClick={deleteLayers}><IconLayerAction action="remove" /></button>
                  <button type="button" title="Move Layer Up" aria-label="Move Layer Up" disabled={!hasDoc} onClick={() => moveLayer(1)}><IconLayerAction action="up" /></button>
                  <button type="button" title="Move Layer Down" aria-label="Move Layer Down" disabled={!hasDoc} onClick={() => moveLayer(-1)}><IconLayerAction action="down" /></button>
                </div>
              </div>
              <ul className="illust-layers" role="listbox" aria-label="Layers" aria-multiselectable={true}>
                {doc && [...doc.layers].reverse().map(layer => {
                  const open = expanded.includes(layer.id);
                  return (
                    <li key={layer.id}>
                      <div role="option" aria-selected={selectedLayerIds.includes(layer.id)}
                        className={`illust-layer${layer.id === activeLayerId ? ' is-active' : ''}${selectedLayerIds.includes(layer.id) ? ' is-selected' : ''}`}
                        onClick={e => clickLayer(layer.id, e)}>
                        <button type="button" className="illust-layer__icon" title={layer.hidden ? 'Show' : 'Hide'}
                          onClick={e => { e.stopPropagation(); edit(layer.hidden ? 'Show Layer' : 'Hide Layer', d => mapLayer(d, layer.id, l => ({...l, hidden: !l.hidden}))); }}>
                          <IconEye hidden={layer.hidden} />
                        </button>
                        <div className="illust-layer__main">
                          <button type="button" className="illust-layer__toggle" aria-label={open ? 'Collapse' : 'Expand'}
                            onClick={e => { e.stopPropagation(); setExpanded(p => open ? p.filter(x => x !== layer.id) : [...p, layer.id]); }}>{open ? '▾' : '▸'}</button>
                          {renameId === layer.id ? (
                            <input className="illust-layer__rename" autoFocus defaultValue={layer.name}
                              onBlur={e => { const name = e.target.value.trim(); if (name && name !== layer.name) edit('Rename Layer', d => mapLayer(d, layer.id, l => ({...l, name}))); setRenameId(''); }}
                              onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setRenameId(''); }} />
                          ) : (
                            <span className="illust-layer__name" onDoubleClick={() => setRenameId(layer.id)}>{layer.name}</span>
                          )}
                          <span className="illust-layer__opacity">{layer.objects.length}</span>
                        </div>
                        <button type="button" className="illust-layer__icon" title={layer.locked ? 'Unlock' : 'Lock'}
                          onClick={e => { e.stopPropagation(); edit(layer.locked ? 'Unlock Layer' : 'Lock Layer', d => mapLayer(d, layer.id, l => ({...l, locked: !l.locked}))); }}>
                          <IconLock open={!layer.locked} />
                        </button>
                      </div>
                      {open && (
                        <ul className="illust-objects">
                          {[...layer.objects].reverse().map(o => (
                            <li key={o.id} className={`illust-object${selectedIds.includes(o.id) ? ' is-active' : ''}`}
                              onClick={e => { if (!o.locked && !o.hidden && !layer.locked) clickObject(o.id, e); }}>
                              <button type="button" className="illust-layer__icon" title={o.hidden ? 'Show' : 'Hide'}
                                onClick={e => { e.stopPropagation(); edit(o.hidden ? 'Show' : 'Hide', d => mapObjects(d, x => x.id === o.id ? {...x, hidden: !x.hidden} : x)); }}>
                                <IconEye hidden={o.hidden} />
                              </button>
                              <span className="illust-object__swatch" style={{background: o.fill ?? 'transparent', borderColor: o.stroke ?? '#666'}} />
                              <span className="illust-layer__name">{o.groupId ? '◇ ' : ''}{o.name}</span>
                              <button type="button" className="illust-layer__icon" title={o.locked ? 'Unlock' : 'Lock'}
                                onClick={e => { e.stopPropagation(); edit(o.locked ? 'Unlock' : 'Lock', d => mapObjects(d, x => x.id === o.id ? {...x, locked: !x.locked} : x)); }}>
                                <IconLock open={!o.locked} />
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <div className="illust-panel">
              <div className="illust-panel__head"><span>History</span></div>
              <ul className="illust-history">
                {history.map((label, i) => (
                  <li key={i}>
                    <button type="button" className={`illust-history__item${i === historyIndex ? ' is-active' : ''}${i > historyIndex ? ' is-future' : ''}`}
                      onClick={() => jumpHistory(i)}>{label}</button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>
      </div>

      <div className="illust-statusbar">
        <span>{cursor.x}, {cursor.y}pt</span>
        {tool !== 'zoom' && <label className="illust-statusbar__zoom">
          <input type="number" min={10} max={2000} disabled={!hasDoc}
            value={zoomDraft ?? String(Math.round(view.zoom * 100))}
            onFocus={e => { setZoomDraft(String(Math.round(view.zoom * 100))); e.target.select(); }}
            onChange={e => setZoomDraft(e.target.value)}
            onBlur={e => commitZoomInput(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLInputElement).blur(); }
              else if (e.key === 'Escape') { e.preventDefault(); setZoomDraft(null); (e.target as HTMLInputElement).blur(); }
            }} />%</label>}
        <span>{selCount ? `${selCount} selected` : ''}{pointCount ? ` · ${pointCount} anchor${pointCount === 1 ? '' : 's'}` : ''}</span>
        <button type="button" className={`illust-statusbar__fullscreen${fullscreen ? ' is-active' : ''}`} onClick={() => void toggleFullscreen()}>
          {fullscreen ? 'Exit Full Screen' : 'Full Screen'}
        </button>
      </div>

      {contextMenu && (
        <div className="illust-context" style={{left: Math.min(contextMenu.x, window.innerWidth - 200), top: Math.min(contextMenu.y, window.innerHeight - 520)}}
          onClick={e => e.stopPropagation()} onContextMenu={e => e.preventDefault()}>
          {contextItems.map((item, i) => item === '-'
            ? <div key={i} className="illust-context__sep" />
            : <button key={item.label} type="button" className="illust-context__item" disabled={item.disabled}
              onClick={() => { setContextMenu(null); item.action(); }}>
              <span>{item.label}</span>{item.shortcut && <kbd>{item.shortcut}</kbd>}
            </button>)}
        </div>
      )}
      {newDialog && (
        <div className="illust-modal" onClick={() => setNewDialog(null)}>
          <form className="illust-modal__card" onClick={e => e.stopPropagation()}
            onSubmit={e => { e.preventDefault(); createDocument(newDialog.width, newDialog.height); }}
            onKeyDown={e => { if (e.key === 'Escape') setNewDialog(null); }}>
            <h2>New Document</h2>
            <label>Width<input type="number" min={1} max={16384} autoFocus value={newDialog.width}
              onChange={e => setNewDialog({...newDialog, width: Number(e.target.value) || 1})} /></label>
            <label>Height<input type="number" min={1} max={16384} value={newDialog.height}
              onChange={e => setNewDialog({...newDialog, height: Number(e.target.value) || 1})} /></label>
            <div className="illust-modal__actions">
              <button type="button" onClick={() => setNewDialog(null)}>Cancel</button>
              <button type="submit" className="is-primary" disabled={!ck}>Create</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
