import { cardSelection } from '@/components/common/cardSelection';
import { useAlertDialogContext } from '@/components/reducers/useAlertDialogContext';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter } from '@/components/ui/card';
import { Source } from '@/data/models/source/source';
import useBlob from '@/hooks/data/sources/useBlob';
import useSource from '@/hooks/data/sources/useSource';
import useSources from '@/hooks/data/sources/useSources';
import useDialog from '@/hooks/ui/useDialog';
import useIsDarkImage from '@/hooks/ui/useIsDarkImage';
import { CorpusenseRoutes } from '@/hooks/useAppNavigation';
import { cn } from '@/lib/utils';
import { ClipboardCopy, Clock, Cloud, Layers, Pen, Trash2, UploadCloud } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

interface ManifestCardProps {
  source: Source;
  isHighlighted: boolean;
  /** Autre carte surlignée ailleurs : floute la carte pour porter le regard sur la cible. */
  isDimmed?: boolean;
  cardRef?: (node: HTMLDivElement | null) => void;
}

export function ManifestCard({
  source,
  isHighlighted,
  isDimmed = false,
  cardRef,
}: ManifestCardProps) {
  const { t } = useTranslation();
  const { openDialog } = useAlertDialogContext();
  const { openForm, openSourceUsageList } = useDialog();
  const { removeSourceFromLibrary } = useSources();
  const { thumbUrl } = useBlob(source.thumbnailBlobId);
  const { sourceWithContent, usedByCollections } = useSource(source.id);
  const isDarkImage = useIsDarkImage(thumbUrl);

  const handleShowCollections: React.MouseEventHandler<HTMLButtonElement> = (event) => {
    event.stopPropagation();
    openSourceUsageList(usedByCollections);
  };

  const handleRemoveSource: React.MouseEventHandler<HTMLButtonElement> = (event) => {
    event.stopPropagation();
    const isLocalSource = sourceWithContent?.content.type === 'local';
    const isUsedDescription =
      usedByCollections.length > 0
        ? t('description_delete_source_used', { count: usedByCollections.length })
        : '';
    const description = isLocalSource
      ? t('description_delete_local_source')
      : t('description_delete_remote_source');
    const fullDescription = isUsedDescription ? `${isUsedDescription} ${description}` : description;
    openDialog({
      title: t('title_are_you_sure'),
      description: fullDescription,
      onConfirm: {
        message: t('btn_yes'),
        action: () => void removeSourceFromLibrary(source.id),
      },
    });
  };

  const handleUploadToCloud: React.MouseEventHandler<HTMLButtonElement> = (event) => {
    event.stopPropagation();
    void openForm('uploadSource', { sourceId: source.id });
  };

  const handleEditSource: React.MouseEventHandler<HTMLButtonElement> = (event) => {
    event.stopPropagation();
    if (sourceWithContent !== undefined) {
      void openForm('openManifest', { existingSource: sourceWithContent });
    }
  };

  const handleCopyToClipBoard: React.MouseEventHandler<HTMLButtonElement> = (event) => {
    event.stopPropagation();
    if (
      sourceWithContent?.content.type === 'local' &&
      sourceWithContent.content.githubManifestUrl !== undefined
    ) {
      void navigator.clipboard.writeText(sourceWithContent.content.githubManifestUrl);
    }
  };

  return (
    <Card
      ref={cardRef}
      className={cn(
        'card-file relative flex min-w-40 flex-col overflow-hidden bg-primary',
        cardSelection,
        isDimmed && 'blur-xs',
      )}
      data-state={isHighlighted ? 'selected' : 'unselected'}
      style={{
        backgroundImage: thumbUrl !== null ? `url(${thumbUrl})` : undefined,
        backgroundSize: 'cover', // couvre tout le card
        backgroundPosition: 'center', // centre l'image
        backgroundRepeat: 'no-repeat', // évite la répétition
      }}
    >
      <CardContent
        className={cn(
          'pointer-events-none relative flex min-h-0 flex-1 flex-col items-end justify-end rounded-t-xl p-2',
          isDarkImage
            ? 'bg-sidebar/60 text-sidebar-foreground'
            : 'bg-primary/60 text-secondary-foreground',
        )}
      >
        {/* Lien limité à la zone de contenu : les clics sur le footer ne naviguent plus.
            Le title est porté par le lien, seule cible du survol au-dessus du contenu. */}
        <Link
          to={`/${CorpusenseRoutes.MANIFEST}?manifestId=${source.id}`}
          aria-label={source.name}
          title={source.name}
          className='pointer-events-auto absolute inset-0 z-10 rounded-t-xl focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset'
        />
        <h3 className='font-bold wrap-anywhere'>{source.name}</h3>
        <div className='flex items-center space-x-2 text-sm'>
          <Layers size={14} /> <span>{source.pageCount} Pages</span>
        </div>
        {sourceWithContent?.content.type === 'local' && (
          <>
            <div className='flex items-center space-x-2 text-sm'>
              <Clock size={14} /> <span>{new Date().toLocaleDateString()}</span>
            </div>
            {sourceWithContent.content.githubManifestUrl !== undefined && (
              <Button
                type='button'
                variant='ghost'
                size='soft'
                className='pointer-events-auto relative z-20 h-auto gap-2 p-0 text-sm'
                title={sourceWithContent.content.githubManifestUrl}
                aria-label={t('menu_copy_clipboard')}
                onClick={handleCopyToClipBoard}
              >
                <Cloud size={14} /> <span className='truncate'>{t('info_manifest_online')}</span>
                <ClipboardCopy size={14} />
              </Button>
            )}
          </>
        )}
      </CardContent>
      <CardFooter className='pointer-events-none relative z-20 flex shrink-0 justify-between rounded-b-xl bg-primary p-2'>
        <Button
          type='button'
          variant='ghost'
          size='icon'
          className='pointer-events-auto h-7 w-7 text-info'
          onClick={handleShowCollections}
          title={t('info_manifest_collections', { count: usedByCollections.length })}
        >
          {usedByCollections.length}
        </Button>
        <Button
          type='button'
          variant='ghost'
          size='icon'
          onClick={handleEditSource}
          className='pointer-events-auto h-7 w-7'
          title={t('btn_edit_source')}
          aria-label={t('btn_edit_source')}
          disabled={sourceWithContent === undefined}
        >
          <Pen size={20} className='text-success' />
        </Button>
        <Button
          type='button'
          variant='ghost'
          size='icon'
          onClick={handleUploadToCloud}
          title={t('btn_upload_to_cloud')}
          aria-label={t('btn_upload_to_cloud')}
          className='pointer-events-auto h-7 w-7 text-info'
        >
          <UploadCloud size={16} />
        </Button>
        <Button
          type='button'
          variant='ghost'
          size='icon'
          onClick={handleRemoveSource}
          className='pointer-events-auto h-7 w-7'
          title={t('btn_delete_source')}
          aria-label={t('btn_delete_source')}
        >
          <Trash2 size={20} className='text-destructive' />
        </Button>
      </CardFooter>
    </Card>
  );
}
