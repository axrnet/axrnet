export class SafeHtml {
  public constructor(public readonly value: string) {}
}
export function safeHtml(value: string): SafeHtml { return new SafeHtml(value); }
export function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
}
export interface TemplateOptions { readonly cache?: boolean; readonly maxDepth?: number; }

/** Small, logic-light template engine. Variables are escaped; raw HTML requires SafeHtml. */
export class TemplateEngine {
  private readonly templates = new Map<string, string>();
  private readonly cache = new Map<string, (data: Readonly<Record<string, unknown>>) => string>();
  private readonly cacheEnabled: boolean;
  private readonly maxDepth: number;
  public constructor(options: TemplateOptions = {}) { this.cacheEnabled = options.cache ?? true; this.maxDepth = options.maxDepth ?? 12; }
  public register(name: string, template: string): this {
    if (!/^[A-Za-z0-9_./-]+$/.test(name) || name.includes('..')) throw new TypeError(`Invalid template name: ${name}`);
    this.templates.set(name, template);
    this.cache.delete(name);
    return this;
  }
  public render(name: string, data: Readonly<Record<string, unknown>> = {}): string {
    const template = this.templates.get(name);
    if (template === undefined) throw new Error(`Template not found: ${name}`);
    let renderer = this.cache.get(name);
    if (!renderer || !this.cacheEnabled) {
      renderer = (context) => this.renderString(template, context, 0);
      if (this.cacheEnabled) this.cache.set(name, renderer);
    }
    return renderer(data);
  }
  public renderString(template: string, data: Readonly<Record<string, unknown>> = {}, depth = 0): string {
    if (depth > this.maxDepth) throw new Error('Template maximum nesting depth exceeded');
    let output = template;
    output = output.replace(/\{\{#if\s+([A-Za-z0-9_.]+)\s*\}\}([\s\S]*?)\{\{\/if\}\}/g, (_match, path: string, body: string) => {
      return isTruthy(resolvePath(data, path)) ? this.renderString(body, data, depth + 1) : '';
    });
    output = output.replace(/\{\{#each\s+([A-Za-z0-9_.]+)\s*\}\}([\s\S]*?)\{\{\/each\}\}/g, (_match, path: string, body: string) => {
      const items = resolvePath(data, path);
      if (!Array.isArray(items)) return '';
      return items.map((item, index) => this.renderString(body, { ...data, this: item, '@index': index }, depth + 1)).join('');
    });
    output = output.replace(/\{\{>\s*([A-Za-z0-9_.\/-]+)\s*\}\}/g, (_match, name: string) => {
      const partial = this.templates.get(name);
      if (partial === undefined) throw new Error(`Partial not found: ${name}`);
      return this.renderString(partial, data, depth + 1);
    });
    output = output.replace(/\{\{\{\s*([A-Za-z0-9_.@-]+)\s*\}\}\}/g, (_match, path: string) => {
      const value = resolvePath(data, path);
      if (!(value instanceof SafeHtml)) throw new TypeError(`Raw template value "${path}" must be wrapped with safeHtml()`);
      return value.value;
    });
    output = output.replace(/\{\{\s*([A-Za-z0-9_.@-]+)\s*\}\}/g, (_match, path: string) => {
      const value = resolvePath(data, path);
      return value instanceof SafeHtml ? value.value : escapeHtml(value);
    });
    return output;
  }
}
function resolvePath(data: Readonly<Record<string, unknown>>, path: string): unknown {
  return path.split('.').reduce<unknown>((value, key) => value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined, data);
}
function isTruthy(value: unknown): boolean { return Array.isArray(value) ? value.length > 0 : Boolean(value); }
