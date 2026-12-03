import { TaskStatus, WorkerStatus } from '@/data/models/worker/worker';
import { flushPendingIdbTransactions } from '@/hooks/__tests__/harness';
import { BaseError } from '@/utils/BaseError';
import Dexie from 'dexie';
import { Blob as NodeBlob } from 'node:buffer';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { IndexedDBDatabaseRepository } from '../database';
import { db } from '../db';
import v30 from './fixtures/observable/v30.json?raw';
import v31 from './fixtures/observable/v31.json?raw';
import v32 from './fixtures/observable/v32.json?raw';
import v33 from './fixtures/observable/v33.json?raw';
import v34WithoutInternal from './fixtures/observable/v34-without-internal.json?raw';
import v34 from './fixtures/observable/v34.json?raw';
import { createTestDb } from './testDb';

// Only static files are loaded: no generator or addon import in this test.
const fixtures = [
  [30, v30],
  [31, v31],
  [32, v32],
  [33, v33],
  [34, v34],
] as const;
const internal = ['_changes', '_syncNodes', '_intercomm', '_uncommittedChanges'];
const repository = new IndexedDBDatabaseRepository();
const deferredKey = 'mezanno-timestamps-deferred-stores';

type ExportDocument = {
  formatName: string;
  data: {
    databaseName: string;
    databaseVersion: number;
    tables: { name: string; schema: string; rowCount: number }[];
    data: { tableName: string; inbound: boolean; rows: Record<string, unknown>[] }[];
  };
};

function parse(text: string): ExportDocument {
  return JSON.parse(text) as ExportDocument;
}

async function normalize(value: unknown): Promise<unknown> {
  if (value instanceof NodeBlob)
    return { type: value.type, bytes: Array.from(new Uint8Array(await value.arrayBuffer())) };
  if (value instanceof Date) return { date: value.toISOString() };
  if (Array.isArray(value)) return Promise.all(value.map(normalize));
  if (typeof value === 'object' && value !== null)
    return Object.fromEntries(
      await Promise.all(
        Object.entries(value).map(async ([key, item]) => [key, await normalize(item)]),
      ),
    );
  return value;
}

async function snapshot(): Promise<Record<string, { keys: unknown; rows: unknown }>> {
  const entries: [string, { keys: unknown; rows: unknown }][] = await Promise.all(
    db.tables.map(async (table) => [
      table.name,
      {
        keys: await table.toCollection().primaryKeys(),
        rows: await normalize(await table.toArray()),
      },
    ]),
  );
  return Object.fromEntries(entries);
}

async function inspectReplaySchema(version: number, hasInternal: boolean) {
  const probe = new Dexie('mezanno');
  await probe.open(); // Dynamic schema inspection, without declaring or upgrading it.
  try {
    expect(probe.verno).toBe(version);
    for (const name of internal) {
      expect(probe.backendDB().objectStoreNames.contains(name)).toBe(hasInternal);
      if (hasInternal) expect(await probe.table(name).count()).toBe(0);
    }
    expect(await probe.table('tags').get('tag-fixture')).toMatchObject({ label: 'Synthetic' });
  } finally {
    probe.close();
  }
}

function expectNoInternalStores() {
  for (const name of internal) expect(db.backendDB().objectStoreNames.contains(name)).toBe(false);
}

describe('captured observable backups', () => {
  it.each(fixtures)(
    'v%i contains authentic observable journal and synthetic source data',
    (version, text) => {
      const doc = parse(text);
      expect(doc.formatName).toBe('dexie');
      expect(doc.data.databaseName).toBe('mezanno');
      expect(doc.data.databaseVersion).toBe(version);
      for (const name of internal)
        expect(doc.data.tables.map((table) => table.name)).toContain(name);
      const changes = doc.data.data.find((table) => table.tableName === '_changes');
      expect(changes?.rows.length).toBeGreaterThan(0);
      expect(changes?.rows.some((row) => row.table === 'tags' && row.key === 'tag-fixture')).toBe(
        true,
      );
      const blobs = doc.data.data.find((table) => table.tableName === 'storedBlobs');
      expect(blobs?.rows[0]).toMatchObject({
        id: 'blob-fixture',
        blob: { data: 'c3ludGhldGljIGJpbmFyeQBwYXlsb2Fk', type: 'application/octet-stream' },
        $types: { blob: 'blob2' },
      });
      const project = doc.data.data.find((table) => table.tableName === 'projects')?.rows[0];
      if (version < 33) {
        expect(project).toMatchObject({ createdAt: 1577836800000, $types: { createdAt: 'date' } });
      } else {
        expect(project).toMatchObject({ createdAt: '2020-01-01T00:00:00.000Z' });
      }
    },
  );

  it('also captures a complete application export without internal table metadata or rows', () => {
    const doc = parse(v34WithoutInternal);
    expect(doc.data.databaseVersion).toBe(34);
    for (const name of internal) {
      expect(doc.data.tables.map((table) => table.name)).not.toContain(name);
      expect(doc.data.data.map((table) => table.tableName)).not.toContain(name);
    }
    expect(doc.data.data.find((table) => table.tableName === 'tags')?.rows).toMatchObject([
      { id: 'tag-fixture', label: 'Synthetic' },
    ]);
  });
});

describe('current restoration of captured backups', () => {
  const blobDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'Blob');
  const readerDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'FileReader');
  // fake-indexeddb uses Node structuredClone, which drops jsdom Blob contents.
  // Use native Node Blob for the round trip, with the FileReader boundary needed
  // by dexie-export-import. Neither the database nor the importer is mocked.
  beforeAll(() => {
    Object.defineProperty(globalThis, 'Blob', {
      configurable: true,
      writable: true,
      value: NodeBlob,
    });
    Object.defineProperty(globalThis, 'FileReader', {
      configurable: true,
      writable: true,
      value: class {
        onload?: (event: { target: { result: ArrayBuffer } }) => void;
        onerror?: (event: { target: { error: unknown } }) => void;
        readAsArrayBuffer(blob: NodeBlob) {
          blob.arrayBuffer().then(
            (result) => this.onload?.({ target: { result } }),
            (error: unknown) => this.onerror?.({ target: { error } }),
          );
        }
      },
    });
  });
  afterAll(() => {
    if (blobDescriptor) Object.defineProperty(globalThis, 'Blob', blobDescriptor);
    if (readerDescriptor) Object.defineProperty(globalThis, 'FileReader', readerDescriptor);
  });

  beforeEach(async () => {
    localStorage.removeItem(deferredKey);
    await flushPendingIdbTransactions();
    await createTestDb();
    await db.tags.add({
      id: 'stale',
      label: 'Stale',
      createdAt: '2020-01-01T00:00:00.000Z',
      updatedAt: '2020-01-01T00:00:00.000Z',
    });
  });

  afterEach(async () => {
    await flushPendingIdbTransactions();
    db.close();
    await Dexie.delete('mezanno');
    localStorage.removeItem(deferredKey);
  });

  it.each([...fixtures, [34, v34WithoutInternal] as const])(
    'restores v%i through its real route',
    async (version, text) => {
      await repository.import(new Blob([text], { type: 'application/json' }), () => true);
      if (version <= 31) {
        expect(db.isOpen()).toBe(false);
        await inspectReplaySchema(version, true);
        await db.open(); // real startup upgrade chain, not a fabricated current backup
      }
      expectNoInternalStores();
      db.close();
      await db.open();
      expectNoInternalStores();
      expect(await db.tags.get('stale')).toBeUndefined();
      expect(await db.tags.get('tag-fixture')).toMatchObject({
        label: 'Synthetic',
        createdAt: '2020-01-01T00:00:00.000Z',
        updatedAt: '2020-01-02T00:00:00.000Z',
      });
      expect(await db.collections.get('content-fixture')).toMatchObject({
        name: 'Synthetic collection',
        tags: ['tag-fixture'],
        contentSize: 2,
      });
      expect(await db.sources.get('source-fixture')).toMatchObject({
        type: 'remote',
        thumbnailBlobId: 'blob-fixture',
      });
      expect(await db.sourceContents.get('source-fixture')).toMatchObject({
        type: 'remote',
        manifest: { id: 'https://example.test/manifest' },
      });
      expect((await db.collectionContents.get('content-fixture'))?.content).toEqual([
        { id: 'b' },
        { id: 'a' },
      ]);
      expect(await db.workers.get('worker-fixture')).toMatchObject({
        status: WorkerStatus.COMPLETED_WITH_ERRORS,
        queue: [{ id: 1, status: TaskStatus.COMPLETED_WITH_ERRORS }],
      });
      expect(await db.itemMetadata.get(['canvas', 'label'])).toMatchObject({
        attribute: { value: 'value' },
      });
      expect(await db.projects.get('project-fixture')).toMatchObject({
        name: 'Synthetic project',
        createdAt: '2020-01-01T00:00:00.000Z',
      });
      const blobRow = await db
        .table<{ id: string; blob: NodeBlob }>('storedBlobs')
        .get('blob-fixture');
      expect(await blobRow?.blob.text()).toBe('synthetic binary\0payload');
      const file = await db.convertedFiles.get('file-fixture');
      expect(file).toMatchObject({ folderName: 'synthetic' });
      expect(await (file?.thumbnailBlob as unknown as NodeBlob).text()).toBe('synthetic thumbnail');
      const result = (await db.results.toArray())[0];
      expect(result).toMatchObject({ value: 'result-fixture' });
      if (version < 33) expect(result.id).toMatch(/^[a-f0-9-]{36}$/);
      else expect(result.id).toBe('result-fixture');
    },
  );

  it('replays a filtered v30 capture without internal store declarations', async () => {
    const doc = parse(v30);
    doc.data.tables = doc.data.tables.filter((table) => !internal.includes(table.name));
    doc.data.data = doc.data.data.filter((table) => !internal.includes(table.tableName));
    await repository.import(new Blob([JSON.stringify(doc)]), () => true);
    await inspectReplaySchema(30, false);
    await db.open();
    expectNoInternalStores();
    expect(await db.tags.get('tag-fixture')).toMatchObject({ label: 'Synthetic' });
    expect((await db.collectionContents.get('content-fixture'))?.content).toEqual([
      { id: 'b' },
      { id: 'a' },
    ]);
  });

  it.each([v30, v31])('removes unexpected stores at reopen after replay', async (text) => {
    const doc = parse(text);
    doc.data.tables.push({ name: 'unexpectedStore', schema: 'id', rowCount: 1 });
    doc.data.data.push({
      tableName: 'unexpectedStore',
      inbound: true,
      rows: [{ id: 'unexpected' }],
    });
    await repository.import(new Blob([JSON.stringify(doc)]), () => true);
    const probe = new Dexie('mezanno');
    await probe.open();
    expect(await probe.table('unexpectedStore').get('unexpected')).toBeDefined();
    probe.close();
    await db.open();
    expect(db.backendDB().objectStoreNames.contains('unexpectedStore')).toBe(false);
    expectNoInternalStores();
    expect(await db.tags.get('tag-fixture')).toMatchObject({ label: 'Synthetic' });
  });

  it('exports the current database without internal stores and restores every key and value', async () => {
    await repository.import(new Blob([v34], { type: 'application/json' }), () => true);
    const before = await snapshot();
    const backup = await repository.export(() => true);
    const doc = parse(await (backup as unknown as NodeBlob).text());
    expect(doc.data.databaseVersion).toBe(db.verno);
    for (const name of internal) {
      expect(doc.data.tables.map((table) => table.name)).not.toContain(name);
      expect(doc.data.data.map((table) => table.tableName)).not.toContain(name);
    }
    await db.tags.clear();
    await db.projects.clear();
    await db.table('storedBlobs').clear();
    await repository.import(backup, () => true);
    db.close();
    await db.open();
    expectNoInternalStores();
    expect(await snapshot()).toEqual(before);
  });

  it('rolls back clearing and inserted rows on a real in-place import failure', async () => {
    await db.table('projects').add({
      id: 'retained-project',
      name: 'Retained',
      createdAt: '2020-01-01T00:00:00.000Z',
      updatedAt: '2020-01-01T00:00:00.000Z',
    });
    const before = await snapshot();
    let rowsWritten = false;
    await expect(
      repository.import(new Blob([v34], { type: 'application/json' }), (progress) => {
        if (progress.completedRows > 0) {
          rowsWritten = true;
          throw new BaseError('injected import failure');
        }
        return true;
      }),
    ).rejects.toThrow('injected import failure');
    expect(rowsWritten).toBe(true);
    db.close();
    await db.open();
    expectNoInternalStores();
    expect(await snapshot()).toEqual(before);
  });

  it('rolls back a backup with an unknown nonempty store on the in-place path', async () => {
    const doc = parse(v34);
    doc.data.tables.push({ name: 'unexpectedStore', schema: 'id', rowCount: 1 });
    doc.data.data.push({
      tableName: 'unexpectedStore',
      inbound: true,
      rows: [{ id: 'unexpected' }],
    });
    const before = await snapshot();
    await expect(repository.import(new Blob([JSON.stringify(doc)]), () => true)).rejects.toThrow();
    db.close();
    await db.open();
    expect(await snapshot()).toEqual(before);
    expectNoInternalStores();
  });
});
