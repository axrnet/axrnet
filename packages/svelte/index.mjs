import { matchAppRoute } from '@axrnet/app';

/** Svelte 5 SSR adapter. Inject render/hydrate functions from svelte/server and svelte. */
export function createSveltePageRenderer(options) {
  if (typeof options?.render !== 'function') throw new TypeError('createSveltePageRenderer requires the Svelte server render() function.');
  return async (input) => {
    let component = input.component;
    let props = input.props && typeof input.props === 'object' ? input.props : {};
    if (options.composePage) {
      const composed = await options.composePage({ ...input, page: input.component, layouts: input.layouts });
      component = composed.component;
      props = composed.props ?? props;
    } else if (input.layouts.length) {
      throw new Error('Svelte layout routes require a composePage() adapter because Svelte component composition is application-specific.');
    }
    if (!component) throw new TypeError('Svelte page module has no default component');
    const result = await options.render(component, { props });
    const body = result?.body;
    if (typeof body !== 'string') throw new TypeError('Svelte render() must return a body string.');
    const metadata = renderMetadata(input.metadata);
    const lang = escapeAttribute(options.documentLanguage ?? 'en');
    const state = safeJson({ pathname: input.context.url.pathname, props });
    const preloads = (options.clientPreloads ?? []).map((href) => `<link rel="modulepreload" href="${escapeAttribute(href)}">`).join('');
    const styles = (options.clientStyles ?? []).map((href) => `<link rel="stylesheet" href="${escapeAttribute(href)}">`).join('');
    const scripts = (options.clientScripts ?? []).map((src) => `<script type="module" src="${escapeAttribute(src)}"></script>`).join('');
    const html = `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${preloads}${styles}${metadata}${result.head ?? ''}</head><body><div id="axrnet-root">${body}</div><script type="application/json" id="__AXRNET_DATA__">${state}</script>${scripts}</body></html>`;
    return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': options.cacheControl ?? 'no-store' } });
  };
}

/** Hydrate an AXRNET page with Svelte 5's hydrate() function. */
export async function hydrateSvelteRoute(options) {
  if (typeof options.hydrate !== 'function') throw new TypeError('hydrateSvelteRoute requires Svelte hydrate().');
  const match = matchAppRoute(options.manifest, options.pathname, 'page');
  if (!match) throw new Error(`No AXRNET page route matches ${options.pathname}`);
  const [page, ...layoutModules] = await Promise.all([options.loadModule(match.route.file), ...match.route.layouts.map((file) => options.loadModule(file))]);
  if (!page.default) throw new TypeError(`Page module ${match.route.file} has no default Svelte component`);
  let component = page.default;
  let props = options.props && typeof options.props === 'object' ? options.props : {};
  if (options.composePage) {
    const composed = await options.composePage({ page: page.default, layouts: layoutModules.map((module) => module.default), props });
    component = composed.component;
    props = composed.props ?? props;
  } else if (layoutModules.length) {
    throw new Error('Svelte layout routes require a composePage() adapter.');
  }
  return options.hydrate(component, { target: options.container, props });
}

export function readSvelteHydrationState(documentLike) {
  const element = documentLike.getElementById('__AXRNET_DATA__');
  if (!element?.textContent) return undefined;
  try { return JSON.parse(element.textContent); }
  catch { throw new TypeError('AXRNET hydration state contains invalid JSON'); }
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
