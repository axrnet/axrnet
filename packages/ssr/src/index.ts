export interface RenderResult { readonly html: string; readonly head?: string; readonly state?: unknown; }
export interface SsrAdapter<Props = unknown> { render(component: string, props: Props): Promise<RenderResult> | RenderResult; }
export interface SsrPage<Props = unknown> {
  readonly component: string;
  readonly props: Props;
  readonly title?: string;
  readonly head?: string;
  readonly assets?: string;
}
export interface SsrDocumentOptions { readonly nonce?: string; }

/** Framework-neutral SSR shell. React/Vue/Svelte adapters implement SsrAdapter. */
export class SsrEngine<Props = unknown> {
  public constructor(private readonly adapter: SsrAdapter<Props>) {}
  public async render(page: SsrPage<Props>, documentTemplate: string, options: SsrDocumentOptions = {}): Promise<Response> {
    const result = await this.adapter.render(page.component, page.props);
    const title = page.title ? `<title>${escapeHtml(page.title)}</title>` : '';
    const head = `${title}${page.head ?? ''}${result.head ?? ''}${page.assets ?? ''}`;
    const app = `<div id="app" data-axrnet-page="${escapeAttribute(page.component)}">${result.html}</div>`;
    const state = result.state === undefined ? '' : `<script type="application/json" id="axrnet-page-state"${options.nonce ? ` nonce="${escapeAttribute(options.nonce)}"` : ''}>${safeJson(result.state)}</script>`;
    const html = documentTemplate
      .replace('<!--axrnet:head-->', head)
      .replace('<!--axrnet:app-->', `${app}${state}`);
    if (html.includes('<!--axrnet:head-->') || html.includes('<!--axrnet:app-->')) throw new Error('SSR document template is missing required insertion points');
    return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
  }
}
function escapeHtml(value: string): string { return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!); }
function escapeAttribute(value: string): string { return escapeHtml(value); }
function safeJson(value: unknown): string { return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026'); }
