/**
 * Issue #4 (docs/lots-issue-4.md lot 4) — chaînage du dialogue « Quels fichiers
 * locaux embarquer ? » depuis le formulaire d'export.
 *
 * Le slot unique de l'`AlertDialogContext` démonte ce formulaire quand le
 * dialogue chaîné s'ouvre : la sélection est donc re-passée à une nouvelle
 * ouverture de `exportCollection` en voie différée (`deferredOptions`), seule
 * instance à exécuter l'export avec ses panneaux de bilan vivants. Ces tests
 * verrouillent les deux passes ; l'exécution réelle (ZIP, octets, plafond) est
 * celle des hooks, verrouillée dans
 * `src/hooks/data/collections/__tests__/localSourcesRoundTrip.test.tsx`.
 *
 * Frontières : les trois hooks de données sont mockés à leur frontière (pattern
 * `CollectionMetadataForm.test.tsx`) — détection locale = lecture des contents,
 * jamais du disque ; `useDialog` est bouché comme dans `ManifestCard.test.tsx`
 * (le contrat observé est ici la SUITE d'ouvertures, pas le dialogue réel).
 *
 * Verrous de la carte : chaînage déclenché quand il y a du local et ABSENT sur
 * collection purement distante (parcours strictement historique) ; Échap/
 * Annuler (résolution `undefined`) et bouton de repli → `includeLocalFiles:
 * false` ; sélection confirmée → sous-ensemble transmis ; voie différée =
 * export lancé au montage, sans nouveau chaînage.
 */
import { SourceWithContent } from '@/data/models/source/source';
import { ExportCollectionOptions } from '@/hooks/data/collections/useCollectionIO';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ExportCollectionForm from '../ExportCollectionForm';

const exportCollections =
  vi.fn<(ids: string[], options: ExportCollectionOptions) => Promise<void>>();
vi.mock('@/hooks/data/collections/useCollectionIO', () => ({
  useCollectionIO: () => ({ exportCollections }),
}));

vi.mock('@/hooks/data/collections/useCollections', () => ({
  useCollections: () => ({
    collections: [{ id: 'c1', name: 'Collection exportée' }],
  }),
}));

type LocalSourcesResult = { localSources: SourceWithContent[]; isLoading: boolean };
const { mockUseLocalSources } = vi.hoisted(() => ({
  mockUseLocalSources: vi.fn<(ids: string[]) => LocalSourcesResult>(),
}));
vi.mock('@/hooks/data/collections/useCollectionLocalSources', () => ({
  useCollectionLocalSources: (ids: string[]) => mockUseLocalSources(ids),
}));

const { openForm } = vi.hoisted(() => ({ openForm: vi.fn() }));
vi.mock('@/hooks/ui/useDialog', () => ({ default: () => ({ openForm }) }));

const DEFAULT_VALUES = {
  annotations: true,
  model: true,
  workers: true,
  workersScope: 'collection',
  manifest: false,
} as const;

/** Source locale minimale : seule `content.type` compte pour la détection. */
const LOCAL_SOURCE = {
  id: 'source-local',
  type: 'local',
  content: { id: 'content-local', type: 'local' },
} as unknown as SourceWithContent;

const setup = (props: Partial<{ deferredOptions: ExportCollectionOptions }> = {}) => {
  const formRef = createRef<HTMLFormElement>();
  const setCanSubmit = vi.fn();
  render(
    <ExportCollectionForm
      formRef={formRef}
      setCanSubmit={setCanSubmit}
      collectionIds={['c1']}
      {...props}
    />,
  );
  return { formRef, setCanSubmit };
};

beforeEach(() => {
  vi.clearAllMocks();
  mockUseLocalSources.mockReturnValue({ localSources: [], isLoading: false });
  openForm.mockResolvedValue(undefined);
});

describe('ExportCollectionForm — chaînage du dialogue de fichiers locaux (lot 4)', () => {
  it('collection purement distante : export direct sans étape ni prompt (parcours historique)', async () => {
    const { formRef } = setup();

    fireEvent.submit(formRef.current!);

    await waitFor(() => expect(exportCollections).toHaveBeenCalledTimes(1));
    expect(exportCollections).toHaveBeenCalledWith(['c1'], DEFAULT_VALUES);
    expect(openForm).not.toHaveBeenCalled();
  });

  it('sources locales présentes : enchaîne le dialogue de sélection puis délègue la sélection à la voie différée', async () => {
    const selection = { 'source-local': ['page_1.png'] };
    mockUseLocalSources.mockReturnValue({ localSources: [LOCAL_SOURCE], isLoading: false });
    openForm.mockImplementation((name: string) =>
      name === 'exportLocalFiles'
        ? Promise.resolve({ includeLocalFiles: true, selection })
        : undefined,
    );
    const { formRef } = setup();

    fireEvent.submit(formRef.current!);

    await waitFor(() =>
      expect(openForm).toHaveBeenCalledWith('exportLocalFiles', { collectionIds: ['c1'] }),
    );
    // Cette instance ne lance PAS l'export : elle est démontée par le dialogue
    // chaîné (slot unique), l'exécution appartient à la réouverture différée.
    expect(exportCollections).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(openForm).toHaveBeenCalledWith('exportCollection', {
        collectionIds: ['c1'],
        deferredOptions: {
          ...DEFAULT_VALUES,
          includeLocalFiles: true,
          localFilesSelection: selection,
        },
      }),
    );
  });

  it('dialogue chaîné fermé sans résolution (Échap/Annuler) : repli « sans les fichiers locaux » (plan §6)', async () => {
    mockUseLocalSources.mockReturnValue({ localSources: [LOCAL_SOURCE], isLoading: false });
    openForm.mockResolvedValue(undefined);
    const { formRef } = setup();

    fireEvent.submit(formRef.current!);

    await waitFor(() =>
      expect(openForm).toHaveBeenCalledWith('exportCollection', {
        collectionIds: ['c1'],
        deferredOptions: { ...DEFAULT_VALUES, includeLocalFiles: false },
      }),
    );
    expect(exportCollections).not.toHaveBeenCalled();
  });

  it('bouton de repli du dialogue chaîné : includeLocalFiles false, sans carte de sélection', async () => {
    mockUseLocalSources.mockReturnValue({ localSources: [LOCAL_SOURCE], isLoading: false });
    openForm.mockImplementation((name: string) =>
      name === 'exportLocalFiles' ? Promise.resolve({ includeLocalFiles: false }) : undefined,
    );
    const { formRef } = setup();

    fireEvent.submit(formRef.current!);

    await waitFor(() =>
      expect(openForm).toHaveBeenCalledWith('exportCollection', {
        collectionIds: ['c1'],
        deferredOptions: { ...DEFAULT_VALUES, includeLocalFiles: false },
      }),
    );
  });

  it('voie différée : lance l’export avec les options reçues, sans champs ni nouveau chaînage', async () => {
    const deferredOptions: ExportCollectionOptions = {
      ...DEFAULT_VALUES,
      includeLocalFiles: true,
      localFilesSelection: { 'source-local': ['page_1.png'] },
    };
    const { formRef, setCanSubmit } = setup({ deferredOptions });

    await waitFor(() => expect(exportCollections).toHaveBeenCalledTimes(1));
    expect(exportCollections).toHaveBeenCalledWith(['c1'], deferredOptions);
    expect(openForm).not.toHaveBeenCalled();
    // Le formulaire de configuration n'est plus rendu et le bouton du dialogue
    // est neutralisé (il n'y a rien à resoumettre).
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(setCanSubmit).toHaveBeenLastCalledWith(false);
    expect(formRef.current).toBeNull(); // aucune soumission résiduelle possible
  });

  it('détection en cours : le bouton de confirmation est verrouillé, l’export ne peut pas partir sans chaînage', async () => {
    mockUseLocalSources.mockReturnValue({ localSources: [], isLoading: true });
    const { setCanSubmit } = setup();

    await waitFor(() => expect(setCanSubmit).toHaveBeenLastCalledWith(false));
    expect(exportCollections).not.toHaveBeenCalled();
  });
});
