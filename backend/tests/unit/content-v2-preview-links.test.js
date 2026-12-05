import { describe, it, expect, vi } from 'vitest';
import { legacyPreviews } from '../../src/services/content-v2/preview-links.js';

const base = 'https://storage.example.test',
  owner = 'one',
  key = 'one/content-v2/a.jpg';
const ref = (path = key) => base + '/storage/v1/object/authenticated/florrie-private/' + path;
const signed = (path) => ref(path).replace('/authenticated/', '/sign/') + '?token=temporary';
function storage() {
  const createSignedUrls = vi.fn(async (paths) => ({
    data: paths.map((path) => ({ path, signedUrl: signed(path) })),
  }));
  const from = vi.fn(() => ({ createSignedUrls }));
  return { db: { storage: { from } }, base, createSignedUrls, from };
}

describe('older Content apps', () => {
  it('gives matching images a short preview without changing stored references, copy or approvals', async () => {
    const db = storage(),
      original = {
        posts_to_check: [
          { image_url: ref(), media: { image_url: ref() }, caption: ref(), material_hash: 'unchanged' },
        ],
        coming_up: [{ after_url: ref() }],
      };
    const result = await legacyPreviews(owner, original, db);
    expect(result.posts_to_check[0]).toEqual({
      image_url: signed(key),
      media: { image_url: signed(key) },
      caption: ref(),
      material_hash: 'unchanged',
    });
    expect(result.coming_up[0].after_url).toBe(signed(key));
    expect(JSON.stringify(original)).not.toContain('token=');
    expect(db.from).toHaveBeenCalledWith('florrie-private');
    expect(db.createSignedUrls).toHaveBeenCalledExactlyOnceWith([key], 900);
  });
  it('never signs another salon, non-Content media, malformed paths or an arbitrary host', async () => {
    const db = storage();
    const photos = [
      ref('other/gallery/photo.png'),
      ref('one/receipts/secret.jpg'),
      ref('one/gallery/a%2fb'),
      ref().replace(base, 'https://bad.test'),
    ].map((image_url) => ({ image_url }));
    const out = await legacyPreviews(owner, { photos }, db);
    expect(out.photos.every((p) => p.image_url === null)).toBe(true);
    expect(db.createSignedUrls).not.toHaveBeenCalled();
  });
  it('cannot swap two photos, reuse a stale token, or fail a completed mutation on a signing outage', async () => {
    const db = storage();
    const input = { post: { image_url: signed(key), before_url: ref('one/gallery/b.jpg') } };
    db.createSignedUrls
      .mockResolvedValueOnce({
        data: [
          { path: key, signedUrl: signed('one/gallery/b.jpg') },
          { path: 'one/gallery/b.jpg', signedUrl: signed(key) },
        ],
      })
      .mockRejectedValueOnce(Error('unavailable'));
    for (let i = 0; i < 2; i++) {
      const out = await legacyPreviews(owner, input, db);
      expect(out.post).toEqual({ image_url: ref(), before_url: ref('one/gallery/b.jpg') });
    }
  });
  it('batches galleries, signs by path and leaves published external photos alone', async () => {
    const db = storage(),
      photos = Array.from({ length: 101 }, (_, i) => ({ image_url: ref('one/gallery/' + i + '.jpg') }));
    photos.push({ image_url: 'https://public.example.test/photo.jpg' });
    const out = await legacyPreviews(owner, { photos }, db);
    expect(db.createSignedUrls.mock.calls.map(([paths]) => paths.length)).toEqual([100, 1]);
    expect(out.photos[100].image_url).toBe(signed('one/gallery/100.jpg'));
    expect(out.photos[101]).toEqual(photos[101]);
  });
});
