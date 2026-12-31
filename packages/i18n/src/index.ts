export type TranslationCatalog = Readonly<Record<string, string>>;
export interface I18nOptions { readonly locale: string; readonly fallbackLocale?: string; readonly catalogs: Readonly<Record<string, TranslationCatalog>>; }
export class Translator {
  public readonly locale: string;
  private readonly fallbackLocale: string;
  private readonly catalogs: Readonly<Record<string, TranslationCatalog>>;
  public constructor(options: I18nOptions) {
    this.locale = normalizeLocale(options.locale);
    this.fallbackLocale = normalizeLocale(options.fallbackLocale ?? 'en');
    this.catalogs = options.catalogs;
  }
  public t(key: string, variables: Readonly<Record<string, string | number>> = {}): string {
    const template = this.catalogs[this.locale]?.[key] ?? this.catalogs[this.fallbackLocale]?.[key] ?? key;
    return template.replace(/\{([A-Za-z0-9_]+)\}/g, (match, name: string) => variables[name] === undefined ? match : String(variables[name]));
  }
}
export function negotiateLocale(header: string | null, supported: readonly string[], fallback: string): string {
  const normalized = new Set(supported.map(normalizeLocale));
  for (const item of (header ?? '').split(',').map((part) => part.split(';')[0]?.trim()).filter(Boolean)) {
    const locale = normalizeLocale(item!);
    if (normalized.has(locale)) return locale;
    const language = locale.split('-')[0]!;
    const match = [...normalized].find((candidate) => candidate.split('-')[0] === language);
    if (match) return match;
  }
  return normalizeLocale(fallback);
}
function normalizeLocale(locale: string): string { return locale.trim().replace(/_/g, '-').toLowerCase(); }
