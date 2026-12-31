import { matchAppRoute, type AppManifest, type AppRouteModule, type AppPageRenderInput } from '@axrnet/app';

export interface ReactRuntime {
  createElement(type: any, props?: any, ...children: any[]): any;
  readonly Suspense?: any;
}

export interface ReactDomServerRuntime {
  renderToString(element: any): string;
  /** Supply ReactDOMServer's renderToReadableStream for Suspense-aware streaming SSR. */
  renderToReadableStream?(element: any, options?: { nonce?: string; signal?: AbortSignal }): Promise<ReadableStream<Uint8Array>> | ReadableStream<Uint8Array>;
}

export interface ReactRootHandle {
  unmount(): void;
}

export interface ReactDomClientRuntime {
  hydrateRoot(container: Element | Document | DocumentFragment, element: any, options?: any): ReactRootHandle;
}

export interface ReactPageRendererOptions {
  readonly React: ReactRuntime;
  readonly ReactDOMServer: ReactDomServerRuntime;
  readonly clientEntry?: string;
  readonly clientScripts?: readonly string[];
  readonly clientStyles?: readonly string[];
  readonly clientPreloads?: readonly string[];
  readonly nonce?: string;
  readonly documentLanguage?: string;
  readonly cacheControl?: string;
  /** Uses Web Streams and React's renderToReadableStream when enabled. */
  readonly streaming?: boolean;
}

export type ReactPageRenderer = (input: AppPageRenderInput) => Response | Promise<Response>;

/** Creates the `renderPage` callback expected by createAppRouter. */
export function createReactPageRenderer(options: ReactPageRendererOptions): ReactPageRenderer {
  return (input) => {
    const tree = composeLayouts(options.React, input.component, input.layouts, input.props, input.loading, input.template);
    const head = renderMetadata(input.metadata);
    const state = safeJson({ pathname: input.context.url.pathname, props: input.props ?? {} });
    const nonce = options.nonce ? ` nonce="${escapeAttribute(options.nonce)}"` : '';
    const bootstrap = `<script type="application/json" id="__AXRNET_DATA__"${nonce}>${state}</script>`;
    const clientScripts = [...(options.clientScripts ?? []), ...(options.clientEntry ? [options.clientEntry] : [])];
    const client = clientScripts.map((src) => `<script type="module" src="${escapeAttribute(src)}"${nonce}></script>`).join('');
    const preloads = (options.clientPreloads ?? []).map((href) => `<link rel="modulepreload" href="${escapeAttribute(href)}">`).join('');
    const styles = (options.clientStyles ?? []).map((href) => `<link rel="stylesheet" href="${escapeAttribute(href)}">`).join('');
    const language = escapeAttribute(options.documentLanguage ?? 'en');
    const prefix = `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${preloads}${styles}${head}</head><body><div id="axrnet-root">`;
    const suffix = `</div>${bootstrap}${client}</body></html>`;

    if (options.streaming) {
      if (!options.ReactDOMServer.renderToReadableStream) {
        throw new Error('Streaming SSR requires ReactDOMServer.renderToReadableStream.');
      }
      return createStreamingHtmlResponse(
        options.ReactDOMServer.renderToReadableStream(tree, { ...(options.nonce ? { nonce: options.nonce } : {}), signal: input.context.request.signal }),
        prefix,
        suffix,
        options.cacheControl ?? 'no-store',
      );
    }

    const markup = options.ReactDOMServer.renderToString(tree);
    return new Response(`${prefix}${markup}${suffix}`, {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': options.cacheControl ?? 'no-store',
      },
    });
  };
}

/** Hydrate a server-rendered page using the same app manifest and route modules. */
export async function hydrateReactRoute(options: {
  readonly React: ReactRuntime;
  readonly ReactDOMClient: ReactDomClientRuntime;
  readonly manifest: AppManifest;
  readonly pathname: string;
  readonly container: Element | Document | DocumentFragment;
  readonly props: unknown;
  readonly loadModule: (file: string) => Promise<AppRouteModule>;
  readonly onMissingRoute?: (pathname: string) => void;
}): Promise<ReactRootHandle> {
  const match = matchAppRoute(options.manifest, options.pathname, 'page');
  if (!match) {
    options.onMissingRoute?.(options.pathname);
    throw new Error(`No AXRNET page route matches ${options.pathname}`);
  }
  const layoutCount = match.route.layouts.length;
  const modules = await Promise.all([
    options.loadModule(match.route.file),
    ...match.route.layouts.map((file) => options.loadModule(file)),
    ...(match.route.loadingFile ? [options.loadModule(match.route.loadingFile)] : []),
    ...(match.route.templateFile ? [options.loadModule(match.route.templateFile)] : []),
  ]);
  const page = modules[0]!;
  const layouts = modules.slice(1, layoutCount + 1);
  const loadingIndex = layoutCount + 1;
  const templateIndex = layoutCount + 1 + (match.route.loadingFile ? 1 : 0);
  const loading = match.route.loadingFile ? modules[loadingIndex]?.default : undefined;
  const template = match.route.templateFile ? modules[templateIndex]?.default : undefined;
  if (page.default === undefined) throw new TypeError(`Page module ${match.route.file} has no default React component`);
  const tree = composeLayouts(options.React, page.default, layouts.map((layout) => layout.default), options.props, loading, template);
  return options.ReactDOMClient.hydrateRoot(options.container, tree);
}

export function readHydrationState<T = unknown>(documentLike: Pick<Document, 'getElementById'>): T | undefined {
  const element = documentLike.getElementById('__AXRNET_DATA__');
  if (!element?.textContent) return undefined;
  try { return JSON.parse(element.textContent) as T; }
  catch { throw new TypeError('AXRNET hydration state contains invalid JSON'); }
}

/** Resolve a route's component tree without touching the live DOM. */
async function prepareReactRoute(options: {
  readonly React: ReactRuntime;
  readonly manifest: AppManifest;
  readonly pathname: string;
  readonly container: Element | Document | DocumentFragment;
  readonly props: unknown;
  readonly loadModule: (file: string) => Promise<AppRouteModule>;
}): Promise<unknown> {
  let tree: unknown;
  let captured = false;
  await hydrateReactRoute({
    ...options,
    ReactDOMClient: {
      hydrateRoot(_container, resolvedTree) {
        tree = resolvedTree;
        captured = true;
        return { unmount() {} };
      },
    },
  });
  if (!captured) throw new Error('AXRNET could not prepare the React route tree.');
  return tree;
}

export interface ReactNavigationOptions {
  readonly React: ReactRuntime;
  readonly ReactDOMClient: ReactDomClientRuntime;
  readonly manifest: AppManifest;
  readonly loadModule: (file: string) => Promise<AppRouteModule>;
  readonly document?: Document;
  readonly window?: Window;
  readonly fetcher?: typeof fetch;
  readonly parseDocument?: (html: string) => Document;
  readonly initialRoot?: ReactRootHandle;
  readonly prefetch?: 'intent' | 'none';
  readonly cacheEntries?: number;
  readonly cacheTtlMs?: number;
  readonly onError?: (error: unknown, url: URL) => void;
}

export interface ReactNavigationController {
  navigate(url: string | URL, options?: { replace?: boolean; scroll?: 'top' | 'preserve' }): Promise<boolean>;
  prefetch(url: string | URL): Promise<void>;
  stop(): void;
}

/**
 * Installs same-origin client navigation on ordinary anchors. Pages are fetched as
 * HTML, their server-rendered root is swapped, and the new route is hydrated with
 * the same manifest. Full document navigation remains the fallback on any mismatch.
 */
export function startReactNavigation(options: ReactNavigationOptions): ReactNavigationController {
  const doc = options.document ?? document;
  const win = options.window ?? window;
  const fetcher = options.fetcher ?? fetch;
  const parseDocument = options.parseDocument ?? ((html: string) => new DOMParser().parseFromString(html, 'text/html'));
  const cacheLimit = normalizeCacheEntries(options.cacheEntries ?? 32);
  const cacheTtl = normalizeCacheTtl(options.cacheTtlMs ?? 10_000);
  const cache = new Map<string, { html: string; expiresAt: number }>();
  const container = doc.getElementById('axrnet-root');
  if (!container) throw new Error('AXRNET navigation requires #axrnet-root');
  let rootHandle = options.initialRoot;
  let navigationSequence = 0;
  let activeController: AbortController | undefined;
  let stopped = false;

  const emit = (name: string, detail: Record<string, unknown>) => {
    const EventConstructor = globalThis.CustomEvent;
    doc.dispatchEvent(new EventConstructor(name, { detail }));
  };

  const getHtml = async (url: URL, signal?: AbortSignal): Promise<string> => {
    const key = url.href;
    const existing = cache.get(key);
    if (existing && existing.expiresAt > Date.now()) {
      cache.delete(key);
      cache.set(key, existing);
      return existing.html;
    }
    if (existing) cache.delete(key);
    const response = await fetcher(key, {
      method: 'GET',
      credentials: 'same-origin',
      headers: { accept: 'text/html', 'x-axrnet-navigation': '1' },
      ...(signal ? { signal } : {}),
    });
    // Response.url is the final URL after redirects. Do not inject HTML returned
    // by another origin, or silently hydrate a different same-origin destination.
    if (response.url) {
      const finalUrl = new URL(response.url);
      if (finalUrl.origin !== url.origin) throw new Error('AXRNET navigation rejected a cross-origin redirect.');
      if (finalUrl.pathname !== url.pathname || finalUrl.search !== url.search) {
        throw new Error('AXRNET navigation rejected a redirect to a different route.');
      }
    }
    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().includes('text/html')) throw new Error(`AXRNET navigation expected HTML but received ${contentType || 'an unknown content type'}`);
    if (response.status >= 500) throw new Error(`AXRNET navigation failed with HTTP ${response.status}`);
    const html = await response.text();
    const responseCacheTtl = navigationResponseCacheTtl(response, cacheTtl);
    if (cacheLimit > 0 && responseCacheTtl > 0 && !signal?.aborted) {
      cache.set(key, { html, expiresAt: Date.now() + responseCacheTtl });
      while (cache.size > cacheLimit) cache.delete(cache.keys().next().value as string);
    }
    return html;
  };

  const prefetch = async (input: string | URL): Promise<void> => {
    if (stopped || options.prefetch === 'none' || cacheLimit === 0) return;
    const url = new URL(input.toString(), win.location.href);
    if (url.origin !== win.location.origin || url.pathname === win.location.pathname && url.search === win.location.search) return;
    try { await getHtml(url); }
    catch (error) { options.onError?.(error, url); }
  };

  const navigate = async (input: string | URL, navigation: { replace?: boolean; scroll?: 'top' | 'preserve'; fromPopState?: boolean } = {}): Promise<boolean> => {
    const url = new URL(input.toString(), win.location.href);
    if (url.origin !== win.location.origin) return false;
    if (stopped) return false;
    activeController?.abort();
    const controller = new AbortController();
    activeController = controller;
    const sequence = ++navigationSequence;
    emit('axrnet:navigation:start', { url: url.href });
    try {
      const html = await getHtml(url, controller.signal);
      if (controller.signal.aborted || sequence !== navigationSequence) return false;
      const parsed = parseDocument(html);
      const incomingRoot = parsed.getElementById('axrnet-root');
      const state = readHydrationState<{ pathname?: string; props?: unknown }>(parsed);
      if (!incomingRoot || !state || typeof state.pathname !== 'string' || state.pathname !== url.pathname) {
        throw new Error('The response is not a valid AXRNET hydrated page for the requested route.');
      }

      // Resolve every async route module before changing the current page. A newer
      // navigation may start while modules are loading, so the sequence/abort check
      // immediately before this synchronous commit is the final ownership gate.
      const tree = await prepareReactRoute({
        React: options.React,
        manifest: options.manifest,
        pathname: state.pathname,
        container,
        props: state.props ?? {},
        loadModule: options.loadModule,
      });
      if (controller.signal.aborted || sequence !== navigationSequence || stopped) return false;

      rootHandle?.unmount?.();
      container.innerHTML = incomingRoot.innerHTML;
      syncManagedHead(doc, parsed);
      doc.documentElement.lang = parsed.documentElement.lang || doc.documentElement.lang;
      if (!navigation.fromPopState) {
        const stateData = { axrnet: true, scrollX: win.scrollX, scrollY: win.scrollY };
        if (navigation.replace) win.history.replaceState(stateData, '', url.href);
        else win.history.pushState(stateData, '', url.href);
      }
      // hydrateRoot is synchronous; no other navigation can interleave between the
      // ownership check above and attaching this route to the committed DOM.
      rootHandle = options.ReactDOMClient.hydrateRoot(container, tree);
      if (navigation.scroll !== 'preserve') {
        if (url.hash) {
          const target = doc.getElementById(decodeURIComponent(url.hash.slice(1)));
          target?.scrollIntoView();
        } else {
          win.scrollTo(0, 0);
        }
      }
      emit('axrnet:navigation:complete', { url: url.href });
      return true;
    } catch (error) {
      if (!controller.signal.aborted && sequence === navigationSequence && !stopped) {
        options.onError?.(error, url);
        emit('axrnet:navigation:error', { url: url.href, message: error instanceof Error ? error.message : String(error) });
      }
      return false;
    } finally {
      if (activeController === controller) activeController = undefined;
    }
  };

  const findAnchor = (event: Event): HTMLAnchorElement | undefined => {
    const target = event.target as Element | null;
    const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null;
    return anchor ?? undefined;
  };
  const isEligible = (anchor: HTMLAnchorElement): URL | undefined => {
    if (anchor.hasAttribute('download') || anchor.target && anchor.target !== '_self' || anchor.relList.contains('external') || anchor.dataset['axrnetPrefetch'] === 'false') return undefined;
    const url = new URL(anchor.href, win.location.href);
    if (url.origin !== win.location.origin || !['http:', 'https:'].includes(url.protocol)) return undefined;
    if (/\.(?:pdf|zip|png|jpe?g|gif|svg|webp|avif|mp4|mp3|json|xml)$/i.test(url.pathname)) return undefined;
    return url;
  };
  const onClick = (event: Event) => {
    const mouse = event as MouseEvent;
    if (event.defaultPrevented || mouse.button !== 0 || mouse.metaKey || mouse.ctrlKey || mouse.shiftKey || mouse.altKey) return;
    const anchor = findAnchor(event);
    if (!anchor) return;
    const url = isEligible(anchor);
    if (!url) return;
    if (url.pathname === win.location.pathname && url.search === win.location.search && url.hash) return;
    event.preventDefault();
    const expectedSequence = navigationSequence + 1;
    void navigate(url).then((handled) => {
      // A superseded navigation is not a failure of the current navigation and
      // must never trigger a full-page fallback over the newer destination.
      if (!handled && !stopped && navigationSequence === expectedSequence) win.location.assign(url.href);
    });
  };
  const onIntent = (event: Event) => {
    const anchor = findAnchor(event);
    if (!anchor) return;
    const url = isEligible(anchor);
    if (url) void prefetch(url);
  };
  const onPopState = () => {
    const expectedSequence = navigationSequence + 1;
    void navigate(win.location.href, { replace: true, scroll: 'preserve', fromPopState: true }).then((handled) => {
      if (!handled && !stopped && navigationSequence === expectedSequence) win.location.reload();
    });
  };

  doc.addEventListener('click', onClick);
  if (options.prefetch !== 'none') {
    doc.addEventListener('pointerover', onIntent);
    doc.addEventListener('focusin', onIntent);
  }
  win.addEventListener('popstate', onPopState);

  return {
    navigate,
    prefetch,
    stop() {
      if (stopped) return;
      stopped = true;
      navigationSequence += 1;
      activeController?.abort();
      doc.removeEventListener('click', onClick);
      doc.removeEventListener('pointerover', onIntent);
      doc.removeEventListener('focusin', onIntent);
      win.removeEventListener('popstate', onPopState);
      cache.clear();
      rootHandle?.unmount?.();
      rootHandle = undefined;
    },
  };
}

function normalizeCacheEntries(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > 512) {
    throw new TypeError('React navigation cacheEntries must be an integer between 0 and 512');
  }
  return value;
}

function normalizeCacheTtl(value: number): number {
  if (!Number.isFinite(value) || value < 0 || value > 86_400_000) {
    throw new TypeError('React navigation cacheTtlMs must be between 0 and 86400000 milliseconds');
  }
  return Math.floor(value);
}

function navigationResponseCacheTtl(response: Response, configuredTtl: number): number {
  if (configuredTtl <= 0 || response.status !== 200) return 0;
  const cacheControl = response.headers.get('cache-control');
  // Be conservative: an unlabelled response is not assumed to be public/cacheable.
  if (!cacheControl) return 0;
  const directives = cacheControl.split(',').map((item) => item.trim().toLowerCase());
  const names = new Set(directives.map((item) => item.split('=', 1)[0]?.trim()).filter(Boolean));
  if (['no-store', 'no-cache', 'must-revalidate', 'proxy-revalidate'].some((name) => names.has(name))) return 0;
  const vary = (response.headers.get('vary') ?? '').split(',').map((item) => item.trim().toLowerCase()).filter(Boolean);
  // The navigation request always sends these two headers with fixed values.
  // Any other Vary dimension could make a URL-only in-memory key reuse the wrong page.
  if (vary.some((name) => !['accept', 'x-axrnet-navigation'].includes(name))) return 0;
  // A visibility directive (`public` or `private`) does not define freshness.
  // Require an explicit positive max-age before the in-memory router may reuse HTML.
  const maxAgeDirective = directives.find((item) => item.startsWith('max-age='));
  if (!maxAgeDirective) return 0;
  const seconds = Number(maxAgeDirective.slice('max-age='.length).replace(/^"|"$/g, ''));
  if (!Number.isSafeInteger(seconds) || seconds <= 0) return 0;
  return Math.min(configuredTtl, seconds * 1000);
}

function syncManagedHead(current: Document, incoming: Document): void {
  for (const element of Array.from(current.head.querySelectorAll('[data-axrnet-managed="true"]'))) element.remove();
  for (const element of Array.from(incoming.head.querySelectorAll('[data-axrnet-managed="true"]'))) {
    current.head.appendChild(current.importNode(element, true));
  }
}

function createStreamingHtmlResponse(
  appStreamPromise: Promise<ReadableStream<Uint8Array>> | ReadableStream<Uint8Array>,
  prefix: string,
  suffix: string,
  cacheControl: string,
): Promise<Response> {
  return Promise.resolve(appStreamPromise).then((appStream) => {
    const reader = appStream.getReader();
    const encoder = new TextEncoder();
    let prefixSent = false;
    let readerReleased = false;
    const releaseReader = () => {
      if (readerReleased) return;
      readerReleased = true;
      reader.releaseLock();
    };
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(prefix));
        prefixSent = true;
      },
      async pull(controller) {
        if (!prefixSent) {
          controller.enqueue(encoder.encode(prefix));
          prefixSent = true;
          return;
        }
        try {
          const chunk = await reader.read();
          if (chunk.done) {
            controller.enqueue(encoder.encode(suffix));
            controller.close();
            releaseReader();
            return;
          }
          controller.enqueue(chunk.value);
        } catch (error) {
          controller.error(error);
          releaseReader();
        }
      },
      async cancel(reason) {
        try { await reader.cancel(reason); }
        finally { releaseReader(); }
      },
    });
    return new Response(body, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': cacheControl, 'x-axrnet-render-mode': 'stream' },
    });
  });
}

function composeLayouts(react: ReactRuntime, component: unknown, layouts: readonly unknown[], props: unknown, loading?: unknown, template?: unknown): unknown {
  if (component === undefined || component === null) throw new TypeError('Page module has no default component');
  let tree = react.createElement(component, isRecord(props) ? props : { value: props });
  if (loading !== undefined) {
    if (!react.Suspense) throw new Error('A loading.tsx boundary requires React.Suspense in the supplied React runtime.');
    tree = react.createElement(react.Suspense, { fallback: react.createElement(loading, {}) }, tree);
  }
  if (template !== undefined) tree = react.createElement(template, { children: tree });
  for (let index = layouts.length - 1; index >= 0; index -= 1) {
    const layout = layouts[index];
    if (layout === undefined || layout === null) throw new TypeError('Layout module has no default component');
    tree = react.createElement(layout, { children: tree });
  }
  return tree;
}

function renderMetadata(value: unknown): string {
  if (!isRecord(value)) return '';
  const tags: string[] = [];
  const base = typeof value['metadataBase'] === 'string' ? value['metadataBase'] : undefined;
  const title = resolveTitle(value['title']);
  if (title) tags.push(`<title data-axrnet-managed="true">${escapeHtml(title)}</title>`);

  const standard: ReadonlyArray<readonly [string, unknown]> = [
    ['description', value['description']],
    ['application-name', value['applicationName']],
    ['author', resolveAuthors(value['authors'])],
    ['generator', value['generator']],
    ['keywords', Array.isArray(value['keywords']) ? value['keywords'].filter((item): item is string => typeof item === 'string').join(', ') : value['keywords']],
    ['creator', value['creator']],
    ['publisher', value['publisher']],
    ['category', value['category']],
    ['referrer', value['referrer']],
    ['theme-color', value['themeColor']],
  ];
  for (const [name, content] of standard) {
    if (typeof content === 'string' && content.trim()) tags.push(metaName(name, content));
  }

  const robots = renderRobots(value['robots']);
  if (robots) tags.push(metaName('robots', robots));

  const canonical = isRecord(value['alternates']) && typeof value['alternates']['canonical'] === 'string'
    ? value['alternates']['canonical'] : value['canonical'];
  if (typeof canonical === 'string') {
    const href = resolveMetadataUrl(canonical, base);
    if (href) tags.push(`<link data-axrnet-managed="true" rel="canonical" href="${escapeAttribute(href)}">`);
  }
  if (isRecord(value['alternates']) && isRecord(value['alternates']['languages'])) {
    for (const [language, hrefValue] of Object.entries(value['alternates']['languages'])) {
      if (typeof hrefValue !== 'string') continue;
      const href = resolveMetadataUrl(hrefValue, base);
      if (href && /^[A-Za-z0-9-]{2,35}$/.test(language)) tags.push(`<link data-axrnet-managed="true" rel="alternate" hreflang="${escapeAttribute(language)}" href="${escapeAttribute(href)}">`);
    }
  }

  if (isRecord(value['openGraph'])) {
    const og = value['openGraph'];
    for (const [key, content] of Object.entries(og)) {
      const imageLike = /^(?:images?|audio|videos?)$/i.test(key);
      const normalizedKey = key === 'images' ? 'image' : key === 'videos' ? 'video' : key === 'localeAlternate' ? 'locale:alternate' : key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
      if (!/^[A-Za-z][A-Za-z0-9:_-]*$/.test(normalizedKey)) continue;
      if (typeof content === 'string') {
        const resolved = imageLike ? resolveMetadataUrl(content, base) : content;
        if (resolved) tags.push(metaProperty(`og:${normalizedKey}`, resolved));
      } else if (Array.isArray(content) || imageLike && isRecord(content)) {
        const items = Array.isArray(content) ? content : [content];
        for (const item of items) {
          if (typeof item === 'string') {
            const resolved = imageLike ? resolveMetadataUrl(item, base) : item;
            if (resolved) tags.push(metaProperty(`og:${normalizedKey}`, resolved));
          } else if (isRecord(item) && imageLike) {
            const resolved = typeof item['url'] === 'string' ? resolveMetadataUrl(item['url'], base) : undefined;
            if (resolved) tags.push(metaProperty(`og:${normalizedKey}`, resolved));
            if (typeof item['alt'] === 'string' && normalizedKey === 'image') tags.push(metaProperty('og:image:alt', item['alt']));
            if (typeof item['width'] === 'number' && normalizedKey === 'image') tags.push(metaProperty('og:image:width', String(item['width'])));
            if (typeof item['height'] === 'number' && normalizedKey === 'image') tags.push(metaProperty('og:image:height', String(item['height'])));
          }
        }
      }
    }
  }

  if (isRecord(value['twitter'])) {
    for (const [key, content] of Object.entries(value['twitter'])) {
      const normalizedKey = key === 'images' ? 'image' : key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
      if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(normalizedKey)) continue;
      if (typeof content === 'string') tags.push(metaName(`twitter:${normalizedKey}`, content));
      else if (Array.isArray(content)) {
        for (const item of content) if (typeof item === 'string') tags.push(metaName(`twitter:${normalizedKey}`, /image/i.test(key) ? resolveMetadataUrl(item, base) ?? item : item));
      }
    }
  }

  const icons = value['icons'];
  if (typeof icons === 'string') {
    const href = resolveMetadataUrl(icons, base);
    if (href) tags.push(`<link data-axrnet-managed="true" rel="icon" href="${escapeAttribute(href)}">`);
  } else if (Array.isArray(icons)) {
    for (const icon of icons) {
      if (typeof icon === 'string') {
        const href = resolveMetadataUrl(icon, base);
        if (href) tags.push(`<link data-axrnet-managed="true" rel="icon" href="${escapeAttribute(href)}">`);
      } else if (isRecord(icon) && typeof icon['url'] === 'string') {
        const href = resolveMetadataUrl(icon['url'], base);
        const rel = icon['rel'] === 'apple-touch-icon' ? 'apple-touch-icon' : 'icon';
        const sizes = typeof icon['sizes'] === 'string' ? ` sizes="${escapeAttribute(icon['sizes'])}"` : '';
        const type = typeof icon['type'] === 'string' ? ` type="${escapeAttribute(icon['type'])}"` : '';
        if (href) tags.push(`<link data-axrnet-managed="true" rel="${rel}" href="${escapeAttribute(href)}"${sizes}${type}>`);
      }
    }
  } else if (isRecord(icons)) {
    for (const [rel, iconValue] of Object.entries(icons)) {
      const values = Array.isArray(iconValue) ? iconValue : [iconValue];
      for (const icon of values) {
        const hrefValue = typeof icon === 'string' ? icon : isRecord(icon) && typeof icon['url'] === 'string' ? icon['url'] : undefined;
        if (!hrefValue) continue;
        const href = resolveMetadataUrl(hrefValue, base);
        if (!href) continue;
        const safeRel = rel === 'apple' ? 'apple-touch-icon' : rel === 'shortcut' ? 'shortcut icon' : rel === 'icon' ? 'icon' : undefined;
        if (!safeRel) continue;
        const sizes = isRecord(icon) && typeof icon['sizes'] === 'string' ? ` sizes="${escapeAttribute(icon['sizes'])}"` : '';
        tags.push(`<link data-axrnet-managed="true" rel="${safeRel}" href="${escapeAttribute(href)}"${sizes}>`);
      }
    }
  }

  if (typeof value['manifest'] === 'string') {
    const href = resolveMetadataUrl(value['manifest'], base);
    if (href) tags.push(`<link data-axrnet-managed="true" rel="manifest" href="${escapeAttribute(href)}">`);
  }
  if (isRecord(value['verification'])) {
    for (const [provider, token] of Object.entries(value['verification'])) {
      if (typeof token === 'string' && /^[A-Za-z][A-Za-z0-9_-]*$/.test(provider)) tags.push(metaName(`${provider}-site-verification`, token));
    }
  }
  if (isRecord(value['other'])) {
    for (const [name, content] of Object.entries(value['other'])) {
      if (typeof content === 'string' && /^[A-Za-z][A-Za-z0-9:_-]*$/.test(name)) tags.push(metaName(name, content));
    }
  }
  if (value['jsonLd'] !== undefined) {
    const values = Array.isArray(value['jsonLd']) ? value['jsonLd'] : [value['jsonLd']];
    for (const jsonLd of values) tags.push(`<script data-axrnet-managed="true" type="application/ld+json">${safeJson(jsonLd)}</script>`);
  }
  return tags.join('');
}

function resolveTitle(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (!isRecord(value)) return undefined;
  if (typeof value['absolute'] === 'string') return value['absolute'];
  if (typeof value['default'] === 'string') return value['default'];
  return undefined;
}
function resolveAuthors(value: unknown): string | undefined {
  if (!Array.isArray(value)) return typeof value === 'string' ? value : undefined;
  const authors = value.map((author) => typeof author === 'string' ? author : isRecord(author) && typeof author['name'] === 'string' ? author['name'] : undefined).filter((author): author is string => Boolean(author));
  return authors.length ? authors.join(', ') : undefined;
}
function renderRobots(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (!isRecord(value)) return undefined;
  const tokens: string[] = [];
  for (const [key, entry] of Object.entries(value)) {
    const normalized = key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
    if (typeof entry === 'boolean') {
      if (key === 'index' || key === 'follow') tokens.push(entry ? key : `no${key}`);
      else if (entry) tokens.push(normalized);
    } else if (typeof entry === 'number' && Number.isFinite(entry)) tokens.push(`${normalized}:${entry}`);
    else if (typeof entry === 'string' && /^[A-Za-z0-9:_-]+$/.test(entry)) tokens.push(`${normalized}:${entry}`);
  }
  return tokens.join(', ') || undefined;
}
function resolveMetadataUrl(value: string, base?: string): string | undefined {
  try {
    const url = base ? new URL(value, base) : new URL(value, 'http://axrnet.invalid');
    if (!['http:', 'https:'].includes(url.protocol)) return undefined;
    return base || /^https?:\/\//i.test(value) ? url.href : `${url.pathname}${url.search}${url.hash}`;
  } catch { return undefined; }
}
function metaName(name: string, content: string): string {
  return `<meta data-axrnet-managed="true" name="${escapeAttribute(name)}" content="${escapeAttribute(content)}">`;
}
function metaProperty(property: string, content: string): string {
  return `<meta data-axrnet-managed="true" property="${escapeAttribute(property)}" content="${escapeAttribute(content)}">`;
}

function safeJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}
function escapeHtml(value: string): string { return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!); }
function escapeAttribute(value: string): string { return escapeHtml(value); }
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
