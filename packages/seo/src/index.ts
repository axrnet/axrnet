export interface SitemapEntry {
  readonly url: string;
  readonly lastModified?: string | Date;
  readonly changeFrequency?: 'always' | 'hourly' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'never';
  readonly priority?: number;
  readonly alternates?: Readonly<Record<string, string>>;
}

export interface SitemapOptions {
  readonly siteUrl: string;
  readonly maxEntries?: number;
}

export function generateSitemap(entries: readonly SitemapEntry[], options: SitemapOptions): string {
  const base = normalizeSiteUrl(options.siteUrl);
  const maxEntries = options.maxEntries ?? 50_000;
  if (!Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > 50_000) throw new RangeError('Sitemap maxEntries must be between 1 and 50000');
  if (entries.length > maxEntries) throw new RangeError(`Sitemap contains ${entries.length} entries; maximum is ${maxEntries}`);
  const seen = new Set<string>();
  const urls = entries.map((entry) => {
    const url = toAbsoluteUrl(entry.url, base);
    if (seen.has(url)) throw new TypeError(`Duplicate sitemap URL: ${url}`);
    seen.add(url);
    const fields = [`<loc>${xmlEscape(url)}</loc>`];
    if (entry.lastModified !== undefined) {
      const date = entry.lastModified instanceof Date ? entry.lastModified : new Date(entry.lastModified);
      if (!Number.isFinite(date.getTime())) throw new TypeError(`Invalid lastModified value for ${url}`);
      fields.push(`<lastmod>${date.toISOString()}</lastmod>`);
    }
    if (entry.changeFrequency) fields.push(`<changefreq>${entry.changeFrequency}</changefreq>`);
    if (entry.priority !== undefined) {
      if (!Number.isFinite(entry.priority) || entry.priority < 0 || entry.priority > 1) throw new RangeError(`Sitemap priority must be between 0 and 1 for ${url}`);
      fields.push(`<priority>${entry.priority.toFixed(1)}</priority>`);
    }
    if (entry.alternates) {
      for (const [language, href] of Object.entries(entry.alternates)) {
        if (!/^[A-Za-z0-9-]{2,35}$/.test(language)) throw new TypeError(`Invalid alternate language: ${language}`);
        fields.push(`<xhtml:link rel="alternate" hreflang="${xmlEscape(language)}" href="${xmlEscape(toAbsoluteUrl(href, base))}"/>`);
      }
    }
    return `<url>${fields.join('')}</url>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${urls.join('')}</urlset>`;
}

export interface RobotsRule {
  readonly userAgent?: string;
  readonly allow?: readonly string[];
  readonly disallow?: readonly string[];
  readonly crawlDelay?: number;
}
export interface RobotsOptions {
  readonly rules?: readonly RobotsRule[];
  readonly sitemap?: string | readonly string[];
  readonly host?: string;
}

export function generateRobotsTxt(options: RobotsOptions = {}): string {
  const rules = options.rules ?? [{ userAgent: '*', allow: ['/'], disallow: ['/api/', '/__axrnet/'] }];
  const lines: string[] = [];
  for (const rule of rules) {
    const userAgent = rule.userAgent ?? '*';
    if (!/^[A-Za-z0-9*_-]{1,100}$/.test(userAgent)) throw new TypeError('Invalid robots user-agent');
    lines.push(`User-agent: ${userAgent}`);
    for (const path of rule.allow ?? []) lines.push(`Allow: ${validateRobotsPath(path)}`);
    for (const path of rule.disallow ?? []) lines.push(`Disallow: ${validateRobotsPath(path)}`);
    if (rule.crawlDelay !== undefined) {
      if (!Number.isFinite(rule.crawlDelay) || rule.crawlDelay < 0 || rule.crawlDelay > 120) throw new RangeError('crawlDelay must be between 0 and 120');
      lines.push(`Crawl-delay: ${rule.crawlDelay}`);
    }
    lines.push('');
  }
  const sitemaps = options.sitemap === undefined ? [] : Array.isArray(options.sitemap) ? options.sitemap : [options.sitemap];
  for (const sitemap of sitemaps) {
    const url = new URL(sitemap);
    if (!['http:', 'https:'].includes(url.protocol)) throw new TypeError('Sitemap URL must use HTTP or HTTPS');
    lines.push(`Sitemap: ${url.href}`);
  }
  if (options.host) {
    const host = options.host.trim();
    if (!/^[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(host)) throw new TypeError('Invalid robots Host value');
    lines.push(`Host: ${host}`);
  }
  return `${lines.join('\n').trim()}\n`;
}

/** Safely serialize JSON-LD for an application/json-ld script element. */
export function serializeJsonLd(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function createJsonLdScript(value: unknown): string {
  return `<script type="application/ld+json">${serializeJsonLd(value)}</script>`;
}

function normalizeSiteUrl(value: string): URL {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol)) throw new TypeError('siteUrl must use HTTP or HTTPS');
  return new URL(url.href.endsWith('/') ? url.href : `${url.href}/`);
}
function toAbsoluteUrl(value: string, base: URL): string {
  const url = new URL(value, base);
  if (url.origin !== base.origin || !['http:', 'https:'].includes(url.protocol)) throw new TypeError('Sitemap entries must belong to the configured site origin');
  return url.href;
}
function validateRobotsPath(value: string): string {
  if (!value.startsWith('/') || value.includes('\n') || value.includes('\r')) throw new TypeError('Robots paths must be absolute paths without newlines');
  return value;
}
function xmlEscape(value: string): string {
  return value.replace(/[<>&"']/g, (character) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[character]!);
}
