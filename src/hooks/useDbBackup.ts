import { routeForVersion, type ImportRoute } from '@/data/repositories/indexeddb/database';
import { getDatabaseRepository } from '@/data/repositories/indexeddb/dbFactory';
import { useAppDispatch } from '@/hooks/hooks';
import { pushError, pushInfo } from '@/state/reducers/events';
import { peakImportFile } from 'dexie-export-import';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

// Matches both ExportProgress and ImportProgress from dexie-export-import (same shape)
interface DbOperationProgress {
  totalTables: number;
  completedTables: number;
  totalRows: number | undefined;
  completedRows: number;
  done: boolean;
}

/**
 * Browser download trigger, shared by the export button and the safety export
 * that precedes every import (same `corpusense-backup-<date>.json` name).
 */
function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function backupFileName(): string {
  return `corpusense-backup-${new Date().toISOString().slice(0, 10)}.json`;
}

const useDbBackup = () => {
  const { t } = useTranslation();
  const appDispatch = useAppDispatch();
  const databaseRepository = useMemo(() => getDatabaseRepository(), []);
  const importInputRef = useRef<HTMLInputElement>(null);
  const [exportProgress, setExportProgress] = useState<DbOperationProgress | null>(null);
  const [importProgress, setImportProgress] = useState<DbOperationProgress | null>(null);

  const isBusy = exportProgress !== null || importProgress !== null;

  const exportDatabase = async () => {
    try {
      const blob = await databaseRepository.export((progress: DbOperationProgress) => {
        setExportProgress(progress);
        return true;
      });
      downloadBlob(blob, backupFileName());
      appDispatch(pushInfo(t('toast_export_success')));
    } catch (error) {
      console.error('IndexedDB export failed:', error);
      appDispatch(pushError(t('toast_export_error')));
    } finally {
      setExportProgress(null);
    }
  };

  const importDatabase = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      // Route the file exactly like `databaseRepository.import` will, from the
      // schema version its header carries (`REPLAY_VERSIONS`/`IN_PLACE_VERSIONS`
      // contract of D-015). `peakImportFile` only reads the metadata header in
      // 5 KB chunks, never the rows, so this is not a costly double read of the
      // backup (the repository peeks again, cheaply, before dispatching).
      // `'unknown'` is not a route: it marks the absence of a verdict — a
      // header the peek could not read, or that carries no numeric version
      // (`peakImportFile` resolves partial parses silently, e.g. `{}` for a
      // non-JSON file). Only a numeric version run through `routeForVersion`
      // yields a verdict the repository is guaranteed to agree with.
      let route: ImportRoute | 'unknown' = 'unknown';
      try {
        const metadata = await peakImportFile(file);
        const version = metadata.data?.databaseVersion;
        if (typeof version === 'number') {
          route = routeForVersion(version);
        }
      } catch (error) {
        // Header unreadable: the repository re-peeks the same file and may well
        // route the import onto a destructive path, so no verdict here.
        console.error('Unreadable backup header:', error);
      }
      // Safety export BEFORE any overwrite: it protects both destructive paths
      // (v32+ in-place with `clearTablesBeforeImport`, v30/v31 replay with
      // delete + importDB). If it fails, the import is aborted — never
      // overwrite without a net. Skipped only on a *confirmed* rejection
      // (version read from the header, outside the supported lists): the
      // repository throws before touching the database, so there is nothing
      // to protect. An unreadable header still exports first.
      if (route !== 'rejected') {
        let safetyBlob: Blob;
        try {
          safetyBlob = await databaseRepository.export((progress: DbOperationProgress) => {
            setExportProgress(progress);
            return true;
          });
        } catch (error) {
          console.error('IndexedDB safety export failed:', error);
          appDispatch(pushError(t('toast_export_error')));
          return;
        } finally {
          setExportProgress(null);
        }
        downloadBlob(safetyBlob, backupFileName());
        appDispatch(pushInfo(t('toast_safety_export_before_import')));
      }
      try {
        await databaseRepository.import(file, (progress: DbOperationProgress) => {
          setImportProgress(progress);
          return true;
        });
      } catch (error) {
        console.error('IndexedDB import failed:', error);
        appDispatch(
          pushError(
            // On the replay path, a failure can surface after the database was
            // deleted: point at the safety export just downloaded and at the
            // recovery runbook (docs/runbook-recuperation-backup.md).
            route === 'replay' ? t('toast_import_data_loss') : t('toast_import_error'),
          ),
        );
        return;
      }
      if (route === 'replay') {
        // The replay itself runs at next startup: this reload is what triggers
        // the versionchange upgrade chain of db.ts (repository contract, D-015).
        appDispatch(pushInfo(t('toast_import_replay_started')));
      }
      appDispatch(pushInfo(t('toast_import_success')));
      window.location.reload();
    } finally {
      setImportProgress(null);
      if (importInputRef.current) importInputRef.current.value = '';
    }
  };

  const triggerImportPicker = () => {
    importInputRef.current?.click();
  };

  return {
    exportDatabase,
    importDatabase,
    triggerImportPicker,
    importInputRef,
    isBusy,
    exportProgress,
    importProgress,
  };
};

export default useDbBackup;
