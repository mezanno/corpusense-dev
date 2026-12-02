import { flushPendingIdbTransactions } from '@/hooks/__tests__/harness';
import { BaseError } from '@/utils/BaseError';
import type Dexie from 'dexie';
import type { ExportProgress } from 'dexie-export-import';
import { importDB } from 'dexie-export-import';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  IN_PLACE_VERSIONS,
  IndexedDBDatabaseRepository,
  OBSERVABLE_STORES,
  REPLAY_VERSIONS,
  routeForVersion,
} from '../database';
import { db } from '../db';
import { createTestDb } from './testDb';

// Only `importDB` is replaced: `peakImportFile`, `importInto` and `exportDB` stay real,
// so the routing below is exercised against genuine export documents.
vi.mock('dexie-export-import', async (importOriginal) => ({
  ...(await importOriginal<typeof import('dexie-export-import')>()),
  importDB: vi.fn(),
}));

const importDBMock = vi.mocked(importDB);
const repository = new IndexedDBDatabaseRepository();

/**
 * Minimal but genuine `DexieExportJsonStructure` document: `peakImportFile` and
 * `importDB` read `data.databaseVersion` from it. (The `'{"dexie-export-import-version":4}'`
 * placeholder used by other test files is not a valid export.)
 */
function exportBlob(databaseVersion: number, tagIds: string[] = []): Blob {
  return new Blob(
    [
      JSON.stringify({
        formatName: 'dexie',
        formatVersion: 1,
        data: {
          databaseName: 'mezanno',
          databaseVersion,
          tables: [{ name: 'tags', schema: 'id', rowCount: tagIds.length }],
          data: [
            {
              tableName: 'tags',
              inbound: true,
              rows: tagIds.map((id) => ({ id, label: `Backup ${id}` })),
            },
          ],
        },
      }),
    ],
    { type: 'application/json' },
  );
}

function noProgress(_progress: ExportProgress): boolean {
  return true;
}

describe('IndexedDBDatabaseRepository import routing contract', () => {
  it('exports the versions decided in the recovery plan', () => {
    expect(REPLAY_VERSIONS).toEqual([30, 31]);
    expect(IN_PLACE_VERSIONS()).toEqual([32, 33, db.verno]);
  });

  it('routes each version family to its restoration path', () => {
    expect(routeForVersion(30)).toBe('replay');
    expect(routeForVersion(31)).toBe('replay');
    expect(routeForVersion(32)).toBe('in-place');
    expect(routeForVersion(33)).toBe('in-place');
    expect(routeForVersion(db.verno)).toBe('in-place');
    expect(routeForVersion(18)).toBe('rejected');
    expect(routeForVersion(29)).toBe('rejected');
    expect(routeForVersion(db.verno + 1)).toBe('rejected');
  });
});

describe('IndexedDBDatabaseRepository.import route dispatch', () => {
  beforeEach(async () => {
    await flushPendingIdbTransactions();
    await createTestDb();
    importDBMock.mockReset();
    importDBMock.mockResolvedValue(undefined as unknown as Dexie);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects an unsupported version with the contract message, leaving the database untouched', async () => {
    await db.tags.add({
      id: 'stale',
      label: 'Stale tag',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    const replaySpy = vi.spyOn(repository, 'importReplay').mockResolvedValue(undefined);
    const exportSpy = vi.spyOn(repository, 'export');

    const error = await repository
      .import(exportBlob(18), noProgress)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(BaseError);
    expect((error as Error).message).toBe(
      'Unsupported database backup version: 18 (récupérables : v30, v31 par rejeu ; v32+ in-place)',
    );
    expect(replaySpy).not.toHaveBeenCalled();
    expect(importDBMock).not.toHaveBeenCalled();
    expect(exportSpy).not.toHaveBeenCalled();
    expect(db.isOpen()).toBe(true);
    expect(await db.tags.get('stale')).toMatchObject({ label: 'Stale tag' });
  });

  it.each([30, 31])('routes a v%i backup to the replay path', async (version) => {
    const file = exportBlob(version);
    const replaySpy = vi.spyOn(repository, 'importReplay').mockResolvedValue(undefined);

    await repository.import(file, noProgress);

    expect(replaySpy).toHaveBeenCalledTimes(1);
    expect(replaySpy).toHaveBeenCalledWith(file, noProgress);
    // The in-place path stayed untouched: nothing destructive ran.
    expect(importDBMock).not.toHaveBeenCalled();
    expect(db.isOpen()).toBe(true);
  });

  it.each([32, 33, db.verno])(
    'routes a v%i backup to the untouched in-place path',
    async (version) => {
      const file = exportBlob(version, [`tag-v${version}`]);
      const replaySpy = vi.spyOn(repository, 'importReplay').mockResolvedValue(undefined);
      const exportSpy = vi.spyOn(repository, 'export');
      await db.tags.add({
        id: 'stale',
        label: 'Stale tag',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      });

      await repository.import(file, noProgress);

      expect(replaySpy).not.toHaveBeenCalled();
      expect(importDBMock).not.toHaveBeenCalled();
      expect(exportSpy).not.toHaveBeenCalled();
      expect(db.isOpen()).toBe(true);
      expect(await db.tags.toArray()).toMatchObject([
        { id: `tag-v${version}`, label: `Backup tag-v${version}` },
      ]);
    },
  );

  it('never triggers a safety export from the repository', async () => {
    const exportSpy = vi.spyOn(repository, 'export');
    const replaySpy = vi.spyOn(repository, 'importReplay').mockResolvedValue(undefined);
    await repository.import(exportBlob(30), noProgress);
    await repository.import(exportBlob(33), noProgress);
    expect(replaySpy).toHaveBeenCalledTimes(1);
    expect(exportSpy).not.toHaveBeenCalled();
  });
});

describe('IndexedDBDatabaseRepository.importReplay', () => {
  beforeEach(async () => {
    await flushPendingIdbTransactions();
    await createTestDb();
    importDBMock.mockReset();
    importDBMock.mockResolvedValue(undefined as unknown as Dexie);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('closes the singleton and deletes the database before importDB is called', async () => {
    let openWhenImportStarted = true;
    let databaseExistedWhenImportStarted = true;
    importDBMock.mockImplementation(async () => {
      openWhenImportStarted = db.isOpen();
      databaseExistedWhenImportStarted = (await indexedDB.databases()).some(
        (entry) => entry.name === 'mezanno',
      );
      return undefined as unknown as Dexie;
    });
    const file = exportBlob(31);

    await repository.importReplay(file, noProgress);

    expect(openWhenImportStarted).toBe(false);
    expect(databaseExistedWhenImportStarted).toBe(false);
    // Amended replay rule (D-015, round-trip test finding): the replay path must skip the
    // dexie-observable stores, whose file rows collide on `++rev` keys with the
    // rows the addon itself journals while importing.
    expect(importDBMock).toHaveBeenCalledWith(file, {
      progressCallback: noProgress,
      skipTables: OBSERVABLE_STORES,
    });
  });

  it('propagates an importDB failure raised after the delete, without reopening', async () => {
    importDBMock.mockRejectedValue(new BaseError('importDB failed'));

    await expect(repository.importReplay(exportBlob(30), noProgress)).rejects.toBeInstanceOf(
      BaseError,
    );

    expect(db.isOpen()).toBe(false);
  });

  it('replays for real: the database sits at the file version until the reopen migrates it', async () => {
    const actual =
      await vi.importActual<typeof import('dexie-export-import')>('dexie-export-import');
    importDBMock.mockImplementation((file, options) => actual.importDB(file, options));
    const current = db.verno;

    await repository.import(exportBlob(30, ['from-replay']), noProgress);

    expect(db.isOpen()).toBe(false);
    await db.open();
    // Reopening the singleton ran the real versionchange upgrade chain of `db.ts`.
    expect(db.verno).toBe(current);
    expect((await db.tags.toArray()).map((tag) => tag.id)).toEqual(['from-replay']);
  });
});
