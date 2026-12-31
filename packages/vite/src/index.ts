export interface ViteManifestEntry {
  readonly file: string;
  readonly name?: string;
  readonly src?: string;
  readonly isEntry?: boolean;
  readonly isDynamicEntry?: boolean;
  readonly imports?: readonly string[];
  readonly dynamicImports?: readonly string[];
  readonly css?: readonly string[];
  readonly assets?: readonly string[];
}
export type ViteManifest = Readonly<Record<string, ViteManifestEntry>>;
export interface ViteAssetOptions { readonly base?: string; readonly devServerUrl?: string; }
export class ViteAssets {
  private readonly base: string;
  public constructor(private readonly manifest: ViteManifest, private readonly options: ViteAssetOptions = {}) {
    this.base = options.base ?? '/';
  }
  public resolve(entry: string): { readonly scripts: readonly string[]; readonly styles: readonly string[]; readonly preloads: readonly string[] } {
    if (this.options.devServerUrl) return { scripts: [`${trimSlash(this.options.devServerUrl)}/@vite/client`, `${trimSlash(this.options.devServerUrl)}/${entry.replace(/^\//, '')}`], styles: [], preloads: [] };
    const visited = new Set<string>();
    const scripts: string[] = [];
    const styles = new Set<string>();
    const preloads = new Set<string>();
    const visit = (key: string): void => {
      if (visited.has(key)) return;
      visited.add(key);
      const item = this.manifest[key];
      if (!item) throw new Error(`Vite manifest entry not found: ${key}`);
      for (const dependency of item.imports ?? []) { visit(dependency); const dependencyEntry = this.manifest[dependency]; if (dependencyEntry) preloads.add(this.assetUrl(dependencyEntry.file)); }
      for (const css of item.css ?? []) styles.add(this.assetUrl(css));
      for (const asset of item.assets ?? []) preloads.add(this.assetUrl(asset));
      if (item.isEntry || key === entry) scripts.push(this.assetUrl(item.file));
    };
    visit(entry);
    return { scripts, styles: [...styles], preloads: [...preloads] };
  }
  public tags(entry: string): string {
    const assets = this.resolve(entry);
    const links = [
      ...assets.preloads.map((href) => `<link rel="modulepreload" href="${escapeAttribute(href)}">`),
      ...assets.styles.map((href) => `<link rel="stylesheet" href="${escapeAttribute(href)}">`),
    ];
    const scripts = assets.scripts.map((src) => `<script type="module" src="${escapeAttribute(src)}"></script>`);
    return [...links, ...scripts].join('\n');
  }
  private assetUrl(file: string): string { return `${trimSlash(this.base)}/${file.replace(/^\//, '')}`; }
}
function trimSlash(value: string): string { return value.replace(/\/+$/, ''); }
function escapeAttribute(value: string): string { return value.replace(/[&"<>]/g, (character) => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' })[character]!); }
