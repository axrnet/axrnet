import { DatabaseCommitOutcomeUnknownError, mysqlDialect, TransactionExecutorClosedError, type DatabaseAdapter, type QueryResult, type SqlExecutor } from '@axrnet/database';

/** Minimal structural surface of mysql2/promise Pool and PoolConnection. */
export interface Mysql2Queryable {
  query(sql: string, values?: unknown[]): Promise<unknown>;
}
export interface Mysql2ConnectionLike extends Mysql2Queryable {
  beginTransaction(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  release(): void;
  /** Permanently discard a connection whose transaction state or advisory lock is uncertain. */
  destroy?(): void;
}
export interface Mysql2PoolLike extends Mysql2Queryable {
  getConnection(): Promise<Mysql2ConnectionLike>;
  end(): Promise<void>;
}

interface MysqlResultHeader {
  readonly affectedRows?: number;
  readonly insertId?: number | bigint;
  readonly changedRows?: number;
}

/**
 * AXRNET adapter for mysql2/promise. Install mysql2 in the application:
 * `npm install mysql2`, then pass `mysql.createPool(...)` to this adapter.
 */
export class Mysql2Adapter implements DatabaseAdapter {
  public readonly dialect = mysqlDialect;

  private readonly pool: Mysql2PoolLike;
  private closePromise?: Promise<void>;

  public constructor(pool: unknown) {
    if (!pool || typeof pool !== 'object') throw new TypeError('Mysql2Adapter requires a mysql2/promise Pool');
    const candidate = pool as Partial<Mysql2PoolLike>;
    if (typeof candidate.query !== 'function' || typeof candidate.getConnection !== 'function' || typeof candidate.end !== 'function') {
      throw new TypeError('Mysql2Adapter requires a pool with query(), getConnection(), and end() methods');
    }
    this.pool = pool as Mysql2PoolLike;
  }

  public async query<Row = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): Promise<QueryResult<Row>> {
    const compiled = compileMysqlQuery(sql, params);
    const [result] = unwrapTuple(await this.pool.query(compiled.text, [...compiled.values]));
    return normalizeMysqlResult<Row>(result);
  }

  public async transaction<T>(callback: (transaction: SqlExecutor) => Promise<T>): Promise<T> {
    const connection = await this.pool.getConnection();
    let discardConnection = false;
    let commitAttempted = false;
    let primaryError: unknown;
    const scoped = createScopedExecutor(this.dialect, async <Row>(sql: string, params: readonly unknown[] = []) => {
      const compiled = compileMysqlQuery(sql, params);
      const [result] = unwrapTuple(await connection.query(compiled.text, [...compiled.values]));
      return normalizeMysqlResult<Row>(result);
    });

    try {
      await connection.beginTransaction();
      const result = await callback(scoped.executor);
      await scoped.seal(true);

      commitAttempted = true;
      try {
        await connection.commit();
      } catch (error) {
        // The server may have committed before the acknowledgement was lost.
        // A rollback cannot prove otherwise; discard the physical connection.
        discardConnection = true;
        throw new DatabaseCommitOutcomeUnknownError(error);
      }
      return result;
    } catch (error) {
      primaryError = error;
      await scoped.seal(false);
      if (!commitAttempted) {
        try {
          await connection.rollback();
        } catch {
          // A connection with an uncertain transaction state must not return to the pool.
          discardConnection = true;
        }
      }
      throw error;
    } finally {
      if (discardConnection) {
        destroyMysqlConnection(connection, primaryError);
      } else {
        connection.release();
      }
    }
  }

  /**
   * Run a transaction while holding a MySQL/MariaDB advisory lock on the same
   * physical connection. The lock is released only after COMMIT or ROLLBACK.
   */
  public async withAdvisoryLock<T>(
    name: string,
    timeoutSeconds: number,
    callback: (transaction: SqlExecutor) => Promise<T>,
  ): Promise<T> {
    if (!name.trim() || name.length > 64) throw new TypeError('Advisory lock name must contain 1-64 characters');
    if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 0 || timeoutSeconds > 3600) {
      throw new TypeError('Advisory lock timeout must be between 0 and 3600 seconds');
    }

    const connection = await this.pool.getConnection();
    let acquired = false;
    let primaryError: unknown;
    let discardConnection = false;
    let commitAttempted = false;

    const execute = async <Row>(sql: string, params: readonly unknown[] = []): Promise<QueryResult<Row>> => {
      const compiled = compileMysqlQuery(sql, params);
      const [result] = unwrapTuple(await connection.query(compiled.text, [...compiled.values]));
      return normalizeMysqlResult<Row>(result);
    };

    try {
      const lockResult = await execute<{ acquired: number | string | null }>(
        'SELECT GET_LOCK($1, $2) AS acquired',
        [name, timeoutSeconds],
      );
      if (Number(lockResult.rows[0]?.acquired) !== 1) {
        throw new Error(`Could not acquire MySQL advisory lock "${name}"`);
      }
      acquired = true;

      await connection.beginTransaction();
      const scoped = createScopedExecutor(this.dialect, execute);
      try {
        const result = await callback(scoped.executor);
        await scoped.seal(true);
        commitAttempted = true;
        try {
          await connection.commit();
        } catch (error) {
          // The transaction may have committed on the server even if the client
          // lost the acknowledgement. Do not issue ROLLBACK or release GET_LOCK;
          // destroying this connection lets the server release the lock.
          discardConnection = true;
          throw new DatabaseCommitOutcomeUnknownError(error);
        }
        return result;
      } catch (error) {
        await scoped.seal(false);
        if (!commitAttempted) {
          try {
            await connection.rollback();
          } catch {
            discardConnection = true;
          }
        }
        throw error;
      }
    } catch (error) {
      primaryError = error;
      throw error;
    } finally {
      let cleanupError: unknown;
      if (acquired && !discardConnection) {
        try {
          await execute('SELECT RELEASE_LOCK($1) AS released', [name]);
        } catch (error) {
          discardConnection = true;
          cleanupError = error;
        }
      }
      if (discardConnection) {
        destroyMysqlConnection(connection, primaryError ?? cleanupError);
      } else {
        connection.release();
      }
      if (cleanupError !== undefined && primaryError === undefined) throw cleanupError;
    }
  }

  public close(): Promise<void> {
    this.closePromise ??= this.pool.end();
    return this.closePromise;
  }
}

function destroyMysqlConnection(
  connection: Mysql2ConnectionLike,
  primaryError: unknown,
): void {
  try {
    if (typeof connection.destroy === 'function') {
      connection.destroy();
      return;
    }
    throw new Error('Cannot safely discard a broken mysql2 connection: destroy() is unavailable.');
  } catch (cleanupError) {
    if (primaryError instanceof Error) {
      Object.defineProperty(primaryError, 'cleanupError', {
        value: cleanupError,
        configurable: true,
      });
      return;
    }
    throw cleanupError;
  }
}

function createScopedExecutor(
  dialect: SqlExecutor['dialect'],
  execute: <Row>(sql: string, params?: readonly unknown[]) => Promise<QueryResult<Row>>,
): { executor: SqlExecutor; seal(propagatePendingError: boolean): Promise<void> } {
  let active = true;
  let hasQueryError = false;
  let queryError: unknown;
  const pending = new Set<Promise<unknown>>();

  const executor: SqlExecutor = {
    dialect,
    query: <Row>(sql: string, params: readonly unknown[] = []) => {
      if (!active) return Promise.reject(new TransactionExecutorClosedError());

      let operation!: Promise<QueryResult<Row>>;
      operation = execute<Row>(sql, params).catch((error) => {
        // Treat a statement failure as a failed transaction even when callback
        // code catches it; there is no savepoint API to prove safe recovery.
        if (!hasQueryError) {
          hasQueryError = true;
          queryError = error;
        }
        throw error;
      }).finally(() => pending.delete(operation));
      pending.add(operation);
      // seal() observes detached queries; this handler also prevents an ignored
      // transaction query from becoming an unhandled rejection before sealing.
      void operation.catch(() => undefined);
      return operation;
    },
  };

  return {
    executor,
    async seal(propagatePendingError: boolean): Promise<void> {
      active = false;
      const settled = await Promise.allSettled([...pending]);
      if (propagatePendingError && hasQueryError) throw queryError;
      if (propagatePendingError) {
        const failure = settled.find((item): item is PromiseRejectedResult => item.status === 'rejected');
        if (failure) throw failure.reason;
      }
    },
  };
}

/** A compiled MySQL statement; repeated `$n` placeholders duplicate their bound value. */
export interface CompiledMysqlQuery {
  readonly text: string;
  readonly values: readonly unknown[];
}

/** Convert AXRNET positional placeholders to MySQL `?` placeholders safely. */
export function compileMysqlQuery(sql: string, params: readonly unknown[]): CompiledMysqlQuery {
  const values: unknown[] = [];
  const used = new Set<number>();
  let output = '';
  let convertedCount = 0;
  let existingQuestionCount = 0;
  let state: 'normal' | 'single' | 'double' | 'backtick' | 'line-comment' | 'block-comment' = 'normal';

  for (let index = 0; index < sql.length; index += 1) {
    const char = sql[index]!;
    const next = sql[index + 1];

    if (state === 'normal') {
      if (char === "'") { state = 'single'; output += char; continue; }
      if (char === '"') { state = 'double'; output += char; continue; }
      if (char === '`') { state = 'backtick'; output += char; continue; }
      if (char === '-' && next === '-') { state = 'line-comment'; output += '--'; index += 1; continue; }
      if (char === '#') { state = 'line-comment'; output += char; continue; }
      if (char === '/' && next === '*') { state = 'block-comment'; output += '/*'; index += 1; continue; }
      if (char === '?') { existingQuestionCount += 1; output += char; continue; }
      if (char === '$' && next && /[0-9]/.test(next)) {
        let end = index + 1;
        while (end < sql.length && /[0-9]/.test(sql[end]!)) end += 1;
        const number = Number(sql.slice(index + 1, end));
        if (!Number.isInteger(number) || number < 1 || number > params.length) {
          throw new TypeError(`SQL placeholder $${sql.slice(index + 1, end)} has no matching parameter`);
        }
        values.push(params[number - 1]);
        used.add(number);
        convertedCount += 1;
        output += '?';
        index = end - 1;
        continue;
      }
      output += char;
      continue;
    }

    output += char;
    if ((state === 'single' || state === 'double') && char === '\\' && next !== undefined) {
      output += next;
      index += 1;
    } else if (state === 'single' && char === "'") {
      if (next === "'") { output += next; index += 1; } else state = 'normal';
    } else if (state === 'double' && char === '"') {
      if (next === '"') { output += next; index += 1; } else state = 'normal';
    } else if (state === 'backtick' && char === '`') {
      if (next === '`') { output += next; index += 1; } else state = 'normal';
    } else if (state === 'line-comment' && (char === '\n' || char === '\r')) {
      state = 'normal';
    } else if (state === 'block-comment' && char === '*' && next === '/') {
      output += next;
      index += 1;
      state = 'normal';
    }
  }

  if (convertedCount > 0 && existingQuestionCount > 0) throw new TypeError('Do not mix AXRNET $n placeholders with native MySQL ? placeholders in one query');
  if (convertedCount > 0) {
    const missing = Array.from({ length: params.length }, (_, index) => index + 1).filter((number) => !used.has(number));
    if (missing.length) throw new TypeError(`SQL parameters are not referenced by placeholders: ${missing.map((number) => `$${number}`).join(', ')}`);
    return { text: output, values };
  }
  if (existingQuestionCount !== params.length) throw new TypeError(`SQL parameter count mismatch: query has ${existingQuestionCount} placeholder(s), received ${params.length} value(s)`);
  return { text: output, values: [...params] };
}

/** Backwards-compatible helper returning only the translated SQL text. */
export function compileMysqlPlaceholders(sql: string, params: readonly unknown[]): string {
  return compileMysqlQuery(sql, params).text;
}

function unwrapTuple(value: unknown): [unknown, unknown?] {
  if (Array.isArray(value) && value.length === 2) return [value[0], value[1]];
  return [value];
}

function normalizeMysqlResult<Row>(value: unknown): QueryResult<Row> {
  if (Array.isArray(value)) {
    return { rows: value as readonly Row[], rowCount: value.length };
  }
  if (value && typeof value === 'object') {
    const header = value as MysqlResultHeader;
    const rowCount = Number.isFinite(header.affectedRows) ? Number(header.affectedRows) : Number(header.changedRows ?? 0);
    return {
      rows: [],
      rowCount,
      ...(header.insertId !== undefined ? { insertId: header.insertId } : {}),
    };
  }
  return { rows: [], rowCount: 0 };
}
