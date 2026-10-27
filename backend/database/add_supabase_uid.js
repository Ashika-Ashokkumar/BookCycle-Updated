const { pool } = require('../config/db');

async function addSupabaseUid() {
  try {
    const [rows] = await pool.query("SHOW COLUMNS FROM users LIKE 'supabase_uid'");
    if (rows.length === 0) {
      await pool.query('ALTER TABLE users ADD COLUMN supabase_uid VARCHAR(255) NULL AFTER status');
      console.log('supabase_uid column added successfully.');
    } else {
      console.log('supabase_uid column already exists.');
    }
    process.exit(0);
  } catch (e) {
    console.error('Error:', e.message);
    process.exit(1);
  }
}

addSupabaseUid();
