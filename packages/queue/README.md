# @axrnet/queue

In-memory and durable SQL queues with retry, dead-letter handling, fenced leases and a bounded-concurrency worker supervisor.

```ts
import { Queue, QueueWorker, SqlQueueBackend } from '@axrnet/queue';

const queue = new Queue(new SqlQueueBackend(db, { leaseMs: 60_000 }), { leaseHeartbeatMs: 15_000 });
await queue.dispatch('mail.send', { userId: 'u-1' });
const worker = new QueueWorker(queue, { concurrency: 4, pollIntervalMs: 250 });
worker.start({ 'mail.send': async (payload) => sendMailForUser(payload.userId) });
// Graceful process shutdown: await worker.stop({ timeoutMs: 30_000 });
```

Semantics are **at-least-once**, not exactly-once. Handlers must be idempotent. Use outbox/idempotency records for side effects, monitor dead letters and lease-lost errors, and gracefully stop workers before closing the database pool.
