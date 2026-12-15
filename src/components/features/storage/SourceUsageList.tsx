import { useAlertDialogContext } from '@/components/reducers/useAlertDialogContext';
import { Button } from '@/components/ui/button';
import { useCollections } from '@/hooks/data/collections/useCollections';
import useAppNavigation from '@/hooks/useAppNavigation';
import { useTranslation } from 'react-i18next';

/** Collections référencant une source, résolues depuis les identifiants passés par l'appelant. */
const SourceUsageList = ({ collectionIds }: { collectionIds: string[] }) => {
  const { t } = useTranslation();
  const { collections, isLoading } = useCollections();
  const { closeDialog } = useAlertDialogContext();
  const navigation = useAppNavigation();

  // Le live query de `useCollections` n'a pas encore émis : l'état vide serait mensonger.
  if (isLoading) {
    return null;
  }

  const usingCollections = collections.filter((collection) =>
    collectionIds.includes(collection.id),
  );

  if (usingCollections.length === 0) {
    return <div>{t('info_source_not_used')}</div>;
  }

  const handleSelect = (collectionId: string) => {
    closeDialog();
    void navigation.goToCollectionInspector(collectionId);
  };

  return (
    <ul className='flex max-h-80 flex-col gap-1 overflow-y-auto'>
      {usingCollections.map((collection) => (
        <li key={collection.id}>
          <Button
            variant='soft'
            size='soft'
            className='w-full justify-start text-left'
            onClick={() => handleSelect(collection.id)}
          >
            {collection.name}
          </Button>
        </li>
      ))}
    </ul>
  );
};

export default SourceUsageList;
