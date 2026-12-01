/**
 * Seeds for `replay.test.ts`: open a legacy instance of the `mezanno` database
 * at version 30 or 31 — the state a `dexie-export-import` backup produced by an
 * app of that era carries.
 *
 * Piège à éviter : ce fichier ne doit PAS importer le singleton `../db`. Le
 * simple fait de l'importer déclare les blocks `version()` jusqu'à la version
 * courante (34) et IndexedDB verrait la base « seed » créée à 34 : le rejeu
 * n'aurait plus aucun `versionchange` à rejouer. On ne déclare donc QUE les
 * blocks ≤ version source, avec les chaînes `.stores()` recopiées verbatim de
 * `../db.ts` (blocks 30 et 31, strictement identiques dans ce fichier) — à
 * mettre à jour si ces blocks bougent là-bas.
 */
import Dexie from 'dexie';

const storesV30V31 = {
  // Copié verbatim de db.ts, blocks `db.version(30)` et `db.version(31)` (mêmes stores).
  collections: '&id, name, *tags.id',
  collectionContents: '&id',
  history: '&url',
  storedManifests: '&id, name',
  storedManifestContents: '&id',
  typesList: '&label',
  itemMetadata: '[id+attribute.label]',
  tags: '&id',
  models: '&id, name',
  annotations:
    '&id, canvasId, collectionId, [canvasId+collectionId], order, [canvasId+collectionId+type], [collectionId+type]',
  annotationsTemp:
    '&id, canvasId, collectionId, [canvasId+collectionId], order, [canvasId+collectionId+type]',
  namedEntities: '&id, *annotationIds, type.id',
  results: '++id, workerName, workerId, [scopeKey+workerName], taskId, [workerId+taskId]',
  workers: '&id, name, status, [scopeKey+name]',
  handles: '&id',
  convertedFiles: '&id, folderName',
  modifierChains: '&id, name',
  projects: '&id, name',
  sources: '&id, name, type',
  sourceContents: '&id',
  storedBlobs: '&id',
};

/** Backup schema versions the replay path restores (cf. `REPLAY_VERSIONS`). */
export const SOURCE_VERSIONS = [30, 31] as const;
export type ReplaySourceVersion = (typeof SOURCE_VERSIONS)[number];

/**
 * Ouvre une base `mezanno` fraîche à la version source demandée. L'appelant a
 * fermé et effacé toute connexion préalable : le nom est partagé avec la base
 * applicative, et une connexion ouverte sur un schéma plus récent ferait échouer
 * l'ouverture (pas de downgrade en IndexedDB).
 */
export async function openLegacyDatabase(version: ReplaySourceVersion): Promise<Dexie> {
  const legacy = new Dexie('mezanno');
  legacy.version(30).stores(storesV30V31);
  if (version === 31) {
    legacy.version(31).stores(storesV30V31);
  }
  await legacy.open();
  return legacy;
}

/** Task of a pre-v32 worker: free-form status string (cf. docs/statuts.md). */
export function legacyTask(id: number, status: string): Record<string, unknown> {
  return { id, scope: { collectionId: 'c1', canvasId: `canvas-${id}` }, status };
}

/** Workers carrying the legacy statuses the v32 upgrade of db.ts must convert. */
export function legacyWorkers(): Record<string, unknown>[] {
  const worker = (id: string, status: string, queue: Record<string, unknown>[]) => ({
    id,
    name: `worker-${id}`,
    scope: { collectionId: 'c1' },
    params: {},
    scopeKey: 'c1',
    status,
    estimatedDuration: 0,
    createdAt: '2020-01-01T00:00:00.000Z',
    updatedAt: '2020-01-02T00:00:00.000Z',
    queue,
  });
  return [
    // 'error' hors loi → WorkerStatus.COMPLETED_WITH_ERRORS (branche dédiée du v32).
    worker('worker-error', 'error', [legacyTask(1, 'completed'), legacyTask(2, 'error')]),
    // File non vide : le statut du worker est dérivé de ses tâches par workerStatusOf.
    worker('worker-waiting-queue', 'waiting', [
      legacyTask(3, 'waiting'),
      legacyTask(4, 'completed'),
    ]),
    // Files vides : 'posting' et 'posted' deviennent WorkerStatus.INPROGRESS.
    worker('worker-posting-empty', 'posting', []),
    worker('worker-posted-empty', 'posted', []),
    // Statut déjà conforme : conservé tel quel, seule la file est convertie.
    worker('worker-unfinished', 'unfinished', [legacyTask(5, 'error')]),
  ];
}

/**
 * Collection contents as stored AT THE SOURCE VERSION: a v31 backup already ran
 * the v31 upgrade (content sorted on `position`, field removed); a v30 backup
 * still carries the old order, unsorted and with holes.
 */
export function legacyCollectionContents(version: ReplaySourceVersion): Record<string, unknown>[] {
  const messy =
    version === 30
      ? [{ id: 'a', position: 3 }, { id: 'b' }, { id: 'c', position: 1 }]
      : [{ id: 'b' }, { id: 'c' }, { id: 'a' }];
  const undated =
    version === 30
      ? [
          { id: 'x', position: 2 },
          { id: 'y', position: 1 },
        ]
      : [{ id: 'y' }, { id: 'x' }];
  return [
    {
      id: 'content-messy',
      content: messy,
      createdAt: '2020-01-01T00:00:00.000Z',
      updatedAt: '2020-01-02T00:00:00.000Z',
    },
    // Sans timestamps : exercera aussi les passes v33/v34 sur ce store.
    { id: 'content-undated', content: undated },
    {
      id: 'content-empty',
      content: [],
      createdAt: '2020-01-01T00:00:00.000Z',
      updatedAt: '2020-01-02T00:00:00.000Z',
    },
  ];
}

/**
 * Rows covering the v33 (tolerant completion: missing id, hole in the value)
 * and v34 (strict ISO) timestamp passes, outside the binary stores. Shared by
 * the seed and by the round-trip assertions, so both stay honest.
 */
export function legacyPlainRows(): { store: string; row: Record<string, unknown> }[] {
  return [
    {
      store: 'tags',
      row: {
        id: 'existing',
        label: 'Existing',
        createdAt: '2020-01-01T00:00:00.000Z',
        updatedAt: '2021-01-01T00:00:00.000Z',
      },
    },
    { store: 'tags', row: { id: 'missing', label: 'Missing' } },
    {
      store: 'tags',
      row: { id: 'not-iso', label: 'Not ISO', createdAt: '', updatedAt: 'not-a-date' },
    },
    // Native Date (pre-ISO strict): v33 converts it through toISOString.
    {
      store: 'projects',
      row: {
        id: 'project',
        name: 'Project',
        createdAt: new Date('2020-02-01T00:00:00.000Z'),
        updatedAt: '2021-02-01T00:00:00.000Z',
        sources: [],
        collections: [],
      },
    },
    // Primary key absent from the value: v33 must mint the missing id.
    { store: 'history', row: { url: 'https://example.test' } },
    // Legacy numeric id of an auto-incremented table: v33 replaces it with a uuid.
    {
      store: 'results',
      row: {
        id: 42,
        workerId: 'worker-error',
        workerName: 'worker-worker-error',
        taskId: 1,
        scope: { collectionId: 'c1' },
        scopeKey: 'c1',
        value: 'result-42',
        params: {},
      },
    },
    { store: 'typesList', row: { label: 'type' } },
    { store: 'itemMetadata', row: { id: 'canvas', attribute: { label: 'label', value: 'value' } } },
  ];
}

/**
 * Rows of the binary stores (`binaryPayloadStores`): never rewritten during a
 * versionchange, so the upgrade marks them deferred and the repository's
 * `repairDeferredTimestamps` finishes them after open. A real FileSystemHandle
 * is not constructible under fake-indexeddb; the handles row is kept out of the
 * upgrade by the store rule, not by the value walk (cf. timestamps.ts).
 */
export function legacyBinaryRows(): { store: string; row: Record<string, unknown> }[] {
  const thumbnail = new Blob(['thumbnail']);
  return [
    { store: 'handles', row: { id: 'handle-seed', name: 'handle', kind: 'file' } },
    {
      store: 'convertedFiles',
      row: { id: 'file', folderName: 'folder', thumbnailBlob: thumbnail },
    },
    { store: 'storedBlobs', row: { id: 'blob', blob: thumbnail } },
  ];
}

/** Inject the characteristic rows of a database at the given source version. */
export async function seedLegacyRows(
  legacy: Dexie,
  version: ReplaySourceVersion,
  extra: { workers?: Record<string, unknown>[] } = {},
): Promise<void> {
  const rows = [
    ...legacyPlainRows(),
    ...legacyBinaryRows(),
    ...legacyCollectionContents(version).map((row) => ({ store: 'collectionContents', row })),
    ...[...legacyWorkers(), ...(extra.workers ?? [])].map((row) => ({ store: 'workers', row })),
  ];
  for (const { store, row } of rows) {
    await legacy.table(store).add(row);
  }
}
