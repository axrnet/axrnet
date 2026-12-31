import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppManifest, createAppRouter, matchAppRoute, notFound } from '../packages/app/dist/index.js';

const files = [
  'app/layout.tsx',
  'app/page.tsx',
  'app/(marketing)/about/page.tsx',
  'app/blog/[slug]/page.tsx',
  'app/docs/[...parts]/page.tsx',
  'app/files/[[...path]]/page.tsx',
  'app/api/health/route.ts',
  'app/api/users/[id]/route.ts',
  'app/loading.tsx',
  'app/error.tsx',
  'app/not-found.tsx',
];

test('app manifest maps page files, route groups, dynamic routes and layouts', () => {
  const manifest = createAppManifest(files);
  assert.equal(manifest.routes.length, 7);
  assert.ok(manifest.routes.some((route) => route.kind === 'page' && route.pathname === '/about'));
  const blog = matchAppRoute(manifest, '/blog/hello-world', 'page');
  assert.equal(blog.params.slug, 'hello-world');
  assert.equal(blog.route.layouts[0], 'app/layout.tsx');
  assert.equal(matchAppRoute(manifest, '/docs/getting-started/install', 'page').params.parts.length, 2);
  assert.equal(matchAppRoute(manifest, '/files', 'page')?.route.pathname, '/files/[[...path]]');
  assert.equal(matchAppRoute(manifest, '/files/a/b', 'page').params.path.length, 2);
});

test('app manifest rejects duplicate routes and invalid file paths', () => {
  assert.throws(() => createAppManifest(['app/page.tsx', 'app/page.mjs']), /Duplicate page route/);
  assert.throws(() => createAppManifest(['pages/index.tsx']), /inside app/);
});

test('file router dispatches API handlers, params, OPTIONS and 405 responses', async () => {
  const manifest = createAppManifest(['app/api/health/route.ts', 'app/api/users/[id]/route.ts']);
  const router = createAppRouter({
    manifest,
    loadModule: async (file) => file.endsWith('health/route.ts')
      ? { GET: () => ({ status: 'ok' }) }
      : { GET: ({ params }) => ({ id: params.id }) },
  });

  const health = await router.fetch(new Request('http://axrnet.test/api/health'));
  assert.deepEqual(await health.json(), { status: 'ok' });
  const user = await router.fetch(new Request('http://axrnet.test/api/users/42'));
  assert.deepEqual(await user.json(), { id: '42' });
  const options = await router.fetch(new Request('http://axrnet.test/api/health', { method: 'OPTIONS' }));
  assert.equal(options.status, 204);
  assert.match(options.headers.get('allow'), /GET/);
  const post = await router.fetch(new Request('http://axrnet.test/api/health', { method: 'POST' }));
  assert.equal(post.status, 405);
});

test('file router loads layouts and page loaders through the injected renderer', async () => {
  const manifest = createAppManifest(['app/layout.tsx', 'app/blog/[slug]/layout.tsx', 'app/blog/[slug]/page.tsx']);
  const router = createAppRouter({
    manifest,
    loadModule: async (file) => {
      if (file.endsWith('/page.tsx')) return { default: 'BlogPage', loader: ({ params }) => ({ slug: params.slug }), metadata: { title: 'Blog' } };
      return { default: file };
    },
    renderPage: ({ component, layouts, props, metadata }) => new Response(JSON.stringify({ component, layouts, props, metadata }), { headers: { 'content-type': 'application/json' } }),
  });
  const response = await router.fetch(new Request('http://axrnet.test/blog/axrnet'));
  assert.deepEqual(await response.json(), {
    component: 'BlogPage',
    layouts: ['app/layout.tsx', 'app/blog/[slug]/layout.tsx'],
    props: { slug: 'axrnet' },
    metadata: { title: 'Blog' },
  });
});


test('file router renders a custom root not-found page with HTTP 404', async () => {
  const manifest = createAppManifest(['app/layout.tsx', 'app/not-found.tsx', 'app/page.tsx']);
  const router = createAppRouter({
    manifest,
    loadModule: async (file) => ({ default: file }),
    renderPage: ({ component, layouts }) => new Response(`${layouts.join('|')}::${component}`),
  });
  const response = await router.fetch(new Request('http://axrnet.test/missing-page'));
  assert.equal(response.status, 404);
  assert.equal(await response.text(), 'app/layout.tsx::app/not-found.tsx');
});

test('file router merges nested layout metadata with page metadata and passes route context to renderer', async () => {
  const manifest = createAppManifest([
    'app/layout.tsx',
    'app/blog/layout.tsx',
    'app/blog/[slug]/page.tsx',
  ]);
  let rendered;
  const router = createAppRouter({
    manifest,
    loadModule: async (file) => {
      if (file === 'app/layout.tsx') return { default: 'RootLayout', metadata: { title: 'AXRNET', openGraph: { site_name: 'AXRNET' } } };
      if (file === 'app/blog/layout.tsx') return { default: 'BlogLayout', metadata: { description: 'Blog posts', openGraph: { type: 'website' } } };
      return { default: 'PostPage', metadata: async ({ params }) => ({ title: `Post ${params.slug}`, openGraph: { title: String(params.slug) } }) };
    },
    renderPage: (input) => {
      rendered = input;
      return new Response('ok');
    },
  });
  const response = await router.fetch(new Request('http://axrnet.test/blog/first-post'));
  assert.equal(response.status, 200);
  assert.equal(rendered.route.pathname, '/blog/:slug');
  assert.deepEqual(rendered.layouts, ['RootLayout', 'BlogLayout']);
  assert.deepEqual(rendered.metadata, {
    title: 'Post first-post',
    description: 'Blog posts',
    openGraph: { site_name: 'AXRNET', type: 'website', title: 'first-post' },
  });
});

test('page revalidation cache serves cached HTML and revalidates tagged pages', async () => {
  const { FileSystemPageCache } = await import('../packages/ssr/cache.mjs');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const directory = await mkdtemp(join(tmpdir(), 'axrnet-app-isr-'));
  let loads = 0;
  const manifest = createAppManifest(['app/page.tsx']);
  const pageCache = new FileSystemPageCache({ directory });
  const router = createAppRouter({
    manifest,
    pageCache,
    loadModule: async () => ({ default: 'Home', revalidate: 30, tags: ['home'], loader: () => ({ count: ++loads }) }),
    renderPage: ({ props }) => new Response(`<h1>${props.count}</h1>`, { headers: { 'content-type': 'text/html' } }),
  });
  try {
    const first = await router.fetch(new Request('http://axrnet.test/'));
    const second = await router.fetch(new Request('http://axrnet.test/'));
    assert.equal(first.headers.get('x-axrnet-cache'), 'MISS');
    assert.equal(second.headers.get('x-axrnet-cache'), 'HIT');
    assert.equal(await second.text(), '<h1>1</h1>');
    assert.equal(loads, 1);
    assert.equal(await pageCache.revalidateTag('home'), 1);
    const third = await router.fetch(new Request('http://axrnet.test/'));
    assert.equal(third.headers.get('x-axrnet-cache'), 'MISS');
    assert.equal(await third.text(), '<h1>2</h1>');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('file router provides loading boundary module to page renderer', async () => {
  const manifest = createAppManifest(['app/loading.tsx', 'app/page.tsx']);
  let rendered;
  const router = createAppRouter({
    manifest,
    loadModule: async (file) => ({ default: file.endsWith('loading.tsx') ? 'LoadingUI' : 'HomePage' }),
    renderPage: (input) => { rendered = input; return new Response('ok'); },
  });
  const response = await router.fetch(new Request('http://axrnet.test/'));
  assert.equal(response.status, 200);
  assert.equal(rendered.loading, 'LoadingUI');
});

test('file router renders a safe route error component when a page loader throws', async () => {
  const manifest = createAppManifest(['app/error.tsx', 'app/page.tsx']);
  let rendered;
  const router = createAppRouter({
    manifest,
    loadModule: async (file) => file.endsWith('error.tsx')
      ? { default: 'ErrorPage' }
      : { default: 'HomePage', loader: async () => { throw new Error('private database details'); } },
    renderPage: (input) => { rendered = input; return new Response(String(input.component)); },
  });
  const response = await router.fetch(new Request('http://axrnet.test/'));
  assert.equal(response.status, 500);
  assert.equal(await response.text(), 'ErrorPage');
  assert.equal(rendered.props.error.message, 'Internal Server Error');
  assert.equal(JSON.stringify(rendered.props).includes('private database details'), false);
});

test('metadata title templates are inherited by child pages while absolute titles override them', async () => {
  const { mergeMetadata } = await import('../packages/app/dist/index.js');
  const inherited = mergeMetadata({ title: { default: 'AXRNET', template: '%s | AXRNET' }, description: 'Site' }, { title: 'Docs' });
  assert.deepEqual(inherited.title, { absolute: 'Docs | AXRNET' });
  const absolute = mergeMetadata({ title: { default: 'AXRNET', template: '%s | AXRNET' } }, { title: { absolute: 'Standalone title' } });
  assert.deepEqual(absolute.title, { default: 'AXRNET', template: '%s | AXRNET', absolute: 'Standalone title' });
});


test('app manifest prioritizes static segments and rejects structural route duplicates', () => {
  const manifest = createAppManifest([
    'app/[category]/recent/page.tsx',
    'app/blog/[slug]/page.tsx',
  ]);
  const match = matchAppRoute(manifest, '/blog/recent', 'page');
  assert.equal(match.route.file, 'app/blog/[slug]/page.tsx');
  assert.equal(match.params.slug, 'recent');

  assert.throws(
    () => createAppManifest(['app/users/[id]/page.tsx', 'app/users/[slug]/page.mjs']),
    /Duplicate page route pattern/,
  );
  assert.throws(
    () => createAppManifest(['app/docs/[...parts]/edit/page.tsx']),
    /Catch-all route segments must be last/,
  );
  assert.throws(
    () => createAppManifest(['app/[id]/[id]/page.tsx']),
    /Duplicate route parameter name/,
  );
});

test('file router loads the nearest template and uses nested not-found boundaries', async () => {
  const manifest = createAppManifest([
    'app/layout.tsx',
    'app/blog/layout.tsx',
    'app/blog/template.tsx',
    'app/blog/not-found.tsx',
    'app/blog/[slug]/page.tsx',
    'app/not-found.tsx',
  ]);
  let rendered;
  const router = createAppRouter({
    manifest,
    loadModule: async (file) => {
      if (file.endsWith('/page.tsx')) return { default: 'BlogPage', loader: () => notFound() };
      return { default: file };
    },
    renderPage: (input) => { rendered = input; return new Response(String(input.component)); },
  });
  const response = await router.fetch(new Request('http://axrnet.test/blog/private-post'));
  assert.equal(response.status, 404);
  assert.equal(await response.text(), 'app/blog/not-found.tsx');
  assert.equal(rendered.template, undefined, 'not-found boundary is not rendered as the page template');
  assert.deepEqual(rendered.layouts, ['app/layout.tsx', 'app/blog/layout.tsx']);
});

test('file router passes template module to the page renderer', async () => {
  const manifest = createAppManifest(['app/layout.tsx', 'app/template.tsx', 'app/page.tsx']);
  let rendered;
  const router = createAppRouter({
    manifest,
    loadModule: async (file) => ({ default: file }),
    renderPage: (input) => { rendered = input; return new Response('ok'); },
  });
  const response = await router.fetch(new Request('http://axrnet.test/'));
  assert.equal(response.status, 200);
  assert.equal(rendered.template, 'app/template.tsx');
});

test('file router selects the deepest not-found boundary for unmatched nested URLs', async () => {
  const manifest = createAppManifest(['app/not-found.tsx', 'app/blog/not-found.tsx', 'app/page.tsx']);
  let rendered;
  const router = createAppRouter({
    manifest,
    loadModule: async (file) => ({ default: file }),
    renderPage: (input) => { rendered = input; return new Response(String(input.component)); },
  });
  const response = await router.fetch(new Request('http://axrnet.test/blog/does-not-exist'));
  assert.equal(response.status, 404);
  assert.equal(await response.text(), 'app/blog/not-found.tsx');
  assert.equal(rendered.route.file, 'app/blog/not-found.tsx');
});

test('root global-error is used when a page throws without a route error boundary', async () => {
  const manifest = createAppManifest(['app/global-error.tsx', 'app/page.tsx']);
  let rendered;
  const router = createAppRouter({
    manifest,
    loadModule: async (file) => file.endsWith('page.tsx')
      ? { default: 'Home', loader: async () => { throw new Error('internal secret'); } }
      : { default: 'GlobalError' },
    renderPage: (input) => { rendered = input; return new Response(String(input.component)); },
  });
  const response = await router.fetch(new Request('http://axrnet.test/'));
  assert.equal(response.status, 500);
  assert.equal(await response.text(), 'GlobalError');
  assert.deepEqual(rendered.layouts, []);
  assert.equal(rendered.props.error.message, 'Internal Server Error');
});


test('optional catch-all not-found boundary can match its base path', async () => {
  const manifest = createAppManifest([
    'app/not-found.tsx',
    'app/docs/[[...parts]]/not-found.tsx',
    'app/page.tsx',
  ]);
  const router = createAppRouter({
    manifest,
    loadModule: async (file) => ({ default: file }),
    renderPage: (input) => new Response(String(input.component)),
  });
  const response = await router.fetch(new Request('http://axrnet.test/docs'));
  assert.equal(response.status, 404);
  assert.equal(await response.text(), 'app/docs/[[...parts]]/not-found.tsx');
});
