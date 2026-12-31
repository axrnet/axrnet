# @axrnet/scheduler

Five-field cron scheduling with explicit IANA timezone support. Defaults to UTC; use `Asia/Baku` when schedules should follow Baku wall-clock time.

```ts
import { Scheduler, RedisSchedulerLock } from '@axrnet/scheduler';

const scheduler = new Scheduler({ timeZone: 'Asia/Baku' });
scheduler.schedule('daily-report', '0 9 * * 1-5', async () => {
  // Perform an idempotent scheduled task.
});

await scheduler.runDue(new Date(), new RedisSchedulerLock(redis));
```

The process must invoke `runDue()` from a timer or external scheduler. Redis lock uses `SET NX PX`; it has TTL expiry only (no renewal/release). Choose a TTL longer than task duration or provide a stronger custom `SchedulerLock`.
