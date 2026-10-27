const jwt = require('jsonwebtoken');
const supabase = require('../config/supabase');

/**
 * Strictly resolves and cryptographically verifies caller identity
 * from the Bearer token in the Authorization header.
 *
 * Supports both local JWT tokens (signed with JWT_SECRET) and
 * Supabase Auth access tokens (verified via Supabase Auth API).
 *
 * @param {import('express').Request} req
 * @returns {Promise<{ email: string, userId: any, verified: boolean, source: string } | { error: string, statusCode: number }>}
 */
async function resolveCaller(req) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return {
      error: 'Authentication required. Please provide a valid Bearer token in the Authorization header.',
      statusCode: 401
    };
  }

  const token = authHeader.substring(7).trim();
  if (!token) {
    return {
      error: 'Authentication required. Bearer token cannot be empty.',
      statusCode: 401
    };
  }

  // 1. Verify local JWT token
  const jwtSecret = process.env.JWT_SECRET || 'bookcycle_secret_key_2026';
  try {
    const decoded = jwt.verify(token, jwtSecret);
    if (decoded && decoded.email) {
      return {
        email: decoded.email.trim().toLowerCase(),
        userId: decoded.id,
        verified: true,
        source: 'jwt'
      };
    }
  } catch {
    // Not a local JWT or expired; fall through to test Supabase token
  }

  // 2. Verify Supabase Auth session token
  try {
    const { data: { user }, error } = await supabase.auth.getUser(token);
    if (!error && user && user.email) {
      return {
        email: user.email.trim().toLowerCase(),
        userId: user.id,
        verified: true,
        source: 'supabase'
      };
    }
  } catch {
    // Supabase verification error
  }

  // Token was provided but failed cryptographic verification
  return {
    error: 'Invalid or expired authentication token.',
    statusCode: 401
  };
}

module.exports = { resolveCaller };
