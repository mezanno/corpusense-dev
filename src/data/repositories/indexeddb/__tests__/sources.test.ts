import type { SourceContent, SourceWithContentAndThumbnail } from '@/data/models/source/source';
import { EntityNotFoundError } from '@/data/repositories/EntityNotFoundError';
import { PartialSourceDeletionError } from '@/data/utils/errors';
import { BaseError } from '@/utils/BaseError';
import { NotFoundError } from '@/utils/NotFoundError';
import * as imageUtils from '@/utils/images';
import * as manifestUtils from '@/utils/manifest';
import type { Manifest } from '@iiif/presentation-3';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db';
import { IndexedDBSourceRepository } from '../sources';
import { createTestDb } from './testDb';

const repository = new IndexedDBSourceRepository();

const manifest = (id: string, canvasIds: string[] = []): Manifest => ({
  id,
  type: 'Manifest',
  label: { en: [id] },
  items: canvasIds.map((canvasId) => ({ id: canvasId, type: 'Canvas', items: [] })),
});

const localFile = {
  outputDirectoryHandle: {} as FileSystemDirectoryHandle,
  timestamp: 1_762_000_000_000,
  manifestName: 'manifest.json',
  folderName: 'converted-document',
};

// Persisted rows always carry valid timestamps (v33/v34 guarantee).
const FIXED_DATES = {
  createdAt: '2020-01-01T00:00:00.000Z',
  updatedAt: '2020-01-01T00:00:00.000Z',
};

const importedRemoteSource = (id: string, manifestId: string): SourceWithContentAndThumbnail => ({
  id,
  ...FIXED_DATES,
  name: `Source ${id}`,
  type: 'remote',
  pageCount: 1,
  thumbnailBlobId: `thumbnail-${id}`,
  content: { id, ...FIXED_DATES, type: 'remote', manifest: manifest(manifestId) },
  thumbnailBase64: 'data:image/png;base64,dGh1bWJuYWls',
});

describe('IndexedDBSourceRepository', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    await createTestDb();
  });

  it('stores a remote source, its manifest content and thumbnail in one operation', async () => {
    const sourceManifest = manifest('https://example.test/manifest.json', ['canvas-1']);
    const thumbnailBlob = new Blob(['thumbnail-bytes'], { type: 'image/png' });

    const result = await repository.add({
      type: 'remote',
      name: 'Remote source',
      pageCount: 1,
      thumbnailBlob,
      manifest: sourceManifest,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const storedSource = await repository.getById(result.value.id);
    expect(storedSource.ok).toBe(true);
    if (!storedSource.ok) return;
    expect(storedSource.value).toMatchObject({
      id: result.value.id,
      name: 'Remote source',
      type: 'remote',
      thumbnailBlobId: result.value.thumbnailBlobId,
    });
    expect(await repository.getContentById(result.value.id)).toMatchObject({
      ok: true,
      value: { id: result.value.id, type: 'remote', manifest: sourceManifest },
    });
    const storedThumbnail = await repository.getBlob(result.value.thumbnailBlobId);
    expect(storedThumbnail.ok).toBe(true);
    if (!storedThumbnail.ok) return;
    expect(storedThumbnail.value).toMatchObject({ id: result.value.thumbnailBlobId });
    expect(storedThumbnail.value.blob).toBeDefined();
  });

  it('stores a local source with its filesystem metadata', async () => {
    const sourceManifest = manifest('local-manifest', ['local-canvas']);

    const result = await repository.add({
      type: 'local',
      name: 'Local source',
      pageCount: 1,
      thumbnailBlob: new Blob(['local-thumbnail']),
      manifest: sourceManifest,
      localFile,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(await repository.getContentById(result.value.id)).toMatchObject({
      ok: true,
      value: {
        id: result.value.id,
        type: 'local',
        manifest: sourceManifest,
        localFile,
      },
    });
  });

  it('imports a source with content and a base64 thumbnail', async () => {
    const source = importedRemoteSource('imported-source', 'imported-manifest');
    vi.spyOn(imageUtils, 'blobToBase64').mockResolvedValue(source.thumbnailBase64);

    expect(await repository.addSourceWithContentAndThumbnail(source)).toEqual({
      ok: true,
      value: true,
    });
    expect(await repository.getSourceWithContentAndThumbnailById(source.id)).toMatchObject({
      ok: true,
      value: source,
    });
  });

  it('rolls back every imported table when the content id already exists', async () => {
    const source = importedRemoteSource('conflicting-source', 'existing-manifest');
    await db.sourceContents.add({
      id: source.id,
      ...FIXED_DATES,
      type: 'remote',
      manifest: manifest('existing-manifest'),
    });

    const result = await repository.addSourceWithContentAndThumbnail(source);

    expect(result.ok).toBe(false);
    expect(await db.sources.get(source.id)).toBeUndefined();
    expect(await db.storedBlobs.get(source.thumbnailBlobId)).toBeUndefined();
    expect(await db.sourceContents.get(source.id)).toMatchObject({
      id: source.id,
      type: 'remote',
      manifest: { id: 'existing-manifest' },
    });
  });

  it('returns typed not-found results for missing source, content, blob, and canvas', async () => {
    const source = await repository.getById('missing-source');
    const content = await repository.getContentById('missing-source');
    const blob = await repository.getBlob('missing-blob');
    const canvas = await repository.getCanvasById('missing-source', 'missing-canvas');
    const joined = await repository.getSourceWithContentById('missing-source');
    const joinedWithThumbnail =
      await repository.getSourceWithContentAndThumbnailById('missing-source');
    const manifestContent = await repository.getContentByManifestUrl('missing-manifest');

    for (const result of [
      source,
      content,
      blob,
      canvas,
      joined,
      joinedWithThumbnail,
      manifestContent,
    ]) {
      expect(result.ok).toBe(false);
      expect(result.ok === false && result.error).toBeInstanceOf(EntityNotFoundError);
    }
    expect(source.ok === false && source.error.message).toBe(
      'Source with id missing-source not found',
    );
    expect(content.ok === false && content.error.message).toBe(
      'SourceContent with id missing-source not found',
    );
    expect(blob.ok === false && blob.error.message).toBe('Blob with id missing-blob not found');
    expect(canvas.ok === false && canvas.error.message).toBe(
      'SourceContent with id missing-source not found',
    );
  });

  it('joins source data, resolves a canvas and finds content by manifest URL', async () => {
    const sourceManifest = manifest('https://example.test/joined.json', ['canvas-1', 'canvas-2']);
    const added = await repository.add({
      type: 'remote',
      name: 'Joined source',
      pageCount: 2,
      thumbnailBlob: new Blob(['image']),
      manifest: sourceManifest,
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;

    expect(await repository.getSourceWithContentById(added.value.id)).toEqual({
      ok: true,
      value: added.value,
    });
    expect(await repository.getCanvasById(added.value.id, 'canvas-2')).toEqual({
      ok: true,
      value: sourceManifest.items?.[1],
    });
    const absentCanvas = await repository.getCanvasById(added.value.id, 'absent-canvas');
    expect(absentCanvas.ok).toBe(false);
    expect(absentCanvas.ok === false && absentCanvas.error.message).toBe(
      'Canvas with id absent-canvas not found',
    );
    expect(await repository.getContentByManifestUrl(sourceManifest.id)).toEqual({
      ok: true,
      value: added.value.content,
    });
  });

  it('updates source fields and the GitHub manifest URL only on local content', async () => {
    const localAdded = await repository.add({
      type: 'local',
      name: 'Before',
      pageCount: 1,
      thumbnailBlob: new Blob(['local-thumbnail']),
      manifest: manifest('local-before'),
      localFile,
    });
    const remoteAdded = await repository.add({
      type: 'remote',
      name: 'Remote before',
      pageCount: 1,
      thumbnailBlob: new Blob(['remote-thumbnail']),
      manifest: manifest('remote-before'),
    });
    expect(localAdded.ok && remoteAdded.ok).toBe(true);
    if (!localAdded.ok || !remoteAdded.ok) return;

    await repository.updateName(localAdded.value.id, 'After');
    await repository.update(localAdded.value.id, {
      pageCount: 2,
      githubManifestUrl: 'https://github.com/example/manifest.json',
    });
    await repository.update(remoteAdded.value.id, {
      githubManifestUrl: 'https://github.com/ignored/manifest.json',
    });

    expect(await repository.getById(localAdded.value.id)).toMatchObject({
      ok: true,
      value: { name: 'After', pageCount: 2 },
    });
    expect(await repository.getContentById(localAdded.value.id)).toMatchObject({
      ok: true,
      value: { type: 'local', githubManifestUrl: 'https://github.com/example/manifest.json' },
    });
    expect(await repository.getContentById(remoteAdded.value.id)).toMatchObject({
      ok: true,
      value: { type: 'remote', manifest: { id: 'remote-before' } },
    });
  });

  it('deletes source, content and thumbnail together and reports an absent source', async () => {
    const added = await repository.add({
      type: 'remote',
      name: 'To delete',
      pageCount: 1,
      thumbnailBlob: new Blob(['thumbnail']),
      manifest: manifest('delete-manifest'),
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;

    expect(await repository.deleteById(added.value.id)).toEqual({ ok: true, value: undefined });
    expect(await repository.getById(added.value.id)).toMatchObject({ ok: false });
    expect(await repository.getContentById(added.value.id)).toMatchObject({ ok: false });
    expect(await repository.getBlob(added.value.thumbnailBlobId)).toMatchObject({ ok: false });

    const missing = await repository.deleteById('missing-source');
    expect(missing.ok).toBe(false);
    expect(missing.ok === false && missing.error).toBeInstanceOf(NotFoundError);
  });

  it('deletes every existing source when some requested ids are absent', async () => {
    const first = await repository.add({
      type: 'remote',
      name: 'First source',
      pageCount: 1,
      thumbnailBlob: new Blob(['first-thumbnail']),
      manifest: manifest('first-manifest'),
    });
    const second = await repository.add({
      type: 'remote',
      name: 'Second source',
      pageCount: 1,
      thumbnailBlob: new Blob(['second-thumbnail']),
      manifest: manifest('second-manifest'),
    });
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;

    const result = await repository.deleteByIds([
      first.value.id,
      'missing-source',
      second.value.id,
    ]);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBeInstanceOf(PartialSourceDeletionError);
    expect(result.error.deletedIds).toEqual([first.value.id, second.value.id]);
    expect(result.error.notFoundIds).toEqual(['missing-source']);
    expect(await db.sources.count()).toBe(0);
    expect(await db.sourceContents.count()).toBe(0);
    expect(await db.storedBlobs.count()).toBe(0);
    const onlyMissing = await repository.deleteByIds(['another-missing-source']);
    expect(onlyMissing.ok).toBe(false);
    if (onlyMissing.ok) return;
    expect(onlyMissing.error).toBeInstanceOf(PartialSourceDeletionError);
    expect(onlyMissing.error.deletedIds).toEqual([]);
    expect(onlyMissing.error.notFoundIds).toEqual(['another-missing-source']);
  });

  it('deletes only the requested sources and their contents and thumbnails', async () => {
    const first = await repository.add({
      type: 'remote',
      name: 'First',
      pageCount: 1,
      thumbnailBlob: new Blob(['first']),
      manifest: manifest('first'),
    });
    const second = await repository.add({
      type: 'remote',
      name: 'Second',
      pageCount: 1,
      thumbnailBlob: new Blob(['second']),
      manifest: manifest('second'),
    });
    if (!first.ok) throw first.error;
    if (!second.ok) throw second.error;

    expect(await repository.deleteByIds([first.value.id, first.value.id])).toEqual({
      ok: true,
      value: undefined,
    });
    expect((await repository.getById(first.value.id)).ok).toBe(false);
    expect((await repository.getContentById(first.value.id)).ok).toBe(false);
    expect((await repository.getBlob(first.value.thumbnailBlobId)).ok).toBe(false);
    expect((await repository.getById(second.value.id)).ok).toBe(true);
    expect((await repository.getContentById(second.value.id)).ok).toBe(true);
    expect((await repository.getBlob(second.value.thumbnailBlobId)).ok).toBe(true);
    expect(await repository.deleteByIds([])).toEqual({ ok: true, value: undefined });
  });

  it('rolls back the entire batch if deleting source content fails', async () => {
    const added = await repository.add({
      type: 'remote',
      name: 'Source',
      pageCount: 1,
      thumbnailBlob: new Blob(['thumbnail']),
      manifest: manifest('rollback'),
    });
    if (!added.ok) throw added.error;
    const failDeletion = () => {
      throw new BaseError('content deletion failed');
    };
    db.sourceContents.hook('deleting', failDeletion);
    try {
      await expect(repository.deleteByIds([added.value.id])).rejects.toThrow(
        'content deletion failed',
      );
    } finally {
      db.sourceContents.hook('deleting').unsubscribe(failDeletion);
    }
    expect((await repository.getById(added.value.id)).ok).toBe(true);
    expect((await repository.getContentById(added.value.id)).ok).toBe(true);
    expect((await repository.getBlob(added.value.thumbnailBlobId)).ok).toBe(true);
  });

  it('reports a missing thumbnail when reading a joined source and deletes all source data', async () => {
    const added = await repository.add({
      type: 'remote',
      name: 'Source without thumbnail',
      pageCount: 1,
      thumbnailBlob: new Blob(['thumbnail']),
      manifest: manifest('no-thumbnail-manifest'),
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    await db.storedBlobs.delete(added.value.thumbnailBlobId);

    const missingThumbnail = await repository.getSourceWithContentAndThumbnailById(added.value.id);
    expect(missingThumbnail.ok).toBe(false);
    expect(missingThumbnail.ok === false && missingThumbnail.error.message).toBe(
      `Blob with id ${added.value.thumbnailBlobId} not found`,
    );

    const second = await repository.add({
      type: 'remote',
      name: 'Second source',
      pageCount: 1,
      thumbnailBlob: new Blob(['second-thumbnail']),
      manifest: manifest('second-manifest'),
    });
    expect(second.ok).toBe(true);

    await repository.deleteAll();

    expect(await db.sources.count()).toBe(0);
    expect(await db.sourceContents.count()).toBe(0);
    expect(await db.storedBlobs.count()).toBe(0);
  });

  it('counts only legacy manifests and files that have not already been migrated', async () => {
    const migratedManifest = manifest('https://example.test/migrated.json');
    await db.storedManifests.bulkAdd([
      { id: migratedManifest.id, name: 'Already migrated', ...FIXED_DATES },
      { id: 'https://example.test/pending.json', name: 'Pending', ...FIXED_DATES },
    ]);
    await db.storedManifestContents.add({
      id: migratedManifest.id,
      content: migratedManifest,
      ...FIXED_DATES,
    });
    await db.sourceContents.add({
      id: 'source-migrated',
      ...FIXED_DATES,
      type: 'remote',
      manifest: migratedManifest,
    });
    const migratedLocalContent: SourceContent = {
      id: 'file-migrated',
      ...FIXED_DATES,
      type: 'local',
      manifest: manifest('file-manifest'),
      localFile,
    };
    await db.sourceContents.add(migratedLocalContent);
    await db.convertedFiles.bulkAdd([
      {
        id: 'file-migrated',
        title: 'Already migrated',
        pageCount: 1,
        thumbnailBlob: new Blob(),
        ...FIXED_DATES,
        ...localFile,
      },
      {
        id: 'file-pending',
        title: 'Pending',
        pageCount: 1,
        thumbnailBlob: new Blob(),
        ...FIXED_DATES,
        ...localFile,
      },
    ]);

    expect(await repository.getPendingMigrationCount()).toBe(2);
  });

  it('migrates remote manifests and local files, updates collection references and clears legacy tables', async () => {
    vi.spyOn(manifestUtils, 'getManifestFromConvertedFile').mockResolvedValue(null);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const legacyManifest = manifest('https://example.test/legacy.json', ['legacy-canvas']);
    await db.storedManifests.add({ id: legacyManifest.id, name: 'Legacy remote', ...FIXED_DATES });
    await db.storedManifestContents.add({
      id: legacyManifest.id,
      content: legacyManifest,
      ...FIXED_DATES,
    });
    await db.storedManifests.add({
      id: 'manifest-without-content',
      name: 'Retry later',
      ...FIXED_DATES,
    });
    await db.convertedFiles.add({
      id: 'legacy-file',
      title: 'Legacy local',
      pageCount: 1,
      thumbnailBlob: new Blob(['old-thumbnail']),
      githubManifestUrl: 'https://github.com/example/legacy-manifest.json',
      ...FIXED_DATES,
      ...localFile,
    });
    await db.collectionContents.add({
      id: 'collection-1',
      ...FIXED_DATES,
      content: [
        { canvasId: 'legacy-canvas', sourceId: '', manifestId: legacyManifest.id },
        { canvasId: 'local-canvas', sourceId: '', manifestId: 'legacy-file' },
        { canvasId: 'unrelated-canvas', sourceId: '', manifestId: 'unrelated-manifest' },
      ],
    });

    await repository.migrateAllSources();

    const migratedRemoteContent = await repository.getContentByManifestUrl(legacyManifest.id);
    expect(migratedRemoteContent.ok).toBe(true);
    if (!migratedRemoteContent.ok) return;
    const migratedRemote = await repository.getById(migratedRemoteContent.value.id);
    expect(migratedRemote).toMatchObject({
      ok: true,
      value: { name: 'Legacy remote', type: 'remote', pageCount: 1 },
    });
    expect(await repository.getContentById('legacy-file')).toMatchObject({
      ok: true,
      value: {
        type: 'local',
        localFile,
        githubManifestUrl: 'https://github.com/example/legacy-manifest.json',
      },
    });
    expect(await db.collectionContents.get('collection-1')).toMatchObject({
      content: [
        { sourceId: migratedRemoteContent.value.id },
        { sourceId: 'legacy-file' },
        { sourceId: 'unrelated-manifest' },
      ],
    });
    expect(await db.storedManifests.toArray()).toMatchObject([
      { id: 'manifest-without-content', name: 'Retry later' },
    ]);
    expect(await db.storedManifestContents.count()).toBe(0);
    expect(await db.convertedFiles.count()).toBe(0);
    expect(await repository.getPendingMigrationCount()).toBe(1);
  });

  it('preserves legacy timestamps and leaves unrelated collections unchanged', async () => {
    vi.spyOn(manifestUtils, 'getManifestFromConvertedFile').mockResolvedValue(null);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const remoteDates = {
      createdAt: '2020-01-01T00:00:00.000Z',
      updatedAt: '2020-02-01T00:00:00.000Z',
    };
    const contentDates = {
      createdAt: '2021-01-01T00:00:00.000Z',
      updatedAt: '2021-02-01T00:00:00.000Z',
    };
    const localDates = {
      createdAt: '2022-01-01T00:00:00.000Z',
      updatedAt: '2022-02-01T00:00:00.000Z',
    };
    const legacyManifest = manifest('https://example.test/legacy.json');
    await db.storedManifests.add({ id: legacyManifest.id, name: 'Legacy', ...remoteDates });
    await db.storedManifestContents.add({
      id: legacyManifest.id,
      content: legacyManifest,
      ...contentDates,
    });
    await db.convertedFiles.add({
      id: 'legacy-file',
      title: 'Local',
      pageCount: 1,
      thumbnailBlob: new Blob(['thumbnail']),
      ...localFile,
      ...localDates,
    });
    await db.collectionContents.bulkAdd([
      {
        id: 'changed',
        content: [{ canvasId: 'canvas', sourceId: '', manifestId: legacyManifest.id }],
        ...remoteDates,
      },
      { id: 'unchanged', content: [{ canvasId: 'canvas', sourceId: 'other' }], ...remoteDates },
    ]);

    await repository.migrateAllSources();

    const remoteContent = await repository.getContentByManifestUrl(legacyManifest.id);
    expect(remoteContent.ok).toBe(true);
    if (!remoteContent.ok) return;
    expect(remoteContent.value).toMatchObject(contentDates);
    expect(await db.sources.get(remoteContent.value.id)).toMatchObject(remoteDates);
    const localSource = await db.sources.get('legacy-file');
    expect(localSource).toMatchObject(localDates);
    expect(await db.sourceContents.get('legacy-file')).toMatchObject(localDates);
    expect(await db.storedBlobs.get(localSource?.thumbnailBlobId ?? '')).toMatchObject(localDates);
    expect(await db.collectionContents.get('unchanged')).toMatchObject(remoteDates);
    const changed = await db.collectionContents.get('changed');
    expect(changed?.createdAt).toBe(remoteDates.createdAt);
    expect(changed?.updatedAt).not.toBe(remoteDates.updatedAt);
  });
});
