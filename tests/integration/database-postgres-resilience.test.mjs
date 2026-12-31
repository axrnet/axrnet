import { test } from 'node:test';
import { loadResilienceEnv, runDatabaseResilience } from './database-resilience.shared.mjs';

loadResilienceEnv();
const connectionString = process.env.AXRNET_TEST_POSTGRES_URL;

test(
  'PostgreSQL resilience: deadlock detection/retry, pool lifecycle and broken-connection replacement',
  { skip: !connectionString, timeout: 60000 },
  async (t) => {
    await runDatabaseResilience({
      t,
      dialectName: 'postgres',
      connectionString,
    });
  },
);
