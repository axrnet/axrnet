export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export interface LogRecord {
  readonly timestamp: string;
  readonly level: LogLevel;
  readonly message: string;
  readonly context?: Readonly<Record<string, unknown>>;
}
export interface Logger {
  debug(message: string, context?: Record<string, unknown>): void;
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
  child(context: Record<string, unknown>): Logger;
}
export interface LoggerOptions {
  readonly level?: LogLevel;
  readonly bindings?: Record<string, unknown>;
  readonly redactKeys?: readonly string[];
  readonly sink?: (record: LogRecord) => void;
  readonly clock?: () => Date;
}
const rank: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const defaults = ['password', 'token', 'authorization', 'cookie', 'secret', 'apiKey', 'api_key'];

export class StructuredLogger implements Logger {
  private readonly threshold: number;
  private readonly redact: Set<string>;
  private readonly sink: (record: LogRecord) => void;
  private readonly clock: () => Date;
  private readonly bindings: Record<string, unknown>;

  public constructor(options: LoggerOptions = {}) {
    this.threshold = rank[options.level ?? 'info'];
    this.redact = new Set((options.redactKeys ?? defaults).map((key) => key.toLowerCase()));
    this.sink = options.sink ?? ((record) => {
      const line = JSON.stringify(record);
      if (record.level === 'error') console.error(line);
      else if (record.level === 'warn') console.warn(line);
      else console.log(line);
    });
    this.clock = options.clock ?? (() => new Date());
    this.bindings = options.bindings ?? {};
  }

  public debug(message: string, context?: Record<string, unknown>): void { this.write('debug', message, context); }
  public info(message: string, context?: Record<string, unknown>): void { this.write('info', message, context); }
  public warn(message: string, context?: Record<string, unknown>): void { this.write('warn', message, context); }
  public error(message: string, context?: Record<string, unknown>): void { this.write('error', message, context); }
  public child(context: Record<string, unknown>): Logger {
    return new StructuredLogger({ level: levelFromRank(this.threshold), bindings: { ...this.bindings, ...context }, redactKeys: [...this.redact], sink: this.sink, clock: this.clock });
  }

  private write(level: LogLevel, message: string, context?: Record<string, unknown>): void {
    if (rank[level] < this.threshold) return;
    const merged = sanitize({ ...this.bindings, ...(context ?? {}) }, this.redact) as Record<string, unknown>;
    this.sink({ timestamp: this.clock().toISOString(), level, message, ...(Object.keys(merged).length ? { context: merged } : {}) });
  }
}

function sanitize(value: unknown, redact: Set<string>, depth = 0): unknown {
  if (depth > 6) return '[MaxDepth]';
  if (Array.isArray(value)) return value.map((item) => sanitize(item, redact, depth + 1));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, child]) => [
    key, redact.has(key.toLowerCase()) ? '[REDACTED]' : sanitize(child, redact, depth + 1),
  ]));
}
function levelFromRank(value: number): LogLevel {
  return value <= 10 ? 'debug' : value <= 20 ? 'info' : value <= 30 ? 'warn' : 'error';
}
export function createLogger(options?: LoggerOptions): Logger { return new StructuredLogger(options); }

export interface RequestLogContext {
  readonly request: Request;
  readonly requestId: string;
  readonly route: { readonly method: string; readonly path: string };
}
export type RequestLoggingMiddleware = (context: RequestLogContext, next: () => Promise<unknown>) => Promise<unknown>;
export function requestLogger(logger: Logger): RequestLoggingMiddleware {
  return async (context, next) => {
    const startedAt = globalThis.performance?.now?.() ?? Date.now();
    const scoped = logger.child({ requestId: context.requestId, method: context.request.method, path: context.route.path });
    try {
      const result = await next();
      const durationMs = Math.max(0, (globalThis.performance?.now?.() ?? Date.now()) - startedAt);
      const status = result instanceof Response ? result.status : 200;
      scoped.info('http.request.completed', { status, durationMs });
      return result;
    } catch (error) {
      const durationMs = Math.max(0, (globalThis.performance?.now?.() ?? Date.now()) - startedAt);
      scoped.error('http.request.failed', { durationMs, error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  };
}
