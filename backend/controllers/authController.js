const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { pool } = require('../config/db');
const supabase = require('../config/supabase');

/**
 * Register a new regular user
 * Auth: Supabase Auth (handles password hashing & email uniqueness)
 * Profile: MySQL users table (stores extra fields like role, city, area)
 * @route POST /api/auth/register
 */
const registerUser = async (req, res) => {
  try {
    const { fullName, email, password, role, phone, city, area } = req.body;

    // Validate required fields
    if (!fullName || !email || !password || !role || !city || !area) {
      return res.status(400).json({
        success: false,
        message: 'Please provide all required fields: fullName, email, password, role, city, and area.'
      });
    }

    const trimmedEmail = email.trim().toLowerCase();
    console.log('[LOGIN_DEBUG] Attempt for email:', trimmedEmail);

    // Check if user already exists in local database
    const [existingUsers] = await pool.query(
      'SELECT id FROM users WHERE email = ? LIMIT 1',
      [trimmedEmail]
    );
    if (existingUsers.length > 0) {
      return res.status(409).json({
        success: false,
        message: 'An account with this email already exists. Please log in instead.'
      });
    }

    // Step 1: Create user in Supabase Auth
    const { data: authData, error: authError } = await supabase.auth.signUp({
      email: trimmedEmail,
      password,
      options: {
        data: {
          full_name: fullName.trim(),
          role: role.trim()
        }
      }
    });

    if (authError) {
      if (authError.message && authError.message.toLowerCase().includes('already registered')) {
        return res.status(409).json({
          success: false,
          message: 'An account with this email already exists. Please log in instead.'
        });
      }
      console.error('Supabase Auth register error:', authError.message);
      return res.status(400).json({
        success: false,
        message: authError.message || 'Registration failed. Please try again.'
      });
    }

    // Supabase returns an empty identities array if the user already exists in Supabase Auth
    if (authData.user && Array.isArray(authData.user.identities) && authData.user.identities.length === 0) {
      return res.status(409).json({
        success: false,
        message: 'An account with this email is already registered in authentication. Please log in with your existing password.'
      });
    }

    const supabaseUserId = authData.user?.id;

    // Step 2: Store extended profile in MySQL with secure bcrypt hash for reliable dual authentication
    const passwordHash = await bcrypt.hash(password, 10);
    const [result] = await pool.query(
      `INSERT INTO users (full_name, email, password_hash, role, phone, city, area, status, supabase_uid)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'Active', ?)`,
      [
        fullName.trim(),
        trimmedEmail,
        passwordHash,
        role.trim(),
        phone ? phone.trim() : null,
        city.trim(),
        area.trim(),
        supabaseUserId || null
      ]
    );

    const newUserId = result.insertId || result.affectedRows;

    // Construct safe user response
    const user = {
      id: newUserId,
      supabaseUid: supabaseUserId,
      fullName: fullName.trim(),
      email: trimmedEmail,
      role: role.trim(),
      phone: phone ? phone.trim() : null,
      city: city.trim(),
      area: area.trim(),
      status: 'Active'
    };

    return res.status(201).json({
      success: true,
      message: 'User registered successfully.',
      user
    });
  } catch (error) {
    console.error('Registration error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Server error during registration. Please try again later.'
    });
  }
};

/**
 * Log in a regular user
 * Auth: Supabase Auth (validates credentials, returns session token)
 * Profile: MySQL users table (fetches extra fields)
 * @route POST /api/auth/login
 */
const loginUser = async (req, res) => {
  try {
    const { email, password } = req.body;

    // Validate required credentials
    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: 'Please provide both email and password.'
      });
    }

    const trimmedEmail = email.trim().toLowerCase();
    console.log('[LOGIN_DEBUG] Attempt for email:', trimmedEmail);

    // Step 1: Authenticate with Supabase Auth
    const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
      email: trimmedEmail,
      password
    });

    if (authError) {
      console.error('Supabase Auth login error:', authError.message, '(code:', authError.code, 'status:', authError.status, ')');
      const errorMsg = (authError.message || '').toLowerCase();
      const errorCode = (authError.code || '').toLowerCase();

      // Clear guidance if email is not yet confirmed
      if (errorCode === 'email_not_confirmed' || errorMsg.includes('email not confirmed') || errorMsg.includes('not confirmed')) {
        return res.status(401).json({
          success: false,
          message: 'Email not confirmed. Please check your inbox or confirm your email in the Supabase dashboard.'
        });
      }

      // Step 1b: Fallback verification for legacy accounts stored in MySQL with bcrypt
      try {
        const [legacyRows] = await pool.query(
          `SELECT id, full_name, email, password_hash, role, phone, city, area, status, created_at, supabase_uid
           FROM users
           WHERE email = ?
           LIMIT 1`,
          [trimmedEmail]
        );

        if (legacyRows.length > 0) {
          const legacyUser = legacyRows[0];
          const hash = legacyUser.password_hash || '';

          if (hash.startsWith('$2a$') || hash.startsWith('$2b$') || hash.startsWith('$2y$') || hash.startsWith('$2x$')) {
            const isMatch = await bcrypt.compare(password, hash);
            if (isMatch) {
              const userStatus = (legacyUser.status || 'Active').toLowerCase();
              if (userStatus === 'blocked' || userStatus === 'suspended') {
                return res.status(403).json({
                  success: false,
                  message: `Account is ${legacyUser.status}. Access denied. Please contact administration.`
                });
              }

              const jwtSecret = process.env.JWT_SECRET || 'bookcycle_secret_key_2026';
              const token = jwt.sign(
                {
                  id: legacyUser.id,
                  email: legacyUser.email,
                  role: legacyUser.role || 'Student'
                },
                jwtSecret,
                { expiresIn: '7d' }
              );

              const safeUser = {
                id: legacyUser.id,
                supabaseUid: legacyUser.supabase_uid || null,
                fullName: legacyUser.full_name || '',
                email: legacyUser.email,
                role: legacyUser.role || 'Student',
                phone: legacyUser.phone || null,
                city: legacyUser.city || '',
                area: legacyUser.area || '',
                status: legacyUser.status || 'Active',
                createdAt: legacyUser.created_at
              };

              return res.status(200).json({
                success: true,
                message: 'Login successful.',
                token,
                user: safeUser
              });
            }
          } else if (hash === 'supabase_managed') {
            return res.status(401).json({
              success: false,
              message: 'Supabase authentication failed. Please confirm your email in your inbox or Supabase dashboard, or verify your password.'
            });
          }
        }
      } catch (dbFallbackErr) {
        console.error('MySQL legacy auth fallback error:', dbFallbackErr.message);
      }

      return res.status(401).json({
        success: false,
        message: 'Invalid email or password. Please verify your credentials.'
      });
    }

    // Step 2: Fetch user profile from MySQL
    let [rows] = await pool.query(
      `SELECT id, full_name, email, password_hash, role, phone, city, area, status, created_at
       FROM users
       WHERE email = ?
       LIMIT 1`,
      [trimmedEmail]
    );

    // If the user's password_hash in MySQL is still 'supabase_managed', save a bcrypt hash for resilient dual auth
    if (rows.length > 0 && rows[0].password_hash === 'supabase_managed') {
      try {
        const hashed = await bcrypt.hash(password, 10);
        await pool.query('UPDATE users SET password_hash = ? WHERE id = ?', [hashed, rows[0].id]);
      } catch (hashSyncErr) {
        console.error('Password hash sync error:', hashSyncErr.message);
      }
    }

    // If profile is missing from MySQL but exists in Supabase Auth, synchronize seamlessly
    if (rows.length === 0) {
      const meta = authData.user?.user_metadata || {};
      const [insertResult] = await pool.query(
        `INSERT INTO users (full_name, email, password_hash, role, phone, city, area, status, supabase_uid)
         VALUES (?, ?, 'supabase_managed', ?, ?, ?, ?, 'Active', ?)`,
        [
          meta.full_name || trimmedEmail.split('@')[0],
          trimmedEmail,
          meta.role || 'Student',
          null,
          'Madurai',
          'General',
          authData.user.id
        ]
      );
      rows = [{
        id: insertResult.insertId,
        full_name: meta.full_name || trimmedEmail.split('@')[0],
        email: trimmedEmail,
        role: meta.role || 'Student',
        phone: null,
        city: 'Madurai',
        area: 'General',
        status: 'Active',
        created_at: new Date()
      }];
    }

    // Reject blocked/suspended accounts
    if (rows.length > 0) {
      const userStatus = (rows[0].status || 'Active').toLowerCase();
      if (userStatus === 'blocked' || userStatus === 'suspended') {
        return res.status(403).json({
          success: false,
          message: `Account is ${rows[0].status}. Access denied. Please contact administration.`
        });
      }
    }

    // Build safe user object — merge Supabase session + MySQL profile
    const mysqlUser = rows[0] || {};
    const safeUser = {
      id: mysqlUser.id || authData.user.id,
      supabaseUid: authData.user.id,
      fullName: mysqlUser.full_name || authData.user.user_metadata?.full_name || '',
      email: trimmedEmail,
      role: mysqlUser.role || authData.user.user_metadata?.role || 'Student',
      phone: mysqlUser.phone || null,
      city: mysqlUser.city || '',
      area: mysqlUser.area || '',
      status: mysqlUser.status || 'Active',
      createdAt: mysqlUser.created_at || authData.user.created_at
    };

    const jwtSecret = process.env.JWT_SECRET || 'bookcycle_secret_key_2026';
    const authToken = authData.session?.access_token || jwt.sign(
      {
        id: safeUser.id,
        email: safeUser.email,
        role: safeUser.role || 'Student'
      },
      jwtSecret,
      { expiresIn: '7d' }
    );

    return res.status(200).json({
      success: true,
      message: 'Login successful.',
      token: authToken,
      refreshToken: authData.session?.refresh_token,
      expiresAt: authData.session?.expires_at,
      user: safeUser
    });
  } catch (error) {
    console.error('Login error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Server error during login. Please try again later.'
    });
  }
};

/**
 * Send password recovery email
 * @route POST /api/auth/forgot-password
 */
const forgotPassword = async (req, res) => {
  try {
    const { email } = req.body;
    if (!email || !email.includes('@')) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid email address.'
      });
    }

    const trimmedEmail = email.trim().toLowerCase();
    console.log('[LOGIN_DEBUG] Attempt for email:', trimmedEmail);

    // Supabase Auth sends password recovery email with redirect to BookCycle frontend port 5173
    const { error } = await supabase.auth.resetPasswordForEmail(trimmedEmail, {
      redirectTo: 'http://localhost:5173/stitch/reset-password.html'
    });

    if (error) {
      console.error('Supabase resetPassword error:', error.message);
      return res.status(400).json({
        success: false,
        message: error.message || 'Could not send recovery email. Please try again.'
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Password recovery email sent successfully. Please check your inbox.'
    });
  } catch (err) {
    console.error('forgotPassword server error:', err.message);
    return res.status(500).json({
      success: false,
      message: 'Server error sending password recovery email.'
    });
  }
};

/**
 * Update password using recovery access token
 * @route POST /api/auth/reset-password
 */
const resetPassword = async (req, res) => {
  try {
    const { accessToken, newPassword } = req.body;

    if (!accessToken) {
      return res.status(400).json({
        success: false,
        message: 'Recovery session token is missing or expired. Please request a new recovery link.'
      });
    }

    if (!newPassword || newPassword.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'New password must be at least 6 characters long.'
      });
    }

    // Direct update to Supabase Auth using the user recovery bearer token
    const supabaseUrl = process.env.SUPABASE_URL;
    const supabaseAnonKey = process.env.SUPABASE_ANON_KEY;

    const resp = await fetch(`${supabaseUrl}/auth/v1/user`, {
      method: 'PUT',
      headers: {
        'apikey': supabaseAnonKey,
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ password: newPassword })
    });

    const data = await resp.json().catch(() => ({}));

    if (!resp.ok) {
      console.error('Supabase password update error:', data.message || resp.statusText);
      return res.status(resp.status || 400).json({
        success: false,
        message: data.message || 'Failed to update password. Recovery link may have expired.'
      });
    }

    // Sync newly updated password to MySQL bcrypt hash if user exists
    if (data.email) {
      try {
        const newBcryptHash = await bcrypt.hash(newPassword, 10);
        await pool.query('UPDATE users SET password_hash = ? WHERE email = ?', [newBcryptHash, data.email.toLowerCase()]);
      } catch (dbSyncErr) {
        console.error('MySQL password sync error on reset:', dbSyncErr.message);
      }
    }

    return res.status(200).json({
      success: true,
      message: 'Password updated successfully. You can now log in with your new password.'
    });
  } catch (err) {
    console.error('resetPassword server error:', err.message);
    return res.status(500).json({
      success: false,
      message: 'Server error updating password. Please try again later.'
    });
  }
};

module.exports = {
  registerUser,
  loginUser,
  forgotPassword,
  resetPassword
};
