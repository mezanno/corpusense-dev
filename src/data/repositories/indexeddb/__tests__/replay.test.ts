import { TaskStatus, WorkerStatus } from '@/data/models/worker/worker';
import { isStoredIsoDateTime } from '@/data/utils/historicalDates';
import { flushPendingIdbTransactions } from '@/hooks/__tests__/harness';
import Dexie from 'dexie';
import type { ExportProgress } from 'dexie-export-import';
import { exportDB } from 'dexie-export-import';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IndexedDBDatabaseRepository } from '../database';
import { db } from '../db';
import { binaryPayloadStores, deferredTimestampStores } from '../timestamps';
import {
  legacyCollectionContents,
  legacyPlainRows,
  legacyTask,
  legacyWorkers,
  openLegacyDatabase,
  seedLegacyRows,
  SOURCE_VERSIONS,
  type ReplaySourceVersion,
} from './replaySeeds';
import { createTestDb } from './testDb';

/**
 * Lot C du plan `docs/plan-recuperation-backups-indexeddb.md` : preuve par le
 * test que le rejeu d'un backup v30/v31 (close du singleton → delete → `importDB`
 * → réouverture) exécute bien la chaîne de migrations de `db.ts` jusqu'à la
 * version courante, convertit données et timestamps, répare les lignes binaires
 * différées — et bloque à la version source quand une upgrade refuse une valeur.
 *
 * Ces tests manipulent la base `mezanno` réelle (sous fake-indexeddb) depuis
 * plusieurs instances Dexie ; ils vivent dans leur propre fichier et chaque test
 * nettoie (flush + close + delete + marqueurs localStorage) pour ne rien laisser
 * derrière lui.
 *
 * Ce fichier a fait tomber le rejeu dans le piège consigné à l'amendement de la
 * décision 5 du plan (finding d'origine, commit 841601d9) : tout backup authentique
 * porte les lignes `_changes` de dexie-observable, et l'addon — patch global sur
 * Dexie — journalise via son hook `creating` chaque ligne écrite par `importDB`
 * dans sa base temporaire, avec les révisions `++rev` 1..N. Quand la boucle
 * d'import atteint ensuite les lignes `_changes` du fichier (mêmes clés
 * explicites), tout collisionne en `BulkError: ConstraintError` et la base est
 * laissée vidée à la version source. C'est ce que prouve ce fichier, joués contre
 * le chemin de production complet (`repository.import` → `importReplay` avec
 * `skipTables`) : un backup v30/v31 authentique, produit par `exportDB` d'une
 * instance séparée, revient à sa version source après import, puis monte à la
 * version courante par les vraies upgrades de `db.ts` à la réouverture.
 */

const repository = new IndexedDBDatabaseRepository();

/**
 * Version cible de la chaîne : la plus haute block `db.version()` déclarée dans
 * `db.ts` (34 au moment du plan). `Dexie#verno` vaut le max des versions
 * déclarées dès le chargement du module, avant toute ouverture ; on ne durcit
 * donc pas un 34 magic-number dans les assertions.
 */
const CURRENT_VERSION = db.verno;

// Clé lue/écrite par `rememberDeferredStore` dans timestamps.ts (non exportée).
const DEFERRED_STORAGE_KEY = 'mezanno-timestamps-deferred-stores';

const noProgress = (_progress: ExportProgress): boolean => true;

function rowsById(rows: unknown[]): Record<string, Record<string, unknown>> {
  return Object.fromEntries(
    (rows as Record<string, unknown>[]).map((row) => [String(row.id), row]),
  );
}

function withinWindow(value: unknown, before: string, after: string): void {
  expect(isStoredIsoDateTime(value)).toBe(true);
  expect(typeof value === 'string' && value >= before && value <= after).toBe(true);
}

/**
 * Fabrique un backup authentique « venu de l'époque v30/v31 » : instance seed
 * séparée, lignes caractéristiques, `exportDB`, puis tout est effacé — comme
 * dans la vraie vie, le fichier vient d'ailleurs que la base courante.
 */
async function makeBackupBlob(
  version: ReplaySourceVersion,
  extra: { workers?: Record<string, unknown>[] } = {},
): Promise<Blob> {
  await flushPendingIdbTransactions();
  db.close();
  await Dexie.delete('mezanno');
  const legacy = await openLegacyDatabase(version);
  await seedLegacyRows(legacy, version, extra);
  const blob = await exportDB(legacy);
  legacy.close();
  await Dexie.delete('mezanno');
  return blob;
}

/** État « revenu tel quel » contrôlé entre `importDB` et le rejeu proprement dit. */
async function expectLegacyRowsUntouched(
  probe: Dexie,
  version: ReplaySourceVersion,
): Promise<void> {
  // La ligne témoin de la base écrasée a bien disparu avec elle.
  expect(await probe.table('tags').get('stale-current')).toBeUndefined();

  expect(rowsById(await probe.table('tags').toArray())).toEqual(
    rowsById(
      legacyPlainRows()
        .filter(({ store }) => store === 'tags')
        .map(({ row }) => row),
    ),
  );
  expect(rowsById(await probe.table('workers').toArray())).toEqual(rowsById(legacyWorkers()));
  expect(rowsById(await probe.table('collectionContents').toArray())).toEqual(
    rowsById(legacyCollectionContents(version)),
  );
  // Le projet porte encore sa Date native ; l'historique n'a pas d'id ; le
  // résultat porte encore sa clé numérique de l'ère auto-incrémentée ; les
  // lignes binaires sont revenues avec leur payload.
  expect(await probe.table('projects').get('project')).toMatchObject({
    id: 'project',
    createdAt: new Date('2020-02-01T00:00:00.000Z'),
    updatedAt: '2021-02-01T00:00:00.000Z',
  });
  expect(await probe.table('history').get('https://example.test')).toEqual({
    url: 'https://example.test',
  });
  const seededResult = legacyPlainRows().find(({ store }) => store === 'results')?.row;
  expect(seededResult).toBeDefined();
  expect(await probe.table('results').toArray()).toEqual([seededResult]);
  expect(await probe.table('typesList').toArray()).toEqual([{ label: 'type' }]);
  expect(await probe.table('itemMetadata').toArray()).toEqual([
    { id: 'canvas', attribute: { label: 'label', value: 'value' } },
  ]);
  expect(await probe.table('handles').get('handle-seed')).toEqual({
    id: 'handle-seed',
    name: 'handle',
    kind: 'file',
  });
  const file = await probe.table<Record<string, unknown>>('convertedFiles').get('file');
  expect(file).toMatchObject({ id: 'file', folderName: 'folder' });
  expect(file?.thumbnailBlob).toBeDefined();
  const blobRow = await probe.table<Record<string, unknown>>('storedBlobs').get('blob');
  expect(blobRow?.blob).toBeDefined();
}

describe('end-to-end replay of v30/v31 backups (lot C)', () => {
  beforeEach(async () => {
    localStorage.removeItem(DEFERRED_STORAGE_KEY);
    await flushPendingIdbTransactions();
    await createTestDb();
  });

  afterEach(async () => {
    // Le rejeu ouvre plusieurs connexions ; la course dexie-observable
    // (`deleteOldChanges`) est vidée avant close+delete, comme dans
    // `database.import.test.ts` (lot A).
    await flushPendingIdbTransactions();
    db.close();
    await Dexie.delete('mezanno');
    localStorage.removeItem(DEFERRED_STORAGE_KEY);
  });

  it('tracks the current schema version through db.verno, not a hardcoded 34', () => {
    expect(CURRENT_VERSION).toBeGreaterThan(Math.max(...SOURCE_VERSIONS));
  });

  it.each(SOURCE_VERSIONS)(
    'replays a v%i backup through the real upgrade chain of db.ts',
    async (version) => {
      const backup = await makeBackupBlob(version);

      // La base « courante » de l'utilisateur, avec une ligne témoin que le
      // rejeu doit effacer (chemin destructif assumé, protégé côté hook — lot B).
      await createTestDb();
      await db.tags.add({
        id: 'stale-current',
        label: 'Base en place',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      });
      expect(db.verno).toBe(CURRENT_VERSION);

      await flushPendingIdbTransactions();
      await repository.import(backup, noProgress);

      // Tâche 1, étape « importDB » : le repository a clos le singleton, tout a
      // été supprimé puis recréé À LA VERSION DU FICHIER, sans aucune upgrade.
      expect(db.isOpen()).toBe(false);
      const probe = await openLegacyDatabase(version);
      expect(probe.verno).toBe(version);
      await expectLegacyRowsUntouched(probe, version);
      probe.close();

      // Étape « reload » : la réouverture de l'instance applicative déclenche
      // le vrai `versionchange` et la chaîne d'upgrades 30→31→32→33→34 (ou
      // 31→32→33→34) de db.ts.
      const before = new Date().toISOString();
      await db.open();
      const after = new Date().toISOString();
      expect(db.verno).toBe(CURRENT_VERSION);

      // v31 : `content` trié sur `position`, puis le champ est retiré.
      const messy = await db.collectionContents.get('content-messy');
      expect(messy?.content).toEqual([{ id: 'b' }, { id: 'c' }, { id: 'a' }]);
      const undatedContent = await db.collectionContents.get('content-undated');
      expect(undatedContent?.content).toEqual([{ id: 'y' }, { id: 'x' }]);
      expect(await db.collectionContents.get('content-empty')).toMatchObject({ content: [] });
      for (const row of [messy, undatedContent]) {
        expect(row?.content.every((element) => !('position' in element))).toBe(true);
      }

      // v32 : statuts legacy convertis, conformes à docs/statuts.md et à la
      // dérivation workerStatusOf.
      const workers = rowsById(await db.workers.toArray());
      expect(Object.keys(workers).sort()).toEqual(
        legacyWorkers()
          .map((worker) => worker.id)
          .sort(),
      );
      expect(workers['worker-error']).toMatchObject({
        status: WorkerStatus.COMPLETED_WITH_ERRORS, // 'error' → branche dédiée
        queue: [
          legacyTask(1, TaskStatus.COMPLETED),
          legacyTask(2, TaskStatus.COMPLETED_WITH_ERRORS),
        ],
      });
      expect(workers['worker-waiting-queue']).toMatchObject({
        status: WorkerStatus.INPROGRESS, // file non terminale sans erreur
        queue: [legacyTask(3, TaskStatus.WAITING), legacyTask(4, TaskStatus.COMPLETED)],
      });
      expect(workers['worker-posting-empty']).toMatchObject({
        status: WorkerStatus.INPROGRESS, // 'posting' sans file → inprogress
        queue: [],
      });
      expect(workers['worker-posted-empty']).toMatchObject({
        status: WorkerStatus.INPROGRESS,
        queue: [],
      });
      expect(workers['worker-unfinished']).toMatchObject({
        status: WorkerStatus.UNFINISHED, // statut conforme conservé, file convertie
        queue: [legacyTask(5, TaskStatus.COMPLETED_WITH_ERRORS)],
      });
      for (const worker of Object.values(workers)) {
        expect(worker).toMatchObject({
          createdAt: '2020-01-01T00:00:00.000Z',
          updatedAt: '2020-01-02T00:00:00.000Z',
        });
      }

      // v33/v34 : ids et dates complétés, valeurs valides conservées, clé
      // numérique legacy de `results` remplacée par un uuid, Date native ISO.
      expect(await db.tags.count()).toBe(3);
      expect(await db.tags.get('stale-current')).toBeUndefined();
      expect(await db.tags.get('existing')).toEqual({
        id: 'existing',
        label: 'Existing',
        createdAt: '2020-01-01T00:00:00.000Z',
        updatedAt: '2021-01-01T00:00:00.000Z',
      });
      const missing = await db.tags.get('missing');
      expect(missing).toMatchObject({ id: 'missing', label: 'Missing' });
      withinWindow(missing?.createdAt, before, after);
      expect(missing?.updatedAt).toBe(missing?.createdAt);
      const notIso = await db.tags.get('not-iso');
      withinWindow(notIso?.createdAt, before, after);
      withinWindow(notIso?.updatedAt, before, after);
      const project = await db.projects.get('project');
      expect(project).toMatchObject({
        createdAt: '2020-02-01T00:00:00.000Z',
        updatedAt: '2021-02-01T00:00:00.000Z',
      });
      const historyRow = await db.history.get('https://example.test');
      expect(historyRow?.id).toMatch(/^[a-f0-9-]{36}$/);
      withinWindow(historyRow?.createdAt, before, after);
      withinWindow(historyRow?.updatedAt, before, after);
      const results = await db.results.toArray();
      expect(results).toHaveLength(1);
      expect(results[0].id).toMatch(/^[a-f0-9-]{36}$/);
      expect(results[0].value).toBe('result-42');
      expect(await db.table<Record<string, unknown>>('results').get(42)).toBeUndefined();
      const types = await db.table<Record<string, unknown>>('typesList').toArray();
      expect(types).toHaveLength(1);
      expect(types[0].id).toMatch(/^[a-f0-9-]{36}$/);
      expect(types[0].label).toBe('type');
      withinWindow(types[0].createdAt, before, after);
      withinWindow(types[0].updatedAt, before, after);
      const metadata = await db.itemMetadata.get(['canvas', 'label']);
      expect(metadata).toMatchObject({
        id: 'canvas',
        attribute: { label: 'label', value: 'value' },
      });
      withinWindow(metadata?.createdAt, before, after);
      withinWindow(metadata?.updatedAt, before, after);
      withinWindow(undatedContent?.createdAt, before, after);

      // Lignes binaires : volontairement écartées de la transaction d'upgrade
      // (règle de store de timestamps.ts) et mémorisées en différé.
      expect(await db.handles.get('handle-seed')).toMatchObject({ name: 'handle', kind: 'file' });
      expect((await db.handles.get('handle-seed'))?.createdAt).toBeUndefined();
      const seededFile = await db.convertedFiles.get('file');
      expect((await db.convertedFiles.get('file'))?.createdAt).toBeUndefined();
      const seededBlob = (await db.table<Record<string, unknown>>('storedBlobs').toArray())[0];
      expect(seededBlob?.createdAt).toBeUndefined();
      expect(deferredTimestampStores()).toEqual({
        convertedFiles: 1,
        handles: 1,
        storedBlobs: 1,
      });

      // Réparation différée au « démarrage » (cf. state/sagas) : les trois
      // stores binaires sont complétés après coup, sans toucher au payload.
      const repairBefore = new Date().toISOString();
      expect(await repository.repairDeferredTimestamps()).toEqual({
        stores: binaryPayloadStores.length,
        repaired: binaryPayloadStores.length,
        failed: 0,
      });
      const repairedAfter = new Date().toISOString();
      const handle = await db.handles.get('handle-seed');
      expect(handle).toMatchObject({ name: 'handle', kind: 'file' });
      withinWindow(handle?.createdAt, repairBefore, repairedAfter);
      expect(handle?.updatedAt).toBe(handle?.createdAt);
      const file = await db.convertedFiles.get('file');
      expect(file?.folderName).toBe('folder');
      expect(file?.thumbnailBlob).toBeDefined();
      withinWindow(file?.createdAt, repairBefore, repairedAfter);
      const blobRow = (await db.table<Record<string, unknown>>('storedBlobs').toArray())[0];
      expect(blobRow?.blob).toBeDefined();
      withinWindow(blobRow?.createdAt, repairBefore, repairedAfter);
      expect(deferredTimestampStores()).toEqual({});
      expect(await repository.repairDeferredTimestamps()).toEqual({
        stores: 0,
        repaired: 0,
        failed: 0,
      });
      // Rien d'autre n'a bougé depuis l'upgrade.
      expect(seededFile?.folderName).toBe('folder');
      expect(await db.tags.count()).toBe(3);
    },
  );

  it('stays blocked at the source version when the v32 upgrade meets an unknown worker status', async () => {
    const brokenWorker = {
      id: 'worker-broken',
      name: 'worker-broken',
      scope: { collectionId: 'c1' },
      params: {},
      scopeKey: 'c1',
      status: 'exploded', // jamais persistable : le bloc v32 de db.ts doit lever
      estimatedDuration: 0,
      createdAt: '2020-01-01T00:00:00.000Z',
      updatedAt: '2020-01-02T00:00:00.000Z',
      queue: [],
    };
    const backup = await makeBackupBlob(30, { workers: [brokenWorker] });
    await createTestDb();
    await flushPendingIdbTransactions();

    await repository.import(backup, noProgress);
    expect(db.isOpen()).toBe(false);

    // Le rejeu échoue AU RELOAD : l'upgrade v32 lève et le `versionchange`
    // avorte, comme dans `timestamps.test.ts` (« rolls back the v34 migration »)
    // — fake-indexeddb abortit la transaction de montée et laisse la base à la
    // version précédente, conformément au comportement navigateur.
    await expect(db.open()).rejects.toThrow(
      'Unknown persisted worker status during migration: exploded',
    );
    expect(db.isOpen()).toBe(false);

    // La base reste bloquée À SA VERSION SOURCE, données revenues telles que
    // parties : c'est l'état que le runbook (lot D) documente — delete via
    // devtools puis réimport du safety-export.
    const probe = await openLegacyDatabase(30);
    expect(probe.verno).toBe(30);
    const workers = rowsById(await probe.table('workers').toArray());
    expect(workers['worker-broken']).toMatchObject({ status: 'exploded' });
    // Conversion avortée aussi pour les ouvriers valides (transaction unique).
    expect(workers['worker-error']).toMatchObject({ status: 'error' });
    expect(await probe.table('tags').get('existing')).toMatchObject({ label: 'Existing' });
    probe.close();

    // Deuxième tentative de recharge : le blocage est persistant, pas transitoire.
    await expect(db.open()).rejects.toThrow(
      'Unknown persisted worker status during migration: exploded',
    );
    db.close();
  });
});
