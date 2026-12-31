import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppManifest } from '../packages/app/dist/index.js';
import { createReactPageRenderer, hydrateReactRoute, readHydrationState } from '../packages/react/dist/index.js';

function makeReactRuntime() {
  return {
    Suspense: 'Suspense',
    createElement(type, props, ...children) { return { type, props: props ?? {}, children }; },
  };
}
function renderTree(element) {
  if (element === null || element === undefined || typeof element === 'boolean') return '';
  if (typeof element === 'string' || typeof element === 'number') return String(element);
  if (Array.isArray(element)) return element.map(renderTree).join('');
  if (typeof element.type === 'function') return renderTree(element.type({ ...element.props, children: element.props.children ?? element.children[0] }));
  if (typeof element.type === 'string') return `<${element.type}>${renderTree(element.props.children ?? element.children)}</${element.type}>`;
  return `[${String(element.type)}]`;
}

test('React SSR renderer nests layouts, writes metadata and serializes hydration data safely', () => {
  const React = makeReactRuntime();
  const renderPage = createReactPageRenderer({
    React,
    ReactDOMServer: { renderToString: renderTree },
    clientEntry: '/assets/client.js',
    clientScripts: ['/@vite/client'],
    clientStyles: ['/assets/app.css'],
    clientPreloads: ['/assets/vendor.js'],
    documentLanguage: 'fa',
  });
  const response = renderPage({
    component: (props) => React.createElement('main', null, props.message),
    layouts: [(props) => React.createElement('section', null, props.children)],
    props: { message: '</script><script>alert(1)</script>' },
    metadata: { title: '<AXRNET>', description: 'A web framework', canonical: 'https://axrnet.dev/' },
    context: { request: new Request('https://axrnet.dev/'), url: new URL('https://axrnet.dev/'), params: {}, method: 'GET' },
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/html/);
  return response.text().then((html) => {
    assert.match(html, /&lt;AXRNET&gt;/);
    assert.match(html, /<section><main>/);
    assert.match(html, /\\u003c\/script\\u003e/);
    assert.match(html, /\/assets\/client.js/);
    assert.match(html, /\/@vite\/client/);
    assert.match(html, /rel=\"stylesheet\" href=\"\/assets\/app.css\"/);
    assert.match(html, /rel=\"modulepreload\" href=\"\/assets\/vendor.js\"/);
  });
});

test('React hydration resolves page and layout modules using the same app manifest', async () => {
  const React = makeReactRuntime();
  let hydrated;
  const manifest = createAppManifest(['app/layout.tsx', 'app/loading.tsx', 'app/about/page.tsx']);
  const result = await hydrateReactRoute({
    React,
    ReactDOMClient: { hydrateRoot: (_container, tree) => { hydrated = tree; return 'root-handle'; } },
    manifest,
    pathname: '/about',
    container: {},
    props: { title: 'About' },
    loadModule: async (file) => ({ default: file.endsWith('page.tsx')
      ? (props) => React.createElement('h1', null, props.title)
      : file.endsWith('loading.tsx')
        ? (props) => React.createElement('p', null, 'loading')
        : (props) => React.createElement('div', null, props.children) }),
  });
  assert.equal(result, 'root-handle');
  assert.equal(typeof hydrated.type, 'function');
  assert.equal(hydrated.props.children.type, React.Suspense);
});

test('hydration state reader rejects malformed state JSON', () => {
  assert.throws(() => readHydrationState({ getElementById: () => ({ textContent: '{bad json' }) }), /invalid JSON/);
  assert.deepEqual(readHydrationState({ getElementById: () => ({ textContent: '{"ok":true}' }) }), { ok: true });
});

test('React renderer streams the document shell and app chunks through Web Streams', async () => {
  const React = { ...makeReactRuntime(), Suspense: 'Suspense' };
  let renderedTree;
  const renderPage = createReactPageRenderer({
    React,
    ReactDOMServer: {
      renderToString: renderTree,
      renderToReadableStream(element) {
        renderedTree = element;
        return new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('<main>streamed body</main>'));
            controller.close();
          },
        });
      },
    },
    streaming: true,
    clientEntry: '/assets/client.js',
  });
  const response = await renderPage({
    component: () => React.createElement('main', null, 'page'),
    layouts: [],
    loading: () => React.createElement('p', null, 'loading'),
    props: {},
    metadata: { title: 'Stream page' },
    context: { request: new Request('https://axrnet.dev/stream'), url: new URL('https://axrnet.dev/stream'), params: {}, method: 'GET' },
  });
  const html = await response.text();
  assert.equal(response.headers.get('x-axrnet-render-mode'), 'stream');
  assert.match(html, /<title data-axrnet-managed="true">Stream page<\/title>/);
  assert.match(html, /<main>streamed body<\/main>/);
  assert.match(html, /id="__AXRNET_DATA__"/);
  assert.match(html, /\/assets\/client.js/);
  assert.equal(renderedTree.type, React.Suspense);
});

test('React streaming mode requires a readable-stream renderer', async () => {
  const React = makeReactRuntime();
  const renderPage = createReactPageRenderer({ React, ReactDOMServer: { renderToString: renderTree }, streaming: true });
  assert.throws(() => renderPage({
    component: 'Page', layouts: [], props: {}, metadata: {},
    context: { request: new Request('https://axrnet.dev/'), url: new URL('https://axrnet.dev/'), params: {}, method: 'GET' },
  }), /renderToReadableStream/);
});

test('React renderer emits comprehensive SEO, social, icon, robots and JSON-LD metadata', async () => {
  const React = makeReactRuntime();
  const renderPage = createReactPageRenderer({ React, ReactDOMServer: { renderToString: renderTree }, documentLanguage: 'fa' });
  const response = renderPage({
    component: 'Page', layouts: [], props: {},
    metadata: {
      metadataBase: 'https://example.test',
      title: { absolute: 'AXRNET SEO' },
      description: 'Safe metadata output',
      keywords: ['typescript', 'framework'],
      robots: { index: false, follow: true, maxImagePreview: 'large' },
      alternates: { canonical: '/docs', languages: { fa: '/fa/docs', en: '/en/docs' } },
      openGraph: { type: 'website', title: 'AXRNET', siteName: 'AXRNET', images: [{ url: '/social.png', alt: 'AXRNET', width: 1200, height: 630 }] },
      twitter: { card: 'summary_large_image', images: ['/social.png'] },
      icons: { icon: '/favicon.ico', apple: '/apple.png' },
      verification: { google: 'verify-token' },
      jsonLd: { '@context': 'https://schema.org', '@type': 'Organization', name: '</script><script>alert(1)</script>' },
    },
    context: { request: new Request('https://example.test/docs'), url: new URL('https://example.test/docs'), params: {}, method: 'GET' },
  });
  const html = await response.text();
  assert.match(html, /<title data-axrnet-managed="true">AXRNET SEO<\/title>/);
  assert.match(html, /name="robots" content="noindex, follow, max-image-preview:large"/);
  assert.match(html, /rel="canonical" href="https:\/\/example\.test\/docs"/);
  assert.match(html, /hreflang="fa"/);
  assert.match(html, /property="og:image" content="https:\/\/example\.test\/social\.png"/);
  assert.match(html, /name="twitter:image" content="https:\/\/example\.test\/social\.png"/);
  assert.match(html, /rel="apple-touch-icon"/);
  assert.match(html, /google-site-verification/);
  assert.match(html, /application\/ld\+json/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
});

test('client navigation fetches same-origin HTML, swaps the route and hydrates it', async () => {
  const { startReactNavigation } = await import('../packages/react/dist/index.js');
  const manifest = createAppManifest(['app/page.tsx', 'app/about/page.tsx', 'app/team/page.tsx']);
  const headChildren = [];
  const createManaged = (text) => ({ textContent: text, removed: false, remove() { this.removed = true; const index = headChildren.indexOf(this); if (index >= 0) headChildren.splice(index, 1); } });
  const head = {
    querySelectorAll() { return [...headChildren]; },
    appendChild(node) { headChildren.push(node); return node; },
  };
  const root = { innerHTML: '<main>Home</main>' };
  const documentListeners = new Map();
  const doc = {
    head,
    documentElement: { lang: 'en' },
    getElementById(id) { return id === 'axrnet-root' ? root : undefined; },
    importNode(node) { return createManaged(node.textContent); },
    addEventListener(name, callback) { documentListeners.set(name, callback); },
    removeEventListener(name) { documentListeners.delete(name); },
    dispatchEvent() { return true; },
  };
  const windowListeners = new Map();
  const location = { href: 'https://site.example/', origin: 'https://site.example' };
  const historyCalls = [];
  const win = {
    location,
    history: {
      pushState(state, _title, url) { historyCalls.push({ state, url: String(url) }); location.href = String(url); },
      replaceState(state, _title, url) { historyCalls.push({ replace: true, state, url: String(url) }); location.href = String(url); },
    },
    scrollX: 0, scrollY: 0,
    addEventListener(name, callback) { windowListeners.set(name, callback); },
    removeEventListener(name) { windowListeners.delete(name); },
    scrollTo() {},
  };
  const requested = [];
  const fetcher = async (url, init) => {
    requested.push({ url: String(url), init });
    const pathname = new URL(String(url)).pathname;
    return new Response(`PAGE:${pathname}`, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=60' } });
  };
  const parseDocument = (html) => {
    const pathname = html.slice('PAGE:'.length);
    return {
      head: { querySelectorAll() { return [createManaged(`<title>${pathname}</title>`)]; } },
      documentElement: { lang: 'fa' },
      getElementById(id) {
        if (id === 'axrnet-root') return { innerHTML: `<main>${pathname}</main>` };
        if (id === '__AXRNET_DATA__') return { textContent: JSON.stringify({ pathname, props: { pathname } }) };
        return undefined;
      },
    };
  };
  let unmounted = 0;
  const hydrated = [];
  const controller = startReactNavigation({
    React: makeReactRuntime(),
    ReactDOMClient: { hydrateRoot(_container, tree) { hydrated.push(tree); return { unmount() { unmounted += 1; } }; } },
    manifest, document: doc, window: win, fetcher, parseDocument,
    loadModule: async (file) => ({ default: (props) => ({ type: 'Page', props: { file, ...props } }) }),
    initialRoot: { unmount() { unmounted += 1; } },
  });
  assert.equal(await controller.navigate('/about'), true);
  assert.equal(root.innerHTML, '<main>/about</main>');
  assert.equal(location.href, 'https://site.example/about');
  assert.equal(doc.documentElement.lang, 'fa');
  assert.equal(hydrated.length, 1);
  assert.equal(unmounted, 1);
  assert.equal(historyCalls.length, 1);
  assert.equal(requested[0].init.headers['x-axrnet-navigation'], '1');

  await controller.prefetch('/team');
  await controller.navigate('/team');
  assert.equal(requested.filter((item) => item.url.endsWith('/team')).length, 1, 'prefetched HTML should be reused for navigation');
  assert.equal(root.innerHTML, '<main>/team</main>');
  assert.equal(hydrated.length, 2);
  controller.stop();
  assert.equal(documentListeners.size, 0);
  assert.equal(windowListeners.size, 0);
});

test('client navigation refuses cross-origin URLs and falls back on non-HTML responses', async () => {
  const { startReactNavigation } = await import('../packages/react/dist/index.js');
  const manifest = createAppManifest(['app/page.tsx']);
  const root = { innerHTML: '<main>Home</main>' };
  const doc = { head: { querySelectorAll: () => [], appendChild() {} }, documentElement: { lang: 'en' }, getElementById: (id) => id === 'axrnet-root' ? root : undefined, importNode: (node) => node, addEventListener() {}, removeEventListener() {}, dispatchEvent() {} };
  const win = { location: { href: 'https://site.example/', origin: 'https://site.example' }, history: { pushState() {}, replaceState() {} }, addEventListener() {}, removeEventListener() {}, scrollTo() {}, scrollX: 0, scrollY: 0 };
  let calls = 0;
  const controller = startReactNavigation({ React: makeReactRuntime(), ReactDOMClient: { hydrateRoot: () => ({ unmount() {} }) }, manifest, document: doc, window: win, fetcher: async () => { calls += 1; return new Response('not html', { headers: { 'content-type': 'text/plain' } }); }, parseDocument: () => { throw new Error('should not parse'); }, loadModule: async () => ({ default: 'Page' }) });
  assert.equal(await controller.navigate('https://external.example/'), false);
  assert.equal(calls, 0);
  assert.equal(await controller.navigate('/about'), false);
  assert.equal(calls, 1);
  controller.stop();
});


test('React Server Action client sends same-origin POST and returns typed data', async () => {
  const { invokeServerAction, ServerActionClientError } = await import('../packages/react/dist/actions.js');
  let request;
  const result = await invokeServerAction({
    actionId: 'users.rename', input: { name: 'Ada' }, token: 'signed-token',
    fetcher: async (url, init) => {
      request = { url, init };
      return Response.json({ ok: true, data: { id: 7, name: 'Ada' } });
    },
  });
  assert.equal(request.url, '/__axrnet/action');
  assert.equal(request.init.method, 'POST');
  assert.equal(request.init.credentials, 'same-origin');
  assert.deepEqual(JSON.parse(request.init.body), { actionId: 'users.rename', input: { name: 'Ada' }, token: 'signed-token' });
  assert.deepEqual(result, { id: 7, name: 'Ada' });

  await assert.rejects(
    invokeServerAction({ actionId: 'users.rename', input: {}, token: 'token', fetcher: async () => Response.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Not allowed' } }, { status: 403 }) }),
    (error) => error instanceof ServerActionClientError && error.code === 'FORBIDDEN' && error.status === 403,
  );
  await assert.rejects(
    invokeServerAction({ actionId: '../invalid', input: {}, token: 'token', fetcher: async () => Response.json({ ok: true, data: null }) }),
    /Invalid Server Action identifier/,
  );
});


test('React SSR and hydration apply the matched template wrapper', async () => {
  const React = makeReactRuntime();
  const manifest = createAppManifest(['app/layout.tsx', 'app/template.tsx', 'app/page.tsx']);
  const Layout = ({ children }) => React.createElement('layout-shell', null, children);
  const Template = ({ children }) => React.createElement('template-shell', null, children);
  const Page = () => React.createElement('main', null, 'Template test');
  const renderPage = createReactPageRenderer({ React, ReactDOMServer: { renderToString: renderTree } });
  const response = renderPage({
    component: Page,
    layouts: [Layout],
    template: Template,
    props: {},
    metadata: {},
    context: { request: new Request('https://axrnet.test/'), url: new URL('https://axrnet.test/'), params: {}, method: 'GET' },
  });
  const html = await response.text();
  assert.match(html, /<layout-shell><template-shell><main>Template test<\/main><\/template-shell><\/layout-shell>/);

  let hydratedTree;
  await hydrateReactRoute({
    React,
    ReactDOMClient: { hydrateRoot(_container, tree) { hydratedTree = tree; return tree; } },
    manifest,
    pathname: '/',
    container: {},
    props: {},
    loadModule: async (file) => ({ default: file.endsWith('page.tsx') ? Page : file.endsWith('template.tsx') ? Template : Layout }),
  });
  assert.match(renderTree(hydratedTree), /<layout-shell><template-shell><main>Template test<\/main><\/template-shell><\/layout-shell>/);
});


test('React navigation does not cache no-store or cookie-varying HTML responses', async () => {
  const { startReactNavigation } = await import('../packages/react/dist/index.js');
  const manifest = createAppManifest(['app/about/page.tsx']);
  const root = { innerHTML: '<main>home</main>' };
  const doc = {
    head: { querySelectorAll: () => [], appendChild() {} },
    documentElement: { lang: 'en' },
    getElementById(id) { return id === 'axrnet-root' ? root : undefined; },
    importNode(node) { return node; }, addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
  };
  const location = { href: 'https://site.example/', origin: 'https://site.example' };
  const win = { location, history: { pushState(_state, _title, url) { location.href = String(url); }, replaceState(_state, _title, url) { location.href = String(url); } }, addEventListener() {}, removeEventListener() {}, scrollTo() {}, scrollX: 0, scrollY: 0 };
  let calls = 0;
  const controller = startReactNavigation({
    React: makeReactRuntime(),
    ReactDOMClient: { hydrateRoot: () => ({ unmount() {} }) },
    manifest, document: doc, window: win,
    fetcher: async () => {
      calls += 1;
      return new Response('PAGE:/about', { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-store', vary: 'Cookie' } });
    },
    parseDocument: () => ({
      head: { querySelectorAll: () => [] }, documentElement: { lang: 'en' },
      getElementById(id) {
        if (id === 'axrnet-root') return { innerHTML: '<main>about</main>' };
        if (id === '__AXRNET_DATA__') return { textContent: JSON.stringify({ pathname: '/about' }) };
        return undefined;
      },
    }),
    loadModule: async () => ({ default: 'AboutPage' }),
  });
  await controller.prefetch('/about');
  assert.equal(await controller.navigate('/about'), true);
  assert.equal(calls, 2, 'no-store HTML must be fetched again instead of being reused from memory');
  assert.equal(root.innerHTML, '<main>about</main>');
  controller.stop();
});

test('React navigation rejects a same-origin redirect to a different route', async () => {
  const { startReactNavigation } = await import('../packages/react/dist/index.js');
  const root = { innerHTML: '<main>untouched</main>' };
  const doc = { head: { querySelectorAll: () => [], appendChild() {} }, documentElement: { lang: 'en' }, getElementById: (id) => id === 'axrnet-root' ? root : undefined, addEventListener() {}, removeEventListener() {}, dispatchEvent() {} };
  const location = { href: 'https://site.example/', origin: 'https://site.example' };
  const win = { location, history: { pushState() {}, replaceState() {} }, addEventListener() {}, removeEventListener() {}, scrollTo() {}, scrollX: 0, scrollY: 0 };
  let parsed = false;
  const controller = startReactNavigation({
    React: makeReactRuntime(), ReactDOMClient: { hydrateRoot() { return { unmount() {} }; } },
    manifest: createAppManifest(['app/private/page.tsx']), document: doc, window: win,
    fetcher: async () => ({ url: 'https://site.example/login', status: 200, headers: { get: (name) => name === 'content-type' ? 'text/html' : 'no-store' }, async text() { return '<html></html>'; } }),
    parseDocument() { parsed = true; throw new Error('must not parse redirected document'); },
    loadModule: async () => ({ default: 'PrivatePage' }),
  });
  assert.equal(await controller.navigate('/private'), false);
  assert.equal(parsed, false);
  assert.equal(root.innerHTML, '<main>untouched</main>');
  controller.stop();
});


test('React navigation only caches responses whose Vary dimensions are fixed by the navigation request', async () => {
  const { startReactNavigation } = await import('../packages/react/dist/index.js');
  const manifest = createAppManifest(['app/about/page.tsx']);
  const root = { innerHTML: '<main>home</main>' };
  const doc = {
    head: { querySelectorAll: () => [], appendChild() {} }, documentElement: { lang: 'en' },
    getElementById(id) { return id === 'axrnet-root' ? root : undefined; }, importNode(node) { return node; },
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
  };
  const location = { href: 'https://site.example/', origin: 'https://site.example' };
  const win = { location, history: { pushState(_state, _title, url) { location.href = String(url); }, replaceState(_state, _title, url) { location.href = String(url); } }, addEventListener() {}, removeEventListener() {}, scrollTo() {}, scrollX: 0, scrollY: 0 };
  let calls = 0;
  const controller = startReactNavigation({
    React: makeReactRuntime(), ReactDOMClient: { hydrateRoot: () => ({ unmount() {} }) }, manifest, document: doc, window: win,
    fetcher: async () => {
      calls += 1;
      return new Response('PAGE:/about', { headers: { 'content-type': 'text/html', 'cache-control': 'public, max-age=60', vary: 'Accept-Language' } });
    },
    parseDocument: () => ({ head: { querySelectorAll: () => [] }, documentElement: { lang: 'en' }, getElementById(id) { return id === 'axrnet-root' ? { innerHTML: '<main>about</main>' } : id === '__AXRNET_DATA__' ? { textContent: JSON.stringify({ pathname: '/about' }) } : undefined; } }),
    loadModule: async () => ({ default: 'AboutPage' }),
  });
  await controller.prefetch('/about');
  await controller.navigate('/about');
  assert.equal(calls, 2, 'Vary: Accept-Language must not be cached under a URL-only key');
  controller.stop();
});


test('React navigation does not infer freshness from Cache-Control visibility directives alone', async () => {
  const { startReactNavigation } = await import('../packages/react/dist/index.js');
  const root = { innerHTML: '<main>home</main>' };
  const doc = { head: { querySelectorAll: () => [], appendChild() {} }, documentElement: { lang: 'en' }, getElementById: (id) => id === 'axrnet-root' ? root : undefined, addEventListener() {}, removeEventListener() {}, dispatchEvent() {} };
  const win = { location: { href: 'https://site.example/', origin: 'https://site.example' }, history: { pushState() {}, replaceState() {} }, addEventListener() {}, removeEventListener() {}, scrollTo() {}, scrollX: 0, scrollY: 0 };
  let calls = 0;
  const controller = startReactNavigation({
    React: makeReactRuntime(), ReactDOMClient: { hydrateRoot: () => ({ unmount() {} }) },
    manifest: createAppManifest(['app/about/page.tsx']), document: doc, window: win,
    fetcher: async () => {
      calls += 1;
      return new Response('<main>private</main>', { headers: { 'content-type': 'text/html', 'cache-control': 'private' } });
    },
    loadModule: async () => ({ default: 'AboutPage' }),
  });
  await controller.prefetch('/about');
  await controller.prefetch('/about');
  assert.equal(calls, 2, 'private without an explicit max-age must not be cached');
  controller.stop();
});
