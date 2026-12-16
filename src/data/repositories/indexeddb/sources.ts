import {
  Source,
  SourceContent,
  SourceWithContent,
  SourceWithContentAndThumbnail,
  StoredBlob,
} from '@/data/models/source/source';
import { AddSourceDTO } from '@/data/models/source/source.dto';
import { DBError, PartialSourceDeletionError, SourceIdConflictError } from '@/data/utils/errors';
import { extractCanvasById, getThumbnailBlob } from '@/data/utils/manifest';
import { FunctionResult } from '@/utils/functionResult';
import { base64ToBlob, blobToBase64 } from '@/utils/images';
import {
  getManifestFromConvertedFile,
  reconstructManifestFromConvertedFile,
} from '@/utils/manifest';
import { NotFoundError } from '@/utils/NotFoundError';
import { getErrorMessage } from '@/utils/utils';
import { Canvas } from '@iiif/presentation-3';
import { v4 as uuid } from 'uuid';
import { EntityNotFoundError } from '../EntityNotFoundError';
import { db } from './db';
import { SourceRepository } from './types';

export class IndexedDBSourceRepository implements SourceRepository {
  async add(dto: AddSourceDTO): Promise<FunctionResult<SourceWithContent, DBError>> {
    const sourceId = uuid();
    const thumbnailBlobId = uuid();
    const now = new Date().toISOString();
    const newSource = {
      id: sourceId,
      createdAt: now,
      updatedAt: now,
      name: dto.name,
      type: dto.type,
      pageCount: dto.pageCount,
      thumbnailBlobId,
    };
    const sourceContent: SourceContent =
      dto.type === 'local'
        ? {
            id: sourceId,
            createdAt: now,
            updatedAt: now,
            type: 'local',
            manifest: dto.manifest,
            localFile: {
              ...dto.localFile,
            },
          }
        : {
            id: sourceId,
            createdAt: now,
            updatedAt: now,
            type: 'remote',
            manifest: dto.manifest,
          };
    try {
      await db.transaction('rw', db.storedBlobs, db.sources, db.sourceContents, async () => {
        await db.storedBlobs.add({
          id: thumbnailBlobId,
          createdAt: now,
          updatedAt: now,
          blob: dto.thumbnailBlob,
        });
        await db.sources.add(newSource);
        await db.sourceContents.add(sourceContent);
      });

      return FunctionResult.ok({
        ...newSource,
        content: sourceContent,
      });
    } catch (error) {
      return FunctionResult.err(new DBError({ message: 'Failed to add source to IndexedDB' }));
    }
  }

  async addSourceWithContentAndThumbnail(
    source: SourceWithContentAndThumbnail,
  ): Promise<FunctionResult<boolean, DBError>> {
    const { content, thumbnailBase64, ...sourceWithoutContent } = source;
    const thumbnailBlobResult = base64ToBlob(thumbnailBase64);
    try {
      await db.transaction('rw', db.sources, db.sourceContents, db.storedBlobs, async () => {
        await db.sources.add(sourceWithoutContent);
        await db.sourceContents.add(content);
        if (thumbnailBlobResult.ok) {
          await db.storedBlobs.add({
            id: sourceWithoutContent.thumbnailBlobId,
            // Import path: the imported entity's validated dates are kept for the blob row.
            createdAt: sourceWithoutContent.createdAt,
            updatedAt: sourceWithoutContent.updatedAt,
            blob: thumbnailBlobResult.value,
          });
        }
      });

      return FunctionResult.ok(true);
    } catch (error) {
      return FunctionResult.err(
        new DBError({
          message: getErrorMessage(error) || 'Failed to add source with content to IndexedDB',
        }),
      );
    }
  }

  /**
   * Issue #4 (plan §5.4) — restauration d'une source lors d'un import v1 :
   * écriture seulement si AUCUNE source du même id n'est déjà en base (le
   * content reçu porte alors la nouvelle poignée réelle du fichier restauré) ;
   * si elle existe, contrôle de cohérence `name`/`type`/`pageCount` puis
   * RÉUTILISATION — rien n'est réécrit ni dupliqué. En dehors de toute
   * transaction parente, l'opération s'exécute dans sa propre transaction.
   */
  async restoreForImport(
    source: SourceWithContentAndThumbnail,
  ): Promise<FunctionResult<'created' | 'reused', DBError | SourceIdConflictError>> {
    const { content, thumbnailBase64, ...sourceWithoutContent } = source;
    try {
      return await db.transaction('rw', db.sources, db.sourceContents, db.storedBlobs, async () => {
        const existing = await db.sources.get(source.id);
        if (existing !== undefined) {
          const consistent =
            existing.name === source.name &&
            existing.type === source.type &&
            existing.pageCount === source.pageCount;
          if (!consistent) {
            return FunctionResult.err(new SourceIdConflictError({ sourceId: source.id }));
          }
          return FunctionResult.ok<'created' | 'reused'>('reused');
        }
        const thumbnailBlobResult = base64ToBlob(thumbnailBase64);
        await db.sources.add(sourceWithoutContent);
        await db.sourceContents.add(content);
        if (thumbnailBlobResult.ok) {
          await db.storedBlobs.add({
            id: sourceWithoutContent.thumbnailBlobId,
            // Import path: the imported entity's validated dates are kept for the blob row.
            createdAt: sourceWithoutContent.createdAt,
            updatedAt: sourceWithoutContent.updatedAt,
            blob: thumbnailBlobResult.value,
          });
        }
        return FunctionResult.ok<'created' | 'reused'>('created');
      });
    } catch (error) {
      return FunctionResult.err(
        new DBError({
          message: getErrorMessage(error) || 'Failed to restore source in IndexedDB',
        }),
      );
    }
  }

  async getBlob(blobId: string): Promise<FunctionResult<StoredBlob, EntityNotFoundError>> {
    const storedBlob = await db.storedBlobs.get(blobId);
    if (!storedBlob) {
      return FunctionResult.err(new EntityNotFoundError({ entity: 'Blob', id: blobId }));
    }
    return FunctionResult.ok(storedBlob);
  }

  async getById(sourceId: string): Promise<FunctionResult<Source, EntityNotFoundError>> {
    const source = await db.sources.get(sourceId);
    if (!source) {
      return FunctionResult.err(new EntityNotFoundError({ entity: 'Source', id: sourceId }));
    }
    return FunctionResult.ok(source);
  }

  async getByUrl(url: string): Promise<FunctionResult<Source, NotFoundError>> {
    const contents = await db.sourceContents.where('type').equals('remote').toArray();
    const matchingContent = contents.find((content) => content.manifest.id === url);
    if (!matchingContent) {
      return FunctionResult.err(new NotFoundError({ entity: 'Source', id: url }));
    }
    const source = await db.sources.get(matchingContent.id);
    if (!source) {
      return FunctionResult.err(new NotFoundError({ entity: 'Source', id: url }));
    }
    return FunctionResult.ok(source);
  }

  async getContentById(
    sourceId: string,
  ): Promise<FunctionResult<SourceContent, EntityNotFoundError>> {
    const content = await db.sourceContents.get(sourceId);
    if (!content) {
      return FunctionResult.err(new EntityNotFoundError({ entity: 'SourceContent', id: sourceId }));
    }
    return FunctionResult.ok(content);
  }

  async getSourceWithContentById(
    sourceId: string,
  ): Promise<FunctionResult<SourceWithContent, EntityNotFoundError>> {
    const sourceResult = await this.getById(sourceId);
    if (!sourceResult.ok) {
      return sourceResult;
    }
    const contentResult = await this.getContentById(sourceId);
    if (!contentResult.ok) {
      return contentResult;
    }
    return FunctionResult.ok({
      ...sourceResult.value,
      content: contentResult.value,
    });
  }

  async getSourceWithContentAndThumbnailById(
    sourceId: string,
  ): Promise<FunctionResult<SourceWithContentAndThumbnail, EntityNotFoundError>> {
    const sourceWithContentResult = await this.getSourceWithContentById(sourceId);
    if (!sourceWithContentResult.ok) {
      return sourceWithContentResult;
    }
    const storedBlobResult = await this.getBlob(sourceWithContentResult.value.thumbnailBlobId);
    if (!storedBlobResult.ok) {
      return storedBlobResult;
    }
    const thumbnailBase64 = await blobToBase64(storedBlobResult.value.blob);
    return FunctionResult.ok({
      ...sourceWithContentResult.value,
      thumbnailBase64,
    });
  }

  async getContentByManifestUrl(
    manifestUrl: string,
  ): Promise<FunctionResult<SourceContent, EntityNotFoundError>> {
    const content = (await db.sourceContents.toArray()).find((c) => c.manifest.id === manifestUrl);
    if (!content) {
      return FunctionResult.err(
        new EntityNotFoundError({ entity: 'SourceContent', id: manifestUrl }),
      );
    }
    return FunctionResult.ok(content);
  }

  async getCanvasById(
    sourceId: string,
    canvasId: string,
  ): Promise<FunctionResult<Canvas, EntityNotFoundError>> {
    const contentResult = await this.getContentById(sourceId);
    if (!contentResult.ok) {
      return contentResult;
    }
    try {
      const canvas = extractCanvasById(contentResult.value.manifest, canvasId);
      return FunctionResult.ok(canvas);
    } catch {
      return FunctionResult.err(new EntityNotFoundError({ entity: 'Canvas', id: canvasId }));
    }
  }

  async updateName(sourceId: string, name: string): Promise<void> {
    await db.sources.update(sourceId, { name, updatedAt: new Date().toISOString() });
  }

  async update(
    id: string,
    changes: Partial<Omit<Source, 'thumbnailBlob' | 'outputDirectoryHandle'>> & {
      githubManifestUrl?: string;
    },
  ): Promise<void> {
    const { githubManifestUrl, ...sourceChanges } = changes;
    // Modification path: updatedAt is assigned by the repository, createdAt is preserved.
    const now = new Date().toISOString();
    if (Object.keys(sourceChanges).length > 0) {
      await db.sources.update(id, { ...sourceChanges, updatedAt: now });
    }
    if (githubManifestUrl !== undefined) {
      await db.sourceContents
        .where(':id')
        .equals(id)
        .modify((obj) => {
          if (obj.type === 'local') {
            obj.githubManifestUrl = githubManifestUrl;
            obj.updatedAt = now;
          }
        });
    }
  }

  async deleteById(sourceId: string): Promise<FunctionResult<void, NotFoundError>> {
    return await db.transaction('rw', db.storedBlobs, db.sources, db.sourceContents, async () => {
      const source = await db.sources.get(sourceId);
      if (!source) {
        return FunctionResult.err(new NotFoundError({ entity: 'Source', id: sourceId }));
      }
      await db.storedBlobs.delete(source.thumbnailBlobId);
      await db.sources.delete(sourceId);
      await db.sourceContents.delete(sourceId);
      return FunctionResult.ok(undefined);
    });
  }

  async deleteByIds(
    sourceIds: string[],
  ): Promise<FunctionResult<void, PartialSourceDeletionError>> {
    return await db.transaction('rw', db.storedBlobs, db.sources, db.sourceContents, async () => {
      const sources = await db.sources.bulkGet(sourceIds);
      const deletedIds = [...new Set(sourceIds.filter((_, index) => sources[index] !== undefined))];
      const notFoundIds = [
        ...new Set(sourceIds.filter((_, index) => sources[index] === undefined)),
      ];
      const thumbnailBlobIds = sources
        .filter((source): source is Source => source !== undefined)
        .map((source) => source.thumbnailBlobId);
      await db.storedBlobs.bulkDelete(thumbnailBlobIds);
      await db.sources.bulkDelete(sourceIds);
      await db.sourceContents.bulkDelete(sourceIds);
      if (notFoundIds.length > 0) {
        return FunctionResult.err(new PartialSourceDeletionError({ deletedIds, notFoundIds }));
      }
      return FunctionResult.ok(undefined);
    });
  }

  async deleteAll(): Promise<void> {
    await db.transaction('rw', db.storedBlobs, db.sources, db.sourceContents, async () => {
      const sources = await db.sources.toArray();
      const thumbnailBlobIds = sources.map((source) => source.thumbnailBlobId);
      await db.storedBlobs.bulkDelete(thumbnailBlobIds);
      await db.sources.clear();
      await db.sourceContents.clear();
    });
  }

  /**
   * Returns the total number of entries still present in the legacy tables
   * (storedManifests + convertedFiles) that have not yet been migrated to
   * the new sources/sourceContents schema.
   */
  async getPendingMigrationCount(): Promise<number> {
    const [manifests, files, existingContents] = await Promise.all([
      db.storedManifests.toArray(),
      db.convertedFiles.toArray(),
      db.sourceContents.toArray(),
    ]);

    // Build the set of manifest ids already present in sourceContents.
    const migratedManifestIds = new Set(existingContents.map((c) => c.manifest.id));

    // storedManifests.id is the manifest URL → already migrated if found in sourceContents.
    const pendingManifests = manifests.filter((m) => !migratedManifestIds.has(m.id)).length;

    const sourceContentsIds = new Set(existingContents.map((c) => c.id));
    const pendingFiles = files.filter((f) => !sourceContentsIds.has(f.id)).length;

    return pendingManifests + pendingFiles;
  }

  /**
   * Migrates all legacy data (storedManifests + convertedFiles) to the new
   * sources/sourceContents schema, then updates collection references and
   * clears the legacy tables.
   * This method is intended to be called on explicit user action.
   */
  async migrateAllSources(): Promise<void> {
    const storedManifests = await db.storedManifests.toArray();
    const storedManifestContents = await db.storedManifestContents.toArray();
    const convertedFiles = await db.convertedFiles.toArray();

    // Build an id mapping to update collection references after migration
    const manifestIdMap = new Map<string, string>();
    const migratedManifestIds = new Set<string>();
    const migratedFileIds = new Set<string>();

    // ----------------------------
    // 🔁 Remote manifests (storedManifests → sources)
    // ----------------------------
    for (const manifest of storedManifests) {
      const content = storedManifestContents.find((c) => c.id === manifest.id);
      if (content === undefined) {
        console.warn(`No content found for manifest ${manifest.id}, skipping.`);
        continue;
      }

      const sourceId = uuid();
      const thumbnailBlobId = uuid();

      let thumbnailBlob = new Blob();
      try {
        thumbnailBlob = await getThumbnailBlob(content.content);
      } catch {
        console.warn(`Could not fetch thumbnail for manifest ${manifest.id}.`);
      }

      try {
        await db.transaction('rw', db.storedBlobs, db.sources, db.sourceContents, async () => {
          await db.storedBlobs.add({
            id: thumbnailBlobId,
            // Manual migration: the historical dates are preserved, not refreshed.
            createdAt: manifest.createdAt,
            updatedAt: manifest.updatedAt,
            blob: thumbnailBlob,
          });
          await db.sources.add({
            id: sourceId,
            name: manifest.name,
            type: 'remote',
            pageCount: content.content?.items?.length ?? 0,
            thumbnailBlobId,
            createdAt: manifest.createdAt,
            updatedAt: manifest.updatedAt,
          });
          await db.sourceContents.add({
            id: sourceId,
            type: 'remote',
            manifest: content.content,
            createdAt: content.createdAt,
            updatedAt: content.updatedAt,
          });
        });
        manifestIdMap.set(manifest.id, sourceId);
        migratedManifestIds.add(manifest.id);
      } catch (error) {
        console.error(`Error migrating manifest ${manifest.id}:`, error);
      }
    }

    // ----------------------------
    // 🔁 Local files (convertedFiles → sources)
    // ----------------------------
    for (const file of convertedFiles) {
      const thumbnailBlobId = uuid();

      try {
        // Try to read the real manifest from disk; fall back to reconstruction
        const manifest =
          (await getManifestFromConvertedFile(file)) ?? reconstructManifestFromConvertedFile(file);

        await db.transaction('rw', db.storedBlobs, db.sources, db.sourceContents, async () => {
          await db.storedBlobs.add({
            id: thumbnailBlobId,
            blob: file.thumbnailBlob,
            createdAt: file.createdAt,
            updatedAt: file.updatedAt,
          });
          await db.sources.add({
            id: file.id,
            name: file.title,
            type: 'local',
            pageCount: file.pageCount,
            thumbnailBlobId,
            createdAt: file.createdAt,
            updatedAt: file.updatedAt,
          });
          await db.sourceContents.add({
            id: file.id,
            type: 'local',
            manifest,
            createdAt: file.createdAt,
            updatedAt: file.updatedAt,
            localFile: {
              outputDirectoryHandle: file.outputDirectoryHandle,
              timestamp: file.timestamp,
              manifestName: file.manifestName,
              folderName: file.folderName,
            },
            ...(file.githubManifestUrl === undefined
              ? {}
              : { githubManifestUrl: file.githubManifestUrl }),
          } as SourceContent);
        });
        manifestIdMap.set(file.id, file.id);
        migratedFileIds.add(file.id);
      } catch (error) {
        console.error(`Error migrating converted file ${file.id}:`, error);
      }
    }

    // ----------------------------
    // 🔁 Update collection references (manifestId → sourceId)
    // ----------------------------
    console.log('manifestIdMap: ', manifestIdMap);

    await db.collectionContents.toCollection().modify((collection) => {
      let changed = false;
      for (const element of collection.content) {
        const oldId = element.manifestId;
        if (oldId !== undefined) {
          const newId = manifestIdMap.get(oldId);
          const targetId =
            newId !== undefined && newId !== ''
              ? newId
              : element.sourceId === undefined || element.sourceId === ''
                ? oldId
                : element.sourceId;
          if (element.sourceId !== targetId) {
            element.sourceId = targetId;
            changed = true;
          }
        }
      }
      if (!changed) return false;
    });

    // ----------------------------
    // 🧹 Clear only legacy entries that were migrated successfully
    // ----------------------------
    await db.storedManifests.bulkDelete([...migratedManifestIds]);
    await db.storedManifestContents.bulkDelete([...migratedManifestIds]);
    await db.convertedFiles.bulkDelete([...migratedFileIds]);
  }
}
