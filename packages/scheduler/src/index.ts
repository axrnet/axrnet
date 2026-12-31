const formatterCache = new Map<string, Intl.DateTimeFormat>();
const WEEKDAY_INDEX: Readonly<Record<string, number>> = Object.freeze({ Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 });

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      minute: 'numeric',
      hour: 'numeric',
      day: 'numeric',
      month: 'numeric',
      weekday: 'short',
      hourCycle: 'h23',
    });
    // Validate eagerly and avoid unbounded growth from dynamically supplied zones.
    formatter.format(new Date(0));
    if (formatterCache.size >= 64) formatterCache.delete(formatterCache.keys().next().value!);
    formatterCache.set(timeZone, formatter);
  }
  return formatter;
}

function getCronDateValues(date: Date, timeZone: string): readonly number[] {
  if (!Number.isFinite(date.getTime())) throw new TypeError('Scheduler date must be valid');
  const parts = getFormatter(timeZone).formatToParts(date);
  const values = new Map(parts.map((part) => [part.type, part.value]));
  const weekday = WEEKDAY_INDEX[values.get('weekday') ?? ''];
  if (weekday === undefined) throw new Error('Unable to resolve weekday for scheduler date');
  return [
    Number(values.get('minute')),
    Number(values.get('hour')),
    Number(values.get('day')),
    Number(values.get('month')),
    weekday,
  ];
}

export interface SchedulerOptions {
  /** IANA timezone used to evaluate cron expressions. Defaults to UTC. */
  readonly timeZone?: string;
}

export class CronExpression {
  private readonly fields: readonly Set<number>[];
  private readonly dayOfMonthWildcard: boolean;
  private readonly dayOfWeekWildcard: boolean;
  public constructor(expression: string) {
    const parts = expression.trim().split(/\s+/);
    if (parts.length !== 5) throw new TypeError('Cron expression must contain five fields: minute hour day month weekday');
    const ranges: readonly [number, number][] = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];
    this.fields = parts.map((part, index) => parseField(part, ranges[index]![0], ranges[index]![1]));
    this.dayOfMonthWildcard = parts[2] === '*';
    this.dayOfWeekWildcard = parts[4] === '*';
  }
  public matches(date: Date, timeZone = 'UTC'): boolean {
    const values = getCronDateValues(date, timeZone);
    const fixedFieldsMatch = this.fields[0]!.has(values[0]!) && this.fields[1]!.has(values[1]!) && this.fields[3]!.has(values[3]!);
    const dayOfMonthMatch = this.fields[2]!.has(values[2]!);
    const dayOfWeek = values[4]!;
    const dayOfWeekMatch = this.fields[4]!.has(dayOfWeek) || (dayOfWeek === 0 && this.fields[4]!.has(7));
    const calendarMatch = this.dayOfMonthWildcard ? dayOfWeekMatch : this.dayOfWeekWildcard ? dayOfMonthMatch : dayOfMonthMatch || dayOfWeekMatch;
    return fixedFieldsMatch && calendarMatch;
  }
}
export interface SchedulerLock { acquire(key: string, ttlMs: number): Promise<boolean>; }
export interface ScheduledTask { readonly name: string; readonly expression: CronExpression; readonly handler: (date: Date) => void | Promise<void>; }
export class Scheduler {
  private readonly timeZone: string;
  private readonly tasks = new Map<string, ScheduledTask>();
  private readonly executed = new Set<string>();
  public constructor(options: SchedulerOptions = {}) {
    this.timeZone = options.timeZone ?? 'UTC';
    // Validate the configured IANA timezone when the scheduler is created.
    getFormatter(this.timeZone).format(new Date(0));
  }
  public schedule(name: string, expression: string, handler: ScheduledTask['handler']): this {
    if (!name.trim() || this.tasks.has(name)) throw new Error(`Invalid or duplicate scheduled task: ${name}`);
    this.tasks.set(name, { name, expression: new CronExpression(expression), handler });
    return this;
  }
  public async runDue(at = new Date(), lock?: SchedulerLock): Promise<readonly string[]> {
    const minute = new Date(at);
    minute.setSeconds(0, 0);
    const minuteKey = minute.toISOString();
    const executed: string[] = [];
    for (const task of this.tasks.values()) {
      if (!task.expression.matches(minute, this.timeZone)) continue;
      const key = `${task.name}:${minuteKey}`;
      if (this.executed.has(key)) continue;
      if (lock && !await lock.acquire(key, 60_000)) continue;
      await task.handler(minute);
      this.executed.add(key);
      executed.push(task.name);
    }
    if (this.executed.size > 20_000) {
      const keep = [...this.executed].slice(-10_000);
      this.executed.clear();
      keep.forEach((key) => this.executed.add(key));
    }
    return executed;
  }
}
function parseField(value: string, min: number, max: number): Set<number> {
  const result = new Set<number>();
  for (const part of value.split(',')) {
    const [base, stepText] = part.split('/');
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1) throw new TypeError(`Invalid cron step: ${part}`);
    let start = min;
    let end = max;
    if (base !== '*') {
      const range = /^(\d+)(?:-(\d+))?$/.exec(base ?? '');
      if (!range) throw new TypeError(`Invalid cron field: ${part}`);
      start = Number(range[1]);
      end = range[2] === undefined ? start : Number(range[2]);
    }
    if (start < min || end > max || start > end) throw new TypeError(`Cron value out of range: ${part}`);
    for (let current = start; current <= end; current += step) result.add(current);
  }
  return result;
}

export interface RedisSchedulerLockClient {
  set(key: string, value: string, options: { NX: true; PX: number }): Promise<string | null>;
}

/** Distributed scheduler lock backed by Redis SET NX PX (node-redis command style). */
export class RedisSchedulerLock implements SchedulerLock {
  private readonly prefix: string;
  private readonly createToken: () => string;
  public constructor(private readonly client: RedisSchedulerLockClient, options: { prefix?: string; createToken?: () => string } = {}) {
    this.prefix = options.prefix ?? 'axrnet:scheduler-lock:';
    this.createToken = options.createToken ?? (() => globalThis.crypto.randomUUID());
  }
  public async acquire(key: string, ttlMs: number): Promise<boolean> {
    if (!key.trim() || !Number.isInteger(ttlMs) || ttlMs < 1) throw new TypeError('Scheduler lock requires a key and positive ttlMs');
    return (await this.client.set(`${this.prefix}${key}`, this.createToken(), { NX: true, PX: ttlMs })) === 'OK';
  }
}
