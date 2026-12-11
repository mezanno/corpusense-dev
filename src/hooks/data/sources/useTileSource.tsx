import { getFile, getImage } from '@/data/utils/canvas';
import { getErrorMessage } from '@/utils/utils';
import { Canvas, ImageService } from '@iiif/presentation-3';
import { Cozy } from 'cozy-iiif';
import { t } from 'i18next';
import { TileSource } from 'openseadragon';
import { useEffect, useMemo, useState } from 'react';
import useObjectUrl from './useObjectUrl';
import useSources from './useSources';

const normalizeIiifIds = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(normalizeIiifIds);
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]: [string, unknown]) => [
        key,
        (key === '@id' || key === 'id') && typeof entry === 'string'
          ? entry.replace(/^http:\/\//i, 'https://')
          : normalizeIiifIds(entry),
      ]),
    );
  }
  return value;
};

const fetchIiifInfoJson = async (url: string): Promise<unknown> => {
  const response = await fetch(url);
  if (!response.ok) {
    throw Error(`Failed to load IIIF info.json (${response.status}): ${url}`);
  }
  const info: unknown = await response.json();
  return normalizeIiifIds(info);
};

const useTileSource = ({ canvas, sourceId }: { canvas: Canvas; sourceId: string }) => {
  const key = JSON.stringify([sourceId, canvas.id, canvas.items]);
  // A return to a previous key is a new request, not the previous result.
  const generation = useMemo(() => ({}), [key]);
  const [result, setResult] = useState<{
    generation: object;
    source: TileSource[] | null;
    file: File | null;
    error: string | null;
  } | null>(null);
  const { getSourceWithContent } = useSources();
  const current = result?.generation === generation ? result : null;
  const objectUrl = useObjectUrl(current?.file);

  useEffect(() => {
    let active = true;
    const publish = (value: { source?: TileSource[]; file?: File; error?: string }) => {
      if (active) {
        setResult({
          generation,
          source: value.source ?? null,
          file: value.file ?? null,
          error: value.error ?? null,
        });
      }
    };
    const fetchSource = async () => {
      try {
        const sourceWithContentResult = await getSourceWithContent(sourceId);
        if (!active) return;
        if (!sourceWithContentResult.ok) {
          publish({ error: t('error_source_not_found') });
          return;
        }
        const sourceWithContent = sourceWithContentResult.value;
        const parsedManifest = Cozy.parse(sourceWithContent.content.manifest);

        if (sourceWithContent.content.type === 'local' && parsedManifest.type === 'manifest') {
          const cozyCanvas = parsedManifest.resource.canvases.find((c) => c.id === canvas.id);
          if (cozyCanvas === undefined) {
            publish({ error: `Canvas with id ${canvas.id} not found in manifest` });
            return;
          }
          const imageUrl = cozyCanvas.getImageURL();
          const file = await getFile(
            imageUrl,
            sourceWithContent.content.localFile.outputDirectoryHandle,
          );
          publish({ file });
        } else {
          const image = getImage(canvas);
          const service = image?.service?.[0] as ImageService | undefined;
          const serviceId = service?.['@id'] ?? service?.id;
          if (serviceId !== undefined) {
            const infoUrl = `${serviceId.replace(/\/+$/, '')}/info.json`;
            const info = await fetchIiifInfoJson(infoUrl);
            publish({ source: [info] as unknown as TileSource[] });
          } else if (image?.id !== undefined) {
            // Pas de service IIIF : ouvrir l'image directement (comportement d'avant e09ffca)
            if (image.id.startsWith('http')) {
              publish({ source: [{ type: 'image', url: image.id }] as unknown as TileSource[] });
            } else if (sourceWithContent.content.type === 'local') {
              const file = await getFile(
                image.id,
                sourceWithContent.content.localFile.outputDirectoryHandle,
              );
              publish({ file });
            } else {
              publish({ error: t('error_image_not_found') });
            }
          } else {
            publish({ error: t('error_image_not_found') });
          }
        }
      } catch (e) {
        if (active) {
          publish({ error: getErrorMessage(e) });
          console.error(e);
        }
      }
    };

    void fetchSource();
    return () => {
      active = false;
    };
  }, [generation]);

  const source = useMemo(
    () =>
      objectUrl !== null
        ? ([{ type: 'image', url: objectUrl }] as unknown as TileSource[])
        : (current?.source ?? null),
    [objectUrl, current?.source],
  );

  return { source, error: current?.error ?? null };
};

export default useTileSource;
