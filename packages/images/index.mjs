import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';

const MIME_BY_EXTENSION = new Map([
  ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.png', 'image/png'],
  ['.webp', 'image/webp'], ['.avif', 'image/avif'], ['.gif', 'image/gif'],
]);
const DEFAULT_FORMATS = new Set(['avif', 'webp', 'jpeg', 'png']);
const MIME_BY_FORMAT = { avif: 'image/avif', webp: 'image/webp', jpeg: 'image/jpeg', png: 'image/png' };

/** Build a same-origin optimization URL. The source is validated but never fetched here. */
export function imageUrl(source, options = {}) {
  const normalizedSource = validateImageSource(source, options.remoteHosts ?? []);
  const width = options.width;
  const quality = options.quality ?? 75;
  const format = options.format ?? 'auto';
  if (width !== undefined && (!Number.isInteger(width) || width < 1 || width > 4096)) throw new RangeError('Image width must be an integer between 1 and 4096');
  if (!Number.isInteger(quality) || quality < 1 || quality > 100) throw new RangeError('Image quality must be an integer between 1 and 100');
  if (!['auto', 'avif', 'webp', 'jpeg', 'png'].includes(format)) throw new TypeError('Unsupported output image format');
  const params = new URLSearchParams({ url: normalizedSource, q: String(quality), f: format });
  if (width !== undefined) params.set('w', String(width));
  const basePath = options.path ?? '/__axrnet/image';
  if (!basePath.startsWith('/') || basePath.startsWith('//')) throw new TypeError('Image handler path must be a same-origin absolute path');
  return `${basePath}?${params.toString()}`;
}

/**
 * Create an image endpoint. Source loading and transformation are explicit dependencies;
 * no arbitrary remote URL is fetched unless its host is allow-listed.
 */
export function createImageHandler(options) {
  if (!options || typeof options.loadSource !== 'function' || typeof options.transform !== 'function') {
    throw new TypeError('createImageHandler requires loadSource and transform functions');
  }
  const maxWidth = options.maxWidth ?? 4096;
  const maxInputBytes = options.maxInputBytes ?? 20 * 1024 * 1024;
  const maxCacheEntries = options.maxCacheEntries ?? 128;
  const cacheControl = options.cacheControl ?? 'public, max-age=60, stale-while-revalidate=300';
  const cacheTtlMs = options.cacheTtlMs ?? 60_000;
  const formats = new Set(options.formats ?? DEFAULT_FORMATS);
  const cache = new Map();

  return async function handleImageRequest(request) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
    }
    const url = new URL(request.url);
    let source;
    try { source = validateImageSource(url.searchParams.get('url') ?? '', options.remoteHosts ?? []); }
    catch (error) { return jsonError(400, error.message); }
    const width = parsePositiveInteger(url.searchParams.get('w') ?? '1200', 'width');
    const quality = parsePositiveInteger(url.searchParams.get('q') ?? '75', 'quality');
    if (!width || width > maxWidth) return jsonError(400, `Image width must be between 1 and ${maxWidth}.`);
    if (!quality || quality > 100) return jsonError(400, 'Image quality must be between 1 and 100.');
    const requestedFormat = url.searchParams.get('f') ?? 'auto';
    const format = chooseFormat(requestedFormat, request.headers.get('accept') ?? '', formats);
    if (!format) return jsonError(400, 'Unsupported image output format.');

    const cacheKey = createHash('sha256').update(`${source}\0${width}\0${quality}\0${format}`).digest('hex');
    const cached = cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      cache.delete(cacheKey);
      cache.set(cacheKey, cached);
      if (request.headers.get('if-none-match') === cached.etag) return new Response(null, { status: 304, headers: imageHeaders(cached, cacheControl) });
      return new Response(request.method === 'HEAD' ? null : cached.body, { status: 200, headers: imageHeaders(cached, cacheControl) });
    }
    if (cached) cache.delete(cacheKey);

    let input;
    try {
      input = await options.loadSource(source, request);
    } catch (error) {
      if (options.onSourceError) options.onSourceError(error, source);
      return jsonError(404, 'Image source could not be loaded.');
    }
    if (!input || !(input.bytes instanceof Uint8Array) || input.bytes.byteLength === 0) return jsonError(404, 'Image source is empty or unavailable.');
    if (input.bytes.byteLength > maxInputBytes) return jsonError(413, 'Image source exceeds the configured size limit.');
    if (!isSupportedInputType(input.contentType)) return jsonError(415, 'Image source content type is not supported.');

    let output;
    try {
      output = await options.transform(input.bytes, {
        width, quality, format, contentType: input.contentType,
        ...(request.signal.aborted ? { signal: request.signal } : {}),
      });
    } catch (error) {
      options.onTransformError?.(error, source);
      return jsonError(422, 'Image transformation failed.');
    }
    if (!output || !(output.bytes instanceof Uint8Array) || output.bytes.byteLength === 0 || output.bytes.byteLength > (options.maxOutputBytes ?? 20 * 1024 * 1024)) {
      return jsonError(500, 'Image transformer returned an invalid output.');
    }
    const expectedMime = MIME_BY_FORMAT[format];
    if (output.contentType !== expectedMime) return jsonError(500, 'Image transformer returned an unexpected content type.');
    const body = new Uint8Array(output.bytes);
    const entry = {
      body,
      contentType: output.contentType,
      etag: `"${createHash('sha256').update(body).digest('base64url')}"`,
      lastModified: input.lastModified instanceof Date ? input.lastModified.toUTCString() : undefined,
      expiresAt: Date.now() + cacheTtlMs,
    };
    if (maxCacheEntries > 0) {
      cache.set(cacheKey, entry);
      while (cache.size > maxCacheEntries) cache.delete(cache.keys().next().value);
    }
    if (request.headers.get('if-none-match') === entry.etag) return new Response(null, { status: 304, headers: imageHeaders(entry, cacheControl) });
    return new Response(request.method === 'HEAD' ? null : body, { status: 200, headers: imageHeaders(entry, cacheControl) });
  };
}

/** Load local public/ assets while preventing traversal and symlink escapes. */
export function createLocalImageLoader(options) {
  if (!options?.publicDirectory) throw new TypeError('publicDirectory is required');
  const maxBytes = options.maxBytes ?? 20 * 1024 * 1024;
  let rootPromise;
  return async (source) => {
    if (!source.startsWith('/') || source.startsWith('//') || source.includes('\\') || source.includes('\0')) throw new TypeError('Only root-relative local image paths are accepted');
    const decoded = decodeURIComponent(source.split(/[?#]/, 1)[0]);
    if (decoded.split('/').some((part) => part === '..' || part === '.')) throw new TypeError('Image path traversal is not allowed');
    const root = await (rootPromise ??= realpath(resolve(options.publicDirectory)));
    const candidate = resolve(root, `.${decoded}`);
    const candidateRelative = relative(root, candidate);
    if (candidateRelative.startsWith(`..${sep}`) || candidateRelative === '..' || isAbsolute(candidateRelative)) throw new TypeError('Image path escapes public directory');
    const actual = await realpath(candidate);
    const actualRelative = relative(root, actual);
    if (actualRelative.startsWith(`..${sep}`) || actualRelative === '..' || isAbsolute(actualRelative)) throw new TypeError('Image symlink escapes public directory');
    const info = await stat(actual);
    if (!info.isFile()) throw new TypeError('Image source is not a file');
    if (info.size > maxBytes) throw new RangeError('Image source exceeds the configured size limit');
    const contentType = MIME_BY_EXTENSION.get(extname(actual).toLowerCase());
    if (!contentType) throw new TypeError('Unsupported local image extension');
    return { bytes: new Uint8Array(await readFile(actual)), contentType, lastModified: info.mtime };
  };
}

/** Optional Sharp adapter. Install sharp in the consuming application to use it. */
export async function createSharpTransformer(options = {}) {
  let sharp = options.sharp;
  if (!sharp) {
    const module = await import('sharp').catch(() => { throw new Error('Image optimization requires the optional "sharp" package. Run npm install sharp.'); });
    sharp = module.default;
  }
  if (typeof sharp !== 'function') throw new TypeError('A valid sharp factory must be provided');
  const maxInputPixels = options.maxInputPixels ?? 40_000_000;
  return async (bytes, settings) => {
    let pipeline = sharp(Buffer.from(bytes), { limitInputPixels: maxInputPixels, failOn: 'error' }).rotate().resize({ width: settings.width, withoutEnlargement: true });
    if (settings.format === 'jpeg') pipeline = pipeline.jpeg({ quality: settings.quality, mozjpeg: true });
    else if (settings.format === 'png') pipeline = pipeline.png({ quality: settings.quality, compressionLevel: 9 });
    else if (settings.format === 'webp') pipeline = pipeline.webp({ quality: settings.quality });
    else if (settings.format === 'avif') pipeline = pipeline.avif({ quality: settings.quality });
    const result = await pipeline.toBuffer();
    return { bytes: new Uint8Array(result), contentType: MIME_BY_FORMAT[settings.format] };
  };
}

function validateImageSource(source, remoteHosts) {
  if (typeof source !== 'string' || !source || source.length > 4096 || source.includes('\\') || source.includes('\0')) throw new TypeError('Invalid image source');
  if (source.startsWith('/') && !source.startsWith('//')) {
    const decoded = decodeURIComponent(source.split(/[?#]/, 1)[0]);
    if (decoded.split('/').some((part) => part === '..' || part === '.')) throw new TypeError('Image path traversal is not allowed');
    return source;
  }
  let url;
  try { url = new URL(source); } catch { throw new TypeError('Image source must be root-relative or an allow-listed HTTPS URL'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) throw new TypeError('Remote image sources must use HTTPS without credentials or custom ports');
  const hosts = new Set(remoteHosts.map((host) => String(host).toLowerCase()));
  if (!hosts.has(url.hostname.toLowerCase())) throw new TypeError('Remote image host is not allow-listed');
  return url.href;
}
function parsePositiveInteger(value, label) { if (!/^\d+$/.test(value)) return undefined; const parsed = Number(value); return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined; }
function chooseFormat(requested, accept, allowed) {
  if (requested !== 'auto') return allowed.has(requested) ? requested : undefined;
  if (accept.includes('image/avif') && allowed.has('avif')) return 'avif';
  if (accept.includes('image/webp') && allowed.has('webp')) return 'webp';
  return allowed.has('jpeg') ? 'jpeg' : allowed.values().next().value;
}
function isSupportedInputType(value) { return ['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif'].includes(value); }
function imageHeaders(entry, cacheControl) {
  return {
    'content-type': entry.contentType,
    'content-length': String(entry.body.byteLength),
    'cache-control': cacheControl,
    etag: entry.etag,
    'x-content-type-options': 'nosniff',
    ...(entry.lastModified ? { 'last-modified': entry.lastModified } : {}),
    vary: 'Accept',
  };
}
function jsonError(status, message) { return Response.json({ error: { code: 'IMAGE_OPTIMIZATION_ERROR', message } }, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } }); }
