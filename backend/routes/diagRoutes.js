const express = require('express');
const dns = require('dns');
const net = require('net');
const fs = require('fs');
const crypto = require('crypto');
const mysql = require('mysql2/promise');

const router = express.Router();

/**
 * Strict allowlist of approved, safe error codes.
 * Any unlisted error or message text is mapped to 'OTHER_ERROR' to prevent data leaks.
 */
const APPROVED_ERROR_CODES = new Set([
  'ETIMEDOUT',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EINVAL',
  'TIMEOUT',
  'INVALID_PORT',
  'ER_ACCESS_DENIED_ERROR',
  'ER_BAD_DB_ERROR',
  'HANDSHAKE_ERROR',
  'PROTOCOL_CONNECTION_LOST',
  'CERT_HAS_EXPIRED',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'ERR_TLS_CERT_ALTNAME_INVALID'
]);

function sanitizeErrorCode(err) {
  if (!err) return null;
  const rawCode = typeof err.code === 'string' ? err.code : '';
  if (APPROVED_ERROR_CODES.has(rawCode)) {
    return rawCode;
  }
  return 'OTHER_ERROR';
}

/**
 * Constant-time comparison to prevent timing side-channel attacks.
 */
function verifySecret(provided, expected) {
  if (
    typeof provided !== 'string' ||
    typeof expected !== 'string' ||
    provided.length === 0 ||
    expected.length === 0
  ) {
    return false;
  }
  const provBuf = Buffer.from(provided);
  const expBuf = Buffer.from(expected);
  if (provBuf.length !== expBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(provBuf, expBuf);
}

router.get('/', async (req, res) => {
  // Enforce no-store on all diagnostic responses, including 404 and 500
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');

  try {
    // Authorization: distinguish missing server key from invalid supplied key with generic codes
    const expectedKey = process.env.BOOKCYCLE_DIAG_KEY;
    const providedKey = req.headers['x-diag-key'];

    if (!expectedKey) {
      return res.status(500).json({ success: false, error: 'DIAG_KEY_NOT_CONFIGURED' });
    }

    if (!providedKey || !verifySecret(providedKey, expectedKey)) {
      return res.status(403).json({ success: false, error: 'INVALID_DIAG_KEY' });
    }

    // Stage 0: Configuration inspection
    // Tests DB_HOST and DB_PORT exactly as configured; reports formatting issues without mutating values
    const rawHost = process.env.DB_HOST !== undefined ? String(process.env.DB_HOST) : '';
    const rawPort = process.env.DB_PORT !== undefined ? String(process.env.DB_PORT) : '';

    const isLocal =
      !rawHost ||
      rawHost === 'localhost' ||
      rawHost === '127.0.0.1';
    const useSSL = process.env.DB_SSL ? process.env.DB_SSL === 'true' : !isLocal;

    const defaultPort = useSSL ? 4000 : 3306;
    const hasPortEnv = rawPort.length > 0;
    const effectivePort = hasPortEnv ? Number(rawPort) : defaultPort;
    const isPortOmitted = !hasPortEnv;

    const isPortValid = typeof effectivePort === 'number' &&
      !isNaN(effectivePort) &&
      Number.isInteger(effectivePort) &&
      effectivePort >= 1 &&
      effectivePort <= 65535;

    const hasCustomCa = Boolean(
      process.env.TIDB_CA_CERT ||
      (process.env.TIDB_CA_PATH && fs.existsSync(process.env.TIDB_CA_PATH))
    );

    const configFlags = {
      hasHost: rawHost.length > 0,
      hostHasWhitespace: /\s/.test(rawHost),
      hostHasScheme: /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(rawHost),
      hostHasPortSuffix: /:\d+$/.test(rawHost),
      hostHasPathOrSlash: /[/\\?#]/.test(rawHost),
      hasPortEnv: hasPortEnv,
      isPortOmitted: isPortOmitted,
      usingDefaultPort: isPortOmitted,
      portValid: isPortValid,
      hasUser: Boolean(process.env.DB_USER && String(process.env.DB_USER).length > 0),
      hasPassword: Boolean(process.env.DB_PASSWORD && String(process.env.DB_PASSWORD).length > 0),
      hasDatabase: Boolean(process.env.DB_NAME && String(process.env.DB_NAME).length > 0),
      sslEnabled: useSSL,
      hasCustomCa: hasCustomCa
    };

    // Stage 1: DNS Resolution Test
    const dnsResult = {
      attempted: false,
      success: false,
      latencyMs: null,
      recordCount: 0,
      hasIPv4: false,
      hasIPv6: false,
      errorCode: null
    };

    let resolvedRecords = [];

    if (configFlags.hasHost) {
      dnsResult.attempted = true;
      const startDns = Date.now();
      try {
        const records = await dns.promises.lookup(rawHost, { all: true });
        dnsResult.latencyMs = Date.now() - startDns;
        dnsResult.success = Array.isArray(records) && records.length > 0;
        dnsResult.recordCount = Array.isArray(records) ? records.length : 0;
        dnsResult.hasIPv4 = Array.isArray(records) && records.some((r) => r.family === 4);
        dnsResult.hasIPv6 = Array.isArray(records) && records.some((r) => r.family === 6);
        if (dnsResult.success) {
          resolvedRecords = records;
        }
      } catch (err) {
        dnsResult.latencyMs = Date.now() - startDns;
        dnsResult.errorCode = sanitizeErrorCode(err);
      }
    }

    // Stage 2: Transport TCP Socket Test
    // Tests resolved IP addresses sequentially, capped to ~3 seconds total budget
    const tcpResult = {
      attempted: false,
      success: false,
      latencyMs: null,
      errorCode: null
    };

    const usableCandidates = [
      ...resolvedRecords.filter((r) => r && r.family === 4 && typeof r.address === 'string' && r.address.trim().length > 0),
      ...resolvedRecords.filter((r) => r && r.family === 6 && typeof r.address === 'string' && r.address.trim().length > 0)
    ];

    if (dnsResult.success && usableCandidates.length > 0) {
      if (!configFlags.portValid) {
        tcpResult.attempted = false;
        tcpResult.errorCode = 'INVALID_PORT';
      } else {
        tcpResult.attempted = true;
        const startTcp = Date.now();
        const TOTAL_TCP_BUDGET_MS = 8000;
        const PER_CANDIDATE_TIMEOUT_MS = 4000;

        for (const candidate of usableCandidates) {
          const remainingTimeout = TOTAL_TCP_BUDGET_MS - (Date.now() - startTcp);
          if (remainingTimeout <= 0) {
            if (!tcpResult.errorCode) {
              tcpResult.errorCode = 'ETIMEDOUT';
            }
            break;
          }

          let candidateSuccess = false;
          let candidateError = null;
          let failureCode = null;

          await new Promise((resolve) => {
            let settled = false;
            const socket = new net.Socket();

            const finish = (code, success = false) => {
              if (settled) return;
              settled = true;
              candidateSuccess = success;
              candidateError = code;
              socket.removeAllListeners();
              socket.destroy();
              resolve();
            };

            socket.setTimeout(Math.min(remainingTimeout, PER_CANDIDATE_TIMEOUT_MS));
            socket.once('connect', () => finish(null, true));
            socket.once('timeout', () => {
              failureCode = 'ETIMEDOUT';
              finish('ETIMEDOUT', false);
            });
            socket.once('error', (err) => {
              failureCode = sanitizeErrorCode(err);
              finish(failureCode, false);
            });
            socket.once('close', () => {
              finish(failureCode || 'ECONNRESET', false);
            });

            try {
              socket.connect({
                host: candidate.address,
                port: effectivePort,
                family: candidate.family
              });
            } catch (err) {
              finish(sanitizeErrorCode(err), false);
            }
          });

          if (candidateSuccess) {
            tcpResult.success = true;
            tcpResult.errorCode = null;
            tcpResult.latencyMs = Date.now() - startTcp;
            break;
          } else {
            if (candidateError) {
              tcpResult.errorCode = candidateError;
            }
            tcpResult.latencyMs = Date.now() - startTcp;
          }
        }

        if (!tcpResult.success && !tcpResult.errorCode) {
          tcpResult.errorCode = 'ETIMEDOUT';
        }
      }
    } else if (dnsResult.success && usableCandidates.length === 0) {
      tcpResult.attempted = false;
      tcpResult.errorCode = 'ENOTFOUND';
    }

    // Stage 3: TLS and MySQL Handshake Test
    // Uses DB_HOST for TLS SNI/SAN certificate validation
    const dbResult = {
      attempted: false,
      success: false,
      latencyMs: null,
      errorCode: null
    };

    if (tcpResult.success) {
      dbResult.attempted = true;
      const startDb = Date.now();
      let connection = null;

      try {
        const connConfig = {
          host: process.env.DB_HOST || 'localhost',
          user: process.env.DB_USER || 'root',
          password: process.env.DB_PASSWORD,
          database: process.env.DB_NAME || 'bookcycle',
          port: effectivePort,
          connectTimeout: 3000
        };

        if (useSSL) {
          const sslConfig = {
            minVersion: 'TLSv1.2',
            rejectUnauthorized: true
          };
          if (process.env.TIDB_CA_CERT) {
            sslConfig.ca = process.env.TIDB_CA_CERT;
          } else if (process.env.TIDB_CA_PATH && fs.existsSync(process.env.TIDB_CA_PATH)) {
            sslConfig.ca = fs.readFileSync(process.env.TIDB_CA_PATH, 'utf8');
          }
          connConfig.ssl = sslConfig;
        }

        connection = await mysql.createConnection(connConfig);
        await connection.query({ sql: 'SELECT 1', timeout: 3000 });
        dbResult.latencyMs = Date.now() - startDb;
        dbResult.success = true;
      } catch (err) {
        dbResult.latencyMs = Date.now() - startDb;
        dbResult.errorCode = sanitizeErrorCode(err);
      } finally {
        if (connection) {
          try {
            connection.destroy();
          } catch {
            // Intentionally suppress cleanup errors on destroy
          }
          connection = null;
        }
      }
    }

    return res.status(200).json({
      success: true,
      timestamp: new Date().toISOString(),
      config: configFlags,
      dns: dnsResult,
      tcp: tcpResult,
      database: dbResult
    });
  } catch (fatalErr) {
    return res.status(500).json({
      success: false,
      errorCode: sanitizeErrorCode(fatalErr)
    });
  }
});

module.exports = router;
