import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';

/**
 * Durable, single-host incremental HTML cache.
 * It survives process restarts, but is not a distributed lock/cache: use Redis or a shared cache
 * adapter when multiple application instances must coordinate revalidation.
 */
export class FileSystemPageCache {
  #directory;
  #clock;
  #maxEntryBytes;
  #inFlight = new Map();

  constructor(options) {
    if (!options?.directory) throw new TypeError('FileSystemPageCache requires a directory.');
    this.#directory = resolve(options.directory);
    this.#clock = options.clock ?? Date.now;
    this.#maxEntryBytes = options.maxEntryBytes ?? 5 * 1024 * 1024;
    if (!Number.isSafeInteger(this.#maxEntryBytes) || this.#maxEntryBytes < 1) {
      throw new RangeError('maxEntryBytes must be a positive safe integer.');
    }
  }

  async getOrRender(key, options, render) {
    if (typeof key !== 'string' || key.length === 0) throw new TypeError('Page cache key must be a non-empty string.');
    if (typeof render !== 'function') throw new TypeError('Page cache render must be a function.');
    const revalidateSeconds = options?.revalidateSeconds;
    if (revalidateSeconds !== false && (!Number.isFinite(revalidateSeconds) || revalidateSeconds < 1)) {
      if (revalidateSeconds === 0) return render();
      throw new RangeError('revalidateSeconds must be false or a number greater than or equal to 1.');
    }

    const file = this.#entryFile(key);
    const cached = await this.#read(file);
    const now = this.#clock();
    const fresh = cached && (cached.revalidateAt === null || now < cached.revalidateAt);
    if (fresh) return responseFromEntry(cached, 'HIT', revalidateSeconds);

    if (cached) {
      const staleWindow = Math.max(0, options.staleWhileRevalidateSeconds ?? 300) * 1000;
      const withinStaleWindow = cached.revalidateAt !== null && now <= cached.revalidateAt + staleWindow;
      if (withinStaleWindow) {
        this.#startRegeneration(key, file, options, render).catch(() => {});
        return responseFromEntry(cached, 'STALE', revalidateSeconds);
      }
    }

    const pending = this.#inFlight.get(key);
    if (pending) {
      const result = await pending;
      return result.clone();
    }
    return this.#startRegeneration(key, file, options, render, true);
  }

  async revalidateTag(tag) {
    if (typeof tag !== 'string' || tag.length === 0) throw new TypeError('Cache tag must be a non-empty string.');
    let removed = 0;
    for (const file of await listJsonFiles(this.#directory)) {
      const entry = await this.#read(file);
      if (entry?.tags.includes(tag)) {
        await rm(file, { force: true });
        removed += 1;
      }
    }
    return removed;
  }

  async delete(key) {
    await rm(this.#entryFile(key), { force: true });
  }

  async clear() {
    await rm(this.#directory, { recursive: true, force: true });
    await mkdir(this.#directory, { recursive: true });
  }

  #entryFile(key) {
    const hash = createHash('sha256').update(key).digest('hex');
    return resolve(this.#directory, hash.slice(0, 2), `${hash}.json`);
  }

  async #read(file) {
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8'));
      if (parsed?.format !== 1 || typeof parsed.body !== 'string' || !Array.isArray(parsed.headers) || !Array.isArray(parsed.tags)) return undefined;
      if (typeof parsed.status !== 'number' || typeof parsed.createdAt !== 'number') return undefined;
      if (parsed.revalidateAt !== null && typeof parsed.revalidateAt !== 'number') return undefined;
      return parsed;
    } catch (error) {
      if (error?.code === 'ENOENT' || error instanceof SyntaxError) return undefined;
      throw error;
    }
  }

  async #startRegeneration(key, file, options, render, waitForResult = false) {
    const existing = this.#inFlight.get(key);
    if (existing) return waitForResult ? (await existing).clone() : existing;
    const task = (async () => {
      const response = await render();
      if (!(response instanceof Response)) throw new TypeError('Page render callback must return a Response.');
      const bytes = new Uint8Array(await response.clone().arrayBuffer());
      const cacheControl = response.headers.get('cache-control')?.toLowerCase() ?? '';
      const vary = response.headers.get('vary')?.toLowerCase() ?? '';
      if (response.status !== 200 || response.headers.has('set-cookie') || cacheControl.includes('private') || vary.length > 0 || bytes.byteLength > this.#maxEntryBytes) {
        return withCacheHeader(response, response.status === 200 ? 'BYPASS' : 'BYPASS', options.revalidateSeconds);
      }
      const now = this.#clock();
      const revalidateAt = options.revalidateSeconds === false ? null : now + options.revalidateSeconds * 1000;
      const entry = {
        format: 1,
        status: response.status,
        statusText: response.statusText,
        headers: [...response.headers.entries()],
        body: Buffer.from(bytes).toString('base64'),
        createdAt: now,
        revalidateAt,
        tags: [...new Set(options.tags ?? [])].filter((tag) => typeof tag === 'string' && tag.length > 0),
      };
      await mkdir(dirname(file), { recursive: true });
      const temporary = `${file}.${randomUUID()}.tmp`;
      await writeFile(temporary, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', flag: 'wx' });
      await rename(temporary, file);
      return responseFromEntry(entry, 'MISS', options.revalidateSeconds);
    })();
    this.#inFlight.set(key, task);
    task.finally(() => {
      if (this.#inFlight.get(key) === task) this.#inFlight.delete(key);
    }).catch(() => {});
    return waitForResult ? task : task;
  }
}

function responseFromEntry(entry, state, revalidateSeconds) {
  const headers = new Headers(entry.headers);
  headers.delete('content-length');
  headers.delete('set-cookie');
  headers.set('x-axrnet-cache', state);
  headers.set('x-axrnet-cache-created-at', new Date(entry.createdAt).toISOString());
  if (revalidateSeconds === false) headers.set('cache-control', 'public, max-age=0, s-maxage=31536000');
  else headers.set('cache-control', `public, max-age=0, s-maxage=${revalidateSeconds}, stale-while-revalidate=300`);
  return new Response(Buffer.from(entry.body, 'base64'), { status: entry.status, statusText: entry.statusText, headers });
}

function withCacheHeader(response, state, revalidateSeconds) {
  const headers = new Headers(response.headers);
  headers.set('x-axrnet-cache', state);
  headers.delete('content-length');
  if (revalidateSeconds !== undefined) headers.set('cache-control', 'private, no-store');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function listJsonFiles(root) {
  const files = [];
  let entries;
  try { entries = await readdir(root, { withFileTypes: true }); }
  catch (error) { if (error?.code === 'ENOENT') return files; throw error; }
  for (const entry of entries) {
    const file = resolve(root, entry.name);
    if (entry.isDirectory()) files.push(...await listJsonFiles(file));
    else if (entry.isFile() && entry.name.endsWith('.json')) files.push(file);
  }
  return files;
}
