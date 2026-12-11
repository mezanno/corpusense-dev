import manifestFixture from '@/__tests__/manifest.json';
import GalleryThumbnail from '@/components/common/GalleryThumbnail';
import { AddSourceDTO } from '@/data/models/source/source.dto';
import { getSourceRepository } from '@/data/repositories/indexeddb/dbFactory';
import { getFile } from '@/data/utils/canvas';
import {
  createHarnessQueryClient,
  renderHookWithHarness,
  resetTestDbBeforeEach,
} from '@/hooks/__tests__/harness';
import { useFSHandleStore } from '@/state/zustand/useFSHandleStore';
import { Canvas } from '@iiif/presentation-3';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import useThumbnail from '../useThumbnail';
import useTileSource from '../useTileSource';

const fileA = new File(['a'], 'a.png', { type: 'image/png' });
const fileB = new File(['b'], 'b.png', { type: 'image/png' });
const manifest = structuredClone(manifestFixture);
manifest.items[0].items[0].items[0].body.id = 'folder/image.png';
manifest.items[0].items[0].items[0].body.service = [];
const canvas = {
  ...manifest.items[0],
  thumbnail: [{ id: 'folder/image.png', type: 'Image' }],
} as unknown as Canvas;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

resetTestDbBeforeEach();

describe('local object URL ownership', () => {
  let client: QueryClient;
  let sourceA: string;
  let sourceB: string;
  let created: Map<string, Blob | MediaSource>;
  let revoked: string[];
  let readFile: ReturnType<typeof vi.fn<() => Promise<File>>>;

  // fake-indexeddb cannot clone handle methods; getFile falls back to this
  // File System Access boundary via the real Zustand store.
  beforeEach(async () => {
    client = createHarnessQueryClient();
    readFile = vi.fn<() => Promise<File>>().mockResolvedValue(fileA);
    const handle = {
      name: 'folder',
      queryPermission: vi.fn(async () => 'granted'),
      getFileHandle: vi.fn(async () => ({ getFile: readFile })),
    } as unknown as FileSystemDirectoryHandle;
    useFSHandleStore.setState({ directoryHandles: [handle] });
    const seed = async () => {
      const result = await getSourceRepository().add({
        type: 'local',
        name: 'Local',
        pageCount: manifest.items.length,
        thumbnailBlob: new Blob(['thumbnail']),
        manifest,
        localFile: {
          outputDirectoryHandle: {} as FileSystemDirectoryHandle,
          timestamp: 0,
          manifestName: 'manifest.json',
          folderName: 'folder',
        },
      } as unknown as AddSourceDTO);
      if (!result.ok) throw result.error;
      return result.value.id;
    };
    sourceA = await seed();
    sourceB = await seed();
    created = new Map();
    revoked = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      const url = `blob:test-${created.size + 1}`;
      created.set(url, blob);
      return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => revoked.push(url));
  });

  afterEach(() => {
    client.clear();
    useFSHandleStore.setState({ directoryHandles: [] });
    vi.restoreAllMocks();
  });

  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const thumbnail = (sourceId: string) =>
    renderHookWithHarness(() => useThumbnail({ canvas, sourceId }), {
      wrapper,
    });

  it('shares cached file data, not URL ownership, across consumers and remounts', async () => {
    const first = thumbnail(sourceA);
    const second = thumbnail(sourceA);
    await waitFor(() => expect(first.result.current.thumbnail[0]?.id).toMatch(/^blob:test-/));
    await waitFor(() => expect(second.result.current.thumbnail[0]?.id).toMatch(/^blob:test-/));
    const urlA = first.result.current.thumbnail[0].id;
    const urlB = second.result.current.thumbnail[0].id;
    expect(urlA).not.toBe(urlB);
    expect(readFile).toHaveBeenCalledTimes(1);
    first.unmount();
    expect(revoked).toEqual([urlA]);
    expect(second.result.current.thumbnail[0].id).toBe(urlB);
    const third = thumbnail(sourceA);
    await waitFor(() => expect(third.result.current.thumbnail[0]?.id).toMatch(/^blob:test-/));
    const urlC = third.result.current.thumbnail[0].id;
    expect(urlC).not.toBe(urlA);
    expect(readFile).toHaveBeenCalledTimes(1);
    second.unmount();
    third.unmount();
    expect(revoked).toEqual([urlA, urlB, urlC]);
    expect(client.getQueryCache().getAll()[0].state.data).toMatchObject({ file: fileA });
  });

  it('uses the supplied directory, even for identical paths in distinct directories', async () => {
    const makeHandle = (file: File) =>
      ({
        queryPermission: async () => 'granted',
        getFileHandle: async () => ({ getFile: async () => file }),
      }) as unknown as FileSystemDirectoryHandle;
    expect(await getFile('folder/image.png', makeHandle(fileA))).toBe(fileA);
    expect(await getFile('folder/image.png', makeHandle(fileB))).toBe(fileB);
  });

  it('never exposes a revoked cached URL when data is replaced or remounted in StrictMode', async () => {
    const observedRevoked: string[] = [];
    const useObservedThumbnail = () => {
      const result = useThumbnail({ canvas, sourceId: sourceA });
      const url = result.thumbnail[0]?.id;
      if (url !== undefined && revoked.includes(url)) observedRevoked.push(url);
      return result;
    };
    const hook = renderHookWithHarness(useObservedThumbnail, { wrapper, reactStrictMode: true });
    await waitFor(() => expect(hook.result.current.thumbnail[0]?.id).toMatch(/^blob:test-/));
    const first = hook.result.current.thumbnail[0].id;
    const query = client.getQueryCache().getAll()[0];
    act(() => {
      client.setQueryData(query.queryKey, { thumbnail: canvas.thumbnail, file: fileB });
    });
    await waitFor(() => expect(created.get(hook.result.current.thumbnail[0].id ?? '')).toBe(fileB));
    expect(revoked).toContain(first);
    hook.unmount();
    const beforeRemount = created.size;
    const remount = renderHookWithHarness(useObservedThumbnail, { wrapper, reactStrictMode: true });
    await waitFor(() =>
      expect(created.get(remount.result.current.thumbnail[0].id ?? '')).toBe(fileB),
    );
    expect(created.size).toBe(beforeRemount + 2);
    expect(revoked).not.toContain(remount.result.current.thumbnail[0].id);
    remount.unmount();
    expect(observedRevoked).toEqual([]);
    expect(new Set(revoked)).toEqual(new Set(created.keys()));
  });

  it('updates the gallery image on source change and releases its URL on removal', async () => {
    const read = deferred<File>();
    readFile.mockResolvedValueOnce(fileA).mockReturnValueOnce(read.promise);
    let sourceId = sourceA;
    const Gallery = ({ children }: { children: ReactNode }) => {
      const { thumbnail: images, isLoading, error } = useThumbnail({ canvas, sourceId });
      return (
        <>
          <GalleryThumbnail url={images[0]?.id} isLoading={isLoading} error={error} alt='Page' />
          {children}
        </>
      );
    };
    const hook = renderHookWithHarness(() => null, { wrapper: Gallery });
    await waitFor(() =>
      expect(screen.getByRole('img', { name: 'Page' })).toHaveAttribute('src', 'blob:test-1'),
    );
    const first = screen.getByRole('img', { name: 'Page' });
    fireEvent.load(first);
    expect(first).toHaveClass('opacity-100');
    sourceId = sourceB;
    hook.rerender();
    expect(revoked).toContain('blob:test-1');
    expect(screen.getByRole('img', { name: 'Page' })).not.toHaveAttribute('src', 'blob:test-1');
    await waitFor(() => expect(readFile).toHaveBeenCalledTimes(2));
    await act(async () => {
      read.resolve(fileB);
      await read.promise;
    });
    await waitFor(() =>
      expect(screen.getByRole('img', { name: 'Page' })).toHaveAttribute('src', 'blob:test-2'),
    );
    hook.unmount();
    expect(revoked).toContain('blob:test-2');
  });

  it('does not create an URL when a thumbnail read completes after unmount or fails', async () => {
    const read = deferred<File>();
    readFile.mockReturnValueOnce(read.promise);
    const hook = thumbnail(sourceA);
    await waitFor(() => expect(readFile).toHaveBeenCalledTimes(1));
    hook.unmount();
    await act(async () => {
      read.resolve(fileA);
      await read.promise;
    });
    expect(created.size).toBe(0);
    readFile.mockRejectedValueOnce(new Error('read failed'));
    const failed = thumbnail(sourceB);
    await waitFor(() => expect(failed.result.current.error).toBe('read failed'));
    expect(created.size).toBe(0);
    failed.unmount();
  });

  it('keeps viewer and thumbnail URLs independent when either is removed', async () => {
    const thumb = thumbnail(sourceA);
    const viewer = renderHookWithHarness(() => useTileSource({ canvas, sourceId: sourceA }));
    await waitFor(() => expect(viewer.result.current.source).not.toBeNull());
    await waitFor(() => expect(thumb.result.current.thumbnail[0]?.id).toMatch(/^blob:test-/));
    const viewerUrl = (viewer.result.current.source?.[0] as unknown as { url: string }).url;
    const thumbUrl = thumb.result.current.thumbnail[0].id;
    expect(created.get(viewerUrl)).toBe(fileA);
    thumb.unmount();
    expect(revoked).toContain(thumbUrl);
    expect(revoked).not.toContain(viewerUrl);
    viewer.unmount();
    expect(revoked).toContain(viewerUrl);
  });

  it('handles concurrent reads when one consumer disappears', async () => {
    const read = deferred<File>();
    readFile.mockReturnValue(read.promise);
    const thumb = thumbnail(sourceA);
    const viewer = renderHookWithHarness(() => useTileSource({ canvas, sourceId: sourceA }));
    await waitFor(() => expect(readFile).toHaveBeenCalledTimes(2));
    thumb.unmount();
    await act(async () => {
      read.resolve(fileA);
      await read.promise;
    });
    await waitFor(() => expect(viewer.result.current.source).not.toBeNull());
    expect(created.size).toBe(1);
    const url = (viewer.result.current.source?.[0] as unknown as { url: string }).url;
    viewer.unmount();
    expect(revoked).toEqual([url]);
  });

  it('ignores late viewer reads after navigation and unmount', async () => {
    const firstRead = deferred<File>();
    const lateRead = deferred<File>();
    readFile.mockReturnValueOnce(firstRead.promise).mockReturnValueOnce(lateRead.promise);
    let sourceId = sourceA;
    const hook = renderHookWithHarness(() => useTileSource({ canvas, sourceId }));
    await waitFor(() => expect(readFile).toHaveBeenCalledTimes(1));
    sourceId = sourceB;
    hook.rerender();
    await waitFor(() => expect(readFile).toHaveBeenCalledTimes(2));
    await act(async () => {
      firstRead.resolve(fileA);
      await firstRead.promise;
    });
    expect(hook.result.current.source).toBeNull();
    hook.unmount();
    await act(async () => {
      lateRead.resolve(fileB);
      await lateRead.promise;
    });
    expect(created.size).toBe(0);
  });

  it('surfaces a viewer file error without creating an URL', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    readFile.mockRejectedValueOnce(new Error('viewer read failed'));
    const hook = renderHookWithHarness(() => useTileSource({ canvas, sourceId: sourceA }));
    await waitFor(() => expect(hook.result.current.error).toBe('viewer read failed'));
    expect(hook.result.current.source).toBeNull();
    expect(created.size).toBe(0);
    hook.unmount();
  });

  it('does not revive an old viewer result on A → B → A while the new A read is pending', async () => {
    const bRead = deferred<File>();
    const newARead = deferred<File>();
    readFile
      .mockResolvedValueOnce(fileA)
      .mockReturnValueOnce(bRead.promise)
      .mockReturnValueOnce(newARead.promise);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let sourceId = sourceA;
    const hook = renderHookWithHarness(() => useTileSource({ canvas, sourceId }));
    await waitFor(() => expect(hook.result.current.source).not.toBeNull());
    const first = (hook.result.current.source?.[0] as unknown as { url: string }).url;
    sourceId = sourceB;
    hook.rerender();
    expect(revoked).toContain(first);
    await waitFor(() => expect(readFile).toHaveBeenCalledTimes(2));
    sourceId = sourceA;
    hook.rerender();
    await waitFor(() => expect(readFile).toHaveBeenCalledTimes(3));
    expect(hook.result.current.source).toBeNull();
    expect(created.size).toBe(1);
    await act(async () => {
      bRead.reject(new Error('late error'));
      await bRead.promise.catch(() => {});
      newARead.resolve(fileB);
      await newARead.promise;
    });
    await waitFor(() => expect(hook.result.current.source).not.toBeNull());
    const current = (hook.result.current.source?.[0] as unknown as { url: string }).url;
    expect(created.get(current)).toBe(fileB);
    expect(hook.result.current.error).toBeNull();
    expect(console.error).not.toHaveBeenCalled();
    hook.unmount();
    expect(new Set(revoked)).toEqual(new Set(created.keys()));
  });

  it('does not publish an old thumbnail read after navigating to another source', async () => {
    const read = deferred<File>();
    readFile.mockReturnValueOnce(read.promise).mockResolvedValueOnce(fileB);
    let sourceId = sourceA;
    const hook = renderHookWithHarness(() => useThumbnail({ canvas, sourceId }), { wrapper });
    await waitFor(() => expect(readFile).toHaveBeenCalledTimes(1));
    sourceId = sourceB;
    hook.rerender();
    await waitFor(() => expect(created.get(hook.result.current.thumbnail[0].id ?? '')).toBe(fileB));
    const current = hook.result.current.thumbnail[0].id;
    await act(async () => {
      read.resolve(fileA);
      await read.promise;
    });
    expect(hook.result.current.thumbnail[0].id).toBe(current);
    expect([...created.values()]).toEqual([fileB]);
    hook.unmount();
  });
});
