// Run in a separate Node process, never import this from tests or production.
// Requires the pre-removal lockfile (including dexie-observable).
import 'fake-indexeddb/auto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

globalThis.self = globalThis;
// dexie-export-import's TSON serializer uses FileReader for Blob payloads.
globalThis.FileReader = class {
  readAsArrayBuffer(blob) {
    blob.arrayBuffer().then(
      (result) => this.onload?.({ target: { result } }),
      (error) => this.onerror?.({ target: { error } }),
    );
  }
};

const { default: Dexie } = await import('dexie');
await import('dexie-observable');
const { exportDB } = await import('dexie-export-import');

// Snapshot of db.ts v30/v31. v32 changes only workers (same schema here),
// v33/v34 only have data upgrades. Seed rows describe the source version,
// not the result of running the latest migrations.
const stores = {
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
const internal = ['_changes', '_syncNodes', '_intercomm', '_uncommittedChanges'];
const output = resolve(
  process.argv[2] ?? 'src/data/repositories/indexeddb/__tests__/fixtures/observable',
);
await mkdir(output, { recursive: true });

for (const version of [30, 31, 32, 33, 34]) {
  const db = new Dexie('mezanno');
  db.version(version).stores(stores);
  await db.open();
  const dates = { createdAt: '2020-01-01T00:00:00.000Z', updatedAt: '2020-01-02T00:00:00.000Z' };
  await db.table('tags').add({ id: 'tag-fixture', label: 'Synthetic', ...dates });
  await db.table('collections').add({
    id: 'content-fixture',
    name: 'Synthetic collection',
    tags: ['tag-fixture'],
    contentSize: 2,
    ...dates,
  });
  await db.table('sources').add({
    id: 'source-fixture',
    name: 'Synthetic source',
    type: 'remote',
    pageCount: 1,
    thumbnailBlobId: 'blob-fixture',
    ...dates,
  });
  await db.table('sourceContents').add({
    id: 'source-fixture',
    type: 'remote',
    manifest: { id: 'https://example.test/manifest', type: 'Manifest', items: [] },
    ...dates,
  });
  await db.table('projects').add({
    id: 'project-fixture',
    name: 'Synthetic project',
    sources: [],
    collections: [],
    ...dates,
    createdAt: version < 33 ? new Date('2020-01-01T00:00:00.000Z') : dates.createdAt,
  });
  await db.table('collectionContents').add({
    id: 'content-fixture',
    content:
      version === 30
        ? [
            { id: 'a', position: 3 },
            { id: 'b', position: 1 },
          ]
        : [{ id: 'b' }, { id: 'a' }],
    ...dates,
  });
  await db.table('workers').add({
    id: 'worker-fixture',
    name: 'Synthetic worker',
    scope: { collectionId: 'c1' },
    scopeKey: 'c1',
    params: {},
    estimatedDuration: 0,
    status: version < 32 ? 'error' : 'completed_with_errors',
    queue: [
      {
        id: 1,
        scope: { collectionId: 'c1' },
        status: version < 32 ? 'error' : 'completed_with_errors',
      },
    ],
    ...dates,
  });
  await db
    .table('itemMetadata')
    .add({ id: 'canvas', attribute: { label: 'label', value: 'value' }, ...dates });
  await db
    .table('results')
    .add({ id: version < 33 ? 42 : 'result-fixture', value: 'result-fixture', ...dates });
  await db.table('storedBlobs').add({
    id: 'blob-fixture',
    blob: new Blob(['synthetic binary\u0000payload'], { type: 'application/octet-stream' }),
    ...dates,
  });
  await db.table('convertedFiles').add({
    id: 'file-fixture',
    folderName: 'synthetic',
    thumbnailBlob: new Blob(['synthetic thumbnail'], { type: 'image/png' }),
    ...dates,
  });
  if (version < 33) {
    await db.table('tags').add({ id: 'missing-dates', label: 'Historical' });
    await db.table('history').add({ url: 'https://example.test/fixture' });
  } else {
    await db
      .table('history')
      .add({ id: 'history-fixture', url: 'https://example.test/fixture', ...dates });
  }
  if ((await db.table('_changes').count()) === 0)
    throw new Error('Observable did not record changes');
  await writeFile(resolve(output, `v${version}.json`), await (await exportDB(db)).text());
  if (version === 34) {
    await writeFile(
      resolve(output, 'v34-without-internal.json'),
      await (await exportDB(db, { skipTables: internal })).text(),
    );
  }
  db.close();
  await Dexie.delete('mezanno');
}
