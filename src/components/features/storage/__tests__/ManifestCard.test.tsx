import type { Source } from '@/data/models/source/source';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ManifestCard } from '../ManifestCard';

vi.mock('@/components/reducers/useAlertDialogContext', () => ({
  useAlertDialogContext: () => ({ openDialog: vi.fn() }),
}));
vi.mock('@/hooks/data/sources/useSources', () => ({
  default: () => ({ removeSourceFromLibrary: vi.fn() }),
}));
vi.mock('@/hooks/data/sources/useSource', () => ({
  default: () => ({ sourceWithContent: undefined, usedByCollections: ['c1', 'c2'] }),
}));
vi.mock('@/hooks/data/sources/useBlob', () => ({ default: () => ({ thumbUrl: null }) }));
vi.mock('@/hooks/ui/useIsDarkImage', () => ({ default: () => false }));
const { openForm, openSourceUsageList } = vi.hoisted(() => ({
  openForm: vi.fn(),
  openSourceUsageList: vi.fn(),
}));
vi.mock('@/hooks/ui/useDialog', () => ({
  default: () => ({ openForm, openSourceUsageList }),
}));

describe('ManifestCard', () => {
  // Les bouchons de `useDialog` sont partagés par le module (fabrique `vi.hoisted`) :
  // le premier test ci-dessous clique déjà le bouton de comptage.
  beforeEach(() => {
    openForm.mockClear();
    openSourceUsageList.mockClear();
  });

  it('displays the collection count without navigating or propagating its click', async () => {
    const source: Source = {
      id: 'source-1',
      name: 'Manifest',
      type: 'remote',
      pageCount: 2,
      thumbnailBlobId: 'thumbnail',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const onClick = vi.fn();
    render(
      <MemoryRouter>
        <div onClick={onClick}>
          <ManifestCard source={source} isHighlighted={false} />
        </div>
      </MemoryRouter>,
    );

    const count = screen.getByRole('button', { name: '2' });
    expect(count).toHaveAttribute('title', 'info_manifest_collections');
    expect(screen.getByRole('link', { name: 'Manifest' })).toHaveAttribute(
      'href',
      expect.stringContaining('manifestId=source-1'),
    );
    await userEvent.click(count);
    expect(onClick).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: 'Manifest' })).toBeInTheDocument();
  });

  it('opens the popup listing the collections that use the source', async () => {
    const user = userEvent.setup();
    const source: Source = {
      id: 'source-1',
      name: 'Manifest',
      type: 'remote',
      pageCount: 2,
      thumbnailBlobId: 'thumbnail',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    render(
      <MemoryRouter>
        <ManifestCard source={source} isHighlighted={false} />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: '2' }));

    // Les identifiants résolus par `useSource` sont passés tels quels au dialogue.
    expect(openSourceUsageList).toHaveBeenCalledExactlyOnceWith(['c1', 'c2']);
  });
});
