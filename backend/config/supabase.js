const { createClient } = require('@supabase/supabase-js');
const dotenv = require('dotenv');
const path = require('path');

// Load environment variables from backend/.env if present
dotenv.config({ path: path.resolve(__dirname, '../.env') });

let clientInstance = null;
let serviceClientInstance = null;

/**
 * Lazy factory for privileged server-side service-role client.
 * Strictly server-side; NEVER sent to frontend.
 * Falls back to base client if SUPABASE_SERVICE_ROLE_KEY is not defined.
 */
function normalizeEnvValue(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let trimmed = raw.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function getServiceClient() {
  if (serviceClientInstance) {
    return serviceClientInstance;
  }
  const supabaseUrl = normalizeSupabaseUrl(process.env.SUPABASE_URL);
  const serviceKey = normalizeEnvValue(process.env.SUPABASE_SERVICE_ROLE_KEY) || null;

  if (supabaseUrl && serviceKey) {
    serviceClientInstance = createClient(supabaseUrl, serviceKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false
      }
    });
    return serviceClientInstance;
  }
  return null;
}

/**
 * Normalizes a Supabase project URL by stripping accidental suffixes
 * such as /rest/v1, /auth/v1, or trailing slashes copied from Supabase dashboard.
 *
 * @param {string} [rawUrl]
 * @returns {string}
 */
function normalizeSupabaseUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  let trimmed = normalizeEnvValue(rawUrl).replace(/\/+$/, '');
  trimmed = trimmed.replace(/\/(rest|auth)\/v1$/i, '');
  trimmed = trimmed.replace(/\/v1$/i, '');
  trimmed = trimmed.replace(/\/rest$/i, '');
  trimmed = trimmed.replace(/\/auth$/i, '');
  return trimmed.replace(/\/+$/, '');
}

/**
 * Lazy factory for Supabase client.
 * Returns initialized Supabase client if credentials are provided,
 * or null if credentials are not configured.
 */
function getClient() {
  if (clientInstance) {
    return clientInstance;
  }

  const supabaseUrl = normalizeSupabaseUrl(process.env.SUPABASE_URL);
  const supabaseAnonKey = normalizeEnvValue(process.env.SUPABASE_ANON_KEY) || null;

  if (supabaseUrl && supabaseAnonKey) {
    clientInstance = createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false
      }
    });
    return clientInstance;
  }

  return null;
}

/**
 * Resilient Supabase client proxy.
 * Avoids process.exit(1) on module import so serverless boot and health checks succeed.
 * If credentials are missing when an authentication operation is executed,
 * it fails closed with an explicit configuration error rather than bypassing auth.
 */
const supabase = new Proxy({}, {
  get(_target, prop) {
    if (prop === 'normalizeSupabaseUrl') {
      return normalizeSupabaseUrl;
    }
    if (prop === 'getServiceClient') {
      return getServiceClient;
    }
    const client = getClient();
    if (client) {
      return client[prop];
    }

    if (prop === 'auth') {
      return {
        signUp: async () => ({
          data: null,
          error: new Error('Supabase authentication unavailable: SUPABASE_URL or SUPABASE_ANON_KEY is not configured.')
        }),
        signInWithPassword: async () => ({
          data: null,
          error: new Error('Supabase authentication unavailable: SUPABASE_URL or SUPABASE_ANON_KEY is not configured.')
        }),
        getUser: async () => ({
          data: { user: null },
          error: new Error('Supabase authentication unavailable: SUPABASE_URL or SUPABASE_ANON_KEY is not configured.')
        }),
        resetPasswordForEmail: async () => ({
          data: null,
          error: new Error('Supabase authentication unavailable: SUPABASE_URL or SUPABASE_ANON_KEY is not configured.')
        })
      };
    }

    throw new Error(`Supabase client operation "${String(prop)}" failed: SUPABASE_URL or SUPABASE_ANON_KEY is not configured.`);
  }
});

module.exports = supabase;
