/**
 * Vector shapes on the system clipboard, shared by Illust (copy) and Photo (paste).
 * The text is a plain SVG, so other apps can paste it too; the exact shape data rides in
 * <metadata id="kaisa-vector">.
 */
export type VectorClipShape = {
  name: string;
  /** Path data relative to the shape's own box (its top-left is 0,0). */
  d: string;
  x: number;
  y: number;
  w: number;
  h: number;
  fill: string | null;
  stroke: string | null;
  strokeWidth: number;
  fillRule: 'nonzero' | 'evenodd';
};

const MARK = 'kaisa-vector';

export function toVectorClipboard(shapes: VectorClipShape[]): string {
  const paths = shapes.map(s =>
    `<path transform="translate(${s.x} ${s.y})" d="${s.d}" fill="${s.fill ?? 'none'}" fill-rule="${s.fillRule}"` +
    (s.stroke ? ` stroke="${s.stroke}" stroke-width="${s.strokeWidth}"` : '') + '/>').join('');
  const json = JSON.stringify({version: 1, shapes}).replace(/</g, '\\u003c');
  return `<svg xmlns="http://www.w3.org/2000/svg"><metadata id="${MARK}">${json}</metadata>${paths}</svg>`;
}

/** The shapes in clipboard text written by toVectorClipboard, or null for any other text. */
export function parseVectorClipboard(text: string): VectorClipShape[] | null {
  const match = text.match(new RegExp(`<metadata id="${MARK}">([\\s\\S]*?)</metadata>`));
  if (!match) return null;
  const data = JSON.parse(match[1]) as {shapes?: VectorClipShape[]};
  return data.shapes?.length ? data.shapes : null;
}
