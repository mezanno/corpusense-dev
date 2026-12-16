import { SourceWithContent } from '@/data/models/source/source';
import {
  getCollectionRepository,
  getSourceRepository,
} from '@/data/repositories/indexeddb/dbFactory';
import { useQuery } from '@tanstack/react-query';

export const QUERY_KEY_COLLECTION_LOCAL_SOURCES = 'collectionLocalSources';

const EMPTY_SOURCES: SourceWithContent[] = [];

/**
 * Issue #4 (docs/plan-issue-4.md §4.1, docs/lots-issue-4.md lot 3) — les sources
 * LOCALES référencées par un ensemble de collections (union dédupliquée de
 * leurs contenus), avec leur content persisté (manifeste + poignée
 * `localFile`). Simple lecture de la base (collisions d'ids entre collections
 * dédupliquées, sources distantes et lignes manquantes écartées) : AUCUNE
 * lecture disque ici — c'est le composant consommateur (`ExportLocalFilesForm`)
 * qui passe par `getFile` et l'inventaire référencé (`collectReferencedLocalFiles`).
 */
export const useCollectionLocalSources = (collectionIds: string[]) => {
  const { data, isLoading, error } = useQuery<SourceWithContent[], Error>({
    queryKey: [QUERY_KEY_COLLECTION_LOCAL_SOURCES, collectionIds],
    queryFn: async () => {
      const collectionRepository = getCollectionRepository();
      const sourceRepository = getSourceRepository();
      const sourceIds = new Set<string>();
      for (const collectionId of collectionIds) {
        const idsResult = await collectionRepository.getSourceIdsByCollectionId(collectionId);
        if (idsResult.ok) {
          idsResult.value.forEach((sourceId) => sourceIds.add(sourceId));
        }
      }
      const localSources: SourceWithContent[] = [];
      for (const sourceId of sourceIds) {
        const sourceResult = await sourceRepository.getById(sourceId);
        if (!sourceResult.ok) {
          continue;
        }
        const contentResult = await sourceRepository.getContentById(sourceId);
        if (!contentResult.ok) {
          continue;
        }
        const source: SourceWithContent = {
          ...sourceResult.value,
          content: contentResult.value,
        };
        if (source.content.type === 'local') {
          localSources.push(source);
        }
      }
      return localSources;
    },
  });

  return { localSources: data ?? EMPTY_SOURCES, isLoading, error };
};
