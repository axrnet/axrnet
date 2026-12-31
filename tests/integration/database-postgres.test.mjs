import test from 'node:test';
import { loadIntegrationEnv, runDatabaseIntegration } from './database-integration.shared.mjs';

loadIntegrationEnv();

const connectionString = process.env.AXRNET_TEST_POSTGRES_URL;

test(
  'PostgreSQL real-server integration: adapter, ORM, migrations, locks and pool',
  { skip: connectionString ? false : 'Set AXRNET_TEST_POSTGRES_URL in .env.integration to enable PostgreSQL integration tests.' },
  async (t) => {
    await runDatabaseIntegration({
      t,
      dialectName: 'postgres',
      connectionString,
    });
  },
);
