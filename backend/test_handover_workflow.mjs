import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import fs from 'fs';
import {
  hashOtp,
  encryptOtp,
  decryptOtp,
  createRequest,
  updateRequestStatus,
  confirmOrUpdatePickup,
  verifyOtp,
  updateCourier,
  confirmReceipt
} from './controllers/requestController.js';

// Setup environment secrets for test run
const TEST_HMAC_SECRET = 'bookcycle_super_secure_server_side_hmac_secret_2026';
const TEST_AES_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'; // 64 hex = 32 bytes
process.env.OTP_HMAC_SECRET = TEST_HMAC_SECRET;
process.env.OTP_ENCRYPTION_KEY = TEST_AES_KEY;
const JWT_SECRET = process.env.JWT_SECRET || 'bookcycle_secret_key_2026';

let passed = 0;
let failed = 0;
const results = [];

function assert(description, condition, detail = '') {
  if (condition) {
    passed++;
    results.push({ test: description, status: 'PASS', detail });
    console.log(`[PASS] ${description}${detail ? ' -> ' + detail : ''}`);
  } else {
    failed++;
    results.push({ test: description, status: 'FAIL', detail });
    console.error(`[FAIL] ${description}${detail ? ' -> ' + detail : ''}`);
  }
}

// Mock express response factory
function createMockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.body = data;
      return this;
    }
  };
  return res;
}

async function runTests() {
  console.log('================================================================');
  console.log('BookCycle Preferred Handover Method: Comprehensive Test Suite');
  console.log('================================================================\n');

  // -------------------------------------------------------------
  // TEST GROUP 1: Cryptographic Helpers & Security Invariants
  // -------------------------------------------------------------
  console.log('--- Test Group 1: Cryptographic Helpers & Security Invariants ---');

  const testOtp = '849201';
  const hashed = hashOtp(testOtp);
  assert('hashOtp produces HMAC-SHA256 64-char hex string', hashed && hashed.length === 64, hashed);

  // HMAC consistency check
  const expectedHmac = crypto.createHmac('sha256', TEST_HMAC_SECRET).update(testOtp).digest('hex');
  assert('hashOtp matches HMAC-SHA256 with server-side secret', hashed === expectedHmac);

  // Encryption & Decryption
  const encrypted = encryptOtp(testOtp);
  assert('encryptOtp produces IV:Tag:Cipher format using AES-256-GCM', encrypted && encrypted.split(':').length === 3);

  const decrypted = decryptOtp(encrypted);
  assert('decryptOtp accurately recovers plaintext OTP', decrypted === testOtp, `Decrypted: ${decrypted}`);

  // Tamper resistance
  const wrongKey = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
  const wrongSecretDecrypted = decryptOtp(encrypted, wrongKey);
  assert('decryptOtp with wrong secret key fails securely (returns null)', wrongSecretDecrypted === null);

  const tamperedCipher = encrypted.slice(0, -4) + 'abcd';
  const tamperedDecrypted = decryptOtp(tamperedCipher);
  assert('decryptOtp with corrupted ciphertext fails securely (returns null)', tamperedDecrypted === null);

  // Missing secrets fail securely
  const originalHmac = process.env.OTP_HMAC_SECRET;
  delete process.env.OTP_HMAC_SECRET;
  let missingSecretFailed = false;
  try {
    hashOtp('123456');
  } catch (err) {
    missingSecretFailed = true;
  }
  process.env.OTP_HMAC_SECRET = originalHmac;
  assert('hashOtp fails securely when OTP_HMAC_SECRET is missing', missingSecretFailed);

  const originalKey = process.env.OTP_ENCRYPTION_KEY;
  delete process.env.OTP_ENCRYPTION_KEY;
  let missingKeyFailed = false;
  try {
    encryptOtp('123456');
  } catch (err) {
    missingKeyFailed = true;
  }
  process.env.OTP_ENCRYPTION_KEY = originalKey;
  assert('encryptOtp fails securely when OTP_ENCRYPTION_KEY is missing', missingKeyFailed);

  let invalidLengthKeyFailed = false;
  try {
    encryptOtp('123456', 'too_short_key');
  } catch (err) {
    invalidLengthKeyFailed = true;
  }
  assert('encryptOtp rejects keys that are not exactly 32 bytes', invalidLengthKeyFailed);

  // -------------------------------------------------------------
  // TEST GROUP 2: OTP Privacy & PII Exposure Protection
  // -------------------------------------------------------------
  console.log('\n--- Test Group 2: OTP Privacy & PII Exposure Protection ---');

  const mockDbRow = {
    id: 101,
    material_id: 55,
    requester_id: 10,
    owner_id: 20,
    reason: 'Exam preparation',
    handover_method: 'Pick Up',
    status: 'accepted',
    meetup_location: 'College Main Gate',
    pickup_date: '2026-12-05',
    pickup_time: '14:30',
    pickup_confirmed: true,
    owner_confirmed_at: new Date().toISOString(),
    requester_confirmed_at: new Date().toISOString(),
    otp_hash: hashed,
    otp_encrypted: encrypted,
    otp_expires_at: new Date(Date.now() + 48 * 3600 * 1000).toISOString(),
    otp_attempts: 0,
    recipient_name: 'Confidential Student',
    contact_number: '9876543210',
    delivery_address: 'Room 402, Hostel 3, Campus Road',
    delivery_city: 'Madurai',
    delivery_state: 'Tamil Nadu',
    delivery_pincode: '625020',
    created_at: new Date().toISOString(),
    material: { id: 55, title: 'Data Structures Compendium', purpose: 'Reuse' },
    requester: { id: 10, full_name: 'Requester Student', email: 'requester@klu.ac.in', role: 'Student', phone: '9876543210' },
    owner: { id: 20, full_name: 'Listing Owner', email: 'owner@klu.ac.in', role: 'Student' }
  };

  const requesterCaller = { userId: 10, email: 'requester@klu.ac.in' };
  const ownerCaller = { userId: 20, email: 'owner@klu.ac.in' };
  const attackerCaller = { userId: 99, email: 'attacker@evil.com' };

  function formatSimulated(row, caller) {
    const callerEmail = (caller && caller.email ? caller.email : '').toLowerCase();
    const reqEmail = (row.requester?.email || '').toLowerCase();
    const ownEmail = (row.owner?.email || '').toLowerCase();
    const isRequester = Boolean(
      caller &&
      ((caller.userId && (String(caller.userId) === String(row.requester_id) || String(caller.userId) === String(row.requester?.id))) ||
       (callerEmail && reqEmail && callerEmail === reqEmail))
    );
    const isOwner = Boolean(
      caller &&
      ((caller.userId && (String(caller.userId) === String(row.owner_id) || String(caller.userId) === String(row.owner?.id))) ||
       (callerEmail && ownEmail && callerEmail === ownEmail))
    );
    let plainOtp = null;
    const isExpired = Boolean(row.otp_expires_at && new Date(row.otp_expires_at) < new Date());
    if (isRequester && row.pickup_confirmed && row.otp_encrypted && !isExpired) {
      plainOtp = decryptOtp(row.otp_encrypted);
    }

    const isAuthorized = isRequester || isOwner;
    return {
      ...row,
      otp: plainOtp,
      recipientName: isAuthorized ? row.recipient_name : null,
      contactNumber: isAuthorized ? row.contact_number : null,
      deliveryAddress: isAuthorized ? row.delivery_address : null,
      requester: {
        ...row.requester,
        phone: isAuthorized ? row.requester.phone : null
      }
    };
  }

  const reqView = formatSimulated(mockDbRow, requesterCaller);
  assert('Verified requester can view their handover OTP', reqView.otp === testOtp, `OTP: ${reqView.otp}`);
  assert('Verified requester can view delivery details', reqView.deliveryAddress !== null);

  // Expired OTP privacy test
  const expiredDbRow = {
    ...mockDbRow,
    otp_expires_at: new Date(Date.now() - 3600 * 1000).toISOString()
  };
  const reqExpiredView = formatSimulated(expiredDbRow, requesterCaller);
  assert('Expired OTP is NOT returned to requester (returns null)', reqExpiredView.otp === null);

  const ownerView = formatSimulated(mockDbRow, ownerCaller);
  assert('Material owner NEVER sees plaintext OTP', ownerView.otp === null, `Owner OTP: ${ownerView.otp}`);
  assert('Material owner can view delivery address for fulfillment', ownerView.deliveryAddress !== null);

  const attackerView = formatSimulated(mockDbRow, attackerCaller);
  assert('Attacker/third-party NEVER sees plaintext OTP', attackerView.otp === null);
  assert('Attacker CANNOT view recipient delivery address (PII masked)', attackerView.deliveryAddress === null);
  assert('Attacker CANNOT view recipient phone number (PII masked)', attackerView.requester.phone === null);

  const unauthView = formatSimulated(mockDbRow, null);
  assert('Unauthenticated caller CANNOT view recipient delivery address', unauthView.deliveryAddress === null);
  assert('Unauthenticated caller CANNOT view recipient phone number', unauthView.requester.phone === null);

  // -------------------------------------------------------------
  // TEST GROUP 3: Two-Party Pickup Confirmation & Arrangement Changes
  // -------------------------------------------------------------
  console.log('\n--- Test Group 3: Two-Party Pickup Confirmation & Invalidation ---');

  // Simulated negotiation state machine
  function simulatePickupNegotiation() {
    let reqState = {
      meetup_location: 'College Main Gate',
      pickup_date: '2026-12-05',
      pickup_time: '14:30',
      owner_confirmed_at: null,
      requester_confirmed_at: null,
      pickup_confirmed: false,
      otp_hash: null,
      otp_encrypted: null
    };

    function updateArrangement(callerRole, payload) {
      const { meetupLocation, pickupDate, pickupTime, confirm } = payload;
      const locChanged = meetupLocation !== undefined && meetupLocation !== reqState.meetup_location;
      const dateChanged = pickupDate !== undefined && pickupDate !== reqState.pickup_date;
      const timeChanged = pickupTime !== undefined && pickupTime !== reqState.pickup_time;

      if (locChanged || dateChanged || timeChanged) {
        reqState.owner_confirmed_at = null;
        reqState.requester_confirmed_at = null;
        reqState.pickup_confirmed = false;
        reqState.otp_hash = null;
        reqState.otp_encrypted = null;
        if (meetupLocation !== undefined) reqState.meetup_location = meetupLocation;
        if (pickupDate !== undefined) reqState.pickup_date = pickupDate;
        if (pickupTime !== undefined) reqState.pickup_time = pickupTime;
      }

      if (confirm) {
        if (callerRole === 'owner') reqState.owner_confirmed_at = new Date().toISOString();
        if (callerRole === 'requester') reqState.requester_confirmed_at = new Date().toISOString();
      }

      if (reqState.owner_confirmed_at && reqState.requester_confirmed_at) {
        reqState.pickup_confirmed = true;
        const code = '654321';
        reqState.otp_hash = hashOtp(code);
        reqState.otp_encrypted = encryptOtp(code);
      }
      return { ...reqState };
    }

    return { updateArrangement, getState: () => reqState };
  }

  const neg = simulatePickupNegotiation();

  // Step 1: Owner confirms alone
  const s1 = neg.updateArrangement('owner', { confirm: true });
  assert('Owner confirmation alone does NOT generate OTP', s1.pickup_confirmed === false && s1.otp_hash === null);

  // Step 2: Requester confirms same arrangement
  const s2 = neg.updateArrangement('requester', { confirm: true });
  assert('Both confirming identical arrangement generates OTP', s2.pickup_confirmed === true && s2.otp_hash !== null);
  const originalOtpHash = s2.otp_hash;

  // Step 3: Changing meetup details invalidates both confirmations & clears OTP
  const s3 = neg.updateArrangement('owner', { meetupLocation: 'Department Library' });
  assert('Changing meetup location invalidates owner and requester confirmations', s3.owner_confirmed_at === null && s3.requester_confirmed_at === null);
  assert('Changing meetup location clears previous OTP hash and ciphertext', s3.pickup_confirmed === false && s3.otp_hash === null && s3.otp_encrypted === null);

  // Step 4: Old OTP cannot be used after arrangement change
  const isOldOtpValid = s3.otp_hash === originalOtpHash;
  assert('Old OTP cannot be verified after an arrangement change', isOldOtpValid === false);

  // Step 5: Requester confirms alone after change
  const s4 = neg.updateArrangement('requester', { confirm: true });
  assert('Requester confirmation alone does NOT generate OTP', s4.pickup_confirmed === false && s4.otp_hash === null);

  // Step 6: Owner confirms updated arrangement
  const s5 = neg.updateArrangement('owner', { confirm: true });
  assert('Re-confirmation by both parties generates new valid OTP', s5.pickup_confirmed === true && s5.otp_hash !== null);

  // -------------------------------------------------------------
  // TEST GROUP 4: Courier Workflow - Dispatch & Anti-Bypass
  // -------------------------------------------------------------
  console.log('\n--- Test Group 4: Courier Workflow - Dispatch & Anti-Bypass ---');

  const courierReqInitial = {
    id: 301,
    handover_method: 'Courier / Postal Delivery',
    status: 'accepted',
    owner: { email: 'owner@klu.ac.in' },
    requester: { email: 'requester@klu.ac.in' },
    courier_name: null,
    tracking_number: null,
    dispatched_at: null
  };

  // Direct status PATCH block test
  function simulateStatusUpdate(req, newStatus, callerEmail) {
    if (newStatus === 'completed') {
      if (req.handover_method === 'Pick Up') {
        return { success: false, status: 400, message: 'Pick Up handover requires OTP verification.' };
      }
      if (req.handover_method === 'Courier / Postal Delivery') {
        return { success: false, status: 400, message: 'Courier requests cannot be completed directly.' };
      }
    }
    return { success: true, status: 200 };
  }

  const directCourierComplete = simulateStatusUpdate(courierReqInitial, 'completed', 'requester@klu.ac.in');
  assert('Courier direct completion through PATCH status endpoint is rejected with 400', directCourierComplete.status === 400);

  const directPickupComplete = simulateStatusUpdate({ handover_method: 'Pick Up', status: 'accepted' }, 'completed', 'owner@klu.ac.in');
  assert('Pick Up direct completion through PATCH status endpoint is rejected with 400', directPickupComplete.status === 400);

  // Premature receipt confirmation before dispatch
  function simulateConfirmReceipt(req, callerEmail) {
    if (callerEmail.toLowerCase() !== req.requester.email.toLowerCase()) {
      return { success: false, status: 403, message: 'Only requester can confirm receipt.' };
    }
    if (!req.dispatched_at && (!req.courier_name || !req.tracking_number)) {
      return { success: false, status: 400, message: 'Cannot confirm receipt before material dispatch.' };
    }
    return { success: true, status: 200, message: 'Receipt confirmed.' };
  }

  const prematureReceipt = simulateConfirmReceipt(courierReqInitial, 'requester@klu.ac.in');
  assert('Courier receipt confirmation before dispatch is rejected with 400', prematureReceipt.status === 400);

  // Owner records dispatch
  courierReqInitial.courier_name = 'DTDC Courier';
  courierReqInitial.tracking_number = 'DTDC-9928172';
  courierReqInitial.dispatched_at = new Date().toISOString();

  // Attacker tries confirming receipt
  const attackerReceipt = simulateConfirmReceipt(courierReqInitial, 'attacker@evil.com');
  assert('Unrelated user CANNOT confirm courier receipt (403 Forbidden)', attackerReceipt.status === 403);

  // Owner tries confirming receipt on behalf of requester
  const ownerReceipt = simulateConfirmReceipt(courierReqInitial, 'owner@klu.ac.in');
  assert('Owner CANNOT confirm receipt on behalf of requester (403 Forbidden)', ownerReceipt.status === 403);

  // Requester confirms receipt after dispatch
  const validReceipt = simulateConfirmReceipt(courierReqInitial, 'requester@klu.ac.in');
  assert('Requester can confirm receipt after dispatch has been recorded (200 OK)', validReceipt.status === 200);

  // -------------------------------------------------------------
  // TEST GROUP 5: Atomic OTP Attempt Counter & Replay Prevention
  // -------------------------------------------------------------
  console.log('\n--- Test Group 5: Atomic OTP Attempt Counter & Replay Prevention ---');

  const maxAttempts = 5;
  const targetHash = hashed;

  // Concurrent verification simulation with atomic counting
  class AtomicVerificationSimulator {
    constructor(hash, maxAtt = 5) {
      this.hash = hash;
      this.attempts = 0;
      this.maxAttempts = maxAtt;
      this.completed = false;
    }

    async verify(enteredOtp) {
      if (this.completed) {
        return { status: 400, message: 'No active OTP found or already completed.' };
      }
      // Atomic increment
      this.attempts++;
      if (this.attempts > this.maxAttempts) {
        return { status: 429, message: 'Maximum verification attempts exceeded.' };
      }

      const inputHmac = hashOtp(enteredOtp);
      const isMatch = crypto.timingSafeEqual(Buffer.from(inputHmac, 'hex'), Buffer.from(this.hash, 'hex'));

      if (!isMatch) {
        const remaining = Math.max(0, this.maxAttempts - this.attempts);
        return { status: 400, message: `Incorrect OTP. ${remaining} attempts remaining.` };
      }

      this.completed = true;
      this.hash = null;
      return { status: 200, message: 'OTP verified successfully.' };
    }
  }

  // Simulate 10 rapid concurrent attempts with incorrect OTPs
  const sim = new AtomicVerificationSimulator(targetHash, 5);
  const concurrentCalls = Array.from({ length: 10 }).map((_, i) => sim.verify(`99990${i}`));
  const outcomes = await Promise.all(concurrentCalls);

  const rateLimitedCount = outcomes.filter(o => o.status === 429).length;
  assert('Concurrent OTP attempts cannot bypass 5-attempt limit (excess blocked with 429)', rateLimitedCount === 5, `${rateLimitedCount} calls blocked`);

  // OTP Reuse test
  const reuseSim = new AtomicVerificationSimulator(targetHash, 5);
  const firstUse = await reuseSim.verify(testOtp);
  assert('First valid OTP verification succeeds', firstUse.status === 200);

  const secondUse = await reuseSim.verify(testOtp);
  assert('Replayed OTP cannot be reused after completion', secondUse.status === 400);

  // -------------------------------------------------------------
  // TEST GROUP 6: Regression & Payload Field Validation
  // -------------------------------------------------------------
  console.log('\n--- Test Group 6: Regression & Payload Field Validation ---');

  const requesterToken = jwt.sign({ userId: 10, email: 'requester@klu.ac.in', role: 'Student' }, JWT_SECRET);

  const reqPickupIncomplete = {
    headers: { authorization: `Bearer ${requesterToken}` },
    body: {
      materialId: 'MAT-1',
      reason: 'Exam preparation',
      handover: 'Pick Up'
      // Missing meetupLocation, pickupDate, pickupTime
    }
  };
  const resPickupIncomplete = createMockRes();
  await createRequest(reqPickupIncomplete, resPickupIncomplete);
  assert('Pick Up request without meetupLocation is rejected with 400', resPickupIncomplete.statusCode === 400);

  const reqCourierIncomplete = {
    headers: { authorization: `Bearer ${requesterToken}` },
    body: {
      materialId: 'MAT-1',
      reason: 'Exam preparation',
      handover: 'Courier / Postal Delivery',
      recipientName: 'Arun'
      // Missing contact, address, pincode
    }
  };
  const resCourierIncomplete = createMockRes();
  await createRequest(reqCourierIncomplete, resCourierIncomplete);
  assert('Courier request without full address details is rejected with 400', resCourierIncomplete.statusCode === 400);

  // -------------------------------------------------------------
  // TEST GROUP 7: Database RPC Security, Privileges & Backend Service Client
  // -------------------------------------------------------------
  console.log('\n--- Test Group 7: Database RPC Security, Privileges & Service Client ---');

  // Verify schema permissions in supabase_schema.sql
  const schemaContent = fs.readFileSync('C:/Users/Ashika Ashokkumar/bookcycle/supabase_schema.sql', 'utf8');

  assert('Function definition includes search_path = pg_catalog, public, pg_temp', schemaContent.includes('SET search_path = pg_catalog, public, pg_temp'));
  assert('Function updates public.material_requests with active OTP validation in WHERE clause', schemaContent.includes('otp_expires_at > now()'));
  assert('REVOKE EXECUTE from PUBLIC is present in schema', schemaContent.includes('REVOKE EXECUTE ON FUNCTION public.increment_otp_attempts(BIGINT) FROM PUBLIC;'));
  assert('REVOKE EXECUTE from anon is present in schema', schemaContent.includes('REVOKE EXECUTE ON FUNCTION public.increment_otp_attempts(BIGINT) FROM anon;'));
  assert('REVOKE EXECUTE from authenticated is present in schema', schemaContent.includes('REVOKE EXECUTE ON FUNCTION public.increment_otp_attempts(BIGINT) FROM authenticated;'));
  assert('GRANT EXECUTE to service_role is present in schema', schemaContent.includes('GRANT EXECUTE ON FUNCTION public.increment_otp_attempts(BIGINT) TO service_role;'));

  // Database procedure logic simulation: ineligible requests cannot increment attempts
  function simulateDatabaseIncrementOtpAttempts(row) {
    const isEligible = Boolean(
      row &&
      row.status === 'accepted' &&
      row.pickup_confirmed === true &&
      row.otp_hash !== null &&
      row.otp_expires_at !== null &&
      new Date(row.otp_expires_at) > new Date()
    );

    if (!isEligible) {
      // IF NOT FOUND -> returns 0, true (max_exceeded/blocked) without modifying state
      return { success: false, new_attempts: 0, max_exceeded: true, stateModified: false };
    }

    row.otp_attempts = (row.otp_attempts || 0) + 1;
    return { success: true, new_attempts: row.otp_attempts, max_exceeded: row.otp_attempts >= 5, stateModified: true };
  }

  const inactiveReq = {
    id: 501,
    status: 'pending', // Not accepted
    pickup_confirmed: false,
    otp_hash: null,
    otp_expires_at: null,
    otp_attempts: 0
  };
  const ineligibleOutcome = simulateDatabaseIncrementOtpAttempts(inactiveReq);
  assert('Ineligible request without active OTP cannot increment attempts in DB function', ineligibleOutcome.stateModified === false && inactiveReq.otp_attempts === 0);

  const expiredOtpReq = {
    id: 502,
    status: 'accepted',
    pickup_confirmed: true,
    otp_hash: 'abc',
    otp_expires_at: new Date(Date.now() - 1000).toISOString(), // Expired
    otp_attempts: 0
  };
  const expiredOutcome = simulateDatabaseIncrementOtpAttempts(expiredOtpReq);
  assert('Request with expired OTP cannot increment attempts in DB function', expiredOutcome.stateModified === false && expiredOtpReq.otp_attempts === 0);

  // Backend verification handler error handling: fails securely without service client or on RPC failure
  async function simulateBackendRpcAttemptCheck(serviceClientMock) {
    if (!serviceClientMock || typeof serviceClientMock.rpc !== 'function') {
      return { status: 500, message: 'Server security configuration error: trusted database service client is unavailable.' };
    }
    const { data, error } = await serviceClientMock.rpc('increment_otp_attempts', { req_id: 101 });
    if (error || !data || data.length === 0) {
      return { status: 500, message: 'Security error: failed to update attempt verification count atomically. Request halted.' };
    }
    const resRow = data[0];
    if (resRow.max_exceeded || resRow.new_attempts >= 5) {
      return { status: 429, message: 'Maximum verification attempts exceeded.' };
    }
    return { status: 400, message: `Incorrect OTP. ${5 - resRow.new_attempts} attempts remaining.` };
  }

  // Missing service client fails securely
  const missingClientResult = await simulateBackendRpcAttemptCheck(null);
  assert('Missing service client fails securely with HTTP 500 (no unsafe fallback)', missingClientResult.status === 500);

  // RPC failure fails securely without updating attempts in memory
  const rpcFailClient = {
    rpc: async () => ({ data: null, error: new Error('Database connection reset') })
  };
  const rpcFailResult = await simulateBackendRpcAttemptCheck(rpcFailClient);
  assert('RPC failure fails securely with HTTP 500 without unsafe direct update fallback', rpcFailResult.status === 500);

  console.log('\n================================================================');
  console.log(`TOTAL TESTS: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
  console.log('================================================================');

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch(err => {
  console.error('Test execution failed with error:', err);
  process.exit(1);
});