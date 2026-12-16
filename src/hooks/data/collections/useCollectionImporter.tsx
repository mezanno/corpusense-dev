/**
 * Issue #4 (docs/plan-issue-4.md §5) — import des archives de collections.
 *
 * - v0 (`formatVersion` absent) : chemin historique strict — validation courant
 *   puis legacy, écritures entité par entité telles que caractérisées par les
 *   lots 1–2. Seule exception (§5.2) : une archive v0 contenant une source
 *   locale est un échec explicite PAR SOURCE, nommant le dossier d'origine
 *   attendu ; la collection n'est pas écrite (pas de semi-état).
 * - v1 : pipeline binaire/JSON (§5.1), validation de présence et assainissement
 *   des chemins AVANT écriture (§5.5), un picker `readwrite` par collection
 *   contenant des fichiers à écrire (§5.3), écrasement systématique avec rapport
 *   des fichiers modifiés (§5.4), réutilisation sans réécriture sur collision
 *   d'id de source, tout-ou-rien côté base, et bilan honnête (§5.6) : le statut
 *   final n'est jamais `done` après un échec de la voie v1 ou v0-locale.
 */
import {
  CollectionSchema,
  ExportedCollection,
  ExportedCollectionSchema,
  LegacyExportedCollection,
  LegacyExportedCollectionSchema,
} from '@/data/models/collection/collection';
import {
  Source,
  SourceWithContent,
  SourceWithContentAndThumbnail,
} from '@/data/models/source/source';
import {
  getAnnotationRepository,
  getCollectionRepository,
  getModelRepository,
  getResultRepository,
  getSourceRepository,
  getTagRepository,
  getWorkerRepository,
  inImportTransaction,
} from '@/data/repositories/indexeddb/dbFactory';
import {
  collectReferencedLocalFiles,
  sanitizeArchiveSegment,
  zipEntryKey,
} from '@/data/utils/collectionArchive';
import { normalizeImportedCollection } from '@/data/utils/historicalDates';
import { useAppDispatch } from '@/hooks/hooks';
import { ProgressLoggerSetters } from '@/hooks/ui/useLogger';
import { useFSHandleStore } from '@/state/zustand/useFSHandleStore';
import { BaseError } from '@/utils/BaseError';
import { FunctionResult } from '@/utils/functionResult';
import { getErrorMessage } from '@/utils/utils';
import { Cozy } from 'cozy-iiif';
import { default as JSZip } from 'jszip';
import { uniq } from 'lodash';
import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import useSources from '../sources/useSources';

/** Issue #4 plan §3 : seule version majeure comprise par l'import (absent = v0). */
const IMPORTABLE_FORMAT_VERSION = 1;

/**
 * Entrée binaire de l'archive (plan §5.1) : tout ce qui vit sous le préfixe
 * contractuel `sources/` (y compris les `.json` embarqués), plus tout ce qui
 * n'est pas un JSON de collection. Seules les entrées JSON hors `sources/` sont
 * candidates à l'import d'une collection.
 */
const isBinaryEntry = (name: string): boolean =>
  name.startsWith('sources/') || !name.endsWith('.json');

/** Fichier à poser sur le disque pour une source locale v1. */
interface LocalRestoreEntry {
  /** Nom de fichier assaini, relatif au sous-dossier. */
  name: string;
  /** Clé d'entrée dans la carte chemin → octets de l'archive. */
  zipKey: string;
}

/** Source locale v1 à restaurer : dossier assaini, entrées validées, poignée posée au disque. */
interface LocalRestoreJob {
  source: ExportedCollection['sources'][number];
  folder: string;
  entries: LocalRestoreEntry[];
  directoryHandle?: FileSystemDirectoryHandle;
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
};

/** Octets du fichier déjà présent dans le sous-dossier, `undefined` s'il n'existe pas. */
const readExistingBytes = async (
  dir: FileSystemDirectoryHandle,
  name: string,
): Promise<Uint8Array | undefined> => {
  try {
    const fileHandle = await dir.getFileHandle(name);
    const file = await fileHandle.getFile();
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    return undefined;
  }
};

/** Écriture unique contractuelle : `create: true` puis `createWritable` (plan §5.3–5.4). */
const writeLocalEntry = async (
  dir: FileSystemDirectoryHandle,
  name: string,
  bytes: Uint8Array,
): Promise<void> => {
  const fileHandle = await dir.getFileHandle(name, { create: true });
  const writable = await fileHandle.createWritable();
  // Copie explicite : `async('uint8array')` rend un tampon typé « ArrayBufferLike »,
  // et `FileSystemWritableFileStream.write` n'accepte qu'une vue sur `ArrayBuffer`.
  await writable.write(new Uint8Array(bytes));
  await writable.close();
};

/** Contrôle de cohérence d'une collision d'id de source (plan §5.4). */
const isConsistentSource = (
  existing: Source,
  imported: { name: string; type: Source['type']; pageCount: number },
): boolean =>
  existing.name === imported.name &&
  existing.type === imported.type &&
  existing.pageCount === imported.pageCount;

/**
 * Sources locales d'un JSON v0 BRUT (avant validation : la forme persistée d'une
 * source locale ne passe jamais le schéma depuis un JSON, poignée sérialisée
 * `{}` obligée — d'où la détection hors schéma, plan §5.2).
 */
const rawV0LocalSources = (json: unknown): Array<{ sourceId: string; folder: string }> => {
  if (typeof json !== 'object' || json === null) {
    return [];
  }
  const raw = json as { formatVersion?: unknown; sources?: unknown };
  if (raw.formatVersion !== undefined) {
    return [];
  }
  if (!Array.isArray(raw.sources)) {
    return [];
  }
  return raw.sources
    .filter(
      (source) =>
        typeof source === 'object' &&
        source !== null &&
        (source as { content?: { type?: unknown } }).content?.type === 'local',
    )
    .map((source) => {
      const typed = source as {
        id?: unknown;
        content?: { localFile?: { folderName?: unknown } };
      };
      return {
        sourceId: asText(typed.id),
        folder: asText(typed.content?.localFile?.folderName),
      };
    });
};

/** Rendu texte sûr d'un champ d'archive inconnue (jamais `[object Object]`). */
const asText = (value: unknown): string =>
  typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';

export const useCollectionImporter = (setters: ProgressLoggerSetters) => {
  const { t } = useTranslation();
  const appDispatch = useAppDispatch();
  const { setStatus, setProgress, addLog } = setters;
  const { fetchManifest, addManifestToLibrary } = useSources();

  const collectionRepository = useMemo(() => getCollectionRepository(), []);

  const convertLegacyCollection = useCallback(
    async (legacyCollection: LegacyExportedCollection): Promise<ExportedCollection> => {
      const { collection, annotations, model, workers, results, tags } = legacyCollection;
      /*
      To convert a legacy collection to the new format, we need to map the legacy collection elements to the new collection elements.
      A legacy collection element has no sourceId, so we need to create a sourceId for each element based on the manifestId
      */
      //step 1 : fetch all the manifests for the legacy collection elements and create a new sourceId for each manifestId
      const manifestIds = uniq(collection.content.map((item) => item.manifestId)).filter(
        (id) => id !== undefined,
      );
      const manifestMap = new Map<string, string>();
      //load all the manifests in parallel
      const manifests = await Promise.all(
        manifestIds.map(async (id) => {
          const loadedManifestResult = await fetchManifest(id);

          if (!loadedManifestResult.ok) {
            throw loadedManifestResult.error;
          }
          return { id, loadedManifest: loadedManifestResult.value };
        }),
      );
      const sources: SourceWithContent[] = [];
      //then add the manifests to the library and create a new sourceId for each manifestId
      for (const { id, loadedManifest } of manifests) {
        addLog(t('log_fetched_manifest', { id }));

        const parsed = Cozy.parse(loadedManifest);
        if (parsed?.type !== 'manifest') {
          addLog(t('error_manifest_not_valid_iiif', { id }), 'error');
          throw new Error(`Manifest ${id} is not a valid IIIF manifest`);
        }

        const name =
          parsed.resource.getSummary() ??
          t('manifest_untitled', { date: new Date().toLocaleString() });

        const newSourceResult = await addManifestToLibrary(loadedManifest, name);
        FunctionResult.match(newSourceResult, {
          ok: (newSource) => {
            addLog(t('log_manifest_added_to_library', { id, sourceId: newSource.id }), 'success');
            manifestMap.set(id, newSource.id);
            sources.push(newSource);
          },
          err: (error) => {
            addLog(
              t('error_adding_manifest_to_library', { id, error: getErrorMessage(error) }),
              'error',
            );
            throw new Error(`Manifest ${id} could not be added to library`);
          },
        });
      }

      //step 2 : update the collection content with the new sourceIds
      const updatedCollection = {
        ...collection,
        content: collection.content.map((item) => ({
          ...item,
          sourceId:
            item.manifestId !== undefined
              ? (manifestMap.get(item.manifestId) ?? undefined)
              : undefined,
        })),
      };

      //step 3 : validate the updated collection with the new schema
      const parseResult = CollectionSchema.safeParse(updatedCollection);
      if (!parseResult.success) {
        addLog(t('error_manifest_conversion'), 'error');
        throw new Error(`Manifest conversion error`);
      } else {
        return {
          collection: parseResult.data,
          sources: [], //TODO: we could return the sources here, but we don't need them for now, so we can leave it empty
          annotations,
          model,
          workers,
          results,
          tags,
        };
      }
    },
    [],
  );

  const parseImportedCollection = useCallback(
    async (json: unknown, now: string): Promise<ExportedCollection> => {
      const normalized = normalizeImportedCollection(json, now);
      const parsed = ExportedCollectionSchema.safeParse(normalized);
      if (parsed.success) {
        return parsed.data;
      }

      const legacy = LegacyExportedCollectionSchema.safeParse(normalized);
      if (legacy.success) {
        addLog(t('log_legacy_collection_detected'), 'warning');
        return convertLegacyCollection(legacy.data);
      }

      throw parsed.error;
    },
    [],
  );

  /**
   * Import d'une collection au format v1 (plan §5.1–5.6). Ne lance AUCUNE
   * écriture disque ou base avant d'avoir validé la présence de chaque entrée
   * de `files[]` dans l'archive et l'assainissement de tous les chemins ; tout
   * échec ultérieur est déclaré par collection et/ou par source, la phase base
   * étant tout-ou-rien (§5.5).
   */
  const importV1Collection = useCallback(
    async (
      filename: string,
      exported: ExportedCollection,
      binaries: Map<string, JSZip.JSZipObject>,
    ): Promise<'success' | 'failed'> => {
      const { collection, sources, annotations, model, workers, results, tags } = exported;

      // Comme en v0 : re-fetch des manifestes distants référencés par le content
      // (résultat ignoré, caractérisation des lots 1–2 historiques).
      const manifestIds = uniq(collection.content.map((item) => item.manifestId)).filter(
        (id) => id !== undefined,
      );
      for (let i = 0; i < manifestIds.length; i++) {
        addLog(t('log_fetching_manifest', { id: manifestIds[i] }));
        await fetchManifest(manifestIds[i]);
      }

      const sourceRepository = getSourceRepository();

      // — Phase 1 : validation AVANT toute écriture (§5.5).
      if (await collectionRepository.exists(collection.id)) {
        // Réévaluation (§5.6) : en v1 le résultat d'`add` est honoré — la
        // branche « collection déjà présente », morte en v0, devient un échec
        // déclaré et n'écrit rien.
        addLog(t('error_import_collection_already_exists', { id: collection.id }), 'error');
        return 'failed';
      }
      const localJobs: LocalRestoreJob[] = [];
      const remoteJobs: ExportedCollection['sources'] = [];
      const reusedSourceIds: string[] = [];
      const partialWarnings: string[] = [];
      for (const source of sources) {
        const existingResult = await sourceRepository.getById(source.id);
        if (existingResult.ok) {
          // §5.4 : collision d'id → réutilisation après contrôle de cohérence,
          // rien n'est réécrit ni sur disque ni en base (§5.3 : pas de picker).
          if (!isConsistentSource(existingResult.value, source)) {
            addLog(
              t('error_import_source_conflict', {
                sourceId: source.id,
                collectionId: collection.id,
              }),
              'error',
            );
            return 'failed';
          }
          reusedSourceIds.push(source.id);
          continue;
        }
        if (source.content.type !== 'local') {
          remoteJobs.push(source);
          continue;
        }
        const localFile = source.content.localFile;
        if (!('files' in localFile)) {
          // Forme persistée dans une archive v1 — inatteignable par l'export
          // (une poignée ne se sérialise pas) ; déclarée comme source sans octets.
          addLog(
            t('error_import_local_legacy', {
              sourceId: source.id,
              folder: localFile.folderName,
            }),
            'error',
          );
          return 'failed';
        }
        let folder: string;
        try {
          folder = sanitizeArchiveSegment(localFile.folderName);
        } catch {
          addLog(
            t('error_import_local_unsafe_path', {
              sourceId: source.id,
              path: String(localFile.folderName),
            }),
            'error',
          );
          return 'failed';
        }
        const entries: LocalRestoreEntry[] = [];
        const embedded = new Set<string>();
        for (const file of localFile.files) {
          let name: string;
          try {
            name = sanitizeArchiveSegment(file.path);
          } catch {
            addLog(
              t('error_import_local_unsafe_path', { sourceId: source.id, path: String(file.path) }),
              'error',
            );
            return 'failed';
          }
          const zipKey = zipEntryKey(source.id, folder, name);
          if (!binaries.has(zipKey)) {
            addLog(
              t('error_import_local_missing_file', {
                sourceId: source.id,
                file: `${folder}/${name}`,
              }),
              'error',
            );
            return 'failed';
          }
          entries.push({ name, zipKey });
          embedded.add(name);
        }
        // Partiel déclaré (§4.3) : page référencée par le manifeste et absente
        // de `files[]` → avertissement nommant les canevas concernés, jamais un
        // échec.
        // Le manifeste disque n'est pas une page de canevas : il ne figure que
        // dans `files[]` (§3), jamais dans l'avertissement « canevas absents ».
        const missing = collectReferencedLocalFiles(
          source.content.manifest,
          localFile.folderName,
          localFile.manifestName,
        ).filter((reference) => !embedded.has(reference) && reference !== localFile.manifestName);
        if (missing.length > 0) {
          partialWarnings.push(
            t('warning_import_local_partial', {
              sourceId: source.id,
              canvases: missing.map((reference) => `${folder}/${reference}`).join(', '),
            }),
          );
        }
        localJobs.push({ source, folder, entries });
      }

      // — Phase 2 : disque (§5.3). Un picker par collection ayant des sources à
      // restaurer ; sous-dossiers créés au nom d'origine, fusion dans un
      // homonyme, écrasement systématique (§5.4) avec comptage des différents.
      let destinationName: string | undefined;
      let writtenCount = 0;
      let overwrittenDiffCount = 0;
      if (localJobs.length > 0) {
        let parent: FileSystemDirectoryHandle;
        try {
          parent = await window.showDirectoryPicker({ mode: 'readwrite' });
        } catch {
          addLog(t('error_import_local_picker_denied', { name: collection.name }), 'error');
          return 'failed';
        }
        destinationName = parent.name;
        try {
          for (const job of localJobs) {
            const subDirectory = await parent.getDirectoryHandle(job.folder, { create: true });
            job.directoryHandle = subDirectory;
            for (const entry of job.entries) {
              const bytes = await binaries.get(entry.zipKey)!.async('uint8array');
              const previous = await readExistingBytes(subDirectory, entry.name);
              await writeLocalEntry(subDirectory, entry.name, bytes);
              writtenCount += 1;
              if (previous !== undefined && !sameBytes(previous, bytes)) {
                overwrittenDiffCount += 1;
              }
            }
          }
        } catch (error) {
          // Permission, quota, entrée disparue en route : échec propre — les
          // fichiers déjà posés RESTENT en place (jamais de suppression) et
          // aucune ligne de base n'est écrite (§5.5).
          addLog(
            t('error_import_local_write_failed', {
              name: collection.name,
              folder: destinationName,
              error: getErrorMessage(error),
            }),
            'error',
          );
          return 'failed';
        }
      }

      // — Phase 3 : base, tout-ou-rien (§5.5).
      addLog(t('log_importing_sources', { count: sources.length, id: collection.id }));
      const createdSourceIds: string[] = [];
      try {
        await inImportTransaction(async () => {
          const addCollectionResult = await collectionRepository.add(collection);
          if (!addCollectionResult.ok) {
            throw addCollectionResult.error;
          }
          for (const job of localJobs) {
            const restored = await sourceRepository.restoreForImport(toPersistedLocalSource(job));
            if (!restored.ok) {
              throw restored.error;
            }
            if (restored.value === 'created') {
              createdSourceIds.push(job.source.id);
            }
          }
          for (const source of remoteJobs) {
            const restored = await sourceRepository.restoreForImport(
              source as SourceWithContentAndThumbnail,
            );
            if (!restored.ok) {
              throw restored.error;
            }
            if (restored.value === 'created') {
              createdSourceIds.push(source.id);
            }
          }
          if (annotations !== undefined && annotations.length > 0) {
            const annotationsImportResult =
              await getAnnotationRepository().importWithDates(annotations);
            if (!annotationsImportResult.ok) {
              throw annotationsImportResult.error;
            }
          }
          if (model !== undefined) {
            const modelRepository = getModelRepository();
            const conflictingModel = await modelRepository.getById(model.id);
            if (conflictingModel.ok) {
              throw new BaseError('A model with the same id already exists', {
                context: { id: model.id },
              });
            }
            const modelImportResult = await modelRepository.importWithDates(model);
            if (!modelImportResult.ok) {
              throw modelImportResult.error;
            }
          }
          if (workers !== undefined && workers.length > 0) {
            await getWorkerRepository().addAll(workers);
          }
          if (results !== undefined && results.length > 0) {
            await getResultRepository().addAll(results);
          }
          if (tags !== undefined && tags.length > 0) {
            const tagsImportResult = await getTagRepository().importWithDates(tags);
            if (!tagsImportResult.ok) {
              throw tagsImportResult.error;
            }
          }
        });
      } catch (error) {
        addLog(
          destinationName !== undefined
            ? t('error_import_local_db_failed', {
                name: collection.name,
                folder: destinationName,
                error: getErrorMessage(error),
              })
            : t('error_import_local_db_failed_no_disk', {
                name: collection.name,
                error: getErrorMessage(error),
              }),
          'error',
        );
        return 'failed';
      }

      // Les nouvelles poignées d'écrasement rejoignent le store de poignées
      // (cache de lecture de `data/utils/canvas.getFile`), comme un pick manuel.
      for (const job of localJobs) {
        if (job.directoryHandle !== undefined) {
          await useFSHandleStore.getState().addDirectoryHandle(job.directoryHandle);
        }
      }

      // — Phase 4 : bilan honnête (§5.6), seulement après engagement réussi.
      addLog(t('log_collection_created', { id: collection.id }), 'success');
      for (const sourceId of reusedSourceIds) {
        addLog(
          t('warning_import_source_reused', { sourceId, collectionId: collection.id }),
          'warning',
        );
      }
      for (const warning of partialWarnings) {
        addLog(warning, 'warning');
      }
      if (writtenCount > 0) {
        addLog(
          t('log_local_files_restored', { count: writtenCount, folder: destinationName }),
          'success',
        );
      }
      if (overwrittenDiffCount > 0) {
        addLog(
          t('warning_import_local_files_overwritten', {
            count: overwrittenDiffCount,
            folder: destinationName,
          }),
          'warning',
        );
      }
      for (const sourceId of createdSourceIds) {
        addLog(t('log_source_imported', { sourceId, collectionId: collection.id }), 'success');
      }
      addLog(t('log_collection_imported_success', { id: collection.id, filename }), 'success');
      return 'success';
    },
    [addLog, collectionRepository, fetchManifest, t],
  );

  const importCollection = useCallback(
    async (
      filename: string,
      json: object,
      now: string,
      binaries: Map<string, JSZip.JSZipObject>,
    ): Promise<'v0' | 'success' | 'failed'> => {
      addLog(t('log_importing_collection_from_file', { filename }));

      let importedCollection: ExportedCollection;

      try {
        importedCollection = await parseImportedCollection(json, now);
      } catch (error) {
        // Plan §5.2 : une archive v0 qui portait des sources locales n'a pas
        // leurs octets (l'export v0 ne les embarquait pas) — échec explicite
        // PAR SOURCE nommant le dossier attendu, au lieu du rejet opaque de la
        // collection entière au schéma.
        const v0Locals = rawV0LocalSources(json);
        for (const local of v0Locals) {
          addLog(
            t('error_import_local_legacy', { sourceId: local.sourceId, folder: local.folder }),
            'error',
          );
        }
        addLog(
          t('error_import_collection', {
            file: filename,
            error: error instanceof Error ? error.message : String(error),
          }),
          'error',
        );
        return v0Locals.length > 0 ? 'failed' : 'v0';
      }

      if (importedCollection.formatVersion === IMPORTABLE_FORMAT_VERSION) {
        return await importV1Collection(filename, importedCollection, binaries);
      }
      if (importedCollection.formatVersion !== undefined) {
        // Version inconnue : on n'écrit rien, le format n'a pas de lecture
        // rétro-compatible définie (plan §3 — versionnage).
        addLog(
          t('error_import_format_unsupported', {
            file: filename,
            version: importedCollection.formatVersion,
          }),
          'error',
        );
        return 'failed';
      }

      const { collection, sources, annotations, model, workers, results, tags } =
        importedCollection;

      // Garde §5.2 sur la voie parse-success (une source locale au sens du
      // schéma ne peut PAS venir d'un JSON v0 sans poignée, mais un JSON v1
      // « sans octets » dont le formatVersion a été retiré le peut) : échec par
      // source nommant le dossier, aucune écriture.
      const localV0Sources = sources.filter((source) => source.content.type === 'local');
      if (localV0Sources.length > 0) {
        for (const source of localV0Sources) {
          addLog(
            t('error_import_local_legacy', {
              sourceId: source.id,
              folder: source.content.type === 'local' ? source.content.localFile.folderName : '',
            }),
            'error',
          );
        }
        addLog(
          t('error_import_collection', {
            file: filename,
            error: t('error_local_sources_without_payload'),
          }),
          'error',
        );
        return 'failed';
      }

      //réimporte les manifestes liés à la collection (si besoin)
      const manifestIds = uniq(collection.content.map((item) => item.manifestId)).filter(
        (id) => id !== undefined,
      );
      for (let i = 0; i < manifestIds.length; i++) {
        addLog(t('log_fetching_manifest', { id: manifestIds[i] }));
        await fetchManifest(manifestIds[i]);
      }

      try {
        await collectionRepository.add(collection);
        addLog(t('log_collection_created', { id: collection.id }), 'success');
      } catch (e) {
        if (typeof e === 'object' && e !== null && 'name' in e && e.name === 'ConstraintError') {
          addLog(t('error_import_collection_already_exists', { id: collection.id }), 'error');
        } else {
          addLog(
            t('error_import_collection', { file: filename, error: getErrorMessage(e) }),
            'error',
          );
        }
        return 'v0';
      }

      if (sources !== undefined && sources.length > 0) {
        addLog(t('log_importing_sources', { count: sources.length, id: collection.id }));
        const sourceRepository = getSourceRepository();
        for (let i = 0; i < sources.length; i++) {
          const source = sources[i];
          addLog(t('log_importing_source', { sourceId: source.id, collectionId: collection.id }));
          // Le garde-fou §5.2 ci-dessus exclut toute source locale de la voie
          // v0 : ce chemin ne reçoit que des branches distantes, structurellement
          // identiques dans les deux schémas — le cast est purement typage.
          const addSourceResult = await sourceRepository.addSourceWithContentAndThumbnail(
            source as SourceWithContentAndThumbnail,
          );
          FunctionResult.match(addSourceResult, {
            ok: () => {
              addLog(
                t('log_source_imported', { sourceId: source.id, collectionId: collection.id }),
                'success',
              );
            },
            err: (error) => {
              addLog(
                t('error_importing_source', {
                  sourceId: source.id,
                  collectionId: collection.id,
                  error: getErrorMessage(error),
                }),
                'error',
              );
            },
          });
        }
      }

      if (annotations !== undefined && annotations.length > 0) {
        addLog(t('log_importing_annotations', { count: annotations.length, id: collection.id }));
        const annotationRepository = getAnnotationRepository();
        // Overwrite-capable import: dedicated path preserving the imported dates.
        const annotationsImportResult = await annotationRepository.importWithDates(annotations);
        FunctionResult.match(annotationsImportResult, {
          ok: (annotationsAdded) => {
            addLog(t('log_imported_annotations', { count: annotationsAdded.length }), 'success');
          },
          err: (error) => {
            addLog(t('error_importing_annotations', { error: getErrorMessage(error) }), 'error');
          },
        });
      }

      if (model !== undefined) {
        try {
          addLog(t('log_importing_model', { modelId: model.id, id: collection.id }));
          const modelRepository = getModelRepository();
          // Former `add` protection: an existing row under the same id is left
          // untouched and the failure stays isolated (the import continues).
          const conflictingModel = await modelRepository.getById(model.id);
          if (conflictingModel.ok) {
            throw new BaseError('A model with the same id already exists', {
              context: { id: model.id },
            });
          }
          // Dedicated import path: the imported dates are validated and preserved.
          const modelImportResult = await modelRepository.importWithDates(model);
          if (!modelImportResult.ok) {
            addLog(
              t('error_importing_model', {
                modelId: model.id,
                error: getErrorMessage(modelImportResult.error),
              }),
              'error',
            );
          } else {
            addLog(t('log_model_imported', { modelId: model.id }), 'success');
          }
        } catch (error) {
          addLog(
            t('error_importing_model', { modelId: model.id, error: getErrorMessage(error) }),
            'error',
          );
        }
      }

      if (workers !== undefined && workers.length > 0) {
        try {
          addLog(t('log_importing_workers', { count: workers.length, id: collection.id }));
          const workerRepository = getWorkerRepository();
          await workerRepository.addAll(workers);
          addLog(t('log_imported_workers', { count: workers.length }), 'success');
        } catch (error) {
          addLog(t('error_importing_workers', { error: getErrorMessage(error) }), 'error');
        }
      }

      if (results !== undefined && results.length > 0) {
        try {
          addLog(t('log_importing_results', { count: results.length, id: collection.id }));
          const resultRepository = getResultRepository();
          await resultRepository.addAll(results);
          addLog(t('log_imported_results', { count: results.length }), 'success');
        } catch (error) {
          addLog(t('error_importing_results', { error: getErrorMessage(error) }), 'error');
        }
      }

      if (tags !== undefined && tags.length > 0) {
        try {
          addLog(t('log_importing_tags', { count: tags.length, id: collection.id }));
          const tagRepository = getTagRepository();
          // Overwrite-capable import: dedicated path preserving the imported dates.
          const tagsImportResult = await tagRepository.importWithDates(tags);
          if (!tagsImportResult.ok) {
            addLog(
              t('error_importing_tags', { error: getErrorMessage(tagsImportResult.error) }),
              'error',
            );
          } else {
            addLog(t('log_imported_tags', { count: tags.length }), 'success');
          }
        } catch (error) {
          addLog(t('error_importing_tags', { error: getErrorMessage(error) }), 'error');
        }
      }

      addLog(t('log_collection_imported_success', { id: collection.id, filename }), 'success');
      return 'v0';
    },
    [
      addLog,
      appDispatch,
      collectionRepository,
      fetchManifest,
      importV1Collection,
      parseImportedCollection,
      t,
    ],
  );

  const importCollections = useCallback(
    async (data: ArrayBuffer) => {
      setStatus('processing');
      addLog(t('log_starting_import_zip'));
      const zip = new JSZip();
      const now = new Date().toISOString();
      const zipContent = await zip.loadAsync(data);
      const filenames = Object.keys(zipContent.files);
      const totalFiles = filenames.length;
      // Plan §5.1 : les octets forment une carte chemin → entrée, construite
      // avant tout import ; les entrées inconnues de tout `files[]` n'y sont
      // jamais cherchées (ignorées silencieusement).
      const binaries = new Map<string, JSZip.JSZipObject>();
      for (const name of filenames) {
        const file = zipContent.files[name];
        if (!file.dir && isBinaryEntry(name)) {
          binaries.set(name, file);
        }
      }
      let failed = false;
      for (let i = 0; i < totalFiles; i++) {
        const filename = filenames[i];
        const file = zipContent.files[filename];
        if (!file.dir && !isBinaryEntry(filename)) {
          const fileContent = await file.async('string');
          try {
            const json = JSON.parse(fileContent) as object;
            const outcome = await importCollection(filename, json, now, binaries);
            failed = failed || outcome === 'failed';
          } catch (e) {
            addLog(t('error_import_collection', { file: filename, error: getErrorMessage(e) }));
          }
        }
        setProgress(Math.round(((i + 1) / totalFiles) * 100));
      }
      // §5.6 : le statut final est cohérent avec le bilan — la voie historique
      // v0 (caractérisée) garde son contrat, les échecs déclarés des voies v1
      // et v0-locale concluent en `error`.
      setStatus(failed ? 'error' : 'done');
    },
    [addLog, importCollection, setProgress, setStatus],
  );

  const importOneCollection = useCallback(
    async (filename: string, json: object) => {
      setStatus('processing');
      try {
        const outcome = await importCollection(filename, json, new Date().toISOString(), new Map());
        setStatus(outcome === 'failed' ? 'error' : 'done');
      } catch (e) {
        addLog(
          t('error_import_collection', { file: filename, error: getErrorMessage(e) }),
          'error',
        );
        setStatus('done');
      }
    },
    [addLog, importCollection, setStatus],
  );

  return { importOneCollection, importCollections };
};

/**
 * Source locale v1 (forme transférée) → forme PERSISTÉE à écrire en base : la
 * poignée du sous-dossier restauré remplace l'inventaire `files[]` (plan §2 et
 * §5.3 — les lecteurs restent inchangés car la poignée est réelle).
 */
const toPersistedLocalSource = (job: LocalRestoreJob): SourceWithContentAndThumbnail => {
  const source = job.source;
  if (source.content.type === 'local' && 'files' in source.content.localFile) {
    const { folderName, manifestName, timestamp } = source.content.localFile;
    return {
      ...source,
      content: {
        ...source.content,
        localFile: {
          outputDirectoryHandle: job.directoryHandle as FileSystemDirectoryHandle,
          timestamp,
          manifestName,
          folderName,
        },
      },
    };
  }
  return source as SourceWithContentAndThumbnail;
};
