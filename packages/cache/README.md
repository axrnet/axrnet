# @axrnet/cache

Cache contracts and adapters for AXRNET.

- `MemoryCache`: bounded in-process LRU-style cache for development/tests.
- `RedisCache`: JSON cache with TTL and prefix-scoped deletion using Redis `SCAN`.

```ts
import { createClient } from 'redis';
import { RedisCache } from '@axrnet/cache';

const redis = createClient({ url: process.env.REDIS_URL });
await redis.connect();
const cache = new RedisCache(redis, { prefix: 'my-app:cache:' });
await cache.set('profile:123', { name: 'Ada' }, 30_000);
const value = await cache.get<{ name: string }>('profile:123');
```

The Redis client is injected; install/configure `redis` in the application. `clear()` scans and deletes only the configured prefix; it never flushes the Redis database. Live Redis failover and multi-process tests remain required before production certification.
