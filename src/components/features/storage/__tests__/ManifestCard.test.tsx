import type { Source } from '@/data/models/source/source';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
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
vi.mock('@/hooks/ui/useDialog', () => ({ default: () => ({ openForm: vi.fn() }) }));

describe('ManifestCard', () => {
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
});
