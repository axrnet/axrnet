# @axrnet/observability

In-process metrics and health-check primitives for AXRNET applications.

## Installation

```bash
pnpm add @axrnet/observability
```

Requires Node.js 22.16.0 or later.

## Metrics

```ts
import {
  MetricsRegistry,
  createPrometheusEndpoint
} from '@axrnet/observability';

const metrics = new MetricsRegistry();

metrics.increment('http_requests_total', 1, {
  method: 'GET'
});

metrics.gauge('active_connections', 5);

metrics.observe(
  'http_request_duration_seconds',
  0.025,
  { method: 'GET' }
);

console.log(metrics.snapshot());
console.log(metrics.toPrometheus());
```

Supported metric types:

- Counter: non-negative increments.
- Gauge: current finite numeric value.
- Histogram: observations and cumulative bucket counts.

Metric names and label names are validated. Label values must be strings.

Keep label values bounded and low-cardinality. Do not use raw URLs, user IDs, session IDs, email addresses, client IP addresses, request IDs or arbitrary user-controlled input as labels. Each distinct label combination creates a persistent in-process time series and consumes memory. Prefer stable values such as HTTP method, route template and status class.

## Prometheus endpoint

```ts
const endpoint = createPrometheusEndpoint(metrics, {
  path: '/metrics',
  authorize: (request) =>
    request.headers.get('x-metrics-key') === process.env.METRICS_KEY
});

const response = await endpoint.fetch(
  new Request('http://localhost/metrics', {
    headers: {
      'x-metrics-key': process.env.METRICS_KEY ?? ''
    }
  })
);
```

The endpoint supports GET and HEAD. Other methods receive `405`. A failed authorization callback receives `403`.

The default path is `/metrics`. No authorization is enabled unless you provide an `authorize` callback.

Protect this endpoint or restrict access at the network layer. Do not expose operational metrics publicly without an explicit security decision.

## Health checks

```ts
import { HealthRegistry } from '@axrnet/observability';

const health = new HealthRegistry();

health.register({
  name: 'database',
  async check() {
    return { status: 'ok' };
  }
});

console.log(await health.run());
```

Checks run concurrently. Overall status is `down` if any check is down, `degraded` if none are down but at least one is degraded, and otherwise `ok`.

Thrown check errors are recorded as down results.

## Limitations

Metrics and health checks are in-process. This package does not provide distributed tracing, log aggregation, alert management, remote storage or a metrics collection service.

## Public exports

`MetricsRegistry`, `HealthRegistry`, `createPrometheusEndpoint` and the associated metric and health types.