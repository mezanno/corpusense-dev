import type { Source } from '@/data/models/source/source';
import { FunctionResult } from '@/utils/functionResult';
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
    cardRef,
  }: {
    source: Source;
    isHighlighted: boolean;
    cardRef?: (node: HTMLDivElement | null) => void;
  }) => (
    <div
      data-source-id={source.id}
      data-testid={`card-${source.id}`}
      data-state={isHighlighted ? 'selected' : 'unselected'}
      ref={cardRef}
    />
  ),
}));

const CENTERING = { behavior: 'smooth', block: 'center', inline: 'nearest' };

const source = (id: string): Source => ({
  id,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  name: `Manifeste ${id}`,
  type: 'remote',
  pageCount: 2,
  thumbnailBlobId: 'blob',
});

const tree = (search: string): ReactElement => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[`/iiifSources${search}`]}>
      <IIIFSourcesDashboard />
    </MemoryRouter>
  </QueryClientProvider>
);

const renderDashboard = (search = '') => {
  const view = render(tree(search));
  return { ...view, refreshList: () => view.rerender(tree(search)) };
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
    expect(scrollCalls).toEqual([{ sourceId: 'b', options: CENTERING }]);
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
    expect(scrollCalls).toEqual([{ sourceId: 'b', options: CENTERING }]);
  });

  it('ne cherche aucune source quand url est absent', async () => {
    remoteSources.current = [source('a')];

    renderDashboard();

    await waitFor(() => expect(screen.getByTestId('card-a')).toBeInTheDocument());
    expect(getSourceByUrl).not.toHaveBeenCalled();
    expect(screen.getByTestId('card-a')).toHaveAttribute('data-state', 'unselected');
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
});
