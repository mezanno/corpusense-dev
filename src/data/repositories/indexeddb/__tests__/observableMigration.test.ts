import { flushPendingIdbTransactions } from '@/hooks/__tests__/harness';
import { BaseError } from '@/utils/BaseError';
import Dexie from 'dexie';
import { importDB } from 'dexie-export-import';
import { Blob as NodeBlob } from 'node:buffer';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db';
import v30 from './fixtures/observable/v30.json?raw';
import v31 from './fixtures/observable/v31.json?raw';
import v34WithoutInternal from './fixtures/observable/v34-without-internal.json?raw';
import v34 from './fixtures/observable/v34.json?raw';

const internal = ['_changes', '_syncNodes', '_intercomm', '_uncommittedChanges'];
const marker = 'mezanno-timestamps-deferred-stores';

async function normalize(value: unknown): Promise<unknown> {
  if (value instanceof NodeBlob)
    return { type: value.type, bytes: Array.from(new Uint8Array(await value.arrayBuffer())) };
  if (value instanceof Date) return { date: value.toISOString() };
  if (Array.isArray(value)) return Promise.all(value.map(normalize));
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      await Promise.all(
        Object.entries(value).map(async ([key, item]) => [key, await normalize(item)]),
      ),
    );
  }
  return value;
}

async function snapshot(database: Dexie) {
  const tables = database.tables.filter((table) => !internal.includes(table.name));
  return Object.fromEntries(
    await Promise.all(
      tables.map(async (table) => [
        table.name,
        {
          keys: await table.toCollection().primaryKeys(),
          rows: await normalize(await table.toArray()),
        },
      ]),
    ),
  ) as Record<string, unknown>;
}

async function seed(text: string) {
  const legacy = await importDB(new Blob([text], { type: 'application/json' }));
  return legacy;
}

describe('removal of observable stores during startup', () => {
  const blobDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'Blob');
  const readerDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'FileReader');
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
    await flushPendingIdbTransactions();
    db.close();
    await Dexie.delete('mezanno');
    localStorage.removeItem(marker);
  });
  afterEach(async () => {
    await flushPendingIdbTransactions();
    db.close();
    await Dexie.delete('mezanno');
    localStorage.removeItem(marker);
  });

  it.each([
    ['with internal stores', v34],
    ['without internal stores', v34WithoutInternal],
  ])(
    'upgrades a v34 database %s without changing any application keys or values',
    async (_description, text) => {
      const legacy = await seed(text);
      if (text === v34) {
        expect(await legacy.table('_changes').count()).toBeGreaterThan(0);
        expect(await legacy.table('_syncNodes').count()).toBeGreaterThan(0);
      }
      const before = await snapshot(legacy);
      legacy.close();
      await db.open();
      expect(db.verno).toBe(35);
      expect(
        Array.from(db.backendDB().objectStoreNames).filter((name) => internal.includes(name)),
      ).toEqual([]);
      expect(await snapshot(db)).toEqual(before);
      db.close();
      await db.open();
      expect(await snapshot(db)).toEqual(before);
      await db.tags.add({
        id: 'new-tag',
        label: 'New',
        createdAt: '2020-01-01T00:00:00.000Z',
        updatedAt: '2020-01-01T00:00:00.000Z',
      });
      expect(
        Array.from(db.backendDB().objectStoreNames).filter((name) => internal.includes(name)),
      ).toEqual([]);
    },
  );

  it('creates a new database without internal stores and does not journal writes', async () => {
    await db.open();
    expect(db.verno).toBe(35);
    expect(db.backendDB().objectStoreNames.contains('typesList')).toBe(true);
    await db.tags.add({
      id: 'new-tag',
      label: 'New',
      createdAt: '2020-01-01T00:00:00.000Z',
      updatedAt: '2020-01-01T00:00:00.000Z',
    });
    db.close();
    await db.open();
    expect(await db.tags.get('new-tag')).toBeDefined();
    expect(
      Array.from(db.backendDB().objectStoreNames).filter((name) => internal.includes(name)),
    ).toEqual([]);
  });

  it.each([
    [30, v30],
    [31, v31],
    [34, v34],
  ] as const)(
    'deletes an unexpected store while upgrading a v%i database',
    async (version, text) => {
      const doc = JSON.parse(text) as {
        data: {
          tables: { name: string; schema: string; rowCount: number }[];
          data: { tableName: string; inbound: boolean; rows: unknown[] }[];
        };
      };
      doc.data.tables.push({ name: 'unexpectedStore', schema: 'id', rowCount: 1 });
      doc.data.data.push({
        tableName: 'unexpectedStore',
        inbound: true,
        rows: [{ id: 'key', value: 'keep-me' }],
      });
      const legacy = await seed(JSON.stringify(doc));
      expect(await legacy.table('unexpectedStore').get('key')).toEqual({
        id: 'key',
        value: 'keep-me',
      });
      expect(legacy.verno).toBe(version);
      legacy.close();
      await db.open();
      expect(db.backendDB().objectStoreNames.contains('unexpectedStore')).toBe(false);
      expect(await db.tags.get('tag-fixture')).toMatchObject({ label: 'Synthetic' });
    },
  );

  it('lets an ordinary Dexie connection close on versionchange so the upgrade can proceed', async () => {
    const legacy = await seed(v34);
    expect(legacy.isOpen()).toBe(true);
    await db.open();
    expect(legacy.isOpen()).toBe(false);
    expect(db.backendDB().version).toBe(350);
  });

  it('remains blocked while a non-cooperating older connection is open', async () => {
    const legacy = await seed(v34);
    legacy.close();
    const oldConnection = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('mezanno');
      request.onerror = () =>
        reject(request.error ?? new BaseError('Unable to open the old connection'));
      request.onsuccess = () => resolve(request.result);
    });
    let versionchange = false;
    oldConnection.onversionchange = () => {
      versionchange = true;
    };
    let opened = false;
    const blocked = new Promise<void>((resolve) => db.on('blocked', () => resolve()));
    const opening = db.open().then(() => {
      opened = true;
    });
    try {
      await blocked;
      expect(versionchange).toBe(true);
      expect(opened).toBe(false);
    } finally {
      oldConnection.close();
    }
    await opening;
    expect(db.backendDB().version).toBe(350);
  });

  it.each([
    [30, v30],
    [31, v31],
  ] as const)(
    'upgrades an authentic v%i database with internal stores through the historical chain',
    async (_version, text) => {
      const legacy = await seed(text);
      expect(await legacy.table('_changes').count()).toBeGreaterThan(0);
      legacy.close();
      await db.open();
      expect(
        Array.from(db.backendDB().objectStoreNames).filter((name) => internal.includes(name)),
      ).toEqual([]);
      expect(await db.tags.get('tag-fixture')).toMatchObject({
        label: 'Synthetic',
        createdAt: '2020-01-01T00:00:00.000Z',
      });
      expect((await db.collectionContents.get('content-fixture'))?.content).toEqual([
        { id: 'b' },
        { id: 'a' },
      ]);
      expect(await db.itemMetadata.get(['canvas', 'label'])).toBeDefined();
      const row = await db.table<{ id: string; blob: NodeBlob }>('storedBlobs').get('blob-fixture');
      expect(await row?.blob.text()).toBe('synthetic binary\0payload');
    },
  );
});
