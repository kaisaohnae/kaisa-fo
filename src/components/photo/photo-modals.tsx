import {useState} from 'react';

type NewDocumentModalProps = {
  open: boolean;
  width: number;
  height: number;
  fill: 'white' | 'transparent' | 'bg';
  onWidthChange: (value: number) => void;
  onHeightChange: (value: number) => void;
  onFillChange: (value: 'white' | 'transparent' | 'bg') => void;
  onCancel: () => void;
  onCreate: () => void;
};

export function NewDocumentModal(props: NewDocumentModalProps) {
  if (!props.open) return null;
  return (
    <div className="photo-modal" onClick={props.onCancel}>
      <div className="photo-modal__card" onClick={event => event.stopPropagation()}>
        <h2>New Document</h2>
        <label>Width<input type="number" min={1} max={8192} value={props.width} onChange={event => props.onWidthChange(Number(event.target.value) || 1)} /></label>
        <label>Height<input type="number" min={1} max={8192} value={props.height} onChange={event => props.onHeightChange(Number(event.target.value) || 1)} /></label>
        <label>
          Background
          <select value={props.fill} onChange={event => props.onFillChange(event.target.value as NewDocumentModalProps['fill'])}>
            <option value="white">White</option><option value="bg">Background Color</option><option value="transparent">Transparent</option>
          </select>
        </label>
        <div className="photo-modal__actions">
          <button type="button" onClick={props.onCancel}>Cancel</button>
          <button type="button" className="is-primary" onClick={props.onCreate}>Create</button>
        </div>
      </div>
    </div>
  );
}

export function FillModal({source, color, opacity, preserveTransparency, onSourceChange, onColorChange, onOpacityChange, onPreserveChange, onCancel, onFill}: {
  source: string; color: string; opacity: number; preserveTransparency: boolean;
  onSourceChange: (value: string) => void; onColorChange: (value: string) => void;
  onOpacityChange: (value: number) => void; onPreserveChange: (value: boolean) => void;
  onCancel: () => void; onFill: () => void;
}) {
  return (
    <div className="photo-modal" onClick={onCancel}>
      <form className="photo-modal__card" role="dialog" aria-modal="true" aria-labelledby="photo-fill-title"
        onClick={event => event.stopPropagation()}
        onSubmit={event => {event.preventDefault(); onFill();}}
        onKeyDown={event => {if (event.key === 'Escape') {event.preventDefault(); onCancel();}}}>
        <h2 id="photo-fill-title">Fill</h2>
        <label>Contents
          <select autoFocus value={source} onChange={event => onSourceChange(event.target.value)}>
            <option value="foreground">Foreground Color</option>
            <option value="background">Background Color</option>
            <option value="color">Color…</option>
            <option value="black">Black</option>
            <option value="gray">50% Gray</option>
            <option value="white">White</option>
          </select>
        </label>
        {source === 'color' && <label>Color<input type="color" value={color} onChange={event => onColorChange(event.target.value)} /></label>}
        <label>Opacity (%)<input type="number" min={0} max={100} value={opacity} onChange={event => onOpacityChange(Math.max(0, Math.min(100, Number(event.target.value) || 0)))} /></label>
        <label><input type="checkbox" checked={preserveTransparency} onChange={event => onPreserveChange(event.target.checked)} />Preserve Transparency</label>
        <div className="photo-modal__actions"><button type="button" onClick={onCancel}>Cancel</button><button type="submit" className="is-primary">OK</button></div>
      </form>
    </div>
  );
}
export type ResizeAnchor = 'tl' | 't' | 'tr' | 'l' | 'c' | 'r' | 'bl' | 'b' | 'br';
const ANCHORS: ResizeAnchor[] = ['tl', 't', 'tr', 'l', 'c', 'r', 'bl', 'b', 'br'];
const MAX_SIDE = 8192;

// Image Size (resample) and Canvas Size (re-anchor) share one dialog: width/height with an
// optional aspect lock, plus an anchor grid for Canvas Size. Values stay as text while typing so
// clearing a field to retype it does not snap back to 1.
export function ResizeModal({mode, width, height, onCancel, onApply}: {
  mode: 'image' | 'canvas';
  width: number;
  height: number;
  onCancel: () => void;
  onApply: (width: number, height: number, anchor: ResizeAnchor) => void;
}) {
  const [w, setW] = useState(String(width));
  const [h, setH] = useState(String(height));
  const [lock, setLock] = useState(mode === 'image');
  const [anchor, setAnchor] = useState<ResizeAnchor>('c');
  const ratio = width / height;
  const nw = Math.round(Number(w));
  const nh = Math.round(Number(h));
  const valid = Number.isFinite(nw) && Number.isFinite(nh) && nw >= 1 && nh >= 1 && nw <= MAX_SIDE && nh <= MAX_SIDE;
  const changeW = (value: string) => {
    setW(value);
    const n = Number(value);
    if (lock && n > 0) setH(String(Math.max(1, Math.round(n / ratio))));
  };
  const changeH = (value: string) => {
    setH(value);
    const n = Number(value);
    if (lock && n > 0) setW(String(Math.max(1, Math.round(n * ratio))));
  };
  const title = mode === 'image' ? 'Image Size' : 'Canvas Size';
  return (
    <div className="photo-modal" onClick={onCancel}>
      <form className="photo-modal__card" role="dialog" aria-modal="true" aria-label={title}
        onClick={event => event.stopPropagation()}
        onSubmit={event => {event.preventDefault(); if (valid) onApply(nw, nh, anchor);}}
        onKeyDown={event => {if (event.key === 'Escape') {event.preventDefault(); onCancel();}}}>
        <h2>{title}</h2>
        <p className="photo-modal__hint">Current: {width} × {height}px</p>
        <label>Width (px)<input autoFocus type="number" min={1} max={MAX_SIDE} value={w} onChange={event => changeW(event.target.value)} onFocus={event => event.target.select()} /></label>
        <label>Height (px)<input type="number" min={1} max={MAX_SIDE} value={h} onChange={event => changeH(event.target.value)} onFocus={event => event.target.select()} /></label>
        <label><input type="checkbox" checked={lock} onChange={event => setLock(event.target.checked)} />Constrain proportions</label>
        {mode === 'canvas' && (
          <div className="photo-modal__anchor" role="radiogroup" aria-label="Anchor">
            {ANCHORS.map(item => (
              <button key={item} type="button" role="radio" aria-checked={anchor === item} aria-label={`Anchor ${item}`}
                className={anchor === item ? 'is-active' : ''} onClick={() => setAnchor(item)} />
            ))}
          </div>
        )}
        {!valid && <p className="photo-modal__error">Width and height must be 1–{MAX_SIDE}px</p>}
        <div className="photo-modal__actions"><button type="button" onClick={onCancel}>Cancel</button><button type="submit" className="is-primary" disabled={!valid}>OK</button></div>
      </form>
    </div>
  );
}
