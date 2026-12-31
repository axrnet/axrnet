import { matchAppRoute } from '@axrnet/app';

/** Vue 3 adapter. Inject Vue runtime functions so Vue remains an optional peer dependency. */
export function createVuePageRenderer(options) {
  const { createSSRApp, h, renderToString } = options ?? {};
  if (typeof createSSRApp !== 'function' || typeof h !== 'function' || typeof renderToString !== 'function') {
    throw new TypeError('createVuePageRenderer requires createSSRApp, h and renderToString from Vue/Vue server renderer.');
  }
  return async (input) => {
    const tree = composeVueTree(h, input.component, input.layouts, input.props);
    const app = createSSRApp({ render: () => tree });
    const body = await renderToString(app);
    const metadata = renderMetadata(input.metadata);
    const lang = escapeAttribute(options.documentLanguage ?? 'en');
    const styles = (options.clientStyles ?? []).map((href) => `<link rel="stylesheet" href="${escapeAttribute(href)}">`).join('');
    const scripts = (options.clientScripts ?? []).map((src) => `<script type="module" src="${escapeAttribute(src)}"></script>`).join('');
    const preloads = (options.clientPreloads ?? []).map((href) => `<link rel="modulepreload" href="${escapeAttribute(href)}">`).join('');
    const state = safeJson({ pathname: input.context.url.pathname, props: input.props ?? {} });
    const html = `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${preloads}${styles}${metadata}</head><body><div id="axrnet-root">${body}</div><script type="application/json" id="__AXRNET_DATA__">${state}</script>${scripts}</body></html>`;
    return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': options.cacheControl ?? 'no-store' } });
  };
}

/** Hydrate a Vue page selected by the shared AXRNET App Router manifest. */
export async function hydrateVueRoute(options) {
  if (typeof options.createSSRApp !== 'function' || typeof options.h !== 'function') throw new TypeError('hydrateVueRoute requires Vue createSSRApp and h.');
  const match = matchAppRoute(options.manifest, options.pathname, 'page');
  if (!match) throw new Error(`No AXRNET page route matches ${options.pathname}`);
  const [page, ...layoutModules] = await Promise.all([options.loadModule(match.route.file), ...match.route.layouts.map((file) => options.loadModule(file))]);
  if (!page.default) throw new TypeError(`Page module ${match.route.file} has no default Vue component`);
  const tree = composeVueTree(options.h, page.default, layoutModules.map((module) => module.default), options.props);
  const app = options.createSSRApp({ render: () => tree });
  app.mount(options.container);
  return app;
}

export function readVueHydrationState(documentLike) {
  const element = documentLike.getElementById('__AXRNET_DATA__');
  if (!element?.textContent) return undefined;
  try { return JSON.parse(element.textContent); }
  catch { throw new TypeError('AXRNET hydration state contains invalid JSON'); }
}

function composeVueTree(h, component, layouts, props) {
  if (!component) throw new TypeError('Vue page module has no default component');
  let tree = h(component, props && typeof props === 'object' ? props : {});
  for (let index = layouts.length - 1; index >= 0; index -= 1) {
    if (!layouts[index]) throw new TypeError('Vue layout module has no default component');
    const child = tree;
    tree = h(layouts[index], null, { default: () => child });
  }
  return tree;
}
function renderMetadata(value) {
  if (!value || typeof value !== 'object') return '';
  const tags = [];
  if (typeof value.title === 'string') tags.push(`<title>${escapeHtml(value.title)}</title>`);
  if (typeof value.description === 'string') tags.push(`<meta name="description" content="${escapeAttribute(value.description)}">`);
  if (typeof value.canonical === 'string') tags.push(`<link rel="canonical" href="${escapeAttribute(value.canonical)}">`);
  return tags.join('');
}
function safeJson(value) { return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026'); }
function escapeHtml(value) { return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]); }
function escapeAttribute(value) { return escapeHtml(value); }
