const mysql = require('mysql2/promise');
const dotenv = require('dotenv');
const path = require('path');
const fs = require('fs');

// Load environment variables from backend/.env if present
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const isLocal =
  !process.env.DB_HOST ||
  process.env.DB_HOST === 'localhost' ||
  process.env.DB_HOST === '127.0.0.1';

// Enable TLS automatically for remote databases (like TiDB Cloud) or if DB_SSL=true
const useSSL = process.env.DB_SSL ? process.env.DB_SSL === 'true' : !isLocal;

const poolConfig = {
  host: process.env.DB_HOST || 'localhost',
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME || 'bookcycle',
  port: process.env.DB_PORT ? Number(process.env.DB_PORT) : (useSSL ? 4000 : 3306),
  waitForConnections: true,
  // Conservative connection limit on serverless to prevent socket exhaustion
  connectionLimit: process.env.DB_CONNECTION_LIMIT
    ? Number(process.env.DB_CONNECTION_LIMIT)
    : (process.env.VERCEL ? 3 : 10),
  queueLimit: 0,
  enableKeepAlive: true,
  keepAliveInitialDelay: 10000
};

// Configure strict TLS with certificate verification for TiDB Cloud / remote DB
if (useSSL) {
  const sslConfig = {
    minVersion: 'TLSv1.2',
    rejectUnauthorized: true
  };

  // Support optional custom CA certificate via environment variable or file path
  if (process.env.TIDB_CA_CERT) {
    sslConfig.ca = process.env.TIDB_CA_CERT;
  } else if (process.env.TIDB_CA_PATH && fs.existsSync(process.env.TIDB_CA_PATH)) {
    sslConfig.ca = fs.readFileSync(process.env.TIDB_CA_PATH, 'utf8');
  }

  poolConfig.ssl = sslConfig;
}

// Global singleton pool pattern to reuse connections across warm serverless invocations
if (!global._bookcyclePool) {
  global._bookcyclePool = mysql.createPool(poolConfig);
}
const pool = global._bookcyclePool;

/**
 * Diagnostic connection test (called on local server startup, not on module import)
 */
const testConnection = async () => {
  try {
    const connection = await pool.getConnection();
    console.log('MySQL database connected successfully.');
    connection.release();
  } catch (error) {
    let errorMessage = error && error.message ? error.message : String(error);
    if (process.env.DB_PASSWORD) {
      errorMessage = errorMessage.split(process.env.DB_PASSWORD).join('[REDACTED]');
    }
    console.error(`Database connection error: ${errorMessage}`);
  }
};

module.exports = {
  pool,
  testConnection
};
