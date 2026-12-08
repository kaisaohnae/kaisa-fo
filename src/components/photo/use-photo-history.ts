import {type MutableRefObject, type RefObject, useCallback, useRef} from 'react';
import {
  HISTORY_LIMIT,
  restoreSnapshot,
  snapshotDocument,
  type HistorySnapshot,
  type PhotoLayer,
  type PhotoSelection,
  type TransformState
} from '@/modules/photo';

// Undo/redo history for the active document. `historyRef`/`historyIndexRef` are exposed (not
// hidden inside the hook) because several other places in PhotoEditor read or directly overwrite
// them wholesale - parking/restoring a document session, closing a document, starting a fresh
// one, etc. Pulled out as a pure move: same refs, same callbacks, same behavior.
export function usePhotoHistory({
  width,
  height,
  layers,
  activeLayerId,
  buffersRef,
  masksRef,
  selectionMaskRef,
  transformSourceRef,
  setDirty,
  setHistoryTick,
  setWidth,
  setHeight,
  setLayers,
  setActiveLayerId,
  setSelection,
  setDraftSel,
  setTransform,
  setStatus
}: {
  width: number;
  height: number;
  layers: PhotoLayer[];
  activeLayerId: string;
  buffersRef: RefObject<Map<string, HTMLCanvasElement>>;
  masksRef: RefObject<Map<string, HTMLCanvasElement>>;
  selectionMaskRef: MutableRefObject<HTMLCanvasElement | null>;
  transformSourceRef: MutableRefObject<HTMLCanvasElement | null>;
  setDirty: (dirty: boolean) => void;
  setHistoryTick: (fn: (t: number) => number) => void;
  setWidth: (width: number) => void;
  setHeight: (height: number) => void;
  setLayers: (layers: PhotoLayer[]) => void;
  setActiveLayerId: (id: string) => void;
  setSelection: (selection: PhotoSelection | null) => void;
  setDraftSel: (selection: PhotoSelection | null) => void;
  setTransform: (transform: TransformState | null) => void;
  setStatus: (status: string) => void;
}) {
  const historyRef = useRef<HistorySnapshot[]>([]);
  const historyIndexRef = useRef(-1);

  // Each entry holds the document as it looks AFTER its action, the way Photoshop's History panel
  // works. Callers call pushHistory *before* they change anything, so at that moment the live
  // document is the finished result of the previous action: it is written back into the current
  // entry, and the new entry starts as the same state, to be brought up to date the next time
  // history is pushed or navigated (see `captureLive`). Without that refresh, undo skipped a step
  // and redo never brought an edit back.
  const captureLive = useCallback(() => snapshotDocument(
    width,
    height,
    layers.map(l => ({
      ...l,
      canvas: buffersRef.current.get(l.id) ?? null,
      mask: masksRef.current.get(l.id) ?? null
    })),
    activeLayerId
  ), [width, height, layers, activeLayerId, buffersRef, masksRef]);

  const pushHistory = useCallback(
    (label = 'Edit') => {
      const live = captureLive();
      const index = historyIndexRef.current;
      const next = historyRef.current.slice(0, index + 1);
      if (index >= 0 && next[index]) next[index] = {...live, label: next[index].label};
      next.push({...live, label});
      if (next.length > HISTORY_LIMIT) next.shift();
      historyRef.current = next;
      historyIndexRef.current = next.length - 1;
      setDirty(true);
      setHistoryTick(t => t + 1);
    },
    [captureLive, setDirty, setHistoryTick]
  );

  // Takes back the entry an action pushed when the action ended up changing nothing (a cancelled
  // transform, an empty new text layer), so the History panel does not fill with no-op steps.
  // Only the newest entry, and only when it still carries the expected label, so a later step
  // pushed in between is never dropped by mistake.
  const popHistory = useCallback((label: string) => {
    const index = historyIndexRef.current;
    if (index <= 0 || index !== historyRef.current.length - 1 || historyRef.current[index]?.label !== label) return;
    historyRef.current = historyRef.current.slice(0, index);
    historyIndexRef.current = index - 1;
    setHistoryTick(t => t + 1);
  }, [setHistoryTick]);

  const applyHistory = useCallback((index: number) => {
    const snap = historyRef.current[index];
    if (!snap) return;
    const current = historyIndexRef.current;
    const currentEntry = historyRef.current[current];
    if (currentEntry) {
      // Save the live result into the step being left, so redo can come back to it.
      const entries = historyRef.current.slice();
      entries[current] = {...captureLive(), label: currentEntry.label};
      historyRef.current = entries;
    }
    const restored = restoreSnapshot(snap, buffersRef.current, masksRef.current);
    setWidth(snap.width);
    setHeight(snap.height);
    setLayers(restored.layers);
    setActiveLayerId(restored.activeLayerId);
    historyIndexRef.current = index;
    setSelection(null);
    selectionMaskRef.current = null;
    setDraftSel(null);
    setTransform(null);
    transformSourceRef.current = null;
    setDirty(true);
    setHistoryTick(t => t + 1);
    setStatus(snap.label);
  }, [
    captureLive,
    buffersRef,
    masksRef,
    setWidth,
    setHeight,
    setLayers,
    setActiveLayerId,
    setSelection,
    selectionMaskRef,
    setDraftSel,
    setTransform,
    transformSourceRef,
    setDirty,
    setHistoryTick,
    setStatus
  ]);

  const undo = useCallback(() => {
    if (historyIndexRef.current <= 0) return;
    applyHistory(historyIndexRef.current - 1);
  }, [applyHistory]);

  const redo = useCallback(() => {
    if (historyIndexRef.current >= historyRef.current.length - 1) return;
    applyHistory(historyIndexRef.current + 1);
  }, [applyHistory]);

  return {historyRef, historyIndexRef, pushHistory, popHistory, applyHistory, undo, redo};
}
