import type { Database } from '@axrnet/database';

export interface Job<T = unknown> {
  readonly id: string;
  readonly name: string;
  readonly payload: T;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly availableAt: number;
  readonly createdAt: number;
  /** Present for backends that issue a fenced reservation lease. */
  readonly leaseToken?: string;
}
export interface QueueBackend {
  push<T>(job: Job<T>): Promise<void>;
  reserve(now?: number): Promise<Job | undefined>;
  acknowledge(id: string, leaseToken?: string): Promise<void>;
  extendLease?(id: string, leaseToken: string): Promise<boolean>;
  retry<T>(job: Job<T>, availableAt: number): Promise<void>;
  deadLetter<T>(job: Job<T>, error: string): Promise<void>;
}
export interface DeadLetter<T = unknown> { readonly job: Job<T>; readonly error: string; readonly failedAt: number; }
export class MemoryQueue implements QueueBackend {
  private readonly waiting: Job[] = [];
  private readonly reserved = new Map<string, Job>();
  private readonly failed: DeadLetter[] = [];
  public async push<T>(job: Job<T>): Promise<void> { this.waiting.push(job as Job); }
  public async reserve(now = Date.now()): Promise<Job | undefined> {
    const index = this.waiting.findIndex((job) => job.availableAt <= now);
    if (index < 0) return undefined;
    const [job] = this.waiting.splice(index, 1);
    if (job) this.reserved.set(job.id, job);
    return job;
  }
  public async acknowledge(id: string): Promise<void> { this.reserved.delete(id); }
  public async retry<T>(job: Job<T>, availableAt: number): Promise<void> { this.reserved.delete(job.id); this.waiting.push({ ...job, availableAt } as Job); }
  public async deadLetter<T>(job: Job<T>, error: string): Promise<void> { this.reserved.delete(job.id); this.failed.push({ job, error, failedAt: Date.now() }); }
  public getDeadLetters(): readonly DeadLetter[] { return [...this.failed]; }
  public get size(): number { return this.waiting.length; }
}
export interface QueueOptions { readonly maxAttempts?: number; readonly backoffMs?: number; readonly now?: () => number; readonly createId?: () => string; readonly leaseHeartbeatMs?: number; readonly onLeaseLost?: (job: Job) => void; }
export class Queue {
  private readonly maxAttempts: number;
  private readonly backoffMs: number;
  private readonly now: () => number;
  private readonly createId: () => string;
  private readonly leaseHeartbeatMs: number;
  private readonly onLeaseLost?: (job: Job) => void;
  public constructor(private readonly backend: QueueBackend, options: QueueOptions = {}) {
    this.maxAttempts = options.maxAttempts ?? 3;
    this.backoffMs = options.backoffMs ?? 1_000;
    this.now = options.now ?? Date.now;
    this.createId = options.createId ?? (() => globalThis.crypto.randomUUID());
    this.leaseHeartbeatMs = options.leaseHeartbeatMs ?? 15_000;
    this.onLeaseLost = options.onLeaseLost;
    if (!Number.isInteger(this.leaseHeartbeatMs) || this.leaseHeartbeatMs < 250) throw new TypeError('Queue leaseHeartbeatMs must be at least 250');
    if (!Number.isInteger(this.maxAttempts) || this.maxAttempts < 1 || this.maxAttempts > 100) throw new TypeError('Queue maxAttempts must be between 1 and 100');
    if (!Number.isFinite(this.backoffMs) || this.backoffMs < 0) throw new TypeError('Queue backoffMs must be non-negative');
  }
  public async dispatch<T>(name: string, payload: T, options: { delayMs?: number; maxAttempts?: number } = {}): Promise<string> {
    if (!name.trim()) throw new TypeError('Job name is required');
    const maxAttempts = options.maxAttempts ?? this.maxAttempts;
    const delayMs = options.delayMs ?? 0;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 100) throw new TypeError('Job maxAttempts must be between 1 and 100');
    if (!Number.isFinite(delayMs) || delayMs < 0) throw new TypeError('Job delayMs must be non-negative');
    const id = this.createId();
    const createdAt = this.now();
    await this.backend.push({ id, name, payload, attempts: 0, maxAttempts, availableAt: createdAt + delayMs, createdAt });
    return id;
  }
  /** Extend a durable backend's reservation while a long-running handler is active. */
  public async extendLease(job: Job): Promise<boolean> {
    if (!job.leaseToken || !this.backend.extendLease) return false;
    return this.backend.extendLease(job.id, job.leaseToken);
  }

  public async workOnce(handlers: Readonly<Record<string, (payload: unknown, job: Job) => Promise<void> | void>>): Promise<boolean> {
    const job = await this.backend.reserve(this.now());
    if (!job) return false;
    let leaseLost = false;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    if (job.leaseToken && this.backend.extendLease) {
      heartbeat = setInterval(() => {
        void this.backend.extendLease!(job.id, job.leaseToken!).then((extended) => {
          if (!extended && !leaseLost) { leaseLost = true; this.onLeaseLost?.(job); }
        }).catch(() => { if (!leaseLost) { leaseLost = true; this.onLeaseLost?.(job); } });
      }, this.leaseHeartbeatMs);
      (heartbeat as unknown as { unref?: () => void }).unref?.();
    }
    try {
      const handler = handlers[job.name];
      if (!handler) throw new Error(`No queue handler registered for "${job.name}"`);
      await handler(job.payload, job);
      if (leaseLost) throw new Error(`Queue lease for job ${job.id} was lost while the handler was running`);
      await this.backend.acknowledge(job.id, job.leaseToken);
    } catch (error) {
      const attempts = job.attempts + 1;
      const message = error instanceof Error ? error.message : String(error);
      if (attempts >= job.maxAttempts) await this.backend.deadLetter({ ...job, attempts }, message);
      else await this.backend.retry({ ...job, attempts }, this.now() + this.backoffMs * (2 ** (attempts - 1)));
    } finally {
      if (heartbeat) clearInterval(heartbeat);
    }
    return true;
  }
}


export interface QueueWorkerOptions {
  readonly concurrency?: number;
  readonly pollIntervalMs?: number;
  readonly shutdownTimeoutMs?: number;
  readonly onError?: (error: unknown, workerId: number) => void;
  readonly onJob?: (result: { readonly workerId: number; readonly processed: boolean }) => void;
}
export interface QueueWorkerStatus {
  readonly state: 'idle' | 'running' | 'stopping' | 'stopped';
  readonly concurrency: number;
  readonly activeWorkers: number;
  readonly processed: number;
  readonly idlePolls: number;
  readonly errors: number;
  readonly startedAt?: number;
}

/**
 * Long-running queue worker supervisor with bounded concurrency and graceful drain.
 * Queue handlers must be idempotent: SQL Queue semantics are at-least-once, not exactly-once.
 */
export class QueueWorker {
  private readonly concurrency: number;
  private readonly pollIntervalMs: number;
  private readonly shutdownTimeoutMs: number;
  private readonly onError?: QueueWorkerOptions['onError'];
  private readonly onJob?: QueueWorkerOptions['onJob'];
  private state: QueueWorkerStatus['state'] = 'idle';
  private activeWorkers = 0;
  private processed = 0;
  private idlePolls = 0;
  private errors = 0;
  private startedAt?: number;
  private loops: Promise<void>[] = [];
  private handlers?: Readonly<Record<string, (payload: unknown, job: Job) => Promise<void> | void>>;
  private readonly queue: Queue;

  public constructor(queue: Queue, options: QueueWorkerOptions = {}) {
    this.queue = queue;
    this.concurrency = options.concurrency ?? 1;
    this.pollIntervalMs = options.pollIntervalMs ?? 500;
    this.shutdownTimeoutMs = options.shutdownTimeoutMs ?? 30_000;
    this.onError = options.onError;
    this.onJob = options.onJob;
    if (!Number.isInteger(this.concurrency) || this.concurrency < 1 || this.concurrency > 128) throw new TypeError('Queue worker concurrency must be between 1 and 128');
    if (!Number.isInteger(this.pollIntervalMs) || this.pollIntervalMs < 10) throw new TypeError('Queue worker pollIntervalMs must be at least 10');
    if (!Number.isInteger(this.shutdownTimeoutMs) || this.shutdownTimeoutMs < 1) throw new TypeError('Queue worker shutdownTimeoutMs must be positive');
  }

  public start(handlers: Readonly<Record<string, (payload: unknown, job: Job) => Promise<void> | void>>): this {
    if (this.state === 'running' || this.state === 'stopping') throw new Error('Queue worker is already active');
    if (!handlers || typeof handlers !== 'object') throw new TypeError('Queue worker handlers are required');
    this.handlers = handlers;
    this.state = 'running';
    this.startedAt = Date.now();
    this.loops = Array.from({ length: this.concurrency }, (_, workerId) => this.runWorker(workerId));
    return this;
  }

  public status(): QueueWorkerStatus {
    return Object.freeze({ state: this.state, concurrency: this.concurrency, activeWorkers: this.activeWorkers, processed: this.processed, idlePolls: this.idlePolls, errors: this.errors, ...(this.startedAt ? { startedAt: this.startedAt } : {}) });
  }

  public async stop(options: { timeoutMs?: number } = {}): Promise<void> {
    if (this.state === 'idle' || this.state === 'stopped') { this.state = 'stopped'; return; }
    this.state = 'stopping';
    const timeoutMs = options.timeoutMs ?? this.shutdownTimeoutMs;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.all(this.loops),
        new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error(`Queue worker did not drain within ${timeoutMs}ms`)), timeoutMs); }),
      ]);
      this.state = 'stopped';
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  private async runWorker(workerId: number): Promise<void> {
    while (this.state === 'running') {
      try {
        this.activeWorkers += 1;
        const processed = await this.queue.workOnce(this.handlers!);
        if (processed) this.processed += 1;
        else this.idlePolls += 1;
        this.onJob?.({ workerId, processed });
      } catch (error) {
        this.errors += 1;
        try { this.onError?.(error, workerId); } catch { /* observer callbacks must not terminate a worker */ }
      } finally {
        this.activeWorkers = Math.max(0, this.activeWorkers - 1);
      }
      if (this.state === 'running' && this.pollIntervalMs > 0) await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
    }
  }
}


export interface SqlQueueBackendOptions {
  readonly table?: string;
  readonly leaseMs?: number;
  readonly now?: () => number;
}

interface SqlJobRow {
  readonly id: string;
  readonly name: string;
  readonly payload: string;
  readonly attempts: number | string;
  readonly max_attempts: number | string;
  readonly available_at: number | string;
  readonly created_at: number | string;
  readonly lease_token?: string | null;
  readonly last_error?: string | null;
  readonly failed_at?: number | string | null;
}

/**
 * Durable SQL queue for PostgreSQL and MySQL 8+. Reservation uses row-level
 * locks and SKIP LOCKED, while expired leases are made available again.
 */
export class SqlQueueBackend implements QueueBackend {
  private readonly table: string;
  private readonly quotedTable: string;
  private readonly leaseMs: number;
  private readonly now: () => number;
  private schemaPromise?: Promise<void>;

  public constructor(private readonly database: Database, options: SqlQueueBackendOptions = {}) {
    this.table = options.table ?? 'axrnet_jobs';
    this.quotedTable = database.dialect.quoteIdentifier(this.table);
    this.leaseMs = options.leaseMs ?? 60_000;
    this.now = options.now ?? Date.now;
    if (!Number.isInteger(this.leaseMs) || this.leaseMs < 1_000) throw new TypeError('Queue leaseMs must be at least 1000');
  }

  public async ensureSchema(): Promise<void> {
    this.schemaPromise ??= this.createSchema().catch((error) => { this.schemaPromise = undefined; throw error; });
    await this.schemaPromise;
  }

  public async push<T>(job: Job<T>): Promise<void> {
    await this.ensureSchema();
    const payload = JSON.stringify(job.payload);
    if (payload === undefined) throw new TypeError('Queue payload must be JSON serializable');
    await this.database.query(
      `INSERT INTO ${this.quotedTable} (id, name, payload, attempts, max_attempts, available_at, created_at, status, reserved_until, lease_token, last_error, failed_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NULL, NULL, NULL, NULL)`,
      [job.id, job.name, payload, job.attempts, job.maxAttempts, job.availableAt, job.createdAt, 'queued'],
    );
  }

  public async reserve(now = this.now()): Promise<Job | undefined> {
    await this.ensureSchema();
    return this.database.transaction(async (tx) => {
      await tx.query(`UPDATE ${this.quotedTable} SET status = $1, reserved_until = NULL, lease_token = NULL WHERE status = $2 AND reserved_until <= $3`, ['queued', 'reserved', now]);
      const selected = await tx.query<SqlJobRow>(
        `SELECT id, name, payload, attempts, max_attempts, available_at, created_at FROM ${this.quotedTable} WHERE status = $1 AND available_at <= $2 ORDER BY available_at ASC, created_at ASC LIMIT 1 FOR UPDATE SKIP LOCKED`,
        ['queued', now],
      );
      const row = selected.rows[0];
      if (!row) return undefined;
      const leaseToken = globalThis.crypto.randomUUID();
      const job = parseSqlJob(row);
      const claimed = await tx.query(`UPDATE ${this.quotedTable} SET status = $1, reserved_until = $2, lease_token = $3 WHERE id = $4 AND status = $5`, ['reserved', now + this.leaseMs, leaseToken, job.id, 'queued']);
      if (claimed.rowCount !== 1) return undefined;
      return { ...job, leaseToken };
    });
  }

  public async extendLease(id: string, leaseToken: string, now = this.now()): Promise<boolean> {
    await this.ensureSchema();
    const result = await this.database.query(`UPDATE ${this.quotedTable} SET reserved_until = $1 WHERE id = $2 AND status = $3 AND lease_token = $4`, [now + this.leaseMs, id, 'reserved', leaseToken]);
    return result.rowCount > 0;
  }

  public async acknowledge(id: string, leaseToken?: string): Promise<void> {
    await this.ensureSchema();
    if (!leaseToken) throw new TypeError('A durable SQL queue acknowledgement requires its reservation lease token');
    const result = await this.database.query(`DELETE FROM ${this.quotedTable} WHERE id = $1 AND status = $2 AND lease_token = $3`, [id, 'reserved', leaseToken]);
    if (result.rowCount !== 1) throw new Error(`Queue reservation for job ${id} was lost before acknowledgement`);
  }

  public async retry<T>(job: Job<T>, availableAt: number): Promise<void> {
    await this.ensureSchema();
    if (!job.leaseToken) throw new TypeError('A durable SQL queue retry requires its reservation lease token');
    const result = await this.database.query(`UPDATE ${this.quotedTable} SET status = $1, attempts = $2, available_at = $3, reserved_until = NULL, lease_token = NULL, last_error = NULL, failed_at = NULL WHERE id = $4 AND status = $5 AND lease_token = $6`, ['queued', job.attempts, availableAt, job.id, 'reserved', job.leaseToken]);
    if (result.rowCount !== 1) throw new Error(`Queue reservation for job ${job.id} was lost before retry`);
  }

  public async deadLetter<T>(job: Job<T>, error: string): Promise<void> {
    await this.ensureSchema();
    if (!job.leaseToken) throw new TypeError('A durable SQL queue dead-letter operation requires its reservation lease token');
    const result = await this.database.query(`UPDATE ${this.quotedTable} SET status = $1, attempts = $2, reserved_until = NULL, lease_token = NULL, last_error = $3, failed_at = $4 WHERE id = $5 AND status = $6 AND lease_token = $7`, ['dead', job.attempts, error.slice(0, 8_000), this.now(), job.id, 'reserved', job.leaseToken]);
    if (result.rowCount !== 1) throw new Error(`Queue reservation for job ${job.id} was lost before dead-lettering`);
  }

  public async listDeadLetters(limit = 100): Promise<readonly DeadLetter[]> {
    await this.ensureSchema();
    if (!Number.isInteger(limit) || limit < 1 || limit > 1_000) throw new TypeError('Dead-letter limit must be between 1 and 1000');
    const result = await this.database.query<SqlJobRow & { last_error: string | null }>(
      `SELECT id, name, payload, attempts, max_attempts, available_at, created_at, last_error, failed_at FROM ${this.quotedTable} WHERE status = $1 ORDER BY failed_at DESC LIMIT ${limit}`,
      ['dead'],
    );
    return result.rows.map((row) => ({ job: parseSqlJob(row), error: row.last_error ?? 'Unknown job failure', failedAt: Number(row.failed_at ?? this.now()) }));
  }

  private async createSchema(): Promise<void> {
    const payloadType = this.database.dialect.name === 'mysql' ? 'LONGTEXT' : 'TEXT';
    const engine = this.database.dialect.name === 'mysql' ? ' ENGINE=InnoDB' : '';
    await this.database.query(`CREATE TABLE IF NOT EXISTS ${this.quotedTable} (id VARCHAR(64) PRIMARY KEY, name VARCHAR(190) NOT NULL, payload ${payloadType} NOT NULL, attempts INTEGER NOT NULL, max_attempts INTEGER NOT NULL, available_at BIGINT NOT NULL, created_at BIGINT NOT NULL, status VARCHAR(16) NOT NULL, reserved_until BIGINT NULL, lease_token VARCHAR(64) NULL, last_error TEXT NULL, failed_at BIGINT NULL)${engine}`);
    const indexName = this.database.dialect.quoteIdentifier(`${this.table.replace(/[^A-Za-z0-9_]/g, '_')}_claim_idx`);
    const indexSql = this.database.dialect.name === 'postgres'
      ? `CREATE INDEX IF NOT EXISTS ${indexName} ON ${this.quotedTable} (status, available_at, created_at)`
      : `CREATE INDEX ${indexName} ON ${this.quotedTable} (status, available_at, created_at)`;
    try { await this.database.query(indexSql); }
    catch (error) {
      if (this.database.dialect.name !== 'mysql' || !isDuplicateIndexError(error)) throw error;
    }
  }
}

function parseSqlJob(row: SqlJobRow): Job {
  let payload: unknown;
  try { payload = JSON.parse(row.payload); }
  catch { throw new TypeError(`Queue job "${row.id}" contains invalid JSON payload`); }
  return {
    id: row.id,
    name: row.name,
    payload,
    attempts: Number(row.attempts),
    maxAttempts: Number(row.max_attempts),
    availableAt: Number(row.available_at),
    createdAt: Number(row.created_at),
  };
}
function isDuplicateIndexError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const value = error as { code?: unknown; errno?: unknown };
  return value.code === 'ER_DUP_KEYNAME' || value.errno === 1061;
}
