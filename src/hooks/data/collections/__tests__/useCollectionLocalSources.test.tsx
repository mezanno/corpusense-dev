/**
 * Issue #4 (docs/lots-issue-4.md lot 3) — `useCollectionLocalSources` : union
 * dédupliquée des sources LOCALES des collections données, content persisté en
 * plus, sur le vrai stack (harnais hooks, `fake-indexeddb`, écritures par les
 * repositories). Aucune lecture disque : la poignée n'est jamais touchée ici.
 */
import manifestFixture from '@/__tests__/manifest.json';
import { AddSourceDTO } from '@/data/models/source/source.dto';
import { getSourceRepository } from '@/data/repositories/indexeddb/dbFactory';
import {
  makeCollection,
  makeCollectionElement,
  makeRemoteSource,
  renderHookWithHarness,
  resetTestDbBeforeEach,
  seedCollection,
  seedRemoteSource,
} from '@/hooks/__tests__/harness';
import { waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useCollectionLocalSources } from '../useCollectionLocalSources';

resetTestDbBeforeEach();

async function seedLocalSource(name: string): Promise<string> {
  const result = await getSourceRepository().add({
    type: 'local',
    name,
    pageCount: 2,
    thumbnailBlob: new Blob(['thumbnail de test']),
    manifest: structuredClone(manifestFixture),
    localFile: {
      outputDirectoryHandle: {} as FileSystemDirectoryHandle,
      timestamp: 1,
      manifestName: 'doc_manifest.json',
      folderName: `converted-${name}`,
    },
  } as unknown as AddSourceDTO);
  if (!result.ok) {
    throw result.error;
  }
  return result.value.id;
}

describe('useCollectionLocalSources', () => {
  it('ne retourne que les sources locales, avec leur content', async () => {
    const localId = await seedLocalSource('Local');
    const remote = await seedRemoteSource(makeRemoteSource({ name: 'Distant' }));
    const collection = await seedCollection(
      makeCollection({
        content: [
          makeCollectionElement({ sourceId: localId }),
          makeCollectionElement({ sourceId: remote.id }),
        ],
      }),
    );

    const { result } = renderHookWithHarness(() => useCollectionLocalSources([collection.id]));

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.localSources).toHaveLength(1);
    const [source] = result.current.localSources;
    expect(source.id).toBe(localId);
    expect(source.content.type).toBe('local');
    if (source.content.type === 'local') {
      expect(source.content.localFile.folderName).toBe('converted-Local');
    }
  });

  it('déduplique une source partagée et ignore les lignes sans source', async () => {
    const localId = await seedLocalSource('Partagée');
    const first = await seedCollection(
      makeCollection({ content: [makeCollectionElement({ sourceId: localId })] }),
    );
    const second = await seedCollection(
      makeCollection({
        content: [
          makeCollectionElement({ sourceId: localId }),
          makeCollectionElement({ sourceId: 'source-supprimee' }),
        ],
      }),
    );

    const { result } = renderHookWithHarness(() =>
      useCollectionLocalSources([first.id, second.id]),
    );

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.localSources.map((source) => source.id)).toEqual([localId]);
  });

  it('signale le chargement avant la résolution', async () => {
    const collection = await seedCollection();
    const { result } = renderHookWithHarness(() => useCollectionLocalSources([collection.id]));

    expect(result.current.isLoading).toBe(true);
    expect(result.current.localSources).toEqual([]);
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.localSources).toEqual([]);
  });
});
