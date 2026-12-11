import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cropImage } from '../images';

describe('cropImage object URLs', () => {
  const crop = { x: 1, y: 2, width: 3, height: 4 };
  const objectUrl = 'blob:temporary-image';
  let image: HTMLImageElement;

  beforeEach(() => {
    image = document.createElement('img');
    vi.spyOn(window, 'Image').mockImplementation(function () {
      return image;
    });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue(objectUrl);
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const context = document.createElement('canvas').getContext('2d');
    if (!context) throw new TypeError('Canvas context not available in test');
    vi.spyOn(context, 'drawImage').mockImplementation(() => {});
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['Blob', () => new Blob(['image'])],
    ['File', () => new File(['image'], 'image.png')],
  ])('revokes the URL created for a %s after a successful load', async (_, makeSource) => {
    const source = makeSource();
    const result = cropImage(source, crop);

    expect(URL.createObjectURL).toHaveBeenCalledExactlyOnceWith(source);
    expect(image.getAttribute('src')).toBe(objectUrl);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    image.dispatchEvent(new Event('load'));

    const canvas = await result;
    expect(canvas.width).toBe(crop.width);
    expect(canvas.height).toBe(crop.height);
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith(objectUrl);
  });

  it('revokes the created URL when the image fails to load', async () => {
    const result = cropImage(new Blob(['image']), crop);
    image.dispatchEvent(new Event('error'));

    await expect(result).rejects.toThrow('Failed to load image');
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith(objectUrl);
  });

  it('revokes the created URL when setting the image source throws', async () => {
    vi.spyOn(image, 'src', 'set').mockImplementation(() => {
      throw new TypeError('Failed to set source');
    });

    await expect(cropImage(new Blob(['image']), crop)).rejects.toThrow('Failed to set source');
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith(objectUrl);
  });

  it.each(['load', 'error'])('does not revoke a caller-owned URL on %s', async (event) => {
    const source = 'blob:caller-owned-image';
    const result = cropImage(source, crop);
    expect(image.getAttribute('src')).toBe(source);
    image.dispatchEvent(new Event(event));

    if (event === 'load') {
      await expect(result).resolves.toBeInstanceOf(HTMLCanvasElement);
    } else {
      await expect(result).rejects.toThrow('Failed to load image');
    }
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  });
});
