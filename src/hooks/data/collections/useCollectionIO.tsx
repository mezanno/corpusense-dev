import { ExportedSource } from '@/data/models/collection/collection';
import { Result } from '@/data/models/result/result';
import {
  SourceWithContentAndThumbnail,
  TransferredLocalFileEntry,
} from '@/data/models/source/source';
import {
  getAnnotationRepository,
  getCollectionRepository,
  getModelRepository,
  getResultRepository,
  getSourceRepository,
  getTagRepository,
  getWorkerRepository,
} from '@/data/repositories/indexeddb/dbFactory';
import { getFile } from '@/data/utils/canvas';
import { FilePermissionDeniedError } from '@/data/utils/errors';
import { generateManifestFromCollection } from '@/data/utils/export';
import { ProgressLoggerSetters } from '@/hooks/ui/useLogger';
import { getErrorMessage } from '@/utils/utils';
import { Manifest } from '@iiif/presentation-3';
import FileSaver from 'file-saver';
import { default as JSZip } from 'jszip';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

export interface ExportCollectionOptions {
  annotations?: boolean;
  model?: boolean;
  workers?: boolean;
  workersScope?: 'collection' | 'all';
  manifest?: boolean;
  /**
   * Issue #4 (plan §3–4) : `true` (défaut) embarque dans le ZIP les octets des
   * fichiers locaux référencés (`sources/<idSource>/<folderName>/<fichier>`).
   * `false` = repli « sans les fichiers locaux » : ZIP sur la forme historique
   * (un JSON par collection, `files[]` vide), `formatVersion` conservé et
   * avertissement loggé. Le branchage UI de cette option est le lot 3.
   */
  includeLocalFiles?: boolean;
}

/** Version du format d'export horodatée dans chaque JSON de collection (plan §3). */
const EXPORT_FORMAT_VERSION = 1;

/**
 * Plafond dur du volume cumulé des fichiers locaux embarqués dans un export
 * (plan §4.4) : la construction du ZIP reste tout-en-mémoire, ce plafond protège
 * l'onglet d'un embarquement démesuré. Valeur : 1,5 Go (ordre de grandeur
 * « 1–2 Go » du plan) ; sa documentation de référence est au lot 5.
 */
export const MAX_LOCAL_FILES_SIZE = 1_500_000_000;

/**
 * Fichiers référencés par le manifeste d'une source locale (plan §3) : ids de
 * canevas et de vignettes sous la forme `<folderName>/<fichier>` (cf.
 * `usePdfConverter` → `generateManifest`), plus le fichier disque du manifeste
 * `manifestName`. Retourne les noms RELATIFS au dossier, dans l'ordre de
 * parcours du manifeste, dédupliqués ; le nom du manifeste ferme la liste.
 */
const collectReferencedLocalFiles = (
  manifest: Manifest,
  folderName: string,
  manifestName: string,
): string[] => {
  const prefix = `${folderName}/`;
  const names = new Set<string>();
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const child of node) {
        visit(child);
      }
      return;
    }
    if (node === null || typeof node !== 'object') {
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'id' && typeof value === 'string' && value.startsWith(prefix)) {
        const relative = value.slice(prefix.length);
        if (relative.length > 0) {
          names.add(relative);
        }
      } else {
        visit(value);
      }
    }
  };
  visit(manifest);
  names.add(manifestName);
  return [...names];
};

export const useCollectionIO = (setters: ProgressLoggerSetters) => {
  const collectionRepository = useMemo(() => getCollectionRepository(), []);
  const { setStatus, setProgress, addLog } = setters;
  const { t } = useTranslation();

  /**
   * Export one or more collections to a zip file
   * @param collectionIds The ids of the collections to export
   * @param options Export options (see `ExportCollectionOptions`)
   */
  const exportCollections = async (collectionIds: string[], options: ExportCollectionOptions) => {
    setStatus('processing');
    setProgress(0);
    const includeLocalFiles = options.includeLocalFiles !== false;
    // Volume de fichiers locaux déjà embarqué dans ce ZIP : le plafond (§4.4)
    // porte sur l'export entier, pas collection par collection.
    let embeddedLocalBytes = 0;

    const zip = new JSZip();
    for (let i = 0; i < collectionIds.length; i++) {
      const id = collectionIds[i];

      const collectionResult = await collectionRepository.getById(id);
      if (!collectionResult.ok) {
        addLog(`Collection with id ${id} does not exist, skipping export`, 'error');
        continue;
      }
      const collection = collectionResult.value;
      addLog(`Exporting collection ${collection.name} (${i + 1}/${collectionIds.length})`);

      const exportedCollection = {
        collection,
        sources: [] as ExportedSource[],
        formatVersion: EXPORT_FORMAT_VERSION,
      };
      // Entrées binaires locales en attente : ajoutées au ZIP seulement quand la
      // collection est entièrement assemblée, pour qu'un échec bloquant (§4.2)
      // ne laisse aucune orpheline dans l'archive.
      const localEntries: Array<{ path: string; file: File }> = [];

      if (collection.tags.length > 0) {
        const tagRepository = getTagRepository();
        const tags = await tagRepository.getByIds(collection.tags);
        Object.assign(exportedCollection, { tags });
      }

      const sourceIdsResult = await collectionRepository.getSourceIdsByCollectionId(collection.id);
      if (sourceIdsResult.ok && sourceIdsResult.value.length > 0) {
        const sourceRepository = getSourceRepository();
        const sources: ExportedSource[] = [];
        let localExcluded = false;
        let blocked: string | undefined;
        for (let j = 0; j < sourceIdsResult.value.length; j++) {
          const sourceId = sourceIdsResult.value[j];
          const sourceResult =
            await sourceRepository.getSourceWithContentAndThumbnailById(sourceId);
          if (!sourceResult.ok) {
            addLog(`Source with id ${sourceId} does not exist, skipping export`, 'error');
            continue;
          }
          const source: SourceWithContentAndThumbnail = sourceResult.value;
          if (source.content.type !== 'local') {
            sources.push(source);
            continue;
          }

          // Source locale : la poignée ne voyage pas dans le JSON, remplacée
          // par l'inventaire `files[]` des embarqués (schéma de transfert).
          const { folderName, manifestName, timestamp } = source.content.localFile;
          const files: TransferredLocalFileEntry[] = [];
          if (includeLocalFiles) {
            let failed = false;
            for (const name of collectReferencedLocalFiles(
              source.content.manifest,
              folderName,
              manifestName,
            )) {
              let file: File;
              try {
                // Permission puis lecture via la poignée du content ; le repli
                // en mémoire de `getFile` (canvas.ts) couvre les poignées que le
                // stockage n'a pas pu restituer (§4.2).
                file = await getFile(
                  `${folderName}/${name}`,
                  source.content.localFile.outputDirectoryHandle,
                );
              } catch (error) {
                blocked =
                  error instanceof FilePermissionDeniedError
                    ? t('error_export_local_permission', {
                        name: collection.name,
                        folder: folderName,
                      })
                    : t('error_export_local_read', {
                        name: collection.name,
                        folder: folderName,
                        error: getErrorMessage(error),
                      });
                failed = true;
                break;
              }
              if (embeddedLocalBytes + file.size > MAX_LOCAL_FILES_SIZE) {
                addLog(
                  t('error_export_size_limit', { limit: MAX_LOCAL_FILES_SIZE / 1_000_000 }),
                  'error',
                );
                setStatus('error');
                return;
              }
              embeddedLocalBytes += file.size;
              files.push({ path: name, size: file.size });
              localEntries.push({ path: `sources/${source.id}/${folderName}/${name}`, file });
            }
            if (failed) {
              break;
            }
          } else {
            localExcluded = true;
          }
          sources.push({
            ...source,
            content: {
              ...source.content,
              localFile: { folderName, manifestName, timestamp, files },
            },
          });
        }
        if (blocked !== undefined) {
          // Échec bloquant de l'export de la collection (plan §4.2) : rien
          // n'est ajouté au ZIP pour elle, le reste de l'export continue.
          addLog(blocked, 'error');
          continue;
        }
        if (localExcluded) {
          addLog(t('log_local_files_excluded', { name: collection.name }), 'warning');
        }
        Object.assign(exportedCollection, { sources });
      }

      if (options.annotations === true) {
        const annotationRepository = getAnnotationRepository();
        const annotations = await annotationRepository.getByScope({ collectionId: id });
        Object.assign(exportedCollection, { annotations });
      }

      if (options.model === true && collection.modelId !== undefined) {
        try {
          const modelRepository = getModelRepository();
          const modelResult = await modelRepository.getById(collection.modelId);
          if (modelResult.ok) {
            Object.assign(exportedCollection, { model: modelResult.value });
          }
        } catch (error) {
          addLog(`Error adding model: ${getErrorMessage(error)}`, 'error');
        }
      }

      if (options.workers === true) {
        try {
          const workerRepository = getWorkerRepository();
          const subScope = options.workersScope !== 'collection';
          const workers = await workerRepository.getByScope({ collectionId: id }, subScope);

          if (workers.length > 0) {
            const allTheResults: Result[] = [];
            const resultRespository = getResultRepository();
            for (let j = 0; j < workers.length; j++) {
              const worker = workers[j];
              const workerResults = await resultRespository.getAllByWorkerId(worker.id);
              allTheResults.push(...workerResults);
            }
            Object.assign(exportedCollection, { workers });
            Object.assign(exportedCollection, { results: allTheResults });
          }
        } catch (error) {
          addLog(`Error adding workers: ${getErrorMessage(error)}`, 'error');
        }
      }

      if (options.manifest === true) {
        const manifestResult = await generateManifestFromCollection(id);
        if (!manifestResult.ok) {
          addLog(`Error generating manifest: ${getErrorMessage(manifestResult.error)}`, 'error');
          continue;
        }

        const { name, manifest } = manifestResult.value;
        try {
          zip.file(name + '_manifest.json', JSON.stringify(manifest, null, 2));
        } catch (error) {
          addLog(`Error generating manifest: ${getErrorMessage(error)}`, 'error');
        }
      }

      for (const entry of localEntries) {
        zip.file(entry.path, entry.file);
      }
      zip.file(collection.name + '.json', JSON.stringify(exportedCollection, null, 2));
      addLog(`Collection ${collection.name} added to export.`, 'success');
      setProgress(Math.round(((i + 1) / collectionIds.length) * 100));
    }
    setStatus('done');
    const zipContent = await zip.generateAsync({ type: 'blob' });
    FileSaver.saveAs(zipContent, 'exported_collections.zip');
    addLog('Export completed successfully.', 'success');
  };

  return { exportCollections };
};
