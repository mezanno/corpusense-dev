import { BaseError } from '@/utils/BaseError';
import Dexie from 'dexie';
import {
  ExportProgress,
  exportDB,
  importDB,
  importInto,
  peakImportFile,
  type ImportOptions,
} from 'dexie-export-import';
import { db } from './db';
import {
  markMigration,
  normalizeHistoricalDates,
  normalizeStoredRecord,
  repairDeferredTimestamps,
  timestampedStores,
  type DeferredTimestampRepairReport,
} from './timestamps';

/** Backup schema versions restored by replaying the upgrade chain declared in `db.ts`. */
export const REPLAY_VERSIONS: number[] = [30, 31];

/** Backup schema versions imported in place into the currently open database. */
export const IN_PLACE_VERSIONS = (): number[] => [32, 33, 34, db.verno];

/**
 * Historical dexie-observable stores carry no application data. Old exports
 * can contain them even though the current database no longer declares them.
 * Both import paths skip their rows before looking up destination tables.
 */
export const OBSERVABLE_STORES: string[] = [
  '_changes',
  '_syncNodes',
  '_intercomm',
  '_uncommittedChanges',
];

/** Restoration path chosen for a backup, from the schema version the file carries. */
export type ImportRoute = 'in-place' | 'replay' | 'rejected';

export function routeForVersion(version: number): ImportRoute {
  if (IN_PLACE_VERSIONS().includes(version)) return 'in-place';
  if (REPLAY_VERSIONS.includes(version)) return 'replay';
  return 'rejected';
}

export class IndexedDBDatabaseRepository {
  export(progressCallback: (progress: ExportProgress) => boolean): Promise<Blob> {
    return exportDB(db, { progressCallback });
  }

  async import(file: Blob, progressCallback: (progress: ExportProgress) => boolean): Promise<void> {
    const metadata = await peakImportFile(file);
    const route = routeForVersion(metadata.data.databaseVersion);
    if (route === 'rejected') {
      throw new BaseError(
        `Unsupported database backup version: ${metadata.data.databaseVersion} (récupérables : v30, v31 par rejeu ; v32+ in-place)`,
      );
    }
    if (route === 'replay') {
      return this.importReplay(file, progressCallback);
    }
    const now = new Date().toISOString();
    await db.transaction('rw', db.tables, async (tx) => {
      markMigration(tx);
      // The library clears tables before its own transaction; the outer transaction
      // makes both clearing and insertion atomic, including asynchronous file reads.
      await Dexie.waitFor(
        importInto(db, file, {
          noTransaction: true,
          acceptVersionDiff: true,
          clearTablesBeforeImport: true,
          overwriteValues: true,
          skipTables: OBSERVABLE_STORES,
          progressCallback,
          filter: (table, value: unknown) => {
            if (
              timestampedStores.some((name) => name === table) &&
              typeof value === 'object' &&
              value !== null
            ) {
              normalizeStoredRecord(value as Record<string, unknown>, now);
              normalizeHistoricalDates(value as Record<string, unknown>, now);
            }
            return true;
          },
        }),
      );
    });
  }

  /**
   * Restores a backup by replay: the database is deleted and recreated at the
   * schema version the file carries, so the next page load runs the real
   * `versionchange` upgrade chain of `db.ts` through the current version. No reopening
   * happens here — the caller's reload reopens the singleton and migrates.
   * The singleton connection is closed before the delete, otherwise
   * `Dexie.delete` stays blocked by it. Reserved for `import()`; exported for
   * tests. If `importDB` fails after the delete, the database is gone or half
   * written and only the safety export downloaded before the import (see the
   * hook and `docs/runbook-recuperation-backup.md`) is a way out: the error is
   * propagated as is, without any attempt at recovery.
   *
   * `skipTables` excludes historical addon rows, not their schemas: importDB
   * creates every store declared by the file. The real upgrade on reopening
   * removes those empty stores along with any other unexpected stores.
   */
  async importReplay(
    file: Blob,
    progressCallback: (progress: ExportProgress) => boolean,
  ): Promise<void> {
    db.close();
    await Dexie.delete('mezanno');
    // `importDB` declares only StaticImportOptions, but relays the whole object
    // to `importInto`, which honors `skipTables` (verified installed
    // dexie-export-import 4.4.2: relay dist/dexie-export-import.js:3272, use
    // :3317). Typing it as ImportOptions bridges that gap without a cast.
    const options: ImportOptions = { progressCallback, skipTables: OBSERVABLE_STORES };
    await importDB(file, options);
  }

  clear(): Promise<void> {
    return Dexie.delete('mezanno');
  }

  /**
   * Completes the timestamp repair an upgrade transaction had to leave out:
   * rows carrying a blob or a file system handle cannot be rewritten during a
   * versionchange transaction, so they are normalized afterwards instead.
   */
  repairDeferredTimestamps(): Promise<DeferredTimestampRepairReport> {
    return repairDeferredTimestamps(db);
  }
}
