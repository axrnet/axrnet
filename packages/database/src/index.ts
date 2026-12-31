
export interface QueryResult<Row = Record<string, unknown>> {
  readonly rows: readonly Row[];
  readonly rowCount: number;
  readonly insertId?: string | number | bigint;
}

export interface SqlDialect {
  readonly name: 'postgres' | 'mysql';
  readonly supportsReturning: boolean;
  readonly supportsIlike: boolean;
  placeholder(index: number): string;
  quoteIdentifier(identifier: string): string;
}

function validateIdentifier(identifier: string): string[] {
  if (!/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(identifier)) {
    throw new TypeError(`Unsafe SQL identifier: ${identifier}`);
  }
  return identifier.split('.');
}

export const postgresDialect: SqlDialect = Object.freeze({
  name: 'postgres',
  supportsReturning: true,
  supportsIlike: true,
  placeholder: (index: number) => `$${index}`,
  quoteIdentifier: (identifier: string) =>
    validateIdentifier(identifier).map((part) => `"${part}"`).join('.'),
});

export const mysqlDialect: SqlDialect = Object.freeze({
  name: 'mysql',
  supportsReturning: false,
  supportsIlike: false,
  placeholder: (_index: number) => '?',
  quoteIdentifier: (identifier: string) =>
    validateIdentifier(identifier).map((part) => `\`${part}\``).join('.'),
});

export interface SqlExecutor {
  readonly dialect?: SqlDialect;
  query<Row = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<QueryResult<Row>>;
}

export interface DatabaseAdapter extends SqlExecutor {
  transaction<T>(
    callback: (transaction: SqlExecutor) => Promise<T>,
  ): Promise<T>;

  withAdvisoryLock?<T>(
    name: string,
    timeoutSeconds: number,
    callback: (transaction: SqlExecutor) => Promise<T>,
  ): Promise<T>;

  close?(): Promise<void>;
}

export class DatabaseClosedError extends Error {
  public constructor() {
    super('Database connection is closing or has been closed');
    this.name = 'DatabaseClosedError';
  }
}

/**
 * A COMMIT request failed after it was sent to the server. The server may have
 * committed before the acknowledgement was lost; callers must reconcile the
 * business operation instead of blindly retrying a non-idempotent write.
 */
export class DatabaseCommitOutcomeUnknownError extends Error {
  public readonly outcome = 'unknown' as const;
  public readonly originalError: unknown;

  public constructor(originalError: unknown) {
    super('Database COMMIT failed; the transaction outcome is unknown.');
    this.name = 'DatabaseCommitOutcomeUnknownError';
    this.originalError = originalError;
    Object.defineProperty(this, 'cause', {
      value: originalError,
      configurable: true,
    });
  }
}

export class TransactionExecutorClosedError extends Error {
  public constructor() {
    super('Transaction executor is no longer active');
    this.name = 'TransactionExecutorClosedError';
  }
}

export class DatabaseBackpressureError extends Error {
  public readonly code = 'DATABASE_BACKPRESSURE' as const;

  public constructor(
    public readonly maxConcurrentOperations: number,
    public readonly maxQueuedOperations: number,
  ) {
    super(
      `Database operation capacity is exhausted (maxConcurrentOperations=${maxConcurrentOperations}, maxQueuedOperations=${maxQueuedOperations})`,
    );
    this.name = 'DatabaseBackpressureError';
  }
}

export interface DatabaseOptions {
  /** Maximum queries/transactions concurrently submitted through this Database instance. */
  readonly maxConcurrentOperations?: number;
  /** Maximum accepted operations waiting for a concurrency slot. Defaults to 10 × maxConcurrentOperations when a finite concurrency limit is configured. */
  readonly maxQueuedOperations?: number;
}

export interface TransactionRetryOptions {
  /** Total attempts including the first attempt. Defaults to 3; maximum 10. */
  readonly maxAttempts?: number;
  /** Initial full-jitter backoff ceiling in milliseconds. Defaults to 10. */
  readonly initialDelayMs?: number;
  /** Maximum full-jitter backoff ceiling in milliseconds. Defaults to 250. */
  readonly maxDelayMs?: number;
}

export class Database implements SqlExecutor {
  private state: 'open' | 'closing' | 'closed' | 'failed' = 'open';
  private closePromise?: Promise<void>;
  private readonly inFlight = new Set<Promise<unknown>>();
  private readonly operationQueue: Array<() => void> = [];
  private activeOperations = 0;
  private readonly maxConcurrentOperations: number;
  private readonly maxQueuedOperations: number;

  public constructor(
    private readonly adapter: DatabaseAdapter,
    options: DatabaseOptions = {},
  ) {
    const maxConcurrent = options.maxConcurrentOperations ?? Number.POSITIVE_INFINITY;
    if (maxConcurrent !== Number.POSITIVE_INFINITY && (!Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1)) {
      throw new TypeError('maxConcurrentOperations must be a positive integer');
    }

    if (options.maxQueuedOperations !== undefined && !Number.isFinite(maxConcurrent)) {
      throw new TypeError('maxQueuedOperations requires maxConcurrentOperations');
    }
    const defaultQueueLimit = Number.isFinite(maxConcurrent)
      ? Math.min(maxConcurrent * 10, Number.MAX_SAFE_INTEGER)
      : Number.POSITIVE_INFINITY;
    const maxQueued = options.maxQueuedOperations ?? defaultQueueLimit;
    if (maxQueued !== Number.POSITIVE_INFINITY && (!Number.isSafeInteger(maxQueued) || maxQueued < 0)) {
      throw new TypeError('maxQueuedOperations must be a non-negative integer');
    }

    this.maxConcurrentOperations = maxConcurrent;
    this.maxQueuedOperations = maxQueued;
  }

  public get dialect(): SqlDialect {
    return this.adapter.dialect ?? postgresDialect;
  }

  public async query<Row = Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<QueryResult<Row>> {
    return this.track(() => this.adapter.query<Row>(sql, params));
  }

  public async transaction<T>(
    callback: (transaction: SqlExecutor) => Promise<T>,
  ): Promise<T> {
    return this.track(() => this.adapter.transaction(callback));
  }

  /**
   * Retry a complete transaction only for database errors that guarantee the
   * transaction was aborted (PostgreSQL deadlock/serialization failure or
   * MySQL/MariaDB deadlock). The callback can run more than once and must not
   * perform non-idempotent external side effects.
   */
  public async transactionWithRetry<T>(
    callback: (transaction: SqlExecutor) => Promise<T>,
    options: TransactionRetryOptions = {},
  ): Promise<T> {
    const maxAttempts = options.maxAttempts ?? 3;
    const initialDelayMs = options.initialDelayMs ?? 10;
    const maxDelayMs = options.maxDelayMs ?? 250;

    if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10) {
      throw new TypeError('maxAttempts must be an integer between 1 and 10');
    }
    if (!Number.isSafeInteger(initialDelayMs) || initialDelayMs < 0 || initialDelayMs > 60_000) {
      throw new TypeError('initialDelayMs must be an integer between 0 and 60000');
    }
    if (!Number.isSafeInteger(maxDelayMs) || maxDelayMs < initialDelayMs || maxDelayMs > 60_000) {
      throw new TypeError('maxDelayMs must be an integer between initialDelayMs and 60000');
    }

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await this.transaction(callback);
      } catch (error) {
        if (attempt >= maxAttempts || !isRetryableTransactionError(this.dialect.name, error)) {
          throw error;
        }

        const ceiling = Math.min(maxDelayMs, initialDelayMs * (2 ** (attempt - 1)));
        const delay = ceiling > 0 ? Math.floor(Math.random() * (ceiling + 1)) : 0;
        if (delay > 0) {
          await new Promise<void>((resolve) => setTimeout(resolve, delay));
        }
      }
    }

    // The loop always returns or throws. This guard protects future edits.
    throw new Error('Transaction retry loop exited unexpectedly');
  }

  public async withAdvisoryLock<T>(
    name: string,
    timeoutSeconds: number,
    callback: (transaction: SqlExecutor) => Promise<T>,
  ): Promise<T> {
    return this.track(async () => {
      if (!this.adapter.withAdvisoryLock) {
        throw new Error(
          `The ${this.dialect.name} database adapter does not support connection-scoped advisory locks`,
        );
      }

      return this.adapter.withAdvisoryLock(name, timeoutSeconds, callback);
    });
  }

  /**
   * Stop accepting new work, drain operations already submitted through this
   * Database instance, then close the underlying adapter exactly once.
   * Do not await close() from inside one of this Database's own callbacks.
   */
  public close(): Promise<void> {
    if (this.closePromise) return this.closePromise;

    if (this.state === 'closed') return Promise.resolve();
    if (this.state !== 'open') return Promise.reject(new DatabaseClosedError());

    // This transition is synchronous: no new query/transaction can enter after
    // shutdown starts, while already-tracked operations are allowed to finish.
    this.state = 'closing';
    this.closePromise = (async () => {
      while (this.inFlight.size > 0) {
        await Promise.allSettled([...this.inFlight]);
      }

      await this.adapter.close?.();
      this.state = 'closed';
    })().catch((error) => {
      // A failed pool shutdown is not safe to treat as an open Database again.
      this.state = 'failed';
      throw error;
    });

    return this.closePromise;
  }

  private track<T>(operation: () => Promise<T>): Promise<T> {
    this.assertOpen();

    let tracked!: Promise<T>;
    tracked = (async () => {
      await this.acquireOperationSlot();
      try {
        return await operation();
      } finally {
        this.releaseOperationSlot();
      }
    })();

    this.inFlight.add(tracked);
    // Handle both branches so bookkeeping itself never creates an unhandled
    // rejection. The original promise remains the caller-visible result.
    void tracked.then(
      () => this.inFlight.delete(tracked),
      () => this.inFlight.delete(tracked),
    );
    return tracked;
  }

  private acquireOperationSlot(): Promise<void> {
    if (this.activeOperations < this.maxConcurrentOperations) {
      this.activeOperations += 1;
      return Promise.resolve();
    }

    if (this.operationQueue.length >= this.maxQueuedOperations) {
      return Promise.reject(
        new DatabaseBackpressureError(
          this.maxConcurrentOperations,
          this.maxQueuedOperations,
        ),
      );
    }

    return new Promise<void>((resolve) => {
      this.operationQueue.push(resolve);
    });
  }

  private releaseOperationSlot(): void {
    const next = this.operationQueue.shift();
    if (next) {
      // Transfer the occupied slot directly to the next waiter. Keeping the
      // active count unchanged prevents a new caller from stealing this slot.
      next();
      return;
    }

    this.activeOperations -= 1;
  }

  private assertOpen(): void {
    if (this.state !== 'open') {
      throw new DatabaseClosedError();
    }
  }
}

/** Structural types compatible with node-postgres Pool and PoolClient. */
export interface PgQueryResult<Row> {
  readonly rows: Row[];
  readonly rowCount: number | null;
}

export interface PgClientLike {
  query<Row = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<PgQueryResult<Row>>;

  on(
    event: 'error',
    listener: (error: Error) => void,
  ): this;

  removeListener(
    event: 'error',
    listener: (error: Error) => void,
  ): this;

  release(error?: Error): void;
}

export interface PgPoolLike {
  query<Row = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<PgQueryResult<Row>>;

  connect(): Promise<PgClientLike>;
  end(): Promise<void>;

  /** node-postgres emits errors for clients that fail while idle in the pool. */
  on?(
    event: 'error',
    listener: (error: Error, client: PgClientLike) => void,
  ): this;

  removeListener?(
    event: 'error',
    listener: (error: Error, client: PgClientLike) => void,
  ): this;
}

export interface PostgresAdapterOptions {
  /**
   * Receives errors emitted by idle PostgreSQL clients. When omitted, the
   * adapter reports these errors to console.error so EventEmitter's special
   * unhandled 'error' event cannot terminate the host process.
   */
  readonly onPoolError?: (error: Error, client: PgClientLike) => void;
}

export class PostgresAdapter implements DatabaseAdapter {
  public readonly dialect = postgresDialect;

  private readonly poolErrorListener: (
    error: Error,
    client: PgClientLike,
  ) => void;
  private closePromise?: Promise<void>;

  public constructor(
    private readonly pool: PgPoolLike,
    options: PostgresAdapterOptions = {},
  ) {
    this.poolErrorListener = (error, client) => {
      try {
        if (options.onPoolError) {
          options.onPoolError(error, client);
        } else {
          console.error(
            '[AXRNET] Unexpected PostgreSQL idle-client error:',
            error,
          );
        }
      } catch (handlerError) {
        // A user-provided reporting callback must not create a second
        // unhandled EventEmitter error while the original pool error is emitted.
        console.error(
          '[AXRNET] PostgreSQL pool error handler failed:',
          handlerError,
          'Original pool error:',
          error,
        );
      }
    };

    this.pool.on?.('error', this.poolErrorListener);
  }

  public async query<Row = Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<QueryResult<Row>> {
    const result = await this.pool.query<Row>(sql, [...params]);

    return {
      rows: result.rows,
      rowCount: result.rowCount ?? result.rows.length,
    };
  }

  public async transaction<T>(
    callback: (transaction: SqlExecutor) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    let clientError: Error | undefined;
    let rollbackError: Error | undefined;
    let executorActive = true;
    let hasExecutorQueryError = false;
    let executorQueryError: unknown;
    const pendingQueries = new Set<Promise<unknown>>();

    // pg-pool removes its idle-client listener while a client is checked out.
    // Keep a transaction-scoped listener installed until the client is released.
    const onClientError = (error: Error): void => {
      clientError ??= error;
    };

    client.on('error', onClientError);

    const executeClientQuery = async <Row>(
      sql: string,
      params: readonly unknown[] = [],
    ): Promise<PgQueryResult<Row>> => {
      if (clientError) throw clientError;
      const result = await client.query<Row>(sql, [...params]);
      if (clientError) throw clientError;
      return result;
    };

    const executor: SqlExecutor = {
      dialect: this.dialect,
      query: <Row>(sql: string, params: readonly unknown[] = []) => {
        if (!executorActive) {
          return Promise.reject(new TransactionExecutorClosedError());
        }

        let operation!: Promise<QueryResult<Row>>;
        operation = (async () => {
          const result = await executeClientQuery<Row>(sql, params);
          return {
            rows: result.rows,
            rowCount: result.rowCount ?? result.rows.length,
          };
        })().catch((error) => {
          // A failed statement makes this transaction non-committable even if
          // user code catches the rejection. PostgreSQL aborts the transaction;
          // failing closed keeps MySQL/MariaDB semantics consistent.
          if (!hasExecutorQueryError) {
            hasExecutorQueryError = true;
            executorQueryError = error;
          }
          throw error;
        }).finally(() => pendingQueries.delete(operation));

        pendingQueries.add(operation);
        // Attach a rejection handler even if a consumer accidentally starts a
        // query without awaiting it. sealExecutor() still propagates that failure.
        void operation.catch(() => undefined);
        return operation;
      },
    };

    const sealExecutor = async (propagatePendingError: boolean): Promise<void> => {
      executorActive = false;
      const settled = await Promise.allSettled([...pendingQueries]);
      if (propagatePendingError && hasExecutorQueryError) {
        throw executorQueryError;
      }
      if (propagatePendingError) {
        const failure = settled.find((item): item is PromiseRejectedResult => item.status === 'rejected');
        if (failure) throw failure.reason;
      }
    };

    let commitAttempted = false;
    let commitFailure: DatabaseCommitOutcomeUnknownError | undefined;

    try {
      await executeClientQuery('BEGIN');

      const value = await callback(executor);
      await sealExecutor(true);

      // If a socket error was already observed, do not send COMMIT.
      if (clientError) throw clientError;

      commitAttempted = true;
      try {
        await client.query('COMMIT');
        if (clientError) throw clientError;
      } catch (error) {
        // The server may have committed even when the acknowledgement failed.
        // Never issue ROLLBACK or return this connection to the pool.
        commitFailure = new DatabaseCommitOutcomeUnknownError(error);
        throw commitFailure;
      }

      return value;
    } catch (error) {
      // Do not release a checked-out client while work started by the callback
      // is still executing. Preserve the callback/query failure as primary.
      await sealExecutor(false);

      // Once COMMIT was sent, its result may be ambiguous. Rollback cannot prove
      // that the server did not commit and must not be attempted.
      if (!commitAttempted && !clientError) {
        try {
          await executeClientQuery('ROLLBACK');
        } catch (failure) {
          rollbackError = failure instanceof Error
            ? failure
            : new Error(String(failure));
        }
      }

      throw error;
    } finally {
      executorActive = false;
      // Remove our temporary listener before pg-pool installs its idle listener.
      client.removeListener('error', onClientError);

      const discardReason = clientError ?? rollbackError ?? commitFailure;
      if (discardReason) client.release(discardReason);
      else client.release();
    }
  }

  /**
   * Run work under a transaction-scoped PostgreSQL advisory lock. The lock is
   * released automatically by PostgreSQL on COMMIT or ROLLBACK.
   */
  public async withAdvisoryLock<T>(
    name: string,
    timeoutSeconds: number,
    callback: (transaction: SqlExecutor) => Promise<T>,
  ): Promise<T> {
    if (!name.trim() || name.length > 64) {
      throw new TypeError('Advisory lock name must contain 1-64 characters');
    }
    if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 0 || timeoutSeconds > 3600) {
      throw new TypeError('Advisory lock timeout must be between 0 and 3600 seconds');
    }

    return this.transaction(async (tx) => {
      const lockId = stableLockId(name);

      if (timeoutSeconds === 0) {
        const result = await tx.query<{ acquired: boolean }>(
          'SELECT pg_try_advisory_xact_lock($1) AS acquired',
          [lockId],
        );
        if (result.rows[0]?.acquired !== true) {
          throw new Error(`Could not acquire PostgreSQL advisory lock "${name}" immediately`);
        }
      } else {
        const setting = await tx.query<{ previous_timeout: string }>(
          "SELECT current_setting('lock_timeout') AS previous_timeout",
        );
        const previousTimeout = String(setting.rows[0]?.previous_timeout ?? '0');

        await tx.query(
          "SELECT set_config('lock_timeout', $1, true)",
          [`${timeoutSeconds * 1000}ms`],
        );

        try {
          await tx.query('SELECT pg_advisory_xact_lock($1)', [lockId]);
        } catch (error) {
          const code =
            typeof error === 'object' && error !== null && 'code' in error
              ? String((error as { code?: unknown }).code)
              : undefined;
          if (code === '55P03') {
            throw new Error(
              `Could not acquire PostgreSQL advisory lock "${name}" within ${timeoutSeconds} seconds`,
            );
          }
          throw error;
        }

        // Restore the caller's setting once the lock has been acquired. If lock
        // acquisition fails, the enclosing transaction rolls back this setting.
        await tx.query(
          "SELECT set_config('lock_timeout', $1, true)",
          [previousTimeout],
        );
      }

      return callback(tx);
    });
  }

  public close(): Promise<void> {
    this.closePromise ??= (async () => {
      await this.pool.end();
      this.pool.removeListener?.('error', this.poolErrorListener);
    })();
    return this.closePromise;
  }
}

function isRetryableTransactionError(
  dialect: SqlDialect['name'],
  error: unknown,
): boolean {
  if (error instanceof DatabaseCommitOutcomeUnknownError) return false;
  if (typeof error !== 'object' || error === null) return false;

  const candidate = error as { code?: unknown; errno?: unknown; sqlState?: unknown };
  const code = typeof candidate.code === 'string' ? candidate.code : '';
  const sqlState = typeof candidate.sqlState === 'string' ? candidate.sqlState : '';
  const errno = Number(candidate.errno);

  if (dialect === 'postgres') {
    return code === '40P01' || code === '40001';
  }

  return code === 'ER_LOCK_DEADLOCK' || errno === 1213 ||
    (code === '40001' && sqlState === '40001');
}

export interface CompiledQuery {
  readonly text: string;
  readonly values: readonly unknown[];
}

export type WhereOperator =
  | '='
  | '<>'
  | '>'
  | '>='
  | '<'
  | '<='
  | 'LIKE'
  | 'ILIKE';

function assertSortDirection(direction: unknown): asserts direction is 'ASC' | 'DESC' {
  if (direction !== 'ASC' && direction !== 'DESC') {
    throw new TypeError(`Unsupported SQL sort direction: ${String(direction)}`);
  }
}

abstract class QueryBuilderBase {
  protected readonly dialect: SqlDialect;

  protected constructor(
    protected readonly table: string,
    dialect: SqlDialect = postgresDialect,
  ) {
    this.dialect = dialect;
    this.dialect.quoteIdentifier(table);
  }

  protected identifier(value: string): string {
    return this.dialect.quoteIdentifier(value);
  }

  protected parameter(index: number): string {
    return this.dialect.placeholder(index);
  }

  protected assertOperator(
    operator: unknown,
    dialect: SqlDialect = this.dialect,
  ): asserts operator is WhereOperator {
    const allowed: readonly string[] = ['=', '<>', '>', '>=', '<', '<=', 'LIKE', 'ILIKE'];
    if (typeof operator !== 'string' || !allowed.includes(operator)) {
      throw new TypeError(`Unsupported SQL comparison operator: ${String(operator)}`);
    }
    if (operator === 'ILIKE' && !dialect.supportsIlike) {
      throw new TypeError(
        `The ${dialect.name} dialect does not support ILIKE; use LIKE or a case-insensitive collation`,
      );
    }
  }
}

export class SelectQueryBuilder extends QueryBuilderBase {
  private columns: string[] = ['*'];

  private conditions: {
    column: string;
    operator: WhereOperator;
    value: unknown;
  }[] = [];

  private inConditions: {
    column: string;
    values: readonly unknown[];
    negate: boolean;
  }[] = [];

  private ordering: {
    column: string;
    direction: 'ASC' | 'DESC';
  }[] = [];

  private maxRows?: number;
  private skipRows?: number;

  public constructor(
    table: string,
    dialect: SqlDialect = postgresDialect,
  ) {
    super(table, dialect);
  }

  public select(...columns: string[]): this {
    this.columns = columns.length ? columns : ['*'];

    this.columns.forEach((column) => {
      if (column !== '*') this.identifier(column);
    });

    return this;
  }

  public where(
    column: string,
    value: unknown,
    operator: WhereOperator = '=',
  ): this {
    this.identifier(column);
    this.assertOperator(operator);

    this.conditions.push({ column, operator, value });
    return this;
  }

  public whereIn(
    column: string,
    values: readonly unknown[],
    negate = false,
  ): this {
    this.identifier(column);
    this.inConditions.push({
      column,
      values: [...values],
      negate,
    });

    return this;
  }

  public orderBy(
    column: string,
    direction: 'ASC' | 'DESC' = 'ASC',
  ): this {
    this.identifier(column);
    assertSortDirection(direction);
    this.ordering.push({ column, direction });

    return this;
  }

  public limit(value: number): this {
    this.maxRows = positiveInteger(value, 'limit');
    return this;
  }

  public offset(value: number): this {
    this.skipRows = nonNegativeInteger(value, 'offset');
    return this;
  }

  public toSQL(dialect: SqlDialect = this.dialect): CompiledQuery {
    this.conditions.forEach((condition) => this.assertOperator(condition.operator, dialect));
    this.ordering.forEach((item) => assertSortDirection(item.direction));

    const values: unknown[] = [];

    const predicates = this.conditions.map((condition) => {
      values.push(condition.value);

      return `${dialect.quoteIdentifier(condition.column)} ${condition.operator} ${dialect.placeholder(values.length)}`;
    });

    for (const condition of this.inConditions) {
      if (condition.values.length === 0) {
        predicates.push(condition.negate ? '1 = 1' : '1 = 0');
        continue;
      }

      const placeholders = condition.values.map((value) => {
        values.push(value);
        return dialect.placeholder(values.length);
      });

      predicates.push(
        `${dialect.quoteIdentifier(condition.column)} ${condition.negate ? 'NOT IN' : 'IN'} (${placeholders.join(', ')})`,
      );
    }

    const where = predicates.length
      ? ` WHERE ${predicates.join(' AND ')}`
      : '';

    const order = this.ordering.length
      ? ` ORDER BY ${this.ordering.map((item) => `${dialect.quoteIdentifier(item.column)} ${item.direction}`).join(', ')}`
      : '';

    const limit =
      this.maxRows === undefined ? '' : ` LIMIT ${this.maxRows}`;

    const offset =
      this.skipRows === undefined ? '' : ` OFFSET ${this.skipRows}`;

    return {
      text: `SELECT ${this.columns.map((column) => column === '*' ? '*' : dialect.quoteIdentifier(column)).join(', ')} FROM ${dialect.quoteIdentifier(this.table)}${where}${order}${limit}${offset}`,
      values,
    };
  }

  public async execute<Row = Record<string, unknown>>(
    database: SqlExecutor,
  ): Promise<QueryResult<Row>> {
    const compiled = this.toSQL(database.dialect ?? this.dialect);

    return database.query<Row>(compiled.text, compiled.values);
  }
}

export class InsertQueryBuilder extends QueryBuilderBase {
  public constructor(
    table: string,
    private readonly row: Record<string, unknown>,
    dialect: SqlDialect = postgresDialect,
  ) {
    super(table, dialect);
  }

  public toSQL(dialect: SqlDialect = this.dialect): CompiledQuery {
    const columns = Object.keys(this.row);

    if (!columns.length) {
      throw new TypeError('Insert requires at least one value');
    }

    columns.forEach((column) => dialect.quoteIdentifier(column));

    const returning = dialect.supportsReturning ? ' RETURNING *' : '';

    return {
      text: `INSERT INTO ${dialect.quoteIdentifier(this.table)} (${columns.map((column) => dialect.quoteIdentifier(column)).join(', ')}) VALUES (${columns.map((_, index) => dialect.placeholder(index + 1)).join(', ')})${returning}`,
      values: columns.map((column) => this.row[column]),
    };
  }

  public async execute<Row = Record<string, unknown>>(
    database: SqlExecutor,
  ): Promise<QueryResult<Row>> {
    const compiled = this.toSQL(database.dialect ?? this.dialect);

    return database.query<Row>(compiled.text, compiled.values);
  }
}

export class UpdateQueryBuilder extends QueryBuilderBase {
  private conditions: {
    column: string;
    operator: WhereOperator;
    value: unknown;
  }[] = [];

  public constructor(
    table: string,
    private readonly values: Record<string, unknown>,
    dialect: SqlDialect = postgresDialect,
  ) {
    super(table, dialect);
  }

  public where(
    column: string,
    value: unknown,
    operator: WhereOperator = '=',
  ): this {
    this.identifier(column);
    this.assertOperator(operator);

    this.conditions.push({ column, operator, value });

    return this;
  }

  public toSQL(dialect: SqlDialect = this.dialect): CompiledQuery {
    this.conditions.forEach((condition) => this.assertOperator(condition.operator, dialect));

    const columns = Object.keys(this.values);

    if (!columns.length) {
      throw new TypeError('Update requires at least one value');
    }

    if (!this.conditions.length) {
      throw new TypeError('Update requires at least one WHERE condition');
    }

    const params: unknown[] = [];

    const assignments = columns.map((column) => {
      params.push(this.values[column]);

      return `${dialect.quoteIdentifier(column)} = ${dialect.placeholder(params.length)}`;
    });

    const where = this.conditions.map((condition) => {
      params.push(condition.value);

      return `${dialect.quoteIdentifier(condition.column)} ${condition.operator} ${dialect.placeholder(params.length)}`;
    });

    const returning = dialect.supportsReturning ? ' RETURNING *' : '';

    return {
      text: `UPDATE ${dialect.quoteIdentifier(this.table)} SET ${assignments.join(', ')} WHERE ${where.join(' AND ')}${returning}`,
      values: params,
    };
  }

  public async execute<Row = Record<string, unknown>>(
    database: SqlExecutor,
  ): Promise<QueryResult<Row>> {
    const compiled = this.toSQL(database.dialect ?? this.dialect);

    return database.query<Row>(compiled.text, compiled.values);
  }
}

export class DeleteQueryBuilder extends QueryBuilderBase {
  private conditions: {
    column: string;
    operator: WhereOperator;
    value: unknown;
  }[] = [];

  public constructor(
    table: string,
    dialect: SqlDialect = postgresDialect,
  ) {
    super(table, dialect);
  }

  public where(
    column: string,
    value: unknown,
    operator: WhereOperator = '=',
  ): this {
    this.identifier(column);
    this.assertOperator(operator);

    this.conditions.push({ column, operator, value });

    return this;
  }

  public toSQL(dialect: SqlDialect = this.dialect): CompiledQuery {
    this.conditions.forEach((condition) => this.assertOperator(condition.operator, dialect));

    if (!this.conditions.length) {
      throw new TypeError('Delete requires at least one WHERE condition');
    }

    const values: unknown[] = [];

    const where = this.conditions.map((condition) => {
      values.push(condition.value);

      return `${dialect.quoteIdentifier(condition.column)} ${condition.operator} ${dialect.placeholder(values.length)}`;
    });

    const returning = dialect.supportsReturning ? ' RETURNING *' : '';

    return {
      text: `DELETE FROM ${dialect.quoteIdentifier(this.table)} WHERE ${where.join(' AND ')}${returning}`,
      values,
    };
  }

  public async execute<Row = Record<string, unknown>>(
    database: SqlExecutor,
  ): Promise<QueryResult<Row>> {
    const compiled = this.toSQL(database.dialect ?? this.dialect);

    return database.query<Row>(compiled.text, compiled.values);
  }
}

export const query = {
  selectFrom: (table: string, dialect?: SqlDialect) =>
    new SelectQueryBuilder(table, dialect),

  insertInto: (
    table: string,
    values: Record<string, unknown>,
    dialect?: SqlDialect,
  ) => new InsertQueryBuilder(table, values, dialect),

  updateTable: (
    table: string,
    values: Record<string, unknown>,
    dialect?: SqlDialect,
  ) => new UpdateQueryBuilder(table, values, dialect),

  deleteFrom: (table: string, dialect?: SqlDialect) =>
    new DeleteQueryBuilder(table, dialect),
};

export interface Migration {
  readonly id: string;
  readonly name: string;
  up(transaction: SqlExecutor): Promise<void>;
  down?(transaction: SqlExecutor): Promise<void>;
}

export interface MigrationRunnerOptions {
  readonly lockName?: string;
  readonly lockTimeoutSeconds?: number;
}

export interface MigrationStatus {
  readonly applied: readonly {
    id: string;
    name: string;
    appliedAt?: string;
  }[];

  readonly pending: readonly string[];
}

/**
 * Migration runner with dialect-aware advisory locking.
 * PostgreSQL uses transaction-scoped advisory locks; MySQL uses GET_LOCK on the
 * transaction's dedicated connection. MySQL DDL can implicitly commit, so a
 * migration containing DDL is not guaranteed to be fully transactional there.
 */
export class MigrationRunner {
  private readonly lockName: string;
  private readonly lockTimeoutSeconds: number;

  public constructor(
    private readonly database: Database,
    options: MigrationRunnerOptions = {},
  ) {
    this.lockName = options.lockName ?? 'axrnet:migrations';
    this.lockTimeoutSeconds = options.lockTimeoutSeconds ?? 30;

    if (!this.lockName.trim() || this.lockName.length > 64) {
      throw new TypeError(
        'Migration lock name must contain 1-64 characters',
      );
    }

    if (
      !Number.isInteger(this.lockTimeoutSeconds) ||
      this.lockTimeoutSeconds < 0 ||
      this.lockTimeoutSeconds > 3600
    ) {
      throw new TypeError(
        'Migration lock timeout must be between 0 and 3600 seconds',
      );
    }
  }

  public async migrate(
    migrations: readonly Migration[],
  ): Promise<readonly string[]> {
    const ordered = validateMigrations(migrations);

    return this.withMigrationLock(async (tx) => {
      const applied = await tx.query<{ id: string }>(
        'SELECT id FROM axrnet_migrations ORDER BY id ASC',
      );

      const appliedIds = new Set(applied.rows.map((row) => row.id));
      const executed: string[] = [];

      for (const migration of ordered) {
        if (appliedIds.has(migration.id)) continue;

        await migration.up(tx);

        await tx.query(
          'INSERT INTO axrnet_migrations (id, name) VALUES ($1, $2)',
          [migration.id, migration.name],
        );

        executed.push(migration.id);
      }

      return executed;
    });
  }

  public async rollbackLast(
    migrations: readonly Migration[],
  ): Promise<string | undefined> {
    const ordered = validateMigrations(migrations);

    return this.withMigrationLock(async (tx) => {
      const result = await tx.query<{ id: string }>(
        'SELECT id FROM axrnet_migrations ORDER BY id DESC LIMIT 1',
      );

      const id = result.rows[0]?.id;

      if (!id) return undefined;

      const migration = ordered.find((item) => item.id === id);

      if (!migration?.down) {
        throw new Error(
          `Migration "${id}" does not implement down()`,
        );
      }

      await migration.down(tx);

      await tx.query(
        'DELETE FROM axrnet_migrations WHERE id = $1',
        [id],
      );

      return id;
    });
  }

  public async status(
    migrations: readonly Migration[],
  ): Promise<MigrationStatus> {
    const ordered = validateMigrations(migrations);

    // MariaDB/MySQL DDL implicitly commits. Ensure the tracking table before
    // opening the read transaction so the SELECT transaction remains intact.
    if (this.database.dialect.name === 'mysql') {
      await ensureMigrationTable(this.database);
    }

    return this.database.transaction(async (tx) => {
      if ((tx.dialect ?? this.database.dialect).name !== 'mysql') {
        await ensureMigrationTable(tx);
      }

      const result = await tx.query<{
        id: string;
        name: string;
        applied_at?: string | Date;
      }>(
        'SELECT id, name, applied_at FROM axrnet_migrations ORDER BY id ASC',
      );

      const appliedIds = new Set(result.rows.map((row) => row.id));

      return {
        applied: result.rows.map((row) => ({
          id: row.id,
          name: row.name,
          ...(row.applied_at !== undefined
            ? {
                appliedAt:
                  row.applied_at instanceof Date
                    ? row.applied_at.toISOString()
                    : String(row.applied_at),
              }
            : {}),
        })),

        pending: ordered
          .filter((migration) => !appliedIds.has(migration.id))
          .map((migration) => migration.id),
      };
    });
  }

  private async withMigrationLock<T>(
    callback: (tx: SqlExecutor) => Promise<T>,
  ): Promise<T> {
    if (this.database.dialect.name === 'mysql') {
      // CREATE TABLE is an implicit-commit DDL statement on MySQL/MariaDB.
      // Create the tracking table before the adapter starts the locked transaction.
      await ensureMigrationTable(this.database);

      // MySQL GET_LOCK() is connection-scoped, not transaction-scoped.
      // The adapter keeps the lock until COMMIT/ROLLBACK completes.
      return this.database.withAdvisoryLock(
        this.lockName,
        this.lockTimeoutSeconds,
        callback,
      );
    }

    return this.database.transaction(async (tx) => {
      const dialect = tx.dialect ?? this.database.dialect;

      if (dialect.name === 'postgres') {
        const lockId = stableLockId(this.lockName);

        if (this.lockTimeoutSeconds === 0) {
          // Zero means fail immediately if the advisory lock is unavailable.
          const result = await tx.query<{ acquired: boolean }>(
            'SELECT pg_try_advisory_xact_lock($1) AS acquired',
            [lockId],
          );

          if (result.rows[0]?.acquired !== true) {
            throw new Error(
              `Could not acquire PostgreSQL migration lock "${this.lockName}" immediately`,
            );
          }
        } else {
          // Preserve the old timeout and temporarily apply the configured limit.
          const setting = await tx.query<{ previous_timeout: string }>(
            "SELECT current_setting('lock_timeout') AS previous_timeout",
          );

          const previousTimeout = String(
            setting.rows[0]?.previous_timeout ?? '0',
          );

          await tx.query(
            "SELECT set_config('lock_timeout', $1, true)",
            [`${this.lockTimeoutSeconds * 1000}ms`],
          );

          try {
            await tx.query(
              'SELECT pg_advisory_xact_lock($1)',
              [lockId],
            );
          } catch (error) {
            const code =
              typeof error === 'object' &&
              error !== null &&
              'code' in error
                ? String((error as { code?: unknown }).code)
                : undefined;

            if (code === '55P03') {
              throw new Error(
                `Could not acquire PostgreSQL migration lock "${this.lockName}" within ${this.lockTimeoutSeconds} seconds`,
              );
            }

            throw error;
          }

          // Restore the previous transaction-local setting before the migration.
          await tx.query(
            "SELECT set_config('lock_timeout', $1, true)",
            [previousTimeout],
          );
        }
      }

      // PostgreSQL DDL is transactional. Create tracking table after lock acquisition.
      await ensureMigrationTable(tx);

      return callback(tx);
    });
  }
}

function validateMigrations(
  migrations: readonly Migration[],
): Migration[] {
  const ordered = [...migrations].sort((a, b) =>
    a.id.localeCompare(b.id),
  );

  const ids = new Set<string>();

  for (const migration of ordered) {
    if (!migration.id.trim() || ids.has(migration.id)) {
      throw new TypeError(
        `Invalid or duplicate migration id: ${migration.id}`,
      );
    }

    ids.add(migration.id);
  }

  return ordered;
}

async function ensureMigrationTable(tx: SqlExecutor): Promise<void> {
  await tx.query(
    'CREATE TABLE IF NOT EXISTS axrnet_migrations (id VARCHAR(190) PRIMARY KEY, name VARCHAR(255) NOT NULL, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)',
  );
}

function stableLockId(value: string): number {
  let hash = 0x4158524e;

  for (let index = 0; index < value.length; index += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  }

  return hash | 0;
}

function positiveInteger(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new TypeError(`${label} must be a positive integer`);
  }

  return value;
}

function nonNegativeInteger(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new TypeError(`${label} must be a non-negative integer`);
  }

  return value;
}
