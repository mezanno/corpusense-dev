import { getCollectionRepository } from '@/data/repositories/indexeddb/dbFactory';
import {
  countLiveQuerySubscribers,
  renderHookWithHarness,
  resetTestDbBeforeEach,
} from '@/hooks/__tests__/harness';
import { act, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useCollections } from '../useCollections';

resetTestDbBeforeEach();

describe('useCollections — réactivité des écritures repository', () => {
  it('reflète insertion, modification et suppression puis libère ses abonnements', async () => {
    const repository = getCollectionRepository();
    const baseline = countLiveQuerySubscribers();
    const { result, unmount } = renderHookWithHarness(() => useCollections());
    try {
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.collections).toEqual([]);
      expect(countLiveQuerySubscribers()).toBeGreaterThan(baseline);

      const created = await act(() =>
        repository.create({ name: 'Initiale', tags: [], content: [], contentSize: 0 }),
      );
      expect(created.ok).toBe(true);
      if (!created.ok) throw created.error;
      const id = created.value.id;
      await waitFor(() => expect(result.current.getCollectionById(id)?.name).toBe('Initiale'));

      await act(() => repository.update(id, { name: 'Modifiée', tags: [], content: [] }));
      await waitFor(() => expect(result.current.getCollectionById(id)?.name).toBe('Modifiée'));

      const deleted = await act(() => repository.deleteById(id));
      expect(deleted.ok).toBe(true);
      await waitFor(() => expect(result.current.getCollectionById(id)).toBeUndefined());
    } finally {
      unmount();
    }
    expect(countLiveQuerySubscribers()).toBe(baseline);
  });
});
