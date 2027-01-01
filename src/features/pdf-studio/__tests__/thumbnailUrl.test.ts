import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachThumbnailUrl } from '../services/thumbnailUrl';

function target() {
  return Object.assign(new EventTarget(), {
    src: '',
    removeAttribute: vi.fn(),
  }) as unknown as HTMLImageElement;
}

const blob = new Blob(['jpeg'], { type: 'image/jpeg' });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('thumbnail Blob URLs', () => {
  it.each(['load', 'error'])('revokes exactly once after %s, even on subsequent unmount', event => {
    const img = target();
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const dispose = attachThumbnailUrl(img, blob);
    expect(create).toHaveBeenCalledWith(blob);
    expect(img.src).toBe('blob:preview');
    expect(revoke).not.toHaveBeenCalled();
    img.dispatchEvent(new Event(event));
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:preview');
    dispose();
    expect(revoke).toHaveBeenCalledOnce();
  });

  it('detaches pending sources before revocation and never revokes a replacement URL', () => {
    vi.useFakeTimers();
    const img = target();
    vi.spyOn(URL, 'createObjectURL').mockReturnValueOnce('blob:a').mockReturnValueOnce('blob:b');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const endFirst = attachThumbnailUrl(img, blob);
    endFirst();
    expect(img.removeAttribute).toHaveBeenCalledWith('src');
    expect(revoke).not.toHaveBeenCalled();
    const endSecond = attachThumbnailUrl(img, blob);
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:a');
    expect(img.src).toBe('blob:b');
    img.dispatchEvent(new Event('load'));
    endSecond();
    vi.runAllTimers();
    expect(revoke.mock.calls).toEqual([['blob:a'], ['blob:b']]);
  });
});
