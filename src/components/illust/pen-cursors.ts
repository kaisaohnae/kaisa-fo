/**
 * Pen cursors with Illustrator's small markers: * new path, o close, / continue or join,
 * + add anchor, - delete anchor, ^ convert anchor, a caret for the last anchor (cusp).
 */
export type PenIntentKind = 'new' | 'close' | 'cusp' | 'join' | 'continue' | 'add' | 'delete' | 'convert';

const MARKS: Record<PenIntentKind, string> = {
  new: '<path d="M17 13v8M13.5 15l7 4M13.5 19l7-4"/>',
  close: '<circle cx="17" cy="17" r="3.2"/>',
  cusp: '<path d="M14 19.5l3-5 3 5"/>',
  join: '<path d="M14 21l6-8"/>',
  continue: '<path d="M14 21l6-8"/>',
  add: '<path d="M17 13v8M13 17h8"/>',
  delete: '<path d="M13 17h8"/>',
  convert: '<path d="M13.5 20l3.5-6 3.5 6"/>'
};

const cache = new Map<PenIntentKind, string>();

export function penCursor(kind: PenIntentKind): string {
  let css = cache.get(kind);
  if (!css) {
    const mark = MARKS[kind];
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">'
      + '<path d="M1 1l3 9 2.5 3 1.5 1.5 5-5-1.5-1.5-3-2.5z" fill="#fff" stroke="#000" stroke-width="1" stroke-linejoin="round"/>'
      + '<circle cx="5" cy="5" r="1" fill="#000"/>'
      + `<g fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round">${mark}</g>`
      + `<g fill="none" stroke="#000" stroke-width="1.3" stroke-linecap="round">${mark}</g>`
      + '</svg>';
    css = `url("data:image/svg+xml,${encodeURIComponent(svg)}") 1 1, crosshair`;
    cache.set(kind, css);
  }
  return css;
}
