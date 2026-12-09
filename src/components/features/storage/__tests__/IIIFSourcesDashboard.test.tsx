import type { Source } from '@/data/models/source/source';
import { FunctionResult } from '@/utils/functionResult';
import { NotFoundError } from '@/utils/NotFoundError';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import IIIFSourcesDashboard from '../IIIFSourcesDashboard';

const { remoteSources, openForm, getSourceByUrl, scrollCalls, scrollIntoView } = vi.hoisted(() => {
  const scrolled: Array<{ sourceId: string | undefined; options: unknown }> = [];
  return {
    // liste live pilotee par chaque test
    remoteSources: { current: [] as Source[] },
    openForm: vi.fn(),
    getSourceByUrl: vi.fn(),
    scrollCalls: scrolled,
    scrollIntoView: vi.fn(function (this: HTMLElement, options: unknown) {
      scrolled.push({ sourceId: this.dataset.sourceId, options });
    }),
  };
});

vi.mock('@/hooks/data/sources/useLiveSources', () => ({
  default: () => ({ remoteSources: remoteSources.current, isLoadingRemoteSources: false }),
}));
vi.mock('@/hooks/data/sources/useSources', () => ({ default: () => ({ getSourceByUrl }) }));
vi.mock('@/hooks/ui/useDialog', () => ({ default: () => ({ openForm }) }));
vi.mock('@/hooks/ui/useReducedMotion', () => ({ default: () => false }));
// La carte est reduite a son role pour le dashboard : un noeud identifie par son id et son etat surligne.
vi.mock('../ManifestCard', () => ({
  ManifestCard: ({
    source,
    isHighlighted,
    isDimmed,
    cardRef,
  }: {
    source: Source;
    isHighlighted: boolean;
    isDimmed?: boolean;
    cardRef?: (node: HTMLDivElement | null) => void;
  }) => (
    <div
      data-source-id={source.id}
      data-testid={`card-${source.id}`}
      data-state={isHighlighted ? 'selected' : 'unselected'}
      data-dimmed={isDimmed ? 'dimmed' : 'plain'}
      ref={cardRef}
    />
  ),
}));

const CENTERING = { behavior: 'smooth', block: 'center', inline: 'nearest' };

// lookup en erreur : la url designe un manifeste absent de la bibliotheque.
const notInLibrary = (lookedUpUrl: string) =>
  FunctionResult.err(new NotFoundError({ entity: 'Source', id: lookedUpUrl }));

const ABSENT_URL = 'https://example.org/manifest/absent';

const source = (id: string): Source => ({
  id,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  name: `Manifeste ${id}`,
  type: 'remote',
  pageCount: 2,
  thumbnailBlobId: 'blob',
});

const tree = (search: string, queryClient: QueryClient): ReactElement => (
  <QueryClientProvider client={queryClient}>
    <MemoryRouter initialEntries={[`/iiifSources${search}`]}>
      <IIIFSourcesDashboard />
    </MemoryRouter>
  </QueryClientProvider>
);

const renderDashboard = (search = '') => {
  // Un QueryClient stable par rendu : le rerender simule une emission de la liste
  // live sans relancer la requete, tandis que `queryClient.refetchQueries` rejoue
  // le refetch de remise au focus (`staleTime` 0).
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(tree(search, queryClient));
  return {
    ...view,
    queryClient,
    refreshList: () => view.rerender(tree(search, queryClient)),
  };
};

describe('IIIFSourcesDashboard', () => {
  beforeEach(() => {
    scrollCalls.length = 0;
    remoteSources.current = [];
    getSourceByUrl.mockReset();
    openForm.mockReset();
    Element.prototype.scrollIntoView = scrollIntoView;
  });

  it('centre la carte de la source deja en bibliotheque que designe url', async () => {
    remoteSources.current = [source('a'), source('b')];
    getSourceByUrl.mockResolvedValue(FunctionResult.ok(source('b')));

    renderDashboard('?url=https://example.org/manifest/b');

    await waitFor(() =>
      expect(screen.getByTestId('card-b')).toHaveAttribute('data-state', 'selected'),
    );
    expect(screen.getByTestId('card-a')).toHaveAttribute('data-state', 'unselected');
    // une carte est surlignee : les autres sont floutees, pas la cible
    expect(screen.getByTestId('card-a')).toHaveAttribute('data-dimmed', 'dimmed');
    expect(screen.getByTestId('card-b')).toHaveAttribute('data-dimmed', 'plain');
    expect(scrollCalls).toEqual([{ sourceId: 'b', options: CENTERING }]);
    // deja en bibliotheque : le formulaire ne doit jamais s'ouvrir.
    expect(openForm).not.toHaveBeenCalled();
  });

  it('centre la carte que la liste live ne livre qu apres url', async () => {
    // la source est resolue par l'url, mais sa carte n'est pas encore rendue
    remoteSources.current = [source('a')];
    let resolveLookup: (result: unknown) => void = () => {};
    getSourceByUrl.mockReturnValue(
      new Promise((resolve) => {
        resolveLookup = resolve;
      }),
    );

    const { refreshList } = renderDashboard('?url=https://example.org/manifest/b');
    await waitFor(() => expect(getSourceByUrl).toHaveBeenCalledOnce());

    // l'id a centrer est connu avant que sa carte existe
    await act(async () => {
      resolveLookup(FunctionResult.ok(source('b')));
      await Promise.resolve();
    });
    expect(scrollCalls).toEqual([]);

    // la liste live livre enfin la carte attendue
    remoteSources.current = [source('a'), source('b')];
    refreshList();

    await waitFor(() => expect(scrollCalls).toEqual([{ sourceId: 'b', options: CENTERING }]));
  });

  it('centre la carte du manifeste ajoute depuis le formulaire', async () => {
    remoteSources.current = [source('a')];
    openForm.mockResolvedValue('b');

    const { refreshList } = renderDashboard();
    await userEvent.click(screen.getByRole('button', { name: 'btn_add_pdf' }));

    remoteSources.current = [source('a'), source('b')];
    refreshList();

    await waitFor(() =>
      expect(screen.getByTestId('card-b')).toHaveAttribute('data-state', 'selected'),
    );
    // la cible est surlignee : l'autre carte est floutee
    expect(screen.getByTestId('card-a')).toHaveAttribute('data-dimmed', 'dimmed');
    expect(scrollCalls).toEqual([{ sourceId: 'b', options: CENTERING }]);
  });

  it('ne cherche aucune source quand url est absent', async () => {
    remoteSources.current = [source('a')];

    renderDashboard();

    await waitFor(() => expect(screen.getByTestId('card-a')).toBeInTheDocument());
    expect(getSourceByUrl).not.toHaveBeenCalled();
    expect(openForm).not.toHaveBeenCalled();
    expect(screen.getByTestId('card-a')).toHaveAttribute('data-state', 'unselected');
    // aucune carte surlignee : rien ne doit etre floute
    expect(screen.getByTestId('card-a')).toHaveAttribute('data-dimmed', 'plain');
    expect(scrollCalls).toEqual([]);
  });

  it('ne recentre pas quand la liste bouge sans nouvelle cible', async () => {
    remoteSources.current = [source('a'), source('b')];
    getSourceByUrl.mockResolvedValue(FunctionResult.ok(source('b')));

    const { refreshList } = renderDashboard('?url=https://example.org/manifest/b');
    await waitFor(() => expect(scrollCalls).toHaveLength(1));

    // un renommage refait vivre la liste : le centrage ne doit pas voler le scroll en cours
    refreshList();
    await waitFor(() => expect(screen.getByTestId('card-b')).toBeInTheDocument());

    expect(scrollCalls).toHaveLength(1);
  });

  it('ouvre le formulaire openManifest avec initialUrl quand url est absente de la bibliotheque', async () => {
    remoteSources.current = [source('a')];
    getSourceByUrl.mockResolvedValue(notInLibrary(ABSENT_URL));
    openForm.mockResolvedValue(undefined);

    renderDashboard(`?url=${ABSENT_URL}`);

    await waitFor(() =>
      expect(openForm).toHaveBeenCalledWith('openManifest', { initialUrl: ABSENT_URL }),
    );
    expect(openForm).toHaveBeenCalledTimes(1);
    // aucune carte a surligner ni a centrer tant que le formulaire n'a rien resolu
    expect(screen.getByTestId('card-a')).toHaveAttribute('data-state', 'unselected');
    expect(screen.getByTestId('card-a')).toHaveAttribute('data-dimmed', 'plain');
    expect(scrollCalls).toEqual([]);
  });

  it('n ouvre pas le formulaire quand url nest pas une entree de manifeste valide', async () => {
    remoteSources.current = [source('a')];
    openForm.mockResolvedValue(undefined);
    let settleLookup: (result: unknown) => void = () => {};
    getSourceByUrl.mockReturnValue(
      new Promise((resolve) => {
        settleLookup = resolve;
      }),
    );

    renderDashboard('?url=bonjour');
    await waitFor(() => expect(getSourceByUrl).toHaveBeenCalledOnce());

    // la requete s'etablit en succes sur « absent » : le garde de validite doit bloquer l'ouverture.
    await act(async () => {
      settleLookup(notInLibrary('bonjour'));
      await Promise.resolve();
    });

    expect(openForm).not.toHaveBeenCalled();
  });

  it('n ouvre aucun formulaire quand la liste emet ou la requete refetch pour la meme url', async () => {
    remoteSources.current = [source('a')];
    getSourceByUrl.mockResolvedValue(notInLibrary(ABSENT_URL));
    openForm.mockResolvedValue(undefined);

    const { refreshList, queryClient } = renderDashboard(`?url=${ABSENT_URL}`);
    await waitFor(() =>
      expect(openForm).toHaveBeenCalledWith('openManifest', { initialUrl: ABSENT_URL }),
    );

    // refetch de remise au focus (`staleTime` 0) : la requete s'etablit une seconde
    // fois sur « absent », le garde par ref doit empecher toute re-ouverture.
    await act(async () => {
      await queryClient.refetchQueries({ type: 'all' });
    });
    await waitFor(() => expect(getSourceByUrl).toHaveBeenCalledTimes(2));

    // emission de la liste live par-dessus : toujours un seul appel.
    remoteSources.current = [source('a'), source('b')];
    refreshList();
    await waitFor(() => expect(screen.getByTestId('card-b')).toBeInTheDocument());

    expect(openForm).toHaveBeenCalledTimes(1);
  });

  it('centre la carte du manifeste ajoute depuis le formulaire ouvert par url', async () => {
    remoteSources.current = [source('a')];
    getSourceByUrl.mockResolvedValue(notInLibrary(ABSENT_URL));
    openForm.mockResolvedValue('b');

    const { refreshList } = renderDashboard(`?url=${ABSENT_URL}`);
    await waitFor(() => expect(openForm).toHaveBeenCalledTimes(1));

    // l'ajout est valide ailleurs : la liste live livre enfin la nouvelle carte.
    remoteSources.current = [source('a'), source('b')];
    refreshList();

    await waitFor(() =>
      expect(screen.getByTestId('card-b')).toHaveAttribute('data-state', 'selected'),
    );
    expect(scrollCalls).toEqual([{ sourceId: 'b', options: CENTERING }]);
  });
});
