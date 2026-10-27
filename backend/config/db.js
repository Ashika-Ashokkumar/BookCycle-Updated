
const mysql = require('mysql2/promise');
const dotenv = require('dotenv');
const path = require('path');

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const pool = mysql.createPool({
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  port: process.env.DB_PORT ? Number(process.env.DB_PORT) : 3306,

  // TiDB Cloud requires a secure TLS connection.
  ssl: {
    minVersion: 'TLSv1.2'
  },

  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0
});

const testConnection = async () => {
  try {
    const connection = await pool.getConnection();
    console.log('MySQL database connected successfully.');
    connection.release();
  } catch (error) {
    let errorMessage = error && error.message
      ? error.message
      : String(error);

    if (process.env.DB_PASSWORD) {
      errorMessage = errorMessage
        .split(process.env.DB_PASSWORD)
        .join('[REDACTED]');
    }

    console.error(`Database connection error: ${errorMessage}`);
  }
};

module.exports = {
  pool,
  testConnection
};
