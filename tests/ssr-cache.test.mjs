import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileSystemPageCache } from '../packages/ssr/cache.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('file page cache persists entries across instances and returns HIT for fresh pages', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'axrnet-page-cache-'));
  try {
    let renders = 0;
    const first = new FileSystemPageCache({ directory });
    const miss = await first.getOrRender('https://axrnet.test/', { revalidateSeconds: 60, tags: ['home'] }, async () => {
      renders += 1;
      return new Response('<h1>Home</h1>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
    });
    assert.equal(miss.headers.get('x-axrnet-cache'), 'MISS');
    const second = new FileSystemPageCache({ directory });
    const hit = await second.getOrRender('https://axrnet.test/', { revalidateSeconds: 60, tags: ['home'] }, async () => {
      renders += 1;
      return new Response('unexpected');
    });
    assert.equal(hit.headers.get('x-axrnet-cache'), 'HIT');
    assert.equal(await hit.text(), '<h1>Home</h1>');
    assert.equal(renders, 1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('file page cache serves stale HTML and regenerates in the background', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'axrnet-page-stale-'));
  let now = 1_000;
  let renders = 0;
  try {
    const cache = new FileSystemPageCache({ directory, clock: () => now });
    const options = { revalidateSeconds: 2, staleWhileRevalidateSeconds: 30 };
    await cache.getOrRender('page:/news', options, async () => new Response('version-1'));
    now += 2_001;
    const stale = await cache.getOrRender('page:/news', options, async () => {
      renders += 1;
      await sleep(5);
      return new Response('version-2');
    });
    assert.equal(stale.headers.get('x-axrnet-cache'), 'STALE');
    assert.equal(await stale.text(), 'version-1');
    await sleep(25);
    const refreshed = await cache.getOrRender('page:/news', options, async () => {
      renders += 1;
      return new Response('version-3');
    });
    assert.equal(refreshed.headers.get('x-axrnet-cache'), 'HIT');
    assert.equal(await refreshed.text(), 'version-2');
    assert.equal(renders, 1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('file page cache coalesces concurrent misses and supports tag invalidation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'axrnet-page-tags-'));
  try {
    const cache = new FileSystemPageCache({ directory });
    let renders = 0;
    const render = async () => { renders += 1; await sleep(5); return new Response('cached'); };
    const options = { revalidateSeconds: false, tags: ['catalog', 'home'] };
    const [a, b] = await Promise.all([
      cache.getOrRender('a', options, render),
      cache.getOrRender('a', options, render),
    ]);
    assert.equal(await a.text(), 'cached');
    assert.equal(await b.text(), 'cached');
    assert.equal(renders, 1);
    assert.equal(await cache.revalidateTag('catalog'), 1);
    const afterInvalidation = await cache.getOrRender('a', options, render);
    assert.equal(afterInvalidation.headers.get('x-axrnet-cache'), 'MISS');
    assert.equal(renders, 2);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('file page cache bypasses responses that set cookies', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'axrnet-page-private-'));
  try {
    const cache = new FileSystemPageCache({ directory });
    let renders = 0;
    const render = async () => { renders += 1; return new Response('private', { headers: { 'set-cookie': 'session=secret; HttpOnly' } }); };
    const options = { revalidateSeconds: 30 };
    const first = await cache.getOrRender('private', options, render);
    const second = await cache.getOrRender('private', options, render);
    assert.equal(first.headers.get('x-axrnet-cache'), 'BYPASS');
    assert.equal(second.headers.get('x-axrnet-cache'), 'BYPASS');
    assert.equal(renders, 2);
  } finally { await rm(directory, { recursive: true, force: true }); }
});


test('file page cache bypasses private and vary-by-cookie responses', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'axrnet-page-vary-'));
  try {
    const cache = new FileSystemPageCache({ directory });
    const privateResponse = await cache.getOrRender('private', { revalidateSeconds: 30 }, async () => new Response('private', { headers: { 'cache-control': 'private, no-store' } }));
    const variedResponse = await cache.getOrRender('vary', { revalidateSeconds: 30 }, async () => new Response('user-specific', { headers: { vary: 'Cookie' } }));
    assert.equal(privateResponse.headers.get('x-axrnet-cache'), 'BYPASS');
    assert.equal(variedResponse.headers.get('x-axrnet-cache'), 'BYPASS');
  } finally { await rm(directory, { recursive: true, force: true }); }
});


test('published SSR package subpath exports resolve through package exports', async () => {
  const cacheApi = await import('@axrnet/ssr/cache');
  const prerenderApi = await import('@axrnet/ssr/prerender');
  assert.equal(typeof cacheApi.FileSystemPageCache, 'function');
  assert.equal(typeof prerenderApi.generateStaticSite, 'function');
});
