import { CollectionDetails } from '@/data/models/collection/collection';
import { getCollectionLiveRepository } from '@/data/repositories/indexeddb/dbFactory';
import { getFile } from '@/data/utils/canvas';
import { useLiveQuery } from 'dexie-react-hooks';
import { createContext, useCallback, useContext, useMemo, useState } from 'react';

type CollectionContextValue = {
  collectionId: string | null;
  setCollectionId: (collectionId: string | null) => void;
  openedCollections: CollectionDetails[];
  openCollection: (collectionId: string) => void;
  removeFromOpenedCollections: (id: string) => void;
  getLocalObjectUrl: (path: string, handle: FileSystemDirectoryHandle) => Promise<string>;
  localUrlRevision: number;
};

const CollectionContext = createContext<CollectionContextValue | undefined>(undefined);

type Props = {
  children: React.ReactNode;
};

export const CollectionProvider = ({ children }: Props) => {
  const [collectionId, setCollectionId] = useState<string | null>(null);
  const [openedIds, setOpenedIds] = useState<string[]>([]);
  const collectionLiveRepository = useMemo(() => getCollectionLiveRepository(), []);
  const [localUrlObjectsMap, setLocalUrlObjectsMap] = useState<Record<string, string>>({});
  // Génération des URLs objet locales : incrémentée à chaque révocation. Les URLs révoquées
  // restent valides en chaîne dans le cache react-query de `useThumbnail` (staleTime 10 min) :
  // ce compteur, sérialisable, est leur seul invalideur dans la queryKey (une identité de
  // fonction dans une clé se hache en `null` et ne change rien).
  const [localUrlRevision, setLocalUrlRevision] = useState(0);

  const openedCollections = useLiveQuery(
    collectionLiveRepository.getAllDetailsByIds(openedIds),
    [openedIds],
    [] as CollectionDetails[],
  );

  const openCollection = useCallback(
    (id: string) => {
      setOpenedIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
      setCollectionId(id);
      //clear the local url objects map (and revoke url objects) when opening a new collection to avoid keeping urls of previous collection that might not be relevant anymore
      const revoked = Object.values(localUrlObjectsMap);
      revoked.forEach((url) => URL.revokeObjectURL(url));
      setLocalUrlObjectsMap({});
      // Les caches qui détiennent ces URLs (useThumbnail) ne peuvent pas être invalidés
      // d'ici : seul le bump, porté par la queryKey, force à les recharger.
      if (revoked.length > 0) setLocalUrlRevision((r) => r + 1);
    },
    [localUrlObjectsMap],
  );

  const removeFromOpenedCollections = useCallback(
    (id: string) => {
      setOpenedIds((prev) => prev.filter((openedId) => openedId !== id));
      if (collectionId === id) setCollectionId(null);
    },
    [collectionId],
  );

  const getLocalObjectUrl = useCallback(
    async (path: string, handle: FileSystemDirectoryHandle) => {
      if (localUrlObjectsMap[path]) return localUrlObjectsMap[path];

      const url = URL.createObjectURL(await getFile(path, handle));
      setLocalUrlObjectsMap((prev) => ({ ...prev, [path]: url }));
      return url;
    },
    [localUrlObjectsMap],
  );

  const value: CollectionContextValue = {
    collectionId,
    setCollectionId,
    openedCollections,
    openCollection,
    removeFromOpenedCollections,
    getLocalObjectUrl,
    localUrlRevision,
  };

  return <CollectionContext.Provider value={value}>{children}</CollectionContext.Provider>;
};

export const useCollectionContext = () => {
  const context = useContext(CollectionContext);
  if (context === undefined) {
    throw new Error('useCollectionContext must be used within a CollectionProvider');
  }
  return context;
};
