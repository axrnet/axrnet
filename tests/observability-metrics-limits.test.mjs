import test from 'node:test';
import assert from 'node:assert/strict';

import { MetricsRegistry } from '../packages/observability/dist/index.js';

test('MetricsRegistry bounds total series and keeps existing series writable', () => {
  const registry = new MetricsRegistry({ maxSeries: 2, maxSeriesPerMetric: 2 });

  registry.increment('http_requests_total', 1, { route: '/a' });
  registry.gauge('queue_depth', 3);
  registry.increment('http_requests_total', 1, { route: '/b' });

  assert.equal(registry.snapshot().length, 2);
  assert.equal(registry.droppedSeriesCount, 1);

  registry.increment('http_requests_total', 2, { route: '/a' });
  assert.equal(registry.snapshot().find((item) => item.name === 'http_requests_total').value, 3);
  assert.equal(registry.droppedSeriesCount, 1);
});

test('MetricsRegistry bounds label cardinality per metric independently', () => {
  const registry = new MetricsRegistry({ maxSeries: 10, maxSeriesPerMetric: 2 });

  registry.increment('http_requests_total', 1, { route: '/a' });
  registry.increment('http_requests_total', 1, { route: '/b' });
  registry.increment('http_requests_total', 1, { route: '/c' });
  registry.gauge('queue_depth', 1);

  assert.equal(registry.snapshot().length, 3);
  assert.equal(registry.droppedSeriesCount, 1);
});

test('MetricsRegistry uses collision-safe label-set keys', () => {
  const registry = new MetricsRegistry();

  registry.increment('events_total', 1, { a: 'x,b=y' });
  registry.increment('events_total', 1, { a: 'x', b: 'y' });

  const snapshots = registry.snapshot();
  assert.equal(snapshots.length, 2);
  assert.deepEqual(
    snapshots.map((item) => item.value),
    [1, 1],
  );
});

test('MetricsRegistry enforces one metric type for every label set of a name', () => {
  const registry = new MetricsRegistry();
  registry.increment('requests_total', 1, { method: 'GET' });

  assert.throws(
    () => registry.gauge('requests_total', 1, { method: 'POST' }),
    /already exists as counter/,
  );
  assert.throws(
    () => registry.observe('requests_total', 0.2),
    /already exists as counter/,
  );
});

test('MetricsRegistry validates label count, label length and histogram bucket count', () => {
  const registry = new MetricsRegistry({
    maxLabelsPerSeries: 1,
    maxLabelNameLength: 8,
    maxLabelValueLength: 4,
    maxHistogramBuckets: 2,
  });

  assert.throws(() => registry.increment('requests_total', 1, { a: '1', b: '2' }), /maximum of 1 labels/);
  assert.throws(() => registry.increment('requests_total', 1, { route: 'long-value' }), /maximum value length/);
  assert.throws(() => registry.increment('requests_total', 1, { long_label: 'x' }), /Invalid metric label/);
  assert.throws(() => registry.observe('latency_seconds', 1, {}, [0.1, 0.2, 0.3]), /maximum of 2 buckets/);
});

test('MetricsRegistry requires consistent histogram buckets across label sets', () => {
  const registry = new MetricsRegistry();

  registry.observe('request_duration_seconds', 0.03, { method: 'GET' }, [0.01, 0.1]);

  assert.throws(
    () => registry.observe('request_duration_seconds', 0.03, { method: 'POST' }, [0.02, 0.2]),
    /must remain consistent across all label sets/,
  );
});

test('MetricsRegistry reserves the Prometheus histogram le label', () => {
  const registry = new MetricsRegistry();
  assert.throws(
    () => registry.observe('request_duration_seconds', 0.03, { le: '0.1' }, [0.1]),
    /Invalid metric label: le/,
  );
});

test('MetricsRegistry rejects numeric overflow without corrupting stored values', () => {
  const registry = new MetricsRegistry();
  registry.increment('large_counter_total', Number.MAX_VALUE);

  assert.throws(
    () => registry.increment('large_counter_total', Number.MAX_VALUE),
    /finite numeric range/,
  );

  assert.equal(registry.snapshot()[0].value, Number.MAX_VALUE);
});

test('MetricsRegistry validates constructor limits', () => {
  assert.throws(() => new MetricsRegistry({ maxSeries: 0 }), /maxSeries must be a positive safe integer/);
  assert.throws(() => new MetricsRegistry({ maxLabelsPerSeries: -1 }), /maxLabelsPerSeries must be a non-negative safe integer/);
  assert.throws(() => new MetricsRegistry({ maxHistogramBuckets: 1.5 }), /maxHistogramBuckets must be a non-negative safe integer/);
});
