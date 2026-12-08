import type {Box} from './types';

/** Absolute path command. Only the forms this module writes and CanvasKit's toSVGString emits. */
export type Cmd = {t: 'M' | 'L' | 'Q' | 'C' | 'Z'; p: number[]};

export type Anchor = {x: number; y: number; inX: number; inY: number; outX: number; outY: number};

const ARITY: Record<string, number> = {M: 2, L: 2, H: 1, V: 1, Q: 4, C: 6, Z: 0};

export function parsePath(d: string): Cmd[] {
  const tokens = d.match(/[MLHVQCZmlhvqcz]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g) ?? [];
  const out: Cmd[] = [];
  let i = 0;
  let cmd = '';
  let cx = 0, cy = 0, sx = 0, sy = 0;
  while (i < tokens.length) {
    if (/[a-z]/i.test(tokens[i])) cmd = tokens[i++];
    const upper = cmd.toUpperCase();
    const rel = cmd !== upper;
    const n = ARITY[upper];
    if (n === undefined) throw new Error(`Unsupported path command: ${cmd}`);
    if (upper === 'Z') {
      out.push({t: 'Z', p: []});
      cx = sx; cy = sy;
      continue;
    }
    const v = tokens.slice(i, i + n).map(Number);
    i += n;
    if (upper === 'H') { out.push({t: 'L', p: [rel ? cx + v[0] : v[0], cy]}); cx = out[out.length - 1].p[0]; continue; }
    if (upper === 'V') { out.push({t: 'L', p: [cx, rel ? cy + v[0] : v[0]]}); cy = out[out.length - 1].p[1]; continue; }
    if (rel) for (let k = 0; k < v.length; k += 2) { v[k] += cx; v[k + 1] += cy; }
    out.push({t: upper as Cmd['t'], p: v});
    cx = v[v.length - 2]; cy = v[v.length - 1];
    if (upper === 'M') { sx = cx; sy = cy; cmd = rel ? 'l' : 'L'; }
  }
  return out;
}

const num = (n: number) => String(Math.round(n * 100) / 100);

export function serializePath(cmds: Cmd[]): string {
  return cmds.map(c => c.t + c.p.map(num).join(' ')).join('');
}

export function mapPath(d: string, fn: (x: number, y: number) => [number, number]): string {
  return serializePath(parsePath(d).map(c => {
    const p: number[] = [];
    for (let k = 0; k < c.p.length; k += 2) p.push(...fn(c.p[k], c.p[k + 1]));
    return {t: c.t, p};
  }));
}

export const translatePath = (d: string, dx: number, dy: number) => mapPath(d, (x, y) => [x + dx, y + dy]);

/** Scales `d` so that box `from` becomes box `to`. */
export function scalePath(d: string, from: Box, to: Box): string {
  const sx = from.w ? to.w / from.w : 1;
  const sy = from.h ? to.h / from.h : 1;
  return mapPath(d, (x, y) => [to.x + (x - from.x) * sx, to.y + (y - from.y) * sy]);
}

export function rotatePath(d: string, cx: number, cy: number, rad: number): string {
  const cos = Math.cos(rad), sin = Math.sin(rad);
  return mapPath(d, (x, y) => [cx + (x - cx) * cos - (y - cy) * sin, cy + (x - cx) * sin + (y - cy) * cos]);
}

export function rectPath(b: Box): string {
  return serializePath([
    {t: 'M', p: [b.x, b.y]}, {t: 'L', p: [b.x + b.w, b.y]},
    {t: 'L', p: [b.x + b.w, b.y + b.h]}, {t: 'L', p: [b.x, b.y + b.h]}, {t: 'Z', p: []}
  ]);
}

const KAPPA = 0.5522847498;

export function ellipsePath(b: Box): string {
  const rx = b.w / 2, ry = b.h / 2, cx = b.x + rx, cy = b.y + ry;
  const ox = rx * KAPPA, oy = ry * KAPPA;
  return serializePath([
    {t: 'M', p: [cx + rx, cy]},
    {t: 'C', p: [cx + rx, cy + oy, cx + ox, cy + ry, cx, cy + ry]},
    {t: 'C', p: [cx - ox, cy + ry, cx - rx, cy + oy, cx - rx, cy]},
    {t: 'C', p: [cx - rx, cy - oy, cx - ox, cy - ry, cx, cy - ry]},
    {t: 'C', p: [cx + ox, cy - ry, cx + rx, cy - oy, cx + rx, cy]},
    {t: 'Z', p: []}
  ]);
}

export function linePath(x1: number, y1: number, x2: number, y2: number): string {
  return serializePath([{t: 'M', p: [x1, y1]}, {t: 'L', p: [x2, y2]}]);
}

/** Pen anchors to a path; a straight segment when both handles sit on their anchors. */
export function anchorsToPath(anchors: Anchor[], closed: boolean): string {
  if (!anchors.length) return '';
  const cmds: Cmd[] = [{t: 'M', p: [anchors[0].x, anchors[0].y]}];
  const seg = (a: Anchor, b: Anchor) => {
    const straight = a.outX === a.x && a.outY === a.y && b.inX === b.x && b.inY === b.y;
    cmds.push(straight ? {t: 'L', p: [b.x, b.y]} : {t: 'C', p: [a.outX, a.outY, b.inX, b.inY, b.x, b.y]});
  };
  for (let i = 1; i < anchors.length; i++) seg(anchors[i - 1], anchors[i]);
  if (closed && anchors.length > 2) { seg(anchors[anchors.length - 1], anchors[0]); cmds.push({t: 'Z', p: []}); }
  return serializePath(cmds);
}

/** Every editable point of a path: anchors are the last pair of a command, the rest are handles. */
export type PathPoint = {cmd: number; idx: number; x: number; y: number; anchor: boolean};

export function pathPoints(d: string): PathPoint[] {
  const out: PathPoint[] = [];
  parsePath(d).forEach((c, ci) => {
    for (let k = 0; k < c.p.length; k += 2) out.push({cmd: ci, idx: k, x: c.p[k], y: c.p[k + 1], anchor: k === c.p.length - 2});
  });
  return out;
}

/**
 * For a closed subpath whose last segment ends back on its start (an ellipse), the index of that
 * last drawing command, which shares the start anchor; -1 otherwise.
 */
function coincidentEnd(cmds: Cmd[], startIdx: number): number {
  let z = startIdx + 1;
  while (z < cmds.length && cmds[z].t !== 'Z' && cmds[z].t !== 'M') z++;
  if (cmds[z]?.t !== 'Z' || z - 1 <= startIdx) return -1;
  const last = cmds[z - 1], m = cmds[startIdx];
  return last.p[last.p.length - 2] === m.p[0] && last.p[last.p.length - 1] === m.p[1] ? z - 1 : -1;
}

/** Moves one point; moving an anchor carries its adjacent handles along. */
export function movePathPoint(d: string, cmd: number, idx: number, dx: number, dy: number): string {
  const cmds = parsePath(d);
  // The start anchor of an ellipse-like closed path is stored twice: move both copies.
  if (cmds[cmd].t === 'M') {
    const end = coincidentEnd(cmds, cmd);
    if (end >= 0) {
      const last = cmds[end];
      last.p[last.p.length - 2] += dx; last.p[last.p.length - 1] += dy;
      if (last.t === 'C') { last.p[2] += dx; last.p[3] += dy; }
    }
  }
  const shift = (ci: number, k: number) => {
    const c = cmds[ci];
    if (!c || k < 0 || k >= c.p.length) return;
    c.p[k] += dx; c.p[k + 1] += dy;
  };
  shift(cmd, idx);
  const c = cmds[cmd];
  if (idx === c.p.length - 2) {
    if (c.t === 'C') shift(cmd, 2);
    if (cmds[cmd + 1]?.t === 'C') shift(cmd + 1, 0);
  }
  return serializePath(cmds);
}

export function normalizeBox(x1: number, y1: number, x2: number, y2: number): Box {
  return {x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1)};
}

export function unionBox(boxes: Box[]): Box | null {
  if (!boxes.length) return null;
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const b of boxes) { x1 = Math.min(x1, b.x); y1 = Math.min(y1, b.y); x2 = Math.max(x2, b.x + b.w); y2 = Math.max(y2, b.y + b.h); }
  return {x: x1, y: y1, w: x2 - x1, h: y2 - y1};
}

export const boxesIntersect = (a: Box, b: Box) =>
  a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;

/**
 * Drag box from an anchor with Illustrator's modifiers:
 * Shift keeps width and height equal, Alt draws from the center.
 */
export function constrainedBox(x0: number, y0: number, x1: number, y1: number, square: boolean, center: boolean): Box {
  let dx = x1 - x0, dy = y1 - y0;
  if (square) { const m = Math.max(Math.abs(dx), Math.abs(dy)); dx = Math.sign(dx || 1) * m; dy = Math.sign(dy || 1) * m; }
  return center ? normalizeBox(x0 - dx, y0 - dy, x0 + dx, y0 + dy) : normalizeBox(x0, y0, x0 + dx, y0 + dy);
}

/** Shift on a line or rotation snaps to 45 degree steps. */
export function snap45(x0: number, y0: number, x1: number, y1: number): [number, number] {
  const len = Math.hypot(x1 - x0, y1 - y0);
  const a = Math.round(Math.atan2(y1 - y0, x1 - x0) / (Math.PI / 4)) * (Math.PI / 4);
  return [x0 + Math.cos(a) * len, y0 + Math.sin(a) * len];
}

// ---------- Pen editing: add, delete and convert anchors, continue open paths ----------

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** End point of each command (Z closes back to its subpath start). */
function endPoints(cmds: Cmd[]): Pt2[] {
  const out: Pt2[] = [];
  let start: Pt2 = [0, 0];
  for (const c of cmds) {
    if (c.t === 'Z') { out.push(start); continue; }
    const p: Pt2 = [c.p[c.p.length - 2], c.p[c.p.length - 1]];
    if (c.t === 'M') start = p;
    out.push(p);
  }
  return out;
}
type Pt2 = [number, number];

function pointAt(from: Pt2, c: Cmd, t: number): Pt2 {
  const p = c.p;
  if (c.t === 'C') {
    const mt = 1 - t;
    return [
      mt * mt * mt * from[0] + 3 * mt * mt * t * p[0] + 3 * mt * t * t * p[2] + t * t * t * p[4],
      mt * mt * mt * from[1] + 3 * mt * mt * t * p[1] + 3 * mt * t * t * p[3] + t * t * t * p[5]
    ];
  }
  if (c.t === 'Q') {
    const mt = 1 - t;
    return [mt * mt * from[0] + 2 * mt * t * p[0] + t * t * p[2], mt * mt * from[1] + 2 * mt * t * p[1] + t * t * p[3]];
  }
  return [lerp(from[0], p[0], t), lerp(from[1], p[1], t)];
}

/** Nearest segment to (x, y) within `tol`: command index and curve parameter. */
export function hitSegment(d: string, x: number, y: number, tol: number): {cmd: number; t: number} | null {
  const cmds = parsePath(d);
  const ends = endPoints(cmds);
  let best: {cmd: number; t: number; dist: number} | null = null;
  for (let i = 1; i < cmds.length; i++) {
    // A Z closes with a straight segment back to the subpath start (a rectangle's last side).
    const c = cmds[i].t === 'Z' ? {t: 'L' as const, p: ends[i]} : cmds[i];
    if (c.t === 'M' || (cmds[i].t === 'Z' && ends[i - 1][0] === ends[i][0] && ends[i - 1][1] === ends[i][1])) continue;
    for (let s = 1; s < 64; s++) {
      const t = s / 64;
      const [px, py] = pointAt(ends[i - 1], c, t);
      const dist = Math.hypot(px - x, py - y);
      if (dist <= tol && (!best || dist < best.dist)) best = {cmd: i, t, dist};
    }
  }
  return best && {cmd: best.cmd, t: best.t};
}

/** Splits segment `cmd` at `t`, adding an anchor there (de Casteljau for curves). */
export function addAnchor(d: string, cmd: number, t: number): string {
  const cmds = parsePath(d);
  const ends = endPoints(cmds);
  const from = ends[cmd - 1];
  if (cmds[cmd].t === 'Z') {
    cmds.splice(cmd, 0, {t: 'L', p: [lerp(from[0], ends[cmd][0], t), lerp(from[1], ends[cmd][1], t)]});
    return serializePath(cmds);
  }
  const c = cmds[cmd];
  const p = c.p;
  let parts: Cmd[];
  if (c.t === 'C') {
    const [x0, y0] = from;
    const ax = lerp(x0, p[0], t), ay = lerp(y0, p[1], t);
    const bx = lerp(p[0], p[2], t), by = lerp(p[1], p[3], t);
    const cx = lerp(p[2], p[4], t), cy = lerp(p[3], p[5], t);
    const dx = lerp(ax, bx, t), dy = lerp(ay, by, t);
    const ex = lerp(bx, cx, t), ey = lerp(by, cy, t);
    const fx = lerp(dx, ex, t), fy = lerp(dy, ey, t);
    parts = [{t: 'C', p: [ax, ay, dx, dy, fx, fy]}, {t: 'C', p: [ex, ey, cx, cy, p[4], p[5]]}];
  } else if (c.t === 'Q') {
    const ax = lerp(from[0], p[0], t), ay = lerp(from[1], p[1], t);
    const bx = lerp(p[0], p[2], t), by = lerp(p[1], p[3], t);
    const mx = lerp(ax, bx, t), my = lerp(ay, by, t);
    parts = [{t: 'Q', p: [ax, ay, mx, my]}, {t: 'Q', p: [bx, by, p[2], p[3]]}];
  } else {
    parts = [{t: 'L', p: [lerp(from[0], p[0], t), lerp(from[1], p[1], t)]}, {t: 'L', p: [p[0], p[1]]}];
  }
  cmds.splice(cmd, 1, ...parts);
  return serializePath(cmds);
}

/** Index of the anchor command near (x, y), skipping a closing anchor that repeats its subpath start. */
export function hitAnchor(d: string, x: number, y: number, tol: number): number {
  const cmds = parsePath(d);
  for (let i = 0; i < cmds.length; i++) {
    const c = cmds[i];
    if (c.t === 'Z') continue;
    if (cmds[i + 1]?.t === 'Z' && i > 0) {
      const start = cmds.slice(0, i).reverse().find(m => m.t === 'M')!;
      if (start.p[0] === c.p[c.p.length - 2] && start.p[1] === c.p[c.p.length - 1]) continue;
    }
    if (Math.hypot(c.p[c.p.length - 2] - x, c.p[c.p.length - 1] - y) <= tol) return i;
  }
  return -1;
}

/** Removes the anchor ending command `i`, joining its two segments. Returns '' when too little is left. */
export function deleteAnchor(d: string, i: number): string {
  const cmds = parsePath(d);
  const c = cmds[i], next = cmds[i + 1];
  if (c.t === 'M') {
    if (!next || next.t === 'M' || next.t === 'Z') return '';
    const end = coincidentEnd(cmds, i);
    if (end > i + 1) {
      // Closed curve: join the last segment and the first into one, so the shape stays curved.
      const last = cmds[end];
      const lastFrom = endPoints(cmds)[end - 1];
      const merged: Cmd = last.t === 'C' || next.t === 'C'
        ? {t: 'C', p: [...(last.t === 'C' ? last.p.slice(0, 2) : lastFrom), ...(next.t === 'C' ? next.p.slice(2, 4) : next.p.slice(-2)), ...next.p.slice(-2)]}
        : {t: 'L', p: next.p.slice(-2)};
      const body = cmds.slice(i + 2, end);
      cmds.splice(i, end - i + 1, {t: 'M', p: next.p.slice(-2)}, ...body, merged);
      return cmds.filter(x => x.t !== 'Z').length < 3 ? '' : serializePath(cmds);
    }
    cmds.splice(i, 2, {t: 'M', p: next.p.slice(-2)});
  } else if (!next || next.t === 'M' || next.t === 'Z') {
    cmds.splice(i, 1);
  } else {
    const merged: Cmd = c.t === 'C' || next.t === 'C'
      ? {t: 'C', p: [
        ...(c.t === 'C' ? c.p.slice(0, 2) : endPoints(cmds)[i - 1]),
        ...(next.t === 'C' ? next.p.slice(2, 4) : next.p.slice(-2)),
        ...next.p.slice(-2)
      ]}
      : {t: 'L', p: next.p.slice(-2)};
    cmds.splice(i, 2, merged);
  }
  const anchors = cmds.filter(x => x.t !== 'Z').length;
  return anchors < 2 ? '' : serializePath(cmds);
}

/** Alt+click with the pen: a smooth anchor becomes a corner, a corner gets smooth handles. */
export function convertAnchor(d: string, i: number): string {
  const cmds = parsePath(d);
  const ends = endPoints(cmds);
  const [ax, ay] = ends[i];
  const before = cmds[i].t === 'M' ? null : cmds[i];
  const after = cmds[i + 1] && cmds[i + 1].t !== 'M' && cmds[i + 1].t !== 'Z' ? cmds[i + 1] : null;
  const smooth = (before?.t === 'C' && (before.p[2] !== ax || before.p[3] !== ay))
    || (after?.t === 'C' && (after.p[0] !== ax || after.p[1] !== ay));
  if (smooth) {
    if (before?.t === 'C') { before.p[2] = ax; before.p[3] = ay; }
    if (after?.t === 'C') { after.p[0] = ax; after.p[1] = ay; }
    return serializePath(cmds);
  }
  const prev = before ? ends[i - 1] : null;
  const nxt = after ? ends[i + 1] : null;
  const ref1 = prev ?? [2 * ax - nxt![0], 2 * ay - nxt![1]];
  const ref2 = nxt ?? [2 * ax - prev![0], 2 * ay - prev![1]];
  const len = Math.hypot(ref2[0] - ref1[0], ref2[1] - ref1[1]) || 1;
  const ux = (ref2[0] - ref1[0]) / len, uy = (ref2[1] - ref1[1]) / len;
  if (before && prev) {
    const k = Math.hypot(ax - prev[0], ay - prev[1]) / 3;
    const c1 = before.t === 'C' ? before.p.slice(0, 2) : before.t === 'Q' ? before.p.slice(0, 2) : prev;
    cmds[i] = {t: 'C', p: [c1[0], c1[1], ax - ux * k, ay - uy * k, ax, ay]};
  }
  if (after && nxt) {
    const k = Math.hypot(nxt[0] - ax, nxt[1] - ay) / 3;
    const c2 = after.t === 'C' ? after.p.slice(2, 4) : nxt;
    cmds[i + 1] = {t: 'C', p: [ax + ux * k, ay + uy * k, c2[0], c2[1], nxt[0], nxt[1]]};
  }
  return serializePath(cmds);
}

/**
 * Pen anchors of a single open subpath, ending at the endpoint near (x, y) so drawing continues
 * from there. Null when the path is closed, has several subpaths, or no endpoint is near.
 */
export function openPathAnchors(d: string, x: number, y: number, tol: number): Anchor[] | null {
  const cmds = parsePath(d);
  if (cmds.some(c => c.t === 'Z') || cmds.filter(c => c.t === 'M').length !== 1) return null;
  const anchors: Anchor[] = [];
  for (const c of cmds) {
    const [px, py] = c.p.slice(-2);
    const a: Anchor = {x: px, y: py, inX: px, inY: py, outX: px, outY: py};
    const prev = anchors[anchors.length - 1];
    if (c.t === 'C' && prev) { prev.outX = c.p[0]; prev.outY = c.p[1]; a.inX = c.p[2]; a.inY = c.p[3]; }
    if (c.t === 'Q' && prev) {
      prev.outX = prev.x + (c.p[0] - prev.x) * 2 / 3; prev.outY = prev.y + (c.p[1] - prev.y) * 2 / 3;
      a.inX = px + (c.p[0] - px) * 2 / 3; a.inY = py + (c.p[1] - py) * 2 / 3;
    }
    anchors.push(a);
  }
  if (anchors.length < 2) return null;
  const first = anchors[0], last = anchors[anchors.length - 1];
  if (Math.hypot(last.x - x, last.y - y) <= tol) return anchors;
  if (Math.hypot(first.x - x, first.y - y) <= tol) {
    return anchors.reverse().map(a => ({...a, inX: a.outX, inY: a.outY, outX: a.inX, outY: a.inY}));
  }
  return null;
}

/**
 * Direct Selection segment drag: a straight segment moves with both its anchors; a curve bends
 * so the grabbed point (at `t`) follows the pointer, splitting the move between its two handles.
 */
export function moveSegment(d: string, cmd: number, t: number, dx: number, dy: number): string {
  const cmds = parsePath(d);
  const c = cmds[cmd];
  if (c.t === 'C') {
    const k1 = 3 * (1 - t) * (1 - t) * t, k2 = 3 * (1 - t) * t * t;
    const s = 1 / (k1 * (1 - t) + k2 * t);
    c.p[0] += dx * s * (1 - t); c.p[1] += dy * s * (1 - t);
    c.p[2] += dx * s * t; c.p[3] += dy * s * t;
    return serializePath(cmds);
  }
  if (c.t === 'Q') {
    const s = 1 / (2 * (1 - t) * t);
    c.p[0] += dx * s; c.p[1] += dy * s;
    return serializePath(cmds);
  }
  if (c.t === 'Z') {
    // Closing side: its two anchors are the last drawn one and the subpath start.
    const start = cmds.slice(0, cmd).map((x, i) => [x, i] as const).reverse().find(([x]) => x.t === 'M')![1];
    const moved = movePathPoint(d, cmd - 1, cmds[cmd - 1].p.length - 2, dx, dy);
    return movePathPoint(moved, start, 0, dx, dy);
  }
  // Straight: move this anchor and the one before it.
  const moved = movePathPoint(d, cmd, c.p.length - 2, dx, dy);
  const prevIdx = parsePath(moved)[cmd - 1].p.length - 2;
  return movePathPoint(moved, cmd - 1, prevIdx, dx, dy);
}

/**
 * Pulls smooth handles out of anchor `i` (Alt+drag with the pen, like the Anchor Point tool):
 * the outgoing handle goes to (hx, hy) and the incoming one mirrors it; straight neighbours become curves.
 */
export function pullAnchorHandles(d: string, i: number, hx: number, hy: number): string {
  const cmds = parsePath(d);
  const ends = endPoints(cmds);
  const [ax, ay] = ends[i];
  const ix = 2 * ax - hx, iy = 2 * ay - hy;
  const before = cmds[i].t === 'M' ? null : i;
  const after = cmds[i + 1] && cmds[i + 1].t !== 'M' ? i + 1 : null;
  if (before !== null && cmds[before].t !== 'Z') {
    const c = cmds[before];
    const prev = ends[before - 1];
    const c1 = c.t === 'C' ? c.p.slice(0, 2) : prev;
    cmds[before] = {t: 'C', p: [c1[0], c1[1], ix, iy, ax, ay]};
  }
  if (after !== null) {
    const c = cmds[after];
    const end = ends[after];
    const c2 = c.t === 'C' ? c.p.slice(2, 4) : end;
    if (c.t === 'Z') cmds.splice(after, 0, {t: 'C', p: [hx, hy, end[0], end[1], end[0], end[1]]});
    else cmds[after] = {t: 'C', p: [hx, hy, c2[0], c2[1], end[0], end[1]]};
  }
  return serializePath(cmds);
}

/** Moves several anchors (by command index) at once, each carrying its handles. */
export function moveAnchors(d: string, indices: number[], dx: number, dy: number): string {
  let out = d;
  for (const i of indices) {
    const c = parsePath(out)[i];
    if (c && c.t !== 'Z') out = movePathPoint(out, i, c.p.length - 2, dx, dy);
  }
  return out;
}

/** Deletes several anchors (by command index), highest first so earlier indices stay valid. */
export function deleteAnchors(d: string, indices: number[]): string {
  let out = d;
  for (const i of [...indices].sort((a, b) => b - a)) {
    out = deleteAnchor(out, i);
    if (!out) return '';
  }
  return out;
}

/** Anchor command indices inside a box (Direct Selection marquee). */
export function anchorsInBox(d: string, b: Box): number[] {
  return pathPoints(d).filter(p => p.anchor && p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h).map(p => p.cmd);
}

export function roundedRectPath(b: Box, radius: number): string {
  const r = Math.max(0, Math.min(radius, b.w / 2, b.h / 2));
  if (!r) return rectPath(b);
  const k = r * (1 - KAPPA);
  const {x, y, w, h} = b;
  return serializePath([
    {t: 'M', p: [x + r, y]}, {t: 'L', p: [x + w - r, y]},
    {t: 'C', p: [x + w - k, y, x + w, y + k, x + w, y + r]}, {t: 'L', p: [x + w, y + h - r]},
    {t: 'C', p: [x + w, y + h - k, x + w - k, y + h, x + w - r, y + h]}, {t: 'L', p: [x + r, y + h]},
    {t: 'C', p: [x + k, y + h, x, y + h - k, x, y + h - r]}, {t: 'L', p: [x, y + r]},
    {t: 'C', p: [x, y + k, x + k, y, x + r, y]}, {t: 'Z', p: []}
  ]);
}

/** Regular polygon around a center; `angle` points the first vertex (−π/2 = straight up). */
export function polygonPath(cx: number, cy: number, radius: number, sides: number, angle = -Math.PI / 2): string {
  const n = Math.max(3, Math.round(sides));
  const cmds: Cmd[] = [];
  for (let i = 0; i < n; i++) {
    const a = angle + (i * 2 * Math.PI) / n;
    cmds.push({t: i ? 'L' : 'M', p: [cx + radius * Math.cos(a), cy + radius * Math.sin(a)]});
  }
  cmds.push({t: 'Z', p: []});
  return serializePath(cmds);
}

/** Star with `points` tips; inner vertices sit at `inner` × radius. */
export function starPath(cx: number, cy: number, radius: number, points: number, inner: number, angle = -Math.PI / 2): string {
  const n = Math.max(3, Math.round(points));
  const cmds: Cmd[] = [];
  for (let i = 0; i < n * 2; i++) {
    const r = i % 2 ? radius * inner : radius;
    const a = angle + (i * Math.PI) / n;
    cmds.push({t: i ? 'L' : 'M', p: [cx + r * Math.cos(a), cy + r * Math.sin(a)]});
  }
  cmds.push({t: 'Z', p: []});
  return serializePath(cmds);
}
