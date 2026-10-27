const readline = require('readline');
const bcrypt = require('bcryptjs');
const { pool } = require('../config/db');

async function setOrAddUserPassword(email, password, fullName = 'Vishal') {
  const trimmedEmail = email.trim().toLowerCase();
  const hash = await bcrypt.hash(password, 10);

  const [existing] = await pool.query('SELECT id, email, full_name FROM users WHERE email = ?', [trimmedEmail]);

  if (existing.length > 0) {
    await pool.query('UPDATE users SET password_hash = ? WHERE id = ?', [hash, existing[0].id]);
    console.log(`\nSuccess: Password updated for existing user ${trimmedEmail} (ID: ${existing[0].id}, Name: ${existing[0].full_name}).`);
  } else {
    const [result] = await pool.query(
      `INSERT INTO users (full_name, email, password_hash, role, phone, city, area, status, supabase_uid)
       VALUES (?, ?, ?, 'Student', NULL, 'Madurai', 'General', 'Active', NULL)`,
      [fullName, trimmedEmail, hash]
    );
    console.log(`\nSuccess: User account created and password set for ${trimmedEmail} (ID: ${result.insertId}, Name: ${fullName}).`);
  }

  console.log('You can now log in at http://localhost:5173/stitch/login.html');
  pool.end();
}

async function main() {
  const args = process.argv.slice(2);
  const email = args[0] || 'vishal.seema09@gmail.com';
  const password = args[1];
  const fullName = args[2] || (email.split('@')[0]);

  if (!password) {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout
    });

    rl.question(`Enter new password for ${email}: `, async (enteredPwd) => {
      rl.close();
      if (!enteredPwd || enteredPwd.trim().length === 0) {
        console.error('Password cannot be empty.');
        pool.end();
        process.exit(1);
      }
      try {
        await setOrAddUserPassword(email, enteredPwd, fullName);
      } catch (err) {
        console.error('Error updating password:', err.message);
        pool.end();
        process.exit(1);
      }
    });
  } else {
    try {
      await setOrAddUserPassword(email, password, fullName);
    } catch (err) {
      console.error('Error updating password:', err.message);
      pool.end();
      process.exit(1);
    }
  }
}

main();
