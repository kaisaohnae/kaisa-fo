import type {IllustDoc} from './types';

/**
 * Workspace autosave in IndexedDB, so a refresh restores every open document (like Photo).
 * Undo history is not kept: a restored document starts with one fresh history step.
 */
const DB_NAME = 'kaisa-illust-editor';
const STORE = 'workspace';
const KEY = 'current';

export type IllustGuide = {id: string; orientation: 'horizontal' | 'vertical'; position: number};

export type IllustWorkspace = {
  version: 1;
  activeId: string;
  view: {zoom: number; panX: number; panY: number};
  documents: {id: string; name: string; doc: IllustDoc; guides: IllustGuide[]; dirty: boolean}[];
};

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(db => new Promise<T>((resolve, reject) => {
    const req = fn(db.transaction(STORE, mode).objectStore(STORE));
    req.onsuccess = () => { resolve(req.result); db.close(); };
    req.onerror = () => { reject(req.error); db.close(); };
  }));
}

export const loadIllustWorkspace = () => run<IllustWorkspace | undefined>('readonly', s => s.get(KEY));
export const saveIllustWorkspace = (w: IllustWorkspace) => run('readwrite', s => s.put(w, KEY));
export const clearIllustWorkspace = () => run('readwrite', s => s.delete(KEY));
