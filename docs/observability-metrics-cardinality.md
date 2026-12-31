# MetricsRegistry cardinality limits

`MetricsRegistry` now applies finite defaults so label cardinality cannot grow without bound:

- `maxSeries`: 10,000 distinct series across the registry.
- `maxSeriesPerMetric`: 1,000 distinct label sets for one metric name.
- `maxLabelsPerSeries`: 10 labels per series.
- `maxLabelNameLength`: 64 UTF-16 code units.
- `maxLabelValueLength`: 256 UTF-16 code units.
- `maxMetricNameLength`: 200 UTF-16 code units.
- `maxHistogramBuckets`: 100 finite bucket boundaries per histogram series.

Limits can be overridden when constructing the registry:

```ts
const metrics = new MetricsRegistry({
  maxSeries: 20_000,
  maxSeriesPerMetric: 2_000,
  maxLabelsPerSeries: 12,
  maxLabelValueLength: 512,
  maxHistogramBuckets: 100,
});
```

When a new series would exceed `maxSeries` or `maxSeriesPerMetric`, that new series is dropped. Existing series continue to update, and application operations are not failed by metric-cardinality exhaustion. `droppedSeriesCount` reports the number of observations dropped for those capacity limits. Invalid label shapes, overlong labels, incompatible metric types, inconsistent histogram buckets, and invalid options still throw.

Metric types are consistent per metric name across all label sets. Histogram bucket boundaries are also consistent across all label sets for one histogram name. The `le` label is reserved for Prometheus histogram bucket output.
