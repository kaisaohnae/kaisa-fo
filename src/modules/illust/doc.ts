import type {IllustDoc, IllustLayer, IllustObject} from './types';

let seq = 0;
export const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

export function newLayer(index: number): IllustLayer {
  return {id: newId('layer'), name: `Layer ${index}`, hidden: false, locked: false, objects: []};
}

export function newDoc(width: number, height: number): IllustDoc {
  return {width, height, layers: [newLayer(1)]};
}

export const allObjects = (doc: IllustDoc) => doc.layers.flatMap(l => l.objects);

export function mapObjects(doc: IllustDoc, fn: (o: IllustObject, layer: IllustLayer) => IllustObject): IllustDoc {
  return {...doc, layers: doc.layers.map(l => ({...l, objects: l.objects.map(o => fn(o, l))}))};
}

export const mapLayer = (doc: IllustDoc, id: string, fn: (l: IllustLayer) => IllustLayer): IllustDoc =>
  ({...doc, layers: doc.layers.map(l => l.id === id ? fn(l) : l)});

export function layerOf(doc: IllustDoc, objectId: string): IllustLayer | undefined {
  return doc.layers.find(l => l.objects.some(o => o.id === objectId));
}

/** Objects that can be picked: visible and unlocked, with their layer visible and unlocked. */
export function pickableObjects(doc: IllustDoc): IllustObject[] {
  return doc.layers.filter(l => !l.hidden && !l.locked).flatMap(l => l.objects.filter(o => !o.hidden && !o.locked));
}

/** Expands ids so that selecting one member of a group selects the whole group. */
export function expandGroups(doc: IllustDoc, ids: string[]): string[] {
  const objects = allObjects(doc);
  const groups = new Set(objects.filter(o => ids.includes(o.id) && o.groupId).map(o => o.groupId));
  return objects.filter(o => ids.includes(o.id) || (o.groupId && groups.has(o.groupId))).map(o => o.id);
}

/** Selected objects in stacking order, bottom to top. */
export const selectedInOrder = (doc: IllustDoc, ids: string[]) => allObjects(doc).filter(o => ids.includes(o.id));

/**
 * Removes the selected objects and returns them bottom to top, plus where the topmost one was,
 * so a replacement (a group, a compound path, a Pathfinder result) can go back in its place.
 */
export function extract(doc: IllustDoc, ids: string[]) {
  const picked = selectedInOrder(doc, ids);
  const top = picked[picked.length - 1];
  const layer = top ? layerOf(doc, top.id)! : doc.layers[0];
  const at = layer.objects.filter(o => !ids.includes(o.id) && layer.objects.indexOf(o) < layer.objects.indexOf(top)).length;
  const rest = {...doc, layers: doc.layers.map(l => ({...l, objects: l.objects.filter(o => !ids.includes(o.id))}))};
  return {doc: rest, picked, layerId: layer.id, at};
}

export function insertAt(doc: IllustDoc, layerId: string, at: number, objects: IllustObject[]): IllustDoc {
  return mapLayer(doc, layerId, l => ({...l, objects: [...l.objects.slice(0, at), ...objects, ...l.objects.slice(at)]}));
}

export function addToLayer(doc: IllustDoc, layerId: string, objects: IllustObject[]): IllustDoc {
  return mapLayer(doc, layerId, l => ({...l, objects: [...l.objects, ...objects]}));
}

export type ArrangeMode = 'front' | 'forward' | 'backward' | 'back';

/** Bring Forward / Send Backward etc. within each object's own layer, like Illustrator. */
export function arrange(doc: IllustDoc, ids: string[], mode: ArrangeMode): IllustDoc {
  return {
    ...doc,
    layers: doc.layers.map(l => {
      const sel = l.objects.filter(o => ids.includes(o.id));
      if (!sel.length) return l;
      const rest = l.objects.filter(o => !ids.includes(o.id));
      if (mode === 'front') return {...l, objects: [...rest, ...sel]};
      if (mode === 'back') return {...l, objects: [...sel, ...rest]};
      const objects = [...l.objects];
      const order = mode === 'forward' ? [...objects.keys()].reverse() : [...objects.keys()];
      for (const i of order) {
        const j = mode === 'forward' ? i + 1 : i - 1;
        if (!ids.includes(objects[i].id) || j < 0 || j >= objects.length || ids.includes(objects[j].id)) continue;
        [objects[i], objects[j]] = [objects[j], objects[i]];
      }
      return {...l, objects};
    })
  };
}

export function cloneObjects(objects: IllustObject[]): IllustObject[] {
  const groupMap = new Map<string, string>();
  return objects.map(o => ({
    ...o,
    id: newId('obj'),
    groupId: o.groupId ? (groupMap.get(o.groupId) ?? groupMap.set(o.groupId, newId('group')).get(o.groupId)!) : null
  }));
}

/** Splits a path into its subpaths (Release Compound Path). */
export const splitSubpaths = (d: string) => d.split(/(?=M)/).map(s => s.trim()).filter(Boolean);
