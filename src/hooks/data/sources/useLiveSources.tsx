import { Source } from '@/data/models/source/source';
import {
  getCollectionRepository,
  getProjectRepository,
  getSourceLiveRepository,
  getSourceRepository,
} from '@/data/repositories/indexeddb/dbFactory';
import { useAppDispatch } from '@/hooks/hooks';
import i18n from '@/i18n';
import { pushError, pushInfo } from '@/state/reducers/events';
import { getErrorMessage } from '@/utils/utils';
import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo } from 'react';

const EMPTY_SOURCES: Source[] = [];

const useLiveSources = () => {
  const appDispatch = useAppDispatch();
  const sourceLiveRepository = useMemo(() => getSourceLiveRepository(), []);

  const remoteSourcesQuery = useLiveQuery(sourceLiveRepository.getAll('remote'), [
    sourceLiveRepository,
  ]);

  const localSourcesQuery = useLiveQuery(sourceLiveRepository.getAll('local'), [
    sourceLiveRepository,
  ]);

  const remoteSources: Source[] = remoteSourcesQuery ?? EMPTY_SOURCES;
  const localSources: Source[] = localSourcesQuery ?? EMPTY_SOURCES;

  const sourcesCount = useMemo(() => {
    return {
      remote: remoteSources.length,
      local: localSources.length,
    };
  }, [remoteSources, localSources]);

  const removeUnusedSources = async () => {
    const collectionRepository = getCollectionRepository();
    const projects = await getProjectRepository().getAll();
    const projectSourceIds = new Set(projects.flatMap((project) => project.sources));

    const unusedRemoteSourceIds = await Promise.all(
      remoteSources.map(async (source) => {
        if (projectSourceIds.has(source.id)) return null;
        const collectionIds = await collectionRepository.getCollectionIdsBySourceId(source.id);

        return collectionIds.length === 0 ? source.id : null;
      }),
    );

    const filteredRemoteSourceIds = unusedRemoteSourceIds.filter((id): id is string => id !== null);
    const sourceRepository = getSourceRepository();
    const result = await sourceRepository.deleteByIds(filteredRemoteSourceIds);
    if (result.ok) {
      appDispatch(
        pushInfo(i18n.t('toast_source_deleted', { count: filteredRemoteSourceIds.length })),
      );
    } else {
      appDispatch(pushError(getErrorMessage(result.error)));
    }
  };

  return {
    remoteSources,
    localSources,
    isLoadingRemoteSources: remoteSourcesQuery === undefined,
    isLoadingLocalSources: localSourcesQuery === undefined,
    sourcesCount,
    removeUnusedSources,
  };
};

export default useLiveSources;
