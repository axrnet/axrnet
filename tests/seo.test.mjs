import test from 'node:test';
import assert from 'node:assert/strict';
import { createJsonLdScript, generateRobotsTxt, generateSitemap, serializeJsonLd } from '../packages/seo/dist/index.js';

test('sitemap generation emits escaped canonical URLs, dates, priorities and alternates', () => {
  const xml = generateSitemap([
    { url: '/', lastModified: new Date('2026-01-01T00:00:00Z'), changeFrequency: 'weekly', priority: 1, alternates: { fa: '/fa', en: '/en' } },
    { url: '/blog?a=1&b=2', priority: 0.6 },
  ], { siteUrl: 'https://example.test' });
  assert.match(xml, /https:\/\/example\.test\//);
  assert.match(xml, /<lastmod>2026-01-01T00:00:00\.000Z<\/lastmod>/);
  assert.match(xml, /hreflang="fa" href="https:\/\/example\.test\/fa"/);
  assert.match(xml, /\?a=1&amp;b=2/);
});

test('sitemap rejects duplicates, external URLs, invalid dates and out-of-range priorities', () => {
  assert.throws(() => generateSitemap([{ url: '/a' }, { url: '/a' }], { siteUrl: 'https://example.test' }), /Duplicate/);
  assert.throws(() => generateSitemap([{ url: 'https://evil.test/' }], { siteUrl: 'https://example.test' }), /origin/);
  assert.throws(() => generateSitemap([{ url: '/', lastModified: 'invalid' }], { siteUrl: 'https://example.test' }), /lastModified/);
  assert.throws(() => generateSitemap([{ url: '/', priority: 2 }], { siteUrl: 'https://example.test' }), /priority/);
});

test('robots generation provides safe defaults and validates paths and sitemap URLs', () => {
  const defaultRobots = generateRobotsTxt();
  assert.match(defaultRobots, /User-agent: \*/);
  assert.match(defaultRobots, /Disallow: \/api\//);
  const custom = generateRobotsTxt({ rules: [{ userAgent: 'Googlebot', allow: ['/public'], disallow: ['/private'], crawlDelay: 2 }], sitemap: 'https://example.test/sitemap.xml', host: 'example.test' });
  assert.match(custom, /Crawl-delay: 2/);
  assert.match(custom, /Sitemap: https:\/\/example\.test\/sitemap\.xml/);
  assert.throws(() => generateRobotsTxt({ rules: [{ disallow: ['not-absolute'] }] }), /absolute paths/);
  assert.throws(() => generateRobotsTxt({ sitemap: 'javascript:alert(1)' }), /HTTP or HTTPS/);
});

test('JSON-LD serialization prevents script termination injection', () => {
  const json = serializeJsonLd({ name: '</script><script>alert(1)</script>' });
  assert.doesNotMatch(json, /<\/script>/);
  assert.match(json, /\\u003c\/script\\u003e/);
  assert.match(createJsonLdScript({ '@type': 'Organization' }), /application\/ld\+json/);
});
