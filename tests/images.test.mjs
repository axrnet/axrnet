import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createImageHandler, createLocalImageLoader, imageUrl } from '../packages/images/index.mjs';

const pixel = new Uint8Array([1, 2, 3, 4]);

test('imageUrl creates a same-origin transform URL and validates source, dimensions and quality', () => {
  const value = imageUrl('/images/cover.png', { width: 720, quality: 80, format: 'webp' });
  const url = new URL(value, 'https://site.test');
  assert.equal(url.pathname, '/__axrnet/image');
  assert.equal(url.searchParams.get('url'), '/images/cover.png');
  assert.equal(url.searchParams.get('w'), '720');
  assert.equal(url.searchParams.get('q'), '80');
  assert.equal(url.searchParams.get('f'), 'webp');
  assert.throws(() => imageUrl('/images/../secret.png'), /traversal/);
  assert.throws(() => imageUrl('https://evil.example/x.png'), /allow-listed/);
  assert.throws(() => imageUrl('http://images.example/x.png', { remoteHosts: ['images.example'] }), /HTTPS/);
  assert.match(imageUrl('https://images.example/x.png', { remoteHosts: ['images.example'] }), /images\.example/);
  assert.throws(() => imageUrl('/images/a.png', { width: 5000 }), /width/);
});

test('local image loader reads public raster assets and blocks traversal and symlink escapes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'axrnet-images-'));
  const outside = await mkdtemp(join(tmpdir(), 'axrnet-outside-'));
  try {
    await mkdir(join(root, 'images'));
    await writeFile(join(root, 'images', 'cover.png'), pixel);
    await writeFile(join(outside, 'secret.png'), pixel);
    const loader = createLocalImageLoader({ publicDirectory: root });
    const loaded = await loader('/images/cover.png');
    assert.deepEqual([...loaded.bytes], [...pixel]);
    assert.equal(loaded.contentType, 'image/png');
    await assert.rejects(() => loader('/../secret.png'), /traversal/);
    await symlink(join(outside, 'secret.png'), join(root, 'images', 'escape.png'));
    await assert.rejects(() => loader('/images/escape.png'), /symlink escapes/);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('image handler transforms, caches and supports conditional and HEAD requests', async () => {
  let calls = 0;
  const handler = createImageHandler({
    loadSource: async (source) => ({ bytes: pixel, contentType: 'image/png', lastModified: new Date('2026-01-01T00:00:00Z') }),
    transform: async (bytes, settings) => {
      calls += 1;
      assert.equal(settings.width, 640);
      assert.equal(settings.quality, 75);
      assert.equal(settings.format, 'webp');
      return { bytes: new Uint8Array([...bytes, 5]), contentType: 'image/webp' };
    },
  });
  const url = 'https://site.test/__axrnet/image?url=%2Fimages%2Fcover.png&w=640&q=75&f=webp';
  const first = await handler(new Request(url, { headers: { accept: 'image/webp' } }));
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('content-type'), 'image/webp');
  assert.equal(first.headers.get('cache-control'), 'public, max-age=60, stale-while-revalidate=300');
  const etag = first.headers.get('etag');
  assert.equal((await first.arrayBuffer()).byteLength, 5);
  const second = await handler(new Request(url));
  assert.equal(second.status, 200);
  assert.equal(calls, 1);
  const notModified = await handler(new Request(url, { headers: { 'if-none-match': etag } }));
  assert.equal(notModified.status, 304);
  const head = await handler(new Request(url, { method: 'HEAD' }));
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('image handler rejects unsafe formats, methods, missing source and oversized inputs', async () => {
  const handler = createImageHandler({
    maxInputBytes: 2,
    loadSource: async () => ({ bytes: pixel, contentType: 'image/png' }),
    transform: async () => ({ bytes: pixel, contentType: 'image/webp' }),
  });
  const base = 'https://site.test/__axrnet/image?url=%2Fimages%2Fa.png&w=10&q=70&f=webp';
  assert.equal((await handler(new Request(base, { method: 'POST' }))).status, 405);
  assert.equal((await handler(new Request('https://site.test/__axrnet/image'))).status, 400);
  assert.equal((await handler(new Request(base.replace('f=webp', 'f=svg')))).status, 400);
  assert.equal((await handler(new Request(base))).status, 413);
});

test('image handler requires explicit remote host allow-list', async () => {
  const handler = createImageHandler({ remoteHosts: ['cdn.allowed.test'], loadSource: async () => ({ bytes: pixel, contentType: 'image/png' }), transform: async () => ({ bytes: pixel, contentType: 'image/webp' }) });
  const allowed = await handler(new Request('https://site.test/__axrnet/image?url=https%3A%2F%2Fcdn.allowed.test%2Fimage.png&w=20&f=webp'));
  const denied = await handler(new Request('https://site.test/__axrnet/image?url=https%3A%2F%2Fevil.test%2Fimage.png&w=20&f=webp'));
  assert.equal(allowed.status, 200);
  assert.equal(denied.status, 400);
});


test('image handler accepts an explicit cache policy for immutable source URLs', async () => {
  const handler = createImageHandler({
    cacheControl: 'public, max-age=31536000, immutable',
    loadSource: async () => ({ bytes: pixel, contentType: 'image/png' }),
    transform: async () => ({ bytes: new Uint8Array([...pixel]), contentType: 'image/webp' }),
  });
  const response = await handler(new Request('https://site.test/__axrnet/image?url=%2Fimages%2Fversioned-cover.png&w=640&q=80&f=webp'));
  assert.equal(response.headers.get('cache-control'), 'public, max-age=31536000, immutable');
});
