import { createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';

export function createMysqlTestPoolConfig(connectionString, maxConnections, options = {}) {
  if (!Number.isSafeInteger(maxConnections) || maxConnections < 1) {
    throw new TypeError('MySQL test pool connection limit must be a positive integer.');
  }

  const url = new URL(connectionString);
  if (url.protocol !== 'mysql:') {
    throw new Error('AXRNET_TEST_MYSQL_URL must use the mysql:// scheme.');
  }

  const database = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
  if (!database) {
    throw new Error('AXRNET_TEST_MYSQL_URL must include a database name.');
  }

  const queueLimit = options.queueLimit ?? 100;
  if (!Number.isSafeInteger(queueLimit) || queueLimit < 0) {
    throw new TypeError('MySQL test pool queue limit must be a non-negative integer.');
  }

  const config = {
    host: url.hostname || '127.0.0.1',
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database,
    connectionLimit: maxConnections,
    maxIdle: maxConnections,
    waitForConnections: true,
    queueLimit,
    charset: 'utf8mb4',
    connectTimeout: 10_000,
  };

  const publicKeyFile = process.env.AXRNET_TEST_MYSQL_SERVER_PUBLIC_KEY_FILE;
  if (publicKeyFile) {
    const serverPublicKey = readFileSync(publicKeyFile, 'utf8');
    let key;
    try {
      key = createPublicKey(serverPublicKey);
    } catch (error) {
      throw new Error('MySQL test server public key must be valid PEM.', { cause: error });
    }

    if (key.asymmetricKeyType !== 'rsa') {
      throw new TypeError('MySQL test server public key must be RSA.');
    }

    config.serverPublicKey = serverPublicKey;
  }

  return config;
}
