import type { Page } from '@playwright/test';

/** Vue brute d'une ligne du store `annotations` (le body `tagging` porte la valeur). */
interface RawStoredAnnotation {
  id: string;
  canvasId: string;
  collectionId: string;
  type: string;
  bodies?: { purpose?: string; value?: string }[];
}

/**
 * Lecture bas niveau de la base Dexie de l'app (D-004 : assertion sobre de
 * persistance, UI d'abord). Nom de base et store lus dans
 * `src/data/repositories/indexeddb/db.ts` : base `mezanno`, store `annotations`
 * (index `&id`, clés primaires en UUID v4).
 */
export interface StoredAnnotation {
  id: string;
  canvasId: string;
  collectionId: string;
  type: string;
  value: string;
}

/**
 * Relit toutes les annotations persistées dans IndexedDB (`mezanno/annotations`)
 * depuis la page, sans dépendre de Dexie (API native `indexedDB`).
 * Retourne un tableau vide si la base ou le store n'existe pas encore.
 */
export async function readStoredAnnotations(page: Page): Promise<StoredAnnotation[]> {
  return page.evaluate(async () => {
    const database = await new Promise<IDBDatabase | undefined>((resolve, reject) => {
      const openRequest = indexedDB.open('mezanno');
      openRequest.onsuccess = () => resolve(openRequest.result);
      openRequest.onerror = () =>
        reject(new Error(`Ouverture de « mezanno » impossible : ${String(openRequest.error)}`));
    });
    if (database === undefined || !database.objectStoreNames.contains('annotations')) {
      database?.close();
      return [];
    }
    const annotations = await new Promise<StoredAnnotation[]>((resolve, reject) => {
      const transaction = database.transaction('annotations', 'readonly');
      const getAll = transaction.objectStore('annotations').getAll();
      getAll.onsuccess = () =>
        resolve(
          (getAll.result as RawStoredAnnotation[]).map((annotation) => ({
            id: annotation.id,
            canvasId: annotation.canvasId,
            collectionId: annotation.collectionId,
            type: annotation.type,
            // La valeur utile saisie par l'utilisateur est dans le body « tagging »
            // (le body « classifying » porte le type) — cf. createBodies.
            value: annotation.bodies?.find((body) => body.purpose === 'tagging')?.value ?? '',
          })),
        );
      getAll.onerror = () =>
        reject(
          new Error(`Lecture de « mezanno/annotations » impossible : ${String(getAll.error)}`),
        );
    });
    database.close();
    return annotations;
  });
}

/** Vue d'une source locale persistée, côté base : métadonnées + poignée du content. */
export interface StoredLocalSourceRow {
  id: string;
  name: string;
  pageCount: number;
  folderName: string;
  manifestName: string;
  /** `true` si `content.localFile.outputDirectoryHandle` est un vrai `FileSystemDirectoryHandle`. */
  hasRealHandle: boolean;
  handleName?: string;
  /** `queryPermission({ mode: 'read' })` rendu par la poignée persistée. */
  permission?: string;
  /** Fichiers lisibles sous la poignée persistée : nom → taille (octets). */
  handleFiles?: Record<string, number>;
}

/**
 * Relit depuis la page (`mezanno/sources` + `mezanno/sourceContents`, API native
 * `indexedDB`, D-004) chaque source locale persistée, et SONDE sa poignée :
 * instance réelle, nom, permission de lecture et fichiers accessibles. C'est la
 * preuve sobre que l'application persiste et relit de vrais handles — avec la
 * substitution OPFS du socle (issue #4, lot 5), la poignée est un handle OPFS
 * cloné par IndexedDB et toujours utilisable après rechargement.
 */
export async function readStoredLocalSources(page: Page): Promise<StoredLocalSourceRow[]> {
  return page.evaluate(async () => {
    const database = await new Promise<IDBDatabase | undefined>((resolve, reject) => {
      const openRequest = indexedDB.open('mezanno');
      openRequest.onsuccess = () => resolve(openRequest.result);
      openRequest.onerror = () =>
        reject(new Error(`Ouverture de « mezanno » impossible : ${String(openRequest.error)}`));
    });
    if (
      database === undefined ||
      !database.objectStoreNames.contains('sources') ||
      !database.objectStoreNames.contains('sourceContents')
    ) {
      database?.close();
      return [];
    }
    const getAllFrom = <T>(store: string): Promise<T[]> =>
      new Promise((resolve, reject) => {
        const transaction = database.transaction(store, 'readonly');
        const getAll = transaction.objectStore(store).getAll();
        getAll.onsuccess = () => resolve(getAll.result as T[]);
        getAll.onerror = () =>
          reject(new Error(`Lecture de « mezanno/${store} » impossible : ${String(getAll.error)}`));
      });
    interface SourceRow {
      id: string;
      type: string;
      name: string;
      pageCount: number;
    }
    interface ContentRow {
      id: string;
      // La ligne `sourceContents` EST le content (discriminant `type` au sommet,
      // cf. db.ts et `add` de sources.ts) — pas d'emballage `.content`.
      type: string;
      localFile?: {
        outputDirectoryHandle?: unknown;
        folderName: string;
        manifestName: string;
      };
    }
    const [sources, contents] = await Promise.all([
      getAllFrom<SourceRow>('sources'),
      getAllFrom<ContentRow>('sourceContents'),
    ]);
    database.close();

    const rows: StoredLocalSourceRow[] = [];
    for (const source of sources.filter((row) => row.type === 'local')) {
      const localFile = contents.find((row) => row.id === source.id)?.localFile;
      const row: StoredLocalSourceRow = {
        id: source.id,
        name: source.name,
        pageCount: source.pageCount,
        folderName: localFile?.folderName ?? '',
        manifestName: localFile?.manifestName ?? '',
        hasRealHandle: localFile?.outputDirectoryHandle instanceof FileSystemDirectoryHandle,
      };
      const handle = localFile?.outputDirectoryHandle as FileSystemDirectoryHandle | undefined;
      if (handle instanceof FileSystemDirectoryHandle) {
        row.handleName = handle.name;
        row.permission = await handle.queryPermission({ mode: 'read' });
        if (row.permission === 'granted') {
          const files: Record<string, number> = {};
          for await (const [name, child] of handle.entries()) {
            if (child.kind === 'file') {
              const fileHandle = child as FileSystemFileHandle;
              files[name] = (await fileHandle.getFile()).size;
            }
          }
          row.handleFiles = files;
        }
      }
      rows.push(row);
    }
    return rows;
  });
}
