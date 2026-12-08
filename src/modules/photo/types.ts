export type PhotoTool =
  | 'move'
  | 'select'
  | 'ellipse'
  | 'lasso'
  | 'wand'
  | 'brush'
  | 'eraser'
  | 'fill'
  | 'gradient'
  | 'clone'
  | 'blurTool'
  | 'sharpenTool'
  | 'dodge'
  | 'burn'
  | 'eyedropper'
  | 'text'
  | 'crop'
  | 'shape'
  | 'pen'
  | 'hand'
  | 'zoom'
  | 'transform';

export type LayerKind = 'raster' | 'adjustment' | 'text' | 'shape';

export interface TextLayerData {
  content: string;
  x: number;
  y: number;
  fontSize: number;
  fontFamily: string;
  fontWeight: 'normal' | 'bold';
  fontStyle: 'normal' | 'italic';
  color: string;
  align: 'left' | 'center' | 'right';
  lineHeight: number;
  tracking: number;
  underline: boolean;
  strokeWidth: number;
  strokeColor: string;
  // Free-transform result, applied around the anchor (x, y) when the layer is drawn. Absent on
  // text that has never been transformed, which reads as scale 1 and no rotation.
  scaleX?: number;
  scaleY?: number;
  rotation?: number;
}

export type AdjustmentType = 'brightnessContrast' | 'hueSaturation' | 'levels';

export type BlendMode =
  | 'source-over'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'color-dodge'
  | 'color-burn'
  | 'hard-light'
  | 'soft-light'
  | 'difference'
  | 'exclusion';

export interface AdjustmentParams {
  brightness: number;
  contrast: number;
  hue: number;
  saturation: number;
  lightness: number;
  black?: number;
  white?: number;
  gamma?: number;
}

export interface LayerStyle {
  dropShadow: {
    enabled: boolean;
    color: string;
    opacity: number;
    offsetX: number;
    offsetY: number;
    blur: number;
  };
  border: {
    enabled: boolean;
    size: number;
    color: string;
    location?: 'inside' | 'center' | 'outside';
  };
  overlay: {
    enabled: boolean;
    type: 'color' | 'gradient';
    color: string;
    gradientStart: string;
    gradientEnd: string;
    angle: number;
    opacity: number;
  };
}

export interface PhotoLayer {
  id: string;
  name: string;
  visible: boolean;
  opacity: number;
  locked: boolean;
  kind: LayerKind;
  hasMask: boolean;
  maskLinked: boolean;
  blendMode: BlendMode;
  adjustment?: AdjustmentType;
  adjustmentParams?: AdjustmentParams;
  text?: TextLayerData;
  shape?: ShapeLayerData;
  style?: LayerStyle;
}

export type SelectionShape = 'rect' | 'ellipse' | 'lasso';

export interface PenAnchor {
  x: number;
  y: number;
  // Absolute doc-space position of the dragged-out (forward) curve handle for this anchor.
  // The backward handle used by the segment behind this anchor is its mirror through the point.
  handle?: {x: number; y: number} | null;
}

export type ShapeMode = 'rect' | 'ellipse' | 'rounded';
export type ShapeStyle = 'fill' | 'stroke' | 'both';

// A vector shape layer keeps its geometry and style instead of pixels, so it can be moved,
// restyled and re-rendered at any document size without ever being resampled. It is rasterized
// only on demand (Rasterize Shape, or a merge that needs pixels).
export interface ShapeLayerData {
  mode: ShapeMode;
  x: number;
  y: number;
  w: number;
  h: number;
  style: ShapeStyle;
  fill: string;
  stroke: string;
  strokeWidth: number;
  fillAlpha: number;
  strokeAlpha: number;
  cornerRadius: number;
  // Degrees, applied around the shape's own centre by the renderer.
  rotation?: number;
  // A free-form vector (pasted from Illust): drawn instead of `mode`, scaled from its own box to x/y/w/h.
  path?: ShapePathData;
}

export interface ShapePathData {
  d: string;
  w: number;
  h: number;
  fillRule: 'nonzero' | 'evenodd';
}

export interface PhotoSelection {
  shape: SelectionShape;
  x: number;
  y: number;
  w: number;
  h: number;
  points?: {x: number; y: number}[];
}

export interface TransformState {
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  layerId: string;
  // 'raster' floats a cut-out canvas; the vector kinds edit their layer data live instead.
  kind: 'raster' | 'shape' | 'text';
}

export interface ContextMenuState {
  x: number;
  y: number;
  target: 'canvas' | 'layer';
  layerId?: string;
}

export const TOOL_SHORTCUTS: Record<string, PhotoTool> = {
  v: 'move',
  m: 'select',
  l: 'lasso',
  w: 'wand',
  b: 'brush',
  e: 'eraser',
  g: 'fill',
  r: 'gradient',
  s: 'clone',
  i: 'eyedropper',
  t: 'text',
  c: 'crop',
  u: 'shape',
  p: 'pen',
  h: 'hand',
  z: 'zoom',
  o: 'dodge'
};

export const BLEND_MODES: {value: BlendMode; label: string}[] = [
  {value: 'source-over', label: 'Normal'},
  {value: 'multiply', label: 'Multiply'},
  {value: 'screen', label: 'Screen'},
  {value: 'overlay', label: 'Overlay'},
  {value: 'darken', label: 'Darken'},
  {value: 'lighten', label: 'Lighten'},
  {value: 'color-dodge', label: 'Color Dodge'},
  {value: 'color-burn', label: 'Color Burn'},
  {value: 'hard-light', label: 'Hard Light'},
  {value: 'soft-light', label: 'Soft Light'},
  {value: 'difference', label: 'Difference'},
  {value: 'exclusion', label: 'Exclusion'}
];

export const DEFAULT_FG = '#000000';
export const DEFAULT_BG = '#ffffff';
export const DEFAULT_LAYER_STYLE: LayerStyle = {
  dropShadow: {
    enabled: false,
    color: '#000000',
    opacity: 0.6,
    offsetX: 8,
    offsetY: 8,
    blur: 12
  },
  border: {
    enabled: false,
    size: 3,
    color: '#ffffff',
    location: 'outside'
  },
  overlay: {
    enabled: false,
    type: 'color',
    color: '#ffffff',
    gradientStart: '#ff6b6b',
    gradientEnd: '#4d96ff',
    angle: 0,
    opacity: 1
  }
};
export const DEFAULT_ADJUSTMENT: AdjustmentParams = {
  brightness: 0,
  contrast: 0,
  hue: 0,
  saturation: 0,
  lightness: 0,
  black: 0,
  white: 255,
  gamma: 1
};
