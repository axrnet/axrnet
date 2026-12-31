export type MetricType = 'counter' | 'gauge' | 'histogram';
export interface MetricSnapshot { readonly name: string; readonly type: 'counter' | 'gauge'; readonly value: number; readonly labels: Readonly<Record<string, string>>; }
export interface HistogramSnapshot { readonly name: string; readonly type: 'histogram'; readonly count: number; readonly sum: number; readonly buckets: Readonly<Record<string, number>>; readonly labels: Readonly<Record<string, string>>; }
export type AnyMetricSnapshot = MetricSnapshot | HistogramSnapshot;

export interface MetricsRegistryOptions {
  /** Maximum number of distinct metric series across the registry. Defaults to 10,000. */
  readonly maxSeries?: number;
  /** Maximum number of label combinations for one metric name. Defaults to 1,000. */
  readonly maxSeriesPerMetric?: number;
  /** Maximum number of labels on one series. Defaults to 10. */
  readonly maxLabelsPerSeries?: number;
  /** Maximum label-name length in UTF-16 code units. Defaults to 64. */
  readonly maxLabelNameLength?: number;
  /** Maximum label-value length in UTF-16 code units. Defaults to 256. */
  readonly maxLabelValueLength?: number;
  /** Maximum metric-name length in UTF-16 code units. Defaults to 200. */
  readonly maxMetricNameLength?: number;
  /** Maximum finite histogram bucket boundaries per histogram series. Defaults to 100. */
  readonly maxHistogramBuckets?: number;
}

interface ResolvedMetricsRegistryOptions {
  readonly maxSeries: number;
  readonly maxSeriesPerMetric: number;
  readonly maxLabelsPerSeries: number;
  readonly maxLabelNameLength: number;
  readonly maxLabelValueLength: number;
  readonly maxMetricNameLength: number;
  readonly maxHistogramBuckets: number;
}

interface ScalarMetric { name: string; type: 'counter' | 'gauge'; value: number; labels: Record<string, string>; }
interface HistogramMetric { name: string; type: 'histogram'; count: number; sum: number; buckets: number[]; counts: number[]; labels: Record<string, string>; }

const DEFAULT_METRICS_REGISTRY_OPTIONS: ResolvedMetricsRegistryOptions = {
  maxSeries: 10_000,
  maxSeriesPerMetric: 1_000,
  maxLabelsPerSeries: 10,
  maxLabelNameLength: 64,
  maxLabelValueLength: 256,
  maxMetricNameLength: 200,
  maxHistogramBuckets: 100,
};

/**
 * Small in-process metrics registry with bounded cardinality.
 * New series are dropped when a series limit is reached; existing series keep updating.
 */
export class MetricsRegistry {
  private readonly values = new Map<string, ScalarMetric>();
  private readonly histograms = new Map<string, HistogramMetric>();
  private readonly metricTypes = new Map<string, MetricType>();
  private readonly seriesPerMetric = new Map<string, number>();
  private readonly histogramBucketsByMetric = new Map<string, readonly number[]>();
  private readonly limits: ResolvedMetricsRegistryOptions;
  private droppedSeries = 0;

  public constructor(options: MetricsRegistryOptions = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
      throw new TypeError('MetricsRegistry options must be an object');
    }

    this.limits = {
      maxSeries: resolveLimit(options.maxSeries, DEFAULT_METRICS_REGISTRY_OPTIONS.maxSeries, 'maxSeries'),
      maxSeriesPerMetric: resolveLimit(options.maxSeriesPerMetric, DEFAULT_METRICS_REGISTRY_OPTIONS.maxSeriesPerMetric, 'maxSeriesPerMetric'),
      maxLabelsPerSeries: resolveLimit(options.maxLabelsPerSeries, DEFAULT_METRICS_REGISTRY_OPTIONS.maxLabelsPerSeries, 'maxLabelsPerSeries', true),
      maxLabelNameLength: resolveLimit(options.maxLabelNameLength, DEFAULT_METRICS_REGISTRY_OPTIONS.maxLabelNameLength, 'maxLabelNameLength'),
      maxLabelValueLength: resolveLimit(options.maxLabelValueLength, DEFAULT_METRICS_REGISTRY_OPTIONS.maxLabelValueLength, 'maxLabelValueLength'),
      maxMetricNameLength: resolveLimit(options.maxMetricNameLength, DEFAULT_METRICS_REGISTRY_OPTIONS.maxMetricNameLength, 'maxMetricNameLength'),
      maxHistogramBuckets: resolveLimit(options.maxHistogramBuckets, DEFAULT_METRICS_REGISTRY_OPTIONS.maxHistogramBuckets, 'maxHistogramBuckets', true),
    };
  }

  /** Number of observations dropped because a new series exceeded a configured cardinality limit. */
  public get droppedSeriesCount(): number {
    return this.droppedSeries;
  }

  public increment(name: string, amount = 1, labels: Record<string, string> = {}): void {
    if (!Number.isFinite(amount) || amount < 0) throw new TypeError('Counter increment must be non-negative');
    const metric = this.getOrCreate(name, 'counter', labels);
    if (!metric) return;

    const nextValue = metric.value + amount;
    if (!Number.isFinite(nextValue)) throw new RangeError(`Counter ${name} exceeded the finite numeric range`);
    metric.value = nextValue;
  }

  public gauge(name: string, value: number, labels: Record<string, string> = {}): void {
    if (!Number.isFinite(value)) throw new TypeError('Gauge value must be finite');
    const metric = this.getOrCreate(name, 'gauge', labels);
    if (metric) metric.value = value;
  }

  public observe(name: string, value: number, labels: Record<string, string> = {}, buckets: readonly number[] = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10]): void {
    if (!Number.isFinite(value)) throw new TypeError('Histogram observation must be finite');
    validateMetricName(name, this.limits.maxMetricNameLength);
    if (!Array.isArray(buckets)) throw new TypeError('Histogram buckets must be an array');
    if (buckets.length > this.limits.maxHistogramBuckets) {
      throw new RangeError(`Histogram ${name} exceeds the maximum of ${this.limits.maxHistogramBuckets} buckets`);
    }

    const sorted = [...buckets];
    if (sorted.some((bucket, index) => !Number.isFinite(bucket) || bucket <= 0 || (index > 0 && bucket <= sorted[index - 1]!))) {
      throw new TypeError('Histogram buckets must be positive, finite and strictly increasing');
    }

    const normalizedLabels = normalizeLabels(labels, this.limits, true);
    const key = metricKey(name, normalizedLabels);
    const registeredType = this.metricTypes.get(name);
    if (registeredType && registeredType !== 'histogram') {
      throw new TypeError(`Metric ${name} already exists as ${registeredType}`);
    }

    const registeredBuckets = this.histogramBucketsByMetric.get(name);
    if (registeredBuckets && !sameBuckets(registeredBuckets, sorted)) {
      throw new TypeError(`Histogram buckets for ${name} must remain consistent across all label sets`);
    }

    let metric = this.histograms.get(key);
    if (!metric) {
      if (!this.canCreateSeries(name)) return;
      metric = {
        name,
        type: 'histogram',
        count: 0,
        sum: 0,
        buckets: sorted,
        counts: sorted.map(() => 0),
        labels: normalizedLabels,
      };
      this.histograms.set(key, metric);
      this.registerSeries(name, 'histogram');
      if (!registeredBuckets) this.histogramBucketsByMetric.set(name, [...sorted]);
    }

    if (!sameBuckets(metric.buckets, sorted)) {
      throw new TypeError(`Histogram buckets for ${name} must remain consistent`);
    }

    const nextCount = metric.count + 1;
    const nextSum = metric.sum + value;
    if (!Number.isSafeInteger(nextCount)) throw new RangeError(`Histogram ${name} observation count exceeded the safe integer range`);
    if (!Number.isFinite(nextSum)) throw new RangeError(`Histogram ${name} sum exceeded the finite numeric range`);

    metric.count = nextCount;
    metric.sum = nextSum;
    for (let index = 0; index < metric.buckets.length; index += 1) {
      if (value <= metric.buckets[index]!) metric.counts[index]! += 1;
    }
  }

  public snapshot(): readonly AnyMetricSnapshot[] {
    const scalar = [...this.values.values()].map((metric) => ({ name: metric.name, type: metric.type, value: metric.value, labels: Object.freeze({ ...metric.labels }) }));
    const histograms = [...this.histograms.values()].map((metric) => ({
      name: metric.name, type: 'histogram' as const, count: metric.count, sum: metric.sum,
      buckets: Object.freeze(Object.fromEntries(metric.buckets.map((bucket, index) => [String(bucket), metric.counts[index]!]))),
      labels: Object.freeze({ ...metric.labels }),
    }));
    return [...scalar, ...histograms];
  }

  public toPrometheus(): string {
    const snapshots = this.snapshot();
    const names = [...new Set(snapshots.map((metric) => metric.name))].sort();
    const lines: string[] = [];
    for (const name of names) {
      const metrics = snapshots.filter((metric) => metric.name === name);
      const type = metrics[0]!.type;
      lines.push(`# HELP ${name} ${name.replace(/_/g, ' ')}`);
      lines.push(`# TYPE ${name} ${type}`);
      for (const metric of metrics) {
        if (metric.type === 'histogram') {
          for (const [bound, count] of Object.entries(metric.buckets)) {
            lines.push(`${name}_bucket${formatLabels({ ...metric.labels, le: bound })} ${count}`);
          }
          lines.push(`${name}_bucket${formatLabels({ ...metric.labels, le: '+Inf' })} ${metric.count}`);
          lines.push(`${name}_sum${formatLabels(metric.labels)} ${metric.sum}`);
          lines.push(`${name}_count${formatLabels(metric.labels)} ${metric.count}`);
        } else {
          lines.push(`${name}${formatLabels(metric.labels)} ${metric.value}`);
        }
      }
    }
    return lines.length ? `${lines.join('\n')}\n` : '';
  }

  private getOrCreate(name: string, type: 'counter' | 'gauge', labels: Record<string, string>): ScalarMetric | undefined {
    validateMetricName(name, this.limits.maxMetricNameLength);
    const normalizedLabels = normalizeLabels(labels, this.limits);
    const key = metricKey(name, normalizedLabels);
    const registeredType = this.metricTypes.get(name);
    if (registeredType && registeredType !== type) {
      throw new TypeError(`Metric ${name} already exists as ${registeredType}`);
    }

    const existing = this.values.get(key);
    if (existing) return existing;
    if (!this.canCreateSeries(name)) return undefined;

    const metric: ScalarMetric = { name, type, value: 0, labels: normalizedLabels };
    this.values.set(key, metric);
    this.registerSeries(name, type);
    return metric;
  }

  private canCreateSeries(name: string): boolean {
    const currentForMetric = this.seriesPerMetric.get(name) ?? 0;
    if (
      this.values.size + this.histograms.size >= this.limits.maxSeries ||
      currentForMetric >= this.limits.maxSeriesPerMetric
    ) {
      this.droppedSeries = Math.min(Number.MAX_SAFE_INTEGER, this.droppedSeries + 1);
      return false;
    }
    return true;
  }

  private registerSeries(name: string, type: MetricType): void {
    if (!this.metricTypes.has(name)) this.metricTypes.set(name, type);
    this.seriesPerMetric.set(name, (this.seriesPerMetric.get(name) ?? 0) + 1);
  }
}

export interface PrometheusEndpointOptions {
  readonly path?: string;
  readonly authorize?: (request: Request) => boolean | Promise<boolean>;
}

/** Create a Fetch-compatible metrics endpoint. Protect it or bind it to an internal network. */
export function createPrometheusEndpoint(registry: MetricsRegistry, options: PrometheusEndpointOptions = {}): { fetch(request: Request): Promise<Response> } {
  const path = options.path ?? '/metrics';
  if (!path.startsWith('/')) throw new TypeError('Prometheus endpoint path must start with /.');
  return {
    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url);
      if (url.pathname !== path) return new Response('Not Found', { status: 404 });
      if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
      if (options.authorize && !await options.authorize(request)) return new Response('Forbidden', { status: 403, headers: { 'cache-control': 'no-store' } });
      const body = registry.toPrometheus();
      return new Response(request.method === 'HEAD' ? null : body, { status: 200, headers: { 'content-type': 'text/plain; version=0.0.4; charset=utf-8', 'cache-control': 'no-store' } });
    },
  };
}

export interface HealthCheck { readonly name: string; check(): Promise<{ readonly status: 'ok' | 'degraded' | 'down'; readonly details?: unknown }>; }
export class HealthRegistry {
  private readonly checks = new Map<string, HealthCheck>();
  public register(check: HealthCheck): this { if (this.checks.has(check.name)) throw new Error(`Health check already registered: ${check.name}`); this.checks.set(check.name, check); return this; }
  public async run(): Promise<{ status: 'ok' | 'degraded' | 'down'; checks: Record<string, unknown> }> {
    const results = await Promise.all([...this.checks.values()].map(async (check) => {
      try { return [check.name, await check.check()] as const; }
      catch (error) { return [check.name, { status: 'down', details: error instanceof Error ? error.message : String(error) }] as const; }
    }));
    const checks = Object.fromEntries(results);
    const statuses = results.map(([, result]) => result.status);
    const status = statuses.includes('down') ? 'down' : statuses.includes('degraded') ? 'degraded' : 'ok';
    return { status, checks };
  }
}

function resolveLimit(value: number | undefined, fallback: number, name: string, allowZero = false): number {
  const resolved = value ?? fallback;
  const minimum = allowZero ? 0 : 1;
  if (!Number.isSafeInteger(resolved) || resolved < minimum) {
    throw new TypeError(`${name} must be a ${allowZero ? 'non-negative' : 'positive'} safe integer`);
  }
  return resolved;
}

function validateMetricName(name: string, maxLength: number): void {
  if (typeof name !== 'string' || name.length > maxLength || !/^[a-zA-Z_:][a-zA-Z0-9_:]*$/.test(name)) {
    throw new TypeError(`Invalid metric name: ${String(name)}`);
  }
}

function metricKey(name: string, labels: Record<string, string>): string {
  const entries = Object.entries(labels).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  // JSON encoding avoids collisions caused by commas or equals signs in label values.
  return JSON.stringify([name, entries]);
}

function normalizeLabels(
  labels: Record<string, string>,
  limits: ResolvedMetricsRegistryOptions,
  reserveHistogramLabel = false,
): Record<string, string> {
  if (!labels || typeof labels !== 'object' || Array.isArray(labels)) {
    throw new TypeError('Metric labels must be an object');
  }

  const entries = Object.entries(labels);
  if (entries.length > limits.maxLabelsPerSeries) {
    throw new RangeError(`Metric series exceeds the maximum of ${limits.maxLabelsPerSeries} labels`);
  }

  const result = Object.create(null) as Record<string, string>;
  for (const [key, value] of entries) {
    if (
      key.length > limits.maxLabelNameLength ||
      !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key) ||
      key === '__name__' ||
      (reserveHistogramLabel && key === 'le') ||
      typeof value !== 'string'
    ) {
      throw new TypeError(`Invalid metric label: ${key}`);
    }
    if (value.length > limits.maxLabelValueLength) {
      throw new RangeError(`Metric label ${key} exceeds the maximum value length of ${limits.maxLabelValueLength}`);
    }
    // Newlines are escaped by the Prometheus formatter; other control characters are rejected.
    if (/[\u0000-\u0009\u000B-\u001F\u007F]/.test(value)) {
      throw new TypeError(`Metric label ${key} contains unsupported control characters`);
    }
    result[key] = value;
  }
  return result;
}

function sameBuckets(left: readonly number[], right: readonly number[]): boolean {
  return left.length === right.length && left.every((bucket, index) => bucket === right[index]);
}

function formatLabels(labels: Readonly<Record<string, string>>): string {
  const entries = Object.entries(labels).sort(([a], [b]) => a.localeCompare(b));
  return entries.length ? `{${entries.map(([key, value]) => `${key}="${value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"')}"`).join(',')}}` : '';
}
