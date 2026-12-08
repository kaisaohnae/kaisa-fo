export type IllustTool =
  | 'select' | 'direct' | 'pen' | 'rect' | 'rounded' | 'ellipse' | 'polygon' | 'star' | 'line'
  | 'rotate' | 'eyedropper' | 'hand' | 'zoom';

export type FillRule = 'nonzero' | 'evenodd';

/** One vector object. `d` is an absolute SVG path in document coordinates. */
export type IllustObject = {
  id: string;
  name: string;
  d: string;
  fill: string | null;
  stroke: string | null;
  strokeWidth: number;
  fillRule: FillRule;
  hidden: boolean;
  locked: boolean;
  groupId: string | null;
};

export type IllustLayer = {
  id: string;
  name: string;
  hidden: boolean;
  locked: boolean;
  objects: IllustObject[];
};

export type IllustDoc = {
  width: number;
  height: number;
  layers: IllustLayer[];
};

export type PathfinderOp =
  | 'unite' | 'minusFront' | 'intersect' | 'exclude'
  | 'divide' | 'trim' | 'merge' | 'crop' | 'outline' | 'minusBack';

export type Box = {x: number; y: number; w: number; h: number};
