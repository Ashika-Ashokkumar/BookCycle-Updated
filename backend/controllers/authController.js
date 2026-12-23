const { createClient } = require('@supabase/supabase-js');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const baseSupabase = require('../config/supabase');
const { pool } = require('../config/db');

function isMysqlFallbackConfigured() {
  return Boolean(process.env.DB_HOST && process.env.DB_HOST.trim());
}

/**
 * Determines whether an error from Supabase indicates that the Supabase service
 * is unconfigured or network-unreachable (as opposed to an auth rejection such as
 * invalid credentials or email_not_confirmed).
 *
 * @param {any} err
 * @returns {boolean}
 */
function isSupabaseUnavailable(err) {
  if (!err) return false;
  const msg = String(err.message || err).toLowerCase();
  const code = String(err.code || err.cause?.code || '').toLowerCase();
  return (
    err.status === 0 ||
    msg.includes('supabase authentication unavailable') ||
    msg.includes('not configured') ||
    msg.includes('fetch failed') ||
    msg.includes('enotfound') ||
    msg.includes('econnrefused') ||
    msg.includes('etimedout') ||
    code === 'enotfound' ||
    code === 'econnrefused' ||
    code === 'etimedout'
  );
}

/**
 * Returns a user-scoped Supabase client when an access token is available,
 * allowing PostgreSQL Row Level Security (RLS) to evaluate auth.uid() naturally.
 * Falls back to the singleton base client for unauthenticated operations.
 *
 * @param {string} [token] - Supabase access token (JWT)
 * @returns {import('@supabase/supabase-js').SupabaseClient}
 */
function getScopedClient(token) {
  const normalize = baseSupabase.normalizeSupabaseUrl;
  const supabaseUrl = normalize ? normalize(process.env.SUPABASE_URL) : (process.env.SUPABASE_URL || '').trim();
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY ? process.env.SUPABASE_ANON_KEY.trim() : null;

  if (token && supabaseUrl && supabaseAnonKey) {
    return createClient(supabaseUrl, supabaseAnonKey, {
      global: {
        headers: {
          Authorization: `Bearer ${token}`
        }
      },
      auth: {
        autoRefreshToken: false,
        persistSession: false
      }
    });
  }

  return baseSupabase;
}

/**
 * Register a new regular user
 * Auth: Supabase Auth (handles password hashing, credential security & email uniqueness)
 * Profile: Supabase PostgreSQL public.users table (linked via supabase_uid)
 * @route POST /api/auth/register
 */
const registerUser = async (req, res) => {
  try {
    const { fullName, email, password, role, phone, city, area } = req.body || {};

    // Validate required fields
    if (!fullName || !email || !password || !role || !city || !area) {
      return res.status(400).json({
        success: false,
        message: 'Please provide all required fields: fullName, email, password, role, city, and area.'
      });
    }

    const trimmedEmail = email.trim().toLowerCase();

    // Check if user already exists in Supabase public.users (if Supabase is reachable)
    let supabaseReachable = true;
    try {
      const { data: existingUser, error: existingErr } = await baseSupabase
        .from('users')
        .select('id')
        .eq('email', trimmedEmail)
        .maybeSingle();

      if (existingErr && isSupabaseUnavailable(existingErr)) {
        supabaseReachable = false;
      } else if (existingUser) {
        return res.status(409).json({
          success: false,
          message: 'An account with this email already exists. Please log in instead.'
        });
      }
    } catch (lookupErr) {
      if (isSupabaseUnavailable(lookupErr)) {
        supabaseReachable = false;
      } else {
        throw lookupErr;
      }
    }

    // Step 1: Create user in Supabase Auth with metadata for the DB trigger
    let authData = null;
    let authError = null;
    if (supabaseReachable) {
      const signUpRes = await baseSupabase.auth.signUp({
        email: trimmedEmail,
        password,
        options: {
          data: {
            full_name: fullName.trim(),
            role: role.trim(),
            phone: phone ? phone.trim() : null,
            city: city.trim(),
            area: area.trim()
          }
        }
      });
      authData = signUpRes.data;
      authError = signUpRes.error;
    }

    // Fallback to MySQL if Supabase is unconfigured or network-unreachable
    if (!supabaseReachable || (authError && isSupabaseUnavailable(authError))) {
      if (!isMysqlFallbackConfigured()) {
        return res.status(503).json({
          success: false,
          message: 'Authentication service is temporarily unavailable. Please try again later.'
        });
      }

      const [existingRows] = await pool.query(
        'SELECT id FROM users WHERE email = ? LIMIT 1',
        [trimmedEmail]
      );
      if (existingRows.length > 0) {
        return res.status(409).json({
          success: false,
          message: 'An account with this email already exists. Please log in instead.'
        });
      }

      const passwordHash = await bcrypt.hash(password, 10);
      const [insertResult] = await pool.query(
        `INSERT INTO users (full_name, email, password_hash, role, phone, city, area, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'Active')`,
        [
          fullName.trim(),
          trimmedEmail,
          passwordHash,
          role.trim(),
          phone ? phone.trim() : null,
          city.trim(),
          area.trim()
        ]
      );

      return res.status(201).json({
        success: true,
        message: 'User registered successfully.',
        user: {
          id: insertResult.insertId,
          supabaseUid: null,
          fullName: fullName.trim(),
          email: trimmedEmail,
          role: role.trim(),
          phone: phone ? phone.trim() : null,
          city: city.trim(),
          area: area.trim(),
          status: 'Active'
        }
      });
    }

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

    // Supabase returns an empty identities array if the user already exists in Auth
    if (authData.user && Array.isArray(authData.user.identities) && authData.user.identities.length === 0) {
      return res.status(409).json({
        success: false,
        message: 'An account with this email is already registered in authentication. Please log in with your existing password.'
      });
    }

    const supabaseUserId = authData.user?.id;

    // Step 2: Retrieve public.users profile created by the database trigger
    const client = authData.session?.access_token
      ? getScopedClient(authData.session.access_token)
      : baseSupabase;

    let { data: profile } = await client
      .from('users')
      .select('id, full_name, email, role, phone, city, area, status, supabase_uid, created_at')
      .eq('email', trimmedEmail)
      .maybeSingle();

    // Fallback: If DB trigger did not execute and a session is present, insert profile under RLS
    if (!profile && authData.session?.access_token) {
      const { data: insertedProfile, error: insertErr } = await client
        .from('users')
        .insert({
          supabase_uid: supabaseUserId,
          email: trimmedEmail,
          full_name: fullName.trim(),
          role: role.trim(),
          phone: phone ? phone.trim() : null,
          city: city.trim(),
          area: area.trim(),
          status: 'Active'
        })
        .select('id, full_name, email, role, phone, city, area, status, supabase_uid, created_at')
        .single();

      if (!insertErr && insertedProfile) {
        profile = insertedProfile;
      }
    }

    // Construct safe user object without exposing internal credentials
    const safeUser = {
      id: profile ? profile.id : (supabaseUserId || 'USR-' + Date.now()),
      supabaseUid: supabaseUserId || (profile ? profile.supabase_uid : null),
      fullName: (profile && profile.full_name) || fullName.trim(),
      email: (profile && profile.email) || trimmedEmail,
      role: (profile && profile.role) || role.trim(),
      phone: (profile && profile.phone !== undefined) ? profile.phone : (phone ? phone.trim() : null),
      city: (profile && profile.city) || city.trim(),
      area: (profile && profile.area) || area.trim(),
      status: (profile && profile.status) || 'Active'
    };

    return res.status(201).json({
      success: true,
      message: 'User registered successfully.',
      user: safeUser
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
 * Auth: Supabase Auth (validates credentials, returns session tokens)
 * Profile: Supabase PostgreSQL public.users table (fetches extended profile)
 * @route POST /api/auth/login
 */
const loginUser = async (req, res) => {
  try {
    const { email, password } = req.body || {};

    // Validate required credentials
    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: 'Please provide both email and password.'
      });
    }

    const trimmedEmail = email.trim().toLowerCase();

    // Step 1: Authenticate with Supabase Auth
    const { data: authData, error: authError } = await baseSupabase.auth.signInWithPassword({
      email: trimmedEmail,
      password
    });

    if (authError) {
      const errorMsg = (authError.message || '').toLowerCase();
      const errorCode = (authError.code || '').toLowerCase();

      // Clear guidance if email is not yet confirmed in Supabase Auth
      if (errorCode === 'email_not_confirmed' || errorMsg.includes('email not confirmed') || errorMsg.includes('not confirmed')) {
        return res.status(401).json({
          success: false,
          message: 'Email not confirmed. Please check your inbox or confirm your email in the Supabase dashboard.'
        });
      }

      const supabaseUnavailable = isSupabaseUnavailable(authError);

      // Fall back to MySQL + bcrypt when Supabase is unavailable or when credentials
      // belong to a local MySQL user (e.g. legacy accounts or locally updated passwords)
      if (isMysqlFallbackConfigured()) {
        try {
          const [rows] = await pool.query(
            `SELECT id, full_name, email, password_hash, role, phone, city, area, status, created_at, supabase_uid
             FROM users
             WHERE email = ?
             LIMIT 1`,
            [trimmedEmail]
          );

          const dbUser = rows[0];
          if (dbUser && dbUser.password_hash && dbUser.password_hash !== 'supabase_managed') {
            const isMatch = await bcrypt.compare(password, dbUser.password_hash);
            if (isMatch) {
              const dbStatus = (dbUser.status || 'Active').toLowerCase();
              if (dbStatus === 'blocked' || dbStatus === 'suspended') {
                return res.status(403).json({
                  success: false,
                  message: `Account is ${dbUser.status}. Access denied. Please contact administration.`
                });
              }

              const safeUser = {
                id: dbUser.id,
                supabaseUid: dbUser.supabase_uid || null,
                fullName: dbUser.full_name || '',
                email: dbUser.email,
                role: dbUser.role || 'Student',
                phone: dbUser.phone !== undefined ? dbUser.phone : null,
                city: dbUser.city || '',
                area: dbUser.area || '',
                status: dbUser.status || 'Active',
                createdAt: dbUser.created_at
              };

              const jwtSecret = process.env.JWT_SECRET || 'bookcycle_secret_key_2026';
              const authToken = jwt.sign(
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
                user: safeUser
              });
            }
          }
        } catch (mysqlErr) {
          console.error('MySQL fallback login error:', mysqlErr.message);
          if (supabaseUnavailable) {
            return res.status(503).json({
              success: false,
              message: 'Authentication service is temporarily unavailable. Please try again later.'
            });
          }
        }
      } else if (supabaseUnavailable) {
        return res.status(503).json({
          success: false,
          message: 'Authentication service is temporarily unavailable. Please try again later.'
        });
      }

      console.error('Supabase Auth login error:', authError.message, '(code:', authError.code, 'status:', authError.status, ')');
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password. Please verify your credentials.'
      });
    }

    // Step 2: Fetch user profile from Supabase public.users using user-scoped client
    const client = authData.session?.access_token
      ? getScopedClient(authData.session.access_token)
      : baseSupabase;

    let { data: profile } = await client
      .from('users')
      .select('id, full_name, email, role, phone, city, area, status, created_at, supabase_uid')
      .eq('supabase_uid', authData.user.id)
      .maybeSingle();

    if (!profile) {
      // Look up by email if supabase_uid was not previously linked
      const { data: profileByEmail } = await client
        .from('users')
        .select('id, full_name, email, role, phone, city, area, status, created_at, supabase_uid')
        .eq('email', trimmedEmail)
        .maybeSingle();

      profile = profileByEmail;

      // Link supabase_uid if profile was located by email
      if (profile && !profile.supabase_uid && authData.session?.access_token) {
        await client
          .from('users')
          .update({ supabase_uid: authData.user.id })
          .eq('id', profile.id);
        profile.supabase_uid = authData.user.id;
      }
    }

    // If profile is missing entirely, synchronize from Auth metadata
    if (!profile && authData.session?.access_token) {
      const meta = authData.user?.user_metadata || {};
      const { data: createdProfile, error: createErr } = await client
        .from('users')
        .insert({
          supabase_uid: authData.user.id,
          email: trimmedEmail,
          full_name: meta.full_name || trimmedEmail.split('@')[0],
          role: meta.role || 'Student',
          phone: meta.phone || null,
          city: meta.city || 'Madurai',
          area: meta.area || 'General',
          status: 'Active'
        })
        .select('id, full_name, email, role, phone, city, area, status, created_at, supabase_uid')
        .single();

      if (!createErr && createdProfile) {
        profile = createdProfile;
      }
    }

    // Reject blocked or suspended accounts
    if (profile) {
      const userStatus = (profile.status || 'Active').toLowerCase();
      if (userStatus === 'blocked' || userStatus === 'suspended') {
        return res.status(403).json({
          success: false,
          message: `Account is ${profile.status}. Access denied. Please contact administration.`
        });
      }
    }

    // Build safe user response object
    const safeUser = {
      id: profile ? profile.id : authData.user.id,
      supabaseUid: authData.user.id,
      fullName: (profile && profile.full_name) || authData.user.user_metadata?.full_name || '',
      email: trimmedEmail,
      role: (profile && profile.role) || authData.user.user_metadata?.role || 'Student',
      phone: (profile && profile.phone !== undefined) ? profile.phone : null,
      city: (profile && profile.city) || authData.user.user_metadata?.city || '',
      area: (profile && profile.area) || authData.user.user_metadata?.area || '',
      status: (profile && profile.status) || 'Active',
      createdAt: (profile && profile.created_at) || authData.user.created_at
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

    // Supabase Auth sends password recovery email with redirect
    const frontendUrl = process.env.APP_URL || process.env.FRONTEND_URL || 'https://book-cycle-chi.vercel.app';
    const redirectTo = `${frontendUrl}/stitch/reset-password.html`;

    const { error } = await baseSupabase.auth.resetPasswordForEmail(trimmedEmail, {
      redirectTo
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
 * Updates Supabase Auth directly; does not store or update passwords in public.users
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
    const normalize = baseSupabase.normalizeSupabaseUrl;
    const supabaseUrl = normalize ? normalize(process.env.SUPABASE_URL) : (process.env.SUPABASE_URL || '').trim();
    const supabaseAnonKey = process.env.SUPABASE_ANON_KEY ? process.env.SUPABASE_ANON_KEY.trim() : null;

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
