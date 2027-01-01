import test from 'node:test';
import { loadIntegrationEnv, runDatabaseIntegration } from './database-integration.shared.mjs';

loadIntegrationEnv();

const connectionString = process.env.AXRNET_TEST_MYSQL_URL;

test(
  'MySQL/MariaDB real-server integration: adapter, ORM, migrations, locks and pool',
  { skip: connectionString ? false : 'Set AXRNET_TEST_MYSQL_URL in .env.integration to enable MySQL/MariaDB integration tests.' },
  async (t) => {
    await runDatabaseIntegration({
      t,
      dialectName: 'mysql',
      connectionString,
    });
  },
);
