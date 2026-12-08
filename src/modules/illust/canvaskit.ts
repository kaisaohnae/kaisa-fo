import type {CanvasKit, Path} from 'canvaskit-wasm';
import type {Box, FillRule, IllustObject, PathfinderOp} from './types';

/**
 * CanvasKit is served from /canvaskit/ (copied by scripts/copy-canvaskit.mjs) and loaded with a
 * script tag, so the bundler never sees its Node-only branches.
 */
let loading: Promise<CanvasKit> | null = null;

export function loadCanvasKit(): Promise<CanvasKit> {
  if (loading) return loading;
  loading = new Promise<CanvasKit>((resolve, reject) => {
    const w = window as Window & {CanvasKitInit?: (o: {locateFile: (f: string) => string}) => Promise<CanvasKit>};
    const init = () => w.CanvasKitInit!({locateFile: file => `/canvaskit/${file}`}).then(resolve, reject);
    if (w.CanvasKitInit) { init(); return; }
    const script = document.createElement('script');
    script.src = '/canvaskit/canvaskit.js';
    script.onload = init;
    script.onerror = () => reject(new Error('Failed to load /canvaskit/canvaskit.js'));
    document.head.appendChild(script);
  });
  loading.catch(() => { loading = null; });
  return loading;
}

export function makePath(ck: CanvasKit, d: string, rule: FillRule): Path {
  const path = ck.Path.MakeFromSVGString(d);
  if (!path) throw new Error('Invalid path data');
  path.setFillType(rule === 'evenodd' ? ck.FillType.EvenOdd : ck.FillType.Winding);
  return path;
}

export function pathBounds(ck: CanvasKit, d: string): Box {
  const path = makePath(ck, d, 'nonzero');
  const r = path.computeTightBounds();
  path.delete();
  return {x: r[0], y: r[1], w: r[2] - r[0], h: r[3] - r[1]};
}

export type PathfinderPiece = Pick<IllustObject, 'd' | 'fill' | 'stroke' | 'strokeWidth'>;

/** Pathfinders (as opposed to Shape Modes) give a group of pieces, as in Illustrator. */
export const GROUPED_OPS = new Set<PathfinderOp>(['divide', 'trim', 'merge', 'crop', 'outline']);

/**
 * Illustrator's Pathfinder panel on objects ordered bottom to top.
 * Shape Modes return one piece; Pathfinders return the pieces that the caller groups.
 */
export function pathfinder(ck: CanvasKit, objects: IllustObject[], op: PathfinderOp): PathfinderPiece[] {
  const live: Path[] = [];
  const own = (p: Path | null) => { if (p) live.push(p); return p; };
  // Path.MakeFromOp is the boolean op this build actually exposes (the typed makeCombined is not bound).
  const apply = (a: Path | null, b: Path | null, kind: typeof ck.PathOp.Union): Path | null => {
    if (!a) return kind === ck.PathOp.Union ? b : null;
    if (!b) return kind === ck.PathOp.Intersect ? null : a;
    return own(ck.Path.MakeFromOp(a, b, kind));
  };
  const empty = (p: Path | null): p is null => !p || p.isEmpty();
  const svg = (p: Path | null) => (empty(p) ? null : p!.toSVGString());
  try {
    const paths = objects.map(o => own(makePath(ck, o.d, o.fillRule))!);
    const top = objects[objects.length - 1], bottom = objects[0];
    const style = (o: IllustObject): Omit<PathfinderPiece, 'd'> => ({fill: o.fill, stroke: o.stroke, strokeWidth: o.strokeWidth});
    const filledOnly = (o: IllustObject): Omit<PathfinderPiece, 'd'> => ({fill: o.fill, stroke: null, strokeWidth: o.strokeWidth});
    const one = (p: Path | null, from: Omit<PathfinderPiece, 'd'>) => { const d = svg(p); return d ? [{d, ...from}] : []; };
    const reduceAll = (list: Path[], kind: typeof ck.PathOp.Union) => list.slice(1).reduce<Path | null>((acc, p) => apply(acc, p, kind), list[0]);

    switch (op) {
      // Shape Modes: one shape, styled like the top object (Minus Front keeps the back object's).
      case 'unite': return one(reduceAll(paths, ck.PathOp.Union), style(top));
      case 'intersect': return one(reduceAll(paths, ck.PathOp.Intersect), style(top));
      case 'exclude': return one(reduceAll(paths, ck.PathOp.XOR), style(top));
      case 'minusFront': return one(apply(paths[0], reduceAll(paths.slice(1), ck.PathOp.Union), ck.PathOp.Difference), style(bottom));
      case 'minusBack': return one(apply(paths[paths.length - 1], reduceAll(paths.slice(0, -1), ck.PathOp.Union), ck.PathOp.Difference), style(top));
    }

    // Visible part of every object: itself minus everything stacked above it.
    const visible = paths.map((p, i) => apply(p, reduceAll(paths.slice(i + 1), ck.PathOp.Union), ck.PathOp.Difference));

    if (op === 'trim') return objects.flatMap((o, i) => one(visible[i], filledOnly(o)));

    if (op === 'merge') {
      // Trim, then unite visible parts that share a fill color.
      const byFill = new Map<string, {path: Path | null; from: IllustObject}>();
      objects.forEach((o, i) => {
        const key = o.fill ?? 'none';
        const entry = byFill.get(key);
        byFill.set(key, {path: apply(entry?.path ?? null, visible[i], ck.PathOp.Union), from: o});
      });
      return [...byFill.values()].flatMap(e => one(e.path, filledOnly(e.from)));
    }

    if (op === 'crop') {
      // The top object is the crop shape; visible parts below are clipped to it and keep their fill.
      return objects.slice(0, -1).flatMap((o, i) =>
        one(apply(apply(paths[i], reduceAll(paths.slice(i + 1, -1), ck.PathOp.Union), ck.PathOp.Difference), paths[paths.length - 1], ck.PathOp.Intersect), filledOnly(o)));
    }

    // Divide / Outline: every face of the overlap, colored by the top object covering it.
    let faces: {path: Path; from: IllustObject}[] = [];
    objects.forEach((o, i) => {
      const s = paths[i];
      const next: typeof faces = [];
      for (const f of faces) {
        const inside = apply(f.path, s, ck.PathOp.Intersect);
        const outside = apply(f.path, s, ck.PathOp.Difference);
        if (!empty(inside)) next.push({path: inside!, from: o});
        if (!empty(outside)) next.push({path: outside!, from: f.from});
      }
      const fresh = apply(s, reduceAll(paths.slice(0, i), ck.PathOp.Union), ck.PathOp.Difference);
      if (!empty(fresh)) next.push({path: fresh!, from: o});
      faces = next;
    });
    if (op === 'outline') {
      return faces.flatMap(f => one(f.path, {fill: null, stroke: f.from.fill ?? f.from.stroke ?? '#000000', strokeWidth: 1}));
    }
    return faces.flatMap(f => one(f.path, style(f.from)));
  } finally {
    live.forEach(p => p.delete());
  }
}

let hitContext: CanvasRenderingContext2D | null = null;

/** Hit test: inside the fill, or within the stroke (at least a few document units wide). */
export function hitObject(o: IllustObject, x: number, y: number, tolerance: number): boolean {
  hitContext ??= document.createElement('canvas').getContext('2d');
  const ctx = hitContext!;
  const path = new Path2D(o.d);
  if (o.fill && ctx.isPointInPath(path, x, y, o.fillRule)) return true;
  ctx.lineWidth = Math.max(o.stroke ? o.strokeWidth : 0, tolerance * 2);
  return ctx.isPointInStroke(path, x, y);
}
