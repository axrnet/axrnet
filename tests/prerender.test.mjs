import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppManifest } from '../packages/app/dist/index.js';
import { generateStaticSite } from '../packages/ssr/prerender.mjs';

 test('static generator emits index pages and parameterized paths from generateStaticParams', async () => {
  const outputDirectory = await mkdtemp(join(tmpdir(), 'axrnet-static-'));
  const manifest = createAppManifest(['app/layout.tsx', 'app/page.tsx', 'app/blog/[slug]/page.tsx', 'app/docs/[...parts]/page.tsx']);
  const modules = {
    'app/layout.tsx': { default: 'layout', metadata: { title: 'Site' } },
    'app/page.tsx': { default: 'home', metadata: { description: 'Home page' } },
    'app/blog/[slug]/page.tsx': {
      default: 'blog',
      generateStaticParams: () => [{ slug: 'first-post' }, { slug: 'second-post' }],
      loader: ({ params }) => ({ slug: params.slug }),
      metadata: ({ params }) => ({ title: `Post ${params.slug}` }),
    },
    'app/docs/[...parts]/page.tsx': { default: 'docs' },
  };
  try {
    const result = await generateStaticSite({
      manifest,
      loadModule: async (file) => modules[file],
      renderPage: ({ component, layouts, props, metadata, context }) => new Response(JSON.stringify({ component, layouts, props, metadata, pathname: context.url.pathname }), { headers: { 'content-type': 'text/html' } }),
      outputDirectory,
    });
    assert.deepEqual(result.generated.map((item) => item.pathname).sort(), ['/', '/blog/first-post', '/blog/second-post']);
    assert.equal(result.skipped.length, 1);
    const home = JSON.parse(await readFile(join(outputDirectory, 'index.html'), 'utf8'));
    assert.equal(home.component, 'home');
    assert.equal(home.metadata.title, 'Site');
    const blog = JSON.parse(await readFile(join(outputDirectory, 'blog', 'first-post', 'index.html'), 'utf8'));
    assert.deepEqual(blog.props, { slug: 'first-post' });
    const writtenManifest = JSON.parse(await readFile(result.manifestFile, 'utf8'));
    assert.equal(writtenManifest.generated.length, 3);
  } finally { await rm(outputDirectory, { recursive: true, force: true }); }
});

test('static generator can fail strict builds for dynamic pages without parameter generation', async () => {
  const outputDirectory = await mkdtemp(join(tmpdir(), 'axrnet-static-strict-'));
  const manifest = createAppManifest(['app/blog/[slug]/page.tsx']);
  try {
    await assert.rejects(() => generateStaticSite({
      manifest,
      strictDynamic: true,
      loadModule: async () => ({ default: 'blog' }),
      renderPage: () => new Response('ok'),
      outputDirectory,
    }), /does not export generateStaticParams/);
  } finally { await rm(outputDirectory, { recursive: true, force: true }); }
});

test('static generator rejects unsafe dynamic route parameter values', async () => {
  const outputDirectory = await mkdtemp(join(tmpdir(), 'axrnet-static-unsafe-'));
  const manifest = createAppManifest(['app/files/[name]/page.tsx']);
  try {
    await assert.rejects(() => generateStaticSite({
      manifest,
      loadModule: async () => ({ default: 'file', generateStaticParams: () => [{ name: '../escape' }] }),
      renderPage: () => new Response('ok'),
      outputDirectory,
    }), /Unsafe value/);
  } finally { await rm(outputDirectory, { recursive: true, force: true }); }
});


test('static generator skips routes explicitly marked force-dynamic', async () => {
  const outputDirectory = await mkdtemp(join(tmpdir(), 'axrnet-static-dynamic-'));
  const manifest = createAppManifest(['app/page.tsx']);
  try {
    const result = await generateStaticSite({
      manifest,
      loadModule: async () => ({ default: 'home', dynamic: 'force-dynamic' }),
      renderPage: () => new Response('should not render'),
      outputDirectory,
      strictDynamic: true,
    });
    assert.equal(result.generated.length, 0);
    assert.equal(result.skipped.length, 1);
  } finally { await rm(outputDirectory, { recursive: true, force: true }); }
});
