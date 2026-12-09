import AddCardButton from '@/components/common/AddCardButton';
import AsyncState from '@/components/common/AsyncState';
import useLiveSources from '@/hooks/data/sources/useLiveSources';
import useSources from '@/hooks/data/sources/useSources';
import useDialog from '@/hooks/ui/useDialog';
import useReducedMotion from '@/hooks/ui/useReducedMotion';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { ManifestCard } from './ManifestCard';

const IIIFSourcesDashboard = () => {
  const { t } = useTranslation();
  const reducedMotion = useReducedMotion();
  const [searchParams] = useSearchParams();
  const { openForm } = useDialog();
  const { remoteSources, isLoadingRemoteSources } = useLiveSources();
  const { getSourceByUrl } = useSources();
  const [lastManifestAddedId, setLastManifestAddedId] = useState<string | null>(null);
  const highlightedNodeRef = useRef<HTMLDivElement | null>(null);
  // id déjà centré : le centrage ne se rejoue que pour une nouvelle cible.
  const centeredIdRef = useRef<string | null>(null);

  const url = searchParams.get('url');
  // If a URL is provided in the query parameters,
  // if the url is valid and is already used in the library, we select the corresponding source in the dashboard.
  // If the url is valid and is not already used in the library, we open the form to add a new manifest with the provided URL.
  const { data: sourceFromUrl } = useQuery({
    // `getSourceByUrl` est recréée à chaque rendu : hachée en `null`, elle est neutre dans
    // la clé (motif déjà consigné dans useThumbnail) ; seule `url` pilote la requête.
    queryKey: ['sourceByUrl', url, getSourceByUrl],
    queryFn: async () => {
      const result = await getSourceByUrl(url ?? '');
      return result.ok ? result.value : null;
    },
    // pas d'url n'est pas une recherche à lancer sur une chaîne vide
    enabled: url !== null,
  });

  // La carte à sélectionner : celle qui vient d'être ajoutée, sinon celle désignée par l'url.
  const highlightedSourceId = lastManifestAddedId ?? sourceFromUrl?.id ?? null;

  /*
   * Le centrage est déclenché par un effet et non par l'attachement de la ref : un rappel
   * de ref ne part qu'une fois (changement de prop ou montage), alors qu'ici la carte cible
   * peut manquer au rendu comme être déjà rendue quand l'id arrive. L'effet est rejoué à
   * chaque émission de la liste tant que la cible n'a pas été centrée.
   */
  useEffect(() => {
    if (highlightedSourceId === null || centeredIdRef.current === highlightedSourceId) return;

    const node = highlightedNodeRef.current;
    // carte pas encore rendue : on ne marque rien, la prochaine émission de la liste rejouera
    if (node === null) return;

    node.scrollIntoView({
      behavior: reducedMotion ? 'instant' : 'smooth',
      block: 'center',
      inline: 'nearest',
    });
    centeredIdRef.current = highlightedSourceId;
  }, [highlightedSourceId, remoteSources, reducedMotion]);

  const onManifestAdded = (newSourceId: string) => {
    centeredIdRef.current = null; // un ajout explicite doit toujours ramener la carte au centre
    setLastManifestAddedId(newSourceId);
  };

  return (
    <div className='flex h-full min-h-0 flex-col'>
      <div className='flex h-full flex-wrap content-start gap-2 overflow-y-auto'>
        {/* max-h-[70vh] */}
        <AddCardButton
          className='w-180px h-60'
          iconSize={48}
          label={t('btn_add_pdf')}
          onClick={() => {
            void openForm('openManifest', {}).then((sourceId) => {
              if (sourceId !== undefined) onManifestAdded(sourceId);
            });
          }}
        />
        <AsyncState
          isLoading={isLoadingRemoteSources}
          isEmpty={remoteSources.length === 0}
          emptyMessage={t('info_no_remote_sources')}
        >
          {remoteSources.map((source) => {
            const isHighlighted = source.id === highlightedSourceId;
            return (
              <ManifestCard
                cardRef={
                  isHighlighted
                    ? (node) => {
                        highlightedNodeRef.current = node;
                      }
                    : undefined
                }
                key={source.id}
                source={source}
                isHighlighted={isHighlighted}
              />
            );
          })}
        </AsyncState>
      </div>
    </div>
  );
};

export default IIIFSourcesDashboard;
